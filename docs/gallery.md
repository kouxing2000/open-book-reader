# Image gallery internals (`src/content/gallery.js`)

> Deep reference, loaded on demand. `AGENTS.md` holds the always-on architecture map,
> conventions and cross-cutting gotchas; this file holds the detail you only need while
> actually working on this area.

Everything specific to image mode: how images are collected from a lazy page, the two
layouts and why each exists, the lightbox, plain-source videos, the avatar/noise filter, and
the ZIP download path.

## Lazy / progressive images

**Lazy / progressive images** (`gallery.js`): collection is placeholder-aware — an `<img>` showing
only a placeholder with a `data-*` lazy URL contributes the lazy URL and skips the size filter
(`eachGalleryMedia`, shared by `collect()` / `countMedia()`). The named lazy attributes come first
(`lazyAttrUrl`, the gallery's own priority); past them it takes the reader's attribute scan,
`OBR.attrImageUrl` (`settings.js`): any other attribute holding an image-file URL (`data-echo`,
`data-actualsrc`, a forum's `file=`), read only while the picture has no srcset or `<picture>`
source and its src has shown itself a stand-in: none, inline data, or loaded under the size
filter. A src still loading may be the real picture even when its name reads like a placeholder
(`gray-hoodie.jpg`), and would land as a second tile once it loads. That is what recovers a picture the page's own loader never swaps in, the
same set the reader recovers. A `MutationObserver` + delayed re-collects
live-merge later images (`mergeNewImages`): added pictures and videos, and a change to `src`, `srcset` or a
lazy attribute (`LAZY_ATTRS`, `OBR.LAZY_IMAGE_SRCSET_ATTRS`) on an existing `<img>`, since a site's loader
often fills the URL in after a sweep step's merge has run. The gallery scroll-locks the page, so its lazy
loaders won't fire on their own: `hydratePage()` takes the lock off for the length of a sweep (under it a
viewport-height body can become a scroll box of its own) and scrolls the *real* page in small dwelling
steps to trigger native
`loading=lazy` / IntersectionObserver / virtualized rows — on demand (progressive near the grid end,
gated by `galleryAutoLoad`; `fillAhead` re-checks after every chunk or merge that grew the grid, not only on scroll, because a grid
shorter than the 1.5-screen buffer has nothing to scroll and would stop after its first chunk. Once the grid's
end is on screen the user has seen every tile, so an empty chunk no longer pauses loading there: it sweeps on through
a stretch of the page with no pictures until the page ends, at most `END_SWEEP_MAX` empty chunks per arrival) or fully via **⟳ Load all** (`OBR._galleryRescan`;
asked for while a chunk runs, it stops that chunk at its next step and takes over, since that
chain can keep chunks running for seconds; asked for after "All images loaded", it pages through
the whole page again from the top). Each step dwells `DWELL` (200ms). A loader debounced past
that fires only once scrolling pauses and loads what is on screen then, so a step that found
nothing while a stand-in is on screen waits again in place, to `SLOW_DWELL` (600ms). A stand-in
(`standInOnScreen`) is a picture's slot nothing has given a real URL yet: picture-sized, on
screen both ways, no lazy attribute naming its URL, and showing no src, an inline placeholder,
or a placeholder file loaded under the size filter. A real src still downloading, a broken
image, an icon, a slide parked off to the side, a stretch with no pictures and pictures already
loaded never wait twice. A stand-in that never turns into a picture (a blur-up layer) stops the
second waits after `DRY_REWAITS` fruitless ones in a row, for the rest of the open; fruitless
means the gallery's image count did not grow, not that the step's own merge found nothing,
since the page observer's merge often collects a swapped src first. A loader debounced past
`SLOW_DWELL` still ends part-loaded. Bounded against
infinite scroll; `close()` puts the page back where the user had it, or at the grid's spot (next
section), never where the sweep left it. The cursor (`sweepY`) starts each open where the page
stands, not at its top: the grid can open mid-way, and a first chunk swept from the top finds
nothing new and pauses loading (`softDone`). Demo: `tests/fixtures/lazy-demo.html`.

## Asking for a picture

A tile, a filmstrip thumb and the big view each ask for a picture the way the page's own `<img>`
does (`askAs`, from the entry's `ask`):

- **Its referrer policy.** A host that refuses requests naming another site has its `<img>`s marked
  `no-referrer`; an unmarked request gets a 403. It bites on lazy `data-src` pictures: one already in
  the page's `src` shares the page's request.
- **Its CORS mode.** The browser does not share a picture between two modes, so one the page asks for
  with `crossorigin` would download again. A picture that fails may fail because of it, so one
  already failed on the page is asked for without it, and one that fails here is asked for again
  without it at once.

`askAs` drops `src` before changing either: the change alone makes the browser ask again for the
picture the element still names, which in the big view is the one being left.

**A tile shows the size the page shows, not the largest** (`showSmall`, its filmstrip thumb too). A
picture the page has loaded gives its file (`currentSrc`), however small. One it has not is handed to
the tile with the page's own `srcset` and `sizes` (`choiceOf`: the `<source>` the browser would take, a
lazy script's `data-srcset`, `sizes="auto"` as the page's slot), so the tile and the page pick the same
file whichever asks first, and it is downloaded once. Where that slot is narrower than a tile, the tile
picks for its own width instead: one file pixel for each CSS pixel, the point past which Ordered would
not enlarge it either. That can be a second file, the page's own being too small to fill the tile. A list
by pixel density (1x, 2x) gives no widths to do this with. Tiles made larger while their pictures still
wait pick anew (`sizePick`), and made smaller they do not, since a file may be on its way; a picture that
has loaded keeps its file.

Once a picked picture loads, its tile and its thumb name that file alone (`settlePick`). Left with the
`srcset`, an `<img>` picks again when the window widens, and measures as its slot, which would cap an
Ordered tile too narrow; until then no cap is read off it. The entry's `url`, which selection, hides and
the tile's link go by, stays the one it was collected with.

**The big view takes the narrowest file as wide as the screen** (`bigFile`), since a wider one looks the
same there, or the widest when none is. The file on show stays if it is wide enough. It looks only in the
list that file is in, since another `<source>` can be another crop of the picture. The screen, not the
window, so a picture opened in a small window still fills it once maximised; magnified past the screen it
can look soft, and a download is the way to the rest. A download takes the widest of all the lists
(`full`), or a lazy picture's `data-src` until the page has loaded it.

Two rare cases are left as they are. A `<source>` in a format `TYPES_SHOWN` does not name but the browser
shows, or one placed after the `<img>`, makes the two pick differently: a second file. And a size that is
missing on the server takes its tile with it, although another size would load.

**A tile whose picture fails asks for it again** after 1, 3 and 8 seconds (`RETRY_MS`), its slot kept empty
(`.retrying`), and only then loses its tile. One failure is often passing: a dropped connection, or a
server turning away part of the burst a fresh grid sends. Without the retries those pictures stay gone
until a relayout makes their tiles anew. Only a failure is retried, so a picture that loaded is never
downloaded twice; `asking for pictures` in `gallery.spec.js` counts that per URL at a real server, since
`page.route` turns off the cache the claim rests on. A filmstrip thumb and
the big view do not retry, nor do videos (a "Play N videos" run passes over a dead one), and a closed
gallery asks for nothing.

## The bar, up or away

The bar floats over the grid, as the reader's floats over its pages, and slides away (`.bar-off`) on a
scroll down. A scroll up brings it back.

- **Only full screen has an idle timer.** In a window the bar, once up,
  stays until the next scroll down, because it holds Size, the layouts, the filters and the downloads,
  and must not leave while someone looks for one. In full screen, the page's own or the browser's
  (`OBR.inFullscreen`, `.wrap.fs`), it also goes once nothing has held it for `OBR.CHROME_HIDE_MS`
  (longer on touch), the reader's own times. `syncFs` sets `fs`, since every change of full screen
  already comes through it to redraw the button.
- **It never takes height from the grid.** Collapsing a row of its own instead would resize the
  scroller on every hide and show, and move every picture each time.
- **In a window the grid's top is the bar's lower edge, bar up or away** (`barRoom`). The first row
  starts below it (`--bar-h`, kept by `measureBar`, since the bar wraps to more rows in a narrow window
  or a long language), and `tileTop`, the page sync and the page keys count from it. So a spot saved
  with the bar up is the same spot with it away. In full screen that room is 0: the grid starts at the
  window's top and the bar passes over it. The row steps alone land below the bar in both, since Next
  row and a step back leave it up.
- **What brings it back**: a scroll up, the mouse within 24px of the top edge, Tab, and Undo after a
  hide (in full screen the timer waits until Undo is gone). At the grid's top
  there is no scroll left to give, so a wheel turned up or a swipe down there counts too; without it a
  grid that fits the window would have no way to its toolbar by touch.
- **What holds it**: a mouse or finger on it, the mouse at the top edge, or keyboard focus in it (typing
  a speed included, until Enter). The edge has to hold it because auto-scroll would send it away again
  before it had slid down to the pointer. It can come up under a resting mouse, so a wheel turned over
  it still moves the grid.
- **A scroll moves the bar only when it agrees with someone moving the grid that way** (`steer`): a
  wheel, a swipe, a key, a drag of the scrollbar, auto-scroll, a run of videos. A `scroll` event alone
  says nothing, because Chrome moves the grid itself to hold its place when pictures above it load late
  or are dropped, often while the user is still scrolling, and a relayout writes the spot it kept. New
  code that moves the grid for the user calls `steer` with the way it goes; code that keeps a place does
  not. Next row takes its direction back, which keeps the bar up for the next press.
- **It ends at the grid's scrollbar** (`--sb-w`), where scrollbars take room: over it, the bar would
  cover the thumb at the grid's top.
- **It moves by transform, never opacity**, because the status toast hangs from it: with the bar
  gone the toast sits at the window's top edge, so a download still reports.
- Every open starts with the bar up, wherever the grid was placed.

Headless Chromium refuses real full screen, so `the bar gets out of the way` in `gallery.spec.js`
stands in for the API; how the bar and macOS's own menu bar share the top edge is checked by hand.

## The auto-pick must not land on nothing

The toolbar icon counts pictures before anything is on screen (`countMedia(true)`), and a count can
promise what the grid cannot show. The second rule below is the icon's alone. The first and third are also
auto-open's under Smart pick, whose sentinel decides before a page's pictures have come. None applies
where the mode was named, by a shortcut or a site's Reader or Gallery rule. The last covers every way in.

- **What the page itself failed to load does not count**: an `<img>` that is complete with no pixels, a
  `<video>` with an error or no usable source. An ad blocker leaves a page full of them. That holds with
  the lazy attribute still beside the `src` it filled, and inside a `<picture>`, where the browser tried
  the source it chose. A failed placeholder in front of another address still counts. The gallery
  collects them all, since its retries can succeed where the page's one try failed.
- **Pictures still loading with no size are waited for, only where they decide** (`PICK_WAIT_MS`): they
  may all turn out to be icons. Native lazy ones are not, because they load only once scrolled to. A
  second click joins the wait, and a shortcut pressed meanwhile wins. The site's rule is read again after
  it, as an app-style page may have moved on.
- **Three pictures must have loaded before image mode shows** (`picturesLoad`; half, on a page of fewer):
  more than the logos a page of blocked pictures still shows. Those the page shows count, so most clicks
  ask for nothing. Otherwise up to eight of the rest are asked for, spread over the page, each the file its
  tile would ask for. A lazy address with a `{width}` left for the page's script to fill in cannot be asked
  for, and is not held against the page.
  - No verdict in time is a yes, since slow is not blocked: `PICK_WAIT_MS`, less what the icon has already
    waited, but 300 ms at least.
  - A no, or a page that has dropped its pictures, leads the icon to the reader and leaves an auto-opened
    page as it is, for the sentinel's later looks (`OBR._sentinelAgain`). If none of them opens and auto-open
    was switched on just then, its "Auto-open is on" chip shows.
  - For auto-open a picture still loading with no size yet does not count: it may be an icon, and a later
    look can wait for it, where the icon's click cannot.
  - Until the verdict the attempt is `unsure`: a shortcut or the icon wins over it, and an auto-open gives
    way to a click on the icon and to an open reader. An app-style page that moves to another address
    meanwhile is picked for afresh.
- **A gallery whose every file failed says so** (`galleryNothingLoaded`), however it was opened. That is
  only known after the retries, about 12 seconds in. A picture that turns up later lays the grid out again.

Icons waiting in a lazy attribute still count, as nothing on the page tells them from pictures.

## Two layouts — Wall (masonry) + Ordered (row-major)

**Two gallery layouts — Wall (masonry) + Ordered (row-major), toggled in the toolbar** (runtime
`ordered` flag; `relayoutActive` dispatches; `setLayout` switches + anchors the reading spot).
**Wall** is JS masonry, NOT CSS multi-column (`buildColumns`/`placeTile`/`layoutAll`): a flex row of
`.col` divs, each tile appended to the currently-shortest column (estimated by aspect ratio) — so
incrementally-merged images never re-flow already-placed tiles (CSS `column-*` rebalances on every
append, scrambling reading order). Great for an unordered pile, but shortest-column packing SCRAMBLES
sequence. **Ordered** fixes that for manga/comics/webtoons/step-by-step shots
(`layoutOrdered`/`justifyRow`/`appendOrderedTiles`): stacked `.rows` filled left→right / top→bottom, so
image `i` is always in row `floor(i/N)` at position `i%N` — reading order == visual order, and appending
only re-justifies the last touched row (**same no-reflow property, for free** — row-major append never
moves an earlier tile). Rows are **justified** (tiles scaled to a shared per-row height, aspect
preserved, no crop; the height is never clamped, so a full row spans the width, except that no tile
is drawn wider than its picture's own pixels (a small one sits at its real size, centered: an
enlarged picture goes soft, and the reader and the lightbox's normal view never enlarge either; SVGs
and video tiles are not capped, and Wall still enlarges);
unknown-size lazy images use `ORD_FALLBACK_ASPECT` and re-justify their row on
decode); at **1 column** it's a full-width reading **strip** (the same formula, one tile per row) — auto-scroll
turns it into a hands-free webtoon reader. **Next row** (a toolbar button shown only in Ordered) and
↓/↑ step one row (`rowStepTop`): the row lands where the first row sits, and a row taller than the
window is shown a window at a time down to its bottom first, so a step never passes over part of a
row; Wall's arrows keep their 80px nudge. **The Size slider picks a column COUNT, not a px width**
(`columnCount`/`maxCols`/`syncSizeSlider`, layout-aware: Wall spans 2..max via `galleryColumns`, Ordered
1..max via `galleryOrderedCols`): inverted (fuller bar = larger = fewer columns), clamped to `maxCols`
(what fits at `MIN_TILE` px, never more than `MAX_COLS`, the options sliders' `max`, so a wide monitor is not offered 16 columns). **Layout + column count are remembered per-site** (`obr_gallery` map in
`storage.sync`, mirrors `obr_picks` — bounded/LRU; `OBR.loadGalleryPref`/`saveGalleryPref`; Options' Reset
to defaults leaves it as it is); Wall is the
default, a host opens Ordered only if it was left that way. **A relayout moves the tiles it has instead of
remaking them** (`tileFor`): a Size step, a layout switch, a resize and a hide all rebuild the columns
or rows around the same `<img>` elements. New ones would have to get their pictures from the browser's
memory cache, and every tile goes black and downloads again when they are not in it: DevTools open
with "Disable cache" ticked, or garbage collected between the drop and the remake while nothing else
on the page holds the pictures (lazy `data-src`, a feed that unmounted them). Holding the old tiles
until the new ones exist covers only the second. Remade all the same: a video being played in its
tile (unless a "Play N videos" run is on it), a tile that turns hidden or shown, and a `srcset` picture
that a hide re-collects under another URL. A tile hangs off its `images` entry, so `refreshFilter`,
which re-collects, keeps the entry of a picture that comes back under the same URL; and a hide renumbers
tiles, so tile handlers read `data-idx` instead of closing over an index. Reworking the justify math is
layout-heavy — **verify with a real-Chromium screenshot and MEASURE tile rects**
(`getBoundingClientRect`).

## Reading position on the grid

The grid's counterpart to the reader's page indicator + progress hairline (`updateProgress`): a
bottom-right `N / total` pill (`.pos`, the lightbox counter's string) and a 2px accent hairline along
the bottom (`.prog`). **N counts the images reached**: every entry but the tiles still wholly below
the grid's bottom edge, so an entry whose tile is gone (a broken picture removes its own) counts as
passed and the grid's bottom reads N / N. In Wall a whole row arrives at once, so on a short set N
runs ahead of the bar. **The total is the running count, not the page's**:
hydration grows it. **A total that can still grow is marked, and only then** (`more`): once the page
has added images since the open (`pageGrew`, set by `mergeNewImages`) and the sweep has not reached
the page's end (`sweptToEnd()`, the same test `fillAhead` stops on) or Load all has not confirmed it,
the pill reads `N / M+` and the hairline HIDES, since a scroll fraction of the loaded grid reads full
at the end of what is loaded. Do not key the mark on the unswept bottom alone: every page taller than
the window starts unswept, so plain pages (every picture collected at open) would wear a false `+`
for their whole first pass, and a 15k-px page with three pictures keeps it for seconds after its end.
A dot pulses in the pill while a sweep runs (`.pos.busy`). Refreshes come from four places and each
is needed: the scroll listener; a `ResizeObserver` on the grid and the scroller (tiles decoding to
their real height, relayouts, a window resize); `updateSelUI`, the funnel every image-set change
already goes through, since a tile appended to a short Wall column changes no observed box; and the
start and end of each sweep in `hydratePage` (the dot, and the end that drops the `+`).

## Lightbox = paged reader

**Lightbox = paged reader** (already sequential): click any tile → prev/next, an `N / total` counter, a
thumbnail filmstrip, a timed slideshow. The **⟷ Fit width** toggle (`F` key, `galleryFitWidth`, persisted
+ options checkbox) fills a tall page to the WIDTH and scrolls it — for reading a single manga/comic/scan
page — instead of shrinking the whole page to fit; the `.lb.lb-fit` class switches the chrome to
`position:fixed` so it stays pinned while the image scrolls under it.

## Videos — plain-source only

A `<video>` whose source is a plain http(s) file (`videoSrc`: currentSrc, src, or a playable
`<source src>`) becomes a tile. It is collected in the same document-order walk as the pictures
(`eachGalleryMedia`), so the Ordered layout keeps it in sequence. A `blob:` source is a
MediaSource stream that only the page's own element can attach (YouTube, X, Instagram), and a
`data:` one would put the whole file into the hide patterns; both are skipped, as are iframe
embeds, which the overlays keep out.

- **Nothing autoplays in the grid.** A video tile is a still with a play badge: its poster
  (`preload=none`, so nothing of the file loads), else its first frame (`preload=metadata`).
  Clicking the tile elsewhere opens the big view.
- **The badge plays it in place** (`playInTile`): the tile becomes a player with the browser's
  own controls and sound. Chrome keeps a click on its control bar to itself, so a click that
  reaches the tile is on the picture and opens the big view, as on any other tile; the "open
  large" button (`.tile-open`) does the same. A tap is left to the player, since it is what brings
  the bar up on a touch screen, so the tile drops its `href` (an `<a>`'s activation would navigate
  to the file).
  Starting it focuses the player, and a focused tile player takes Space (play/pause) instead of
  the grid scrolling it away. Its fullscreen resizes the viewport, so the resize re-layout is
  skipped while the gallery's shadow root reports a fullscreen element; a rebuild would destroy
  the player mid-fullscreen. The shadow root's, never the document's: the toolbar's full-screen
  button makes `<html>` the document's fullscreen element, and the grid must follow that resize.
  Starting, resuming or unmuting a tile claims it (`claimTile`, `tileVideo`), and the
  `galleryOtherVideos` setting (Options, Image gallery card) says what that does to the tiles
  already playing: `mute` (the default) mutes them and they keep playing, so one is heard;
  `pause` pauses them, one plays at a time; `play` leaves them alone, sound and all. In mute
  mode a tile muted for another (`autoMuted`) gets its sound back when it is claimed again, and
  a paused tile is never muted. The `play` event a tile's own start queues is skipped
  (`ownPlay`): it can run after a later tile took over, and claiming then would take the sound
  back from the tile just started. The big view, close and a re-layout stop every tile (a
  re-layout spares the one a "Play N videos" run is on): the first two pause them all explicitly
  (`pauseTiles`), since the overlay is only covered or hidden, and the browser pauses a tile that
  a re-layout removes.
- **Big view:** `.lb-video`, with native controls, replaces `.lb-img` (`showLbMedia`) and starts
  where the tile's player stopped, else at the beginning (`tileTime`), with sound unless the user has muted
  the videos (`galleryVideoMuted`); a refused play (no user gesture, as on a slideshow advance)
  retries muted (it joins `autoMuted`, so the next video has its sound again). It sits above
  the prev/next click bands and stops short of the filmstrip, both of which would otherwise cover
  its controls; Fit width does not apply to it, since filling the width would push its control bar
  under the strip or off screen. The controls report the `<video>` as the click
  target, so the outside-click close excludes it. Every exit (another slide, closing the big
  view, closing the gallery, which only hides the overlay) pauses and unloads it (`stopLbVideo`).
- **Space** plays/pauses on a video slide and is "next" on a picture; arrows stay prev/next.
- **Slideshow:** a video holds its slide until `ended` (`waitsForEnd`), and `applySlideSecsLive`
  skips such a slide, or a +/- press would fire an overdue dwell mid-video. One that fails to
  load gets the dwell.
- **One video after another**, pictures skipped, in both views:
  - **The grid's run** (`chain`, the toolbar's "Play N videos", shown from two videos up) starts at
    the first video on screen and plays each in its tile, bringing the next into view. It ends after
    the last one, on its button, on auto-scroll, when a clip ends wholly out of sight (the user
    scrolled away, and pulling the grid back would do so again every few seconds; a run whose own
    scroll has not landed yet, as in a background tab, goes on: `arriving`), and when one ends in
    the browser's own full screen (the next tile would play unseen behind it). A file that will not
    play is passed over: a poster tile loads nothing until then, so only the run finds out. A
    relayout moves the run's tile instead of remaking it (`tileFor`): a video put back in the
    document within the same task never pauses.
  - **Auto-next** in the big view (`galleryVideoNext`, off until its button is pressed, then
    remembered) does the same through `playNextLarge`, and passes a file that will not load the way
    the user was going (`lbDir`), so ⏮ gets past one. A run enlarged on a video carries over
    without being saved (`nextOn`), so the button shows on; closing the big view, or opening a
    picture, ends the run. The slideshow outranks it while it plays.
  - **Skip and back** (`.lb-skip`, video slides only) go to that same next video, or the one before,
    at once (`nearVideo`), with Auto-next on or off. Each is disabled where there is none on its
    side, while the arrows wrap. The pill it sits on fades when idle but keeps taking clicks while
    the pointer rests on it, or the next press would reach the backdrop and close the big view.
  - **A clip the page loops** never fires `ended`, so `syncAutoNext` takes `loop` off the big
    view's video while the slideshow is on or auto-next has a video to go to, else puts it back.
    A tile never loops.
- **One speed, volume and mute for every video** (`galleryVideoRate`, `galleryVideoVolume`,
  `galleryVideoMuted`), kept across opens. A change in any player's own controls becomes the
  setting and reaches the others (`watchVideoPrefs`); the big view also has a speed menu, listing
  the speeds of Chrome's own. A player's mute is always `galleryVideoMuted || autoMuted`, so a
  value that differs is the user's and one we set is never saved as theirs. A new way to silence a
  player must go through `autoMuted`, or it is taken for the user's and mutes every video.
- **Pictures only / Videos only** (the toolbar's two `.kind` buttons, shown while the gallery holds
  both). Neither pressed shows everything, a second press lets go, and every open starts with
  neither. `collected` is everything found and `images` the view of it (`showKind`), so whatever
  reads `images` follows them: the count, Select all, the downloads, the big view, the run.
  Switching never re-scans the page, which would lose what a virtualized list has since dropped. A
  merge keeps an entry of the other kind without counting it as found, so auto-load under "Videos
  only" on an endless feed of pictures still stops at `END_SWEEP_MAX`. To keep the bar on one row
  they can cost the Wall/Ordered switch its words (`fitBar`).
- **Counted wherever the mode is picked** (`countMedia(true)`, and the sentinel's `countImages` before it):
  a page of videos opens in the gallery from the icon and by auto-open under Smart pick. The reader's
  "Images · N" badge (kept current while the reader is open: `watchImages` in
  `reader.js`) names pictures, so it counts pictures only. The gallery's total (the N in
  "0 / N selected") includes video tiles.
- **Downloads:** a single video goes through `chrome.downloads` like a picture (no bytes through
  the worker; a URL without an extension saves as `.mp4`). A ZIP leaves selected videos out and
  says so (`galleryZipVideosSkipped`): the worker returns each file as base64 in a message, and
  a video's megabytes would ride in one.
- **Picture-only paths:** the hide menu offers a video only the URL scopes (`findImgFor` finds no
  `<img>` for it, so "in this spot" is absent), and page-scroll sync on open/close ignores videos
  (a close with a video tile on top restores the saved page spot).

## The page's scroll and the grid follow each other

The reader's rule (`docs/reader.md`), for pictures, so an accidental quit and a reopen land on the
same tiles, and a switch between the two modes keeps the place. CSS background images have no
element and never take part.

- **Pairing:** a tile matches a live `<img>` that answers to its URL, by any URL the image carries
  (`liveUrls`: currentSrc, src, every srcset candidate by the shared `OBR.srcsetUrls` tokenizer,
  the lazy attribute). A tile keeps the URL
  `collect()` saw, and an image changes its own as it loads: an unloaded srcset image is collected
  as its largest candidate, then loads the one its `sizes` pick (WordPress emits this markup on
  every content image). Visibility is the reader's: a box, not `OBR._clipped` (a carousel, a
  collapsed box), and not `pinned` under a sticky or fixed ancestor, which is always on screen and
  says nothing about where the page is. A box that scrolls the image vertically ends that walk,
  so a fixed app shell or a scrolling modal still counts as page content, and the body never
  pins (pinning it is how a site locks its own scroll). The hide menu's image lookup
  (`findImgFor`) and its "Images in this spot" preview pair the same way.
- **Merges and URL hides pair by what an image loads as** (`loadedAs`: its srcset candidates,
  else its src). A merge folds an `<img>` that is already a tile under another such URL into
  that tile (or every such image comes back as a second tile once it loads), handing it the
  larger variant and the size it now has. A URL hide matches any of them, so "Hide this image"
  on a tile collected before its photo loaded still hides the photo, and Unhide finds the
  pattern again. This is narrower than `liveUrls` on purpose: a lazy attribute a carousel left
  stale, or a placeholder src that a lazy loader gives every image, would merge different
  pictures.
- **Open:** the grid starts on the tile of the page's first on-screen image (`pageImages`, read
  before the scroll lock, which drops the scrollbar and can reflow the page). It stays at the grid's
  top when that tile already starts in the top half of the grid's first screen: a page at its top,
  or a short window where no tile fits whole. An image the filter hides has no tile; the next
  on-screen image stands in.
- **The cue:** on an open the page placed, the tiles on the grid's screen whose pictures the page
  had scrolled past dim, hold, then fade back (`cueOpen`), so the edge of the gray is where the
  page stood. The pictures on the page's screen and everything after stay as they are. A URL
  counts as scrolled past only when no copy of it is on the screen or below (`pageImages`), since
  a thumbnail strip at the top reuses every photo's URL. It runs on the reader's spotlight timing
  (`OBR._spotFade`, `OBR.SPOT_MS` in `settings.js`). A page at its first picture has nothing to
  gray. An exact reopen, on the spot a page-syncing close left, gets no cue, since its screen
  is the one the user left; a reopen after an unmoved close is placed by the page again and
  plays it again. Reduced motion holds the dim, then drops it. Close cancels it.
- **Close:** only a grid that moved moves the page. Moved means the big view is open, or the top
  tile or its offset is not what open placed (`openTopUrl`/`openTopOffset`; the offset counts, or
  scrolling within one tall comic page would read as unmoved). Tiles are compared by URL, since
  hiding an image renumbers them, and a re-collect can give the same picture a new URL, so a
  live copy that answers to the open's URL is the same picture. The page then scrolls to the live copy of the grid's top tile, or of the picture in
  the big view, via the shared `OBR._revealOnPage`. The live copy is the LARGEST visible one
  (`liveCopyOf`), so a thumbnail strip reusing the URL, earlier in the page, does not win. With no
  visible live copy, or an unmoved grid, it goes back to `savedPageX`/`savedPageY`.
- **Exact reopen:** a close that synced the page remembers the tile, how far it was scrolled past,
  and where on screen it left that image's live copy (`closeSpot`, in memory only). A reopen with
  that copy still at the same spot restores exactly that, offset and all; anything else measures
  the page again. It compares the image, not `scrollY`: an article in its own scroll box (an app
  shell) never moves the window. An unmoved close keeps the spot its open restored, since it puts
  the page back where that open found it.
- **Tiles reserve their box** from the collected size before they decode. The open places the grid
  synchronously after `render()`, and a tile without height (say, a page image fetched in CORS
  mode that the tile's plain fetch cannot reuse) would leave every tile at the top.
- **"Load all" still means all.** Chunks sweep from where the page stands, but a grid opened
  mid-page owes the page above, since a feed that unmounts what scrolled past never mounted it
  while the grid was open. "Load all" pages through that from the very top on its own cursor
  (`topY`), then carries on from the chunks' frontier, so neither leaves the other a stretch
  already swept (a chunk that finds nothing new pauses loading). The cursor survives a step budget
  that runs out.
- Which way each open and close went lands on the debug-timing line (`at=`) and in
  `OBR._diagGallery()` (`openAt`, `closeAt`), a thrown scan or reveal with its own reason.
  `openAt` ends with the cue's decision (`cue: 3 scrolled past dimmed`, or why there was none).

## Image filter — hide avatars / repeated noise

**Image filter — hide avatars / repeated noise** (`gallery.js` + `settings.js` `obr_hidden`). Forums
flood the gallery with profile pics — a DIFFERENT URL per user, so dedup can't merge them and they
clear the 80px min-size filter. Two zero-new-permission layers: (1) a **high-precision avatar
auto-filter** (`isAvatarish`, `settings.galleryHideAvatars`, default on) drops avatars/emoji/badges,
matched on the element's avatar/gravatar/emoji **class/id/alt/src/lazy-URL token** OR a **profile-link wrapper
around a small near-square image** — deliberately NOT size-based (album art / product shots are small
squares too). The lazy URL matters because a forum's below-the-fold avatars and emoticons are lazy
`<img>`s with only `data-src`, and a rescued lazy image skips the size filter; two URL shapes cover
them: an avatar CDN host (`//avatar2.site/…`) and an emoticon folder (`/emotion/`, `/smilies/`).
Pinned by `tests/fixtures/forum-lazy-noise.html`. It runs inside `eachGalleryMedia`, so `collect()` AND `countMedia()` exclude the
same set — auto-filtered images are TAGGED, never silently vanished: they ride the same "N hidden"
count/reveal, and Unhide on one stores a per-image **`+<target>` allow entry** that overrides the
auto-filter from then on (the false-positive recovery path). (2) a manual **⊘ Hide** control on each
tile → a scope popover. The ELEMENT scope **"Images in this spot"** LEADS and carries the
recommendation — it's what discriminates when URLs can't (content and avatars on the same CDN path):
a CSS selector stored as a `css:`-prefixed entry (`selectorScopeFor`: the image's own semantic class →
a stable ancestor class + ` img` → `OBR._cssPathFor` unique-path fallback, which needs `reader.js` —
always loaded before `gallery.js` in the real injection order, guarded for the gallery-only harness),
matched element-level via `img.matches()` in `eachGalleryMedia` (`<img>` only; background/`<source>`
entries stay URL-filtered). Below it, three URL scopes (`OBR.hidePatternsFor`: this image / its
folder — snapped to a known avatar path token when present / its whole host) — **absent for
data:/blob: images** (their "pathname" is the whole base64 payload, a sync-quota poison; the element
scope is their tool). **Hovering a popover option live-marks the tiles that scope would hide**
(`previewHide`, `.hide-preview`), and the element option shows its live match count — blast radius
visible before choosing. Everything is stored **per-site** in the `obr_hidden` sync map, bounded by
host count AND serialized bytes (`HIDDEN_MAX_BYTES`, mirrors `obr_picks`; plus a per-pattern length
cap); entry prefixes: none = URL glob (matched by the shared `globToRegExp` over `host+pathname`),
`css:` = element selector, `+` = per-image allow — `urlMatchesHidden` skips the prefixed kinds.
`collect()` drops matches (tagging them `hidden` while peeking), and `countMedia()` — the toolbar
auto-pick, auto-open's check and the reader's badge — drops the same ones through the shared `urlHidden`/`imgTagged`.
The patterns live in storage and the gallery loads them on open, so each count caller runs
`loadImageFilter()` first; a count taken without it ignores the site's Hide rules and Unhide allows. A **"N hidden · Show"** toolbar
toggle (kept fresh by `mergeNewImages` too, for lazy-hydrating pages) reveals them dimmed with an
Unhide button (manual hides: drops the matching pattern, re-testing `css:` entries against the live
element; auto-hides: stores the `+` allow), plus a one-tap **Undo** on the last hide. The Options page lists + removes
hidden patterns per site (scoped like saved picks) and carries the avatar-toggle checkbox. Only the
gallery is filtered; the reader is untouched.

## Gallery downloads

**Gallery downloads** (with the reader's EPUB, whose pictures take the same path, one of two network
features beyond loading the pictures and videos an overlay shows; the other is the Report page's web
form): content scripts can't call `chrome.downloads` or
fetch cross-origin, so `gallery.js` messages `background.js` — `obr-download-one` →
`chrome.downloads.download` (no host perm needed); `obr-fetch-bytes` → SW `fetch` (needs
`host_permissions`, sent with `credentials:'omit'` so no logged-in content is captured; an image
behind a login fails into the per-image "failed" count and can still be single-downloaded) returns base64,
and the gallery builds the ZIP in-page (`OBR._buildZip`) and saves it via a blob `<a download>`. Hence
`downloads` + `<all_urls>` as **optional** permissions (`optional_permissions` / `optional_host_permissions`),
requested on first use — not held at install. **What a ZIP actually REQUESTS is per-origin, not
`<all_urls>`**: `permsFor(msg)` derives `*://<hostname>/*` per image URL from `msg.urls`, so downloading an album
grants only the CDNs it came from. NOT scheme-pinned (an http image 301s to https and the SW fetch
follows the redirect out of its own grant) and port-stripped (port-less matches any port, and it
keeps the shape identical to `originsForRule`) — note `permissions.contains` does NOT reject a
ported pattern, so the strip is about consistency, not API validity. `<all_urls>` stays in the manifest as the declared maximum (images can live anywhere)
and remains reachable as a deliberate "Allow all sites instead" opt-out in `permission.html` — never
the default. This is what keeps the options **Site access** card meaningful: a broad grant subsumes
every per-site row, so taking one silently would leave them all redundant.

**The permission window's address names no site.** Chrome keeps every address in the browsing history, an
incognito tab's request included, so the worker leaves what to ask for in `chrome.storage.session` under
`OBR.PERM_PREFIX` plus the random `request` number, and only that number is in the address. The entry stays
until the window is answered, closed or withdrawn, so a reload still knows what to ask. When the worker has
stopped and the window is closed unanswered, nothing sees it go, and the entry stays in memory until the
browser quits.

**A ZIP's bytes travel one picture per message.** Chrome refuses an extension message over 64 MiB
(measured in `gallery.spec.js`): a large selection sent back as one base64 reply would never arrive, and the
page would take the silence for a permission wait. The ZIP
first sends `{ askOnly: true }` over every http(s) URL: the permission ask, which fetches nothing and is
the only send that can open the prompt, so the only one whose `null` waits (`retryUntilAnswered`).
The two steps are `OBR.askForPictures` and `OBR.fetchPictures` in `settings.js`, shared with the EPUB.
The second asks for each picture with `noPrompt`, `FETCH_LANES` at a time, and turns its
bytes into a `Uint8Array` as it lands; a `null` there is that picture failing. The worker stops
reading a picture that would pass `REPLY_MAX` as base64 (`fetchBytesBase64` in `background.js`), so one
too big to travel alone lands in the failed count instead of breaking the reply; `fitReply` holds a
reply of several to the same limit. A `data:` or `blob:` picture skips the worker: the page reads it
itself (`OBR.readFromPage`), which needs no permission. The
archive is built in the page's memory and `zip.js` is not ZIP64, so a selection past
`OBR.ZIP_MAX_BYTES` stops with `galleryZipTooLarge` and saves nothing.

**A picture its site refuses the worker is fetched from the page** (`readFromPage`). Some picture
hosts turn away a request that names no page (no `Referer`), and a worker's never does; the page's
own request names it, as its `<img>` did, and is readable where the host allows any page to read the
file (CORS). The worker marks such an answer `refused`, and only that one is tried again: a "no" to
the prompt, or an address the worker will not touch (`isBlockedTarget`), stays a failure. So does an
answer with no bytes in it, from either side. The second try has its own limits:

- **30 seconds with nothing arriving, body included** (`PAGE_FETCH_MS`): the page's request has nothing
  like the worker's own lifetime to end it, and the ZIP button waits for the last picture. A slow
  picture that keeps coming is waited for. A site that sent no reply at all is not asked again in that
  download.
- **The answer must come from the site that was asked.** A redirect is followed by the browser before
  a script can see it, so an answer from another host is thrown away: it may be one the worker would
  not touch, or a site the user gave no access to.
- **Not where the page keeps its address from the site** (`sitesKeptFrom`): a `no-referrer` or
  `same-origin` policy in the page's `<meta name="referrer">`, or on an `<img>` of that site
  (`same-origin` does not keep it from the page's own site, so a picture there is tried). Even
  without a `Referer` the request would name the page's site in its `Origin` header. A policy the
  page's server sends as an HTTP header is not readable from a script; there the second try goes out
  without a `Referer` and with that `Origin`.

