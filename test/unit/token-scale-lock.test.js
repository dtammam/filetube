'use strict';

// [UNIT] Tier 2: THE VALUE AUTHORITY for the token layer. Surface-level CSS
// locks that used to pin literal px values (gap: 12px etc.) now pin token
// SPELLINGS (gap: var(--space-6)) - which is only sound if the token values
// themselves are pinned somewhere. This is that somewhere: every new-layer
// token's value, byte-exact, from the v1.1 contract. Editing a scale value
// is a RENDERING change on every consumer and must fail here loudly.

const { test } = require('node:test');
const assert = require('node:assert');

// UI pass step 1: the token layer moved to tokens.css (loaded before style.css); the
// exactly-once rule spans BOTH files, so a stray redefinition in either still fails.
const css = require('../helpers/stylesheets').readAllCss();

const CONTRACT = {
  '--space-1': '2px', '--space-2': '4px', '--space-3': '6px', '--space-4': '8px',
  '--space-5': '10px', '--space-6': '12px', '--space-8': '16px', '--space-10': '20px',
  '--space-12': '24px', '--space-16': '32px',
  '--size-touch': '44px', '--size-control': '36px', '--size-control-sm': '32px',

  '--overlay-surface': '#222', '--overlay-border': '#444',
  '--on-overlay': '#fff', '--on-overlay-muted': '#ccc',
  // UI pass step 1: the pre-D2 .55 scrim is --scrim-legacy; --scrim is now the D2 backdrop
  // ROLE (per era x mode, value authority: ui-era-roles + ui-contrast), so it left this map.
  '--scrim-legacy': 'rgba(0, 0, 0, 0.55)', '--scrim-heavy': 'rgba(0, 0, 0, 0.8)',
  '--fw-semibold': '600', '--fw-bold': '700', '--fw-black': '900',
  '--lh-tight': '1.25', '--lh-relaxed': '1.5',
  '--radius-full': '999px',
  '--shadow-modal': '0 8px 24px rgba(0, 0, 0, 0.45)',
  '--dur-fast': '0.15s', '--dur-slow': '0.25s', '--dur-critter-arrive': '1.2s', '--ease-ui': 'ease',
  '--z-sticky': '30', '--z-nav': '900', '--z-chip': '940', '--z-dock': '950', '--z-header': '1000',
  '--z-player-max': '1100', '--z-sheet': '1500', '--z-panel': '1600',
  '--z-modal': '2000', '--z-top': '2200',
  // Tier 4 batch 4a (2026-07-31, Dean's OQ7 ruling): the media-placeholder
  // surface, ex-phantom. Joins the contract per the v1.1 addendum.
  '--thumbnail-bg': '#222',
  // v1.377.0 (W1): the phone mini player's width, shared with the handoff card that sits beside it.
  '--player-dock-w': '160px',
  // Tranche F.5 (2026-07-31, Dean's ruling 2): the reading themes, the
  // reader's OWN AXIS - never era- or mode-wired. read.js derives these
  // same tokens for the epub iframe via getComputedStyle; this map is what
  // keeps that derivation honest.
  '--reader-paper-bg': '#f7f4ec', '--reader-paper-fg': '#1c1c1c',
  '--reader-sepia-bg': '#f0e3c9', '--reader-sepia-fg': '#3a2f20',
  '--reader-night-bg': '#101014', '--reader-night-fg': '#c8c8d0',
  // v1.417.0 read-along: the spoken paragraph's tint (Dean's pick), read by read.js for the chapter iframe.
  '--reader-paper-spoken': 'rgba(214, 158, 46, 0.2)', '--reader-sepia-spoken': 'rgba(166, 98, 20, 0.2)',
  '--reader-night-spoken': 'rgba(150, 170, 230, 0.17)',
  // Tranche F.5 (Dean's ruling 4): the two structurally-coupled layout
  // constants - the NARROW amendment to "layout geometry stays literal".
  '--header-h': '56px',
  '--sidebar-w': '230px',
  // F.5 ruling 1 close-out (Dean-approved 2026-08-01): white on saturated
  // accent surfaces - the census's final family.
  '--on-accent': '#fff',
  // v1.152 master-detail menu: the group tile tones + era-reactive Appearance
  // tile tints (fixed, mode-invariant - the tile reads on both grounds), plus
  // its two layout constants (like --header-h/--sidebar-w above) and the
  // uppercase-label tracking. The value authority for the menu's look.
  '--md-graphite': '#3a3f47', '--md-steel': '#4a6178',
  '--md-era-2014': '#e62117', '--md-era-2009': '#c11a20', '--md-era-2005': '#b31217',
  '--md-tile-glyph': '#ffffff', '--md-tile-radius': '8px',
  '--md-nav-width': '250px', '--md-divider-inset': '56px',
  '--tracking-caps': '0.05em',
  // v1.228 mobile music skins (Dean, BOLD rebuild): the 3 pickable skin palettes +
  // their bespoke type/shadows/radii - a user-choosable presentation axis (like the
  // --reader-*/--md-* themes), mobile-only. v1.227's cut was "the same theme with
  // three colors"; the bold rebuild made them structurally distinct, so the palette
  // grew (per-skin backgrounds/tracks/switcher tints, oversized title sizes, the
  // iPod aluminum bar + chrome cluster + knob shadows). The value authority.
  '--mms-white': '#ffffff', '--mms-black': '#000000',
  // Apple - art-dominant near-black + hot pink.
  '--mms-apple-bg': '#0b0b10', '--mms-apple-fg': '#ffffff', '--mms-apple-accent': '#ff4f7b',
  '--mms-apple-veil': 'rgba(8,8,12,.5)', '--mms-apple-dim': 'rgba(255,255,255,.66)',
  '--mms-apple-track': 'rgba(255,255,255,.24)',
  '--mms-art-shadow': '0 26px 60px -18px rgba(0,0,0,.72)',
  // Spotify - purple->black canvas, green.
  '--mms-sp-fg': '#ffffff', '--mms-sp-accent': '#1ed760', '--mms-sp-on-accent': '#062b14',
  '--mms-sp-dim': 'rgba(255,255,255,.6)', '--mms-sp-ic': 'rgba(255,255,255,.82)',
  '--mms-sp-g1': '#5a3a86', '--mms-sp-g2': '#241a33', '--mms-sp-g3': '#0b0b0d',
  '--mms-sp-track': 'rgba(255,255,255,.24)',
  '--mms-sp-queue-bg': 'rgba(0,0,0,.26)', '--mms-sp-qline': 'rgba(255,255,255,.08)',
  '--mms-sp-play-shadow': '0 10px 26px -6px rgba(30,215,96,.55)',
  // Apple grab handle (v1.231).
  '--mms-apple-grab': 'rgba(255,255,255,.4)',
  // iPod (v1.231, Dean's reference photo): the real Classic - warm-white body,
  // black-bezelled LCD Now-Playing screen, flat gray click wheel, Aqua scrubber +
  // blue list selection. REPLACES the v1.228 aluminum/cluster/knob palette wholesale.
  '--mms-ipod-body1': '#fdfdfb', '--mms-ipod-body2': '#efeee9', '--mms-ipod-edge': '#c9c8c2',
  '--mms-ipod-scr-sub': '#5c5f66',
  '--mms-ipod-bar1': '#ededf0', '--mms-ipod-bar2': '#cbccd0', '--mms-ipod-hair': '#a9abb0',
  '--mms-ipod-batt-line': '#4a4b4d', '--mms-ipod-batt1': '#8fe06a', '--mms-ipod-batt2': '#4fb62e',
  '--mms-ipod-groove': '#eceef2',
  '--mms-ipod-blue1': '#3d97f2', '--mms-ipod-blue2': '#1667d6',
  // (v1.332: the Zune palettes left with the Seattle skin - every token it alone consumed is gone.)
  // v1.269: the MEASURED scrubber palette (sampled from Dean's iPod photo).
  '--mms-aqua-t0': '#d3effa', '--mms-aqua-t1': '#a8d2f7', '--mms-aqua-t2': '#90c1f4', '--mms-aqua-t3': '#4999d0',
  '--mms-aqua-t4': '#3797cd', '--mms-aqua-t5': '#44a0d3', '--mms-aqua-t6': '#51a9d8', '--mms-aqua-t7': '#60b2df',
  '--mms-aqua-t8': '#75b6db', '--mms-aqua-t9': '#9bbed4',
  '--mms-aqua-striate': 'rgba(255,255,255,.16)', '--mms-aqua-striate-0': 'rgba(255,255,255,0)',
  '--mms-aqua-striate-d': 'rgba(0,0,0,.05)', '--mms-aqua-track': '#dadddc',
  // slim W3: these three were the whole of the #201 registration gap. groove-shadow
  // matters most - this wave CHANGED its value, and with the track now a flat grey on
  // a white LCD its 1px ring is the only thing delineating the empty track; deleting
  // it left the entire suite green.
  '--mms-aqua-fill-shadow': 'inset 0 1px 0 rgba(255,255,255,.6)',
  '--mms-aqua-groove-shadow': 'inset 0 1px 1px rgba(60,80,100,.35), inset 0 0 0 1px #a9abb0',
  // NOT registered, deliberately: --mms-sticker-px is ELEMENT-scoped with three
  // intentional definitions (base/2x/3x), so this contract's exactly-once rule
  // correctly rejects it. The seat counted it in the #201 gap; it is a different
  // kind of variable, and #201 is updated to say so.
  '--mms-ipod-line': 'rgba(60,70,90,.14)',
  '--mms-ipod-wheel1': '#d3d3d2', '--mms-ipod-wheel2': '#c4c4c2', '--mms-ipod-wheel-lbl': '#7c7d80',
  // v1.231.1 gloss sheen: white-alpha stops for the body + wheel highlights.
  '--mms-ipod-sheen-a': 'rgba(255,255,255,.5)', '--mms-ipod-sheen-b': 'rgba(255,255,255,.14)',
  '--mms-ipod-sheen-c': 'rgba(255,255,255,.35)', '--mms-ipod-sheen-d': 'rgba(255,255,255,.6)',
  '--mms-ipod-sheen-0': 'rgba(255,255,255,0)',
  // v1.232.2 silver Click gloss (reads on the white body).
  '--mms-ipod-gloss-hi': 'rgba(255,255,255,.9)', '--mms-ipod-gloss-shadow': 'rgba(0,0,0,.08)',
  // v1.332 (the pocket design system): Click (Black) and Click (Matte)'s palettes moved INTO their
  // colorway role blocks - test/unit/pocket-design-system.test.js is their value authority now. The
  // one transparent stop the chassis shares keeps a root token:
  '--mms-ipod-clear': 'rgba(0,0,0,0)',
  '--mms-ipod-art-shadow': '0 2px 5px rgba(0,0,0,.3)',
  '--mms-ipod-lcd-shadow': '0 2px 6px rgba(0,0,0,.35)',
  '--mms-ipod-fill-shadow': 'inset 0 1px 0 rgba(255,255,255,.6)',
  '--mms-ipod-wheel-shadow': '0 1px 2px rgba(0,0,0,.25), inset 0 1px 1px rgba(255,255,255,.7), inset 0 -2px 4px rgba(0,0,0,.1)',
  '--mms-ipod-center-shadow': 'inset 0 1px 2px rgba(255,255,255,.9), 0 1px 2px rgba(0,0,0,.14)',
  // shared metrics.
  '--mms-r-art': '16px', '--mms-r-art-ipod': '6px', '--mms-r-queue': '16px', '--mms-r-th': '6px', '--mms-ipod-r-sm': '2px',
  '--mms-ls-caps': '.14em', '--mms-ls-caps2': '.1em', '--mms-ls-tight': '-.02em', '--mms-lh-ttl': '1.1',
  // UI professionalism pass step 1 (plan D2.2-D2.4): the mode- and era-invariant scales.
  // (The radii --r-sm/md/lg are era knobs - 0 in 2005, 2px in 2009/2014 - so they are
  // pinned by ui-era-roles, not here.)
  '--t-caption': '500 11px/13px var(--font-ui)', '--t-footnote': '400 12px/16px var(--font-ui)',
  '--t-meta': '400 13px/18px var(--font-ui)', '--t-callout': '500 14px/19px var(--font-ui)',
  '--t-body': '400 15px/20px var(--font-ui)', '--t-title': '600 17px/22px var(--font-heading)',
  '--t-headline': '650 20px/25px var(--font-heading)', '--t-display': '700 28px/34px var(--font-heading)',
  '--t-caption-size': '11px', '--t-footnote-size': '12px', '--t-meta-size': '13px', '--t-callout-size': '14px',
  '--t-body-size': '15px', '--t-title-size': '17px', '--t-headline-size': '20px', '--t-display-size': '28px',
  '--ctl-sm': '32px', '--ctl-md': '36px', '--ctl-lg': '44px', '--hit': '44px',
  '--icon-sm': '18px', '--icon-md': '22px', '--icon-lg': '24px',
  '--r-xs': '4px', '--r-pill': '999px',
  '--av-xs': '20px', '--av-sm': '28px', '--av-md': '36px', '--av-lg': '40px', '--av-xl': '64px', '--av-2xl': '96px', '--tile-w': '108px',
  '--row-compact': '44px', '--row-default': '56px', '--row-media': '64px', '--inset': '16px',
  '--dur-press': '90ms', '--dur-fade': '180ms', '--dur-sheet': '280ms',
  '--ease-std': 'cubic-bezier(0.2, 0, 0, 1)', '--ease-enter': 'cubic-bezier(0, 0, 0, 1)', '--ease-exit': 'cubic-bezier(0.3, 0, 1, 1)',
  // step 3: the primitives' metrics and fixed grounds (--hairline and the toast pair vary by
  // screen/mode, so ui.css's consumers and ui-contrast pin those).
  '--dur-spin': '800ms', '--ring-w': '2px', '--progress-h': '3px', '--dialog-w': '420px', '--panel-w': '400px',
  '--grab-w': '36px', '--grab-h': '5px', '--switch-w': '51px', '--switch-h': '31px',
  '--toast-offset': 'var(--space-12)', '--badge-ground': 'rgba(0, 0, 0, 0.72)',
  '--av-tone-1': '#3a5ba0', '--av-tone-2': '#7a4ea3', '--av-tone-3': '#a0425c', '--av-tone-4': '#9a4f16',
  '--av-tone-5': '#2f7556', '--av-tone-6': '#1f6f80', '--av-tone-7': '#5b5b60', '--av-tone-8': '#4f46b8',
};

test('every new-layer token is defined EXACTLY ONCE with its contract value (mode-invariant by construction)', () => {
  assert.equal(Object.keys(CONTRACT).length, 202, 'v1.417.0: +3 --reader-{paper,sepia,night}-spoken (the paragraph being read aloud); v1.377.0: +1 --player-dock-w (the phone mini player width, shared with the handoff card beside it); v1.353: -1 --mms-ipod-blue-hi (its one reader chain, --pk-s-sel-hi on the dormant volume fill, went); UI pass gate r1: -1 --size-touch-watch-action (no consumer since the watch action row became ui-btn); step 7 (retire R2): +1 --z-sticky (the in-content sticky bar on the ladder), +1 --tile-w (a card tile\'s width); step 3: +19 primitive metrics and grounds; step 1: +41 D2 scale tokens (--scrim renamed --scrim-legacy, same count); before that: the 60-name contract (see history) + the mobile-music-skin --mms-* tokens (Click (Matte) added 17 --mms-ipodm-* for the graphite body/wheel/edge palette - the ipod-black pattern) (v1.332 -11: the Zune palette tokens left with the Zune skin; -23 +1: Black/Matte moved into their colorway role blocks, the shared --mms-ipod-clear) (v1.232.2 added 2 silver-gloss stops): v1.231 iPod-palette-wholesale + Apple grab (54), v1.231.1 +5 gloss-sheen stops, v1.232 +6 --mms-ipodk-* for the black iPod variant (body + wheel palette; the white LCD screen reuses the silver tokens). Oversized titles reuse the --fs-* scale, not bespoke tokens - the type-scale lock requires var(--fs-*)');
  for (const [name, value] of Object.entries(CONTRACT)) {
    const defs = [...css.matchAll(new RegExp(name.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;]+);', 'g'))]
      .map((m) => m[1].trim());
    assert.equal(defs.length, 1, `${name} must have exactly one definition (era overrides would break every var-spelling lock)`);
    assert.equal(defs[0], value, `${name} value drifted from the contract`);
  }
});

// v1.70 (Dean's on-device report: "the Podcasts settings window background
// is translucent"): the root cause was `background: var(--bg-primary)` - a
// token that has NEVER existed. An undefined var() makes the whole
// declaration invalid at computed-value time, so the element renders with
// NO background, in EVERY era. Neither instrument could see it: the census
// only scans literals PRESENT in declarations, and the styling-source lock
// proves a className is BOUND, not that its variables resolve.
//
// This lock closes that blind spot for the whole stylesheet: every var()
// reference without a fallback must name a token the stylesheet actually
// defines. Comments are STRIPPED first (the v1.50 source-lock lesson - this
// file's own prose names the dead tokens, and an unstripped scan would
// flag itself).
test('v1.70: every fallback-less var() names a token the stylesheet defines (the undefined-token blind spot)', () => {
  const raw = require('../helpers/stylesheets').readAllCss(); // tokens.css + style.css, load order
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, ''); // strip comments FIRST
  // Definitions: ';{'-anchored (an inline `:root { --a: 1; --b: 2 }` defines
  // BOTH) and case-SENSITIVE (custom properties are).
  const defined = new Set([...css.matchAll(/(?:^|[;{])\s*(--[A-Za-z0-9_-]+)\s*:/gm)].map((m) => m[1]));
  // Custom properties set from JS at runtime (never declared in CSS).
  // (v1.132's --resume-countdown-duration is back with the v1.363 Resume prompt: player.js sets it on the armed button.)
  // v1.232: the skin title marquee's shift distance + constant-speed duration are set
  // inline by music.js applySkinMarquee (all skins, measured per track), never in CSS.
  const jsSet = new Set(['--history-pct', '--media-aspect', '--music-sticky-top', '--ptr-pull', '--seek-fill', '--vol-fill', '--mms-mq-shift', '--mms-mq-dur', '--resume-countdown-duration']);
  const missing = new Set();
  // Usages: allow the whitespace shapes ordinary wrapped formatting produces
  // (`var(\n  --token\n)`, tabs, spaces) and the full custom-property
  // charset - the delta-round attack showed the first version missed five
  // shapes including plain line-wrapping, i.e. it would not have caught the
  // very bug it was written for had that line been formatted differently.
  for (const m of css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g)) { // no-fallback form only
    if (!defined.has(m[1]) && !jsSet.has(m[1])) missing.add(m[1]);
  }
  assert.deepStrictEqual([...missing].sort(), [],
    'these var() references name tokens that do not exist - the declaration silently does nothing (transparent backgrounds, missing shadows, unstyled text)');
});
