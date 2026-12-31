# Open Book Reader — project guide

> ## ⚠️ RULE #1 — this is a PUBLIC open-source repo. Never commit anything personal or publishing-sensitive to tracked files.
> That means: real/personal emails, the owning Google account, OAuth client IDs/secrets, refresh
> tokens, Web Store API credentials, publisher/developer IDs, signing keys, or analytics/metrics
> dumps. It ALSO covers the maintainer's **private ops / tooling** — names of personal `~/.claude`
> skills or slash commands (e.g. a feedback-triage command), your internal issue-triage workflow, or
> how you personally process reports. These are not secrets, but they don't belong in a public repo.
> Such things live ONLY in gitignored paths (`.env.chrome-webstore`, `.meta`, `metrics/`) or your
> private `~/.claude/` config — never in `AGENTS.md`, `CLAUDE.md`, `README.md`, `SECURITY.md`, `store/`, `src/`,
> tests, or commit messages. (`.meta` here is a **gitignored symlink** to off-repo private storage —
> that's what gives its contents a backup without exposing them; never commit the link, name its
> target in a tracked file, or `git add` it.) In tracked files describe features **generically** ("emails feedback to
> the developer's inbox", "a machine-readable marker") — never reference private tooling by name. The
> sole deliberate public contact is the in-app feedback address
> `studio.peach.go+open-book-reader@gmail.com` (a project alias, by design). **Scan every diff for
> personal/credential leaks AND private-ops references before committing.**
>
> **Issues, PRs, and their comments are the same public surface — and a REPORTER'S EMAIL never
> goes there.** A feedback issue filed here carries no reporter address in any form: not in an
> `<!-- reporter-email -->` marker, not inside a raw-metadata JSON block, not in a "notified X"
> comment. It stays in the gitignored `.feedback/` copy, which is what the reply tooling reads.
> An HTML comment is invisible when rendered and plain in the page source, the API, and the
> issue's **edit history** — and no API can delete a history revision, so a redaction after the
> fact leaves the original one click away. Publishing a third party's address is effectively
> permanent; treat it as unsendable, not as fixable later.

Chrome MV3 extension, two reading modes: a two-page open-book **text** reader (keyboard
page-flipping) and an **image-gallery** mode (a **Wall** masonry grid or an **Ordered** row-major
layout for sequential images, + lightbox). Reading is fully local —
no data collected, no tracking. Beyond showing the page's own pictures and videos, network requests
happen only on a user action: saving pictures or videos (a gallery download, which needs the
OPTIONAL `downloads` permission, or a gallery ZIP or an article's EPUB, which need host access to the
sites those images live on so the service worker can fetch their bytes cross-origin; each is
requested when first needed, not held at install), or a problem report the user sends through the Report page's web form.

Zero-dependency, zero-build: Chrome loads `manifest.json` + `src/` + `icons/` + `_locales/`
directly. Edit files, reload the unpacked extension. (`package.json`/`scripts/` are release tooling only — never bundled.)

## Architecture

On-demand injection — nothing runs on a page until the user invokes it (toolbar click / `Alt+B`
text / `Alt+Shift+B` images). Two deliberate exceptions, both opt-in and both riding a host grant:
sites where the user explicitly enabled per-site **auto-open** (its registered sentinel is the only
pre-gesture code; see `docs/auto-open-spec.md`), and — for users holding a host grant that covers
the shared article's site (the all-sites grant or auto-open on that site, both offered by the share
page, or a ZIP's or EPUB's grant for it) — the article a share link hands over (`openShared` in
`background.js`; see `docs/engagement.md`).

```
manifest.json        MV3: action + 2 commands + minimal perms (activeTab, scripting, storage, contextMenus)
                     + externally_connectable for ONE origin (site/read.html's "installed?" ping)
                     `name` is the ASO-tuned store title (long, keyword-bearing); `short_name`
                     ("Open Book", ≤12 chars) is what Chrome shows where space is tight —
                     toolbar, chrome://extensions. Keep it, or the store title leaks into the UI.
src/background.js    service worker — the only always-loaded script; injects the engine on gesture
src/content/
  settings.js        shared globalThis.OBR namespace + DEFAULTS + load/saveSettings (storage.sync)
  readability.js     VENDORED Mozilla Readability (Apache-2.0) — do not edit; see READABILITY-LICENSE.md
  reader.style.js    reader stylesheet as a JS string (OBR._readerCSS) — injected before reader.js
  qrcode.js          VENDORED qrcode-generator (MIT) — do not edit; the print-branding QR; see QRCODE-LICENSE.md
  turndown.js        VENDORED Turndown (MIT) — do not edit; HTML → Markdown for ⤓ Markdown; see TURNDOWN-LICENSE.md
  reader.js          TEXT mode: extract → render (Shadow DOM) → paginate (CSS columns) → navigate → print/PDF
  zip.js             minimal ZIP writer (OBR._buildZip) — the gallery's "Download as ZIP" and the EPUB
  epub.js            the article as an EPUB, pictures inside (OBR._buildEpub, OBR._epubImage) — no chrome.*,
                     no network: reader.js (saveEpub) fetches the pictures and saves the file
  gallery.js         IMAGE mode: collect images (+ plain-source videos) → Wall masonry / Ordered rows + lightbox (Shadow DOM)
  notice.js          page-level banner (OBR._notice) — the one feedback surface for when the
                     reader's own UI can't be trusted (covered / host deleted / orphaned world).
                     Pure DOM, no chrome.*, no i18n: strings arrive pre-resolved from the caller
  sentinel.js        AUTO-OPEN sentinel — the ONLY pre-gesture code, and only on sites the user
                     enabled auto-open for (registered by the SW; see docs/auto-open-spec.md)
src/options/         options page (reuses settings.js)
src/welcome.html     first-run activation page — onInstalled opens it (pin icon, shortcuts, sample article)
src/report.html      ⚠ Report page (bundled, offline) — email OR a web form; opened via the SW relay
src/blocked.html     "not available on this page" (paired blocked.js) — armed per-tab as the
                     ACTION POPUP on a blocked trigger, so the dead icon click gets an answer;
                     also opened once per profile as a tab (?first=1). Offers Report on a SOFT block
src/permission.html  optional-permission request page (paired permission.js) — SW opens it on first
                     download so the user's click can call chrome.permissions.request. The address
                     of an extension page opened in a tab or window goes into the browsing history:
                     never put a site or a page in one (blocked.html, an action popup, is not recorded)
icons/               16/32/48/128
site/                landing + privacy + uninstall survey + read.html, where every "Share this article"
                     link lands (GitHub Pages; NOT shipped in the extension)
tools/feedback-form/ Google Apps Script backend: the shared feedback collector form + bridge (NOT shipped)
```

**Injection flow** (`background.js`): on click/command, `executeScript` probes `OBR._engineLoaded`;
if absent, injects the files in order (settings, readability, reader.style, qrcode, turndown, reader,
zip, epub, gallery, notice — settings defines the namespace, reader.style supplies `OBR._readerCSS`, qrcode
supplies the print-branding QR, turndown supplies the Markdown export's converter, reader needs
`DEFAULTS`+`Readability`, zip supplies `OBR._buildZip` for the gallery's ZIP download and the EPUB,
epub supplies the EPUB export, and notice supplies `OBR._notice` for the paint check). `notice.js`
is ALSO injected on its own (`NOTICE_FILES`) on the orphaned-context path, where the engine files
would throw. Then dispatches: keyboard commands call the
explicit toggle (`OBR.toggle` / `OBR.toggleGallery`); the **toolbar icon** calls `OBR._autoToggle`,
which closes any open mode or auto-picks — gallery only when image-heavy (pictures plus
plain-source videos `>= autoGalleryMin`, default 10) AND not a real article (`_articleWordCount() < autoTextMinWords`,
default 200). Only the icon auto-picks; shortcuts honor their named mode. The prose stats are NOT
Readability — `OBR._proseStats()` (in `settings.js`, shared with the sentinel; `OBR._articleWordCount`
is its long-standing alias) counts words in prose leaf blocks (`<p>`/`<blockquote>`/`<li>`, ≥20 words
each, CJK-aware) off the live DOM, so it's cheap and robust.
**That count sees only paragraphs that are paragraphs.** An article in `<div>`s or table cells, split by
`<br>`, or in one-line paragraphs reports ZERO words. `OBR._textRun()` (`settings.js`) covers the long
ones: 400 visible words (`RUN_WORDS`) that one element holds directly make an article for the icon and for the
sentinel's Smart pick alike. **Known limit:** the same shapes under 400 words are still missed, as is a
text whose paragraphs sit in boxes of their own, or in sections under 400 words each; `tests/fixtures/div-paragraph-article.html` pins it.
**Do NOT "fix" that by adding `div` to `_proseStats`' selector or lowering `RUN_WORDS` without measuring
list pages first**: a CJK footer notice in a `<div>` clears the 80-word anchor alone, and the longest run
measured on a list page that stays closed is 222 (`docs/auto-open-spec.md` §4 step 3). A Reader or
Gallery rule is not gated at all (it opens every page it matches); only its timing uses the wide `_proseStats({ divs: true })`, which
passes list pages, so no decision may use it. See `docs/audit/sweep-2026-09-04.md` A4-1.

**Two modes, one namespace**: `reader.js` → `OBR.open/close/toggle` (`#obr-host`); `gallery.js` →
`OBR.openGallery/closeGallery/toggleGallery` (`#obr-gallery-host`). Each is a separate open Shadow
DOM; opening one closes the other; in-overlay buttons switch (🖼 in reader, 📖 in gallery).

**Rendering** (`reader.js`): Readability parses a `document.cloneNode(true)`; output renders into an
open Shadow DOM styled via Constructable Stylesheets (`adoptedStyleSheets`) so strict-CSP sites can't
block layout. Pagination = CSS multi-column: `.obr-pages` is transformed horizontally, "pages" are
columns, a "spread" is N columns-per-view (`columns`: 2/3/4, or 1 below `singlePageBelow`); the
center spine shows only for even N. Columns are set in the topbar's Aa popover.

**Deep dives live in `docs/` and load on demand — keep them OUT of this file.** This file is read
on every turn of every session, so it carries only what you can get wrong *without* opening the
relevant file: the safety rules, the map, and the cross-cutting gotchas. Detail that only matters
while editing a feature belongs beside that feature.

| area | doc |
| --- | --- |
| Text reader — pagination, vertical right-to-left text (`column-wrap`), page-turn animation, print/PDF, Markdown export, EPUB export (its pictures, its limits, what e-readers can draw), collapsible sections (`<details>`), heading chrome, emphasis and left-bar quotes kept from inline styles, progress fractions, page-scroll sync on open/close and the open spotlight, content override (selection / picker / saved pick), pieces left out by the user's rules (⊘ Remove), split article bodies, stacked stories (one read of a page that appends the next articles), tall-figure fitting, long pictures cut into page-height strips, image sizing, the picture viewer (click a picture to enlarge it), why there is no text-wrap-around-image | `docs/reader.md` |
| Image gallery — lazy hydration, Wall + Ordered layouts, lightbox, plain-source videos (why `blob:` streams are out), page-scroll sync on open/close and the open cue, avatar/noise filter, ZIP downloads | `docs/gallery.md` |
| Auto-open — the sentinel's decision ladder, permission model, registration | `docs/auto-open-spec.md` |
| Service worker — context-menu + sentinel-registration serialization, debug timing and trigger tracing | `docs/background-worker.md` |
| Welcome, colophon + rating ask, report page, feedback pipeline | `docs/engagement.md` |
| Extraction measured on real sites (`npm run sweep`), and the known gaps still open | `docs/audit/sweep-2026-09-04.md` |

## Conventions

- Plain ES (IIFE modules), no build, no deps, no bundler.
- All shared state hangs off `globalThis.OBR` so injected files and the options page share one namespace.
- Settings live in `chrome.storage.sync` under `obr_settings`, merged over `OBR.DEFAULTS` (`settings.js`).
  New setting → add to `DEFAULTS`, and (if user-tunable) to `options.html`/`options.js`.
- **Every string the extension draws goes through `OBR.t`, never `chrome.i18n.getMessage`.** The
  Options Language menu (`uiLanguage`) can pick a language other than Chrome's, which
  `chrome.i18n` cannot answer in, so `settings.js` loads that catalog itself (its "UI language"
  block). A content script gets the catalog from the worker (`obr-ui-catalog`), because reading a
  package file from a content script would take `web_accessible_resources`, which hands the file
  to every web page. The reader and gallery apply it once per page, before their overlay is
  built. A language change reaches an open page on its next load. The manifest's `__MSG_`
  strings stay in Chrome's language. `verify-locales` fails a direct `getMessage` outside
  `settings.js`, and an `OBR.UI_LOCALES` that disagrees with `_locales/`.
- **Messages run page→worker only — no content script listens for a push.** A permission prompt
  is a human pause and an MV3 worker idles out at ~30s, so the worker that opened the prompt is
  routinely dead before the answer arrives, taking the `sendResponse` channel with it. The worker
  stores NOTHING across that gap: `chrome.permissions` already holds the grant durably, and the
  page still holds its own request. So a `null` from `sendSW` on a send that can open the prompt
  (a single download, or the `askOnly` permission ask of a ZIP or an EPUB) means "ask again", never "failed" —
  `OBR.retryUntilAnswered` (`settings.js`) re-sends the same message with `noPrompt`,
  which makes the worker answer from permission state and never open a second popup, replying
  `{pending:true}` until the grant lands. The pictures then travel ONE PER MESSAGE (`OBR.fetchPictures`) with
  `noPrompt` (Chrome refuses an extension message over 64 MiB), so a `null` on one of those is
  that picture failing, never a wait. Keep it one-directional: a worker→page result channel
  needs de-duplication against the live one, and every retry instead arrives with a live `sender`,
  which is what the same-host fetch exemption is derived from.
- Double-injection guards: `reader.js` via `OBR._engineLoaded`, `gallery.js` via
  `OBR._galleryLoaded`, `sentinel.js` via `OBR._sentinelLoaded` (its re-arm entry point for the
  enable flow is `OBR._sentinelArm` — the IIFE won't re-run on a re-enable).

## Dev workflow

1. `chrome://extensions` → Developer mode → Load unpacked → select this folder.
2. On any article, click the toolbar icon or press `Alt+B`.
3. After editing: reload the extension card, **then also reload the web page**. `background.js`
   changes need the extension reload; content-script changes (`settings.js`/`reader.js`/`gallery.js`)
   need a page reload — reloading the extension does NOT re-inject into open tabs, and the
   `_engineLoaded` guard skips re-injection. Stale content scripts are the usual "my change didn't
   apply" cause.

No lint config. Final visual verification is manual in the browser.

**Debug timing — "why is opening slow?"** `OBR.debugTiming(true)` (easiest from the Options page
console, where `OBR` is in the main world) turns on per-phase timing in the reader/gallery plus
service-worker trigger tracing — the answer to "did my click even reach the worker?". LOCAL-only
and off by default: the flag lives in `chrome.storage.local`, is never synced, and nothing is ever
sent anywhere — keep it that way, shipping numbers off-device would flip the "collects nothing"
Web Store disclosure. Full reference: `docs/background-worker.md`.

## Tests

Playwright loads the unpacked extension into real Chromium (`tests/fixtures.js`) and drives it against
fixtures served by `tests/server.js`.

```
npm test                                       # all integration + packaging tests (headless)
npm run test:headed                            # visible browser
npx playwright test reader.spec.js -g "flips"  # subset
npx playwright install chromium                # first run only
sudo apt-get install fonts-noto-cjk            # Linux only: vertical.spec.js needs a CJK font with vertical metrics (CI installs it)
```

**On a Mac, run at most 2 tests at a time** (`--workers=2`), and never two runs at once. Nearly every
test starts its own browser, and even a headless one connects to WindowServer; starting too many too
quickly can make macOS log the user out.

- `extension-load.spec.js` — loads, SW registers, shipped manifest correct; plus a real-SW test that
  `chrome.downloads` works and the SW fetches cross-origin via `host_permissions`.
- `reader.spec.js` — text engine: extraction, Shadow render, pagination, flipping, Home/End, theme,
  font size, progress/resume, page-scroll sync on open/close, close/toggle, settings persistence,
  the double-injection guard, a shared link's open waiting for a page that draws its article late, one story of a page that stacks several, the picture viewer, long pictures cut into strips, collapsible
  sections opened with their levels kept, the letter shortcuts, the picker from the keyboard, emphasis and left-bar quotes kept from inline styles, video and audio
  under page turns (inert turn clones, pause on turn/close, fullscreen keys).
- `remove.spec.js` — ⊘ Remove: what each kind of rule takes out of an article, the menu on the page and its
  counts, a rule reaching the site's next article, showing and undoing what was removed, exports, a
  selection and a saved pick, keyboard only. The Options list is in `options.spec.js`.
- `epub.spec.js` — ⤓ EPUB end to end, reading the saved file back with `unzip` and an XML parser: files,
  metadata and contents list, what the text keeps, every picture format out as a plain JPEG or PNG within
  the size cap, refused and broken pictures counted, a picture host that refuses the worker (and the
  limits on asking it from the page), inline drawings that hold pictures from elsewhere, a book under
  way when the reader closes, right-to-left articles, a page opened from a file, a picked block, the
  file name. It does not run EPUBCheck, which needs Java; do that by hand on a saved file
  after changing `epub.js` (`docs/reader.md`, "Save as EPUB").
- `gallery.spec.js` — image engine: collection + tiny-image filter, masonry, lightbox, download/ZIP
  (stubbed SW), plain-source videos (still tiles, the in-grid player and what starting one does to the others, big-view playback, Space, slideshow, ZIP skip), mode switching, full screen across both modes (the Fullscreen API stood in for — headless refuses it), the bar that gets out of the way in a window and in full screen, page-scroll sync on open/close and the open cue, the shipped auto-mode defaults, the auto-pick never landing on an empty image mode, and `_buildZip`'s bytes read back
  by real archive parsers.
- `gallery-play.spec.js` — videos one after another: the grid's "Play N videos" run (order, a missing
  file, the scroll into view, what ends it, a relayout under it), the big view's Auto-next and its
  next / previous video buttons, the grid's Pictures only / Videos only buttons, looping clips, the one
  speed / volume / mute for every video, and the toolbar icon's count.
- `auto-open.spec.js` — the sentinel's decision ladder end-to-end (content gates, metadata veto,
  image mode under Smart pick only with pictures that load, what Smart pick takes for an article or a picture page, pages routed by the hash,
  suppression + SPA re-arm, enable-time chip, the reader status pill's auto-open state and Stop, no chip left after a close, the console line that says why a page did not open, the note and icon mark of a page left closed, suppress integration) plus the pure rule
  helpers; the SW-side registration sync is covered in `extension-load.spec.js` with a stubbed
  grant check, and so is the `obr-auto-open` handler; the native permission prompt is
  manual-verified per `docs/auto-open-spec.md` §10.
- `cross-tab.spec.js` — writes from two tabs and the worker at the same moment: settings, finished
  articles, usage counts and the rating prompt lose nothing, private activity stays out, and a rule
  turned on while another is being released re-checks its grant.
- `options.spec.js` — options page (real extension context): the how-to-use guide, trigger + shortcut
  docs, native `<details>` collapse, first-run open.
- `language.spec.js` — the Options Language menu: the card and its choices, a pick redrawing the
  options page, the context menu and the toolbar title at once, switching back to Follow Chrome,
  other settings kept, the reader drawn in the chosen language (its catalog handed over by the
  real worker), the loader matching `chrome.i18n.getMessage` on every en message, and Follow
  Chrome on a real Hong Kong browser (it launches its own, with `AppleLanguages` set for that
  launch on macOS).
- `vertical.spec.js` — vertical right-to-left text on a synthetic Chinese article: off by default,
  which mixed articles count as Chinese, text at the largest size in both directions,
  the swapped keys and edge bands, no line box across a page edge, captioned / wide pictures
  standing upright in the flow and shrinking into the room left on a page (never under 35% of its
  width, else the next page at full size), tables on horizontal pages of their own, long-picture
  strips on consecutive pages, upright
  digit runs, curly quotes drawn as corner brackets, the V and H keys, a picture inside a list item, a click beside a strip, the page scroll on close,
  an English article staying horizontal, place kept across a toggle, the no-`column-wrap`
  fallback, and the welcome page's one-time card (UI language stubbed).
- `reader-touch.spec.js` — the reader on a phone, and the **only** spec that drives the reader by
  touch (412x915, `hasTouch`): single-column layout, edge taps both directions, the
  centre band toggling the chrome, the footer hint swap, the picture viewer's tap bands, and that
  the toolbar still auto-hides after a toolbar button is tapped. It is the one place the mouse-compatibility-event gating is
  pinned — see `docs/reader.md` → Input model.
- `silent-failure.spec.js` — the reader opened but is not what the user sees: a z-index fight (both
  orderings), a host the page's own re-render deleted, an iframe, and the banner's replace-not-stack
  behaviour. These are the failures that look identical to a dead extension.
- `packaging.spec.js` — `npm run package` zips only the allowlist, leaks no dev files.
- `deploy-to-store.spec.js` — the release client against a stubbed Web Store V2 API (Node, no
  browser): upload then submit, async uploads waited out and bounded, upload-only mode, no
  automatic retry of a write, and the real CLI's exit codes, labels and redaction.
- `settings-storage.spec.js` — `settings.js` in a VM realm with a synthetic `chrome.storage`
  (Node, no browser): a failed read leaves saved positions, picks and totals intact.
- `uninstall-survey.spec.js` — `site/uninstall.html`: what the form POSTs. The stamped page
  (`#url=`) is sent only for a site reason and only with "Report the problem site" checked; a
  stamp of the welcome page's sample article is never prefilled and sends `sampleOnly` instead
  (the sample URL is read from `src/welcome.html`, so the two copies cannot drift).
- `landing.spec.js` — `site/index.html`, where every Share invite points: `?ref=share-<surface>`
  becomes store UTM tags on Add to Chrome (and nothing else does), and the link-preview image exists.
  Also `site/read.html`, where every "Share this article" link lands: its states, the crafted-title
  and non-http guards, the 404 page's fallback to the article when the read page is missing, and
  the real install check end to end (ask first; countdown → article; opted in → the page goes there
  and the worker opens the reader as a `'shared'` open, only on that article; "Always open <site>"
  turns on auto-open for the site named by the address, never by the title) — the page is ROUTED to
  the production origin with the unpacked build's extension id swapped in, since
  `externally_connectable` answers only that origin and only the store id is in the file.
- **The suite shells out to `unzip`** (`packaging.spec.js` for `dist.zip`, `gallery.spec.js` for
  `OBR._buildZip`'s bytes, `epub.spec.js` for a saved book). **Extracting and listing are different oracles — the ZIP test needs
  both.** A STORE entry extracts from its LOCAL header, so `unzip -t`/`-p`/`-x` are clean on an
  archive whose CENTRAL-directory sizes are wrong; `unzip -Z` lists FROM the central directory and
  shows them. Neither half is redundant, and no second tool is needed — the difference is which
  subcommand you ask.
- **Harness caveat**: headless Playwright can't click the real toolbar icon (no `activeTab`), so tests
  inject the content scripts the same way/order as `background.js` and exercise the unmodified engine;
  only the ~2 lines of gesture→inject wiring are uncovered. `chrome.storage.sync` is shimmed in-page.
- **Two macOS-only harness hangs, both handled in `tests/fixtures.js` — don't re-diagnose them, and don't
  "fix" them by reinstalling browsers or moving Playwright versions (Linux CI is green on the same one).**
  (1) `Tearing down "context" exceeded the test timeout` on EVERY test: Chromium ignores Playwright's
  graceful SIGTERM and never exits (reproduced with a bare `spawn` + kill, across three bundled builds —
  it dies only on SIGKILL), so `context.close()` never settles. The fixture bounds the close, then
  hard-kills by the context's unique `--user-data-dir`. (2) A bare 30s timeout with no stack in any test
  taking the `serviceWorker` fixture: evaluating in an MV3 worker Chrome hasn't started does not throw,
  it HANGS forever. The fixture starts the worker first (load a page in the extension's own origin,
  fire one throwaway evaluate, load again) and only hands it over once it answers.

`npm run test:manual` (`tests/manual-site-proxy.mjs`) runs the real engine against real-site DOM: it
fetches a page server-side, strips CSP + its `<script>` tags (freezing the SSR DOM), injects
`<base href>`, and appends the content scripts. Visit `http://127.0.0.1:8347/read?u=<encoded URL>` and
call `OBR.toggle()` / `OBR.toggleGallery()` from the console. (Doesn't drive live lazy-hydration; a
no-SSR / paywalled page returns an empty snapshot — not a bug.)

## Publishing

```
npm run package          # zip the allowlist (manifest.json + icons/ + src/ + _locales/) → dist.zip
npm run deploy           # upload via Web Store API (publishes unless AUTO_PUBLISH=false)
npm run bump -- minor    # bump manifest+package version in lock-step, commit + tag vX.Y.Z
npm run screenshots      # store images + the 1280x720 video thumbnails → store-assets/ (gitignored)
npm run promo            # promo video + flip mp4/gif, from ONE recording → store-assets/
npm run ranking          # store-search rank per keyword/locale → metrics/ (gitignored)
```

- **Marketing-asset capture** (`npm run screenshots` / `npm run promo`) drives the REAL unpacked
  extension through Playwright — never a mockup. Both share `scripts/lib/capture-harness.mjs`;
  get the page from its `preparePage(ctx)` and never build one by hand, because that is what
  applies the `chrome.storage` **and `chrome.i18n`** shims. Without the i18n shim the injected
  main-world scripts have no `chrome.i18n`, so `OBR.t()` echoes the raw key and any asset
  showing the reader's toolbar renders `readerBtnPickLabel` / `readerPageIndicator` as visible
  text — it has already shipped that way once. `npm run promo` cuts all three video artifacts
  out of a single recording, so the storyboard's forward-then-back flips are also what makes
  the GIF loop seamlessly; don't split them back apart.

- **Measuring an ASO/title change** → `npm run ranking` before and after, and read
  `scripts/check-store-ranking.mjs`'s header first. It documents the trap that already cost
  one bogus "we're absent from search" conclusion: parse rank from `data-item-id`, never from
  the result URL (our slug contains `%E2%80%94`, the encoded em dash, which naive character
  classes silently skip), and always cross-check the raw body for the extension id — a parser
  that yields empty on an unmatched shape looks exactly like a genuine absence. The script
  fails loudly on that mismatch instead of reporting a clean zero.

- **Tag-driven CI release** (`.github/workflows/release.yml`): `npm run bump -- minor` (or
  `patch`/`major`/`X.Y.Z`), then `git push origin master`, wait for that push's `ci.yml` run to pass
  (`gh run watch <id> --exit-status`, `<id>` from `gh run list --workflow ci.yml --commit "$(git rev-parse HEAD)"`),
  then `git push origin vX.Y.Z`: a tag pushed onto a red master burns
  its version, since the tag ruleset below forbids moving it. Pushing a `v*` tag runs the suite, packages,
  uploads, and submits for review (`AUTO_PUBLISH='true'`) — the pushed tag is the release gesture; the
  version goes live once Google's review passes. The store rejects any non-incremented version, so the
  bump is mandatory; `bump-version.mjs` is its single source (don't hand-edit the two version fields).
  CI re-verifies the tag matches `manifest.json`. Repo secrets:
  `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, and
  `CHROME_REFRESH_TOKEN`. The V2 publisher ID belongs in private configuration alongside credentials.
- **A tag push runs the workflow file from THAT TAG's tree, not from `master`.** So a guard added to
  `release.yml` today protects nothing on an older tag that gets re-pushed or moved — every existing
  `v*` tag carries its own copy of the workflow as it was when that tag was cut. Consequence: before
  moving or re-pushing any `v*` tag, `gh workflow disable "Release to Chrome Web Store"` first (and
  re-enable after); editing `master`'s workflow is not a substitute. `master` is also protected by two
  zero-bypass rulesets (`deletion` + `non_fast_forward`) on the default branch and on `refs/tags/v*`.
- **Local deploy** uses `.env.chrome-webstore` (gitignored; copy from `.env.chrome-webstore.example`,
  then `npm run get-token`). Local keeps `AUTO_PUBLISH=false`; only CI publishes.
- **Publisher + release account** (the source of a long 1.1.0 release outage): this extension is published
  under a Chrome Web Store **group publisher**, so the `CHROME_REFRESH_TOKEN` secret must be minted
  (`npm run get-token`, which now forces the account chooser) signed in as the specific **group-member
  account that owns the publisher** — a token from any other account *authenticates fine but the Web Store
  upload 403s* (the OAuth client's GCP project is irrelevant; only the consenting account decides access).
  The exact publisher + owning account are in `.meta/portfolio.json` (gitignored — deliberately kept out
  of this public repo, per RULE #1). A deploy that fails with `<operation> failed (HTTP 403): …` is
  usually this. A wrong `CHROME_PUBLISHER_ID` also fails at that step (which status the live API
  returns for it is unverified). An expired or revoked refresh token stops earlier:
  `deploy-to-store.js` checks the token before any upload and prints `OAuth token invalid: …`.
  Confirm V2 access with `GET /v2/publishers/<publisher-id>/items/<id>:fetchStatus` (200 = access). The
  full publish runbook is kept in the maintainer's private `~/.claude` config, not this repo.
- **Packaging is allowlist-based** (`SHIP_FILES`/`SHIP_DIRS` in `package-extension.js`): only
  `manifest.json`, `icons/`, `src/`, `_locales/` ship — dev files can't leak. `_locales/` is
  load-bearing, not optional: every `__MSG_*__` in the manifest (name, description, command
  descriptions) resolves from it, so the store title/summary are PACKAGE data — there is no
  dashboard field for them and only a release can change them. `READABILITY-LICENSE.md`,
  `QRCODE-LICENSE.md` and `TURNDOWN-LICENSE.md` ship too (all live under `src/content/`, and the
  licenses require the notice beside the vendored code).
- **Privacy-practices gate**: adding a new permission blocks `publish` until you write its
  justification in the Developer Dashboard (the API can't set it) — the API fails with
  `400 "publish condition not met ... Privacy practices tab"`. Fill it BEFORE pushing a tag that adds
  a permission.
- **Listing copy + IDs**: `.meta/LISTING.md` (gitignored — kept out of this public repo per RULE #1;
  source of truth to paste from), with the localized detailed descriptions in `.meta/listings/<lang>.txt`. Public site (landing +
  privacy): `site/`, auto-deployed to GitHub Pages on push to `master` via `.github/workflows/pages.yml`
  → https://openbook.peach-studio.com/. The custom domain is a repo **Settings → Pages** field, NOT a
  `CNAME` file — a workflow-published site ignores that file entirely. It serves the repo at the DOMAIN
  ROOT, so root-absolute paths in `site/` are `/…`, never `/open-book-reader/…`; the old `github.io`
  URL 301s here. Host the privacy policy publicly; note that rendered
  article media still load from the sites they live on, though reading sends nothing to the developer.

## Gotchas

These are the CROSS-CUTTING ones — the rules you can break without ever opening the file they
belong to. Feature-local gotchas live with their feature in `docs/` (see the table above).

- **Host grants: everything is per-origin, and NEVER trust `permissions.remove`.** Auto-open
  requests a per-site PAIR (`originsForRule` → `*://host/*` + `*://www.host/*`); a ZIP or an EPUB
  requests the origins its images actually live on (`permsFor(msg)` off `msg.urls`). `<all_urls>`
  is reachable ONLY through two explicit asks: the ZIP or EPUB popup's "Allow all sites instead", and the
  share landing page's opt-in "Always open shared links in reading mode" (`reason=shared-links`;
  holding the grant IS the opt-in, so revoking it turns that off) — it used to be what every ZIP
  silently asked for, which is the bug this design replaced. It still matters because a
  broad grant COVERS every pair: once held, `permissions.contains(anyPair)` is true for every site,
  which is why the options **Site access** card is driven by `permissions.getAll()` (ground truth,
  one honest broad row) rather than by testing each rule (N falsely-granted rows), why per-site rows
  then read "Redundant", and why the Auto-open checkbox skips requesting at all (`broadGrantHeld`) —
  asking anyway made Chrome record a redundant per-site entry beside "All sites". Two
  consequences that have already bitten: (1) `remove()` resolves `true` even for origins that were
  NEVER granted, and cannot carve a per-site hole out of `<all_urls>` — so **always re-check
  `contains()` afterwards** and report only that (`OBR.revokeOrigins` in `settings.js`; the SW's similar
  "contains is authoritative here" note is about the request-WAITER path, not `remove`); (2) origins are HOST-scoped, so `host/blog/*` and `host/forum/*` share ONE grant —
  releasing on behalf of one silently pauses the other while its checkbox still reads "on".
  Shared definitions in `settings.js` settle both, and every caller MUST use them:
  `OBR.autoRuleOrigins(rules)` (the union the sentinel registration reads),
  `OBR.releasableOrigins(rule, remaining)` (`[]` = keep the grant; a `*://*.host/*` grant stays
  while a narrower auto rule under it still runs on it), and the ONE owner of handing access
  back, `OBR.releaseRuleChange(before, after)`. Every site-rule write calls that last one once
  the write has landed: in Options through `persistRules` (checkbox, delete, rename, mode, add)
  and Reset to defaults, in the worker through `writeRules` (the context menu's Clear rule and
  "Stop auto-opening", Configure default, and the Stop in the reader's status pill or the gallery's chip, which RELAYS via
  `obr-stop-auto` because a content script cannot call `permissions.remove`). A new rule writer
  goes through one of the two, never straight to `updateSettings`. Two writers stay direct, and
  why: `OBR.storeAutoRule` only ever turns auto-open ON (nothing to give back), and
  `_stopAutoHere`'s local fallback runs only in the test harness, which has a store and no
  worker. `permissions.remove` needs
  no user gesture, so the worker releases directly. A ZIP or an EPUB asks for `*://host/*` per
  image host, the same string as half a rule's pair, so any release also takes back such a
  grant for images on that host.
  A revoked auto rule KEEPS its `auto` flag on purpose — the sentinel re-arms if the grant returns,
  so the UI shows a paused line and never silently unchecks the box.

- **Never tell users to uninstall + reinstall to clear the chrome://extensions site list.** It's the
  only thing that clears it, and it is not worth it: uninstalling wipes `chrome.storage.local` (every
  saved reading position, `obr_positions` — sync data may return, progress does not) and fires
  `setUninstallURL`, dropping the user into the uninstall survey and polluting the feedback pipeline
  with fake churn. The listed row grants no access — a toggle-off entry is Chrome's history, not a
  permission. The Site access hint says exactly that so nobody reaches for the nuke; keep it. (Fine
  to explain the mechanic to someone who explicitly asks in a support reply — never ship it as UI advice.)

- **Incognito is SPANNING — one worker, one storage — so never write a reading trace there.**
  The manifest declares no `incognito` key, so Chrome's default `"spanning"` applies: a SINGLE
  service worker and a SINGLE `chrome.storage` serve normal and incognito windows alike (`"split"`
  would give incognito its own worker + ephemeral storage, but it is opt-in and we don't take it).
  Consequences: `swAge`/`boot` readings pool across both window types; and a content script CANNOT
  tell which kind of tab it is in — only the SW can, via `tab.incognito`, which it passes into the
  dispatch to set `OBR._incognito`. That flag gates `skipPassiveWrite()` in `settings.js`, which
  makes `savePosition` / `addReadingTime` / `markPositionFinished` / `bumpLifetime` / `bumpUsage`
  no-ops. Without it, reading in incognito persisted `obr_positions` — which stores
  **page addresses (`OBR.positionKey`), i.e. browsing history** — plus lifetime/usage totals into `storage.local`,
  which OUTLIVES the incognito session: a durable on-disk trace of private browsing, against the
  whole point. Reads still work (resuming a position saved earlier creates no new trace) and
  DELIBERATE writes (theme, font, saved picks, dismissing the rating ask) still persist — only the
  automatic "what you were reading" bookkeeping is suppressed. Keep any NEW passive per-page write
  behind `skipPassiveWrite()`. Note the extension must also be explicitly enabled in incognito by
  the user; when it isn't, no trigger reaches the worker at all (the trace shows NO `trigger:` line).

- **Do NOT add the `tabs` permission.** The restricted-page guard reads `tab.url` and works without it:
  executing a keyboard shortcut grants `activeTab`, which makes `tab.url` available via
  `chrome.tabs.query`. Adding `tabs` broadens permissions for nothing and is a Web Store review flag.

- Prose counting (`OBR._proseStats`/`_countWords`) lives in **settings.js**, shared by the reader,
  the gallery's `_autoToggle`, AND the sentinel — one implementation so the verdicts agree (the
  sentinel's `{ divs: true }` only times a Reader/Gallery open; see the known limit). It
  touches the DOM at call time only: settings.js is `importScripts`'d into the SW, where a
  top-level DOM access would kill worker registration.

- `readability.js`, `qrcode.js` and `turndown.js` are third-party vendored code — keep them pristine; fixes go upstream.

- `reader.js` injects `article.content` via `innerHTML` into the Shadow DOM (and the print iframe).
  Vendored Readability is NOT a sanitizer (it keeps e.g. `<img onerror>`), so EVERY content path —
  the Readability pass in `parseBaseDoc` and the `rawFallback` for picked/selected subtrees — runs its
  HTML through `sanitizeContentHTML` (drops `<script>`/`<style>`/`<noscript>`/`<iframe>`/`<form>`
  wholesale — `<iframe>`/`<form>` guard against clickjacking/phishing inside the trusted reader
  overlay — plus all inline `on*` handlers, `srcdoc`, and `javascript:` URLs on
  `href`/`src`/`xlink:href`/`action`/`formaction`) before it becomes `article.content`.
  `escapeHTML` covers title/byline only.

- **The reader's shadow root must stay OPEN — the browser's built-in translator depends on it.**
  Chrome's page translation descends into an open shadow root and rewrites the reader's text in
  place, so a non-English reader can translate an article *while the reader is showing it*
  (verified on desktop Chrome; a closed root is untested and switching to one would be a
  user-visible behaviour change, not an implementation detail). `OBR.makeShadowHost` opens every
  host — reader, gallery, both chips — and nothing may quietly pass `{ mode: 'closed' }`. This is
  invisible in our own signals: nobody files a bug saying translation stopped working, they
  uninstall.

- **An extension reload ORPHANS this page's engine, and the worker cannot see it.** The old
  overlay stays on screen and fully interactive while every `chrome.*` in that world throws
  ("Extension context invalidated"); a click on it never reaches the service worker, so
  background.js's own orphan probe — which only runs on a fresh trigger — is blind to it. Detection
  therefore lives in the page: `OBR._ctxDead()` (settings.js; `died` requires having `lived`, so it
  is inert in the Playwright harness and the manual site proxy, which never had a context) guards
  **four doors** — `open()`, a capture-phase click listener on each host, each engine's `keydown`,
  and a 3s `watchCtx` interval — and `OBR._ctxLost(teardown)` retires the overlay and draws the
  banner. Guard the DOORS, never the individual `chrome.*` calls: that list has no end, and nothing
  behind a door runs unless a door opens. Three rules hold the design together: each engine's
  `hardTeardown()` must stay free of `chrome.*` (the normal `close()` flushes state through
  `chrome.storage`, which is exactly what is broken); the teardown runs on EVERY retire while only
  the console warn is once-per-page (guarding the teardown behind that flag stranded a second
  overlay on screen, unclosable, on a scroll-locked page); and the banner's strings are snapshotted
  at injection into `OBR._deadStrings`, because `OBR.t` cannot run once the context is dead.
- Listeners (`keydown` capture, `resize`) attach once at injection and persist for the tab's lifetime;
  `close()` only hides the host (inert when `!active`). Don't add re-attach logic without also handling
  the double-injection guard.

- **NEVER put a backtick in `reader.style.js` — the whole stylesheet is one JS template literal.**
  `OBR._readerCSS()` returns the entire reader CSS as a backticked string, so a stray backtick
  inside a *CSS comment* (writing a property or attribute name in prose) closes the string early
  and the file dies with `SyntaxError: Invalid or unexpected token`. The symptom is remote from the
  cause: the file simply never defines `_readerCSS`, and the reader throws
  `OBR._readerCSS is not a function` from `applyStylesheet()`. This has bitten three times — write
  such names as plain words (`the style attribute`, `minus-3em`), never quoted with backticks.
  Guarded by the `every shipped script parses` test in `packaging.spec.js`, which is the fast-fail
  nothing else in the suite provided. It parses each file with `new vm.Script`, NOT `node --check`:
  package.json is `"type": "module"`, so `node --check` would apply the ESM goal to files that ship
  as CLASSIC scripts (wrong goal, wrong answer in both directions). It walks the `src/` filesystem
  rather than `git ls-files`, so a newly added, not-yet-staged script is covered too.
