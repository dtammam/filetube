
    /* Pre-paint header reserve (v1.339 L2, plan D5): holds the header-right slots BEFORE first
       paint from the per-device flags common.js remembers (CHROME_FLAG_KEYS + the bell's
       ft-notif-bell-enabled), so the search box and the glyph row never re-space when the async
       injectors land - each injector REPLACES its placeholder in place, or drops it when the
       feature is gone. Byte-identical in every header shell (test/unit/app-look-l2.test.js).
       Sweep S1: every placeholder is the real control's box - a plain ui-btn icon button
       (ui.css; common.js chromeButtonEl) with its sprite glyph, or the bell's shimmer disc, in
       the 22px icon slot; the account slot holds the 28px ui-avatar. */
    (function () {
      try {
        var d = document, ls = window.localStorage, hr = d.querySelector('header .header-right');
        if (!hr || hr.children.length) return;
        var NS = 'http://www.w3.org/2000/svg';
        var el = function (tag, cls, kind) {
          var e = d.createElement(tag);
          e.className = cls;
          if (kind) e.setAttribute('data-ft-reserve', kind);
          e.setAttribute('aria-hidden', 'true');
          if (tag === 'button') { e.type = 'button'; e.tabIndex = -1; }
          return e;
        };
        /* a ui-btn icon button's box, its icon slot holding `inner` */
        var ibtn = function (tag, cls, kind, inner) {
          var b = el(tag, 'ui-btn ui-btn--plain ui-btn--md ui-btn--icon ' + cls, kind);
          var s = d.createElement('span');
          s.className = 'ui-btn__icon';
          s.appendChild(inner);
          b.appendChild(s);
          return b;
        };
        /* a glyph from the icon sprite (UI pass step 2): <svg class="ui-icon"><use href="#i-NAME"/></svg> */
        var svg = function (name) {
          var g = d.createElementNS(NS, 'svg'), u = d.createElementNS(NS, 'use');
          g.setAttribute('class', 'ui-icon ui-icon--md');
          g.setAttribute('aria-hidden', 'true');
          g.setAttribute('focusable', 'false');
          u.setAttribute('href', '#i-' + name);
          g.appendChild(u);
          return g;
        };
        var b;
        if (ls.getItem('ft-queue-shown') === '1') hr.appendChild(ibtn('button', 'queue-btn', 'queue', svg('playlist_play')));
        if (ls.getItem('ft-notif-bell-enabled') === '1') {
          b = ibtn('span', 'notif-bell-btn', null, el('span', 'notif-bell-skel skeleton-shimmer'));
          b.id = 'notif-bell-placeholder';
          hr.appendChild(b);
        }
        if (d.getElementById('search-input')) hr.appendChild(ibtn('button', 'search-toggle-btn', 'search', svg('search')));
        if (ls.getItem('ft-ytdlp-module') === '1') hr.appendChild(ibtn('button', 'oneoff-download-btn', 'download', svg('download')));
        /* the account slot: an .account-menu wrapper like the real root, so it takes the row's
           slot even on mobile, where the trigger inside is display:none */
        b = el('span', 'account-menu');
        b.id = 'account-menu-placeholder';
        var t = el('span', 'ui-btn ui-btn--plain ui-btn--md ui-btn--icon account-menu-trigger');
        t.appendChild(el('span', 'ui-avatar ui-avatar--sm account-avatar skeleton-shimmer'));
        b.appendChild(t);
        hr.appendChild(b);
      } catch (_) { /* storage blocked: no reserve (the pre-L2 behaviour) */ }
    })();
  