# Text reader internals (`src/content/reader.js`)

> Deep reference, loaded on demand. `AGENTS.md` holds the always-on architecture map,
> conventions and cross-cutting gotchas; this file holds the detail you only need while
> actually working on this area.

Everything specific to the two-page text mode: how a page is rendered and paginated, how a
turn is animated, how print/PDF is built, how position survives re-pagination, how the user
overrides a bad extraction, and the layout traps that produced blank pages.

## Rendering and pagination

The base model — Readability into an open Shadow DOM, styling via `adoptedStyleSheets`, pagination
as CSS multi-column where a "spread" is N columns-per-view — lives in `AGENTS.md` under
Architecture, because you need it to orient in the codebase at all. **That is the single source;
don't copy it back here.** Everything below builds on it.

**The spine shadow** (`.obr-spine`) is a separate box centred on the paper, so it lands on the middle
gap only for an even split; `layout()` hides it for odd counts and one page per view, and whenever
Options' Spine shadow (`spineShadow`) is off. Turning it off never touches the gap, which is
`gutter` alone. `layout()` hands the gap to the CSS as `--obr-gap`, and the shadow takes the smaller
of 60px and that, so a narrow Spine width cannot lay the shadow over the text.

## Vertical right-to-left text (`verticalText`)

Off by default. When on, an article whose extracted text is mostly Chinese or Japanese
(`cjkShare` >= `CJK_MIN_SHARE`, first 20k characters) lays out in vertical columns that run right to
left; anything else stays horizontal, setting or not (`verticalOn()`). The Aa row shows only on such
an article; the Options row always shows.

`cjkShare` weighs Han + Kana characters against everything else there is to read, where **a run of
other letters counts as two characters**, however long: by the letter, one product name outweighs a
sentence, and a Chinese article full of them would read as English. Two is about what an English word
takes to say in Chinese, so a page that gives every sentence in both languages comes out near the line
and usually stays horizontal, and so does an English lesson full of Chinese examples. Hangul counts by
the syllable, so a Korean text that writes out its Chinese characters stays out. A listing is left out
(`proseOf`), because its commands say nothing about the language of the article. A `<pre>` that is
itself mostly Chinese or Japanese counts: archived messages and plain-text novels are set in one. The
same answer (`cjkArticle`) decides the footer's V hint, the V and H keys, and the language an EPUB
declares when the page's own tag names some other one (`bookLang`).

- **Mechanism: `column-wrap`, gated on `OBR.verticalSupported()`** (`CSS.supports('column-wrap',
  'wrap')`, Chrome 145+). `.obr-vertical .obr-pages` is `writing-mode: vertical-rl` with
  `column-count: 1`, `column-wrap: wrap`, `column-height: colW` and `row-gap: gutter`: each
  wrapped row is one page, the rows stack along the block axis (leftwards), so `scrollWidth`
  still counts pages and `applySpread` only flips the sign of `translateX`. Without support the
  Options and Aa rows are disabled (the Aa row with a note) and the reader stays horizontal; plain multicol
  in vertical-rl would instead stack its columns top to bottom, which is not a page.
- **Direction.** The next page is on the LEFT: ArrowLeft and the left edge band turn forward,
  ArrowRight and the right edge band back; Space / PageDown / ArrowDown stay "next". The
  progress fill hangs from the right edge. `colOfEl`, `readingAnchors` and `reachedColumns`
  measure from the strip's right edge in vertical mode. Switching modes keeps place by the
  paragraph being read (`readingAnchors`, then `anchorSpread`), not by `readingFraction` as a
  font change does: vertical text sizes and places pictures differently, so the same fraction
  lands on other text. A resume after reopening is still fraction-based.
- **The article's `lang` goes on `.obr-content` only while it is vertical** (font fallback, CJK
  punctuation forms). In horizontal text it would turn on `hyphens: auto` and re-paginate every
  reader who never chose vertical text.
- **Page turns slide.** The book and curl turns are gated off in `flip()` (their clone geometry
  assumes left-to-right columns); the turn code itself is untouched. Print / PDF stays horizontal.
- **Percent sizes do not resolve here** (the inline axis of a vertical flow is open-ended), so
  every cap is in px through `--obr-colw` and `--obr-colh`, which `layout()` sets. A list's or
  a quote's inline padding sits at the TOP in a vertical flow, so a page-tall box inside one
  would run off the bottom and be clipped: `sizeIslands` gives each horizontal box the height
  its place leaves (`roomAlong`, the inline-axis twin of `roomFor`) as `--obr-room`.
- **Pictures reuse `classifyPlates`, and share the page with the text.** In vertical mode a
  picture becomes a plate when it is an `<img>` that is not icon-sized (<= 2 x font size, kept
  inline as `obr-vinline`), not in a table, and either captioned (`<figure>` + `<figcaption>`
  holding that one picture, whatever its size) or a content picture wider than a third of the
  page. A plate flows on with the text, unbreakable (`break-inside: avoid`), set off by a 1em
  gutter on either side: a bare picture is its own box, drawn at its own size within the page
  and the height its place allows (`--obr-room`); a captioned one is a horizontal-tb flex box as
  tall as the page and as wide as its picture (`--obr-fw`), picture over caption, the pair
  centred down the page. The stylesheet cannot give that box its width (the caption wraps to
  whatever width it gets), so `fitVerticalFigures` lays each box out a page wide, reads its
  picture's width, and writes it back, never under the floor below.
  - **Room left runs ACROSS the page.** Lines stack right to left, so a plate spends its own
    width of the page's width, and one wider than the room left moves to the next page,
    leaving that room empty (measured on `vertical-pictures.html` at 1280x800, page 544x748:
    12 pages, 2.61 pages of summed empty space when every plate took a page of its own).
    `fitVerticalFigures`, `fitTallFigures`' twin, narrows each plate that moved, in document
    order, into the room it left behind (`--obr-fw`, the box's width or the bare picture's
    `max-width`; the height follows the picture's shape), never below `FIT_MIN_FRAC` (35%) of the
    page width; below that the room stays empty and the picture keeps its full size on the next
    page (same fixture: 8 pages, 0.67). It is the same one forward sweep with verify-or-revert,
    re-run from scratch on every layout, and `OBR._fitPass = false` turns its narrowing off.
  - **Both gutters are paid** when measuring the room: Chrome does not truncate the gutter that
    adjoins the page's end at an unforced break, so a plate narrowed by the text-side gutter
    alone still does not fit, is put back, and every plate after it stays where it was.
  - **Tables and strips keep their own pages; a code block stays a horizontal block in the
    flow.** An outer table's wrapper (`.obr-vtable`, added at render in every mode; "Tables"
    has the horizontal one) is here a horizontal-tb island one page in size with
    `break-before/after: column`.
    Long pictures are cut into strips one page tall, one per page, right to left: each band
    sits centred in a page box of its own (`.obr-strip-page`) and keeps its own size, so a click
    beside it is on the box and turns the page (`onPicture`), and a strip's picture is found
    through `closest('.obr-strips')`, not its parent. `fitTallFigures` skips vertical mode.
- **`colOfEl(el, true)` reads the last fragment's own left edge.** A horizontal block's last
  fragment fills its column, so its right edge minus a column width is that column; a vertical
  one ends wherever its last line does, partway across the page. The horizontal formula would
  count most paragraphs one page early there, and close would scroll the page past the reader.
- **Text details** (`prepareVertical`, once per render): `text-orientation: mixed`; a run of 1 to
  3 digits standing alone becomes `span.obr-tcy` (`text-combine-upright: all`), longer numbers
  and digits glued to Latin, `%`, `.` or `:` stay sideways; a paragraph that already opens with
  an ideographic space gets `obr-vindent` so it is not indented twice; inline SVG stays
  horizontal; the content takes `lang` from `article.lang`, which picks the CJK punctuation
  forms where the font has them.
- **Quotation marks** (`bracketQuotes`, from `prepareVertical`). Curly quotes are Latin-font
  characters that lie sideways in vertical text, where a quotation takes corner brackets; `「」`,
  `《》` and full-width `（）` already turn through the font. Each quote of a pair goes in a
  `span.obr-vquote`, and the stylesheet draws ﹃ ﹄ or ﹁ ﹂ beside it (`::before` / `::after`, from
  `data-open` / `data-close`) while setting the quote itself at size 0, under `.obr-vertical` only.
  **The text node keeps the page's character**, so horizontal text, find-in-page, text offsets
  and the page-to-reader pairing never see a bracket; swapping the character would need undoing
  in each of them. Copying needs one step more: the clipboard's HTML carries computed styles, so a
  quote at size 0 would paste invisible into a rich editor. A `copy` listener sets `obr-copying` on
  the overlay until the next frame, which gives the quotes their own size while Chrome writes the
  clipboard; its own HTML keeps the links, lists and bold around a partial selection, which a
  cloned range would lose. It listens on the window, capturing: after Select All, with nothing
  selected in the reader, the event fires on the page and never enters the shadow root. The bracket sits on the quote's outer side, so the line-breaking rules
  for opening and closing brackets apply to it.
  - `quotePairs` pairs per block, across the tags inside a line. A `’` standing where an
    apostrophe does (don’t, students’ books, ’90s) never closes a pair, and a quote with no mate
    keeps its own shape: a quotation running over several paragraphs opens each one and closes
    only the last, so its earlier opening quotes stay curly.
  - A drawing, a picture, a formula, a player and a custom element count as part of the line they
    stand in. The text inside a `video`, `audio` or `canvas` is a fallback nobody sees, so its quotes
    pair with nothing, which is why those three are handled here and are not in `INLINE_TAGS`.
  - `bracketQuotes` inserts the span before it moves the quote. `pageSpot` holds a live Range over
    the first character on screen, and taking that character out of the line first collapses it, so
    the reader opens on the wrong spread.
  - Code, tables and a caption in a plate box (set horizontally) keep their curly quotes.
  - A generated bracket takes neither the text-selection colour nor the opening spotlight's dim.
- **Known limits.** A multi-picture figure stays in the text flow as an ordinary block, outside
  `fitVerticalFigures`. A number split across tags
  (`<b>20</b>26`) is two upright pairs, since digits are matched per text node. The apostrophe
  test reads a `’` by its neighbours only, so two quotations pair wrong: a `’` used as a foot or
  inch mark (“他身高6’2”，真高。” closes at the inch mark), and ‘yes’ in “‘yes’ and ‘no’”, where a
  Latin word follows the closing quote and the pair stays curly. Dragging selected text into a rich
  editor still loses its paired quotes, because a drag fires no `copy` event. The page's own
  vertical CSS is not read: Readability drops styles, and the layout comes only from this
  setting.
- **First-run card** (`welcome.js`): shown only when `chrome.i18n.getUILanguage()` is zh-TW /
  zh-HK / zh-MO / zh-Hant and the browser supports `column-wrap`, and only while
  `verticalAsked` is false; either button writes `verticalText` and `verticalAsked`. Closing
  the tab writes nothing, so the setting stays off, and existing users never open the page.
  The card's copy exists in English and zh_TW only (the other catalogs carry the English, to
  keep the key sets equal). A zh-HK / zh-MO / zh-Hant browser reads zh_TW: Chrome maps it there
  itself, and the Language setting's Follow Chrome holds it there (settings.js, "UI language"),
  so the card speaks Traditional Chinese like the rest of the page. The Options row needs no separate unsupported note: its hint already ends
  with the Chrome version it needs.

## Input model — three tap zones, and one rule about mouse-compatibility events

**Letter keys** (`LETTER_KEYS`): `J` / `L` previous / next page in reading order (the arrows swap in
vertical text, these do not), `I` starts the picker, `X` starts ⊘ Remove, `V` / `H` set Aa's vertical switch and, where that
switch is missing or disabled, only say why in the status pill. They work in either case, never with
Ctrl, Alt or Cmd held, never while focus is where letters are typed or pick an option (`TYPING`: a
text input, textarea, select or editable element; a checkbox, radio, slider or button takes none),
and they stop at the reader, since `J` and `L` are common shortcuts of the page underneath. Every
letter, `T`, `F` and `P` included, is read through `keyName`. A letter of another script (Russian,
Korean) goes by its place on the keyboard (`e.code`), and so does the Turkish `ı`, the one Latin
letter that does; not while typing in a field, nor with Alt or AltGr. Every other key is what it
says: the letters of Dvorak and AZERTY, an `è`, and the arrows and Esc that Neo puts on letter keys.

Paging is keyboard (`ArrowRight`/`Down`/`PageDown`/space and their reverses) **and** pointer. The
click handler in `build()` splits the viewport by width: below `EDGE_FRAC` (0.28) turns back,
above `1 - EDGE_FRAC` turns forward, and the middle band toggles the auto-hidden chrome **on touch
only**. A tap needs no touch listener to page — Chromium synthesizes a `click` carrying `clientX`,
which is all the handler reads.

The handler listens on the content rather than a blocking overlay, so text stays selectable; a
non-collapsed `root.getSelection()` suppresses the turn. It is `root.getSelection()`, not
`window.getSelection()`, because the content is in a shadow root.

**Every mouse listener in the reader is gated on `!touchMode`, and that gate is load-bearing.**
Chromium's tap sequence is `pointerdown` … `mousemove`, `mousedown`, `mouseup`, `click`, so a tap
fires the mouse listeners too. `mousemove` reveals the bars within 24px of the window's top or
bottom edge (anywhere else it only counts as reading activity, so a hand resting on the mouse
does not bring them up over the text). Un-gated, a tap that near an edge reveals the chrome
*before* the click arrives, so the centre band's toggle can only ever find it visible and hide it:
the tap looks dead. The `mouseenter`/`mouseleave` pair is gated
for the mirror-image reason: `mouseleave` does not fire reliably on touch, so `overControls` would
latch `true` and the chrome would never hide again. That is also why `setTouchMode()` clears
`overControls` on the way into touch — on a hybrid device you can hover the toolbar with a mouse
and *then* tap, and the `mouseleave` that would have cleared it is by then gated off.

`touchMode` is latched from `pointerdown`'s `pointerType` (capture phase, so toolbar taps count)
and **starts `false`** — it is deliberately not seeded from `(pointer: coarse)`, because it gates
real behaviour and a coarse-*primary* device driven by a Bluetooth mouse (Android tablet, ChromeOS
in tablet mode) would then lose hover-reveal and silently swallow the first click spent recovering.
The latch loses nothing: `pointerdown` fires at touch-start, before the compatibility mouse events,
so a session's first tap is already in touch mode by click time. `coarsePrimary` is a separate
constant used for the footer hint's *wording* only, so a phone does not open showing keyboard
shortcuts. `pen` is deliberately not touch — a stylus hovers, so it wants the mouse behaviour.

`tests/reader-touch.spec.js` pins all of it, and is the only spec that runs below
`singlePageBelow` (720) — i.e. the only coverage of the one-column layout a phone gets.

**A picture the page draws smaller than its own pixels opens in the picture viewer instead of
turning the page** (`zoomTarget` → `openZoom`, ahead of every other branch of the click handler).
The viewer shows it at its own width, never enlarged: a picture more than two screens tall at
that width scrolls, anything shorter is fitted to the window. It loads the largest file on
offer: the file a picture links to (most CMSs link the original), else the widest `srcset`
candidate, falling back to what the page shows. Esc, the ✕ or a backdrop click closes it on the
same spread. The rules, each pinned in `reader.spec.js` / `reader-touch.spec.js`:
- **Mouse: anywhere on the picture, the edge bands included.** The zoom-in cursor says so. It is
  decided on hover and on every mousemove (`canZoom` + `onPicture`), not at layout, because the
  drawn size moves with every relayout, late image and figure fit. "On the picture" means where
  it is PAINTED (`paintedRect`), not its element's box: a plate's box is the whole page and
  `object-fit` letterboxes the picture inside it, and a narrow cut picture's strips sit centred
  in a box as wide as the page. That empty margin shows no zoom cursor and is treated as page:
  an edge-band click there turns it. A margin inside a link to a web page still follows the
  link, since the link's box is the browser's. A picture already at its own size gains nothing in the
  viewer (`ZOOM_MIN_GAIN`), so a click on it still turns the page; so does one on an icon or a
  picture of unknown size (`isContent`).
- **Touch: the middle band only, and only while the toolbar shows.** A picture can cover a
  phone's whole page, and if edge taps zoomed there would be no way to turn it. While the toolbar
  is hidden, a tap on a picture brings it back instead: the middle band is the only touch route to
  it, and on a page a picture fills (a strip of a long picture, a plated photo) nothing else is
  left to tap. The next tap, with the toolbar showing, opens the viewer. Known gap: on a two-page touch layout a narrow picture
  centred in the left page sits inside the left band, so a tap turns instead of zooming.
- **A long picture cut into strips is always zoomable**: the viewer shows it whole, without its
  cuts (see the strips gotcha below).
- **A picture linked to its own file is always zoomable**, whatever its size (the thumbnail
  linked to its original is the classic case). The viewer stands in for the link, so a touch
  edge tap on it turns the page rather than leaving the reader for the bare file. A picture
  linked to a web page keeps its link.
- **The viewer is the overlay's sibling, never its child.** Inside the overlay, a backdrop click
  would bubble into the page-turn handler: in an edge band it would close the viewer AND turn the
  page.
  Being outside also keeps its mousemove from waking the chrome. While open it holds focus, so
  the document keydown handler only takes Esc and leaves every other key to the viewer's native
  scrolling.

**Video and audio in an article play in place, and a video plays only on the spread you see.**
`applySpread()` ends in `pauseHiddenVideos()`, so every route to a new spread (turn, Home/End, a
relayout's re-anchor) pauses a playing `<video>` whose column is no longer on the spread; coming
back, it stays paused until the user presses play. A capture-phase `play` listener on `.obr-pages`
does the same for a video that autoplays WITH sound off-spread (allowed once the page has had a
user gesture), which would otherwise play unseen until the first turn; media events do not bubble,
but they pass a capture listener. It acts on `autoplay` videos only: any other play is the user's
(a media key, the browser's media controls) and plays on until the next turn. `pauseHiddenVideos()` measures only a playing video, so idle ones
cost one `querySelectorAll` per spread change.
- **Two kinds are never paused** (`leaveAlone`). A muted autoplay clip (`autoplay` + `muted`, the
  GIF-style loop, often with no controls): Chrome already plays it only while it is visible,
  pausing and resuming it as it leaves and re-enters view, and the strip's clipping counts. A
  `pause()` from script cancels that for good, so pausing one froze it with nothing to click.
  Pinned by the `muted autoplay clip` test, which passes on Chrome's behaviour alone. And a video
  in picture-in-picture, which is on screen in its own window wherever its page is.
- **`<audio>` is left playing** on purpose: listening while reading on is what an audio player is
  for. `close()` pauses video and audio both, because closing only hides the host and a hidden
  player plays on with no control left to stop it (each open re-renders, so nothing stays paused).

Three rules keep the feature from fighting the player, each pinned in `reader.spec.js`:
- **A click on a player with controls is the player's**: `video[controls]`/`audio` sit in the click
  handler's exempt list with links and buttons, or a click on one in an edge band would turn the page
  AND pause it. A controls-less clip ignores clicks, so the edge band over it still turns.
- **A fullscreen video owns the keyboard**: the keydown handler returns while
  `root.fullscreenElement` is set, so arrows seek, Space plays and Esc leaves fullscreen instead of
  turning (and pausing) behind the video.
- **No relayout while a reader video is fullscreen**: the window resize that fullscreen causes would
  re-paginate the strip at full-screen size and can leave the reader on another spread. The check
  runs when the resize debounce fires, not at the event, so it holds whichever of the resize and the
  fullscreen-state change lands first. `pauseHiddenVideos()` also does nothing while fullscreen,
  for the late-media relayout that can still run. The test stubs the fullscreen state, since
  headless never resizes the window on fullscreen.

**A turn past either end is answered, never dropped** (`bumpEdge`, reached from `flip()` for keys,
edge clicks and taps alike). The book nudges about 10px the way the turn would have gone, and the
footer comes up with the indicator reading "End of article" / "Start of article" ahead of the page
count. The label lasts until the next `applySpread()` rewrites the indicator. A full last spread
gets no colophon (it only fills a blank page), so without this it looks like any other spread and a
next-key press reads as broken. Reduced motion, or a turn still in flight, skips the nudge but
keeps the label.

## The toolbar — Aa, ⋯, and a width fit instead of breakpoints

The topbar is the mode switch, the title, and then **Aa · ◐ · ⛶ · [Pick] [Remove] [Print] [Markdown] · ⋯ · ✕**. Aa
is a popover with text size, reading font, theme, columns and Max book width (the `+` `−` `T` keys
reach size and theme; the columns row is hidden at one page per view, where the count does nothing); ◐
cycles the theme in one tap, as `T` does; ⋯ is a menu with everything else. The Aa and ⋯ popovers
are hand-rolled (`togglePop` / `closePop`) because the `popover` attribute needs Chrome 114 and the
manifest's floor is 102. They live inside `.obr-topbar`, so the
page-flip click handler already ignores clicks in them; a click anywhere else while one is open only
closes it (no page turn), Escape closes it before it closes the reader, and `scheduleHideChrome`
never hides the bar while one is open. Keyboard focus in a bar holds it too, but a mouse click must not:
the click leaves focus on its button, and the next key turns that into `:focus-visible`, so each bar
hands a clicked button's focus back to the page, and re-arms the hide when focus leaves it. A popover
hangs from its button's right edge, and on a phone
Aa sits near the middle of the bar, so the room to its left can be less than the Aa popover's
width (a 250px minimum, more where a language's labels run long). Shrink-to-fit gives an absolutely
positioned box only the room left of its `right` offset, so nudging it after it renders never widens
it: `togglePop` measures its natural width (`width: max-content`, capped at the window by the CSS)
and moves `right` in until that width fits with an 8px margin. The font list and the site line
don't count toward that width (see Reading font), so a long font or host name can't push it out.

**Text size** has its range in two places, `FONT_MIN` / `FONT_MAX` in `reader.js` and the slider in
`options.html`; `options.spec.js` fails when they disagree. The top is set for a large monitor, so on
a small window or with four columns a page can be narrower than one long word (an address, a
command). `overflow-wrap: break-word` on `.obr-content` breaks such a word across lines; without it
the word runs past the page edge, where the page clips it.

⋯ always holds **⤓ EPUB**, Share, Settings and Report. EPUB has no inline button at any width: the bar
is full, and a saved book is an occasional act.

**Pick, Remove, Print and Markdown are `FLEX_ACTS`**: inline while the bar has room, in ⋯ when it does not —
each has a twin menu item, and exactly one of the pair is shown. `fitControls` decides by MEASURING,
not by breakpoints, because labels differ by locale (a fixed width either strands room in English or
overflows in Russian). It shows everything, then drops the least-needed piece until the one row fits:
the inline actions from the right, then the reading-time meta, then the mode switch's text labels
(`.obr-compact`). Stopping at the first fit keeps the inline set a priority prefix. ◐ is never a
step: it always shows, because on a phone (no `T` key) it is the only one-tap theme switch. The
price is the title on the narrowest bars, which can fall below `TITLE_MIN` — about 60px at 360px
wide, less when the images badge shows. `fitControls` runs when the host is first shown, after
every render (title and meta change width), on resize, and when the picker ends — a resize during a pick is skipped while the host is hidden, and a cancelled pick re-renders
nothing, so without that call a narrowed window leaves ✕ off-screen. **The bar is
never allowed to wrap**: a second row sits in the bar's transparent gradient tail with the article
showing through the buttons. `syncTypePop` keeps the Aa readout and marked segments true on every path
that changes them, including an Options-page change and the OS flipping an 'auto' theme.

**Max book width in Aa is the Options setting, not a copy of it.** Both read and write
`maxBookWidth`, where 0 is Full. The Aa track runs from the Options minimum to this window's Full
(`widthTop()`, from the `fullBookW` that `layout()` records), and its top stores 0, so every step
below it narrows the book on screen; Options' own top is 2560px, so on a narrower window the upper
end of its track changes nothing. A stored width at or above the Aa track's top shows as Full in Aa
and as its number in Options. A window no wider than the minimum hides the control. The track's own keys (arrows,
PgUp/PgDn, Home, End) are let through by the reader's keydown handler, so none of them turns the page.

**⛶ full screen** (`F`; the gallery has the button only, since its big view already uses `F` for
fit-width) takes the PAGE full screen through `OBR.toggleFullscreen` (settings.js), never the
reader's host. Both overlays are children of `<html>`, so the Text ⇄ Images switch keeps full
screen and the page-level banner and chips stay visible. Like ◐ it is never a `fitControls` step.
It is hidden only where `document.fullscreenEnabled` is false (an iframe without
`allowfullscreen`, a Permissions-Policy that forbids it). A user's close and `hardTeardown` end
full screen (`OBR.leaveFullscreen`); a mode switch (`suppress: false`) does not. The label carries
the state ("Exit full screen") and there is no `aria-pressed`, which would announce a flipped
name as "pressed". The video checks above read `root.fullscreenElement`, which a page-level full
screen leaves null, so they still fire only for a video, and the reader re-paginates to the
full-screen size. Headless Chromium refuses every `requestFullscreen` ("TypeError: not granted"),
so the test (`gallery.spec.js`, mode switching) stands in for the Fullscreen API. Real full
screen is checked by hand.

The browser's OWN full screen (the green button, Ctrl+Cmd+F, F11) is the window's, not the
page's: `document.fullscreenElement` stays null in it and `document.exitFullscreen` cannot leave
it. So the button also reads `OBR._winFs`, the worker's last answer to `obr-window`
(`chrome.windows`, no permission), asked again on open, on `fullscreenchange` and on every
debounced resize, since that is the only page-visible sign of the window changing. In that state
the button and F ask the worker to leave, never `requestFullscreen` on top of it. Leaving
restores the state the page last saw before full screen (`OBR._winPrior`): `windows.update` to
`'normal'` calls `Restore()`, which un-maximizes a window that was maximized before it. That state
is seen only while an overlay is open, so a reader opened when the window was already full screen
leaves to `'normal'`. During the page's own full screen the window reports `'fullscreen'` too, so
those answers leave `_winFs` alone and the `fullscreenchange` that ends it asks again. A
user's close still ends only the page's own full screen: a browser full screen the user chose
stays. The worker half is pinned in `extension-load.spec.js` with real window states.

## Reading font — Your fonts, and a site's own

Two settings decide the font. `fontList` ("Your fonts", default `['serif', 'sans', 'site']`) is
what Aa offers, one row per font in its own face, plus **More fonts…**; Options edits it. The one
exception: the font in effect is added at the end when it is no longer listed (removed in Options
while a site keeps it), so the menu never hides the font the page is in. The rows are built only
while Aa is open, since This site's font row reads the page.
`fontFamily` is the global choice. An entry is a built-in token (`OBR.FONT_TOKENS`) or a CSS
`font-family` value, normalized by `OBR.fontEntry` (a typed "Serif" is the token). `siteFonts`
(`{ host: entry }`, keyed by `OBR.normalizeHost`) is a site's own font, and wins over `fontFamily`
on that site. `fontChoice()` → `fontStack()` in reader.js is the one resolver for the pages and for
print.

- **Only on <site>** under the Aa list routes picks. Ticked, a pick sets this site's entry and the
  global font is untouched; ticking keeps the font in effect as the site's own (nothing moves);
  unticking deletes it and the page reads in the global font again. Writes go through
  `OBR.saveSiteFont`, a read-modify-write, so a site set from another tab is never dropped.
- **Both lists share the one 8KB sync item** with the site rules, so both are bounded:
  `OBR.FONT_LIST_MAX` entries in Your fonts (Options disables adding past it and says why),
  `OBR.SITE_FONTS_MAX` sites (`OBR.withSiteFont` keeps insertion order with the newest last, so the
  site set longest ago drops first), and `OBR.cssFontFamily` caps an entry's length.
- **Options never picks by adding.** Typing a name or starring an installed font adds it to Your
  fonts; the Reading font dropdown and Aa pick. Removing the font in effect moves the global
  choice to the first one left, or to This site's font when none is (no font of your own leaves
  the page in its own). The dropdown also lists the font in effect when it is no longer on the
  list, so it never names a font the reader isn't using.
- **More fonts…** relays `{ type: 'obr-open-options', focus: 'font' }`; background.js stashes
  `obr_options_focus` the way the ⚙ scope rides `obr_options_site`, and options.js opens the
  Reader card (it may have been left collapsed) and scrolls to the font row, in a fresh tab or one
  already open.
- **This site's font** copies the computed `font-family` of the page's largest prose block
  (`OBR._proseStats`'s `maxEl`, a leaf `p`/`blockquote`/`li` of 20+ words; else `<body>`), once per
  open. It is copied because the host's `all: initial` cuts inheritance. The page's web fonts still
  apply inside the shadow root, since `@font-face` belongs to the document, but NOT in the print
  frame (a separate about:blank document): print falls through to the next family the site lists.
- **Every stored value is checked** with `OBR.cssFontFamily` on read, as it will be used: with a
  fallback after it (`CSS.supports('font-family', v + ', serif')`), which rejects a lone CSS-wide
  keyword such as `initial`, and with `var()`/`env()`/`attr()` refused, since those pass any parse
  check and fail only when computed. An invalid value assigned to `style.fontFamily` is a silent
  no-op that KEEPS the previous font, so an unchecked bad value would leave the reader in whatever
  font it had before. The reader's serif
  stack backs every custom entry, and Options previews with the same stack (`OBR.fontStackFor`).
- **The Aa list is rebuilt only when Your fonts changes**, and the installed-font list only when the
  shown names change: a rebuild under the pointer swallows the click that caused it.
- **The list and the site line don't size the popover** (`contain: inline-size`): a font or host
  name can be any length, so the other rows set the width and a long name is cut short.
- **The installed-font list** (Options) uses `queryLocalFonts()`, asked only from the button's
  click; no manifest permission is involved. Granted earlier, it loads with the page, which takes
  a second or two on a machine with a few hundred families. Refused, dismissed or unsupported,
  typing a name is the whole feature.
- **Print escapes `<`** in the font value (`\3c`). Site's value is page-controlled, and the print
  CSS is written into the frame as HTML, where `</style>` ends the style element even inside a
  quoted CSS string. Pinned in `reader.spec.js` (Reading font).

## Page-turn animation

**Page-turn animation** (`reader.js`: `flip` → `bookFlip` / `curlFlip` / `endActiveFlip`, setting
`pageTurn`: `curl`(default) | `book` | `slide` | `off`): the 3D turns are **additive overlays**, never a
3D path for the real strip. On flip, the real `.obr-pages` is **snapped straight to the destination**
(`applySpread()`), so `currentSpread`/`translateX`/`indicator`/progress/persist end up identical to the
plain slide *synchronously* (this is what keeps the sync-read tests green) — then a transient
`.obr-flip-layer` of **cloned column slices** animates on top. `book` = a rigid leaf rotating about the
spine; `curl` = the leaf sliced into a nested chain of vertical strips that each rotate a little more
(a soft paper bend). `endActiveFlip()` removes the overlay on finish AND is called at the top of
`layout()` and in Home/End/`close()`, so any relayout/close aborts an in-flight turn and snaps to the
(already-correct) end — re-entrancy is fast-forward, guarded by `activeFlip.layer === layer` on the WAAPI
`finished` callback. Only runs for **even** columns-per-spread (needs a center spine); odd/single-page/
reduced-motion/`slide`/`off` take the plain translateX path. **GOTCHA — the turning leaf must be sized to
the full PAPER PAGE (text column + the paper's white margins), not the viewport text area**, or it renders
visibly smaller than the laid page from the first frame; `pageGeom()` computes the page-relative spine /
page width / margins and every panel (`makePagesClone(tx, ty)` with the `padY` margin offset) is built
from it. **GOTCHA (curl) — the bow must relax to FLAT by edge-on, keep its net free-edge rotation
(leaf angle + cumulative bow) under ~90°, and live only in the half where the strips face the reader**
(forward turn: offsets 0–0.5; backward: 0.5–1, since it rotates -180->0). Otherwise heavily-bent
free-edge strips swing past edge-on while the page still faces you, get back-culled, and the source page
bleeds over the destination back face — a "two pages in the middle" double-image. The leaf uses
`ease-in-out` so edge-on lands predictably at offset 0.5. Tunable curl look: `CURL_STRIPS` / `CURL_BEND` / `CURL_PEAK` / `CURL_DURATION` / `CURL_OVERLAP`
(the last widens each strip 1px so neighbours overlap and hide sub-pixel seams). Reworking this is
**transform-heavy and easy to get subtly wrong — verify with a real-Chromium screenshot capture, and
MEASURE element rects (`offsetWidth`/`getBoundingClientRect`) before blaming a transform**.

### The turn must draw the page it claims to (the "wrong image" class)

Every panel is positioned by index math — column *k* sits at `k * stride` — which is only true
while **(1)** the cached pagination still describes the live strip and **(2)** the clones paginate
exactly like it. Both stop being true on their own, and when they do the turn animates content from
somewhere else in the article: the long-running "the flip sometimes takes the wrong image" report.

- **(1) Stale pagination.** The browser re-flows the multicol strip whenever content changes size,
  and only some of those reflows announce themselves. `watchMedia()` hears `img` load/error and
  `document.fonts.ready` — but `ready` resolves ONCE, for the faces pending at that moment, so a
  bold/italic cut first requested when its glyph run is laid out swaps in later and re-breaks every
  column silently (hence the `loadingdone` listener beside it). `flip()` therefore does not trust
  `mediaTimer`: it compares `liveColumnCount()` (measured off `scrollWidth`) against `totalColumns`
  and re-runs `layout(true)` on any disagreement — one cheap read, and `pageGeom()` forces layout a
  moment later anyway. `endActiveFlip()` runs before that `layout(true)` on purpose: the old
  `!activeFlip` guard skipped the re-measure whenever a turn was in flight, which made the SECOND
  tap of a fast double-flip the one that went wrong.
- **(2) A clone that re-paginates.** A cloned `<img>` does **not** inherit the original's loaded
  state — it re-runs source selection, and with nothing to size it from it lays out at 0 until the
  bytes arrive. With `.obr-pages img { height: auto }` and `column-fill: auto`, one collapsed image
  shortens its column and re-breaks every column after it, so panel *N* stops being page *N*. So
  `buildFlipSnapshot()` takes one snapshot per turn and **pins every `img`/`video` to an inline px
  box measured off the live strip**, making the clone's layout independent of load state. Read every
  box first, then write, so it costs one layout flush; `box-sizing` is border-box, so the rect *is*
  the box. A zero box (an image still loading in the LIVE strip) is pinned as zero deliberately —
  the clone must match what the reader is looking at. Pinning the throwaway snapshot rather than the
  live strip is what keeps the reader's own rendering untouched, and the snapshot is also the
  measure-once point: cloning `pagesEl` per panel would be equally coherent (a turn is one
  synchronous task, so the tree cannot change mid-turn) but would re-measure for all 19.

  > **The pin MUST be an inline style — `width`/`height` attributes do nothing here.** It is tempting
  > to "fix it at the source" by stamping attributes from `naturalWidth`/`naturalHeight`, so any
  > future clone sizes itself. That does not work in this codebase: `reader.style.js` sets
  > `width: auto` (`:183`, deliberately, to release legacy `<img width>`) and `height: auto` (`:173`)
  > as AUTHOR rules, which outrank the attributes' presentational hint. Only `aspect-ratio` survives,
  > and a ratio cannot size a replaced element when neither side is definite. Measured in real
  > Chromium under exactly those rules, an un-loaded `<img>`: **`0x0` with the attributes, `0x0`
  > without them**, `40x1400` once `width: auto` is dropped. An attribute-based version looks like a
  > root-cause fix, tests green on "the attributes were written", and leaves the bug fully in place.

**Media in the snapshot is inert.** A cloned `<video>`/`<audio>` is a NEW player that fetches,
buffers and decodes its source by itself, and a curl turn copies the snapshot ~20 times, so
`buildFlipSnapshot()` strips every `src`, `<source>` and `<track>` from it after pinning: the panels
show the poster, or a black box, at the pinned size. It must be `removeAttribute`: `src = ''` is
still a src and runs the load algorithm. The strip lands before Chromium's resource selection,
which runs as a later task and finds nothing to load, so neither the detached snapshot nor its
copies ever create a player. An `<object>`/`<embed>` copy would be a whole nested document (Readability
keeps one naming YouTube or Vimeo), so each is replaced by an empty inline-block of the live one's
measured size. The live strip's players are never touched, so a playing video keeps playing under
the turn. Pinned by the `copies no live media player` test.

Both are then **verified rather than assumed**. `flipOverlayValid()` asks the narrow question — do
the columns this turn ANIMATES carry the same content in both flows? — because a divergence past the
last animated column cannot be put on screen, and treating it as a wrong page costs the animation for
nothing (observed in the field: one correctly-sized image, nothing failed, and the curl silently
stopped happening on that site). `flowMatchesThrough()` answers it by comparing, for each leaf block
up to that column, **where it actually sits on both sides** — same column index, same offset down the
page, each measured relative to its own strip's rect so both transforms cancel. That is the property
the panels depend on, tested directly. When the answer is no, `abortFlipOverlay()` drops the overlay
and lets the (already-correct) instant jump stand — a missing animation is a far smaller bug than a
wrong page, but it is not free either. This one guard is the whole safety net for anything still
carrying a load-dependent box that the pin does not cover, which is cheaper than growing per-element
machinery — and `mediaCensus().unpinned` counts exactly those: `canvas`, `audio`.
(Not `iframe` or `form` — `sanitizeContentHTML` strips both, so they can never be in the flow.)

> **Two ways to write this guard that LOOK right and detect nothing. Both were written, and both
> passed review, before either was found inert.**
> - *Equal `scrollWidth` as a fast path.* It is quantised to whole columns, so a divergence smaller
>   than the slack in the final column shifts every subsequent column while the column *count* stays
>   identical — measured, ~1 layout in 6 lands in that hole with 30-40 blocks displaced.
> - *Comparing `.obr-content > *` heights.* Readability wraps the whole article in one
>   `<div id="readability-page-1">`, so that list is `[h1, byline, wrapper, colophon]` — and a block
>   fragmented across columns has an `offsetHeight` that **saturates at the fragmentainer height**.
>   Measured on `/tall-figures.html`: live and a clone with *half* the column count both report
>   `[36, 26, 748]` against a `clientHeight` of 748. The walk compared three constants and returned
>   "fine" for every animated range.
>
> The lesson is not "avoid those two". It is that a guard nothing can reach looks identical to a guard
> that works. **`OBR._pinPass = false`** (same shape as `OBR._fitPass`) exists for exactly this: it
> pins the snapshot's media to ZERO — the real failure — so the suite drives `flipOverlayValid` for
> real. It pins to zero rather than skipping because a merely un-pinned clone re-fetches from cache
> and sizes itself perfectly well, detecting nothing. The test is red against an inert guard; verify
> that, not just that it passes.

Every detection increments `flipDesyncs` / `lastFlipDesync`, surfaced through `OBR._diagReader()`
and warned to the console under `OBR.debugTiming(true)` — so the next field report is a number
instead of a maybe. Purely local, nothing is sent anywhere.

## Print / Save as PDF

**Print / Save as PDF** (`reader.js`: `OBR.printReader` + the pure, testable `OBR._buildPrintDoc`): the
🖨 Print action (inline in the topbar or in its ⋯ menu, and the `P` key) reuse the article Readability already parsed (`lastArticle`, captured
in `open()`) to build a clean, flat, **vertically-flowing** document and hand it to the browser's print
dialog — which is also where "Save as PDF" lives, so print and PDF are one feature, no library. The
print doc is always a white paper theme (honors font family + line-height, but NOT the screen px size or
dark/sepia theme — paper wants white) and deliberately drops ALL `column-*`/`translateX`/`overflow`
machinery so the browser paginates onto paper instead of printing one clipped spread. It renders into an
**off-screen** iframe written via `about:blank` + `document.write` — NOT `srcdoc`, because `about:srcdoc`
is `frame-src`-blocked on strict-CSP sites (GitHub, many news sites) → blank print; the CSS is also
applied via `adoptedStyleSheets` to dodge strict `style-src`. Fully local, **no new permission**.
Chrome names the saved PDF after the TOP page's title and ignores the iframe's `<title>`, so
`printReader` shows the article's title in the tab while the dialog is open and puts the page's back
on `afterprint` (unless the page retitled itself meanwhile). The title it uses is
`headingTitle` when `dropTitleEcho` found the body's heading equal to the leading part of a title
that keeps the site name ("标题 - 站名") and no other part is longer; else the article's title. A
later or shorter part is as likely a channel or kicker, and the tag cannot tell them apart, because
Readability turns every body h1 into an h2. A footer shows the full source URL unless
the `printSourceUrl` setting is turned off (Options page). A second, optional **branding footer**
(`printBranding`, default on) appends a small "Open Book Reader" line + a **QR code to the Chrome
Web Store listing** (`STORE_URL` — the same public URL as the README / landing "Add to Chrome"
button, so no new exposure) so a shared PDF sends readers to install — a growth hook, still fully
local (no new permission). The QR is rendered by `OBR._qrSvg(text)` (pure → an inline SVG of dark
modules, no canvas/data-URL, prints crisp) using the **vendored** `qrcode.js` (qrcode-generator,
MIT — injected before `reader.js`; pure array math, CSP-safe). `_buildPrintDoc` stays pure:
`printReader` passes it a `brand` object (name + a display domain + pre-rendered `qrSvg`). The
display domain is the landing site's host (`OBR.SITE_URL`), not the store's: it is the line a
reader types off paper, and the store item URL is an opaque 32-letter id.

**A picture prints on one sheet, a long strip flows across sheets.** Chrome slices a picture taller
than the page area across two sheets (`break-inside: avoid` cannot help a single picture taller than
a sheet), and a portrait photo at the text width is one. So `printCSS` caps a picture tagged
`obr-print-fit` at `calc(100vh - 3em)`: in print, `vh` is the page area, not the iframe's 1160px
window (measured on Letter through the hidden iframe's own `print()`, and with `page.pdf` on Letter
and A4). `markPrintFitPictures` tags every loaded picture under `STRIP_MIN_ASPECT` just before
`print()`. A longer strip is left untagged and keeps flowing, because shrunk to one sheet it is a
sliver; so is a picture whose size is still unknown, since sliced across sheets it stays readable.
`printReader` switches every `loading="lazy"` picture to eager first: in the off-screen frame a lazy
one never loads, so its size could not be read and every print would wait out the full 2s. A `width`
attribute still holds the printed size, so the capped rule adds `object-fit: contain` to keep such a
picture from stretching. **Do not add the reader's `width: auto` to print**: it frees every icon
and avatar to its file's size, and a `width="16"` icon drawn from a viewBox-only SVG printed
640px square, one per sheet (measured: six inline icons went from 1 sheet to 6).
Two limits. The `3em` reserve holds a one-line caption: a longer one moves alone to the next sheet,
with the picture whole above it (measured on Letter and A4). And a narrow picture past
`STRIP_MIN_ASPECT` but under two sheets tall, say 400x1300 against a Letter page area of about
920px, is still sliced where the reader keeps it whole: the tag is set before the dialog, where
the paper size is picked, so print cannot apply the reader's height test.
Pinned by `print fits a tall picture on one sheet and lets a long strip flow`, which counts sheets in
the PDF Chromium prints from the document `printReader` builds and checks an icon keeps its size.

## Save as Markdown

**⤓ Markdown** (`reader.js`: `saveMarkdown` + the pure, testable `OBR._buildMarkdown` and
`OBR._mdFilename`) saves the same `lastArticle` Print uses as a local `.md` file. It is **on by
default**; the `markdownExport` setting (an Options checkbox) removes it — `FLEX_ACTS` marks it with
`setting`, and `fitControls` hides both the inline button and its ⋯ twin while the setting is off. The body is
converted by the **vendored** `turndown.js` (Turndown, MIT — injected before `reader.js`, notice in
`TURNDOWN-LICENSE.md`); output is YAML front matter (`title`, `author` when there is a byline,
`source`), the title as an H1, then the body. Three choices hold it together:

- **Front-matter values are `JSON.stringify`'d.** A JSON string is a valid YAML double-quoted
  scalar, so a title holding `:` or `"` needs no YAML escaper.
- **Tables are kept as HTML** (`keep(['table'])`). Core Turndown has no table rule and flattens a
  table into run-on text; GitHub and Obsidian render an inline HTML table. That avoids a second
  vendored file (the GFM plugin).
- **The download is `OBR.saveBlob`** (`settings.js`), the same detached-anchor click as the
  gallery's ZIP, so there is no `downloads` permission. The source URL is always written:
  `printSourceUrl` is scoped to print, and attribution is what a saved note is for.

Images stay remote links, so the file is small and the images load from their origin when a
Markdown viewer renders them. **Every URL in `lastArticle.content` must be absolute**, or the
saved file carries dead links: Readability's path already absolutizes (`_fixRelativeUris`), and
`rawFallback` (selections, and picks Readability rejects) does the same through `absolutizeUrls`,
leaving a `#frag` link relative by Readability's own rule. Inside the reader the difference is
invisible (same base), which is why the regression test asserts on the exported file.

## Save as EPUB

**⤓ EPUB** (`reader.js`: `saveEpub`; `epub.js`: `OBR._epubPictures`, `OBR._epubImage`,
`OBR._buildEpub`) saves the same `lastArticle` Print and Markdown use, a picked block included, as an
EPUB 3 e-book with its pictures inside. `epub.js` is pure: no `chrome.*`, no network, no reader state.
The text is horizontal and keeps the page's own quotation marks, whatever the reader is showing.

**The pictures** come the way a gallery ZIP's do (`docs/gallery.md`: one permission ask for the sites
they are on, then one picture per message), so no permission is added to the manifest. A picture that
does not arrive never stops the book: its alt text stands in its place in brackets, its caption stays,
and the status pill says how many are missing. Each one is **drawn again, never passed through**:

- **JPEG at quality 0.85, or PNG when that is smaller** and the source is not a JPEG. All the open
  e-reader firmware read for this draws those two; WebP, AVIF, SVG and an animated GIF are not safe to
  send, and one firmware draws a progressive JPEG at an eighth of its resolution. A canvas writes
  neither a progressive JPEG nor an interlaced PNG. Transparent parts become white, or grey where
  all that is drawn is white or nearly so: shapes made for a dark page, which white paper would swallow. (At least
  one maker's own firmware is reported to show no picture inside a book at all; nothing in the file
  changes that.)
- **At most 1440 × 1920 px** (2,764,800 px), the screen of an 8-inch, 300 ppi e-reader: a bigger file
  is only slower there, and the decoders in small devices have hard limits. The tightest found:
  4,194,304 px for a WebP, 8,388,608 px for any other picture, a 16,416-byte PNG row (2,048 px wide
  with alpha), 4 MB per file.
- **A picture 3 or more times taller than wide, and over 1920 px tall, is cut** into page-shaped pieces
  that repeat 24 px, so a line of text at a cut is whole on one side of it. An e-reader fits a picture
  to its page and cannot zoom, so a strip kept whole would be a thread down the middle of one page.
- An SVG is drawn at twice its size and shown at its own. Drawn as a picture, only its `width` and
  `height` attributes count (without them Chrome makes it 300 × 150), so one rule (`size`) writes them
  for an inline drawing and a file alike. A share of the column or of the window becomes that share of
  a page. With only a `viewBox` it fills the page, unless that box is at most 64 on both sides: an icon
  or an ornament, which keeps its own size. A file is shown no wider than the `width` the page gives its
  `<img>`.

**An inline `<svg>` can hold pictures from elsewhere** (`drawing` in `epub.js`): a CSS background, an
`<image>`, an `<img>` in a `<foreignObject>`. A browser loads nothing for an SVG drawn as a picture, so
these would come out blank with no error. One kind of article editor puts every photo in such a
drawing, an `<svg>` with nothing in it but its background, so:

- nothing but one outside picture (a see-through shape that takes a tap does not count): that picture
  itself, at its own size;
- anything else is drawn as the reader shows it at the start, its outside pictures fetched like any
  other and written into it. So is what it takes from the page around it: a shape kept in another
  `<svg>` (a sprite's icon, a formula's shared letters) and the colours in CSS variables. It is a
  missing picture when one of its pictures cannot be fetched, when it holds a video or a shape from
  another file, when it holds a picture and still comes out blank, since an animation or a tap would
  have filled it in, or when anything else about it fails: one drawing never stops the book;
- a blank one with none of these only held a space open, or uses a shape found nowhere on the page: no
  picture, and no gap.

**A site that stops answering does not hold the book, and the button always comes back.** A picture
request from the page is given up when nothing arrives any more (`docs/gallery.md`), the wait for the
access prompt has a limit of its own, and closing the reader lets go of the book being made: the next
open can save one at once, and the first still arrives when it is ready unless another was started by
then.

**The text is written out tag by tag** (`writeBody`), not serialized from the DOM, since a browser's DOM
holds shapes a strict e-book reader refuses: a paragraph inside `<b>` or a link, a list straight inside
a list, one id twice, a stray `%` in an address. A mark or a link around blocks goes around each run
inside them; `<div>` and `<section>` dissolve. Headings get ids and become the contents list, in
`nav.xhtml` and in `toc.ncx` for older readers. A link to a place in the article stays inside the book,
under a new id. Video and audio become a link, with the video's still picture. A numbered list keeps its
start, its letters, its reverse order and any number an item was given, and an empty item still takes
its number, since the text may point to "clause (b)". The source address is the book's last line and its
`dc:source`; a page opened from a file has none, and an empty one is an error in EPUB. When most of an
article's text runs right to left in the reader, the book's text and pages run that way too. `bookLang`
declares Chinese or Japanese by the text when the page's own tag says otherwise, because that picks the
font on the device; Japanese takes more than one kana to four Han characters, so a borrowed kana leaves
a Chinese book Chinese.

**The file name** is the title without what Windows, macOS and Android refuse, a device name such as
`CON` marked, at most 200 bytes of UTF-8 plus `.epub` (Android's limit is 255 bytes, and a Chinese
character takes three).

**After changing `epub.js`, run [EPUBCheck](https://www.w3.org/publishing/epubcheck/) on a saved
file.** The suite parses every file as XML but does not know the EPUB schema, and a reader that
refuses a book says nothing about why.

## Reading progress is a fraction, never a spread index

**Reading progress is a FRACTION, never a spread index** (`reader.js` + `settings.js`). Re-pagination
(font / columns / width) changes how many columns an article splits into, so position is stored as
`(currentSpread * pagesPerSpread) / totalColumns` (`readingFraction`) and `layout()` re-anchors it
after every re-pagination that changes the page count with no page turn (`relayoutKeepingPlace`: a
size, font, width or column change, in the reader or in Options; a window resize, full screen
included; a pick cancelled after a skipped resize). Back-to-back calls
reuse the fraction the first one read while the spread, page count and pages per spread are
unchanged (it still maps to the spread on screen then), so full screen and back returns to the
same spread, and a held `+` key keeps the place, rather than adding one rounding to the next.
Late-media relayouts (a picture loading, a section folding, a web font) keep the spread index
instead: a fold or a picture after the reader leaves the text before it in place, and a picture
above it or a font swap mostly lands in the open's settle window, where the resume anchor
re-places the reader. The fraction is granular: the restored spread can sit up to one spread of
the new layout off the exact place. **Resume** loads the saved fraction into `restoreAnchor` and
re-applies it through the late-image settle window until the first user nav clears it. Per-article
positions persist to `chrome.storage.LOCAL` (NOT sync — per-device, can be many, mustn't burn the 8KB
sync quota) as one bounded, LRU-pruned map `obr_positions` keyed by `OBR.positionKey`: origin +
pathname, plus `?~` + an `OBR.fingerprint` of the query when there is one, because query-routed
sites put every thread on one pathname (`news.ycombinator.com/item?id=`, phpBB
`viewtopic.php?t=`). A stacked story other than the first keys by its headline instead (`wholeKey`,
see Stacked stories). Campaign tags (the shared `TRACKING_PARAM` list) are dropped and the rest
sorted before the fingerprint, so one article reached through different links keeps one
position. The key holds only the fingerprint, never the query text, at any length: a query can
carry a session or sign-in token, and the map is only ever looked up, never read back as
addresses. A hash that is a path (`#/post/7`, `#!/post/7`: the site routes by it, as the auto-open page key
reads it) adds `#~` + its fingerprint, so each article of such a site keeps its own place; the bare `#/`,
and any other hash, add nothing. A page with no query, or tags only, keys as plain origin + pathname, the form the
positions already on users' devices are saved under, so that form must not change. Adding a name
to `TRACKING_PARAM` re-keys any position saved with that parameter. No new permission —
`storage` already covers `storage.local`.

## The page's scroll and the reader's position follow each other

**Open, first rule that applies wins:**

1. A text selection starts at its beginning.
2. If the page has not moved since the reader last left it, the reader resumes the saved position.
3. Otherwise it opens on the spread holding the page's top line (`pageSpot` + `screenStart` +
   `anchorSpread`), so a paragraph broken across spreads opens where the screen was, not where the
   paragraph starts. If the page shows the article's opening on a fresh visit and a saved
   position exists, it resumes the saved position instead.
4. Otherwise the saved position.
5. Otherwise page 1.

The "top paragraph" is the first paired paragraph in the viewport. When none is in view (a picture,
a code listing, a table, short paragraphs, the comments below), it is the last paired paragraph
scrolled PAST, and the open lands on its start.

**The spotlight.** On an open that rule 3 placed, the text the page had scrolled past dims for
about a second, then fades back (`spotlight`). The screen's lines and everything after them stay
as they are, so the edge of the dim is where the screen began. The spread holds more text than
the screen did, and this says where the reading had got to. It is skipped when the screen began
at the article's opening, since nothing was scrolled past. The gallery's open cue follows the
same rule (`docs/gallery.md`).

**Close:** the page moves only after a page turn (`navigated`: `flip`, which touch taps route
through, plus Home/End). It then scrolls to the paragraph or picture at the top of the current
spread (`readingAnchors` + `syncPage`). With no page turned, it goes back to `savedScrollY` as
before. With debug timing on, a `[OBR reader] close` line says which way the page went and why
(what it synced to; or no page turned, nothing in the reader that can pair, nothing found visible
on the page).

Measure a change here with the real-site sweep through `npm run test:manual`: scroll each page in
`tests/fixtures/sweep-sites.json` to 25%, 50% and 75% of its height. A sweep that scrolls to a
known paragraph cannot fail this way, which is how the scrolled-past gap first went unseen.

- **"Has not moved" is a fingerprint, `p`, saved with the position.** It is an FNV-1a hash of the
  top paragraph's key, so the map never stores article text. It is written at open and again
  after a close scrolls the page. Two cases need it:
  - **Close then reopen must be exact.** The paragraph close scrolls to usually STARTS a spread
    earlier than the one being read, so treating it as a fresh scroll would reopen one spread
    early and save that.
  - **A reader left without close must not lose its place.** After a reload, Back, a discarded
    tab or a session restore, Chrome puts the page back where it stood when the reader opened. A
    fresh-scroll reading would then overwrite the deep saved position with that older one.

  The match also accepts the top paragraph's paired neighbours (`near`). The top block is often a
  sliver, so a few pixels of drift after a reload hand the top to the next paragraph.
- **Only a page at its opening defers to the saved position, and only on a fresh visit.** A page
  showing the article's opening, with nothing scrolled past (a fresh visit, a scroll past the
  header), says only "the start", and losing a deep saved position to that is worse than a Home
  press. A page scrolled past its opening says where the user is, even on the first spread. So
  does any page once this page has closed the reader on the article (`lastClose`): the page then
  shows where the user chose to go, and scrolling back up to the top means the top. The call is
  made at open from the page alone, so the open resumes the saved fraction outright and no late
  reflow of the reader can undo it. The debug line records which way it went (`opening: saved` /
  `opening: closed here`).
- **Pairing** is the split-body merge's own: leaf p/blockquote/li of 20+ words, keyed by their
  first 80 chars (`proseBlocks` / `blockKey`). A key two blocks share on EITHER side is dropped
  (`uniqueByKey`), or a teaser repeating a paragraph would send the close to the teaser.
- **Pictures pair too, on close only**, so an article of pictures with short captions still
  follows. A picture answers to every URL its `<img>` carries (`OBR._imageUrls`: what it shows,
  src, srcset, its `<picture>` sources, and every attribute holding an image URL), on both sides.
  The reader's copy can take its src from any of them: Readability's lazy pass copies every
  image-like attribute into src on a `class="lazy"` image, the last one winning. A URL two
  rendered pictures share is dropped. The live copy is the largest visible one, so a thumbnail
  strip reusing the URL loses to the photo, and a lazy picture that never loaded (0x0) still
  counts: after reading to the end in the reader, the end of the page is all such pictures. A
  strip of a long picture lands as far into the live picture as it starts into the drawn one
  (`data-at`, `OBR._revealOnPage`'s offset). A picture at the top of a spread anchors itself
  rather than letting the paragraph before it stand in. A picture stands in only from the column
  just before the spread: further back, what lies between pairs with nothing. On an article whose
  text does not pair (paulgraham.com) the only picture is the title one, and a single page turn
  would otherwise send the page back to its top. Open still pairs paragraphs only.
- **Live blocks must actually be visible.** They need a box (`height > 0`), so a hidden duplicate
  cannot void the visible one, and they must not be `OBR._clipped` by an `overflow: hidden` ancestor
  (a collapsed "Read more", a carousel). The walk stops at the first ancestor that SCROLLS and
  asks whether that box is clipped instead. In an app shell (a hidden body around a scrolling
  article), every paragraph scrolled out of the article box would otherwise read as clipped.
- **The top of a spread is the first block to REACH its first column**, not the last to start at
  or before it: several paragraphs start in one column. Something unpaired may sit above that
  block on the spread (a short paragraph, a heading, pictures). Then the block before it stands
  in, so no unread line ends up above the viewport.
- **`OBR._revealOnPage`, not `scrollIntoView`.** It and `OBR._clipped` live in `settings.js`,
  shared with the gallery's page sync (`docs/gallery.md`). It moves the window and boxes that
  scroll, so an article in its own scroll box still follows. It never moves a box that clips: scrollIntoView
  scrolls `overflow: hidden` too, which slides a collapsed teaser to mid-article with no way back.
  It scrolls instantly, so a site's smooth scrolling can't leave the fingerprint measured
  mid-animation. It subtracts the site's `scroll-padding-top`, which is how a site declares its
  sticky header's height.
- **An open placed by the page's scroll is not a finish.** It opens on a spread, and opening
  records that spread as the position. But landing on the last spread that way does not mark the
  article finished. Only reading or resuming to it does, so the colophon's lifetime count and the
  auto-open ask guard stay honest. A press past the end (`bumpEdge`) counts as reading to it,
  exactly as End does.
- **Where the screen began is measured with the caret under its top edge** (`caretRangeFromPoint`
  on the live page), never with the block's rect. Where something else covers the edge (a sticky
  header), the hidden share of the block's height stands in, which is coarser by a line or two.
  The offset carries over in proportion to the two copies' text lengths, which absorbs inline
  bits the extraction dropped. A top block that begins on screen also takes in what lies between
  it and its paired neighbour above (a heading, a short paragraph, a picture), so those stay lit. The open
  anchors on the first visible character, and `colOfEl` floors its column: rounding is exact only
  for a block's box, and a character past mid-column would open the next column, sometimes the
  next spread.
- **The spotlight dims through a CSS highlight, not by restyling elements.** A highlight over the
  stretch before the screen changes no layout, so pagination cannot move. Its range is DOM
  positions, so it follows a late re-layout by itself. Two traps:
  - Inside `::highlight()`, `currentColor` is not the text's colour. The theme ink therefore
    comes in as `--obr-ink`.
  - `--obr-dim` is registered at injection (`CSS.registerProperty`), because an unregistered
    custom property animates by jumping at the midpoint.

  Pictures in that stretch dim by opacity. Reduced motion holds the dim and then drops it without a fade. The
  timing and keyframes are shared with the gallery's open cue (`OBR._spotFade`, `OBR.SPOT_MS`
  in `settings.js`). The spotlight ends at the first page turn, at close and on any content switch. The highlight API
  needs Chrome 105 and `color-mix` needs Chrome 111; on older versions the open is simply
  unlit.
- **`navigated` resets with the content** (open, a pick, "Use full page"). Close also skips the
  sync when the host is detached: every block then measures at column 0, which reads as "at the
  end".
- **Unpaired falls back, never worse.** Two cases cannot pair: body copy in `<div>`s (the
  `_proseStats` blind spot) and a paragraph Readability rewrote within its first 80 chars.
  - Incognito writes no position or fingerprint. A close then reopen on the same page still
    resumes exactly, from the page's own record of the close (`lastClose`). After a reload there
    the open has only the page's scroll and whatever was saved outside incognito.
  - A sticky header with no `scroll-padding-top` covers the synced paragraph's first lines. Those
    lines usually began on the spread before, so they were already read. Measuring the header
    instead would have to be mirrored in `pageSpot`'s viewport test, or the paragraph peeking out
    under the header would become the top paragraph.

## Did the reader actually APPEAR? (the paint check)

`active` is a claim about our own state, not about the screen — and two page behaviours make it a
lie, both indistinguishable from a dead trigger and neither fixable by reloading. `paintCheck()`
(reader.js) tests the claim against what is PAINTED: `elementFromPoint` at the middle of the
viewport, which returns the shadow HOST for anything inside our root. It runs ~400ms after opening
(late enough for layout and for a lazy widget to insert itself) and again whenever the host is
removed; while the picker is up the reader is hidden on purpose, so the check waits for its end. The verdict lands on `OBR._paintCheck` and rides into a report as `meta.failure`, so "it
doesn't work on this site" arrives naming the cause.

- **Covered.** The overlay takes the CSS-maximum z-index (`reader.style.js`) so it beats any site
  layer already on the page — at an equal z-index our host wins, being appended later. What it
  CANNOT beat is a layer inserted *after* we open, or the top layer (an open `<dialog>`, a
  fullscreen element), which outranks every z-index. Those get `{state:'covered', by:'<el> z=…'}`
  and the `notice.js` banner, which is itself appended last and so is visible even then.
- **Host removed.** A framework that rebuilds the children of `<html>` deletes our host. The
  retained reference still owns the shadow root, the paginated content and the position, so the
  watcher re-appends it — a recovery, not a re-open. **Once**: a page that wipes on a schedule
  would otherwise become an endless duel, so a second removal reports instead.

The watcher is `childList` on `documentElement` only, never `subtree` — our host is a direct child,
so that one mutation list is the whole surface, and it stays blind to everything the page does
inside `<body>`. `tests/silent-failure.spec.js` drives both against `tests/fixtures/hostile-page.html`,
a normal article that takes one hostile trait per `?mode=` — the file to extend when a new "it
doesn't work on this site" report arrives.

## Heading chrome is stripped before Readability sees the page

Headings on real pages carry chrome that is not their text: a permalink glyph or icon link inside
the heading (Sphinx's ¶, an SVG anchor on React docs), a self-link wrapping the whole heading (MDN,
mdBook, many blogs), and a short link beside the heading in its own wrapper (Wikipedia's `[edit]`,
GitHub's anchor icon). Readability scores a heading wrapper that holds an `[edit]` link as
link-heavy boilerplate and drops the HEADING with it — nearly every section heading of a Wikipedia
article, in every language edition (upstream Readability 0.6.0 does the same). Whatever survives
shows the glyph as stray text in the reader and as `[¶](#…)` in Markdown.

`stripHeadingChrome` (`reader.js`) runs on the clone before parsing, in `parseBaseDoc` and in
`rawFallback`, so every content path sees clean headings. It is deliberately narrow, because it runs
ahead of Readability and can change what Readability picks:

- inside a heading, only in-page (`#…`) links are touched — removed when their text is empty or a
  permalink glyph, unwrapped (text kept) when they wrap the heading's whole text;
- a sibling is removed only when it is the heading's ONE companion in its wrapper, comes right AFTER
  it (a short link row BEFORE a title is a breadcrumb, not chrome), is short (≤ 24 chars), link-only
  and media-free, AND carries a chrome signal: bracketed text like MediaWiki's `[edit]`, or nothing
  but text-less in-page anchors. Short link-only content shares every other trait — a byline beside
  the title, a lone "Download (PDF)" link, a one-item "See also" — so the signal is what keeps it.

Judge any change to it on real pages, A/B on the SAME frozen DOM (two live loads differ by
themselves — ads, consent walls, A/B tests): where it touches nothing the parse is identical by
construction, so only pages where it removes or unwraps something need comparing.

Readability also renames every in-article `<h1>` to `<h2>` (`readability.js:720`), so a page using
`h1` sections over `h2` subsections loses a level. That one is left alone: vendored code, and no
page in the sweep showed it. The Markdown export closes the other kind of hole — a page that jumps
`h1` → `h3` — by renumbering body headings to start at `##` with no gap (`renumberHeadings`); the
reader keeps the source's sizes.

## Emphasis set with an inline style is kept

Readability removes every `style` attribute (`_cleanStyles`), so `<span style="font-weight:bold">`,
which is how some pages write bold, would arrive as plain text. Bold
(600 and up), italic / oblique and underline are carried across the parse in two halves:

- **`markEmphasis`** runs on the clone before the parse (`parseBaseDoc`, `rawFallback`) and notes each
  styled element's state in a `data-obr-em-<n>` attribute. It is an attribute and not a tag so the
  parse cannot change: Readability scores tags and class names. The number is there because
  `_simplifyNestedElements` copies a wrapper's attributes over its only child's; with one shared
  name the wrapper's state would replace the child's.
- **`settleEmphasis`** runs at the end of `sanitizeContentHTML`, turns the notes into `<strong>`, `<em>`
  and `<u>`, and removes them. Print and the Markdown export read the same body, so they carry it too
  (Markdown has no underline).

What is not emphasis: a style on more than half of the article's text (the page's base look), a
whole heading, bold inside a heading, a style on the link itself or an underline inside a link, and
anything in `pre`, `svg` or `math`. Neighbouring runs, including any already in the page's own tag,
become one element, because `**a****b**` does not read as bold in Markdown.

**Known limits.** Only inline styles are read: emphasis from a class in the page's stylesheet is
still lost, since the clone has no computed styles. The page's own tags are never undone, so
`<b style="font-weight:normal">` stays bold. Colour and highlight are left out on purpose. In the
Markdown export, bold that ends in punctuation with a character straight after it
(`**“知识”**是`, common in Chinese) shows its asterisks in a CommonMark viewer; a page's own
`<strong>` exports the same way.

## A quote drawn only with a left bar is kept

Some pages, WeChat articles most of all, have no `<blockquote>`: a quote is a plain `<section>` or
`<div>` whose inline style draws a bar down its left side. The parse removes the style, and the quote
would read as the author's own words. Two halves around the parse keep it:

- **`barredQuotes`** runs on the clone right after `markEmphasis`. It takes each `div`, `section` or
  `p` with a left border that shows (a line style, a width, a colour that is not transparent) and none
  on the other three sides, and returns the text of those that read as a quote (`quoteText`). Boxes one
  after the other with the same bar are one quote: some pages draw the bar line by line.
- **`settleBars`** runs after `settleEmphasis`, on the finished article. It looks for each text there,
  as whole blocks side by side with no other word in them (`blocksHolding`), and puts a real
  `<blockquote>` round them, taking a `<details>` or a `<figure>` whole rather than its label or its
  caption alone. The reader, print, Markdown and the EPUB draw it as any other quote. The longest text
  goes first: a bar inside a quote adds no second one.

**Nothing on the clone changes before the parse, so a bar can never cost the article a word.** Turning
a barred `<div>` into a `<p>` early, or carrying its class along, changes what Readability scores and
cleans, and it then drops the box and sometimes the paragraphs around it. Finding the text again
afterwards also survives what it does to boxes (unwraps, renames, splits at `<br><br>`), and a text it
cut into or moved apart is simply not found and stays plain.

**The same bar decorates titles, listings and whole columns.** Not a quote: a box in, or holding, a
heading, a `<pre>`, a table or a `<blockquote>`; a picture's caption; a box that is mostly code,
list items or links; and a title. A title is told by its lines: at most three (a number, the title,
its translation), under 40 words (`countWords`, so 40 Chinese characters), and none of them a
sentence. A sentence ends in `。`, or in a full stop after a small letter or after at least three
words, so `3.`, `IV.` and `Chapter 3.` are not sentences. A box with more than half of the article's
text is a column. When the quotes add up to more than half, the bars are how the page looks and none
of them is one.

**Known limits.** Every word is kept in each of these, and all but one read as plain text:

- A bar from a class in the page's stylesheet, or drawn with `border-inline-start`: only inline styles
  are read, as for emphasis. A colour given as `var(--accent, #c66)` in the `border-left` shorthand reads
  back empty, so that bar is not seen either.
- One to three short lines of which none is a sentence by the rule above. That is a quote ending in
  `！`, `？`, `...` or nothing, and one of a word or two in a script without small letters. It looks the
  same as a title.
- A quote part of which Readability removes (a hidden icon, a share button, a `<footer>` with the name).
- A quote whose words are also a paragraph of their own elsewhere on the page: which of the two had the
  bar is not known afterwards. `placesOf` counts them before the parse as well, because the barred copy
  may be the one that goes (a reader comment quoting the article). That count sees blocks only: when the
  author's line becomes one in the parse (a paragraph set off by `<br><br>`, a one-cell table) and the
  barred copy goes, the author's line is drawn as the quote.
- A quote picked or selected by itself, which is the whole article then.

A picture at the edge of a quote, before its first word or after its last, stands outside it.

## A heading that repeats the title is dropped at render

The reader prints the title itself (`.obr-doc-h1`), so a body that opens with the article's own
heading shows the title twice. Readability removes that heading only when its word tokens match the
title's (`_headerDuplicatesTitle` → `_textSimilarity`, `readability.js`), and it tokenizes on `\W`:
an all-CJK title yields no tokens, scores 0, and the echo survives on Chinese, Japanese and Korean
pages. Its title logic also keeps the full `标题 - 站名` for CJK (every part counts as one "word",
so each split is judged too short and it falls back to the original), so the two are not even equal.

`dropTitleEcho` (`reader.js`) runs at the top of `renderContent`, which every content path goes
through, and mutates `lastArticle` so print and the Markdown export read the same body. It removes
the FIRST `h1`–`h3` only when no text precedes it and its normalized text (NFKC, lowercase,
whitespace and punctuation stripped) equals the whole title or one separator-delimited PART of it.
A whole part, never a substring: that is what keeps a section heading that merely shares a word
with the title. On English pages it is a subset of what Readability already removed; its new
reach is CJK reads and picks/selections, which never pass through Readability.

## Collapsible sections (`<details>`) open, and keep their levels

A book hides no text, so every `<details>` reaches the reader open: a closed one is a single line
that a reader flips past without knowing a page of text sits behind it, and print would leave that
text out altogether. `sanitizeContentHTML` does it, because every content path (Readability,
picks, selections) passes through it, so the reader, print and the Markdown export all get the
same open body.

The same pass first undoes a Readability rename. A section that Readability appends beside the main
text (the sibling sweep in `_grabArticle`) is renamed to `<div>` unless its tag is in
`ALTER_TO_DIV_EXCEPTIONS` (`readability.js`), which strands the `<summary>` as a plain line and
drops that level from the outline. A `<summary>` is valid only as a `<details>`'s child, so a div led
by one is turned back into a section. Pinned by `tests/fixtures/details-sections.html`, a closed
section holding two closed sub-sections plus a closed sibling, where only 2 of the 4 survive
without the restore.

- **Levels stay visible**: each section gets a rule and an indent (`reader.style.js`, and the
  print stylesheet in `printCSS`), so a nested one sits a step further in; the label is bold and
  stays with its first line (`break-after: avoid`). Print drops the disclosure marker, which means
  nothing on paper. Markdown keeps each as `<details open>` + `<summary>`, with a blank line after
  each tag so the body between them stays Markdown (GitHub and Obsidian render it).
- **An empty section is dropped**: one that only held a widget (a notes box, whose `<form>` the
  same pass strips) would open onto a bare label. Innermost first, so a parent left holding only
  empty sections goes too. Text or media (`img`, `video`, `svg`, `table`, `embed`, ...) keeps it;
  a comment does not.
- **A section can still be folded**: a click on its label toggles it, and a capture `toggle`
  listener on `.obr-pages` queues the re-measure (`toggle` does not bubble). Without it the page
  count stays stale until the next turn. `summary` is excluded from the edge-band click handler,
  since a label sits in the left band on any left page, and the click would also turn the page.
  On touch it is the other way round: a label row spans the column and so reaches into both
  bands, and those stay page turns (as over a picture, `inEdgeBand`), so the click is cancelled
  and the page turns; the label folds from the middle band.
- **A fold is not saved.** Every open renders all sections open again, so a reading position
  saved while a long section was folded resumes a little early (the fraction is measured against
  the folded layout).

## Content override — when extraction picks the wrong block

**Content override — when extraction picks the WRONG block** (`reader.js`, plus pick storage in
`settings.js`). Readability is a guesser; the manual override has three escalating layers, all
zero-new-permission. (1) **Selection** — if text is selected when the reader opens (and the
`readSelection` setting is on, default), read EXACTLY that selection (**A selection is copied, not
parsed**, below). (2) **Element picker** — the ⌖ Pick
toolbar action (and the status pill's "Wrong content?" menu) starts `startPicker()`: a uBlock-style hover-to-
highlight over the REAL page in a SEPARATE shadow host (`#obr-pick-host`), with the reader hidden and
page scroll unlocked (the same toggles `open()`/`close()` and the gallery's `hydratePage` use); a
click re-renders in place via `endPicker(node)` → `extractFromNode`. The reader keydown handler gates
on `pickerActive` so the picker owns its keys while it's up (**From the keyboard**, below). The status pill's "Wrong content?" does NOT
appear on every whole-page open — only when the extraction looks **suspect** (`wholeExtractionSuspect`:
it failed/returned the placeholder, OR — on a page with **≥200 prose words** (`proseWordCount`) — the
extracted text totals **< half** that prose, the "grabbed a sidebar / teaser / truncated" cases). A
confident or same-size-wrong parse stays quiet; the ⌖ Pick toolbar action (inline, or in ⋯ on a
narrow window) is the always-available affordance, and an explicit "Use full page" (`reExtractWholePage`) clears the suspect
flag so it won't second-guess the user's choice. It's a heuristic — a short post on a comment-heavy page
can false-positive (acceptable: non-blocking hint, ⌖ Pick always there). (3) **Saved pick** — "Save for this
site" stores a CSS selector per host in `chrome.storage.SYNC` (`obr_picks`, bounded/LRU to `PICKS_MAX`,
follows the user across devices like the site mode-rules). `OBR._cssPathFor` builds the selector
preferring the SHORTEST readable+robust anchor (unique id → lone `<main>`/`<article>` → `[role]` →
semantic/stable class, by `rankClasses`) and only falls back to a brittle `nth-of-type` `structuralPath`
when nothing readable is unique — so a saved pick tends to survive markup changes and keep matching the
site's other pages. `open()` resolves it (when there's no live selection) via `extractFromSelector`,
which uses `querySelectorAll`: 0 matches → fall through to whole page (stale selector), 1 → that block,
N>1 → all matches MERGED — so a multi-block selector like `.intro, .post-body` reads every region as
one document (this is what makes editing flexible without a multi-select picker). "Use full page" /
"Clear pick" escape, and "Pick again", sit in the status pill's menu, whose label reads Saved pick on every
open of the site.

**From the keyboard.** The picker opens with a block already shown (`firstPick`: the first paragraph of
20 words or more that begins in view, else what is there). ← / → step to the block before or after
(`stepPick`), scrolled into view when it is not; ↑ / ↓ widen and narrow; Enter reads it; Esc cancels.
Moving the mouse takes over, and the keys go on from there. What the arrows step through is
`pickStops()`: each box that lays out text of its own, each picture, and a code listing, a figure or a
table that fits the window as one block; menus, buttons and whatever floats over the page are
left out. The keys are taken on `window` in the capture phase, `keyup` included, so the page's own
shortcuts never see them. **The one page that still can** is one that put its own capture listener
on `window` before the reader was injected: listeners on one target run in the order they were added,
and nothing in the DOM goes ahead of an earlier one.

**Status pill** (`renderStatus`): the reader's ONE status surface: the content source (Wrong content? /
Picked block / Saved pick), what ⊘ Remove left out, then auto-open, each with its actions in a menu that rides the toolbar
popover state (`openPop === 'status'`, so Esc and an outside click close it). It sits in the 26px band
`layout()` leaves under the text (paper = window minus 24px, centred, 14px padding), so it covers no word
and never auto-hides; the footer reserves its measured width (`--obr-status-w`, `fitStatus`). Pinned at
1280, 900 and 412px wide by the `status pill placement` tests. The Options page lists saved picks (`#picks`, via `OBR.loadPicks`/`OBR.clearPick`)
with an **editable CSS-selector field** (auto-save like every other setting: live ✓/✗ syntax check,
valid edits re-save via `OBR.savePick`; **Esc** cancels an in-progress edit, and a per-row **↶ Revert**
— shown only when changed — restores the selector from when the page opened) and per-row remove;
"Reset to defaults" clears them too. The reader/gallery **⚙ pass the current host** to
`OBR.openOptions(host)`; the SW **stashes the host in `chrome.storage.session` then calls
`openOptionsPage()`** (so an already-open options tab is FOCUSED, not duplicated — we can't dedupe via
`tabs.query` without the forbidden `tabs` perm) and `options.js` consumes the stash on load + re-scopes
live via `storage.onChanged`, which **scopes the site-rules + saved-picks lists to that one site** (a
"Show all" chip clears it; global settings stay visible) — a context deep-link, not a search box. (A
direct `options.html?site=<host>` URL still scopes too, for tests / hand-built links.) Precedence: **selection ▶ saved pick ▶ whole
page**. The shared core
is `parseBaseDoc(documentClone)` (whole page) and `scopedBaseDoc(el)` (full-doc clone whose body is a
CLONE of `el`, so baseURI/relative-URL resolution survives and the live page is never mutated), with
`rawFallback(el)` (the node's own script-stripped HTML) when Readability rejects a small root, and
for every selection. Tests:
`tests/fixtures/wrong-content.html` (a genuine `#real-article` vs a larger `#decoy`) drives the
selection / picker / saved-pick specs in `reader.spec.js`.

**Lazy pictures** (`hydrateLazyImages`, on every clone before Readability parses). A picture the
page has not loaded yet carries a placeholder src (`OBR.DECOY_URL_RE`: any `data:` URI, spacer/blank/1x1
names) and its real URL elsewhere; the pass takes, in order, the picture's srcset, a `<picture>`
source (`OBR.srcsetImageUrl`), any attribute whose value ends in an image file extension
(`OBR.attrImageUrl`, which the gallery shares, so both modes recover the same pictures), then the `LAZY_ATTRS` /
`LAZY_SRCSET_ATTRS` names whatever their URL looks like — a CDN URL such as `/img/123?w=800` has no
extension. A placeholder candidate never counts as a rescue (it would stop the later steps), and a
srcset of placeholders alone does not save a picture from the render drop, which removes any
picture nothing rescued. The other half guards Readability's own lazy pass, which rewrites the src
of any picture whose class contains `lazy` from its other image-URL attributes, last one winning: a
picture already LOADED — its src is a `LAZY_ATTRS` value or a lazy srcset candidate, what a loader
copies in — has its lazy class tokens removed on the clone so it keeps the src the page shows (and
gets the lazy srcset that pass would have copied). Any other `data-*` match proves nothing: a
picture not yet loaded often mirrors its low-quality src in `data-lowsrc`, and it must keep the
tokens so Readability still upgrades it from `data-src`. Pinned by "hydrates a lazy picture whose
real URL has no file extension…" and "a loaded lazy picture keeps the URL the page shows…" in
`reader.spec.js`.

**Why a picked picture is missing** — debug mode (`OBR.debugTiming(true)`) logs one line per pick,
selection or saved pick: `pick images: kept K/N via <path>` (`readability`, or which raw-block
fallback fired). `K` is every picture the reader shows, each output picture claimed once, so two
pictures sharing a URL stay two. Every picture in the block lands in one bucket: kept as-is,
`swapped=` (kept but showing another URL, normally Readability upgrading a not-yet-loaded lazy
picture, naming the attribute it came from), `lost=[{src, size, why}]`, or `notCollected=` (a CSS
or `data-bg` background, or an iframe — the reader collects `<img>` only). On a raw-block path
Readability never ran, so a loss there is put down to the sanitizer only. Readability removes nodes without a trace, so
`logPickImages` re-derives each `why` from the rules it applies, read off the vendored prototype
(`REGEXPS`, `UNLIKELY_ROLES`, `_isProbablyVisible`) on the picture's ancestors up to the picked
block: hidden, page-chrome class or role, byline, share block, `<aside>`/`<footer>`/`<form>`/`<iframe>`,
a placeholder src, or else "scoring or cleanup" with the nearest classed ancestor. A rule match is
the probable cause, not a trace — Readability re-parses without its class-name strip when the first
pass comes out short. The render pass that drops placeholder-src pictures logs its own
`render dropped N image(s)` line, for every content path.

**A selection is copied, not parsed** (`copySelected`, `extractFromSelection`). Readability keeps the
one block that reads like an article and drops what surrounds it, so on a feed or a question page a
selection lost its heading, the author's name and picture, the vote line and the date, all of it
highlighted. A pick keeps Readability: a picked block carries the page's own furniture, which a
careful selection leaves out. The copy takes what Chrome highlights: text inside a button counts, text
that is hidden or `user-select: none` (line numbers) does not. Around that:

- **A `<nav>` (or `role="navigation"`) is left out whole.** In the page's order a
  site's tabs often sit between the heading and the text, so a drag from one to the other takes them in.
- **`aria-hidden` parts give their pictures and no text**, so an icon font's names go and a face inside
  a hidden link stays. That also leaves one copy of a KaTeX or MathJax formula, whose drawn half is
  `aria-hidden`; where a page leaves both halves readable, the clipped `<math>` before its drawn twin
  goes.
- **A heading clipped to a dot for screen readers goes**, and so does a clipped part of one; other clipped
  text stays, since it can carry meaning (the slash of a stacked fraction: 1/2, not 12).
- **The label of a collapsed section stays**, as a line of its own, when none of its text was highlighted
  or the rest is nothing the reader shows (an embedded player): left in a `<details>` it would go as an
  empty section.
- **An empty table cell stays**, or the rest of its row would move over one column. The rest of a
  numbered list keeps its numbers (`start`).
- **A lazy picture is taken even while its page hides it**, and one the page draws at 64px or less (a
  face, an emoji) keeps that size as an inline style, in the reader and in an EPUB, and stays in its
  line: its file is often many times bigger.
- Buttons and forms give their words, not their controls. Inline styles go after `markEmphasis` has
  read them.

**Its title** is the heading it opens with (`openingHeading`): in a feed the tab is named after the
site, and the saved file took that name. With no such heading, or when the page's own title is a
heading further in (the site's name in a banner comes first), the title is the page's, from
Readability's metadata pass, as the author always is. Pinned by `tests/fixtures/selection-feed.html`
and "a selection survives the markup pages hide things with".

**The guard for the whole kind of fault is a sweep**, "nothing highlighted is lost, on any page in the
fixtures": on every fixture with text it highlights the page and three stretches of it (one whole piece of text
where a stretch would start and end in the same one), and every line Chrome
says is highlighted (`getSelection().toString()`) must be in the reader's copy and in the EPUB, in
order. A new fixture joins it by being there. What is left out on purpose is listed in the test; add to
that list only for something the reader should drop everywhere.

## Pieces left out of an article (⊘ Remove)

Pick chooses the block to read; ⊘ Remove takes a small piece out of the middle of it: a promo box, a
"Read more:" line, a picture. `X` or the toolbar button shows the page itself, as ⌖ Pick does; a click on
a piece says how far each choice reaches, and one visit can take several pieces.

| choice | rule stored | matches |
| --- | --- | --- |
| This kind of box | `css:<selector>` | the element on the live page |
| Paragraphs starting with … | the words, as plain text | the opening of a paragraph of the article |
| This one, every time | `css:<layout names> "<words>"`, or the file of its picture | the element on the live page |
| Whatever is in this place, every time | `css:<path>` | one element at most, whatever it holds |
| Only this one, this time | none | that element, until the reader closes |

**Whatever can go this time can go for good.** The last two lasting choices are for a piece that has no name
of its own (`plainRules`): a box called `content-box`, a picture, a link, a drawing. They are offered only
when neither of the first two takes the whole piece, and only one of them, the first whose trial takes the
whole piece. Where that trial takes more than one piece, it is called "This kind of box".

1. **The file of its picture**, for a picture, alone or with its caption. The rule holds the file name and its
   folder, since `original.jpg` can be any picture, and never the query, which can hold a token: rules sync.
   It looks in `src` and `data-src`, since a lazy picture's address is in the second until it loads. An
   address that names no picture file (`photo.php?id=1`) or a placeholder's gives no such rule. A piece with
   words beside its picture needs both to match, since one icon can stand in every link.
2. **Its tag and layout names with its words** (`OBR.boxRule`), as CSS cannot match text:

   | rule | takes |
   | --- | --- |
   | `css:a "Our partner"` | a link that says exactly that |
   | `css:div "Listen to this"*` | a box of one paragraph that begins so |
   | `css:div.content-box "Reader offers" +` | a box of several paragraphs, the first of which is that |

   The name alone would take the story: on 44 pairs of live articles, rules made of such names took over a
   quarter of the next article 71 times in 195. Three words of a heading ("How to get …") can take a part of
   it, so the rule holds all of a text of up to 60 characters. `*` marks one cut at 60, or a box's label
   ("Read next:").
   What holds the whole story begins with the box's words when the box comes first in it, so an element
   round another that matches is not taken (`boxTaken`).
3. **Its place**, a path of `:nth-of-type` steps (`structuralPath`), from an id made of layout words or from
   the top: other ids can be this article's own. In the next article that can be a real paragraph, so the
   choice says so in its name. The pill counts it, and Stop removing takes it back.

**Nothing is removed by a guess.** In 42 live articles from 21 sites, a rule built from class names that
sound like advertising also hit real paragraphs, and one that took any paragraph made only of links was
wrong on nearly half of what it matched. So every rule starts from a piece the user pointed at, and the
pill under the page always says how many pieces were left out.

**Rules** live per host in `chrome.storage.SYNC` (`obr_removed`, "pieces removed from articles" in
`settings.js`), bounded by sites, by rules per site and by bytes like the other per-site maps. They are
edited as text in Options, "Removed from articles", which "Edit rules for <site>…" in the pill opens;
an open reader follows a change made there.

**`readPage(read)` wraps every read that rules reach**: the whole page, a pick, a saved pick. It reads
the page once and keeps that copy whole (`article.whole`, `article.els`); `leaveOut` takes the pieces out
of it, from the whole again each time the rules change. So a page that has since dropped its text or
drawn itself again costs the article nothing. A selection is read as selected and passes none of this,
so the button hides and `X` does nothing.

1. **Every element of the copy notes the live one it came from** (`noteCopy`, `data-obr-at`), and a
   `<div>`'s loose text notes it too, on a `<span>` of its own (`noteLooseText`): Readability unwraps a
   `<div>` around one paragraph and turns loose text into a new `<p>`, and either would drop the note.
   No rule takes anything out of the copy before the parse and the notes change nothing in its result,
   so a rule can never change which block Readability chooses. The notes go by position, so they are
   made before `parseWholePage` takes the other stories out of a stacked page.
2. **A box is matched on the live elements the notes name**, where the site's classes still exist. It
   takes everything in the copy that came out of the outermost box that matches, so a box that is itself
   one of a pick's blocks counts as well.
3. **Wording is matched on the result**, on the innermost boxes of text, because text split only by
   `<br>` becomes paragraphs in the parse. Whole words only (`beginsWith`), except in scripts that put
   no space between words.
4. **`leaveOut` returns a new article**: `content` without the pieces, which is what is read, printed
   and exported; `full` with them, for "Show what was removed"; `cut`, the pieces really taken out,
   which is what the pill counts; `kept`, the text left, for the word count. `textContent` stays that of
   the whole read, because `wholeExtractionSuspect` compares it with the page.

**No rule takes nearly everything.** A site can give its whole story the class its promo boxes had. A
rule that would leave less than a tenth of the text is skipped, that rule alone (`skipped`), and the pill
says which one and offers the list in Options. A short post under a long promo box still loses the box.

**The menu offers only what it has tried** (`cutOptions` → `tryCut`, the same `leaveOut`): the number and
the red marks are the pieces the reader would drop, so a match in the sidebar is not counted. The class for
"this kind of box" comes from `boxSelector`: the element or a wrapper that holds nothing more, the longest
single class that matches no more of the page than all its classes together, else its id. A name that
holds a state, or only words of layout, is passed over (`namesKind`): WordPress's `alignnone` on one
unwanted picture is on every picture of the next article. A class that would take more than half of the
article is the site's name for a paragraph and is not offered.

**Undo.** The pill's menu shows the pieces in grey where they stood, each with **Stop removing**, which
drops the rule for the whole site (`dropCut`); "Undo the last removal" drops the newest one that took
something out of this article. Both keep the page being read (`placeNow` / `showArticle`).

**Known limits.** A wording rule takes whole paragraphs; `↓` reaches a link or a bold word inside one. A box
can hold part of the story as well as the promo it opens with, and a rule for it takes both: the red marks
show that before the choice. Four pieces have only the passing choice: one that is nine tenths of the article,
since no rule may take that much; any piece of a page opened from a file, which has no site to keep rules for;
and, with no words or picture file to go by, a drawing whose path is over the 300 characters of a rule, or one
the page drew again after it was read. A paragraph split by `<br>` alone can be removed by its wording but
not outlined on the page, where it is not a box. A `css:` rule needs the site to keep its class name; when
it changes, the piece comes back and is removed again. A piece the site hides on its own page, which the
reader can still show, is not there to point at.

Tests: `tests/remove.spec.js`, on `removable-article.html` and a later article of the same site.

## Split article bodies — one story in several same-class containers

Some layouts cut one article into several containers that share a class list: Ars Technica sets
each story as two `div.post-content` blocks, each in its own grid row. Readability's sibling merge
only looks inside the chosen node's own parent, so it keeps ONE block and the reader silently
drops the other — measured at ~45% of the article on both Ars pages in the sweep, and on one of
them the dropped block is the opening, so the reader started mid-story.

`extractArticle` (whole-page reads only) runs `mergeSplitBody` after the parse; a throw inside it
keeps the unmerged read. `splitBodyParts` maps the kept prose blocks back to the live page and takes
the NEAREST classed box holding all of them (walking up through classless boxes only, at most
`SPLIT_CLIMB`), then looks for PEERS. Each peer's own Readability extraction is added before or
after the original, in page order — the original stays whole, so a merge can only add text. The
flip side: a piece added before the read lands above everything the read kept, including a figure
that sat above that piece on the page. Each
rule names the fixture whose test goes red without it; the ARIA-role, `<footer>` and nested-peer
checks have no fixture of their own (the last is also covered by the duplicate-piece check):

- **One `<article>`.** The box must sit in an `<article>` and every peer in that same one — not in
  a nested `<article>` either. This is the story boundary, and it closes a whole class at once:
  forum replies (phpBB carries no `<article>`; Discourse gives each post its own), Q&A answers, the
  next story of an infinite-scroll page (`split-body-false-{thread,stream}.html`; when Readability itself
  returns several stories, see Stacked stories below; the nested case
  is `NESTED-MARKER` in `split-body-article.html`). Both Ars halves share one `<article>`. Cost: a
  split story on a site that uses no `<article>` stays unfixed.
- **The nearest classed box, never a wrapper above it.** Identical layout wrappers
  (`div.container.mx-auto`) would find a comments wrapper as a "peer" (`split-body-false-wrappers.html`,
  which asserts the verdict `no peer container`). A block whose opening another live block
  repeats does not place the box: a pull quote quoting the lead would otherwise lift it to the
  wrapper around both (`split-body-false-pullquote.html`).
- **Exact class set, not a superset** — `querySelectorAll` alone would match a
  `.post-content.newsletter-cta` promo (`NEWSLETTER-MARKER`); the order classes are written in does
  not count (the two halves of `split-body-article.html` list theirs in opposite orders) — and **a
  parent of the same signature** — a teaser box reusing the class (`TEASER-MARKER`).
- **Nothing Readability would have dropped anyway** (`splitRejected`, on every ancestor below the
  one shared with the box): a class/id among its `unlikelyCandidates` (a related-posts wrapper,
  `split-body-false-related.html`), an `<aside>`/`<footer>` tag (`ASIDE-MARKER`), an unlikely ARIA
  role, or a `hidden` attribute / inline hiding (`HIDDEN-MARKER`, an inactive tab panel). **And
  nothing the page does not show** — this goes past Readability, which reads inline styles only:
  `checkVisibility` with `visibilityProperty` reads the rendered page, so a pane the stylesheet
  hides with `visibility:hidden` stays out (`VEILED-MARKER`; plain `checkVisibility()` misses it).
  Opacity is not checked, since content that fades in on scroll starts at opacity 0; a reveal that
  starts at `visibility:hidden` is rejected, so such a half is not merged.
- **Readability output only, never the raw fallback.** `extractFromNode` falls back to a block's raw
  markup — right for a user's pick, wrong for a block nobody picked: it carries share buttons,
  inputs and embeds into the default read (`split-body-raw-peer.html`). An empty piece is dropped.
- **No piece the read (or an earlier piece) already has.** "Missing" is decided on LIVE text, and
  Readability strips some of it (a timestamp `<button>`), so a kept block can look missing; a piece
  sharing any prose block with what is already merged — compared extraction to extraction — is
  dropped (`split-body-transcript.html`). Peers nested in another peer are dropped too. A block is
  identified by its first 80 characters; with the box rule above, every collision errs toward
  merging less. Known limit: a piece holding one duplicated block and some genuinely missing text
  is dropped whole.
- **At most `SPLIT_MAX_PEERS` peers** — more is repeated cards (`split-body-false-cards.html`).

A pick or a selection is never merged — it is exactly what the user pointed at. Debug mode
(`OBR.debugTiming(true)`) logs each decision as `split body: merged N part(s)` or `none`, with the
kept/missing block counts, the signature, dropped duplicate/empty pieces and the verdict. The
full-open tests first assert what bare Readability kept and missed, so they cannot pass
vacuously; the wrappers, stream, cards and pull-quote fixtures call `OBR._splitBodyParts` with a read that kept
exactly the story, because Readability's own sibling rules already climb to the shared wrapper on
those synthetic pages.

## Stacked stories — a page that appends the next articles as you scroll

Some news sites put the next stories under the one that was opened, each in its own `<article>`, side
by side in one column. Every story adds its score to the box around them, so Readability picks that
box and returns them all: measured on Engadget at 2580 words for a 609-word story, and on Looper at
45,398 for 456. Neither its sibling merge nor `mergeSplitBody` is involved, so the page is cut down
to one story BEFORE the parse (`parseWholePage`). The first story keeps the page around it, less
everything from its end to the last story's, so what the site puts between two stories goes too. A
later story is read from its own `<article>` alone (`scopedBaseDoc`). Whole-page reads only: a pick of
the box around them still reads them all. ⊘ Remove works on the story that was read: its counts leave
the others out, and a saved rule reaches whichever story is read next.

**The story on screen is the one that is read** (`storyOnScreen`): the one taking up most of the
screen, or, in the gap between two, the last one scrolled past. The page's address is no substitute:
the sites measured do change it as the page scrolls, but near a headline it still names the story above.
A page not scrolled since the reader closed keeps the story that was read (`lastClose.story`): closing
scrolls the page to the paragraph being read, and near a story's end the next one has more of the screen.

**When a page counts as stacked** (`stackedStories`). Losing real text is worse than keeping extra, so
all of these must hold, and any other page is read as it is. `tests/fixtures/stacked-stories.html` is
the shape; each rule has a "keeps every part when…" test that goes red without it:

- **The page calls itself one article** (`og:type` is `article`). A blog's front page also stacks
  whole posts, each with a headline and a date, and there they belong together (`ma.tt`,
  `pluralistic.net`).
- **At least two `<article>`s each look like a whole story**: exactly one `h1`, which is not a link (a
  list of posts links its headlines); a `<time>`; a block of 20 words or more; not inside another
  `<article>`; and a box, without which its place on screen is unknown. A live blog's updates and forum
  posts have no `h1` of their own, and sections of one article carry no date.

**A story other than the first** cannot use the page's metadata, which describes the first. The meta
tags and JSON-LD are dropped from the clone, the title is the story's `h1`, and the author is the first
author link with words in it ahead of the text. Its reading position goes by a fingerprint of the
headline (`storyKey`, `wholeKey`) and not by the address, which would open it at the place saved for the
story above and, as it changes, give one story several places. The cost: a place saved in a stacked
story is not found when that story is later opened at its own address.

The reading time and "Wrong content?" are worked out without the prose of the stories left out
(`pageWordsFor`); they are often most of the page. `OBR._articleWordCount` still counts the whole page,
since the toolbar icon's auto-mode uses it. In debug mode each such read logs `stacked stories: read N of M`.

Known limits:

- One article whose sections each have an unlinked `h1` and a date of their own, on a page of type
  `article`, would show one section. None turned up on the pages checked.
- Stories that are not in an `<article>` (livemint.com), or whose later headlines are an `h2` in an
  `<article>` with no box (ladbible.com), are still read together. An `h2` and a date is also what a
  live blog's updates carry.
- Share links and the link in a print, Markdown or EPUB copy use the page's address, whichever story is
  read.
- What a later story keeps outside its own `<article>`, such as a lead picture, is not read.

## GOTCHA — tall images force blank pages

- **Tall images force blank pages — fixed per-FIGURE, not by the CSS cap alone.** A portrait image
  (a phone screenshot, a scan) taller than the space left in its column can't share that column under
  `break-inside: avoid` (`reader.style.js`), so it bumps to the next one and strands the remainder blank
  — the "left page ends after two paragraphs, right page is just the image" report. The CSS
  `max-height: calc(--obr-colh * var(--obr-imgcap))` ceiling is only the coarse BACKSTOP: it is a global
  penalty for a LOCAL collision (it shrinks images that never collide) and can't fit a figure to the
  exact slack. The real fix is `reader.js`'s **`fitTallFigures()`**, run inside `layout()` right before
  the `totalColumns` measure so pagination, the colophon fit (`docs/engagement.md`) and the anchor
  restore all see corrected geometry. It measurably cuts BOTH column count and stranded blank tails on
  `tests/fixtures/tall-figures.html` — re-measure there rather than trusting any number quoted here,
  since the values move with font metrics, viewport height and Chromium version.
  Load-bearing details, each probe-verified — change none of them casually:
  - The multicol fragmenter can't be asked "space remaining before element X", so slack is measured
    POST-layout. A block fragmented across a column break has a USELESS union `getBoundingClientRect`
    (measured 1168px across a 544px column) — find the flow end with a **Range's per-fragment
    `getClientRects()`**, whose last rect is the true end. Range start is the PREVIOUS figure, keeping
    the sweep O(content) instead of O(content x figures).
  - Measure everything RELATIVE to `pagesEl`'s rect; that cancels the horizontal `translateX`
    (verified identical at `translateX(0)` and `translateX(-3744px)`).
  - Reserve the figure's **margins** explicitly: `getBoundingClientRect` is the BORDER box, so
    `block - image` covers `<figcaption>` but NOT `margin: 1em 0`. Missing them under-reserves ~2em, the
    figure still bumps, and you've shrunk the image for nothing — the measured result was total waste
    going UP while images got smaller, a pure loss. Then **verify-or-revert**: after each shrink, confirm the figure actually moved up a
    column, else restore it. That is what makes the pass never a net loss.
  - A readability **FLOOR, not a ceiling** (`FIT_MIN_PX` / `FIT_MIN_FRAC`): when the slack is too small
    to leave a usable image, keep the blank — a postage-stamp screenshot is worse. So it stays partial
    by nature, but on a principled floor. Gate the floor on the RESULTING IMAGE HEIGHT (`target`),
    NEVER on `slack`: `target` is always smaller (it pays figcaption + margins), so gating `slack`
    lets the fractional floor be violated on any ordinary tall desktop window.
  - **Do NOT raise `--obr-imgcap` expecting the pass to compensate** — tried and measured as wrong. A
    higher ceiling leaves images too tall to fit ANY realistic slack, so the pass declines them (its
    floor) and goes inert exactly when it is needed, leaving MORE blanks than the lower cap. Sweep the
    variable and re-measure if you revisit it; don't reason about it from the armchair.
  - `OBR._fitPass = false` is the test seam that A/Bs the pass; `reader.spec.js` asserts the blank-tail
    SIGNAL (and idempotence across relayouts), never the inline styles.

## GOTCHA — a picture in a RUN owns its page, by construction

- **A run of pictures is paginated as PLATES, and that is a declarative rule, not a measured
  one.** `classifyPlates()` in `reader.js` marks each qualifying image `obr-plate` (and its
  `<figure>` / single-picture wrapper `obr-plate-box`); the stylesheet gives that box a height
  of exactly one column. An unbreakable box that tall cannot share a column, so the question
  "is this picture alone on its page?" is never asked. Runs before `fitTallFigures()`, which
  skips plates — a plate never shares a column, so it has no slack to be shrunk into.
  - **Qualifying is three conditions, all cheap and all DOM-level.** (1) The picture is in a
    RUN: several pictures inside one wordless wrapper, or a picture container adjacent to its
    own — which is what keeps a lone screenshot on the same page as the paragraph explaining
    it. (2) At its
    natural size, bounded by the column width, it would already reach the `--obr-imgcap`
    ceiling. (3) Its box holds it ALONE — a `<figure>` carrying two images is one box for both,
    and plating it puts two half-height pictures on one page. Natural size falls back to the
    `width`/`height` attributes so a plate is decided at the FIRST layout instead of waiting
    for the settle window.
  - **"How many pictures are here" is asked in four places and must have ONE answer —
    `pictures()`.** Decoration is an image too, and answering it inconsistently broke plating in
    both directions at once: a 48x48 badge counted as a second picture, so a lone chart seized a
    page from the paragraph explaining it; and a 20x20 zoom glyph counted against the
    one-picture-per-box rule, so a genuine run of figures carrying that glyph stopped plating
    altogether — measured at 0 of 12, silently, every picture back at the 0.72 cap.
    - `isFurniture()` judges the **short** edge, because a 760x8 divider rule clears any
      long-edge threshold; and the **intrinsic** size, because that is the only input here the
      plate feature does not itself move. Two inputs it must never read, each of which has
      already shipped a silent total outage:
      - The `width`/`height` **attributes**. They are equally legal as a layout instruction and
        `parseFloat` cannot tell the two apart — it reads `width="100%"` as the number 100, so
        a whole run of photographs falls under the floor. Real articles only; every fixture here
        was hand-authored with honest integers. `real-world-attrs.html` reproduces it (the same
        420x880 file nine times under `width="100%"`, a lazy loader's leftover `width="1"`, and
        no attributes). `attrPx()` is the guarded form — bare integers only, reached just for an
        image with no intrinsic size yet, so the first layout still decides.
      - The **rendered box**. The un-plated cap `max-height: --obr-colh * --obr-imgcap` binds on
        height, so the taller the aspect the narrower the box: past roughly 3:1 a photograph
        measures under the floor and a webtoon or manga run gets nothing (`webtoon-run.html`,
        300x1200, measured 0 of 30 plated at three viewports). Worse, `.obr-plate` replaces that
        cap, so the same picture measures wider plated than unplated — the class feeding the
        measurement that picks the class, with two stable fixed points. A reader who maximised
        the window once saw plates; the same article at the same size did not, for someone who
        had not. `the same viewport renders the same document whatever the resize history` pins
        it, and the convergence test varies **height** for the same reason — a width-only wobble
        leaves `--obr-colh` fixed and never drives the loop.
    - **`intrinsic()` returns a THIRD answer — `known: false` — and that is the feature's
      scope, not an edge case.** Chrome cannot report "this resource has no size of its own":
      an SVG declaring only a `viewBox` gets the CSS **default object size** (300x150 fitted to
      its ratio), so `naturalWidth`/`naturalHeight` come back concrete, small and fictional.
      Since `w = min(300, 150a)` and `h = min(150, 300/a)`, one axis always lands exactly on
      the bound — reliable as a tell, and **not** reliable in reverse: a genuine 760x150 or
      300x80 SVG trips it too, one pixel either way. So the size is never guessed at.
      **Both guesses have shipped a defect**, which is why standing aside is the answer:
      - read as decoration → every responsive SVG is an icon. That is the standard
        Figma / Illustrator / D3 export and what `![](diagram.svg)` emits: a 100% failure for a
        whole content type (`responsive-svg-run.html`, measured 0 of 6).
      - read as content → a `viewBox`-only 16x16 glyph took a whole page at **686x686** and
        handed the chart beside it a run it should not have, seizing that page from the
        paragraph explaining it (`plate-furniture.html`, SIZELESS and BANNER bands).
      An unknown size is therefore neutral everywhere: `pictures()` excludes it, so it neither
      CREATES a run nor DESTROYS one, and the plate gate rejects it outright. The cost is
      stated plainly — **a run of responsive SVG diagrams gets no full pages** — and is pinned
      as a deliberate limit rather than left to rot as a silent outage.
    - Intrinsic size is not a *constant*, only uncontaminated: `srcset` makes it
      viewport-dependent (300x1200 at a wide window, 110x440 at a narrow one). It round-trips
      and matches what the reader draws, so it is not the feedback loop above.
    - **The standing risk.** This predicate has now had four separate "the number I read is not
      the number I think it is" defects — `parseFloat` on a percentage, a rect clamped by the
      feature's own cap, that rect forming a feedback loop, and the default object size — and
      each passed a full green suite before review found it. The root cause is that every
      number available here is *derived*; none is *observed*. The one observed size is the box
      the author gave the image on their own page, which `.obr-pages img { width: auto }`
      deliberately discards. If a fifth instance turns up, **do not add a fifth guard**: measure
      that box during extraction, where `parseBaseDoc` still holds the live laid-out document
      beside its clone, stamp it on the clone, and delete `intrinsic()` and this whole section.
    - **Consequence, accepted: a @2x icon counts as a picture when its FILE clears the floor.**
      Page CSS does not cross the shadow boundary and inline `style` is stripped, so a 192x192
      file authored at 64x64 renders at 192 here. Exposure is small — a 2x asset needs a ≥160px
      file, i.e. a ≥80px displayed icon, which is picture-sized anyway.
    - It is deliberately NOT the plate gate. The gate asks "does this need a page of its own",
      the floor asks "is it a picture at all", and they are different thresholds. Merging them
      is tempting — the gate is computed one line away — but it costs a real picture its page
      whenever its NEIGHBOUR is merely too small for a page: on `consecutive-figures.html`,
      Bare 12 sits beside a 600x450 that fails the gate and would lose its own page to the
      merge. Keep two thresholds.
    - Size cannot separate every case and is not meant to. A 300x250 ad slot and a 300x250
      photograph are the same DOM; an author portrait above the floor beside a lone
      illustration will still read as a run. The floor removes icons, badges, rules and
      spacers, which is the overwhelming majority, and nothing DOM-visible distinguishes the
      rest.
  - **It owns a page; it does not necessarily FILL one.** The box is always exactly one column
    tall, which is what makes it own the page, but the picture inside uses `object-fit:
    scale-down` and so is never drawn larger than its own pixels. A landscape picture is
    centred with bands above and below; a picture that only just clears the 0.72 gate is
    centred at its own size. `contain` would stretch both, and since the gate admits anything
    from 0.72 upward that is an upscale of up to 1/0.72 — visible blur, measured at 1.383x.
  - **The BOX is the figure when there is a caption**, so the caption rides on the picture's
    page and the picture takes the height the caption leaves (`flex` + `min-height: 0`, which
    is what lets a replaced element shrink inside a fixed-height box). It is the wrapper only
    when that wrapper holds this one picture: an article with its whole gallery in a single
    `<p>` would otherwise squeeze every picture onto one page.
  - **The picture is usually NOT the box's own child, and every height rule here binds to the
    child.** WordPress wraps it in an `<a>`, Blogger in a `<div class="separator">`, a
    responsive image in a `<picture>`. `flex` and `min-height` apply to the FLEX ITEM, so with
    a wrapper in the way they bind to the wrapper and silently stop constraining the picture —
    measured at 1271px inside a 688px page, cropped top and bottom, caption a page late, and
    green against every test in the suite. Two independent guards: `classifyPlates` marks each
    element between picture and box `obr-plate-pass`, which hands the height down; and the
    picture's own `max-height` repeats the box height, so a shape the marking ever misses is
    bounded to one page instead of unbounded. Do not replace that `max-height` with `none`.
  - **Do NOT reimplement this as a pass that measures a page, writes a size, and verifies it.**
    That is the obvious-looking design and it cannot be made to work: each DOM shape a real
    article produces breaks a different assumption in it. An adjustment budget runs out
    mid-book. A column index shifts under one overflow and the verify reverts the whole tail.
    A bare `<img>` is its own block, so anything derived from "the block's width" is the
    image's own width and every unwrapped picture reads as width-bound. Centring padding eats
    the picture it frames, because `max-height` caps the BORDER box. A wrapper's trailing line
    box makes one picture's growth reach the next page, so every second one is handed back. A
    page-count backstop reverts everything on any honest length change. A gallery in one `<p>`
    collapses 23 pictures into 3 fragmented blocks whose union rects mean nothing. Seven
    distinct failures, every one of them shipped and found by a reader; none can happen to a
    class. The cheap version of this argument: a measuring pass has to ask whether a picture
    is alone on its page, and a one-column-tall unbreakable box makes that unaskable.
  - The fixtures are one per shape from that list, so none is redundant: `figure-run.html`
    (captioned, back to back), `p-wrapped-plates.html` (one wordless `<p>` each),
    `contagious-plates.html` (a wrapper that also carries a line box), `gallery-in-one-p.html`
    (everything in a single `<p>`), `consecutive-figures.html` (mixed, including a picture too
    small to qualify), `plate-edge-shapes.html` (the picture wrapped in a link / a div / a
    `<picture>`, a picture inside the upscale band, a `<figure>` captioned with a `<p>`, and one
    `<figure>` holding two pictures), `icon-beside-chart.html` (a decorative badge beside a lone
    illustration). The specs assert what a reader sees — the height the picture PAINTS, and
    what else is on that page — never the class, so the next implementation of the same promise
    still passes.
  - **Measure the PAINT, and bound it on BOTH sides.** `object-fit: scale-down` means the
    element box is not what the reader sees: paint is
    `min(rect.height, rect.width * naturalH/naturalW, naturalHeight)`. A box measurement
    reports a full page for a letterboxed sliver, and dropping the natural-size term reports a
    full page for a picture merely centred in it. A lower bound alone is just as blind: `frac >
    0.9` is satisfied by a picture 1.85x its page, cropped top and bottom, which is how the
    wrapped-picture defect above stayed green. Assert `over <= 2` as well.

## GOTCHA — a long picture is cut into page-height strips

- **A picture at least 3:1 tall that would stand more than two pages tall at the page's width is
  cut into strips, one page tall each, that flow like text** (`cutLongPictures`, run first in
  `layout()`). Capped or plated, such a picture is a sliver: a 750x4600 infographic drew 100x611.
  Each cut repeats `STRIP_OVERLAP` (24px), so a line of text the cut runs through reads whole on
  one side of it. A click on any strip opens the whole picture in the viewer.
  - **Both gates are needed, and each is pinned.** Height alone cuts photos: a 900x1270 portrait
    is over two pages tall at page width on any short window. Aspect alone cuts a 300x1200 comic
    panel that fits on one page today. A run is cut too, because a long graphic is often published
    as several stacked images, and plating those is the sliver again.
  - **Strips are full pages, not even shares.** Even cuts (`(H - overlap) / n` each) left every
    page inside the picture part-blank — the failure the tall-images gotcha above exists to
    prevent. Every strip but the last is exactly one column tall; the text after the picture
    continues on the last strip's page. The first strip starts a fresh page, like any tall
    picture.
  - **Strips are background-image DIVs and the picture's own node is DETACHED** (kept in
    `stripSource`). Every pass that sizes pictures selects `img` — plates, `fitTallFigures`,
    the flip snapshot's pins, `watchMedia` — so none of them sees a strip or a hidden duplicate.
    The cost is that the detached `<img>` stops counting as a picture, and three things that
    ask "which pictures are here" must account for it, each pinned by a test:
    - a neighbour in a run would lose its plate, so `isPictureContainer` counts `.obr-strips`;
    - a `<figure>` holding a cut picture and a photo would look like a one-picture box and become
      a one-page plate box with pages of strips inside, so `holdsOnePicture` refuses a box with
      strips in it;
    - a picture plated at one window and cut at another would leave its wrapper's plate classes
      behind if `classifyPlates` toggled only what is still in the tree, so it clears every plate
      class first. Real pages hit this whenever a picture is plated on its attributes and cut
      when the file arrives.
  - **A strip is sized in px, so it is told the width of the block it stands in** (`roomFor`):
    the `<img>` it replaces shrank into a list item or a quote through `max-width: 100%`.
  - **Cut only once the file has loaded**, never on the width/height attributes `intrinsic()`
    falls back to. A lazy image detached before loading never loads, so the relayout that
    would have corrected an attribute-sized cut never comes.
  - **Never enlarged**: a strip is the page's width or the picture's own, whichever is smaller.
  - **Off switch**: the `splitLongPictures` setting (Options, Reader card; default on). The check
    sits AFTER the put-back, so turning it off while the reader is open restores every picture
    on the next layout, which the settings listener runs.
  - It re-runs from scratch on every `layout()` — every cut is put back first — so a resize, a
    column change or a late image re-cuts with no bookkeeping, as `fitTallFigures` does. Print
    and the Markdown export read the extracted article, not the rendered pages, so they keep
    the picture whole.
  - The rejected alternative: one box with the picture as its background, left breakable, which
    Chrome fragments across columns by itself — less code, and it starts in the slack the text
    left. It cannot repeat a band at the cut, so a line of text there is split in half, and the
    overlap was the requirement. Revisit only if that requirement goes.

## GOTCHA — an `<img width>` attribute survives extraction and pins images small

- **An `<img width>`/`height` ATTRIBUTE survives extraction and pins images small.** Readability
  strips `style` everywhere and strips `width`/`height` only on `TABLE/TH/TD/HR/PRE`
  (`DEPRECATED_SIZE_ATTRIBUTE_ELEMS`) — an `IMG`'s own size attributes pass through untouched. A
  forum/BBS post shipping `<img width="220">` therefore rendered a 1200px-wide photo at 220px, 40%
  of the column, with the rest of the line wasted at any reader width (measured; a `<td width>`
  wrapper does not help since only the TD is cleaned). Fixed in `reader.style.js` with
  `.obr-pages img { width: auto }` — an author rule outranks an HTML presentational hint, while
  `max-width: 100%` still bounds it to the column and `auto` resolves to the NATURAL width, so a
  genuinely small image is never upscaled (verified: 90x60 source with `width="200"` stays 90x60).

## Tables

**A table with a header is ruled** (`obr-grid`, set in `renderContent` when it has both `<th>` and
`<td>` cells of its own): thin lines round every cell and a tint on the header cells. A table with one
kind alone is left bare, since pages still use those to lay things out (some boards set a whole post in
`<th>`), and the class covers the table's own cells only, so a ruled table inside a bare one does not
rule its host. This is the reader's page alone; print, Markdown and EPUB keep their own look.

**Wider than a page.** A ruled table too wide for its column first gives up the room beside its words
(`obr-tight`), or the lines would send tables that fit without them into a scrolling box.
`renderContent` puts every outer table in a `.obr-vtable` box, in the rendered copy only, so print,
Markdown and EPUB never see it. `layout()` marks the box `obr-wide` when the table cannot shrink to
its column, and only then does it scroll. **A box that scrolls is never split across columns**, so
scrolling every table would leave the rows of a long one below the page's edge with nothing to show
they are there; one that fits its column flows from page to page. A table both wider and longer than
a page scrolls both ways inside one page. The page-turn copy starts unscrolled, so
`buildFlipSnapshot` moves its table to where the live one stands; without that the copy's cells sit in
other places than the live ones and the turn loses its animation (`flowMatchesThrough`).

## GOTCHA — no text-wrap-around-image

- **No text-wrap-around-image in the reader — CSS `float` and multi-column don't cooperate.** The reader
  paginates with CSS multi-column, and a float in multicol rises to the TOP of a column and DETACHES from
  its source paragraph: on a "numbered items each with a screenshot" page every image clusters away from
  its story (measured: all text piled into one column, all images into another), and a tall near-full-width
  image additionally hits multicol fragmentation (its figure rect SPANS both columns — measured 1021px
  across a 544px column). Float-wrap works only in single-column flow, which this reader is not — so the
  blank-page fix is the height cap above, NOT wrapping.

