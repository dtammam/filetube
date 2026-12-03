
    /* Pre-paint bottom-bar reserve (v1.339 L2, plan D5): lays the bar out BEFORE first paint as
       it last resolved (ft-bottomnav-last, written by applyBottomNavCustomization): the static
       items it names shown and in order, the rest hidden, and a same-box placeholder for each
       async tab (Subs, Download, You) - so no tab re-spaces the bar when it lands; each
       injector REPLACES its placeholder in place. Byte-identical in every header shell
       (test/unit/app-look-l2.test.js). Sweep S1: a placeholder is the real tab's ui-btn stack
       (common.js bottomNavItemEl) - the fixed 24px icon slot over the label. */
    (function () {
      try {
        var d = document, nav = d.getElementById('bottom-nav');
        if (!nav) return;
        var last = JSON.parse(window.localStorage.getItem('ft-bottomnav-last') || 'null');
        if (!last || !last.length) return;
        var NS = 'http://www.w3.org/2000/svg';
        /* a glyph from the icon sprite (UI pass step 2): <svg class="ui-icon"><use href="#i-NAME"/></svg> */
        var svg = function (name) {
          var g = d.createElementNS(NS, 'svg'), u = d.createElementNS(NS, 'use');
          g.setAttribute('class', 'ui-icon ui-icon--lg');
          g.setAttribute('aria-hidden', 'true');
          g.setAttribute('focusable', 'false');
          u.setAttribute('href', '#i-' + name);
          g.appendChild(u);
          return g;
        };
        var reserve = function (id) {
          var e, inner, label;
          if (id === 'subscriptions') { e = d.createElement('a'); e.href = '/subscriptions'; inner = svg('subscriptions'); label = 'Subs'; }
          else if (id === 'oneoff-download') { e = d.createElement('span'); inner = svg('download'); label = 'Download'; }
          else if (id === 'you') { e = d.createElement('span'); inner = d.createElement('span'); inner.className = 'ui-avatar ui-avatar--xs account-avatar bottom-nav-you-avatar skeleton-shimmer'; label = 'You'; }
          else return null;
          e.className = 'ui-btn ui-btn--plain ui-btn--md ui-btn--stack bottom-nav-item';
          e.setAttribute('data-ft-reserve', id);
          e.setAttribute('aria-hidden', 'true');
          e.tabIndex = -1;
          var s = d.createElement('span');
          s.className = 'ui-btn__icon';
          s.appendChild(inner);
          e.appendChild(s);
          var l = d.createElement('span');
          l.className = 'ui-btn__label bottom-nav-label';
          l.textContent = label;
          e.appendChild(l);
          return e;
        };
        var byId = {}, items = nav.querySelectorAll('.bottom-nav-item[data-nav]'), i, id, e;
        for (i = 0; i < items.length; i++) byId[items[i].getAttribute('data-nav')] = items[i];
        var order = [], seen = {};
        for (i = 0; i < last.length && i < 16; i++) {
          id = String(last[i]);
          if (seen[id]) continue;
          e = byId[id] || reserve(id);
          if (e) { order.push(e); seen[id] = 1; }
        }
        if (!order.length) return;
        for (id in byId) if (!seen[id]) byId[id].hidden = true;
        for (i = 0; i < order.length; i++) { order[i].hidden = false; nav.appendChild(order[i]); }
      } catch (_) { /* storage blocked / bad JSON: the static bar (the pre-L2 behaviour) */ }
    })();
  