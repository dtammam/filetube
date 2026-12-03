
          /* v1.339 (L1, M1): PRE-PAINT reserve for "Jump back in". This runs during parse, before
             the tabs below exist, so a cold load paints the strip's exact-shape skeleton (the
             static markup above - music.js buildJumpBackSkeletonHtml(6), byte-locked by
             music-jumpback-reserve.test.js) instead of shoving the tabs down 181px when
             music.js fills it. Key = MUSIC_JUMPBACK_COUNT_KEY. An SPA swap never runs this
             (inserted scripts are inert); music.js reserves synchronously at init there. */
          (function () {
            try {
              if (parseInt(localStorage.getItem('ft-music-jumpback-count'), 10) > 0) document.getElementById('music-jumpback').hidden = false;
            } catch (_) { /* storage blocked: stays hidden (a one-time shift at most) */ }
          })();
        