# Service worker internals (`src/background.js`)

> Deep reference, loaded on demand. `AGENTS.md` holds the always-on architecture map,
> conventions and cross-cutting gotchas; this file holds the detail you only need while
> actually working on this area.

The worker is the only always-loaded script and the one place MV3 lifecycle bugs live.
Two jobs that overlapping startup events would break, plus the local-only debug tracing you use to
answer "did my click even reach the worker?".

## Context-menu builds must stay SERIALIZED

- **Context-menu builds must stay SERIALIZED** (`background.js`: `createMenus` + the `menuBuild` chain).
  `onInstalled` and `onStartup` BOTH fire in one worker activation when Chrome applies an update while
  the browser was closed, so `createMenus()` can run twice back-to-back. The obvious fire-and-forget
  shape (`removeAll(cb)` → un-awaited `create()`s) is broken: two overlapping calls queue BOTH
  `removeAll`s before EITHER batch creates anything, so every id in the second batch collides (`Cannot
  create item with duplicate id obr-*`) and the card gets a red **Errors** badge. Don't "simplify" it
  to that. Failures log via `console.warn`, never `console.error`. What that buys is precise, and it is less than it sounds: the chrome://extensions
  Errors page collects BOTH levels, from the worker AND from content scripts, and tells them apart by
  icon (a filled `!` for an error, a `⚠` triangle for a warning). So `warn` does not keep a message off
  that page — it keeps the card's RED error badge off, which is the thing that makes a benign no-op look
  like a fault. Expect every deliberate diagnostic to be listed there; that is the surface working, and
  chasing an entry off it by lowering the level further just makes the state unexplainable.
  The menu is **state-aware**: `createMenus()` reads `siteRules` and scopes the "Stop auto-opening" and
  "Clear rule" rows with `documentUrlPatterns` so they appear only on the matching site (auto rules /
  whole-site rules respectively). It re-runs when `siteRules` or `uiLanguage` changes
  (`storage.onChanged`), plus `onInstalled`/`onStartup`. Its titles are in the Options language, so it
  awaits `uiReady()` first, as anything that draws a string in the worker must: a click that woke the
  worker would otherwise paint in Chrome's language. Chrome has no `onShown` event and we hold
  no `tabs` permission, so this declarative per-site scoping is the ONLY way to reflect state — and
  patterns can only ADD a row, never HIDE the always-present generic one (no negative match patterns),
  so "Stop" sits BESIDE "Auto-open on this site" (a pair), it doesn't replace it. The same scoped-add
  trick shows the disabled "Current selection: …" line inside the **Configure Default** submenu (the
  per-site default view — Smart pick / Reader / Gallery — which SETS the rule and does NOT open;
  Band 1's "Open now:" items are the immediate triggers). Click dispatch is a thin switch over the
  pure, unit-tested `OBR._menuAction(id)` → descriptor (plus `OBR._configureDefaultAction` for the
  Smart-pick clear-vs-keep decision) — keep the id→action mapping there, not inlined in the listener.

## `syncSentinelRegistration()` must stay SERIALIZED

- **`syncSentinelRegistration()` must stay SERIALIZED on its promise chain** — the exact
  `onInstalled`+`onStartup` double-fire that breaks the context menu applies, and two overlapping
  syncs would race the register/update/unregister diff. It also runs on `permissions.onAdded` /
  `onRemoved` and on a `siteRules` change; every one of those listeners is registered synchronously at
  the worker's top level, or the event cannot wake it. Registration mechanics that are easy to
  get wrong: zero auto rules must UNREGISTER (an empty `matches` array is invalid); one INVALID
  pattern rejects a whole `registerContentScripts` call (hence `originsForRule`'s `[]` guard);
  a valid-but-ungranted pattern registers fine and silently never injects, so the
  `permissions.contains` filter is hygiene, not correctness. Gate the
  `storage.onChanged` trigger on an actual `siteRules` delta — every font nudge and debounced
  gallery persist writes `obr_settings` and would otherwise wake a pointless re-diff. Failures log via
  `console.warn`, as above.

## Debug timing — "why is opening slow?"

**Debug timing — "why is opening slow?"** (`settings.js`: `OBR.debugTiming` / `OBR._timer` / the
`OBR._debug` flag). A LOCAL-ONLY, off-by-default diagnostic: the flag lives in
`chrome.storage.local` (`obr_debug` — never synced, never in Options), and when on the SW +
reader + gallery log per-phase `performance.now()` deltas to the console. It STREAMS each phase as
it completes (a `… start` line, then one line per phase, then a `… done  …  total=Nms` summary) —
NOT a single end-of-run line — specifically so a mid-load HANG is localizable: the last streamed
line is the last phase that finished, so the stall is in whatever runs next (order: reader =
settings→build→extract→render→anchor→resume→layout; gallery = settings→check→build→render→watch, with
`check` only where auto-open or the icon's pick asked for image mode; sw =
probe→inject→dispatch). A summary-only design would print nothing at all on a hang. A MISSING
`… start` line means the stall is before the timer ran: the SW never woke (the cold-start / orphan
cases), the icon's pick is waiting for pictures that have no size yet (`PICK_WAIT_MS` in `gallery.js`),
or a shared link is waiting for its article (`openWhenReady` in `reader.js`). Enable from a console
where `OBR` exists (`OBR.debugTiming(true)`; `(false)` off) — persisted in
storage, so it's then on everywhere. EASIEST path: the **Options page** (it loads settings.js into
its own window, so `OBR` is in that page's main world — F12 → Console → run it, no context switch).
`OBR` is NOT in a normal article page's default console (content scripts run in an ISOLATED world —
use the Console context dropdown, or just enable from Options). Where the lines show: `[OBR reader]`/
`[OBR gallery]` log to the ARTICLE page's console; `[OBR sw]` logs to the service-worker console
(chrome://extensions → service worker → Inspect). **Purely local — nothing is ever
sent anywhere; keep it that way** (the zero-telemetry invariant and why it is load-bearing live in
`AGENTS.md`; don't restate the rationale here). The SW reads the
in-memory `OBR._debug` (hydrated at `importScripts` + kept fresh by the `storage.onChanged`
`local`/`obr_debug` branch) so the normal path adds NO per-invoke storage read, and it hands the
resolved flag into the `open()`/`openGallery()` dispatch so a cold first invoke still times itself.
`OBR._timer` snapshots the flag at creation and no-ops every `mark`/`flush` when off, so
instrumented call sites cost ~nothing in the normal path. The SW additionally traces every TRIGGER
entry point via `swLog()` (toolbar icon / keyboard command / context menu, plus the reasons a
trigger silently does nothing: no tab, restricted page, hidden `tab.url`, injection failure) — the
answer to "did my click even reach the worker?". Each line carries **`swAge`** (`performance.now()`
in the worker, i.e. ms since IT started), **`boot`** (how long the worker took to be ready for a trigger)
and `import` (the `importScripts` part of that). Read `swAge` against `boot`: close to it, the line says
**`COLD-START`**, meaning that trigger waited out the worker's start (within 250ms; MV3 evicts it after ~30s
idle), which is the usual reason a first press feels dead and the next is instant; far above it, the worker was
already warm. `swAge` alone settles nothing, because on a starved machine `boot` itself runs to
seconds. Independent of debug mode, `runInvoke`
shows a **"working" badge** on the toolbar icon (`showWorking`/`clearWorking`, `chrome.action`, no
permission needed) — the only feedback surface once the worker is up but no content script exists
yet to draw an in-page toast. It is DELAYED by `BADGE_DELAY_MS` so a normal fast open never flashes
it, and cleared in a `finally` on every exit path. For a user's click or key the page call it waits for
ends when the overlay is on screen, not when the open has started: the dispatch awaits the open's own
promise (which a second trigger shares), then two frames, each with a time limit, because a hidden tab
draws no frames. It ends at `pagehide` too, since a page kept for the Back button is frozen and would not answer. An open that nobody clicked for has no badge and is not awaited. Each badge is ended only by
the click that put it up (`clearWorking(tabId, timer)`): an auto-open or a second click can come during the
wait, and the first call to end would switch off a mark that is still true. While a badge is pending, the
grey "left closed" mark is not drawn. The page can go away under that wait, so a rejected dispatch is not `'blocked'`: the probe had just run there, and the mark would land
on the page the tab moved to. (Not an absolute guarantee: if the worker is evicted mid-timer the `finally`
never runs, which is why auto-open skips the badge entirely.)

## The two FAILURE states (badge `!` + tooltip)

A trigger that cannot run at all gets the same surface, in red: `showFailure(tabId, state)` sets a
one-glyph `!` badge and puts the whole message in the **tooltip** (Chrome shows ~4 badge
characters). `chrome.action` is the only surface that survives these failures — on a restricted page
nothing of ours can be injected, so an in-page toast is impossible exactly where it is needed most.
Two states, keyed in `FAILURE_TEXT` (i18n key + English fallback, read like `src/permission.js`):

- **`blocked`** — `actionCannotRunHere`. The page forbids injection: the `chrome|edge|about|…:` URL
  guard, plus its backstop in the `catch` (a restricted tab reports no `tab.url` to a worker holding
  no host access, so the guard short-circuits and `executeScript` throws).
- **`reload`** — `actionReloadNeeded`. The orphaned engine (`st.engine && !st.ctxAlive`): only a page
  reload can replace content scripts left over from a previous extension instance.

Three structural rules, each of which the code would be wrong without:

- `runInvoke` RETURNS the state; `invokeReader` paints it. That keeps one call site per state, lets
  the URL guard's early return reach the same painter, and — critically — runs the paint *after*
  `runInvoke`'s `finally { clearWorking() }`, which would otherwise wipe the badge it just set.
- **Gesture only.** Same `!(opts && opts.auto)` rule as `showWorking`: an auto-open has nobody
  waiting on a click. Its `console.warn` still fires.
- **Nothing clears it, deliberately.** Chrome drops tab-specific badge text AND title on a
  cross-document navigation (reloads included), and does NOT on a same-document one — which is
  exactly the wanted behaviour, since neither state can be fixed without a real load. A
  `tabs.onUpdated` listener to do this by hand is redundant AND is the one thing that would wake
  this worker on every navigation in every tab. Both halves are pinned by
  `tests/extension-load.spec.js`; if a future Chrome stops clearing, that test goes red.

**The grey `–` is not a failure.** It marks a page auto-open left closed (`showSkipped`,
`docs/auto-open-spec.md` §3.3) and relies on the same expiry. Unlike the two states above it can stop being
true without a load, so `clearSkipped` takes the mark and its tooltip down when an app-style page changes
address or a mode opens. It compares the badge first, so it never wipes another state's (the tooltip follows
the language in Options, so it would miss a mark set before a switch). It asks for the badge before it waits
for anything: an open by hand blanks the badge at once (`showWorking`), and a later look would find no mark
and leave the tooltip up.

**The badge cannot be the only channel** — it is invisible to anyone who has not PINNED the icon
(an unpinned extension lives behind the puzzle menu) and its message needs a hover nobody performs.
So each state also gets a surface that survives that, chosen by what the page permits:

| state | page | second surface |
| --- | --- | --- |
| `blocked` | nothing of ours can run | `action.setPopup` armed for THAT TAB → `src/blocked.html`, so the click has an answer; plus that page opened once per profile as a tab (`obr_blocked_seen`) |
| `reload` | a normal page — the probe just ran there | `showReloadNotice()` injects `src/content/notice.js` and draws an in-page banner with a **Reload page** button: unmissable, and one click fixes it |

**`blocked` has two causes and the popup must not conflate them.** The URL guard means the browser
refused; the catch-all around `executeScript` means injection *failed*, which on an ordinary page is
our bug. `isHardBlock(url)` splits them and is deliberately WIDER than `RESTRICTED_SCHEME`: the guard
stays narrow because `file://` works once the user grants file access, while the popup must also
count the Web Store host, opaque-origin schemes and inline PDFs — `src/blocked.html`'s own bullet
list names those as browser rules, so calling them our fault would have the popup contradict itself
one line apart. A soft block arms `src/blocked.html?soft=1&u=<origin+pathname>` and reveals a Report
link; a hard block gets the explanation alone. It fails CLOSED (Report offered) for anything the URL
cannot classify, e.g. a transient failure on a page that is scriptable in principle.

**A report never carries a local path.** `OBR._reportPageUrl` (`settings.js`), which every report and the
uninstall survey's page address go through, allowlists `http(s)` before doing its
`origin + pathname` strip. On any other scheme that expression is not a strip but the opposite —
Chrome returns `file://` plus the user's whole path, and `data:` carries the entire page payload —
so everything else reports `(local file)` / `(data URL)` instead. Keyed on `protocol`, never on
`origin`: Chrome says `file://` where Node says `"null"`, so an origin-string test passes in a unit
harness and still leaks in the browser. The test for it runs in a real service worker.

`setPopup` is per-tab on purpose: a manifest `default_popup` is mutually exclusive with
`action.onClicked` and would end one-click-to-read everywhere (the WONTFIX below). Chrome clears a
tab-specific popup on navigation exactly as it clears the badge — **verified, and pinned by test**,
because if it ever stopped, a restricted tab would keep the popup after navigating to a real
article and the icon would never open the reader there again.

`notice.js` is injected ALONE for the reload case and carries two hard constraints, both from the
orphaned world it runs in: no `chrome.*` (every call there throws) and no `chrome.i18n`, so the
worker resolves the strings and passes them as `args`.

## Reporting a page that doesn't work

`OBR.reportBroken()` opens the bundled `src/report.html`. The diagnostics wait for it in
`chrome.storage.session` (memory only) and its address carries nothing but their key (`OBR.REPORT_PREFIX`
plus a random id), because Chrome keeps every address in the browsing history, an incognito page's report
included. Every in-overlay entry point (the reader's ⚠ Report, the gallery's, the colophon's) needs a reader that
opened AND is visible — precisely what a broken site denies. So the context menu carries
**`obr-report-page`**, which runs entirely in the worker: no content script, no injection, so it
still works when the overlay is covered, deleted, or never drawn. It calls the shared
`openReportPage()`, which builds the meta via `OBR._buildReportMeta({ pageUrl })` — the `pageUrl`
override exists because inside the worker `location` is the worker's own `chrome-extension://` URL.
A report sent from the page also carries the reader's paint verdict in `meta.failure`
(`OBR._paintCheck`, see `docs/reader.md`), so it names the element that covered the reader instead of
needing a reproduction. One sent from `obr-report-page` does not: the verdict lives in the page, and that
meta is built in the worker.

## ACCEPTED LIMITATION — a cold start shows nothing (WONTFIX)

The badge covers the injection and the open, never the worker's own boot before it. `showWorking()` is
called from `runInvoke`, which only a listener reaches, and Chrome dispatches no listener until
top-level evaluation has finished — so the phase that dominates a slow open is exactly the phase
nothing can paint. **Don't re-litigate without new platform capability.** What was checked:

- **No extension JS of ANY kind runs during SW boot.** Every other surface — badge,
  `notifications`, icon swap, `declarativeContent` — needs the worker too.
- **`default_popup` is the ONE thing that renders without it** (a popup is an extension PAGE, so
  Chrome paints it directly and blocks only when its script messages the worker). Rejected: it is
  mutually exclusive with `action.onClicked`, so it ends "one click = read"; it flashes a bubble on
  every fast open; it holds keyboard focus; it makes nothing faster; and **a keyboard command
  cannot open a popup at all** — which is the trigger that actually hurts.
- **A periodic `chrome.alarms` keepalive would genuinely help**, but re-boots the worker every 30s
  forever: a battery cost on every user to spare an occasional wait, plus a Web Store review flag.

**Diagnostic rule: a multi-second `boot=` means a starved machine, not an extension bug — check
memory/swap first.** `boot` INCLUDES our `importScripts` and top-level evaluation, so the part that ran
before any of our code is about `boot - import`; where that is nearly all of it, nothing in the extension
can shorten it. This is MV3-wide, not ours: the far tail is Chrome's own `ServiceWorker startup timed out`.

