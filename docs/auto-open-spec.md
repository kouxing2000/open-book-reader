# Auto-open — spec & implementation plan

Status: IMPLEMENTED (2026-07-16) — kept as the design record (decisions + rationale);
the living architecture summary is §0 below, tests in `tests/auto-open.spec.js`.
Shipped in 1.6.0. The permission-release behaviour below (2026-07) ships in v1.7.0:
its §10 items 5b/5c and the dashboard privacy-tab update (§9) gated that release.

## 0. As-built summary

> AUTHORITATIVE for what the code does today. Sections 1-12 below are the original
> design doc — still the reference for *why*, but written before implementation.

**Auto-open — per-site, opt-in, strict for Smart pick** (`sentinel.js` + `background.js`; full spec:
§1-12 below). A `siteRules` entry may carry `auto: true`: the SW then keeps ONE
registered content script (`syncSentinelRegistration()`, id `obr-sentinel`, `js:
[settings.js, sentinel.js]`, `persistAcrossSessions`, matches = union of `originsForRule()` over
auto rules filtered by `permissions.contains`) so pages on that site open with zero clicks: under a
Reader or Gallery rule every matching page, under Smart pick only content pages (forum topics, manga
chapters) while list/search pages stay untouched. The sentinel runs a
**strict-bias ladder** (strict for Smart pick) on every probe of a settle window (document_idle + ~1s/2.5s/5s, re-armed on
SPA URL change via popstate/hashchange + a MutationObserver href compare): (0) suppression set +
visibility + no-live-overlay check → (1) `matchSiteRuleEx` must return a rule with `auto:true` → a **Reader or Gallery** rule
opens its mode on every matching page, list pages included, with no veto: the content checks
below only time the open (the first probe where either check passes, the prose check here
counting with `_proseStats({divs:true})` so a post kept in one `<div>` split by `<br>` opens at
once; else the last probe; no probe opens while a text box has focus — outcome `typing`,
retried until the last probe, where it is final). **Smart pick**
goes on to (2) JSON-LD **list-type veto** (`CollectionPage`/`ItemList`/`SearchResultsPage`/`ProfilePage`,
TOP-LEVEL nodes only — types nested under `itemListElement`/`item` never count, or Google's
carousel markup on category pages would neuter the veto; exact `@type` equality only, else
`BreadcrumbList` — schema.org's ItemList subtype on every news article — vetoes the web; an
article-ish top-level type alongside suspends the veto but NEVER lowers thresholds; `og:type` has
no role) → (3) content gate (§4 step 3: an article, by one long paragraph or one long stretch of text;
else, on a page without much prose, at least `autoGalleryMin` pictures by the toolbar icon's own count,
where the gallery has the last word: `docs/gallery.md`, "The auto-pick must not land on nothing"). Pass → `obr-auto-open` message → the SW **re-validates
against fresh settings** (never trusts page state) → `invokeReader(…, {auto:true})` →
`OBR.open({trigger:'auto'})`, which says so in the reader's status pill (the gallery: the
"Auto-opened" chip, `OBR._showAutoChip`, its own shadow host); their Stop clears only the `auto`
flag. A **user-initiated** `close()` (Esc/✕/
toolbar) records `OBR._autoPageKey()`, `origin+pathname+search` (query matters: phpBB routes every topic through one
pathname) plus a hash that is a path (`#/post/7`), into the shared in-page `OBR._autoSuppressed` set, and an in-place address rewrite
(`replaceState`) carries it to the new address (§3.2); internal closes (mode switch, cross-close) pass
`{suppress:false}`. **Permissions: zero manifest delta** — per-origin
`permissions.request` subsets of the already-optional `<all_urls>`; `originsForRule` → `[]` means
"can't auto-open" (load-bearing: one invalid pattern rejects the whole registration; valid-but-
ungranted patterns register fine and silently never inject). The enable flow (context-menu
`obr-rule-auto` → permission popup with `reason=auto-open`, or the options checkbox) also
`executeScript`s the sentinel into the CURRENT tab — registration only affects future document
loads, the SPA gap — and re-arms with a one-shot flag: a page that opens (any page under a Reader or
Gallery rule, a qualifying one under Smart pick) opens through the normal path; one that does not
(a list page or one whose pictures do not load, under Smart pick, or a text box in focus) shows an
"Auto-open is on" confirmation chip.

## 1. Problem

Reading a forum / manga / webtoon site means invoking the reader on *every* topic page —
dozens of gestures per session. The extension already remembers per-site *how* to read
(`siteRules` pick the mode, `obr_gallery` remembers layout, `obr_picks` remembers the content
block), but never *that* the user reads there. Users want: on a site I chose, list pages stay
untouched, content pages enter reading mode with zero clicks. (That is the Smart pick case; a
site set to Reader or Gallery opens every matching page, §2.)

## 2. Goals / non-goals

Goals
- Per-site **opt-in** auto-open. A **Reader or Gallery** rule opens that mode on every page
  it matches: the user picked the view, and the extension never overrides it (product decision).
  A **Smart pick** rule opens only pages that pass a readability gate; pages that don't (forum
  indexes, search results) stay closed, and say so without covering anything (§3.3).
- **Strict bias (product decision), for Smart pick**: a missed auto-open (false negative) is
  always preferable to a wrong one (false positive) — a miss costs one manual click; a wrong
  open costs trust in the feature. Every ambiguity in the gate resolves toward NOT opening,
  and no signal may ever *lower* the content thresholds.
- Zero config for the common case: under Smart pick the content heuristic discriminates list
  vs topic; path globs remain the power-user override (already supported by `siteRules`).
- Instant, obvious escape: Esc closes; the reader's status pill (the gallery: its chip) offers
  "stop auto-opening here"; a closed page is never
  re-opened in the same page session.
- No install-time permission changes; no new data collection (story stays "fully local").

Non-goals (explicitly rejected or deferred)
- **Countdown timer before opening** — rejected. Opening the reader is instantly reversible
  (`close()` just hides the host and restores scroll), so the right pattern is act-instantly /
  undo-instantly. A 3s countdown makes auto slower than a manual click on the 95% of pages
  where it is right.
- **Floating action button (FAB)** — deferred. It costs the same permission + injection
  machinery as auto-open but only relocates a click the toolbar icon already provides. May
  return later as the "heuristic unsure" middle behavior.
- Global (all-sites) auto-open — never. Auto is per-site opt-in only.
- Learned path suggestions ("you always open the reader on /t/* — automate?") — v2.
- Telemetry of any kind.

## 3. UX spec

### 3.1 Enabling
- **Context menu** (primary): a new `Auto-open on this site` item in the existing
  `obr-open` submenu, after the `Configure Default` submenu (which holds the per-site
  default-view rule items — formerly the flat "Always open as..." rows). Click →
  1. if the origin permission is missing, run the existing permission-popup flow
     (`src/permission.html`) requesting just this site's origins;
  2. on grant, upsert the site rule with `auto: true` (mode = the rule's existing mode, else
     `auto`) — `OBR.storeAutoRule`. The permission page for this host is the ONLY writer after
     its prompt: the worker that asked routinely dies while the prompt is up, and a worker write
     would turn a failed page save followed by Cancel into a rule the user declined. The worker
     only reads storage back and continues when the page's rule is there. It writes the rule
     itself in two cases: the grant was already held (no prompt), or the access came from a
     different popup its request was queued behind (an all-sites grant from a ZIP or
     shared-links prompt), which never writes this host's rule. Step 3 has no backup: when that worker is gone, the tab is armed
     only by its next load;
  3. `executeScript` the sentinel files into the **current tab** — registration only
     affects future document loads, so on an SPA forum the enabling tab would otherwise
     stay sentinel-less (no auto-open on the very next topic click) until a full reload.
     The sentinel's `OBR._sentinelLoaded` guard makes this safe, and its normal ladder (§4)
     decides the immediate experience: a page that opens (any page under a Reader or Gallery
     rule; under Smart pick, the topic the user enabled from) auto-opens through the standard
     path; one that does not (a list page under Smart pick; under a Reader or Gallery rule, a
     text box in focus at the last probe; under any rule, a suppressed page, an open overlay)
     shows a transient confirmation chip — `Auto-open enabled for <host>` — once the probes
     exhaust (instead of §3.3's note). Under Smart pick,
     unconditionally opening here would be the exact false positive the ladder exists to
     prevent, while a silent no-op would read as breakage. (The enable flow sets a one-shot `OBR._justEnabled` flag ahead of
     `sentinel.js`, so ordinary registered loads never show the chip. Other already-open
     tabs of the site stay sentinel-less until their next reload — accepted for MVP; a
     `chrome.tabs.query({ url: originsForRule(...) })` sweep could cover them — it works
     without the `tabs` permission once the origin is granted — but verify that in the
     harness before adopting it.)
- **Share page** (`site/read.html`): a friend opening a shared link can choose "Always open
  <site> in reading mode" for the article's site. The worker runs the context menu's flow
  (`enableAutoOpen`) with no tab, so step 3 is skipped: the share page itself gets no sentinel.
  The article then opens through the share hand-off (`openShared`), or through the newly
  registered sentinel's ladder when that gets there first; the reader's `active || opening`
  guard and the sentinel's overlay-open check make a second open of the same view a no-op. A
  site whose rule already exists keeps its mode: where that picks the gallery, the hand-off
  (text) and the sentinel (gallery) each close the other's view, so whichever opens last wins
  on the shared article (a gallery opened while the hand-off still waits for the text ends that
  wait), and later visits auto-open galleries.
- **Options page**: the site-rules table gains an `Auto` checkbox per rule (and on the
  add-rule row). Checking it calls `chrome.permissions.request` directly (extension page +
  click = valid gesture); a denied prompt reverts the checkbox. This is where **path-scoped**
  auto rules are authored (`forum.example.com/t/*`).
- The existing `Clear rule for this site` context item and the options-page remove button
  already delete the whole rule, which drops the auto flag with it.

### 3.2 Behavior on an enabled site
- Page loads (or SPA-navigates) → the sentinel evaluates the decision ladder (§4). If it
  passes, the page opens in the resolved mode **immediately** — no countdown. The one wait:
  a Reader or Gallery page that neither content check can read opens on the last probe,
  about 5s in.
- On auto-open, the reader's **status pill** reads `Opened automatically — Esc closes` for the
  whole open, with `[Stop auto-opening on this site]` in its menu. It sits in the blank band
  under the text, so it covers nothing (`docs/reader.md`, status pill). The gallery shows a
  **chip** (~6s, dismissible) on open instead. **Closing either mode takes the auto-open chip down
  with it, and shows none of its own (product decision): the page is the user's again.** Stop is
  then in the right-click menu and in Options. Nor does closing an untouched auto-open bring the
  rating ask.
  Stop removes only the `auto` flag (the mode rule survives — "stop automating"
  must not also forget "this site is a gallery site").
- **Suppression**: a user-initiated dismissal (§5.4) records that page's key
  (`OBR._autoPageKey`: `origin+pathname+search`, plus the hash where it is a path, §4) in an in-page set; the sentinel never auto-opens a recorded page
  again for the lifetime of that page session (covers SPA back/forward). The query string
  is part of the key — phpBB-style forums route every topic through one pathname
  (`viewtopic.php?t=123`), so an Esc keyed on pathname alone would suppress the whole
  forum; the set is in-memory, so it keeps the whole query as text (`positionKey`, whose key
  is stored, keeps only a fingerprint of it, minus campaign tags). A full reload is a fresh decision — deliberate: re-navigating to a topic
  is a new reading intent. An address rewritten in place (a list that loads more as you scroll
  and swaps `?page=N` with `replaceState`) is the same page: when the Navigation API reports a
  `replace` whose `from` address is recorded, the sentinel records the new address too, at the
  moment of the rewrite (`currententrychange`, which reaches the isolated world). A `push` (a
  click into a topic, also right after Back) and a `traverse` (back/forward) are judged on their
  own. Not `history.length`: a push after Back replaces the forward entry without growing it.
  Only the carry runs on that event; re-arming still waits for the route's DOM mutation, since a
  probe at the push itself would read the previous page. Limits: a list that pushes an entry per
  loaded page still reopens; a site that moves to other content with `replaceState` (a
  `router.replace` tab switch, or a reader whose Next replaces the address) keeps it closed too,
  a manual open away.
- An auto-open the user closes without turning a page saves no reading position and no
  per-article time (`untouchedAutoOpen` in `reader.js`), so the list pages a Reader rule
  opens do not push real positions out of the capped `obr_positions` store. Time read before
  the first page turn is held (`heldMs`), not dropped, and is written once the user turns one.
- **Background tabs**: if `document.hidden`, defer evaluation until the tab first becomes
  visible (no surprise state changes behind the user's back; also dodges timer throttling).
- Nothing changes on sites without an auto rule: not a byte of extension JS runs there
  before a gesture, exactly as today.

### 3.3 A page that stays closed says so
A page with one video or one picture is right to stay closed, but in silence it reads as a broken
extension. So when the last look leaves a page closed under Smart pick (`tellClosed` in `sentinel.js`):
- **Every time: a grey `–` on the toolbar icon**, with the reason in its tooltip. The icon is also where the
  page still opens. It goes with the page (Chrome drops it on navigation), when an app-style page changes
  address, and once the user opens a mode; a page Back brings from memory gets it again.
- **The first time on a site: a note at the bottom of the page** (the auto-open chip's skin, ~5s) with
  **Open anyway**, which does what a click on the icon does. The first time counts until the browser
  restarts (or the extension reloads): the worker keeps the hosts in `chrome.storage.session`, which is
  memory only. Incognito hosts are kept apart and dropped when the last incognito window closes.
- **No note** on a page that declares itself a list (the mark alone), or beside the confirmation chip
  (§3.1).
- **Neither** where the user knows why: a page they closed here before, a text box in use.

Why not a note on every closed page: on a survey of public pages, 11 of the 18 that would have shown one
were lists, which people pass through all the time. Why not only on pages with one big picture or video:
that test found 4 of 10 such pages, and fired on 3 of 19 lists.

### 3.4 A page still being looked at says so
A page the first look does not open is looked at for up to 5s more, and those seconds with nothing on
screen read as a dead extension. So from the first look that opens nothing (`tellLooking` in
`sentinel.js`) a message at the bottom says "Open Book is checking this page…", with a bar that is full at
the last look, **Open now** (a click on the icon) and a ✕ that keeps this page closed, as closing a mode
does (§3.2). It makes no promise to open: under Smart pick a list page goes through it each time and stays
closed (product decision: shown on every such page, unlike the note of §3.3). A page that opens at the first
look shows none, nor does one that a text box in use keeps closed (a Reader or Gallery rule, §4 step 1). It
goes while the tab is hidden, as the looks do, and is back with the time that is left. An open takes it down; a last look that opens nothing
takes it down or puts the note of §3.3 in its place. A shared link's own message
(`docs/engagement.md`) wins over both, because that wait does end in an open.

## 4. Trigger decision (the ladder)

The **settle scheduler** wraps the whole ladder: forum posts and SPA content render late,
so the sentinel probes at `document_idle`, then ~1s / 2.5s / 5s, and **each probe runs the
full ladder below in order** — under Smart pick an open can only happen at the end of a
fully-passed probe, so the veto always runs before any open (a Reader or Gallery rule has no
veto, step 1). Stop probing early on open or on URL change; after
the last probe the page stays closed and says so (§3.3). The schedule re-arms on SPA URL
change (popstate + hashchange listeners, plus a `location.href` compare piggybacked on a
lightweight MutationObserver — the isolated world cannot see the page's `pushState` calls
directly), 200ms after it, so the site has drawn the new page before the first look. A look already
due in between gives the re-arm that long too, or it would judge the page being left under the new
address; with no re-arm by then only the address changed, and the look goes on.

**The hash.** `#/post/7` or `#!/post/7` is a path: the site routes by it, so it is a page of its own,
for re-arming, for suppression and for the worker's re-check. Any other hash is a place on the page,
which a scroll-spy rewrites all the time, and never re-arms. A site that writes its in-page anchors as
paths too (a slide deck's `#/3`, a docs page's `#/guide?id=install`) is judged afresh at each one.

0. **Suppression & state check** — skip if the page's key (`OBR._autoPageKey`, §3.2) is in the
   suppression set (§3.2), if the document is hidden (defer until first visible, §3.2), or
   if either overlay host is already visible (the user is reading — never yank or switch a
   live overlay under them; same visibility check as `_autoToggle`). After a user closes an
   overlay mid-page, auto stays quiet until an SPA navigation re-arms the ladder.
1. **Matching rule check** — `matchSiteRuleEx(location.href, siteRules)` (most-specific-wins,
   as today). No matching rule with `auto: true` → do nothing, ever.
   - A **Reader (`text`) or Gallery (`images`) rule** ends the decision here: it opens its
     own mode, and steps 2-3 never veto it. The two content checks of step 3 only decide
     WHEN: the first probe where either passes (a late-rendering page opens once its content
     shows), else the last probe of the settle window, so a page neither check can read
     still opens, about 5s in. For this timing the prose check counts with
     `_proseStats({ divs: true })`: each `<div>`'s OWN text (text nodes and inline children,
     never a block child, a link or a form control) is a block too, so a forum post kept in
     one `<div>` split by `<br>` opens at once instead of 5s late. No probe opens while a text
     box has focus (input, textarea, select, contenteditable, or one inside a same-origin frame,
     including a designMode editor; a cross-origin frame cannot be looked into, and the ones that
     take focus on load are ads and consent boxes, so it does not count): the user may be typing,
     and the reader's keys would swallow it, or the overlay would cover the editor in use.
     Earlier probes retry; on the last one the outcome `typing` is final. Steps 2-3 below are
     Smart pick only, on the narrow count — the wide one passes list pages (a
     CJK footer notice in a `<div>` clears the 80-word anchor alone).
2. **Declared page type — one-directional VETO** (schema.org JSON-LD `@type`; ~25 lines).
   Metadata is a *claim*, not a measurement, so under the strict bias (§2) it may only make
   the gate STRICTER — it can veto an open, never enable one:
   - **list-ish** (a top-level node of exact `@type` `CollectionPage` / `ItemList` /
     `SearchResultsPage` / `ProfilePage`) → **veto**: do not auto-open regardless of
     content. Plugs the pinned-announcement hole: an index with one long pinned paragraph
     + 200 words of topic titles passes the content gate, but its declared list type stops
     it. A misdeclared real article costs one manual click — the accepted direction.
   - The veto is **suspended** when an article-ish type (`Article` / `NewsArticle` /
     `BlogPosting` / `DiscussionForumPosting` / `QAPage`) is ALSO present as a top-level
     node (a topic page inside a declared forum hub). Suspended only means the content
     gate decides — thresholds never drop.
   - **Node-level scoping**: "top-level" = each `<script type="application/ld+json">`
     block's root object, the members of a root array or `@graph`, and a root node's
     `mainEntity`. Types nested under `itemListElement` / `item` NEVER count: Google's
     recommended carousel markup for category pages is an `ItemList` whose
     `itemListElement → item` entries are `Article`s — a flat "article-ish anywhere" scan
     would suspend the veto on exactly the list pages it exists for.
   - **Matching rules**: exact `@type` string equality only — never substring or
     subtype-aware matching (schema.org makes `BreadcrumbList` a subtype of `ItemList`,
     and breadcrumbs ride on virtually every news article; subtype matching would veto
     every news site — exact equality excludes them naturally). `@type` may be a string OR
     an array; JSON-LD often ships in several script blocks — handle both. Unparseable
     JSON-LD is ignored (neutral).
   - **`og:type` plays no role** — neither veto nor suspension. Sloppy templates stamp it
     sitewide too often to trust in either direction, and with prose-first `auto`
     resolution (step 3) there is no tie left for it to break.
   - Article-ish declarations do NOT lower the thresholds (considered and rejected:
     rescuing short posts by trusting the claim reopens the sloppy-template trap).
     Short-but-real posts simply don't auto-open; the manual click still works.
   - No metadata → neutral; the content gate decides (legacy forums must keep working).
   Note metadata cannot *accelerate* opening either: Readability needs the rendered DOM, so
   the settle window is bounded by content readiness regardless of what `<head>` declares.
3. **Content gate** (the list-vs-topic discriminator):
   - *article*: `words >= autoTextMinWords` (default 200, the icon's bar) **AND** a single prose block
     `>= autoAnchorWords` (default 80). That rejects a forum index, whose long topic titles add up to 200
     words of `<li>` rows with no real paragraph.
   - *article, whatever its tags*: one stretch of running text of 400 words (`OBR._textRun`,
     `RUN_WORDS`): what a single element holds directly, bare or as the paragraphs and plain `<div>`s right
     inside it, links, `<pre>`, footers and hidden text left out. The count above sees nothing of a novel of
     one-line paragraphs, text split by `<br>`, or a `<div>` or table cell for a paragraph, and turns away
     writing that never runs to 80 words at a time; this takes them where one element holds enough. The
     limit is `autoTextMinWords` where that is set higher, as it is for the icon. A list keeps each item's text in a
     box of its own, so no element holds much. Of 221 public pages, 114 of them lists, the most on a list
     that stays closed is 222; the articles it adds start at 439. Two things would break that. Hidden
     pieces: three picture categories held 700 to 1,030 words of them. And counting paragraphs over the
     whole page instead of in one element: a blog's front page of excerpts then passes. The toolbar icon
     reads it too (`safeWordCount` in `gallery.js`), so both still agree.
   - *picture page*, only where `words < autoTextMinWords`: at least `autoGalleryMin` (default 10)
     pictures **by the toolbar icon's own count** (`countMedia` in `gallery.js`: 80px, videos too, lazy
     pictures that take no room yet, no avatars, hidden ones or duplicates). That count needs the
     engine, so the sentinel counts what might pass (`maybe` in `countImages`, never fewer), asks for
     image mode past the bar, and the gallery has the last word (`picturesLoad`). When it stays away it
     calls `OBR._sentinelAgain`: the looks that are left go on, and image mode is asked again only once
     the number of candidates has changed.
     While the page has text and it still grows, the pictures wait for the next look: an article's
     pictures are often there before its text is.
   - *prose, no clear article, and `autoGalleryMin` pictures of 120px or more* (loaded, or lazy and laid
     out: `large` in `countImages`): opens in **reading mode** (product decision: where both views fit,
     reading mode is the default and the user switches). The reader's "Images · N" follows the page as
     more pictures come (`watchImages` in `reader.js`), so what image mode holds is on its button. The
     stricter count keeps out a list page with some prose and a column of thumbnails.
   - Else nothing. So between the two views Smart pick lands where a click on the icon would, unless
     **Auto-open gallery** or **Keep reader for articles** is Off: that takes the limit away for the icon,
     while here it falls back to its default.

Heuristic source of truth: the prose stats move from `reader.js` into `settings.js`
(`OBR._proseStats()` → `{ words, maxBlock }`) so the sentinel, `_autoToggle`, and the
status pill's "Wrong content?" label all share ONE implementation and always agree. Only the sentinel
also asks for `{ divs: true }`, and only to time a Reader or Gallery rule's open; no decision
uses it (`docs/audit/sweep-2026-09-04.md` A4-1 has the toolbar's reverse risk).
`OBR._articleWordCount` remains as a thin alias (gallery + tests keep working).

We do NOT vendor Mozilla's `isProbablyReaderable`: a second heuristic that occasionally
disagrees with the toolbar icon's verdict would make behavior unpredictable for zero
user-visible gain.

### 4.1 Why did this page not open? (the console line)

Every run of the ladder ends in a line in the PAGE's DevTools console (filter by `OpenBook`), no
debug mode needed. It names the check that decided and the numbers it saw:

- stayed closed: `auto-open: <page> stays closed, <why>. Last look (4 of 4) 6.1s after the page began
  to load.` The why is the words, the longest paragraph, the longest run of text and the pictures, each
  beside what is needed;
  or a list type the page declares, a focused text box, a page closed before, no matching rule, or an
  extension reloaded since the page loaded. The pictures are the count the ladder went by (`large` on a
  page with prose, else `maybe`). After the last look nothing looks again until the address changes or the
  page is refreshed, so a page that fills in later than that shows low numbers here.
- then, for a page left closed, what the user was shown (§3.3): `auto-open: grey mark on the toolbar icon`,
  and either the note or why there was none; or `could not mark the toolbar icon, <why>`.
- opened: `auto-open → text on <page>: <the same numbers>`, then, if nothing came of it, who refused:
  `auto-open refused by the extension: <why>` (the worker's re-check), `auto-open dropped: …` (the address
  changed before the dispatch) or `image mode not opened: <why>` (the gallery's own look at the pictures).

The line goes to the console only. It carries the page's address, so it is never stored or sent.

## 5. Architecture & permissions

### 5.1 Permission model — no manifest change
`optional_host_permissions: ["<all_urls>"]` is already declared (ZIP and EPUB pictures), and
`chrome.permissions.request` may request any origin subset of it. Auto-open requests only
the enabled site's origins at rule-creation time. Install-time permissions are untouched;
the privacy story becomes "runs only when you invoke it — or on sites where you explicitly
turned auto-open on".

`originsForRule(match)` (new, `settings.js`, pure + testable) maps a rule glob to origin
patterns (origins are host-scoped; the path part is enforced by the sentinel, not the grant):
- literal host `example.com` → `["*://example.com/*", "*://www.example.com/*"]`
  (`normalizeHost` strips `www.` from targets, so the grant must cover both spellings);
- wildcard host `*.example.com/...` → `["*://*.example.com/*"]`;
- a host glob that does not form a valid Chrome match pattern → `[]` (options UI disables
  the Auto checkbox for that rule with a hint).

**Every rule change hands back the site access it leaves unused.** One function owns it,
`OBR.releaseRuleChange(before, after)` in `settings.js`: given the rules before and after a
write, it revokes (and verifies) whatever an auto rule before could give back against the
rules after (`OBR.releasableOrigins`, per rule), and runs only once the write has landed. In
Options every rule edit saves through `persistRules`, which calls it: the checkbox, deleting a
rule, renaming its pattern (the old host's access goes back; the new host is never asked for
there, and auto-open stays only if that host is already granted), the mode, adding one; and
Reset to defaults calls it with an empty "after". In the worker every rule write goes through
`writeRules`: the context menu's "Clear rule" and "Stop auto-opening", Configure default, and
the Stop in the reader's status pill or the gallery's chip, which RELAYS via an `obr-stop-auto` message, because a content
script cannot call `permissions.remove` and clearing in-page would drop the flag while keeping
the grant. Left direct: `OBR.storeAutoRule`, which only turns auto-open on, and the content
script's local fallback in `_stopAutoHere` (no messaging, no permissions API). `releasableOrigins` returns `[]` (keep the grant) when another auto rule still
needs it: a sibling on the same host, or a narrower rule running under a `*://*.host/*` grant
(it asked for nothing of its own, since `contains()` already said yes). A ZIP or an EPUB asks for
`*://host/*` per image host, the same string as half a rule's pair, so a release also takes
back a ZIP grant for images on that host; whether it should is undecided. Origins are HOST-scoped, so
`host/blog/*` and `host/forum/*` share ONE grant; releasing for one would silently pause the
other while its checkbox still read "on". The union side of that decision is
`OBR.autoRuleOrigins(rules)` — the SAME function the sentinel registration uses, so a grant
can never be released while the registration still expects it.

The superseded rationale, recorded because half of it was wrong: it argued that "silently
removing a permission the user granted is hostile UX **and** the grant may serve other
features (the ZIP download's `<all_urls>`)". The second clause is a mistake — ZIP's grant is
*separate*, so it was never a reason to hold the per-site pair. (ZIP now requests only the
origins its images live on; `<all_urls>` survives solely as an explicit opt-out.) The first clause was a real position, overridden by an explicit product decision: a
user switching auto-open off expects the access to go with it, and a grant that outlives the
only feature that asked for it is worse UX than a revoke the user just triggered. Revoking
is cheap to undo — the extension re-asks on next use.

Two mechanics this leans on. `permissions.remove` needs **no** user gesture (only `request`
does), so the service worker can release directly. And `remove` resolves `true` even for
origins that were never granted, and cannot carve a per-site hole out of a broader
`<all_urls>` grant — so any path that REPORTS the outcome must re-check
`permissions.contains` afterwards and trust only that (`options.js: revokeOrigins`). The SW
path reports nothing, so it skips the verify.

A revoked
origin fires `permissions.onRemoved` → registration re-sync → that site's sentinel
deactivates; the rule keeps its flag and re-arms if the permission comes back. One
consequence stated plainly: if a user takes the "Allow all sites" opt-out during a ZIP
download, every synced auto rule activates on that device — acceptable, since each rule was
its own explicit opt-in, and it is no longer what a plain ZIP download asks for.

### 5.2 Sentinel (new `src/content/sentinel.js`)
A tiny registered content script — NOT the engine. Registered as ONE registration
(id `obr-sentinel`, `js: [settings.js, sentinel.js]`, `runAt: document_idle`, top frame
only, `persistAcrossSessions: true`) whose `matches` is the union of `originsForRule()`
over all auto rules, filtered by `permissions.contains` per pattern.

It loads settings, runs the ladder (§4), and on a pass sends `obr-auto-open
{ mode: 'text'|'images' }` (mode already resolved — `auto` rules resolve in the sentinel).
It never touches the page DOM beyond reading it — with one exception: the auto-open chip, a small
self-removing shadow-DOM toast. It confirms the enable gesture (§3.1), is the note on the first page
of a site that stays closed (§3.3), and says that a page is still being looked at (§3.4).

Registered content scripts and `chrome.scripting.executeScript` share the extension's ONE
isolated world per frame, so the sentinel and the injected engine share `globalThis.OBR` —
the suppression set and the double-injection guards compose with zero new plumbing. This is
documented behavior, and the existing SW injection already relies on it (`background.js`
probes `OBR._engineLoaded` set by a prior `executeScript`); the Playwright harness cannot
prove it (it injects via `addScriptTag` into the page's main world), so it is
manual-verified — §10 item 3 only passes if the sentinel sees the engine's suppression
entry.

`sentinel.js` guards itself with `OBR._sentinelLoaded` (mirrors `_engineLoaded` /
`_galleryLoaded`) — the enable-time `executeScript` (§3.1) plus a later registered load
must not double-arm timers/observers. A sentinel injection also means `settings.js` runs
once for the sentinel and again on a manual engine invoke (the SW's `_engineLoaded` probe
doesn't know about the sentinel's copy) — harmless by inspection (the IIFE reassigns
functions and creates fresh promise chains), noted here so nobody "fixes" it.

### 5.3 Service worker (`src/background.js`)
- **`obr-auto-open` handler**: validate `sender.tab` + re-run `matchSiteRuleEx` on
  `sender.url` against fresh settings and require the winning rule to carry `auto: true`
  (don't trust page-side state), then inject the engine
  and open — `invokeReader(tabId, url, mode, { auto: true })`. When `auto` is set the
  dispatch calls `OBR.open({ trigger: 'auto' })` / `OBR.openGallery({ trigger: 'auto' })`
  directly instead of the toggles (a toggle could *close* a just-opened overlay on a rare
  double fire).
- **Registration sync** (`syncSentinelRegistration()`): compute desired `matches` from
  settings; diff against `chrome.scripting.getRegisteredContentScripts`; register / update /
  unregister accordingly. Triggers: `storage.onChanged` (sync, `obr_settings` — gate on an
  actual `siteRules` delta before diffing; every font nudge and debounced gallery persist
  writes `obr_settings` and would otherwise wake the SW into a pointless re-diff),
  `onInstalled`, `onStartup`, `permissions.onAdded` / `onRemoved` — all registered
  synchronously at the worker's top level (the MV3 event-wakeup requirement).
  Mechanics (verified empirically in real Chromium): registering a valid-but-**ungranted**
  pattern *succeeds and silently never injects* — the `permissions.contains` filter is
  registration hygiene, not correctness — but a single **invalid** pattern *rejects the
  whole `registerContentScripts` call*, so `originsForRule`'s invalid-glob → `[]` guard is
  load-bearing for the union registration. Zero auto rules → **unregister** the sentinel
  entirely (an empty `matches` array is itself invalid).
  **Must be serialized + idempotent on a promise chain, exactly like `createMenus()`** —
  `onInstalled` and `onStartup` can both fire in one worker activation, and two overlapping
  syncs would race the register/unregister diff. Failures log via `console.warn` (never
  `console.error` — the chrome://extensions red-badge rule).
- Context menu: new `obr-rule-auto` item + handler (permission check → popup flow if needed
  → `upsertSiteRule(raw, host, mode, { auto: true })` → current-tab sentinel injection; the
  sentinel's own ladder decides open-vs-confirmation-chip, §3.1 step 3).

### 5.4 Engine changes (`reader.js`, `gallery.js`)
- `open(opts)` accepts `{ trigger: 'auto' }` → the reader's status pill / the gallery's chip (§3.2). Their Stop relays to the worker (`OBR._stopAutoHere`), which clears `auto` on the rule
  that matched the current URL, keeps the mode, and hands the site grant back.
- `close()` (both engines) records `OBR._autoPageKey()` into the shared in-page
  suppression set (`OBR._autoSuppressed`) — but **only for user-initiated dismissals**
  (Esc, the ✕ button, toolbar toggle-off), regardless of how the overlay was *opened*: if
  the user dismissed it here, a same-session SPA return must not re-open. Every internal
  close path passes `{ suppress: false }` and records nothing — the in-overlay 🖼/📖
  mode-switch (literally `close(); openGallery()` — `reader.js:201`, `gallery.js:703`) and
  the defensive cross-close each engine's `open()` performs on the other (`reader.js:1460`,
  `gallery.js:1754`). In all of those the user is still reading, not dismissing.

### 5.5 `manifest.json`
- **No changes at all.** (An earlier draft bumped `minimum_chrome_version` 102 → 105 for
  `persistAcrossSessions`; that was factually wrong — Chrome has shipped
  `registerContentScripts` *and* `persistAcrossSessions` since **96**; 105 is *Firefox's*
  milestone for that option. The existing `102` floor already suffices, a zero manifest
  delta is the better Web Store review story, and no Chrome 102–104 user gets stranded on
  1.5.0.)

## 6. Data model

`siteRules` entries gain one optional flag — `{ match, mode, auto?: true }`:
- `upsertSiteRule(raw, host, mode, opts?)` learns to set/preserve `auto`.
- New `OBR.matchSiteRuleEx(url, rules)` returns the winning rule *object*;
  `matchSiteRule` becomes a wrapper returning `.mode` (call sites unchanged).
- `migrateSiteRules` untouched (the legacy map never had auto).
- New `DEFAULTS.autoAnchorWords: 80` (documented in DEFAULTS; not surfaced in the options
  UI for MVP). Sync-quota cost of the flag: ~12 bytes/rule — negligible.

## 7. Implementation plan (ordered)

Each step lands green on the full suite before the next.

1. **Shared heuristics + rule helpers** (`settings.js`, `reader.js`)
   - Move prose counting into `settings.js` as `OBR._proseStats()`; keep
     `OBR._articleWordCount` as an alias in `reader.js`. **SW-safety constraint**:
     `settings.js` is `importScripts`'d into the service worker (`background.js:11`), so
     DOM access must stay strictly call-time — no top-level `document`/`window` references.
   - Add `matchSiteRuleEx`, `originsForRule`, extend `upsertSiteRule`; add
     `autoAnchorWords` to DEFAULTS. All pure/page-testable.
2. **Sentinel** (`src/content/sentinel.js`, new)
   - `OBR._sentinelLoaded` guard; ladder + settle probes + SPA re-arm + visibility
     deferral + suppression check + `obr-auto-open` message + the enable-time confirmation
     chip (§3.1, gated on the one-shot `OBR._justEnabled` flag). Expose an
     `OBR._sentinelState` test hook (mirrors the existing `OBR._*` helper convention) so
     specs can await "probes exhausted" deterministically.
3. **Service worker** (`background.js`)
   - `obr-auto-open` handler + `invokeReader` `{auto}` variant; serialized
     `syncSentinelRegistration()` + its triggers; `obr-rule-auto` context item + handler
     reusing the `permission.html` popup flow (extend that page's copy to also explain an
     origin request for auto-open), then the current-tab sentinel injection (§3.1 step 3).
4. **Engine UX** (`reader.js`, `gallery.js`, `reader.style.js`)
   - `open({trigger})` + auto-open status (reader pill / gallery chip) + Stop; `close()` suppression recording.
5. **Options page** (`options.html/js`)
   - Auto checkbox column (+ add-row), gesture-context `permissions.request`, revert on
     deny, disabled-with-hint for rules whose host glob can't form a match pattern; update
     the how-to-use guide section (it is covered by `options.spec.js`).
6. **i18n**: new keys (context item, chip, options column/hints, permission-page copy) in
   every locale catalog under `_locales/`.
7. **Tests** (§8), then **docs** (§9).

## 8. Test plan

New fixtures:
- `tests/fixtures/forum-topic.html` — long posts with real paragraphs (passes prose gate).
- `tests/fixtures/forum-list.html` — many short `<li>` topic rows, including enough
  >=20-word titles to total >=200 words while NO single block reaches 80 (the anchor-block
  regression case; must NOT open).
- Metadata variants (§4 step 2): a list page with a pinned >=80-word announcement declaring
  `CollectionPage` (passes the content gate, must NOT open — the veto); a ~120-word post
  declaring `DiscussionForumPosting` (must NOT open — declarations never lower the bar); a
  real article whose JSON-LD carries `NewsArticle` + `BreadcrumbList` (MUST open —
  `BreadcrumbList` must not trigger the list veto); a category page with Google's carousel
  markup — top-level `ItemList` whose `itemListElement → item` entries are `Article`s
  (must NOT open — nested article types must not suspend the veto, §4 step 2); a
  sitewide-sloppy `og:type=article` list page (must NOT open — `og:type` plays no role).

New `tests/auto-open.spec.js` (same harness pattern: inject `settings.js` + `sentinel.js`
with the storage shim + a captured `chrome.runtime.sendMessage`):
- topic fixture + whole-site auto text rule → `obr-auto-open {mode:'text'}` within the
  settle window;
- list fixture + a Smart pick rule → no message after probes exhaust (via `_sentinelState`);
  under the text rule it opens on the last probe, and not at all while a textarea has focus;
- anchor-block guard: the long-titles list fixture under a Smart pick rule → no message
  (under a Reader rule the same page opens on the last probe);
- path rule `host/t/*` fires on `/t/...` and not on `/forum/...`; most-specific-wins with a
  competing whole-site rule;
- image rule on an image-heavy fixture → `{mode:'images'}`; `auto` mode resolves text-first;
- suppression: auto-open → `OBR.close()` → simulated SPA nav back → no re-fire; a
  query-only navigation (`?t=1` → `?t=2`) is NOT suppressed (the key includes the search
  string); an internal `{suppress:false}` close records nothing. (These share the set
  between two in-page script tags — they do NOT prove registered-script/executeScript
  isolated-world sharing; that's documented behavior, manual-verified via §10 item 3.);
- enable path (Smart pick rule): sentinel injected with the one-shot `OBR._justEnabled` flag on the list
  fixture → confirmation chip renders, no `obr-auto-open` message;
- hidden document defers evaluation until visible.

Existing specs:
- `auto-open.spec.js`: the reader's status pill says so on `open({trigger:'auto'})` and offers
  Stop, absent on a manual open; Stop relays to the worker and is then withdrawn.
- `options.spec.js`: auto checkbox render/edit paths with a stubbed `chrome.permissions`
  (grant and deny).
- `extension-load.spec.js`: manifest still ships no new install-time permissions and
  `minimum_chrome_version` stays `102` (§5.5 — regression guard against re-adding the
  mistaken bump).
- Page-context unit coverage for `originsForRule` / `matchSiteRuleEx` / `_proseStats`.

Harness caveats (extend the existing one): a real `permissions.request` prompt and a real
`registerContentScripts` round-trip aren't drivable headless, and the SW-side
`obr-auto-open` handler (sender-tab validation, the fresh `matchSiteRuleEx` re-check, the
direct-open dispatch) is equally uncoverable — the harness captures `sendMessage` in-page.
The pure diff helper is tested in page context; the SW slices are manual-verified (§10
items 1–2 exercise the full sentinel → SW → engine path). Two realism notes: stubbing
`chrome.permissions` on the real options extension page assumes the `chrome.*` properties
stay monkey-patchable there (true today, but brittle — if Chrome freezes them, that spec
moves to the manual checklist); and the hidden-document-defers test can't get a genuinely
backgrounded tab in headless=new (bringToFront doesn't occlude the other page), so it
shadows `document.hidden` via `Object.defineProperty` and hand-fires `visibilitychange` —
exactly the two signals the sentinel consumes; the real-tab behavior rides §10.

## 9. Docs & copy

- Architecture blurb (sentinel + registration sync): §0 above. The registration-sync gotcha
  (same `onInstalled`+`onStartup` double-fire as the context menu) lives in
  `docs/background-worker.md`; the prose-stats-live-in-`settings.js` gotcha is in `AGENTS.md`.
- `README.md`: feature bullet + privacy sentence ("auto-open runs only on sites you enable").
- `site/` landing + privacy page: same disclosure.
- Store listing source of truth (`.meta/LISTING.md` + localized descriptions): feature line.
- Developer Dashboard privacy-practices tab: extend the existing `<all_urls>` justification
  to also cover per-site auto-open. **Do this BEFORE pushing the release tag** (the API
  cannot set it and publish blocks on it).

## 10. Manual verification checklist (pre-release)

On a real forum (e.g. any Discourse instance):
1. Enable via context menu on a topic page → permission prompt → opens immediately; then
   WITHOUT reloading, SPA-navigate to another topic → auto-opens (current-tab sentinel
   injection, §3.1 step 3).
1b. Under Smart pick, enable via context menu on a LIST page → no open; the confirmation chip
   shows instead; the next topic click auto-opens. (Under a Reader or Gallery rule the list page
   opens.)
2. Under a Smart pick rule, navigate list → topic → list: list pages never open; topics open;
   SPA navigation included. Under a Reader rule the list pages open too, on the last probe.
3. Esc on an auto-opened topic → navigate away and SPA-back → stays closed (this passing is
   also the registered-script/executeScript shared-isolated-world verification, §5.2); full
   reload → opens again. On a query-routed forum (phpBB-style `viewtopic.php?t=N`): Esc on
   one topic must not suppress the others.
4. "Stop auto-opening" (status pill menu, gallery chip) → flag cleared, mode rule survives, sentinel deregisters
   (verify via `chrome.scripting.getRegisteredContentScripts` in the SW console).
5. Revoke site access in chrome://extensions → no errors, no red badge, sentinel gone;
   the rule row shows the paused line; re-grant via its inline Grant (or the checkbox) → back.
5b. **Release paths all agree** — with ONE auto rule on a host, each of: unchecking Auto-open,
   deleting the rule, "Reset to defaults", and the menu's "Stop auto-opening" drops that host
   from the options **Site access** card (and from `chrome.permissions.getAll`). With TWO auto
   rules on one host (`host/blog/*` + `host/forum/*`), switching off ONE must keep the grant —
   the other rule keeps auto-opening; only the last one released revokes.
5c. A plain ZIP download prompts for ONLY the image origins (listed in the popup) — not all
   sites. After deliberately taking "Allow all sites instead", per-site rows read "Redundant",
   ticking Auto-open prompts for nothing, and a per-site revoke says the entry was removed but
   all-sites access still covers the site.
6. A `*.example.com` wildcard rule and a path rule authored in options.
6b. An `images` auto rule on a lazy-loading manga/webtoon site: auto-opens even though
   below-fold images haven't decoded at probe time (lazy-evidence + layout-box counting,
   §4 step 3).
7. chrome://extensions Errors badge stays clean through install/update/startup (registration
   sync serialization).
8. **Menu bands** — Band 1 `Open now: …` opens immediately for this visit; `Configure Default ▸
   Smart pick / Reader / Gallery` SETS the site's default view and does NOT open. On a site that
   already has a whole-site rule, the submenu shows a disabled `Current selection: …` line for
   the active mode; on a rule-less site that line (and its divider) is absent.
9. **`Configure Default ▸ Smart pick`** clears an existing plain (non-auto) rule — back to the
   global default, leaving no no-op `{mode:'auto'}` behind — but KEEPS an auto-open rule at mode
   `auto` (logic in `OBR._configureDefaultAction`; id→action map in `OBR._menuAction`).
10. **`Auto-open on pages like this…`** on a topic page → opens the options page scoped to the
   site, with the add-rule field pre-filled with a best-guess path pattern (editable), Auto-open
   ticked, and the Per-site data section expanded + scrolled to + focused. On a phpBB-style
   `viewtopic.php?t=N` page the pattern keeps the script (`…/viewtopic.php*`).
11. **Same page while it scrolls** — on an infinite-scroll list under a Reader rule, close the
   auto-opened reader, scroll until the address changes (`?page=2`): it stays closed. Click a
   topic: it opens. Back, then another topic: it opens. (Listens for `currententrychange` from the
   isolated world, which the Playwright harness's main-world injection cannot cover.)

## 11. Risks

- **False-positive open on a list page** → the content gate (§4 step 3) + list-type metadata veto +
  per-site opt-in + the Stop escape + suppression; residual risk accepted (one Esc, self-healing).
- **Missed opens on short posts** (Smart pick) — the deliberate cost of the strict bias (§2);
  the manual click and keyboard shortcut remain one gesture away. Revisit only with real user
  feedback.
- **A Reader or Gallery rule opens list pages too** — the user's pick wins (§2). A page
  neither content check can read opens on the last probe, about 5s after load; no page opens
  while a text box has focus, so a site that focuses a box on load and keeps it there is never
  auto-opened (a manual open away); a path-scoped rule (`site/t/*`) is the way to keep a site's index pages out,
  and Esc suppresses a page, including the addresses a scrolling list rewrites in place. An
  auto-open closed without a page turn writes no reading position, so list pages do not crowd
  real positions out of the capped `obr_positions` map.
- **Web Store review**: no manifest permission delta, but reviewer-visible behavior change on
  granted origins — mitigated by the privacy-tab update (§9) and the opt-in framing.
- **Heuristic divergence** (sentinel image count vs gallery collection): the sentinel counts what might
  pass and the gallery has the last word, so a miscount costs a look, not an empty image mode; §4.
- **Registration/permission drift** (revocations, sync from another device carrying rules
  this device has no grants for) — registration sync filters by `permissions.contains`, so
  an ungranted rule is simply dormant on this device. The options page keeps its checkbox
  CHECKED (the stored intent is real, and the sentinel re-arms if the grant returns) and adds a
  paused line with an inline re-grant — see `markPaused`/`refreshPausedLines`.

## 12. Rejected alternatives (for the record)

- `tabs.onUpdated`-driven injection from the SW: wakes the worker on every tab event
  browser-wide; misses no-nav SPA updates; sentinel is strictly cheaper and more reliable.
- `webNavigation` permission: new install-time permission (review flag) for something the
  sentinel gets for free.
- Vendoring `isProbablyReaderable`: second heuristic → verdict drift vs the toolbar icon.
- Countdown timer, FAB, global auto: see §2.
