/* Open Book Reader — content engine
 * Injected on demand. Builds a Shadow-DOM two-page reader over the current page.
 * Exposes globalThis.OBR.open / close / toggle.
 */
(function () {
  const OBR = (globalThis.OBR = globalThis.OBR || {});
  if (OBR._engineLoaded) return;     // guard against double injection
  OBR._engineLoaded = true;

  const THEMES = ['paper', 'light', 'dark'];
  const THEME_LABELS = { paper: 'optThemePaper', light: 'optThemeLight', dark: 'optThemeDark' };
  const COLUMN_OPTS = [2, 3, 4];
  // The toolbar actions that sit inline while there is room, in priority order: the first
  // keeps its inline slot longest. Anything else lives in the ⋯ menu or the Aa popover. An action
  // with a `setting` exists only while that setting is on (an Options checkbox can remove it).
  const FLEX_ACTS = [
    { act: 'pick', label: 'readerBtnPickLabel', title: 'readerBtnPickTitle' },
    { act: 'remove', label: 'readerBtnRemoveLabel', title: 'readerBtnRemoveTitle' },
    { act: 'print', label: 'readerBtnPrintLabel', title: 'readerBtnPrintTitle' },
    { act: 'markdown', label: 'readerBtnMarkdownLabel', title: 'readerBtnMarkdownTitle', setting: 'markdownExport' },
  ];
  const FONT_STACKS = OBR.FONT_STACKS;
  const FONT_MIN = 14, FONT_MAX = 60; // px, the range of the Options slider (options.html #fontSize)
  // Max book width's range and step, as on the Options slider (options.html #maxBookWidth).
  const WIDTH_MIN = 800, WIDTH_MAX = 2560, WIDTH_STEP = 20;
  const RANGE_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];

  // Mode-switch glyphs (open book + framed picture) — shared with gallery.js, defined once
  // on the OBR namespace in settings.js (loads first).
  const ICON_BOOK = OBR.ICONS.book;
  const ICON_IMAGES = OBR.ICONS.images;

  // The topbar's one-tap theme cycle (a half-filled circle); reader-only.
  const ICON_THEME =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>';

  let settings = Object.assign({}, OBR.DEFAULTS);
  let host, root, overlay, pagesEl, viewportEl, indicatorEl, titleEl, paperEl, metaEl, progressFillEl, statusEl, statusPill, statusLabelEl, statusMenuEl, hintEl;
  let zoomEl, zoomImg; // the picture viewer (openZoom), a sibling of the overlay
  let fsBtn; // the topbar's full-screen toggle (OBR.syncFullscreenBtn keeps it current)
  const syncFsBtn = () => OBR.syncFullscreenBtn(fsBtn, 'readerBtnFullscreenTitle', 'readerBtnExitFullscreenTitle');
  // Element-picker mode (the ⌖ Pick override): a separate Shadow host so its highlight
  // box / instruction bar can't disturb the reader's styles, plus the live hover target.
  let pickerActive = false, pickHost = null, pickRoot = null, pickBox = null, pickLabel = null, pickHoverNode = null;
  let active = false, built = false;
  let restoreFocus = null;
  let chromeTimer = null, overControls = false;
  let openPop = null; // the open popover: 'type' (Aa) | 'more' (⋯) | 'status' (the status pill) | null
  let autoOpened = false; // this open came from auto-open; cleared by its Stop (handlePickHint)
  let statusFlashTimer = null;
  const STATUS_FLASH_MS = 6000;
  // Width fraction of the left/right page-turn bands. The remainder is the middle band, which
  // on touch toggles the chrome (see the click handler in build()).
  const EDGE_FRAC = 0.28;
  // Which input the user last actually used. Latched from pointerdown's pointerType in build(),
  // so a hybrid device works in both modes. `pen` is deliberately not touch — a stylus hovers,
  // so it wants the mouse behaviour.
  // Starts FALSE, never seeded from `(pointer: coarse)`: this gates real behaviour (the mousemove
  // reveal, both hover listeners, the middle-band toggle, the hide delay), and a coarse-PRIMARY
  // device driven by a Bluetooth mouse — an Android tablet, ChromeOS in tablet mode — would then
  // lose hover-reveal entirely and silently swallow the first click spent trying to recover.
  // The latch costs nothing here: pointerdown fires at touch-start, before the compatibility
  // mouse events, so even a session's very first tap is already in touch mode by click time.
  let touchMode = false;
  // Hint WORDING only, which is the one thing that must be right before any interaction — a
  // phone should not open showing keyboard shortcuts. Never gates behaviour.
  const coarsePrimary = (() => {
    try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; }
  })();
  let currentSpread = 0, totalSpreads = 1, totalColumns = 1;
  let pageCountText = ''; // the indicator's "3–4 / 12 pages", which bumpEdge prefixes
  let colW = 0, colGap = 0, pagesPerSpread = 2;
  // Vertical text: the article is set top to bottom with pages running right to left. Decided
  // per layout (verticalOn): the setting, a mostly Chinese or Japanese article (cjkArticle, set
  // per render) and a browser with column-wrap. Every geometry helper below reads it.
  // articleLang: the article's language as Readability read it off the page, put on the content
  // only while it is set vertically.
  let vertical = false, cjkArticle = false, articleLang = '';
  let fullBookW = 0; // the book's width at Full in this window (layout())
  let savedScrollX = 0, savedScrollY = 0, unlockScroll = null;
  // Whether the user turned a page this session — the one case close() moves the page to the
  // reader's position instead of back to savedScrollY (see readingAnchors).
  let navigated = false;
  let anchorWhy = ''; // what pageSpot saw on the last open (debug line + OBR._diagReader)
  let mediaTimer = null;
  // While a 'book' or 'curl' page turn is animating: { layer, anims: [Animation...] }. The
  // real strip is already at its destination (see bookFlip/curlFlip), so this is purely the
  // transient overlay; endActiveFlip() tears it down at any moment (finish, relayout, close).
  let activeFlip = null;
  // Per-article resume: a new reading owns each source, even within one open.
  // restoreAnchor holds where to open
  // until the first relayout positions us there (it keeps re-anchoring through the
  // late-image settle window, then a user nav clears it). Either the saved progress
  // FRACTION, or { first } — the page's top paragraph from pageSpot (see anchorSpread).
  let reading = null, restoreAnchor = null, saveTimer = null;
  // This page's last close or switch away from the whole article, as { key, f, p }: its fraction and the
  // page's spot, as close stored them. The next open here reads it before storage. On a page that stacks
  // stories, also the one that was read and where its end stood on screen (storyOnScreen).
  let lastClose = null;
  // The article Readability last parsed (held so Print can reuse it without re-parsing).
  let lastArticle = null;
  // What this page's article leaves out (see "pieces left out"), and whether the pieces are shown.
  let cuts = [], showCut = false;
  let printing = false; // re-entrancy guard for printReader (the native print dialog is modal)
  // Generation token for the async open(): a newer open() or a close() bumps it, so an
  // earlier in-flight open() aborts after its next await instead of double-initializing.
  let openGen = 0;
  // Where the current content came from, driving the ⌖ Pick hint banner:
  // 'whole' (whole page) | 'selection' (read a text selection) | 'pick-manual'
  // (just picked a block — offer to save) | 'pick-saved' (a saved per-site pick
  // auto-applied — offer full-page / clear). pickNode is the live element a pick
  // is reading from (so "Save for this site" can derive its selector).
  let contentSource = 'whole', pickNode = null;
  // Whether a WHOLE-page extraction looks wrong (failed, or kept far less text than the live
  // page's prose) — the only case the "Wrong content?" banner auto-pops for. Confident parses
  // stay quiet; the ⌖ Pick toolbar button remains the always-available affordance.
  let extractionSuspect = false;

  /* ----- back-cover colophon + reading-time state (see the colophon section) -----
   * readMs accumulates ACTIVE reading time this session: the clock pauses while the tab
   * is hidden and each silent gap is capped (READ_GAP_CAP) so a walked-away tab doesn't
   * inflate the count. priorMs/priorFin come from the article's saved position entry;
   * engageState/lifetimeStats load once per open (ask policy + lifetime line). Everything
   * stays in extension storage — no telemetry. contentColumns is the column count of the
   * article WITHOUT the colophon page (finish detection needs the last CONTENT spread). */
  let readMs = 0, lastTick = 0;
  let priorMs = 0, priorFin = false;
  let heldMs = 0; // per-article time an untouched auto-open has flushed but not written yet
  let engageState = null, lifetimeStats = null;
  let colophonEl = null, endMarkEl = null, articleWords = 0, articleTitle = '', contentColumns = 1;
  let colophonLight = false;  // the back cover of a short or one-spread piece: The End + Share, and the count from 300 words
  let hasArticle = false;     // false while the reader shows its "no article here" empty state
  let finishedThisOpen = false, colSeenThisOpen = false;
  // This session was sentinel-opened and the user has not chosen its content: it tempers the
  // ask moment, and until a page is turned it writes no position or per-article time. Picking
  // the content (picker, "use full page") clears it, so that session can ask like a manual one.
  let openedByAuto = false;
  let flipSnapping = false;   // inside beginFlip's synchronous snap (see syncColophonView)
  const READ_GAP_CAP = 240000;        // ms of credit for one silent gap (no input events)
  const COLOPHON_MIN_WORDS = 300;     // short pieces get no colophon — the moment must be earned
  const COLOPHON_ASK_SEEN_MAX = 10;   // unacted ask impressions before the ask retires itself
  const LIFETIME_MIN_ARTICLES = 3;    // lifetime line appears from the 3rd finished article

  // The current usable text selection, or null. "Usable" = a non-collapsed
  // selection with enough text to be a deliberate choice (guards against a stray
  // click-drag selecting a word or two). Read straight off the live page.
  function currentSelection() {
    try {
      const s = globalThis.getSelection && getSelection();
      if (s && s.rangeCount && !s.isCollapsed && s.toString().trim().length >= 40) return s;
    } catch (e) { /* getSelection unavailable */ }
    return null;
  }

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The spotlight's dim level (see spotlight()). Registered so it animates instead of jumping at
  // the midpoint. The registration is document-wide, and inert outside the reader's highlight.
  try { CSS.registerProperty({ name: '--obr-dim', syntax: '<percentage>', inherits: true, initialValue: '100%' }); } catch (e) { /* already registered */ }

  // Live OS color-scheme query, for the 'auto' theme. resolveTheme() maps the stored
  // preference to a concrete overlay class: 'auto' -> 'dark' when the OS is in dark mode,
  // else 'paper' (the signature light look — deliberately NOT stark-white 'light'); every
  // other value maps to itself. The change listener at the bottom of the file re-applies it
  // live while reading, so a scheduled OS dark-mode flip is honored mid-article.
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  function resolveTheme() {
    return settings.theme === 'auto' ? (systemDark.matches ? 'dark' : 'paper') : settings.theme;
  }
  // Swaps the theme class alone: the overlay also carries state classes owned by other code
  // (obr-chrome-hidden, obr-single), and a theme change must not drop them.
  function applyTheme() {
    const t = resolveTheme();
    THEMES.forEach((x) => overlay.classList.toggle(x, x === t));
  }

  /* ---------------------------------------------------------------- styles */
  // The stylesheet itself lives in reader.style.js (OBR._readerCSS) — a pure function of
  // these inputs — so this logic file stays focused. reader.style.js loads before reader.js.
  function applyStylesheet() {
    OBR.adoptStyles(root, OBR._readerCSS(settings, reduceMotion, FONT_STACKS));
  }

  /* ---------------------------------------------------------------- build */
  function build() {
    if (built) return;
    ({ host, root } = OBR.makeShadowHost('obr-host'));
    // Door 1 of 3 (the others: the keydown listener below, and watchCtx's timer). One capture
    // guard ahead of every button in the overlay — toolbar, pick hint, empty state — rather than
    // a check inside each handler, because the list of handlers grows and this does not. It is
    // the path that produced the crash: a click on a stale overlay after an extension reload
    // never reaches the worker, so background.js's orphan probe can never see it.
    host.addEventListener('click', (e) => {
      if (!OBR._ctxDead()) return;
      e.stopPropagation(); e.preventDefault();
      OBR._ctxLost(hardTeardown);
    }, true);
    // Stay hidden until open() reveals it at the very end. open() can abort AFTER build()
    // but BEFORE active=true (the openGen guard, e.g. the gallery taking over mid-open);
    // since close()/Escape/✕ all bail on !active, a visible host left by such an abort would
    // be an unclosable overlay. Initializing hidden makes "visible ⟺ active" hold regardless.
    host.style.display = 'none';

    overlay = document.createElement('div');
    overlay.className = 'obr-overlay ' + resolveTheme();
    overlay.innerHTML = `
      <div class="obr-topbar">
        <!-- The mode switch (Text ⇄ Images) LEADS the bar — it's the highest-level control
             (which reading mode entirely), shared with the gallery, so it sits in the same
             prominent far-left slot in both overlays rather than buried among the tools. -->
        <span class="obr-seg" role="group" aria-label="${OBR.t('readerSegGroupLabel')}">
          <button class="obr-seg-btn is-active" data-act="text" aria-current="true" title="${OBR.t('readerSegTextTitle')}">${ICON_BOOK}<span>${OBR.t('readerSegTextLabel')}</span></button>
          <button class="obr-seg-btn" data-act="images" title="${OBR.t('readerSegImagesTitle')}">${ICON_IMAGES}<span>${OBR.t('readerSegImagesLabel')}</span><span class="obr-seg-badge" hidden></span></button>
        </span>
        <span class="obr-topdiv"></span>
        <span class="obr-doc-title"></span>
        <span class="obr-doc-meta"></span>
        <!-- Aa, the theme cycle, ⋯ and ✕ always show. The .obr-flex actions sit inline while the
             bar has room and move into ⋯ as it narrows (fitControls); each has a twin menu item there. -->
        <span class="obr-controls">
          <button class="obr-btn" data-pop="type" aria-haspopup="true" aria-expanded="false" title="${OBR.t('readerBtnTypeTitle')}">Aa</button>
          <button class="obr-btn obr-icon-btn" data-act="theme" title="${OBR.t('readerBtnThemeTitle')}" aria-label="${OBR.t('readerBtnThemeTitle')}">${ICON_THEME}</button>
          <button class="obr-btn obr-icon-btn" data-act="fullscreen"></button>
          ${FLEX_ACTS.map((a) => `<button class="obr-btn obr-flex" data-act="${a.act}" title="${OBR.t(a.title)}">${OBR.t(a.label)}</button>`).join('')}
          <button class="obr-btn" data-pop="more" aria-haspopup="menu" aria-expanded="false" title="${OBR.t('readerBtnMoreTitle')}">⋯</button>
          <button class="obr-btn" data-act="close" title="${OBR.t('readerBtnCloseTitle')}" aria-label="${OBR.t('readerBtnCloseTitle')}">✕</button>
        </span>
        <div class="obr-pop" data-for="type" hidden>
          <div class="obr-pop-lab">${OBR.t('optFontSize')}</div>
          <div class="obr-pop-row">
            <button class="obr-btn" data-act="font-" title="${OBR.t('readerBtnFontSmallerTitle')}">A−</button>
            <span class="obr-font-size"></span>
            <button class="obr-btn" data-act="font+" title="${OBR.t('readerBtnFontLargerTitle')}">A+</button>
          </div>
          <div class="obr-pop-lab">${OBR.t('optFont')}</div>
          <div class="obr-fontbox">
            <div class="obr-fonts" role="group" aria-label="${OBR.t('optFont')}"></div>
            <button class="obr-font obr-font-more" data-act="font-more">${OBR.t('readerFontMore')}<span aria-hidden="true">›</span></button>
          </div>
          <label class="obr-font-site"><input type="checkbox"><span></span></label>
          <div class="obr-pop-lab">${OBR.t('optTheme')}</div>
          <div class="obr-set">${THEMES.map((t) => `<button class="obr-set-btn" data-act="theme" data-val="${t}" aria-pressed="false">${OBR.t(THEME_LABELS[t])}</button>`).join('')}</div>
          <div class="obr-pop-lab obr-cols">${OBR.t('optColumns')}</div>
          <div class="obr-set obr-cols">${COLUMN_OPTS.map((n) => `<button class="obr-set-btn" data-act="columns" data-val="${n}" aria-pressed="false">${n}</button>`).join('')}</div>
          <label class="obr-vert-row" hidden><input type="checkbox"><span>${OBR.t('optVertical')}</span></label>
          <div class="obr-vert-note" hidden>${OBR.t('optVerticalUnsupported')}</div>
          <div class="obr-pop-lab obr-width-lab">${OBR.t('optMaxWidth')}</div>
          <div class="obr-pop-row obr-width-row">
            <input type="range" class="obr-width" min="${WIDTH_MIN}" step="${WIDTH_STEP}" aria-label="${OBR.t('optMaxWidth')}">
            <span class="obr-width-val"></span>
          </div>
        </div>
        <div class="obr-pop" data-for="more" role="menu" hidden>
          ${FLEX_ACTS.map((a) => `<button class="obr-menuitem" role="menuitem" data-act="${a.act}" title="${OBR.t(a.title)}">${OBR.t(a.label)}</button>`).join('')}
          <button class="obr-menuitem" role="menuitem" data-act="epub" title="${OBR.t('readerBtnEpubTitle')}">${OBR.t('readerBtnEpubLabel')}</button>
          ${OBR.canShareArticle(location.href) ? `<button class="obr-menuitem" role="menuitem" data-act="share">${OBR.t('shareArticle')}</button>` : ''}
          <div class="obr-share-menu" hidden></div>
          <hr>
          <button class="obr-menuitem" role="menuitem" data-act="settings" title="${OBR.t('readerBtnSettingsTitle')}">${OBR.t('readerBtnSettingsLabel')}</button>
          <button class="obr-menuitem" role="menuitem" data-act="report" title="${OBR.t('readerBtnReportTitle')}">${OBR.t('readerBtnReportLabel')}</button>
        </div>
      </div>
      <div class="obr-book">
        <div class="obr-paper">
          <div class="obr-viewport"><div class="obr-pages"></div></div>
          <div class="obr-spine"></div>
        </div>
      </div>
      <div class="obr-footer">
        <span class="obr-indicator"></span>
        <span class="obr-hint">${OBR.t('readerFooterHint')}</span>
      </div>
      <div class="obr-status" hidden>
        <button class="obr-status-pill" data-pop="status" aria-haspopup="menu" aria-expanded="false"><span class="obr-status-label"></span><span class="obr-status-caret" aria-hidden="true">▾</span></button>
        <div class="obr-pop obr-status-menu" data-for="status" role="menu" hidden></div>
      </div>
      <div class="obr-progress"><div class="obr-progress-fill"></div></div>`;
    root.appendChild(overlay);

    // The picture viewer is the overlay's SIBLING, not its child: a click on its backdrop must
    // not bubble into the overlay's handler below, where a click in the edge band would close
    // the viewer AND turn the page behind it, and its mousemove must not wake the chrome.
    // Same z-index as the overlay, and later in the tree, so it paints above it.
    zoomEl = document.createElement('div');
    zoomEl.className = 'obr-zoom';
    zoomEl.tabIndex = -1; // focused while open, so arrows / space / PgDn scroll it natively
    zoomEl.hidden = true;
    zoomEl.innerHTML = `<img class="obr-zoom-img" alt=""><button class="obr-zoom-x" title="${OBR.t('galleryClose')}" aria-label="${OBR.t('galleryClose')}">✕</button>`;
    zoomImg = zoomEl.querySelector('.obr-zoom-img');
    zoomEl.addEventListener('click', (e) => { if (e.target !== zoomImg) closeZoom(); });
    root.appendChild(zoomEl);

    titleEl = overlay.querySelector('.obr-doc-title');
    metaEl = overlay.querySelector('.obr-doc-meta');
    viewportEl = overlay.querySelector('.obr-viewport');
    pagesEl = overlay.querySelector('.obr-pages');
    // A video autoplaying WITH sound (allowed once the page has had a user gesture) on a spread
    // the reader is not showing would play unseen until the next turn — Chrome only holds back
    // muted ones. Autoplay only: any other play is the user's, from a media key or the browser's
    // media controls, and is theirs to keep. Media events do not bubble, but they do pass a
    // capture listener.
    pagesEl.addEventListener('play', (e) => {
      const v = e.target;
      if (active && v.tagName === 'VIDEO' && v.autoplay && !root.fullscreenElement && !leaveAlone(v) && offSpread(v)) v.pause();
    }, true);
    pagesEl.addEventListener('click', (e) => {
      const b = e.target.closest('.obr-cut-stop');
      const piece = b && lastArticle.cut.find((p) => p.id === b.dataset.cut);
      if (piece) { e.preventDefault(); dropCut(piece.cut); }
    });
    // A section opened or closed in the reader grows or shrinks every page after it, and nothing
    // else re-measures until the next turn. `toggle` does not bubble; a capture listener sees it.
    pagesEl.addEventListener('toggle', (e) => {
      if (active && e.target.tagName === 'DETAILS') scheduleMediaRelayout();
    }, true);
    paperEl = overlay.querySelector('.obr-paper');
    indicatorEl = overlay.querySelector('.obr-indicator');
    progressFillEl = overlay.querySelector('.obr-progress-fill');
    statusEl = overlay.querySelector('.obr-status');
    statusPill = statusEl.querySelector('.obr-status-pill');
    statusLabelEl = statusEl.querySelector('.obr-status-label');
    statusMenuEl = statusEl.querySelector('.obr-status-menu');
    // Delegated: renderStatus rewrites the items, never this listener or the pill's own one.
    statusMenuEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (b) handlePickHint(b.dataset.pick);
    });
    hintEl = overlay.querySelector('.obr-hint');
    fsBtn = overlay.querySelector('.obr-controls [data-act="fullscreen"]');
    applyFooterHint(); // the (pointer: coarse) seed gets the first paint right on a phone

    // Click near the left/right edge turns the page. We listen on the content itself (NOT a
    // blocking overlay) so the page text stays fully selectable — a drag-select leaves a
    // non-collapsed selection, which suppresses the flip; a plain click in the edge band still
    // turns. Clicks on links/buttons/chrome are left to their own handlers.
    overlay.addEventListener('click', (e) => {
      if (!active || pickerActive) return;
      // A click outside an open popover only dismisses it — it must not also turn the page.
      if (openPop && !e.target.closest('.obr-pop, [data-pop]')) { closePop(); return; }
      // A picture the viewer would show larger opens there instead of turning the page. Ahead of
      // the link check: a picture linked to its own full-size file opens in the viewer rather
      // than leaving the reader for the bare file.
      const pic = zoomTarget(e);
      if (pic) { e.preventDefault(); openZoom(pic); return; }
      // The viewer stands in for a picture's link to its own file, so a tap that did not open
      // it (a touch edge band) turns the page rather than leaving the reader for the bare file.
      // A modified click is the browser's (Cmd/Ctrl+click opens the link in a new tab).
      const linked = pictureAt(e.target);
      const modified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
      if (linked && linkedImage(linked.at) && !modified) e.preventDefault();
      // On touch the edge bands stay page turns over a section label too: a <summary> spans the
      // column, so on a phone each label row reaches into both bands, and a tap there that folded
      // the section would hide pages of text instead of turning one. Cancelling the click stops
      // the fold; the label still folds from the middle band, and always with a mouse.
      else if (touchMode && inEdgeBand(e.clientX) && e.target.closest('summary')) e.preventDefault();
      // A player with controls takes its own clicks; a controls-less clip ignores clicks, so the
      // edge band over it still turns the page.
      else if (e.target.closest('a, button, input, label, summary, video[controls], audio, .obr-topbar, .obr-footer, .obr-status')) return;
      // The content is in an open shadow root; window.getSelection() can't see selections inside
      // it, so use shadowRoot.getSelection() (Chrome) and fall back to the document selection.
      const sel = root.getSelection ? root.getSelection() : (globalThis.getSelection && getSelection());
      if (sel && !sel.isCollapsed && String(sel).trim()) return; // mid text-selection → don't flip
      // Vertical text turns right to left: the next page is the one on the left.
      const w = window.innerWidth, ahead = vertical ? -1 : 1;
      if (e.clientX < w * EDGE_FRAC) flip(-ahead);
      else if (e.clientX > w * (1 - EDGE_FRAC)) flip(ahead);
      // The middle band is the only touch route to the auto-hidden chrome. Inert with a mouse,
      // which reveals the bars at the top or bottom edge.
      else if (touchMode) toggleChrome();
    });
    overlay.querySelectorAll('[data-act]').forEach((b) =>
      b.addEventListener('click', () => handleAction(b.dataset.act, b.dataset.val, b)));
    const siteBox = overlay.querySelector('.obr-font-site input');
    siteBox.addEventListener('change', () => setFontScope(siteBox.checked));
    const vertBox = overlay.querySelector('.obr-vert-row input');
    vertBox.addEventListener('change', () => setVertical(vertBox.checked));
    const widthEl = overlay.querySelector('.obr-width');
    widthEl.addEventListener('input', () => showWidth(widthAt(Number(widthEl.value)))); // the readout follows a drag
    widthEl.addEventListener('change', () => setMaxBookWidth(widthAt(Number(widthEl.value))));
    overlay.querySelectorAll('[data-pop]').forEach((b) =>
      b.addEventListener('click', () => togglePop(b.dataset.pop)));

    // Capture phase, so a tap on a toolbar button latches too. pointerdown fires at touch-start,
    // BEFORE the compatibility mouse events that follow touchend — so the very first tap of a
    // session is already in the right mode by the time its click handler runs.
    overlay.addEventListener('pointerdown', (e) => setTouchMode(e.pointerType === 'touch'), true);

    // Reveal the floating chrome at the top or bottom edge, hide when idle,
    // and never hide while the pointer is over the controls themselves.
    // Every listener here is mouse-only. A tap synthesizes mousemove/mouseenter too, and taking
    // them would break both other fixes: the synthesized mousemove arrives BEFORE the click, so
    // for a tap near the top or bottom edge toggleChrome() would always find the chrome already
    // shown and could only ever hide it; and
    // mouseleave does not reliably fire on touch, so overControls would latch true and the chrome
    // would never hide again.
    overlay.addEventListener('mousemove', (e) => {
      if (touchMode) return;
      const edge = 24; // px, within the bars' footprint
      if (e.clientY <= edge || e.clientY >= window.innerHeight - edge) showChrome();
      else tickRead(); // reading activity, without restarting the bars' hide timer
    });
    // The zoom-in cursor is decided on hover, not at layout: what the viewer adds depends on the
    // picture's drawn size, which every relayout, late image and figure fit can change. On every
    // move as well as on entry: the empty margin of a letterboxed picture is the same element as
    // the picture, so the cursor has to change inside the element; and a page turn that brings a
    // picture under a still pointer fires mouseover alone.
    const markZoomable = (e) => {
      if (touchMode) return;
      const pic = pictureAt(e.target);
      if (pic) pic.at.classList.toggle('obr-zoomable', canZoom(pic) && onPicture(pic, e));
    };
    overlay.addEventListener('mouseover', markZoomable);
    overlay.addEventListener('mousemove', markZoomable);
    [overlay.querySelector('.obr-topbar'), overlay.querySelector('.obr-footer')].forEach((bar) => {
      bar.addEventListener('mouseenter', () => {
        if (touchMode) return;
        overControls = true; clearTimeout(chromeTimer);
      });
      bar.addEventListener('mouseleave', () => {
        if (touchMode) return;
        overControls = false; scheduleHideChrome();
      });
      // A click leaves focus on its button, and the next key press makes that :focus-visible,
      // which holds the bar up as if the keyboard had walked to it. So focus goes back to the
      // page. Capture phase: an action that moves focus itself comes after and wins. A click
      // made with Enter or Space (detail 0) keeps its place in the bar.
      bar.addEventListener('click', (e) => {
        if (e.detail && e.target.closest('button')) overlay.focus({ preventScroll: true });
      }, true);
      bar.addEventListener('focusout', scheduleHideChrome); // the focus that held the bar has left
    });

    applyStylesheet();
    built = true;
  }

  /* ------------------------------------------------------------------ picture viewer
   * A click on a picture the page draws smaller than its own pixels opens it full-screen at its
   * OWN width, never enlarged. A long picture (more than two screens tall at that width) opens
   * at that width and scrolls; anything shorter is fitted to the window. */
  const ZOOM_MIN_GAIN = 1.15; // under this the viewer would show nothing the page does not
  const ZOOM_PAD = 16;        // px around the picture in the viewer; the .obr-zoom padding

  /** The width the viewer draws a w x h picture at, and whether it scrolls. */
  function zoomFit(w, h) {
    const availW = window.innerWidth - ZOOM_PAD * 2, availH = window.innerHeight - ZOOM_PAD * 2;
    const fitW = Math.min(w, availW);
    const long = fitW * h / w > availH * 2;
    return { width: long ? fitW : Math.min(fitW, availH * w / h), long };
  }

  /** The picture under `target`, as { img, at }: `at` is what the page holds, the <img> itself
   *  or the strips standing in for a cut one. Link and colophon rules are judged at `at`: a cut
   *  picture's <img> is out of the tree, so it has no ancestors to ask. */
  function pictureAt(target) {
    const at = target.closest && target.closest('.obr-content img, .obr-content .obr-strips');
    if (!at) return null;
    // A .obr-strips box this reader did not cut (a picked subtree keeps the page's classes) has
    // no source: not a picture.
    const src = at.tagName === 'IMG' ? null : stripSource.get(at);
    if (at.tagName !== 'IMG' && !src) return null;
    return { img: at.tagName === 'IMG' ? at : src.img, at };
  }

  /** The full-size file a picture links to — WordPress and most CMSs link the original. */
  // A link to the picture's own file: an image URL whose last path segment is a file name. A
  // namespaced segment — MediaWiki's File:X.jpg, Datei:, Fichier: on every Wikipedia picture —
  // is a description PAGE that only ends like an image, so the picture keeps that link.
  function linkedImage(at) {
    const a = at.closest('a[href]');
    if (!a || !IMG_URL.test(a.href)) return null;
    let last = '';
    try { last = decodeURIComponent(new URL(a.href).pathname.split('/').pop()); } catch (e) { return null; }
    return last.includes(':') ? null : a.href;
  }

  function canZoom({ img, at }) {
    if (at.closest('.obr-colophon')) return false;
    // Linked to its own file, the viewer stands in for the link whatever the picture's size (a
    // thumbnail linked to its original is the classic case). Linked to a web page, it keeps its
    // link.
    if (at.closest('a[href]')) return !!linkedImage(at);
    if (at !== img) return true; // strips: the viewer shows the picture whole, without its cuts
    if (!isContent(img)) return false; // icons, badges, rules, and pictures of unknown size
    const { w, h } = intrinsic(img);
    return zoomFit(w, h).width > paintedRect(img).width * ZOOM_MIN_GAIN;
  }

  /** Where an <img> actually draws its picture. object-fit letterboxes it inside its box: a
   *  plate's box is the whole page (scale-down), and a flex-stretched one is the column's width.
   *  object-position is taken as its centred default; no reader rule sets it. */
  function paintedRect(img) {
    const r = img.getBoundingClientRect();
    const { w, h, known } = intrinsic(img);
    const fit = getComputedStyle(img).objectFit;
    if (!known || (fit !== 'contain' && fit !== 'scale-down' && fit !== 'none')) return r;
    const s = fit === 'none' ? 1 : Math.min(r.width / w, r.height / h, fit === 'scale-down' ? 1 : Infinity);
    const width = Math.min(r.width, w * s), height = Math.min(r.height, h * s);
    const left = r.left + (r.width - width) / 2, top = r.top + (r.height - height) / 2;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }

  /** Whether the pointer is on the picture itself, not the empty margin its box leaves around
   *  it: a letterboxed <img>, or the strips box, which spans the column while a narrow
   *  picture's strips sit centred in it. */
  function onPicture({ img, at }, e) {
    if (at !== img) return !!e.target.closest('.obr-strip');
    const r = paintedRect(img);
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  /** The picture this click should open, or null to let the click page as before. */
  function zoomTarget(e) {
    const pic = pictureAt(e.target);
    // A modified click keeps the browser's meaning (Cmd/Ctrl+click opens a link in a new tab).
    if (!pic || !canZoom(pic) || !onPicture(pic, e) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
    // On touch the edge bands stay page turns: a picture can cover a phone's whole page, and a
    // tap there that zoomed would leave no way to turn it. And while the toolbar is hidden, a tap
    // brings it back first — the middle band is the only touch route to it, and on a page a
    // picture fills (a strip of a long picture, a plated photo) nothing else is left to tap.
    if (touchMode) {
      if (overlay.classList.contains('obr-chrome-hidden')) return null;
      if (inEdgeBand(e.clientX)) return null;
    }
    return pic;
  }

  function inEdgeBand(x) {
    const w = window.innerWidth;
    return x < w * EDGE_FRAC || x > w * (1 - EDGE_FRAC);
  }

  function openZoom({ img, at }) {
    const shown = img.currentSrc || img.src;
    // The largest file on offer: the linked original, else the widest srcset candidate. If it
    // fails, fall back to the file the page is already showing.
    const best = linkedImage(at) || realSrcset(img.getAttribute('srcset'));
    const { w, h } = intrinsic(img);
    zoomEl.classList.toggle('obr-zoom-long', zoomFit(w, h).long);
    zoomImg.onload = refitZoom;
    zoomImg.onerror = best ? () => { zoomImg.onerror = null; zoomImg.src = shown; } : null;
    zoomImg.alt = img.alt || '';
    zoomImg.src = best ? absUrl(best) : shown;
    zoomEl.hidden = false;
    zoomEl.scrollTop = 0;
    zoomEl.focus({ preventScroll: true });
  }

  /** Re-decide long (scrolls) vs fitted from the file actually shown, at the current window. */
  function refitZoom() {
    if (zoomEl && !zoomEl.hidden && zoomImg.naturalWidth) {
      zoomEl.classList.toggle('obr-zoom-long', zoomFit(zoomImg.naturalWidth, zoomImg.naturalHeight).long);
    }
  }

  function closeZoom() {
    if (!zoomEl || zoomEl.hidden) return;
    zoomEl.hidden = true;
    zoomImg.onload = zoomImg.onerror = null;
    zoomImg.removeAttribute('src'); // a long picture can be tens of megapixels once decoded
    overlay.focus({ preventScroll: true });
  }

  function showChrome() {
    if (!built) return;
    tickRead(); // mouse activity keeps the reading clock's gaps small (tickRead gates on active)
    overlay.classList.remove('obr-chrome-hidden');
    scheduleHideChrome();
  }

  function hideChrome() {
    if (!built) return;
    clearTimeout(chromeTimer);
    overlay.classList.add('obr-chrome-hidden');
  }

  function toggleChrome() {
    if (!built) return;
    if (overlay.classList.contains('obr-chrome-hidden')) showChrome();
    else hideChrome();
  }

  function scheduleHideChrome() {
    clearTimeout(chromeTimer);
    if (overControls || openPop) return; // an open popover holds the chrome up
    chromeTimer = setTimeout(() => {
      if (root.activeElement?.matches(':focus-visible') && root.activeElement.closest('.obr-topbar, .obr-footer')) return;
      if (!overControls && !openPop) hideChrome();
    }, touchMode ? OBR.CHROME_HIDE_TOUCH_MS : OBR.CHROME_HIDE_MS);
  }

  /* ------------------------------------------------- toolbar popovers + width fit */
  // Aa (text size / theme / columns) and ⋯ (everything else) are hand-rolled rather than the
  // popover attribute: that needs Chrome 114 and the manifest's floor is 102. Both live inside
  // .obr-topbar, so the page-flip click handler already ignores clicks in them. The status pill's
  // menu ('status') rides the same open/close state, so Esc and an outside click dismiss it too,
  // but it hangs from the pill in the bottom corner, where its own CSS places it.
  function togglePop(name) {
    const was = openPop;
    closePop();
    if (was === name || !overlay) return;
    const pop = overlay.querySelector('.obr-pop[data-for="' + name + '"]');
    const btn = overlay.querySelector('[data-pop="' + name + '"]');
    if (!pop || !btn) return;
    const barEl = btn.closest('.obr-topbar');
    const bar = barEl && barEl.getBoundingClientRect();
    const right = bar ? Math.max(8, Math.round(bar.right - btn.getBoundingClientRect().right)) : 0;
    if (bar) pop.style.right = right + 'px';
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    openPop = name;
    if (name === 'type') syncTypePop();
    // Hung from a button near the middle of a phone's bar, the popover only gets the room to
    // that button's left: shrink-to-fit squeezes it against the screen edge however it is
    // nudged afterwards. So measure its natural width (capped at the window by the CSS) and
    // move its right edge in until that width fits with an 8px margin.
    if (bar) {
      pop.style.width = 'max-content';
      const want = pop.getBoundingClientRect().width;
      pop.style.width = '';
      pop.style.right = Math.max(8, Math.min(right, Math.floor(bar.right - 8 - want))) + 'px';
    }
    showChrome();
  }

  function closePop() {
    if (!openPop || !overlay) return;
    overlay.querySelectorAll('.obr-pop').forEach((p) => { p.hidden = true; });
    overlay.querySelectorAll('.obr-pop .obr-share-menu').forEach((m) => { m.hidden = true; });
    overlay.querySelectorAll('[data-pop]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    openPop = null;
    scheduleHideChrome();
  }

  // The Aa popover mirrors the live settings — the size readout and which theme / column segment
  // is marked. Every path that changes them calls this: the popover itself, the + − T keys, an
  // Options-page change, and the OS flipping an 'auto' theme.
  function syncTypePop() {
    if (!overlay) return;
    const size = overlay.querySelector('.obr-font-size');
    if (size) size.textContent = settings.fontSize + ' px';
    const theme = resolveTheme();
    overlay.querySelectorAll('.obr-set-btn[data-act="theme"]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.val === theme)));
    overlay.querySelectorAll('.obr-set-btn[data-act="columns"]').forEach((b) =>
      b.setAttribute('aria-pressed', String(Number(b.dataset.val) === settings.columns)));
    syncVertRow();
    syncWidth();
    if (openPop === 'type') syncFontList(); // its This site's font row reads the page; not before Aa opens
  }

  // The vertical-text row shows only on an article it would change, a mostly Chinese or Japanese
  // one, as the columns row hides in one-page mode. Without column-wrap it stays, disabled and
  // unticked, with the note saying what it needs.
  function syncVertRow() {
    const row = overlay && overlay.querySelector('.obr-vert-row');
    if (!row) return;
    const supported = OBR.verticalSupported();
    row.hidden = !cjkArticle;
    row.classList.toggle('obr-vert-off', !supported);
    const box = row.querySelector('input');
    box.disabled = !supported;
    box.checked = supported && !!settings.verticalText;
    overlay.querySelector('.obr-vert-note').hidden = !cjkArticle || supported;
  }

  // Max book width, the same stored setting as the Options slider, on a track that ends at this
  // window's Full: the top stores 0 (Full), as Options' top does, and every step below it narrows
  // the book on screen, where Options' 2560px top would leave a stretch that changes nothing. A
  // window no wider than the narrowest setting has nothing to narrow, so the control hides.
  function widthTop() {
    return Math.min(WIDTH_MAX, Math.floor(fullBookW / WIDTH_STEP) * WIDTH_STEP);
  }
  // The track's own top, not widthTop(): the two differ until syncWidth() runs after a relayout.
  function widthAt(pos) { return pos >= Number(overlay.querySelector('.obr-width').max) ? 0 : pos; }
  function showWidth(w) {
    overlay.querySelector('.obr-width-val').textContent = w ? w + ' px' : OBR.t('optValFull');
  }
  function syncWidth() {
    const top = widthTop();
    const usable = top > WIDTH_MIN;
    overlay.querySelectorAll('.obr-width-lab, .obr-width-row').forEach((el) => { el.hidden = !usable; });
    if (!usable) return;
    const w = settings.maxBookWidth > 0 && settings.maxBookWidth < top ? settings.maxBookWidth : 0;
    const track = overlay.querySelector('.obr-width');
    track.max = top; // before the value, which the old max would clamp
    track.value = w || top;
    showWidth(w);
  }

  // Your fonts, one row each, drawn in the font it picks; the one in effect is marked, and is
  // added at the end when it is no longer listed (removed in Options while a site keeps it), so
  // the menu never hides the font the page is in. The rows are rebuilt only when that set
  // changes, so a click never lands on a row that a rebuild has just replaced.
  function syncFontList() {
    const box = overlay.querySelector('.obr-fonts');
    const list = OBR.fontListOf(settings);
    const inEffect = fontChoice();
    if (!list.some((e) => OBR.fontKey(e) === OBR.fontKey(inEffect))) list.push(inEffect);
    const key = list.join('\n');
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.textContent = '';
      list.forEach((entry) => {
        const b = document.createElement('button');
        b.className = 'obr-font';
        b.dataset.val = entry;
        const name = document.createElement('span');
        name.textContent = OBR.fontLabel(entry);
        b.appendChild(name);
        if (OBR.FONT_TOKENS.indexOf(entry) < 0) b.title = entry; // the fallbacks too
        b.style.fontFamily = OBR.fontStackFor(entry, siteFont);
        b.addEventListener('click', () => handleAction('font-family', entry, b));
        box.appendChild(b);
      });
    }
    const current = OBR.fontKey(inEffect);
    box.querySelectorAll('.obr-font').forEach((b) =>
      b.setAttribute('aria-pressed', String(OBR.fontKey(b.dataset.val) === current)));
    const host = siteHost();
    const scope = overlay.querySelector('.obr-font-site');
    scope.hidden = !host;
    scope.querySelector('span').textContent = OBR.t('readerFontThisSite', [host]);
    scope.querySelector('input').checked = !!OBR.siteFontOf(settings, host);
  }

  // Priority+ toolbar. Widths are MEASURED rather than set by breakpoints because the labels
  // differ by locale: one fixed width either strands room in English or overflows in Russian.
  // Everything starts shown, then the least-needed piece goes first until the row fits: the
  // inline actions from the right (each stays one tap away as its ⋯ twin), then the reading-time
  // meta, then the mode switch's text labels (its icons stay). Stopping at the first fit keeps
  // the inline actions a priority prefix. The title is the elastic part; TITLE_MIN is what it
  // keeps (or its whole width, if shorter) before an action is moved out.
  const TITLE_MIN = 96;
  function fitControls() {
    if (!built || !active) return;
    fitStatus(); // the footer's reserve for the status pill is measured at the same moments
    const bar = overlay.querySelector('.obr-topbar');
    const pair = (a) => [bar.querySelector('.obr-controls [data-act="' + a.act + '"]'),
      bar.querySelector('.obr-menuitem[data-act="' + a.act + '"]')];
    // ⊘ Remove goes where its rules do not reach: a selection, and the empty state.
    const live = FLEX_ACTS.filter((a) => (a.act === 'remove' ? canCut() : !a.setting || settings[a.setting]));
    FLEX_ACTS.filter((a) => live.indexOf(a) < 0).forEach((a) => pair(a).forEach((el) => { el.hidden = true; }));
    const steps = live.slice().reverse().map((a) => {
      const [inline, twin] = pair(a);
      return (on) => { inline.hidden = !on; twin.hidden = on; };
    }).concat([
      (on) => { metaEl.hidden = !on; },
      (on) => { bar.classList.toggle('obr-compact', !on); },
    ]);
    steps.forEach((s) => s(true));
    const fits = () => bar.scrollWidth <= bar.clientWidth + 1
      && titleEl.clientWidth >= Math.min(TITLE_MIN, titleEl.scrollWidth);
    for (const s of steps) { if (fits()) break; s(false); }
  }

  // Swap the footer hint when the input modality changes: readerFooterHint is keyboard advice and
  // is dead weight on a phone, so touch gets the gesture map in the same slot.
  function setTouchMode(on) {
    if (on === touchMode) return;
    touchMode = on;
    // Releasing to touch must also release the hover latch. overControls is set by mouseenter and
    // cleared only by mouseleave, which is gated off on touch AND does not fire reliably there —
    // so on a hybrid device (hover the toolbar, then tap) it would stay true forever and pin the
    // chrome permanently over the text. Re-arm too: mouseenter cleared the pending timer.
    if (on && overControls) { overControls = false; scheduleHideChrome(); }
    applyFooterHint();
  }

  function applyFooterHint() {
    if (!hintEl) return;
    const touch = touchMode || coarsePrimary;
    hintEl.textContent = OBR.t(touch ? 'readerFooterHintTouch' : vertical ? 'readerFooterHintVertical' : 'readerFooterHint')
      // V is offered only where it does something, as Aa's switch is.
      + (!touch && !vertical && cjkArticle && OBR.verticalSupported() ? ' · ' + OBR.t('readerFooterHintToVertical') : '');
  }

  function handleAction(act, val, el) {
    // Anything but the Aa controls dismisses an open popover; those stay open so the reader can
    // step the size or try a theme and watch the page change underneath.
    // Share keeps the ⋯ popover open: its options unfold inside it.
    if (act === 'share') return openShareInPop();
    if (!(el && el.closest('.obr-pop[data-for="type"]'))) closePop();
    if (act === 'close') return close();
    if (act === 'report') return OBR.reportBroken && OBR.reportBroken({
      source: 'reader-toolbar', mode: 'text',
      proseWords: OBR._articleWordCount ? OBR._articleWordCount() : undefined,
    });
    if (act === 'settings') return OBR.openOptions && OBR.openOptions(OBR.normalizeHost(location.href));
    if (act === 'theme') return val ? setTheme(val) : cycleTheme();
    if (act === 'fullscreen') return OBR.toggleFullscreen(syncFsBtn);
    if (act === 'font+') return changeFont(1);
    if (act === 'font-') return changeFont(-1);
    if (act === 'columns') return setColumns(Number(val));
    if (act === 'font-family') return setFontFamily(val);
    if (act === 'font-more') { closePop(); return OBR.openOptions && OBR.openOptions('', 'font'); }
    if (act === 'pick') return startPicker();
    if (act === 'remove') return startRemover();
    if (act === 'print') return printReader();
    if (act === 'markdown') return saveMarkdown();
    if (act === 'epub') return saveEpub();
    if (act === 'text') return; // already in the text reader — active segment is a no-op
    if (act === 'images') { close({ suppress: false }); if (OBR.openGallery) OBR.openGallery(); return; } // mode switch — still reading, not dismissing
  }

  /* ----------------------------------------------------- print / save as PDF */
  // Pure: build a complete standalone print document from the cleaned article.
  // Deliberately a flat, vertically-flowing page (no columns / transform / fixed
  // height / overflow clip) so the browser paginates it onto paper — the screen
  // reader's layout would otherwise print as a single clipped horizontal spread.
  // Always a white paper theme (printing the dark/sepia screen theme wastes ink);
  // honors the reader's font family + line-height, but sizes in paper points since
  // screen px don't map to paper. Exposed for unit testing, like _buildReportMailto.
  // The print-branding QR links to the Chrome Web Store listing (the same public URL as the
  // README / landing "Add to Chrome" button), so a shared PDF sends readers straight to install.
  // Canonical URL lives on the shared namespace (settings.js) — the colophon and the
  // engagement chip point at the same place.
  const STORE_URL = OBR.STORE_URL;
  // The footer's printed line. Resolved here, not at print time: a throw inside printReader
  // would leave `printing` latched and every later Print silently dead for the tab.
  const SITE_HOST = new URL(OBR.SITE_URL).host;

  // fontStack is a resolved CSS font-family value (fontStack(settings)). It can come from
  // the PAGE ('site' reads the page's computed font), and this CSS is written into the
  // print frame as HTML, where a '</style>' inside even a quoted CSS string ends the style
  // element and lets the rest run as markup on the page's origin. So '<' is escaped as the
  // CSS escape \3c, which CSS reads back as '<' and HTML never sees.
  function printCSS({ fontStack, lineHeight }) {
    const fam = String(fontStack || FONT_STACKS.serif).replace(/</g, '\\3c ');
    const lh = lineHeight || 1.6;
    return `
      @page { margin: 18mm 16mm; }
      * { box-sizing: border-box; }
      html, body { background: #fff; color: #1a1a1a; }
      body { max-width: 40em; margin: 0 auto; padding: 0; font: 12pt/${lh} ${fam}; }
      h1 { font-size: 1.9em; line-height: 1.2; margin: 0 0 .2em; }
      h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 .4em; break-after: avoid; }
      p { text-align: justify; hyphens: auto; orphans: 2; widows: 2; margin: 0 0 1em; }
      a { color: inherit; text-decoration: underline; }
      img, figure, table, pre, blockquote { break-inside: avoid; }
      /* No width auto here, unlike the reader: a width attribute keeps holding the printed size,
         or a 16px icon would print at its file's size, up to a whole sheet. */
      img { max-width: 100%; height: auto; }
      /* In print 100vh is the page area. A picture taller than a sheet at the text width is
         sliced across two sheets, so one printReader marks obr-print-fit is shrunk to fit one,
         with room left for a one-line caption. A long strip is never marked and keeps flowing.
         object-fit: a width attribute holds the width while the cap shrinks the height, and
         without it the picture would be stretched to that box. */
      img.obr-print-fit { max-height: calc(100vh - 3em); object-fit: contain; }
      figure { margin: 1em 0; }
      figcaption { font-size: .85em; color: #555; text-align: center; }
      blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid #ccc; color: #333; }
      details { margin: .8em 0; padding-left: .9em; border-left: 2px solid #ccc; }
      summary { font-weight: 600; margin-bottom: .5em; break-after: avoid; list-style: none; }
      summary::-webkit-details-marker { display: none; }
      pre { white-space: pre-wrap; background: #f4f4f4; padding: .8em; border-radius: 4px; font-size: .9em; }
      code { font-family: ui-monospace, Menlo, Consolas, monospace; }
      hr { border: 0; border-top: 1px solid #ddd; }
      .obr-print-byline { color: #555; font-style: italic; margin: 0 0 1.4em; }
      .obr-print-source { margin-top: 2em; padding-top: .8em; border-top: 1px solid #ddd; font-size: .8em; color: #777; word-break: break-all; }
      .obr-print-brand { margin-top: 1.4em; padding-top: .8em; border-top: 1px solid #ddd; display: flex; align-items: center; gap: 12px; break-inside: avoid; }
      .obr-print-brand .obr-qr { width: 72px; height: 72px; flex: 0 0 auto; }
      .obr-print-brand .obr-qr svg { width: 100%; height: 100%; display: block; }
      .obr-print-brand .obr-brand-name { font-weight: 700; font-size: .9em; color: #333; }
      .obr-print-brand .obr-brand-tagline { font-size: .8em; color: #555; margin-top: .15em; }
      .obr-print-brand .obr-brand-url { font-size: .75em; color: #888; margin-top: .15em; word-break: break-all; }`;
  }

  // Render a QR code for `text` as a self-contained SVG string (a white quiet-zone square + one
  // <path> of the dark modules). Pure + CSP-safe: the vendored qrcode-generator (qrcode.js, loaded
  // before this file) is array math only — no DOM, no eval — and SVG (not canvas) prints crisp with
  // no data-URL. Returns '' if the encoder is unavailable or the text won't fit any QR version.
  function qrSvg(text, opts) {
    opts = opts || {};
    const border = opts.border == null ? 2 : opts.border; // quiet-zone modules
    const dark = opts.dark || '#000', light = opts.light || '#fff';
    try {
      if (typeof qrcode !== 'function') return '';
      const qr = qrcode(0, opts.ecl || 'M'); // typeNumber 0 = auto-size to the shortest fit
      qr.addData(String(text));
      qr.make();
      const n = qr.getModuleCount(), dim = n + border * 2;
      let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) d += 'M' + (c + border) + ',' + (r + border) + 'h1v1h-1z';
      }
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" '
        + 'shape-rendering="crispEdges" role="img" aria-label="QR code">'
        + '<rect width="' + dim + '" height="' + dim + '" fill="' + light + '"/>'
        + '<path d="' + d + '" fill="' + dark + '"/></svg>';
    } catch (e) { return ''; }
  }
  OBR._qrSvg = qrSvg;
  function buildPrintDoc({ title, byline, content, fontStack, lineHeight, url, brand }) {
    const t = escapeHTML(title || '');
    // `brand.qrSvg` is our own generated markup (a fixed project URL, no user input), so it's
    // injected raw; the name/url text is escaped.
    let brandHtml = '';
    if (brand && brand.qrSvg) {
      brandHtml = '<div class="obr-print-brand"><div class="obr-qr">' + brand.qrSvg + '</div>'
        + '<div class="obr-brand-text"><div class="obr-brand-name">' + escapeHTML(brand.name || '') + '</div>'
        + (brand.tagline ? '<div class="obr-brand-tagline">' + escapeHTML(brand.tagline) + '</div>' : '')
        + (brand.url ? '<div class="obr-brand-url">' + escapeHTML(brand.url) + '</div>' : '')
        + '</div></div>';
    }
    return '<!doctype html><html><head><meta charset="utf-8">'
      + `<title>${t || OBR.t('readerPrintDefaultTitle')}</title><style>${printCSS({ fontStack, lineHeight })}</style></head>`
      + `<body><h1>${t}</h1>`
      + (byline ? `<div class="obr-print-byline">${escapeHTML(byline)}</div>` : '')
      + (content || `<p>${OBR.t('readerPrintNoArticle')}</p>`)
      + (url ? `<div class="obr-print-source">${escapeHTML(url)}</div>` : '')
      + brandHtml
      + '</body></html>';
  }
  OBR._buildPrintDoc = buildPrintDoc;

  // Marks the pictures printCSS fits on one sheet: every loaded one under STRIP_MIN_ASPECT. A
  // longer strip was made to scroll, and shrunk to one sheet it would be a sliver. A picture whose
  // size is unknown when print fires is left unmarked: sliced across sheets it is still readable.
  function markPrintFitPictures(doc) {
    doc.querySelectorAll('img').forEach((im) => {
      if (im.naturalWidth && im.naturalHeight < im.naturalWidth * STRIP_MIN_ASPECT) im.classList.add('obr-print-fit');
    });
  }

  // Pure: does the back-cover colophon FIT the last content spread's already-blank page, or
  // would its break-before push it onto a fresh spread whose facing page is blank? The
  // colophon takes the single column at index `contentColumns`; it opens a NEW spread exactly
  // when the content fills whole spreads — contentColumns is a multiple of pagesPerSpread. A
  // single-page layout (pagesPerSpread < 2) has no facing page to blank, so it always fits.
  // Exposed for a unit test: the parity is easy to get subtly wrong (the "546 words → blank
  // page" report was this returning true when it should be false).
  OBR._colophonFitsLastSpread = function (contentColumns, pagesPerSpread) {
    if (pagesPerSpread < 2) return true;
    return contentColumns % pagesPerSpread !== 0;
  };

  // Hand a clean print document to the browser's print dialog (which offers
  // "Save as PDF"). Renders into a hidden iframe so the page's own CSS and the
  // reader's screen-only column transform are entirely out of the picture.
  function printReader() {
    if (printing) return; // a print is already in flight; let the modal dialog finish first
    printing = true;
    const title = (lastArticle && (lastArticle.headingTitle || lastArticle.title)) || document.title;
    const byline = (lastArticle && lastArticle.byline) || '';
    const content = lastArticle && lastArticle.content ? lastArticle.content : '';
    // Full URL so the saved/printed copy links back to the exact article (query
    // included — unlike the Report mailto, this output never leaves the user's device
    // unless they choose to share it). Opt out via the printSourceUrl setting.
    let url = '';
    if (settings.printSourceUrl !== false) {
      try { url = location.href; } catch (e) { /* opaque origin */ }
    }
    // Optional "Open Book Reader" footer + QR to the store listing, so a shared PDF can lead a
    // reader back to the extension. Local + no new permission — the QR is drawn from a fixed URL.
    // A short wordmark reads cleaner in a footer than the full ASO store name (manifest name =
    // "Open Book — Reader View"); the brand is "Open Book Reader". The QR links to the store
    // listing; the visible line is for someone TYPING it off paper, so it shows the landing
    // site's host — the store item URL is a 32-letter opaque id, and the bare store domain
    // lands on the store's home page, not ours.
    let brand = null;
    if (settings.printBranding !== false) {
      brand = { name: 'Open Book Reader', tagline: OBR.t('readerPrintBrandTagline'),
        url: SITE_HOST, qrSvg: qrSvg(STORE_URL) };
    }

    const docHtml = buildPrintDoc({
      title, byline, content,
      fontStack: fontStack(settings), lineHeight: settings.lineHeight, url, brand,
    });

    // Render into an OFF-SCREEN (not 0x0 / visibility:hidden) iframe so the print
    // engine actually paints it, and write via about:blank document.write rather than
    // srcdoc: a srcdoc frame navigates to about:srcdoc, which strict-CSP sites (GitHub,
    // many news sites) block via frame-src — the frame loads empty and prints blank.
    // about:blank is the initial empty document and isn't frame-src-checked.
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'position:fixed; left:-10000px; top:0; width:820px; height:1160px; border:0; opacity:0;';
    document.documentElement.appendChild(iframe);

    const win = iframe.contentWindow;
    const doc = win && (iframe.contentDocument || win.document);

    // Chrome names a saved PDF after the TOP page's title and ignores the print iframe's, so a
    // tab titled "Article - Site" saves under that. Show the article's title while the dialog
    // is open, and put the page's back afterwards unless the page has retitled itself since.
    // Compare against what the tab read back (shownTitle), never the raw title: the getter
    // collapses whitespace, so a title with a double space would never match and stay put.
    let pageTitle = null, shownTitle = null;
    let done = false, timer = 0;
    const cleanup = () => {
      if (done) return;
      done = true; printing = false;
      clearTimeout(timer);
      if (pageTitle !== null && document.title === shownTitle) document.title = pageTitle;
      try { iframe.remove(); } catch (e) {}
    };
    if (!doc) { cleanup(); return; }
    doc.open();
    doc.write(docHtml);
    doc.close();

    // Belt-and-suspenders for strict style-src that would drop the inline <style>:
    // also adopt the same sheet in the iframe's own realm (Constructable Stylesheets
    // bypass CSP — the trick reader.js already uses for its Shadow DOM). Best-effort.
    try {
      const Sheet = win.CSSStyleSheet;
      if (Sheet && 'replaceSync' in Sheet.prototype) {
        const sheet = new Sheet();
        sheet.replaceSync(printCSS({ fontStack: fontStack(settings), lineHeight: settings.lineHeight }));
        doc.adoptedStyleSheets = [sheet];
      }
    } catch (e) { /* the inline <style> already covers the common case */ }

    const fire = () => {
      // afterprint fires when the dialog closes (including after Save as PDF) — that's the
      // primary cleanup. The timer is only a leak-guard for the rare case it never fires;
      // keep it long so it can't yank the iframe while a slow user is still in the dialog
      // (which would blank the preview / fail the save), and clear it once afterprint wins.
      try { win.addEventListener('afterprint', cleanup); } catch (e) {}
      timer = setTimeout(cleanup, 600000);
      try { markPrintFitPictures(doc); } catch (e) { /* unmarked pictures print at full size */ }
      if (title && document.title !== title) {
        pageTitle = document.title; document.title = title; shownTitle = document.title;
      }
      try { win.focus(); win.print(); } catch (e) { cleanup(); }
    };

    // A loading="lazy" picture (WordPress sets it on every content image) never loads in an
    // off-screen frame: the wait below would run out with it unloaded, and markPrintFitPictures
    // could not read its size. Every picture in the print is wanted, so all of them load now.
    Array.from(doc.images || []).forEach((im) => { if (im.loading === 'lazy') im.loading = 'eager'; });
    // Let images settle so figures aren't dropped, but cap the wait so a slow or
    // broken image can't hang the print.
    const pending = Array.from(doc.images || []).filter((im) => !im.complete);
    if (!pending.length) { fire(); return; }
    let left = pending.length, settled = false;
    const ready = () => { if (settled) return; settled = true; fire(); };
    const onOne = () => { if (--left <= 0) ready(); };
    pending.forEach((im) => { im.addEventListener('load', onOne); im.addEventListener('error', onOne); });
    setTimeout(ready, 2000);
  }
  OBR.printReader = printReader;

  /* ------------------------------------------------------------ save as Markdown */
  // Pure: the cleaned article as a Markdown document — YAML front matter, the title as an H1,
  // then the body converted by the vendored Turndown (turndown.js, loaded before this file).
  // Tables are KEPT as HTML: core Turndown has no table rule and flattens one into run-on
  // text, while GitHub / Obsidian render an inline HTML table. Front-matter values go through
  // JSON.stringify — a JSON string is a valid YAML double-quoted scalar, so a title holding
  // ':' or '"' needs no YAML escaper. Returns '' when the converter is not loaded.
  function buildMarkdown({ title, byline, content, url }) {
    if (typeof TurndownService !== 'function') return '';
    const td = new TurndownService({
      headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*',
    });
    td.keep(['table']);
    // A section stays a section: GitHub and Obsidian render <details> in Markdown, and the blank
    // line after each tag keeps the body between them Markdown. Open, as in the reader.
    td.addRule('details', { filter: 'details',
      replacement: (c, node) => '\n\n<details open>\n'
        + (Array.from(node.children).some((k) => k.nodeName === 'SUMMARY') ? '' : '\n') // no label: the blank line goes here
        + c.trim() + '\n\n</details>\n\n' });
    td.addRule('summary', { filter: 'summary',
      replacement: (c, node) => '<summary>' + escapeHTML(node.textContent.replace(/\s+/g, ' ').trim()) + '</summary>\n\n' });
    const oneLine = (v) => String(v || '').replace(/\s+/g, ' ').trim();
    const t = oneLine(title), by = oneLine(byline);
    const meta = [];
    if (t) meta.push('title: ' + JSON.stringify(t));
    if (by) meta.push('author: ' + JSON.stringify(by));
    if (url) meta.push('source: ' + JSON.stringify(url));
    const front = meta.length ? '---\n' + meta.join('\n') + '\n---\n\n' : '';
    const head = t ? '# ' + td.escape(t) + '\n\n' : '';
    let body = '';
    if (content) {
      const doc = new DOMParser().parseFromString(content, 'text/html'); // inert: nothing loads
      renumberHeadings(doc.body);
      body = td.turndown(doc.body);
    }
    return front + head + body + '\n';
  }

  // The title is the file's only H1, so the body's headings start at ## and skip no level: a page
  // that goes h1 title -> h3 sections, or h3 -> h5, would otherwise give the outline holes. The
  // levels keep their relative order; only the gaps close. (With all six levels present the
  // deepest two share ######: Markdown has six and the title takes one.)
  function renumberHeadings(root) {
    const hs = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const levels = Array.from(new Set(hs.map((h) => Number(h.tagName[1])))).sort((a, b) => a - b);
    hs.forEach((h) => {
      const lv = Math.min(6, 2 + levels.indexOf(Number(h.tagName[1])));
      if (lv === Number(h.tagName[1])) return;
      const n = root.ownerDocument.createElement('h' + lv);
      n.append(...Array.from(h.childNodes));
      h.replaceWith(n);
    });
  }
  OBR._buildMarkdown = buildMarkdown;

  // A download name from the title: control and path/reserved characters out, whitespace
  // collapsed, no leading or trailing dots, capped by code point so an astral character is
  // never split, and a name Windows keeps for a device (CON, NUL, COM1) marked as not one.
  function fileBase(title, max) {
    const clean = String(title || '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ');
    const base = Array.from(clean).slice(0, max).join('').replace(/^[.\s]+|[.\s]+$/g, '');
    return base.replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '$1_') || 'article';
  }
  const mdFilename = (title) => fileBase(title, 100) + '.md';
  OBR._mdFilename = mdFilename;

  // ⤓ Markdown: the article Print uses (lastArticle — set on every content path), saved as a
  // local .md file through the same detached-anchor download as the gallery's ZIP. The source
  // URL is always written: attribution is what a saved note is for, and printSourceUrl is
  // scoped to print. A deliberate download, so it is not behind skipPassiveWrite().
  function saveMarkdown() {
    const a = lastArticle;
    if (!a || !a.content) return;
    let url = '';
    try { url = location.href; } catch (e) { /* opaque origin */ }
    let md = '';
    try {
      md = buildMarkdown({ title: a.title || document.title, byline: a.byline, content: a.content, url });
    } catch (e) { console.warn('[OpenBookReader] Markdown conversion failed:', e); return; }
    if (!md) { console.warn('[OpenBookReader] Markdown export unavailable: turndown.js not loaded'); return; }
    OBR.saveBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), mdFilename(a.title || document.title));
  }

  /* ---------------------------------------------------------------- save as EPUB */
  // Android keeps a file name to 255 BYTES, and a Chinese character takes three.
  function epubFilename(title) {
    let n = 100;
    while (new TextEncoder().encode(fileBase(title, n)).length > 200) n--;
    return fileBase(title, n) + '.epub';
  }
  OBR._epubFilename = epubFilename;

  // The language the book declares, which picks its font and its line breaking on an e-reader. A
  // page's own tag is often left at its template's "en" over a Chinese article; the text decides.
  function bookLang(a) {
    const said = (a.lang || document.documentElement.lang || '').trim().replace(/_/g, '-'); // en_US is a common slip
    if (!cjkArticle || /^(zh|ja|yue|ko)\b/i.test(said)) return said;
    // Japanese has far more than one kana to four Han characters; a Chinese text may quote a word
    // of it, or put the Japanese middle dot in a foreign name.
    const count = (re) => (a.textContent.match(re) || []).length;
    return count(/[\u3041-\u30fa]/g) * 4 > count(/[\u4e00-\u9fff]/g) ? 'ja' : 'zh';
  }

  // ⤓ EPUB: the article Print and Markdown use, as an e-book with its pictures inside (epub.js).
  // The pictures are the one part that can go wrong, and none of it stops the book: a "no" to the
  // access prompt, a site that refuses, a broken file each leave the picture's words in its place,
  // and the pill says how many. After a "no" every picture is still asked for: the worker answers
  // for each site by itself, so one that already had access gives its pictures anyway.
  //
  // One book at a time. Closing the reader lets go of the one being made, so the button works at
  // the next open: that book is still saved when it is ready, unless another was started by then.
  let savingEpub = null; // the book the button waits for
  let lastEpub = null;   // the newest one started
  async function saveEpub() {
    const a = lastArticle;
    if (!a || !a.content || savingEpub) return;
    const run = savingEpub = lastEpub = {};
    const say = (text) => { if (savingEpub === run) showStatus(text, []); };
    // Read now: the page and the reader may move on meanwhile.
    const url = location.href, lang = bookLang(a);
    // Read from the right when most of the text is, not for one quoted line. An article with no
    // paragraphs, a list say, goes by its own direction.
    const sides = { ltr: 0, rtl: 0 }, side = (el) => getComputedStyle(el).direction;
    pagesEl.querySelectorAll('.obr-content p').forEach((p) => { sides[side(p)] += p.textContent.length; });
    if (!sides.ltr && !sides.rtl) sides[side(pagesEl.querySelector('.obr-content'))]++;
    const rtl = sides.rtl > sides.ltr;
    try {
      const doc = new DOMParser().parseFromString(a.content, 'text/html'); // inert: nothing loads
      renumberHeadings(doc.body);
      doc.querySelectorAll('img').forEach((img) => { if (placeholderOnly(img)) img.remove(); }); // as on screen
      const pics = OBR._epubPictures(doc.body);
      const urls = Array.from(new Set(pics.flatMap((p) => p.outside || p.url))).filter(Boolean);
      const alone = new Set(pics.map((p) => p.url)), layers = new Set(pics.flatMap((p) => p.outside || []));
      const files = new Map(), got = new Map();
      let tried = 0;
      const progress = () => say(OBR.t('readerEpubProgress', [String(tried), String(urls.length)]));
      const use = async (bytes, url) => {
        try {
          if (layers.has(url)) got.set(url, bytes); // as it came: only the finished drawing is encoded
          if (alone.has(url)) files.set(url, await OBR._epubImage(bytes));
        } finally { tried++; progress(); }
      };
      if (urls.length) {
        progress();
        await OBR.askForPictures(urls, () => say(OBR.t('galleryWaitingPermission')));
        await OBR.fetchPictures(urls, use);
      }
      const pictures = new Map(pics.map((p) => [p.el, files.get(p.url) || null]));
      for (const p of pics) {
        if (p.draw && p.outside.every((u) => got.has(u))) try { pictures.set(p.el, await p.draw(got)); } catch (e) { /* missing */ }
      }
      if (lastEpub !== run) return;
      const shown = pics.filter((p) => p.el.isConnected); // without the drawings that only held a space open
      const missing = shown.filter((p) => !pictures.get(p.el)).length;
      const title = a.headingTitle || a.title || document.title;
      const book = OBR._buildEpub({
        title, byline: a.byline, url, lang, rtl, body: doc.body, pictures, missing: OBR.t('readerEpubNoPicture'),
      });
      OBR.saveBlob(new Blob([book], { type: 'application/epub+zip' }), epubFilename(title));
      flashStatus(missing ? OBR.t('readerEpubMissing', [String(missing), String(shown.length)]) : OBR.t('readerEpubSaved'));
    } catch (e) {
      console.warn('[OpenBookReader] EPUB export failed:', e);
      if (lastEpub === run) flashStatus(OBR.t('readerEpubFailed'));
    } finally { if (savingEpub === run) savingEpub = null; }
  }

  /* ---------------------------------------------------------------- extract */
  // Forums and image boards often defer the real image URL into a non-standard
  // attribute and leave src empty or pointing at a placeholder / anti-adblock
  // decoy. Readability does copy an image-looking attribute into src, but it
  // takes the LAST match — and some pages carry a decoy URL beside the real one
  // (e.g. an "adblock" trap), so the genuine image can be lost and the now-empty
  // post cleaned away as low-content.
  //
  // We don't know the attribute name up front, so don't hardcode one: scan every
  // attribute for a value that looks like an image URL (OBR.attrImageUrl, shared with the
  // gallery so both modes recover the same pictures). No attribute names or site domains
  // are baked in — this generalizes across data-src / data-original / data-echo / custom names.
  const IMG_URL = OBR.IMAGE_URL_RE;
  const DECOY_URL = OBR.DECOY_URL_RE;
  const realSrcset = OBR.realSrcset;

  // The lazy-loading conventions: an attribute under one of these names holds the real URL
  // whatever it looks like, so a CDN URL with no file extension (/img/123?w=800) still counts.
  const LAZY_ATTRS = OBR.LAZY_IMAGE_ATTRS;
  const LAZY_SRCSET_ATTRS = OBR.LAZY_IMAGE_SRCSET_ATTRS;
  const absUrl = (u) => { try { return new URL(u, document.baseURI).href; } catch (e) { return u; } };

  function hydrateLazyImages(doc) {
    doc.querySelectorAll('img').forEach((img) => {
      const cur = (img.getAttribute('src') || '').trim();
      if (cur && !DECOY_URL.test(cur)) {
        // Already showing a real picture. When the lazy library has loaded it (src is what it
        // copies in: a LAZY_ATTRS value or a lazy srcset candidate), drop the class's lazy tokens:
        // Readability's lazy pass would otherwise rewrite the src of any class="lazy" picture from
        // its other image-URL attributes, last one winning, and show a thumbnail or a placeholder.
        // Any OTHER data-* holding the same URL proves nothing — a not-yet-loaded picture often
        // mirrors its low-quality src in data-lowsrc — so it keeps the tokens and the upgrade.
        if (/lazy/i.test(img.className)) {
          const here = absUrl(cur);
          const loaded = OBR.lazyImageUrls(img).some((u) => absUrl(u) === here);
          if (loaded) {
            img.className = img.className.split(/\s+/).filter((c) => !/lazy/i.test(c)).join(' ');
            // The lazy pass would also have copied a lazy srcset in; keep that half of it.
            if (!img.getAttribute('srcset')) {
              const lazySet = LAZY_SRCSET_ATTRS.map((n) => img.getAttribute(n)).find((v) => realSrcset(v));
              if (lazySet) img.setAttribute('srcset', lazySet);
            }
          }
        }
        return;
      }
      // 1) the image's own srcset, then a sibling <source srcset> in an enclosing <picture>.
      //    A placeholder candidate is no rescue: it would stop every later step from running.
      // 2) any other attribute holding a bare image URL (data-src / data-original / ...).
      let rescued = OBR.srcsetImageUrl(img) || OBR.attrImageUrl(img);
      // 3) a lazy-convention attribute, whatever its URL looks like.
      if (!rescued) for (const name of LAZY_ATTRS) {
        const v = (img.getAttribute(name) || '').trim();
        if (/^\S+$/.test(v) && /[/.]/.test(v) && !DECOY_URL.test(v)) { rescued = v; break; }
      }
      if (!rescued) for (const name of LAZY_SRCSET_ATTRS) {
        rescued = realSrcset(img.getAttribute(name));
        if (rescued) break;
      }
      if (rescued) img.setAttribute('src', rescued);
    });
  }

  // An extracted picture with only a placeholder/empty src and no way to render (no srcset with a
  // real candidate, not inside a <picture>): the render pass drops it, and the pick log counts it
  // as lost, not kept. A srcset of placeholders alone would render as a blank box.
  function placeholderOnly(img) {
    const s = (img.getAttribute('src') || '').trim();
    return !((s && !DECOY_URL.test(s)) || realSrcset(img.getAttribute('srcset')) || img.closest('picture'));
  }

  // Headings carry page chrome that is not part of their text: a permalink glyph or icon link
  // inside the heading (¶ on Sphinx docs, an SVG anchor on React docs), a self-link wrapping the
  // whole heading text (MDN, mdBook, many blogs), and a short link-only sibling beside the heading
  // in its own wrapper (Wikipedia's [edit], GitHub's anchor icon). Readability scores such a
  // wrapper as link-heavy boilerplate and drops the heading WITH it — 14 of 16 section headings
  // on a Wikipedia article — and what survives shows the glyph as stray text in the reader and
  // as [¶](#…) in Markdown. Runs on the clone before parsing, on every content path. Narrow on
  // purpose: only in-page (#) links inside a heading are touched, and a sibling goes only when
  // it is the heading's ONE companion in its wrapper, comes right after it, is short, link-only
  // and media-free, AND carries a chrome signal — bracketed like MediaWiki's [edit] (localized
  // wikis keep the brackets), or nothing but text-less in-page anchors (an icon permalink). A
  // byline, a lone "Download" or "See also" link, a breadcrumb: none of those has the signal.
  const PERMALINK_TEXT = /^[\s¶§#🔗⚓\uFE0F]*$/u;
  const squash = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  function isLinkChrome(el) {
    if (/^H[1-6]$/.test(el.tagName) || el.matches('img, picture, video, iframe, canvas')) return false;
    if (el.querySelector('img, picture, video, iframe, canvas, h1, h2, h3, h4, h5, h6')) return false;
    const links = el.matches('a[href]') ? [el] : Array.from(el.querySelectorAll('a[href]'));
    const text = squash(el);
    if (!links.length || text.length > 24) return false;
    let rest = text;
    links.forEach((a) => { rest = rest.replace(squash(a), ''); });
    if (!/^[\s[\]()|·•:,–—-]*$/.test(rest)) return false; // words outside the links: content
    const bracketed = /^\[.*\]$/.test(text);
    const anchorsOnly = links.every((a) => (a.getAttribute('href') || '').charAt(0) === '#' && PERMALINK_TEXT.test(squash(a)));
    return bracketed || anchorsOnly;
  }
  function stripHeadingChrome(root) {
    root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
      const whole = squash(h);
      h.querySelectorAll('a[href^="#"]').forEach((a) => {
        const t = squash(a);
        if (PERMALINK_TEXT.test(t) && !a.querySelector('img, picture, video')) a.remove();
        else if (t && t === whole) a.replaceWith(...Array.from(a.childNodes));
      });
      // Edit and anchor links FOLLOW their heading; a short link row before it is a breadcrumb.
      const wrap = h.parentElement;
      const others = wrap ? Array.from(wrap.children).filter((c) => c !== h) : [];
      if (others.length === 1 && others[0] === h.nextElementSibling && isLinkChrome(others[0])) others[0].remove();
    });
  }
  OBR._stripHeadingChrome = stripHeadingChrome;

  // Distinct content-image URLs under a DOM scope / in a fragment of HTML, used
  // to compare how many of the page's images each extraction pass preserved.
  function imageUrlSet(scope) {
    const s = new Set();
    scope.querySelectorAll('img').forEach((img) => {
      const u = img.getAttribute('src');
      if (u && IMG_URL.test(u)) s.add(u);
    });
    return s;
  }
  function imageUrlSetFromHtml(html) {
    return imageUrlSet(new DOMParser().parseFromString(html, 'text/html'));
  }

  /** Whether the children of a <details> hold nothing to read or look at besides its label. */
  function labelAlone(children) {
    const MEDIA = 'img, picture, video, audio, svg, canvas, table, math, object, embed';
    return !children.some((n) => n.nodeName !== 'SUMMARY' && ((n.nodeType === 3 && n.textContent.trim())
      || (n.nodeType === 1 && (n.textContent.trim() || n.matches(MEDIA) || n.querySelector(MEDIA)))));
  }

  // Strip live-script + embedded-chrome vectors from an extracted-content HTML string: <script>/
  // <style>/<noscript>/<iframe>/<form>, every inline on* handler, and javascript: URLs. <iframe>
  // (cross-origin framing / clickjacking inside the trusted reader overlay) and <form> (a phishing
  // surface rendered in the overlay chrome) are dropped wholesale — no article content needs them.
  // Vendored Readability is NOT
  // a sanitizer (it keeps e.g. <img onerror>), and we inject content via innerHTML into the
  // reader's Shadow DOM and the print iframe — so EVERY content path (Readability and the
  // rawFallback) runs through this, making the "no live handlers" trust model actually true.
  // innerHTML never executes <script> or fires handlers on insertion; we remove on* before any
  // later event (e.g. an <img onerror> after hydrateLazyImages rewrites its src) can fire.
  function cleanContentDocument(html) {
    // Mandatory cleanup must finish before any markup is returned. Extraction
    // handles a failure here just like a failed parse, including for raw picks.
    const doc = new DOMParser().parseFromString(html || '', 'text/html');
    doc.querySelectorAll('script, style, noscript, iframe, form').forEach((n) => n.remove());
    doc.querySelectorAll('*').forEach((n) => {
      for (const a of Array.from(n.attributes)) {
        const name = a.name.toLowerCase();
        // srcdoc carries inline HTML that an <iframe> runs in THIS page's origin —
        // a path our <script>/on* stripping never sees. <iframe> itself is now removed
        // wholesale above, so this is belt-and-suspenders for any stray srcdoc carrier;
        // src-based media embeds (<video>/<audio>) still work.
        if (name.startsWith('on') || name === 'srcdoc') n.removeAttribute(a.name);
        else if (name === 'href' || name === 'src' || name === 'xlink:href'
          || name === 'action' || name === 'formaction') { // form*action can also carry javascript:
          // Browsers strip leading C0-control/space AND every embedded TAB/LF/CR before
          // resolving a URL scheme, so "java\tscript:", "\x01javascript:", "javascript\r:"
          // all execute despite a bare /^\s*javascript:/ check (\s misses C0 controls and
          // mid-scheme chars). Normalize the same way before testing.
          const v = a.value.replace(/[\u0000-\u0020]+/g, '');
          if (/^javascript:/i.test(v)) n.removeAttribute(a.name);
        }
      }
    });
    return doc;
  }

  function sanitizeContentHTML(html, barred = []) {
    const doc = cleanContentDocument(html);
    try {
      // Readability renames a section it appends beside the main text to <div>
      // (ALTER_TO_DIV_EXCEPTIONS), which strands its <summary> as a plain line and drops that
      // level from the outline. A <summary> is only valid inside <details>, so a div led by one
      // was a section: make it one again.
      doc.querySelectorAll('summary').forEach((s) => {
        const p = s.parentElement;
        if (!p || p === doc.body || p.tagName === 'DETAILS' || p.firstElementChild !== s) return;
        const d = doc.createElement('details');
        for (const a of Array.from(p.attributes)) d.setAttribute(a.name, a.value);
        while (p.firstChild) d.appendChild(p.firstChild);
        p.replaceWith(d);
      });
      // A section that only held a widget (a notes box: its <form> is gone above) would open onto
      // nothing, a label over an empty space. Drop it; innermost first, so a section left holding
      // only empty ones goes too.
      Array.from(doc.querySelectorAll('details')).reverse().forEach((d) => {
        if (labelAlone(Array.from(d.childNodes))) d.remove();
      });
      // Then open them all: a book hides no text, a closed section would be flipped past unseen,
      // and print would leave it out. reader.style.js keeps each level labelled and indented.
      doc.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
      settleEmphasis(doc);
      settleBars(doc, barred);
      return doc.body.innerHTML;
    } catch (e) {
      // A failed move can strand text in a detached node. Rebuild only on
      // failure, with mandatory cleanup and without the formatting passes.
      console.warn('[OpenBookReader] article formatting failed:', e);
      return cleanContentDocument(html).body.innerHTML;
    }
  }

  // A theme can tag the post body itself with where its share buttons go: the JNews WordPress
  // theme sets class="entry-content no-share" on every post, or "with-share" when its floating
  // share bar is on. Readability's share-widget rule matches the word "share" in either and
  // drops the block whenever it holds under 500 characters of text, which every picture post
  // does. That rule runs in both parses, so the image rescue below cannot bring the block back.
  // Only those two exact tokens leave the clone before parsing: a longer name such as
  // with-share-buttons is what a real share bar is called, and the share bar inside the body
  // keeps its own classes for Readability to judge.
  const SHARE_MODIFIER = /^(no|with)-share$/i;
  function stripShareModifiers(base) {
    base.querySelectorAll('[class]').forEach((n) => {
      const drop = Array.from(n.classList).filter((c) => SHARE_MODIFIER.test(c));
      if (drop.length) n.classList.remove(...drop);
    });
  }

  // Tags that sit inside a line of text. Any other tag starts a block of its own.
  const INLINE_TAGS = new Set(['A', 'ABBR', 'ACRONYM', 'B', 'BDI', 'BDO', 'BIG', 'CITE', 'CODE', 'DATA', 'DEL', 'DFN',
    'EM', 'FONT', 'I', 'INS', 'KBD', 'LABEL', 'MARK', 'NOBR', 'OUTPUT', 'Q', 'RB', 'RP', 'RT', 'RUBY', 'S', 'SAMP',
    'SLOT', 'SMALL', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'VAR', 'WBR']);

  /* Bold, italic and underline that a page sets with an inline style. Readability removes every
   * style attribute, so `<span style="font-weight:bold">` would arrive as plain text. Kept in two
   * halves around the parse: markEmphasis notes on the clone which text is styled, and
   * settleEmphasis turns the notes into <strong>, <em> and <u> in the finished article, where
   * print and the Markdown export find them too.
   *
   * A note is a data attribute, never a tag: Readability scores tags and class names, so noting
   * changes nothing it decides. It holds the element's whole state, the letters of "biu" that
   * apply, and goes on every element that differs from its parent and on every styled block, since
   * Readability drops wrappers. The attribute's NAME is numbered in document order because
   * Readability copies a wrapper's attributes over those of the child that replaces it: the
   * highest number is the innermost, and wins. */
  const EM_NOTE = 'data-obr-em-';
  function styledState(el, up) {
    const { fontWeight: w, fontStyle: f, textDecorationLine: d } = el.style;
    const on = (key, set, unset) => (set || (!unset && up.includes(key)) ? key : '');
    return on('b', /^bold/.test(w) || Number(w) >= 600, /^(normal|lighter|initial|\d)/.test(w))
      + on('i', /^(italic|oblique)/.test(f), /^(normal|initial)/.test(f))
      + on('u', /underline/.test(d), false); // an outer underline runs under everything inside it
  }
  function markEmphasis(scope) {
    if (!scope.querySelector('[style]')) return;
    const state = new Map();
    let n = 0;
    scope.querySelectorAll('*').forEach((el) => {
      const up = state.get(el.parentElement) || '';
      // A style on the link itself is the page's link look, and links keep the reader's own.
      const own = el.style && el.hasAttribute('style') && el.tagName !== 'A' ? styledState(el, up) : up;
      if (own) state.set(el, own);
      if (own !== up || (own && !INLINE_TAGS.has(el.tagName))) el.setAttribute(EM_NOTE + n++, own);
    });
  }

  // What each kind becomes, the tags that already say it, and where it is never added: a heading
  // is bold as it stands, a link has its own underline.
  const EM_KINDS = [
    { key: 'b', tag: 'strong', same: 'strong, b', never: 'h1, h2, h3, h4, h5, h6, th' },
    { key: 'i', tag: 'em', same: 'em, i', never: '' },
    { key: 'u', tag: 'u', same: 'u, ins', never: 'a[href]' },
  ];
  const EM_OUTSIDE = 'pre, svg, math'; // colouring and drawing, not emphasis
  const inkOf = (text) => text.replace(/\s+/g, '').length;

  function settleEmphasis(doc) {
    const state = new Map();
    doc.body.querySelectorAll('*').forEach((el) => {
      let own = state.get(el.parentElement) || '', last = -1;
      for (const a of Array.from(el.attributes)) {
        if (!a.name.startsWith(EM_NOTE)) continue;
        const n = Number(a.name.slice(EM_NOTE.length));
        if (n > last) { last = n; own = a.value; }
        el.removeAttribute(a.name);
      }
      if (own) state.set(el, own);
    });
    if (state.size) EM_KINDS.forEach((kind) => settleKind(doc, state, kind));
  }

  function settleKind(doc, state, { key, tag, same, never }) {
    const styled = (el) => (state.get(el) || '').includes(key);
    const inkStyled = (scope) => {
      const w = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let on = 0, all = 0;
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        const ink = inkOf(t.data);
        all += ink;
        if (styled(t.parentElement)) on += ink;
      }
      return { on: on, all: all };
    };
    // A style on most of the article, or on a whole heading, is the page's base look.
    const whole = inkStyled(doc.body);
    if (!whole.on || whole.on * 2 > whole.all) return;
    const base = new Set(Array.from(doc.body.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter((h) => {
      const ink = inkStyled(h);
      return ink.on === ink.all;
    }));

    // 'on' styled text · 'same' text already in one of the tags · 'blank' no text · 'off' any
    // other text · 'split' a block, a line break or a mixture: looked into, never wrapped whole.
    const seen = new Map();
    const sort = (node) => {
      if (!seen.has(node)) seen.set(node, sortNew(node));
      return seen.get(node);
    };
    const sortNew = (node) => {
      if (node.nodeType === 3) return !node.data.trim() ? 'blank' : styled(node.parentElement) ? 'on' : 'off';
      if (node.nodeType !== 1) return 'blank';
      if (base.has(node) || node.matches(EM_OUTSIDE) || (never && node.matches(never))) return 'off';
      if (node.matches('code, kbd, samp')) return styled(node) ? 'on' : 'off'; // whole: no tag inside code
      const kinds = new Set(Array.from(node.childNodes, sort));
      if (!INLINE_TAGS.has(node.tagName)) return 'split';
      kinds.delete('blank');
      if (!kinds.size) return 'blank';
      if (kinds.has('split')) return 'split';
      if (node.matches(same)) return 'same';
      if (kinds.has('off')) return kinds.size === 1 ? 'off' : 'split';
      return kinds.has('on') ? 'on' : 'same';
    };
    // One tag around each run of neighbours, taking in any that already carry the tag: two side
    // by side would reach the Markdown export as `**one****two**`, which no viewer reads as bold.
    const wrapRuns = (el) => {
      let run = [];
      const flush = () => {
        while (run.length && sort(run[run.length - 1]) === 'blank') run.pop();
        if (run.some((c) => sort(c) === 'on')) {
          const box = doc.createElement(tag);
          run[0].before(box);
          box.append(...run);
          box.querySelectorAll(same).forEach((s) => {
            if (s.id) return; // a link may point at it
            // A plain span in its place still says what else the tag was: underlined, slanted.
            const plain = doc.createElement('span');
            state.set(plain, state.get(s));
            s.replaceWith(plain);
            plain.append(...s.childNodes);
          });
          state.set(box, state.get(el));
        }
        run = [];
      };
      Array.from(el.childNodes).forEach((c) => {
        const is = sort(c);
        if (is === 'on' || is === 'same' || (is === 'blank' && run.length)) { run.push(c); return; }
        flush();
        if (is === 'split' && !c.matches(same)) wrapRuns(c);
      });
      flush();
    };
    wrapRuns(doc.body);
  }

  /* A quote that a page draws only as a bar down the left of some paragraphs, with an inline style
   * on a plain box and no <blockquote>. Readability removes the style, and it renames, splits and
   * unwraps boxes as it goes. Nothing is changed or noted for it beforehand, because a box in another
   * shape can cost the article the text around it: barredQuotes only reads, before the parse, the
   * text of the barred boxes that look like quotes, and settleBars finds that text in the finished
   * article and puts a <blockquote> round the blocks that hold it. */
  function sideDrawn(style, side) {
    const line = style[`border${side}Style`], colour = style[`border${side}Color`];
    return /^(solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(line)
      && parseFloat(style[`border${side}Width`]) !== 0 // 'medium', the width of a bare `solid`, is drawn
      && !/^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(colour);
  }
  const bareText = (text) => text.replace(/\s+/g, '');
  // The element right beside this one, or null when words stand between them.
  function beside(el, way) {
    let n = el[way];
    while (n && (n.nodeType === 8 || n.nodeName === 'BR' || (n.nodeType === 3 && !n.data.trim()))) n = n[way];
    return n;
  }
  /** The text, without white space, of each quote in `scope` that only a left bar marks. Boxes one
   *  after the other with the same bar are one quote, on a page that draws it line by line; with
   *  another bar the first may be the title over a quote. */
  function barredQuotes(scope) {
    const bars = new Map(); // barred box -> how its bar looks
    scope.querySelectorAll('[style*="border" i]').forEach((el) => {
      const { style } = el;
      if (!el.matches('div, section, p') || !sideDrawn(style, 'Left')
        || ['Top', 'Right', 'Bottom'].some((side) => sideDrawn(style, side))) return;
      bars.set(el, [style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor].join(' '));
    });
    const quotes = [];
    for (const [first, bar] of bars) {
      if (bars.get(beside(first, 'previousSibling')) === bar) continue;
      const run = [];
      for (let el = first; bars.get(el) === bar; el = beside(el, 'nextSibling')) run.push(el);
      const text = quoteText(run);
      if (text) quotes.push(text);
    }
    if (!quotes.length) return quotes; // nearly every page
    // Counted on the whole page: the barred copy may be in what the parse drops (a reader comment).
    const places = placesOf(scope.nodeType === 9 ? scope.body : scope, quotes);
    return quotes.filter((text) => places.has(text));
  }

  // Pages draw the same bar beside a section title, a listing and a menu of links, so boxes are a
  // quote only when lines of prose are most of what they hold. A title is told from a short quote by
  // its lines: it takes three at most (a number, the title, its translation) and none of them is a
  // sentence. A full stop alone does not make one: "3.", "IV." and "Chapter 3." have it too, so after
  // anything but a small letter it takes three words.
  const BAR_NEVER = 'h1, h2, h3, h4, h5, h6, pre, table, blockquote'; // not around it, not inside
  const BAR_NOT_PROSE = 'code, kbd, samp, ul, ol, dl, a[href], sup, figcaption';
  const BAR_LINES = 4, BAR_WORDS = 40; // either is more than a title has; a Chinese character is a word
  const SENTENCE = /(。|\p{Ll}\.|\S\s+\S+\s+\S*[^\s.]\.)["'”’」』）)]*$/u;
  function quoteText(run) {
    if (run[0].closest(BAR_NEVER + ', summary, figcaption') || run.some((el) => el.querySelector(BAR_NEVER))) return '';
    const box = run[0].ownerDocument.createElement('div');
    box.append(...run.map((el) => el.cloneNode(true)));
    box.querySelectorAll('script, style, noscript, template').forEach((n) => n.remove()); // never in the article
    const text = bareText(box.textContent);
    box.querySelectorAll(BAR_NOT_PROSE).forEach((n) => n.remove());
    box.querySelectorAll('br').forEach((n) => n.replaceWith('\0'));
    box.querySelectorAll('p, div, section').forEach((n) => { n.before('\0'); n.after('\0'); });
    const lines = box.textContent.split('\0').map((t) => t.trim()).filter(Boolean);
    if (inkOf(lines.join('')) * 2 < text.length) return '';
    return lines.length >= BAR_LINES || countWords(lines.join(' ')) >= BAR_WORDS || lines.some((t) => SENTENCE.test(t)) ? text : '';
  }

  const QUOTE_HOLDERS = 'body, div, section, article, main, details, figure, li, dd';
  /** The blocks in `root`, side by side, that hold `text` and no other word, given its first and last
   *  text nodes. The innermost ones: a box further out may hold a picture that is not the quote's. But
   *  never a label or a caption without the section or figure it belongs to. */
  function blocksHolding(root, first, last, text) {
    for (let a = first, b = last; a && b && a !== root; a = b = a.parentNode) {
      while (!a.parentNode.contains(b)) a = a.parentNode;
      while (b.parentNode !== a.parentNode) b = b.parentNode;
      const run = [a];
      for (let n = a; n !== b;) if ((n = n.nextSibling).nodeType !== 8) run.push(n); // no comments: they have text too
      if (bareText(run.map((n) => n.textContent).join('')) !== text) return null;
      if (a.parentNode.matches(QUOTE_HOLDERS)
        && run.every((n) => (n.nodeType === 1 ? !INLINE_TAGS.has(n.tagName) && !n.matches('summary, figcaption') : !n.data.trim()))) {
        return a.parentNode.closest(BAR_NEVER) || run.some((n) => n.nodeType === 1 && (n.matches(BAR_NEVER) || n.querySelector(BAR_NEVER))) ? null : run;
      }
    }
    return null;
  }
  /** For each of `texts`, the runs of blocks in `root` that hold it. A text in more places than the page
   *  has bars for is left out: one of them is the author's own paragraph. */
  function placesOf(root, texts) {
    const starts = new Map(), ends = new Map(); // place in the article's text -> the text node there
    let all = '';
    for (let walk = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT), n; (n = walk.nextNode());) {
      const text = bareText(n.data);
      if (!text) continue;
      starts.set(all.length, n);
      all += text;
      ends.set(all.length, n);
    }
    const places = new Map();
    for (const text of new Set(texts)) {
      const runs = [];
      for (let at = all.indexOf(text); at >= 0; at = all.indexOf(text, at + 1)) {
        const run = blocksHolding(root, starts.get(at), ends.get(at + text.length), text);
        if (run) runs.push(run);
      }
      if (runs.length <= texts.filter((t) => t === text).length) places.set(text, runs);
    }
    return places;
  }
  function settleBars(doc, quotes) {
    if (!quotes.length) return;
    const all = inkOf(doc.body.textContent), found = [];
    placesOf(doc.body, quotes).forEach((runs, text) => {
      if (text.length * 2 > all) return; // a column of the article, or the box the user picked
      found.push(...runs.map((run) => ({ run, size: text.length })));
    });
    // The longest first, so that a bar inside a quote adds no second one.
    const kept = [];
    for (const q of found.sort((a, b) => b.size - a.size)) {
      if (!kept.some((k) => k.run.some((n) => n.contains(q.run[0])))) kept.push(q);
    }
    // Bars down most of the article are how the page looks, whether on one box or on many.
    if (kept.reduce((sum, q) => sum + q.size, 0) * 2 > all) return;
    for (const { run } of kept) {
      const quote = doc.createElement('blockquote');
      run[0].before(quote);
      quote.append(...run);
    }
  }

  /* ---------------------------------------------- pieces left out (⊘ Remove)
   * What to leave out of an article, in `cuts`: the site's saved rules as { rule } (settings.js,
   * "pieces removed from articles"), and pieces chosen for this open alone as { el }, the element
   * on the page. readPage reads the page ONCE and whole; leaveOut takes the pieces out of that
   * copy, from the whole of it again each time `cuts` changes. So a rule never changes what
   * Readability chooses, and a page that has since dropped or redrawn its text loses nothing here.
   * While the page is read, every element of the copy notes the live one it came from, which is
   * what a box rule is matched on. How a paragraph begins is matched on the result, where text
   * split only by <br> has become paragraphs. A selection is read as selected: it passes neither. */
  const AT = 'data-obr-at', LOOSE = 'data-obr-loose', CUT = 'data-obr-cut';
  let readFrom = null; // while the page is being read: its live elements, by the number AT gives

  function readPage(read, list = cuts) {
    const els = readFrom = [];
    let article;
    try { article = read(); } finally { readFrom = null; }
    if (!article || !article.content) return article;
    article.whole = new DOMParser().parseFromString(article.content, 'text/html').body;
    article.els = els;
    return leaveOut(article, list);
  }

  // Notes in `to`, a copy of `from`, what each element is a copy of. By position: a copy keeps the
  // order. A copy of copies (a saved pick of several blocks) has its notes already.
  function noteCopy(from, to) {
    if (!readFrom) return to;
    const note = (el, copy) => { if (copy && !copy.hasAttribute(AT)) copy.setAttribute(AT, readFrom.push(el) - 1); };
    const copies = to.querySelectorAll('*');
    if (to.nodeType === 1 && from.isConnected) note(from, to);
    from.querySelectorAll('*').forEach((el, i) => note(el, copies[i]));
    return to;
  }
  // Readability puts the loose text of a <div> in a new <p> and can then drop the <div>, and the
  // note with it. So the text carries the note too, in a <span> that leaveOut takes away again.
  function noteLooseText(base) {
    if (!readFrom || !base.body) return;
    const walk = base.createTreeWalker(base.body, NodeFilter.SHOW_TEXT), loose = [];
    while (walk.nextNode()) if (walk.currentNode.parentElement.tagName === 'DIV' && walk.currentNode.data.trim()) loose.push(walk.currentNode);
    loose.forEach((n) => {
      const span = base.createElement('span');
      span.setAttribute(AT, n.parentElement.getAttribute(AT));
      span.setAttribute(LOOSE, '');
      n.replaceWith(span);
      span.append(n);
    });
  }

  // The innermost boxes of text, which is what "a paragraph" means to a wording rule.
  const TEXT_BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, figcaption, pre, div, section, aside';
  const isTextBlock = (el) => el.matches(TEXT_BLOCKS) && !el.querySelector(TEXT_BLOCKS) && !!lineOf(el);
  const textBlocks = (root) => Array.from(root.querySelectorAll(TEXT_BLOCKS)).filter(isTextBlock);
  // The text of an element of the page as an article would hold it: no script, style or <noscript>.
  function lineOf(el) {
    if (!el.querySelector('script, style, noscript')) return squash(el);
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = '';
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest('script, style, noscript')) text += walk.currentNode.data;
    return text.replace(/\s+/g, ' ').trim();
  }
  // Whole words only, in a script that puts spaces between them: "Ad" is not the start of "Adam".
  const SPACED = /(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])[\p{L}\p{N}]/u;
  const beginsWith = (line, words) => !!words && line.startsWith(words)
    && !(SPACED.test(words.slice(-1)) && SPACED.test(line.charAt(words.length)));

  const HOLDS = 'img, picture, svg, video, audio, canvas, math, object, embed, hr';
  const isEmpty = (el) => !el.textContent.trim() && !el.querySelector(HOLDS);

  // Does `box` hold the words of `by` (OBR.boxRule): as its whole text, or as the first of several paragraphs?
  function says(box, { words, cut, more }) {
    if (!lineOf(box).startsWith(words)) return false;
    const lines = textBlocks(box), line = lineOf(more && lines.length ? lines[0] : box);
    return (lines.length > 1) === more && (cut ? beginsWith(line, words) : line === words);
  }
  // The box on the page that `cut` takes and that `el` is in, or null: the outermost that matches. With
  // words, the one that says them. What holds the whole story can begin with them too, when the box comes
  // first in it, so a box round another that says them is not the one.
  function boxTaken(cut, by, el, seen) {
    if (cut.el) return cut.el.contains(el) ? cut.el : null;
    let box = null;
    for (let up = el.closest(by.sel); up; up = up.parentElement && up.parentElement.closest(by.sel)) {
      if (!by.words) { box = up; continue; }
      if (!seen.has(up)) seen.set(up, says(up, by) && !Array.from(up.querySelectorAll(by.sel)).some((b) => says(b, by)));
      if (seen.get(up)) return up;
    }
    return box;
  }

  // An article like `article`, made afresh from the whole read with `list` left out. `content` is
  // what is read, printed and exported; `cut` lists the pieces; `full` keeps them, marked, for "Show
  // what was removed"; `kept` is the text left. `textContent` stays that of the whole read, which
  // wholeExtractionSuspect judges.
  function leaveOut(article, list) {
    if (!article || !article.whole) return article;
    const body = article.whole.cloneNode(true);
    const notes = Array.from(body.querySelectorAll('[' + AT + ']'), (n) => [n, article.els[n.getAttribute(AT)]]).filter(([, el]) => el);
    const pieces = [], skipped = [];
    // By its letters; an article of pictures alone, by its pictures.
    const size = (root) => (squash(article.whole) ? root.textContent.replace(/\s+/g, '').length : root.querySelectorAll(HOLDS).length);
    let left = list.length && size(body);
    for (const cut of list) {
      const from = pieces.length, marked = [], ids = new Map(), seen = new Map();
      const take = (n, whose, piece) => {
        if (n.closest('[' + CUT + ']')) return; // gone already, alone or with the box round it
        if (!ids.has(whose)) { ids.set(whose, String(pieces.length)); pieces.push(Object.assign({ id: ids.get(whose), cut }, piece)); }
        n.setAttribute(CUT, ids.get(whose));
        marked.push(n);
      };
      if (cut.el || cut.rule.startsWith('css:')) {
        const by = cut.rule && OBR.boxRule(cut.rule);
        try { notes.forEach(([n, el]) => { const box = boxTaken(cut, by, el, seen); if (box) take(n, box, { el: box }); }); } catch (e) { continue; } // a selector typed wrong in Options
      } else textBlocks(body).forEach((n) => { if (beginsWith(lineOf(n), cut.rule)) take(n, n, { key: blockKey(n) }); });
      if (!marked.length) continue;
      const rest = body.cloneNode(true);
      rest.querySelectorAll('[' + CUT + ']').forEach((n) => n.remove());
      const now = size(rest);
      // Nothing may take all there is to read. A rule leaves a tenth of it at least: one day a site
      // can give its whole article the name its promo boxes had.
      if (!now || (cut.rule && now * 10 < left)) {
        marked.forEach((n) => n.removeAttribute(CUT));
        pieces.length = from;
        skipped.push(cut);
      } else left = now;
    }
    if (OBR._debug && list.length) {
      const names = (of) => JSON.stringify(of.map((c) => c.rule || 'this one'));
      try { console.log('[OBR reader] removed ' + pieces.length + ' piece(s): ' + names(pieces.map((p) => p.cut)) + ', skipped as too much: ' + names(skipped)); } catch (e) { /* */ }
    }
    body.querySelectorAll('[' + LOOSE + ']:not([' + CUT + '])').forEach((n) => n.replaceWith(...n.childNodes));
    body.querySelectorAll('[' + AT + ']').forEach((n) => { n.removeAttribute(AT); n.removeAttribute(LOOSE); });
    const out = Object.assign({}, article, { cut: pieces, skipped, full: '', kept: null, settled: false, headingTitle: '' });
    if (pieces.length) {
      out.full = body.innerHTML;
      body.querySelectorAll('[' + CUT + ']').forEach((n) => {
        let up = n.parentElement;
        n.remove();
        // The box a piece leaves empty goes too: a bullet, a figure. A table keeps its cells.
        while (up && up !== body && !/^T[DH]$/.test(up.tagName) && isEmpty(up)) { const next = up.parentElement; up.remove(); up = next; }
      });
      out.kept = body.textContent;
    }
    out.content = body.innerHTML;
    return out;
  }
  OBR._readPage = (read, rules) => readPage(read, rules.map((rule) => ({ rule }))); // for tests

  // Parse a clone of the live document so relative URLs still resolve.
  function parseBaseDoc(base) {
    hydrateLazyImages(base);
    stripHeadingChrome(base);
    stripShareModifiers(base);
    markEmphasis(base);
    const barred = barredQuotes(base);
    noteLooseText(base);
    // parse() mutates the document it's given, so hand each pass its own copy.
    let article = new Readability(base.cloneNode(true)).parse();
    if (!article || !article.content) return article || null;

    // Rescue image-dominant posts (forums, photo threads). Readability is tuned
    // for prose: its conditional cleaning discards blocks that are mostly images
    // with little text, so an image-only post vanishes entirely. If the page is
    // image-rich yet the clean pass yielded thin text AND kept under half those
    // images, re-extract with conditional cleaning disabled and take whichever
    // pass preserves more images. Keyed on image/text ratios only — no site,
    // selector, or attribute name is hardcoded.
    const pageImgs = imageUrlSet(base);
    const keptImgs = imageUrlSetFromHtml(article.content);
    const textLen = (article.textContent || '').replace(/\s+/g, '').length;
    if (pageImgs.size >= 4 && keptImgs.size * 2 < pageImgs.size && textLen < 1500) {
      // Re-parse with conditional cleaning disabled so the image-dominant block
      // survives. Uses the vendored Readability's public `disableConditionalCleaning`
      // constructor option (defined in readability.js) rather than mutating its
      // private _flags field — the coupling now lives in one documented spot in the
      // lib. An upstream refresh that drops the option degrades to a normal parse.
      const loose = new Readability(base.cloneNode(true), { disableConditionalCleaning: true });
      const alt = loose.parse();
      if (alt && alt.content && imageUrlSetFromHtml(alt.content).size > keptImgs.size) {
        article = alt;
      }
    }
    article.content = sanitizeContentHTML(article.content, barred); // make the trust model real
    return article;
  }

  /* STACKED stories. Some sites append the next stories under the one the page was opened on, each
   * in its own <article>. Every story adds its score to the box around them all, so Readability
   * picks that box and the read runs several stories together. The page then has to be cut down to
   * one story BEFORE the parse: the one on screen, since that is what the user is looking at.
   * Dropping real text is worse than keeping extra, so a page counts as stacked only when it calls
   * itself ONE article (a blog's front page does not) and two or more of its outermost <article>s
   * each look like a whole story: one headline of its own, an h1 that is not a link (a list of
   * posts links its headlines), a date, prose, and a box, or its place on screen is unknown. A live
   * blog's updates, forum posts and an article's sections fail that and are read as before. */
  function stackedStories() {
    if (!document.querySelector('meta[property="og:type"][content="article" i]')) return [];
    const stories = Array.from(document.querySelectorAll('article')).filter((a) => {
      const h1 = a.querySelectorAll('h1');
      return h1.length === 1 && !h1[0].closest('a[href]') && !h1[0].querySelector('a[href]')
        && a.querySelector('time') && !a.parentElement.closest('article')
        && a.getBoundingClientRect().height > 0 && proseBlocks(a).length > 0;
    });
    return stories.length > 1 ? stories : [];
  }
  // The story taking up most of the screen; between two stories, the last one scrolled past. A page not
  // scrolled since the reader closed keeps the story read then: that close scrolled it to the paragraph
  // being read, and near a story's end the next one has more of the screen.
  function storyOnScreen(stories) {
    const last = lastClose && lastClose.story;
    if (stories.includes(last) && Math.abs(last.getBoundingClientRect().bottom - lastClose.bottom) < 2) return last;
    let best = null, most = 0, passed = stories[0];
    for (const a of stories) {
      const r = a.getBoundingClientRect();
      const shown = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
      if (shown > most) { most = shown; best = a; }
      if (r.bottom <= 0) passed = a;
    }
    return best || passed;
  }
  // The whole-page parse, of one story when several are stacked. `story` is that story's box on the page,
  // and `otherWords` counts the prose left out, for pageWordsFor. The first story keeps the page round it,
  // less all from its end to the last story's. A later one is read from its own box alone: what stands
  // round it, and the page's metadata, belong to the first. So its title is its own headline, and
  // `storyKey` keeps its reading position (wholeKey).
  function parseWholePage() {
    const stories = stackedStories();
    const story = stories.length ? storyOnScreen(stories) : null, at = stories.indexOf(story);
    let doc;
    if (at > 0) {
      doc = scopedBaseDoc(story);
      doc.querySelectorAll('meta, script[type="application/ld+json"]').forEach((el) => el.remove());
    } else {
      doc = noteCopy(document, document.cloneNode(true)); // before anything is taken out: it notes by position
      if (story) {
        const live = Array.from(document.querySelectorAll('article')), copies = doc.querySelectorAll('article');
        const rest = doc.createRange();
        rest.setStartAfter(copies[live.indexOf(story)]);
        rest.setEndAfter(copies[live.indexOf(stories[stories.length - 1])]);
        rest.deleteContents();
      }
    }
    const article = parseBaseDoc(doc);
    if (!article || !story) return article;
    if (OBR._debug) console.log('[OBR reader] stacked stories: read ' + (at + 1) + ' of ' + stories.length);
    const words = (a) => proseBlocks(a).reduce((n, el) => n + countWords(el.textContent), 0);
    article.story = story;
    article.otherWords = stories.reduce((n, a) => n + (a === story ? 0 : words(a)), 0);
    if (at > 0) {
      const line = (el) => el.textContent.replace(/\s+/g, ' ').trim();
      article.title = line(story.querySelector('h1'));
      article.storyKey = location.origin + '/#' + OBR.fingerprint(article.title);
      // Readability takes the first box named like a byline, which can hold only the word "By". An author
      // link with words in it (a portrait can be linked too), ahead of the text, which can link to anyone.
      const text = proseBlocks(story)[0];
      const author = Array.from(story.querySelectorAll('a[rel~="author"], a[href*="/author/"]'))
        .find((a) => line(a) && a.compareDocumentPosition(text) === Node.DOCUMENT_POSITION_FOLLOWING);
      if (author) article.byline = line(author);
    }
    return article;
  }

  function extractArticle() {
    try {
      const article = parseWholePage();
      try { return mergeSplitBody(article) || article; } catch (e) { return article; } // never lose the read
    } catch (e) {
      console.warn('[OpenBookReader] Readability failed:', e);
    }
    return null;
  }

  /* A SPLIT article body. Some layouts cut one story into several containers sharing a class
   * list — Ars Technica sets each article as two `div.post-content` blocks, each under its own
   * wrapper. Readability's sibling merge looks only at the chosen node's own parent, so it
   * reads ONE block and the reader silently drops the other: measured at ~45% of the article,
   * and on some pages the part dropped is the opening. splitBodyParts finds the container the
   * whole-page read came from — the NEAREST classed box holding every kept block — and merges
   * its PEERS only inside ONE <article>: the box must sit in an <article>, and every peer in
   * that same one. The <article> is the story boundary, and it is what keeps out the whole
   * class of wrong merges that cross one: forum replies (phpBB carries no <article>, Discourse
   * gives each post its own), Q&A answers, the next story of an infinite-scroll page, and
   * layout wrappers that stack comments beside the story. Inside it a peer must also have the
   * exact same tag + class list (not a superset), a parent of the same signature, must not sit
   * inside another peer, and must hold prose the read lacks that Readability would not have
   * dropped anyway — see splitRejected. More than SPLIT_MAX_PEERS peers reads as repeated
   * cards, not a split story. Whole-page reads only: a pick or a selection is exactly what the
   * user pointed at. */
  const SPLIT_MIN_WORDS = 20;  // the bar _proseStats counts a block at
  const SPLIT_CLIMB = 4;       // classless levels to walk up from the kept blocks' common box
  const SPLIT_MAX_PEERS = 5;
  // Classes sorted: class="a b" and class="b a" are the same class set.
  function splitSig(el) {
    return el ? CSS.escape(el.tagName.toLowerCase()) + Array.from(el.classList || []).sort().map((c) => '.' + CSS.escape(c)).join('') : '';
  }
  // A block's identity is its opening, not its whole text: Readability trims inside a block
  // (a trailing button, a hidden span). Two blocks sharing an opening then only make the merge
  // do LESS: neither places the box (splitBodyParts), a missing one reads as kept, and a piece
  // holding one is dropped as a duplicate. The same key pairs a live-page block with its
  // rendered copy for the scroll anchor (see pageSpot).
  const blockKey = (el) => el.textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
  const proseBlocks = (root) => Array.from(root.querySelectorAll('p, blockquote, li')).filter((el) =>
    !el.querySelector('p, blockquote, li') && countWords(el.textContent) >= SPLIT_MIN_WORDS);
  const splitKeysOf = (html) => proseBlocks(new DOMParser().parseFromString(html, 'text/html').body).map(blockKey);
  // key -> block, in document order, for the keys exactly ONE of `els` carries. A key two blocks
  // share cannot say which one is meant (a pull quote repeating a paragraph's opening).
  function uniqueByKey(els) {
    const m = new Map(), dup = new Set();
    for (const el of els) {
      const k = blockKey(el);
      if (m.has(k)) dup.add(k); else m.set(k, el);
    }
    dup.forEach((k) => m.delete(k));
    return m;
  }
  // Is missing block `m` chrome rather than story? Mirrors Readability's rejection rules on every
  // ancestor below the one `m` shares with `box` — a class/id among its unlikely candidates
  // (comment, related, footer…), an <aside> or <footer> tag, an unlikely ARIA role, a hidden
  // attribute or inline hiding — and goes past them on visibility: checkVisibility reads the
  // rendered page, stylesheet included, which Readability (inline styles only) never sees. A
  // peer failing any of these is chrome that happens to share the story's markup (a bio, a
  // teaser, an inactive tab panel).
  function splitRejected(m, box) {
    const R = globalThis.Readability && Readability.prototype;
    const re = R && R.REGEXPS && R.REGEXPS.unlikelyCandidates;
    const roles = (R && R.UNLIKELY_ROLES) || [];
    // visibilityProperty (checkVisibilityCSS before Chrome 121): without it a pane hidden by the
    // page's stylesheet with visibility:hidden still counts as visible. Not opacity — content
    // that fades in on scroll starts at opacity 0.
    if (typeof m.checkVisibility === 'function'
        && !m.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return true;
    for (let n = m; n && !n.contains(box); n = n.parentElement) {
      if (n.tagName === 'ASIDE' || n.tagName === 'FOOTER') return true;
      if (roles.includes(n.getAttribute('role'))) return true;
      if (n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true') return true;
      if (n.style && (n.style.display === 'none' || n.style.visibility === 'hidden')) return true;
      if (re && re.test((typeof n.className === 'string' ? n.className : '') + ' ' + (n.id || ''))) return true;
    }
    return false;
  }
  function splitBodyParts(article) {
    const body = document.body;
    if (!article || !article.content || !body) return null;
    const keptKeys = new Set(splitKeysOf(article.content));
    const live = proseBlocks(body);
    // Unique keys only: letting two blocks that share one both place the box would lift it to
    // a wrapper around both.
    const kept = Array.from(uniqueByKey(live)).filter(([k]) => keptKeys.has(k)).map(([, el]) => el);
    const why = { kept: kept.length, missing: live.length - kept.length };
    if (!kept.length || kept.length === live.length) return Object.assign(why, { parts: null });
    let box = kept[0].parentElement;
    while (box && box !== body && !kept.every((el) => box.contains(el))) box = box.parentElement;
    // Walk up through classless boxes only: the first classed one IS the container.
    for (let i = 0; box && box !== body && !box.classList.length && i < SPLIT_CLIMB; i++) box = box.parentElement;
    if (!box || box === body || !box.classList.length) return Object.assign(why, { parts: null, verdict: 'no classed container' });
    const story = box.closest('article');
    if (!story) return Object.assign(why, { parts: null, verdict: 'no <article>' });
    const missing = live.filter((el) => story.contains(el) && !keptKeys.has(blockKey(el)));
    const sig = splitSig(box), psig = splitSig(box.parentElement);
    const found = [];
    for (const el of story.querySelectorAll(sig)) {
      if (el === box || el.contains(box) || box.contains(el)) continue;
      if (splitSig(el) !== sig || splitSig(el.parentElement) !== psig || el.closest('article') !== story) continue;
      if (!missing.some((m) => el.contains(m) && !splitRejected(m, box))) continue;
      found.push(el);
      if (found.length > SPLIT_MAX_PEERS * 2) break; // enough to call it repeated cards
    }
    const peers = found.filter((el) => !found.some((o) => o !== el && o.contains(el))); // outermost only
    if (!peers.length) return Object.assign(why, { parts: null, sig, verdict: 'no peer container' });
    if (peers.length > SPLIT_MAX_PEERS) return Object.assign(why, { parts: null, sig, peers: peers.length, verdict: 'repeated cards' });
    const before = (el) => !!(el.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING);
    return Object.assign(why, { sig, parts: { before: peers.filter(before), after: peers.filter((el) => !before(el)) } });
  }
  OBR._splitBodyParts = splitBodyParts; // for tests: the guards, given a read Readability would return
  // Adds each peer's own Readability extraction before or after the whole-page read, in page
  // order. The original is kept whole, so a merge can only ADD text — never trade away a lead
  // image or a sibling block Readability had already pulled in. Pieces are Readability output
  // ONLY, never extractFromNode's rawFallback: that keeps a block's raw markup ("you see exactly
  // what you picked"), which is right for a user's pick and wrong for a block nobody picked —
  // it would carry share buttons, inputs, embeds and hidden panels into the default read. A
  // piece that comes back empty is dropped, and so is one sharing any prose block with the
  // read or with an earlier piece: "missing" is decided on LIVE text, which Readability strips
  // (a timestamp <button>, a hidden span), so a kept block can look missing, and only
  // extraction-to-extraction compares like with like.
  function mergeSplitBody(article) {
    let found;
    try { found = splitBodyParts(article); } catch (e) { found = { parts: null, verdict: 'threw: ' + e.message }; }
    const parts = found && found.parts;
    const seen = parts ? new Set(splitKeysOf(article.content)) : null;
    let dupes = 0, empty = 0;
    const piece = (el) => {
      let a = null;
      try { a = parseBaseDoc(scopedBaseDoc(el)); } catch (e) { a = null; }
      const keys = a && a.content ? splitKeysOf(a.content) : [];
      if (!keys.length) { empty++; return null; }
      if (keys.some((k) => seen.has(k))) { dupes++; return null; }
      keys.forEach((k) => seen.add(k));
      return a;
    };
    const pre = parts ? parts.before.map(piece).filter(Boolean) : [];
    const post = parts ? parts.after.map(piece).filter(Boolean) : [];
    if (OBR._debug && found) {
      try {
        console.log('[OBR reader] split body: ' + (pre.length + post.length ? 'merged ' + (pre.length + post.length) + ' part(s)' : 'none')
          + ' ' + JSON.stringify({ kept: found.kept, missing: found.missing, sig: found.sig, peers: found.peers, dupes: dupes, empty: empty, verdict: found.verdict }));
      } catch (e) { /* console unavailable */ }
    }
    if (!pre.length && !post.length) return null;
    const all = pre.concat([article], post);
    const textContent = all.map((a) => a.textContent).join('\n');
    return Object.assign({}, article, {
      content: all.map((a) => a.content).join(''),
      textContent: textContent,
      length: textContent.length,
    });
  }

  // Build a full-document clone whose <body> is exactly `el` (a clone of it). We
  // clone the whole document (not just `el`) so the cloned <head> — and thus
  // baseURI/documentURI — survives, letting Readability resolve relative image/
  // link URLs against the real page just as the whole-page path does. importNode
  // CLONES `el`, so the live page is never mutated.
  function scopedBaseDoc(el) {
    const base = document.cloneNode(true);
    base.body.replaceChildren(noteCopy(el, base.importNode(el, true)));
    return base;
  }

  // An article object built straight from a node's own HTML: for a selection, and when
  // Readability rejects a small/odd picked root (a bare <div>).
  // This path bypasses Readability, so it relies on the same sanitizeContentHTML pass
  // the Readability path uses. Guarantees the user sees exactly what they picked/selected.
  function rawFallback(el, barred) {
    const clone = noteCopy(el, el.cloneNode(true));
    hydrateLazyImages(clone);
    stripHeadingChrome(clone);
    markEmphasis(clone);
    absolutizeUrls(clone);
    return {
      title: document.title || '',
      byline: '',
      content: sanitizeContentHTML(clone.innerHTML, barred || barredQuotes(clone)),
      textContent: clone.textContent || '',
    };
  }

  // The live DOM's attribute text is page-relative ("/img/a.png", "../post"). That resolves
  // inside the reader, which shares the page's base, but dies once the content leaves the
  // page as a saved Markdown file. Readability's path already absolutizes (_fixRelativeUris),
  // so this gives rawFallback the same contract — including Readability's rule of leaving a
  // '#frag' link relative when the document has no separate <base>.
  function absolutizeUrls(scope) {
    const base = document.baseURI;
    const keepHash = base === document.documentURI;
    const fix = (el, at) => {
      const v = (el.getAttribute(at) || '').trim();
      if (!v || (keepHash && v.charAt(0) === '#')) return;
      try { el.setAttribute(at, new URL(v, base).href); } catch (e) { /* unparseable: leave it */ }
    };
    scope.querySelectorAll('a[href]').forEach((el) => fix(el, 'href'));
    scope.querySelectorAll('img[src]').forEach((el) => fix(el, 'src'));
  }

  // Extract from a single live element (a picked node):
  // scope Readability to just that subtree, falling back to the node's raw HTML
  // when Readability bails. Returns the article object or null.
  function extractFromNode(el) {
    if (!el) return null;
    // Debug mode only: one line per pick naming the path taken and why each missing picture
    // went missing. Diagnostics must never break a pick, so a throw inside is swallowed.
    const report = (article, path) => {
      if (OBR._debug) try { logPickImages(el, article, path); } catch (e) { /* */ }
      return article;
    };
    try {
      const article = parseBaseDoc(scopedBaseDoc(el));
      if (article && article.content) {
        // A bad SUCCESS loses to rawFallback's contract. On a photo essay whose body is
        // <figure>+<figcaption> (issue #1: a forbes.ru gallery), Readability "succeeds"
        // with the densest caption's prose and ZERO images — and for a block the user
        // explicitly pointed at, "you see exactly what you picked" outranks the parse.
        // Kept-NONE is the deliberate line: a kept-under-half rule dragged page chrome
        // into 10 of 20 real-site picks when measured; kept-none fired on exactly the
        // broken one. Partial keeps stay with Readability's cleanup. The >=4 "image-rich"
        // bar mirrors parseBaseDoc's rescue gate — move the two together.
        // Count on a HYDRATED clone, not the live el: on a lazy-loading gallery the live
        // imgs still hold placeholder/data-src srcs (which IMG_URL rejects), and the
        // parse being judged ran on a hydrated copy — a live count would go silent on
        // exactly the JS-lazy galleries this fallback exists for.
        const probe = el.cloneNode(true);
        hydrateLazyImages(probe);
        const found = imageUrlSet(probe).size;
        if (found >= 4 && imageUrlSetFromHtml(article.content).size === 0) {
          return report(rawFallback(el), 'raw block (the parse kept none of ' + found + ' images)');
        }
        return report(article, 'readability');
      }
      return report(rawFallback(el), 'raw block (the parse returned nothing)');
    } catch (e) {
      console.warn('[OpenBookReader] scoped extraction failed:', e);
      try { return report(rawFallback(el), 'raw block (the parse threw)'); } catch (_) { return null; }
    }
  }

  // Readability removes nodes without a trace, so the reason a picked picture is missing is
  // re-derived from the rules it applies, read off the vendored prototype (never copied, so a
  // refreshed library keeps this honest), on the picture's ancestors up to and including the
  // picked block. A rule match says what probably removed it: Readability re-parses without its
  // class-name strip when the first pass comes out too short. A loss no rule explains is its
  // scoring or conditional cleanup, named as such with the nearest classed ancestor for context.
  // Every picture the user can see in the block lands in exactly one bucket — kept as-is,
  // `swapped` (kept, but pointing at another URL), `lost`, or `notCollected` (not an <img>) —
  // so one missing from the reader is never also missing from this line.
  function logPickImages(el, article, path) {
    const base = document.baseURI;
    const abs = (u) => { try { return new URL(u, base).href; } catch (e) { return u; } };
    // URL -> how many output pictures still carry it, each claimed once: two pictures sharing a
    // src are two pictures, and only as many as the output holds may count as kept.
    const kept = new Map();
    if (article && article.content) {
      new DOMParser().parseFromString(article.content, 'text/html').querySelectorAll('img').forEach((i) => {
        const s = i.getAttribute('src');
        if (s && !placeholderOnly(i)) { const u = abs(s.trim()); kept.set(u, (kept.get(u) || 0) + 1); }
      });
    }
    const claim = (u) => { const n = kept.get(abs(u.trim())); if (!n) return false; kept.set(abs(u.trim()), n - 1); return true; };
    // Same structure as `el`, so the live picture at each index supplies the decoded size.
    const probe = el.cloneNode(true);
    hydrateLazyImages(probe);
    const live = el.querySelectorAll('img');
    const imgs = Array.from(probe.querySelectorAll('img'));
    const srcOf = (img) => (img.getAttribute('src') || '').trim();
    const sizeOf = (i) => { const l = live[i]; return l && l.naturalWidth ? l.naturalWidth + 'x' + l.naturalHeight : 'unknown'; };
    // Claim in passes, exact src first, so a picture that came out under ANOTHER URL can never
    // take the output slot of a later picture that came out under its own.
    const left = imgs.filter((img) => !(srcOf(img) && claim(srcOf(img))));
    const left2 = left.filter((img) => !OBR.srcsetUrls(img.getAttribute('srcset') || '').some(claim)); // same picture, another width
    const lost = [], swapped = [];
    left2.forEach((img) => {
      const src = srcOf(img), i = imgs.indexOf(img);
      // Readability's lazy-image pass rewrites the src of any picture whose class contains "lazy"
      // from whichever other attribute holds an image URL, last one winning — so a kept picture
      // can come out pointing somewhere other than what the page shows.
      const from = Array.from(img.attributes).find((at) => at.name !== 'src' && at.value.trim() && claim(at.value));
      if (from) {
        swapped.push({ src: src.slice(0, 160), shown: abs(from.value.trim()).slice(0, 160), from: from.name, size: sizeOf(i),
          why: /lazy/i.test(img.className) ? 'Readability rewrites the src of a class="lazy" picture from its other image-URL attributes' : 'src replaced from another attribute' });
        return;
      }
      lost.push({ src: src.slice(0, 160), size: sizeOf(i), why: whyPickImageLost(img, probe, src, /^raw/.test(path)) });
    });
    // Pictures the reader never collects: it reads <img> only. A selection's wrapper is detached,
    // where computed styles are empty, so only an inline background is visible there.
    const notCollected = [];
    el.querySelectorAll('*').forEach((n) => {
      if (n.tagName === 'IFRAME') { notCollected.push({ what: 'iframe (embeds are stripped)', at: descEl(n), url: (n.getAttribute('src') || '').slice(0, 160) }); return; }
      const bg = n.isConnected ? getComputedStyle(n).backgroundImage : (n.style && n.style.backgroundImage);
      const m = bg && /url\((['"]?)(.*?)\1\)/.exec(bg);
      const lazyBg = n.getAttribute('data-bg') || n.getAttribute('data-background') || n.getAttribute('data-bg-image');
      if (!(m && m[2] && !/^data:/i.test(m[2])) && !lazyBg) return;
      const r = n.getBoundingClientRect();
      notCollected.push({ what: m && m[2] && !/^data:/i.test(m[2]) ? 'background-image' : 'lazy background, not loaded yet',
        at: descEl(n), box: Math.round(r.width) + 'x' + Math.round(r.height), url: ((m && m[2]) || lazyBg).slice(0, 160) });
    });
    // `kept` counts every picture the reader shows, swapped ones included; swapped= says which.
    console.log('[OBR reader] pick images: kept ' + (imgs.length - lost.length) + '/' + imgs.length + ' via ' + path +
      (swapped.length ? ' swapped=' + JSON.stringify(swapped) : '') +
      (lost.length ? ' lost=' + JSON.stringify(lost) : '') +
      (notCollected.length ? ' notCollected=' + JSON.stringify(notCollected) : ''));
  }

  function descEl(n) {
    return n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') +
      (typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/).join('.') : '');
  }

  function whyPickImageLost(img, root, src, raw) {
    const desc = descEl;
    if (!src || DECOY_URL.test(src)) {
      // A URL in an attribute the hydration pass skipped: it takes any attribute's value only when
      // it ends in an image file extension, and the LAZY_ATTRS names whatever they hold — unless
      // that value is itself placeholder-shaped.
      const hidden = Array.from(img.attributes).find((a) => /^data-/.test(a.name) && /^(https?:)?\/\/|^\//.test(a.value.trim()));
      if (hidden && (LAZY_ATTRS.includes(hidden.name) || LAZY_SRCSET_ATTRS.includes(hidden.name))) {
        return 'placeholder src; ' + hidden.name + ' holds a URL that looks like a placeholder too (spacer/blank/default/loading-style name)';
      }
      if (hidden && /srcset/i.test(hidden.name)) return 'placeholder src; the real URLs are in ' + hidden.name + ', which is not a recognized lazy srcset attribute';
      if (hidden) return 'placeholder src; the real URL looks to be in ' + hidden.name + ', which is not a recognized lazy attribute and has no image file extension';
      if (/^data:/i.test(src)) return 'only a data: src (' + src.length + ' chars) and no other URL: the reader treats every data: src as a placeholder, so a real inline picture is dropped too';
      return 'no src, and no real URL in srcset, <picture> or a lazy attribute';
    }
    // The raw block skips Readability; only the sanitizer removes anything there.
    if (raw) {
      for (let n = img; n; n = n === root ? null : n.parentElement) {
        if (['FORM', 'IFRAME', 'NOSCRIPT'].includes(n.tagName)) return 'inside <' + n.tagName.toLowerCase() + '>, which the sanitizer strips';
      }
      return 'missing from the raw block';
    }
    const R = Readability.prototype;
    const RX = R.REGEXPS;
    let context = '';
    for (let n = img; n; n = n === root ? null : n.parentElement) {
      // The class list the parse saw: parseBaseDoc strips share modifiers first.
      const cls = typeof n.className === 'string' ? n.className.split(/\s+/).filter((c) => !SHARE_MODIFIER.test(c)).join(' ') : '';
      const match = cls + ' ' + (n.id || '');
      const token = (re) => { const m = match.match(re); return m ? m[0] : ''; };
      if (!R._isProbablyVisible(n)) {
        const how = n.style && n.style.display === 'none' ? 'display:none'
          : n.style && n.style.visibility === 'hidden' ? 'visibility:hidden'
          : n.hasAttribute('hidden') ? 'the hidden attribute' : 'aria-hidden="true"';
        return 'hidden: ' + desc(n) + ' has ' + how;
      }
      if (n.getAttribute('aria-modal') === 'true' && n.getAttribute('role') === 'dialog') return 'inside a modal dialog: ' + desc(n);
      if (RX.unlikelyCandidates.test(match) && !RX.okMaybeItsACandidate.test(match) && n.tagName !== 'A' &&
          !R._hasAncestorTag(n, 'table') && !R._hasAncestorTag(n, 'code')) {
        return 'removed as page chrome: ' + desc(n) + ' matches "' + token(RX.unlikelyCandidates) + '"';
      }
      if (R.UNLIKELY_ROLES.includes(n.getAttribute('role'))) return 'removed as page chrome: ' + desc(n) + ' has role=' + n.getAttribute('role');
      const itemprop = n.getAttribute('itemprop') || '';
      if ((RX.byline.test(match) || n.getAttribute('rel') === 'author' || itemprop.includes('author')) && R._isValidByline(n.textContent)) {
        return 'inside a byline block: ' + desc(n);
      }
      if (RX.shareElements.test(match) && n.textContent.length < R.DEFAULT_CHAR_THRESHOLD) {
        return 'inside a share block: ' + desc(n) + ' matches "' + token(RX.shareElements) + '"';
      }
      if (['ASIDE', 'FOOTER', 'FORM', 'IFRAME'].includes(n.tagName)) return 'inside <' + n.tagName.toLowerCase() + '>, which the extraction drops';
      if (!context && n !== img && match.trim()) context = desc(n);
    }
    return 'dropped by Readability scoring or cleanup (a low-text block, or outside the part it chose)' + (context ? ' in ' + context : '');
  }

  // A picture the page shows small (a face, an emoji) can be a file ten times that size. The width
  // travels as a data attribute, since extractFromSelection takes the page's inline styles off.
  function noteSmallWidth(live, copy) {
    if (!live || !live.naturalWidth || OBR.lazyImageUrls(live).length) return;
    const width = Math.round(live.getBoundingClientRect().width);
    if (width >= 8 && width <= 64) copy.dataset.obrWidth = width;
  }

  // The number the page shows beside `item`, for what is left of its list to count on from.
  function listNumber(ol, item) {
    const items = Array.from(ol.children).filter((el) => el.localName === 'li');
    let n = ol.reversed && !ol.hasAttribute('start') ? items.length : ol.start;
    for (const li of items) {
      if (li.hasAttribute('value')) n = li.value;
      if (li === item) break;
      n += ol.reversed ? -1 : 1;
    }
    return n;
  }

  // A copy of `node` holding what `range` highlights in it (all of it when null), or null for
  // nothing. Chrome highlights a button's label and passes over text that is hidden or cannot be
  // selected (line numbers), so the copy does too. Out of aria-hidden (`mute`: an icon font's names, a
  // formula's second copy) only pictures come along, and a navigation block stays out: a site's tabs
  // often sit between its heading and its text.
  function copySelected(node, range, mute) {
    if (node.nodeType === 3) {
      const look = getComputedStyle(node.parentElement);
      if (mute || look.visibility !== 'visible' || look.userSelect === 'none') return null;
      const text = range ? node.data.slice(node === range.startContainer ? range.startOffset : 0,
        node === range.endContainer ? range.endOffset : undefined) : node.data;
      return text ? document.createTextNode(text) : null;
    }
    if (node.nodeType !== 1 || node.matches('nav, [role="navigation"], input, select, textarea, object, embed')) return null;
    const look = getComputedStyle(node), lazy = node.localName === 'img' && OBR.lazyImageUrls(node).length;
    if (look.display === 'none' && !lazy && node.localName !== 'rp') return null;
    if (look.position === 'absolute' && node.offsetWidth <= 1) { // clipped to a dot, for screen readers
      // A heading there, or a part of one, is a signpost nobody saw, and a formula before its drawn
      // twin would come twice. Any other such text stays: it can be the slash of a stacked fraction.
      const twin = node.querySelector('math') && node.nextElementSibling;
      const headings = 'h1, h2, h3, h4, h5, h6';
      if (node.closest(headings) || node.querySelector(headings) || (twin && (twin.localName === 'img'
        || Array.from(twin.querySelectorAll('svg')).some((s) => !s.closest('[aria-hidden="true"]'))))) return null;
    }
    mute = mute || node.getAttribute('aria-hidden') === 'true';
    const inChart = range && node.localName === 'svg' && node.contains(range.commonAncestorContainer); // labels of a chart: only those
    if (node.matches('svg, math, picture, video, audio') && !inChart) {
      if (mute && node.localName !== 'picture') return null;
      const whole = node.cloneNode(true), drawn = node.getBoundingClientRect();
      // An icon sized by the page's stylesheet, or by the box it stands in, would fill the column.
      if (node.localName === 'svg' && /^$|%$/.test(node.getAttribute('width') || '') && drawn.width) {
        whole.setAttribute('width', drawn.width);
        whole.setAttribute('height', drawn.height);
      }
      if (node.localName === 'picture') noteSmallWidth(node.querySelector('img'), whole.querySelector('img'));
      return whole;
    }
    let kids = Array.from(node.childNodes);
    if (range) { // only the children between its two ends, and only those holding an end are cut
      const at = (end, offset, past) => (end === node ? offset : node.contains(end) ? kids.findIndex((k) => k.contains(end)) + past : -1);
      const from = Math.max(0, at(range.startContainer, range.startOffset, 0)), to = at(range.endContainer, range.endOffset, 1);
      kids = kids.slice(from, to < 0 ? undefined : to);
    }
    let parts = kids.map((k) => copySelected(k,
      range && (k.contains(range.startContainer) || k.contains(range.endContainer)) ? range : null, mute));
    const firstItem = node.localName === 'ol' && kids.find((k, i) => parts[i] && k.localName === 'li');
    parts = parts.filter(Boolean);
    // An empty cell keeps its place, or the rest of its row moves over one column.
    if (!parts.length && !node.matches('td, th') && (mute ? node.localName !== 'img' : node.hasChildNodes())) return null;
    // The label alone of a collapsible section: left in one, it would go as an empty section.
    if (node.localName === 'details' && labelAlone(parts)) {
      const label = document.createElement('p');
      label.append(...parts.filter((p) => p.localName === 'summary').flatMap((p) => Array.from(p.childNodes)));
      return label;
    }
    // Neither a control nor a form (sanitizeContentHTML removes one with all it holds) but its words.
    let copy = node.localName === 'button' ? document.createElement('span')
      : node.localName === 'form' ? document.createElement('div') : node.cloneNode(false);
    copy.append(...parts);
    if (node.localName === 'img') noteSmallWidth(node, copy);
    if (firstItem) copy.start = listNumber(node, firstItem);
    // A <div> that is one paragraph gets a paragraph's spacing, as Readability gives it.
    if (copy.localName === 'div' && copy.textContent.trim()
      && !Array.from(copy.querySelectorAll('*')).some((el) => !INLINE_TAGS.has(el.tagName) && el.tagName !== 'BR')) {
      const p = document.createElement('p');
      for (const a of copy.attributes) p.setAttributeNode(a.cloneNode()); // takes a name setAttribute refuses (@click)
      p.append(...parts);
      copy = p;
    }
    return copy;
  }

  // The user's current text selection, EXACTLY as highlighted. Readability has no say in it: it
  // keeps the one block that reads like an article, and drops the heading, the author's picture and
  // anything else around it that the user selected too.
  function extractFromSelection(sel) {
    try {
      if (!sel || !sel.rangeCount) return null;
      const ranges = Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i));
      const asIs = () => {
        const box = document.createElement('div');
        ranges.forEach((range) => box.append(range.cloneContents()));
        return box;
      };
      let wrapper = document.createElement('div');
      for (const range of ranges) {
        let top = range.commonAncestorContainer;
        while (top.nodeType !== 1 || INLINE_TAGS.has(top.tagName)) top = top.parentElement;
        // Part of one paragraph, quote, code listing, list or table is still one.
        top = top.closest('pre') || (top.matches('tr, thead, tbody, tfoot') && top.closest('table')) || top;
        const copy = copySelected(top, range);
        if (copy) wrapper.append(...(copy.matches('p, pre, blockquote, table, ul, ol, dl') ? [copy] : copy.childNodes));
      }
      // Nothing but what the copy leaves out (a page aria-hidden behind a dialog, a menu): then as it is.
      if (!wrapper.textContent.trim()) wrapper = asIs();
      markEmphasis(wrapper); // these two before the styles they read go
      const barred = barredQuotes(wrapper);
      Readability.prototype._cleanStyles(wrapper); // the page's colours and sizes are not the reader's
      wrapper.querySelectorAll('img[data-obr-width]').forEach((img) => {
        img.style.cssText = `width: ${img.dataset.obrWidth}px; display: inline-block; vertical-align: middle; margin: 0`;
        img.removeAttribute('data-obr-width');
      });
      stripHeadingChrome(wrapper); // before a heading's text is read for the title
      const article = rawFallback(wrapper, barred);
      const page = new Readability(document.cloneNode(true)), meta = page._getArticleMetadata(page._getJSONLD(page._doc));
      Object.assign(article, { title: meta.title || article.title, byline: meta.byline || '', lang: document.documentElement.lang });
      // The heading the selection opens with is its title: in a feed the page is named after the site.
      // Not where the page's own title (or a part of it, beside the site's name) is a heading further
      // in, under the site's name in its banner.
      const heading = openingHeading(wrapper);
      const own = new Set([article.title, ...article.title.split(TITLE_SEPS)].map(titleKey).filter(Boolean));
      if (heading && !Array.from(wrapper.querySelectorAll('h1, h2, h3')).some((h) => h !== heading && own.has(titleKey(h.textContent)))) {
        heading.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
        const title = heading.textContent.replace(/\s+/g, ' ').trim();
        if (titleKey(title).length >= 2) article.title = title;
      }
      if (OBR._debug) try { logPickImages(asIs(), article, 'raw block (a selection)'); } catch (e) { /* */ }
      return article;
    } catch (e) {
      console.warn('[OpenBookReader] selection extraction failed:', e);
    }
    return null;
  }

  // Exposed for tests (underscore = internal/testable, like _buildPrintDoc).
  OBR._sanitizeContentHTML = sanitizeContentHTML;
  OBR._extractFromNode = extractFromNode;
  OBR._extractFromSelection = extractFromSelection;

  /* ------------------------------------------------------------ element picker
   * A uBlock-Origin-style picker: hover the real page, the block under the cursor
   * highlights, click reads it. The manual override for when auto-extraction (or a
   * saved pick) chose the wrong content. Runs OVER the live page — so it hides the
   * reader host and temporarily unlocks page scroll (the same toggles open()/close()
   * and the gallery's hydratePage use), then restores them on exit. The live page is
   * never mutated; extraction clones the picked node. */
  function pickCss() {
    return `
    :host { all: initial; }
    .obr-pickbar {
      position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647; min-height: 40px;
      box-sizing: border-box; padding: 5px 12px; display: flex; align-items: center; justify-content: center; gap: 14px;
      background: rgba(20,21,26,.95); color: #f0ece0;
      font: 13px/1.4 system-ui, -apple-system, sans-serif; box-shadow: 0 2px 12px rgba(0,0,0,.45);
    }
    .obr-pickbar b { color: #9b8cff; }
    .obr-pickbar button { border: none; cursor: pointer; padding: 5px 13px; border-radius: 6px;
      background: rgba(255,255,255,.16); color: inherit; font: inherit; }
    .obr-pickbar button:hover { background: rgba(255,255,255,.30); }
    .obr-pickbox { position: fixed; z-index: 2147483646; pointer-events: none;
      background: rgba(124,108,255,.20); border: 2px solid #7c6cff; border-radius: 3px;
      transition: left .04s linear, top .04s linear, width .04s linear, height .04s linear; }
    .obr-picklabel { position: fixed; z-index: 2147483647; pointer-events: none;
      padding: 2px 7px; border-radius: 4px; font: 11px/1.4 system-ui, sans-serif;
      background: #7c6cff; color: #fff; white-space: nowrap;
      max-width: 60vw; overflow: hidden; text-overflow: ellipsis; }
    .obr-pickbox.obr-cutting, .obr-mark { background: rgba(208,74,90,.18); border-color: #c8485a; box-sizing: border-box; }
    .obr-cutting + .obr-picklabel { background: #b23a4c; }
    .obr-mark { position: fixed; z-index: 2147483645; pointer-events: none; border: 2px solid #c8485a; border-radius: 3px; }
    .obr-mark.obr-gone { display: flex; align-items: center; justify-content: center; overflow: hidden;
      background: rgba(70,66,60,.72); border-color: transparent; color: #fff; font: 600 12px/1 system-ui, -apple-system, sans-serif; }
    .obr-cutmenu { position: fixed; z-index: 2147483647; width: 348px; max-width: calc(100vw - 16px); box-sizing: border-box;
      padding: 8px; border-radius: 12px; background: #fffaf0; color: #3a3122; border: 1px solid rgba(0,0,0,.16);
      box-shadow: 0 14px 40px rgba(0,0,0,.28); font: 14px/1.4 system-ui, -apple-system, sans-serif; }
    .obr-cutmenu .h { padding: 5px 10px 8px; font-size: 12.5px; color: #6d6250; overflow-wrap: anywhere; }
    .obr-cutmenu .n { padding: 2px 10px 8px; }
    .obr-cutopt { position: relative; padding: 9px 10px; border-radius: 8px; }
    .obr-cutopt.on { background: rgba(200,72,90,.10); box-shadow: inset 0 0 0 1px rgba(200,72,90,.45); }
    /* The whole row is one button, laid under the wording field so that the field still takes clicks. */
    .obr-cutopt button { position: absolute; inset: 0; border: 0; border-radius: 8px; background: none; cursor: pointer; }
    .obr-cutopt button:focus-visible { outline: 2px solid #6a59f2; outline-offset: -2px; }
    .obr-cutopt .t { font-weight: 600; }
    .obr-cutopt .s { font-size: 12.5px; color: #6d6250; margin-top: 2px; }
    .obr-cutopt .s .m, .obr-cutopt.on .s .p { display: none; }
    .obr-cutopt.on .s .m { display: inline; }
    .obr-cutopt input { position: relative; z-index: 1; width: 8em; min-width: 4em; max-width: 100%; box-sizing: border-box; padding: 1px 7px; margin: 0 1px;
      border: 1px solid rgba(0,0,0,.28); border-radius: 5px; background: #fff; color: inherit; font: inherit; }
    @supports (field-sizing: content) { .obr-cutopt input { width: auto; field-sizing: content; } } /* as wide as its words */
    [hidden] { display: none !important; }
    `;
  }

  function buildPickHost() {
    if (pickHost) return;
    ({ host: pickHost, root: pickRoot } = OBR.makeShadowHost('obr-pick-host'));
    const wrap = document.createElement('div');
    wrap.innerHTML =
      `<div class="obr-pickbar">
         <span class="obr-pickhow"></span>
         <button class="obr-pickcancel"></button>
       </div>
       <div class="obr-marks"></div>
       <div class="obr-pickbox" hidden></div>
       <div class="obr-picklabel" hidden></div>
       <div class="obr-cutmenu" role="dialog" hidden></div>`;
    pickRoot.appendChild(wrap);
    OBR.adoptStyles(pickRoot, pickCss());
    pickBox = wrap.querySelector('.obr-pickbox');
    pickLabel = wrap.querySelector('.obr-picklabel');
    wrap.querySelector('.obr-pickcancel').addEventListener('click', () => endPicker(null));
  }

  function positionPickBox(el) {
    const r = el.getBoundingClientRect();
    pickBox.hidden = false;
    pickBox.style.left = r.left + 'px';
    pickBox.style.top = r.top + 'px';
    pickBox.style.width = r.width + 'px';
    pickBox.style.height = r.height + 'px';
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    pickLabel.hidden = false;
    pickLabel.textContent = tag + id + (txt ? ' · ' + txt : '');
    pickLabel.style.left = Math.max(2, r.left) + 'px';
    pickLabel.style.top = Math.max(pickTop(), r.top - 20) + 'px';
  }

  // elementFromPoint returns our own (open) shadow host retargeted to pickHost when the
  // pointer is over the instruction bar; the box/label are pointer-events:none so they're
  // transparent. Skip the host and the bare <html>/<body> so we highlight real blocks.
  function pickTargetAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el || el === pickHost || (pickHost && pickHost.contains(el))) return null;
    if (el === document.documentElement || el === document.body) return null;
    return el;
  }

  function onPickMove(e) {
    if (cutMenuOpen()) return; // the menu is about the block it was opened on
    const el = pickBlockAt(e.clientX, e.clientY);
    if (el) showPick(el);
  }
  // ⊘ Remove points at blocks: the link or the bold word under the pointer stands for its paragraph.
  function pickBlockAt(x, y) {
    let el = pickTargetAt(x, y);
    while (cutting && el && el !== document.body && !/^(IMG|VIDEO|CANVAS|IFRAME|svg)$/.test(el.tagName)
      && /^(inline|contents)$/.test(getComputedStyle(el).display)) el = el.parentElement;
    return el === document.body ? null : el;
  }

  function showPick(el) {
    pickHoverNode = el;
    positionPickBox(el);
  }

  // What ← and → step through: every box that lays out text of its own, and every picture, in page
  // order. A table that fits the window, a code listing and a figure are one block each. Of two
  // boxes one inside the other only the inner stays, or a wrapper with a stray line in it would
  // take the whole page; ↑ reaches it. Menus and buttons are left out, and so is what floats over
  // the page (a cookie bar, a sticky header).
  const PICK_SKIP = 'nav, button, select, textarea, script, style, noscript, template, svg, [role="navigation"], [role="menu"], [role="button"]';
  const pickTop = () => pickRoot.querySelector('.obr-pickbar').offsetHeight + 8; // the instruction bar covers the window's top
  function pickStops() {
    const stops = new Set();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => (
      n.nodeType === 1 && (n === pickHost || n === host || n.matches(PICK_SKIP)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    while (walk.nextNode()) {
      const n = walk.currentNode;
      let el = null;
      if (n.nodeType === 3) {
        if (!n.data.trim()) continue;
        el = n.parentElement;
        while (el && INLINE_TAGS.has(el.tagName)) el = el.parentElement;
      } else if (/^(IMG|VIDEO|CANVAS)$/.test(n.tagName) && n.offsetWidth >= 100 && n.offsetHeight >= 60) el = n;
      if (!el || el === document.body) continue;
      const table = el.closest('table');
      stops.add(el.closest('pre, figure') || (table && table.offsetHeight < window.innerHeight ? table : el));
    }
    for (const el of Array.from(stops)) {
      for (let a = el.parentElement; a; a = a.parentElement) stops.delete(a);
    }
    return Array.from(stops);
  }
  const pickable = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !OBR._clipped(el) && !OBR._pinned(el);
  };

  // Where the keyboard starts: the first paragraph (20 words, as for an article's prose) that
  // begins in view, else one that runs through it, else whatever is in view.
  function firstPick() {
    const top = pickTop();
    const seen = pickStops().filter((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > top && r.top < window.innerHeight && pickable(el);
    });
    const prose = seen.filter((el) => OBR._countWords(el.textContent) >= 20);
    return prose.find((el) => el.getBoundingClientRect().top >= top) || prose[0] || seen[0] || null;
  }

  // The block after (1) or before (-1) the one shown, which may be a widened box or whatever the
  // mouse was on; with none shown, the nearest one below or above the top of the window.
  function stepPick(dir) {
    const from = pickHoverNode, top = pickTop();
    const beyond = (el) => {
      if (!from) return (el.getBoundingClientRect().top >= top) === (dir > 0);
      const at = from.compareDocumentPosition(el);
      return dir > 0 ? (at & Node.DOCUMENT_POSITION_FOLLOWING) && !(at & Node.DOCUMENT_POSITION_CONTAINED_BY)
        : (at & Node.DOCUMENT_POSITION_PRECEDING) && !(at & Node.DOCUMENT_POSITION_CONTAINS);
    };
    const stops = pickStops();
    if (dir < 0) stops.reverse();
    const el = stops.find((s) => beyond(s) && pickable(s));
    if (!el) return;
    const r = el.getBoundingClientRect(), vh = window.innerHeight;
    // Out of view, or partly: to the middle of the window, or just under the bar when it is taller.
    if (r.top < top || r.bottom > vh) OBR._revealOnPage(el, -Math.max(top + 12, (vh - r.height) / 2));
    showPick(el);
  }

  function onPickClick(e) {
    if (pickHost && pickHost.contains(e.target)) return; // the bar's button and the Remove menu
    e.preventDefault();
    e.stopPropagation();
    // With the menu open the pointer has moved on from the block it is about.
    const node = (!cutMenuOpen() && pickHoverNode) || pickBlockAt(e.clientX, e.clientY);
    if (node) takePick(node);
  }
  const takePick = (node) => (cutting ? openCutMenu(node) : endPicker(node));

  function onPickScroll() {
    if (pickHoverNode) positionPickBox(pickHoverNode);
    if (cutting) { drawMarks(); placeCutMenu(); }
  }

  // The picker's keys, taken before the page can act on them: on `window`, ahead of the page's own
  // document listeners, with the keyup that follows. With Ctrl, Alt or Cmd they are the browser's.
  const PICK_KEYS = {
    ArrowLeft: () => stepPick(-1),
    ArrowRight: () => stepPick(1),
    ArrowUp: () => {
      const p = pickHoverNode && pickHoverNode.parentElement;
      if (p && p !== document.documentElement && p !== document.body) showPick(p);
    },
    ArrowDown: () => {
      const c = pickHoverNode && pickHoverNode.firstElementChild;
      if (c) showPick(c);
    },
    Enter: () => { if (pickHoverNode) takePick(pickHoverNode); },
    Escape: () => { if (cutMenuOpen()) closeCutMenu(); else endPicker(null); },
  };
  const pickKeysDown = new Set(); // outlives the picker: Enter and Esc are let go after it has closed
  function onPickKey(e) {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      return OBR.tabWithin(e, cutMenuOpen() ? pickRoot.querySelector('.obr-cutmenu') : pickRoot);
    }
    const act = !e.ctrlKey && !e.altKey && !e.metaKey && PICK_KEYS[e.key];
    if (pickRoot.activeElement && pickRoot.activeElement.tagName === 'INPUT') { // the wording in the Remove menu
      e.stopImmediatePropagation(); // typed text is not the page's shortcuts
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!e.repeat) pickRoot.activeElement.closest('.obr-cutopt').querySelector('button').click(); }
      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); pickKeysDown.add(e.key); closeCutMenu(); }
      return;
    }
    // Enter on a button of the picker's own is a press of it, once: the menu opens under a held key.
    if (!act || (e.key === 'Enter' && e.target === pickHost && !e.repeat)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    pickKeysDown.add(e.key);
    if (e.key === 'Enter' && e.repeat) return; // still held from the press on ⌖ Pick that opened this
    if (/^Arrow/.test(e.key)) closeCutMenu(); // on to another block
    act();
  }
  window.addEventListener('keyup', (e) => { if (pickKeysDown.delete(e.key)) e.stopImmediatePropagation(); }, true);

  // `forCut` is ⊘ Remove: { place, article }, see startRemover.
  function startPicker(forCut) {
    if (pickerActive || !active) return;
    closePop(); // the hint banner can start a pick while Aa is open
    endActiveFlip();
    const at = forCut ? readingAnchors() : null; // measured while the reader still shows
    buildPickHost();
    pickerActive = true;
    cutting = forCut || null;
    pickRoot.querySelector('.obr-pickhow').innerHTML = OBR.t(cutting ? 'readerCutBar' : 'readerPickBarInstruction');
    pickRoot.querySelector('.obr-pickcancel').textContent = OBR.t(cutting ? 'readerCutBack' : 'readerPickBarCancel');
    pickBox.classList.toggle('obr-cutting', !!cutting);
    pickHoverNode = null;
    pickBox.hidden = true;
    pickLabel.hidden = true;
    pickHost.style.display = '';
    // Reveal the real page: hide the reader and unlock scroll so the user can reach
    // the content (restored in endPicker, mirroring open()/close()).
    host.style.display = 'none';
    unlockScroll();
    unlockScroll = null;
    document.addEventListener('mousemove', onPickMove, true);
    document.addEventListener('click', onPickClick, true);
    window.addEventListener('keydown', onPickKey, true);
    window.addEventListener('scroll', onPickScroll, true);
    if (cutting) {
      // The page may stand where the reader opened: bring it to what is being read now, clear of
      // the bar. Nothing is marked at first, since no block is more likely than another.
      try { if (syncPage(at)) window.scrollBy({ top: -pickTop() - 12, behavior: 'instant' }); } catch (e) { /* the page stays where it is */ }
      drawMarks();
      return;
    }
    const first = firstPick();
    if (first) showPick(first);
  }

  function disposePicker() {
    pickerActive = false;
    document.removeEventListener('mousemove', onPickMove, true);
    document.removeEventListener('click', onPickClick, true);
    window.removeEventListener('keydown', onPickKey, true);
    window.removeEventListener('scroll', onPickScroll, true);
    if (cutting) { closeCutMenu(); cutting = null; drawMarks(); }
    if (pickHost) pickHost.style.display = 'none';
    pickHoverNode = null;
  }

  function endPicker(node) {
    if (!pickerActive) return;
    const cut = cutting;
    disposePicker();
    // Restore the reader: re-lock scroll and show the host again.
    unlockScroll = OBR.lockPageScroll();
    host.style.display = '';
    overlay.focus({ preventScroll: true });
    fitControls(); // a resize during the pick was skipped while the host was hidden
    OBR.refreshWindowFs(syncFsBtn); // and so was the browser's own full screen coming or going
    if (cut && cut.article) {
      openedByAuto = false; // working on the article is reading it, however the reader opened
      showArticle(cut.article, cut.place);
      if (cut.unsaved) flashStatus(OBR.t('readerCutSaveFailed'));
    } else if (node) {
      beginArticle(''); // a one-shot pick has no saved position
      lastArticle = readPage(() => extractFromNode(node));
      showCut = false;
      pickNode = node;
      contentSource = 'pick-manual';
      renderContent(lastArticle);
      renderStatus();
      articleFrame(() => layout(false));
      watchMedia();
    } else {
      // Cancelled: content is unchanged, but a window resize may have been skipped while
      // the overlay was hidden — re-paginate for the current viewport, keeping the place.
      articleFrame(relayoutKeepingPlace);
    }
    if (rulesStale) syncRules();
    showChrome();
  }

  /* ----------------------------------------------------------------- ⊘ Remove
   * Point at a piece on the page and say how far the rule reaches: this kind of box, paragraphs
   * that begin this way, or only this one. It is the picker above with a menu in place of the
   * pick, and it stays on the page, so several pieces go in one visit. Each choice is tried on
   * the article before it is offered, by the same leaveOut that will apply it: the count and the
   * red marks are what the reader would leave out, never what merely matches on the page. */
  let cutting = null; // while the page is shown for ⊘ Remove: { place, article, unsaved }; `article` once something was removed

  // Rules reach a whole-page read and a picked block, and need an article to work on.
  const canCut = () => !!(lastArticle && lastArticle.whole);
  function startRemover() {
    if (active && !pickerActive && canCut()) startPicker({ place: placeNow(), article: null, unsaved: false });
  }

  // Where the reader is, for a new rendering of the same article: the blocks that begin on this
  // spread, in order, since the first may be what is about to go, and the fraction as a fallback.
  function placeNow() {
    const from = currentSpread * pagesPerSpread, keys = [];
    for (const [key, el] of renderedBlocks()) {
      const col = colOfEl(el);
      if (col >= from + pagesPerSpread) break;
      if (col >= from) keys.push(key);
    }
    return { keys, f: readingFraction() };
  }
  // A change to the pieces left out is a new layout of the same reading.
  function showArticle(article, place) {
    if (!article.cut.length) showCut = false;
    lastArticle = article;
    renderContent(article);
    const blocks = renderedBlocks(), key = place.keys.find((k) => blocks.has(k));
    restoreAnchor = key ? { first: blocks.get(key) } : place.f;
    renderStatus();
    articleFrame(() => layout(false));
    watchMedia();
  }
  const recut = () => showArticle(leaveOut(lastArticle, cuts), placeNow());

  // Change the site's saved rules. `cuts` holds the change already.
  let rulesSaved = Promise.resolve(true);
  const saveRules = (edit) => { rulesSaved = OBR.editRemoved(siteHost(), edit); return rulesSaved; };
  // The rules changed in Options, which the status menu opens, or in another tab. The picker shows
  // the page, so there it waits for the reader to be back.
  let rulesStale = false;
  function syncRules() {
    rulesStale = pickerActive || !canCut(); // a literal selection can become a pick later
    if (rulesStale) return;
    const owner = reading;
    rulesSaved.then(() => OBR.loadRemoved(siteHost())).then((rules) => {
      if (!active || reading !== owner || !canCut()) return;
      if (pickerActive) { rulesStale = true; return; }
      if (rules.join('\n') === cuts.filter((c) => c.rule).map((c) => c.rule).join('\n')) return; // this page's own change
      cuts = rules.map((rule) => ({ rule })).concat(cuts.filter((c) => c.el));
      recut();
    });
  }

  // One class says "this kind of box" when it matches no more of the page than all the element's
  // classes together do, the longest such name first; else all of them do; else its id. A name that
  // holds a state ("is-open"), or nothing but words of layout ("alignnone", "post-image"), says
  // nothing about a kind: on the next article it can be any picture.
  const STATE_WORD = /^(active|current|loaded|loading|lazy\w*|shown|visible|hidden|hover|focus|open|opened|closed)$/;
  const LAYOUT_WORD = new RegExp('^(align\\w*|size|full|wide|narrow|large|medium|small|thumbnail|image|images|img|picture|photo|figure'
    + '|media|video|responsive|fluid|container|wrapper|wrap|inner|outer|row|rows|col|cols|column|columns|grid|flex|block|blocks|inline'
    + '|section|box|item|items|content|text|body|main|article|post|entry|story|page|paragraph|left|right|center|centre|top|bottom'
    + '|middle|start|end|between|justify|clear|clearfix|float|gap|space|margin|padding|border|rounded|shadow|font|bold|relative'
    + '|absolute|overflow|width|height|auto|none|default|style|layout|has|with|the|and)$');
  const wordsIn = (name) => name.split(/[-_]+|(?<=[a-z])(?=[A-Z])/).map((w) => w.toLowerCase());
  const namesState = (c) => wordsIn(c).some((w) => STATE_WORD.test(w));
  const namesKind = (c) => !namesState(c) && wordsIn(c).some((w) => /^(ad|pr|[a-z]{3,})$/.test(w) && !LAYOUT_WORD.test(w));
  function boxSelector(el) {
    const count = (sel) => document.querySelectorAll(sel).length;
    const names = rankClasses(el, 2).filter(namesKind)
      .sort((a, b) => b.length - a.length).map((c) => '.' + CSS.escape(c));
    if (!names.length) return /^[A-Za-z][\w-]{2,39}$/.test(el.id) && !/\d{3,}/.test(el.id) ? '#' + el.id : '';
    const all = names.join(''), n = count(all);
    const sel = names.find((c) => count(c) === n) || all;
    return sel.length < OBR.REMOVED_RULE_MAX_LEN - 4 ? sel : '';
  }
  // `el`, then the boxes round it that hold nothing more: the class is often on the wrapper.
  function wrappersOf(el) {
    const size = (n) => lineOf(n).length + ' ' + (n.querySelectorAll('img, video').length + (n.matches('img, video') ? 1 : 0));
    const out = [el], own = size(el);
    for (let p = el.parentElement; p && p !== document.body && size(p) === own; p = p.parentElement) out.push(p);
    return out;
  }
  // The wording offered for a paragraph: up to its first colon ("Also:"), else its first three
  // words, or the first few characters of a script that puts no spaces between words.
  const LABEL = /^[^:：]{1,40}[:：]/;
  function openingWords(line) {
    const label = LABEL.exec(line);
    if (label) return label[0];
    const letter = /[\p{L}\p{N}]/u.exec(line); // past an emoji or a dash that opens the line
    if (!letter || SPACED.test(letter[0])) return line.split(' ').slice(0, 3).join(' ').slice(0, 60).trim();
    const phrase = /^.{2,8}?[，。！？、；]/u.exec(line);
    return (phrase ? phrase[0] : Array.from(line).slice(0, 6).join('')).trim();
  }

  // As many whole words of a long line as fit in 60 characters.
  function firstWords(line) {
    const chars = Array.from(line).slice(0, 60);
    while (chars.length && !beginsWith(line, chars.join(''))) chars.pop();
    return chars.join('').trim();
  }
  // The selector for a picture by its file, with the folder it is in, since "original.jpg" can be any
  // picture; in data-src until a lazy one loads. '' when the address names no picture file, or a
  // placeholder's. Never the query: it can hold a token, and rules sync.
  function byPictureFile(pic) {
    const path = ['src', 'data-src'].map((a) => (pic.getAttribute(a) || '').split(/[?#]/)[0])
      .find((p) => /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/i.test(p) && !OBR.DECOY_URL_RE.test(p));
    if (!path) return '';
    const file = /(^|\/)[^/]+(\/[^/]+)?$/.exec(path)[0].slice(-60);
    const is = (file[0] !== '/' && path.startsWith(file) ? '^=' : '*=') + JSON.stringify(file); // "ad.jpg" is not "road.jpg"
    return `:is([src${is}],[data-src${is}])`;
  }
  // Rules for a piece that has no name of its own, the surest first: the file of its picture, its layout
  // names with its words, its place on the page. The last can be anything in the next article, so the menu
  // says so. A piece of one paragraph is known by all of it, a box of several by the whole first one, or
  // by its label ("Read next:"); a caption alone does not tell which picture it is under.
  function plainRules(el) {
    const lines = textBlocks(el), more = lines.length > 1, line = lineOf(more ? lines[0] : el);
    const label = more && LABEL.exec(line), whole = !label && line.length <= 60;
    const words = whole ? line : label ? label[0] : firstWords(line);
    const said = words && ` "${words}"${whole ? '' : '*'}${more ? ' +' : ''}`;
    const tag = CSS.escape(el.localName);
    const names = rankClasses(el, 2).filter((c) => !namesState(c) && !/\d/.test(c)).slice(0, 3).map((c) => '.' + CSS.escape(c)).join('');
    const pic = el.matches('img') ? el : el.querySelector('img');
    const file = pic && !more && byPictureFile(pic);
    const t = more ? 'readerCutKind' : 'readerCutAlways';
    return [
      file && !line && { t, rule: 'img' + file },
      file && said && { t, rule: tag + ':has(' + file + ')' + said },
      said && (more || !pic) && { t, rule: tag + names + said },
      { t: 'readerCutPlace', rule: structuralPath(el, true) || '' },
    ].filter((o) => o && o.rule).map((o) => ({ t: o.t, rule: 'css:' + o.rule }))
      .filter((o) => o.rule.length <= OBR.REMOVED_RULE_MAX_LEN && squash({ textContent: o.rule }) === o.rule); // as the store keeps it
  }

  // What `cut` would take out of the article on screen: { cut, article, pieces }.
  function tryCut(cut) {
    const article = leaveOut(lastArticle, cuts.concat(cut));
    return { cut, article, pieces: article.cut.filter((p) => p.cut === cut) };
  }
  // The page can draw a block anew after it was read: the element it was then.
  const asRead = (el) => (lastArticle.els.includes(el) ? el : lastArticle.els.find((was) => was.isEqualNode(el)) || el);
  function cutOptions(el) {
    if (onPage((cutting.article || lastArticle).cut).some((gone) => gone.contains(el))) return { note: 'readerCutNothing' };
    const once = tryCut({ el: asRead(el) });
    if (!once.pieces.length) return { note: once.article.skipped.includes(once.cut) ? 'readerCutAll' : 'readerCutNothing' };
    const opts = [];
    if (siteHost()) {
      const size = (a) => (a.kept != null ? a.kept : a.whole.textContent).replace(/\s+/g, '').length;
      const now = size(cutting.article || lastArticle);
      for (const box of wrappersOf(el)) {
        const sel = boxSelector(box);
        const kind = sel && tryCut({ rule: 'css:' + sel });
        // A class that takes most of the article is the site's name for a paragraph, not for a box.
        if (kind && kind.pieces.length && size(kind.article) * 2 >= now) { opts.push(Object.assign(kind, { t: 'readerCutKind' })); break; }
      }
      const lines = isTextBlock(el) ? [el] : textBlocks(el);
      const words = lines.length === 1 ? openingWords(lineOf(lines[0])) : '';
      const worded = words && tryCut({ rule: words });
      if (worded && worded.pieces.length) opts.push(Object.assign(worded, { t: 'readerCutWords' }));
      // Whatever can go this time can go for good: the user points, sees the marks and can undo it.
      const holds = (a) => size(a) + ' ' + (a.content.match(/<(img|picture|svg|video|audio|canvas|math|object|embed|hr)\b/gi) || []).length;
      const takesAll = (o) => holds(o.article) === holds(leaveOut(lastArticle, cuts.concat(o.cut, once.cut)));
      if (!opts.some(takesAll)) {
        for (const { t, rule } of plainRules(el)) {
          const o = tryCut({ rule });
          if (!o.pieces.length || !takesAll(o)) continue;
          opts.push(Object.assign(o, { t: o.pieces.length > 1 ? 'readerCutKind' : t })); // two of them are not "this one"
          break;
        }
      }
    }
    opts.push(Object.assign(once, { t: 'readerCutOnce' }));
    return { opts };
  }

  let cutWait = 0; // the wording field's pause before its count
  const cutMenuOpen = () => !!cutting && !pickRoot.querySelector('.obr-cutmenu').hidden;
  function closeCutMenu() {
    clearTimeout(cutWait);
    cutWait = 0;
    if (!cutMenuOpen()) return;
    if (pickRoot.activeElement) pickRoot.activeElement.blur(); // a hidden button would still take the next Enter
    pickRoot.querySelector('.obr-cutmenu').hidden = true;
    drawMarks();
  }
  function openCutMenu(el) {
    closeCutMenu();
    showPick(el);
    const menu = pickRoot.querySelector('.obr-cutmenu');
    const { opts, note } = cutOptions(el);
    menu.innerHTML = `<div class="h">${escapeHTML(OBR.t('readerCutHead', [siteHost() || document.title]))}</div>`
      + (note ? `<div class="n">${escapeHTML(OBR.t(note))}</div>` : '');
    const turnOn = (row, o) => {
      menu.querySelectorAll('.obr-cutopt').forEach((r) => r.classList.toggle('on', r === row));
      drawMarks(o.pieces);
    };
    (opts || []).forEach((o) => {
      const row = document.createElement('div');
      row.className = 'obr-cutopt';
      // The field sits wherever the language puts it in the sentence.
      const [before, after = ''] = OBR.t(o.t, ['\uE000']).split('\uE000');
      row.innerHTML = `<button></button><div class="t">${escapeHTML(before)}${o.t === 'readerCutWords'
        ? '<input type="text" maxlength="80" spellcheck="false">' : ''}${escapeHTML(after)}</div><div class="s"></div>`;
      const go = row.querySelector('button'), field = row.querySelector('input'), sub = row.querySelector('.s');
      const describe = () => {
        const n = [String(o.pieces.length)];
        const reach = OBR.t(o.cut.el ? 'readerCutOnceNote' : 'readerCutEveryMarked', n);
        sub.innerHTML = o.cut.el ? escapeHTML(reach)
          : `<span class="p">${escapeHTML(OBR.t('readerCutEvery', n))}</span><span class="m">${escapeHTML(reach)}</span>`;
        go.setAttribute('aria-label', before + (field ? field.value : '') + after + '. ' + reach);
        go.disabled = !o.pieces.length;
      };
      if (field) {
        field.value = o.cut.rule;
        field.setAttribute('aria-label', before + after);
        const read = () => { clearTimeout(cutWait); cutWait = 0; Object.assign(o, tryCut({ rule: squash({ textContent: field.value }) })); describe(); turnOn(row, o); };
        field.addEventListener('input', () => { clearTimeout(cutWait); cutWait = setTimeout(read, 250); go.disabled = false; });
        field.addEventListener('focus', () => turnOn(row, o));
        go.addEventListener('click', () => { if (cutWait) read(); }); // Enter ahead of the count
      }
      describe();
      row.addEventListener('mouseenter', () => turnOn(row, o));
      go.addEventListener('focus', () => turnOn(row, o));
      go.addEventListener('click', () => { if (o.pieces.length) takeCut(o); });
      menu.appendChild(row);
    });
    menu.hidden = false;
    placeCutMenu();
    drawMarks([]);
    const first = menu.querySelector('.obr-cutopt');
    if (first) { first.querySelector('button').focus({ preventScroll: true }); turnOn(first, opts[0]); }
  }
  // Under the block, above it where there is no room, and always inside the window.
  function placeCutMenu() {
    if (!cutMenuOpen() || !pickHoverNode) return;
    const menu = pickRoot.querySelector('.obr-cutmenu'), r = pickHoverNode.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const top = r.bottom + 12 + h <= vh - 8 ? r.bottom + 12 : r.top - 12 - h;
    menu.style.left = Math.max(8, Math.min(r.left + 30, vw - 8 - w)) + 'px';
    menu.style.top = Math.max(pickTop(), Math.min(top, vh - 8 - h)) + 'px';
  }
  function takeCut({ cut, article }) {
    const at = cutting;
    cuts = cuts.concat(cut);
    at.article = article;
    if (cut.rule) {
      saveRules({ add: cut.rule }).then((ok) => {
        if (ok) return;
        if (cutting === at) at.unsaved = true; else flashStatus(OBR.t('readerCutSaveFailed'));
      });
    }
    closeCutMenu();
    pickHoverNode = null;
    pickBox.hidden = pickLabel.hidden = true;
    drawMarks();
  }

  // Over the page: what is already removed, and in red what the choice in hand would remove.
  let inRed = [];
  function drawMarks(pieces) {
    if (!pickRoot) return;
    if (pieces || !cutMenuOpen()) inRed = pieces || []; // else a scroll: the same ones, moved
    const gone = cutting ? (cutting.article || lastArticle).cut : [];
    const box = pickRoot.querySelector('.obr-marks');
    box.textContent = '';
    const put = (list, cls, text) => onPage(list).forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > window.innerHeight) return;
      const m = document.createElement('div');
      m.className = cls;
      m.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
      m.textContent = text;
      box.appendChild(m);
    });
    put(gone, 'obr-mark obr-gone', OBR.t('readerCutGone'));
    put(inRed, 'obr-mark', '');
  }
  // The page's own elements for some pieces, as they are now. A paragraph matched by its wording is
  // found by its text, in the story being read when the page stacks several.
  function onPage(pieces) {
    const keys = new Set(pieces.filter((p) => !p.el).map((p) => p.key)), story = lastArticle.story;
    return pieces.filter((p) => p.el).map(({ el }) => (el.isConnected ? el : Array.from(document.getElementsByTagName(el.tagName)).find((now) => now.isEqualNode(el)) || el))
      .concat(keys.size ? textBlocks(story && story.isConnected ? story : document.body).filter((el) => keys.has(blockKey(el))) : []);
  }

  /* What was removed, back in its place in grey, each piece with a button that stops the rule. */
  function markShownCuts() {
    const last = new Map(); // piece -> its last box: Readability can leave one in several
    pagesEl.querySelectorAll('[' + CUT + ']').forEach((n) => {
      if (n.parentElement.closest('[' + CUT + ']')) return;
      n.classList.add('obr-cut');
      last.set(n.getAttribute(CUT), n);
    });
    last.forEach((n, id) => {
      const b = document.createElement('button');
      b.className = 'obr-cut-stop';
      b.dataset.cut = id;
      b.textContent = OBR.t('readerCutStop');
      if (n.textContent.trim()) (textBlocks(n).pop() || n).append(b); else n.after(b); // a picture holds no button
    });
  }
  // Put back everything `cut` took out, here and, for a rule, in later articles.
  function dropCut(cut) {
    cuts = cuts.filter((c) => c !== cut);
    if (cut.rule) {
      saveRules({ remove: [cut.rule] })
        .then((ok) => { if (!ok) flashStatus(OBR.t('readerCutSaveFailed')); });
    }
    recut();
  }

  /* -------------------------------------------------------------- status pill */
  // The reader's one status surface: why it opened (auto-open) and where its text came from
  // (a saved pick, a block just picked, a whole-page read that looks wrong), each with its
  // actions behind a click. It sits in the blank band under the text (see .obr-status), so it
  // covers no words and stays up for the whole open; nothing here needs a dismiss.
  // 'whole' speaks up ONLY when the extraction looks suspect (extractionSuspect); 'selection',
  // and a confident whole-page read, add nothing.
  function renderStatus() {
    if (!statusEl) return;
    const segs = [];
    const items = [];
    if (contentSource === 'whole') {
      // A TOTAL failure is excluded: renderContent already drew the empty state, which carries
      // both offers, and repeating them here would show the same offer twice.
      if (extractionSuspect && lastArticle) {
        // ⌖ Pick is the fix the user can apply; ⚠ Report is the one they can apply when it
        // cannot be fixed from here. This is the moment the toolbar's own ⚠ is least likely to
        // be found — the page looks broken, so nobody goes hunting through the chrome for it.
        segs.push(OBR.t('readerHintWrongContent'));
        items.push({ act: 'start', key: 'readerHintPickBlock' }, { act: 'report', key: 'readerHintReport' });
      }
    } else if (contentSource === 'pick-manual') {
      segs.push(OBR.t('statusPickedBlock'));
      items.push({ lab: 'readerHintPickedBlock' }, { act: 'save', key: 'readerHintSaveForSite' },
        { act: 'start', key: 'statusRepick' });
    } else if (contentSource === 'pick-saved') {
      segs.push(OBR.t('statusSavedPick'));
      // Pick again sits beside the escapes: a saved pick gone wrong on this page is when it is
      // wanted, and the toolbar's ⌖ Pick has hidden itself by then (or sits in ⋯ when narrow).
      items.push({ lab: 'readerHintAutoPicked' }, { act: 'fullpage', key: 'readerHintUseFullPage' },
        { act: 'start', key: 'statusRepick' }, { act: 'clear', key: 'readerHintClearPick' });
    }
    const { cut = [], skipped = [] } = lastArticle || {};
    const byRule = cut.some((p) => p.cut.rule);
    if (cut.length) {
      segs.push(OBR.t(showCut ? 'statusRemovedShown' : 'statusRemoved', [String(cut.length)]));
      if (byRule) items.push({ lab: 'statusRemovedBy' });
      items.push({ act: 'cut-show', key: showCut ? 'statusRemovedHide' : 'statusRemovedShow' }, { act: 'cut-undo', key: 'statusRemovedUndo' });
    } else if (skipped.length) segs.push(OBR.t('statusRuleSkipped'));
    skipped.forEach((c) => items.push({ lab: 'statusRuleSkippedWhy', subs: [c.rule] }));
    if (byRule || skipped.length) items.push({ act: 'cut-edit', key: 'statusRemovedEdit', subs: [siteHost()] });
    // Last, so a phone-width pill that cuts its label short cuts "Esc closes", which a phone has
    // no key for, rather than the content state. On a wide window the whole label shows: the
    // "Esc closes" escape the spec promises on every auto-open.
    if (autoOpened) {
      segs.push(OBR.t('autoChipOpened'));
      items.push({ act: 'stop-auto', key: 'autoChipStop' });
    }
    showStatus(segs.join(' · '), items);
  }

  // Rewrites the label and the menu items only: the pill button and both click listeners are
  // built once, and replacing the button would leave it without its togglePop listener.
  function showStatus(label, items) {
    clearTimeout(statusFlashTimer); // the last message's: it would wipe this one
    statusLabelEl.textContent = label;
    statusMenuEl.innerHTML = items.map((it) => (it.lab
      ? `<div class="obr-pop-lab">${escapeHTML(OBR.t(it.lab, it.subs))}</div>`
      : `<button class="obr-menuitem" role="menuitem" data-pick="${it.act}">${escapeHTML(OBR.t(it.key, it.subs))}</button>`)).join('');
    const actionable = items.some((it) => it.act);
    statusPill.disabled = !actionable; // a flashed message has nothing to open
    statusEl.classList.toggle('obr-status-msg', !actionable);
    if (!actionable && openPop === 'status') closePop();
    statusEl.hidden = !label;
    overlay.classList.toggle('obr-has-status', !!label);
    fitStatus();
  }

  // The footer reserves the pill's width on its left (.obr-has-status .obr-footer), so the page
  // count and key hint never slide under it. Measured, because the label differs by locale and
  // by state. Only while shown: a hidden host measures zero, and fitControls re-runs this once
  // the reader is on screen and on every resize.
  function fitStatus() {
    if (!built || !active || !statusEl) return;
    overlay.style.setProperty('--obr-status-w', (statusEl.hidden ? 0 : statusEl.offsetWidth) + 'px');
  }

  // A one-line message in the pill (a save error, "auto-open turned off"), then back to state.
  function flashStatus(msg) {
    if (!statusEl) return;
    showStatus(msg, []);
    statusFlashTimer = setTimeout(renderStatus, STATUS_FLASH_MS);
  }

  function handlePickHint(action) {
    closePop(); // an action ends the menu it came from; it must not hold the chrome up after
    if (action === 'stop-auto') {
      const gen = openGen;
      return OBR._stopAutoHere().then((ok) => {
        if (!active || gen !== openGen) return;
        if (ok === false) return flashStatus(OBR.t('optSaveFailed'));
        autoOpened = false;
        if (ok) flashStatus(OBR.t('autoChipStopped')); else renderStatus();
      });
    }
    if (action === 'start') return startPicker();
    if (action === 'cut-show') { showCut = !showCut; return showArticle(lastArticle, placeNow()); }
    if (action === 'cut-edit') return OBR.openOptions && OBR.openOptions(siteHost(), 'removed');
    if (action === 'cut-undo') { // the newest that took something out of this article
      const here = new Set(lastArticle.cut.map((p) => p.cut));
      const cut = cuts.filter((c) => here.has(c)).pop();
      return cut && dropCut(cut);
    }
    // Carry WHY we flagged it, in the same slot the paint check uses: a report saying "the
    // reader showed 9 words on a page with 31" is actionable without a reproduction.
    // Reported separately from the hint bar's button: 'suspect-extraction' would be a lie here.
    // Readability returned NOTHING, which is a different report and a different fix.
    if (action === 'report-empty') {
      return OBR.reportBroken && OBR.reportBroken({
        source: 'empty-state', mode: 'text',
        failure: { state: 'no-article', by: '' },
      });
    }
    if (action === 'report') {
      const words = (() => { try { return pageWordsFor(lastArticle); } catch (e) { return 0; } })();
      return OBR.reportBroken && OBR.reportBroken({
        source: 'pick-hint', mode: 'text', proseWords: words,
        failure: { state: 'suspect-extraction', by: lastArticle
          ? countWords(lastArticle.textContent) + ' of ' + words + ' words kept' : 'no article' },
      });
    }
    if (action === 'save') return saveCurrentPick();
    if (action === 'fullpage') return reExtractWholePage();
    if (action === 'clear') return clearCurrentPick();
  }

  /* ------------------------------------------------------ saved-pick selectors */
  // Class names that read as semantic content containers — preferred over utility/
  // hashed classes so a saved selector is both robust and human-readable.
  const SEMANTIC_CLASS = /(content|article|post|entry|body|main|story|prose|read|text)/i;

  // el's classes that are plausibly stable (no hashes / build-tool gibberish), ranked
  // semantic-first then shortest. These make a selector survive layout tweaks and other
  // pages of the same site far better than an nth-of-type path does.
  function rankClasses(el, min = 3) {
    const list = Array.prototype.filter.call(el.classList || [], (c) =>
      /^[A-Za-z][\w-]*$/.test(c) && c.length >= min && c.length <= 40 && !/\d{4,}/.test(c) && !/^css-/i.test(c));
    return list.sort((a, b) => (SEMANTIC_CLASS.test(b) - SEMANTIC_CLASS.test(a)) || (a.length - b.length));
  }

  // Last-resort exact path: walk up to the nearest unique id, emitting tag:nth-of-type
  // segments. Brittle (breaks on layout change / differs per page) but always exact.
  // `anyArticle`: for the site's other articles too, so it starts only at an id made of layout words
  // ("main-content"): one with a number ("post-81234") or a title in it is this article's own.
  function structuralPath(el, anyArticle) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && !(anyArticle && !wordsIn(node.id).every((w) => LAYOUT_WORD.test(w))) && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      const tag = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (!parent) { parts.unshift(tag); break; }
      const sameTag = Array.prototype.filter.call(parent.children, (c) => c.tagName === node.tagName);
      parts.unshift(sameTag.length > 1 ? tag + ':nth-of-type(' + (sameTag.indexOf(node) + 1) + ')' : tag);
      node = parent;
    }
    const sel = parts.join(' > ');
    try { return document.querySelector(sel) === el ? sel : null; } catch (e) { return null; }
  }

  // Build a CSS selector for persisting a pick. Prefer the SHORTEST readable selector
  // that uniquely identifies `el` on this page — a unique id, then a lone <main>/<article>
  // or [role], then a tag+stable-class / bare class — because those also tend to keep
  // matching across the site's other pages and survive markup changes. Falls back to an
  // exact structural path only when nothing readable is unique. Returns null if even that
  // can't round-trip (then we don't offer Save). Exposed for tests.
  function cssPathFor(el) {
    if (!el || el.nodeType !== 1) return null;
    try {
      const uniq = (sel) => {
        try { const m = document.querySelectorAll(sel); return m.length === 1 && m[0] === el; }
        catch (e) { return false; }
      };
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role');
      const cands = [];
      if (el.id) cands.push('#' + CSS.escape(el.id));
      if (tag === 'main' || tag === 'article') cands.push(tag);
      if (role) cands.push(tag + '[role="' + role + '"]', '[role="' + role + '"]');
      for (const cls of rankClasses(el)) cands.push(tag + '.' + CSS.escape(cls), '.' + CSS.escape(cls));
      for (const c of cands) if (uniq(c)) return c;
      return structuralPath(el);
    } catch (e) { return null; }
  }
  OBR._cssPathFor = cssPathFor;

  // Resolve a saved selector to an article. 0 matches → null (caller falls back to the
  // whole page); 1 → that block; N>1 → all matches MERGED in document order (so a
  // multi-matching selector like ".intro, .body" reads every region as one document).
  // This is what makes the editable selector flexible without a multi-select picker.
  function extractFromSelector(sel) {
    if (!sel) return null;
    let nodes;
    try { nodes = document.querySelectorAll(sel); } catch (e) { return null; }
    if (!nodes || !nodes.length) return null;
    if (nodes.length === 1) return extractFromNode(nodes[0]);
    const wrapper = document.createElement('div');
    nodes.forEach((n) => wrapper.appendChild(noteCopy(n, n.cloneNode(true))));
    return extractFromNode(wrapper);
  }
  OBR._extractFromSelector = extractFromSelector;


  // The reading-position key of a whole-page read. A stacked story other than the first goes by its
  // headline (storyKey), not by the page's address: that changes as the page scrolls, and near a
  // headline it is still the story's above, whose place this one must neither open at nor overwrite.
  function wholeKey(article) {
    return (article && article.storyKey) || (OBR.positionKey ? OBR.positionKey() : '');
  }
  const pickKey = () => OBR.positionKey ? OBR.positionKey() + '#pick' : '';

  // Re-render with the whole-page extraction (the "Use full page" affordance). Does
  // NOT clear a saved pick — it's a one-shot escape for this session.
  async function reExtractWholePage() {
    const owner = reading;
    const article = readPage(extractArticle);
    const key = wholeKey(article);
    const entry = key && OBR.loadPositionEntry ? await OBR.loadPositionEntry(key) : null;
    if (!active || pickerActive || owner !== reading) return;
    beginArticle(key);
    lastArticle = article;
    showCut = false;
    pickNode = null;
    contentSource = 'whole';
    extractionSuspect = false; // the user explicitly chose the full page — don't second-guess it
    restoreAnchor = lastClose && lastClose.key === key ? lastClose.f : entry && entry.f;
    priorMs = entry && entry.ms || 0;
    priorFin = !!(entry && entry.fin);
    renderContent(lastArticle);
    renderStatus();
    articleFrame(() => layout(false));
    watchMedia();
  }

  function saveCurrentPick() {
    if (!pickNode) return;
    const sel = cssPathFor(pickNode);
    if (!sel) return flashStatus(OBR.t('readerPickSaveNoSelector'));
    if (!OBR.savePick) return;
    const owner = reading;
    const key = pickKey();
    OBR.savePick(OBR.normalizeHost(location.href), sel).then((ok) => {
      if (!active || owner !== reading) return;
      if (ok === false) return flashStatus(OBR.t('readerPickSaveStorageFull'));
      contentSource = 'pick-saved'; // now the durable per-site pick
      reading.key = key;
      persistPosition();
      if (finishedThisOpen) recordFinish();
      renderStatus();
    });
  }

  async function clearCurrentPick() {
    const owner = reading;
    const ok = await OBR.clearPick(OBR.normalizeHost(location.href));
    if (!active || owner !== reading || pickerActive) return;
    if (!ok) return flashStatus(OBR.t('optSaveFailed'));
    reExtractWholePage();
  }

  // "Article-ness" signal for the toolbar auto-mode (gallery.js `_autoToggle`): the
  // number of words that live in SUBSTANTIAL prose blocks on the page. The counting
  // itself (the CJK-aware tokenizer + leaf-block walk) lives in settings.js as
  // OBR._proseStats / OBR._countWords, so the auto-open sentinel — which loads only
  // settings.js + sentinel.js — shares the ONE implementation with the reader and
  // the gallery, and the verdicts always agree.
  function proseWordCount() { return OBR._proseStats().words; }
  OBR._articleWordCount = proseWordCount;
  // The same count without the prose of the stacked stories `article` left out: what the reading
  // time and the "Wrong content?" check go by. The icon's auto-mode judges the whole page.
  function pageWordsFor(article) { return proseWordCount() - ((article && article.otherWords) || 0); }

  // CJK-aware word count of a plain string — same TOKENIZATION as _proseStats (so the ratio
  // below isn't skewed by a Latin-vs-CJK scoring mismatch). Note it counts ALL of the extracted
  // text, whereas proseWordCount counts only substantial leaf p/blockquote/li blocks — a
  // deliberate asymmetry that inflates `kept`, biasing toward NOT flagging (fewer false nags).
  const countWords = (text) => OBR._countWords(text);
  // Does a whole-page extraction look wrong? True when it failed outright (placeholder showing),
  // or when it kept far less text than the live page actually has in prose — the "grabbed a
  // sidebar / related-list / truncated teaser" cases. A wrong block of SIMILAR size won't trip
  // this (the page's prose total includes it), so the ⌖ Pick button still covers that. It's a
  // HEURISTIC, not a guarantee: a short article on a comment-heavy page (Readability strips the
  // comments, proseWordCount counts them) can read as suspect and nag on a correct extraction —
  // acceptable, since the banner is non-blocking and the ⌖ Pick button is always there. Exposed
  // for tests.
  const SUSPECT_MIN_PROSE = 200;   // only judge pages with a substantial amount of real prose
  const SUSPECT_KEEP_RATIO = 0.5;  // kept < half the page's prose ⇒ probably the wrong block
  function wholeExtractionSuspect(article) {
    if (!article || !article.content) return true;
    let live = 0;
    try { live = pageWordsFor(article); } catch (e) { live = 0; }
    const kept = countWords(article.textContent);
    return live >= SUSPECT_MIN_PROSE && kept < live * SUSPECT_KEEP_RATIO;
  }
  OBR._wholeExtractionSuspect = wholeExtractionSuspect;

  function escapeHTML(s) {
    return String(s).replace(/[&<>"]/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  /* The reader prints the title itself (.obr-doc-h1), so a heading opening the body that repeats
   * it shows the title twice. Readability drops such a heading only when its word tokens match
   * the title's, and it tokenizes on \W: an all-CJK title yields no tokens and never matches, so
   * the echo survives on Chinese, Japanese and Korean pages. A selection, or a pick read as a raw
   * block, never passes through Readability at all. So it is dropped here, for every path at once: only a
   * heading with no text before it, and only when its text equals the whole title or one
   * separator-delimited part of it. A CJK title keeps the site name ("标题 - 站名", "标题_频道"),
   * which is why a whole-title match alone would miss it; matching a whole PART, never a
   * substring, is what keeps a section heading that merely shares a word with the title. */
  const TITLE_SEPS = /\s+[-–—|:\/\\>»·•]\s+|[|｜_–—»【】]|(?<=[぀-鿿가-힯])\s*-\s*|\s*-\s*(?=[぀-鿿가-힯])/u;
  const titleKey = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  /** The heading `root` opens with, or null. With text before it, it is a section's, not the title. */
  function openingHeading(root) {
    const h = root.querySelector('h1, h2, h3');
    if (!h) return null;
    const before = root.ownerDocument.createRange();
    before.setStart(root, 0);
    before.setEndBefore(h);
    return before.toString().trim() ? null : h;
  }
  function dropTitleEcho(article) {
    if (!article || !article.content || !article.title) return article;
    const keys = new Set([article.title, ...article.title.split(TITLE_SEPS)].map(titleKey).filter((k) => k.length >= 2));
    if (!keys.size) return article;
    const doc = new DOMParser().parseFromString(article.content, 'text/html');
    const h = openingHeading(doc.body);
    if (!h || !keys.has(titleKey(h.textContent))) return article;
    // A heading that matched the title's FIRST part, when no other part is longer, is the title
    // without the site name ("标题 - 站名"): print names the saved PDF after it. A later or
    // shorter part is as likely a channel or kicker ("读书频道", "Opinion"), so it is left alone.
    // The tag cannot tell them apart: Readability turns every h1 in the body into an h2.
    const heading = h.textContent.replace(/\s+/g, ' ').trim();
    const parts = article.title.split(TITLE_SEPS).map(titleKey).filter(Boolean);
    const hk = titleKey(heading);
    if (parts.length > 1 && hk === parts[0] && parts.every((k) => k.length <= hk.length)) {
      article.headingTitle = heading;
    }
    h.remove();
    article.content = doc.body.innerHTML;
    return article;
  }
  OBR._dropTitleEcho = dropTitleEcho;

  // Switch keys only after the old article's pending page turn and clock have been
  // charged to it. A re-render after Remove keeps the same key and clock.
  function beginArticle(key) {
    if (active) {
      flushPosition();
      if (contentSource === 'whole') rememberPosition();
      flushReadingTime();
      openedByAuto = false; // choosing content counts as reading it
    }
    reading = { key, measured: false };
    keptPlace = restoreAnchor = null;
    currentSpread = 0;
    navigated = finishedThisOpen = priorFin = false;
    priorMs = readMs = heldMs = 0;
  }

  function articleFrame(run) {
    const owner = reading;
    requestAnimationFrame(() => {
      if (active && reading === owner && !pickerActive) run();
    });
  }

  function renderContent(article) {
    reading.measured = false;
    clearSpotlight(); // its ranges point into the content being replaced
    // Mutates the article itself, so print and the Markdown export read the same body the
    // page shows. Once: a second pass could take the next heading for the title.
    if (article && !article.settled) {
      dropTitleEcho(article);
      if (article.full) article.full = dropTitleEcho({ title: article.title, content: article.full }).content;
      article.settled = true;
    }
    const title = article ? article.title : document.title;
    const byline = article && article.byline ? article.byline : '';
    // No article: an EMPTY STATE, not an error. Nothing failed — the page simply isn't one, and
    // a recipe index or a photo gallery is a perfectly good reason to land here. It also owns the
    // two ways out, which is why renderStatus() stays quiet on this path (see the guard there):
    // one offer on screen, not the same offer twice. Rendered as a block rather than as prose
    // because the body is where CONTENT goes, and alert chrome there would have to fight the
    // three themes, the reader's font-size setting and the column pagination at once.
    const body = article
      ? (showCut && article.full) || article.content
      : `<div class="obr-empty">
           <div class="obr-empty-ico" aria-hidden="true">📄</div>
           <div class="obr-empty-head">${escapeHTML(OBR.t('readerNoArticleHead'))}</div>
           <p class="obr-empty-body">${escapeHTML(OBR.t('readerNoArticleBody'))}</p>
           <div class="obr-empty-acts">
             <button class="obr-btn obr-empty-go" data-pick="start">${escapeHTML(OBR.t('readerHintPickBlock'))}</button>
             <button class="obr-btn" data-pick="report-empty">${escapeHTML(OBR.t('readerHintReport'))}</button>
           </div>
           <div class="obr-empty-alt">${escapeHTML(OBR.t('readerNoArticleAlt'))}</div>
         </div>`;
    titleEl.textContent = title || '';
    // Estimated reading time from the live-DOM prose word count (handles CJK too).
    const words = pageWordsFor(article);
    const mins = OBR.readingTimeMin ? OBR.readingTimeMin(words) : 0;
    if (metaEl) metaEl.textContent = mins ? OBR.t('readerReadingTime', [String(mins)]) : '';
    fitControls(); // the title and meta just changed width (a no-op until the host is shown)
    pagesEl.style.fontFamily = fontStack(settings);
    pagesEl.innerHTML =
      `<div class="obr-content">
         <h1 class="obr-doc-h1">${escapeHTML(title || '')}</h1>
         ${byline ? `<div class="obr-byline">${escapeHTML(byline)}</div>` : ''}
         ${body}
       </div>`;
    // A box for each outer table, in the rendered copy only: layout() makes the box of one wider
    // than its column scroll, and in vertical text each is a page of its own.
    pagesEl.querySelectorAll('table').forEach((t) => {
      // Lines only round a table with header cells and plain ones of its own: with one kind alone it
      // is often just a layout (some boards set a whole post in header cells).
      if (['th', 'td'].every((cell) => Array.from(t.rows).some((row) => row.querySelector(':scope > ' + cell)))) t.classList.add('obr-grid');
      if (t.parentElement.closest('table')) return;
      const box = document.createElement('div');
      box.className = 'obr-vtable';
      t.replaceWith(box);
      box.appendChild(t);
    });
    if (showCut && article && article.full) markShownCuts();
    // An element the site defined itself, with no words or pictures of its own inside, may draw itself
    // from its shadow root (a WeChat account card): sizeIslands() decides once it is on the page. One
    // that wraps part of the article flows like any other tag.
    pagesEl.querySelectorAll('.obr-content *').forEach((el) => {
      if (el instanceof HTMLElement && el.tagName.includes('-') && !el.textContent.trim()
        && !el.querySelector('img, picture, video, svg, iframe')) el.classList.add('obr-embed');
    });
    articleLang = (article && article.lang) || '';
    cjkArticle = !!article && cjkShare(proseOf(article)) >= CJK_MIN_SHARE;
    syncVertRow();
    applyFooterHint();
    // The empty state's buttons speak handlePickHint's vocabulary ('start' / 'report'), so they
    // route through the one handler rather than growing a second copy of those two actions.
    pagesEl.querySelectorAll('.obr-empty [data-pick]').forEach((b) =>
      b.addEventListener('click', () => handlePickHint(b.dataset.pick)));
    // Drop any image that survived extraction with only a placeholder/empty src and no way
    // to render (no srcset, not inside a <picture>) — otherwise it shows as a blank box.
    // Runs AFTER extraction (Readability's own lazy/noscript passes already had their turn).
    const placeholders = [];
    pagesEl.querySelectorAll('img').forEach((img) => {
      if (!placeholderOnly(img)) return;
      const fig = img.closest('figure');
      img.remove();
      placeholders.push((img.getAttribute('src') || '').trim().slice(0, 160));
      if (fig && !fig.querySelector('img, picture, video, svg, iframe') && !fig.textContent.trim()) fig.remove();
    });
    if (OBR._debug && placeholders.length) {
      try { console.log('[OBR reader] render dropped ' + placeholders.length + ' image(s) whose src is a placeholder: ' + JSON.stringify(placeholders)); } catch (e) { /* */ }
    }
    // A <p>/<div> holding a picture and NO WORDS is a container, not a paragraph, but it still
    // carries a paragraph's bottom margin — which between two of them is a gap with nothing in
    // it. The stylesheet drops it only BETWEEN such wrappers: where a picture meets real prose
    // the margin is doing its job. Marked rather than unwrapped, so any styling the author put
    // on the wrapper survives, and so the plate rules below have a wrapper to bind to.
    pagesEl.querySelectorAll('.obr-content p, .obr-content div:not(.obr-vtable)').forEach((el) => {
      if (el.textContent.trim()) return;                        // has words: an ordinary block
      if (!el.querySelector('img, picture, video, svg')) return; // nothing visual: not ours
      el.classList.add('obr-media-only');
    });
    pagesEl.querySelectorAll('.obr-content .obr-media-only').forEach((el) => {
      const next = el.nextElementSibling;
      if (next && next.classList.contains('obr-media-only')) el.classList.add('obr-media-run');
    });
    // Colophon inputs reset with every content render: the word count is of the EXTRACTED
    // text (what the user actually reads — selections and picks count too); the cached
    // colophon element died with pagesEl.innerHTML above.
    articleWords = article ? countWords(article.kept != null ? article.kept : article.textContent) : 0;
    articleTitle = title;
    hasArticle = !!article;
    colophonEl = null;
    endMarkEl = null;
  }

  /* ------------------------------------------------------------ back-cover colophon
   * The reward page at an article's end: "The End", the article's words + this reader's
   * accumulated reading time, an optional per-device lifetime line, and the QUIETEST
   * possible rate/feedback ask (a footer line on the page — Rate and Feedback as equal
   * siblings, deliberately no "enjoying it? yes/no" pre-screen). layout() appends it
   * into the column flow so it fills the final spread's blank page when one exists, or
   * becomes its own back-cover spread one flip past the end — it never covers article
   * text, never auto-navigates, and fades in once when first seen.
   * Ask retirement: any interaction (Rate / Share / Feedback / ✕) sets `done` in SYNCED engage
   * state — no surface asks again, on any device — and COLOPHON_ASK_SEEN_MAX unacted
   * impressions retire the ask by themselves. The stats page keeps appearing either way
   * (it's a reward, not an ask); the `colophon` setting turns the whole page off. */

  // Fold the time since the last activity into readMs (capped so a silent walk-away
  // doesn't count) and restart the clock. lastTick == 0 means paused (hidden/closed).
  function tickRead() {
    const now = Date.now();
    if (active && lastTick) readMs += Math.min(Math.max(0, now - lastTick), READ_GAP_CAP);
    lastTick = active && document.visibilityState !== 'hidden' ? now : 0;
  }

  function totalArticleMs() { tickRead(); return priorMs + readMs; }

  // Persist the session's reading time into the article's entry + the device lifetime
  // totals. Folds readMs into priorMs and zeroes it, so a double flush (visibility-hidden
  // then close) can't double-count while the on-screen stats stay monotonic.
  function flushReadingTime() {
    tickRead();
    const ms = readMs;
    if (ms < 1000 && !heldMs) return; // held time still goes out with a short last stretch
    readMs = 0;
    priorMs += ms;
    if (lifetimeStats) lifetimeStats.ms = (lifetimeStats.ms || 0) + ms;
    if (untouchedAutoOpen()) heldMs += ms;
    else if (reading.key && OBR.addReadingTime) { OBR.addReadingTime(reading.key, ms + heldMs); heldMs = 0; }
    if (OBR.bumpLifetime && ms) OBR.bumpLifetime({ ms });
  }

  function colophonAskVisible() {
    const eng = engageState || {};
    return !colophonLight && !eng.done && (eng.colSeen || 0) < COLOPHON_ASK_SEEN_MAX;
  }

  // Any interaction with the ask — including dismissing it — means "stop asking",
  // everywhere, forever (synced). The stats page itself is unaffected.
  function persistAskDone() {
    engageState = Object.assign({}, engageState, { done: true });
    OBR.markEngageDone();
  }

  function recordAskDone() {
    persistAskDone();
    if (colophonEl) {
      const a = colophonEl.querySelector('.obr-colo-ask');
      if (a) a.hidden = true;
    }
  }

  // Build the colophon element once per rendered content (renderContent resets the cache).
  function ensureColophonEl() {
    if (colophonEl) return colophonEl;
    const el = document.createElement('div');
    el.className = 'obr-colophon';
    const fin = document.createElement('div');
    fin.className = 'obr-colo-fin';
    fin.textContent = OBR.t('colophonTheEnd');
    const stats = document.createElement('div');
    stats.className = 'obr-colo-stats';
    const life = document.createElement('div');
    life.className = 'obr-colo-life';
    life.hidden = true;
    const lifeText = document.createElement('span');
    const lifeHide = document.createElement('button');
    lifeHide.className = 'obr-colo-hide';
    lifeHide.textContent = OBR.t('colophonLifeHide');
    lifeHide.addEventListener('click', () => {
      // The inline off switch the lifetime line carries — no options-hunting. Synced
      // like any other setting; the options checkbox reflects it.
      settings.colophonLifetime = false;
      OBR.saveSettings({ colophonLifetime: false });
      life.hidden = true;
    });
    life.append(lifeText, document.createTextNode(' '), lifeHide);
    // A tool, not an ask: it stays when the ask line retires, and using it retires nothing.
    const shareArt = document.createElement('button');
    shareArt.className = 'obr-colo-share-article';
    shareArt.textContent = OBR.t('shareArticle');
    shareArt.setAttribute('aria-expanded', 'false');
    shareArt.addEventListener('click', toggleShareMenu);
    const shareMenu = document.createElement('div');
    shareMenu.className = 'obr-share-menu';
    shareMenu.hidden = true;
    const ask = document.createElement('div');
    ask.className = 'obr-colo-ask';
    ask.hidden = true;
    const q = document.createElement('span');
    q.textContent = OBR.t('colophonAsk');
    const rate = document.createElement('a');
    rate.href = OBR.STORE_REVIEWS_URL;
    rate.target = '_blank';
    rate.rel = 'noreferrer';
    rate.textContent = OBR.t('colophonRate');
    rate.addEventListener('click', recordAskDone); // the anchor itself opens the store tab
    const fb = document.createElement('button');
    fb.textContent = OBR.t('colophonFeedback');
    fb.addEventListener('click', () => {
      recordAskDone();
      if (OBR.reportBroken) OBR.reportBroken({ source: 'colophon', mode: 'text', proseWords: articleWords });
    });
    // Share retires the ask like its siblings, but the line stays up to say what happened:
    // a confirmation for 3s, or — when the page refused the clipboard — the invite itself,
    // selected, for as long as this article stays rendered.
    const share = document.createElement('button');
    share.className = 'obr-colo-share';
    share.textContent = OBR.t('colophonShare');
    share.addEventListener('click', () => {
      const copied = OBR.copyInvite('end');
      persistAskDone();
      copied.then((ok) => {
        ask.textContent = '';
        if (ok) {
          const done = document.createElement('span');
          done.className = 'obr-colo-ok';
          done.textContent = OBR.t('shareCopied');
          ask.append(done);
          setTimeout(() => { ask.hidden = true; }, 3000);
        } else {
          const box = OBR._shareFallback(OBR.shareInvite('end'));
          ask.append(box);
          // preventScroll: the pages strip is transformed, and a focus scroll would shear it.
          box.querySelector('.obr-share-field').focus({ preventScroll: true });
        }
      });
    });
    const x = document.createElement('button');
    x.className = 'obr-colo-x';
    x.textContent = '✕';
    x.title = OBR.t('colophonAskDismiss');
    x.addEventListener('click', recordAskDone);
    ask.append(q, rate, document.createTextNode('·'), share, document.createTextNode('·'), fb, x);
    el.append(fin, stats, life);
    if (OBR.canShareArticle(location.href)) el.append(shareArt, shareMenu);
    el.append(ask);
    colophonEl = el;
    return el;
  }

  // The share menu: a disclosure in the colophon's flow under its button, so there is nothing to
  // position and nothing it covers. Rebuilt on every open so the link is current. Closed by its
  // button, any choice, Escape, turning away from the colophon spread (syncColophonView), and
  // every content render, which rebuilds the colophon.
  function closeShareMenu() {
    const menu = colophonEl && colophonEl.querySelector('.obr-share-menu');
    if (!menu || menu.hidden) return false;
    menu.hidden = true;
    const btn = colophonEl.querySelector('.obr-colo-share-article');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    return true;
  }

  function toggleShareMenu() {
    if (closeShareMenu() || !colophonEl) return;
    const menu = colophonEl.querySelector('.obr-share-menu');
    fillShareMenu(menu, closeShareMenu);
    menu.hidden = false;
    colophonEl.querySelector('.obr-colo-share-article').setAttribute('aria-expanded', 'true');
  }

  // How many columns the article's text actually reaches. The strip is never narrower than the
  // view, so by scrollWidth alone a piece that fits one spread measures as a full spread and
  // its free right page would look taken.
  function reachedColumns(root) {
    const range = document.createRange();
    range.selectNodeContents(root);
    const pr = pagesEl.getBoundingClientRect();
    let right = 0; // how far from the strip's starting edge the text reaches: its left, or in vertical text its right
    for (const r of range.getClientRects()) {
      if (r.width > 0 && r.height > 0) right = Math.max(right, vertical ? pr.right - r.left : r.right - pr.left);
    }
    return Math.max(1, Math.floor(Math.max(0, right - 1) / (colW + colGap)) + 1);
  }

  // The end of an article whose last spread has no free page: a small mark right after the
  // text, in the flow. A substantial article gets "The End" and a Share link; a short one only
  // the link; either has the word count from COLOPHON_MIN_WORDS words on. The link opens the ⋯
  // menu's share options, so nothing in the column grows and re-paginates. `brief` is the word
  // count alone, for a page with no room for the rest. What it holds changes with the layout, so
  // it is rebuilt on every call.
  function ensureEndMarkEl(full, brief) {
    if (!endMarkEl) {
      endMarkEl = document.createElement('div');
      endMarkEl.className = 'obr-endmark';
    }
    endMarkEl.classList.toggle('obr-endmark-brief', !!brief);
    const parts = [];
    if (full && !brief) {
      const fin = document.createElement('div');
      fin.className = 'obr-endmark-fin';
      fin.textContent = OBR.t('colophonTheEnd');
      parts.push(fin);
    }
    if (articleWords >= COLOPHON_MIN_WORDS) {
      const stats = document.createElement('div');
      stats.className = 'obr-endmark-stats';
      stats.textContent = statsLine();
      parts.push(stats);
    }
    if (brief) {
      endMarkEl.replaceChildren(...parts);
      return endMarkEl;
    }
    const share = document.createElement('button');
    share.className = 'obr-endmark-share';
    share.textContent = OBR.t('shareArticle');
    share.addEventListener('click', (e) => {
      // Not to the overlay: its outside-a-popover click would close the menu opened here.
      e.stopPropagation();
      if (openPop !== 'more') togglePop('more');
      openShareInPop();
    });
    if (OBR.canShareArticle(location.href)) parts.push(share);
    endMarkEl.replaceChildren(...parts);
    return endMarkEl;
  }

  // The ⋯ popover's "Share this article": the same options, unfolded inside the popover, so
  // every article can be shared — the back cover is skipped whenever an article fills its last
  // spread exactly.
  function openShareInPop() {
    const menu = overlay && overlay.querySelector('.obr-pop[data-for="more"] .obr-share-menu');
    if (!menu) return;
    fillShareMenu(menu, closePop);
    menu.hidden = false;
  }

  // Fills `menu` with the share options for this article, rebuilt on every open so the link is
  // current. `done` closes whatever holds the menu, after a choice that finished sharing: the
  // sheet answered, or an email or network link opened. Copy link stays open to confirm in
  // place, and so does a sheet that failed, which falls back to copying.
  function fillShareMenu(menu, done) {
    const link = OBR.sharedArticleLink(OBR.shareableArticleUrl(location.href), articleTitle);
    if (!link) return;
    const row = document.createElement('div');
    row.className = 'obr-share-row';
    if (typeof navigator.share === 'function') {
      // The system share sheet (Windows, ChromeOS, macOS 128+). Closing it is an answer
      // (AbortError), not a failure; any other rejection — a site's permissions policy, a
      // share already open — falls back to copying.
      const sheet = document.createElement('button');
      sheet.textContent = OBR.t('shareVia');
      sheet.addEventListener('click', () => {
        navigator.share({ title: articleTitle, text: articleTitle, url: link }).then(done, (e) => {
          if (e && e.name === 'AbortError') done();
          else copyLink(link, sheet, 'shareVia');
        });
      });
      row.append(sheet);
    }
    const copy = document.createElement('button');
    copy.textContent = OBR.t('shareCopyLink');
    copy.addEventListener('click', () => copyLink(link, copy, 'shareCopyLink'));
    const mail = document.createElement('a');
    mail.href = 'mailto:?subject=' + encodeURIComponent(articleTitle)
      + '&body=' + encodeURIComponent(articleTitle ? articleTitle + '\n' + link : link);
    mail.textContent = OBR.t('shareEmail');
    // A new tab: with a web mail handler (Gmail), a mailto in this tab would navigate the
    // article away under the reader.
    mail.target = '_blank';
    mail.rel = 'noopener noreferrer';
    mail.addEventListener('click', done);
    row.append(copy, mail);
    const icons = document.createElement('div');
    icons.className = 'obr-share-icons';
    let lang = '';
    try { lang = chrome.i18n.getUILanguage(); } catch (e) { /* the base set */ }
    for (const tg of OBR.shareTargetsFor(lang)) {
      const a = document.createElement('a');
      a.href = tg.href(link, articleTitle);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = tg.label;
      a.setAttribute('aria-label', tg.label);
      a.dataset.target = tg.id;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', tg.path);
      svg.append(path);
      a.append(svg);
      a.addEventListener('click', done);
      icons.append(a);
    }
    menu.replaceChildren(row, icons);
  }

  // The clipboard, else the link in a selected field in place of `btn`. `label` is the key
  // the button goes back to after its 3s confirmation.
  function copyLink(link, btn, label) {
    OBR.copyText(link).then((ok) => {
      if (ok) {
        btn.textContent = OBR.t('shareArticleCopied');
        setTimeout(() => { btn.textContent = OBR.t(label); }, 3000);
        return;
      }
      const box = OBR._shareFallback(link);
      btn.replaceWith(box);
      // preventScroll: the pages strip is transformed, and a focus scroll would shear it.
      box.querySelector('.obr-share-field').focus({ preventScroll: true });
    });
  }

  // The article's words and this reader's time on it.
  function statsLine() {
    return OBR.t('colophonStats',
      [articleWords.toLocaleString(OBR.uiLang() || undefined), OBR._formatReadingDuration(totalArticleMs())]);
  }

  function updateColophonContent() {
    if (!colophonEl) return;
    // The light back cover (a short or one-spread piece) has no lifetime line and no rating ask,
    // which is therefore never counted as seen either. The stats go by the word count alone.
    const stats = colophonEl.querySelector('.obr-colo-stats');
    if (stats) {
      stats.hidden = articleWords < COLOPHON_MIN_WORDS;
      stats.textContent = statsLine(); // ticks first, so readMs below is current too
    }
    const life = colophonEl.querySelector('.obr-colo-life');
    if (life) {
      const lt = lifetimeStats || {};
      // The lifetime line earns its place only once there IS a lifetime (3rd article on);
      // readMs adds the not-yet-flushed session so the total never reads behind the clock.
      const show = !colophonLight && settings.colophonLifetime !== false
        && (lt.articles || 0) >= LIFETIME_MIN_ARTICLES;
      life.hidden = !show;
      if (show) {
        life.querySelector('span').textContent = OBR.t('colophonLifeLine',
          [String(lt.articles || 0), OBR._formatReadingDuration((lt.ms || 0) + readMs)]);
      }
    }
    // A Share result on the line (the fallback field) outlives `done`: a relayout from a
    // resize, late image or web font would otherwise hide the only copy of the invite.
    const ask = colophonEl.querySelector('.obr-colo-ask');
    if (ask && !ask.querySelector('.obr-share-fallback')) ask.hidden = !colophonAskVisible();
  }

  // Reached the last CONTENT spread of a qualifying article: count "articles finished"
  // exactly once per article. The STORED fin flag is authoritative — markPositionFinished
  // decides "newly finished" atomically inside its read-modify-write, so a stale in-memory
  // priorFin (e.g. after "Use full page" rebuilt the reader state) can't double-count;
  // priorFin here only skips a pointless storage roundtrip.
  function noteFinish() {
    if (finishedThisOpen || articleWords < COLOPHON_MIN_WORDS) return;
    if (Math.ceil(contentColumns / pagesPerSpread) < 2) return;
    finishedThisOpen = true;
    recordFinish();
  }

  function recordFinish() {
    if (reading.key && !priorFin && OBR.markPositionFinished) {
      priorFin = true;
      OBR.markPositionFinished(reading.key).then((newlyFinished) => {
        if (!newlyFinished) return; // finished before, in some earlier session or path
        if (lifetimeStats) lifetimeStats.articles = (lifetimeStats.articles || 0) + 1;
        updateColophonContent(); // the lifetime line may already be on screen — refresh it
      });
    }
  }

  // Called from applySpread whenever the visible spread changes: refresh + fade in the
  // colophon when its spread is on screen, and count ONE ask impression per open (only
  // when the ask line actually rendered — a stats-only page is not an ask).
  function syncColophonView() {
    const markStats = endMarkEl && endMarkEl.isConnected && currentSpread === totalSpreads - 1
      && endMarkEl.querySelector('.obr-endmark-stats');
    if (markStats) markStats.textContent = statsLine(); // the time so far, on one line whatever it is
    if (!colophonEl || !colophonEl.isConnected) return;
    if (currentSpread !== totalSpreads - 1) { closeShareMenu(); return; } // the colophon column is always last
    updateColophonContent();
    if (flipSnapping) {
      // Arriving via an animated page turn: the turn overlay's clones render fully opaque,
      // so a mid-fade real colophon would "pop" dimmer when the layer lifts. Snap to
      // visible — the turn itself is the arrival motion; the fade stays for plain arrivals.
      colophonEl.style.transition = 'none';
      colophonEl.classList.add('obr-colo-in');
      const el = colophonEl;
      requestAnimationFrame(() => { el.style.transition = ''; });
    } else {
      colophonEl.classList.add('obr-colo-in');
    }
    if (!colSeenThisOpen && colophonAskVisible()) {
      colSeenThisOpen = true;
      engageState = Object.assign({}, engageState,
        { colSeen: ((engageState && engageState.colSeen) || 0) + 1 });
      OBR.noteColophon();
    }
  }

  /* ------------------------------------------------------------ plate pages
   * A picture inside a RUN of pictures owns its page BY CONSTRUCTION: the class gives its box
   * a height of exactly one column, and an unbreakable box that tall cannot share a column
   * with anything — so "is this picture alone on its page?" never has to be asked. Do NOT
   * replace this with a pass that measures the page and writes a size: that is what it
   * replaces, and every DOM shape a real article produced broke a different assumption in it
   * (docs/reader.md lists all seven).
   *
   * This runs BEFORE fitTallFigures, which then skips plates: a plate never needs shrinking
   * into slack, because it never shares a column to begin with.
   *
   * RUN, not every tall picture: a lone screenshot inside an article keeps the paragraph that
   * explains it on the same page. A picture qualifies when it sits with other pictures —
   * either as one of several inside one wordless wrapper (a gallery in a single <p>), or with
   * a wordless picture wrapper next to its own. */
  /** The element that becomes one page. A <figure> takes its caption along, so the figure is
   *  the box and the picture flexes inside it. A wordless wrapper qualifies only when it holds
   *  THIS one picture — an article that puts its whole gallery in a single <p> would otherwise
   *  squeeze every picture onto one page. Failing both, the picture is its own box. */
  function plateBox(el) {
    const fig = el.closest('figure');
    if (fig) return fig;
    const wrap = el.closest('.obr-media-only');
    return wrap && holdsOnePicture(wrap) ? wrap : el;
  }

  /** A <figure> box carrying a caption: in vertical text, its picture is set upright with the
   *  caption beneath it. */
  function isCaptioned(box) {
    return box.tagName === 'FIGURE' && !!box.querySelector('figcaption');
  }

  /** The box holds this one picture and nothing else that draws as one. A picture cut into
   *  strips has left the tree, so pictures() no longer counts it — but its strips still fill
   *  pages, and a one-page plate box around them would spill them over the text. */
  function holdsOnePicture(box) {
    return pictures(box).length === 1 && !box.querySelector('.obr-strips');
  }

  /** Is this picture one of several, rather than a lone illustration inside prose? Either it
   *  shares a wordless wrapper with other pictures, or a picture container sits next to its
   *  own. This is what keeps a single screenshot on the same page as the paragraph about it. */
  function inPictureRun(el) {
    // Unwrapped is the third real shape: extraction often leaves a picture as a direct child
    // with no container at all, in which case the picture is its own neighbour-of-record.
    const wrap = el.closest('figure') || el.closest('.obr-media-only') || el;
    if (pictures(wrap).length > 1) return true;
    return isPictureContainer(wrap.previousElementSibling)
      || isPictureContainer(wrap.nextElementSibling);
  }

  /* ONE definition of "a picture", for every place that counts them. Answering this question
   * separately in each caller is what produced both halves of the decoration defect, in
   * opposite directions: a 48x48 badge counted as a second picture, so a lone chart seized a
   * page from the paragraph explaining it; and a 20x20 zoom glyph counted against the
   * one-picture-per-box rule, so a genuine run of figures carrying that glyph stopped plating
   * altogether — measured at 0 of 12, silently, with every picture back at the 0.72 cap. */
  const FURNITURE_MAX = 160; // px on the SHORT edge; under this it is an icon, not a picture

  /** The real pictures inside `node`, decoration excluded. */
  function pictures(node) {
    const all = node.querySelectorAll ? node.querySelectorAll('img, svg') : [];
    const out = [];
    // Decoration AND anything of untrustworthy size are both excluded, so an image with no
    // size of its own neither CREATES a run (a viewBox-only glyph beside a lone chart) nor
    // DESTROYS one (the same glyph riding inside each figure of a genuine run).
    for (let i = 0; i < all.length; i++) if (isContent(all[i])) out.push(all[i]);
    return out;
  }

  /** A width/height attribute, but only when it states a size. The attribute is equally legal
   *  as a layout instruction, and parseFloat cannot tell the two apart: it reads width="100%"
   *  as the number 100. Bare integers only, so the rest fall through to a real measurement. */
  function attrPx(el, name) {
    const v = el.getAttribute(name);
    return v && /^\d+$/.test(v.trim()) ? parseFloat(v) : 0;
  }

  /** A picture big enough to be content rather than an icon, a badge, a divider rule or a
   *  spacer. Judged on the SHORT edge, because a 760x8 divider clears any long-edge threshold;
   *  and on the INTRINSIC size, because that is the only input here the feature's own output
   *  cannot move. (The VIEWPORT still can, via srcset: the same picture reports 300x1200 at a
   *  wide window and 110x440 at a narrow one. That round-trips and matches what the reader
   *  actually draws, so it is not a loop — but intrinsic is not a constant either.)
   *  Two inputs it must never read, each of which has already shipped a silent total outage:
   *    - the width/height ATTRIBUTES. A CMS writes width="100%", parseFloat returns 100, and
   *      a whole run of photographs falls under the floor. attrPx is the guarded form.
   *    - the RENDERED box. The un-plated cap (max-height: --obr-colh * --obr-imgcap) binds on
   *      height, so the taller the aspect the narrower the box: past roughly 3:1 a photograph
   *      measures under the floor and a webtoon run gets nothing. Worse, .obr-plate replaces
   *      that cap, so a plated picture measures WIDER than the same picture unplated — the
   *      class feeding the measurement that picks the class, with two stable fixed points.
   *  Deliberately NOT the plate gate below: that asks "does this need a page of its own", this
   *  asks "is it a picture at all". Merging them would cost a real picture its page whenever
   *  its neighbour is merely too small for a page — measured on consecutive-figures.html, where
   *  Bare 12 sits beside a 600x450 that fails the gate, and would lose its page to the merge. */
  function isContent(el) {
    const { w, h, known } = intrinsic(el);
    return known && Math.min(w, h) >= FURNITURE_MAX;
  }

  /** The picture's OWN size, and whether it HAS one. `known: false` is a third answer, not a
   *  small size, and every caller treats it as neutral — neither decoration nor a candidate
   *  for a page. That is the whole scope of this feature: it acts only where the size can be
   *  trusted, and stands aside everywhere else.
   *  Why the third answer is needed. Chrome cannot report "this resource is dimensionless": an
   *  SVG declaring only a viewBox gets the CSS DEFAULT OBJECT SIZE (300x150, fitted to its
   *  ratio), so naturalWidth/naturalHeight come back concrete, small and fictional. Since
   *  w = min(300, 150a) and h = min(150, 300/a), one axis always lands exactly on the bound —
   *  that is the tell, and it is reliable in that direction. It is NOT reliable in reverse: a
   *  genuine 760x150 or 300x80 SVG trips it too, one pixel either way. So an unknown size is
   *  never guessed at, in either direction. Reading it as content made a 16x16 glyph take a
   *  whole page and handed its neighbour a run; reading it as decoration made every responsive
   *  SVG an icon. Standing aside is the only answer that is wrong in neither direction. */
  function intrinsic(el) {
    const src = el.currentSrc || el.getAttribute('src') || '';
    const isSvg = /\.svg(\?|#|$)/i.test(src) || /^data:image\/svg\+xml/i.test(src);
    const fiction = isSvg && (el.naturalWidth === 300 || el.naturalHeight === 150);
    const w = (fiction ? 0 : el.naturalWidth) || attrPx(el, 'width') || 0;
    const h = (fiction ? 0 : el.naturalHeight) || attrPx(el, 'height') || 0;
    return { w, h, known: w > 0 && h > 0 };
  }

  function isPictureContainer(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.matches('img, svg')) return isContent(node); // an inline svg's tagName is lowercase
    // A picture cut into strips is still a picture: its <img> is out of the tree, and without
    // this its neighbours would drop out of their run and lose their plates.
    if (node.classList.contains('obr-strips')) return true;
    if (!node.querySelector('img, svg, picture, video, .obr-strips')) return false;
    if (node.tagName !== 'FIGURE' && node.textContent.trim()) return false; // prose, not a picture
    if (pictures(node).length) return true;
    // "Holds nothing we can size" and "holds only furniture" are different answers: a <picture>
    // or <video> with no measurable image still counts, a <p> holding one divider rule does not.
    return !node.querySelector('img, svg');
  }

  /* ------------------------------------------- long pictures cut into page-height strips
   * A picture at least STRIP_MIN_ASPECT times taller than wide that would stand more than
   * STRIP_MIN_PAGES pages tall at the page's width cannot be drawn on one page except as a sliver,
   * so it is cut into strips, one page tall each, that flow like text. Each cut repeats
   * STRIP_OVERLAP px, so a line of text the cut runs through is whole on one side of it.
   * - The aspect gate keeps photos whole: a 900x1270 portrait is over two pages tall at page
   *   width on any short window. Runs are cut too: a long graphic is often published as
   *   several stacked images, and plating those is the sliver again.
   * - Strips are background-image DIVs, never <img>s, and the picture's own node is DETACHED
   *   (kept in stripSource), so no pass that measures pictures sees a strip or a hidden
   *   duplicate: plates, the figure fit and the flip snapshot's pins all select img.
   * - Cut only once the file has LOADED. An attribute-sized lazy image cut before loading is
   *   detached unloaded, and a detached lazy image never loads, so its relayout never comes.
   * - Never enlarged: a strip is the page's width or the picture's own, whichever is smaller.
   * Re-run from scratch on every layout(): every cut is put back first, like fitTallFigures. */
  const STRIP_MIN_ASPECT = 3;
  const STRIP_MIN_PAGES = 2;
  const STRIP_OVERLAP = 24;
  const stripSource = new WeakMap(); // .obr-strips -> { img, node }: node is the <img> or its <picture>

  function cutLongPictures(colW, colH) {
    const contentRoot = pagesEl.querySelector('.obr-content');
    if (!contentRoot) return;
    contentRoot.querySelectorAll('.obr-strips').forEach((box) => {
      const src = stripSource.get(box);
      if (src) box.replaceWith(src.node); // a box the page brought (a pick keeps its classes) stays
    });
    if (settings.splitLongPictures === false) return; // after the put-back, so turning it off restores every picture
    // Every width is read before anything is cut: a cut invalidates layout, and a read after
    // it would force a fresh layout per picture.
    // In vertical text each strip stands in a page box of its own (.obr-strip-page), as tall as
    // the line leaves room for (roomAlong), with the band centred in it; the band is sized like
    // a horizontal one, so a click beside it is on the page box, not on the picture.
    const cuts = [];
    contentRoot.querySelectorAll('img').forEach((img) => {
      if (!img.complete || !img.naturalWidth || img.closest('table')) return;
      const { w, h, known } = intrinsic(img);
      if (!known || !isContent(img) || h < w * STRIP_MIN_ASPECT) return;
      const width = Math.min(vertical ? colW - 2 : roomFor(img, colW), w), height = width * h / w;
      const room = vertical ? roomAlong(img, colH) : colH;
      if (height > colH * STRIP_MIN_PAGES) cuts.push({ img, width, height, room });
    });
    for (const { img, width, height, room } of cuts) {
      const pageH = vertical ? room - 2 : colH;
      const node = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : img;
      const box = document.createElement('div');
      box.className = 'obr-strips';
      box.setAttribute('role', 'img');
      if (img.alt) box.setAttribute('aria-label', img.alt);
      const url = 'url(' + JSON.stringify(img.currentSrc || img.src) + ')';
      const step = pageH - STRIP_OVERLAP;
      for (let top = 0; top < height - STRIP_OVERLAP; top += step) {
        const strip = document.createElement('div');
        strip.className = 'obr-strip';
        strip.style.width = width + 'px';
        strip.style.height = Math.min(pageH, height - top) + 'px';
        strip.style.backgroundImage = url;
        strip.style.backgroundSize = width + 'px ' + height + 'px';
        strip.style.backgroundPosition = '0 ' + -top + 'px';
        strip.dataset.at = String(top / height); // how far into the picture it starts: close scrolls the page there
        if (vertical) {
          const page = document.createElement('div');
          page.className = 'obr-strip-page';
          if (room < colH) page.style.setProperty('--obr-room', room + 'px');
          page.appendChild(strip);
          box.appendChild(page);
        } else box.appendChild(strip);
      }
      stripSource.set(box, { img, node });
      node.replaceWith(box);
    }
  }

  /** The width a block standing where `el` is gets: the content box of its nearest block
   *  ancestor, which a list item or a quote makes narrower than the page. An <img> shrank into
   *  it through max-width: 100%; a strip is sized in px and has to be told. */
  function roomFor(el, colW) {
    let c = el.parentElement;
    while (c && c !== pagesEl && /^(inline|contents)/.test(getComputedStyle(c).display)) c = c.parentElement;
    if (!c || c === pagesEl) return colW;
    const cs = getComputedStyle(c);
    return Math.min(colW, c.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
  }

  /** roomFor's twin for vertical text: the height a horizontal page box standing where `el` is
   *  gets. A vertical line runs down the page, so a list's or a quote's inline padding is at the
   *  top, and a box one page tall inside it would run off the bottom and be cut. */
  function roomAlong(el, colH) {
    let c = el.parentElement;
    while (c && c !== pagesEl && /^(inline|contents)/.test(getComputedStyle(c).display)) c = c.parentElement;
    if (!c || c === pagesEl) return colH;
    const cs = getComputedStyle(c);
    return Math.min(colH, c.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
  }

  /** Whether the site drew this element itself, in a shadow root of its own, open or closed. */
  function drawsItself(el) {
    if (el.shadowRoot) return true;
    try { return !!chrome.dom.openOrClosedShadowRoot(el); } catch (e) { return false; }
  }

  /** Vertical text: give each horizontal page box (a plate, a table, a card, a code block) the height
   *  its place leaves (--obr-room, read by reader.style.js). Every room is read before any is
   *  written, so the pass costs one layout. Strips get theirs when they are cut. */
  function sizeIslands(colH) {
    const contentRoot = pagesEl.querySelector('.obr-content');
    if (!contentRoot) return;
    // A horizontal box takes a line even when it is empty, so an element that draws nothing must not
    // be one. Inside another that is, a card is horizontal already.
    contentRoot.querySelectorAll('.obr-embed').forEach((el) => {
      el.classList.toggle('obr-vembed', drawsItself(el) && !el.parentElement.closest('.obr-vembed'));
    });
    const rooms = Array.from(contentRoot.querySelectorAll('img.obr-plate, .obr-plate-box, .obr-vtable, .obr-vembed, pre'))
      .map((el) => [el, roomAlong(el, colH), el.offsetWidth]);
    for (const [el, room, width] of rooms) {
      if (el.classList.contains('obr-vembed')) {
        if (!width) el.classList.remove('obr-vembed');
        // A card stands off from the lines beside it; an icon in the line does not.
        el.classList.toggle('obr-vcard', width > settings.fontSize * 2);
      }
      if (room < colH) el.style.setProperty('--obr-room', room + 'px');
      else el.style.removeProperty('--obr-room');
    }
  }

  function classifyPlates(colW, colH) {
    const contentRoot = pagesEl.querySelector('.obr-content');
    if (!contentRoot) return;
    // The ceiling the stylesheet already applies to every picture, read from its own variable
    // so the two cannot drift; the literal is inert while that stylesheet is attached.
    const cap = parseFloat(getComputedStyle(pagesEl).getPropertyValue('--obr-imgcap')) || 0.72;
    // Start from no plates at all. Toggling only what is still in the tree is not enough: a
    // picture cut into strips since the last layout has LEFT the tree, and the one-page box
    // its wrapper still carries would hold pages of strips and spill them over the text.
    contentRoot.querySelectorAll('.obr-plate, .obr-plate-box, .obr-plate-wrap, .obr-plate-pass, .obr-vinline')
      .forEach((n) => n.classList.remove('obr-plate', 'obr-plate-box', 'obr-plate-wrap', 'obr-plate-pass', 'obr-vinline'));
    // Vertical text: a picture about one character tall stays inside the line.
    const iconMax = settings.fontSize * 2;
    const media = contentRoot.querySelectorAll('img, svg');
    const touched = new Set();
    for (let i = 0; i < media.length; i++) {
      const el = media[i];
      // Natural size, falling back to the attributes while the image is still decoding — so a
      // plate is decided at the FIRST layout rather than waiting for the settle window.
      const { w: nw, h: nh, known } = intrinsic(el);
      // The height this picture would take across the column, never stretched past its own
      // pixels. A picture whose size is NOT known is not a candidate at all: it is the one
      // case where this cannot be computed without inventing a number, and inventing one gave
      // a 16x16 glyph a whole page of the book.
      const shownH = known ? Math.min(colW, nw) * nh / nw : 0;
      const box = plateBox(el);
      const icon = known && Math.max(nw, nh) <= iconMax;
      if (vertical && icon && el.tagName === 'IMG') el.classList.add('obr-vinline');
      // Only a picture the global cap is actually holding back becomes a plate: at its natural
      // size, bounded by the column's width, it would already fill most of a page. And only
      // when its box holds it ALONE — a <figure> carrying two images is one box for both, so
      // plating it puts two half-height pictures on the same page.
      // Vertical text plates far more: any picture with a caption (however small: its caption
      // reads beneath it, not down the line), and any wider than a third of the page, since a
      // line of vertical text has no room beside it. Only an <img>: an inline
      // SVG stretched to a page would draw larger than itself. A picture in a table stays in the
      // table, which is a page of its own already.
      const alone = box === el || holdsOnePicture(box)
        || (vertical && isCaptioned(box) && box.querySelectorAll('img, svg').length === 1);
      const plate = known && alone && (vertical
        ? el.tagName === 'IMG' && !icon && !el.closest('table')
          && (isCaptioned(box) || (isContent(el) && Math.min(colW, nw) > colW / 3))
        : inPictureRun(el) && shownH >= colH * cap);
      el.classList.toggle('obr-plate', plate);
      // Everything between the picture and its box hands the box's height down (see the
      // obr-plate-pass rule): the picture is frequently wrapped in an <a>, a <picture> or a
      // <div>, and the flex rules bind to the box's own child, not to the picture.
      // Guarded on box !== el, because for a bare picture the box IS the picture and the walk
      // would never meet its terminator -- it ran to the top of the shadow tree and marked the
      // reader's own chrome, .obr-pages included, on every layout.
      if (box !== el) {
        for (let n = el.parentElement; n && n !== box; n = n.parentElement) {
          n.classList.toggle('obr-plate-pass', plate);
        }
      }
      if (box !== el) touched.add(box);
      const wrap = el.closest('.obr-media-only');
      if (wrap) touched.add(wrap);
    }
    // Idempotent for the containers too: this re-runs every layout, and a viewport change can
    // take a plate back out (a short window makes the same picture too small to qualify).
    touched.forEach((n) => {
      const holds = !!n.querySelector('.obr-plate');
      n.classList.toggle('obr-plate-box', holds && plateBox(n.querySelector('.obr-plate')) === n);
      // Wordless is checked, not assumed: the class kills line-height, which would collapse a
      // caption written as an ordinary <p> instead of a <figcaption> to invisible.
      n.classList.toggle('obr-plate-wrap', holds && !n.textContent.trim());
    });
  }

  /* ------------------------------------------- per-figure shrink-to-slack
   * A tall figure carrying `break-inside: avoid` that doesn't fit the space left in its
   * column BUMPS to the next column, leaving the remainder blank (measured on a 5-tall-image
   * fixture: 53-57% of a page, WITH the CSS cap already active). That CSS max-height cap is a
   * GLOBAL proxy for a LOCAL collision — it shrinks every image, including ones that never
   * collide, and still can't fit a figure to the exact slack available. This pass fixes the
   * collision where it happens: for each figure that bumped, measure the slack it left behind
   * and shrink JUST that figure to fit it. That's what lets the CSS cap stay generous, so
   * non-colliding images render LARGER than under the old blanket cap.
   *
   * The constraints this is built around (each verified by a real-Chromium probe):
   *  - You cannot ask the multicol fragmenter for "space remaining before element X", so we
   *    measure post-layout rects instead.
   *  - A block fragmented across a column break has a USELESS union getBoundingClientRect
   *    (measured 1168px wide across a 544px column), so the end of the flow is found via a
   *    Range's per-fragment getClientRects() — its LAST rect is the true flow end.
   *  - All geometry is measured RELATIVE to pagesEl's rect, which cancels the horizontal
   *    translateX (verified identical at translateX(0) and translateX(-3744px)).
   *  - Shrinks are MONOTONE (only ever set, never grown or reverted mid-pass) and applied in
   *    document order in ONE forward sweep: a shrink can only pull later content earlier, so
   *    it may fix a later bump but can never un-fix an earlier one — hence it terminates with
   *    no convergence loop.
   *  - A readability FLOOR, not a ceiling: when the slack is too small to leave a usable
   *    image, the blank is left alone. A postage-stamp screenshot is worse than a blank half
   *    page. This is why the fix stays "partial by nature" — but on a principled floor.
   * Reworking this is layout-heavy: re-verify with real-Chromium screenshots AND rect
   * measurement (see the tall-images gotcha in docs/reader.md), never by eye alone. */
  const FIT_MIN_PX = 240;     // never leave an image shorter than this...
  const FIT_MIN_FRAC = 0.35;  // ...nor shorter than this fraction of the column
  const FIT_TOP_EPS = 40;     // "starts at the column top" tolerance == it bumped
  const FIT_MAX_ADJUST = 20;  // pathological-page guard (each adjustment costs one reflow)

  function fitTallFigures(colW, colGap, colH) {
    const contentRoot = pagesEl.querySelector('.obr-content');
    if (!contentRoot) return;
    // Idempotence first: drop the previous pass's overrides, which were computed against a
    // stale colH / font-size / column geometry. This is what lets the late-image settle
    // window simply re-run layout() with no extra bookkeeping or hooks.
    const prevFit = contentRoot.querySelectorAll('[data-obr-fit]');
    for (let i = 0; i < prevFit.length; i++) {
      // Restore whatever inline max-height the CONTENT author had (usually none). Blindly
      // clearing would permanently destroy an authored value, since rawFallback keeps inline
      // styles on the picked/selected path.
      prevFit[i].style.maxHeight = prevFit[i].getAttribute('data-obr-fit') || '';
      prevFit[i].removeAttribute('data-obr-fit');
    }
    // Seam checked AFTER the cleanup: bailing first would strand the previous pass's overrides.
    // Vertical text has its own twin, fitVerticalFigures: the room left there is across the page.
    if (OBR._fitPass === false || vertical) { if (prevFit.length) void pagesEl.offsetWidth; return; }
    const media = contentRoot.querySelectorAll('img, svg');
    if (!media.length) return;
    if (prevFit.length) void pagesEl.offsetWidth; // re-measure from the un-overridden state

    // One entry per fragmenting BLOCK (the <figure> wrapper when there is one) — a figure
    // holding two images must not be visited twice, or the second visit would build a
    // backwards Range against itself.
    const blocks = [];
    const seen = new Set();
    for (let i = 0; i < media.length; i++) {
      // A plate already owns its whole page, so there is no slack beside it to shrink into.
      if (media[i].classList.contains('obr-plate')) continue;
      const block = media[i].closest('figure') || media[i];
      if (seen.has(block)) continue;
      seen.add(block);
      blocks.push({ el: media[i], block });
    }

    const floor = Math.max(FIT_MIN_PX, colH * FIT_MIN_FRAC);
    // Counts ATTEMPTS, not successes: a failed attempt still costs two forced synchronous
    // layouts (the trial reflow + the revert reflow), and layout() re-runs for every late
    // image through the settle window — so an image-heavy page could otherwise thrash.
    let attempts = 0;
    let prevBlock = null;
    for (let i = 0; i < blocks.length && attempts < FIT_MAX_ADJUST; i++) {
      const el = blocks[i].el, block = blocks[i].block;
      const startAfter = prevBlock;
      prevBlock = block; // advances regardless of whether this one is adjusted
      const pr = pagesEl.getBoundingClientRect();
      const colOf = (x) => Math.round((x - pr.left) / (colW + colGap));
      const br = block.getBoundingClientRect();
      const figCol = colOf(br.left);
      if (figCol < 1) continue;                    // first column: nothing before it to fill
      if (br.top - pr.top > FIT_TOP_EPS) continue; // sits mid-column, so it never bumped
      // End of the flow immediately before this figure. Bounded to the content since the
      // PREVIOUS figure so the sweep stays O(content), not O(content x figures).
      let last = null;
      try {
        const range = document.createRange();
        if (startAfter) range.setStartAfter(startAfter);
        else range.setStart(contentRoot, 0);
        range.setEndBefore(block);
        const rects = range.getClientRects();
        for (let r = rects.length - 1; r >= 0; r--) {
          if (rects[r].width > 0.5 && rects[r].height > 0.5) { last = rects[r]; break; }
        }
      } catch (e) { continue; } // detached/backwards range — leave this figure alone
      if (!last || colOf(last.left) !== figCol - 1) continue; // flow didn't end in the prev column
      const slack = colH - (last.bottom - pr.top);
      if (slack < floor) continue;                 // too tight to leave a readable image
      const er = el.getBoundingClientRect();
      // Reserve everything that rides along with the image. getBoundingClientRect is the
      // BORDER box, so (block - image) covers <figcaption> and padding but NOT the figure's
      // `margin: 1em 0` — those must be added explicitly or we under-reserve by ~2em, the
      // figure still doesn't fit, and we'd have shrunk the image for nothing (measured: waste
      // went UP 1839->2183px while images got smaller — a pure loss).
      const bs = getComputedStyle(block);
      const margins = (parseFloat(bs.marginTop) || 0) + (parseFloat(bs.marginBottom) || 0);
      const overhead = Math.max(0, br.height - er.height) + margins;
      const target = Math.floor(slack - overhead - 4);     // 4px breathing room
      // Gate the FLOOR on `target` — the height the image will actually end up at — not on
      // `slack`. `target` is always smaller (it pays the figcaption + margins), so checking
      // slack alone let the fractional floor be violated on any column taller than ~686px,
      // i.e. an ordinary desktop window: a 312px slack minus 66px overhead yielded a 242px
      // image, 29% of the column, when FIT_MIN_FRAC promises 35%.
      if (target < floor || target >= er.height) continue; // unusable, or already fits
      attempts++;
      el.setAttribute('data-obr-fit', el.style.maxHeight || ''); // remember the author's value
      el.style.maxHeight = target + 'px';
      void pagesEl.offsetWidth; // reflow so the next figure measures against the new flow
      // VERIFY OR REVERT. A shrink is only worth it if the figure actually moved up into the
      // slack; subpixel/line-height rounding or a margin that didn't collapse as predicted can
      // leave it bumped anyway. Reverting then guarantees the pass is never a pure loss — it
      // either wins a page or changes nothing, and it can never silently shrink an image for
      // no benefit. This self-correction is what makes the whole sweep safe to run blind.
      const moved = Math.round((block.getBoundingClientRect().left - pagesEl.getBoundingClientRect().left)
        / (colW + colGap)) === figCol - 1;
      if (!moved) {
        el.style.maxHeight = el.getAttribute('data-obr-fit') || '';
        el.removeAttribute('data-obr-fit');
        void pagesEl.offsetWidth;
        continue;
      }
    }
  }

  /* ------------------------------------------- vertical text: pictures share the page
   * fitTallFigures' twin for vertical text, where the room left on a page runs ACROSS it: lines
   * stack right to left, so a plate (a picture too big for the line, or captioned; always a
   * horizontal box, see classifyPlates) spends its own width of the page's width. The stylesheet
   * makes each plate as wide as its picture and lets it flow on with the text, unbreakable, so a
   * plate wider than the room left moves to the next page and leaves that room empty. This pass
   * narrows each such plate, in document order, into the room it left behind, never below
   * FIT_MIN_FRAC of the page's width; below that the room stays empty and the picture keeps its
   * full size on the next page.
   *  - A captioned box has no width the stylesheet can give it (its caption wraps to whatever
   *    width it gets), so it is first laid out a page wide, as on a page of its own, then set to
   *    its picture's width (--obr-fw): one read pass, one write pass. A box is never narrower
   *    than the floor, so a small picture's caption is not wrapped a word or two per line.
   *  - The same one forward sweep with verify-or-revert as fitTallFigures, for the same reasons:
   *    a narrowing only pulls later content earlier, and one that did not move its plate onto
   *    the earlier page is undone, so the pass wins a page or changes nothing.
   *  - The room is measured from the end of the flow before the plate: the last line of text,
   *    or, with nothing between them, the plate before it.
   * Re-run from scratch on every layout(): every --obr-fw it set is removed first, in either
   * writing mode, so turning vertical text off leaves nothing behind. */
  const VFIT_ATTR = 'data-obr-vfit';

  function setPlateWidth(el, px) {
    el.style.setProperty('--obr-fw', px + 'px');
    el.setAttribute(VFIT_ATTR, '');
  }

  function fitVerticalFigures(colW, colGap) {
    const contentRoot = pagesEl.querySelector('.obr-content');
    if (!contentRoot) return;
    contentRoot.querySelectorAll('[' + VFIT_ATTR + ']').forEach((el) => {
      el.style.removeProperty('--obr-fw');
      el.removeAttribute(VFIT_ATTR);
    });
    if (!vertical) return;
    const plates = contentRoot.querySelectorAll('img.obr-plate');
    if (!plates.length) return;
    const floor = colW * FIT_MIN_FRAC;
    const boxes = Array.from(contentRoot.querySelectorAll('.obr-plate-box'));
    if (boxes.length) {
      void pagesEl.offsetWidth; // every box a page wide again, so each picture takes its full size
      const widths = boxes.map((box) => {
        const img = box.querySelector('img.obr-plate');
        return Math.ceil(Math.max(img ? img.getBoundingClientRect().width : 0, Math.min(floor, colW - 2)));
      });
      boxes.forEach((box, i) => setPlateWidth(box, widths[i]));
    }
    if (OBR._fitPass === false) return;
    void pagesEl.offsetWidth;

    const items = [];
    plates.forEach((img) => {
      const item = img.closest('.obr-plate-box') || img;
      if (items[items.length - 1] !== item) items.push(item);
    });
    const stride = colW + colGap;
    // Pages are counted from the strip's right edge, where the first one stands.
    const pageOf = (pr, right) => Math.floor((pr.right - right + colGap / 2) / stride);
    let attempts = 0;
    let prevItem = null;
    for (let i = 0; i < items.length && attempts < FIT_MAX_ADJUST; i++) {
      const item = items[i];
      const startAfter = prevItem;
      prevItem = item;
      const pr = pagesEl.getBoundingClientRect();
      const br = item.getBoundingClientRect();
      const k = pageOf(pr, br.right);
      if (k < 1) continue;                                         // first page: nothing before it to fill
      if (pr.right - k * stride - br.right > FIT_TOP_EPS) continue; // starts mid-page, so it never moved
      let last = null;
      try {
        const range = document.createRange();
        if (startAfter) range.setStartAfter(startAfter);
        else range.setStart(contentRoot, 0);
        range.setEndBefore(item);
        const rects = range.getClientRects();
        for (let r = rects.length - 1; r >= 0; r--) {
          if (rects[r].width > 0.5 && rects[r].height > 0.5) { last = rects[r]; break; }
        }
      } catch (e) { continue; } // detached/backwards range: leave this plate alone
      if (!last && startAfter) last = startAfter.getBoundingClientRect();
      if (!last || pageOf(pr, last.right) !== k - 1) continue;     // the flow did not end on the page before
      const room = last.left - (pr.right - (k - 1) * stride - colW);
      // Both gutters are paid: Chrome keeps the one that adjoins the page's end, so a plate
      // narrowed by the text-side gutter alone still does not fit and is put back.
      const cs = getComputedStyle(item);
      const target = Math.floor(room - (parseFloat(cs.marginLeft) || 0) - (parseFloat(cs.marginRight) || 0) - 4);
      if (target < floor || target >= br.width) continue;          // too narrow to read, or it already fits
      attempts++;
      const was = item.style.getPropertyValue('--obr-fw');
      setPlateWidth(item, target);
      void pagesEl.offsetWidth;
      if (pageOf(pagesEl.getBoundingClientRect(), item.getBoundingClientRect().right) === k - 1) continue;
      if (was) setPlateWidth(item, parseFloat(was));
      else { item.style.removeProperty('--obr-fw'); item.removeAttribute(VFIT_ATTR); }
      void pagesEl.offsetWidth;
    }
  }

  /* ------------------------------------------------------------ vertical text
   * A Chinese or Japanese article can be set top to bottom with its lines and pages running right
   * to left (the verticalText setting). The pages are column-wrap rows (reader.style.js), so the
   * spread model carries over with the sign of the strip's translateX flipped, and each geometry
   * helper measures from the strip's right edge. A picture too big for the line is set upright in
   * the flow (fitVerticalFigures); a table, a strip of a long picture and the back cover each take
   * a page of their own, set horizontally. */
  const CJK_MIN_SHARE = 0.5; // Han and kana among the words: a Chinese or Japanese article
  const CJK_SAMPLE = 20000;  // characters read; the share settles long before

  /** The article's text without its listings, whose commands say nothing about the language it is in.
   *  A <pre> that is itself Chinese or Japanese is no listing: an archived message, a plain-text novel. */
  function proseOf(article) {
    const { body } = new DOMParser().parseFromString(article.content || '', 'text/html');
    body.querySelectorAll('pre').forEach((n) => { if (cjkShare(n.textContent) < CJK_MIN_SHARE) n.remove(); });
    return body.textContent;
  }

  /** The share of Han, hiragana and katakana in `text`, from 0 to 1, against everything else there
   *  is to read. A run of other letters counts as two characters, however long: about what an English
   *  word takes to say in Chinese, so a Chinese article full of product names is still Chinese and an
   *  English lesson full of Chinese examples is not. Hangul counts by the syllable and on the other
   *  side, because the setting is for Chinese and Japanese and a Korean text may be full of Han
   *  characters. */
  function cjkShare(text) {
    const s = String(text || '').slice(0, CJK_SAMPLE);
    const count = (re) => (s.match(re) || []).length;
    const cjk = count(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    const words = count(/(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\p{L})+/gu);
    return cjk ? cjk / (cjk + words * 2 + count(/\p{Script=Hangul}/gu)) : 0;
  }

  function verticalOn() {
    return !!settings.verticalText && hasArticle && cjkArticle && OBR.verticalSupported();
  }

  /** One pass per render, the first time the article is set vertically. Its changes are inert in
   *  horizontal text, so they stay when the setting is turned off: each run of one to
   *  three digits a span that sets it upright in one character cell, each paired curly quote a
   *  span that draws it as a corner bracket, and a paragraph that already opens with an
   *  ideographic space a mark that drops the reader's own indent. */
  function prepareVertical(contentRoot) {
    if (contentRoot.dataset.obrVertical) return;
    contentRoot.dataset.obrVertical = '1';
    contentRoot.querySelectorAll('p').forEach((p) => {
      if (/^[ \t\r\n]*\u3000/.test(p.textContent)) p.classList.add('obr-vindent');
    });
    const walker = document.createTreeWalker(contentRoot, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => /[0-9]/.test(n.data) && !n.parentElement.closest('pre, code, kbd, samp, svg, math, table')
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    // A digit run is short only with no letter, digit or number punctuation on either side: 2026,
    // 100%, 3.5 and 10:30 lie sideways like a Latin word.
    const re = /(?<![0-9A-Za-z.,:\/%+\-_])[0-9]{1,3}(?![0-9A-Za-z.,:\/%+\-_])/g;
    for (const node of nodes) {
      const runs = Array.from(node.data.matchAll(re));
      // From the last run back, so each split leaves the earlier offsets where they were.
      for (let i = runs.length - 1; i >= 0; i--) {
        const run = node.splitText(runs[i].index);
        run.splitText(runs[i][0].length);
        const span = document.createElement('span');
        span.className = 'obr-tcy';
        run.parentNode.insertBefore(span, run);
        span.appendChild(run);
      }
    }
    bracketQuotes(contentRoot);
  }

  /** Curly quotes lie sideways in vertical text, where a quotation takes corner brackets. The
   *  quote itself stays in the text and the stylesheet draws the bracket, only while the article
   *  is vertical, so copying, find-in-page and every text offset still read the page's own
   *  characters. Pairs are found block by block, across the tags inside a line. */
  const QUOTE_MATE = { '”': '“', '’': '‘' };
  const QUOTE_BRACKET = { '“': '﹃', '”': '﹄', '‘': '﹁', '’': '﹂' };
  function bracketQuotes(contentRoot) {
    const walker = document.createTreeWalker(contentRoot, NodeFilter.SHOW_TEXT);
    let block = null, text = '', parts = [];
    const settle = () => {
      const at = quotePairs(text).flat().sort((a, b) => b - a);
      // From the last quote back, so each split leaves the earlier offsets where they were.
      for (const i of at) {
        const part = parts.findLast((p) => p.start <= i);
        const quote = part.node.splitText(i - part.start);
        quote.splitText(1);
        const box = document.createElement('span'), own = document.createElement('span');
        box.className = 'obr-vquote';
        box.setAttribute(QUOTE_MATE[quote.data] ? 'data-close' : 'data-open', QUOTE_BRACKET[quote.data]);
        // Box first, then the quote into it: with the quote gone from the line, a live range over it
        // (pageSpot's, over a paragraph's first character) would close up and place the open wrong.
        quote.before(box);
        own.appendChild(quote);
        box.appendChild(own);
      }
    };
    // A drawing, a picture, a formula and a player stand in the line, whatever is inside them, and
    // so does a custom element: no stylesheet of its site comes along to make it a block. A player
    // is not one of INLINE_TAGS: the text it holds is a fallback nobody sees, not words of the line.
    const FIGURES = 'svg, picture, math, video, audio, canvas';
    const inLine = (el) => INLINE_TAGS.has(el.tagName) || el.tagName.includes('-') || !!el.closest(FIGURES);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      let b = n.parentElement;
      while (b !== contentRoot && inLine(b)) b = b.parentElement;
      if (b !== block) { settle(); block = b; text = ''; parts = []; }
      parts.push({ node: n, start: text.length });
      // Code, tables and figures keep their quotes, but their letters still say what stands beside one.
      text += n.parentElement.closest('pre, code, kbd, samp, table, ' + FIGURES) ? n.data.replace(/[“”‘’]/g, ' ') : n.data;
    }
    settle();
  }

  /** The [open, close] offsets of the curly quotes in `text` that pair up. An apostrophe is the
   *  same character as a closing single quote, so one standing where an apostrophe does never
   *  closes a pair: between two Latin letters (don’t), after a Latin word with another following
   *  (students’ books), or opening a word (’90s). */
  function quotePairs(text) {
    const pairs = [], open = [];
    for (const m of text.matchAll(/[“”‘’]/g)) {
      const mate = QUOTE_MATE[m[0]], i = m.index;
      if (!mate) { open.push(i); continue; }
      const before = text[i - 1] || ' ', after = text.slice(i + 1, i + 9);
      if (m[0] === '’' && (/[\p{Script=Latin}0-9]/u.test(before)
        ? /^([\p{Script=Latin}0-9]|\s+\p{Script=Latin})/u.test(after)
        : /[\s“‘(（]/.test(before) && /^[\p{Script=Latin}0-9]/u.test(after))) continue;
      const k = open.findLastIndex((o) => text[o] === mate);
      if (k < 0) continue;
      pairs.push([open[k], i]);
      open.length = k; // an opening quote left inside the pair has no mate
    }
    return pairs;
  }

  /* ---------------------------------------------------------------- layout */
  function canMeasure() {
    return active && !pickerActive && host.isConnected && pagesEl.getClientRects().length > 0;
  }

  function layout(keepSpread, anchorFraction) {
    if (!canMeasure()) return;
    endActiveFlip(); // abort any in-flight 3D turn and snap to its (already-correct) end
    const vw = window.innerWidth, vh = window.innerHeight;
    const cols = Math.max(2, Math.min(4, settings.columns || 2)); // 2, 3, or 4 per spread
    pagesPerSpread = vw < settings.singlePageBelow ? 1 : cols;
    overlay.classList.toggle('obr-single', pagesPerSpread === 1);
    const wasVertical = vertical;
    vertical = verticalOn();
    overlay.classList.toggle('obr-vertical', vertical);
    if (vertical !== wasVertical) applyFooterHint();
    // Vertical text takes the article's language, for font fallback and the forms of CJK
    // punctuation. Horizontal text stays without it: a lang there turns on `hyphens: auto` and
    // re-paginates every reader who never asked for vertical text.
    const contentEl = pagesEl.querySelector('.obr-content');
    if (contentEl) {
      if (vertical && articleLang) contentEl.lang = articleLang;
      else contentEl.removeAttribute('lang');
    }

    // Desktop margins are generous on purpose; on a phone the SAME pixels are a quarter of
    // the screen (24 + 44*2 = 112px of 412px), so the single-page layout gets its own pair.
    // Keyed off pagesPerSpread so there is one definition of "phone" — settings.singlePageBelow.
    const outerMargin = pagesPerSpread === 1 ? 8 : 24;  // gap from the window edge to the book
    // Fill the window by default; maxBookWidth (when set) is an optional readability cap.
    const fullW = vw - outerMargin;
    const bookW = settings.maxBookWidth ? Math.min(fullW, settings.maxBookWidth) : fullW;
    fullBookW = fullW;
    const sidePad = pagesPerSpread === 1 ? 14 : 44;
    const visibleW = bookW - sidePad * 2;
    colGap = settings.gutter;
    colW = pagesPerSpread === 1
      ? visibleW
      : Math.max(60, (visibleW - colGap * (pagesPerSpread - 1)) / pagesPerSpread);
    // Book now fills the full height; the topbar/footer float over it (auto-hidden).
    const colH = Math.max(200, vh - 52);

    paperEl.style.width = bookW + 'px';
    paperEl.style.height = colH + 28 + 'px';
    paperEl.style.padding = '14px ' + sidePad + 'px';

    viewportEl.style.width = visibleW + 'px';
    viewportEl.style.height = colH + 'px';

    pagesEl.style.width = visibleW + 'px';
    pagesEl.style.height = colH + 'px';
    // Expose the column height so over-tall media can be capped to fit a single
    // column instead of overflowing and getting clipped at the column boundary.
    pagesEl.style.setProperty('--obr-colh', colH + 'px');
    pagesEl.style.setProperty('--obr-colw', colW + 'px'); // vertical text caps in px: a % width means nothing there
    // Vertical text: one column per row (the stylesheet), each row one page wide, the gutter
    // between rows. Horizontal: the columns are the pages.
    pagesEl.style.columnWidth = vertical ? '' : colW + 'px';
    pagesEl.style.columnGap = vertical ? '' : colGap + 'px';
    pagesEl.style.rowGap = vertical ? colGap + 'px' : '';
    pagesEl.style.setProperty('column-height', vertical ? colW + 'px' : '');
    pagesEl.style.fontSize = settings.fontSize + 'px';
    pagesEl.style.transition = 'none';

    // Center spine only fits an even split (its 50% line lands on the middle gap), and shows
    // only while its Options switch is on; the CSS keeps it inside the gap (--obr-gap).
    overlay.querySelector('.obr-spine').classList.toggle('hidden', pagesPerSpread % 2 !== 0 || !settings.spineShadow);
    paperEl.style.setProperty('--obr-gap', colGap + 'px');

    // Measure the CONTENT alone first — a colophon or end mark left attached by a previous pass
    // would distort the blank-page detection below.
    const focused = root.activeElement;
    const detachedFocus = focused && ((colophonEl && colophonEl.contains(focused)) || (endMarkEl && endMarkEl.contains(focused)));
    const selection = detachedFocus && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null;
    if (colophonEl && colophonEl.parentNode) colophonEl.remove();
    if (endMarkEl && endMarkEl.parentNode) endMarkEl.remove();
    if (vertical) prepareVertical(pagesEl.querySelector('.obr-content'));
    // Only a table that cannot shrink to its column scrolls in its box. Any other flows from page
    // to page: a scrolling box is never split, so a long one's rows would be hidden below its edge.
    const tables = Array.from(pagesEl.querySelectorAll('.obr-vtable'));
    tables.forEach((box) => box.classList.remove('obr-tight', 'obr-wide'));
    void pagesEl.offsetWidth; // force reflow before measuring
    // scrollWidth: the offsetWidth of a table split over several pages spans them all.
    const tooWide = () => tables.filter((box) => box.firstElementChild.scrollWidth > box.clientWidth + 1);
    // A ruled table first gives up the room beside its words, which may be all that is too much.
    tooWide().forEach((box) => box.classList.add('obr-tight'));
    if (!vertical) tooWide().forEach((box) => box.classList.replace('obr-tight', 'obr-wide'));
    // Cut each long picture into page-height strips, give each picture in a run its own page,
    // then shrink any figure that bumped to a new column back into the slack it left behind —
    // so the column count below (and the colophon fit, and the anchor restore) all measure the
    // CORRECTED flow. All three run after the colophon removal so a back-cover page never skews
    // them; cutting first because a cut picture is no longer an <img> for the other two to
    // size, and plates before the shrink pass because it skips them. --obr-colh, which the
    // plate height is expressed in, is set just above. Vertical text's own twin of the shrink
    // pass narrows a plate into the room left across its page instead.
    cutLongPictures(colW, colH);
    classifyPlates(colW, colH);
    if (vertical) sizeIslands(colH);
    fitTallFigures(colW, colGap, colH);
    fitVerticalFigures(colW, colGap);
    const total = pagesEl.scrollWidth;
    totalColumns = Math.max(1, Math.round((total + colGap) / (colW + colGap)));
    contentColumns = totalColumns;
    // Back-cover colophon: appended INTO the column flow (break-before → its own column,
    // sized to exactly one page), so it FILLS the final spread's already-blank page — never
    // pushed onto a fresh spread with a blank facing page (the "546 words → blank right page"
    // report; see _colophonFitsLastSpread). The FULL back cover (stats, the rating ask) is for a
    // substantial article with at least two content spreads, where the moment is earned; a
    // short or one-spread piece gets a LIGHT one (no rating ask). Single-page mode never has
    // a free page, so there only a substantial article gets a page of its own; a short piece
    // gets the inline end mark. The reader's "no article here" state gets neither.
    const contentRoot = hasArticle && settings.colophon !== false ? pagesEl.querySelector('.obr-content') : null;
    const substantial = articleWords >= COLOPHON_MIN_WORDS && Math.ceil(contentColumns / pagesPerSpread) >= 2;
    const textColumns = contentRoot && contentColumns <= pagesPerSpread ? reachedColumns(contentRoot) : contentColumns;
    if (contentRoot && (substantial || pagesPerSpread > 1) && OBR._colophonFitsLastSpread(textColumns, pagesPerSpread)) {
      colophonLight = !substantial;
      const colo = ensureColophonEl();
      colo.classList.toggle('obr-colo-light', colophonLight);
      colo.style.height = colH + 'px';
      contentRoot.appendChild(colo);
      void pagesEl.offsetWidth;
      totalColumns = Math.max(1, Math.round((pagesEl.scrollWidth + colGap) / (colW + colGap)));
    } else if (contentRoot && (substantial || articleWords >= COLOPHON_MIN_WORDS || OBR.canShareArticle(location.href))) {
      // No back cover: end with the inline mark instead, or with the word count alone where only
      // that fits — unless even it would spill into a column of its own, which would bring the
      // blank page back. The footer's "End of article" still answers a turn past the end there.
      const spills = (mark) => {
        contentRoot.appendChild(mark);
        void pagesEl.offsetWidth;
        return Math.max(1, Math.round((pagesEl.scrollWidth + colGap) / (colW + colGap))) > contentColumns;
      };
      if (spills(ensureEndMarkEl(substantial))
        && (articleWords < COLOPHON_MIN_WORDS || spills(ensureEndMarkEl(substantial, true)))) endMarkEl.remove();
    }
    totalSpreads = Math.max(1, Math.ceil(totalColumns / pagesPerSpread));

    // An explicit anchor wins (a fraction for a font/column change, the paragraph being read for
    // a vertical toggle); otherwise, while an open anchor is pending (just opened), keep
    // re-anchoring to it through the late-image settle window so the resume survives
    // re-pagination.
    const anchor = anchorFraction != null ? anchorFraction : restoreAnchor;
    if (typeof anchor === 'number') {
      // Restore the reading position proportionally onto the new column count
      // (font-size / column changes reflow the article; a resume restores a
      // fraction saved in a possibly-different font/viewport).
      currentSpread = Math.round((anchor * totalColumns) / pagesPerSpread);
    } else if (anchor) {
      currentSpread = anchorSpread(anchor);
    } else if (!keepSpread) {
      currentSpread = 0;
    }
    currentSpread = Math.max(0, Math.min(currentSpread, totalSpreads - 1));

    reading.measured = true;
    requestAnimationFrame(() => { pagesEl.style.transition = ''; });
    applySpread();
    // Removing focused furniture clears focus; reattaching it does not restore it. A focus
    // handler can select all, so restore the user's selection after focusing the same control.
    if (detachedFocus && focused.isConnected && !root.activeElement
      && (document.activeElement === document.body || document.activeElement === host)) {
      focused.focus({ preventScroll: true });
      if (selection && root.activeElement === focused) focused.setSelectionRange(...selection);
    }
  }

  function applySpread() {
    const focused = root.activeElement;
    if (focused && pagesEl.contains(focused) && offSpread(focused)) overlay.focus({ preventScroll: true });
    const stride = pagesPerSpread * (colW + colGap);
    // Vertical text runs right to left: the later pages lie to the left, so the strip moves right.
    pagesEl.style.transform = `translateX(${(vertical ? 1 : -1) * currentSpread * stride}px)`;
    const left = currentSpread * pagesPerSpread + 1;
    const right = Math.min(left + pagesPerSpread - 1, totalColumns);
    const rangeStr = left === right ? `${left}` : `${left}–${right}`;
    pageCountText = OBR.t('readerPageIndicator', [rangeStr, String(totalColumns)]);
    indicatorEl.textContent = pageCountText;
    indicatorEl.classList.remove('obr-at-edge');
    if (progressFillEl) {
      const pct = totalSpreads <= 1 ? 1 : currentSpread / (totalSpreads - 1);
      progressFillEl.style.width = Math.round(pct * 100) + '%';
    }
    // Colophon bookkeeping: "finished" = seeing the last CONTENT spread (the colophon
    // column, when present, is always the last column overall — possibly one spread later).
    // An open placed by the page's scroll has not been read in the reader yet: landing on the
    // last spread that way is not a finish, only reading or resuming to it is. After a page turn
    // the place is the reader's own, which a changed removal rule restores the same way.
    const placedByPage = restoreAnchor !== null && typeof restoreAnchor === 'object';
    if ((!placedByPage || navigated) && currentSpread >= Math.max(0, Math.ceil(contentColumns / pagesPerSpread) - 1)) noteFinish();
    syncColophonView();
    persistPosition();
    pauseHiddenVideos();
  }

  // A video off the visible spread is paused, or it plays on, sound and all, behind pages it is
  // no longer on; coming back, it stays paused until the user presses play. Audio is left
  // playing: listening while reading on is what an audio player is for. Nothing is paused while
  // a video is fullscreen — it is the one thing on screen. Only a playing video is measured, so
  // idle ones cost one query per spread change.
  // Two kinds are never the reader's to pause. A muted autoplay clip (a GIF-style loop, often with
  // no controls): Chrome plays it only while it is visible, pausing and resuming it as it leaves
  // and re-enters view, and a pause() from here would cancel that for good and freeze it. And a
  // video in picture-in-picture: it is on screen, in its own window, wherever its page is.
  const leaveAlone = (v) => (v.autoplay && v.muted) || v === root.pictureInPictureElement;
  const offSpread = (v) => Math.floor(colOfEl(v) / pagesPerSpread) !== currentSpread;
  function pauseHiddenVideos() {
    if (!pagesEl || root.fullscreenElement) return;
    for (const v of pagesEl.querySelectorAll('video')) {
      if (!v.paused && !leaveAlone(v) && offSpread(v)) v.pause();
    }
  }

  // An auto-open the user never paged through is not reading: it saves no position and no
  // per-article time, so the list pages a Reader rule opens do not push real reading
  // positions out of the capped store (OBR.POSITIONS_MAX).
  function untouchedAutoOpen() { return openedByAuto && !navigated; }

  // Save the current reading position (debounced) so the reader can resume here.
  function persistPosition() {
    clearTimeout(saveTimer);
    if (reading.key && reading.measured && !untouchedAutoOpen()) saveTimer = setTimeout(flushPosition, 400);
  }

  // Persist the position NOW, skipping the 400ms debounce. close() and the
  // page-hide handlers call this so a tab-close / in-page navigation / tab
  // backgrounding inside the debounce window doesn't drop the last page turn
  // (resume would otherwise land a page early).
  function flushPosition() {
    clearTimeout(saveTimer);
    if (active && reading.key && reading.measured && OBR.savePosition && !untouchedAutoOpen()) {
      OBR.savePosition(reading.key, readingFraction(), undefined, pagePk);
    }
  }

  // A return from Pick can beat the storage write. In incognito there is no write.
  function rememberPosition() {
    if (!reading.measured) return;
    const story = lastArticle && lastArticle.story;
    lastClose = reading.key
      ? { key: reading.key, f: readingFraction(), p: pagePk, story, bottom: story && story.getBoundingClientRect().bottom } : null;
  }

  /* ------------------------------------------------- page scroll <-> reader position
   * The page and the reader show the same article, so each can say where the other should be.
   * Open: the reader starts on the spread holding the paragraph at the top of the page
   * (pageSpot + anchorSpread) — unless the page has not moved since the reader last left it,
   * when the saved position is the precise one. Close: after the user turned pages, the page
   * scrolls to the paragraph or picture the reader is on (readingAnchors + syncPage). A
   * paragraph pairs with its rendered copy by blockKey, unique keys only on both sides; a picture
   * (close only) with the page's largest visible <img> answering to one of its URLs. Anything
   * unpaired — body copy in <div>s, a paragraph Readability rewrote — keeps the plain behaviour:
   * the saved position on open, savedScrollY on close.
   *
   * "Has not moved" is a fingerprint of the page's top paragraph, saved with the position (`p`)
   * when the reader opens and again after a close scrolls the page. Two cases need it exact:
   * close -> reopen, where that paragraph usually STARTS a spread earlier than the one being
   * read; and a reader left WITHOUT close — a reload, Back, a discarded tab, a session restore —
   * where Chrome puts the page back where it stood when the reader opened, which would
   * otherwise read as a fresh scroll and overwrite the saved position with an old one. */
  let pagePk = ''; // fingerprint of the page's top paragraph, saved with every position write

  // A block key's fingerprint: the position map stores this, never article text.
  const fingerprint = OBR.fingerprint;

  // Live-page blocks the user can see. An inactive tab pane or a collapsed accordion has a
  // zero-height box, and its hidden copy must not make the visible block's key a duplicate.
  function liveBlocks() {
    if (!document.body) return new Map();
    return uniqueByKey(proseBlocks(document.body).filter((el) => el.getBoundingClientRect().height > 0));
  }

  // Rendered article blocks. The colophon has no live copy, so it never pairs.
  function renderedBlocks() {
    const content = pagesEl && pagesEl.querySelector('.obr-content');
    if (!content) return new Map();
    return uniqueByKey(proseBlocks(content).filter((el) => !(colophonEl && colophonEl.contains(el))));
  }

  // Visibility and page scrolling are shared with the gallery (settings.js): OBR._clipped says
  // whether an ancestor that clips without scrolling hides `el`; OBR._revealOnPage scrolls it to
  // the top of the viewport.
  const clipped = (el) => OBR._clipped(el);

  // The paragraph at the top of the page, as { first, key, near, screen }: the first paired block
  // whose live copy is in the viewport, else the last one scrolled PAST — a viewport showing only
  // a picture, a code listing, a table, short paragraphs or the comments below the article is
  // common, and would otherwise read as "no position". `near` adds its paired neighbours'
  // fingerprints: the top block is often a sliver, and a few pixels of drift (a reload settling
  // lazy content differently) hand the top to the next paragraph. null when nothing pairs.
  // `opening` also measures where the screen began once the page is past the article's opening
  // (`screen`, which `first` then points into; `atOpening` says the page has not got that far)
  // and records what it saw for the debug line and OBR._diagReader.
  function pageSpot(opening) {
    const live = liveBlocks();
    const rendered = renderedBlocks();
    const vh = window.innerHeight;
    const pairs = []; // [key, rendered el, live twin], in article order
    let at = -1;
    for (const [k, el] of rendered) {
      const twin = live.get(k);
      if (!twin) continue;
      pairs.push([k, el, twin]);
      const r = twin.getBoundingClientRect();
      if (r.bottom > 0 && r.top < vh && !clipped(twin)) { if (at < 0) at = pairs.length - 1; }
      else if (at >= 0 && r.top >= vh) break; // below the screen; pairs[at + 1] stays for `near`
    }
    const inView = at >= 0;
    // Nothing in view: the last block scrolled past. Clipping is checked on the candidates only,
    // never on every block above.
    for (let i = pairs.length - 1; !inView && at < 0 && i >= 0; i--) {
      if (pairs[i][2].getBoundingClientRect().bottom <= 0 && !clipped(pairs[i][2])) at = i;
    }
    const spot = at >= 0 ? pairs[at] : null;
    if (opening) {
      anchorWhy = 'live=' + live.size + ' rendered=' + rendered.size + ' paired=' + pairs.length
        + (spot ? (inView ? ' top=' : ' passed=') + spot[0].slice(0, 24) : ' none');
    }
    if (!spot) return null;
    const near = [pairs[at - 1], spot, pairs[at + 1]].filter(Boolean).map((p) => fingerprint(p[0]));
    // A screen that begins at the article's opening has passed nothing: no lines to point out.
    const atOpening = at === 0 && spot[2].getBoundingClientRect().top >= 0;
    const screen = opening && inView && !atOpening ? screenStart(spot, pairs[at - 1]) : null;
    return { first: screen ? screen.start : spot[1], key: fingerprint(spot[0]), near: near, screen: screen && screen.from, atOpening: atOpening };
  }

  // Where the text that was on screen begins in the rendered copy, as { from, start }. `start`
  // covers just the first visible character of `a`, the top paired block, which is what the reader
  // opens on. `from` is a collapsed range at that line's start, or, when `a` begins on screen,
  // just after its paired neighbour above (`prev`): what lies between, a heading, a short
  // paragraph, a picture, pairs with nothing and was on screen as far as anyone can tell. A block
  // cut by the screen's top edge is measured by the caret under that edge; where something else
  // covers the edge (a sticky header) the hidden share of the block's height stands in. The offset
  // carries over in proportion to the two copies' text lengths, which absorbs inline bits the
  // extraction dropped.
  function screenStart([, el, twin], prev) {
    const r = twin.getBoundingClientRect(), len = twin.textContent.length;
    let o = 0;
    if (r.top < 0) {
      const c = document.caretRangeFromPoint(r.left + 1, 1);
      if (c && twin.contains(c.startContainer)) {
        const pre = document.createRange();
        pre.setStart(twin, 0); pre.setEnd(c.startContainer, c.startOffset);
        o = pre.toString().length;
      } else o = Math.round((len * -r.top) / r.height);
    }
    const [sn, so] = textPoint(el, len ? Math.round((o * el.textContent.length) / len) : 0);
    // Past any space: one ending the line above would sit on that line.
    let s = so;
    while (s < sn.length - 1 && /\s/.test(sn.data[s])) s++;
    const start = document.createRange();
    start.setStart(sn, s); start.setEnd(sn, Math.min(s + 1, sn.length));
    const from = document.createRange();
    if (prev && r.top >= 0) from.setStartAfter(prev[1]); else from.setStart(sn, so);
    from.collapse(true);
    return { from: from, start: start };
  }

  // The text node and offset `n` characters into `el`.
  function textPoint(el, n) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node, prev = null;
    while ((node = w.nextNode())) {
      if (n < node.length) return [node, n];
      n -= node.length; prev = node;
    }
    return prev ? [prev, prev.length] : [el, 0];
  }

  /* The spotlight: the spread holds more than the screen did, so on an open placed by the page's
   * scroll, the text the page had scrolled past dims, then fades back: the edge of the dim is
   * where the screen began (`from`), and everything from there on stays as it is. Text dims
   * through a highlight over that stretch — no layout change, and the range follows a late
   * re-layout by itself — whose colour mixes in --obr-dim (registered at injection so it
   * animates); pictures in it dim by opacity. Gone by the first page turn at the latest. */
  let spotAnims = [];
  function spotlight(from) {
    const content = pagesEl.querySelector('.obr-content');
    if (!content || !window.Highlight || !CSS.highlights || !content.animate) return;
    if (!CSS.supports('color', 'color-mix(in srgb, red 50%, transparent)')) return; // the dim rule's colour
    const before = document.createRange();
    before.setStart(content, 0); before.setEnd(from.startContainer, from.startOffset);
    CSS.highlights.set('obr-dim', new Highlight(before));
    const fade = (prop, dim, full) => OBR._spotFade(prop, dim, full, reduceMotion);
    const text = content.animate(fade('--obr-dim', '34%', '100%'), OBR.SPOT_MS);
    text.onfinish = clearSpotlight;
    spotAnims = [text];
    const vr = viewportEl.getBoundingClientRect();
    for (const m of content.querySelectorAll('img, svg, video, canvas, .obr-strip')) {
      const r = m.getBoundingClientRect();
      if (r.right > vr.left && r.left < vr.right && before.intersectsNode(m)) spotAnims.push(m.animate(fade('opacity', 0.34, 1), OBR.SPOT_MS));
    }
  }
  function clearSpotlight() {
    for (const a of spotAnims) a.cancel();
    spotAnims = [];
    if (window.CSS && CSS.highlights) CSS.highlights.delete('obr-dim');
  }

  // Column of a rendered element's first (or last) fragment — or of a range's, which has the
  // same box methods. A block split across columns has a bounding box spanning them all: its
  // left edge sits in the first column, its right edge in the last. pagesEl's transform moves
  // both rects alike, so the difference is transform-free. Floored, not rounded: a range can
  // start anywhere in a line, and one past mid-column still belongs to that column.
  function colOfEl(el, lastFrag) {
    const stride = colW + colGap;
    if (!stride) return 0;
    const pr = pagesEl.getBoundingClientRect(), r = el.getBoundingClientRect();
    // Vertical text counts pages from the strip's right edge, where its first page stands. A
    // block's last fragment there ends wherever its last line does, partway across the page, so
    // its own left edge is inside that page (a horizontal last fragment fills its column).
    if (vertical) {
      return Math.max(0, lastFrag ? Math.floor((pr.right - r.left - 1) / stride)
        : Math.floor((pr.right - r.right + colGap / 2) / stride));
    }
    return Math.max(0, Math.floor(((lastFrag ? r.right - colW : r.left) - pr.left + colGap / 2) / stride));
  }

  // The spread holding the page's top paragraph.
  function anchorSpread(a) {
    return Math.floor(colOfEl(a.first) / pagesPerSpread);
  }

  // What close can pair with the page, in article order: paragraphs as { el, key }, pictures as
  // { el, urls, frac }. Each <img> is a picture, and so is each strip of a long picture cut into
  // strips, `frac` of the way into it. A picture answers to every URL it carries
  // (OBR._imageUrls), less any another picture also carries: a shared URL cannot say which one is
  // meant. Nothing in the colophon pairs: it has no live copy.
  function renderedAnchors() {
    const content = pagesEl && pagesEl.querySelector('.obr-content');
    if (!content) return [];
    const keyOf = new Map(Array.from(renderedBlocks(), ([k, el]) => [el, k]));
    const els = Array.from(content.querySelectorAll('p, blockquote, li, img, .obr-strip'))
      .filter((el) => !(colophonEl && colophonEl.contains(el)));
    // A strip's picture is the <img> it was cut from; a strips box the page brought has none.
    // In vertical text a page box stands between the strip and its strips box.
    const pictureOf = (el) => el.tagName === 'IMG' ? el : (stripSource.get(el.closest('.obr-strips')) || {}).img;
    const urlsOf = new Map(), carriers = new Map();
    for (const el of els) {
      const img = keyOf.has(el) ? null : pictureOf(el);
      if (!img || urlsOf.has(img)) continue;
      const urls = OBR._imageUrls(img);
      urlsOf.set(img, urls);
      for (const u of urls) carriers.set(u, (carriers.get(u) || 0) + 1);
    }
    const out = [];
    for (const el of els) {
      if (keyOf.has(el)) { out.push({ el: el, key: keyOf.get(el) }); continue; }
      const urls = urlsOf.get(pictureOf(el));
      const own = urls ? new Set([...urls].filter((u) => carriers.get(u) === 1)) : null;
      if (own && own.size) out.push({ el: el, urls: own, frac: el.tagName === 'IMG' ? 0 : Number(el.dataset.at) || 0 });
    }
    return out;
  }

  // The anchors up to and including the one at the top of the current spread, in order. That is
  // the first anchor to reach the spread's first column, usually a paragraph continuing from the
  // spread before. When something unpaired sits above it on the spread — a short paragraph, a
  // heading — the anchor before it stands in, so the page never ends up with unread lines above
  // the viewport. (A column is too coarse to test "is at the top": several paragraphs start in
  // one.) Needs the host SHOWN: a hidden host has no boxes.
  function readingAnchors() {
    const startCol = currentSpread * pagesPerSpread;
    const top = pagesEl.getBoundingClientRect().top;
    const anchors = [];
    anchors.far = 0; // pictures left out for ending before the column just before the spread
    for (const a of renderedAnchors()) {
      const el = a.el;
      // A picture never breaks across columns, and one narrower than the column would read as
      // ending in the column before: its last fragment is measured from the right edge.
      const first = colOfEl(el), last = a.urls ? first : colOfEl(el, true);
      // A picture stands in only from the column just before the spread. Further back, what lies
      // between pairs with nothing, so the picture says nothing about where the reader is: on an
      // article whose text does not pair it is the title picture, one page turn in, and the page
      // would jump back to its top. Counted in `far` for the debug line.
      if (a.urls && first < startCol - 1) { anchors.far++; continue; }
      if (last < startCol) { anchors.push(a); continue; }
      const rs = el.getClientRects();
      // A page starts at its top, or, in vertical text, at its right edge.
      const startGap = rs.length === 0 ? Infinity : vertical
        ? pagesEl.getBoundingClientRect().right - startCol * (colW + colGap) - rs[0].right
        : rs[0].top - top;
      const atTop = first < startCol || (first === startCol && startGap < 2);
      if (atTop || !anchors.length) anchors.push(a);
      break;
    }
    return anchors;
  }

  // The page's visible <img>s answering to the anchors' URLs, looked up by any of them: the
  // largest wins, so a thumbnail strip reusing a photo's URL loses to the photo. A lazy picture
  // that never loaded may measure 0x0 and still counts: after reading to the end in the reader,
  // the pictures at the end of the page are exactly the ones that never came on screen. Only an
  // image with a wanted URL is styled, so a feed of thousands costs little more than its URLs.
  function livePictures(anchors) {
    const wanted = new Set();
    for (const a of anchors) if (a.urls) a.urls.forEach((u) => wanted.add(u));
    const best = new Map();
    for (const img of document.images) {
      const urls = [...OBR._imageUrls(img)].filter((u) => wanted.has(u));
      if (!urls.length || (img.checkVisibility && !img.checkVisibility()) || clipped(img) || OBR._pinned(img)) continue;
      const r = img.getBoundingClientRect(), area = r.width * r.height;
      for (const u of urls) {
        const b = best.get(u);
        if (!b || area > b.area) best.set(u, { img: img, area: area });
      }
    }
    return (urls) => {
      let pick = null;
      for (const u of urls) { const b = best.get(u); if (b && (!pick || b.area > pick.area)) pick = b; }
      return pick && pick.img;
    };
  }

  // Scroll the page to the live copy of the last reading anchor that has a visible one — for a
  // strip, as far into the picture as the strip is. Says what it scrolled to (for the debug
  // line); false when nothing had a visible copy.
  function syncPage(anchors) {
    if (!anchors || !anchors.length) return false;
    let live = null, pictures = null;
    for (let i = anchors.length - 1; i >= 0; i--) {
      const a = anchors[i];
      if (a.urls) {
        if (!pictures) pictures = livePictures(anchors);
        const img = pictures(a.urls);
        if (!img) continue;
        OBR._revealOnPage(img, a.frac * img.getBoundingClientRect().height);
        return a.frac ? 'picture, ' + Math.round(a.frac * 100) + '% in,' : 'picture';
      }
      if (!live) live = liveBlocks();
      const twin = live.get(a.key);
      if (twin && !clipped(twin)) { OBR._revealOnPage(twin); return 'paragraph'; }
    }
    return false;
  }

  /* ------------------------------------------------- page-turn desync detector
   * A turn is drawn from CLONES of the strip, positioned by index math (column k sits at
   * k * stride). That is only true while the cached pagination still describes the live
   * strip and the clones paginate exactly like it — and both can silently stop being true.
   * These counters make that visible instead of leaving it as an unreproducible "the flip
   * sometimes shows the wrong page" report: read them from any console via
   * OBR._diagReader(), or turn on OBR.debugTiming(true) to get a console line at the
   * moment it happens. Purely local — a counter and a console warning, nothing is sent
   * anywhere (the "collects nothing" disclosure stays true). */
  let flipDesyncs = 0, lastFlipDesync = null;

  // What the strip's media looked like at the moment a desync fired — the difference between
  // "it happened again" and knowing WHY. These counts separate the causes we know of:
  // an image with no intrinsic size cannot be laid out by a CLONE before its bytes arrive
  // (buildFlipSnapshot's pin exists to make that irrelevant), and a FAILED one is worse still —
  // the live strip shows alt text or a broken-image icon while a fresh clone is still
  // re-fetching and reserves nothing, so the two disagree by exactly that box. Only ever
  // computed when a desync has already been detected, so it costs nothing in the normal path.
  function mediaCensus() {
    if (!pagesEl) return {};
    const imgs = pagesEl.querySelectorAll('img');
    let failed = 0;
    for (let i = 0; i < imgs.length; i++) if (imgs[i].complete && !imgs[i].naturalWidth) failed++;
    // `unpinned` is the count that can actually explain a desync now: replaced elements whose
    // box depends on load state, which buildFlipSnapshot neither pins nor replaces with a sized
    // box, and sanitizeContentHTML does NOT strip. (It strips script/style/noscript/iframe/form,
    // so those cannot appear.)
    return {
      imgs: imgs.length, failed: failed,
      vids: pagesEl.querySelectorAll('video').length,
      unpinned: pagesEl.querySelectorAll('canvas, audio').length,
    };
  }

  function noteFlipDesync(kind, detail) {
    flipDesyncs++;
    lastFlipDesync = Object.assign({ kind: kind, spread: currentSpread, cols: totalColumns },
      mediaCensus(), detail || {});
    if (OBR._debug) {
      // Serialize INTO the message. A second console argument renders as "[object Object]" in
      // chrome://extensions' Errors page and in any copied console line — which threw away
      // every number this function had just collected, the one thing a field report needs.
      try { console.warn('[OBR reader] page-turn desync: ' + kind + ' ' + JSON.stringify(lastFlipDesync)); } catch (e) { /* console unavailable */ }
    }
  }

  // The column count the strip ACTUALLY has right now, measured off the live DOM. layout()
  // caches it in totalColumns, but the browser re-flows the multicol strip on its own
  // whenever the content changes size — a late image, a font face that swaps in AFTER
  // fonts.ready already resolved, the colophon rewriting its own text — and some of those
  // reflows arrive with no event we subscribe to. One scrollWidth read; the turn forces
  // layout in pageGeom() a moment later anyway, so on a settled strip this is ~free.
  function liveColumnCount() {
    if (!pagesEl || !(colW + colGap)) return totalColumns;
    return Math.max(1, Math.round((pagesEl.scrollWidth + colGap) / (colW + colGap)));
  }

  // A turn past either end. Ignoring it silently reads as a dead key, most of all on a FULL last
  // spread: no blank page means no colophon, so the end looks like any other spread. Answer it —
  // nudge the book the way the turn would have gone, and reveal the footer naming the edge. The
  // label stays until the next applySpread rewrites the indicator. A turn in flight keeps its
  // own motion: the nudge would shake the book under the leaf.
  function bumpEdge(dir) {
    restoreAnchor = null; // the user is navigating: stop re-anchoring to the open point
    if (dir > 0) noteFinish();
    indicatorEl.textContent = OBR.t(dir > 0 ? 'readerAtEnd' : 'readerAtStart') + '  ·  ' + pageCountText;
    indicatorEl.classList.add('obr-at-edge');
    showChrome();
    if (reduceMotion || activeFlip || !paperEl.animate) return;
    const d = (dir > 0) !== vertical ? -10 : 10; // the way the strip would have moved
    paperEl.animate([{ transform: 'none' }, { transform: 'translateX(' + d + 'px)' }, { transform: 'none' }],
      { duration: 260, easing: 'ease-out' });
  }

  // Home / End: a jump, not a turn, so no animation — but still the user navigating.
  function jumpTo(spread) {
    endActiveFlip();
    restoreAnchor = null;
    if (spread !== currentSpread) { navigated = true; clearSpotlight(); }
    currentSpread = spread;
    applySpread();
  }

  function flip(dir) {
    tickRead(); // a page turn is the strongest "still reading" signal for the time clock
    // Never turn from a STALE pagination. Two things desync the cached column count from the
    // live strip: a re-layout we queued but haven't run yet, and a reflow nothing told us
    // about. Either leaves totalColumns/totalSpreads (and so the target spread, and the
    // columns the turn clones) describing a layout the strip no longer has. Measuring the
    // live count catches BOTH, including the reflows we have no listener for.
    // endActiveFlip() runs before layout(true) on purpose: the old guard skipped the re-measure
    // whenever a turn was in flight, which made the SECOND tap of a fast double-flip the one
    // that went wrong. beginFlip would have aborted that turn a moment later regardless.
    const live = liveColumnCount();
    // Only count it when NOTHING told us — with a relayout already queued, the browser has
    // reflowed and we simply have not re-measured yet, which is routine for the whole 80ms
    // debounce and would drown the one signal this counter exists to carry.
    if (!mediaTimer && live !== totalColumns) noteFlipDesync('stale-pagination', { live: live });
    if (mediaTimer || live !== totalColumns) {
      clearTimeout(mediaTimer); mediaTimer = null;
      endActiveFlip();
      if (active && built) layout(true);   // the same guard runMediaRelayout applies
      // layout() parks the strip at `transition: none` until its own rAF restores it, so the
      // plain-slide path below would JUMP instead of sliding on every turn that re-measures.
      // Flush the re-anchored transform first, or restoring the transition here would animate
      // that re-anchor retroactively.
      if (pagesEl) { void pagesEl.offsetWidth; pagesEl.style.transition = ''; }
    }
    const next = currentSpread + dir;
    if (next < 0 || next >= totalSpreads) return void bumpEdge(dir);
    restoreAnchor = null; navigated = true; // user is navigating — stop re-anchoring to the open point
    clearSpotlight();
    // The realistic 3D book turn only makes sense when there is a center spine to hinge
    // on — i.e. an even number of columns per spread. Odd (3) / single-page layouts, the
    // 'slide'/'off' settings, and reduced-motion all take the plain translateX path, whose
    // final state (currentSpread + applySpread) is authoritative; 'book' is purely additive.
    // Vertical text slides only: the turns' clone panels are built for left-to-right pages.
    const animated = !reduceMotion && pagesPerSpread % 2 === 0 && !vertical;
    if (animated && settings.pageTurn === 'book') { bookFlip(dir, currentSpread, next); return; }
    if (animated && settings.pageTurn === 'curl') { curlFlip(dir, currentSpread, next); return; }
    currentSpread = next; applySpread();
  }

  /* ----------------------------------------------- realistic 3D book page turn
     There are no per-page DOM nodes — "pages" are virtual CSS columns and the whole
     article is one strip (pagesEl). To turn a page like a real book we DON'T move the
     real strip through a 3D path; instead we snap it straight to the destination, then
     float a transient leaf — cloned column slices — that rotates about the center spine
     on top. So the engine's final state (currentSpread / translateX / indicator /
     progress) is identical to the plain slide, set synchronously; the 3D turn is purely
     additive and can be aborted at any instant without leaving the reader inconsistent.

     Forward turn k->k+1: the source's RIGHT page lifts at the spine and swings left; its
     back is the destination's LEFT page; the destination's RIGHT page is revealed beneath
     (already in the real strip); the source's LEFT page sits still until the back lands on
     it. Backward mirrors this. See the plan's geometry table for the clip/translateX math. */

  // Paper-relative page geometry shared by both turn styles. A "page" is the full PAPER
  // half the reader sees — the text column AND its surrounding white margins — so panels
  // sized to it match the laid page exactly (the turning leaf is NOT just the text area).
  function pageGeom() {
    const vp = viewportEl.getBoundingClientRect();
    const paper = paperEl.getBoundingClientRect();
    const stride = pagesPerSpread * (colW + colGap);
    const half = (stride - colGap) / 2;        // half the text area = column + half gutter
    const padX = vp.left - paper.left;          // outer side margin (paper padding)
    const padY = vp.top - paper.top;            // top / bottom margin
    const spineX = padX + half;                 // spine / page centre, in paper coords
    // Left page = [0, spineX]; right page = [spineX, paperW]; both spineX wide (symmetric).
    return { padX, padY, spineX, pageW: paper.width - spineX, paperW: paper.width, paperH: paper.height };
  }

  /* ONE snapshot of the strip per turn, with every replaced element PINNED to the box the
   * live strip is rendering; each panel is a copy of it (a curl turn needs 19).
   *
   *   A cloned <img> does NOT inherit the original's loaded state. It re-runs source
   *   selection, and unless the bytes are still in the browser's list of available images it
   *   lays out at 0 until they arrive. `.obr-pages img` is `height: auto` and `column-fill:
   *   auto`, so one collapsed image shortens its column and re-breaks every column after it:
   *   the clone paginates differently from the strip it impersonates, panel N stops being
   *   page N, and the turn animates a page the reader never asked for. That is the "the flip
   *   sometimes takes the wrong image" report, intermittent because it depends on whether a
   *   given image's bytes happen to still be available when the turn is built.
   *
   * The pin is an INLINE px box, and it has to be: width/height ATTRIBUTES do nothing here.
   * reader.style.js sets `width: auto` (deliberately, to release legacy <img width>)
   * and `height: auto` as AUTHOR rules, which outrank the attributes' presentational
   * hint — leaving only `aspect-ratio`, and a ratio cannot size a replaced element when
   * neither side is definite. Measured in real Chromium: an un-loaded <img> under those exact
   * rules is 0x0 whether or not it carries width/height attributes. Inline styles DO outrank
   * them, so pinning is the mechanism that actually works, and it also leaves the live
   * strip's own rendering untouched — only the throwaway snapshot is pinned.
   * Read every box first, then write, so the pin costs one layout flush and not one per
   * element. box-sizing is border-box, so the rect IS the box to pin. A zero box (an image
   * still loading in the LIVE strip) is pinned as zero on purpose — the clone must match what
   * the reader is looking at, not what the image will eventually become.
   * This is also why the snapshot exists at all: it is the measure-once point. Cloning
   * pagesEl directly per panel would be equally coherent (a turn is one synchronous task, so
   * the tree cannot change mid-turn) but would re-measure for all 19. */
  let flipSnapshot = null;
  function buildFlipSnapshot() {
    const measure = (els) => Array.from(els, (el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
    const boxes = measure(pagesEl.querySelectorAll('img, video'));
    const embedBoxes = measure(pagesEl.querySelectorAll('object, embed'));
    const scrolled = Array.from(pagesEl.querySelectorAll('.obr-vtable'), (box) => [box.scrollLeft, box.scrollTop]);
    const snap = pagesEl.cloneNode(true);
    // A copy starts unscrolled, so its table is moved to where the live one stands.
    snap.querySelectorAll('.obr-vtable').forEach((box, i) => {
      if (scrolled[i][0] || scrolled[i][1]) box.firstElementChild.style.transform = `translate(${-scrolled[i][0]}px, ${-scrolled[i][1]}px)`;
    });
    snap.classList.add('obr-leaf-pages');      // keep .obr-pages too (it carries the styling)
    snap.style.transition = 'none';
    snap.style.willChange = 'auto';            // don't spawn a compositor layer per clone
    // Seam (same shape as OBR._fitPass), and the reason it PINS TO ZERO rather than skipping:
    // merely omitting the pin does not reproduce the bug in a test, because the clone re-fetches
    // from the browser's available-images list and sizes itself perfectly well. Zero IS what a
    // clone lays out as when those bytes are NOT available — the real failure — so this is the
    // only way to drive flipOverlayValid deterministically. Two guards in a row shipped INERT
    // because nothing in the suite could reach them; now one does. It cannot be reached from the
    // page: content scripts run in an isolated world, so no site (or its devtools console) can see
    // OBR, and only the exact boolean false activates it. Worst case, a turn skips its animation.
    const collapse = OBR._pinPass === false;
    const cloned = snap.querySelectorAll('img, video');
    for (let i = 0; i < cloned.length && i < boxes.length; i++) {
      cloned[i].style.width = (collapse ? 0 : boxes[i].w) + 'px';
      cloned[i].style.height = (collapse ? 0 : boxes[i].h) + 'px';
    }
    // A cloned <video>/<audio> is a NEW media player: it fetches, buffers and decodes its source
    // on its own, and a curl turn makes ~20 copies of this snapshot, so every turn would start
    // ~20 extra players per element in the article, each decoding the same video.
    // Strip every source so the panels hold inert boxes: the poster if there is one, else black.
    // The box is unchanged — a video is pinned above, and audio controls keep their own height.
    // removeAttribute, never src = '': an empty src is still a src, and runs the load algorithm.
    for (const m of snap.querySelectorAll('video, audio')) {
      m.removeAttribute('src');
      m.querySelectorAll('source, track').forEach((s) => s.remove());
      if (m.tagName === 'VIDEO') m.style.background = '#000';
    }
    // An <object>/<embed> copy is worse: a whole nested document each (Readability keeps one
    // that names YouTube or Vimeo), so it becomes an empty box of the size the live one draws.
    // The snapshot is detached, so nothing in it has loaded yet. An inner fallback <embed> is
    // replaced after its <object> already was, inside the discarded subtree: harmless.
    snap.querySelectorAll('object, embed').forEach((el, i) => {
      const box = document.createElement('span');
      box.style.cssText = 'display: inline-block; background: #000; width: '
        + embedBoxes[i].w + 'px; height: ' + embedBoxes[i].h + 'px';
      el.replaceWith(box);
    });
    return snap;
  }

  // A panel's copy of the turn's pinned snapshot, shifted so its clip window reveals chosen
  // columns. tx aligns the columns horizontally; ty pushes the text down by the page's top
  // margin so the panel (sized to the full paper page) shows the text with its margins.
  function makePagesClone(tx, ty) {
    if (!flipSnapshot) flipSnapshot = buildFlipSnapshot(); // beginFlip always takes it first
    const clone = flipSnapshot.cloneNode(true);
    clone.style.transform = `translateX(${tx}px)`;
    if (ty) clone.style.top = ty + 'px';
    return clone;
  }

  /* Do the columns this turn ANIMATES carry the same content in both flows?
   *
   * Note what is NOT asked: whether the flows agree everywhere. A divergence past the last
   * animated column cannot be put on screen by this turn, and treating it as a wrong page
   * costs the animation for nothing — observed in the field (one image, correctly sized,
   * nothing failed, and the curl silently stopped happening on that site).
   *
   * Note also what is NOT used: equal scrollWidth. It is tempting as an O(1) whole-flow test,
   * but it is NOT proof of equal column boundaries. scrollWidth is quantised to whole columns,
   * so a divergence smaller than the slack left in the final column shifts every subsequent
   * column's content while the column COUNT — and therefore scrollWidth — stays identical. In
   * a measured sweep, roughly 1 layout in 6 landed in that hole with 30-40 blocks displaced,
   * which is precisely the bug this guard exists to catch. The numbers are still reported for
   * diagnostics; they just do not get a vote.
   *
   * So: compare WHERE each leaf block actually sits, on both sides, directly. No inference —
   * "same column, same offset down the page" IS the property the panels depend on.
   *
   * Two traps this shape exists to avoid, both of which produced an inert guard before:
   *  - Do NOT walk `.obr-content > *`. Readability wraps the whole article in a single
   *    <div id="readability-page-1">, so that list is [h1, byline, wrapper, colophon] — and a
   *    block fragmented across columns has an offsetHeight that SATURATES at the fragmentainer
   *    height (measured: 748 against a clientHeight of 748, unchanged whether the clone
   *    paginates to 8 columns or 4). Comparing those compares three constants.
   *  - Do NOT infer boundaries from equal heights. Only blocks that fit inside one column
   *    report an honest height, and those carry the least pagination information.
   * Positions are measured relative to each strip's OWN rect, which cancels both the live
   * strip's translateX and the clone's translateX/top — the same trick fitTallFigures uses. */
  const FLOW_LEAVES = 'p, h1, h2, h3, h4, h5, h6, figure, img, li, blockquote, pre, table, hr';
  function flowMatchesThrough(clone, lastCol) {
    const a = pagesEl.querySelectorAll(FLOW_LEAVES);
    const b = clone.querySelectorAll(FLOW_LEAVES);
    if (!a.length || a.length !== b.length) {
      return { ok: false, why: 'leaves ' + a.length + 'vs' + b.length };
    }
    const pitch = colW + colGap;
    if (!(pitch > 0)) return { ok: false, why: 'no pitch' };
    const ao = pagesEl.getBoundingClientRect(), bo = clone.getBoundingClientRect();
    for (let i = 0; i < a.length; i++) {
      const ar = a[i].getBoundingClientRect();
      const ac = Math.round((ar.left - ao.left) / pitch);
      // Past the pages this turn can show — skip rather than stop, so one out-of-flow block
      // (the picker/selection path keeps authored inline styles) cannot end the walk early.
      if (ac > lastCol) continue;
      const br = b[i].getBoundingClientRect();
      const bc = Math.round((br.left - bo.left) / pitch);
      if (ac === bc && Math.abs((ar.top - ao.top) - (br.top - bo.top)) < 1) continue;
      const cls = String(a[i].className || '').split(' ')[0];
      return { ok: false, why: i + ':' + a[i].tagName.toLowerCase() + (cls ? '.' + cls : '')
        + ' col' + ac + 'vs' + bc + ' dy' + Math.round((br.top - bo.top) - (ar.top - ao.top)) };
    }
    return { ok: true };
  }

  // Drop the overlay when the snapshot cannot be trusted for the pages it is about to show,
  // and let the plain jump stand — the strip was already snapped to the destination, so the
  // turn simply becomes instant. A missing animation is a far smaller bug than a wrong page.
  function flipOverlayValid(layer, src, next) {
    const probe = layer.querySelector('.obr-leaf-pages');
    if (!probe) return true;
    const lastCol = (Math.max(src, next) + 1) * pagesPerSpread - 1;
    const m = flowMatchesThrough(probe, lastCol);
    if (m.ok) return true;
    noteFlipDesync('clone-repaginated',
      { lastCol: lastCol, why: m.why, liveW: pagesEl.scrollWidth, cloneW: probe.scrollWidth });
    return false;
  }

  // Drop an overlay we've decided not to animate. activeFlip was never set (the caller bails
  // before assigning it), so endActiveFlip() wouldn't run its tail — restore the strip's
  // transition here, or the plain slide stays frozen at `none` for the rest of the session.
  // The strip is already at the destination and the transform is already flushed (by
  // flipOverlayValid's scrollWidth read), so nothing animates retroactively.
  function abortFlipOverlay(layer) {
    layer.remove();
    flipSnapshot = null;
    // Flush the destination transform BEFORE restoring the transition, explicitly rather than
    // relying on the guard above having read layout — otherwise a future guard that
    // short-circuits without measuring would make this snap animate retroactively.
    if (pagesEl) { void pagesEl.offsetWidth; pagesEl.style.transition = ''; }
  }

  // One face of the turning leaf: a clipped clone plus a shading overlay (returned so its
  // opacity can be animated — the page darkens as it stands edge-on).
  function buildFace(kind, tx, ty) {
    const face = document.createElement('div');
    face.className = 'obr-leaf-face ' + kind;
    face.appendChild(makePagesClone(tx, ty));
    const shade = document.createElement('div');
    shade.className = 'obr-leaf-shade';
    face.appendChild(shade);
    return { face, shade };
  }

  // Shared prologue for both page-turn styles (book + curl). Snap the real strip to the
  // destination synchronously (final state == the plain-flip path, which keeps the sync-read
  // tests green), then build the flip overlay: a full-paper .obr-flip-layer with the
  // stationary source page (forward: LEFT; backward: RIGHT) already appended. The caller
  // builds + appends its own turning leaf, then paperEl.appendChild(layer). Returns the pieces.
  function beginFlip(dir, src, next) {
    endActiveFlip();                 // fast-forward any in-flight turn to its settled state
    const fwd = dir > 0;

    // Snap the real strip (+ indicator / progress / persist) straight to the destination with
    // no slide, so the final state matches the plain-flip path synchronously. flipSnapping
    // tells syncColophonView this arrival is animated (activeFlip isn't set yet here).
    pagesEl.style.transition = 'none';
    flipSnapping = true;
    currentSpread = next;
    applySpread();
    flipSnapping = false;

    // Geometry. A "page" is the full PAPER half — text column PLUS its white margins — not
    // just the text area, so the turning leaf matches the page the reader sees. pageGeom()
    // gives the paper-relative spine, page width/height, and the margins.
    const stride = pagesPerSpread * (colW + colGap);
    const g = pageGeom();

    // One frozen, media-pinned copy of the strip; every panel below is a copy of it, so the
    // whole turn is one coherent snapshot that cannot re-paginate under itself.
    flipSnapshot = buildFlipSnapshot();

    // The flip layer covers the WHOLE paper (margins included).
    const layer = document.createElement('div');
    layer.className = 'obr-flip-layer';
    layer.inert = true; // the turning leaf copies links and buttons from the live spread
    layer.style.left = '0px';
    layer.style.top = '0px';
    layer.style.width = g.paperW + 'px';
    layer.style.height = g.paperH + 'px';

    // The destination page REVEALED as the leaf turns (forward: dest RIGHT; backward:
    // dest LEFT) — a frozen clone, so the whole turn is one coherent snapshot of exactly
    // what the reader sees and turns to. Without it, this half is drawn from the LIVE strip
    // and can visibly reflow mid-turn if a slow image finishes (and can disagree with the
    // leaf's already-frozen back face). It sits at the BOTTOM of the layer so the leaf lays
    // on top and sweeps it into view; the live strip (re-anchored by any deferred relayout)
    // reappears only once the turn ends and the layer is removed.
    const destLeft = fwd ? g.spineX : 0;
    const destBox = document.createElement('div');
    destBox.className = 'obr-flip-static';
    destBox.style.left = destLeft + 'px';
    destBox.style.width = g.pageW + 'px';
    destBox.style.height = g.paperH + 'px';
    destBox.appendChild(makePagesClone(g.padX - destLeft - next * stride, g.padY));
    layer.appendChild(destBox);      // bottom of the stack → revealed as the leaf lifts

    // The stationary page (forward: source LEFT page; backward: source RIGHT page) — a
    // full-page panel, opaque so the destination underneath doesn't bleed through.
    const staticLeft = fwd ? 0 : g.spineX;
    const staticBox = document.createElement('div');
    staticBox.className = 'obr-flip-static';
    staticBox.style.left = staticLeft + 'px';
    staticBox.style.width = g.pageW + 'px';
    staticBox.style.height = g.paperH + 'px';
    staticBox.appendChild(makePagesClone(g.padX - staticLeft - src * stride, g.padY));
    layer.appendChild(staticBox);    // staticBox next → the caller's leaf lays on top

    return { fwd, g, stride, layer, staticBox };
  }

  function bookFlip(dir, src, next) {
    // Snap the real strip to the destination, then build the flip overlay (full-paper layer
    // with the stationary source page already laid in). See beginFlip().
    const { fwd, g, stride, layer } = beginFlip(dir, src, next);

    // The turning leaf = the right page, hinged at the spine. Two full-page faces; the
    // back is pre-rotated 180deg about ITS OWN center (the double reflection lands it
    // un-mirrored on the opposite page when the leaf lays down).
    const sFront = fwd ? src : next;     // page shown on the front (toward the reader at rest)
    const sBack = fwd ? next : src;      // page shown on the back (after it lays down)
    const leaf = document.createElement('div');
    leaf.className = 'obr-leaf';
    leaf.style.left = g.spineX + 'px';
    leaf.style.width = g.pageW + 'px';
    leaf.style.height = g.paperH + 'px';
    const frontTx = g.padX - g.spineX - sFront * stride;
    const backTx = g.padX - sBack * stride;
    const front = buildFace('front', frontTx, g.padY);
    const back = buildFace('back', backTx, g.padY);
    leaf.appendChild(front.face);
    leaf.appendChild(back.face);

    const fromAngle = fwd ? 0 : -180;
    const toAngle = fwd ? -180 : 0;
    leaf.style.transform = `rotateY(${fromAngle}deg)`;

    layer.appendChild(leaf);         // staticBox already in layer (beginFlip); leaf lays on top
    paperEl.appendChild(layer);      // LAST child → real pagesEl stays first for querySelector
    // Bail to an instant turn rather than animate a page the reader never asked for.
    if (!flipOverlayValid(layer, src, next)) { abortFlipOverlay(layer); return; }

    // Animate (WAAPI — reliable finish hook + clean cancel for re-entrancy).
    const dur = settings.transitionMs;
    const easing = 'cubic-bezier(.22,.61,.36,1)';
    const anim = leaf.animate(
      [{ transform: `rotateY(${fromAngle}deg)` }, { transform: `rotateY(${toAngle}deg)` }],
      { duration: dur, easing, fill: 'forwards' }
    );
    // Each face dims as it stands edge-on (peak shading mid-turn), then lightens.
    const shadeFrames = [{ opacity: 0.05 }, { opacity: 0.5 }, { opacity: 0.05 }];
    const a2 = front.shade.animate(shadeFrames, { duration: dur, easing });
    const a3 = back.shade.animate(shadeFrames, { duration: dur, easing });

    activeFlip = { layer, anims: [anim, a2, a3] };
    anim.finished
      .then(() => { if (activeFlip && activeFlip.layer === layer) endActiveFlip(); })
      .catch(() => {});              // cancel() rejects with AbortError — already torn down
  }

  /* ------------------------------------------------- soft "curl" page turn -----
     Same additive model as bookFlip (snap the real strip to the destination, overlay a
     transient leaf), but the turning half-page BENDS like paper instead of staying rigid.
     The leaf rotates about the spine; inside it, the source's outer half is sliced into a
     nested chain of vertical strips, each rotated a little more than the last so the sheet
     curves into a smooth arc (uniform per-strip angle => circular bow). The bow grows to a
     peak early (while the page faces the reader) and relaxes back to FLAT by edge-on, so the
     curl only ever shows in the front half and the back half is a clean flat turn. A single
     flat back face shows the destination's inner page once the sheet passes edge-on. */
  const CURL_STRIPS = 16;     // slices across the turning half-page (more = smoother bend)
  const CURL_BEND = 6.5;      // peak degrees of bow added per strip. The invariant to respect
                              // is the free edge's NET rotation at the bow's peak: the leaf's own
                              // rotation there (~40deg) PLUS the cumulative bow (CURL_STRIPS *
                              // this ~= 104deg) must stay under 90 (here ~65deg). Past 90 the
                              // free-edge strips rotate beyond edge-on while the page still faces
                              // the reader, get back-culled, and expose the page behind them (a
                              // second page bleeding through). The bow also relaxes to flat by
                              // edge-on (see CURL_PEAK), so the back half is a clean flat turn.
  const CURL_PEAK = 0.32;     // when the bow is deepest (0..1): early, while the page faces
                              // the reader. The bow then relaxes to FLAT by edge-on (~0.5) and
                              // stays flat through the second half — so the curl is only ever
                              // shown while the page faces you, and the back-half is a clean
                              // rigid turn. (If the bow persisted past edge-on, heavily-bent
                              // free-edge strips would swing back to face the viewer and show
                              // the source page on top of the destination — a "page in the
                              // middle" double-image.)
  const CURL_OVERLAP = 1.0;   // px each strip is widened so neighbours overlap horizontally,
                              // hiding the sub-pixel hairline seams between strips as they bend.
  // The curl is a far richer motion than a flat slide, so it runs slower than the shared
  // transitionMs (otherwise the bend just flashes by). Still scales if the user raises it.
  const CURL_DURATION = (ms) => Math.max(760, Math.round(ms * 1.9));

  function curlFlip(dir, src, next) {
    // Snap the real strip to the destination, then build the flip overlay (full-paper layer
    // with the stationary source page already laid in). See beginFlip().
    const { fwd, g, stride, layer } = beginFlip(dir, src, next);

    // The curl leaf = the right page, hinged at the spine, rotates fromAngle -> toAngle.
    const sFront = fwd ? src : next;
    const sBack = fwd ? next : src;
    const leaf = document.createElement('div');
    leaf.className = 'obr-curl';
    leaf.style.left = g.spineX + 'px';
    leaf.style.width = g.pageW + 'px';
    leaf.style.height = g.paperH + 'px';

    // Single flat back face (the page shown after it lays down) — rigid-style 180 about the
    // leaf centre so its text reads correctly; only visible once the sheet passes edge-on.
    const back = document.createElement('div');
    back.className = 'obr-curl-back';
    back.appendChild(makePagesClone(g.padX - sBack * stride, g.padY));
    leaf.appendChild(back);

    // Nested front strips spanning the full page. Strip k shows the slice starting at
    // arc-length k*w (arc length is preserved along the bend, so the offset is exactly -k*w).
    const N = CURL_STRIPS;
    const w = g.pageW / N;
    const frontBaseTx = g.padX - g.spineX - sFront * stride;
    const segs = [];
    let parent = leaf;
    for (let k = 0; k < N; k++) {
      const seg = document.createElement('div');
      seg.className = 'obr-cseg' + (k === 0 ? '' : ' nested');
      seg.style.width = w + 'px';
      seg.style.height = g.paperH + 'px';
      const face = document.createElement('div');
      face.className = 'obr-cface';
      // Widen the clip window past the strip's slot so it overlaps the next strip and the
      // hairline seam disappears (horizontal only — strips are full-height vertical slices).
      face.style.width = (w + CURL_OVERLAP) + 'px';
      face.appendChild(makePagesClone(frontBaseTx - k * w, g.padY));
      const shade = document.createElement('div');
      shade.className = 'obr-leaf-shade';
      face.appendChild(shade);
      seg.appendChild(face);
      parent.appendChild(seg);
      parent = seg;          // nest the next strip at this one's right edge
      segs.push({ seg, shade });
    }

    layer.appendChild(leaf);         // staticBox already in layer (beginFlip); leaf lays on top
    paperEl.appendChild(layer);
    // Bail to an instant turn rather than animate a page the reader never asked for.
    if (!flipOverlayValid(layer, src, next)) { abortFlipOverlay(layer); return; }

    const dur = CURL_DURATION(settings.transitionMs);
    const fromA = fwd ? 0 : -180;
    const toA = fwd ? -180 : 0;
    const bend = CURL_BEND;     // both directions bow the same way (the free edge toward you)
    leaf.style.transform = `rotateY(${fromA}deg)`;
    const leafAnim = leaf.animate(
      [{ transform: `rotateY(${fromA}deg)` }, { transform: `rotateY(${toA}deg)` }],
      // Symmetric ease-in-out keeps the rotation EVEN, so edge-on lands at offset ~0.5 — the
      // bend (flat by 0.5) is then reliably gone before the back half. A fast-middle easing put
      // edge-on at ~0.33, leaving the page still bent past edge-on (the double-image).
      { duration: dur, easing: 'ease-in-out', fill: 'forwards' }
    );
    const anims = [leafAnim];
    // The bow lives ONLY in the half where the strips face the reader: the front half of a
    // forward turn (offset 0–0.5, leaf 0->-90) or the back half of a backward turn (0.5–1,
    // leaf -90->0). It peaks while the page is partway and is flat at edge-on (0.5) and when
    // laid flat — so the back-culled half never shows a bent page (no double-image), and a
    // backward turn curls just like a forward one. Shade darkens toward the free edge as it
    // bows, which reads as a rounded sheet rather than a flat board.
    const pkAt = fwd ? CURL_PEAK : 1 - CURL_PEAK;          // bow peak, in the front-facing half
    const flat = { transform: 'rotateY(0deg)' };
    const bowed = { transform: `rotateY(${bend}deg)` };
    const segFrames = fwd
      ? [{ ...flat, offset: 0 }, { ...bowed, offset: pkAt }, { ...flat, offset: 0.5 }, { ...flat, offset: 1 }]
      : [{ ...flat, offset: 0 }, { ...flat, offset: 0.5 }, { ...bowed, offset: pkAt }, { ...flat, offset: 1 }];
    segs.forEach(({ seg, shade }, k) => {
      anims.push(seg.animate(segFrames, { duration: dur, easing: 'ease-in-out', fill: 'forwards' }));
      const k01 = N > 1 ? k / (N - 1) : 0;       // 0 at the spine, 1 at the free edge
      const peak = 0.06 + 0.52 * k01;            // free edge curls into shadow
      const shadeFrames = fwd
        ? [{ opacity: peak * 0.12, offset: 0 }, { opacity: peak, offset: pkAt }, { opacity: 0, offset: 0.5 }, { opacity: 0, offset: 1 }]
        : [{ opacity: 0, offset: 0 }, { opacity: 0, offset: 0.5 }, { opacity: peak, offset: pkAt }, { opacity: peak * 0.12, offset: 1 }];
      anims.push(shade.animate(shadeFrames, { duration: dur, easing: 'ease-in-out' }));
    });

    activeFlip = { layer, anims };
    leafAnim.finished
      .then(() => { if (activeFlip && activeFlip.layer === layer) endActiveFlip(); })
      .catch(() => {});
  }

  // Tear down the current turn (idempotent). Safe at any instant: the real strip was moved
  // to the destination when the flip began, so there is nothing to re-settle — just remove
  // the transient overlay and restore the strip's normal transition.
  function endActiveFlip() {
    flipSnapshot = null;             // drop the frozen strip copy this turn was built from
    if (!activeFlip) return;
    const f = activeFlip;
    activeFlip = null;
    try { f.anims.forEach((a) => a.cancel()); } catch (e) { /* already finished */ }
    try { f.layer.remove(); } catch (e) { /* already detached */ }
    if (pagesEl) pagesEl.style.transition = '';
  }

  // Pagination is measured once from pagesEl.scrollWidth, but images inside the
  // article report height 0 until they load, and CJK/web fonts reflow on swap.
  // Either makes the first measurement too small — content collapses, the column
  // count comes out short, and the tail of the article becomes unreachable (a
  // blank spread you can't flip past). So re-measure (keeping the current spread)
  // whenever a still-loading image finishes or the fonts settle.
  // Run a queued late-media re-pagination — but NEVER on top of an in-flight page turn.
  // A turn is a static snapshot of the strip (cloned columns) animating for up to ~760ms;
  // re-paginating under it swaps the content out mid-swing (the turn lands on the wrong
  // page) and layout()'s endActiveFlip() would abort the animation partway. The real strip
  // is already snapped to the turn's destination, so deferring the re-measure until the
  // turn settles is invisible — just retry a beat later.
  function runMediaRelayout() {
    if (!active || !built) return;
    if (activeFlip) { scheduleMediaRelayout(); return; } // let the turn finish, then re-measure
    layout(true);
  }
  function scheduleMediaRelayout() {
    clearTimeout(mediaTimer);
    // Null the id when it fires so `mediaTimer` is a reliable "relayout pending" flag for
    // flip()'s flush (runMediaRelayout may re-arm it via this same path when it defers).
    mediaTimer = setTimeout(() => { mediaTimer = null; runMediaRelayout(); }, 80);
  }

  function onFontsLoadingDone() { if (active && built) scheduleMediaRelayout(); }

  function watchMedia() {
    pagesEl.querySelectorAll('img').forEach((img) => {
      if (img.complete && img.naturalHeight !== 0) return; // already sized
      img.addEventListener('load', scheduleMediaRelayout, { once: true });
      img.addEventListener('error', scheduleMediaRelayout, { once: true });
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => { if (active && built) scheduleMediaRelayout(); });
      // fonts.ready resolves ONCE, for the faces pending at that moment. A face first
      // requested later — the bold or italic cut of the reader's stack, only fetched when a
      // glyph run needing it is laid out — swaps in afterwards and re-breaks every column
      // with no other signal, leaving totalColumns stale. `loadingdone` fires for EVERY
      // batch, so it covers those. It fires for the HOST page's fonts too, hence the
      // active/built gate — and it must stay a NAMED function, because the dedupe that makes
      // the repeated addEventListener across opens a no-op needs a stable reference (an
      // inline arrow would subscribe again on every open).
      try { document.fonts.addEventListener('loadingdone', onFontsLoadingDone); } catch (e) { /* older FontFaceSet */ }
    }
  }

  /* ---------------------------------------------------------------- controls */
  // Where the reader is, as a fraction of the article: the position that survives a
  // re-pagination which changes the page count. A spread index does not.
  function readingFraction() {
    return totalColumns > 0 ? (currentSpread * pagesPerSpread) / totalColumns : 0;
  }
  // Re-paginate after the page count changed with no page turn: a resize (full screen
  // included), a cancelled pick that skipped one, a font, size or column change. Kept,
  // the index lands far into unread text. A resume anchor still pending wins inside layout().
  // Back-to-back calls carry the fraction the first one read, not one re-read off the spread
  // it rounded to: re-read, each rounding adds to the last, so full screen and back could land
  // a spread later. It is reused while the spread, the page count and the pages per spread are
  // unchanged: under those it still maps to the spread on screen, so whatever happened in
  // between, it cannot move the reader further than re-reading would.
  // Late-media relayouts (a picture loading, a section folding, a web font) keep the index
  // instead: a fold or a picture after the reader leaves the text before it in place. A picture
  // above the reader or a font swap does move it, and those mostly land in the open's settle
  // window, where the pending resume anchor re-places the reader anyway.
  let keptPlace = null; // { f, spread, columns, perSpread } after the last call
  function relayoutKeepingPlace() {
    if (restoreAnchor != null) { layout(true); return; }
    const k = keptPlace;
    const f = k && k.spread === currentSpread && k.columns === totalColumns && k.perSpread === pagesPerSpread
      ? k.f : readingFraction();
    layout(true, f);
    keptPlace = { f, spread: currentSpread, columns: totalColumns, perSpread: pagesPerSpread };
  }

  // This page's host: the key for a site's own font ('' where there is none to key on).
  function siteHost() {
    try { return OBR.normalizeHost(location.href); } catch (e) { return ''; }
  }

  // The font in effect: this site's own when it has one, else the global choice. An entry
  // this version can't use (a newer one synced from another device) reads as Serif.
  function fontChoice(s) {
    const o = s || settings;
    return OBR.siteFontOf(o, siteHost()) || OBR.fontEntry(o.fontFamily) || 'serif';
  }

  // The CSS font-family value for a settings object, for the pages and for print.
  function fontStack(s) {
    return OBR.fontStackFor(fontChoice(s), siteFont);
  }

  // The page's own text font: the computed font-family of its largest prose block, else of
  // <body> (a page whose text sits in <div>s). The value is copied, not inherited — the
  // host's `all: initial` cuts inheritance — and the page's web fonts still apply inside
  // the shadow root, because @font-face rules belong to the document. Once per open.
  let siteFontCache = null;
  function siteFont() {
    if (siteFontCache === null) {
      let v = '';
      try {
        const el = OBR._proseStats().maxEl || document.body;
        if (el) v = getComputedStyle(el).fontFamily;
      } catch (e) { /* no font to copy: serif */ }
      siteFontCache = v || '';
    }
    return siteFontCache;
  }

  // Apply a setting that re-paginates (size, font, columns) and stay on the same text: at
  // `anchor` when given, else at the same fraction of the article, held across a run of changes
  // (relayoutKeepingPlace), or a held size key would walk the reader back to the opening pages.
  // `save` stands in for the plain merge when the write must be read-modify-write.
  function relayoutWith(patch, save, anchor) {
    restoreAnchor = null; // live anchor supersedes any pending resume
    Object.assign(settings, patch);
    if (save) save(); else OBR.saveSettings(patch);
    pagesEl.style.fontFamily = fontStack(settings);
    syncTypePop();
    if (anchor) layout(true, anchor);
    else relayoutKeepingPlace();
    showChrome();
  }

  function changeFont(dir) {
    const next = Math.min(FONT_MAX, Math.max(FONT_MIN, settings.fontSize + dir));
    if (next === settings.fontSize) return;
    relayoutWith({ fontSize: next });
  }

  // A pick from the Aa list goes where the "Only on this site" box says: to this site's own
  // font while it has one, else to the global font.
  function setFontFamily(v) {
    const e = OBR.fontEntry(v);
    if (!e || OBR.fontKey(e) === OBR.fontKey(fontChoice())) return;
    const host = siteHost();
    if (!OBR.siteFontOf(settings, host)) return relayoutWith({ fontFamily: e });
    relayoutWith({ siteFonts: OBR.withSiteFont(settings.siteFonts, host, e) }, () => OBR.saveSiteFont(host, e));
  }

  // The "Only on this site" box. Ticked, this site keeps the font in effect as its own, so the
  // page doesn't change until the next pick; unticked, it drops it and reads in the global font.
  function setFontScope(own) {
    const host = siteHost();
    if (!host || own === !!OBR.siteFontOf(settings, host)) return;
    const e = own ? fontChoice() : '';
    const save = () => OBR.saveSiteFont(host, e);
    const siteFonts = OBR.withSiteFont(settings.siteFonts, host, e);
    if (!own) return relayoutWith({ siteFonts }, save);
    settings.siteFonts = siteFonts;
    save();
    syncTypePop();
    showChrome();
  }

  function setTheme(theme) {
    if (THEMES.indexOf(theme) < 0) return;
    settings.theme = theme;
    applyTheme();
    OBR.saveSettings({ theme });
    syncTypePop();
    showChrome();
  }

  function cycleTheme() {
    // Cycle the three concrete themes only (not 'auto'). Starting from the currently
    // *resolved* theme means each press changes the visible look, and pressing T while
    // on 'auto' exits it into an explicit choice rather than re-picking the same look.
    setTheme(THEMES[(THEMES.indexOf(resolveTheme()) + 1) % THEMES.length]);
  }

  function setColumns(n) {
    if (COLUMN_OPTS.indexOf(n) < 0 || n === settings.columns) return;
    relayoutWith({ columns: n });
  }

  // Aa's vertical-text row. Like a column change it re-paginates, keeping the reading place: by
  // the paragraph being read rather than the page fraction, since vertical text sizes and places
  // pictures differently and the same fraction then lands on other text.
  function setVertical(on) {
    if (on === !!settings.verticalText) return;
    const a = readingAnchors().filter((x) => x.key != null).pop();
    relayoutWith({ verticalText: on }, null, a ? { first: a.el } : undefined);
  }

  // The H and V keys: Aa's switch, set one way or the other. Where that switch is missing or
  // disabled the key changes nothing and the pill says why.
  function pressDirection(on) {
    if (cjkArticle && OBR.verticalSupported()) return setVertical(on);
    flashStatus(OBR.t('optVertical') + ' · ' + OBR.t(cjkArticle ? 'optVerticalUnsupported' : 'readerVerticalCjkOnly'));
  }

  function setMaxBookWidth(w) {
    if (w === (settings.maxBookWidth || 0)) return;
    relayoutWith({ maxBookWidth: w });
  }

  // Advertise how many gallery-worthy images the page has, on the Images segment
  // (e.g. "🖼 Images · 42"), so the value of switching is visible before the jump.
  // Hidden when there are none, or if the gallery engine isn't loaded. The count leaves out
  // the images this site hides, which live in storage, so it lands a beat after the open.
  function updateImagesBadge() {
    const ready = OBR._loadImageFilter ? OBR._loadImageFilter() : Promise.resolve();
    ready.then(showImageCount);
  }
  function showImageCount() {
    const badge = overlay && overlay.querySelector('.obr-seg-badge');
    if (!badge) return;
    let n = 0;
    try { n = (OBR._imageCount && OBR._imageCount(settings)) || 0; } catch (e) { n = 0; }
    const text = n > 0 ? ' · ' + n : '';
    if (badge.textContent === text) return;
    badge.textContent = text;
    badge.hidden = !n;
    if (!pickerActive) fitControls(); // a longer number takes its room from the title (the picker's end re-fits a hidden bar)
  }
  // The page goes on loading pictures under the reader: a feed adds some, a lazy loader swaps one
  // in, one of unknown size turns out to be an icon. Recount then, so the number stays what image
  // mode would open with. A throttle, not a debounce: a page that never stops changing would put a
  // debounce off forever.
  const RECOUNT_MS = 500;
  let imgWatch = null, recountTimer = 0;
  function recountSoon() {
    if (!recountTimer) recountTimer = setTimeout(() => { recountTimer = 0; showImageCount(); }, RECOUNT_MS);
  }
  function onPageImg(e) { if (e.target.tagName === 'IMG') recountSoon(); }
  function watchImages() {
    if (!OBR._imageCount) return;
    const holdsImg = (n) => n.nodeType === 1 && (n.tagName === 'IMG' || !!n.querySelector('img'));
    if (!imgWatch) {
      imgWatch = new MutationObserver((muts) => {
        if (muts.some((m) => (m.type === 'attributes' ? m.target.tagName === 'IMG' : [...m.addedNodes, ...m.removedNodes].some(holdsImg)))) recountSoon();
      });
    }
    // A src given to a loading="lazy" picture off screen fires no load, and one that loads as an
    // icon changes no attribute: both are watched. So is a lazy loader's own address, which counts
    // before the picture is ever asked for.
    imgWatch.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', ...LAZY_ATTRS, ...LAZY_SRCSET_ATTRS] });
    for (const type of ['load', 'error']) document.addEventListener(type, onPageImg, true);
    recountSoon(); // what the page loaded while this open was still reading storage and parsing
  }
  function unwatchImages() {
    if (imgWatch) imgWatch.disconnect();
    for (const type of ['load', 'error']) document.removeEventListener(type, onPageImg, true);
    clearTimeout(recountTimer);
    recountTimer = 0;
  }

  /* ---------------------------------------------------------------- open/close */
  // opts.trigger === 'auto': opened by the auto-open sentinel (no gesture) — the status pill
  // says so and carries the escape hatch (Stop auto-opening on this site).
  // RE-ENTRANCY GUARD. `active` is only set at the very END of openInner, after ~5 awaits
  // (settings, saved pick, position/engage/lifetime), so for that whole window `if (active)`
  // guards nothing. A second trigger in the window used to start a RIVAL open, and since each
  // open does `++openGen`, the newcomer CANCELLED the in-flight one at its next gen check. Mash
  // the shortcut because nothing has appeared yet and you cancel every attempt in turn — the
  // reader only opens once you stop pressing. That is the "shortcut sometimes doesn't work /
  // takes several tries" report; a debug-timing trace showed 4x "start" with a single completed
  // run. First trigger wins, extra triggers are ignored until it finishes. close() can still
  // cancel an in-flight open via openGen — that direction is deliberate and still works. Every
  // trigger gets the one in-flight promise (`done`), so whoever awaits it knows when the open has ended.
  let opening = null;
  // Only a pending auto-open for a different route can yield to a new trigger.
  const opensHere = () => !!opening && (!opening.autoKey || opening.autoKey === OBR._autoPageKey());
  async function open(opts) {
    // Door 0: never BUILD into a dead world. background.js dispatches even after its probe
    // detects the orphan (it only records the failure), so a trigger after the banner would
    // otherwise re-open an overlay that nothing in this world can drive — the state the
    // teardown then has to rescue. Refusing here means there is nothing to rescue.
    if (OBR._ctxDead()) return void OBR._ctxLost(hardTeardown);
    if (active) return;
    if (opensHere()) return opening.done;
    const attempt = { autoKey: opts && opts.trigger === 'auto' && OBR._autoPageKey() };
    opening = attempt;
    attempt.done = (async () => {
      try {
        if (OBR.closeGallery) OBR.closeGallery({ suppress: false });
        await openInner(opts, attempt.autoKey);
      } finally { if (opening === attempt) opening = null; }
    })();
    return attempt.done;
  }

  // A shared link's open (openShared in background.js) comes when the page has finished loading, and
  // an app-style site draws its article after that. A page with READY_WORDS to see has its article and
  // opens at once; else look every half second until it has them and they stay the same. This only
  // times the open: after 5s it opens whatever is there. READY_WORDS sits between what such sites
  // show at the load and the shortest articles (docs/engagement.md has the numbers).
  // The wait gives way to the user: a mode opened or closed by hand, or a page in use. An address a
  // site changes before the user has clicked or typed is its own doing, so the page is still the same.
  // While it lasts, a message at the bottom of the page says so, with a bar and a way to skip or stop it.
  const READY_WORDS = 75, READY_LOOK_MS = 500, READY_LOOKS = 10;
  OBR.openWhenReady = async function (opts) {
    const entry = () => globalThis.navigation?.currentEntry?.key;
    const gen = openGen;
    const say = (text) => { try { console.info('[OpenBookReader] shared link: ' + text); } catch (e) { /* */ } };
    let page = entry(), words = -1, looks = 0, waiting = true;
    for (;; looks++) {
      const used = navigator.userActivation?.hasBeenActive;
      if (!used) page = entry();
      if (active || opensHere()) { // the user's click, or auto-open, is there already
        waiting = false;
        OBR._hideAutoChip('waiting');
        return say('the wait is over, reading mode is open or opening');
      }
      const images = OBR._diagGallery ? OBR._diagGallery() : {};
      const closed = OBR._autoSuppressed?.has(OBR._autoPageKey());
      const why = closed ? 'you closed the message, or a mode, on this page'
        : gen !== openGen || images.active ? 'a mode was opened or closed meanwhile'
        : used && (page !== entry() || OBR._typingFocus()) ? 'you were already using the page' : '';
      const before = words;
      words = OBR._visibleWords();
      const ready = words >= READY_WORDS && (!looks || words === before);
      if (why && (closed || looks || !ready)) {
        waiting = false;
        OBR._hideAutoChip('waiting');
        return say('the wait is over, ' + why);
      }
      // A click on the icon that is still weighing the page's pictures is answered first.
      if ((ready || looks >= READY_LOOKS) && !images.picking) break;
      if (!looks) OBR.uiLanguageOnce().then(() => { if (waiting) OBR._showAutoChip('waiting', READY_LOOK_MS * READY_LOOKS); });
      await new Promise((r) => setTimeout(r, READY_LOOK_MS));
    }
    waiting = false; // open() takes the message down
    if (looks) say(`opened ${looks * READY_LOOK_MS / 1000}s after the page loaded, with ${words} words to see`);
    return open(opts);
  };

  async function openInner(opts, autoKey) {
    if (active) return;
    const trigger = opts && opts.trigger;
    autoOpened = trigger === 'auto';
    // While a shared link waited, auto-open may have marked the page as left closed.
    if (trigger === 'shared') OBR.sendSW({ type: 'obr-auto-skipped', off: true });
    if (OBR._hideAutoChip) OBR._hideAutoChip(); // the chip rides above every overlay; it would sit on the text
    // The page-turn diagnostics describe the article being read, and `why` carries tag/class
    // strings lifted from its DOM — leaving them set would report the PREVIOUS article (on a
    // different site) as if it were this one.
    flipDesyncs = 0; lastFlipDesync = null;
    siteFontCache = null; // a new open may be a new page (an SPA keeps the same world)
    const gen = ++openGen; // claim this open; abort below if a newer open()/close() supersedes us
    const stale = () => gen !== openGen || (autoKey && !OBR._autoOpenCurrent(autoKey));
    const t = OBR._timer ? OBR._timer('[OBR reader]') : null; // local debug timing (see settings.js)
    const loaded = await OBR.loadSettings();
    if (stale()) return;
    settings = loaded;
    await OBR.uiLanguageOnce(settings); // the overlay is drawn once per page, in this language
    if (stale()) return;
    if (t) t.mark('settings');
    build();
    applyStylesheet();
    // A whole new class list on purpose: an open starts with the chrome shown, and layout()
    // sets obr-single afresh, so nothing from the last session carries over.
    overlay.className = 'obr-overlay ' + resolveTheme();
    syncTypePop();
    updateImagesBadge();
    if (t) t.mark('build');

    // Choose the content source. An explicit text selection wins — read EXACTLY
    // what's highlighted (gated by the readSelection setting). Otherwise the whole
    // page. (A saved per-site pick slots in between these in Phase 3.) An ad-hoc
    // selection is transient, so it doesn't resume or persist the whole-page
    // reading position (the key stays empty, so no load or save).
    // currentSelection() is read SYNC first (before any await) so a later await can't
    // race the user's selection. A saved per-site pick is only consulted when there's
    // no live selection.
    const sel = settings.readSelection ? currentSelection() : null;
    const selection = sel && extractFromSelection(sel);
    let savedArticle = null;
    cuts = [];
    showCut = false;
    // A selection itself is literal, but a subsequent pick on the same open uses the site's rules.
    const [savedSel, rules] = await Promise.all([sel ? null : OBR.loadPick(siteHost()), OBR.loadRemoved(siteHost())]);
    // Validate before extracting: the URL could change back during the position read.
    if (stale()) return;
    rulesStale = false;
    cuts = rules.map((rule) => ({ rule }));
    if (savedSel) savedArticle = readPage(() => extractFromSelector(savedSel));
    extractionSuspect = false; // only the whole-page branch (below) may set it true
    if (sel) {
      lastArticle = selection;
      pickNode = null;
      contentSource = 'selection';
      beginArticle('');
    } else if (savedArticle) {
      lastArticle = savedArticle;
      pickNode = null;
      contentSource = 'pick-saved';
      // Resume the picked-content reading independently of the whole-page position.
      beginArticle(pickKey());
    } else {
      lastArticle = readPage(extractArticle);
      pickNode = null;
      contentSource = 'whole';
      beginArticle(wholeKey(lastArticle));
      extractionSuspect = wholeExtractionSuspect(lastArticle); // only auto-nag when it looks wrong
    }
    if (t) t.mark('extract'); // clone + Readability (+ loadPick storage read on the saved-pick path)
    renderContent(lastArticle);
    renderStatus();
    if (t) t.mark('render');
    // Where the page is scrolled, read now, while the page is still what the user sees. A
    // selection is exactly what they asked to read, so it always starts at its beginning.
    let seen = null;
    anchorWhy = 'skipped: ' + contentSource;
    if (contentSource !== 'selection') {
      try { seen = pageSpot(true); } catch (e) { seen = null; anchorWhy = 'threw: ' + e.message; } // never break an open
    }
    if (t) t.mark('anchor');

    // Resume where the user last left off in this article (null if never read or
    // storage unavailable). Held as a fraction; layout() re-anchors it through the
    // late-image settle window until the user navigates. Deliberately awaited
    // BEFORE the first layout/show so the reader opens directly at the resumed
    // page — not flash page 1 then jump. (It also avoids a close()-before-resume
    // race that would flush spread 0 over the real saved position.) The read is a
    // few ms on a real storage backend. The WHOLE entry loads (not just the fraction):
    // the colophon needs the accumulated reading time + finished flag, and the
    // engagement/lifetime state rides the same parallel await.
    const [entry, engage, lifetime] = await Promise.all([
      reading.key && OBR.loadPositionEntry ? OBR.loadPositionEntry(reading.key) : null,
      OBR.loadEngage ? OBR.loadEngage() : {},
      OBR.loadLifetime ? OBR.loadLifetime() : {},
    ]);
    if (stale()) return;
    // This page's own last close of the article is what close just stored, and the only record
    // incognito keeps, which writes none.
    const own = lastClose && lastClose.key === reading.key ? lastClose : null;
    const savedF = own ? own.f : entry && typeof entry.f === 'number' ? entry.f : null;
    const savedP = own ? own.p : entry && entry.p;
    pagePk = seen ? seen.key : '';
    // Unmoved since the reader last left it: the page's spot is the one recorded with the saved
    // position, which then wins as the precise one.
    const moved = !!seen && !(savedF != null && savedP && seen.near.includes(savedP));
    if (seen && !moved) anchorWhy += ' unmoved';
    // A page showing the article's opening says only "the start" on a fresh visit, so the saved
    // position is the better guess at where the user is. Once this page has closed the reader on
    // the article, the page shows where the user chose to go, and its top means the top.
    const opening = moved && seen.atOpening && savedF != null;
    if (opening) anchorWhy += own ? ' opening: closed here' : ' opening: saved';
    // An unscrolled page is the article from its beginning, which is not always the spread its first
    // paragraph is on: at a large text size the title fills the one before.
    const atTop = moved && seen.atOpening && window.scrollY === 0;
    restoreAnchor = !moved || (opening && !own) ? savedF : atTop ? 0 : { first: seen.first };
    const screenFrom = moved ? seen.screen : null;
    priorMs = entry && typeof entry.ms === 'number' ? entry.ms : 0;
    priorFin = !!(entry && entry.fin);
    engageState = engage || {};
    lifetimeStats = lifetime || {};
    if (t) t.mark('resume'); // per-article position + engagement/lifetime storage reads

    // A page can replace its children while the cached overlay is closed and unwatched.
    if (!host.isConnected) document.documentElement.appendChild(host);
    reattached = false;
    savedScrollX = window.scrollX;
    savedScrollY = window.scrollY;
    host.style.display = '';
    unlockScroll = OBR.lockPageScroll();
    active = true;
    restoreFocus = OBR.focusOverlay(overlay);
    OBR.refreshWindowFs(syncFsBtn); // the gallery, or the browser, may have changed it while this was closed
    fitControls(); // first point where the bar has real widths to measure
    lastTick = Date.now();
    colSeenThisOpen = false;
    openedByAuto = trigger === 'auto';
    if (OBR.bumpUsage) OBR.bumpUsage(); // engagement counters: opens + distinct days (local)
    showChrome(); // show controls briefly, then auto-hide
    // Which open rule fired, and where it landed: 'scroll' (the page's position), 'saved', or 'start'.
    const openAt = moved ? 'scroll' : savedF != null ? 'saved' : 'start';
    articleFrame(() => {
      layout(false);
      // Still placed by the page: a page turn before this frame has moved the reader off it.
      if (screenFrom && active && restoreAnchor && typeof restoreAnchor === 'object') {
        try { spotlight(screenFrom); } catch (e) { clearSpotlight(); } // a cue, never a broken open
      }
      if (t) { t.mark('layout'); t.flush('src=' + contentSource + ' at=' + openAt + ' spread=' + currentSpread + '/' + totalSpreads + ' [' + anchorWhy + ']'); }
    });
    watchMedia(); // re-paginate once late-loading images / fonts settle
    OBR._opensCompleted = (OBR._opensCompleted || 0) + 1; // test hook: full inits that ran to completion
    schedulePaintCheck();
    watchCtx();
    watchImages();
  }

  /* ------------------------------------------------- did the reader actually appear?
   * Every internal signal can say "opened" while the user sees nothing: the host can be
   * removed by a framework that rebuilds the document, and the overlay can be painted under a
   * site layer in the top layer (an open <dialog> or a fullscreen element beats any z-index).
   * `active` cannot see either. So verify against what is PAINTED — elementFromPoint at the
   * middle of the viewport, which returns the shadow HOST for anything inside our root.
   *
   * The verdict is kept on OBR._paintCheck and rides along in a report, so "it doesn't work on
   * this site" arrives naming the element that covered us instead of needing a reproduction. */
  let paintTimer = 0;
  let reattached = false;
  let hostWatch = null;
  let ctxTimer = 0;

  /* An extension reload leaves this overlay on screen, fully interactive, and completely dead:
   * every chrome.* call in this world now throws. Poll for that rather than waiting for the user
   * to find out by clicking — a stale reader that swallows a click is worse than one that says
   * it is stale. A property read every few seconds, only while open, and NO port to the worker:
   * an open port would keep the service worker alive for the whole reading session, which is the
   * on-demand premise this extension is built on. */
  const CTX_POLL_MS = 3000;
  function watchCtx() {
    clearInterval(ctxTimer);
    ctxTimer = setInterval(() => {
      if (!active) return void clearInterval(ctxTimer);
      if (!OBR._ctxDead()) return;
      clearInterval(ctxTimer);
      OBR._ctxLost(hardTeardown);
    }, CTX_POLL_MS);
  }

  /* Close without touching chrome.*: the normal close() flushes the reading position through
   * chrome.storage, which is precisely what is broken here. */
  function hardTeardown() {
    openGen++;
    const wasActive = active;
    active = false;
    disposePicker();
    if (pickHost) pickHost.remove();
    pickHost = pickRoot = pickBox = pickLabel = null;
    clearTimeout(saveTimer);
    clearInterval(ctxTimer); clearTimeout(paintTimer); clearTimeout(mediaTimer); clearTimeout(chromeTimer);
    unwatchImages();
    try { clearSpotlight(); } catch (e) { /* */ }
    if (hostWatch) { try { hostWatch.disconnect(); } catch (e) { /* */ } }
    try { unlockScroll?.(); } catch (e) { /* */ }
    unlockScroll = null;
    try { OBR.leaveFullscreen(); } catch (e) { /* */ }
    try { if (host) host.remove(); } catch (e) { /* */ }
    OBR._hideAutoChip();
    if (wasActive) window.scrollTo({ left: savedScrollX, top: savedScrollY, behavior: 'instant' });
    restoreFocus?.();
    restoreFocus = null;
  }
  function schedulePaintCheck() {
    clearTimeout(paintTimer);
    // One check, ~400ms after opening: late enough for layout and for a lazy cookie/chat widget
    // to have inserted itself, early enough that the user is still looking at the page.
    paintTimer = setTimeout(() => { try { paintCheck(); } catch (e) { /* never break an open */ } }, 400);
    // A timer alone cannot catch a re-render that lands LATER — and being deleted an hour into
    // a long read is the same failure as being deleted immediately. childList on
    // documentElement only (no subtree): our host is its direct child, so this fires on the one
    // mutation that can remove it and stays blind to everything the page does inside <body>.
    try {
      if (!hostWatch) {
        hostWatch = new MutationObserver(() => {
          if (active && host && !host.isConnected) paintCheck();
        });
      }
      hostWatch.observe(document.documentElement, { childList: true });
    } catch (e) { /* no observer — the timed check still runs */ }
  }

  function describeEl(el) {
    if (!el) return 'nothing';
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    let z = '';
    try { z = getComputedStyle(el).zIndex; } catch (e) { /* */ }
    return el.tagName.toLowerCase() + id + cls + (z && z !== 'auto' ? ' z=' + z : '');
  }

  function paintCheck() {
    if (!active || !host) return;
    // The host was deleted out from under us (a re-render of <html>). The shadow root and its
    // content live on in this reference, so putting the host back restores the whole reader.
    // Once per open. Retire before drawing the warning: the warning itself mutates
    // documentElement, which would otherwise wake the same observer again.
    if (!host.isConnected) {
      if (!reattached) {
        reattached = true;
        try { document.documentElement.appendChild(host); } catch (e) { /* checked below */ }
      }
      if (!host.isConnected) {
        close({ suppress: false });
        OBR.leaveFullscreen();
        return void verdict('host-removed', 'nothing');
      }
      if (!pickerActive) overlay.focus({ preventScroll: true });
      articleFrame(relayoutKeepingPlace);
    }
    if (pickerActive) return void schedulePaintCheck(); // hidden on purpose: look again once it is back
    const el = document.elementFromPoint(Math.round(innerWidth / 2), Math.round(innerHeight / 2));
    if (el === host || (el && host.contains(el))) return void verdict('ok', '');
    verdict('covered', describeEl(el));
  }

  function verdict(state, by) {
    OBR._paintCheck = { state: state, by: by };
    if (state === 'ok') return;
    // Console first, unconditionally — the same rule the worker's failure paths follow.
    try { console.warn('[OpenBookReader] the reader opened but is not what the page is showing: ' + state + (by ? ' (' + by + ')' : '')); } catch (e) { /* */ }
    if (OBR._notice) {
      OBR._notice({
        text: OBR.t(state === 'covered' ? 'noticeCovered' : 'noticeHostRemoved'),
        actions: [
          { label: OBR.t('noticeReport'), act: 'report' },
          { label: OBR.t('noticeDismiss'), act: 'dismiss' },
        ],
        source: 'paint-check',
      });
    }
  }

  // Records a USER-initiated dismissal (Esc, ✕, toolbar toggle-off) into the shared
  // suppression set so the auto-open sentinel never re-opens this page in the same page
  // session (SPA back/forward). Internal close paths — the in-overlay mode switch and
  // the gallery's defensive cross-close — pass { suppress: false }: the user is still
  // reading, not dismissing.
  function close(opts) {
    openGen++; // invalidate any in-flight open() (e.g. the gallery taking over mid-open)
    if (!active) return;
    savingEpub = null; // the next open's button does not wait for this one's book
    closePop();
    closeZoom();
    if (!(opts && opts.suppress === false)) {
      if (OBR._autoSuppress) OBR._autoSuppress();
      OBR.leaveFullscreen(); // done reading ends full screen; a mode switch keeps it
    }
    if (pickerActive) {
      disposePicker();
      // Closing measures the reader before hiding it; the picker left that host hidden.
      unlockScroll = OBR.lockPageScroll();
      host.style.display = '';
    }
    clearInterval(ctxTimer);  // nothing to watch once the overlay is gone
    unwatchImages();
    clearTimeout(paintTimer); // a close before the check lands must not nag about a closed reader
    if (hostWatch) { try { hostWatch.disconnect(); } catch (e) { /* */ } }
    endActiveFlip(); // no orphaned leaf if the user closes mid-turn
    clearTimeout(mediaTimer); mediaTimer = null; // drop any pending late-image relayout for this open
    clearTimeout(resizeTimer); // a resize just before close would lay out the hidden host and save page 1
    // The host is only hidden, and a hidden player keeps playing with nothing left to stop it.
    if (pagesEl) pagesEl.querySelectorAll('video, audio').forEach((m) => m.pause());
    clearSpotlight();
    flushReadingTime();
    heldMs = 0; // an open closed untouched keeps none of its per-article time
    // Only a turned page moves the page: untouched, the reader still shows what the page did
    // (or the saved position, which the next open defers to anyway), so it goes back as it was.
    let anchors = null;
    let why = navigated ? 'host detached' : 'no page turned'; // why the page goes back, for the debug line
    // Before the host hides, and only while it is attached: a detached host measures every block
    // at column 0, which would read as "at the end" and scroll the page to the last paragraph.
    if (navigated && host.isConnected) {
      try { anchors = readingAnchors(); why = ''; } catch (e) { anchors = null; why = 'measure threw: ' + e.message; }
    }
    host.style.display = 'none';
    OBR._hideAutoChip();
    unlockScroll();
    unlockScroll = null;
    let synced = false; // or what the page was synced to
    try { synced = syncPage(anchors); } catch (e) { synced = false; why = 'scroll threw: ' + e.message; } // after the unlock: scrolling needs it
    if (!synced) window.scrollTo({ left: savedScrollX, top: savedScrollY, behavior: 'instant' });
    else { try { const at = pageSpot(false); if (at) pagePk = at.key; } catch (e) { /* keep the open-time spot */ } }
    if (OBR._debug) {
      if (!synced && !why) {
        why = anchors.length ? 'none of ' + anchors.length + ' paragraphs and pictures is visible on the page' : 'no paragraph or picture in the reader';
        if (anchors.far) why += '; ' + anchors.far + ' pictures too far back';
      }
      try {
        console.info('[OBR reader] close  spread=' + (currentSpread + 1) + '/' + totalSpreads + '  '
          + (synced ? 'page synced to the ' + synced + ' at y=' + Math.round(window.scrollY) : 'page back to y=' + Math.round(savedScrollY) + ' (' + why + ')'));
      } catch (e) { /* console unavailable */ }
    }
    // Flush now, not after the debounce (the tab may go away) — and after the sync, so the saved
    // position carries the page's new spot.
    flushPosition();
    rememberPosition();
    active = false;
    restoreFocus?.();
    restoreFocus = null;
    const userClose = !(opts && opts.suppress === false);
    // The one moment the engagement chip may appear: after a USER-initiated close — the
    // reading is over, nothing gets interrupted. Mode switches / cross-closes never ask.
    // Nor does dismissing an AUTO-opened session the user never finished: they may be
    // closing something they didn't want — the worst possible instant to ask for a rating. An
    // article of one page is finished as it opens, so closing it untouched does not ask either.
    if (userClose && !(autoOpened && untouchedAutoOpen()) && !(openedByAuto && !finishedThisOpen) && OBR._maybeEngageAsk) OBR._maybeEngageAsk();
  }

  function toggle() { return active ? close() : open(); }

  OBR.open = open;
  OBR.close = close;
  OBR.toggle = toggle;

  // Debug-mode state snapshot (see settings.js `debugTiming`). The SW reads this on every
  // trigger, which is what makes a FAILED trigger explainable instead of silent: `active` says
  // whether a toggle will open or close, `opening` catches a wedged in-flight open, and
  // `hostShown` catches "it opened but you can't see it" (the host hidden by a stale close).
  // flipDesyncs/lastFlipDesync answer the other unreproducible report — "the page turn
  // sometimes shows the wrong page" — with a number instead of a maybe (see noteFlipDesync).
  OBR._diagReader = function () {
    return {
      active: active, opening: !!opening, gen: openGen, built: built,
      spread: currentSpread, cols: totalColumns, perSpread: pagesPerSpread, vertical: vertical,
      hostShown: !!(host && host.style.display !== 'none'),
      // Input modality and chrome visibility: the observables the touch tests assert on, and
      // the pair that explains "the toolbar won't come back" on a phone.
      touch: touchMode,
      chromeHidden: !!(overlay && overlay.classList.contains('obr-chrome-hidden')),
      flipDesyncs: flipDesyncs, lastFlipDesync: lastFlipDesync,
      anchor: anchorWhy,
    };
  };

  /* ---------------------------------------------------------------- events */
  let resizeTimer;
  // The button follows full screen however it changed: its own click, F, the gallery, or Esc.
  document.addEventListener('fullscreenchange', () => { if (active) OBR.refreshWindowFs(syncFsBtn); });

  window.addEventListener('resize', () => {
    if (!active || pickerActive) return; // don't relayout against the hidden overlay mid-pick
    clearTimeout(resizeTimer);
    closePop(); // its right offset was measured against the old bar
    refitZoom(); // a rotated phone can turn a fitted picture into a long one, or back
    // A reader video going fullscreen resizes the window. Re-paginating behind it at that size
    // can move the reader to another spread; leaving fullscreen restores the size the layout was
    // built for. Read when the debounce fires, not at the event, so the guard holds whichever of
    // the resize and the fullscreen-state change lands first.
    resizeTimer = setTimeout(() => {
      // Closed or torn down since: a hidden host lays out as one column and saves page 1.
      if (!active || pickerActive) return;
      OBR.refreshWindowFs(syncFsBtn); // the browser's own full screen comes and goes with a resize
      if (root.fullscreenElement) return;
      fitControls();
      relayoutKeepingPlace();
    }, 150);
  });

  // A copy carries computed styles in its HTML, and a bracketed quote is set at size 0, which is how
  // an editor would paste it. The copy itself follows this event, so the quotes take their own size
  // for it and give it back before the next paint, cancelled or not. On the window, on the way
  // down: after Select All the event fires on the page and never enters the reader, and a page can
  // stop it further along.
  window.addEventListener('copy', () => {
    if (!active || !vertical) return;
    overlay.classList.add('obr-copying');
    requestAnimationFrame(() => overlay.classList.remove('obr-copying'));
  }, true);

  // J and L follow the reading order, whichever way the pages run.
  const LETTER_KEYS = {
    i: () => startPicker(), x: startRemover, j: () => flip(-1), l: () => flip(1), h: () => pressDirection(false), v: () => pressDirection(true),
  };
  // Where letters are typed, or pick an option. The other inputs take none.
  const TYPING = 'textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit])';
  // A key by name, a Latin letter in lower case. A letter of another script (Russian, Korean) and
  // the Turkish ı go by their place on the keyboard, unless they are being typed: into a field, or
  // with Alt or AltGr. Nothing else does: a layout may put an arrow, Esc or é on a letter's place.
  const keyName = (e, typing) => {
    const key = String(e.key); // autofill sends a plain event: no key, no getModifierState
    if (/^[\x00-\x7f]$/.test(key)) return key.toLowerCase();
    const foreign = key === 'ı' || /^(?!\p{Script=Latin})[\p{L}\p{M}]$/u.test(key);
    const typed = e.altKey || e.getModifierState?.('AltGraph') || (typing && !e.ctrlKey && !e.metaKey);
    const place = foreign && !typed && /^Key([A-Z])$/.exec(e.code);
    return place ? place[1].toLowerCase() : key;
  };

  document.addEventListener('keydown', (e) => {
    if (!active || pickerActive) return; // picker owns the keyboard while it's up
    // Door 2 of 3. This listener is attached once at injection and NEVER removed (close() only
    // hides the host), so after an extension reload it is still here, still firing, and every
    // chrome.* it reaches — tickRead, savePosition — now throws. Retiring the overlay is what
    // stops all of them at once; guarding them one by one would never end.
    if (OBR._ctxDead()) return void OBR._ctxLost(hardTeardown);
    // A fullscreen video owns the keyboard: arrows seek it, Space plays it, Esc leaves fullscreen.
    // Turning pages hidden behind it would also pause it.
    if (root.fullscreenElement) return;
    tickRead(); // keyboard activity keeps the reading clock's gaps small
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!zoomEl.hidden) return OBR.tabWithin(e, zoomEl);
      showChrome();
      if (openPop) return OBR.tabWithin(e, overlay.querySelector('.obr-pop[data-for="' + openPop + '"]'));
      return OBR.tabWithin(e, overlay, (el) => !pagesEl.contains(el) || !offSpread(el));
    }
    if (e.key === 'Enter' && !root.activeElement) { e.preventDefault(); e.stopPropagation(); return; }
    const target = e.composedPath ? e.composedPath()[0] : e.target;
    const typing = !!target && !!target.closest && (!!target.closest(TYPING) || target.isContentEditable);
    const key = keyName(e, typing);
    // The open picture viewer takes the keyboard: Esc closes it, and every other key is left to
    // the viewer, which holds focus and so scrolls on arrows, space and PgUp/PgDn natively.
    if (zoomEl && !zoomEl.hidden) {
      // Cmd/Ctrl+P still gets the reader's clean print below, never the browser's own.
      if (key === 'p' && (e.ctrlKey || e.metaKey)) closeZoom();
      else {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); closeZoom(); }
        return;
      }
    }
    // Let modifier combos fall through to the browser for zoom (Ctrl/Cmd+±) and new tab
    // (Cmd+T). Print is the deliberate exception: Cmd/Ctrl+P stays captured so it runs the
    // reader's CLEAN print (printReader) rather than the browser printing the clipped overlay
    // spread — the exact output that feature exists to replace.
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    // A focused checkbox (Aa's "Only on <site>") takes Space as its toggle, not a page turn.
    if (e.key === ' ' && target && target.type === 'checkbox') return;
    // Aa's width track moves on its own keys (arrows, PgUp/PgDn, Home, End); none turns the page.
    // A slider on the page can take focus back. Only the reader's own track consumes arrows.
    if (target && target.classList && target.classList.contains('obr-width') && RANGE_KEYS.indexOf(e.key) >= 0) { e.stopPropagation(); return; }
    // The letters that pick, turn pages and set the direction give way to typing, on the page or
    // in the reader. They also stop here: J and L are common shortcuts of the page underneath.
    const letter = !mod && !typing && LETTER_KEYS[key];
    if (letter) { e.preventDefault(); e.stopPropagation(); letter(); return; }
    switch (key) {
      // Vertical text turns right to left, so the arrows swap; the rest keep next and previous.
      case 'ArrowRight': e.preventDefault(); e.stopPropagation(); flip(vertical ? -1 : 1); break;
      case 'ArrowLeft': e.preventDefault(); e.stopPropagation(); flip(vertical ? 1 : -1); break;
      case 'ArrowDown': case 'PageDown':
        e.preventDefault(); e.stopPropagation(); flip(1); break;
      case ' ': // with Shift it goes back, as it does when a browser scrolls a page
        e.preventDefault(); e.stopPropagation(); flip(e.shiftKey ? -1 : 1); break;
      case 'ArrowUp': case 'PageUp':
        e.preventDefault(); e.stopPropagation(); flip(-1); break;
      case 'Home': e.preventDefault(); jumpTo(0); break;
      case 'End': e.preventDefault(); jumpTo(totalSpreads - 1); break;
      case 'Escape':
        e.preventDefault(); e.stopPropagation();
        if (openPop) {
          closePop();
          overlay.focus({ preventScroll: true }); // a focused toolbar button keeps the bar visible
        } else if (!closeShareMenu()) close();
        break;
      case '+': case '=': if (mod) break; e.preventDefault(); changeFont(1); break;
      case '-': case '_': if (mod) break; e.preventDefault(); changeFont(-1); break;
      case 't': if (mod) break; e.preventDefault(); cycleTheme(); break;
      case 'f': if (mod) break; e.preventDefault(); OBR.toggleFullscreen(syncFsBtn); break;
      case 'p': e.preventDefault(); printReader(); break; // capture Cmd/Ctrl+P too — clean print, not the clipped native one
    }
  }, true);

  // A tab can go away — closed, navigated in-page, or discarded while backgrounded —
  // inside the 400ms persist debounce, which would lose the last page turn (resume
  // lands a page early). Flush synchronously on both MV3-safe signals: pagehide covers
  // unload / bfcache; visibilitychange -> hidden catches a backgrounded tab the browser
  // may discard without ever firing pagehide. (Deliberately NOT beforeunload — it is
  // unreliable and blocks bfcache under MV3.)
  window.addEventListener('pagehide', () => { flushPosition(); flushReadingTime(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { flushPosition(); flushReadingTime(); }
    else if (active) lastTick = Date.now(); // tab is back — resume the reading clock
  });

  // Live-apply settings changed elsewhere (e.g. the Options page) to an open reader.
  if (globalThis.chrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !active || !built) return;
      if (changes[OBR.REMOVED_KEY]) syncRules();
      if (pickerActive || !changes[OBR.STORAGE_KEY]) return;
      const gen = openGen;
      OBR.loadSettings().then((s) => {
        if (gen !== openGen || !canMeasure()) return;
        settings = s;
        applyTheme();
        pagesEl.style.fontFamily = fontStack(settings);
        syncTypePop();
        fitControls(); // a setting-gated action (⤓ Markdown) may have been switched on or off
        applyStylesheet();
        relayoutKeepingPlace(); // a font or column change made on the Options page
      });
    });
  }

  // Follow the OS color scheme live while the 'auto' theme is selected — flip the overlay
  // between paper and dark as the system toggles (e.g. scheduled dark mode) without
  // disturbing the auto-hidden chrome state. Attaches once at injection (like keydown /
  // onChanged) and is inert unless 'auto' is the active preference on an open reader.
  try {
    systemDark.addEventListener('change', () => {
      if (!active || !built || settings.theme !== 'auto') return;
      applyTheme();
      syncTypePop();
    });
  } catch (e) { /* MediaQueryList.addEventListener unavailable */ }
})();
