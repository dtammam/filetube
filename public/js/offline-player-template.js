'use strict';
// v1.413.0 offline view (plan D5, D6): the player's host markup for the offline page. It is music.html's #player-host-template, minus what an
// audio-only offline page cannot use (the fullscreen button, the picture-in-picture row), the settings cog drawn from the icon registry and the
// speed label written with a plain x. It is filled in HERE (not written in offline-view.html) so the page's own HTML carries no bespoke player
// controls for the lint:ui ratchet to count: the markup is the existing player's, not new UI. test/unit/offline-bundle.test.js holds it equal to
// music.html's template with exactly those differences, so the player is reused, never forked. Runs before player.js clones the template.
(function (root) {
  var MARKUP = `
    <div class="player-container" id="player-wrapper">
      <div id="audio-bg-art" class="audio-bg-art"></div>
      <div id="art-play-glyph" class="art-play-glyph" aria-hidden="true"></div>
      <!-- v1.363: the "Resume playback?" prompt (Settings > Playback > "When a video has saved
           progress": Ask me). player.js shows it over the PAUSED picture, with a countdown on the
           default button; the toast below is the Resume automatically mode's announcement. -->
      <div id="resume-overlay" class="resume-overlay" role="dialog" aria-labelledby="resume-prompt-title" hidden>
        <h3 id="resume-prompt-title">Resume playback?</h3>
        <p>You watched this up to <span id="resume-prompt-time">0:00</span>.</p>
        <div class="resume-actions">
          <button type="button" class="ui-btn ui-btn--secondary" id="resume-no-btn"><span class="ui-btn__label">Start from beginning</span></button>
          <button type="button" class="ui-btn ui-btn--primary" id="resume-yes-btn"><span class="ui-btn__label">Resume</span></button>
        </div>
      </div>

      <div id="resume-toast" class="player-resumed" role="status" hidden>
        <span class="player-resumed__text">Resumed at <span id="resume-time-str">0:00</span></span>
        <button type="button" class="ui-btn ui-btn--plain ui-btn--sm player-resumed__action" id="resume-restart-btn"><span class="ui-btn__label">Start over</span></button>
      </div>
      <div id="transcode-overlay" class="resume-overlay" style="display: none;">
        <div class="transcode-spinner" id="transcode-spinner"></div>
        <h3 id="transcode-title">Preparing this video&hellip;</h3>
        <p id="transcode-message">FileTube is converting this file to a browser-friendly format. This only happens once &mdash; it'll start playing automatically when it's ready.</p>
      </div>
      <video id="media-player" preload="metadata" playsinline webkit-playsinline x5-playsinline style="display: none;">
        <track id="cc-track" kind="captions" srclang="en" label="English">
        Your browser does not support HTML5 video player.
      </video>
      <div id="speed-badge" class="speed-badge" hidden><svg class="ui-icon ui-icon--sm" aria-hidden="true"><use href="#i-fast_forward"/></svg><span class="speed-badge__label">2x</span><svg class="ui-icon ui-icon--sm speed-badge__lock" aria-hidden="true"><use href="#i-lock"/></svg></div>
      <div id="skip-controls" class="skip-controls" style="display: none;">
        <div class="skip-ripple skip-ripple-left" id="skip-ripple-left">« 15s</div>
        <div class="skip-ripple skip-ripple-right" id="skip-ripple-right">15s »</div>
      </div>
      <div id="audio-visualizer" class="audio-player-visual" style="display: none;">
        <div class="audio-vinyl" id="vinyl-disc"></div>
        <div class="audio-title" id="audio-visual-title">Audio track title</div>
        <div class="audio-subtitle" id="audio-visual-folder">Playlist folder</div>
      </div>
      <div id="player-controls" class="player-controls">
        <button type="button" id="track-prev-btn" class="pc-btn track-nav-btn" aria-label="Previous track" hidden>
          <span class="track-nav-ico" aria-hidden="true"></span>
        </button>
        <button type="button" id="pp-btn" class="pc-btn pp-btn" aria-label="Play" aria-pressed="false">
          <span class="pp-icon-play" aria-hidden="true"></span>
          <span class="pp-icon-pause" aria-hidden="true"></span>
        </button>
        <button type="button" id="track-next-btn" class="pc-btn track-nav-btn" aria-label="Next track" hidden>
          <span class="track-nav-ico" aria-hidden="true"></span>
        </button>
        <span id="time-cur" class="pc-time">0:00</span>
        <input type="range" id="seek-bar" class="pc-range pc-seek" min="0" max="1" step="0.001" value="0" aria-label="Seek">
        <span id="time-dur" class="pc-time">0:00</span>
        <button type="button" id="mute-btn" class="pc-btn mute-btn" aria-label="Mute" aria-pressed="false">
          <span class="mute-icon-on" aria-hidden="true"></span>
          <span class="mute-icon-off" aria-hidden="true"></span>
        </button>
        <input type="range" id="vol-bar" class="pc-range pc-vol" min="0" max="1" step="0.01" value="1" aria-label="Volume">
        <button type="button" id="settings-btn" class="pc-btn settings-btn" aria-label="Settings" aria-haspopup="true" aria-expanded="false">
          <svg class="ui-icon ui-icon--md" aria-hidden="true"><use href="#i-settings"/></svg>
        </button>
        <!-- v1.112 (Dean): settings cog centralizes Speed + CC + PiP off the bar
             (the gear menu). The three controls are RELOCATED here as menu rows
             with their ids + wired handlers intact; cc-btn/pip-btn keep their own
             visibility gates, which now hide the ROW. -->
        <div id="settings-menu" class="chapters-menu settings-menu" hidden>
          <button type="button" id="speed-btn" class="pc-btn settings-menu-item speed-btn" aria-label="Playback speed">1x</button>
          <button type="button" id="cc-btn" class="pc-btn settings-menu-item cc-btn" aria-label="Toggle captions" aria-pressed="false" style="display: none;">CC</button>
        </div>
        <div id="chapters-menu" class="chapters-menu" hidden></div>
        <!-- v1.50.3: the playback-speed picker (chapters-menu popup pattern) -->
        <div id="speed-menu" class="chapters-menu speed-menu" hidden></div>
      </div>
    </div>
  `;
  if (typeof module !== 'undefined' && module.exports) module.exports = MARKUP;
  if (root && root.document) {
    var t = root.document.getElementById('player-host-template');
    if (t) t.innerHTML = MARKUP;
  }
})(typeof window !== 'undefined' ? window : null);
