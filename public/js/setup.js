'use strict';

/* global buildSortableTable */ // v1.159: the shared table component (common.js, loaded first)
/* global sidebarMoveAnchor, persistSidebarMoveByPath */ // v1.339 S2: the by-path sidebar persist (common.js, loaded first; not in eslint.config.js's list)
/* global ROTATE_LOG_KEY, installRotateDebug, uninstallRotateDebug */ // v1.355: the rotate debug log (common.js, loaded first)

// FileTube Setup/Settings page — registered VIEW MODULE (FR-1, T1).
//
// Extracted from setup.html's former inline <script> (byte-for-byte the same
// behavior) so it can be loaded like every other view script and registered
// with the SPA-lite router in common.js. `init(root)` is called both on a
// full page load (progressive-enhancement boot) and on an in-app swap into
// `/setup.html` — the identical code path either way. All listeners are
// registered through ONE per-view AbortController so `destroy()` removes
// them in a single call when the user navigates away (no leaks across
// swaps); the two recursive-`setTimeout` scan pollers check the same
// controller's `signal.aborted` before rescheduling, so a poll started on
// one visit can never keep running (or touch stale DOM) after the view has
// been torn down.

let configuredFolders = [];
let folderSettings = {}; // { "<path>": { name, hidden } }
// FR-4 (v1.19.0): the yt-dlp module's synthetic download-folder path(s), as
// surfaced by GET /api/config's additive, read-only `syntheticFolders`
// field -- lets renderFolders() disable that one row's remove button (see
// isSyntheticFolder() in common.js) without ever touching the server-side
// db.folders-exclusion invariant.
let syntheticFolders = [];
// v1.339 S2 (T-C1 / D2): the `configVersion` GET /api/config returned when
// loadConfig() last filled the folder form. The Save button POSTs it as
// `baseVersion`, so a Save built on a form another device has since outdated
// is refused (409) instead of replacing the newer folder config. null = none
// known: the form was never loaded from storage (the GET failed, or has not
// answered yet), so saveFolderConfig() refuses to POST at all - an admin always
// receives a configVersion, and a Save with no base would replace the stored
// folders with whatever the unloaded form holds (an empty list = every folder
// un-configured, then pruned by the scan the save fires).
let configBaseVersion = null;
// v1.339 r1 (W): the honest status a Save shows when no base is known.
const CONFIG_NOT_LOADED_MESSAGE = 'Could not load your folders - reload the page before saving';
let loadedDefaultView = null; // null until the /api/settings fetch resolves
// v1.38.0 Part A: book folders — an unordered set of paths (no per-folder
// display/hide/reorder), wired to the existing /api/books/config routes.
let bookFolders = [];
// v1.44: music folders — same unordered-set shape as book folders.
let musicFolders = [];
// v1.195: TV Shows folders — same unordered-set shape.
let tvFolders = [];
let controller = null;
// C4 remediation (v1.16.0): tracks pollScanStatus's one-shot post-scan
// redirect timer so destroy() can clear it outright (belt-and-suspenders on
// top of the in-callback `signal.aborted` re-check below -- see
// pollScanStatus).
let scanRedirectTimer = null;

// ---- HTML escape helper locally ----------------------------------------
function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// v1.157 (P3, crispness): a shape-matched skeleton for the configured-folder
// list -- N `.folder-item`-height shimmer cards (a title bar over a shorter
// meta bar, mirroring renderFolders' real row) reserved BEFORE /api/config
// resolves so the list does not paint empty then pop in on an in-app nav to
// Settings. Reuses the shared `.skeleton-shimmer`/`.skeleton-line` primitives.
function buildSetupFolderSkeleton(n) {
  const count = Number.isInteger(n) && n > 0 ? n : 0;
  let html = '';
  for (let i = 0; i < count; i++) {
    html += '<div class="folder-item" aria-hidden="true">'
      + '<span class="ui-reorder__handle"></span>'
      + '<div class="folder-item-body">'
      + '<div class="skeleton-shimmer skeleton-line skeleton-line-title"></div>'
      + '<div class="skeleton-shimmer skeleton-line folder-item-skeleton-meta"></div>'
      + '</div></div>';
  }
  return html;
}

// Load initial folders. Resolves true when the form was filled from storage,
// false when the GET failed (the form is then NOT savable: see below).
async function loadConfig() {
  // v1.157 (P3): reserve the folder list before the fetch so it never paints
  // empty-then-fills. renderFolders() (success) or the catch (error) replaces
  // the skeleton -- both reveal axes.
  const folderList = document.getElementById('folders-builder-list');
  if (folderList) folderList.innerHTML = buildSetupFolderSkeleton(3);
  try {
    const response = await fetch('/api/config');
    // v1.339 r1 (W): an error answer (a 500, a proxy page) is a FAILED load,
    // never "you have no folders" - it goes to the catch below instead of
    // filling the form with an empty list.
    if (!response || !response.ok) throw new Error('GET /api/config failed' + (response ? ' (' + response.status + ')' : ''));
    const data = await response.json();
    if (!data || !Array.isArray(data.folders)) throw new Error('GET /api/config returned no folder list');
    configuredFolders = data.folders;
    folderSettings = data.folderSettings || {};
    // v1.339 S2: the base the form is now built on (see configBaseVersion).
    configBaseVersion = typeof data.configVersion === 'string' ? data.configVersion : null;
    // v1.126 (gate WARNING): seed the shell folder-display map so the Feed-Hidden
    // row byline below can resolve renamed folders (this page owns its own config
    // fetch, so it must seed the common.js cache itself).
    if (typeof setFolderDisplayNames === 'function') setFolderDisplayNames(data.folderDisplayNames);
    syntheticFolders = data.syntheticFolders || [];
    renderFolders();
    renderSidebarFolders(configuredFolders, folderSettings);
    populateDefaultViewSelect();
    return true;
  } catch (err) {
    console.error('Failed to load configuration:', err);
    // v1.339 r1 (W): the form is no longer built on storage - drop the base
    // so a Save refuses instead of POSTing this form (an empty list after a
    // first-load failure) over the real folder config.
    configBaseVersion = null;
    // v1.157 (P3): clear the reserved skeleton on error so it never shimmers
    // forever (the reveal-once error axis) - replaced by an honest line, not
    // an empty list that reads as "no folders configured".
    if (folderList) {
      folderList.innerHTML = '';
      const note = document.createElement('div');
      note.className = 'config-load-error';
      note.textContent = CONFIG_NOT_LOADED_MESSAGE;
      folderList.appendChild(note);
    }
    return false;
  }
}

// ---- v1.77: the glyph pickers ---------------------------------------------
//
// Dean: "we have to add a little drop down in the settings menu for the
// folders. and for books and podcasts." Two pickers, two persistence postures,
// ONE option list - built here from the shared registry so a glyph added to the
// pool appears in both without a second edit (and cannot appear in one only).
//
// `includeDefault` is what separates them. A FOLDER always has a glyph and
// `folder` is a real, selectable pool member. A LIBRARY entry instead has a
// glyph it has always shipped with (Books' book, Music's play triangle), which
// is not a pool member - so its picker leads with a "Default" option that maps
// back to that shipped glyph, and choosing it is how a user undoes a change.
//
// Pure and exported: the option list is a decision, and it gets tested as one -
// but the DRAWN pickers are tested as rendered DOM, because a correct list that
// nothing renders is precisely the decision-vs-use trap.
function buildGlyphOptionsHtml(selected, includeDefault) {
  const opts = [];
  if (includeDefault) {
    // Absence, 'default' and garbage all mean the shipped glyph, so anything
    // that is not a real pool id selects this row.
    const isDefault = !GLYPH_POOL.some((g) => g.id === selected);
    opts.push(`<option value="default"${isDefault ? ' selected' : ''}>Default</option>`);
  }
  for (const g of GLYPH_POOL) {
    // A folder with no stored glyph shows Folder selected - that IS its glyph.
    const sel = includeDefault
      ? selected === g.id
      : (selected === g.id || (!GLYPH_POOL.some((x) => x.id === selected) && g.id === DEFAULT_FOLDER_GLYPH));
    opts.push(`<option value="${g.id}"${sel ? ' selected' : ''}>${escapeHtml(g.name)}</option>`);
  }
  return opts.join('');
}

// Render configured folder rows in wizard
// Sweep S8: the shared Remove control of every configured-folder row (a ui-btn icon
// button over the registry's close glyph; it was a U+00D7 text glyph) and its confirm.
const FOLDER_SELECT_CHEVRON = '<svg class="ui-icon ui-icon--md ui-select__chevron" aria-hidden="true"><use href="#i-expand_more"/></svg>';
function folderRemoveBtnHtml(folder, index) {
  return '<button type="button" class="ui-btn ui-btn--plain ui-btn--sm ui-btn--icon folder-remove-btn" data-index="' + index + '"'
    + ' data-path="' + escapeHtml(folder) + '" aria-label="Remove ' + escapeHtml(folder) + '" title="Remove folder">'
    + '<span class="ui-btn__icon"><svg class="ui-icon ui-icon--sm" aria-hidden="true"><use href="#i-close"/></svg></span></button>';
}
const FOLDER_REMOVE_COPY = {
  video: 'Its videos leave your library when you save (the files on disk are not touched), along with their watch progress and likes.',
  book: 'Its books leave the Books library when you save (the files on disk are not touched).',
  music: 'Its music leaves the Music library when you save (the files on disk are not touched).',
  tv: 'Its shows leave the Shows library when you save (the files on disk are not touched).',
};
function confirmFolderRemove(folder, kind) {
  return confirmDestructive({
    title: 'Remove this folder?',
    body: String(folder || '') + ' - ' + (FOLDER_REMOVE_COPY[kind] || FOLDER_REMOVE_COPY.video),
    confirmLabel: 'Remove folder',
  });
}

function renderFolders() {
  const container = document.getElementById('folders-builder-list');
  if (!container) return;
  if (configuredFolders.length === 0) {
    container.innerHTML = '<div class="empty-folders-msg">No folders configured yet. Add one above.</div>';
    return;
  }

  container.innerHTML = '';
  configuredFolders.forEach((folder, index) => {
    const s = folderSettings[folder] || {};
    const row = document.createElement('div');
    // Retire R3: a configured folder is a .folder-item card wearing the ui-reorder primitive
    // (its drag states and grip are ui.css's, shared with every reorder list).
    row.className = 'folder-item ui-reorder';
    // v1.76: no `draggable` attribute and no up/down buttons. The row is
    // wired to the shared POINTER-event gesture layer below, which is what
    // makes it draggable on a touch screen at all - native HTML5 drag (here
    // since v1.15.0) never fired on iOS, so this handle really was decoration
    // on Dean's phone. The handle is no longer aria-hidden either: it is now
    // the keyboard reorder control that replaces the deleted buttons.
    row.dataset.index = String(index);
    // Sweep S8: the row's controls are primitives (ui-field input, ui-select, two
    // ui-switch checkboxes, a ui-btn icon Remove); no inline styles. Every class and
    // data-index hook the listeners below key off is unchanged.
    row.innerHTML = `
      <span class="ui-reorder__handle" title="Drag to reorder"></span>
      <div class="folder-item-body">
        <div class="folder-path-text" title="${escapeHtml(folder)}">${escapeHtml(folder)}</div>
        <div class="folder-item-controls">
          <input type="text" class="ui-field__input folder-name-input" data-index="${index}" placeholder="Display name (optional)"
                 aria-label="Display name for ${escapeHtml(folder)}" value="${escapeHtml(s.name || '')}" />
          <label class="folder-item-opt">
            <span>Icon</span>
            <span class="ui-select"><select class="ui-select__native folder-glyph-select" data-index="${index}" aria-label="Icon for ${escapeHtml(folder)}">
              ${buildGlyphOptionsHtml(s.glyph, false)}
            </select>${FOLDER_SELECT_CHEVRON}</span>
          </label>
          <label class="folder-item-opt">
            <input type="checkbox" role="switch" class="ui-switch folder-hidden-check" data-index="${index}" ${s.hidden ? 'checked' : ''} /> <span>Hide from home</span>
          </label>
          <label class="folder-item-opt">
            <input type="checkbox" role="switch" class="ui-switch folder-hidden-sidebar-check" data-index="${index}" ${s.hiddenFromSidebar ? 'checked' : ''} /> <span>Hide from sidebar</span>
          </label>
        </div>
      </div>
      ${folderRemoveBtnHtml(folder, index)}
    `;
    container.appendChild(row);

    // FR-4 (v1.19.0): the synthetic download folder self-heals on the very
    // next GET /api/config no matter what the client does (see server.js) --
    // removing it accomplishes nothing durable, so disable (never hide -- the
    // row itself must still display) its remove button with a static,
    // explanatory tooltip instead of leaving a live-looking control that
    // silently does nothing. Set as DOM properties (not string-interpolated
    // into the innerHTML template above) so a disabled button dispatches no
    // click at all -- the remove handler below never runs for this row even
    // without its own defensive guard, which is added anyway (belt-and-
    // suspenders) in case a future change re-enables the control. The tooltip
    // text is a static literal (no dynamic/user data), so no innerHTML
    // interpolation of dynamic strings is introduced.
    if (isSyntheticFolder(folder, syntheticFolders)) {
      const removeBtn = row.querySelector('.folder-remove-btn');
      if (removeBtn) {
        removeBtn.disabled = true;
        removeBtn.title = "This is the auto-managed downloads folder — rename or reorder it here, but it can't be removed (disable the yt-dlp module to remove it).";
      }
    }
  });

  // v1.76: ONE drag-to-reorder gesture (pointer events - mouse, touch and
  // pen), replacing BOTH the up/down `.reorder-btn` buttons and the v1.15.0
  // native HTML5 DnD that never worked on a touch screen. Dean's report was
  // that the row only dragged "from a small portion of the card": native drag
  // never starts inside a text input, so the display-name field, both
  // checkboxes and the buttons were all dead zones. The whole row is the drag
  // surface now, minus its genuinely interactive children (the helper's
  // default ignore list), and a touch drag arms on a long press so the list
  // can still be scrolled with a finger.
  //
  // The persist posture is UNCHANGED and deliberately different from the
  // sidebar's: this list has a Save button, so a reorder only mutates
  // `configuredFolders` and Save persists it through POST /api/config. A drag
  // followed by no Save must persist nothing.
  const wireRows = (typeof wireReorderable === 'function')
    ? wireReorderable
    : (window.FileTube && window.FileTube.wireReorderable);
  wireRows(container, {
    rowSelector: '.ui-reorder',
    handleSelector: '.ui-reorder__handle',
    focusKey: 'setup-folders',
    // The box scrolls (and got taller this wave), so a drag near its edge
    // needs the list to come to the pointer.
    scrollContainer: container,
    labelOf: (i) => {
      const folder = configuredFolders[i];
      const s2 = folderSettings[folder] || {};
      return s2.name || (folder || '').split(/[\\/]/).pop() || folder;
    },
    onReorder: (from, to) => {
      configuredFolders = moveArrayItem(configuredFolders, from, to);
      renderFolders();
    },
    signal: controller.signal,
  });

  // Persist per-folder edits as they happen (keyed by path so row order doesn't matter)
  container.querySelectorAll('.folder-name-input').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const folder = configuredFolders[parseInt(e.target.dataset.index)];
      folderSettings[folder] = { ...(folderSettings[folder] || {}), name: e.target.value };
    }, { signal: controller.signal });
  });
  // v1.77 (Dean: "a little drop down in the settings menu for the folders").
  // Same posture as the name/hidden edits beside it: mutate folderSettings
  // keyed by PATH (so row order does not matter) and let the existing Save
  // button persist it through POST /api/config. No new persistence path.
  container.querySelectorAll('.folder-glyph-select').forEach(sel => {
    sel.addEventListener('change', (e) => {
      const folder = configuredFolders[parseInt(e.target.dataset.index)];
      folderSettings[folder] = { ...(folderSettings[folder] || {}), glyph: e.target.value };
      // Repaint the Setup page's own sidebar preview so the choice is visible
      // immediately - that preview is the only place on this page the glyph
      // actually renders, and a picker whose effect you cannot see until you
      // save and reload is the kind of thing Dean rightly calls out.
      renderSidebarFolders(configuredFolders, folderSettings);
    }, { signal: controller.signal });
  });
  container.querySelectorAll('.folder-hidden-check').forEach(chk => {
    chk.addEventListener('change', (e) => {
      const folder = configuredFolders[parseInt(e.target.dataset.index)];
      folderSettings[folder] = { ...(folderSettings[folder] || {}), hidden: e.target.checked };
    }, { signal: controller.signal });
  });
  // "Hide from sidebar" (v1.14.0 item 3) -- independent of "Hide from
  // home" above: omits the folder from the left sidebar/Playlists sheet
  // list only. The folder stays fully browsable via its direct
  // /?root=<path> link and keeps its own "Hide from home" behavior.
  container.querySelectorAll('.folder-hidden-sidebar-check').forEach(chk => {
    chk.addEventListener('change', (e) => {
      const folder = configuredFolders[parseInt(e.target.dataset.index)];
      folderSettings[folder] = { ...(folderSettings[folder] || {}), hiddenFromSidebar: e.target.checked };
    }, { signal: controller.signal });
  });

  // Add delete handlers. Sweep S8 (D4.8): Remove asks first (confirmFolderRemove); the
  // folder leaves this form only on yes, and nothing is persisted until Save, as before.
  container.querySelectorAll('.folder-remove-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const path = configuredFolders[parseInt(btn.dataset.index)];
      // FR-4 (v1.19.0): defensive guard, belt-and-suspenders alongside the
      // `disabled` DOM property set above (which already stops a click from
      // ever reaching this handler for the synthetic row) -- removing it
      // would accomplish nothing durable anyway (see server.js's synthetic-
      // folder self-heal), so never mutate state for it even if this handler
      // somehow ran.
      if (path === undefined || isSyntheticFolder(path, syntheticFolders)) return;
      if (!(await confirmFolderRemove(path, 'video'))) return;
      // The list may have been reordered while the dialog was open: remove by PATH.
      const at = configuredFolders.indexOf(path);
      if (at === -1) return;
      delete folderSettings[path];
      configuredFolders.splice(at, 1);
      renderFolders();
    }, { signal: controller.signal });
  });
}

// Helper to render sidebar list. A folder flagged hiddenFromSidebar
// (v1.14.0 item 3) is omitted here too -- the Setup page's own sidebar
// is the same left sidebar as everywhere else.
//
// Item 1 (v1.15.0): the sidebar has no Save button (unlike the wizard
// list above), so a drag-and-drop reorder here persists IMMEDIATELY via
// POST /api/config. v1.339 S2 (T-C1): the drop becomes a path-anchored move
// (sidebarMoveAnchor) that common.js's persistSidebarMoveByPath replays onto
// a FRESH GET of the config (rebuildFullFolderOrder keeps hidden-from-sidebar
// and synthetic folders at their absolute positions) and POSTs with the fresh
// folderSettings and `baseVersion`, one retry on a 409 - never the lists this
// page loaded (nor the wizard form's unsaved edits). The full config is then
// reloaded so the synthetic Downloads folder's GET-time position splice is
// reflected everywhere (wizard list + sidebar).
function renderSidebarFolders(folders, settings = {}) {
  const sidebarContainer = document.getElementById('sidebar-folders-list');
  if (!sidebarContainer) return;
  const visible = visibleSidebarFolders(folders, settings, syntheticFolders); // v1.73.1: the hard Downloads entry owns the sidebar surface
  if (visible.length === 0) {
    sidebarContainer.innerHTML = '<div style="padding: 6px 24px; font-style: italic; color: var(--ink-2);">None</div>';
    // v1.33.1 (Dean): count-gated Liked entry, same shared helper as every
    // other sidebar surface (prepends without touching siblings).
    applyLikedSidebarEntry(sidebarContainer);
    return;
  }
  sidebarContainer.innerHTML = visible.map((f, index) => {
    const base = f.split(/[\\/]/).pop() || f;
    const label = (settings[f] && settings[f].name) || base;
    const glyphClass = resolveFolderGlyphClass(settings[f] && settings[f].glyph); // v1.77
    return `<a href="/?root=${encodeURIComponent(f)}" class="sidebar-item" data-index="${index}" title="${escapeHtml(f)}"><i class="${glyphClass}"></i> ${escapeHtml(label)}</a>`;
  }).join('');
  applyLikedSidebarEntry(sidebarContainer); // v1.33.1: see above

  // v1.76: the shared POINTER gesture layer, replacing this file's second
  // copy of the native HTML5 DnD wiring. Same row selector, so the injected
  // Liked entry is still not a drag target; no `handleSelector`, so these
  // link rows drag whole and keep their normal arrow-key focus behaviour
  // (see main.js's identical sidebar for the full rationale).
  //
  // The sidebar has no Save button of its own (unlike the wizard list
  // above), so a drop persists immediately - v1.339 S2: by path onto the
  // FRESH config (see the header above) - then reloads the whole config so
  // the synthetic Downloads folder's GET-time position splice is reflected
  // in BOTH lists, whatever the outcome (saved, refused, or failed).
  const wireRows = (typeof wireReorderable === 'function')
    ? wireReorderable
    : (window.FileTube && window.FileTube.wireReorderable);
  wireRows(sidebarContainer, {
    rowSelector: '.sidebar-item[data-index]',
    scrollContainer: document.getElementById('sidebar'),
    onReorder: async (fromIndex, toIndex) => {
      const move = sidebarMoveAnchor(visible, fromIndex, toIndex);
      if (!move) return;
      const outcome = await persistSidebarMoveByPath(move);
      // Re-render from storage on every outcome (a refused or failed drop
      // must not leave the stale list on screen); loadConfig re-reads it and
      // re-seeds configBaseVersion with it.
      if (outcome.config) await loadConfig();
    },
    signal: controller.signal,
  });
}

// ---- Default landing view (v1.14.0 item 4) -----------------------------
// Populates the "Most recent" + one-per-configured-folder <select> and,
// once known, applies the currently saved db.settings.defaultView value.
// Called from BOTH loadConfig() (once configuredFolders/folderSettings
// are known) and loadAutomationSettings() (once the saved value is
// known) -- whichever resolves LAST ends up with both pieces of data and
// converges on the correct final state, regardless of fetch ordering.
function populateDefaultViewSelect() {
  const select = document.getElementById('default-view-select');
  if (!select) return;
  const options = ['<option value="">Most recent</option>'].concat(
    configuredFolders.map(f => {
      const base = f.split(/[\\/]/).pop() || f;
      // v1.73.1 (Dean's device find): the synthetic ytdlp folder is the
      // "Downloads" library everywhere else now - the picker names it the
      // same instead of leaking the raw directory basename. The VALUE
      // stays the path (the saved defaultView contract is unchanged, so
      // an existing selection keeps working).
      // Slim-gate S1: a CUSTOM rename (Setup still advertises it, the
      // server persists it, every other surface displays it) wins; only
      // the un-renamed synthetic folder defaults to "Downloads" instead
      // of leaking the raw directory basename.
      const label = isSyntheticFolder(f, syntheticFolders)
        ? ((folderSettings[f] && folderSettings[f].name) || 'Downloads')
        : ((folderSettings[f] && folderSettings[f].name) || base);
      return `<option value="${escapeHtml(f)}">${escapeHtml(label)}</option>`;
    })
  );
  select.innerHTML = options.join('');
  if (loadedDefaultView !== null) select.value = loadedDefaultView;
}

// FR-3 (v1.18.0): builds the "…: name1, name2 +K more" suffix appended after
// the existing "Converting N file(s) in the background" message, from the
// (bounded) `transcodeNames`/`transcodeOverflow` fields GET /api/scan-status
// now returns. Pure/extractable so it's unit-testable without a DOM/fetch --
// returns '' (no suffix) when there are no names to show, so a stale/older
// response shape (missing transcodeNames) degrades to the pre-FR-3 message
// rather than throwing.
function transcodeNamesSuffix(s) {
  if (!Array.isArray(s.transcodeNames) || s.transcodeNames.length === 0) return '';
  let suffix = `: ${s.transcodeNames.join(', ')}`;
  if (s.transcodeOverflow > 0) suffix += ` +${s.transcodeOverflow} more`;
  return suffix;
}

// Poll the server's scan status and report live progress until the scan finishes.
function pollScanStatus(statusText) {
  if (!controller || controller.signal.aborted) return; // view torn down -- stop the chain
  fetch('/api/scan-status')
    .then((r) => r.json())
    .then((s) => {
      if (!controller || controller.signal.aborted) return;
      if (s.scanning) {
        let msg = `Scanning library… ${s.fileCount} file(s) found so far`;
        if (s.transcoding > 0) msg += ` Converting ${s.transcoding} file(s) in the background${transcodeNamesSuffix(s)}`;
        // v1.55 Track C: the shared feedback system replaces the ad-hoc
        // style.color juggling everywhere in this file.
        setActionStatus(statusText, msg, 'busy');
        setTimeout(() => pollScanStatus(statusText), 1000);
      } else {
        let msg = `Scan complete — ${s.fileCount} file(s) across ${s.folderCount} folder(s).`;
        if (s.transcoding > 0) msg += ` Converting ${s.transcoding} file(s) in the background${transcodeNamesSuffix(s)}`;
        setActionStatus(statusText, msg);
        // C4 remediation (v1.16.0): re-check `signal.aborted` INSIDE the
        // timeout callback, not just before arming it -- the user can
        // navigate away in-app during this 1.8s window (this view's own
        // destroy() runs on that navigation), and without this guard the
        // callback fired anyway and force-navigated back to '/' regardless
        // of wherever the user had since gone. Matches
        // pollAutomationScanStatus's guard pattern above. Also tracked in
        // `scanRedirectTimer` so destroy() can clear it outright.
        scanRedirectTimer = setTimeout(() => {
          scanRedirectTimer = null;
          if (!controller || controller.signal.aborted) return;
          if (window.FileTube && typeof window.FileTube.navigate === 'function') window.FileTube.navigate('/');
          else window.location.href = '/';
        }, 1800);
      }
    })
    .catch(() => {
      if (!controller || controller.signal.aborted) return;
      // C4 remediation: same re-check + tracking as the terminal branch above.
      scanRedirectTimer = setTimeout(() => {
        scanRedirectTimer = null;
        if (!controller || controller.signal.aborted) return;
        if (window.FileTube && typeof window.FileTube.navigate === 'function') window.FileTube.navigate('/');
        else window.location.href = '/';
      }, 1500);
    });
}

// Retire R3: the Settings choice lists (era and icon set in Appearance, Music skin in Mobile player) are grouped ui-lists of
// button.ui-row radios (setup.html gives each host role=radiogroup). The picked row carries a
// trailing check in ink (D4.6, F46) - no red border and no card - and aria-checked; the
// option's name is the title and its blurb the meta line, which wraps in these lists
// (style.css .setup-choice-list). `attrs` is the option's data-* hook; every string passed in
// is a static registry literal (no user input), as the cards it replaces were.
const CHOICE_CHECK_ICON = '<svg class="ui-icon ui-icon--md" aria-hidden="true"><use href="#i-check"/></svg>';
function choiceRowHtml(o) {
  return '<button type="button" class="ui-row ui-row--default setup-choice" role="radio" aria-checked="' + (o.on ? 'true' : 'false') + '" ' + o.attrs + '>'
    + '<span class="ui-row__lead"></span>'
    + '<span class="ui-row__media">' + (o.media || '') + '</span>'
    + '<span class="ui-row__body"><span class="ui-row__title">' + o.title + '</span>'
    + (o.meta ? '<span class="ui-row__meta">' + o.meta + '</span>' : '') + '</span>'
    + '<span class="ui-row__aside"></span>'
    + '<span class="ui-row__actions">' + (o.on ? CHOICE_CHECK_ICON : '') + '</span>'
    + '</button>';
}

// Appearance (era theme) picker — THEME_REGISTRY/setTheme come from common.js
function renderThemePicker() {
  const container = document.getElementById('theme-picker');
  if (!container) return;
  const active = document.documentElement.getAttribute('data-theme');
  container.innerHTML = THEME_REGISTRY.map(t => choiceRowHtml({
    on: t.id === active,
    attrs: `data-era="${t.id}"`,
    media: `<span class="theme-swatch"><span style="--swatch:${t.swatch[0]}"></span><span style="--swatch:${t.swatch[1]}"></span></span>`,
    title: `${t.name} <span class="theme-choice-year">${t.year}</span>`,
    meta: t.blurb,
  })).join('');
  container.querySelectorAll('.setup-choice').forEach(btn => {
    btn.addEventListener('click', () => {
      setTheme(btn.dataset.era);   // applies + persists immediately, no Save step
      renderThemePicker();          // re-check the active row
    }, { signal: controller.signal });
  });
}

// Icons picker — ICON_SET_REGISTRY/setIconSet come from common.js. Mirrors
// renderThemePicker() above (no Save step, re-highlight on click). The
// active card is the raw STORED pref (never data-icons, which never holds
// 'auto'), defaulting to 'outlined' when unset.
function renderIconPicker() {
  const container = document.getElementById('icon-picker');
  // v1.26.4 (found while writing the jsdom shell smoke-test, test/
  // integration/shell-smoke.test.js): `container` can exist WITHOUT this
  // module's own `controller` yet being set. common.js's `applyIconSet()`
  // calls this function (feature-detected, `typeof renderIconPicker ===
  // 'function'`) from its OWN `initIconSet()`, which runs EARLY in
  // common.js's single `DOMContentLoaded` handler -- BEFORE `bootRouter()`
  // (called later in that same handler) ever invokes THIS module's own
  // `init()`, which is what actually sets `controller`. On a fresh direct
  // load of /setup.html, `#icon-picker` is already present in the
  // server-rendered markup, so that early call used to reach
  // `controller.signal` while `controller` was still `null`, throwing and
  // aborting the REST of common.js's DOMContentLoaded handler entirely
  // (menu-toggle wiring, click interception, bootRouter() itself, etc. --
  // everything queued after the throw point never ran). Bailing here is
  // safe and lossless: this module's own `init()` (a few lines later, same
  // tick) unconditionally calls `renderIconPicker()` again once `controller`
  // is set, which fully (re)builds the picker and wires its click handlers
  // -- so the picker still ends up correct; only the earlier, premature
  // attempt is now skipped instead of crashing.
  if (!container || !controller) return;
  let pref = null;
  try { pref = localStorage.getItem('ft-icons'); } catch (_) { /* fall through to default */ }
  pref = migrateIconPref(pref); // a stored retired set (emoji) highlights its replacement (D2.6)
  const active = (pref === 'auto' || ICON_SETS.includes(pref)) ? pref : 'outlined';
  container.innerHTML = ICON_SET_REGISTRY.map(s => choiceRowHtml({
    on: s.id === active, attrs: `data-icons-pref="${s.id}"`, title: s.name, meta: s.blurb,
  })).join('');
  container.querySelectorAll('.setup-choice').forEach(btn => {
    btn.addEventListener('click', () => {
      // Applies + persists immediately (no Save). setIconSet -> applyIconSet
      // already re-renders this picker (feature-detected), so the highlight
      // refreshes without a second renderIconPicker() call here.
      setIconSet(btn.dataset.iconsPref);
    }, { signal: controller.signal });
  });
}

// v1.230 (Dean): the mobile Music-player SKIN picker - the per-device appearance
// control moved here from the account menu (it was unreliable there: the menu
// builds once, and only some shells loaded the skins module). Mirrors
// renderIconPicker (no Save, re-highlight on click). Source of truth is
// FileTubeMusicSkins (now loaded on every app shell); the skin labels are static
// registry strings (no user input, so no escaping needed, like the icon cards).
// Bails cleanly if the module is somehow absent, leaving the section empty.
const MUSIC_SKIN_BLURB = {
  apple: 'Big cover art on a blurred backdrop, minimal controls.',
  spotify: 'Dark, with a green play button and your up-next queue.',
  ipod: 'Retro brushed-metal, framed cover, classic track list.',
  'ipod-black': 'Space-black brushed metal, same classic click wheel.',
  'ipod-matte': 'Matte graphite metal, top-lit, with a dark click wheel.',
  'ipod-red': 'Satin red metal, a white click wheel and a red center.',
  'ipod-silver': 'Brushed aluminum lit from the side, a light grey wheel.',
  'ipod-encore': 'Glossy black with a red click wheel, a black center.',
  'ipod-blue': 'Anodized teal-blue with blue lettering on the wheel.',
  'ipod-green': 'Anodized green with green lettering on the wheel.',
  'ipod-pink': 'Anodized rose pink with pink lettering on the wheel.',
  'ipod-gold': 'Pale anodized champagne gold with grey lettering on the wheel.',
  'ipod-frost': 'Cool brushed silver with grey lettering and a grey center.',
  'ipod-sky': 'Pale anodized sky blue with grey lettering on the wheel.',
  'ipod-olive': 'Anodized yellow-green with grey lettering on the wheel.',
  'ipod-blush': 'Pale anodized blush pink with grey lettering on the wheel.',
  'ipod-2004': 'Crisp cool white with a grey wheel and light lettering.',
  'ipod-charcoal': 'Charcoal anodized metal, a near-black wheel, white lettering.',
  'ipod-violet': 'Bright anodized violet, a white wheel and a violet center.',
  'ipod-yellow': 'Sunny anodized yellow, a white wheel and a yellow center.',
  'ipod-lime': 'Zesty anodized lime, a white wheel and a lime center.',
  'ipod-cobalt': 'Vivid anodized cobalt blue, a white wheel and a blue center.',
  'ipod-magenta': 'Hot anodized magenta, a white wheel and a magenta center.',
  'ipod-raspberry': 'Deep anodized raspberry, a white wheel and a pink center.',
  'ipod-nano3-silver': 'Anodized silver, a white wheel and a silver center.',
  'ipod-nano3-blue': 'Anodized blue, a white wheel and a blue center.',
  'ipod-nano3-green': 'Anodized green, a white wheel and a green center.',
  'ipod-nano3-red': 'Anodized red, a white wheel and a red center.',
  'ipod-nano4-blue': 'Anodized blue, a white wheel and a blue center.',
  'ipod-nano4-orange': 'Anodized orange, a white wheel and a orange center.',
  'ipod-nano5-green': 'Anodized green, a white wheel and a green center.',
  'ipod-nano5-orange': 'Anodized orange, a white wheel and a orange center.',
  'ipod-nano5-pink': 'Anodized pink, a white wheel and a pink center.',
  'ipod-nano6-green': 'Anodized green, a dark wheel and a green center.',
  'ipod-nano6-orange': 'Anodized orange, a dark wheel and a orange center.',
  'ipod-nano6-pink': 'Anodized pink, a dark wheel and a pink center.',
  'ipod-nano7-pink': 'Anodized pink, a white wheel and a pink center.',
  'ipod-nano7-yellow': 'Anodized yellow, a white wheel and a yellow center.',
  'ipod-nano7-green': 'Anodized green, a white wheel and a green center.',
  'ipod-nano7-purple': 'Anodized purple, a white wheel and a purple center.',
  'ipod-nano7-slate': 'Anodized slate, a dark wheel and a slate center.',
  'ipod-nano7-red': 'Anodized red, a white wheel and a red center.',
  'ipod-nano7-spacegray': 'Anodized space gray, a dark wheel and a space gray center.',
  'ipod-nano7-blue': 'Anodized blue, a white wheel and a blue center.',
  'ipod-nano7-gold': 'Anodized gold, a white wheel and a gold center.',
  'ipod-shuffle2-purple': 'Anodized purple, a tonal purple wheel with pale lettering.',
  'ipod-shuffle2-green': 'Anodized green, a tonal green wheel with pale lettering.',
  'ipod-shuffle2-gold': 'Anodized gold, a tonal gold wheel with pale lettering.',
  'ipod-shuffle3-pink': 'Anodized pink, a tonal pink wheel with pale lettering.',
  'ipod-shuffle3-blue': 'Anodized blue, a tonal blue wheel with pale lettering.',
  'ipod-shuffle4-blue': 'Anodized blue, a tonal blue wheel with pale lettering.',
  'ipod-mini2-silver': 'Anodized silver, a grey wheel with grey lettering and center.',
  'ipod-shuffle1-white': 'Anodized white, a tonal white wheel with pale lettering.',
  'ipod-shuffle2-silver': 'Anodized silver, a tonal silver wheel with pale lettering.',
  'ipod-shuffle2-pink': 'Anodized pink, a tonal pink wheel with pale lettering.',
  'ipod-shuffle2-green-2007': 'Anodized green, a tonal green wheel with pale lettering.',
  'ipod-shuffle2-blue': 'Anodized blue, a tonal blue wheel with pale lettering.',
  'ipod-shuffle2-orange': 'Anodized orange, a tonal orange wheel with pale lettering.',
  'ipod-shuffle2-teal': 'Anodized teal, a tonal teal wheel with pale lettering.',
  'ipod-shuffle2-red': 'Anodized red, a tonal red wheel with pale lettering.',
  'ipod-shuffle2-lightgreen': 'Anodized light green, a tonal light green wheel with pale lettering.',
  'ipod-shuffle2-blue-2008': 'Anodized blue, a tonal blue wheel with pale lettering.',
  'ipod-shuffle2-red-2008': 'Anodized red, a tonal red wheel with pale lettering.',
  'ipod-shuffle2-pink-2008': 'Anodized pink, a tonal pink wheel with pale lettering.',
  'ipod-shuffle3-silver': 'Anodized silver, a tonal silver wheel with pale lettering.',
  'ipod-shuffle3-black': 'Anodized black, a tonal black wheel with pale lettering.',
  'ipod-shuffle3-green': 'Anodized green, a tonal green wheel with pale lettering.',
  'ipod-shuffle3-stainlesssteel': 'Anodized stainless steel, a tonal stainless steel wheel with pale lettering.',
  'ipod-shuffle4-silver': 'Anodized silver, a tonal silver wheel with pale lettering.',
  'ipod-shuffle4-green': 'Anodized green, a tonal green wheel with pale lettering.',
  'ipod-shuffle4-orange': 'Anodized orange, a tonal orange wheel with pale lettering.',
  'ipod-shuffle4-pink': 'Anodized pink, a tonal pink wheel with pale lettering.',
  'ipod-shuffle4-pink-2012': 'Anodized pink, a tonal pink wheel with pale lettering.',
  'ipod-shuffle4-yellow': 'Anodized yellow, a tonal yellow wheel with pale lettering.',
  'ipod-shuffle4-blue-2012': 'Anodized blue, a tonal blue wheel with pale lettering.',
  'ipod-shuffle4-green-2012': 'Anodized green, a tonal green wheel with pale lettering.',
  'ipod-shuffle4-purple': 'Anodized purple, a tonal purple wheel with pale lettering.',
  'ipod-shuffle4-silver-2012': 'Anodized silver, a tonal silver wheel with pale lettering.',
  'ipod-shuffle4-slate': 'Anodized slate, a tonal slate wheel with pale lettering.',
  'ipod-shuffle4-red': 'Anodized red, a tonal red wheel with pale lettering.',
  'ipod-shuffle4-spacegray': 'Anodized space gray, a tonal space gray wheel with pale lettering.',
  'ipod-shuffle4-gold': 'Anodized gold, a tonal gold wheel with pale lettering.',
  'ipod-shuffle4-spacegray-2015': 'Anodized space gray, a tonal space gray wheel with pale lettering.',
  'ipod-shuffle4-blue-2015': 'Anodized blue, a tonal blue wheel with pale lettering.',
  'ipod-shuffle4-pink-2015': 'Anodized pink, a tonal pink wheel with pale lettering.',
  'ipod-shuffle4-red-2015': 'Anodized red, a tonal red wheel with pale lettering.',
  'ipod-nano1-black': 'Anodized black, a dark wheel and a black center.',
  'ipod-nano1-white': 'Anodized white, a white wheel and a white center.',
  'ipod-nano2-silver': 'Anodized silver, a white wheel and a silver center.',
  'ipod-nano2-black': 'Anodized black, a dark wheel and a black center.',
  'ipod-nano3-black': 'Anodized black, a dark wheel and a black center.',
  'ipod-nano4-silver': 'Anodized silver, a white wheel and a silver center.',
  'ipod-nano4-green': 'Anodized green, a white wheel and a green center.',
  'ipod-nano4-pink': 'Anodized pink, a white wheel and a pink center.',
  'ipod-nano4-black': 'Anodized black, a white wheel and a black center.',
  'ipod-nano4-red': 'Anodized red, a white wheel and a red center.',
  'ipod-nano5-silver': 'Anodized silver, a white wheel and a silver center.',
  'ipod-nano5-blue': 'Anodized blue, a white wheel and a blue center.',
  'ipod-nano5-purple': 'Anodized purple, a white wheel and a purple center.',
  'ipod-nano5-yellow': 'Anodized yellow, a white wheel and a yellow center.',
  'ipod-nano5-black': 'Anodized black, a white wheel and a black center.',
  'ipod-nano5-red': 'Anodized red, a white wheel and a red center.',
  'ipod-nano6-silver': 'Anodized silver, a dark wheel and a silver center.',
  'ipod-nano6-graphite': 'Anodized graphite, a dark wheel and a graphite center.',
  'ipod-nano6-blue': 'Anodized blue, a dark wheel and a blue center.',
  'ipod-nano6-red': 'Anodized red, a dark wheel and a red center.',
  'ipod-nano7-blue-2012': 'Anodized blue, a white wheel and a blue center.',
  'ipod-nano7-silver': 'Anodized silver, a white wheel and a silver center.',
  'ipod-nano7-spacegray-2015': 'Anodized space gray, a dark wheel and a space gray center.',
  'ipod-nano7-pink-2015': 'Anodized pink, a white wheel and a pink center.',
  'ipod-nano7-red-2015': 'Anodized red, a white wheel and a red center.',
  'ipod-touch1-black': 'Anodized black, a dark wheel and a black center.',
  'ipod-touch4-black': 'Anodized black, a dark wheel and a black center.',
  'ipod-touch4-white': 'Anodized white, a white wheel and a white center.',
  'ipod-touch5-blackandslate': 'Anodized black and slate, a dark wheel and a black and slate center.',
  'ipod-touch5-whiteandsilver': 'Anodized white and silver, a white wheel and a white and silver center.',
  'ipod-touch5-pink': 'Anodized pink, a white wheel and a pink center.',
  'ipod-touch5-yellow': 'Anodized yellow, a white wheel and a yellow center.',
  'ipod-touch5-blue': 'Anodized blue, a white wheel and a blue center.',
  'ipod-touch5-red': 'Anodized red, a white wheel and a red center.',
  'ipod-touch5-spacegray': 'Anodized space gray, a white wheel and a space gray center.',
  'ipod-touch6-blue': 'Anodized blue, a white wheel and a blue center.',
  'ipod-touch6-silver': 'Anodized silver, a white wheel and a silver center.',
  'ipod-touch6-gold': 'Anodized gold, a white wheel and a gold center.',
  'ipod-touch6-spacegray': 'Anodized space gray, a dark wheel and a space gray center.',
  'ipod-touch6-pink': 'Anodized pink, a white wheel and a pink center.',
  'ipod-touch6-red': 'Anodized red, a white wheel and a red center.',
  'ipod-custom5-transparent': 'A clear shell: frosted plastic over a real circuit board, a white wheel.',
  'ipod-custom5-transparent-black': 'The same clear shell over the same board, with a black wheel.',
  'ipod-custom5-transparent-coil': 'The same clear shell with the wheel taken off, so its flex ring and a glass dome show.',
  'ipod-original': 'The first one: a button ring, a grey screen, a wheel that turns.',
};
// v1.344 (W5, Dean): the picker is a PREVIEW GRID - every skin/colorway is a small static thumbnail
// (pure CSS on the colorway's own role tokens: no player, no image request), grouped by the registry's
// families; a tap applies it. Every option is kept (the blurb rides on the tile's accessible name).
function skinSwatchClasses(s) {
  return 'skin-swatch mms-' + s.id + (s.base ? ' mms-' + s.base : '') + (s.look ? ' mms-look-' + s.look : '');
}
let musicSkinFilter = '';
function applyMusicSkinFilter(container) {
  const q = musicSkinFilter.trim().toLowerCase();
  container.querySelectorAll('.skin-family').forEach((fam) => {
    const famName = (fam.getAttribute('aria-label') || '').toLowerCase();
    let any = false;
    fam.querySelectorAll('.skin-tile').forEach((t) => {
      const hit = !q || famName.indexOf(q) !== -1 || (t.getAttribute('aria-label') || '').toLowerCase().indexOf(q) !== -1;
      t.hidden = !hit;
      if (hit) any = true;
    });
    fam.hidden = !any;
  });
}
function renderMusicSkinPicker() {
  const container = document.getElementById('music-skin-picker');
  if (!container || !controller) return; // same premature-call guard as renderIconPicker
  const skins = (typeof window !== 'undefined') && window.FileTubeMusicSkins;
  if (!skins || typeof skins.activeSkinId !== 'function') { container.innerHTML = ''; return; }
  const active = skins.activeSkinId();
  container.innerHTML = skins.skinFamilies().map((fam) => {
    const tiles = fam.ids.map((id) => {
      const s = skins.skinById(id);
      const name = (s && s.line) ? skins.colorwayLabel(id) : fam.label;
      const blurb = MUSIC_SKIN_BLURB[id] || '';
      const on = id === active;
      return `<button type="button" class="ui-tile skin-tile${on ? ' is-on' : ''}" role="radio" aria-checked="${on ? 'true' : 'false'}" aria-label="${escStickerHtml((s && s.label ? s.label : id) + (blurb ? ': ' + blurb : ''))}" title="${escStickerHtml(blurb)}" data-skin-pref="${id}">`
        + `<span class="${skinSwatchClasses(s || { id })}" aria-hidden="true"></span><span class="skin-tile-name">${escStickerHtml(name)}</span></button>`;
    }).join('');
    return `<div class="skin-family" role="group" aria-label="${escStickerHtml(fam.label)}"><h4 class="skin-family-name">${escStickerHtml(fam.label)}</h4><div class="skin-grid">${tiles}</div></div>`;
  }).join('');
  applyMusicSkinFilter(container);
  const filterInput = document.getElementById('music-skin-filter');
  if (filterInput) filterInput.oninput = () => { musicSkinFilter = filterInput.value; applyMusicSkinFilter(container); };
  container.querySelectorAll('.skin-tile').forEach((btn) => {
    btn.addEventListener('click', () => {
      skins.setActiveSkin(btn.dataset.skinPref); // persists ft-music-skin (per-device)
      renderMusicSkinPicker();                   // re-mark the active tile
    }, { signal: controller.signal });
  });
}

// v1.238 (Dean): the player "sticker" icon picker - the little logo in the corner of the
// Music skins that opens the speed/loop/skin menu (music.js). Three kinds, mirroring the
// music.js resolver: 'logo' (the FileTube favicon, the default), 'emoji' (a curated gallery
// OR any typed emoji), and 'custom' (an uploaded image, per-USER via /api/me/sticker, T1).
// The logo/emoji choice is per-DEVICE (localStorage ft-sticker, same class as the skin
// choice); a custom image lives server-side. Escapes every emoji it renders (user input).
const STICKER_PREF_KEY = 'ft-sticker';
const STICKER_EMOJI_PRESETS = ['🎵', '🎧', '💿', '🎸', '🎹', '🎤', '📻', '🔊'];
function readStickerPref() {
  try {
    const raw = localStorage.getItem(STICKER_PREF_KEY);
    if (!raw) return { kind: 'logo' };
    const o = JSON.parse(raw);
    if (o && (o.kind === 'logo' || o.kind === 'emoji' || o.kind === 'custom')) return o;
  } catch (_) { /* private mode / bad json -> default */ }
  return { kind: 'logo' };
}
function writeStickerPref(obj) {
  try { localStorage.setItem(STICKER_PREF_KEY, JSON.stringify(obj)); } catch (_) { /* storage off */ }
}
// v1.241: MERGE a patch into the stored pref so a size/tilt change preserves kind/value and a
// kind change preserves size/tilt (JSON drops any explicit `undefined`). Mirrors music.js's
// ft-sticker shape {kind,value?,v?,size?,tilt?}.
function mergeStickerPref(patch) { writeStickerPref(Object.assign({}, readStickerPref(), patch)); }
const STICKER_SIZES = [['default', 'Default'], ['2x', '2x'], ['3x', '3x']]; // v1.243: 5x removed (overlapped the wheel)
const STICKER_TILTS = [['straight', 'Straight'], ['left', 'Left'], ['right', 'Right']];
function escStickerHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
async function renderStickerPicker() {
  const container = document.getElementById('sticker-picker');
  if (!container || !controller) return;
  const pref = readStickerPref();
  // Probe whether a custom image is on the server (independent of the current choice).
  let hasCustom = false;
  try { hasCustom = (await fetch('/api/me/sticker', { method: 'GET' })).ok; } catch (_) { hasCustom = false; }
  const isActive = (kind, value) => pref.kind === kind && (kind !== 'emoji' || pref.value === value);
  // Retire R3: every sticker option is a ui-chip filter (aria-pressed; the picked one wears the
  // chip's inverted ON ground, never a red border): the logo and your image carry a small preview
  // before their name, an emoji preset is the emoji itself.
  const chip = (pressed, attrs, inner, label) => `<button type="button" class="ui-chip ui-chip--filter sticker-card" aria-pressed="${pressed ? 'true' : 'false'}"${label ? ` aria-label="${label}"` : ''} ${attrs}>${inner}</button>`;
  const cards = [];
  cards.push(chip(isActive('logo'), 'data-sticker-kind="logo"',
    '<span class="sticker-card-ic"><img src="/favicon.svg" alt="" /></span><span>FileTube logo</span>'));
  STICKER_EMOJI_PRESETS.forEach((em) => {
    cards.push(chip(isActive('emoji', em), `data-sticker-kind="emoji" data-sticker-emoji="${escStickerHtml(em)}"`,
      `<span class="sticker-card-emoji">${escStickerHtml(em)}</span>`, 'Emoji ' + escStickerHtml(em)));
  });
  if (hasCustom) {
    cards.push(chip(isActive('custom'), 'data-sticker-kind="custom"',
      `<span class="sticker-card-ic"><img src="/api/me/sticker?v=${encodeURIComponent(pref.v || Date.now())}" alt="" /></span><span>Your image</span>`));
  }
  container.innerHTML = `<div class="sticker-cards" role="group" aria-label="Sticker">${cards.join('')}</div>
    <div class="sticker-emoji-bar">
      <input type="text" id="sticker-emoji-input" class="ui-field__input sticker-emoji-input" maxlength="8" placeholder="Any emoji" aria-label="Custom emoji" />
      <button type="button" class="ui-btn ui-btn--secondary ui-btn--md" id="sticker-emoji-set">Use emoji</button>
    </div>
    <div class="action-bar">
      <button type="button" class="ui-btn ui-btn--secondary ui-btn--md" id="sticker-upload-btn">Upload image…</button>
      <button type="button" class="ui-btn ui-btn--danger ui-btn--md" id="sticker-remove-custom"${hasCustom ? '' : ' hidden'}>Remove your image</button>
    </div>
    <div class="sticker-opt"><span class="ui-field__label">Size</span><span data-sticker-seg="size"></span></div>
    <div class="sticker-opt"><span class="ui-field__label">Tilt</span><span data-sticker-seg="tilt"></span></div>`;
  // Sweep S8: Size and Tilt are ui.segmented controls (were theme-card chips). Each item keeps
  // its data-sticker-size / data-sticker-tilt hook; a pick merges the pref and re-renders.
  const u = settingsUi();
  [['size', STICKER_SIZES, pref.size || 'default', 'Sticker size'], ['tilt', STICKER_TILTS, pref.tilt || 'left', 'Sticker tilt']].forEach(([key, opts, cur, label]) => {
    const host = container.querySelector('[data-sticker-seg="' + key + '"]');
    if (!host || !u || typeof u.segmented !== 'function') return;
    const seg = u.segmented({
      label, value: cur, options: opts.map(([v, l]) => ({ value: v, label: l })),
      onChange: (v) => { mergeStickerPref({ [key]: v }); renderStickerPicker(); },
    });
    seg.querySelectorAll('.ui-segmented__item').forEach((b) => b.setAttribute('data-sticker-' + key, b.getAttribute('data-value')));
    host.replaceWith(seg);
  });
  const sig = { signal: controller.signal };
  container.querySelectorAll('.sticker-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.stickerKind;
      // merge so the chosen size/tilt survive a kind change (explicit undefined clears the
      // fields that don't apply to the new kind).
      if (kind === 'emoji') mergeStickerPref({ kind: 'emoji', value: btn.dataset.stickerEmoji, v: undefined });
      else if (kind === 'custom') mergeStickerPref({ kind: 'custom', value: undefined, v: Date.now() });
      else mergeStickerPref({ kind: 'logo', value: undefined, v: undefined });
      renderStickerPicker();
    }, sig);
  });
  const emojiSet = document.getElementById('sticker-emoji-set');
  const emojiInput = document.getElementById('sticker-emoji-input');
  if (emojiSet && emojiInput) emojiSet.addEventListener('click', () => {
    const v = (emojiInput.value || '').trim();
    if (!v) return;
    mergeStickerPref({ kind: 'emoji', value: v, v: undefined });
    renderStickerPicker();
  }, sig);
  const uploadBtn = document.getElementById('sticker-upload-btn');
  const fileInput = document.getElementById('sticker-file-input');
  if (uploadBtn && fileInput) {
    uploadBtn.addEventListener('click', () => fileInput.click(), sig);
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = ''; // allow re-picking the same file
      if (!file) return;
      try {
        const res = await fetch('/api/me/sticker', { method: 'POST', headers: { 'Content-Type': file.type || 'image/png' }, body: file });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(body.error || 'Could not upload your sticker.'); return; }
        mergeStickerPref({ kind: 'custom', value: undefined, v: (body.sticker && body.sticker.version) || Date.now() });
        showToast('Sticker updated.');
        renderStickerPicker();
      } catch (_) { showToast('Could not upload your sticker (network error).'); }
    }, sig);
  }
  const removeBtn = document.getElementById('sticker-remove-custom');
  if (removeBtn) removeBtn.addEventListener('click', async () => {
    const yes = await confirmDestructive({
      title: 'Remove your sticker image?',
      body: 'The uploaded image is deleted from your account; the sticker goes back to the FileTube logo.',
      confirmLabel: 'Remove',
    });
    if (!yes) return;
    try {
      const res = await fetch('/api/me/sticker', { method: 'DELETE' });
      if (!res.ok) { showToast('Could not remove your sticker.'); return; }
      if (readStickerPref().kind === 'custom') mergeStickerPref({ kind: 'logo', value: undefined, v: undefined });
      showToast('Sticker removed.');
      renderStickerPicker();
    } catch (_) { showToast('Could not remove your sticker (network error).'); }
  }, sig);
}

// ---- Server-wide settings (Scan & cache, Home page, Playback, ...) ----
// Persisted server-side (db.settings via /api/settings), NOT localStorage
// like the theme/icon prefs above — these govern server automation
// (scan cadence, cache housekeeping), not per-browser display prefs.
// Save UX choice: immediate-apply per control on 'change' (mirrors the
// theme/icon pickers' no-Save-button precedent above), rather than a
// single batched "Save" button — least surprising given the surrounding
// page already commits changes as they're made.

// Shows/clears a field-level validation error next to a control (400s
// from POST /api/settings), instead of silently swallowing them or using
// a page-wide alert.
// Sweep S8: the error line is a `ui-field__error` shown and hidden by the `hidden`
// attribute (the global [hidden] rule), never by an inline display write.
function setFieldError(el, message) {
  if (!el) return;
  el.textContent = message ? message : '';
  el.hidden = !message;
}

// ---- Sweep S8 (plan D4.8): the ONE confirm step for every destructive Settings action.
// Resolves true only when the user confirms in the ui.confirm dialog (danger fill); every
// caller sends its request only AFTER that. Cancel, Esc, the scrim, Close, a view teardown
// (the controller's signal) and a missing ui.js all answer false, so no path can reach a
// destructive request without an explicit yes.
function settingsUi() {
  return (typeof window !== 'undefined' && window.ui) || null;
}
function confirmDestructive(o) {
  const u = settingsUi();
  if (!u || typeof u.confirm !== 'function') return Promise.resolve(false);
  return u.confirm({
    title: o.title, body: o.body, confirmLabel: o.confirmLabel, cancelLabel: 'Cancel', danger: true,
    signal: controller ? controller.signal : undefined,
  }).then((yes) => yes === true);
}
// A refused or failed action says so in a toast (it was a window.alert, F55).
function settingsNotice(message, kind) {
  const u = settingsUi();
  if (u && typeof u.toast === 'function') { u.toast(String(message), { kind: kind || 'error' }); return; }
  if (typeof showToast === 'function') showToast(String(message));
}

// Chapter Snap (2026-09-24): the server-wide lead-in select (seconds, 0-2). Its own
// function (exported) so the change -> POST wiring is jsdom-bound (gate r1 qa S8).
function wireChapterSnapLeadIn(signal) {
  const leadInSelect = document.getElementById('chapter-snap-leadin-select');
  if (!leadInSelect) return;
  leadInSelect.addEventListener('change', (e) => {
    saveAutomationSetting('chapterSnapLeadInSec', Number(e.target.value),
      document.getElementById('chapter-snap-leadin-error'));
  }, signal ? { signal } : undefined);
}

// POSTs a single changed key to /api/settings. Returns the parsed response
// body on success (200), or null on failure (400 validation error or a
// network/fetch failure) — either way surfaces the message via errorEl
// rather than throwing/crashing the page.
async function saveAutomationSetting(key, value, errorEl) {
  try {
    const r = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: value })
    });
    const data = await r.json();
    if (!r.ok) {
      setFieldError(errorEl, data.error || 'Failed to save setting.');
      return null;
    }
    setFieldError(errorEl, null);
    return data;
  } catch (err) {
    console.error('Failed to save automation setting:', key, err);
    setFieldError(errorEl, 'Failed to save setting (network error).');
    return null;
  }
}

// ---- Resume-prompt threshold (D2, v1.24.0, T13) --------------------------
// A CLIENT-side (localStorage) preference, NOT a server db.settings value --
// mirrors player.js's own `ft-volume`/`ft-loop`/`ft-rate` prefs (immediate-
// apply on 'change', best-effort try/catch, no Save button), rather than the
// server-persisted controls above/below this section. Read LIVE by
// `shouldShowResumeOverlay`'s call site (`getStoredResumeThreshold`, public/
// js/player.js) at the moment a new video is opened -- so this control's
// 'change' handler takes effect on the very next video open, no page reload
// needed. The key MUST match `RESUME_THRESHOLD_STORAGE_KEY` in player.js
// exactly (duplicated string literal -- same cross-file convention already
// used for 'ft-icons'/'ft-era' between common.js and this page's own inline
// FOUC-guard script; no shared-constant module exists in this codebase for
// cross-file storage keys).
const RESUME_THRESHOLD_KEY = 'filetube_resume_threshold';
// v1.363 (Dean's rulings R1-R3): the resume mode and the countdown keys. Each MUST match the same-named
// *_STORAGE_KEY in player.js exactly (the RESUME_THRESHOLD_KEY cross-file string-literal convention above;
// a source lock binds the pairs). They are device-local (localStorage) and never reach server.js.
const RESUME_MODE_KEY = 'filetube_resume_mode';
const RESUME_COUNTDOWN_KEY = 'filetube_resume_countdown';
const RESUME_COUNTDOWN_ACTION_KEY = 'filetube_resume_countdown_action';
// The countdown length: the player clamps on read (resolveResumeCountdownSeconds, [0,30], default 5); setup
// clamps on WRITE with the SAME contract (clampResumeSeconds below) so a bad value is never stored.
const RESUME_COUNTDOWN_SECONDS_KEY = 'filetube_resume_countdown_seconds';
const RESUME_THRESHOLD_DEFAULT = 60;

// Populates the control from whatever's currently stored (or the default,
// on first visit / a garbage value / storage disabled) -- mirrors
// resolveResumeThreshold's own "garbage/missing -> 60" fallback in
// player.js so the two never disagree about what counts as valid.
// v1.63.1 (Dean): the hide-the-fake-stars toggle. common.js OWNS the pref
// semantics (applyStarRatingsPref: root class + localStorage + per-user
// mirror); this control just reflects and fires it. Checked = hidden.
function wireHideStarsControl(signal) {
  const check = document.getElementById('hide-stars-check');
  if (!check) return;
  let stored = null;
  try { stored = localStorage.getItem('ft-star-ratings'); } catch (_) { /* storage off */ }
  check.checked = !shouldShowStarRatings(stored);
  check.addEventListener('change', () => {
    applyStarRatingsPref(check.checked ? 'hidden' : 'shown', { mirror: true });
  }, { signal });
}

// v1.394.0 (R1): the watch page's comments setting - a synced pref (prefs-sync mirrors the
// write); watch.js owns what each value shows (resolveCommentsMode). Default: both.
function wireCommentsModeControl(signal) {
  const sel = document.getElementById('comments-mode-select');
  if (!sel) return;
  let stored = null;
  try { stored = localStorage.getItem('ft-comments'); } catch (_) { /* storage off */ }
  sel.value = ['both', 'real', 'fun', 'off'].includes(stored) ? stored : 'both';
  sel.addEventListener('change', () => {
    try { localStorage.setItem('ft-comments', sel.value); } catch (_) { /* storage off */ }
  }, { signal });
}

// v1.166 (Dean): Sneaky critter mode. Per-device (localStorage); common.js owns
// the engine (applyCritterMode re-scatters or clears immediately) - these
// controls just reflect and fire it, the hide-stars posture.
function wireCritterModeControls(signal) {
  const check = document.getElementById('critter-mode-check');
  const density = document.getElementById('critter-density-select');
  if (!check || !density) return;
  const cfg = (typeof resolveCritterConfig === 'function') ? resolveCritterConfig() : { enabled: false, density: 'normal' };
  check.checked = cfg.enabled;
  density.value = cfg.density;
  check.addEventListener('change', () => {
    try { localStorage.setItem('ft-critters:on', check.checked ? '1' : '0'); } catch (_) { /* storage off */ }
    if (typeof applyCritterMode === 'function') applyCritterMode();
  }, { signal });
  density.addEventListener('change', () => {
    try { localStorage.setItem('ft-critters:density', density.value); } catch (_) { /* storage off */ }
    if (typeof applyCritterMode === 'function') applyCritterMode();
  }, { signal });
  // v1.187 (Dean): critter SIZE. Like density this changes PLACEMENT, so it
  // re-scatters immediately via applyCritterMode().
  const sizeSel = document.getElementById('critter-size-select');
  if (sizeSel) {
    sizeSel.value = cfg.size || 'normal';
    sizeSel.addEventListener('change', () => {
      try { localStorage.setItem('ft-critters:size', sizeSel.value); } catch (_) { /* storage off */ }
      if (typeof applyCritterMode === 'function') applyCritterMode();
    }, { signal });
  }
  // v1.193 (Dean): EXPERIMENTAL "let critters overlap a little". Changes PLACEMENT
  // (the overlap budget the scatter/re-glue apply), so it re-scatters immediately.
  const kiss = document.getElementById('critter-kiss-check');
  if (kiss) {
    kiss.checked = !!cfg.allowOverlap;
    kiss.addEventListener('change', () => {
      try { localStorage.setItem('ft-critters:kiss', kiss.checked ? '1' : '0'); } catch (_) { /* storage off */ }
      if (typeof applyCritterMode === 'function') applyCritterMode();
    }, { signal });
  }
  // v1.185 (Dean): "random sound each tap" pref. Pure per-tap behavior (the tap
  // handler reads the config live), so NO re-scatter needed - just persist it.
  const randomSound = document.getElementById('critter-randomsound-check');
  if (randomSound) {
    randomSound.checked = !!cfg.randomSound;
    randomSound.addEventListener('change', () => {
      try { localStorage.setItem('ft-critters:randomsound', randomSound.checked ? '1' : '0'); } catch (_) { /* storage off */ }
    }, { signal });
  }
}

// v1.179.1 instrument (device-boops-with-voices): one tap runs the REAL
// manifest + playback path and prints which link breaks. The play attempt
// runs INSIDE this click's user gesture, matching the tap path's context.
// v1.181 (gate S2): its OWN function - the button lives in Troubleshooting
// now, and wiring it inside wireCritterModeControls left it coupled to the
// CRITTERS section's toggle ids (that early-return guard would have killed
// this silently if those ids ever moved on).
function wireVoiceCheck(signal) {
  const voiceBtn = document.getElementById('critter-voice-check-btn');
  const voiceStatus = document.getElementById('critter-voice-check-status');
  if (voiceBtn && voiceStatus && typeof probeCritterVoices === 'function') {
    voiceBtn.addEventListener('click', () => {
      setActionStatus(voiceStatus, 'Checking…', 'busy');
      probeCritterVoices().then((r) => {
        const line = 'Manifest: ' + r.total + ' critters, ' + r.withVoice + ' with a voice'
          + (r.builtins ? ' (BUILTINS fallback active - the folder fetch failed on this device!)' : '')
          + '. Playback: ' + r.play
          + (r.coldManifest && r.play && r.play.indexOf('NotAllowedError') !== -1
            ? ' (manifest was COLD - this rejection may be an iOS tap-window artifact; tap Voice check again)' : '')
          + (r.lastChirpReason ? ' | Last chirp fallback: ' + r.lastChirpReason : ' | No chirp fallback recorded yet this session.');
        setActionStatus(voiceStatus, line, r.play && r.play.indexOf('OK') === 0 ? undefined : 'error');
      }).catch((e) => setActionStatus(voiceStatus, 'Probe failed: ' + (e && e.message || e), 'error'));
    }, { signal });
  }
}

// v1.171 (Dean): the critter pool MANAGER - admin-only web UI over
// public/critters/ (upload images/sounds, per-item + delete-all, download-all
// zip). Called ONLY from the admin branch of loadAccountSection; the server
// enforces every management route regardless. The folder stays the manifest:
// every successful mutation calls applyCritterMode() (invalidates the cached
// manifest + re-scatters) and re-renders the grid from a fresh listing.
const CRITTER_IMAGE_MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};
const CRITTER_SOUND_MIME_BY_EXT = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
};
function wireCritterManager(signal) {
  const box = document.getElementById('critter-manager');
  const grid = document.getElementById('critter-pool-grid');
  const statusEl = document.getElementById('critter-manager-status');
  const imgInput = document.getElementById('critter-image-input');
  const sndInput = document.getElementById('critter-sound-input');
  const imgBtn = document.getElementById('critter-upload-images-btn');
  const sndBtn = document.getElementById('critter-upload-sounds-btn');
  const delAllBtn = document.getElementById('critter-delete-all-btn');
  if (!box || !grid || !imgInput || !sndInput || !imgBtn || !sndBtn || !delAllBtn) return;
  box.hidden = false;
  let pool = [];

  function renderGrid() {
    grid.textContent = ''; // FULL rebuild every render - armed delete state can never leak across renders (v1.159/v1.162)
    if (!pool.length) {
      const empty = document.createElement('p');
      empty.className = 'critter-pool-empty';
      empty.textContent = 'No custom critters yet - the built-in figurines are on duty.';
      grid.appendChild(empty);
      return;
    }
    pool.forEach((c) => {
      const item = document.createElement('div');
      item.className = 'critter-pool-item';
      const img = document.createElement('img');
      img.src = c.img;
      img.alt = '';
      img.loading = 'lazy';
      const name = document.createElement('span');
      name.className = 'critter-pool-name';
      name.textContent = c.id;
      // A sprite note glyph = this critter has its own tap voice (was a U+266A text glyph).
      const u = settingsUi();
      if (c.sound && u && typeof u.icon === 'function') {
        name.appendChild(u.icon('music_note', { size: 'sm', cls: 'critter-pool-voice' }));
        name.setAttribute('aria-label', c.id + ' (has its own sound)');
      }
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ui-btn ui-btn--danger ui-btn--sm critter-pool-delete';
      del.textContent = 'Delete';
      // Sweep S8 (D4.8): the v1.162 two-tap arm became the ui.confirm step; the DELETE is
      // sent only after it resolves true.
      del.addEventListener('click', async () => {
        const yes = await confirmDestructive({
          title: 'Delete ' + c.id + '?',
          body: 'This critter' + (c.sound ? ' and its sound are' : ' is') + ' removed from the pool for everyone. This cannot be undone.',
          confirmLabel: 'Delete',
        });
        if (!yes) return;
        del.disabled = true;
        try {
          const r = await fetch('/api/critters/item?id=' + encodeURIComponent(c.id), { method: 'DELETE' });
          const body = await r.json().catch(() => ({}));
          if (!r.ok) {
            setActionStatus(statusEl, body.error || 'Could not delete ' + c.id + '.', 'error');
            del.disabled = false;
            return;
          }
          setActionStatus(statusEl, 'Deleted ' + c.id + '.');
          afterMutation();
        } catch (_) {
          setActionStatus(statusEl, 'Could not delete ' + c.id + ' (network error).', 'error');
          del.disabled = false;
        }
      }, { signal });
      item.append(img, name, del);
      grid.appendChild(item);
    });
  }

  async function refresh() {
    let list = [];
    try {
      const r = await fetch('/api/critters');
      if (r.ok) {
        const body = await r.json().catch(() => ({}));
        if (Array.isArray(body.critters)) list = body.critters;
      }
    } catch (_) { /* render what we have; action errors surface via statusEl */ }
    pool = list;
    renderGrid();
  }

  function afterMutation() {
    if (typeof applyCritterMode === 'function') applyCritterMode(); // busts the manifest cache + re-scatters live critters
    refresh();
  }

  async function uploadFiles(files, mimeByExt, kindLabel) {
    let done = 0;
    for (const file of files) {
      const dot = file.name.lastIndexOf('.');
      const ext = dot === -1 ? '' : file.name.slice(dot).toLowerCase();
      const mime = mimeByExt[ext];
      if (!mime) {
        setActionStatus(statusEl, 'Skipped ' + file.name + ' (not a supported ' + kindLabel + ').', 'error');
        continue;
      }
      setActionStatus(statusEl, 'Uploading ' + file.name + '…', 'busy');
      try {
        const r = await fetch('/api/critters/upload?name=' + encodeURIComponent(file.name), {
          method: 'POST',
          headers: { 'Content-Type': mime },
          body: file,
        });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) {
          setActionStatus(statusEl, body.error || ('Could not upload ' + file.name + '.'), 'error');
          continue;
        }
        done += 1;
      } catch (_) {
        setActionStatus(statusEl, 'Could not upload ' + file.name + ' (network error).', 'error');
      }
    }
    if (done) {
      setActionStatus(statusEl, 'Uploaded ' + done + (done === 1 ? ' file.' : ' files.'));
      afterMutation();
    }
  }

  imgBtn.addEventListener('click', () => imgInput.click(), { signal });
  sndBtn.addEventListener('click', () => sndInput.click(), { signal });
  imgInput.addEventListener('change', () => {
    const files = Array.from(imgInput.files || []);
    imgInput.value = ''; // allow re-picking the same files
    uploadFiles(files, CRITTER_IMAGE_MIME_BY_EXT, 'image (PNG, JPEG, WebP, GIF)');
  }, { signal });
  sndInput.addEventListener('change', () => {
    const files = Array.from(sndInput.files || []);
    sndInput.value = '';
    uploadFiles(files, CRITTER_SOUND_MIME_BY_EXT, 'sound (MP3, WAV, M4A, OGG)');
  }, { signal });

  delAllBtn.addEventListener('click', async () => {
    const n = pool.length;
    const yes = await confirmDestructive({
      title: 'Delete all ' + n + (n === 1 ? ' critter?' : ' critters?'),
      body: 'Every custom critter image and sound is removed from the pool for everyone. Download all first if you want a backup. This cannot be undone.',
      confirmLabel: 'Delete all',
    });
    if (!yes) return;
    delAllBtn.disabled = true;
    try {
      const r = await fetch('/api/critters/all', { method: 'DELETE' });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) setActionStatus(statusEl, body.error || 'Could not delete the pool.', 'error');
      // Units differ on purpose (both seats flagged for clarity): the armed
      // label counts CRITTERS, the result counts FILES (images + paired sounds).
      else setActionStatus(statusEl, 'Deleted ' + (body.deleted || 0) + ' files (images and sounds).');
    } catch (_) {
      setActionStatus(statusEl, 'Could not delete the pool (network error).', 'error');
    }
    delAllBtn.disabled = false;
    afterMutation();
  }, { signal });

  refresh();
}

// Clamp a raw seconds input to the SAME contract as player.js's resolveResumeCountdownSeconds - integer [0,30].
// Returns null for absent/blank (the field cleared -> remove the key -> the player's default 5 applies), so the
// setter can tell "cleared" from a real 0 (= choose instantly). Out-of-range numbers clamp to the nearest bound.
function clampResumeSeconds(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return null;
  if (n < 0) return 0;
  if (n > 30) return 30;
  return n;
}

// Reveal the countdown controls only on Ask me. They are hidden (not cleared) on Resume automatically: the
// stored values survive a switch back, and the player ignores them in auto mode.
function syncResumeAskControls(win) {
  const select = win.document.getElementById('resume-mode-select');
  const box = win.document.getElementById('resume-ask-controls');
  if (box) box.hidden = !select || select.value !== 'ask';
}

function loadResumeThresholdControl() {
  const input = document.getElementById('resume-threshold-input');
  if (!input) return;
  let raw = null;
  try { raw = localStorage.getItem(RESUME_THRESHOLD_KEY); } catch (_) { /* storage disabled -- fall back to the default */ }
  const n = parseFloat(raw);
  input.value = String(Number.isFinite(n) && n >= 0 ? n : RESUME_THRESHOLD_DEFAULT);
}

// v1.363: the resume mode and the Ask me countdown controls - the same immediate-apply localStorage pattern as the
// threshold. (Exported: jsdom-tested against the real setup.html.)
function wireResumeModeControls(win, signal) {
  // v1.363: the resume mode and the Ask me countdown controls - the same immediate-apply localStorage pattern.
  // The mode stores the literal 'ask' only (anything else is auto, mirroring resolveResumeMode in player.js; the
  // select writes 'auto' verbatim). The countdown switch stores '0' ONLY when off (absent = ON); the action
  // select stores 'resume' | 'beginning'; the seconds field is clamped on write. The countdown controls show
  // only on Ask me (syncResumeAskControls) and keep their stored values while hidden.
  const resumeModeSelect = win.document.getElementById('resume-mode-select');
  if (resumeModeSelect) {
    resumeModeSelect.addEventListener('change', (e) => {
      const value = e.target.value === 'ask' ? 'ask' : 'auto';
      try { win.localStorage.setItem(RESUME_MODE_KEY, value); } catch (_) { /* storage disabled/full -- best-effort only */ }
      syncResumeAskControls(win);
    }, { signal });
  }
  const resumeCountdownCheck = win.document.getElementById('resume-countdown-check');
  if (resumeCountdownCheck) {
    resumeCountdownCheck.addEventListener('change', (e) => {
      try {
        if (e.target.checked) win.localStorage.removeItem(RESUME_COUNTDOWN_KEY);
        else win.localStorage.setItem(RESUME_COUNTDOWN_KEY, '0');
      } catch (_) { /* storage disabled/full -- best-effort only */ }
    }, { signal });
  }
  const resumeCountdownActionSelect = win.document.getElementById('resume-countdown-action-select');
  if (resumeCountdownActionSelect) {
    resumeCountdownActionSelect.addEventListener('change', (e) => {
      try { win.localStorage.setItem(RESUME_COUNTDOWN_ACTION_KEY, e.target.value === 'beginning' ? 'beginning' : 'resume'); } catch (_) { /* storage disabled/full -- best-effort only */ }
    }, { signal });
  }
  const resumeCountdownSecondsInput = win.document.getElementById('resume-countdown-seconds-input');
  if (resumeCountdownSecondsInput) {
    resumeCountdownSecondsInput.addEventListener('change', (e) => {
      const clamped = clampResumeSeconds(e.target.value);
      try {
        if (clamped === null) win.localStorage.removeItem(RESUME_COUNTDOWN_SECONDS_KEY);
        else win.localStorage.setItem(RESUME_COUNTDOWN_SECONDS_KEY, String(clamped));
      } catch (_) { /* storage disabled/full -- best-effort only */ }
      e.target.value = clamped === null ? '5' : String(clamped);
    }, { signal });
  }
}

// v1.363: reflect the stored mode and the three countdown values into the controls on load.
function loadResumeModeControls(win) {
  const modeSelect = win.document.getElementById('resume-mode-select');
  if (!modeSelect) return;
  const read = (key) => { try { return win.localStorage.getItem(key); } catch (_) { return null; /* storage disabled -- show the defaults */ } };
  modeSelect.value = read(RESUME_MODE_KEY) === 'ask' ? 'ask' : 'auto';
  const check = win.document.getElementById('resume-countdown-check');
  if (check) check.checked = read(RESUME_COUNTDOWN_KEY) !== '0';
  const action = win.document.getElementById('resume-countdown-action-select');
  if (action) action.value = read(RESUME_COUNTDOWN_ACTION_KEY) === 'beginning' ? 'beginning' : 'resume';
  const seconds = win.document.getElementById('resume-countdown-seconds-input');
  if (seconds) {
    const shown = clampResumeSeconds(read(RESUME_COUNTDOWN_SECONDS_KEY));
    seconds.value = String(shown === null ? 5 : shown);
  }
  syncResumeAskControls(win);
}

// v1.27.1: the on-screen `?debugLifecycle=1` player-lifecycle debug overlay
// (public/js/player.js) toggled from Setup, for owners on an installed PWA
// with no address bar to type the URL param into. A CLIENT-side (localStorage)
// flag, same as the resume-threshold control above -- NOT a server
// db.settings value, so it is deliberately absent from DEFAULT_SETTINGS/
// KNOWN_KEYS/the settings API (see server.js) and never round-trips through
// saveAutomationSetting. The key MUST match `DEBUG_LIFECYCLE_STORAGE_KEY` in
// player.js exactly (same cross-file string-literal convention as
// RESUME_THRESHOLD_KEY above -- grep it there for the precedent).
const DEBUG_LIFECYCLE_STORAGE_KEY = 'ft-debug-lifecycle';

// v1.136.1: MUST match AUDIO_SESSION_DECLARE_STORAGE_KEY in player.js.
const AUDIO_SESSION_DECLARE_KEY = 'filetube_audio_session_declare';
// v1.161.3 (Dean): MUST match BG_KEEPALIVE_STORAGE_KEY in player.js.
const BG_KEEPALIVE_KEY = 'filetube_bg_keepalive';
// Lock-to-audio phase 1 (Dean 2026-09-24): the background-audio timing log.
// MUST match BG_TIMING_ENABLED_STORAGE_KEY / BG_TIMING_LOG_STORAGE_KEY in
// player.js (which collects; this page only renders, copies and clears).
const BG_TIMING_ENABLED_KEY = 'filetube_bg_timing_log_enabled';
const BG_TIMING_LOG_KEY = 'filetube_bg_timing_log';

// ---- Background audio timing log (Setup > Experimental) --------------------
// Records are written by player.js (bgTimingOnHidden .. bgTimingFinalize); each
// carries its derived numbers in `m` (player.js bgTimingMetrics), so this side
// only formats. Newest first. Every value may be absent on a partial record
// (an app iOS killed in the background keeps its last write) - shown as '-'.
function readBgTimingLog() {
  let log = [];
  try {
    const raw = localStorage.getItem(BG_TIMING_LOG_KEY);
    log = raw ? JSON.parse(raw) : [];
  } catch (_) { log = []; }
  return Array.isArray(log) ? log.filter((r) => r && typeof r === 'object').reverse() : [];
}

function bgTimingCell(v, unit) {
  return (typeof v === 'number' && Number.isFinite(v)) ? String(v) + (unit || '') : '-';
}
function bgTimingYesNo(v) {
  if (v === true) return 'yes';
  if (v === false) return 'no';
  return '-';
}
function bgTimingClockLabel(t) {
  if (typeof t !== 'number' || !Number.isFinite(t)) return '-';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function bgTimingIsoLabel(t) {
  // gate r1 qa S8: a non-numeric `t` (a hand-edited or foreign value) must not
  // throw out of the Copy tap.
  return (typeof t === 'number' && Number.isFinite(t)) ? new Date(t).toISOString() : '?';
}
// The outcome, plus what a retried or cut-short cycle needs said beside it.
function bgTimingOutcomeLabel(r, m) {
  let label = (m.outcome || 'no-handoff') + (r.decision && r.decision.trigger ? ' via ' + r.decision.trigger : '');
  if (typeof r.attempts === 'number' && r.attempts > 1) label += ' (attempt ' + r.attempts + (r.firstErr ? ', first failed: ' + r.firstErr : '') + ')';
  if (m.outcome === 'pending' && r.ret) label += ' (the audio had not started when you came back)';
  return label;
}
function bgTimingDriftLabel(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  return (v > 0 ? '+' : '') + v.toFixed(2) + 's';
}

// Pure: one record -> the strings the table shows. `note` is the second,
// full-width line (what happened, the silence, and the return).
function bgTimingRowView(rec) {
  const r = rec || {};
  const m = r.m || {};
  const sidecar = r.sidecar || {};
  const settings = r.settings || {};
  const ret = r.ret || null;
  const parts = [bgTimingOutcomeLabel(r, m)];
  if (typeof m.silenceMs === 'number') parts.push('silence ' + m.silenceMs + ' ms');
  if (ret) {
    if (ret.mode === 'resume') parts.push('back: video ' + (typeof m.backMs === 'number' ? 'moving after ' + m.backMs + ' ms' : 'did not move') + (ret.err ? ' (' + ret.err + ')' : ''));
    else if (ret.mode === 'stay-paused') parts.push('back: audio was paused, video stays paused');
    else parts.push('back: no swap (video ' + (ret.videoPaused === false ? 'kept playing' : 'was paused') + ')');
  }
  parts.push(r.display === 'pwa' ? 'PWA' : 'browser tab');
  return {
    when: bgTimingClockLabel(r.t),
    hideToAudio: bgTimingCell(m.hideToAudioMs),
    pauseToPlaying: bgTimingCell(m.pauseToPlayingMs),
    armed: bgTimingYesNo(sidecar.armed),
    instant: settings.instant === true ? 'on' : (settings.instant === false ? 'off' : '-'),
    drift: bgTimingDriftLabel(m.driftSec),
    note: parts.join(' · '),
  };
}

// Pure: the Copy text - one human line per record (newest first), then the raw
// records as JSON so every mark survives the trip.
function formatBgTimingCopyText(records) {
  const list = Array.isArray(records) ? records : [];
  const lines = [
    'FileTube background audio timing log',
    list.length + ' record(s), newest first. Times in ms from the first hide event.',
  ];
  list.forEach((rec, i) => {
    const r = rec || {};
    const m = r.m || {};
    const s = r.sidecar || {};
    const st = r.settings || {};
    const ret = r.ret || {};
    lines.push((i + 1) + '. ' + bgTimingIsoLabel(r.t) + ' ' + (r.display || '?') + ' ' + (r.os || '?')
      + ' | ' + bgTimingOutcomeLabel(r, m)
      + ' | hide->audio ' + bgTimingCell(m.hideToAudioMs)
      + ' | hide->playing ' + bgTimingCell(m.hideToPlayingMs)
      + ' | pause->playing ' + bgTimingCell(m.pauseToPlayingMs)
      + ' | silence ' + bgTimingCell(m.silenceMs)
      + ' | play()->playing ' + bgTimingCell(m.playCallToPlayingMs)
      + ' | armed ' + bgTimingYesNo(s.armed) + ', buffered ' + bgTimingYesNo(s.buffered) + ', readyState ' + bgTimingCell(s.readyState)
      + ' | instant ' + bgTimingYesNo(st.instant) + ', pre-extract ' + bgTimingYesNo(st.preExtract) + ', keep-alive ' + bgTimingYesNo(st.keepAlive)
      + ' | drift ' + bgTimingDriftLabel(m.driftSec)
      + ' | back ' + (ret.mode || '-') + ' ' + bgTimingCell(m.backMs));
  });
  lines.push('raw: ' + JSON.stringify(list));
  return lines.join('\n');
}

// Renders the records into `host` as a table: a numbers row + a note row per
// record. textContent only - the records come from storage, never trusted as HTML.
function renderBgTimingLog(host, records) {
  if (!host) return;
  host.textContent = '';
  const list = Array.isArray(records) ? records : [];
  if (!list.length) {
    const empty = document.createElement('p');
    empty.className = 'bg-timing-log-empty';
    empty.textContent = 'No handoffs recorded yet. Play a video, lock the screen or switch apps for a few seconds, then come back.';
    host.appendChild(empty);
    return;
  }
  const table = document.createElement('table');
  const head = document.createElement('tr');
  ['When', 'Hide to audio (ms)', 'Pause to playing (ms)', 'Pre-armed', 'Instant', 'Drift'].forEach((label) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    head.appendChild(th);
  });
  const thead = document.createElement('thead');
  thead.appendChild(head);
  table.appendChild(thead);
  const body = document.createElement('tbody');
  list.forEach((rec) => {
    const v = bgTimingRowView(rec);
    const row = document.createElement('tr');
    row.className = 'bg-timing-log-row';
    [v.when, v.hideToAudio, v.pauseToPlaying, v.armed, v.instant, v.drift].forEach((text) => {
      const td = document.createElement('td');
      td.textContent = text;
      row.appendChild(td);
    });
    const noteRow = document.createElement('tr');
    noteRow.className = 'bg-timing-log-note';
    const noteCell = document.createElement('td');
    noteCell.colSpan = 6;
    noteCell.textContent = v.note;
    noteRow.appendChild(noteCell);
    body.appendChild(row);
    body.appendChild(noteRow);
  });
  table.appendChild(body);
  host.appendChild(table);
}

// The toggle (device-local, '1' = on, absent = off - player.js reads it LIVE at
// every hide), the panel (shown only while on), Copy and Clear (behind the
// ui.confirm step since sweep S8; it was a two-tap arm).
function wireBgTimingLog(signal) {
  const check = document.getElementById('bg-timing-log-check');
  const panel = document.getElementById('bg-timing-log-panel');
  const tableHost = document.getElementById('bg-timing-log-table');
  const status = document.getElementById('bg-timing-log-status');
  const copyBtn = document.getElementById('bg-timing-log-copy');
  const clearBtn = document.getElementById('bg-timing-log-clear');
  const textArea = document.getElementById('bg-timing-log-text');
  if (!check || !panel) return;
  const say = (text) => { if (status) status.textContent = text || ''; };
  const refresh = () => {
    panel.hidden = !check.checked;
    if (!check.checked) return;
    renderBgTimingLog(tableHost, readBgTimingLog());
  };
  let raw = null;
  try { raw = localStorage.getItem(BG_TIMING_ENABLED_KEY); } catch (_) { /* storage disabled -- show default (off) */ }
  check.checked = raw === '1';
  refresh();
  check.addEventListener('change', (e) => {
    try {
      if (e.target.checked) localStorage.setItem(BG_TIMING_ENABLED_KEY, '1');
      else localStorage.removeItem(BG_TIMING_ENABLED_KEY);
    } catch (_) { /* storage disabled/full -- best-effort only */ }
    say('');
    refresh();
  }, { signal });
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const text = formatBgTimingCopyText(readBgTimingLog());
      const fallback = () => {
        // No clipboard (a plain-http LAN install is not a secure context):
        // show the text selected so it can be copied by hand.
        if (textArea) { textArea.value = text; textArea.hidden = false; try { textArea.select(); } catch (_) { /* best-effort */ } }
        say('Copy is blocked here - select the text below and copy it.');
      };
      const clip = typeof navigator !== 'undefined' && navigator.clipboard;
      if (!clip || typeof clip.writeText !== 'function') { fallback(); return; }
      // Called SYNCHRONOUSLY inside the tap (gate r1 S6): iOS grants the
      // clipboard only with the tap's user activation still live (the repo's
      // iOS clipboard rule, common.js) - never behind a microtask.
      let pending;
      try { pending = clip.writeText(text); } catch (_) { fallback(); return; }
      Promise.resolve(pending).then(() => {
        if (textArea) textArea.hidden = true;
        say('Copied.');
      }, fallback);
    }, { signal });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      const yes = await confirmDestructive({
        title: 'Clear the timing log?',
        body: 'Every recorded handoff on this device is deleted. Copy it first if you want to share it.',
        confirmLabel: 'Clear',
      });
      if (!yes || (signal && signal.aborted)) return;
      try { localStorage.removeItem(BG_TIMING_LOG_KEY); } catch (_) { /* storage disabled -- nothing to clear */ }
      if (textArea) { textArea.value = ''; textArea.hidden = true; }
      say('Cleared.');
      refresh();
    }, { signal });
  }
}

// v1.355: Settings > Troubleshooting > "Show rotate debug log" switches common.js's ?debugRotate=1 log. The
// key and both functions are common.js's own (ROTATE_LOG_KEY, installRotateDebug, uninstallRotateDebug),
// read here at call time, never re-typed. It applies AT ONCE both ways (as the lifecycle log does since v1.362.2): ON
// stores '1' and installs the log in this window, OFF removes the key and takes the log down (in the
// home-screen app a reload is a relaunch). Device-local like every Troubleshooting switch.
function rotateDebugApi() {
  return {
    key: (typeof ROTATE_LOG_KEY === 'string') ? ROTATE_LOG_KEY : null,
    install: (typeof installRotateDebug === 'function') ? installRotateDebug : null,
    uninstall: (typeof uninstallRotateDebug === 'function') ? uninstallRotateDebug : null,
  };
}
// v1.355: Settings > Mobile player > "Keyboard search (experimental)". The key and its reader are music-skins.js's
// (KB_SEARCH_KEY, keyboardSearchOn), never re-typed here; '1' = on, removed = off (the default). Nothing else to
// apply: the Click player reads the flag live each time Music > Search opens, so a change needs no reload.
function pocketKbKey(w) {
  const MS = w && w.FileTubeMusicSkins;
  return MS && typeof MS.KB_SEARCH_KEY === 'string' ? MS.KB_SEARCH_KEY : null;
}
function loadPocketKbSearchControl(win) {
  const w = win || window;
  const check = w.document.getElementById('pocket-kb-search-check');
  const key = pocketKbKey(w);
  if (!check || !key) return;
  let raw = null;
  try { raw = w.localStorage.getItem(key); } catch (_) { /* storage disabled -- treat as off */ }
  check.checked = raw === '1';
}
function wirePocketKbSearchControl(win, signal) {
  const w = win || window;
  const check = w.document.getElementById('pocket-kb-search-check');
  if (!check) return;
  check.addEventListener('change', (e) => {
    const key = pocketKbKey(w);
    if (!key) return;
    try {
      if (e.target.checked) w.localStorage.setItem(key, '1');
      else w.localStorage.removeItem(key);
    } catch (_) { /* storage disabled/full -- best-effort only */ }
  }, signal ? { signal } : undefined);
}
// The Pocket portrait lock (Dean, 2026-10-07): Mobile player > Keep Pocket upright. Checked = upright (no key, the
// default); unchecked stores ft-pocket-sideways = '1'. Through FileTubeMusicSkins.setPocketSideways, which also re-marks
// html.pk-upright at once (the SPA keeps one window, so the player opened next is already right).
function loadPocketUprightControl(win) {
  const w = win || window;
  const check = w.document.getElementById('pocket-upright-check');
  const MS = w.FileTubeMusicSkins;
  if (!check || !MS || typeof MS.pocketSideways !== 'function') return;
  let ls = null;
  try { ls = w.localStorage; } catch (_) { /* storage disabled -- the default */ }
  check.checked = !MS.pocketSideways(ls);
}
function wirePocketUprightControl(win, signal) {
  const w = win || window;
  const check = w.document.getElementById('pocket-upright-check');
  if (!check) return;
  check.addEventListener('change', (e) => {
    const MS = w.FileTubeMusicSkins;
    if (!MS || typeof MS.setPocketSideways !== 'function') return;
    MS.setPocketSideways(!e.target.checked, w);
  }, signal ? { signal } : undefined);
}
function loadDebugRotateControl(win) {
  const w = win || window;
  const check = w.document.getElementById('debug-rotate-check');
  const api = rotateDebugApi();
  if (!check || !api.key) return;
  let raw = null;
  try { raw = w.localStorage.getItem(api.key); } catch (_) { /* storage disabled -- treat as off */ }
  check.checked = raw === '1';
}
function wireDebugRotateControl(win, signal) {
  const w = win || window;
  const check = w.document.getElementById('debug-rotate-check');
  if (!check) return;
  check.addEventListener('change', (e) => {
    const api = rotateDebugApi();
    if (!api.key) return;
    const on = !!e.target.checked;
    try {
      if (on) w.localStorage.setItem(api.key, '1');
      else w.localStorage.removeItem(api.key);
    } catch (_) { /* storage disabled/full -- best-effort only */ }
    try {
      if (on) { if (api.install) api.install(w); } else if (api.uninstall) api.uninstall(w);
    } catch (_) { /* a diagnostic must never break Settings */ }
  }, signal ? { signal } : undefined);
}

// v1.362.2 (D6): the lifecycle log's export. The log records in the background (player.js, behind the
// switch above) and leaves the phone ONE way: Settings > Troubleshooting > Export log
// (docs/references/log-collection-pattern.md). These keys MUST match player.js's
// LIFECYCLE_LOG_STORAGE_KEY and DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY exactly.
const LIFECYCLE_LOG_STORAGE_KEY = 'ft-lifecycle-log';
const DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY = 'ft-debug-lifecycle-overlay';

// The ONE formatter of the exported log (pure, exported): a header (app version, user agent, standalone
// app or browser tab, entry count), then one line per entry OLDEST first - ISO time to the millisecond,
// type, the detail in FULL (never cut, unlike the on-screen panel), persisted, vis, playing.
function formatLifecycleLogForExport(entries, meta) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : [];
  const m = meta || {};
  const iso = (t) => {
    const n = Number(t);
    if (!isFinite(n)) return '-';
    try { return new Date(n).toISOString(); } catch (_) { return '-'; }
  };
  const rows = list.slice().sort((a, b) => (Number(a.t) || 0) - (Number(b.t) || 0)).map((e) =>
    iso(e.t) + ' ' + (e.type || '?') + (e.detail !== null && e.detail !== undefined && e.detail !== '' ? ' (' + String(e.detail) + ')' : '') +
    ' persisted=' + e.persisted + ' vis=' + e.vis + ' playing=' + e.playing);
  const head = [
    'FileTube lifecycle log',
    'exported: ' + iso(m.exportedAt),
    'version: ' + (m.version || '-'),
    'user agent: ' + (m.userAgent || '-'),
    'mode: ' + (m.standalone ? 'standalone app' : 'browser tab'),
    'entries: ' + rows.length,
    '',
  ];
  return head.concat(rows).join('\n') + '\n';
}

// ft-lifecycle-<yyyymmdd-hhmmss>.txt in the device's local time (pure, exported).
function lifecycleExportFilename(date) {
  const d = date instanceof Date ? date : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return 'ft-lifecycle-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.txt';
}

function readLifecycleLogEntries(w) {
  let raw = null;
  try { raw = w.localStorage.getItem(LIFECYCLE_LOG_STORAGE_KEY); } catch (_) { raw = null; }
  try { const v = raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v : []; } catch (_) { return []; }
}

// v1.364.0 (W1): the boot error log. Every shell's FIRST head script (an ES5 recorder, byte-identical across
// shells, test/unit/boot-error-recorder.test.js) records script errors to localStorage BOOT_ERROR_LOG_STORAGE_KEY,
// always on: a phone whose scripts fail may never reach Settings to flip a switch (a stated deviation from rule 1
// of docs/references/log-collection-pattern.md). Export and Clear follow the pattern; /errors.html is the
// standalone exporter for when common.js itself is what fails. MUST match the recorder's and errors.html's key.
const BOOT_ERROR_LOG_STORAGE_KEY = 'ft-boot-errors';

// The ONE formatter of the exported error log (pure, exported): the pattern's header, then one line per entry
// OLDEST first (the recorder appends, so storage order is oldest first) with every field the recorder kept.
function formatBootErrorLogForExport(entries, meta) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : [];
  const m = meta || {};
  let exported = '-';
  try { exported = new Date(Number(m.exportedAt)).toISOString(); } catch (_) { exported = '-'; }
  const rows = list.map((e) => {
    const where = (e.src ? ' at ' + e.src + (e.line ? ':' + e.line + ':' + (e.col || 0) : '') : '');
    return (e.t || '-') + ' ' + (e.kind || '?') + (e.v ? ' v' + e.v : '') + ' on ' + (e.path || '-') + ': ' + (e.msg || '') + where +
      (e.stack ? '\n    ' + String(e.stack).split('\n').join('\n    ') : '');
  });
  const head = [
    'FileTube error log',
    'exported: ' + exported,
    'version: ' + (m.version || '-'),
    'user agent: ' + (m.userAgent || '-'),
    'mode: ' + (m.standalone ? 'standalone app' : 'browser tab'),
    'entries: ' + rows.length,
    '',
  ];
  return head.concat(rows).join('\n') + '\n';
}

// ft-errors-<yyyymmdd-hhmmss>.txt in the device's local time (pure, exported).
function bootErrorExportFilename(date) {
  const d = date instanceof Date ? date : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return 'ft-errors-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.txt';
}

function readBootErrorEntries(w) {
  let raw = null;
  try { raw = w.localStorage.getItem(BOOT_ERROR_LOG_STORAGE_KEY); } catch (_) { raw = null; }
  try { const v = raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v : []; } catch (_) { return []; }
}

// Export error log builds the text from localStorage and hands it to exportDiagnosticLog in the SAME click turn;
// Clear error log asks through the one confirm step and removes the log only on an explicit yes.
// v1.384.0 (native bridge D10): the export headers' "standalone app" line is true for the home-screen PWA AND the iOS app (the host
// adapter's appLike(); without the adapter, or in a browser, exactly the old standalone check).
function exportIsAppLike(w, nav) {
  const host = w.FileTube && w.FileTube.host;
  if (host && typeof host.appLike === 'function') return host.appLike();
  return nav.standalone === true || !!(w.matchMedia && w.matchMedia('(display-mode: standalone)').matches);
}
function wireBootErrorLogControls(win, signal) {
  const w = win || window;
  const doc = w.document;
  const opt = signal ? { signal } : undefined;
  const exportBtn = doc.getElementById('boot-error-log-export-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const exp = (typeof exportDiagnosticLog === 'function') ? exportDiagnosticLog : null;
      if (!exp) return;
      const nav = w.navigator || {};
      let standalone = false;
      try { standalone = exportIsAppLike(w, nav); } catch (_) { standalone = false; }
      const now = new Date();
      const text = formatBootErrorLogForExport(readBootErrorEntries(w), {
        exportedAt: now.getTime(),
        version: (typeof appVersionString === 'function') ? appVersionString() : '',
        userAgent: nav.userAgent || '',
        standalone,
      });
      exp({ filename: bootErrorExportFilename(now), text, title: 'FileTube error log' });
    }, opt);
  }
  const clearBtn = doc.getElementById('boot-error-log-clear-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      confirmDestructive({
        title: 'Clear the error log?',
        body: 'Every recorded error on this device is deleted. Export it first if you still need it.',
        confirmLabel: 'Clear error log',
      }).then((yes) => {
        if (!yes) return;
        try { w.localStorage.removeItem(BOOT_ERROR_LOG_STORAGE_KEY); } catch (_) { /* best-effort only */ }
        settingsNotice('Error log cleared', 'success');
      });
    }, opt);
  }
}

// v1.362.3 (E3): Settings > Troubleshooting > "No glyph on picture taps". MUST match NO_TAP_GLYPH_STORAGE_KEY in
// player.js; '1' = on, removed = off (the default); player.js reads it at every tap, so a change needs no reload.
const NO_TAP_GLYPH_STORAGE_KEY = 'ft-debug-no-tap-glyph';
function loadNoTapGlyphControl(win) {
  const w = win || window;
  const check = w.document.getElementById('debug-no-tap-glyph-check');
  if (!check) return;
  let raw = null;
  try { raw = w.localStorage.getItem(NO_TAP_GLYPH_STORAGE_KEY); } catch (_) { /* storage disabled -- treat as off */ }
  check.checked = raw === '1';
}
function wireNoTapGlyphControl(win, signal) {
  const w = win || window;
  const check = w.document.getElementById('debug-no-tap-glyph-check');
  if (!check) return;
  check.addEventListener('change', (e) => {
    try {
      if (e.target.checked) w.localStorage.setItem(NO_TAP_GLYPH_STORAGE_KEY, '1');
      else w.localStorage.removeItem(NO_TAP_GLYPH_STORAGE_KEY);
    } catch (_) { /* storage disabled/full -- best-effort only */ }
  }, signal ? { signal } : undefined);
}

function loadDebugLifecycleOverlayControl(win) {
  const w = win || window;
  const check = w.document.getElementById('debug-lifecycle-overlay-check');
  if (!check) return;
  let raw = null;
  try { raw = w.localStorage.getItem(DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY); } catch (_) { /* storage disabled -- treat as off */ }
  check.checked = raw === '1';
}

// The on-screen switch, Export log and Clear log. Export builds the text from localStorage and hands it to
// exportDiagnosticLog (common.js) in the SAME click turn; Clear asks through the one confirm step and
// removes the log only on an explicit yes. Both work with the log switch off (the log survives it).
// The on-screen panel lives in this same document (the SPA keeps player.js loaded): a switch turned OFF takes
// it down at once, instead of at the next recorded event or (for the log switch) never (gate r1, qa + adversary).
function removeLifecycleOverlay(w) {
  const el = w.document.getElementById('ft-lifecycle-overlay');
  if (el && el.parentNode) el.parentNode.removeChild(el);
}

function wireLifecycleLogControls(win, signal) {
  const w = win || window;
  const doc = w.document;
  const opt = signal ? { signal } : undefined;
  const life = doc.getElementById('debug-lifecycle-check');
  if (life) life.addEventListener('change', (e) => { if (!e.target.checked) removeLifecycleOverlay(w); }, opt);
  const overlay = doc.getElementById('debug-lifecycle-overlay-check');
  if (overlay) {
    overlay.addEventListener('change', (e) => {
      try {
        if (e.target.checked) w.localStorage.setItem(DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY, '1');
        else w.localStorage.removeItem(DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY);
      } catch (_) { /* storage disabled/full -- best-effort only */ }
      if (!e.target.checked) removeLifecycleOverlay(w);
    }, opt);
  }
  const exportBtn = doc.getElementById('lifecycle-log-export-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const exp = (typeof exportDiagnosticLog === 'function') ? exportDiagnosticLog : null;
      if (!exp) return;
      const nav = w.navigator || {};
      let standalone = false;
      try { standalone = exportIsAppLike(w, nav); } catch (_) { standalone = false; }
      const now = new Date();
      const text = formatLifecycleLogForExport(readLifecycleLogEntries(w), {
        exportedAt: now.getTime(),
        version: (typeof appVersionString === 'function') ? appVersionString() : '',
        userAgent: nav.userAgent || '',
        standalone,
      });
      exp({ filename: lifecycleExportFilename(now), text, title: 'FileTube lifecycle log' });
    }, opt);
  }
  const clearBtn = doc.getElementById('lifecycle-log-clear-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      confirmDestructive({
        title: 'Clear the lifecycle log?',
        body: 'Every recorded line on this device is deleted. Export it first if you still need it.',
        confirmLabel: 'Clear log',
      }).then((yes) => {
        if (!yes) return;
        try { w.localStorage.removeItem(LIFECYCLE_LOG_STORAGE_KEY); } catch (_) { /* best-effort only */ }
        settingsNotice('Lifecycle log cleared', 'success');
      });
    }, opt);
  }
}

// Prefills the checkbox from whatever's currently stored -- mirrors
// `isDebugLifecycleEnabled()`'s own `=== '1'` check in player.js exactly, so
// the two never disagree about what counts as "on".
function loadDebugLifecycleControl() {
  const check = document.getElementById('debug-lifecycle-check');
  if (!check) return;
  let raw = null;
  try { raw = localStorage.getItem(DEBUG_LIFECYCLE_STORAGE_KEY); } catch (_) { /* storage disabled -- treat as off */ }
  check.checked = raw === '1';
}

// v1.44: home-row toggle prefill/wire (device-local, default ON -- stored '0'
// = off). Mirrors main.js's homeRowEnabled so the Settings UI and the home
// render never disagree.
function loadHomeRowControl(id, key) {
  const check = document.getElementById(id);
  if (!check) return;
  let raw = null;
  try { raw = localStorage.getItem(key); } catch (_) { /* storage disabled -- default on */ }
  check.checked = raw !== '0';
}
function wireHomeRowToggle(id, key, signal) {
  const check = document.getElementById(id);
  if (!check) return;
  check.addEventListener('change', (e) => {
    try {
      if (e.target.checked) localStorage.removeItem(key);
      else localStorage.setItem(key, '0');
    } catch (_) { /* storage disabled/full -- best-effort only */ }
  }, { signal });
}

// v1.44 T12: the customizable bottom-bar editor. Lists the optional items
// (labels below), each with a Show toggle + up/down reorder, driving the
// device-local config through common.js's exposed helpers. applyBottomNav-
// Customization re-renders the live bar immediately.
// v1.75: home + liked + settings joined the roster when the fixed anchors
// retired, so all twelve ids need a label here. The unit suite binds this map
// against common.js's live roster - an id without a label would otherwise
// render as its raw slug in Dean's Settings panel.
const BOTTOMBAR_LABELS = { home: 'Home', feed: 'Feed', liked: 'Liked', playlists: 'Playlists', history: 'History', subscriptions: 'Subscriptions', 'oneoff-download': 'Download', theme: 'Light / Dark', podcasts: 'Podcasts', music: 'Music', books: 'Books', pages: 'Pages', downloads: 'Downloads', settings: 'Settings' };
// (v1.67's card-corner editor retired in UI pass sweep S2: every card action now
// lives in the card's one action menu - kebab, long-press, right-click - so there
// is no corner layout left to pick. The stored cornerTL..BR settings are ignored.)

// ---- v1.77: the Library-icon editor ---------------------------------------
//
// Deliberately the card-corner editor's twin (per-user SERVER-persisted, one
// POST /api/me/settings key per change, no localStorage) rather than a third
// bespoke shape - including the QA S2 focus fix it earned: redrawing destroys
// the focused <select>, which strands a keyboard user, since Firefox fires
// `change` on every arrow press. The same slot's fresh select is re-focused.
//
// Unlike the corners there is no cross-slot filtering: two Library entries
// wearing the same icon is a legitimate choice, not a bug, so every slot
// offers the whole pool.
async function renderLibraryGlyphEditor(signal) {
  const host = document.getElementById('library-glyph-editor');
  if (!host) return;
  let settings = null;
  try {
    const r = await fetch('/api/auth/me');
    if (r.ok) {
      const me = await r.json();
      settings = me && me.settings;
    }
  } catch (_) { /* signed-out/offline: draw all-Default, which is today's look */ }
  drawLibraryGlyphEditor(host, settings || {}, signal);
}

function drawLibraryGlyphEditor(host, settings, signal) {
  host.innerHTML = '';
  // Retire R3: the editor is a grouped ui-list; each slot is a ui-row (the Library entry's name
  // as the title, its ui-select in the aside column the list sizes, style.css
  // .library-glyph-editor).
  LIBRARY_GLYPH_SLOTS.forEach((slot, slotIndex) => {
    const row = document.createElement('div');
    row.className = 'ui-row ui-row--default';
    row.setAttribute('role', 'listitem');
    const label = document.createElement('span');
    label.className = 'ui-row__title library-glyph-label';
    label.textContent = slot.name;
    // Sweep S8: a ui-select (the field styling + a chevron) trailing the label.
    const select = document.createElement('select');
    select.className = 'ui-select__native';
    select.setAttribute('aria-label', `${slot.name} icon`);
    const box = document.createElement('span');
    box.className = 'ui-select';
    box.appendChild(select);
    box.insertAdjacentHTML('beforeend', FOLDER_SELECT_CHEVRON);
    // The stored value, or the Default row when nothing valid is stored.
    select.innerHTML = buildGlyphOptionsHtml(settings[slot.key], true);
    select.addEventListener('change', () => {
      const value = select.value;
      const next = { ...settings, [slot.key]: value };
      // Repaint the live sidebar/bottom-bar entries immediately - this page
      // renders them, so the choice is visible without a reload.
      if (typeof applyLibraryGlyphs === 'function') applyLibraryGlyphs(next);
      drawLibraryGlyphEditor(host, next, signal);
      const fresh = host.querySelectorAll('select')[slotIndex];
      if (fresh) fresh.focus();
      fetch('/api/me/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [slot.key]: value }),
      })
        .then((res) => { if (!res.ok) throw new Error(`save failed: ${res.status}`); })
        .catch(() => {
          // Never leave the UI claiming a change stuck when it did not.
          // BOTH optimistic paints have to be undone, not just the picker:
          // the repaint above already changed the live sidebar/bottom-bar
          // entry, so re-seeding only the editor left the dropdown snapped
          // back to Default while the entry beside it still wore the glyph
          // the server had just rejected (QA gate v1.77 S6).
          showToast('Could not save the library icons.');
          if (typeof applyLibraryGlyphs === 'function') applyLibraryGlyphs(settings);
          renderLibraryGlyphEditor(signal);
        });
    }, { signal });
    const lead = document.createElement('span');
    lead.className = 'ui-row__lead';
    const media = document.createElement('span');
    media.className = 'ui-row__media';
    const body = document.createElement('span');
    body.className = 'ui-row__body';
    body.appendChild(label);
    const aside = document.createElement('span');
    aside.className = 'ui-row__aside';
    aside.appendChild(box);
    const actions = document.createElement('span');
    actions.className = 'ui-row__actions';
    row.append(lead, media, body, aside, actions);
    host.appendChild(row);
  });
}

// v1.382.0 (D11): Settings > Feed > Hidden and fewer - every item "Hide this" put aside (GET /api/feed/hidden: only what the
// viewer can still see) with Unhide, and every "Fewer from" name (the synced ft-feed-fewer list) with Remove. Text only.
const FEED_TUNING_KIND_WORDS = { media: 'Video', podcast: 'Episode', book: 'Book', song: 'Song' };
const FEED_FEWER_TYPE_WORDS = { channel: 'Channel', show: 'Show', artist: 'Artist', author: 'Author' };
function renderFeedTuning(doc, signal) {
  const d = doc || document;
  const win = d.defaultView || window;
  const FS = win.FileTubeFeedSettings;
  const host = d.getElementById('feed-tuning-list');
  const empty = d.getElementById('feed-tuning-empty');
  const U = win.ui;
  if (!FS || !host || !U) return Promise.resolve();
  const readFewer = () => { try { return FS.parseFewer(win.localStorage.getItem(FS.FEWER_KEY)); } catch (_) { return []; } };
  const button = (label, onClick) => {
    const b = U.button({ variant: 'tonal', size: 'sm', pill: true, label, doc: d });
    b.type = 'button';
    b.addEventListener('click', onClick, { signal });
    return b;
  };
  let hidden = [];
  const draw = () => {
    if (signal && signal.aborted) return;
    host.replaceChildren();
    hidden.forEach((it) => {
      host.appendChild(U.row({ doc: d, title: it.title || 'Untitled', meta: 'Hidden \u00b7 ' + (FEED_TUNING_KIND_WORDS[it.kind] || '') + (it.sub ? ' \u00b7 ' + it.sub : ''), actions: [button('Unhide', () => {
        fetch('/api/feed/hidden', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: it.kind, id: it.id }) })
          .then((r) => { if (r.ok) { hidden = hidden.filter((x) => x !== it); draw(); } })
          .catch(() => {});
      })] }));
    });
    readFewer().forEach((key) => {
      const type = key.slice(0, key.indexOf(':'));
      host.appendChild(U.row({ doc: d, title: FS.fewerLabel(key), meta: 'Fewer from \u00b7 ' + (FEED_FEWER_TYPE_WORDS[type] || ''), actions: [button('Remove', () => {
        try { win.localStorage.setItem(FS.FEWER_KEY, FS.serializeFewer(FS.fewerRemove(readFewer(), key))); } catch (_) { return; }
        draw();
      })] }));
    });
    if (empty) empty.hidden = host.children.length > 0;
  };
  draw();
  return fetch('/api/feed/hidden', { signal })
    .then((r) => (r.ok ? r.json() : { items: [] }))
    .then((body) => { hidden = Array.isArray(body && body.items) ? body.items : []; draw(); })
    .catch(() => { draw(); });
}

// v1.382.0 (plan 2026-10-10-feed-settings D1-D5): Settings > Feed. Every control reads and writes ONE synced key
// (ft-feed-settings) through the shared reading in public/js/feed-settings.js, so the page, the Feed and the server agree on
// what a value means. Reflect-on-load AND after the account's copy lands (a fresh device: prefs-sync's boot GET). D2: the
// last kind still on cannot be switched off (its switch is disabled, with the note). D4: "Where they start" is disabled
// with its reason while that kind shows New only (a new item always starts at the beginning).
const FEED_WHERE_NEW_ONLY_HELP = 'New items always start at the beginning, so this applies only when started ones show.';
function wireFeedSettingsPage(doc, signal) {
  const d = doc || document;
  const win = d.defaultView || window;
  const FS = win.FileTubeFeedSettings;
  const page = d.querySelector('details[data-collapse-key="feed"]');
  if (!FS || !page) return null;
  const read = () => { let raw = null; try { raw = win.localStorage.getItem(FS.SETTINGS_KEY); } catch (_) { /* storage off */ } return FS.normalize(raw); };
  const kindBox = (k) => d.getElementById('feed-kind-' + k);
  const note = d.getElementById('feed-kinds-note');
  const helps = {};
  FS.CHOICE_KINDS.forEach((k) => { const h = page.querySelector('[data-feed-where-help="' + k + '"]'); if (h) helps[k] = h.textContent; });
  function reflect() {
    const st = read();
    const onCount = FS.KINDS.filter((k) => st.off.indexOf(k) === -1).length;
    FS.KINDS.forEach((k) => {
      const box = kindBox(k);
      if (!box) return;
      box.checked = st.off.indexOf(k) === -1;
      box.disabled = box.checked && onCount <= 1; // D2: the last kind on stays on
    });
    if (note) note.textContent = onCount <= 1 ? 'Keep at least one on: switch another kind on to turn this one off.' : 'Keep at least one on. Watch later\'s videos and episodes follow its own switch.';
    FS.CHOICE_KINDS.forEach((k) => {
      const which = d.getElementById('feed-which-' + k);
      const where = d.getElementById('feed-where-' + k);
      const help = page.querySelector('[data-feed-where-help="' + k + '"]');
      const kindOn = st.off.indexOf(k) === -1;
      if (which) { which.value = st.which[k]; which.disabled = !kindOn; }
      if (where) {
        where.value = st.where[k];
        where.disabled = !kindOn || st.which[k] === 'new';
      }
      if (help) help.textContent = st.which[k] === 'new' ? FEED_WHERE_NEW_ONLY_HELP : helps[k];
    });
    const reel = d.getElementById('feed-reel');
    if (reel) reel.value = String(st.reel);
    const slice = d.getElementById('feed-slice');
    if (slice) slice.value = String(st.slice);
    const advance = d.getElementById('feed-advance'); // v1.383.0 (K1)
    if (advance) advance.checked = st.advance;
    const clip = d.getElementById('feed-clip'); // v1.383.0 (K5)
    if (clip) clip.value = String(st.clip);
    const music = d.getElementById('feed-music'); // v1.383.0 (K6)
    if (music) music.checked = st.music;
    const station = d.getElementById('feed-station');
    if (station) {
      // a stored station not (yet) in the list - the list has not loaded, or the station is gone - keeps an option of its own,
      // so drawing the page never rewrites the choice
      if (st.station && !Array.prototype.some.call(station.options, (o) => o.value === st.station)) station.appendChild(feedStationOption(d, st.station.replace(/^[a-z]+:/, ''), st.station));
      station.value = st.station;
      station.disabled = !st.music;
    }
    return st;
  }
  function save() {
    const st = read();
    FS.KINDS.forEach((k) => {
      const box = kindBox(k);
      if (!box) return;
      const i = st.off.indexOf(k);
      if (box.checked && i !== -1) st.off.splice(i, 1);
      else if (!box.checked && i === -1) st.off.push(k);
    });
    FS.CHOICE_KINDS.forEach((k) => {
      const which = d.getElementById('feed-which-' + k);
      const where = d.getElementById('feed-where-' + k);
      if (which) st.which[k] = which.value;
      if (where && !where.disabled) st.where[k] = where.value;
    });
    const reel = d.getElementById('feed-reel');
    if (reel) st.reel = Number(reel.value);
    const slice = d.getElementById('feed-slice');
    if (slice) st.slice = Number(slice.value);
    const advance = d.getElementById('feed-advance');
    if (advance) st.advance = advance.checked;
    const clip = d.getElementById('feed-clip');
    if (clip) st.clip = Number(clip.value);
    const music = d.getElementById('feed-music');
    if (music) st.music = music.checked;
    const station = d.getElementById('feed-station');
    if (station && !station.disabled) st.station = station.value;
    // the shared reading decides (an all-off value reads as the default, so the last switch can never turn the Feed off)
    try { win.localStorage.setItem(FS.SETTINGS_KEY, FS.serialize(st)); } catch (_) { /* storage off: nothing to keep */ }
    reflect();
  }
  renderFeedTuning(d, signal);
  page.addEventListener('change', (e) => {
    const t = e.target;
    if (t && (t.hasAttribute('data-feed-kind') || t.hasAttribute('data-feed-which') || t.hasAttribute('data-feed-where') || t.id === 'feed-reel' || t.id === 'feed-slice' || t.id === 'feed-advance' || t.id === 'feed-clip' || t.id === 'feed-music' || t.id === 'feed-station')) save();
  }, { signal });
  reflect();
  fillFeedStations(d, signal, reflect);
  // the account's copy can land after this page is drawn (a fresh device): draw it again then
  // (both lists: the choices and, gate r1 qa suggestion 2, the Fewer from names under Hidden and fewer)
  if (win.__ftPrefsSync && typeof win.__ftPrefsSync.whenBooted === 'function') win.__ftPrefsSync.whenBooted(() => { if (!signal || !signal.aborted) { reflect(); renderFeedTuning(d, signal); } });
  return { reflect, save };
}

// v1.383.0 (K6): the Station picker lists the viewer's own stations (GET /api/music/stations: only what they can see), hidden ones
// left out; "Chosen for you" stays first. Names are set as option TEXT, never markup.
function feedStationOption(d, text, value) {
  const o = d.createElement('option');
  o.value = value;
  o.textContent = text;
  return o;
}
function fillFeedStations(doc, signal, reflect) {
  const d = doc || document;
  const sel = d.getElementById('feed-station');
  if (!sel || typeof fetch !== 'function') return Promise.resolve();
  return fetch('/api/music/stations', { signal })
    .then((r) => (r.ok ? r.json() : { stations: [] }))
    .then((body) => {
      if (signal && signal.aborted) return;
      const list = Array.isArray(body && body.stations) ? body.stations.filter((st) => st && typeof st.key === 'string' && !st.hidden) : [];
      while (sel.options.length > 1) sel.remove(1);
      list.forEach((st) => sel.appendChild(feedStationOption(d, String(st.name || st.key), st.key)));
      reflect();
    })
    .catch(() => { /* the picker keeps Chosen for you (and a stored choice) */ });
}

function renderBottomBarEditor(signal) {
  const host = document.getElementById('bottombar-editor');
  const FT = typeof window !== 'undefined' ? window.FileTube : null;
  if (!host || !FT || !FT.readBottomNavConfig) return;
  // v1.391.0 (R2): the downloader tabs are not offered in a build whose host did not announce `mediaFetch`.
  const DOWNLOADER_TABS = ['oneoff-download', 'subscriptions', 'downloads'];
  const gateShut = typeof mediaFetchAllowed === 'function' && !mediaFetchAllowed();
  const optional = (FT.BOTTOM_NAV_OPTIONAL || []).filter((id) => !(gateShut && DOWNLOADER_TABS.indexOf(id) >= 0));
  const cfg = FT.readBottomNavConfig();
  // v1.75: the row order is the RESOLVER's resolved sequence, never a second
  // ordering walk of our own. The editor used to re-derive it (config order,
  // then unlisted roster order), which was fine while home/settings sat
  // outside the roster - but the moment they joined, that walk listed both at
  // the BOTTOM for any existing config (whose `order` cannot name them), and
  // one tap of a reorder button would then have written that as the real
  // order and thrown Home to the end of the user's bar. Asking the resolver
  // makes the panel's list and the bar's sequence the same answer by
  // construction, compat fallbacks included.
  // (Adversarial gate S4: the previous `: { sequence: optional.slice(), ... }`
  // fallback arm was unreachable - resolveBottomNavLayout is exported from the
  // same block as readBottomNavConfig, which the guard above already requires -
  // and if it HAD fired it would have ticked all twelve boxes including the
  // default-hidden ones. A dead arm that lies is worse than no arm.)
  const layout = FT.resolveBottomNavLayout(optional, cfg);
  const items = layout.sequence;
  // Checked-ness comes from the SAME resolution, not from a second copy of the
  // hidden/shown/default-hidden formula (the one-decision-function rule).
  //
  // It resolves against the ROSTER, deliberately, so a tick means "I want this
  // in my bar whenever it is available" - which is what the panel's own copy
  // promises ("Some items only appear when their feature is enabled"). The gate
  // (round 2, S3) proposed resolving against the live bar instead, so the ticks
  // would always mirror what is on screen; I measured that trade and did not
  // take it. Availability-based ticks make the Subscriptions/Download rows
  // un-tickable on a module-off device: the box would spring back on the next
  // render even though the config write succeeded, which is a worse lie than
  // the one it fixes. The residual it leaves is narrow and cosmetic - a config
  // that hides every MOUNTED id while opting in only unmounted ones shows its
  // ticks against a floored default bar - and the change-time floor below means
  // this panel can no longer author that state; only a hand-edited config, or
  // disabling a module after the fact, can reach it.
  const visibleSet = new Set(layout.visible);
  // The FLOOR is checked against the ids the bar ACTUALLY mounts, not the
  // roster: on a device with the yt-dlp module off, leaving only Subscriptions
  // and Download ticked satisfies a roster-shaped floor (two visible) while the
  // real bar has nothing at all and falls back to the default - the panel would
  // then show ten empty boxes over a fully populated bar (adversarial gate S4).
  // setup.html carries the bar itself, so the live list is right here.
  //
  // Read at CHANGE time, not at render time (QA gate round 2). The two
  // capability probes resolve asynchronously, so a snapshot taken while the
  // panel renders usually holds only the ten static ids on a hard load, and the
  // same un-check would be refused after a reload but accepted after in-app
  // navigation - the identical async-injection-leaks-into-behaviour class this
  // wave just fixed in the resolver.
  const livePresentIds = () => {
    const els = document.querySelectorAll('#bottom-nav .bottom-nav-item');
    const ids = Array.prototype.map.call(els, (el) => el.getAttribute('data-nav')).filter(Boolean);
    return ids.length ? ids : optional;
  };

  host.innerHTML = '';
  items.forEach((id, index) => {
    // Retire R3: each item is a ui-row of the grouped ui-list host wearing the ui-reorder
    // primitive (the drag states and the grip are ui.css's): the grip in the media column the
    // list sizes (style.css .bottombar-editor), the name as the title, the switch trailing.
    const row = document.createElement('div');
    row.className = 'ui-row ui-row--default ui-reorder';
    row.setAttribute('role', 'listitem');
    // v1.76 (Dean: the up/down arrows "just suck"): the handle replaces both
    // buttons. It is the drag grip AND the keyboard control - wireReorderable
    // gives it tabindex/role/aria-label and arrow-key reorder below, so
    // deleting the buttons costs no accessibility.
    const handle = document.createElement('span');
    handle.className = 'ui-reorder__handle';
    handle.title = 'Drag to reorder';
    const label = document.createElement('span');
    label.className = 'ui-row__title bottombar-editor-label';
    label.textContent = BOTTOMBAR_LABELS[id] || id;
    // Sweep S8: the Show control is a switch (a native checkbox wearing .ui-switch, so the
    // .checked/change wiring below is unchanged), named for its item; no inline style.
    const toggle = document.createElement('span');
    toggle.className = 'ui-row__actions';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute('role', 'switch');
    cb.className = 'ui-switch';
    cb.setAttribute('aria-label', 'Show ' + (BOTTOMBAR_LABELS[id] || id));
    cb.checked = visibleSet.has(id);
    toggle.appendChild(cb);

    cb.addEventListener('change', () => {
      const c = FT.readBottomNavConfig();
      const h = new Set(Array.isArray(c.hidden) ? c.hidden : []);
      const sh = new Set(Array.isArray(c.shown) ? c.shown : []);
      // One uniform rule: checked = out of `hidden` AND into `shown` (the
      // shown entry only matters for default-hidden ids; harmless else).
      if (cb.checked) { h.delete(id); sh.add(id); } else { h.add(id); sh.delete(id); }
      c.hidden = Array.from(h);
      c.shown = Array.from(sh);
      // v1.75 FLOOR (ruling R2): with Home and Settings hidable, the last
      // un-check would leave a fixed, empty, un-navigable strip. Refuse it
      // here rather than writing a config the resolver then has to override -
      // `flooredToDefault` is precisely "this config empties the bar", asked
      // of the same function that would have to clean up after it.
      if (FT.resolveBottomNavLayout(livePresentIds(), c).flooredToDefault === true) {
        cb.checked = true; // put the tick back; nothing is persisted
        showToast('Keep at least one item in the bottom bar.');
        return;
      }
      FT.writeBottomNavConfig(c);
      if (FT.applyBottomNavCustomization) FT.applyBottomNavCustomization();
    }, { signal });
    const lead = document.createElement('span');
    lead.className = 'ui-row__lead';
    const media = document.createElement('span');
    media.className = 'ui-row__media';
    media.appendChild(handle);
    const body = document.createElement('span');
    body.className = 'ui-row__body';
    body.appendChild(label);
    const aside = document.createElement('span');
    aside.className = 'ui-row__aside';
    row.append(lead, media, body, aside, toggle);
    host.appendChild(row);
  });

  // v1.76: drag-to-reorder (pointer events - mouse, touch and pen alike),
  // replacing the up/down buttons. `moveBottomBarItem` is UNCHANGED: it still
  // takes (items, from, to) and still persists the FULL resolved roster, which
  // is what releases the v1.75 compat pins on home/settings. The gesture layer
  // decides nothing about ordering or persistence.
  //
  // Resolved through window.FileTube when the bare global is absent: setup.js
  // is required as a plain Node module by its jsdom tests, where common.js was
  // never evaluated into the page.
  // Deliberately NOT guarded by a `typeof === 'function'` check: common.js
  // always loads before setup.js in the browser, so such a guard could never
  // be false in production, and a silent no-op would leave the panel looking
  // reorderable while doing nothing. A missing helper should be loud.
  const wireRows = (typeof wireReorderable === 'function') ? wireReorderable : FT.wireReorderable;
  wireRows(host, {
    rowSelector: '.ui-reorder',
    handleSelector: '.ui-reorder__handle',
    focusKey: 'bottombar-editor',
    labelOf: (i) => BOTTOMBAR_LABELS[items[i]] || items[i],
    onReorder: (from, to) => moveBottomBarItem(items, from, to, signal),
    signal,
  });
}
function moveBottomBarItem(items, from, to, signal) {
  if (to < 0 || to >= items.length) return;
  const FT = window.FileTube;
  const arr = items.slice();
  const [moved] = arr.splice(from, 1);
  arr.splice(to, 0, moved);
  const c = FT.readBottomNavConfig();
  c.order = arr;
  FT.writeBottomNavConfig(c);
  if (FT.applyBottomNavCustomization) FT.applyBottomNavCustomization();
  renderBottomBarEditor(signal);
}

// ---- v1.201 (Dean): "Share with AI" prompt editor ----------------------------
//
// Renders `settings.transcriptAiPrompts` (GET /api/settings) as one row per
// prompt - a name input, a prompt textarea, Remove - plus "Add prompt". Every
// edit saves the WHOLE list (the server validates + normalizes and returns
// the canonical rows with ids), debounced per keystroke so typing a prompt
// is one POST, not forty. createElement/textContent only (prompt text is
// user-authored). A 400 (empty name/text, duplicate name, too long) lands in
// the section's field-error line and the rows stay as typed so the user can
// fix them; a successful save re-renders from the server's answer.
function renderTranscriptAiPromptsEditor(signal) {
  const host = document.getElementById('transcript-ai-prompts');
  const addBtn = document.getElementById('transcript-ai-add-btn');
  const errorEl = document.getElementById('transcript-ai-error');
  if (!host || !addBtn) return;
  let prompts = [];
  let saveTimer = null;

  // Every row as typed. A NEW row (no server id yet) is part of the list
  // only once it is WHOLE - name and text both non-blank. Gate finding
  // (both seats): the blank "Add prompt" row used to ride along in every
  // POST and 400 the whole list, so a fresh prompt tripped an error on its
  // first keystroke, a Remove of another row did not persist, and edits to
  // existing prompts were lost (a 400 in the error line was the only trace) while the blank row existed. A row
  // that HAS an id always goes, so blanking an existing prompt still
  // surfaces the server's 400 as designed.
  function readRows() {
    return Array.from(host.querySelectorAll('.transcript-ai-prompt')).map((row) => ({
      id: row.dataset.promptId || undefined,
      name: row.querySelector('.transcript-ai-prompt-name').value,
      text: row.querySelector('.transcript-ai-prompt-text').value,
    })).filter((r) => r.id || (r.name.trim() !== '' && r.text.trim() !== ''));
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }

  let saveSeq = 0; // gate finding: an in-flight response must never clobber a newer burst
  let lastSaved = null; // JSON of the list the server last confirmed - an unchanged list is not re-POSTed
  async function saveNow() {
    saveTimer = null;
    const rowsNow = readRows();
    const key = JSON.stringify(rowsNow.map((r) => [r.id || '', r.name.trim(), r.text.trim()]));
    if (key === lastSaved) { setFieldError(errorEl, null); return; } // e.g. typing into a still-incomplete new row, or reverting a 400'd edit to the saved value
    const seq = ++saveSeq;
    const data = await saveAutomationSetting('transcriptAiPrompts', rowsNow, errorEl);
    if (seq !== saveSeq) return; // a newer save superseded this one - its answer wins
    if (!data || !Array.isArray(data.transcriptAiPrompts)) return; // 400: rows stay as typed, error shown
    prompts = data.transcriptAiPrompts;
    lastSaved = JSON.stringify(prompts.map((r) => [r.id || '', r.name, r.text]));
    // Re-render (ids assigned / trimming applied) ONLY when nothing newer is
    // pending and no field is focused, so a save never yanks the caret or
    // reverts keystrokes typed while the request was in flight.
    if (saveTimer === null && !host.contains(document.activeElement)) render();
  }

  function render() {
    host.replaceChildren();
    prompts.forEach((prompt) => {
      // Retire R3: a prompt is a .transcript-ai-prompt card wearing the ui-reorder primitive.
      const row = document.createElement('div');
      row.className = 'transcript-ai-prompt ui-reorder';
      if (prompt.id) row.dataset.promptId = prompt.id;
      const head = document.createElement('div');
      head.className = 'transcript-ai-prompt-head';
      // v1.202 (Dean: "draggable/sortable, no sort buttons"): the ONE
      // gesture layer - wireReorderable below, with this handle as both the
      // pointer grip and the keyboard control (arrow keys), exactly the
      // bottom-bar editor's shape. The list order IS the saved order.
      const handle = document.createElement('span');
      handle.className = 'ui-reorder__handle';
      handle.title = 'Drag to reorder';
      head.appendChild(handle);
      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'ui-field__input transcript-ai-prompt-name';
      name.placeholder = 'Prompt name (e.g. Summarize)';
      name.maxLength = 60;
      name.value = prompt.name || '';
      name.setAttribute('aria-label', 'Prompt name');
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'ui-btn ui-btn--danger ui-btn--sm transcript-ai-prompt-remove';
      removeBtn.textContent = 'Remove';
      head.appendChild(name);
      head.appendChild(removeBtn);
      const text = document.createElement('textarea');
      text.className = 'ui-field__input transcript-ai-prompt-text';
      text.placeholder = 'What to ask the AI - it goes in front of the transcript.';
      text.maxLength = 4000;
      text.value = prompt.text || '';
      text.setAttribute('aria-label', 'Prompt text');
      row.appendChild(head);
      row.appendChild(text);
      host.appendChild(row);
      name.addEventListener('input', scheduleSave, { signal });
      text.addEventListener('input', scheduleSave, { signal });
      // Sweep S8 (D4.8): removing a SAVED or filled-in prompt is confirmed first (the list
      // saves on change, instance-wide); an empty unsaved row just goes.
      removeBtn.addEventListener('click', async () => {
        const filled = !!row.dataset.promptId || name.value.trim() !== '' || text.value.trim() !== '';
        if (filled) {
          const label = name.value.trim();
          const yes = await confirmDestructive({
            title: 'Remove ' + (label ? 'the "' + label + '" prompt' : 'this prompt') + '?',
            body: 'It is removed for everyone on this server, and the Share with AI action loses it.',
            confirmLabel: 'Remove',
          });
          if (!yes || !row.isConnected) return;
        }
        row.remove();
        if (saveTimer) clearTimeout(saveTimer);
        saveNow();
      }, { signal });
    });
    wireRows();
  }

  // Re-wired after EVERY render AND after every DOM move (the helper closes
  // over the row list and each handle's index at wire time - gate CRITICAL:
  // without the re-wire a second gesture before a re-render scrambled the
  // order or left the DOM disagreeing with the server). Each wiring gets its
  // own AbortController so the previous listeners die with it; the view's
  // signal aborts whichever wiring is current.
  let wireCtl = null;
  function wireRows() {
    if (wireCtl) wireCtl.abort();
    wireCtl = new AbortController();
    const wireSignal = wireCtl.signal;
    if (signal) signal.addEventListener('abort', () => wireCtl.abort(), { once: true, signal: wireSignal });
    wireReorderable(host, {
      rowSelector: '.ui-reorder',
      handleSelector: '.ui-reorder__handle',
      labelOf: (index) => {
        const row = host.querySelectorAll('.transcript-ai-prompt')[index];
        const typed = row ? row.querySelector('.transcript-ai-prompt-name').value.trim() : '';
        return typed || 'prompt';
      },
      focusKey: 'transcript-ai-prompts',
      onReorder: (fromIndex, toIndex) => {
        const rows = Array.from(host.querySelectorAll('.transcript-ai-prompt'));
        const row = rows[fromIndex];
        const target = rows[toIndex];
        if (!row || !target || row === target) return;
        if (toIndex > fromIndex) target.after(row); else target.before(row);
        prompts = readRows();
        wireRows();
        if (saveTimer) clearTimeout(saveTimer);
        saveNow(); // a drop is a deliberate act, not a keystroke - no debounce
      },
      signal: wireSignal,
    });
  }

  addBtn.addEventListener('click', () => {
    // A blank row is NOT saved until it has a name and text (the server
    // would 400 it) - it just appears for editing.
    prompts = readRows().concat([{ name: '', text: '' }]);
    render();
    const rows = host.querySelectorAll('.transcript-ai-prompt-name');
    if (rows.length) rows[rows.length - 1].focus();
  }, { signal });

  fetch('/api/settings')
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      if (signal.aborted) return;
      prompts = (s && Array.isArray(s.transcriptAiPrompts)) ? s.transcriptAiPrompts : [];
      lastSaved = JSON.stringify(prompts.map((r) => [r.id || '', r.name, r.text]));
      render();
    })
    .catch(() => { if (!signal.aborted) setFieldError(errorEl, 'Could not load the prompts.'); });
}

// GET /api/settings on load: populate all four controls, plus the
// size-cap placeholder from effectiveCacheMaxBytes (the env-var/5GB
// default that applies whenever no UI override is persisted).
async function loadAutomationSettings() {
  try {
    const r = await fetch('/api/settings');
    const s = await r.json();
    const scanSelect = document.getElementById('scan-interval-select');
    if (scanSelect) scanSelect.value = String(s.scanIntervalMinutes);
    const pruneCheck = document.getElementById('prune-missing-check');
    if (pruneCheck) pruneCheck.checked = !!s.pruneMissing;
    // v1.16.0 FR-3 (T3): autoplay-next toggle, OFF by default.
    const autoplayNextCheck = document.getElementById('autoplay-next-check');
    if (autoplayNextCheck) autoplayNextCheck.checked = !!s.autoplayNext;
    // v1.27.0 (EXPERIMENTAL): background-audio-for-video toggle, OFF by
    // default -- mirrors autoplayNext's own prefill exactly.
    const backgroundAudioCheck = document.getElementById('background-audio-check');
    if (backgroundAudioCheck) backgroundAudioCheck.checked = !!s.backgroundAudioForVideo;
    // v1.202: manual-attribution opt-in, OFF by default (same prefill shape).
    const attributeControlCheck = document.getElementById('attribute-control-check');
    if (attributeControlCheck) attributeControlCheck.checked = !!s.attributeControlEnabled;
    // Performance diagnostics opt-in, OFF by default (same prefill shape). The
    // "Open" button is revealed only when the feature is on (the /diag page 404s
    // otherwise), so mirror the checkbox state onto it.
    const perfDiagCheck = document.getElementById('perf-diag-check');
    if (perfDiagCheck) perfDiagCheck.checked = !!s.perfDiagnosticsEnabled;
    const perfDiagOpenBtn = document.getElementById('perf-diag-open-btn');
    if (perfDiagOpenBtn) perfDiagOpenBtn.hidden = !s.perfDiagnosticsEnabled;
    // v1.35: deterministic background audio, OFF by default.
    const preExtractAudioCheck = document.getElementById('pre-extract-audio-check');
    if (preExtractAudioCheck) preExtractAudioCheck.checked = !!s.preExtractAudio;
    // v1.121: background-audio position pre-sync (lock-blip tuning), OFF by default.
    const bgAudioSyncCheck = document.getElementById('bg-audio-sync-check');
    if (bgAudioSyncCheck) bgAudioSyncCheck.checked = !!s.bgAudioSyncPosition;
    // v1.41.6: relocate hydrated imports into their channel folder. ON by
    // default -- so an older server (or a fetch that returned no such key) must
    // NOT render this as off: `!== false` keeps `undefined` checked, matching
    // the server's own default.
    const relocateHydratedCheck = document.getElementById('relocate-hydrated-check');
    if (relocateHydratedCheck) relocateHydratedCheck.checked = s.relocateHydratedImports !== false;
    // v1.51: the notification bell's instance toggle -- default-on, so the
    // prefill mirrors relocateHydratedImports' `!== false` posture.
    const notificationsEnabledCheck = document.getElementById('notifications-enabled-check');
    if (notificationsEnabledCheck) notificationsEnabledCheck.checked = s.notificationsEnabled !== false;
    // v1.34 T4: custom-vs-native mobile video controls, OFF (native) by default.
    const mobileCustomPlayerCheck = document.getElementById('mobile-custom-player-check');
    if (mobileCustomPlayerCheck) mobileCustomPlayerCheck.checked = !!s.mobileCustomPlayer;
    // v1.34: default home sort (release-date out of the box).
    const defaultSortSelect = document.getElementById('default-sort-select');
    if (defaultSortSelect) defaultSortSelect.value = typeof s.defaultSort === 'string' && s.defaultSort !== '' ? s.defaultSort : 'release-date';
    const cacheAgeSelect = document.getElementById('cache-age-select');
    if (cacheAgeSelect) cacheAgeSelect.value = String(s.cacheMaxAgeDays);
    // v1.65: trash retention (same select pattern).
    const trashRetentionSelect = document.getElementById('trash-retention-select');
    if (trashRetentionSelect) trashRetentionSelect.value = String(s.trashRetentionDays);
    // Chapter Snap (2026-09-24): the lead-in (a stored value not on the list keeps its own option).
    const leadInSelect = document.getElementById('chapter-snap-leadin-select');
    if (leadInSelect && typeof s.chapterSnapLeadInSec === 'number') {
      const v = String(s.chapterSnapLeadInSec);
      if (!Array.prototype.some.call(leadInSelect.options, (o) => o.value === v)) {
        const extra = document.createElement('option');
        extra.value = v;
        extra.textContent = v + ' seconds';
        leadInSelect.appendChild(extra);
      }
      leadInSelect.value = v;
    }
    const capInput = document.getElementById('cache-cap-input');
    if (capInput) {
      capInput.value = s.cacheMaxBytes != null ? bytesToGb(s.cacheMaxBytes) : '';
      const defaultGb = bytesToGb(s.effectiveCacheMaxBytes);
      capInput.placeholder = defaultGb != null ? `${defaultGb} GB (default)` : 'Default';
    }
    // v1.14.0 item 4: remember the saved value and (re-)populate the
    // select — whichever of loadConfig()/loadAutomationSettings()
    // resolves last applies the saved selection (see
    // populateDefaultViewSelect() above).
    loadedDefaultView = typeof s.defaultView === 'string' ? s.defaultView : '';
    populateDefaultViewSelect();
    // v1.32 (custom logo) / v1.33.1 (per-mode variants): reflect which
    // variants are currently set.
    updateLogoControls(!!s.customLogo, !!s.customLogoDark);
  } catch (err) {
    console.error('Failed to load automation settings:', err);
  } finally {
    // v1.102 (tranche 4 shimmer): the automation toggles ship `data-loading`
    // (shimmered, hidden) so they never flash their static default then flip to
    // the server value. Reveal them ALL here - on the single /api/settings
    // settle, success OR error - so they appear together in final state. On a
    // fetch failure they reveal showing their static HTML defaults, which is a
    // usable fallback (the alternative, a permanent shimmer, is worse).
    revealAutomationToggles();
  }
}

// Drop the reveal-once barrier from every /api/settings-fed automation toggle.
// Idempotent; safe to call once loadAutomationSettings has set (or failed to
// set) their values.
function revealAutomationToggles() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.reveal-toggle[data-loading]').forEach((el) => {
    el.removeAttribute('data-loading');
  });
}

// ---- v1.32 (Dean, "white-label"): custom header logo -----------------------
// Upload posts the RAW image bytes (route-scoped express.raw server-side --
// no multipart machinery in this app) with the file's own Content-Type;
// the server validates the type allowlist + magic bytes + 1 MB cap.
const LOGO_ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

// v1.33.1: tracks each variant's set/unset state so the shared status line
// can describe the combined situation after any upload/reset.
const logoVariantState = { light: false, dark: false };

function describeLogoState() {
  const { light, dark } = logoVariantState;
  if (light && dark) return 'Custom light + dark logos active.';
  if (light) return 'Custom logo active (used for both modes until a dark one is uploaded).';
  if (dark) return 'Custom dark logo active (used for both modes until a light one is uploaded).';
  return 'Using the default FileTube logo.';
}

function updateLogoControls(hasLight, hasDark) {
  logoVariantState.light = !!hasLight;
  logoVariantState.dark = !!hasDark;
  const lightReset = document.getElementById('logo-reset-btn');
  const darkReset = document.getElementById('logo-reset-btn-dark');
  const statusEl = document.getElementById('logo-status');
  if (lightReset) lightReset.hidden = !logoVariantState.light;
  if (darkReset) darkReset.hidden = !logoVariantState.dark;
  setActionStatus(statusEl, describeLogoState());
}

// Wires ONE variant's upload/reset pair against the variant-scoped routes
// (v1.33.1: `?variant=dark` for the dark set; the plain route stays the
// light/default one, byte-compatible with v1.32).
function wireLogoVariantControls(variant, inputId, uploadId, resetId) {
  const fileInput = document.getElementById(inputId);
  const uploadBtn = document.getElementById(uploadId);
  const resetBtn = document.getElementById(resetId);
  const statusEl = document.getElementById('logo-status');
  if (!fileInput || !uploadBtn || !resetBtn) return;
  const routeSuffix = variant === 'dark' ? '?variant=dark' : '';

  uploadBtn.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = ''; // allow re-selecting the same file later
    if (!file) return;
    if (!LOGO_ALLOWED_TYPES.includes(file.type)) {
      setActionStatus(statusEl, 'Logo must be a PNG, JPEG, or WebP image.', 'error');
      return;
    }
    if (file.size > 1024 * 1024) {
      setActionStatus(statusEl, 'Logo is too large (max 1 MB).', 'error');
      return;
    }
    setActionStatus(statusEl, 'Uploading…', 'busy');
    try {
      const r = await fetch('/api/settings/logo' + routeSuffix, {
        method: 'POST',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setActionStatus(statusEl, body.error || 'Upload failed.', 'error');
        return;
      }
      updateLogoControls(
        variant === 'light' ? true : logoVariantState.light,
        variant === 'dark' ? true : logoVariantState.dark
      );
      // Swap the live header immediately so the change is visible without a
      // reload (same helper every page's boot uses; it resolves the variant
      // for the CURRENT mode itself). `true` = force: a REPLACED same-variant
      // logo must bypass the src-equality short-circuit and cache-bust.
      if (typeof applyCustomLogoIfSet === 'function') applyCustomLogoIfSet(true);
    } catch (err) {
      setActionStatus(statusEl, 'Upload failed (network error).', 'error');
    }
  });

  resetBtn.addEventListener('click', async () => {
    const yes = await confirmDestructive({
      title: 'Remove the ' + variant + '-mode logo?',
      body: 'The header goes back to the "FileTube" text' + (variant === 'dark' ? ' in dark mode' : ' in light mode') + ' (or to your other logo, if you uploaded one). You can upload it again at any time.',
      confirmLabel: 'Remove',
    });
    if (!yes) return;
    try {
      const r = await fetch('/api/settings/logo' + routeSuffix, { method: 'DELETE' });
      if (!r.ok) {
        setActionStatus(statusEl, 'Could not reset the logo.', 'error');
        return;
      }
      updateLogoControls(
        variant === 'light' ? false : logoVariantState.light,
        variant === 'dark' ? false : logoVariantState.dark
      );
      // The header swap only ever goes text->img in-page; going back to the
      // text logo (or the surviving variant) cleanly is a reload's job.
      window.location.reload();
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Could not reset the logo (network error).';
    }
  });
}

function wireLogoControls() {
  wireLogoVariantControls('light', 'logo-file-input', 'logo-upload-btn', 'logo-reset-btn');
  wireLogoVariantControls('dark', 'logo-file-input-dark', 'logo-upload-btn-dark', 'logo-reset-btn-dark');
}

// GET /api/cache/size -> "Current size: X" via the shared formatFileSize.
async function loadCacheSize() {
  const el = document.getElementById('cache-size-display');
  if (!el) return;
  try {
    const r = await fetch('/api/cache/size');
    const s = await r.json();
    el.textContent = 'Current size: ' + formatFileSize(s.bytes);
  } catch (err) {
    el.textContent = 'Current size: unknown';
    console.error('Failed to load cache size:', err);
  }
}

// Renders the "Last scanned"/scanning-progress line from a /api/scan-status
// payload. Shared by the initial load and the in-place poller below.
function renderScanStatusLine(s) {
  const el = document.getElementById('automation-scan-status');
  if (!el) return;
  if (s.scanning) {
    setActionStatus(el, `Scanning library… ${s.fileCount} file(s) found so far`, 'busy');
  } else {
    const last = s.lastScan ? formatRelativeTime(new Date(s.lastScan).getTime()) : 'never';
    setActionStatus(el, `Last scanned: ${last}`);
  }
}

// Non-redirecting scan-status poller for this box. NOTE: the existing
// pollScanStatus() above (used by "Save & Scan Library") navigates to "/"
// when the scan finishes -- fine for the folders flow, but wrong here: a
// user watching "Scan now" on the Settings page shouldn't be bounced off
// the page they're editing. This poller just keeps refreshing the
// "Last scanned" line (and the cache-size display, since a scan can touch
// on-disk state) in place until the scan completes.
function pollAutomationScanStatus() {
  if (!controller || controller.signal.aborted) return; // view torn down -- stop the chain
  const btn = document.getElementById('scan-now-btn');
  fetch('/api/scan-status')
    .then(r => r.json())
    .then(s => {
      if (!controller || controller.signal.aborted) return;
      renderScanStatusLine(s);
      if (s.scanning) {
        setTimeout(pollAutomationScanStatus, 1000);
      } else {
        setButtonBusy(btn, false);
        loadCacheSize();
      }
    })
    .catch(() => {
      // Transient fetch failure -- retry rather than leaving the button
      // stuck disabled or surfacing an error on the settings page.
      if (!controller || controller.signal.aborted) return;
      setTimeout(pollAutomationScanStatus, 1500);
    });
}

// GET /api/scan-status on load: populate the line, and join an
// already-in-progress scan (e.g. the periodic timer fired while this page
// was loading) instead of showing a stale "Last scanned" line.
async function loadScanStatusLine() {
  try {
    const r = await fetch('/api/scan-status');
    const s = await r.json();
    renderScanStatusLine(s);
    if (s.scanning) {
      setButtonBusy(document.getElementById('scan-now-btn'), true);
      pollAutomationScanStatus();
    }
  } catch (err) {
    console.error('Failed to load scan status:', err);
  }
}

// ---- v1.38.0 Part A: book folders --------------------------------------------
//
// A thin UI over the EXISTING, already-validated /api/books/config +
// /api/books/scan routes (config was API-only since v1.37.0). Book roots are an
// unordered set of paths -- no display-name/hide/reorder (that machinery is
// media-only). Rows are built with createElement/textContent (XSS-safe for the
// folder-path strings, no escapeHtml/innerHTML interpolation needed).

function renderBookFolders() {
  const container = document.getElementById('book-folders-builder-list');
  if (!container) return;
  container.innerHTML = '';
  if (bookFolders.length === 0) {
    container.innerHTML = '<div class="empty-folders-msg">No book folders configured yet. Add one above.</div>';
    return;
  }
  bookFolders.forEach((folder, index) => {
    const row = document.createElement('div');
    row.className = 'folder-item';
    const pathWrap = document.createElement('div');
    pathWrap.className = 'folder-item-body';
    const pathText = document.createElement('div');
    pathText.className = 'folder-path-text';
    pathText.title = folder;
    pathText.textContent = folder;
    pathWrap.appendChild(pathText);
    row.appendChild(pathWrap);
    row.insertAdjacentHTML('beforeend', folderRemoveBtnHtml(folder, index));
    const removeBtn = row.lastElementChild;
    // Sweep S8 (D4.8): confirmed first; the folder leaves this form only on yes (Save persists).
    removeBtn.addEventListener('click', async () => {
      if (!(await confirmFolderRemove(folder, 'book'))) return;
      const at = bookFolders.indexOf(folder);
      if (at === -1) return;
      bookFolders.splice(at, 1);
      renderBookFolders();
    }, { signal: controller.signal });
    container.appendChild(row);
  });
}

async function loadBookConfig() {
  try {
    const r = await fetch('/api/books/config');
    if (!r.ok) return; // books disabled / no folders -> leave the empty state
    const data = await r.json();
    bookFolders = Array.isArray(data.folders) ? data.folders.slice() : [];
    renderBookFolders();
  } catch (err) {
    console.error('Failed to load book folders:', err);
  }
}

function pollBookScanStatus() {
  const status = document.getElementById('book-scan-status');
  fetch('/api/books/scan-status')
    .then((r) => r.json())
    .then((s) => {
      if (!status) return;
      if (s && s.scanning) {
        setActionStatus(status, 'Scanning books…', 'busy');
        setTimeout(pollBookScanStatus, 1000);
      } else {
        setActionStatus(status, s && s.lastScan ? 'Books scanned.' : 'Idle.');
      }
    })
    .catch(() => {});
}

function wireBookFolderControls(signal) {
  const addBtn = document.getElementById('add-book-folder-btn');
  const input = document.getElementById('new-book-folder-path');
  if (addBtn && input) {
    const add = () => {
      const v = input.value.trim();
      if (!v) return;
      if (bookFolders.includes(v)) { settingsNotice('This book folder is already added.'); return; }
      bookFolders.push(v);
      renderBookFolders();
      input.value = '';
    };
    addBtn.addEventListener('click', add, { signal });
    input.addEventListener('keypress', (e) => { if (e.key === 'Enter') add(); }, { signal });
  }

  const saveBtn = document.getElementById('save-book-config-btn');
  const status = document.getElementById('book-scan-status');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      setActionStatus(status, 'Saving…', 'busy');
      try {
        const r = await fetch('/api/books/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folders: bookFolders }),
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          // The server validated/deduped/overlap-checked; reflect its list back
          // and reflect that it already kicked a scan.
          bookFolders = Array.isArray(data.folders) ? data.folders.slice() : bookFolders;
          renderBookFolders();
          setActionStatus(status, 'Saved — scanning books…', 'busy');
          pollBookScanStatus();
        } else {
          // Surface the server's readable error (existence / media-overlap).
          setActionStatus(status, (data && data.error) || 'Could not save book folders.', 'error');
        }
      } catch (err) {
        setActionStatus(status, 'Could not save book folders.', 'error');
        console.error('Save book folders failed:', err);
      }
    }, { signal });
  }

  const scanBtn = document.getElementById('scan-books-btn');
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      setButtonBusy(scanBtn, true);
      try {
        await fetch('/api/books/scan', { method: 'POST' });
        pollBookScanStatus();
      } catch (err) {
        console.error('Book scan failed to start:', err);
      } finally {
        setButtonBusy(scanBtn, false);
      }
    }, { signal });
  }
}

// ---- v1.44 music folders (mirrors the book-folder controls verbatim) --------

function renderMusicFolders() {
  const container = document.getElementById('music-folders-builder-list');
  if (!container) return;
  container.innerHTML = '';
  if (musicFolders.length === 0) {
    container.innerHTML = '<div class="empty-folders-msg">No music folders configured yet. Add one above.</div>';
    return;
  }
  musicFolders.forEach((folder, index) => {
    const row = document.createElement('div');
    row.className = 'folder-item';
    const pathWrap = document.createElement('div');
    pathWrap.className = 'folder-item-body';
    const pathText = document.createElement('div');
    pathText.className = 'folder-path-text';
    pathText.title = folder;
    pathText.textContent = folder;
    pathWrap.appendChild(pathText);
    row.appendChild(pathWrap);
    row.insertAdjacentHTML('beforeend', folderRemoveBtnHtml(folder, index));
    const removeBtn = row.lastElementChild;
    // Sweep S8 (D4.8): confirmed first; the folder leaves this form only on yes (Save persists).
    removeBtn.addEventListener('click', async () => {
      if (!(await confirmFolderRemove(folder, 'music'))) return;
      const at = musicFolders.indexOf(folder);
      if (at === -1) return;
      musicFolders.splice(at, 1);
      renderMusicFolders();
    }, { signal: controller.signal });
    container.appendChild(row);
  });
}

async function loadMusicConfig() {
  try {
    const r = await fetch('/api/music/config');
    if (!r.ok) return; // music disabled / no folders -> leave the empty state
    const data = await r.json();
    musicFolders = Array.isArray(data.folders) ? data.folders.slice() : [];
    renderMusicFolders();
  } catch (err) {
    console.error('Failed to load music folders:', err);
  }
}

function pollMusicScanStatus() {
  const status = document.getElementById('music-scan-status');
  fetch('/api/music/scan-status')
    .then((r) => r.json())
    .then((s) => {
      if (!status) return;
      if (s && s.scanning) {
        setActionStatus(status, 'Scanning music…', 'busy');
        setTimeout(pollMusicScanStatus, 1000);
      } else {
        setActionStatus(status, s && s.lastScan ? 'Music scanned.' : 'Idle.');
      }
    })
    .catch(() => {});
}

function wireMusicFolderControls(signal) {
  const addBtn = document.getElementById('add-music-folder-btn');
  const input = document.getElementById('new-music-folder-path');
  if (addBtn && input) {
    const add = () => {
      const v = input.value.trim();
      if (!v) return;
      if (musicFolders.includes(v)) { settingsNotice('This music folder is already added.'); return; }
      musicFolders.push(v);
      renderMusicFolders();
      input.value = '';
    };
    addBtn.addEventListener('click', add, { signal });
    input.addEventListener('keypress', (e) => { if (e.key === 'Enter') add(); }, { signal });
  }

  const saveBtn = document.getElementById('save-music-config-btn');
  const status = document.getElementById('music-scan-status');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      setActionStatus(status, 'Saving…', 'busy');
      try {
        const r = await fetch('/api/music/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folders: musicFolders }),
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          musicFolders = Array.isArray(data.folders) ? data.folders.slice() : musicFolders;
          renderMusicFolders();
          setActionStatus(status, 'Saved — scanning music…', 'busy');
          pollMusicScanStatus();
        } else {
          // Surface the server's readable error (existence / media-or-book overlap).
          setActionStatus(status, (data && data.error) || 'Could not save music folders.', 'error');
        }
      } catch (err) {
        setActionStatus(status, 'Could not save music folders.', 'error');
        console.error('Save music folders failed:', err);
      }
    }, { signal });
  }

  const scanBtn = document.getElementById('scan-music-btn');
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      setButtonBusy(scanBtn, true);
      try {
        await fetch('/api/music/scan', { method: 'POST' });
        pollMusicScanStatus();
      } catch (err) {
        console.error('Music scan failed to start:', err);
      } finally {
        setButtonBusy(scanBtn, false);
      }
    }, { signal });
  }
}

// v1.195 TV Shows: the folder-builder, mirroring the music one verbatim.
function renderTvFolders() {
  const container = document.getElementById('tv-folders-builder-list');
  if (!container) return;
  container.innerHTML = '';
  if (tvFolders.length === 0) {
    container.innerHTML = '<div class="empty-folders-msg">No Shows folders configured yet. Add one above.</div>';
    return;
  }
  tvFolders.forEach((folder, index) => {
    const row = document.createElement('div');
    row.className = 'folder-item';
    const pathWrap = document.createElement('div');
    pathWrap.className = 'folder-item-body';
    const pathText = document.createElement('div');
    pathText.className = 'folder-path-text';
    pathText.title = folder;
    pathText.textContent = folder;
    pathWrap.appendChild(pathText);
    row.appendChild(pathWrap);
    row.insertAdjacentHTML('beforeend', folderRemoveBtnHtml(folder, index));
    const removeBtn = row.lastElementChild;
    // Sweep S8 (D4.8): confirmed first; the folder leaves this form only on yes (Save persists).
    removeBtn.addEventListener('click', async () => {
      if (!(await confirmFolderRemove(folder, 'tv'))) return;
      const at = tvFolders.indexOf(folder);
      if (at === -1) return;
      tvFolders.splice(at, 1);
      renderTvFolders();
    }, { signal: controller.signal });
    container.appendChild(row);
  });
}

async function loadTvConfig() {
  try {
    const r = await fetch('/api/tv/config');
    if (!r.ok) return; // Shows disabled / no folders -> leave the empty state
    const data = await r.json();
    tvFolders = Array.isArray(data.folders) ? data.folders.slice() : [];
    renderTvFolders();
  } catch (err) {
    console.error('Failed to load Shows folders:', err);
  }
}

function pollTvScanStatus() {
  const status = document.getElementById('tv-scan-status');
  fetch('/api/tv/scan-status')
    .then((r) => r.json())
    .then((s) => {
      if (!status) return;
      if (s && s.scanning) {
        setActionStatus(status, 'Scanning Shows…', 'busy');
        setTimeout(pollTvScanStatus, 1000);
      } else {
        setActionStatus(status, s && s.lastScan ? 'Shows scanned.' : 'Idle.');
      }
    })
    .catch(() => {});
}

function wireTvFolderControls(signal) {
  const addBtn = document.getElementById('add-tv-folder-btn');
  const input = document.getElementById('new-tv-folder-path');
  if (addBtn && input) {
    const add = () => {
      const v = input.value.trim();
      if (!v) return;
      if (tvFolders.includes(v)) { settingsNotice('This Shows folder is already added.'); return; }
      tvFolders.push(v);
      renderTvFolders();
      input.value = '';
    };
    addBtn.addEventListener('click', add, { signal });
    input.addEventListener('keypress', (e) => { if (e.key === 'Enter') add(); }, { signal });
  }
  const saveBtn = document.getElementById('save-tv-config-btn');
  const status = document.getElementById('tv-scan-status');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      setActionStatus(status, 'Saving…', 'busy');
      try {
        const r = await fetch('/api/tv/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folders: tvFolders }),
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          tvFolders = Array.isArray(data.folders) ? data.folders.slice() : tvFolders;
          renderTvFolders();
          setActionStatus(status, 'Saved — scanning Shows…', 'busy');
          pollTvScanStatus();
        } else {
          setActionStatus(status, (data && data.error) || 'Could not save Shows folders.', 'error');
        }
      } catch (err) {
        setActionStatus(status, 'Could not save Shows folders.', 'error');
        console.error('Save Shows folders failed:', err);
      }
    }, { signal });
  }
  const scanBtn = document.getElementById('scan-tv-btn');
  if (scanBtn) {
    scanBtn.addEventListener('click', async () => {
      setButtonBusy(scanBtn, true);
      try {
        await fetch('/api/tv/scan', { method: 'POST' });
        pollTvScanStatus();
      } catch (err) {
        console.error('Shows scan failed to start:', err);
      } finally {
        setButtonBusy(scanBtn, false);
      }
    }, { signal });
  }
}

// The Settings folder form's Save (wired in wireStaticControls). POSTs the
// form's folder list + settings as the new config.
async function saveFolderConfig(statusText) {
  // v1.339 r1 (W, data loss): no base = the form was never filled from
  // storage (GET /api/config failed on this visit). POSTing it would replace
  // the stored folders with the unloaded form - after a failed first load
  // that is `{folders: []}`, which un-configured every folder and let the
  // scan prune the library. Refuse, visibly, and send nothing.
  if (typeof configBaseVersion !== 'string') {
    setActionStatus(statusText, CONFIG_NOT_LOADED_MESSAGE, 'error');
    return;
  }
  setActionStatus(statusText, 'Saving configuration…', 'busy');

  try {
    // v1.339 S2 (T-C1 / D2): the form's base rides along, so the server
    // refuses this Save if the stored folder config moved since the form
    // was loaded (another device added/renamed a folder) - replacing it
    // would drop that device's change.
    const body = { folders: configuredFolders, folderSettings, baseVersion: configBaseVersion };
    const response = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (response.status === 409) {
      // Nothing was written. Reload the form from storage (which also takes
      // the new base) so the user reviews the other device's change and
      // saves again deliberately.
      const reloaded = await loadConfig();
      setActionStatus(statusText, reloaded
        ? 'Folders changed on another device - reloaded, review and save again'
        : CONFIG_NOT_LOADED_MESSAGE, 'error');
      return;
    }
    const data = await response.json();

    if (data.success) {
      // v1.339 S2: the form now IS the stored config - its new base.
      if (typeof data.configVersion === 'string') configBaseVersion = data.configVersion;
      renderSidebarFolders(data.folders, data.folderSettings || {});
      // The scan runs in the background — poll it so the user sees real progress.
      pollScanStatus(statusText);
    } else {
      setActionStatus(statusText, 'Error: ' + data.error, 'error');
    }
  } catch (err) {
    setActionStatus(statusText, 'Error saving configuration.', 'error');
    console.error(err);
  }
}

function wireStaticControls(signal) {
  const addFolderBtn = document.getElementById('add-folder-btn');
  const newFolderPathInput = document.getElementById('new-folder-path');
  if (addFolderBtn && newFolderPathInput) {
    addFolderBtn.addEventListener('click', () => {
      const pathValue = newFolderPathInput.value.trim();
      if (!pathValue) return;
      if (configuredFolders.includes(pathValue)) {
        settingsNotice('This folder directory is already added.');
        return;
      }
      configuredFolders.push(pathValue);
      renderFolders();
      newFolderPathInput.value = '';
    }, { signal });

    newFolderPathInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') addFolderBtn.click();
    }, { signal });
  }

  const saveConfigBtn = document.getElementById('save-config-btn');
  if (saveConfigBtn) {
    // v1.339 S2: the body moved to saveFolderConfig() (top level, exported)
    // so its 409 path is jsdom-tested through the real function.
    saveConfigBtn.addEventListener('click', () => {
      const statusText = document.getElementById('scan-status');
      if (!statusText) return;
      return saveFolderConfig(statusText);
    }, { signal });
  }

  // Default view (v1.14.0 item 4): saves the selected folder path (or ''
  // for "Most recent") the same way as every other automation setting.
  const defaultViewSelect = document.getElementById('default-view-select');
  if (defaultViewSelect) {
    defaultViewSelect.addEventListener('change', (e) => {
      saveAutomationSetting('defaultView', e.target.value,
        document.getElementById('default-view-error'));
    }, { signal });
  }

  const scanIntervalSelect = document.getElementById('scan-interval-select');
  if (scanIntervalSelect) {
    scanIntervalSelect.addEventListener('change', (e) => {
      saveAutomationSetting('scanIntervalMinutes', parseInt(e.target.value, 10),
        document.getElementById('scan-interval-error'));
    }, { signal });
  }

  // v1.35: pre-extract background audio toggle.
  const preExtractAudioCheck = document.getElementById('pre-extract-audio-check');
  if (preExtractAudioCheck) {
    preExtractAudioCheck.addEventListener('change', (e) => {
      saveAutomationSetting('preExtractAudio', e.target.checked,
        document.getElementById('pre-extract-audio-error'));
    }, { signal });
  }

  // v1.121: background-audio position pre-sync toggle -- same pattern.
  const bgAudioSyncCheck = document.getElementById('bg-audio-sync-check');
  if (bgAudioSyncCheck) {
    bgAudioSyncCheck.addEventListener('change', (e) => {
      saveAutomationSetting('bgAudioSyncPosition', e.target.checked,
        document.getElementById('bg-audio-sync-error'));
    }, { signal });
  }

  // v1.41.6: relocate-hydrated-imports toggle -- same pattern as preExtractAudio.
  const relocateHydratedCheck = document.getElementById('relocate-hydrated-check');
  if (relocateHydratedCheck) {
    relocateHydratedCheck.addEventListener('change', (e) => {
      saveAutomationSetting('relocateHydratedImports', e.target.checked,
        document.getElementById('relocate-hydrated-error'));
    }, { signal });
  }

  // v1.51: notification-bell toggle -- same pattern as relocateHydratedImports.
  const notificationsEnabledCheck = document.getElementById('notifications-enabled-check');
  if (notificationsEnabledCheck) {
    notificationsEnabledCheck.addEventListener('change', (e) => {
      saveAutomationSetting('notificationsEnabled', e.target.checked,
        document.getElementById('notifications-enabled-error'));
    }, { signal });
  }

  // v1.66: web push controls (see initPushControls below - probe-gated, so
  // wiring lives with its own loader rather than this static block).
  initPushControls(signal);

  // v1.34 T4: custom mobile player toggle -- same pattern as backgroundAudio.
  const mobileCustomPlayerCheck = document.getElementById('mobile-custom-player-check');
  if (mobileCustomPlayerCheck) {
    mobileCustomPlayerCheck.addEventListener('change', (e) => {
      saveAutomationSetting('mobileCustomPlayer', e.target.checked,
        document.getElementById('mobile-custom-player-error'));
    }, { signal });
  }

  // v1.34: default home sort -- same immediate-save pattern as defaultView.
  const defaultSortSelect = document.getElementById('default-sort-select');
  if (defaultSortSelect) {
    defaultSortSelect.addEventListener('change', (e) => {
      saveAutomationSetting('defaultSort', e.target.value,
        document.getElementById('default-sort-error'));
    }, { signal });
  }

  const pruneMissingCheck = document.getElementById('prune-missing-check');
  if (pruneMissingCheck) {
    pruneMissingCheck.addEventListener('change', (e) => {
      saveAutomationSetting('pruneMissing', e.target.checked,
        document.getElementById('prune-missing-error'));
    }, { signal });
  }

  // v1.16.0 FR-3 (T3): autoplay-next -- saves immediately on toggle, mirroring
  // pruneMissing's own boolean-checkbox pattern exactly.
  const autoplayNextCheck = document.getElementById('autoplay-next-check');
  if (autoplayNextCheck) {
    autoplayNextCheck.addEventListener('change', (e) => {
      saveAutomationSetting('autoplayNext', e.target.checked,
        document.getElementById('autoplay-next-error'));
    }, { signal });
  }

  // v1.27.0 (EXPERIMENTAL): background-audio-for-video -- saves immediately
  // on toggle, mirroring autoplayNext's own boolean-checkbox pattern exactly.
  const backgroundAudioCheck = document.getElementById('background-audio-check');
  if (backgroundAudioCheck) {
    backgroundAudioCheck.addEventListener('change', (e) => {
      saveAutomationSetting('backgroundAudioForVideo', e.target.checked,
        document.getElementById('background-audio-error'));
    }, { signal });
  }

  // v1.202: manual-attribution opt-in - saves immediately on toggle.
  const attributeControlCheck = document.getElementById('attribute-control-check');
  if (attributeControlCheck) {
    attributeControlCheck.addEventListener('change', (e) => {
      saveAutomationSetting('attributeControlEnabled', e.target.checked,
        document.getElementById('attribute-control-error'));
    }, { signal });
  }

  // Performance diagnostics opt-in - saves immediately, and reveals/hides the
  // "Open" button to match (the /diag page 404s while the feature is off). The
  // server gate reads the setting directly, so /diag goes live as soon as the
  // save lands.
  const perfDiagCheck = document.getElementById('perf-diag-check');
  if (perfDiagCheck) {
    perfDiagCheck.addEventListener('change', (e) => {
      saveAutomationSetting('perfDiagnosticsEnabled', e.target.checked,
        document.getElementById('perf-diag-error'));
      const openBtn = document.getElementById('perf-diag-open-btn');
      if (openBtn) openBtn.hidden = !e.target.checked;
    }, { signal });
  }

  const cacheAgeSelect = document.getElementById('cache-age-select');
  if (cacheAgeSelect) {
    cacheAgeSelect.addEventListener('change', (e) => {
      saveAutomationSetting('cacheMaxAgeDays', parseInt(e.target.value, 10),
        document.getElementById('cache-age-error'));
    }, { signal });
  }

  wireChapterSnapLeadIn(signal); // Chapter Snap (2026-09-24): the server-wide lead-in

  // v1.65: trash retention -- save, then re-render the list (the days-left
  // labels depend on it).
  const trashRetentionSelect = document.getElementById('trash-retention-select');
  if (trashRetentionSelect) {
    trashRetentionSelect.addEventListener('change', async (e) => {
      await saveAutomationSetting('trashRetentionDays', parseInt(e.target.value, 10),
        document.getElementById('trash-retention-error'));
      if (typeof renderTrashSection.__refresh === 'function') renderTrashSection.__refresh();
    }, { signal });
  }

  // Resume-prompt threshold (D2, v1.24.0, T13): immediate-apply localStorage
  // write, same pattern as the theme/icon pickers (no Save button, no server
  // round-trip -- see the section comment above loadResumeThresholdControl).
  // Blank/garbage/negative input snaps back to the 60s default rather than
  // persisting an invalid value.
  const resumeThresholdInput = document.getElementById('resume-threshold-input');
  if (resumeThresholdInput) {
    resumeThresholdInput.addEventListener('change', (e) => {
      const raw = e.target.value.trim();
      const n = parseFloat(raw);
      const value = raw !== '' && Number.isFinite(n) && n >= 0 ? n : RESUME_THRESHOLD_DEFAULT;
      e.target.value = String(value);
      try { localStorage.setItem(RESUME_THRESHOLD_KEY, String(value)); } catch (_) { /* storage disabled/full -- best-effort only */ }
    }, { signal });
  }

  wireResumeModeControls(window, signal); // v1.363: the resume mode + the Ask me countdown controls

  // v1.136.1: the audio-session declare experiment toggle - same immediate-
  // apply localStorage pattern. Key MUST match
  // AUDIO_SESSION_DECLARE_STORAGE_KEY in player.js exactly; stores '1' only
  // when checked (absent = OFF, the failed-experiment default - mirrors
  // player.js's === '1' check).
  const audioSessionDeclareCheck = document.getElementById('audio-session-declare-check');
  if (audioSessionDeclareCheck) {
    let rawDeclare = null;
    try { rawDeclare = localStorage.getItem(AUDIO_SESSION_DECLARE_KEY); } catch (_) { /* storage disabled -- show default (off) */ }
    audioSessionDeclareCheck.checked = rawDeclare === '1';
    audioSessionDeclareCheck.addEventListener('change', (e) => {
      try {
        if (e.target.checked) localStorage.setItem(AUDIO_SESSION_DECLARE_KEY, '1');
        else localStorage.removeItem(AUDIO_SESSION_DECLARE_KEY);
      } catch (_) { /* storage disabled/full -- best-effort only */ }
    }, { signal });
  }

  // v1.161.3 (Dean): the background keep-alive experiment - same immediate-apply
  // device-local pattern. Key MUST match BG_KEEPALIVE_STORAGE_KEY in player.js;
  // stores '1' only when checked (absent = OFF, the default - real battery cost).
  const bgKeepAliveCheck = document.getElementById('bg-keepalive-check');
  if (bgKeepAliveCheck) {
    let rawKeepAlive = null;
    try { rawKeepAlive = localStorage.getItem(BG_KEEPALIVE_KEY); } catch (_) { /* storage disabled -- show default (off) */ }
    bgKeepAliveCheck.checked = rawKeepAlive === '1';
    bgKeepAliveCheck.addEventListener('change', (e) => {
      try {
        if (e.target.checked) localStorage.setItem(BG_KEEPALIVE_KEY, '1');
        else localStorage.removeItem(BG_KEEPALIVE_KEY);
      } catch (_) { /* storage disabled/full -- best-effort only */ }
    }, { signal });
  }

  // v1.27.1: lifecycle debug overlay toggle -- same immediate-apply
  // localStorage pattern as the resume-threshold control just above, writing
  // the exact key/value shape `initDebugLifecycleFlag()` (player.js) already
  // writes for the `?debugLifecycle=1`/`=0` URL-param mechanism, so both
  // paths stay interchangeable. player.js reads the flag at every event, so
  // recording starts and stops at once (v1.362.2); the on-screen panel is its
  // own switch (wireLifecycleLogControls) and appears with the next event.
  const debugLifecycleCheck = document.getElementById('debug-lifecycle-check');
  if (debugLifecycleCheck) {
    debugLifecycleCheck.addEventListener('change', (e) => {
      try {
        if (e.target.checked) localStorage.setItem(DEBUG_LIFECYCLE_STORAGE_KEY, '1');
        else localStorage.removeItem(DEBUG_LIFECYCLE_STORAGE_KEY);
      } catch (_) { /* storage disabled/full -- best-effort only */ }
    }, { signal });
  }

  wireLifecycleLogControls(window, signal); // v1.362.2 (D6): the on-screen switch, Export log, Clear log
  wireBootErrorLogControls(window, signal); // v1.364.0 (W1): Export error log, Clear error log (always recorded)
  wireNoTapGlyphControl(window, signal); // v1.362.3 (E3): the black-picture glyph A/B
  wireDebugRotateControl(window, signal); // v1.355: the rotate debug log, applied at once (loadDebugRotateControl)
  wirePocketKbSearchControl(window, signal); // v1.355: Mobile player > Keyboard search (experimental)
  wirePocketUprightControl(window, signal); // the Pocket portrait lock: Mobile player > Keep Pocket upright

  // v1.45.6 (Dean): per-page sort — a CLIENT toggle (localStorage), like the
  // debug-lifecycle overlay above. Prefill from + persist via the common.js
  // helpers (isPerPageSortEnabled/setPerPageSortEnabled) so the storage key
  // lives in exactly one place.
  const perPageSortCheck = document.getElementById('per-page-sort-check');
  if (perPageSortCheck) {
    perPageSortCheck.checked = isPerPageSortEnabled();
    perPageSortCheck.addEventListener('change', (e) => {
      setPerPageSortEnabled(e.target.checked);
    }, { signal });
  }

  // v1.44: home-page resume-row toggles (device-local, default ON). Keys match
  // main.js's homeRowEnabled (`!== '0'` = on): checked -> clear (default on),
  // unchecked -> '0'.
  // v1.246: the open-audio-in-music toggle is retired (audio always opens in the skin now).
  wireHomeRowToggle('home-continue-watching-check', 'ft-home-continue-watching', signal);
  wireHomeRowToggle('tv-continue-watching-check', 'ft-tv-continue-watching', signal); // v1.198.2 (Dean): the Shows-page row
  wireHomeRowToggle('home-continue-listening-check', 'ft-home-continue-listening', signal);
  wireHomeRowToggle('home-continue-reading-check', 'ft-home-continue-reading', signal);

  // v1.79: the home-feed vs classic-grid toggle. Unlike the device-local row
  // toggles above, this is a PER-USER server-synced pref (the stars mirror
  // pattern): applyHomeFeedPref writes localStorage AND mirrors to the account.
  // Prefill from the current device value; the async boot seed re-reflects the
  // checkbox itself if the server value lands after this wires (fresh device).
  const homeFeedCheck = document.getElementById('home-feed-check');
  if (homeFeedCheck) {
    homeFeedCheck.checked = homeFeedEnabled();
    homeFeedCheck.addEventListener('change', () => {
      applyHomeFeedPref(homeFeedCheck.checked ? 'on' : 'off', { mirror: true });
    }, { signal });
  }

  // v1.84: Modern grid mode - same per-user server-synced posture as the
  // home-feed toggle above (applyModernModePref writes localStorage, sets
  // data-modern on <html>, AND mirrors to the account). Prefill from the device
  // value; the async boot seed re-reflects if the server value lands later.
  const modernModeCheck = document.getElementById('modern-mode-check');
  if (modernModeCheck) {
    modernModeCheck.checked = modernModeEnabled();
    modernModeCheck.addEventListener('change', () => {
      applyModernModePref(modernModeCheck.checked ? 'on' : 'off', { mirror: true });
    }, { signal });
  }

  // v1.242 (Dean): the opt-in master toggle is RETIRED - downloaded audio is always in the
  // Music library. The "Channels in Music" manager below is now the only control (opt-OUT).

  // v1.211: the "Channels in Music" manager - one discoverable place to pick
  // which downloaded channels appear in Music (library-write users only; the
  // group stays hidden otherwise). Reads GET /api/music/channels, writes one
  // POST /api/folders/music-flag per toggle.
  const musicChannelsGroup = document.getElementById('music-channels-group');
  const musicChannelsList = document.getElementById('music-channels-list');
  if (musicChannelsGroup && musicChannelsList) {
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((me) => {
        const canModify = !!(me && me.user && (me.user.role === 'admin' || me.user.canModifyLibrary === true));
        if (!canModify) return null; // stays hidden for non-library-write users
        return fetch('/api/music/channels').then((r) => (r.ok ? r.json() : { channels: [] }));
      })
      .then((data) => {
        if (!data) return;
        const channels = Array.isArray(data.channels) ? data.channels : [];
        musicChannelsList.textContent = '';
        // Sweep S8: one grouped ui-row per channel - the name, a meta line ("8 songs",
        // "· auto" while it is on only because it is mostly music), and a trailing switch
        // (a native checkbox wearing .ui-switch; the same change -> POST wiring).
        const slot = (cls) => { const el = document.createElement('span'); el.className = cls; return el; };
        if (channels.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'ui-row ui-row--default music-channels-empty';
          empty.setAttribute('role', 'listitem');
          const body = slot('ui-row__body');
          const t = slot('ui-row__meta');
          t.textContent = 'No downloaded audio channels yet.';
          body.appendChild(t);
          empty.append(slot('ui-row__lead'), slot('ui-row__media'), body, slot('ui-row__aside'), slot('ui-row__actions'));
          musicChannelsList.appendChild(empty);
        } else {
          for (const ch of channels) {
            const row = document.createElement('label');
            row.className = 'ui-row ui-row--default music-channels-row';
            row.setAttribute('role', 'listitem');
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.setAttribute('role', 'switch');
            cb.className = 'ui-switch';
            cb.checked = !!ch.effective;
            const meta = slot('ui-row__meta');
            // A channel that is on only because it's mostly-music (no explicit
            // choice) is tagged "auto" so the on-state is never a mystery.
            const paintAutoTag = () => {
              const isAuto = ch.auto && ch.override == null;
              const n = Number(ch.audioCount) || 0;
              meta.textContent = (n === 1 ? '1 song' : n + ' songs') + (isAuto ? ' · auto' : '');
            };
            cb.addEventListener('change', () => {
              const next = cb.checked ? 'on' : 'off';
              fetch('/api/folders/music-flag', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ folderName: ch.folderName, music: next }),
              })
                .then((res) => {
                  if (!res.ok) throw new Error(`HTTP ${res.status}`);
                  ch.override = next; // now an explicit choice - the "auto" tag drops
                  paintAutoTag();
                })
                .catch(() => { showToast('Could not update that channel.'); cb.checked = !cb.checked; });
            }, { signal });
            const body = slot('ui-row__body');
            const name = slot('ui-row__title');
            name.textContent = ch.displayName;
            body.append(name, meta);
            const acts = slot('ui-row__actions');
            acts.appendChild(cb);
            row.append(slot('ui-row__lead'), slot('ui-row__media'), body, slot('ui-row__aside'), acts);
            paintAutoTag();
            musicChannelsList.appendChild(row);
          }
        }
        musicChannelsGroup.hidden = false;
      })
      .catch(() => { /* leave the group hidden on any error */ });
  }

  // Size-cap input: 'change' (fires on blur/Enter, not per keystroke) is a
  // natural debounce for a free-typed number field. Blank -> null ("use the
  // default"); a non-empty value that isn't a valid positive number is
  // rejected client-side (with the same field-error styling as a server 400)
  // without ever calling the API.
  const cacheCapInput = document.getElementById('cache-cap-input');
  if (cacheCapInput) {
    cacheCapInput.addEventListener('change', async (e) => {
      const errorEl = document.getElementById('cache-cap-error');
      const raw = e.target.value.trim();
      const bytes = gbToBytes(raw);
      if (raw !== '' && bytes === null) {
        setFieldError(errorEl, 'Enter a positive number of GB, or leave blank for the default.');
        return;
      }
      const saved = await saveAutomationSetting('cacheMaxBytes', bytes, errorEl);
      if (saved) {
        // Reflect the (possibly changed) effective default in the placeholder.
        const defaultGb = bytesToGb(saved.effectiveCacheMaxBytes);
        e.target.placeholder = defaultGb != null ? `${defaultGb} GB (default)` : 'Default';
      }
    }, { signal });
  }

  const scanNowBtn = document.getElementById('scan-now-btn');
  if (scanNowBtn) {
    scanNowBtn.addEventListener('click', async () => {
      setButtonBusy(scanNowBtn, true);
      try {
        const r = await fetch('/api/scan', { method: 'POST' });
        if (r.status === 409) {
          // A scan (automatic or manual) is already running -- join its
          // progress instead of surfacing an error (no error toast for 409).
          pollAutomationScanStatus();
          return;
        }
        const data = await r.json();
        if (data.success) {
          pollAutomationScanStatus();
        } else {
          setButtonBusy(scanNowBtn, false);
          console.error('Scan failed to start:', data.error);
        }
      } catch (err) {
        setButtonBusy(scanNowBtn, false);
        console.error('Failed to start scan:', err);
      }
    }, { signal });
  }

  const clearCacheBtn = document.getElementById('clear-cache-btn');
  if (clearCacheBtn) {
    // Sweep S8 (D4.8): showConfirmModal -> the one ui.confirm step (danger); the same
    // POST /api/cache/clear, sent only after it resolves true.
    clearCacheBtn.addEventListener('click', async () => {
      const yes = await confirmDestructive({
        title: 'Clear the transcode cache?',
        body: 'This deletes all cached transcoded files. They will be regenerated automatically the next time they\'re watched.',
        confirmLabel: 'Clear cache',
      });
      if (!yes) return;
      const original = clearCacheBtn.textContent;
      setButtonBusy(clearCacheBtn, true);
      clearCacheBtn.textContent = 'Clearing…';
      try {
        const r = await fetch('/api/cache/clear', { method: 'POST' });
        const data = await r.json();
        if (data.success) {
          await loadCacheSize();
        } else {
          console.error('Failed to clear cache:', data.error);
        }
      } catch (err) {
        console.error('Failed to clear cache:', err);
      } finally {
        setButtonBusy(clearCacheBtn, false);
        clearCacheBtn.textContent = original;
      }
    }, { signal });
  }

  // v1.417.0 (R11): the narration only, for a voice changed behind the same name; the transcodes stay.
  const clearNarrationBtn = document.getElementById('clear-narration-btn');
  if (clearNarrationBtn) {
    clearNarrationBtn.addEventListener('click', async () => {
      const yes = await confirmDestructive({
        title: 'Clear the narration audio?',
        body: 'This deletes the recorded chapters of every book. Listen records them again in the current voice.',
        confirmLabel: 'Clear narration',
      });
      if (!yes) return;
      setButtonBusy(clearNarrationBtn, true);
      let ok = false;
      let kept = 0;
      try {
        const r = await fetch('/api/cache/clear-narration', { method: 'POST' });
        ok = r.ok;
        if (ok) { kept = (await r.json()).kept || 0; await loadCacheSize(); }
      } catch (err) {
        console.error('Failed to clear the narration audio:', err);
      }
      setButtonBusy(clearNarrationBtn, false);
      if (window.ui) window.ui.toast(ok ? (kept ? 'Narration cleared. A chapter heard just now follows in 10 minutes' : 'Narration cleared') : 'Could not clear the narration', { kind: ok ? 'success' : 'error', doc: document });
    }, { signal });
  }
}

// v1.384.0 (native bridge D9): "Server address" (Settings > Account), shown ONLY inside the iOS app (the host announces
// `serverSettings`). The row is built here, never in setup.html, so a browser's Settings page has no trace of it (and the
// settings census, which reads setup.html's static controls, rightly never sees it: it is a host-only button, not a setting
// - it stores nothing and saves nothing). A tap posts host.openServerSettings; the app shows its own address screen.
function wireServerAddressRow(win) {
  const w = win || window;
  const host = w.FileTube && w.FileTube.host;
  if (!host || !host.has('serverSettings')) return;
  const box = w.document.getElementById('account-box');
  if (!box || w.document.getElementById('server-address-group')) return;
  const el = (tag, cls, text) => { const n = w.document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const group = el('div', 'setup-group');
  group.id = 'server-address-group';
  const list = el('div', 'ui-list ui-list--default ui-list--media-none ui-list--actions-1 ui-list--divider-inset ui-list--grouped');
  list.setAttribute('role', 'list');
  const row = el('div', 'ui-row ui-row--default');
  row.setAttribute('role', 'listitem');
  row.appendChild(el('span', 'ui-row__lead'));
  row.appendChild(el('span', 'ui-row__media'));
  const body = el('span', 'ui-row__body');
  body.appendChild(el('span', 'ui-row__title', 'Server address'));
  row.appendChild(body);
  row.appendChild(el('span', 'ui-row__aside'));
  const actions = el('span', 'ui-row__actions');
  const btn = el('button', 'ui-btn ui-btn--secondary ui-btn--sm');
  btn.type = 'button';
  btn.id = 'server-address-btn';
  btn.appendChild(el('span', 'ui-btn__label', 'Change'));
  btn.addEventListener('click', () => { host.post('host.openServerSettings'); });
  actions.appendChild(btn);
  row.appendChild(actions);
  list.appendChild(row);
  group.appendChild(list);
  group.appendChild(el('p', 'setup-note', 'The address of your FileTube server. Change opens the app\'s own screen for it.'));
  box.appendChild(group);
}

// v1.349: "This device's name" (Settings > Account). Per browser (localStorage ft-device-name, via
// common.js setDeviceName); every consumer reads getDeviceLabel() per request, so a save reaches
// Speakers, the "Controlled by" pill and the handoff card with no reload. Text only: the label is
// set through value / placeholder / textContent, never innerHTML.
function wireDeviceName(signal) {
  const input = document.getElementById('device-name-input');
  if (!input) return;
  const note = document.getElementById('device-name-note');
  const statusEl = document.getElementById('device-name-status');
  const auto = getAutoDeviceLabel();
  input.placeholder = auto;
  input.value = getDeviceName();
  if (note) note.textContent = 'Only this browser. Shown in Speakers and when this device controls another. Leave blank to use ' + auto + '.';
  const save = () => {
    const name = setDeviceName(input.value);
    input.value = name;
    setActionStatus(statusEl, name ? 'Saved. This device shows as ' + name + '.' : 'Cleared. This device shows as ' + auto + '.');
  };
  input.addEventListener('change', save, { signal });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }, { signal });
}

// ---- v1.43: Account + admin user management -------------------------------
// Server-enforced (every /api/users route 403s for non-admins); the client
// role check below only decides what to RENDER. All display text uses
// hyphens, never em dashes (Dean's hard rule).

function accountErrorEl() {
  return document.getElementById('add-user-error');
}

async function initAccountSection(signal) {
  const chip = document.getElementById('account-chip');
  const logoutBtn = document.getElementById('logout-btn');
  if (!chip || !logoutBtn) return;
  // v1.82: ONE sign-out implementation, shared with the account menu
  // (accountSignOut, common.js) - POST /api/auth/logout, clear the per-user
  // capability cache (v1.53 W4), then land on /login.
  logoutBtn.addEventListener('click', () => accountSignOut(), { signal });

  let me = null;
  try {
    const r = await fetch('/api/auth/me');
    if (r.ok) me = await r.json();
  } catch (_) { /* chip shows the failure text below */ }
  if (!me || !me.user) {
    chip.textContent = 'Could not load your account.';
    return;
  }
  const roleLabel = me.user.role === 'admin' ? 'admin' : 'member';
  chip.textContent = `Signed in as ${me.user.displayName || me.user.username} (${roleLabel})`;

  // v1.82: profile photo (Settings->Account entry point; the account menu's
  // "Change photo" hits the SAME POST /api/me/avatar). Remove shows only when a
  // photo is set. The header avatar refreshes on the next page load.
  const photoInput = document.getElementById('account-photo-input');
  const photoUpload = document.getElementById('account-photo-upload');
  const photoRemove = document.getElementById('account-photo-remove');
  if (photoInput && photoUpload && photoRemove) {
    const setHasPhoto = (present) => { photoRemove.hidden = !present; };
    setHasPhoto(!!(me.user.avatar && me.user.avatar.present));
    photoUpload.addEventListener('click', () => photoInput.click(), { signal });
    photoInput.addEventListener('change', async () => {
      const file = photoInput.files && photoInput.files[0];
      photoInput.value = ''; // allow re-picking the same file
      if (!file) return;
      // v1.83: crop + downscale first (shared with the account menu); null = cancelled.
      const cropped = await cropAvatarFile(file);
      if (!cropped) return;
      try {
        const res = await fetch('/api/me/avatar', { method: 'POST', headers: { 'Content-Type': cropped.type || 'image/jpeg' }, body: cropped });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(body.error || 'Could not update your photo.'); return; }
        setHasPhoto(true);
        showToast('Photo updated.');
      } catch (_) { showToast('Could not update your photo (network error).'); }
    }, { signal });
    photoRemove.addEventListener('click', async () => {
      const yes = await confirmDestructive({
        title: 'Remove your profile photo?',
        body: 'Your photo is deleted; your initials show in its place. You can upload a new one at any time.',
        confirmLabel: 'Remove',
      });
      if (!yes) return;
      try {
        const res = await fetch('/api/me/avatar', { method: 'DELETE' });
        if (!res.ok) { showToast('Could not remove your photo.'); return; }
        setHasPhoto(false);
        showToast('Photo removed.');
      } catch (_) { showToast('Could not remove your photo (network error).'); }
    }, { signal });
  }

  // v1.387.0 offline playback (plan D1): the phones paired with this account, for every signed-in user.
  wireDevicesSection(signal);

  if (me.user.role === 'admin') {
    const usersBox = document.getElementById('users-box');
    if (usersBox) usersBox.hidden = false;
    wireAddUserForm(signal, me.user);
    loadUsersList(signal, me.user);
    const backupBox = document.getElementById('backup-box');
    if (backupBox) backupBox.hidden = false;
    // v1.367.0: the server-wide rows (saved through the admin-only POST /api/settings) and the whole Scan & cache page and
    // Notifications page are for admins; a member never gets them (the server refused their saves anyway).
    document.querySelectorAll('[data-admin-only][hidden], #notifications-box[hidden]').forEach((el) => { el.hidden = false; });
    wireRestoreControls(signal);
    wireCritterManager(signal); // v1.171: the critter pool manager is admin-only (Dean's intake ruling)
    // (Users/Backup reveal fires the nav's hidden-observer -> their reserved
    // shimmer slots become real rows. Downloads is settled by loadEngineSection.)
  } else {
    // v1.158: NOT an admin -> Users/Backup/Downloads will never show. Clear the
    // per-device admin flag and rebuild the nav so any reserved shimmer slot a
    // STALE flag put up (e.g. an admin used this device earlier) is dropped -
    // the reveal-once CLEAR axis; a non-admin must never strand an admin
    // placeholder. (The server enforces every admin route regardless.)
    try { localStorage.removeItem('ft-is-admin'); } catch (_) { /* storage off */ }
    mdRebuildNav();
  }
}

// v1.43: restore-from-file. Reads the picked JSON, confirms (a restore
// REPLACES config + accounts), POSTs, and surfaces the server's honest
// error text verbatim (the self-lockout refusal in particular).
function wireRestoreControls(signal) {
  const btn = document.getElementById('restore-btn');
  const fileInput = document.getElementById('restore-file-input');
  const statusEl = document.getElementById('restore-status');
  if (!btn || !fileInput) return;
  btn.addEventListener('click', async () => {
    setFieldError(statusEl, null);
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      setFieldError(statusEl, 'Pick a backup file first.');
      return;
    }
    let bundle;
    try {
      bundle = JSON.parse(await file.text());
    } catch (_) {
      setFieldError(statusEl, 'That file is not valid JSON.');
      return;
    }
    // Sweep S8 (F55): ui.confirm (danger) replaces window.confirm; the same POST, only on yes.
    const yes = await confirmDestructive({
      title: 'Restore this backup?',
      body: 'It replaces this FileTube\'s configuration and accounts with the backup\'s contents.',
      confirmLabel: 'Restore',
    });
    if (!yes) return;
    try {
      const r = await fetch('/api/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bundle),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setFieldError(statusEl, data.error || 'Restore failed.');
        return;
      }
      // (was a blocking window.alert; the reload is the confirmation, the toast says why)
      settingsNotice('Restore complete. Reloading...', 'success');
      window.setTimeout(() => window.location.reload(), 900);
    } catch (_) {
      setFieldError(statusEl, 'Restore failed (network error).');
    }
  }, { signal });
}

// v1.159 (Dean): the Users list as a sortable, filterable table (Name | Role |
// Status), sortable by any, filter by name; each row's admin actions live in the
// trailing actions cell, and the per-user Access editor attaches to the row
// element (full-row expando). The action wiring + RBAC calls are UNCHANGED -
// only the layout/sort/filter around them.
async function loadUsersList(signal, me) {
  const listEl = document.getElementById('users-list');
  if (!listEl) return;
  let payload = null;
  try {
    const r = await fetch('/api/users');
    if (r.ok) payload = await r.json();
  } catch (_) { /* rendered below */ }
  if (!payload || !Array.isArray(payload.users)) {
    listEl.textContent = 'Could not load the user list.';
    return;
  }
  buildSortableTable(listEl, {
    caption: 'User accounts',
    columns: [
      { key: 'name', label: 'Name', format: (u) => u.displayName || u.username, sortValue: (u) => (u.displayName || u.username || '').toLowerCase() },
      { key: 'role', label: 'Role', sortValue: (u) => u.role || '', format: (u) => buildUserRoleCell(u) },
      { key: 'status', label: 'Status', sortValue: (u) => (u.id === me.id ? 0 : (u.disabled ? 1 : 2)), format: (u) => (u.id === me.id ? 'You' : (u.disabled ? 'Disabled' : 'Active')) },
    ],
    rows: payload.users,
    actions: (user, rowEl) => buildUserActions(user, me, signal, rowEl),
    filter: { text: (u) => `${u.displayName || ''} ${u.username || ''}`, placeholder: 'Filter by name...' },
    defaultSort: { key: 'name', dir: 'asc' },
    persistKey: 'ft-stable:users',
  });
}

// The Role cell: the role word + the capability tags (subscriptions / edit). Retire R3: a tag
// is a ui-chip meta (non-interactive text, F43), never a pill that reads as a button.
function buildUserRoleCell(user) {
  const box = document.createElement('span');
  box.className = 'users-role-cell';
  const role = document.createElement('span');
  role.textContent = user.role === 'admin' ? 'Admin' : 'Member';
  box.appendChild(role);
  const caps = [];
  if (user.canManageSubscriptions) caps.push('subscriptions');
  if (user.canModifyLibrary) caps.push('can edit'); // v1.81 write-RBAC
  caps.forEach((c) => {
    const b = document.createElement('span');
    b.className = 'ui-chip ui-chip--meta users-cap';
    b.textContent = c;
    box.appendChild(b);
  });
  return box;
}

// The per-user admin actions (the RBAC calls + Access editor), UNCHANGED from
// the old renderUserRow - just returned as the row's actions cell. `rowEl` is
// the .stable-row, so the Access editor still attaches as a full-row expando.
function buildUserActions(user, me, signal, rowEl) {
  const isSelf = user.id === me.id;
  const actions = document.createElement('div');
  actions.className = 'users-row-actions';
  const refresh = () => loadUsersList(signal, me);
  // Sweep S8 (F55): the same routes and bodies as before; a refusal or failure is a toast
  // (was window.alert). A destructive call passes `confirm`, and the request is sent only
  // after confirmDestructive resolves true.
  const act = async (path, body, confirm) => {
    if (confirm && !(await confirmDestructive(confirm))) return;
    try {
      const r = await fetch(path, {
        method: body === undefined ? 'DELETE' : 'POST',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        settingsNotice(data.error || 'That change was refused.');
        return false;
      }
      refresh();
      return true;
    } catch (_) {
      settingsNotice('That change failed (network error).');
      return false;
    }
  };

  const addBtn = (key, label, onClick, variant) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ui-btn ui-btn--' + (variant || 'secondary') + ' ui-btn--sm';
    b.setAttribute('data-user-action', key);
    b.textContent = label;
    b.addEventListener('click', onClick, { signal });
    actions.appendChild(b);
  };

  // Sweep S8 (F55): the password reset is a ui.prompt with a MASKED field and a show toggle
  // (window.prompt echoed it in plain text). The typed value goes only to the same
  // POST /api/users/:id/password body; Cancel/Esc/the scrim answer null and send nothing.
  addBtn('reset-password', 'Reset password', async () => {
    const u = settingsUi();
    if (!u || typeof u.prompt !== 'function') return;
    const pw = await u.prompt({
      title: `Reset ${user.username}'s password`,
      body: 'At least 8 characters. They sign in with it from now on.',
      label: 'New password',
      type: 'password',
      confirmLabel: 'Set password',
    });
    if (pw === null || pw === undefined) return;
    if (await act(`/api/users/${user.id}/password`, { password: pw })) settingsNotice('Password updated.', 'success');
  });
  if (!isSelf) {
    addBtn('disabled', user.disabled ? 'Enable' : 'Disable', () => act(`/api/users/${user.id}/disabled`, { disabled: !user.disabled }));
  }
  addBtn('role', user.role === 'admin' ? 'Make member' : 'Make admin', () => act(`/api/users/${user.id}/role`, { role: user.role === 'admin' ? 'member' : 'admin' }));
  addBtn('subscriptions', user.canManageSubscriptions ? 'Revoke subscriptions' : 'Allow subscriptions', () => act(`/api/users/${user.id}/subscriptions-flag`, { canManageSubscriptions: !user.canManageSubscriptions }));
  // v1.387.0 offline playback (plan D1): the user's paired phones, with Remove and Remove all (a
  // kid's lost phone is cut off from here). Every user can have phones, admins included.
  addBtn('devices', 'Devices', () => openDevicesPanel(user, rowEl, signal));
  // v1.80 RBAC: per-user library access. Only members are restrictable (an admin
  // always sees everything), so the editor is offered for members only.
  if (user.role !== 'admin') {
    // v1.81 write-RBAC: grant/revoke library-MODIFY (delete/move/edit/scan).
    // Admins always can, so the toggle is member-only like the Access editor.
    addBtn('edit', user.canModifyLibrary ? 'Revoke edit' : 'Allow edit', () => act(`/api/users/${user.id}/modify-library-flag`, { canModifyLibrary: !user.canModifyLibrary }));
    addBtn('access', 'Access', () => openAccessEditor(user, rowEl, signal));
  }
  if (!isSelf) {
    addBtn('delete', 'Delete', () => act(`/api/users/${user.id}`, undefined, {
      title: `Delete ${user.username}?`,
      body: 'Their watch progress, likes, reading positions, and pins go with the account. This cannot be undone.',
      confirmLabel: 'Delete account',
    }), 'danger');
  }
  return actions;
}

// ---- v1.387.0 offline playback (plan D1): the paired phones ----------------------------
// One renderer for both surfaces: Settings > Account > Devices (the caller's own, GET
// /api/devices, Remove = DELETE /api/devices/:id) and the admin Users panel's per-user
// expando (GET /api/users/:id/devices, Remove = DELETE /api/users/:id/devices/:deviceId,
// plus Remove all = DELETE /api/users/:id/devices). Text only (textContent, never
// innerHTML): a device name is user-typed. Dates: "added <date>", "last used <relative>"
// (common.js formatRelativeTime when it is loaded; "never" for a phone that has not
// called yet). Each Remove confirms first (confirmDestructive) and re-fetches after.
function deviceLastUsedText(d) {
  if (!d || !d.lastUsedAt) return 'never used';
  const ms = Date.parse(d.lastUsedAt);
  if (!Number.isFinite(ms)) return 'last used: unknown';
  return 'last used ' + (typeof formatRelativeTime === 'function' ? formatRelativeTime(ms) : new Date(ms).toLocaleString());
}
function deviceAddedText(d) {
  const ms = d && d.createdAt ? Date.parse(d.createdAt) : NaN;
  return 'added ' + (Number.isFinite(ms) ? new Date(ms).toLocaleDateString() : 'unknown');
}
const DEVICES_EMPTY_TEXT = 'No devices. Devices appear here when the FileTube app is set up for offline playback, or a Pages token is made (Settings > Pages).';
// Render the device rows into `host`. `opts`: { doc, signal, onRemove(device) -> Promise<Response>,
// onRemoveAll?() -> Promise<Response>, refresh() }. `devices` null = the load failed.
function renderDeviceRows(host, devices, opts) {
  const doc = (opts && opts.doc) || document;
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  host.textContent = '';
  if (!Array.isArray(devices)) { host.appendChild(el('p', 'setup-note devices-error', 'Could not load the devices.')); return; }
  if (devices.length === 0) { host.appendChild(el('p', 'setup-note devices-empty', DEVICES_EMPTY_TEXT)); return; }
  const list = el('div', 'ui-list ui-list--default ui-list--media-none ui-list--actions-1 ui-list--divider-inset ui-list--grouped');
  list.setAttribute('role', 'list');
  const removeOne = async (d) => {
    const yes = await confirmDestructive({
      title: 'Remove ' + (d.name || 'this device') + '?',
      // v1.395.0: a Pages save token (platform shortcut) is not a phone (gate r1 qa S1).
      body: d.platform === 'shortcut'
        ? 'That token stops saving to Pages at once; make a new one in Settings > Pages to use it again. Nothing you saved is deleted.'
        : 'That phone stops offline playback at once and has to be set up again in the app. Nothing on the phone is deleted by this.',
      confirmLabel: 'Remove',
    });
    if (!yes) return;
    try {
      const r = await opts.onRemove(d);
      if (!r || !r.ok) { settingsNotice('Could not remove that device.'); return; }
      settingsNotice('Device removed.', 'success');
    } catch (_) { settingsNotice('Could not remove that device (network error).'); return; }
    if (typeof opts.refresh === 'function') opts.refresh();
  };
  for (const d of devices) {
    const row = el('div', 'ui-row ui-row--default');
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-device-id', String(d.id));
    row.appendChild(el('span', 'ui-row__lead'));
    row.appendChild(el('span', 'ui-row__media'));
    const body = el('span', 'ui-row__body');
    body.appendChild(el('span', 'ui-row__title', d.name || 'Device'));
    body.appendChild(el('span', 'ui-row__subtitle', deviceAddedText(d) + ' · ' + deviceLastUsedText(d)));
    row.appendChild(body);
    row.appendChild(el('span', 'ui-row__aside'));
    const actions = el('span', 'ui-row__actions');
    const btn = el('button', 'ui-btn ui-btn--danger ui-btn--sm');
    btn.type = 'button';
    btn.setAttribute('data-device-remove', String(d.id));
    btn.appendChild(el('span', 'ui-btn__label', 'Remove'));
    btn.addEventListener('click', () => removeOne(d), opts && opts.signal ? { signal: opts.signal } : undefined);
    actions.appendChild(btn);
    row.appendChild(actions);
    list.appendChild(row);
  }
  host.appendChild(list);
  if (typeof opts.onRemoveAll === 'function') {
    const all = el('button', 'ui-btn ui-btn--danger ui-btn--sm devices-remove-all');
    all.type = 'button';
    all.setAttribute('data-device-remove-all', '1');
    all.appendChild(el('span', 'ui-btn__label', 'Remove all devices'));
    all.addEventListener('click', async () => {
      const yes = await confirmDestructive({
        title: 'Remove all devices?',
        body: 'Every phone paired with this account stops offline playback at once. Each has to be set up again in the app.',
        confirmLabel: 'Remove all',
      });
      if (!yes) return;
      try {
        const r = await opts.onRemoveAll();
        if (!r || !r.ok) { settingsNotice('Could not remove the devices.'); return; }
        settingsNotice('All devices removed.', 'success');
      } catch (_) { settingsNotice('Could not remove the devices (network error).'); return; }
      if (typeof opts.refresh === 'function') opts.refresh();
    }, opts && opts.signal ? { signal: opts.signal } : undefined);
    host.appendChild(all);
  }
}
// Settings > Account > Devices: the caller's own phones.
async function wireDevicesSection(signal, win) {
  const w = win || window;
  const host = w.document.getElementById('devices-list');
  if (!host) return;
  let devices = null;
  try {
    const r = await fetch('/api/devices');
    if (r.ok) { const j = await r.json(); devices = Array.isArray(j.devices) ? j.devices : null; }
  } catch (_) { /* rendered as the error line */ }
  renderDeviceRows(host, devices, {
    doc: w.document, signal,
    onRemove: (d) => fetch('/api/devices/' + encodeURIComponent(d.id), { method: 'DELETE' }),
    refresh: () => wireDevicesSection(signal, win),
  });
}
// The admin Users panel: one user's phones under their row (toggle), with Remove all.
async function openDevicesPanel(user, row, signal) {
  const existing = row.querySelector('.devices-panel');
  if (existing) { existing.remove(); return; } // toggle
  const panel = document.createElement('div');
  panel.className = 'access-editor devices-panel';
  panel.textContent = 'Loading devices...';
  row.appendChild(panel);
  const load = async () => {
    let devices = null;
    try {
      const r = await fetch('/api/users/' + encodeURIComponent(user.id) + '/devices');
      if (r.ok) { const j = await r.json(); devices = Array.isArray(j.devices) ? j.devices : null; }
    } catch (_) { /* rendered as the error line */ }
    renderDeviceRows(panel, devices, {
      doc: document, signal,
      onRemove: (d) => fetch('/api/users/' + encodeURIComponent(user.id) + '/devices/' + encodeURIComponent(d.id), { method: 'DELETE' }),
      onRemoveAll: () => fetch('/api/users/' + encodeURIComponent(user.id) + '/devices', { method: 'DELETE' }),
      refresh: load,
    });
  };
  await load();
}

// v1.80 RBAC: the per-user access editor. Blocklist (see-all-except-checked) or
// allowlist (see-ONLY-checked, the kid-account fail-closed mode). Units:
// whole libraries, video channels, and podcast shows. PUTs the whole set.
async function openAccessEditor(user, row, signal) {
  const existing = row.querySelector('.access-editor');
  if (existing) { existing.remove(); return; } // toggle
  const panel = document.createElement('div');
  panel.className = 'access-editor';
  panel.textContent = 'Loading access...';
  row.appendChild(panel);

  const [cur, channelsRes, showsRes] = await Promise.all([
    fetch(`/api/users/${user.id}/restrictions`).then((r) => r.json()).catch(() => ({ mode: 'blocklist', restrictions: [] })),
    fetch('/api/channels').then((r) => r.json()).catch(() => ({ channels: [] })),
    fetch('/api/podcasts/shows').then((r) => r.json()).catch(() => ({ shows: [] })),
  ]);
  const chosen = new Set((cur.restrictions || []).map((x) => `${x.kind}:${x.value}`));
  let mode = cur.mode === 'allowlist' ? 'allowlist' : 'blocklist';
  panel.textContent = '';

  const boxes = []; // {kind, value, input}
  const section = (title) => { const h = document.createElement('h4'); h.textContent = title; panel.appendChild(h); };
  // Sweep S8: each unit is a switch (a native checkbox wearing .ui-switch - the same
  // .checked read by Save below), and the mode is a ui.segmented pair.
  const checkbox = (kind, value, label) => {
    const l = document.createElement('label');
    l.className = 'access-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute('role', 'switch');
    cb.className = 'ui-switch';
    cb.checked = chosen.has(`${kind}:${value}`);
    const text = document.createElement('span');
    text.textContent = label;
    l.appendChild(text);
    l.appendChild(cb);
    panel.appendChild(l);
    boxes.push({ kind, value, input: cb });
  };

  // Mode
  section('Mode');
  const u = settingsUi();
  const MODE_HELP = {
    blocklist: 'Block-list: see everything except what is switched on below.',
    allowlist: 'Allow-list: see ONLY what is switched on below - safest for a kid.',
  };
  const modeHelp = document.createElement('p');
  modeHelp.className = 'access-mode-help';
  modeHelp.textContent = MODE_HELP[mode];
  if (u && typeof u.segmented === 'function') {
    const seg = u.segmented({
      label: 'Access mode', value: mode,
      options: [{ value: 'blocklist', label: 'Block-list' }, { value: 'allowlist', label: 'Allow-list' }],
      onChange: (v) => { mode = v; modeHelp.textContent = MODE_HELP[v]; },
    });
    seg.classList.add('access-mode');
    panel.appendChild(seg);
  }
  panel.appendChild(modeHelp);

  section('Whole libraries');
  // v1.196: Shows (the tv library) is restrictable as a whole library too - its
  // UI label is "Shows" though the value is `tv` (VALID_LIBRARY_VALUES).
  for (const [lib, label] of [['video', 'Video'], ['music', 'Music'], ['podcasts', 'Podcasts'], ['books', 'Books'], ['tv', 'Shows']]) checkbox('library', lib, label);

  if ((channelsRes.channels || []).length) {
    section('Video channels');
    for (const c of channelsRes.channels) checkbox('folder', c.folder, c.name || c.folder);
  }
  if ((showsRes.shows || []).length) {
    section('Podcast shows');
    for (const s of showsRes.shows) checkbox('show', s.id, s.name || s.title || s.id);
  }

  const save = document.createElement('button');
  save.type = 'button'; save.className = 'ui-btn ui-btn--primary ui-btn--md access-save'; save.textContent = 'Save access';
  save.addEventListener('click', async () => {
    const restrictions = boxes.filter((b) => b.input.checked).map((b) => ({ kind: b.kind, value: b.value }));
    try {
      const r = await fetch(`/api/users/${user.id}/restrictions`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, restrictions }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { settingsNotice(data.error || 'Saving access failed.'); return; }
      save.textContent = 'Saved';
      window.setTimeout(() => { panel.remove(); }, 700);
    } catch (_) { settingsNotice('Saving access failed (network error).'); }
  }, { signal });
  panel.appendChild(save);
}

function wireAddUserForm(signal, me) {
  const btn = document.getElementById('add-user-btn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const errorEl = accountErrorEl();
    const username = (document.getElementById('new-user-username').value || '').trim();
    const displayName = (document.getElementById('new-user-displayname').value || '').trim();
    const password = document.getElementById('new-user-password').value || '';
    const role = document.getElementById('new-user-role').value === 'admin' ? 'admin' : 'member';
    const canManageSubscriptions = document.getElementById('new-user-subs-flag').checked;
    setFieldError(errorEl, null);
    try {
      const r = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, displayName, password, role, canManageSubscriptions }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setFieldError(errorEl, data.error || 'Could not add the user.');
        return;
      }
      document.getElementById('new-user-username').value = '';
      document.getElementById('new-user-displayname').value = '';
      document.getElementById('new-user-password').value = '';
      document.getElementById('new-user-subs-flag').checked = false;
      loadUsersList(signal, me);
    } catch (_) {
      setFieldError(errorEl, 'Could not add the user (network error).');
    }
  }, { signal });
}

// ---- Registered view module (FR-1, T1) ---------------------------------

// ---- v1.65: the Trash section ----------------------------------------------

// Pure row builders (node:test-covered without a browser -- the
// transcodeNamesSuffix export posture).
function escapeTrashHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// How long a trashed item has left before the retention sweep takes it.
// nowMs injectable for deterministic tests.
function trashDaysLeftLabel(trashedAt, retentionDays, nowMs) {
  var days = Number(retentionDays);
  if (!isFinite(days) || days <= 0) return 'kept until purged';
  var now = typeof nowMs === 'number' ? nowMs : Date.now();
  var left = Math.ceil((Number(trashedAt) + days * 86400000 - now) / 86400000);
  if (!isFinite(left)) return 'kept until purged';
  if (left <= 0) return 'purging soon';
  return left === 1 ? '1 day left' : left + ' days left';
}

function formatTrashSize(bytes) {
  var n = Number(bytes);
  if (!isFinite(n) || n <= 0) return '';
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1) + ' GB';
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

// v1.159 (Dean): the Trash Title cell - thumbnail + title (textContent-escaped);
// the title truncates, the thumb is fixed. The thumbnail is the sidecar re-keyed with the
// move, so /thumbnail/<trashId> resolves. Retire R3: the thumbnail is a ui-thumb (the row
// radius and the placeholder ground are the primitive's).
function buildTrashTitleCell(item) {
  var box = document.createElement('div');
  box.className = 'trash-title-cell';
  var thumb = document.createElement('span');
  thumb.className = 'ui-thumb ui-thumb--16x9 ui-thumb--row trash-thumb';
  var img = document.createElement('img');
  img.className = 'ui-thumb__img';
  img.src = '/thumbnail/' + encodeURIComponent(item.trashId || '');
  img.alt = '';
  img.loading = 'lazy';
  thumb.appendChild(img);
  var t = document.createElement('span');
  t.className = 'trash-title';
  t.textContent = item.title || item.name || 'Untitled';
  t.title = t.textContent;
  box.appendChild(thumb);
  box.appendChild(t);
  return box;
}

// The Trash actions cell: Restore + the two-tap Purge, SAME classes + data-
// trash-id the delegated listEl handler (restore/purge + the per-item two-tap
// arm) keys off - so that wiring is UNCHANGED, only the layout moved into a
// sortable-table cell.
function buildTrashActions(item) {
  var tid = item.trashId || '';
  var box = document.createElement('div');
  box.className = 'trash-actions';
  var restore = document.createElement('button');
  restore.type = 'button';
  restore.className = 'ui-btn ui-btn--secondary ui-btn--sm trash-restore-btn';
  restore.setAttribute('data-trash-id', tid);
  restore.textContent = 'Restore';
  var purge = document.createElement('button');
  purge.type = 'button';
  purge.className = 'ui-btn ui-btn--danger ui-btn--sm trash-purge-btn';
  purge.setAttribute('data-trash-id', tid);
  purge.textContent = 'Purge';
  box.appendChild(restore);
  box.appendChild(purge);
  return box;
}

// v1.158: the trash toolbar's two label strings, pure (unit-tested). The
// resting total ("N items - X GB", size omitted when 0/unknown) and the Empty
// trash confirm's title ("Permanently delete N items (X GB)?") both name exactly
// what emptying destroys.
function formatTrashToolbarLabel(count, totalSizeBytes) {
  var n = Number(count) || 0;
  var sizeLabel = formatTrashSize(totalSizeBytes);
  var noun = n === 1 ? '1 item' : n + ' items';
  return sizeLabel ? noun + ' - ' + sizeLabel : noun;
}
function formatTrashEmptyTitle(count, totalSizeBytes) {
  var n = Number(count) || 0;
  var sizeLabel = formatTrashSize(totalSizeBytes);
  return 'Permanently delete ' + (n === 1 ? '1 item' : n + ' items') + (sizeLabel ? ' (' + sizeLabel + ')' : '') + '?';
}

// Fetch + render the Trash list; wires Restore (single tap -- it destroys
// nothing) and Purge / Empty trash, each behind the ui.confirm step (sweep S8,
// D4.8: the v1.158 two-tap arms are gone; the request is sent only after the
// dialog resolves true). Re-renders after every action and after a retention
// change (the days-left labels).
function renderTrashSection(signal) {
  const listEl = document.getElementById('trash-list');
  const emptyEl = document.getElementById('trash-empty');
  if (!listEl) return;
  // v1.158: the "N items - X GB" line + the "Empty trash" button.
  const toolbarEl = document.getElementById('trash-toolbar');
  const totalEl = document.getElementById('trash-total');
  const emptyAllBtn = document.getElementById('trash-empty-all');

  // The most recent /api/trash figures: the Empty trash confirm names exactly
  // what it destroys.
  let lastCount = 0;
  let lastTotalBytes = 0;

  function refresh() {
    fetch('/api/trash')
      .then((r) => { if (!r.ok) throw new Error('trash fetch failed: ' + r.status); return r.json(); })
      .then((body) => {
        if (signal.aborted) return;
        // v1.159: render the trash as a sortable table (Title | Size | Expires,
        // + Restore/Purge actions). The delegated restore/purge handler below
        // keys off the button classes + data-trash-id the actions cell carries.
        const count = body.items.length;
        if (count === 0) {
          listEl.textContent = ''; // the #trash-empty blurb below carries the empty state
        } else {
          const retention = body.retentionDays;
          buildSortableTable(listEl, {
            caption: 'Trash',
            columns: [
              { key: 'title', label: 'Title', format: (it) => buildTrashTitleCell(it), sortValue: (it) => (it.title || it.name || '').toLowerCase() },
              { key: 'size', label: 'Size', numeric: true, align: 'end', sortValue: (it) => Number(it.size) || 0, format: (it) => (formatTrashSize(it.size) || '-') },
              { key: 'trashed', label: 'Expires', numeric: true, align: 'end', sortValue: (it) => Number(it.trashedAt) || 0, format: (it) => trashDaysLeftLabel(it.trashedAt, retention) },
            ],
            rows: body.items,
            actions: (it) => buildTrashActions(it),
            filter: { text: (it) => it.title || it.name || '', placeholder: 'Filter by title...' },
            defaultSort: { key: 'trashed', dir: 'desc' },
            persistKey: 'ft-stable:trash',
          });
        }
        if (emptyEl) emptyEl.hidden = count > 0;
        // The toolbar (total + Empty button) only shows when there is something
        // to empty; hide it wholesale on an empty trash.
        lastCount = count;
        lastTotalBytes = body.totalSizeBytes;
        if (totalEl) totalEl.textContent = formatTrashToolbarLabel(count, body.totalSizeBytes);
        if (toolbarEl) toolbarEl.hidden = count === 0;
      })
      .catch((err) => { if (!signal.aborted) console.error('Trash: list failed', err); });
  }

  // Empty trash: the confirm names the count + size; POST purge-all only on yes.
  if (emptyAllBtn) {
    emptyAllBtn.addEventListener('click', async () => {
      if (lastCount === 0) return; // nothing to empty
      const yes = await confirmDestructive({
        title: formatTrashEmptyTitle(lastCount, lastTotalBytes),
        body: 'Everything in the trash is erased from disk now instead of at the end of its retention window. This cannot be undone.',
        confirmLabel: 'Empty trash',
      });
      if (!yes || signal.aborted) return;
      emptyAllBtn.disabled = true;
      fetch('/api/trash/purge-all', { method: 'POST' })
        .then(async (r) => {
          if (signal.aborted) return;
          const body = await r.json().catch(() => ({}));
          if (!r.ok || body.success === false) {
            if (typeof showToast === 'function') showToast((body && body.error) || 'Could not empty the trash.');
          } else if (typeof showToast === 'function') {
            showToast('Trash emptied.');
          }
        })
        .catch(() => { if (!signal.aborted && typeof showToast === 'function') showToast('Could not empty the trash.'); })
        .finally(() => { if (!signal.aborted) { emptyAllBtn.disabled = false; refresh(); } });
    }, { signal });
  }

  listEl.addEventListener('click', (e) => {
    const restoreBtn = e.target.closest('.trash-restore-btn');
    if (restoreBtn) {
      const tid = restoreBtn.getAttribute('data-trash-id');
      if (!tid) return;
      restoreBtn.disabled = true;
      fetch('/api/trash/' + encodeURIComponent(tid) + '/restore', { method: 'POST' })
        .then(async (r) => {
          if (signal.aborted) return;
          if (!r.ok) {
            const body = await r.json().catch(() => ({}));
            if (typeof showToast === 'function') showToast(body.error || 'Could not restore.');
          } else if (typeof showToast === 'function') {
            showToast('Restored.');
          }
          refresh();
        })
        .catch(() => { if (!signal.aborted) refresh(); });
      return;
    }
    const purgeBtn = e.target.closest('.trash-purge-btn');
    if (purgeBtn) {
      const tid = purgeBtn.getAttribute('data-trash-id');
      if (!tid) return;
      const row = purgeBtn.closest('.stable-row');
      const titleEl = row && row.querySelector('.trash-title');
      purgeTrashItem(tid, titleEl ? titleEl.textContent : '');
    }
  }, { signal });

  // Purge one item: DELETE /api/trash/:id, sent only after the confirm resolves true.
  async function purgeTrashItem(tid, title) {
    const yes = await confirmDestructive({
      title: 'Permanently delete ' + (title ? '"' + title + '"' : 'this item') + '?',
      body: 'It is erased from disk now. This cannot be undone.',
      confirmLabel: 'Delete permanently',
    });
    if (!yes || signal.aborted) return;
    fetch('/api/trash/' + encodeURIComponent(tid), { method: 'DELETE' })
      .then(async (r) => {
        if (signal.aborted) return;
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          if (typeof showToast === 'function') showToast(body.error || 'Could not purge.');
        }
        refresh();
      })
      .catch(() => { if (!signal.aborted) refresh(); });
  }

  refresh();
  // Expose the re-render for the retention listener (labels change with it).
  renderTrashSection.__refresh = refresh;
}

// v1.97.1 "Hidden" section (moved from the account-menu modal). One row per
// video the user pruned from their modern feed: thumbnail, title, channel meta,
// and a single-tap Restore (un-hide - it destroys nothing, so no two-tap arm).
// Mirrors the Trash section's build/render/delegate shape.
function buildFeedHiddenRowHtml(item) {
  var id = escapeTrashHtml(item.id);
  var title = escapeTrashHtml(item.title || 'Untitled');
  // v1.114 A2 (gate WARNING): the Feed-Hidden row renders channelName raw; strip
  // a leading "@" so "@Apple" -> "Apple" here too (mirrors displayChannelName).
  var chName = typeof item.channelName === 'string' && item.channelName.charAt(0) === '@' ? item.channelName.slice(1) : item.channelName;
  // v1.126 (gate WARNING): a nameless item takes the folder display map before
  // the raw folderName (the enumerate-every-surface class; mirrors resolveChannelName).
  if (!chName && typeof folderDisplayName === 'function') { var mapped = folderDisplayName(item.folderName); if (mapped) chName = mapped; }
  var meta = chName ? escapeTrashHtml(chName) : '';
  // Retire R3: one ui-row of the section's grouped ui-list (setup.html #feedhidden-list
  // declares the thumbnail media column and a two-slot action column): the thumbnail is a
  // ui-thumb, the title and channel are the row's title and meta, and Restore trails.
  return '' +
    '<div class="ui-row ui-row--media" role="listitem" data-id="' + id + '">' +
    '<span class="ui-row__lead"></span>' +
    '<span class="ui-row__media"><span class="ui-thumb ui-thumb--16x9 ui-thumb--row">' +
    '<img class="ui-thumb__img" src="/thumbnail/' + encodeURIComponent(item.id || '') + '" alt="" loading="lazy" /></span></span>' +
    '<span class="ui-row__body">' +
    '<span class="ui-row__title" title="' + title + '">' + title + '</span>' +
    (meta ? '<span class="ui-row__meta feed-hidden-meta">' + meta + '</span>' : '') +
    '</span>' +
    '<span class="ui-row__aside"></span>' +
    '<span class="ui-row__actions">' +
    '<button type="button" class="ui-btn ui-btn--secondary ui-btn--sm feedhidden-restore-btn" data-id="' + id + '">Restore</button>' +
    '</span></div>';
}

// Fetch + render the Hidden list; wires the single-tap Restore (DELETE
// /api/feed-hidden/:id). Re-renders after each action. GET /api/feed-hidden is
// RBAC-filtered server-side, so a since-restricted item never appears here.
function renderFeedHiddenSection(signal) {
  const listEl = document.getElementById('feedhidden-list');
  const emptyEl = document.getElementById('feedhidden-empty');
  if (!listEl) return;

  function refresh() {
    fetch('/api/feed-hidden')
      .then((r) => { if (!r.ok) throw new Error('feed-hidden fetch failed: ' + r.status); return r.json(); })
      .then((body) => {
        if (signal.aborted) return;
        const items = Array.isArray(body.items) ? body.items : [];
        listEl.innerHTML = items.map(buildFeedHiddenRowHtml).join('');
        if (emptyEl) emptyEl.hidden = items.length > 0;
      })
      .catch((err) => { if (!signal.aborted) console.error('Hidden: list failed', err); });
  }

  listEl.addEventListener('click', (e) => {
    const restoreBtn = e.target.closest('.feedhidden-restore-btn');
    if (!restoreBtn) return;
    const id = restoreBtn.getAttribute('data-id');
    if (!id) return;
    restoreBtn.disabled = true;
    fetch('/api/feed-hidden/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(async (r) => {
        if (signal.aborted) return;
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          if (typeof showToast === 'function') showToast(body.error || 'Could not restore.');
        } else if (typeof showToast === 'function') {
          showToast('Restored to feed.');
        }
        refresh();
      })
      .catch(() => { if (!signal.aborted) refresh(); });
  }, { signal });

  refresh();
}

// ---- v1.66 web push controls ------------------------------------------------
// Visibility: the whole group stays hidden unless GET /api/push/key answers
// 200 (the bell's three-way feature gate, probe-not-assume like the bell
// itself). Support: without serviceWorker+PushManager the buttons hide and
// the status line says WHY (iOS needs the home-screen app; push needs
// HTTPS) - an honest explanation, never a dead button. The Enable button is
// the USER GESTURE the permission prompt requires (iOS hard requirement).
function pushSupportProblem() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'http:') {
      return 'Push needs HTTPS - this page was loaded over plain http.';
    }
    return 'This browser does not support push here. On iPhone/iPad: tap Share, then Add to Home Screen, then enable from the installed app.';
  }
  if (typeof window === 'undefined' || !('PushManager' in window) || !('Notification' in window)) {
    return 'This browser does not support Web Push notifications.';
  }
  return null;
}

function initPushControls(signal) {
  const group = document.getElementById('push-controls');
  const userCheck = document.getElementById('push-user-enabled-check');
  const enableBtn = document.getElementById('push-device-enable-btn');
  const disableBtn = document.getElementById('push-device-disable-btn');
  const statusEl = document.getElementById('push-device-status');
  const errorEl = document.getElementById('push-error');
  if (!group || !userCheck || !enableBtn || !disableBtn || !statusEl) return;

  // v1.67.1 ROOT-CAUSE FIX: the push error line starts hidden (it is only
  // revealed through setFieldError - the `hidden` attribute since sweep S8; the
  // v1.67 .field-error class it wore is retired). The v1.66 setError
  // set textContent ONLY, so EVERY push error message - denied permission, a
  // subscribe() DOMException, a server refusal - was written to a hidden
  // element and never seen. Route through setFieldError so the message
  // actually shows/clears like every other field error on this page.
  const setError = (msg) => setFieldError(errorEl, msg);

  const reflectDevice = (sub) => {
    const problem = pushSupportProblem();
    if (problem) {
      enableBtn.hidden = true;
      disableBtn.hidden = true;
      statusEl.textContent = problem;
      return;
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      enableBtn.hidden = true;
      disableBtn.hidden = true;
      statusEl.textContent = 'Notifications are blocked for this site in the browser settings.';
      return;
    }
    enableBtn.hidden = Boolean(sub);
    disableBtn.hidden = !sub;
    statusEl.textContent = sub ? 'This device receives push notifications.' : 'Not enabled on this device.';
  };

  const currentSubscription = () => {
    if (pushSupportProblem()) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration()
      .then((reg) => (reg && reg.pushManager ? reg.pushManager.getSubscription() : null))
      .catch(() => null);
  };

  fetch('/api/push/key')
    .then((res) => (res.ok ? res.json() : null))
    .then((body) => {
      if (!body || !body.key) return; // feature off -> the group stays hidden
      group.hidden = false;
      const notificationsBox = document.getElementById('notifications-box'); // v1.367.0: a member's one Notifications row
      if (notificationsBox) notificationsBox.hidden = false;
      fetch('/api/auth/me')
        .then((r) => (r.ok ? r.json() : null))
        .then((me) => {
          if (me) userCheck.checked = !(me.settings && me.settings.pushEnabled === 'off');
        })
        .catch(() => { /* default checked state stands */ });
      currentSubscription().then(reflectDevice);

      userCheck.addEventListener('change', (e) => {
        setError('');
        fetch('/api/me/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pushEnabled: e.target.checked ? 'on' : 'off' }),
        }).then((r) => { if (!r.ok) setError('Could not save the push preference.'); })
          .catch(() => setError('Could not save the push preference.'));
      }, { signal });

      enableBtn.addEventListener('click', async () => {
        setError('');
        enableBtn.disabled = true;
        try {
          const perm = await Notification.requestPermission();
          if (perm !== 'granted') {
            // v1.67.1: was a SILENT return. Now says why (blocked vs
            // dismissed) - the decision is table-tested in common.js.
            setError(window.FileTube.describePushEnableOutcome(perm));
            reflectDevice(null);
            return;
          }
          await window.FileTube.registerPushWorker();
          const reg = await navigator.serviceWorker.ready;
          const sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: window.FileTube.pushB64urlToUint8(body.key),
          });
          const res = await fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sub.toJSON()),
          });
          if (!res.ok) {
            // The browser holds a subscription the server refused - drop it
            // or the device believes it is enabled while receiving nothing.
            await sub.unsubscribe().catch(() => {});
            const b = await res.json().catch(() => null);
            setError((b && b.error) || 'The server refused this subscription.');
            reflectDevice(null);
            return;
          }
          reflectDevice(sub);
        } catch (err) {
          // v1.67.2: the raw exception ALWAYS rides the message. v1.67.1 hid
          // it behind ?pushdebug=1, which is unreachable on the one device
          // that needs it - the installed iOS PWA has no address bar to add
          // a query string with. The name/message pair is exactly what a
          // no-console device must surface: this is the step that talks to
          // the push service (Apple on iOS), and e.g. an AbortError here
          // usually means the device could not reach it (DNS blocker,
          // Lockdown Mode, VPN). Nothing sensitive rides a DOMException.
          const base = 'Could not enable push on this device (the browser could not register with the push service).';
          setError(err ? `${base} [${err.name || 'Error'}: ${err.message || String(err)}]` : base);
          reflectDevice(null);
        } finally {
          enableBtn.disabled = false;
        }
      }, { signal });

      disableBtn.addEventListener('click', async () => {
        setError('');
        disableBtn.disabled = true;
        try {
          const sub = await currentSubscription();
          if (sub) {
            // Server first (needs the endpoint), then the browser side;
            // either alone would leave a half-dead subscription, and the
            // boot reconcile would resurrect a browser-side survivor.
            await fetch('/api/push/unsubscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ endpoint: sub.endpoint }),
            }).catch(() => {});
            await sub.unsubscribe().catch(() => {});
          }
          reflectDevice(null);
        } catch {
          setError('Could not disable push on this device.');
        } finally {
          disableBtn.disabled = false;
        }
      }, { signal });
    })
    .catch(() => { /* probe failure -> group stays hidden (fail closed) */ });
}

// ---- v1.146 (downloader-engine): the Downloads box ------------------------
// Fed by GET /api/ytdlp/engine (admin-only; absent when the yt-dlp module is
// off) - the box stays hidden unless that probe answers 200, and reveals
// whole, already populated (its controls are deliberately NOT part of the
// /api/settings reveal-toggle set - the v1.96 partial-render lesson).

// The busy poll's timer - module-level so destroy() can clear it (listeners
// ride the per-view AbortController; timers need the explicit clear).
let enginePollTimer = null;

// Pure: server status -> everything the DOM writer needs. The status line
// composes honestly: "Active engine: X." leads, then the unsupported
// reason, then any revert record, then busy-or-last-result. Null for
// garbage (the DOM writer no-ops).
function buildEngineViewModel(s) {
  if (!s || typeof s !== 'object') return null;
  const latest = s.latest && typeof s.latest === 'object' ? s.latest : null;
  const channelText = (v) => {
    if (typeof v === 'string' && v !== '') return v;
    return latest && latest.error ? 'unavailable (offline?)' : 'unavailable';
  };
  const busy = s.busy && typeof s.busy === 'object' ? s.busy : null;
  const lines = [];
  if (s.supported !== true && typeof s.reason === 'string' && s.reason) lines.push(s.reason);
  if (s.revert && typeof s.revert === 'object') {
    lines.push(`Reverted from ${s.revert.fromVersion || 'the installed engine'}: ${s.revert.reason || 'engine failure'}`);
  }
  if (busy) {
    lines.push(busy.status === 'installing' ? 'Installing…' : 'Queued behind the current download…');
  } else if (s.lastResult && typeof s.lastResult === 'object' && s.lastResult.message) {
    lines.push(`${s.lastResult.ok === true ? '' : 'Problem: '}${s.lastResult.message}`);
  }
  const activeText = s.active === 'venv' && s.installed
    ? `${s.installed.reported || s.installed.version} (${s.installed.channel})`
    : 'bundled';
  lines.unshift(`Active engine: ${activeText}.`);
  return {
    bundledText: typeof s.bundledVersion === 'string' && s.bundledVersion !== '' ? s.bundledVersion : 'unknown',
    stableText: channelText(latest && latest.stable),
    nightlyText: channelText(latest && latest.nightly),
    channel: typeof s.channel === 'string' ? s.channel : 'bundled',
    autoUpdate: s.autoUpdate === true,
    saveComments: s.saveComments !== false, // v1.394.0 (R7): default on
    controlsDisabled: Boolean(busy) || s.supported !== true,
    updateDisabled: Boolean(busy) || s.supported !== true || s.channel === 'bundled',
    busy: Boolean(busy),
    statusText: lines.join(' '),
  };
}

function renderEngineSection(status) {
  const vm = buildEngineViewModel(status);
  if (!vm || typeof document === 'undefined') return;
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('engine-version-bundled', vm.bundledText);
  setText('engine-version-stable', vm.stableText);
  setText('engine-version-nightly', vm.nightlyText);
  document.querySelectorAll('input[name="engine-channel"]').forEach((el) => {
    el.checked = el.value === vm.channel;
    el.disabled = vm.controlsDisabled;
  });
  const autoCheck = document.getElementById('engine-autoupdate-check');
  if (autoCheck) {
    autoCheck.checked = vm.autoUpdate;
    autoCheck.disabled = vm.controlsDisabled;
  }
  // v1.394.0 (R7): not an engine control - only a busy write disables it.
  const commentsCheck = document.getElementById('save-comments-check');
  if (commentsCheck) {
    commentsCheck.checked = vm.saveComments;
    commentsCheck.disabled = vm.busy;
  }
  const updateBtn = document.getElementById('engine-update-btn');
  if (updateBtn) updateBtn.disabled = vm.updateDisabled;
  setText('engine-status', vm.statusText);
  if (vm.busy) scheduleEnginePoll();
}

// While a queued/installing job runs, re-sync every 2s until busy clears.
// The job itself is hard-bounded server-side (venv/pip/probe timeouts), so
// this poll always terminates; destroy() clears a mid-flight timer, and
// (gate round 1 QA S1) the tick itself re-checks the view's controller so
// a fetch that was in flight at navigation can never re-arm the loop
// against a dead view - the fetch also rides the controller's signal.
function scheduleEnginePoll() {
  if (enginePollTimer) clearTimeout(enginePollTimer);
  if (!controller || controller.signal.aborted) return;
  enginePollTimer = setTimeout(async () => {
    enginePollTimer = null;
    if (!controller || controller.signal.aborted) return;
    try {
      const r = await fetch('/api/ytdlp/engine', { signal: controller.signal });
      if (!r.ok) return;
      renderEngineSection(await r.json());
    } catch (_) { /* transient or aborted; the next user action re-syncs */ }
  }, 2000);
}

async function postEngine(url, body) {
  const errorEl = document.getElementById('engine-error');
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      setFieldError(errorEl, data.error || 'Could not update the downloader engine.');
      return;
    }
    setFieldError(errorEl, null);
    renderEngineSection(data);
  } catch (_) {
    setFieldError(errorEl, 'Could not update the downloader engine (network error).');
  }
}

// v1.158 (Dean): rebuild the master-detail nav so the reserved admin shimmer
// slots reconcile after an async capability check settles (a revealed section
// becomes a real row; a section that will NOT reveal drops its placeholder).
function mdRebuildNav() {
  if (typeof document === 'undefined') return;
  const mdRoot = document.querySelector('.md-root');
  if (mdRoot && typeof mdRoot._mdRebuild === 'function') mdRoot._mdRebuild();
}
// The Downloads section will NOT reveal (not an admin, or the yt-dlp module is
// off/unreachable): stop reserving its slot so the shimmer doesn't strand, then
// rebuild. (An admin WITH the module keeps its data-md-reserve until the box
// reveals, whose hidden-change fires the nav's own observer.)
function dropDownloadsReserve() {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('downloads-box');
  if (box) box.removeAttribute('data-md-reserve');
  mdRebuildNav();
}

async function loadEngineSection(signal) {
  const box = document.getElementById('downloads-box');
  if (!box) return; // v1.391.0: also the mediaFetch gate - applyMediaFetchGate removed the box, so no engine request is made
  let r;
  try {
    r = await fetch('/api/ytdlp/engine');
  } catch (_) {
    dropDownloadsReserve(); return; // network failure at probe time: the box stays hidden
  }
  if (!r.ok) { dropDownloadsReserve(); return; } // 401/403/404 - not an admin, or the module is off
  let status;
  try {
    status = await r.json();
  } catch (_) {
    dropDownloadsReserve(); return;
  }
  box.hidden = false;
  // v1.365.0 (W3): the same probe (an admin, the downloader on) reveals Troubleshooting > Download trace.
  const traceGroup = document.getElementById('download-trace-group');
  if (traceGroup) traceGroup.hidden = false;
  renderEngineSection(status);
  document.querySelectorAll('input[name="engine-channel"]').forEach((el) => {
    el.addEventListener('change', (e) => {
      if (e.target.checked) postEngine('/api/ytdlp/engine', { channel: e.target.value });
    }, { signal });
  });
  const autoCheck = document.getElementById('engine-autoupdate-check');
  if (autoCheck) {
    autoCheck.addEventListener('change', (e) => {
      postEngine('/api/ytdlp/engine', { autoUpdate: e.target.checked });
    }, { signal });
  }
  const commentsCheck = document.getElementById('save-comments-check');
  if (commentsCheck) {
    commentsCheck.addEventListener('change', (e) => {
      postEngine('/api/ytdlp/engine', { saveComments: e.target.checked }); // v1.394.0 (R7)
    }, { signal });
  }
  const updateBtn = document.getElementById('engine-update-btn');
  if (updateBtn) {
    updateBtn.addEventListener('click', () => {
      postEngine('/api/ytdlp/engine/update');
    }, { signal });
  }
}

// ===== Click wheel test — the diagnostic's pure metering core =====
// A device-local tool (Settings › Experimental) that reproduces the Click player
// wheel's native "ghost switch" haptic so the tick behaviour can be felt AND
// measured on a real phone. (An off-origin sandbox — e.g. a hosted artifact —
// blocks the native switch, so this has to live in the app itself.)
//
// WHY it exists: the shipping wheel (skin-surface.js) fires one haptic every
// HAPTIC_STEP_DEG of ROTATION. Angle-per-finger-travel = distance / radius, so
// the same thumb drag sweeps far less angle at the rim than near the centre,
// and ticks thin out toward the edge (Dean, on device: "consistent near the
// Select button, less so further out"). This tool meters ticks by ANGLE (the
// shipping behaviour) OR by ARC-LENGTH (the candidate fix) so the two can be
// compared side by side. It is a DIAGNOSTIC only — it never changes the live
// wheel; that is a separate follow-up once the direction is confirmed here.
//
// v1.303: these constants + the tunable defaults now come from the SHARED wheel-config module
// (public/js/wheel-config.js) - the SINGLE source of truth the real wheel (skin-surface.js) also
// reads, so the tool and the wheel CANNOT drift (the metering cross-lock binds this structurally).
// The literals are only the fallback if the module failed to load (it ships before setup.js).
const WHEEL_CFG = (typeof window !== 'undefined' && window.FileTubeWheelConfig) || null;
const WHEEL_CAL = {
  HAPTIC_STEP_DEG: (WHEEL_CFG && WHEEL_CFG.CONST.STEP_DEFAULT) || 3.75,
  HAPTIC_MIN_MS: (WHEEL_CFG && WHEEL_CFG.CONST.MIN_MS) || 8,
  BIAS_PX: (WHEEL_CFG && WHEEL_CFG.CONST.BIAS_DEFAULT) || 18,
  DEAD_FRAC: (WHEEL_CFG && WHEEL_CFG.CONST.DEAD_FRAC) || 0.20,
  BAND_INNER_MAX: (WHEEL_CFG && WHEEL_CFG.CONST.BAND_INNER_MAX) || 0.47,  // ring band edges (metering only)
  BAND_MID_MAX: (WHEEL_CFG && WHEEL_CFG.CONST.BAND_MID_MAX) || 0.73,      // inner < 0.47 ≤ mid < 0.73 ≤ outer
  DEFAULT_STEP_ARC_PX: (WHEEL_CFG && WHEEL_CFG.CONST.DEFAULT_STEP_ARC_PX) || 6,
};

// Shortest signed angular delta in degrees (mirrors skin-surface.js's
// wheelShortAngle): +170° − (−170°) resolves to −20°, never +340°.
function wheelCalShortAngle(a) {
  let d = a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}
// Classify a finger radius (fraction of wheel radius) into inner|mid|outer. A
// press below the dead-zone never STARTS a gesture, but a drag can cross
// inward, so sub-dead radii clamp to 'inner' rather than skewing a band.
function wheelCalBandOf(rFrac) {
  const r = rFrac < WHEEL_CAL.DEAD_FRAC ? WHEEL_CAL.DEAD_FRAC : rFrac;
  if (r < WHEEL_CAL.BAND_INNER_MAX) return 'inner';
  if (r < WHEEL_CAL.BAND_MID_MAX) return 'mid';
  return 'outer';
}
// The quantity a move contributes to the tick accumulator: |Δθ| degrees in
// 'angle' mode (the shipping wheel), arc length px (radius·|Δθ|) in 'arc' mode.
function wheelCalMeterQuantum(mode, absDeg, arcPx) {
  return mode === 'arc' ? arcPx : absDeg;
}
// The tick threshold for the active mode.
function wheelCalStepFor(mode, stepAngleDeg, stepArcPx) {
  return mode === 'arc' ? stepArcPx : stepAngleDeg;
}
// Ticks per 100px of finger travel; null when no travel yet (avoids /0). This
// is the headline metric: in angle mode it falls ≈ 1527/radius (a clear
// inner→outer falloff); in arc mode it is ≈ constant across the whole ring.
function wheelCalDensity(ticks, travelPx) {
  if (!(travelPx > 0)) return null;
  return (ticks / travelPx) * 100;
}

// ---- the tool's DOM + native-haptic shell (device-validated thin shell) ----
// Built on demand and appended to <body>; torn down by closeWheelCal() (called
// on Close AND from destroy() so a nav-away while open can't strand the body
// scroll-lock). The ghost is the SAME <input type=checkbox switch> element the
// real wheel mounts (skin-surface.js), so the native Taptic behaves identically.
let wheelCalOverlay = null;
let wheelCalScrollLock = null;
let wheelCalRaf = 0;

function wheelCalHapticCapable() {
  try {
    const probe = document.createElement('input');
    return ('switch' in probe) && ('ontouchstart' in window);
  } catch (_) { return false; }
}
// Body scroll-lock - the ONLY correct way to suppress scroll under the wheel:
// `touch-action:none` anywhere on the ancestor chain kills the native switch
// tracking (the tool's whole point). v1.311.2: the SHARED owner-keyed lock
// (body-scroll-lock.js), not a private copy - one lock per body, every owner.
function wheelCalBodyLock() {
  if (typeof window !== 'undefined' && window.FileTubeBodyLock) return window.FileTubeBodyLock;
  try { return (typeof module !== 'undefined' && module.require) ? module.require('./body-scroll-lock.js') : null; } catch (_) { return null; }
}
function wheelCalLockBody() {
  if (wheelCalScrollLock) return;
  const BL = wheelCalBodyLock();
  if (BL && BL.lock(document, window, 'wheel-cal')) wheelCalScrollLock = BL;
}
function wheelCalUnlockBody() {
  if (!wheelCalScrollLock) return;
  const BL = wheelCalScrollLock; wheelCalScrollLock = null;
  BL.release(document, window, 'wheel-cal');
}
function closeWheelCal() {
  if (wheelCalRaf) { try { cancelAnimationFrame(wheelCalRaf); } catch (_) { /* ignore */ } wheelCalRaf = 0; }
  if (wheelCalOverlay) { try { wheelCalOverlay.remove(); } catch (_) { /* already gone */ } wheelCalOverlay = null; }
  wheelCalUnlockBody();
}

function wheelCalTemplate() {
  return '' +
    '<div class="whcal-head">' +
      '<h2 class="whcal-title">Click wheel test</h2>' +
      '<div class="whcal-headbtns">' +
        '<button type="button" class="btn whcal-guide-btn">How to read</button>' +
        '<button type="button" class="btn whcal-close-btn">Close</button>' +
      '</div>' +
    '</div>' +
    '<div class="whcal-guide" hidden>' +
      '<p>The real wheel fires a haptic every <b>3.75&deg; of rotation</b>. Angle-per-finger-movement shrinks as you move out (&Delta;&theta; &asymp; distance &divide; radius), so the same drag makes fewer ticks at the rim than near the centre.</p>' +
      '<p>Do slow, even spins from the green (inner) ring out to the red (outer) ring. The bars show ticks per 100px of finger travel per band.</p>' +
      '<p><b>Angle mode:</b> if Inner sits high and Outer low, that falloff IS the bug. <b>Watch the flash vs your finger:</b> if it flashes at the rim but you feel nothing, the native crossing is failing out there instead.</p>' +
      '<p><b>The capture test:</b> the wheel "grabs" your finger part-way into a spin so it keeps tracking if you slide off the edge. Set <b>Capture: Off</b> and spin. On press (grab immediately) should feel worst; After 8px buzzes briefly then dies.</p>' +
      '<p><b>Grid (target-lock check):</b> a grid of real switches. iOS locks a touch to the ONE switch you land on, so a spin only ever toggles that one - watch <b>Distinct switches fired</b>: if it stays at 1 across a whole spin, target-lock is confirmed and a grid/ring can never work. Drag back and forth over one spot: if it ticks each way, the native tracking is alive.</p>' +
      '<p><b>Sweep (the working path - tune it):</b> ONE tracked switch, moved smoothly under your finger so its midline genuinely sweeps past you each detent - no faked flip, no rate cap. It buzzes ~85% of notches; the goal is ~100%. <b>Dither</b> is how far the switch swings each notch - bump it up if notches are being missed. <b>Detent</b> is how many notches per turn - Fine is click-wheel-dense (96/rev), Coarse trades density for reliability. Find the combo that buzzes every notch, and those settings go into the real wheel.</p>' +
    '</div>' +
    '<div class="whcal-controls">' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Engine</span>' +
        '<div class="whcal-seg" data-seg="engine">' +
          '<button type="button" data-engine="ghost" aria-pressed="true">Ghost</button>' +
          '<button type="button" data-engine="grid" aria-pressed="false">Grid</button>' +
          '<button type="button" data-engine="sweep" aria-pressed="false">Sweep</button>' +
        '</div></div>' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Grid</span>' +
        '<div class="whcal-seg" data-seg="density">' +
          '<button type="button" data-density="12" aria-pressed="true">12 (coarse)</button>' +
          '<button type="button" data-density="18" aria-pressed="false">18</button>' +
          '<button type="button" data-density="24" aria-pressed="false">24 (fine)</button>' +
        '</div></div>' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Dither</span>' +
        '<div class="whcal-seg" data-seg="dither">' +
          '<button type="button" data-dither="14" aria-pressed="false">14</button>' +
          '<button type="button" data-dither="18" aria-pressed="true">18</button>' +
          '<button type="button" data-dither="24" aria-pressed="false">24</button>' +
        '</div></div>' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Detent</span>' +
        '<div class="whcal-seg" data-seg="detent">' +
          '<button type="button" data-detent="3.75" aria-pressed="true">Fine 96</button>' +
          '<button type="button" data-detent="5.5" aria-pressed="false">Med</button>' +
          '<button type="button" data-detent="8" aria-pressed="false">Coarse</button>' +
        '</div></div>' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Meter by</span>' +
        '<div class="whcal-seg" data-seg="mode">' +
          '<button type="button" data-mode="angle" aria-pressed="true">Angle 3.75&deg;</button>' +
          '<button type="button" data-mode="arc" aria-pressed="false">Arc-length</button>' +
        '</div></div>' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Step</span>' +
        '<input type="range" class="whcal-step" min="1.5" max="8" step="0.25" value="3.75" aria-label="Tick step size" />' +
        '<span class="whcal-step-val">3.75&deg;</span></div>' +
      '<div class="whcal-ctl"><span class="whcal-ctl-label">Capture</span>' +
        '<div class="whcal-seg" data-seg="cap">' +
          '<button type="button" data-cap="8px" aria-pressed="true">After 8px</button>' +
          '<button type="button" data-cap="press" aria-pressed="false">On press</button>' +
          '<button type="button" data-cap="off" aria-pressed="false">Off</button>' +
        '</div>' +
        '<div class="whcal-seg" data-seg="ghost">' +
          '<button type="button" data-ghost="on" aria-pressed="true">Buzz on</button>' +
          '<button type="button" data-ghost="off" aria-pressed="false">Off</button>' +
        '</div></div>' +
    '</div>' +
    '<div class="whcal-stage">' +
      '<div class="whcal-bandtag">touch the ring &amp; spin</div>' +
      '<div class="whcal-wheel">' +
        '<div class="whcal-ring whcal-ring-outer"></div>' +
        '<div class="whcal-ring whcal-ring-mid"></div>' +
        '<div class="whcal-ring whcal-ring-inner"></div>' +
        '<div class="whcal-dead">Select</div>' +
        '<div class="whcal-grid" hidden></div>' +
        '<div class="whcal-flash"></div>' +
        '<div class="whcal-finger"></div>' +
      '</div>' +
    '</div>' +
    '<div class="whcal-hud">' +
      '<div class="whcal-tile whcal-hero"><span class="whcal-k">Ticks / 100px travel &mdash; current band</span><span class="whcal-v whcal-density">&mdash;</span></div>' +
      '<div class="whcal-tile"><span class="whcal-k">Finger radius</span><span class="whcal-v whcal-rad">&mdash;</span></div>' +
      '<div class="whcal-tile"><span class="whcal-k">Ticks this spin</span><span class="whcal-v whcal-ticks">0</span></div>' +
      '<div class="whcal-tile"><span class="whcal-k">&Delta;angle / move</span><span class="whcal-v whcal-dang">&mdash;</span></div>' +
      '<div class="whcal-tile"><span class="whcal-k">Off-wheel moves</span><span class="whcal-v whcal-off">0</span></div>' +
      '<div class="whcal-tile"><span class="whcal-k">Genuine switch toggles</span><span class="whcal-v whcal-gtoggles">0</span></div>' +
      '<div class="whcal-tile"><span class="whcal-k">Distinct switches fired</span><span class="whcal-v whcal-distinct">0</span></div>' +
    '</div>' +
    '<div class="whcal-bands">' +
      '<div class="whcal-bands-cap"><span>Tick density by radius band (ticks / 100px)</span><span class="whcal-capstate">capture: after 8px</span></div>' +
      '<div class="whcal-bar whcal-bar-inner"><span class="whcal-bar-name">Inner</span><span class="whcal-track"><span class="whcal-fill"></span></span><span class="whcal-num">&mdash;</span></div>' +
      '<div class="whcal-bar whcal-bar-mid"><span class="whcal-bar-name">Middle</span><span class="whcal-track"><span class="whcal-fill"></span></span><span class="whcal-num">&mdash;</span></div>' +
      '<div class="whcal-bar whcal-bar-outer"><span class="whcal-bar-name">Outer</span><span class="whcal-track"><span class="whcal-fill"></span></span><span class="whcal-num">&mdash;</span></div>' +
    '</div>' +
    '<div class="whcal-note" hidden>No native switch on this device - visuals only. The haptic needs an iOS device that supports the switch control.</div>';
}

function openWheelCal(signal) {
  if (wheelCalOverlay) return;
  const overlay = document.createElement('div');
  overlay.className = 'whcal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Click wheel test');
  overlay.innerHTML = wheelCalTemplate();
  document.body.appendChild(overlay);
  wheelCalOverlay = overlay;
  wheelCalLockBody();

  const $ = (sel) => overlay.querySelector(sel);
  const wheel = $('.whcal-wheel');
  const flash = $('.whcal-flash');
  const finger = $('.whcal-finger');
  const reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // the native switch ("ghost") - the same element the real wheel uses
  // Built unconditionally (harmless without native support; keeps the Ghost/Sweep
  // wiring bindable). The visuals-only note still shows when the switch is inert.
  const ghost = document.createElement('input');
  ghost.type = 'checkbox';
  ghost.setAttribute('switch', '');
  ghost.className = 'mms-haptic-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.tabIndex = -1;
  wheel.appendChild(ghost);
  if (!wheelCalHapticCapable()) { const note = $('.whcal-note'); if (note) note.hidden = false; }
  function ghostRest() {
    if (!ghost) return;
    let h = 0; try { h = wheel.getBoundingClientRect().height; } catch (_) { /* fall back */ }
    ghost.style.transform = 'scale(' + (h > 0 ? h / 32 : 7.5) + ')'; // == skin-surface.js ghostRestTransform
  }
  ghostRest();

  // Grid: a grid of REAL <input switch> elements the finger drags across. WebKit
  // source (2026-09-06 research) shows iOS TARGET-LOCKS a touch to the one element
  // it lands on, so a spin only ever toggles ONE switch (~2 ticks/rev) - the grid
  // exists to CONFIRM that (distinctFired stays 1). Flips are poll-counted in paint.
  let genuineToggles = 0; // LIVE count of genuine <input switch> flips (grid + sweep engines; poll-driven in paint)
  const distinctFired = new Set(); // grid mode: distinct switches that fired - confirms iOS touch TARGET-LOCK (expect 1 per spin)
  let ghostLast = false; // sweep mode: the ghost switch's last .checked, for live flip counting
  const grid = $('.whcal-grid');
  const gridSwitches = [];
  let gridLast = []; // last-seen .checked per switch, for LIVE flip counting (device: 'change' only fires on release)
  function buildGrid(n) {
    if (!grid) return;
    grid.textContent = ''; gridSwitches.length = 0;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < n * n; i++) {
      const sw = document.createElement('input');
      sw.type = 'checkbox'; sw.setAttribute('switch', ''); sw.className = 'whcal-grid-sw';
      sw.setAttribute('aria-hidden', 'true'); sw.tabIndex = -1;
      frag.appendChild(sw); gridSwitches.push(sw);
    }
    grid.appendChild(frag);
    grid.style.gridTemplateColumns = 'repeat(' + n + ', 1fr)';
    grid.style.gridTemplateRows = 'repeat(' + n + ', 1fr)';
    gridLast = gridSwitches.map((s) => s.checked);
    genuineToggles = 0;
  }
  buildGrid(12); // built unconditionally (harmless without native support; keeps the live counter bindable)
  function syncGridBaseline() { for (let i = 0; i < gridSwitches.length; i++) gridLast[i] = gridSwitches[i].checked; }

  // ---- config + accumulators ----
  // v1.303: the 5 wheel-DRIVING fields SEED from the saved config (this menu is now the source
  // of truth), so the tool OPENS on the combo the real wheel is running. mode/stepAngle/stepArc
  // are diagnostic-only (they tune the METER, never the wheel) and keep their neutral defaults.
  // Read window.FileTubeWheelConfig FRESH at open (not the module-load capture) so a config saved
  // this session, or injected in a test, is honoured.
  const wheelCfgApi = () => (typeof window !== 'undefined' && window.FileTubeWheelConfig) || null;
  const savedWheel = wheelCfgApi() ? wheelCfgApi().read()
    : { engine: 'ghost', dither: WHEEL_CAL.BIAS_PX, detent: WHEEL_CAL.HAPTIC_STEP_DEG, capture: '8px', buzz: true };
  const cfg = { mode: 'angle', stepAngle: WHEEL_CAL.HAPTIC_STEP_DEG, stepArc: WHEEL_CAL.DEFAULT_STEP_ARC_PX,
    capMode: savedWheel.capture, ghostOn: savedWheel.buzz, engine: savedWheel.engine,
    sweepDither: savedWheel.dither, sweepStep: savedWheel.detent }; // Sweep tuning: dither swing (px) + degrees per detent
  // v1.303: persist the current wheel-driving fields to the shared config so the REAL wheel adopts
  // them (called after each engine/dither/detent/cap/ghost selection). meter-by/step never persist.
  function persistWheelCfg() {
    const wc = wheelCfgApi(); if (!wc) return;
    wc.write({ engine: cfg.engine, dither: cfg.sweepDither, detent: cfg.sweepStep, capture: cfg.capMode, buzz: cfg.ghostOn });
  }
  const bands = { inner: { ticks: 0, travel: 0 }, mid: { ticks: 0, travel: 0 }, outer: { ticks: 0, travel: 0 } };
  let offWheel = 0;
  let flashLevel = 0;
  const live = { rad: 0, band: 'inner', dAng: 0, active: false, ticks: 0 };
  let st = null;

  function placeGhost(x, y, g, flip) {
    if (!ghost || !cfg.ghostOn) return;
    if (flip) st.bias = -st.bias;
    const tx = (x - g.cx) + st.bias * WHEEL_CAL.BIAS_PX; // == skin-surface.js hapticPlaceGhost
    const ty = (y - g.cy);
    ghost.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
  }
  // Sweep engine (the source-grounded lever): move the SAME single tracked ghost
  // switch under the finger with a CONTINUOUS sinusoidal dither tied to wheel
  // angle - NO discrete bias flip. The finger's local-x genuinely crosses the
  // track midline once per HAPTIC_STEP_DEG as the switch sweeps, so WebKit's
  // PointerTracking fires a real tick (no scripted midline jump, no programmatic
  // .checked). This is the one in-web path left after the target-lock + no-rate-cap
  // findings; whether iOS tolerates transform updates mid-track is what it tests.
  function placeSweep(x, y, g) {
    if (!ghost) return;
    // v1.303: route through the SHARED sweepOffset (wheel-config.js) - the SAME feel math the
    // real wheel (skin-surface.js hapticPlaceSweep) uses - so the tool and the wheel cannot
    // drift on the sweep curve. Falls back to the inline sine only if the module failed to load.
    const wc = wheelCfgApi();
    const dither = wc ? wc.sweepOffset(st.sweepAngle, cfg.sweepDither, cfg.sweepStep)
      : (cfg.sweepDither * Math.sin((st.sweepAngle / cfg.sweepStep) * Math.PI));
    ghost.style.transform = 'translate(' + ((x - g.cx) + dither) + 'px,' + (y - g.cy) + 'px)';
  }

  wheel.addEventListener('pointerdown', (e) => {
    if (st) return; // one gesture at a time (mirrors skin-surface.js `if (wheelSpin) return`) - a second finger must not corrupt the tick counts
    if (cfg.engine === 'grid') return; // grid mode: the real switches own the touch; run no ghost gesture (a setPointerCapture would steal it)
    let r; try { r = wheel.getBoundingClientRect(); } catch (_) { return; }
    const g = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, R: r.width / 2 };
    const dist = Math.hypot(e.clientX - g.cx, e.clientY - g.cy);
    const bandtag = $('.whcal-bandtag');
    if (dist < g.R * WHEEL_CAL.DEAD_FRAC) { if (bandtag) bandtag.textContent = 'centre = Select (dead-zone)'; return; }
    st = { id: e.pointerId, g, bias: 1, lastAngle: Math.atan2(e.clientY - g.cy, e.clientX - g.cx) * 180 / Math.PI,
      lastX: e.clientX, lastY: e.clientY, x0: e.clientX, y0: e.clientY, accum: 0, hapLast: 0, ticks: 0, sweepAngle: 0, captured: false, moved: false };
    live.active = true; live.ticks = 0;
    if (ghost) { if (cfg.engine === 'sweep') placeSweep(e.clientX, e.clientY, g); else if (cfg.ghostOn) placeGhost(e.clientX, e.clientY, g, false); }
    // capMode: 'press' grabs now, '8px' grabs after 8px of travel (below), 'off'
    // never grabs - the pointer grab (setPointerCapture) is the suspected buzz
    // killer, so 'off' is the confirmation lever.
    if (cfg.capMode === 'press') { try { wheel.setPointerCapture(e.pointerId); st.captured = true; } catch (_) { /* best effort */ } }
    if (finger) finger.style.opacity = '1';
  }, { signal });

  wheel.addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.id) return;
    const g = st.g;
    const dx = e.clientX - g.cx, dy = e.clientY - g.cy;
    const dist = Math.hypot(dx, dy);
    const rFrac = dist / g.R;
    const band = wheelCalBandOf(rFrac);
    const ang = Math.atan2(dy, dx) * 180 / Math.PI;
    const dAng = wheelCalShortAngle(ang - st.lastAngle); st.lastAngle = ang;
    const travel = Math.hypot(e.clientX - st.lastX, e.clientY - st.lastY);
    st.lastX = e.clientX; st.lastY = e.clientY;
    const arc = dist * Math.abs(dAng) * Math.PI / 180; // tangential arc length this move

    if (!st.moved && Math.hypot(e.clientX - st.x0, e.clientY - st.y0) > 8) {
      st.moved = true;
      if (cfg.capMode === '8px') { try { wheel.setPointerCapture(st.id); st.captured = true; } catch (_) { /* best effort */ } }
    }
    if (rFrac > 1.02) offWheel++;

    const step = wheelCalStepFor(cfg.mode, cfg.stepAngle, cfg.stepArc);
    st.accum += wheelCalMeterQuantum(cfg.mode, Math.abs(dAng), arc);
    let flip = false, fired = 0;
    while (st.accum >= step) {
      st.accum -= step;
      const t = (window.performance && performance.now) ? performance.now() : Date.now();
      if (t - st.hapLast >= WHEEL_CAL.HAPTIC_MIN_MS) { flip = true; st.hapLast = t; fired++; } // throttle: drop, never queue
    }
    if (fired) { st.ticks += fired; bands[band].ticks += fired; if (cfg.engine !== 'sweep') flashLevel = 1; }
    bands[band].travel += travel;
    if (cfg.engine === 'sweep') { st.sweepAngle += dAng; if (ghost) placeSweep(e.clientX, e.clientY, g); } // continuous sweep, no bias flip; genuine flips counted in paint
    else if (cfg.ghostOn && ghost) placeGhost(e.clientX, e.clientY, g, flip);

    if (finger) {
      finger.style.transform = 'translate(' + (e.clientX - g.cx + g.R) + 'px,' + (e.clientY - g.cy + g.R) + 'px)';
      finger.style.borderColor = 'var(--whcal-' + band + ')';
    }
    live.rad = dist; live.band = band; live.dAng = dAng; live.ticks = st.ticks;
  }, { signal });

  function endGesture(e) {
    if (!st) return;
    if (e && e.pointerId !== st.id) return; // only the OWNING pointer ends its gesture (a stray second finger's up must not)
    if (st.captured) { try { wheel.releasePointerCapture(st.id); } catch (_) { /* not captured */ } }
    st = null; live.active = false;
    if (finger) finger.style.opacity = '0';
    if (ghost) ghostRest();
    const bandtag = $('.whcal-bandtag'); if (bandtag) bandtag.textContent = 'spin again - or switch mode';
  }
  wheel.addEventListener('pointerup', endGesture, { signal });
  wheel.addEventListener('pointercancel', endGesture, { signal });

  // ---- controls ----
  overlay.querySelectorAll('.whcal-seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b || !seg.contains(b)) return;
      seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      const kind = seg.getAttribute('data-seg');
      if (kind === 'mode') {
        cfg.mode = b.getAttribute('data-mode');
        const range = $('.whcal-step'), val = $('.whcal-step-val');
        if (cfg.mode === 'arc') { range.min = '3'; range.max = '20'; range.step = '0.5'; range.value = String(cfg.stepArc); val.textContent = cfg.stepArc.toFixed(1) + ' px'; }
        else { range.min = '1.5'; range.max = '8'; range.step = '0.25'; range.value = String(cfg.stepAngle); val.textContent = cfg.stepAngle.toFixed(2) + '°'; }
      } else if (kind === 'cap') {
        cfg.capMode = b.getAttribute('data-cap');
        const cs = $('.whcal-capstate'); if (cs) cs.textContent = 'capture: ' + (cfg.capMode === 'press' ? 'on press' : (cfg.capMode === 'off' ? 'off (never grabs)' : 'after 8px'));
      } else if (kind === 'ghost') {
        cfg.ghostOn = (b.getAttribute('data-ghost') === 'on');
        if (!cfg.ghostOn && ghost) ghostRest();
      } else if (kind === 'engine') {
        cfg.engine = b.getAttribute('data-engine');
        const isGrid = cfg.engine === 'grid';
        if (grid) grid.hidden = !isGrid;
        // grid mode: ghost must NOT intercept (real switches own the touch). ghost/
        // sweep modes: the ghost IS the tracked switch, so it must receive touches.
        if (ghost) ghost.style.pointerEvents = isGrid ? 'none' : '';
        genuineToggles = 0; distinctFired.clear();                 // fresh count on every engine switch
        if (isGrid) syncGridBaseline();                            // avoid a false-flip burst on grid entry
        if (ghost) { ghostLast = ghost.checked; if (!isGrid) ghostRest(); } // sync sweep baseline; re-arm the ghost cover for ghost/sweep
      } else if (kind === 'density') {
        buildGrid(parseInt(b.getAttribute('data-density'), 10) || 12); // rebuild finer/coarser; resets the count
      } else if (kind === 'dither') {
        cfg.sweepDither = parseFloat(b.getAttribute('data-dither')) || WHEEL_CAL.BIAS_PX; // Sweep swing amplitude (px)
      } else if (kind === 'detent') {
        cfg.sweepStep = parseFloat(b.getAttribute('data-detent')) || WHEEL_CAL.HAPTIC_STEP_DEG; // Sweep degrees per detent
      }
      // v1.303: a wheel-DRIVING selection persists to the shared config (the real wheel adopts
      // it on its next spin). 'mode' (meter-by) and 'density' (the grid meter) are diagnostic-only.
      if (kind === 'engine' || kind === 'cap' || kind === 'ghost' || kind === 'dither' || kind === 'detent') persistWheelCfg();
    }, { signal });
  });
  // v1.303: open the tool on the SAVED combo (the config is the source of truth), not the
  // template's hardcoded aria-pressed defaults. Reflect cfg into the 5 wheel segs + the engine's
  // display side-effects (mirrors the click handler's branches for the initial state).
  (function syncWheelUIToConfig() {
    const setPressed = (segName, attr, val) => {
      const seg = overlay.querySelector('.whcal-seg[data-seg="' + segName + '"]'); if (!seg) return;
      seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x.getAttribute(attr) === String(val))));
    };
    setPressed('engine', 'data-engine', cfg.engine);
    setPressed('cap', 'data-cap', cfg.capMode);
    setPressed('dither', 'data-dither', cfg.sweepDither);
    setPressed('detent', 'data-detent', cfg.sweepStep);
    setPressed('ghost', 'data-ghost', cfg.ghostOn ? 'on' : 'off');
    const isGrid = cfg.engine === 'grid';
    if (grid) grid.hidden = !isGrid;
    if (ghost) ghost.style.pointerEvents = isGrid ? 'none' : '';
    if (isGrid) syncGridBaseline();
    if (!cfg.ghostOn && ghost) ghostRest();
    const cs = $('.whcal-capstate'); if (cs) cs.textContent = 'capture: ' + (cfg.capMode === 'press' ? 'on press' : (cfg.capMode === 'off' ? 'off (never grabs)' : 'after 8px'));
  })();
  const range = $('.whcal-step');
  range.addEventListener('input', () => {
    const val = $('.whcal-step-val');
    if (cfg.mode === 'arc') { cfg.stepArc = parseFloat(range.value); val.textContent = cfg.stepArc.toFixed(1) + ' px'; }
    else { cfg.stepAngle = parseFloat(range.value); val.textContent = cfg.stepAngle.toFixed(2) + '°'; }
  }, { signal });
  $('.whcal-close-btn').addEventListener('click', closeWheelCal, { signal });
  $('.whcal-guide-btn').addEventListener('click', () => { const gd = $('.whcal-guide'); if (gd) gd.hidden = !gd.hidden; }, { signal });

  // ---- paint loop (self-terminates when the overlay is gone) ----
  const density = $('.whcal-density'), radEl = $('.whcal-rad'), ticksEl = $('.whcal-ticks'), dangEl = $('.whcal-dang'), offEl = $('.whcal-off'), gtogglesEl = $('.whcal-gtoggles'), distinctEl = $('.whcal-distinct');
  const fills = { inner: overlay.querySelector('.whcal-bar-inner .whcal-fill'), mid: overlay.querySelector('.whcal-bar-mid .whcal-fill'), outer: overlay.querySelector('.whcal-bar-outer .whcal-fill') };
  const nums = { inner: overlay.querySelector('.whcal-bar-inner .whcal-num'), mid: overlay.querySelector('.whcal-bar-mid .whcal-num'), outer: overlay.querySelector('.whcal-bar-outer .whcal-num') };
  function paint() {
    if (!wheelCalOverlay) { wheelCalRaf = 0; return; }
    // LIVE genuine-toggle count in grid mode: poll each real switch's .checked.
    // On device the 'change' event only fires on release, but the buzz fires per
    // crossing DURING the drag, so we must count the flips live to match.
    if (cfg.engine === 'grid') {
      for (let i = 0; i < gridSwitches.length; i++) {
        const c = gridSwitches[i].checked;
        if (c !== gridLast[i]) { gridLast[i] = c; genuineToggles++; distinctFired.add(gridSwitches[i]); flashLevel = 1; }
      }
    } else if (cfg.engine === 'sweep' && ghost) {
      if (ghost.checked !== ghostLast) { ghostLast = ghost.checked; genuineToggles++; flashLevel = 1; } // the swept ghost's genuine crossings
    }
    flashLevel = flashLevel < 0.02 ? 0 : flashLevel * 0.82;
    if (flash) { flash.style.opacity = String(flashLevel); if (!reduce) flash.style.transform = 'scale(' + (1 + flashLevel * 0.04) + ')'; }
    if (live.active) {
      radEl.textContent = live.rad.toFixed(0) + ' px · ' + live.band;
      ticksEl.textContent = String(live.ticks);
      dangEl.textContent = (live.dAng >= 0 ? '+' : '') + live.dAng.toFixed(2) + '°';
      const d = wheelCalDensity(bands[live.band].ticks, bands[live.band].travel);
      density.textContent = (d == null ? '—' : d.toFixed(1));
      density.style.color = 'var(--whcal-' + live.band + ')';
    }
    offEl.textContent = String(offWheel);
    if (gtogglesEl) gtogglesEl.textContent = String(genuineToggles);
    if (distinctEl) distinctEl.textContent = String(distinctFired.size);
    const ds = { inner: wheelCalDensity(bands.inner.ticks, bands.inner.travel), mid: wheelCalDensity(bands.mid.ticks, bands.mid.travel), outer: wheelCalDensity(bands.outer.ticks, bands.outer.travel) };
    let max = 0; ['inner', 'mid', 'outer'].forEach((k) => { if (ds[k] != null && ds[k] > max) max = ds[k]; });
    ['inner', 'mid', 'outer'].forEach((k) => {
      const d = ds[k];
      if (fills[k]) fills[k].style.width = (d != null && max > 0) ? ((d / max * 100).toFixed(1) + '%') : '0%';
      if (nums[k]) nums[k].textContent = (d == null) ? '—' : (d.toFixed(1) + ' · ' + bands[k].ticks + 't');
    });
    wheelCalRaf = requestAnimationFrame(paint);
  }
  wheelCalRaf = requestAnimationFrame(paint);
}

function wireWheelCalControl(signal) {
  const btn = document.getElementById('wheel-cal-open');
  if (!btn) return;
  btn.addEventListener('click', () => openWheelCal(signal), { signal });
}

// v1.391.0 (R2): the downloader-only blocks of this page (the Downloads box, the Notifications page, the Imported videos
// note) carry `data-media-fetch`. A host that did not announce `mediaFetch` (the App Store build) removes them before the menu
// is built; nothing else reveals them back, because they are gone. A plain browser keeps every one.
function applyMediaFetchGate(scope) {
  if (typeof mediaFetchAllowed !== 'function' || mediaFetchAllowed()) return;
  const host = scope && typeof scope.querySelectorAll === 'function' ? scope : document;
  host.querySelectorAll('[data-media-fetch]').forEach((el) => el.remove());
}

function init(root) {
  controller = new AbortController();
  configuredFolders = [];
  folderSettings = {};
  syntheticFolders = [];
  // v1.339 r1 (W): a SPA re-visit must not inherit the previous visit's base -
  // with it, a failed GET on this visit left the reset (empty) form savable
  // under a still-current version, and the server accepted the wipe.
  configBaseVersion = null;
  loadedDefaultView = null;

  // v1.152: the master-detail menu (was per-section <details> collapse). Turns
  // the .md-root sections into a grouped menu + detail pane; scoped to the view
  // root (QA S1) with a document fallback. Admin sections (Users/Backup/
  // Downloads) are revealed asynchronously below via box.hidden=false; the
  // component's MutationObserver adds their rows then (and never before - a
  // restricted user never sees them).
  applyMediaFetchGate(root || document); // v1.391.0 (R2): before the menu is built, so a dropped section never gets a row
  wireMasterDetail('setup', root || document, controller.signal);
  wireStaticControls(controller.signal);
  wireBookFolderControls(controller.signal); // v1.38.0 Part A
  wireMusicFolderControls(controller.signal); // v1.44 music
  wireTvFolderControls(controller.signal); // v1.195 TV Shows
  renderThemePicker();
  renderIconPicker();
  renderMusicSkinPicker(); // v1.230: the mobile Music-player skin (per-device)
  renderStickerPicker();   // v1.238: the player-sticker icon picker (logo / emoji / custom upload)
  wireHideStarsControl(controller.signal); // v1.63.1: the fake-stars toggle
  wireCommentsModeControl(controller.signal); // v1.394.0: which comments the watch page shows
  wireCritterModeControls(controller.signal); // v1.166: Sneaky critter mode
  wireVoiceCheck(controller.signal); // v1.181: the Critters page's sound check (a diagnostic)
  wireBgTimingLog(controller.signal); // lock-to-audio phase 1: the Experimental background-audio timing log
  wireWheelCalControl(controller.signal); // Click wheel test (Experimental)
  loadResumeThresholdControl();
  loadResumeModeControls(window);
  loadDebugLifecycleControl();
  loadDebugLifecycleOverlayControl(window); // v1.362.2 (D6)
  loadNoTapGlyphControl(window); // v1.362.3 (E3)
  loadDebugRotateControl(window); // v1.355
  loadPocketKbSearchControl(window); // v1.355: Mobile player > Keyboard search
  loadPocketUprightControl(window); // the Pocket portrait lock: Mobile player > Keep Pocket upright
  // v1.246: open-audio-in-music toggle retired (audio always opens in the skin).
  loadHomeRowControl('home-continue-watching-check', 'ft-home-continue-watching');
  loadHomeRowControl('tv-continue-watching-check', 'ft-tv-continue-watching'); // v1.198.2: reflect-on-load (the v1.193 lesson)
  loadHomeRowControl('home-continue-listening-check', 'ft-home-continue-listening');
  loadHomeRowControl('home-continue-reading-check', 'ft-home-continue-reading');
  renderBottomBarEditor(controller.signal); // v1.44 T12 bottom-bar editor
  wireFeedSettingsPage(document, controller.signal); // v1.382.0: Settings > Feed
  renderLibraryGlyphEditor(controller.signal); // v1.77 Library-icon pickers (Appearance box)
  renderTrashSection(controller.signal); // v1.65 trash list + actions
  renderFeedHiddenSection(controller.signal); // v1.97.1 Hidden (feed-hide restore) list
  renderTranscriptAiPromptsEditor(controller.signal); // v1.201 "Share with AI" prompts
  wirePagesSection(controller.signal); // v1.395.0 Pages: the iOS Shortcut + the index rebuild

  loadAutomationSettings();
  loadCacheSize();
  loadScanStatusLine();
  loadEngineSection(controller.signal); // v1.146: the Downloads box (admin + module-on probe)
  // v1.32 (custom logo): wire the Appearance-box upload/reset controls.
  wireLogoControls();
  // v1.43: Account chip + sign out + (admin) user management.
  initAccountSection(controller.signal);
  wireDeviceName(controller.signal); // v1.349: this browser's name
  wireServerAddressRow(window); // v1.384.0: inside the iOS app only

  // v1.117 (Dean bug, slim-gate WARNING): the desktop-sidebar pin BOOT render
  // moved to common.js's shell-level DOMContentLoaded (the single owner, running
  // on every page). This setup-page boot call is retired -- keeping it here would
  // double-fetch/double-paint the pinned section on /setup.html (the exact
  // "each shell owns its own copy of a shared surface" duplication this wave
  // removes). The pinned section still paints on setup via the common.js owner.

  // Start
  loadConfig();
  loadBookConfig(); // v1.38.0 Part A: populate the book-folders list
  loadMusicConfig(); // v1.44: populate the music-folders list
  loadTvConfig(); // v1.195: populate the Shows-folders list
}

function destroy() {
  if (controller) {
    controller.abort();
    controller = null;
  }
  // The wheel-test overlay lives on <body>, outside the view root, and holds a
  // body scroll-lock while open - so a nav-away with it open must tear it down
  // explicitly (aborting the controller frees its listeners but not the DOM or
  // the lock). closeWheelCal() is idempotent when nothing is open.
  closeWheelCal();
  // C4 remediation: belt-and-suspenders clear of the post-scan redirect
  // timer on top of its own in-callback `signal.aborted` guard above.
  if (scanRedirectTimer) {
    clearTimeout(scanRedirectTimer);
    scanRedirectTimer = null;
  }
  // v1.146: the engine busy-poll timer (listeners rode the controller; the
  // timer needs the explicit clear, same as scanRedirectTimer above).
  if (enginePollTimer) {
    clearTimeout(enginePollTimer);
    enginePollTimer = null;
  }
}

if (typeof window !== 'undefined' && window.FileTube && typeof window.FileTube.registerView === 'function') {
  window.FileTube.registerView('setup', { init, destroy });
}

// Guarded so requiring this file in Node (for unit tests) never touches
// `window`/`document` -- mirrors player.js's own module.exports guard.
// ---- v1.395.0 Pages: Settings > Pages (the iOS Shortcut) + Scan & cache > Rebuild Pages ----
// The Shortcut token is a `shortcut` device (POST /api/devices with the account password, the
// pairing rule: a session cookie alone never mints a credential); it is shown ONCE here with a
// Copy button, then only listed (Account > Devices) and revocable. It can only save to Pages
// (lib/auth/device-scope.js SHORTCUT_SCOPE). Text only (textContent), never innerHTML.
function wirePagesSection(signal, win) {
  const w = win || window;
  const doc = w.document;
  const status = doc.getElementById('pages-shortcut-status');
  const tokenBox = doc.getElementById('pages-shortcut-token');
  for (const code of doc.querySelectorAll('[data-pages-endpoint]')) code.textContent = w.location.origin + '/api/pages';
  // One save-only token per button: the Shortcut and the browser extension each get their own
  // (named, so Account > Devices tells them apart; same `shortcut` kind, same single route).
  const makers = [['pages-shortcut-btn', 'iOS Shortcut', 'Make Shortcut token', 'Copy this token into the Shortcut now. It is shown only once.'],
    ['pages-extension-btn', 'Browser extension', 'Make extension token', 'Paste this token into the extension\'s options now (Pages token). It is shown only once.']];
  for (const [id, name, title, hint] of makers) {
    const btn = doc.getElementById(id);
    if (!btn) continue;
    btn.addEventListener('click', async () => {
      const u = settingsUi();
      if (!u) return;
      const password = await u.prompt({ title, label: 'Your FileTube password', type: 'password', confirmLabel: 'Continue', signal });
      if (password === null || password === '') return;
      if (status) status.textContent = 'Making a token...';
      try {
        const r = await fetch('/api/devices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, platform: 'shortcut', password }) });
        const body = await r.json().catch(() => ({}));
        if (!r.ok || typeof body.token !== 'string') { if (status) status.textContent = body.error || 'Could not make a token.'; return; }
        if (status) status.textContent = hint;
        if (tokenBox) {
          tokenBox.textContent = '';
          const field = doc.createElement('input');
          field.className = 'ui-field__input pages-shortcut-token-field';
          field.type = 'text';
          field.readOnly = true;
          field.value = body.token;
          field.setAttribute('aria-label', 'Shortcut token');
          tokenBox.appendChild(field);
          const copy = u.button({ variant: 'primary', size: 'md', label: 'Copy token', icon: 'content_copy' });
          copy.addEventListener('click', () => {
            const done = (ok) => settingsNotice(ok ? 'Token copied.' : 'Select the token and copy it.', ok ? 'success' : undefined);
            if (typeof copyTextToClipboard === 'function') copyTextToClipboard(body.token).then((o) => done(o === 'copied'));
            else { field.select(); done(false); }
          }, { signal });
          tokenBox.appendChild(copy);
          tokenBox.hidden = false;
        }
        if (typeof wireDevicesSection === 'function') wireDevicesSection(signal, w);
      } catch (_) {
        if (status) status.textContent = 'Could not make a token (network error).';
      }
    }, { signal });
  }
  const rebuild = doc.getElementById('pages-rebuild-btn');
  const rebuildStatus = doc.getElementById('pages-rebuild-status');
  if (rebuild) {
    rebuild.addEventListener('click', async () => {
      if (rebuildStatus) rebuildStatus.textContent = 'Rebuilding...';
      try {
        const r = await fetch('/api/pages/rebuild', { method: 'POST' });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) { if (rebuildStatus) rebuildStatus.textContent = body.error || 'Could not rebuild.'; return; }
        if (rebuildStatus) rebuildStatus.textContent = body.refused ? 'Not rebuilt: the Pages folder is missing or empty (check the mount).' : 'Pages index rebuilt: ' + body.indexed + ' item(s).';
      } catch (_) {
        if (rebuildStatus) rebuildStatus.textContent = 'Could not rebuild (network error).';
      }
    }, { signal });
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    wirePagesSection, // v1.395.0 Pages (jsdom-bound: the token shown once, the rebuild)
    // Chapter Snap (2026-09-24) (gate r1 qa S8): the lead-in select's wiring (jsdom-bound).
    wireChapterSnapLeadIn,
    // v1.355: Settings > Troubleshooting > Show rotate debug log (jsdom-bound against the real common.js log).
    loadDebugRotateControl, wireDebugRotateControl,
    // v1.362.2 (D6): the lifecycle log's export (jsdom-bound against the real common.js helper).
    formatLifecycleLogForExport, lifecycleExportFilename, loadDebugLifecycleOverlayControl, wireLifecycleLogControls,
    formatBootErrorLogForExport, bootErrorExportFilename, wireBootErrorLogControls, // v1.364.0 (W1): the boot error log
    loadNoTapGlyphControl, wireNoTapGlyphControl, // v1.362.3 (E3): the no-glyph A/B switch
    init, loadEngineSection, applyMediaFetchGate, // v1.365.0 (W3): its probe also reveals Troubleshooting > Download trace; v1.391.0: the mediaFetch gate on the page
    loadPocketKbSearchControl, wirePocketKbSearchControl, // v1.355: Mobile player > Keyboard search
    wireServerAddressRow, // v1.384.0: the iOS app's Server address row
    loadPocketUprightControl, wirePocketUprightControl, // the Pocket portrait lock: Mobile player > Keep Pocket upright
    loadResumeModeControls, wireResumeModeControls, clampResumeSeconds, // v1.363: the resume mode + Ask me countdown controls
    // Click wheel test — the pure metering core (boundary- and
    // cross-lock-tested in wheel-cal-metering.test.js; the DOM/native-switch
    // shell is device-validated).
    WHEEL_CAL, wheelCalShortAngle, wheelCalBandOf, wheelCalMeterQuantum,
    wheelCalStepFor, wheelCalDensity,
    // the DOM/native-switch shell (jsdom lifecycle-tested: open reveals + locks
    // body, close/destroy clears + unlocks — both axes). `destroy` is exported so
    // the nav-away teardown is bound BEHAVIOURALLY, not by a comment-porous regex.
    openWheelCal, closeWheelCal, wireWheelCalControl, destroy,
    // v1.159: the Users list as a sortable table (jsdom-tested action wiring).
    loadUsersList, buildUserRoleCell,
    // v1.171: the critter pool manager (jsdom-tested: two-tap deletes, uploads, reveal).
    wireCritterManager, wireVoiceCheck,
    // Lock-to-audio phase 1: the background-audio timing log readout (jsdom-tested
    // against records the REAL player.js wrote - player-bg-timing-log.test.js).
    wireBgTimingLog, renderBgTimingLog, bgTimingRowView, formatBgTimingCopyText, readBgTimingLog,
    BG_TIMING_ENABLED_KEY, BG_TIMING_LOG_KEY,
    // v1.157 (P3): the configured-folder-list skeleton (pure string builder).
    buildSetupFolderSkeleton,
    transcodeNamesSuffix, escapeTrashHtml, trashDaysLeftLabel, formatTrashSize,
    // v1.159: the trash-table cell builders (jsdom-tested in trash-table.test.js).
    buildTrashTitleCell, buildTrashActions,
    // v1.158: the trash toolbar's two pure label strings + the render/wiring
    // (jsdom-mounted to bind the DESTRUCTIVE two-tap: one tap never fires).
    formatTrashToolbarLabel, formatTrashEmptyTitle, renderTrashSection,
    // v1.97.1 "Hidden" section row builder (pure; the render/wiring is jsdom-adjacent).
    buildFeedHiddenRowHtml,
    // v1.77: the glyph pickers. The option list is a pure decision; the DRAWN
    // editors are jsdom-tested, because a correct list nothing renders is the
    // decision-vs-use trap this repo keeps falling into.
    buildGlyphOptionsHtml, renderLibraryGlyphEditor, drawLibraryGlyphEditor,
    // v1.75: the bottom-bar editor is jsdom-tested the same way - its ROW
    // ORDER, its label coverage and its >=1-visible floor are all behaviour
    // no constant can stand in for.
    renderBottomBarEditor, BOTTOMBAR_LABELS,
    // v1.382.0: Settings > Feed (jsdom-bound with the real public/js/feed-settings.js)
    wireFeedSettingsPage, FEED_WHERE_NEW_ONLY_HELP, renderFeedTuning, fillFeedStations,
    // v1.146: the Downloads box's pure status->view-model mapper (the DOM
    // writer + wiring are the usual on-device-validated thin shell).
    buildEngineViewModel,
    // v1.76: the wizard's directory list is jsdom-tested through its REAL
    // render + REAL gesture wiring (the arrows it used to be driven by are
    // gone). `init()` normally owns this module state, so a test needs a seat
    // to stand it up -- and a reader, since the whole point of this list's
    // posture is that a reorder lands in the ARRAY and waits for Save.
    renderFolders,
    // v1.76: the sidebar PREVIEW on this page - the other half of the same
    // migration, and the one with the interesting persist chain (immediate
    // POST, hidden/synthetic folders holding their absolute positions).
    renderSidebarFolders,
    // v1.339 S2 (T-C1): the Save's compare-and-set 409 path and the form's
    // base (seeded by loadConfig) are jsdom-tested through the real functions.
    saveFolderConfig, loadConfig,
    __getConfigBaseVersionForTests() { return configBaseVersion; },
    // v1.102 (tranche 4 shimmer): the automation-toggle reveal-once barrier -
    // loadAutomationSettings reveals every /api/settings-fed toggle on the single
    // fetch settle; jsdom-tested for the real reveal (success AND error).
    loadAutomationSettings, revealAutomationToggles,
    __setFolderStateForTests(state) {
      configuredFolders = Array.isArray(state.folders) ? state.folders.slice() : [];
      folderSettings = state.settings || {};
      syntheticFolders = state.synthetic || [];
      controller = state.controller;
      if (Object.prototype.hasOwnProperty.call(state, 'configVersion')) configBaseVersion = state.configVersion;
    },
    __getConfiguredFoldersForTests() { return configuredFolders.slice(); },
    // Sweep S8: every destructive Settings path runs through confirmDestructive, and the
    // password reset through ui.prompt; settings-forms-sweep.test.js drives each REAL wiring
    // with the REAL ui.js (no path reaches its request without the confirm resolving true).
    confirmDestructive, wireStaticControls, wireRestoreControls, initAccountSection,
    // v1.387.0 offline playback (plan D1): the paired phones (Settings > Account and the admin Users panel).
    wireDevicesSection, renderDeviceRows, openDevicesPanel, DEVICES_EMPTY_TEXT,
    renderStickerPicker, renderTranscriptAiPromptsEditor, wireLogoControls, loadBookConfig,
    wireBookFolderControls,
  };
}
