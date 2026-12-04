---
plan: offline-reachability
harness: v2 · full (a new bridge event and capability on the offline host)
branch: fix/offline-reachability
anchor: spec
status: Shipped v1.415.0
next: merge, tag v1.415.0, TestFlight 0.23.0, then Dean's v1.415.0 device checks
design: Architect 2026-12-03 from Dean's device report and an Opus diagnosis; Dean: "Just go ahead now"
gate: APPROVED r3 @d540b73c+ios@b341242 by adversary, qa and security-brief
builder: Sonnet subagents
---

# Offline: open fast with no network, and say "back online" only when the server answers (v1.415.0)

Dean, 2026-12-03 (iPhone, TestFlight 0.22.0 (375), FileTube v1.414.1, Airplane mode with Wi-Fi and cellular off):
(1) the app sits on the iOS spinner "for a while" before the offline view opens; (2) the offline page shows the
"back online" banner when he is clearly offline, consistently.

## Root causes (Opus diagnosis, code-read with file:line; device proof pending)

1. The app never consults the network path before trying the server (filetube-ios WebHost.swift ~143, ~220, ~237-246: a
   15 s first-load timer). A refused or "no internet" (-1009) failure returns at once, but a path that silently drops packets
   waits the full 15 s. The likely trigger is Dean's WireGuard VPN, which keeps a tunnel up in Airplane mode with nothing
   under it. Already disclosed as a known gap in the v1.414.0 plan.
2. The banner's only driver is `offline-view.js` (`hidden = e.connection === 'none'`), fed by iOS NetworkMonitor, which maps
   ANY satisfied path (including a tunnel-only path, `.other`) to a connection. So "some path exists" is shown as
   "back online". Tapping it then retries the server with another 15 s spinner.

## Design

- **R1 (iOS, setting on, valid bundle).** At launch wait at most about 300 ms for the first path. If the path is
  unsatisfied, or satisfied only through `other` or loopback interfaces (no Wi-Fi, cellular or wired), open the offline view
  at once and keep loading the server quietly underneath on the existing retry schedule. With Wi-Fi, cellular or wired
  present, today's behaviour (a LAN-only server on Wi-Fi without internet, captive portals). Setting off: exactly v0.22.0.
- **R2 (both repos).** "Back online" means the server itself answered. Schema x-revision 4, add-only: capability
  `serverState` and event `serverState { reachable: boolean }`, `x-hosts: ["offline"]`. iOS sends `reachable: true` only
  when the server web view has committed a page or `/api/host-info` succeeds, checking on each path change and on the
  existing backoff while the offline view is in the foreground; `false` when it is lost. The offline page drives the banner
  ONLY from that event when the capability is announced; with an older app (no capability) it treats `connection` `none`
  and `other` as offline. "Open FileTube" with the server page already loaded swaps straight back (no spinner).

## Acceptance

1. iOS: unsatisfied or tunnel-only path at launch opens the offline view with no 15 s timer; Wi-Fi waits as today;
   setting off unchanged. Bound by tests.
2. The banner never shows from a path change alone; it shows on `serverState { reachable: true }`; older-app fallback
   treats `other` as offline. Bound by tests in both repos; the schema pinned byte-identical.
3. Full npm test (known local set only); full iOS suite; Release builds.
4. Device (Dean): Airplane mode with the VPN as he uses it: the offline view opens in about a second; no banner until the
   server really answers.

## Gate

pending
Gate: APPROVED r1 @a1125ee2+ios@fb7d02f - security-brief (no CRITICAL/HIGH; S1 LOW accepted: basicCheck fallback can count a same-origin HTML 200 as reachable, banner-only impact; serverState offline-only boolean, no web-to-native type added, CSP connect-src 'none' unchanged)
Gate: APPROVED r2 @6872d64c+ios@e007957 - security-brief (S1 fixed: only .success(.filetube) counts; web delta is comment and line order only; deferred audio subscription keeps the hosts apart; INFO: on close the server page may get one audioState of the offline queue before stopOfflineSession, same origin, no privilege)
Gate: APPROVED r3 @d540b73c+ios@b341242 - security-brief (r2 INFO resolved: close() stops the offline session before the deferred server subscription attaches; web delta is a test only; goOnline only tightens, its flag is native state, not web input)
Gate: CHANGES r1 @a1125ee2+ios@fb7d02f - adversary (W1 offline-host server watch unbound: mutant dropping the path subscription, the foreground guard and the goOnline reachable check passes ServerState+LaunchDecision 16/17, only the hasPlayableCopy mutant failed; W2 requiresConnection path opens the offline view, suspicion; W3 server page under the offline view takes the audio subscriber, pre-existing, disclose; S: 60 s watch is really 40 s, basicCheckOnly counts as answered, fallback cellular/wired unbound; web banner and schema bound, schema byte-identical)
Gate: CHANGES r1 @a1125ee2+ios@fb7d02f - qa (0 CRITICAL, 3 WARNING, 4 SUGGESTION; W1 setting-off and no-bundle launch tests vacuous (playable defaults false, hasPlayableCopy masks them), W2 offline-host backoff and foreground watch unbound, W3 stale reachable=true tells the page "back online" when the offline view opens from Siri Open Downloads while offline; S1 serverLost unbound, S2 comment says 60 s watch but delay is 40 s, S3 serverState comment splits the librarySnapshot comment in host-adapter.js, S4 releases.json "about a second" awaits device proof; suite 778/778 x2, AVAudioPlayingTests 6/6 x3, Release builds ok, schema cmp identical, web banner and contract bound by mutation)
Gate: CHANGES r2 @6872d64c+ios@e007957 - adversary (r1 W1 W2 W3 S1 S2 S4 fixed, 6/6 new mutants killed in ServerState and audio-subscription tests; NEW W-r2-A OfflineWebHost.close calls setOfflineViewOpen(false) before stopOfflineSession, so a scratch test closing during offline playback shows the server page first audioState carries the offline item (n=2, then idle); fix: stop the offline session first, bind with that test; S3 web fallback cellular/wired still unbound)
Gate: CHANGES r2 @6872d64c+ios@e007957 - qa (0 CRITICAL, 1 WARNING, 1 SUGGESTION; W4 full suite red 2/2: new ServerStateTests aStaleTrue..., theServerAnsweringLater..., whileBackgrounded... fail their 5 s waits under full-suite load (787/791 and 788/791, plus the known AV flake once) yet pass alone and in 12 subset runs, so the fake-sleep waits are load-fragile; S5 audio-drop gate at WebHost.swift ~431 not bound by ServerState/LaunchDecision/Contract/OfflineHost subset; r1 W1 W2 W3 S1 S2 S3 verified fixed, mutants I2b I8 I4 I10 now killed, I2a equivalent; Release builds ok, 27 and 24 warnings, none new)
Gate: APPROVED r3 @d540b73c+ios@b341242 - adversary (W-r2-A fixed: reverting the close order fails closingDuringOfflinePlayback; early goOnline fixed: dropping freshAnswer plus passing true fails the two fresh-answer tests, 21 passed 3 failed in that combined run; S3 fixed: dropping cellular or wired each fails 1 of 42; nothing new found; unverified on device: availableInterfaces with a full-tunnel VPN over Wi-Fi)
Gate: APPROVED r3 @d540b73c+ios@b341242 - qa (0 CRITICAL, 0 WARNING, 0 SUGGESTION; W4 fixed: my full iOS run 795/795 passed, 0 failed; S5 fixed: mutant guard true on the server audio-intent drop is killed by OfflineViewAudioSubscriptionTests, 2 fail; FileTube delta is a test only, offline-chrome 10/10; full npm test not rerun)

## Close-out
Shipped in v1.415.0 with filetube-ios v0.23.0. All three seats APPROVED r3 at d540b73c + ios@b341242. Bookkeeping after
approval; `git diff --name-only d540b73c..HEAD` before this commit:
```
docs/DEVICE-CHECKS.md
docs/exec-plans/active/2026-12-03-offline-reachability.md
```
(the v1.415.0 device-check lines and the r3 verdict lines.) Suites: FileTube `npm test` at a1125ee2 (later deltas a comment
move and a test) 13723 tests, 13693 pass, 17 fail, 13 skipped: the known local set only. iOS at b341242: 795/795 (QA), 795/795
and 794/795 (AVAudioPlayingTests.playingToAClipEndFiresNothingAndEndsOnce, untouched AVPlayer start flake).
Found and fixed during the gate: an idle on-demand VPN (`requiresConnection`) and Wi-Fi with a VPN must load as today (the rule
reads `availableInterfaces`); only a real FileTube answer counts; a stale true after the view opens; the server page taking
the offline page's audio subscription (a v0.22.0 bug), and closing the view handing it the offline queue.
Not device-verified (Dean): whether `availableInterfaces` lists Wi-Fi under his full-tunnel VPN (the first v1.415.0 device
check), the real launch time, the banner timing.
