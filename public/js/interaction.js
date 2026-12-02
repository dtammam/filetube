'use strict';

// The native-interaction policy, JS half (D6 of the UI professionalism pass).
// The CSS half (ui.css) turns off selection, callouts and tap flashes app-wide;
// this file owns the gestures that replace them:
//
//   onLongPress(el, handler, opts)    a press held still for `ms` fires once
//   onContextMenu(el, handler, opts)  desktop right-click opens OUR menu
//   onActionMenu(el, handler, opts)   the card/row menu trigger: both, one open per gesture
//   swipeRow(rowEl, opts)             swipe left to reveal row actions (D8.3)
//
// Every helper returns a teardown (`off()`, or `destroy()` on the swipe
// controller) that removes every listener it added and clears its timers.
//
// Inline style: this file never sets a visual style inline. The only property it
// writes is a CSS custom property (two, below), which ui.css consumes:
//   --swipe-x     on div.ui-swipe: the row content's horizontal offset in px (<= 0)
//   --swipe-gap   on div.ui-swipe (v1.411.0): the width in px of the revealed gap, which the action
//                 area fills while a drag runs (never below the buttons' own width), so the buttons
//                 grow with the finger. Absent at rest closed; ui.css reads it.
//   --swipe-settle  on div.ui-swipe (v1.411.0): the scale (>= 1) the button area starts a settle from when a
//                 release leaves the stretched gap for the buttons' own width; ui.css eases it back to 1
//   --flip-x / --flip-y  on an element flipReflow moved (v1.411.0): where it WAS, relative to where it is now
// State classes it toggles on div.ui-swipe: is-open, is-dragging, is-committing (a drag past the
// full-swipe point: the full-swipe action fills the gap, the others fade) and is-committed (a
// full swipe was released: the content has slid off the left edge, waiting for the caller) and, for one
// frame at a release, is-settling. flipReflow stamps ui-flip / ui-flip--run on the siblings it eases.
//
// Rules the long-press keeps (D6; each is test-bound in
// test/unit/interaction-policy.test.js):
//   - It never calls preventDefault on pointerdown and never listens to
//     touchstart, so taps and scrolls start exactly as they would without it.
//   - It listens for `touchmove` with {passive:false} ONLY while armed (from the
//     moment it fires until release), and prevents it then - so a held finger
//     that drifts does not scroll the page under an open menu or a 2x hold.
//   - It prevents `contextmenu` while a press is down or just fired (iOS and
//     Android raise it on a long touch).
//   - It clears any text selection when it fires.
//   - It swallows the ONE click that follows a fired press (capture phase on the
//     document, any target: a menu that opened under the finger must not take
//     the release as a tap on its first item).
//   - A press that starts inside a field (input/textarea/select/contenteditable)
//     is ignored, so the native caret loupe and paste menu keep working there.
//   - `opts.enabled` (optional, read at each pointerdown; v1.405.0): false = this
//     press is not watched at all (no timer, no click swallow), so a surface that
//     takes a long press only in some states behaves exactly as unbound in the rest.
//
// swipeRow safety (D8.3, a destructive surface - the full gate attacks this):
//   - The full-swipe action may not be kind 'danger': setup throws, unless the caller
//     states `dangerFullSwipe: true` (exactly true; v1.403.0, Modern home's Move to
//     Trash, which is restorable and answers with an Undo). Notifications does not.
//   - A full swipe (danger or not) fires ONLY on release of a horizontally LOCKED
//     drag that passed max(threshold * rowW, actionsW), once per gesture. Never from
//     a tap, a vertical scroll, a pointercancel, a drag that began on an action
//     button (those live outside the row, so the drag never starts), a mouse whose
//     button is no longer held, a destroyed controller, or while `enabled()` says no.
//   - A DANGER full swipe also needs (v1.403.0 gate r1): a row that was CLOSED at the
//     press (an open row already rests at actionsW, so an 8px wobble on it passed the
//     line; it has its Trash button instead), a drag still mostly horizontal at release
//     (the lock judges one early sample), and DANGER_FULL_SWIPE_MARGIN_PX past the fully
//     revealed buttons, so revealing them never doubles as the danger action.
//   - `opts.enabled` (optional, read when a press starts, at the lock and at release):
//     false = this surface takes no swipe right now (select mode, a menu is up). A
//     drag already running when it turns false snaps back and fires nothing.
//   - THE CONTRACT: a full-swipe `onSelect` MUST end in the row's removal (the caller takes it out of the
//     page, which destroys this controller) or in `sel.restore()` (also ctrl.restore()), on EVERY path:
//     a refusal, a failed request, an early return, a busy row, a vanished item. A committed row takes no
//     press and has pointer-events none, so a path that does neither strands it slid off the screen.
//   - A committed full swipe (v1.411.0) slides the content off the left edge instead of snapping
//     closed first. The caller's onSelect gets `restore()` (also ctrl.restore()) to bring the row
//     back if the action fails; until then the row takes no new press. The commit cue (is-committing)
//     and the host's haptic tick follow the SAME test as the release (wouldCommit), so the cue never
//     shows for a release that would not fire, and the tick fires once per crossing, only when the
//     host announces `haptics` (a browser: nothing).
//   - A short release also reads the flick: a fast leftward flick parks the row open, a fast
//     rightward one closes it, whatever the distance (never a full swipe: that stays distance-only).
//   - Apart from the full swipe, every action (danger included) runs ONLY from a click on its revealed
//     button while the row is open and not mid-drag. A pointer click must also
//     have STARTED on that same button (its pointerdown, while open, still within
//     the tap tolerance); a keyboard/programmatic click (detail 0) needs only the
//     open, idle row. The underlay is `inert` + aria-hidden while closed.
//   - The click that ends a drag activates nothing (one swallowed click, until the
//     window ends or a new press starts its own gesture).
//   - Tapping the row content while open only closes the row.
//   - Selecting an action closes the row first, so a second tap cannot reach the
//     same button again without a new swipe.
//
// A button is text by default. `label` may be a function (read again at each lock, so
// it follows state: Like / Unlike) and `icon` a function returning an element, drawn
// above the label in a .ui-swipe__label span when given.
(function () {
  var LONG_PRESS_MS = 450;
  var LONG_PRESS_TOLERANCE_PX = 8;
  var DIRECTION_LOCK_PX = 8;
  var TAP_TOLERANCE_PX = 8;
  var FULL_SWIPE_THRESHOLD = 0.6;
  var DANGER_FULL_SWIPE_MARGIN_PX = 24;
  // A flick: this fast (px per ms) over the last FLICK_WINDOW_MS of a drag, measured across at least
  // FLICK_MIN_SPAN_MS so a burst of events with no time between them is never read as one.
  var FLICK_VELOCITY = 0.5;
  var FLICK_WINDOW_MS = 100;
  var FLICK_MIN_SPAN_MS = 16;
  // How long a pending "swallow the next click" stays armed after release. The
  // click a release produces is dispatched in the same task as the pointerup
  // (touch-action: manipulation removes the iOS delay); the window only bounds a
  // click that never comes (a touch drag raises none), so a deliberate tap made
  // after it is not eaten.
  var CLICK_SWALLOW_MS = 400;
  // How long after a fired press's release a stray contextmenu is still refused.
  var CONTEXTMENU_GRACE_MS = 600;

  var FIELD_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

  function docOf(el, opts) {
    return (opts && opts.doc) || (el && el.ownerDocument) || (typeof document !== 'undefined' ? document : null);
  }
  function winOf(doc, opts) {
    return (opts && opts.win) || (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
  }
  function inField(target) {
    return !!(target && typeof target.closest === 'function' && target.closest(FIELD_SELECTOR));
  }
  function num(v, fallback) {
    return (typeof v === 'number' && isFinite(v)) ? v : fallback;
  }
  function clearSelection(doc, win) {
    try {
      var sel = (doc && typeof doc.getSelection === 'function') ? doc.getSelection()
        : (win && typeof win.getSelection === 'function' ? win.getSelection() : null);
      if (sel && typeof sel.removeAllRanges === 'function') sel.removeAllRanges();
    } catch (_) { /* best-effort */ }
  }
  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
  }

  // One pending "swallow the next click" on a document, capture phase, any
  // target, expiring after CLICK_SWALLOW_MS. Returns a canceller.
  function swallowNextClick(doc, win) {
    var timer = null;
    function onClick(e) { done(); swallow(e); }
    function done() {
      doc.removeEventListener('click', onClick, true);
      if (timer !== null) { win.clearTimeout(timer); timer = null; }
    }
    doc.addEventListener('click', onClick, true);
    timer = win.setTimeout(done, CLICK_SWALLOW_MS);
    return done;
  }

  // ---- long-press ---------------------------------------------------------

  // The long-press engine. Returns { off, busy } - `busy()` is true while a press
  // is down or within the grace window after a fired one; onActionMenu uses it
  // to keep the contextmenu path from opening a second menu.
  function createLongPress(el, handler, opts) {
    opts = opts || {};
    var doc = docOf(el, opts);
    var win = winOf(doc, opts);
    var ms = num(opts.ms, LONG_PRESS_MS);
    var tolerance = num(opts.tolerance, LONG_PRESS_TOLERANCE_PX);

    var press = null;          // { id, x, y, lastX, lastY, event, timer, fired, type }
    var graceTimer = null;     // a fired press's contextmenu grace window
    var cancelSwallow = null;  // the pending click swallow

    function onTouchMove(e) { if (e.cancelable) e.preventDefault(); }
    function arm() { el.addEventListener('touchmove', onTouchMove, { passive: false }); }
    function disarm() { el.removeEventListener('touchmove', onTouchMove, { passive: false }); }

    function stopTracking() {
      doc.removeEventListener('pointermove', onMove, true);
      doc.removeEventListener('pointerup', onUp, true);
      doc.removeEventListener('pointercancel', onCancel, true);
    }

    function fire() {
      if (!press || press.fired) return;
      if (press.timer !== null) { win.clearTimeout(press.timer); press.timer = null; }
      press.fired = true;
      clearSelection(doc, win);
      arm();
      handler(press.event, { x: press.lastX, y: press.lastY });
    }

    function end(completed) {
      if (!press) return;
      var p = press;
      press = null;
      stopTracking();
      if (p.timer !== null) win.clearTimeout(p.timer);
      if (!p.fired) return;
      disarm();
      if (completed) {
        if (cancelSwallow) cancelSwallow();
        cancelSwallow = swallowNextClick(doc, win);
      }
      if (graceTimer !== null) win.clearTimeout(graceTimer);
      graceTimer = win.setTimeout(function () { graceTimer = null; }, CONTEXTMENU_GRACE_MS);
    }

    function onDown(e) {
      // Never preventDefault here: taps and scrolls must start untouched.
      if (press) {
        // A second finger is a pinch, not a hold: cancel. The same pointer
        // pressing again means its release was lost (a mouse let go outside
        // the window): drop the stale press and start this one.
        var stale = e.pointerId === press.id;
        end(false);
        if (!stale) return;
      }
      if (e.isPrimary === false) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (inField(e.target)) return;
      if (typeof opts.enabled === 'function' && !opts.enabled(e)) return;
      var x = num(e.clientX, 0), y = num(e.clientY, 0);
      press = { id: e.pointerId, x: x, y: y, lastX: x, lastY: y, event: e, timer: null, fired: false, type: e.pointerType };
      press.timer = win.setTimeout(function () { if (press) { press.timer = null; fire(); } }, ms);
      doc.addEventListener('pointermove', onMove, true);
      doc.addEventListener('pointerup', onUp, true);
      doc.addEventListener('pointercancel', onCancel, true);
    }
    function onMove(e) {
      if (!press || e.pointerId !== press.id) return;
      var x = num(e.clientX, press.lastX), y = num(e.clientY, press.lastY);
      if (!press.fired) {
        var dx = x - press.x, dy = y - press.y;
        if (Math.sqrt(dx * dx + dy * dy) > tolerance) { end(false); return; }
      }
      press.lastX = x; press.lastY = y;
    }
    function onUp(e) { if (press && e.pointerId === press.id) end(true); }
    function onCancel(e) { if (press && e.pointerId === press.id) end(true); }

    function onContext(e) {
      if (press) {
        e.preventDefault();
        // The platform's own long-touch signal: a touch/pen press it reports
        // before our timer is a long press now (Android with a short hold delay).
        if (!press.fired && press.type !== 'mouse') fire();
        return;
      }
      if (graceTimer !== null) e.preventDefault();
    }

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('contextmenu', onContext);

    return {
      off: function () {
        el.removeEventListener('pointerdown', onDown);
        el.removeEventListener('contextmenu', onContext);
        if (press) {
          stopTracking();
          if (press.timer !== null) win.clearTimeout(press.timer);
          press = null;
        }
        disarm();
        if (graceTimer !== null) { win.clearTimeout(graceTimer); graceTimer = null; }
        if (cancelSwallow) { cancelSwallow(); cancelSwallow = null; }
      },
      busy: function () { return !!press || graceTimer !== null; },
    };
  }

  function onLongPress(el, handler, opts) {
    return createLongPress(el, handler, opts).off;
  }

  // ---- context menu -------------------------------------------------------

  function createContextMenu(el, handler, opts) {
    opts = opts || {};
    var doc = docOf(el, opts);
    var lastType = null;   // the pointerType of the latest press on el
    var down = false;

    function onDown(e) { lastType = e.pointerType || null; down = true; }
    function onUpOrCancel() { down = false; }
    function fromTouch(e) {
      if (e.pointerType) return e.pointerType !== 'mouse';
      if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return true;
      // Safari raises a plain MouseEvent: judge by the press that is down now.
      return down && lastType !== null && lastType !== 'mouse';
    }
    function onContext(e) {
      if (inField(e.target)) return;            // fields keep the native menu
      if (fromTouch(e)) return;                 // a long touch belongs to onLongPress
      if (opts.skip && opts.skip()) { e.preventDefault(); return; }
      e.preventDefault();
      var x = num(e.clientX, 0), y = num(e.clientY, 0);
      if (!x && !y && typeof el.getBoundingClientRect === 'function') {
        // The keyboard's menu key: anchor at the element.
        var r = el.getBoundingClientRect();
        x = r.left + r.width / 2; y = r.top + r.height / 2;
      }
      handler(e, { x: x, y: y });
    }

    el.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('pointerup', onUpOrCancel, true);
    doc.addEventListener('pointercancel', onUpOrCancel, true);
    el.addEventListener('contextmenu', onContext);
    return function off() {
      el.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('pointerup', onUpOrCancel, true);
      doc.removeEventListener('pointercancel', onUpOrCancel, true);
      el.removeEventListener('contextmenu', onContext);
    };
  }

  function onContextMenu(el, handler, opts) {
    return createContextMenu(el, handler, opts);
  }

  // ---- action menu --------------------------------------------------------

  // The card/row action-menu trigger: a long-press on touch, a right-click on
  // desktop. One gesture opens the menu once: the contextmenu path stands down
  // while a long-press is down or just fired.
  function onActionMenu(el, handler, opts) {
    opts = opts || {};
    var lp = createLongPress(el, handler, opts);
    var cmOpts = {};
    for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) cmOpts[k] = opts[k];
    cmOpts.skip = lp.busy;
    var offCm = createContextMenu(el, handler, cmOpts);
    return function off() { lp.off(); offCm(); };
  }

  // ---- swipe row ----------------------------------------------------------

  var openRows = typeof WeakMap === 'function' ? new WeakMap() : null;   // doc -> Set<controller>
  var managed = typeof WeakSet === 'function' ? new WeakSet() : null;

  function rowsOf(doc) {
    if (!openRows) return null;
    var s = openRows.get(doc);
    if (!s) { s = new Set(); openRows.set(doc, s); }
    return s;
  }

  function validateActions(actions, fullSwipe, dangerFullSwipe) {
    if (!Array.isArray(actions) || actions.length === 0) throw new Error('swipeRow: actions must be a non-empty array');
    var ids = {};
    actions.forEach(function (a) {
      if (!a || typeof a.id !== 'string' || !a.id) throw new Error('swipeRow: every action needs a string id');
      if (ids[a.id]) throw new Error('swipeRow: duplicate action id "' + a.id + '"');
      ids[a.id] = a;
      // Fail closed: a kind must be stated, so a delete cannot pass as neutral by omission.
      if (a.kind !== 'neutral' && a.kind !== 'danger') throw new Error('swipeRow: action "' + a.id + '" needs kind \'neutral\' or \'danger\'');
      if (typeof a.onSelect !== 'function') throw new Error('swipeRow: action "' + a.id + '" needs onSelect');
    });
    if (fullSwipe === null || fullSwipe === undefined) return null;
    var full = ids[fullSwipe];
    if (!full) throw new Error('swipeRow: fullSwipe "' + fullSwipe + '" is not an action id');
    if (full.kind === 'danger' && dangerFullSwipe !== true) throw new Error('swipeRow: a danger action can never be the full-swipe action ("' + fullSwipe + '") without dangerFullSwipe: true');
    return full;
  }

  function swipeRow(rowEl, opts) {
    opts = opts || {};
    if (!rowEl || !rowEl.nodeType) throw new Error('swipeRow: rowEl must be an element');
    if (managed && managed.has(rowEl)) throw new Error('swipeRow: this row already has a swipe controller');
    var actions = opts.actions;
    var fullAction = validateActions(actions, opts.fullSwipe, opts.dangerFullSwipe);
    var isEnabled = typeof opts.enabled === 'function' ? opts.enabled : function () { return true; };
    var threshold = opts.threshold === undefined ? FULL_SWIPE_THRESHOLD : opts.threshold;
    if (typeof threshold !== 'number' || !(threshold > 0 && threshold <= 1)) throw new Error('swipeRow: threshold must be in (0, 1]');
    var doc = docOf(rowEl, opts);
    var win = winOf(doc, opts);
    // Layout reads go through `measure` so tests (jsdom has no layout) can supply sizes.
    var measure = opts.measure || {
      rowWidth: function () { return rowEl.getBoundingClientRect().width || rowEl.offsetWidth || 0; },
      actionsWidth: function () { return actionsEl.scrollWidth || actionsEl.getBoundingClientRect().width || 0; },
    };

    // ---- DOM ----
    function labelOf(a) {
      var l = typeof a.label === 'function' ? a.label() : a.label;
      return l == null ? '' : String(l);
    }
    // Rewrites a button only when its words changed (an icon function follows the same state).
    function paintButton(b, a) {
      var text = labelOf(a);
      if (b.getAttribute('data-label') === text) return;
      b.setAttribute('data-label', text);
      if (typeof a.icon !== 'function') { b.textContent = text; return; }
      b.textContent = '';
      var glyph = a.icon();
      if (glyph) b.appendChild(glyph);
      var span = doc.createElement('span');
      span.className = 'ui-swipe__label';
      span.textContent = text;
      b.appendChild(span);
    }
    var parent = rowEl.parentNode;
    var hadClassAttr = rowEl.hasAttribute('class');
    var origClass = rowEl.getAttribute('class');

    var wrap = doc.createElement('div');
    wrap.className = 'ui-swipe' + (fullAction ? ' ui-swipe--full-' + fullAction.kind : '');   // the colour the commit cue washes in
    var actionsEl = doc.createElement('div');
    actionsEl.className = 'ui-swipe__actions';
    var buttons = actions.map(function (a) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'ui-swipe__action ui-swipe__action--' + a.kind;
      b.setAttribute('data-action', a.id);
      if (a === fullAction) b.className += ' ui-swipe__action--full';
      paintButton(b, a);
      actionsEl.appendChild(b);
      return b;
    });
    if (parent) parent.insertBefore(wrap, rowEl);
    wrap.appendChild(actionsEl);
    wrap.appendChild(rowEl);
    rowEl.classList.add('ui-swipe__content');
    if (managed) managed.add(rowEl);

    // ---- state ----
    var open = false;
    var drag = null;          // { id, x0, y0, base, dx, locked: null|'h', captured }
    var dragging = false;     // horizontally locked and moving
    var armed = null;         // { button, id, x, y } - a press that began on an action button
    var cancelSwallow = null;
    var destroyed = false;
    var committed = false;    // a full swipe was released: the content is off the left edge, awaiting the caller
    var committing = false;   // the drag is past the full-swipe point right now (the cue)
    var ctrl;
    var clock = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };

    function setOffset(px) { wrap.style.setProperty('--swipe-x', px + 'px'); }
    function setGap(px) { wrap.style.setProperty('--swipe-gap', px + 'px'); }
    function clearGap() { wrap.style.removeProperty('--swipe-gap'); }
    // The buttons' own width: --swipe-gap stretches the area, so it is lifted for the read.
    function naturalActionsWidth() {
      var had = wrap.style.getPropertyValue('--swipe-gap');
      if (had) wrap.style.removeProperty('--swipe-gap');
      var w = measure.actionsWidth();
      if (had) wrap.style.setProperty('--swipe-gap', had);
      return w;
    }
    function hostTick() {
      try {
        var host = win && win.FileTube && win.FileTube.host;
        if (host && typeof host.has === 'function' && host.has('haptics') && typeof host.post === 'function') host.post('haptics.tick', { style: 'snap' });
      } catch (_) { /* a haptic is never worth a broken swipe */ }
    }
    function setCommitting(on) {
      if (on === committing) return;
      committing = on;
      wrap.classList.toggle('is-committing', on);
      hostTick();   // once per crossing, in either direction
    }
    function setUnderlay(shown) {
      if (shown) { actionsEl.removeAttribute('aria-hidden'); actionsEl.removeAttribute('inert'); }
      else { actionsEl.setAttribute('aria-hidden', 'true'); actionsEl.setAttribute('inert', ''); }
    }
    function clearCommit() {
      committed = false;
      committing = false;
      wrap.classList.remove('is-committing', 'is-committed');
    }
    // A release that leaves a stretched gap (dragged past the buttons) for their own width: start the area
    // scaled to where it was and let ui.css ease it back to 1 with the content (transform only, so the
    // buttons settle instead of jumping). No-op when nothing was stretched.
    function settleFrom(gap, natural) {
      if (!(natural > 0) || !(gap > natural + 1)) return;
      wrap.style.setProperty('--swipe-settle', String(gap / natural));
      wrap.classList.add('is-settling');
      void wrap.offsetWidth;   // the browser sees the scaled start before the class goes
      wrap.classList.remove('is-settling');
    }
    function snapOpen() {
      var w = naturalActionsWidth();
      if (!(w > 0)) { snapClosed(); return; }
      var others = rowsOf(doc);
      if (others) others.forEach(function (c) { if (c !== ctrl) c.close(); });
      open = true;
      if (others) others.add(ctrl);
      clearCommit();
      wrap.classList.add('is-open');
      setOffset(-w);
      setGap(w);   // the area settles to the buttons' width with the content, rather than jumping
      setUnderlay(true);
      doc.addEventListener('pointerdown', onOutsideDown, true);
    }
    function snapClosed() {
      open = false;
      armed = null;
      var s = openRows && openRows.get(doc);
      if (s) s.delete(ctrl);
      wrap.classList.remove('is-open');
      clearCommit();
      setOffset(0);
      clearGap();
      setUnderlay(false);
      doc.removeEventListener('pointerdown', onOutsideDown, true);
    }
    // A full swipe was released: the content continues off the left edge (never back to 0 first) and
    // the area behind it is the full-swipe action's colour, filling the whole row.
    function commitOff(rowW) {
      open = false;
      armed = null;
      var s = openRows && openRows.get(doc);
      if (s) s.delete(ctrl);
      doc.removeEventListener('pointerdown', onOutsideDown, true);
      wrap.classList.remove('is-open', 'is-committing');
      wrap.classList.add('is-committed');
      committing = false;
      committed = true;
      setOffset(-rowW);
      setGap(rowW);
    }
    // The caller's action failed: the row comes back as it was (closed).
    function restore() {
      if (destroyed || !committed) return;
      snapClosed();
    }

    function onTouchMove(e) { if (e.cancelable) e.preventDefault(); }
    function stopTracking() {
      rowEl.removeEventListener('pointermove', onMove);
      rowEl.removeEventListener('pointerup', onUp);
      rowEl.removeEventListener('pointercancel', onCancel);
      rowEl.removeEventListener('touchmove', onTouchMove, { passive: false });
    }
    function releaseCapture(d) {
      if (d && d.captured && typeof rowEl.releasePointerCapture === 'function') {
        try { rowEl.releasePointerCapture(d.id); } catch (_) { /* already released */ }
      }
    }
    function endDrag() {
      var d = drag;
      drag = null;
      dragging = false;
      wrap.classList.remove('is-dragging');
      stopTracking();
      releaseCapture(d);
      return d;
    }

    // Drops a running drag without firing: the row goes back where it was.
    function abandonDrag() {
      var wasOpen = open;
      endDrag();
      if (wasOpen) snapOpen(); else snapClosed();
    }
    function onDown(e) {
      if (destroyed || committed) return;
      if (e.isPrimary === false) return;
      // A new PRIMARY press while a drag is held means that drag's release was lost (a
      // mouse let go outside the window, the row left the page under the finger).
      if (drag) abandonDrag();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (inField(e.target)) return;
      if (!isEnabled()) return;
      drag = { id: e.pointerId, x0: num(e.clientX, 0), y0: num(e.clientY, 0),
        base: open ? -naturalActionsWidth() : 0, dx: 0, rawDx: 0, rawDy: 0, fromOpen: open, locked: null, captured: false, samples: [] };
      rowEl.addEventListener('pointermove', onMove);
      rowEl.addEventListener('pointerup', onUp);
      rowEl.addEventListener('pointercancel', onCancel);
    }
    function onMove(e) {
      if (!drag || e.pointerId !== drag.id) return;
      // A mouse whose button is no longer held lost its release: hovering is not dragging.
      if (e.pointerType === 'mouse' && e.buttons === 0) { abandonDrag(); return; }
      var dx = num(e.clientX, drag.x0) - drag.x0;
      var dy = num(e.clientY, drag.y0) - drag.y0;
      if (!drag.locked) {
        if (Math.sqrt(dx * dx + dy * dy) < DIRECTION_LOCK_PX) return;
        // Mostly vertical, or a rightward start on a closed row (nothing to
        // reveal): release the gesture entirely - the page scrolls as usual.
        if (Math.abs(dy) >= Math.abs(dx) || (!open && dx > 0) || !isEnabled()) { endDrag(); return; }
        drag.locked = 'h';
        actions.forEach(function (a, i) { paintButton(buttons[i], a); });
        drag.actionsW = naturalActionsWidth();   // read once: the area stretches with the finger from here
        dragging = true;
        wrap.classList.add('is-dragging');
        rowEl.addEventListener('touchmove', onTouchMove, { passive: false });
        if (typeof rowEl.setPointerCapture === 'function') {
          try { rowEl.setPointerCapture(drag.id); drag.captured = true; } catch (_) { /* not capturable */ }
        }
      }
      drag.rawDx = dx;
      drag.rawDy = dy;
      var rowW = measure.rowWidth();
      var x = drag.base + dx;
      if (x > 0) x = 0;
      if (rowW > 0 && x < -rowW) x = -rowW;
      drag.dx = x;
      setOffset(x);
      var at = clock();
      drag.samples.push({ t: at, x: x });
      while (drag.samples.length > 2 && at - drag.samples[1].t > FLICK_WINDOW_MS) drag.samples.shift();
      var actionsW = drag.actionsW;
      setGap(Math.max(-x, actionsW));
      setCommitting(wouldCommit(-x, rowW, actionsW, drag));
    }
    // THE one test of "this drag would run the full swipe if released here", shared by the cue, the
    // haptic and the release. A full swipe must pass the threshold AND the revealed actions; a
    // danger one also has the three further conditions of the safety block at the top of this file.
    function wouldCommit(dist, rowW, actionsW, d) {
      if (!fullAction || !(rowW > 0) || !(dist > 0)) return false;
      var danger = fullAction.kind === 'danger';
      var fullAt = Math.max(threshold * rowW, danger ? actionsW + DANGER_FULL_SWIPE_MARGIN_PX : actionsW);
      var dangerOk = !danger || (!d.fromOpen && Math.abs(d.rawDx) > Math.abs(d.rawDy));
      return dangerOk && dist >= fullAt;
    }
    // Px per ms over the last FLICK_WINDOW_MS of the drag; 0 when the drag has no usable span.
    function flickVelocity(d) {
      var n = d.samples.length;
      if (n < 2) return 0;
      var last = d.samples[n - 1];
      var first = d.samples[0];
      for (var i = n - 2; i >= 0; i--) { if (last.t - d.samples[i].t <= FLICK_WINDOW_MS) first = d.samples[i]; else break; }
      var span = last.t - first.t;
      return span >= FLICK_MIN_SPAN_MS ? (last.x - first.x) / span : 0;
    }
    function armClickSwallow() {
      if (cancelSwallow) cancelSwallow();
      var stop = swallowNextClick(doc, win);
      // A new press is a new gesture: its click never ended this drag. A touch drag raises no
      // click, so without this a tap on a just-revealed button inside the window was eaten.
      function onNewPress() { if (cancelSwallow) cancelSwallow(); }
      doc.addEventListener('pointerdown', onNewPress, true);
      cancelSwallow = function () {
        cancelSwallow = null;
        doc.removeEventListener('pointerdown', onNewPress, true);
        stop();
      };
    }
    function onUp(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var wasLocked = drag.locked === 'h';
      var d = endDrag();
      if (!wasLocked) return;              // a tap: the click handler decides
      armClickSwallow();                   // the click ending a drag activates nothing
      if (!isEnabled()) { if (open) snapOpen(); else snapClosed(); return; }
      var dist = -d.dx;
      var actionsW = naturalActionsWidth();
      var rowW = measure.rowWidth();
      if (wouldCommit(dist, rowW, actionsW, d)) {
        commitOff(rowW);
        fullAction.onSelect({ id: fullAction.id, row: rowEl, via: 'full-swipe', restore: restore });
        return;
      }
      // Short of the point: the old park-or-close decision, then the flick (fast left parks, fast right closes).
      var v = flickVelocity(d);
      var park = actionsW > 0 && dist > actionsW / 2;
      if (v <= -FLICK_VELOCITY && dist > 0) park = actionsW > 0;
      else if (v >= FLICK_VELOCITY) park = false;
      if (park) snapOpen();
      else snapClosed();
      settleFrom(dist, actionsW);
    }
    function onCancel(e) {
      if (!drag || e.pointerId !== drag.id) return;
      abandonDrag();   // back to where it was; nothing runs
    }

    // Tapping the content of an open row only closes it.
    function onContentClick(e) {
      if (!open) return;
      swallow(e);
      snapClosed();
    }

    function onActionDown(e) {
      var b = e.currentTarget;
      armed = null;
      if (!open || dragging || drag) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      armed = { button: b, id: e.pointerId, x: num(e.clientX, 0), y: num(e.clientY, 0) };
    }
    function onActionMove(e) {
      if (!armed || e.pointerId !== armed.id) return;
      var dx = num(e.clientX, armed.x) - armed.x, dy = num(e.clientY, armed.y) - armed.y;
      if (Math.sqrt(dx * dx + dy * dy) > TAP_TOLERANCE_PX) armed = null;
    }
    function onActionCancel(e) { if (armed && e.pointerId === armed.id) armed = null; }
    function onActionClick(e) {
      var b = e.currentTarget;
      var a = actions[buttons.indexOf(b)];
      var keyboard = !e.detail;   // keyboard / programmatic activation carries detail 0
      var ok = open && !dragging && !drag && !!a && (keyboard || (armed && armed.button === b));
      armed = null;
      e.preventDefault();
      e.stopPropagation();
      if (!ok) return;
      snapClosed();
      a.onSelect({ id: a.id, row: rowEl, via: 'button' });
    }

    function onOutsideDown(e) {
      if (!open) return;
      if (e.target && typeof wrap.contains === 'function' && wrap.contains(e.target)) return;
      snapClosed();
    }

    rowEl.addEventListener('pointerdown', onDown);
    rowEl.addEventListener('click', onContentClick, true);
    buttons.forEach(function (b) {
      b.addEventListener('pointerdown', onActionDown);
      b.addEventListener('pointermove', onActionMove);
      b.addEventListener('pointercancel', onActionCancel);
      b.addEventListener('click', onActionClick);
    });
    setUnderlay(false);

    ctrl = {
      close: function () { if (open) snapClosed(); },
      // Ends a running drag without firing and closes the row (the view is leaving or coming back).
      reset: function () { if (drag) endDrag(); snapClosed(); },
      isOpen: function () { return open; },
      isCommitted: function () { return committed; },
      // Brings a committed (slid-off) row back, closed: the caller's action was refused.
      restore: restore,
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        if (drag) endDrag();
        snapClosed();
        if (cancelSwallow) { cancelSwallow(); cancelSwallow = null; }
        rowEl.removeEventListener('pointerdown', onDown);
        rowEl.removeEventListener('click', onContentClick, true);
        buttons.forEach(function (b) {
          b.removeEventListener('pointerdown', onActionDown);
          b.removeEventListener('pointermove', onActionMove);
          b.removeEventListener('pointercancel', onActionCancel);
          b.removeEventListener('click', onActionClick);
        });
        // Unwrap: the row goes back exactly where the wrapper stands.
        var p = wrap.parentNode;
        if (p) p.insertBefore(rowEl, wrap);
        else if (rowEl.parentNode === wrap) wrap.removeChild(rowEl);
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        if (hadClassAttr) rowEl.setAttribute('class', origClass);
        else rowEl.removeAttribute('class');
        if (managed) managed.delete(rowEl);
      },
    };
    return ctrl;
  }

  // A gesture that is not a menu but rides the same long press (a reorder's touch drag) refuses
  // the context menu / selection callout that press would open, while `isArmed()` says so (read
  // at event time). D6: every contextmenu listener lives in this file - step 7 moved the
  // reorder's (common.js wireReorderable) here. `opts.signal` unbinds it with the press.
  function suppressContextMenuWhile(target, isArmed, opts) {
    if (!target || typeof target.addEventListener !== 'function' || typeof isArmed !== 'function') return function () {};
    function onContext(e) { if (isArmed()) e.preventDefault(); }
    var signal = opts && opts.signal;
    target.addEventListener('contextmenu', onContext, signal ? { signal: signal } : undefined);
    return function () { target.removeEventListener('contextmenu', onContext); };
  }

  // FLIP for a list or grid whose item leaves (v1.411.0): `container`'s children are measured, `mutate()` runs
  // (the removal, a display:none), and every child that moved starts at its old spot and eases to its new one
  // with a transform, so the list closes up instead of jumping. No height or layout transition (ui-lint bans
  // them): the item is gone at once and only transforms play. prefers-reduced-motion: the mutation just runs.
  var FLIP_MS = 280;   // --dur-sheet
  var flipTimers = typeof WeakMap === 'function' ? new WeakMap() : null;   // container -> the pending cleanup
  function clearFlip(k) {
    k.classList.remove('ui-flip', 'ui-flip--run');
    k.style.removeProperty('--flip-x');
    k.style.removeProperty('--flip-y');
  }
  function flipReflow(container, mutate, opts) {
    opts = opts || {};
    var win = winOf(docOf(container, opts), opts);
    var reduced = false;
    try { reduced = !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) { /* no media query: animate */ }
    if (!container || reduced) { mutate(); return; }
    var cancel = win && typeof win.clearTimeout === 'function' ? win.clearTimeout.bind(win) : clearTimeout;
    // A run still easing (an earlier removal within FLIP_MS) is ended first: its items are measured at their
    // real spots, and its timer cannot clear this run's marks.
    var pending = flipTimers && flipTimers.get(container);
    if (pending !== undefined && pending !== null) { cancel(pending); flipTimers.delete(container); }
    Array.prototype.forEach.call(container.children, clearFlip);
    var kids = Array.prototype.slice.call(container.children);
    var before = kids.map(function (k) { var r = k.getBoundingClientRect(); return { x: r.left, y: r.top }; });
    mutate();
    var moved = [];
    kids.forEach(function (k, i) {
      if (k.parentNode !== container) return;
      var r = k.getBoundingClientRect();
      if (!r.width && !r.height) return;   // hidden or removed
      var dx = before[i].x - r.left;
      var dy = before[i].y - r.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      k.style.setProperty('--flip-x', dx + 'px');
      k.style.setProperty('--flip-y', dy + 'px');
      k.classList.add('ui-flip');
      moved.push(k);
    });
    if (!moved.length) return;
    void container.offsetWidth;   // commit the from-state, then let the transition run
    moved.forEach(function (k) { k.classList.add('ui-flip--run'); });
    var setT = win && typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : setTimeout;
    var timer = setT(function () {
      if (flipTimers) flipTimers.delete(container);
      moved.forEach(clearFlip);
    }, FLIP_MS + 40);
    if (flipTimers) flipTimers.set(container, timer);
  }

  var api = {
    flipReflow: flipReflow,
    FLIP_MS: FLIP_MS,
    onLongPress: onLongPress,
    suppressContextMenuWhile: suppressContextMenuWhile,
    onContextMenu: onContextMenu,
    onActionMenu: onActionMenu,
    swipeRow: swipeRow,
    LONG_PRESS_MS: LONG_PRESS_MS,
    LONG_PRESS_TOLERANCE_PX: LONG_PRESS_TOLERANCE_PX,
    DIRECTION_LOCK_PX: DIRECTION_LOCK_PX,
    FULL_SWIPE_THRESHOLD: FULL_SWIPE_THRESHOLD,
    DANGER_FULL_SWIPE_MARGIN_PX: DANGER_FULL_SWIPE_MARGIN_PX,
    CLICK_SWALLOW_MS: CLICK_SWALLOW_MS,
  };
  if (typeof window !== 'undefined') window.FTInteraction = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
