
    /* FOUC guard: set era+mode+icons on <html> before first paint. Mirror of
       resolveTheme()/resolveIconSet() in /js/common.js — keep all three in
       sync (see the matching comment there). */
    (function () {
      var d = document.documentElement;
      try {
        var eras = ['2005', '2009', '2014', '2021'];
        var modes = ['light', 'dark'];
        var e = localStorage.getItem('ft-era');
        var m = localStorage.getItem('ft-mode');
        var legacy = localStorage.getItem('theme');
        var era = eras.indexOf(e) >= 0 ? e : '2021';
        var mode = modes.indexOf(m) >= 0 ? m
          : (e == null && m == null && (legacy === 'dark' || legacy === 'light')) ? legacy
          : 'light';
        d.setAttribute('data-theme', era);
        d.setAttribute('data-mode', mode);

        /* Also resolve the icon set before paint. Inline mirror of
           resolveIconSet() in /js/common.js — keep the two in sync. */
        var iconSets = ['outlined', 'rounded', 'filled'];
        var iconAutoMap = { '2005': 'filled', '2009': 'filled', '2014': 'filled', '2021': 'rounded' };
        var storedIcons = localStorage.getItem('ft-icons');
        if (storedIcons === 'emoji') storedIcons = 'filled'; // the retired emoji set (UI pass D2.6)
        var iconSet = iconSets.indexOf(storedIcons) >= 0 ? storedIcons
          : storedIcons === 'auto' ? iconAutoMap[era]   // `era` already validated above
          : 'outlined';
        d.setAttribute('data-icons', iconSet);

        /* v1.41.17 (Dean): logo FOUC guard. When a prior load recorded a custom
           header logo (localStorage ft-custom-logo=1, written by common.js's
           applyCustomLogoIfSet), stamp html.ft-custom-logo so CSS collapses the
           "FileTube" text wordmark before paint -- it never flashes before the
           image swaps in. common.js clears the flag on a 404/load error. */
        if (localStorage.getItem('ft-custom-logo') === '1') d.classList.add('ft-custom-logo');

        /* v1.63.1 (slim gate W2): stars FOUC guard. A hidden-pref user must
           never see the static star markup flash before common.js runs --
           inline mirror of bootStarRatingsPref(); keep in sync. */
        if (localStorage.getItem('ft-star-ratings') === 'hidden') d.classList.add('ft-hide-stars');
      } catch (_) {
        d.setAttribute('data-theme', '2021');
        d.setAttribute('data-mode', 'light');
        d.setAttribute('data-icons', 'outlined');
      }
    })();
  