# Changelog

All notable changes to **Open Book Reader** are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> History note: this public repository was started at the open-source release. Tags for
> `v0.2.0` and `v0.3.0` were cut in the original (private) development repo, so those entries
> below are documented for completeness but have no compare links here.

## [Unreleased]

## [1.24.0] - 2027-01-01

- **Fixed: in vertical text, a card could cross onto the next page and cover the text.** Some sites draw a
  card, such as an account card on WeChat, with an element of their own. It now stays inside its page.
  (GitHub issue 22)
- **Text size goes up to 60 px**, from 40, for large monitors. (GitHub issue 22)
- **The word count and reading time are there at the end of nearly every article of 300 words or more.** They
  needed an empty last page, so many articles ended without them. Now they need only room for a line under the
  text. (GitHub issue 22)
- **The toolbar icon says "..." until reading or image mode is on screen,** when that takes a moment. The mark
  used to go away as soon as the page had been asked to open. (GitHub issue 26)
- **At a large text size, an article opens at its title.** It could open one page further, at the first paragraph.
- **Shift+Space goes back a page** in reading mode, as it does on a web page. It went forward, like Space.
- **Fixed: names of sites left in your browsing history, from incognito windows too.** The report page's own
  address named the page you reported, and the address of the window that asks for access named the sites.
  Neither does now.
- **Drawings in a row get a page each.** Large SVG drawings that state their size in pixels, one after another
  in an article, now get the room that photos in a row do.
- **A new site rule with Auto-open ticked no longer asks for access** when you already allowed all sites.
- **Image mode's toolbar gets out of the way.** It slides away as you scroll down, and the pictures take
  its room. Scroll up, move the mouse to the top edge, press Tab, or swipe down by touch to bring it
  back. In full screen it also leaves after a moment of being left alone.
- **Fixed: the toolbar icon and Smart pick's auto-open could open image mode with no pictures in it.**
  Pictures that were blocked or missing, and icons still loading, counted as pictures. Both now check that
  the page's pictures really load. If you open image mode yourself and every picture fails, it now says so
  instead of staying black.
- **Closing reading or image mode clears the auto-open message too.** It used to stay on the page, or
  appear there, for a few seconds after you had closed. To stop auto-opening on a site, use the label under
  the text while you read, the right-click menu, or Options.
- **Smart pick's auto-open catches more pages.** Long articles written in short paragraphs open, and so do
  picture pages whose pictures wait for you to scroll. Sites that change only the `#/…` part of their
  address when you open an article work without a refresh. A page with both text and pictures now opens in
  reading mode; the number on Images follows as more pictures load.
- **Long articles in unusual layouts are recognized.** Novels in one-line paragraphs, text split by line
  breaks, and old pages that keep their text in tables counted as having no text at all. Smart pick now
  opens them by itself, and the toolbar icon opens them in reading mode even when they hold many pictures.
- **A page that auto-open leaves closed now says so.** The first time on a site after the browser
  starts, a small note at the bottom of the page says it doesn't look like an article or a picture page,
  with a button to open it anyway. Every time, a grey mark on the toolbar icon tells you too, with the
  reason when you hover.
- **Fixed: on sites with `#/` in their addresses, every article shared one saved place,** so the second one
  opened where you had stopped in the first. Each now keeps its own. Places saved on those sites before
  start over.
- **Fixed: "Share this article" sent your friend to the front page on sites with `#/` in their addresses.**
  The link now leads to the article.
- **Fixed: a shared link could open in reading mode before the article was there,** and stay on "Loading".
  If you let shared links open straight in reading mode, it now waits for the article, for up to 5 seconds.
- **You can see that Open Book is waiting.** When a shared link's article is not there yet, or a site you
  turned auto-open on for has a page that does not open at once, a small message at the bottom shows a
  progress bar. "Open now" skips the wait, and ✕ leaves the page as it is.
- **The page's console says why auto-open did not open a page:** how many words, how long a paragraph and how
  many pictures it found, how many it needs, and what you were shown.
- **Remove what you don't want from an article.** Press ⊘ Remove (or `X`) in reading mode, then click
  a promo box or an "Also:" line on the page. Take out that kind of box, every paragraph that begins the
  same way, or only that one, for now or for good. All but "this time" also apply to later articles on the
  site. A label under the page says how many pieces were left out, shows them again and undoes a rule;
  Options lists the rules.
- **One article at a time on pages that keep adding more.** Some news sites put the next articles under the
  one you opened, and reading mode ran them all together. It now opens the one on your screen, with its own
  title, author, reading time and saved place.
- **Play a page's videos one after another.** In image mode, "Play N videos" plays each video in the
  grid and brings the next one into view. In the big view, "Auto-next" does the same, and stays on
  once you turn it on. Pictures are skipped, and a clip the page loops plays once in full.
- **Next and previous video buttons in the big view.** They go straight to the next or the previous
  video, past any pictures between them.
- **Show only pictures or only videos.** On a page with both, two buttons in the image-mode toolbar
  narrow the grid to one kind; press the same one again for everything. Select all, downloads and the
  big view follow.
- **Clicking a video that plays in the grid enlarges it,** as clicking a picture does. Pause it with
  its own button or Space.
- **One speed and one volume for every video.** The big view has a speed menu. A speed, volume or
  mute you set on one video now applies to all of them, and is kept for next time.
- **Pictures no longer go missing from the grid.** In image mode, a picture that failed to load once
  was dropped until you switched the layout. It is now tried again, up to three times over about 12
  seconds. Pictures from sites that refuse requests from other pages now load as they do on the page.
- **Image mode downloads less.** When a page offers a picture in several sizes, the grid no longer
  downloads the largest. It shows the size the page uses, or one large enough for its tile. The big view
  takes a size that fills your screen, and a download still gets the largest.
- **The picture count in reading mode keeps up.** The number on the Images button was taken once, when
  reading mode opened. It now follows the pictures the page goes on loading. It also counts avatars if
  you turned off hiding them.
- **A download's result stays on screen.** In image mode, "Done" could vanish at once when the page
  finished loading more pictures at that moment.
- **The slideshow plays a looping clip to its end** instead of leaving after the picture time.
- **The toolbar icon opens image mode on a page of videos.** Videos now count with the pictures.
- **Fixed: changes made in two tabs at the same moment could be lost.** Settings and site rules now keep both,
  and an article you finish in two tabs counts once.
- **Fixed: Tab could reach the page behind reading or image mode,** where Enter pressed a button you could not
  see. It now stays inside.

## [1.23.0] - 2026-12-25

- **Vertical text on Chinese articles with many English words.** The switch was missing when product
  names and commands made up most of the letters. An English word now weighs as much as two Chinese
  characters, whatever its length, and code listings are left out, so these articles can be set
  vertically too. (GitHub issue 22)
- **Text size goes up to 40 px**, from 26, for large monitors. A word too long for its line now breaks
  instead of running off the page, and holding + or − keeps your place. (GitHub issue 22)
- **Quotes drawn only with a bar on the left are kept.** Some pages, many WeChat articles among them,
  mark a quote with nothing but that bar, and the reader used to drop it. It now shows as a quote in
  the reader, in print, in Markdown and in an EPUB. (GitHub issue 11)

## [1.22.1] - 2026-12-25

- **Selected text is kept whole.** Reading or saving a selection could drop parts of it, such as the
  question above an answer, the author's name and picture, or the date. The text and pictures you
  highlighted are now kept. Left out are parts the reader never shows, such as the site's navigation
  menus and embedded players. A selection that starts with a heading takes its title from it, so an
  EPUB is named after the piece and not after the browser tab. (GitHub issue 11)
- **Quotes in an EPUB have a bar beside them**, as they do in the reader. (GitHub issue 11)
- **Tables with a header have thin lines and a tinted header** in the reader, so rows and columns are
  easy to tell apart. (GitHub issue 25)
- **A table wider than the page scrolls sideways** in the reader, so its last columns can be read.
- **The bars stay out of the way.** They now appear when the mouse reaches the top or bottom edge of
  the window, not on every move. (GitHub issue 24)

## [1.22.0] - 2026-12-24

- **Quotation marks turn with vertical text.** In vertical Chinese and Japanese text, a pair of
  curly quotes now shows as the corner brackets a vertical book uses: “ ” as ﹃ ﹄ and ‘ ’ as ﹁ ﹂.
  Apostrophes and unpaired quotes stay as they are, and Copy, find and the Markdown export still
  give the page's own characters.
- **More keys in the reader.** J and L turn to the previous and next page in reading order, I picks
  the content on the page, and V and H switch a Chinese or Japanese article between vertical and
  horizontal text. They stay out of the way while you type in a field, and all the reader's letter
  keys now work on keyboard layouts without Latin letters.
- **Bold, italic and underline written as an inline style are kept.** Some pages mark emphasis with
  a style on the words themselves instead of a bold or italic tag, and the reader used to drop it.
  It now shows in the reader and in print, and bold and italic carry into the Markdown export. A
  style that covers most of the article or a whole heading is the page's own look and is left out.
  Emphasis that comes only from a site's stylesheet, colours and highlights are still left out,
  and links keep the reader's own style.
- **Save an article as an EPUB, pictures included.** ⤓ EPUB in the reader's ⋯ menu saves what the
  reader shows, the whole article or the block you picked, as an e-book for an e-reader or a reading
  app. Headings become its table of contents; lists, tables, quotes, code, links and captions are
  kept, and an article read from right to left makes a book that is too. Pictures are packed in as
  JPEG or PNG at a size e-readers can draw, and a very long one is cut into page-size pieces. It asks
  for access to the sites the pictures are on, the first time it needs them. If a picture can't be
  fetched, the book is saved anyway with its description in its place, and the reader says how many
  are missing. (GitHub issue 11)
- **Pick the content with the keyboard.** The picker opens with the first paragraph in view already
  marked. ← and → move to the previous and next block, ↑ and ↓ widen and narrow, Enter reads it and
  Esc cancels. The mouse works as before. The hint at the top names the keys, and in a narrow window
  it no longer spills over the page.
- **Gallery ZIPs get pictures some sites used to refuse.** A few picture hosts only answer a request
  that comes from the page itself. When one turns the extension away, the page now asks instead.
- **The gallery keeps saying what a download is doing.** When the gallery was still looking for more
  pictures as you started a download, finishing that search wiped "Waiting for permission…" or
  "Zipping…" off the status line. The download's message now stays until it is done.
- **No false "something on this page is covering it" when you pick right after opening.** Starting the
  picker within half a second of opening the reader could bring up that message by mistake.

## [1.21.1] - 2026-12-23

- **Changing the picture size no longer blanks the image gallery.** On some pages, moving the Size
  slider, switching between Wall and Ordered, resizing the window or hiding a picture could turn
  the whole grid black while every picture downloaded a second time. The pictures already loaded
  now stay.

## [1.21.0] - 2026-12-19

- **Vertical text for Chinese and Japanese articles.** A new setting, Vertical text (right to
  left), off by default, sets an article that is mostly Chinese or Japanese top to bottom, with
  lines and pages running right to left as in a printed book. Articles in other languages stay
  horizontal. Turn it on in Settings or in the reader's Aa menu. Needs Chrome 145 or later.
  Pictures stand upright in the text and shrink into the room left on a page instead of leaving
  a gap, down to about a third of the page width; a picture that cannot fit at that size starts
  the next page at full size, with its caption beneath. Tables get pages of their own, and
  code blocks stay horizontal. While it is on, the book and curl page turns become a slide,
  and printing stays horizontal. A new install whose Chrome is in Traditional Chinese is asked
  once, on the welcome page.
- **A Language menu in Settings.** Settings now opens with a Language card. Follow Chrome, the
  default, keeps the extension in Chrome's own language, and Hong Kong and Macau get
  Traditional Chinese; or pick any of the 12 languages the extension ships in. Settings, the
  right-click menu and the toolbar button's tooltip switch at once, and the reader switches the
  next time a page loads. The extension's name and description in Chrome's extensions list stay
  in Chrome's language.

## [1.20.2] - 2026-11-24

- **Reader notices stay off the text.** The saved-pick note and the "Opened automatically" note
  no longer float over the article as two bars. One small label now sits in the reader's
  bottom-left corner, below the text, and stays for the whole read: it says where the text came
  from (Saved pick, Picked block, or Wrong content? when the page looks misread) and whether the
  page opened by itself. Click it for what you can do from there, such as Use full page, Clear
  pick, Report or Stop auto-opening on this site, plus a new Pick again.
- **Stop is still offered when you close an auto-opened page untouched.** Closing the reader on
  a page that opened by itself, before turning a page or picking its content, leaves "Stop
  auto-opening on this site" on the page for a few seconds. Once you have turned a page, closing
  does not offer Stop, so paging through an article on a site you read every day does not end
  with that offer.
- **The blank space beside a picture no longer opens the picture viewer.** In the reader, a
  click in the blank space around a picture (beside a narrow one, or around one shrunk to fit
  the page) now acts like a click on the page, so near the left or right edge it turns the page,
  and the zoom cursor shows only over the picture.

## [1.20.1] - 2026-11-19

- **Each thread keeps its own place.** On sites that put every thread on one address with a
  different query (Hacker News items, phpBB and Discuz forums), each thread now saves its own
  reading position, so opening a new thread no longer jumps to where you left another one. The
  saved position keeps a fingerprint of the query, never the query text itself.
- **Fewer campaign tags in shared links.** A shared article link now also drops `source`, `smid`,
  `cmp`, `ref_src` and `mibextid`, as it already dropped `utm_*` and the like.
- **Large picture ZIPs arrive.** A ZIP over about 48 MB no longer sits on "Waiting for permission…"
  while fetching every picture again; it now downloads, up to 500 MB per ZIP (a larger selection
  stops with a message asking you to select fewer pictures). A single picture over about 36 MB is
  left out and counted as failed.
- **Clear and rename give back site access.** Clearing a site rule or renaming its site now also
  hands back the site access it no longer needs, as unchecking, deleting and Stop auto-opening
  already did; access another auto-open rule still uses is kept. A picture ZIP from that site may
  ask for access again.

## [1.20.0] - 2026-11-14

- **Turn off the spine shadow.** Options → Spine shadow removes the shadow down the middle of a
  two-page spread; the gap between the pages stays as Spine width sets it. A narrow spine now keeps
  the shadow inside the gap instead of over the text.
- **Max book width in Aa.** The reader's Aa menu has the same Max book width setting as Options, so
  you can narrow the text on a wide screen without leaving the page.

## [1.19.0] - 2026-11-13

- **Choose the reading font yourself, per site too.** Aa now lists your fonts, each in its own
  face: Serif, Sans-serif and This site's font (the font the website sets its text in, web fonts
  included) to start with. In Options → Reading font, add any font on your computer, by typing
  its name (with fallbacks after commas) or by starring it in a list of your installed fonts
  (Chrome asks for permission first; without it, typing still works), and remove the ones you
  don't use. **More fonts…** in Aa opens that setting. Tick **Only on** a site under the list to
  give that site a font of its own; Options lists those sites under Per-site data. The default
  stays Serif.

## [1.18.0] - 2026-11-12

- **Ordered steps one row at a time.** In the gallery's Ordered layout, a Next row button sits
  beside auto-scroll, and the down and up arrows step one row forward or back. A row taller than
  the window is shown a window at a time, so a step never skips part of a picture.
- **The gallery shows how far you are.** An N / total count sits in the grid's corner and a thin
  line along the bottom tracks the scroll, in both layouts. On a page that keeps loading pictures,
  the total reads as a running count (M+) until the whole page has been loaded.
- **Starting a video in the gallery no longer stops the others.** By default the videos already
  playing in the grid keep going, muted, so only the one you just started is heard. Options →
  Image gallery → "Starting a video in the grid" can pause them instead, as before, or leave them
  playing with sound. Closing the gallery or opening the big view pauses them all.
- **Image mode finds the lazy pictures read mode finds.** Far fewer pictures that a page loads
  only on scroll go missing from the gallery, and Load all keeps going on pages that load
  pictures only once scrolling pauses, instead of stopping after the first few. Clicking Load all again
  after "All images loaded" goes through the whole page once more.
- **Ordered rows fill the width.** At a few columns, rows now span the window instead of stopping
  short; a small picture is shown at its real size, never stretched past it.
- **The Size slider stops at 8 columns**, so a wide monitor no longer offers a wall of
  postage stamps.
- **Space and the arrow keys scroll after a click.** After clicking a gallery button, checkbox or
  the Size slider, Space no longer clicks it again (no repeat download, no selection flipped
  back), and the arrows and PageDown scroll the grid instead of moving the slider.
- **Leaving the reader keeps your place in a picture article.** Closing read mode after reading an
  article that is mostly pictures now scrolls the page to the picture you were on, as it already
  did for text.

## [1.17.0] - 2026-11-03

- **Save as Markdown is on for everyone.** The ⤓ Markdown button is now in the reader's toolbar
  (or its ⋯ menu) without turning anything on first, and it is no longer marked Beta. Anyone who
  switched it off in Options keeps it off.
- **The full-screen button knows about the browser's own full screen.** When the window is full
  screen through the green button, Ctrl+Cmd+F or F11, the reader's and the gallery's button now
  shows Exit, and it (or F) leaves full screen. A window last seen maximized while the reader or
  gallery was open comes back maximized.
- **Picture posts on some WordPress sites keep their pictures.** A theme that marks the post body
  for its share bar made the reader drop most of a picture post, and picking the content by hand
  could not bring the pictures back. The whole post now comes through.
- **Print / Save as PDF keeps a picture on one sheet.** A tall photo used to be sliced across two
  pages; it now shrinks to fit the page. A long strip, such as a full-page screenshot, still flows
  across pages.

## [1.16.1] - 2026-11-01

- No change to the extension. 1.16.0 was tagged but never reached the Chrome Web Store: its
  release build stopped before packaging because GitHub's default Linux runner moved to an
  Ubuntu version Playwright cannot install Chromium on. CI now runs on Ubuntu 24.04, and this
  version ships everything listed under 1.16.0.

## [1.16.0] - 2026-11-01

- Incognito reading stays private when auto-open is enabled while the reader is open.
- Site-rule and preference changes keep concurrent worker updates and migrate older saved
  rules before saving. Failed saves leave permissions intact and remain available to retry.
- Switching to the reader cancels an unfinished gallery open, including one waiting on settings.
- An extension update retires an active content picker without leaving the page scroll-locked.
- The gallery includes images whose real address is only in `data-lazy-srcset`, and counts them
  when the toolbar icon chooses between reader and gallery.
- A share link being copied by hand on the back cover keeps its focus and selection when the
  window is resized.
- When Chrome fails to read stored data, the next save no longer wipes saved reading positions,
  content picks or reading totals.
- When Chrome refuses the save, Reset to defaults says so and keeps your site rules, their site
  access and your saved picks, instead of reporting "Saved".
- The gallery toolbar is more compact: Load all, Auto-scroll, Report and Settings are icon buttons
  with tooltips, the selection reads "0 / 15 selected", and status messages show under the bar.
  On wide screens it fits on one row. Close stays at the right end, on a phone too.
- The reader's opening title is no longer covered by the toolbar, and its faint text is easier to
  read: the toolbar title, author line, footer hint, reading time and Aa menu labels.
- On a phone the reader's Aa menu no longer shows Columns, which does nothing at one page per view.
- Options: sliders and checkboxes use the extension's purple, Columns per view is a 2 / 3 / 4
  choice like the reader's Aa menu, the per-site rule form and saved rules wrap instead of running
  off the screen, and on a phone the slider values stay beside their sliders.
- The "not available on this page" tab is a centred card, and the permission page's Allow button
  uses the extension's purple.
- The privacy notes lead with what is true: no tracking, no analytics, nothing collected in the
  background. They no longer say nothing is ever sent, since a problem report you send does reach
  the developer.
- The Report button's tooltip no longer says it opens an email: the Report page offers email or a
  web form.
- Starting a second video tile right after the first no longer leaves both paused.
- Collapsed sections, the kind you click to expand, open in the reader, in print and in the
  Markdown export, so their text is no longer skipped. Nested sections stay indented under their
  bold labels, and you can still fold one.
- A full-screen button in the reader and gallery toolbars; F does the same in the reader.
  Switching between text and images stays in full screen, and closing leaves it.
- Resizing the window or going full screen keeps your place in the reader, and full screen and
  back returns to the same pages.
- Closing the reader right after a resize no longer resets its saved position to the first page.

## [1.15.2] - 2026-10-26

- **Turning pages over a video no longer copies it.** The page-turn animation used to copy every
  video, audio clip and embedded document on the page, and each copy loaded its media by
  itself, so one turn on a page with three videos could start dozens of players. The copies
  now show the video's poster or a blank box of the same size. This targets a reported crash
  of the whole page when turning back and forth over a playing video.
- **A playing video pauses when a page turn carries it out of view**, and stays paused when
  you come back until you press play. Closing the reader pauses video and audio. Audio keeps
  playing while you turn pages, and a muted clip or a video in picture-in-picture is left
  alone.

## [1.15.1] - 2026-10-25

- **An auto-open rule set to Reader or Gallery now opens every page it matches.** It used to
  open only pages that looked like an article (Reader) or an image set (Gallery), so on many
  pages it silently did nothing. Now every matching page opens in the mode you picked, list
  pages included. A page with no article or image set to detect yet opens after about five
  seconds, so late content has time to appear. Such a rule never opens a page while a text box
  on it has focus, so it does not take over the keys you are typing; a page that keeps a box
  focused for its first few seconds stays as it is (click the icon to read it). To keep a
  site's list pages closed, limit the rule to a path such as `example.com/t/*`, or use Smart
  pick, which still decides page by page and leaves list pages alone.
- **A page you close after it opened by itself stays closed while it changes its address in
  place**, as a list does when you scroll (`?page=2`) or a topic does when its address follows
  the post you are reading. Clicking into a topic still opens that one.
- **An auto-opened page you close without turning a page no longer saves a reading
  position or that page's reading time** (your overall reading total still counts it), so
  pages that opened by themselves do not push the articles you were halfway through out of
  your saved positions. Time you read before your first page turn is kept once you turn one.
- **Save as PDF names the file after the article.** Chrome names a saved PDF after the tab's
  title, which on most sites carries the site name ("Article - Site"). While the print dialog
  is open, the tab now shows the article's title, and it gets its own title back when the
  dialog closes. Where the article's title itself keeps the site name, as many Chinese pages
  do, and the article opens with its own heading, that heading names the file and heads the
  printed page.

## [1.15.0] - 2026-10-25

- Tagged but never published: the release run's tests failed on a test-setup issue (a
  scripted focus that a cross-origin frame cannot take on Linux). Its changes ship in 1.15.1.

## [1.14.1] - 2026-10-22

- **Image mode on a forum thread shows the posted pictures, not everyone's avatars.** Avatars
  and emoticons that a forum loads only as you scroll used to fill the wall. They now go under
  the "N hidden" count with the other avatars, where Show brings any of them back. An image you
  unhide stays shown after the page loads a different size of it.

## [1.14.0] - 2026-10-22

- **Image mode now shows a page's videos.** A video that plays from a plain file appears as a
  tile among the pictures, in page order. Click its play button to watch it right in the grid
  with the browser's own controls, or open it large; Space plays and pauses. Streaming players
  (YouTube, X, Instagram) and embedded players are left out, since only the page itself can play
  those. "Download as ZIP" leaves videos out and says so; download a video on its own instead.
- **The image count leaves out the images you hid.** The toolbar's choice between reading and
  image mode, and the "Images · N" count in the reader, now skip the images you hid on that
  site, so they match what image mode shows.

## [1.13.2] - 2026-10-11

- **The uninstall survey keeps the last page you read across extension updates.** An update
  used to reset the survey link to the bare page, so the "Report the problem site" box came up
  empty. The page address is kept in this browser only, never sent unless you submit the survey.

## [1.13.1] - 2026-10-09

- **Chinese, Japanese and Korean articles no longer show their title twice.** When a page's own
  title heading opened the article, the reader showed it again right under its own title. The
  same now holds for a block you pick or select, in any language. A section heading that only
  shares a word with the title stays.

## [1.13.0] - 2026-10-07

- **Share the article you just read.** A "Share this article" button sits on the back cover and
  in the ⋯ menu. It opens a menu in place: your system share sheet where Chrome has one, Copy
  link, Email, X, Facebook, LinkedIn, Reddit, WhatsApp and Telegram, plus LINE, Weibo or VK
  depending on your language. The link goes to a small page on the extension's website that
  shows the article's title and real address. A friend without Open Book is offered to add it
  or just open the article. The article's
  address rides after the "#" in the link, which a browser never sends to a server, so the
  website never learns what was shared.
- **Shared links can open straight into reading mode, if you choose.** When a friend's share
  link reaches you and you already have Open Book, the page asks first. You can turn on
  "Always open shared links in reading mode" (Chrome asks for access to all sites), or
  "Always open this site in reading mode" (Chrome asks for that one site only, the same as
  auto-open), or just open the article. Once on, shared links count down for 3 seconds and
  open in the reader.
- **Every article now ends visibly.** The back cover used to appear only when the last spread
  had a blank page, so about half of all articles simply stopped. A free last page now always
  gets one: the full back cover for a longer article, a light "The End" with Share for a short
  one. When there is no free page, a small end mark follows the text instead.
- **Long pictures are cut into page-height strips you read page by page,** instead of
  shrinking to an unreadable sliver (infographics, long screenshots). Each strip repeats a
  little of the one before, so nothing is lost at the cut. You can turn this off in Options.
- **Click a picture to see it bigger.** A picture the reader shows smaller than its file opens
  in a viewer, at the linked original or the largest size the page offers. Cmd/Ctrl-click
  still opens a linked picture in a new tab. On a phone, the first tap on a picture brings the
  hidden toolbar back, and the next one opens the viewer.
- **Save as Markdown (beta).** Turn it on in Options to get a ⤓ Markdown button that saves the
  cleaned article as a .md file, with its title, author and source at the top.
- **A smaller toolbar.** Text size, theme and columns live under Aa; everything else under ⋯.
  It fits on one row at every width (on a phone it was three rows). A ◐ button next to Aa
  switches theme in one tap, the same as the T key.
- **Wikipedia section headings are back.** Headings that sit next to an [edit] link were
  being dropped, on nearly every Wikipedia page in every language, and permalink marks like ¶
  leaked into the text.
- **Pictures that load as you scroll keep their full size** in a picked or selected area,
  instead of being replaced by a blurry placeholder or skipped.
- **Turning on auto-open from the right-click menu no longer forgets the site** when Chrome's
  permission prompt stays open for a while.
- **Printed pages show the extension's website address** (openbook.peach-studio.com) in the
  footer, which leads to the store listing when typed in. The QR code is unchanged.

## [1.12.1] - 2026-10-02

- **The reader now opens where you were on the page, and closing it takes the page to where you
  stopped.** It used to start on page 1, or on your saved place, however far down the page you
  had scrolled. It now opens on the spread showing the first line on your screen, even when that
  line sits in the middle of a paragraph that breaks across two pages. If you turn pages and then
  close, the page scrolls to the paragraph you reached. Your saved place still wins when the page
  hasn't moved since you last closed the reader, and on a return visit while the page is still at
  the top of the article. Once you have closed the reader, scrolling back up, even all the way to
  the top, opens there.
- **Right after such an open, the text you had already scrolled past dims for a moment.** A
  two-page spread holds more text than a browser window, so the line you were on can land
  anywhere on it. The text before it dims for about a second and fades back, and a page turn ends
  it at once. Pictures in that stretch dim with it. With reduced motion turned on, the dim holds
  and then goes without a fade.
- **Image mode keeps your place the same way.** The grid opens at the picture that was on your
  screen, with the pictures you had scrolled past briefly dimmed. Closing after you moved through
  the grid scrolls the page to the picture you were on; closing without moving puts the page back
  as it was, and reopening returns to the same spot in the grid.
- **A page turn past the last or first page now answers.** On a last spread with no blank page,
  nothing showed that you had reached the end, so the next key looked broken. The book now nudges
  and the footer reads "End of article" (or "Start of article").
- **No more duplicate pictures in image mode on sites that load each picture at the size the
  screen needs** (WordPress does this by default). The same photo could appear twice in the grid,
  and hiding it did not stick. Each photo now gets one tile, at the larger size, and Hide and
  Unhide work on it.
- **Share with a friend.** A Share button now sits beside Rate and Feedback at the end of an
  article and in the one-time rating prompt, and a "Share with a friend" link sits at the bottom
  of the welcome and options pages. It copies a ready-to-paste invite with a link to the
  extension's page. The link says only which button made it: the extension sends nothing and asks
  for no new permission.

## [1.12.0] - 2026-10-02

- Tagged but never published: the release stopped when tests failed on the build server.
  Its changes ship in 1.12.1.

## [1.11.0] - 2026-09-24

- **Articles that a site splits into two sections now read whole.** Some news sites, Ars
  Technica among them, set one story as two separate blocks with an author box or share buttons
  between them. The reader kept only one of the two, so about half of each article went
  missing, and sometimes it was the opening, so the story started in the middle. Both halves
  now appear, in page order. The rule stays narrow on purpose: it joins blocks only inside the
  same story, so a forum thread, a list of teasers or the next article on an endless-scroll
  page is never folded into the one you are reading, and anything the page keeps hidden stays
  out.
- **The goodbye survey can now say which site didn't work.** If you remove the extension and
  answer that it didn't work on a site or grabbed the wrong text, the survey offers a "Site / URL
  that had the issue" box, filled in with the last page you opened the reader on. It is sent
  only if you submit the survey with "Report the problem site" left checked, and you can edit
  or clear it first. It never comes from an incognito window, and only the page's address and
  path are kept (any `?query` is dropped). The privacy policy describes it in full.

## [1.10.0] - 2026-09-21

- **In a comic, photo essay or scanned book, each picture now gets a whole page to itself.**
  Where an article runs pictures back to back with no text between them, every picture was
  held to about three quarters of the page and the rest of that page was left blank — so a
  scanned book read smaller than it needed to, page after page. Each picture in such a run now
  gets its own page, as large as that page allows, with its caption below it. A picture that
  is smaller than the page still gets the page, centred at its own size — never blown up and
  never blurred. A single illustration inside an article is unchanged: it stays on the page
  with the paragraph that explains it, and a decorative icon or badge sitting next to it does
  not change that. One deliberate limit: artwork saved to scale with the page rather than at a
  fixed size — most often a diagram exported as SVG — is left where it is, because nothing in
  such a file says how big it was meant to be.
- **No more empty gap between pictures that sit directly on top of each other.** The spacing
  that belongs between paragraphs was being drawn between two pictures with no words in
  between; the spacing around pictures next to actual text is unchanged.
- **The reader now uses the whole width of a phone screen.** The margins around the book were
  sized for a desktop window: generous there, but a quarter of a 412px phone, so the text sat
  in a narrow strip with wide empty bands on either side. On a phone they are much smaller and
  roughly a quarter more of each line is text. This is also why setting a maximum book width
  never seemed to do anything useful on a phone — the fixed margins were subtracted after the
  cap. Desktop spacing is unchanged.
- **The toolbar no longer shows the article through its buttons on a narrow screen.** When the
  window is too narrow to fit the buttons beside the title they drop onto their own row, and
  the toolbar's soft fade — sized for a single row — left that whole row see-through, with the
  page text running behind the labels. The bar is now solid behind every button, however many
  rows it grows to, keeping the soft edge below them.
- **The footer reads as two things instead of one run-on line on a phone**: the keyboard/touch
  hint sits on the left, the page count on the right.
- **"Page turn" is now "Page-turn animation", and its "Off" choice is "None".** The old wording
  read as a way to switch paging off altogether and scroll the article instead, which it never
  was — it only chooses how the page moves.

## [1.9.0] - 2026-09-20

- **Four more languages: Korean, Turkish, Polish and Traditional Chinese.** The reader, the
  gallery, the options page and every message the extension shows now read in all four,
  bringing it to twelve languages. Chrome picks one from your browser's own setting, so there
  is nothing to switch on — if your Chrome is in Korean, the reader is too. Traditional Chinese
  is the one that changes most: it fell all the way back to English before, and it is written
  in Taiwan vocabulary rather than converted character-by-character from Simplified.

## [1.8.3] - 2026-09-19

- **Reading on a phone or tablet: the middle of the screen now does something.** Tapping near
  the left or right edge has always turned the page, but the wide band between them did nothing
  at all — and on a phone, where the reader shows a single page filling the screen, that dead
  band sat over the whole article. Tapping where you were reading appeared to do nothing, with
  no scrollbar to fall back on, so the reader looked stuck on its first page. The middle now
  brings the toolbar in and out, which is also the first way to reach the toolbar by touch at
  all; the footer tells you so instead of listing keyboard shortcuts you don't have. Page turns
  respond immediately now, too, rather than waiting to see whether you meant to double-tap.

- **The toolbar no longer stays stuck over the text.** After tapping one of its buttons the
  toolbar could stay on screen for the rest of the page, covering what you were reading, with
  no way to dismiss it. It now fades out on its own as it always did with a mouse, and it waits
  a little longer before doing so when you are using touch — there is no hovering to bring it
  back, so it should not vanish the moment you look away.

## [1.8.2] - 2026-09-06

- **Downloading a gallery ZIP no longer hands the archive back through the page.** The link
  that saves the file is never placed in the web page itself, so the page's own scripts can't
  reach into a download it didn't make. When building a ZIP the extension also refuses to fetch
  images from a bare IP address or a local network name, which a hostile page could otherwise
  have used it to reach — before the request goes out, and again if a redirect leads there.
  Pages you are actually reading on such an address are unaffected: a page's own host is always
  allowed, since the page can already load those images itself. Saving images one at a time is
  unchanged, because that path downloads exactly what your browser would have anyway.

- **Taking your time over the download permission no longer loses the download.** If you left
  the permission window sitting for a while before clicking Allow, the extension had already
  given up behind the scenes and told you the download failed — even though the permission was
  granted and nothing had gone wrong. Both Download as ZIP and Save selected now keep asking
  until you answer, and the files arrive afterwards. While you decide, the gallery says it is
  waiting instead of claiming a failure.

- **The gallery's status line no longer blanks itself mid-download.** A message left over from
  loading more images could clear the bar a couple of seconds in, hiding the progress of a
  download that was still running.

- **The first-run welcome page no longer loses its background on older Chrome.** The page tinted
  its header glow with a colour function added in Chrome 111, while the extension supports 102 —
  and because that call sat inside a `background` shorthand, browsers that did not understand it
  discarded the whole declaration, dropping the paper colour along with the glow. The tint is now
  precomputed per theme, so the page looks the same on every supported version.

- **Chinese and Japanese now use the punctuation those languages actually take.** Around ninety
  strings — the Simplified Chinese store summary among them — were written with half-width
  `,` `:` `;` `?` where Chinese and Japanese use the full-width forms. To a native reader that is
  the tell of a machine translation, whatever the words say. Code, CSS selectors and URLs sitting
  inside those strings are unchanged.

## [1.8.1] - 2026-08-30

### Fixed
- **"Pick the block" now shows what you pointed at on photo essays.** On a page whose story
  lives in its image captions — a photo gallery, a picture-led feature — picking the block by
  hand could come back as caption text with every image gone, which is precisely the failure
  the picker exists to rescue you from. When the block you chose is full of images and the
  extraction finds none of them, the reader now shows that block as it stands, pictures and
  captions together.

## [1.8.0] - 2026-08-23

### Added
- **When the reader doesn't appear, the extension now says why.** Pressing the shortcut and
  getting nothing back used to be silent in every case, with no way to tell a page the browser
  blocks from one where something went wrong. Three cases now answer for themselves: a page no
  extension is allowed to read explains that in a small panel from the toolbar icon; a page where
  a site's own overlay is painted on top of the reader says so in a banner; and a page that
  deletes the reader while it is open says that instead of just going blank.
- **A Report link on the surfaces where the reader's own ⚠ button can't be reached.** If the
  reader never opened, or opened underneath a site's chat widget, its toolbar is exactly what you
  cannot click — so reporting now also lives in the banner, in the "not available here" panel,
  and beside the "Wrong content?" prompt. Each report carries what actually went wrong, so it is
  useful even without a description.

### Changed
- **A page that isn't an article now shows an empty state, not an error.** Landing on a recipe
  index or a photo page is an ordinary thing to do, but the reader used to answer it with a
  paragraph of instructions where the article should have been, which read as a malfunction. It
  now says "No article on this page" and offers the two ways forward — choose the block yourself,
  or select the text you want and open the reader again.

### Fixed
- **Reloading or updating the extension no longer leaves a dead reader on the page.** An
  already-open reader kept looking normal while every button in it silently did nothing, and the
  page's console filled with errors. It now retires itself as soon as it notices, and offers a
  one-click reload to get the reader back.
- **Problem reports no longer include a local file path or a whole page's contents.** The line
  meant to carry just the site address carried the full path on a local file, and the entire page
  payload on a `data:` page. Those pages now report only what kind of page they were.

## [1.7.2] - 2026-07-29

### Changed
- **The Chrome Web Store listing now says what the extension actually does, in every language.**
  The title carried one keyword ("Reader View") and the summary never mentioned the image
  gallery's real audience, even though the Ordered layout was built for webtoons, manga, and
  step-by-step guides. Titles and summaries across all eight languages now name the two-page
  book reading, the gallery, and the webtoon/manga reading it supports. Nothing about the
  extension's behaviour changes — this is store copy only.
- **The extension is now labelled simply "Open Book" inside the browser.** The store title has
  to carry search keywords and got longer; a `short_name` keeps the toolbar tooltip and the
  `chrome://extensions` entry short and readable instead of showing the full keyword string.

## [1.7.1] - 2026-07-24

### Fixed
- **Blank pages after a tall image are largely gone.** A portrait screenshot or scan that couldn't
  fit the space left in its column used to jump to the next page and leave the rest of the previous
  one empty — "two paragraphs on the left, just a picture on the right". Tall figures are now fitted
  into the space they would have stranded, so the reading flow stays continuous. When the leftover
  space is too small to leave a readable image, the image is left at a comfortable size rather than
  shrunk to a stamp.
- **The back cover no longer opens a blank spread of its own.** On articles whose text happened to
  fill the last two-page spread exactly, the closing page pushed itself onto a fresh spread and left
  the facing page empty. It now appears only when it can fill a page that was already blank.
- **Images pinned small by the page's own markup now use the full column.** Forum and BBS posts that
  ship a high-resolution photo tagged as a small thumbnail rendered at a fraction of the column width
  with the rest of the line wasted; they now scale to the reading column. Genuinely small images are
  still never blown up.
- **The keyboard shortcut and toolbar icon no longer feel dead when pressed twice.** Pressing again
  because nothing had appeared yet cancelled the open that was already in progress, so the reader
  only appeared once you stopped pressing. The first press now wins and extra presses are ignored
  until it finishes.
- **Reading in an Incognito window no longer leaves anything behind.** Reading positions, reading
  time, and the counters behind the occasional "Enjoying it?" note are no longer recorded from a
  private window, where they would have outlived the session. Settings you deliberately change
  (theme, font, saved picks) still save as usual.
- **No more red "Errors" badge on the extensions card** after clicking the toolbar icon on a page
  the extension can't open, such as `chrome://` pages or the Web Store.

### Changed
- **Very tall images are now capped a little shorter** so they can share a page with text instead of
  taking one to themselves — measured to produce fewer blank pages overall.
- **A slow open now shows a brief "working" badge** on the toolbar icon, so a page that takes a
  moment to open no longer looks like nothing happened.

## [1.7.0] - 2026-07-20

### Added
- **See and manage which sites the extension can access.** Settings now has a **Site access**
  section listing every site you've granted — for auto-open or for image downloads — each with a
  one-tap **Revoke** (and **Grant** to restore one). It says plainly what each grant is for, and
  flags any that are redundant or no longer used, so nothing lingers without your knowing.
- **Articles now end like a book — with a back cover.** Finish a long read and a quiet closing
  page appears: "The End", the article's length and your reading time, and — from your third
  finished article — your running totals (articles finished, hours read) with an inline "hide"
  link. Both the totals line and the whole page have Settings toggles. Reading time only counts
  while you're actually there, everything stays on your device, and nothing is ever sent.
- **A small, rare "Enjoying it?" note.** The back cover carries a quiet rate/feedback line, and
  regular readers may once see the same question as a small chip after closing the reader. It
  asks at most twice ever, months apart — and rating, sending feedback, or dismissing it
  silences every ask, on every synced device.

### Changed
- **Downloading images now asks only for the sites those images come from** — no longer for access
  to every site you visit. The prompt lists exactly which sites it needs. If you download from many
  sites and would rather not be asked each time, an **Allow all sites instead** option sits right
  there and explains the trade-off — broad access stays a deliberate choice, never the default.
- **Turning auto-open off now hands the site's permission back.** Whether you uncheck it in
  Settings, delete the rule, choose **Stop auto-opening**, or **Reset to defaults**, the extension
  no longer keeps access to a site it has stopped using — and a shared grant is kept only while
  another rule on the same site still needs it.

### Fixed
- **Auto-open now shows when it's paused.** If you revoke a site's access from Chrome's own
  extensions page, that site's rule stays listed but is clearly marked paused, with a one-click way
  to re-grant — instead of the checkbox looking on while auto-open quietly does nothing.

## [1.6.0] - 2026-07-19

### Added
- **Auto-open — reading mode with zero clicks, per site.** Turn it on for a site (right-click →
  **Auto-open on this site**) and its content pages open in the reader or gallery by themselves,
  while list, search, and index pages stay untouched — and **Esc** always closes. It's strictly
  opt-in and asks once for permission to run on that site. An **Auto-open on pages like this…**
  option scopes it to just one section (a single forum, a manga series) instead of the whole site.
- **A QR / branding footer on printed pages.** When you 🖨 Print / Save as PDF, the saved copy can
  carry a small "Open Book Reader" footer with a QR code back to the extension — so a shared PDF
  can lead readers to it. Fully local (nothing is sent); turn it off under Settings.

### Changed
- **Redesigned settings page.** Groups are now collapsible sections instead of one long scroll, and
  everything specific to a site — per-site rules, saved content picks, and hidden-image filters —
  lives together under one **Per-site data** section (with a count of how many sites you've
  customized). It remembers which sections you left open.
- **Clearer right-click menu.** Immediate actions are now prefixed **Open now:**, a site's default
  view lives in a **Configure Default** submenu that also shows the current selection, and the
  smart auto-pick is now labelled **Smart pick** (it was "Auto", which clashed with Auto-open).
- **Editable per-site rules.** Each rule now describes in plain language what it does, its URL
  pattern is editable in place with live validation, and a **Focus on a site** filter scopes the
  lists to one site.
- All of the new menu, settings, and print options are translated in every supported language.

### Fixed
- Your reading position is now saved when you switch tabs or navigate away — not only when you
  close the reader — so you resume in the right spot more reliably.

### Security
- Hardened the reader's content sanitization (strips `<iframe>` / `<form>` and other injection
  vectors from extracted page content) and the gallery's image-download fetch (guards against
  server-side request forgery).

## [1.5.0] - 2026-07-16

### Added
- **Ordered gallery layout — read images in sequence.** The masonry Wall scrambles reading
  order by design, so the gallery now has a **Wall / Ordered** toggle: Ordered lays images out
  row by row in page order, and the Size slider goes all the way down to a single centered
  page — a hands-free webtoon/manga reader when combined with Auto-scroll. Each site remembers
  the layout and size you left it in.
- **Fit-width lightbox reading.** A ⟷ toggle (or the `F` key) in the full-screen view fits a
  tall page to the width and lets you scroll down it — for reading one comic/scan page at a
  time — instead of shrinking the whole page to fit.
- **Image filter — hide avatars and repeated noise.** Forums flood the gallery with profile
  pics; a new automatic filter drops avatars/emoji/badges (detected by their markup, never by
  size, so album art and product shots stay — and it's recoverable: filtered images ride the
  "N hidden · Show" toggle, where Unhide whitelists one for good). A ⊘ **Hide** button on every
  tile adds precise per-site rules: this image, its folder, the whole site, or **images in this
  spot** (by page structure, for noise a URL can't distinguish) — hovering an option previews
  exactly which images would disappear. Hidden rules are editable on the options page.

### Changed
- The options-page guide, README, and site now describe the new gallery features.

## [1.4.0] - 2026-07-06

### Added
- **Now available in Simplified Chinese (简体中文)** — 8 languages in total. The reader, gallery,
  right-click menu, and the Chrome Web Store title and summary all follow your browser's language
  automatically (English stays the default).

### Changed
- **More of the extension now follows your browser's language, not just the reader.** The settings
  page (including the full "How to use & shortcuts" guide), the "Report a problem" page, and the
  optional-permission prompt are now translated in every supported language — previously they stayed
  English.

## [1.3.1] - 2026-07-04

### Added
- **Now available in 6 more languages** — Spanish, Portuguese (Brazil), German, Japanese, French,
  and Russian. The reader and gallery, the right-click menu, and the Chrome Web Store title and
  summary all follow your browser's language automatically (English stays the default).

### Changed
- Renamed to **"Open Book — Reader View"** — the same extension, with a clearer name that says what
  it does and is easier to find in Chrome Web Store search.

## [1.2.1] - 2026-07-01

### Changed
- Gallery: the **Size slider now picks a column count**, not a pixel width — every notch changes
  the layout, and "biggest" is a 2-up grid on any screen (never a single full-width image; that is
  what the lightbox is for).

### Fixed
- Gallery: closing the lightbox now **returns the grid to the image you were viewing** instead of
  jumping back to the top.
- Reader: **toolbar buttons no longer wrap their labels** letter-by-letter on some pages. On a
  narrow / split / zoomed window the controls now flow onto their own row so **Settings and Close
  stay reachable** instead of sliding off the edge.
- Reader: a **slow-loading image no longer disrupts a page-turn.** The turn is now a coherent
  snapshot of the page you are on and the one you are turning to, and a late re-pagination waits for
  the turn to finish rather than aborting it mid-swing or landing on the wrong page.

## [1.2.0] - 2026-06-30

### Added
- Reader: **content override** for when extraction grabs the wrong block — three escalating,
  zero-new-permission ways to fix it. Read your **text selection**; **⌖ Pick** the exact block on
  the page (uBlock-style hover-highlight, click to read it); or **save a per-site** choice that
  auto-applies when you return. A "Wrong content?" hint now appears **only when the parse looks
  suspect** (it failed, or kept less than half of a content-rich page) rather than on every page;
  the ⌖ Pick button is always available. Options lists, edits, and removes saved picks.

### Changed
- Reader: **page text is fully selectable everywhere.** The click-to-flip page edges no longer sit
  over the text and block selection — edge-clicks still turn the page, but a drag or double-click
  selection near the edge no longer flips it.

### Fixed
- Reader: opening no longer leaves an **unclosable overlay** if it is interrupted mid-init
  (e.g. the gallery takes over during load).
- Reader: guard `open()` against **concurrent re-initialization** (rapid double-trigger / mode switch).
- Options: clicking ⚙ now **reuses the existing options tab** instead of opening a new one each time.
- Gallery: hands-free auto-scroll now **stops on infinite-scroll pages** that keep growing without
  surfacing new images (and self-heals when images later arrive).
- Gallery: the column-width slider no longer **spams `storage.sync`** on every drag (debounced).

### Security
- Reader: harden the **HTML sanitizer** — close gaps found in the content-override review and
  **normalize control/whitespace characters** in URL schemes, so an obfuscated `javascript:` URL
  (control or tab characters hidden inside the scheme) can no longer slip the filter.

## [1.1.0] - 2026-06-29

### Added
- Reader: realistic **page-turn animations** for the two-page text reader — a soft paper
  **curl** (default) and a rigid **book** 3D flip, alongside plain **slide** and instant
  **off**, selectable under Options - Reader - Page turn. Respects your OS "reduce motion"
  setting and adds no new permission.

### Changed
- Reader: the toolbar's Print button now shows a "Print" label, matching Report / Settings / Close.

## [1.0.0] - 2026-06-27

First stable release — Open Book Reader graduates from the 0.x series.

### Added
- Reader: print / save the cleaned article as a **PDF** — the 🖨 toolbar button (or the `P` key)
  reuses the already-parsed article, flows it vertically onto white paper, and hands it to the
  browser's print dialog (where "Save as PDF" lives). Fully local, no new permission.
- Reader: **auto theme** that follows your OS light/dark mode.
- Gallery: hands-free **auto-scroll** with adjustable speed.
- Gallery: **thumbnail filmstrip** + autoplay **slideshow** in the lightbox.
- Options: toggle for the print source-URL footer; settings reorganized into grouped cards.

### Fixed
- Gallery: auto-scroll speed now persists when edited via the typed field or the spinner.

## [0.3.1] - 2026-06-26

### Fixed
- Gallery: keep the toolbar labels on one line in a narrow window.

## [0.3.0] - 2026-06-23

### Added
- Reader: **resume your reading position** when you reopen an article, with a slim progress bar
  and an estimated reading time.

### Fixed
- Reader: reading progress is preserved across font-size and column-count changes — position is
  stored as a fraction of the article, not a page index, so re-pagination no longer loses your place.

## [0.2.0] - 2026-06-22

First public release on the Chrome Web Store.

### Added
- Two-page open-book **text reader**: Mozilla Readability extraction → Shadow-DOM render →
  CSS-column pagination, keyboard page-flipping, paper / light / dark themes, adjustable
  font / width / line-height, synced via `chrome.storage.sync`.
- **Image-gallery** mode: JS masonry wall + lightbox, progressive / lazy image loading,
  "Load all", and explicit image downloads (single image + ZIP of the set).
- **Smart auto-mode**: the toolbar icon picks reader vs gallery based on article prose vs
  image density (a substantial article always wins).
- **Per-site rules**: right-click menu to always open a site as Reader or Gallery
  (path + wildcard globs, most-specific wins).
- In-extension quick guide and an options page.
- **Report a problem**: opens a prefilled email in your own mail client — the extension
  transmits nothing itself, so the privacy posture holds.
- Privacy-clean optional permissions (`downloads` + `<all_urls>`) requested only at first
  image download, never at install.

_Earlier 0.1.x builds were internal and never released._

[Unreleased]: https://github.com/kouxing2000/open-book-reader/compare/v1.24.0...HEAD
[1.24.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.24.0
[1.23.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.23.0
[1.22.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.22.1
[1.22.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.22.0
[1.21.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.21.1
[1.21.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.21.0
[1.20.2]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.20.2
[1.20.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.20.1
[1.20.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.20.0
[1.19.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.19.0
[1.18.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.18.0
[1.17.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.17.0
[1.16.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.16.1
[1.16.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.16.0
[1.15.2]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.15.2
[1.15.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.15.1
[1.15.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.15.0
[1.14.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.14.1
[1.14.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.14.0
[1.13.2]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.13.2
[1.13.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.13.1
[1.13.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.13.0
[1.12.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.12.1
[1.12.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.12.0
[1.11.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.11.0
[1.10.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.10.0
[1.9.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.9.0
[1.8.3]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.8.3
[1.8.2]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.8.2
[1.8.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.8.1
[1.8.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.8.0
[1.7.2]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.7.2
[1.7.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.7.1
[1.7.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.7.0
[1.6.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.6.0
[1.5.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.5.0
[1.4.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.4.0
[1.3.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.3.1
[1.2.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.2.1
[1.2.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.2.0
[1.1.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.1.0
[1.0.0]: https://github.com/kouxing2000/open-book-reader/releases/tag/v1.0.0
[0.3.1]: https://github.com/kouxing2000/open-book-reader/releases/tag/v0.3.1
