/* Open Book Reader — text-reader stylesheet (extracted from reader.js).
 * OBR._readerCSS(settings, reduceMotion, FONT_STACKS) -> the reader's full CSS string,
 * a pure function of its inputs (no shared mutable state). reader.js calls it from
 * applyStylesheet() and adopts it into the Shadow DOM. MUST load BEFORE reader.js in
 * every injection list (background.js FILES, tests/helpers.js, tests/manual-site-proxy.mjs,
 * the capture scripts, and package-extension.js REQUIRED_FILES).
 */
(function () {
  const OBR = (globalThis.OBR = globalThis.OBR || {});

  OBR._readerCSS = function (settings, reduceMotion, FONT_STACKS) {
    // 'off' (and reduced-motion) make the .obr-pages slide instant; 'slide'/'book' keep
    // the eased translateX. The 3D 'book' turn suppresses this transition per-flip anyway.
    const flip = (reduceMotion || settings.pageTurn === 'off') ? 0 : settings.transitionMs;
    return `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .obr-overlay {
      /* The CSS MAXIMUM, deliberately — one below it (the old value) loses to every cookie
         banner, chat widget and sticky ad frame that takes the maximum, and the reader then
         opens correctly and invisibly, which is indistinguishable from a dead trigger and
         cannot be fixed by reloading. At an equal z-index this still wins: the host is
         appended when the reader opens, i.e. later in the document than the page's own
         furniture. tests/silent-failure.spec.js pins it. */
      position: fixed; inset: 0; z-index: 2147483647;
      outline: none; /* initial focus is on the surface. Its controls keep their focus rings. */
      /* A host page without a width-device-width viewport meta keeps Android's double-tap-to-zoom
         alive, which puts a ~300ms delay on every page-turn tap and zooms the page on a fast
         double turn. manipulation drops double-tap only; pinch-zoom is unaffected. */
      touch-action: manipulation;
      display: flex; flex-direction: column; align-items: center;
      font-family: ${FONT_STACKS.sans}; animation: obr-fade .22s ease;
    }
    @keyframes obr-fade { from { opacity: 0 } to { opacity: 1 } }
    .obr-overlay.paper { background: #d9cdb8; --obr-ink: #3a3122; color: var(--obr-ink); --obr-bg: 217,205,184; }
    .obr-overlay.light { background: #c9ccd1; --obr-ink: #1f2328; color: var(--obr-ink); --obr-bg: 201,204,209; }
    .obr-overlay.dark  { background: #15161a; --obr-ink: #d7d3c8; color: var(--obr-ink); --obr-bg: 21,22,26; }

    /* Header & footer float over the book and auto-hide; they fade to transparent
       so the page reads through them, and slide away when the mouse is idle. */
    .obr-topbar {
      position: absolute; top: 0; left: 0; right: 0; z-index: 10;
      min-height: 52px; display: flex;
      align-items: center; justify-content: flex-start; padding: 6px 18px; gap: 12px;
      font-size: 13px;
      background: linear-gradient(to bottom, rgba(var(--obr-bg),.96) 38%, rgba(var(--obr-bg),0) 100%);
      transition: opacity .25s ease, transform .25s ease;
    }
    .obr-chrome-hidden .obr-topbar { opacity: 0; transform: translateY(-100%); pointer-events: none; }
    .obr-chrome-hidden .obr-footer { opacity: 0; transform: translateY(100%); pointer-events: none; }
    /* The title is the only shrinkable item on the row, so it ellipsizes to make room for
       the controls (which stay full size on one line — flex:none + per-button nowrap). */
    /* The mode switch (.obr-seg) leads the bar; a thin divider sets it off, the title/meta
       flow after it, and the tool buttons hug the right via margin-left:auto. */
    .obr-topdiv { flex: none; width: 1px; align-self: center; height: 22px; background: currentColor; opacity: .2; }
    .obr-doc-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .8; max-width: 45%; min-width: 0; }
    .obr-controls { display: flex; gap: 6px; flex: none; justify-content: flex-end; margin-left: auto; }
    /* The bar is ONE row at every width. fitControls (reader.js) keeps it there by measuring:
       inline actions move into the ⋯ menu, then the reading-time meta hides, then the mode
       switch drops to icons (.obr-compact). Never wrap it back: a wrapped row sits in the
       gradient's transparent tail, so the article reads through the buttons. */
    .obr-topbar [hidden] { display: none; }
    .obr-topbar.obr-compact .obr-seg-btn > span:not(.obr-seg-badge) { display: none; }
    .obr-topbar.obr-compact .obr-seg-btn { padding: 5px 9px; }
    .obr-btn {
      border: none; cursor: pointer; padding: 6px 10px; border-radius: 6px;
      font-size: 13px; background: rgba(0,0,0,.10); color: inherit; font-family: inherit;
      white-space: nowrap; flex: none;
    }
    .obr-icon-btn { display: inline-flex; align-items: center; justify-content: center; padding: 6px 9px; }
    .obr-icon-btn svg { width: 15px; height: 15px; }
    .obr-btn:hover { background: rgba(0,0,0,.22); }
    .obr-overlay.dark .obr-btn { background: rgba(255,255,255,.12); }
    .obr-overlay.dark .obr-btn:hover { background: rgba(255,255,255,.24); }
    .obr-btn[aria-expanded="true"] { background: rgba(0,0,0,.26); }
    .obr-overlay.dark .obr-btn[aria-expanded="true"] { background: rgba(255,255,255,.28); }
    /* Toolbar popovers: Aa (text size / theme / columns) and ⋯ (the other actions). They hang
       under the bar, right-aligned to their trigger (togglePop sets the right offset). Solid,
       slightly lifted from the page colour, because the bar itself fades to transparent. */
    .obr-pop {
      position: absolute; top: calc(100% - 2px); right: 18px; z-index: 11;
      display: flex; flex-direction: column; gap: 2px; min-width: 210px; padding: 6px;
      max-width: calc(100vw - 16px); /* an 8px margin a side (border-box: padding included) */
      border-radius: 12px; background-color: rgb(var(--obr-bg));
      background-image: linear-gradient(rgba(255,255,255,.38), rgba(255,255,255,.38));
      box-shadow: 0 12px 30px rgba(0,0,0,.24), 0 0 0 1px rgba(0,0,0,.07);
    }
    /* Aa: wide enough for a typical font name; a short window scrolls it. */
    .obr-pop[data-for="type"] { min-width: 250px; max-height: calc(100vh - 64px); overflow-y: auto; }
    .obr-overlay.dark .obr-pop {
      background-image: linear-gradient(rgba(255,255,255,.07), rgba(255,255,255,.07));
      box-shadow: 0 12px 30px rgba(0,0,0,.6), 0 0 0 1px rgba(255,255,255,.08);
    }
    .obr-pop-lab { font-size: 11.5px; opacity: .8; padding: 6px 8px 2px; }
    .obr-pop-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 2px 6px 4px; }
    .obr-font-size { flex: 1; text-align: center; font-variant-numeric: tabular-nums; }
    /* Max book width: the track takes the row; the readout keeps one width, Full or 1240 px. */
    .obr-width { flex: 1; min-width: 0; margin: 0; accent-color: #7c6cff; }
    .obr-width-val { min-width: 4.6em; text-align: right; font-variant-numeric: tabular-nums; }
    .obr-set { display: flex; gap: 2px; padding: 3px; margin: 0 6px 4px; border-radius: 8px; background: rgba(0,0,0,.09); }
    .obr-overlay.dark .obr-set { background: rgba(255,255,255,.08); }
    .obr-set-btn {
      flex: 1; border: none; cursor: pointer; padding: 5px 10px; border-radius: 6px;
      background: transparent; color: inherit; font: inherit; white-space: nowrap;
    }
    .obr-set-btn[aria-pressed="true"] { background: rgba(255,255,255,.8); box-shadow: 0 1px 2px rgba(0,0,0,.18); }
    .obr-overlay.dark .obr-set-btn[aria-pressed="true"] { background: rgba(255,255,255,.22); }
    /* Reading font: Your fonts as a list, one row per font drawn in its own face; past about
       eight rows the list scrolls. A font name and a site name can be any length, so neither
       the list nor the site line counts toward the popover's width (contain: inline-size):
       the other rows set it, and a long name is cut short instead of widening the popover. */
    .obr-fontbox {
      margin: 0 6px 4px; padding: 3px; border-radius: 8px; background: rgba(0,0,0,.09);
      contain: inline-size;
    }
    .obr-overlay.dark .obr-fontbox { background: rgba(255,255,255,.08); }
    .obr-fonts { display: flex; flex-direction: column; gap: 1px; max-height: 17em; overflow-y: auto; }
    .obr-font {
      display: flex; align-items: center; gap: 8px; border: none; cursor: pointer;
      padding: 6px 10px; border-radius: 6px; background: transparent; color: inherit;
      font-size: 15px; line-height: 20px; text-align: left; /* px: each face has its own metrics */
    }
    .obr-font > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .obr-font:hover { background: rgba(0,0,0,.06); }
    .obr-overlay.dark .obr-font:hover { background: rgba(255,255,255,.08); }
    .obr-font[aria-pressed="true"] { background: rgba(255,255,255,.8); box-shadow: 0 1px 2px rgba(0,0,0,.18); }
    .obr-overlay.dark .obr-font[aria-pressed="true"] { background: rgba(255,255,255,.22); }
    .obr-font[aria-pressed="true"]::after { content: "✓"; font-family: system-ui, sans-serif; }
    .obr-font-more {
      width: 100%; justify-content: space-between; margin-top: 2px; font: inherit; font-size: 12.5px;
      border-top: 1px solid rgba(0,0,0,.08); border-radius: 0 0 6px 6px;
    }
    .obr-overlay.dark .obr-font-more { border-top-color: rgba(255,255,255,.1); }
    .obr-font-more > span { flex: none; }
    .obr-font-site {
      display: flex; align-items: center; gap: 6px; padding: 2px 8px 4px; font-size: 12.5px;
      cursor: pointer; contain: inline-size;
    }
    .obr-font-site[hidden] { display: none; }
    .obr-font-site input { margin: 0; flex: none; }
    .obr-font-site span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .obr-menuitem {
      display: flex; align-items: center; border: none; cursor: pointer; padding: 8px 10px;
      border-radius: 7px; background: transparent; color: inherit; font: inherit;
      text-align: left; white-space: nowrap;
    }
    .obr-menuitem:hover, .obr-menuitem:focus-visible { background: rgba(0,0,0,.10); outline: none; }
    .obr-overlay.dark .obr-menuitem:hover, .obr-overlay.dark .obr-menuitem:focus-visible { background: rgba(255,255,255,.12); }
    .obr-pop hr { border: 0; border-top: 1px solid currentColor; opacity: .15; margin: 4px 6px; }
    /* Mode switch = an iOS-style segmented control: a recessed track holding a
       raised brand-accent "thumb" on the current side. The depth (inset track vs.
       lifted thumb) makes it read as a physical toggle — this side is selected,
       tap the other to switch — rather than two flat buttons. */
    .obr-seg { display: inline-flex; gap: 2px; padding: 3px; border-radius: 9px; flex: none;
      background: rgba(0,0,0,.12); border: 1px solid rgba(0,0,0,.08);
      box-shadow: inset 0 1px 2px rgba(0,0,0,.20); transition: opacity .25s ease; }
    .obr-overlay.dark .obr-seg { background: rgba(0,0,0,.38); border-color: rgba(255,255,255,.08);
      box-shadow: inset 0 1px 2px rgba(0,0,0,.55); }
    .obr-seg-btn {
      display: inline-flex; align-items: center; gap: 6px;
      border: none; cursor: pointer; padding: 5px 12px; border-radius: 7px;
      font-size: 13px; background: transparent; color: inherit; font-family: inherit;
      opacity: .72; white-space: nowrap;
      transition: background .15s ease, opacity .15s ease, box-shadow .15s ease;
    }
    .obr-seg-btn svg { width: 15px; height: 15px; flex: none; }
    .obr-seg-btn:not(.is-active):hover { opacity: 1; background: rgba(124,108,255,.16); }
    .obr-seg-btn.is-active { opacity: 1; cursor: default; font-weight: 600;
      background: #7c6cff; color: #fff;
      box-shadow: 0 1px 2px rgba(0,0,0,.28), 0 2px 6px rgba(124,108,255,.45); }
    .obr-seg-badge { opacity: .92; font-weight: 600; }

    .obr-book { position: relative; flex: 1 1 auto; display: flex; align-items: center; justify-content: center; width: 100%; min-height: 0; }
    .obr-paper { position: relative; border-radius: 6px; box-shadow: 0 18px 50px rgba(0,0,0,.40), 0 2px 6px rgba(0,0,0,.25); }
    .obr-overlay.paper .obr-paper { background: #f6efe0; }
    .obr-overlay.light .obr-paper { background: #fff; }
    .obr-overlay.dark  .obr-paper { background: #1f2024; }

    .obr-viewport { overflow: hidden; position: relative; }
    .obr-pages { column-fill: auto; transition: transform ${flip}ms cubic-bezier(.22,.61,.36,1); will-change: transform; }

    /* The shadow down the middle of the spread, never wider than the gap between the pages
       (layout() sets --obr-gap): a 60px shadow over a narrower gap falls across the text. */
    .obr-spine { position: absolute; top: 0; bottom: 0; width: min(60px, var(--obr-gap, 60px)); left: 50%; transform: translateX(-50%); pointer-events: none;
      background: linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,.06) 45%, rgba(0,0,0,.12) 50%, rgba(0,0,0,.06) 55%, rgba(0,0,0,0) 100%); }
    .obr-overlay.dark .obr-spine { background: linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,.30) 45%, rgba(0,0,0,.55) 50%, rgba(0,0,0,.30) 55%, rgba(0,0,0,0) 100%); }
    .obr-spine.hidden { display: none; }

    /* Realistic 3D page turn (settings.pageTurn === 'book'): a transient leaf cloned from
       .obr-pages rotates about the center spine on top of the real strip. It lives in its
       OWN layer that is a sibling of .obr-viewport (not inside it) because the viewport's
       overflow:hidden would both clip and flatten the rotation. perspective is on the layer;
       preserve-3d on the leaf. z-index 4 sits above the page backdrop but below the chrome
       (10/11); pointer-events:none lets the click-zones keep receiving rapid flips. */
    .obr-flip-layer { position: absolute; z-index: 4; pointer-events: none;
      perspective: 5200px; perspective-origin: 50% 50%; }
    .obr-flip-static { position: absolute; top: 0; overflow: hidden; }
    .obr-leaf { position: absolute; top: 0; transform-origin: left center;
      transform-style: preserve-3d; will-change: transform;
      box-shadow: 0 6px 18px rgba(0,0,0,.28); }
    .obr-leaf-face { position: absolute; inset: 0; overflow: hidden;
      backface-visibility: hidden; -webkit-backface-visibility: hidden; }
    .obr-leaf-face.back { transform: rotateY(180deg); }
    .obr-leaf-pages { position: absolute; top: 0; left: 0; }
    .obr-leaf-shade { position: absolute; inset: 0; pointer-events: none; opacity: 0; }
    .obr-leaf-face.front .obr-leaf-shade { background: linear-gradient(to right, rgba(0,0,0,.32), rgba(0,0,0,0) 60%); }
    .obr-leaf-face.back  .obr-leaf-shade { background: linear-gradient(to left,  rgba(0,0,0,.32), rgba(0,0,0,0) 60%); }

    /* Soft "curl" turn (settings.pageTurn === 'curl'): the turning half-page is sliced into
       a nested chain of vertical strips, each rotated a little more than the last, so the
       sheet BENDS like real paper instead of staying a rigid board. The whole chain also
       rotates about the spine. .obr-cseg is the 3D frame (preserve-3d, overflow visible);
       each nested seg sits at its parent's right edge (left:100%) and pivots at its own left
       edge, so the rotations accumulate into a smooth arc. .obr-cface is the flat content
       slice (overflow:hidden is fine — it has no 3D children). A single flat back face
       (.obr-curl-back, rigid-style, correct un-mirrored text) shows once past edge-on. */
    .obr-curl { position: absolute; top: 0; transform-origin: left center;
      transform-style: preserve-3d; will-change: transform; }
    .obr-curl-back { position: absolute; inset: 0; overflow: hidden; transform: rotateY(180deg);
      backface-visibility: hidden; -webkit-backface-visibility: hidden; }
    .obr-cseg { position: absolute; left: 0; top: 0; transform-origin: left center;
      transform-style: preserve-3d; }
    .obr-cseg.nested { left: 100%; }
    .obr-cface { position: absolute; inset: 0; overflow: hidden;
      backface-visibility: hidden; -webkit-backface-visibility: hidden; }
    .obr-cface .obr-leaf-shade { background: #000; }  /* opacity driven per-strip in JS */

    /* Faces and stationary halves need the paper's opaque background so the destination
       strip underneath doesn't bleed through (mirrors the .obr-paper theme colors). */
    .obr-overlay.paper .obr-leaf-face, .obr-overlay.paper .obr-flip-static,
    .obr-overlay.paper .obr-cface, .obr-overlay.paper .obr-curl-back { background: #f6efe0; }
    .obr-overlay.light .obr-leaf-face, .obr-overlay.light .obr-flip-static,
    .obr-overlay.light .obr-cface, .obr-overlay.light .obr-curl-back { background: #fff; }
    .obr-overlay.dark  .obr-leaf-face, .obr-overlay.dark  .obr-flip-static,
    .obr-overlay.dark  .obr-cface, .obr-overlay.dark  .obr-curl-back { background: #1f2024; }

    .obr-footer {
      position: absolute; bottom: 0; left: 0; right: 0; z-index: 10;
      height: 46px; display: flex; align-items: center; justify-content: center; gap: 18px;
      font-size: 12.5px;
      background: linear-gradient(to top, rgba(var(--obr-bg),.96) 38%, rgba(var(--obr-bg),0) 100%);
      transition: opacity .25s ease, transform .25s ease;
    }
    /* At least .8: lower, the hint and the reading-time meta fall under 4.5:1 over the paper
       theme's bar. At .8 every theme is 5:1 or better. */
    .obr-hint { opacity: .8; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .obr-indicator { flex: none; } /* a long hint is cut short, never the page count */
    /* A turn past either end names the edge (bumpEdge); outlined so it reads as an answer to
       the press rather than as the usual page count. */
    .obr-indicator.obr-at-edge { font-weight: 600; border: 1px solid currentColor;
      border-radius: 999px; padding: 3px 11px; }
    .obr-doc-meta { opacity: .8; font-size: .92em; margin-left: 10px; white-space: nowrap; }
    /* Centred, the hint and the page count read as one run-on string on a narrow screen.
       Split them to opposite ends; the order property puts the hint first without touching the
       DOM, so the desktop layout stays source-order and centred. This block must stay BELOW
       .obr-footer above — same specificity, so source order is what decides the override. */
    @media (max-width: 840px) {
      .obr-footer { justify-content: space-between; gap: 10px; padding: 0 14px; }
      .obr-hint { order: -1; }
    }

    /* Subtle reading-progress hairline pinned to the very bottom edge. Lives
       OUTSIDE the auto-hiding footer so it stays glanceable, but kept deliberately
       thin and low-contrast so it doesn't intrude on the page. */
    .obr-progress { position: absolute; left: 0; right: 0; bottom: 0; height: 2px;
      background: rgba(127,127,127,.12); z-index: 11; pointer-events: none; }
    .obr-progress-fill { height: 100%; width: 0;
      background: currentColor; opacity: .32; transition: width .25s ease; }

    /* Pieces a removal rule leaves out, while they are shown again (markShownCuts). */
    .obr-pages .obr-cut { border-radius: 3px; background: rgba(208,74,90,.10); color: color-mix(in srgb, var(--obr-ink) 62%, transparent); }
    .obr-pages .obr-cut img, .obr-pages img.obr-cut, .obr-pages .obr-cut video, .obr-pages video.obr-cut { opacity: .5; }
    .obr-pages .obr-cut-stop, .obr-pages .obr-cut .obr-cut-stop {
      display: inline-block; margin: 0 0 0 10px; padding: 3px 11px; border: 0; border-radius: 6px; cursor: pointer;
      background: #6a59f2; color: #fff; font: 600 13px/1.4 ${FONT_STACKS.sans}; vertical-align: 2px; white-space: nowrap; user-select: none;
    }

    /* A word longer than its line (an address, a command, a long name at a large size) breaks:
       the page clips whatever runs past its edge. */
    .obr-pages .obr-content { line-height: ${settings.lineHeight}; overflow-wrap: break-word; }
    .obr-pages h1 { font-size: 1.5em; line-height: 1.25; margin: 0 0 .6em; }
    .obr-pages h2 { font-size: 1.25em; margin: 1.2em 0 .5em; }
    .obr-pages h3 { font-size: 1.1em; margin: 1em 0 .4em; }
    .obr-pages p { margin: 0 0 1em; text-align: justify; hyphens: auto; }
    .obr-pages a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
    /* The spotlight on open: the text the page had scrolled past, dimmed by --obr-dim.
       The theme ink comes in by variable: inside a highlight, currentColor is not the text's. */
    ::highlight(obr-dim) { color: color-mix(in srgb, var(--obr-ink) var(--obr-dim), transparent); }
    .obr-pages img, .obr-pages figure, .obr-pages video, .obr-pages svg, .obr-pages iframe, .obr-pages table { max-width: 100%; height: auto; break-inside: avoid; }
    /* The plain greys are for a Chrome the manifest allows that has no color-mix(). They only take
       over while its line names no var(): one with a var() is dropped too late to fall back. */
    .obr-pages .obr-grid { border-collapse: collapse; margin-bottom: 1em; }
    .obr-pages .obr-grid > * > tr > * {
      padding: .3em .6em; border: 1px solid rgba(128, 128, 128, .5);
      border-color: color-mix(in srgb, currentColor 30%, transparent);
    }
    .obr-pages .obr-grid > * > tr > th { background: rgba(128, 128, 128, .12); background: color-mix(in srgb, currentColor 7%, transparent); }
    .obr-pages .obr-grid > * > tr > * > :last-child { margin-bottom: 0; }
    .obr-pages .obr-tight .obr-grid > * > tr > * { padding-inline: .15em; }
    .obr-pages .obr-wide { overflow: auto; overscroll-behavior-x: contain; max-height: var(--obr-colh); break-inside: avoid; }
    .obr-pages figure { margin: 1em 0; }
    /* Wrappers that hold a picture and no words (reader.js marks them): between two of them
       the paragraph margin is a gap with nothing in it, and on a short window those few pixels
       spill past a column edge and push the next picture's page down. Adjacent-sibling only —
       where a picture meets prose the margin stays. Deliberately not the has() selector: the
       pairing is decided in JS, which keeps this working on any Chrome the manifest allows.
       Bottom margin only: the marking loop marks p and div, .obr-pages p already sets
       margin-top 0 and a bare div has none, so a companion margin-top rule matches nothing.
       The one .obr-pages rule carrying a top margin is figure, and a figure is never marked. */
    .obr-pages .obr-media-run { margin-bottom: 0; }
    /* A picture in a RUN of pictures IS the page (reader.js marks it). Exactly one column tall
       and unbreakable, so it cannot share a column with anything — which means "is it alone on
       its page" never has to be detected, measured or verified. The 2px keeps a subpixel
       rounding from pushing the box to the next column and leaving an empty one behind.
       max-height repeats the height rather than saying none: it is what releases the global
       --obr-imgcap ceiling, AND it is the one bound here that holds no matter what the picture
       is nested inside. Without it, a shape the rules below do not reach has NO height bound at
       all and renders at its natural size — measured at 1271px inside a 688px page.
       scale-down, not contain: contain would stretch a picture smaller than the page up to fill
       it, which is the upscaling this feature promises never to do. The BOX still takes the
       whole page, so a small picture owns its page and is centred in it. */
    .obr-pages img.obr-plate, .obr-pages svg.obr-plate {
      height: calc(var(--obr-colh, 82vh) - 2px);
      max-height: calc(var(--obr-colh, 82vh) - 2px);
      width: auto; max-width: 100%; object-fit: scale-down; margin: 0 auto; break-inside: avoid;
    }
    /* When the picture has a caption the FIGURE is the page, and the picture takes whatever
       height the caption leaves. flex + min-height:0 is what lets a replaced element shrink
       inside a fixed-height box; without it the image keeps its own height and overflows. */
    .obr-pages .obr-plate-box {
      height: calc(var(--obr-colh, 82vh) - 2px); margin: 0; break-inside: avoid;
      display: flex; flex-direction: column; justify-content: center;
    }
    /* The picture is often NOT a direct child of its box — WordPress wraps it in an <a>, Blogger
       in a <div>, a responsive image in a <picture>. reader.js marks each element between the
       two, and each one passes the box's height straight through, so the picture is the flex
       item that actually shrinks however deep it sits. A rule that simply targeted the image
       would not do this: flex and min-height bind to the FLEX ITEM, and with a wrapper in the
       way that item is the wrapper, so both silently stop applying.
       No line-height: 0 here, unlike .obr-plate-wrap below. A flex container's block children
       generate no line boxes and whitespace-only text generates no flex item, so it does
       nothing for the stray-inline-box problem it looks like it is solving — a dead property
       whose only effect is INHERITANCE into any text the wrapper holds. A photo credit beside
       the picture then reserved no height and painted its glyphs across the picture's bottom
       edge and over the caption; link text inside an <a> painted above the top of the page. */
    .obr-pages .obr-plate-box .obr-plate-pass {
      display: flex; flex-direction: column; justify-content: center;
      flex: 1 1 auto; min-height: 0; margin: 0;
    }
    .obr-pages .obr-plate-box img.obr-plate, .obr-pages .obr-plate-box svg.obr-plate {
      flex: 1 1 auto; min-height: 0; height: auto;
    }
    .obr-pages .obr-plate-box figcaption { flex: 0 0 auto; line-height: 1.4; }
    /* A wordless wrapper holding plates contributes nothing of its own: no margin to spill
       into the next column, no line-height to put a stray inline box under a picture. Applied
       only where the wrapper really has no words — line-height: 0 collapses a caption that is
       an ordinary <p> rather than a <figcaption> to zero height, i.e. invisible text. */
    .obr-pages .obr-plate-wrap { margin: 0; line-height: 0; }
    /* width:auto RELEASES a legacy <img width="220"> attribute. Readability strips the width
       attribute only on TABLE/TH/TD/HR/PRE (DEPRECATED_SIZE_ATTRIBUTE_ELEMS) and strips the style
       attribute everywhere, but an IMG's own width/height attributes survive untouched — so a
       forum/BBS post that ships <img width="220"> pinned a 1200px-wide photo to 220px (40% of the
       column) with the rest of the line wasted, however wide the reader was. An author rule beats
       an HTML presentational hint, so this frees it; max-width:100% above still bounds it to the
       column, and width:auto resolves to the NATURAL width, so a genuinely small image is never
       upscaled. (height:auto on the rule above already did the same for the height attribute.) */
    .obr-pages img { display: block; margin: 0 auto; border-radius: 4px; width: auto; }
    /* Media height ceiling, as a FRACTION of one column (--obr-colh is set per layout()).
       This is the coarse BACKSTOP only — the precise fix is reader.js's fitTallFigures(),
       which shrinks each figure that actually bumped to the exact slack it left behind.
       DON'T RAISE IT expecting the pass to compensate — that was tried and MEASURED as wrong.
       A higher ceiling leaves tall images too big to fit ANY realistic column slack, so the
       pass declines them (its readability floor) and goes inert exactly when it is needed:
       at 0.80/0.88 a sparse fixture kept 3 big blanks / 1022px wasted with ZERO figures
       fitted, while 0.72 fitted one and dropped to 1 blank / 775px. Same story on every
       image-heavy fixture (0.72 reached 8 columns; 0.88 stayed at 10). The ceiling has to
       stay low enough that a capped image can still fit a typical slack.
       Keep it a fraction, never a fixed inset (a minus-3em inset still left a near-full-height
       image unable to fit beside any text). --obr-imgcap is a variable so the value can be
       swept and MEASURED rather than guessed — see the tall-images gotcha in docs/reader.md. */
    .obr-pages { --obr-imgcap: 0.72; }
    .obr-pages img, .obr-pages video, .obr-pages svg, .obr-pages iframe {
      max-height: calc(var(--obr-colh, 82vh) * var(--obr-imgcap, .72)); object-fit: contain;
    }
    /* A long picture cut into page-height strips (reader.js cutLongPictures). Each strip is one
       page tall at most and may not break, so each takes a page of its own; the width, height
       and background band are set per strip. */
    .obr-pages .obr-strip { display: block; margin: 0 auto; break-inside: avoid; background-repeat: no-repeat; border-radius: 0; }
    /* The picture viewer (reader.js openZoom). Dark whatever the theme. Flex plus margin:auto
       centres a short picture yet still lets a long one scroll from its very top: centring with
       align-items would push the top of anything taller than the window out of reach. The
       padding is ZOOM_PAD in reader.js. Never enlarged: the picture's own width is the most it
       gets, and only a picture that is not long is also held to the window's height. */
    .obr-pages .obr-zoomable { cursor: zoom-in; }
    .obr-zoom {
      position: fixed; inset: 0; z-index: 2147483647; display: flex; overflow: auto;
      padding: 16px; background: rgba(8,8,10,.94); outline: none; overscroll-behavior: contain;
      animation: obr-fade .16s ease;
    }
    .obr-zoom[hidden] { display: none; }
    .obr-zoom-img { display: block; flex: none; margin: auto; max-width: 100%; height: auto; border-radius: 4px; }
    .obr-zoom:not(.obr-zoom-long) .obr-zoom-img { max-height: 100%; }
    .obr-zoom-x {
      position: fixed; top: 12px; right: 16px; width: 44px; height: 44px; border: 0; padding: 0;
      border-radius: 50%; background: rgba(20,20,24,.6); color: #fff; font: 22px/44px system-ui, sans-serif;
      cursor: pointer; opacity: .8;
    }
    .obr-zoom-x:hover { opacity: 1; }
    /* Collapsed sections arrive open (sanitizeContentHTML). The rule and indent keep each level
       visible, so a nested section reads as one step further in; the label stays with its body. */
    .obr-pages details { margin: .8em 0; padding-left: .9em; border-left: 2px solid rgba(127,127,127,.35); }
    .obr-pages summary { font-weight: 600; cursor: pointer; margin-bottom: .5em; break-after: avoid; }
    .obr-pages blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid rgba(127,127,127,.4); opacity: .85; font-style: italic; }
    .obr-pages pre, .obr-pages code { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: .85em; }
    .obr-pages pre { white-space: pre-wrap; word-break: break-word; background: rgba(127,127,127,.12); padding: .7em; border-radius: 4px; break-inside: avoid; }
    /* The topbar floats over the book and shows on open, exactly while the title is on screen;
       this clearance keeps the title out from under it. Scoped to the paged view, so print is
       untouched. */
    .obr-pages .obr-doc-h1 { margin-top: 30px; }
    /* One page per view ignores the column count, so the Aa row for it would do nothing. */
    .obr-single .obr-cols { display: none; }
    .obr-byline { opacity: .8; font-size: .85em; margin: 0 0 1.4em; }

    /* Status pill: auto-open and content-source state, actions in a menu (renderStatus). It sits
       in the band under the text: layout() makes the paper the window height minus 24px, centred,
       with 14px padding, so the bottom 26px never hold a word. The pill fills 4px to 24px of it,
       which is why it stays up instead of hiding with the chrome. Its height is pinned: a taller
       line box (a CJK fallback font) would reach into the text. */
    .obr-status { position: absolute; left: 16px; bottom: 4px; z-index: 12; font-size: 13px; } /* the topbar's size, which its menu items share */
    .obr-status[hidden], .obr-status [hidden] { display: none; }
    .obr-status-pill {
      display: flex; align-items: center; gap: 6px; height: 20px; box-sizing: border-box;
      max-width: calc(100vw - 150px); padding: 0 9px; border-radius: 999px; cursor: pointer;
      font-family: inherit; font-size: 11.5px; line-height: 18px; color: inherit;
      background: rgba(var(--obr-bg),.94); border: 1px solid rgba(127,127,127,.32);
      box-shadow: 0 2px 8px rgba(0,0,0,.14);
    }
    .obr-status-pill:hover, .obr-status-pill[aria-expanded="true"] { border-color: #7c6cff; }
    .obr-status-pill:disabled { cursor: default; }
    .obr-status-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .85; }
    .obr-status-caret { flex: none; color: #7c6cff; }
    .obr-status-msg .obr-status-caret { display: none; }
    /* Opens upward from the pill: the toolbar popovers it shares .obr-pop with hang down from the
       bar, so their top and right are undone here. */
    .obr-status-menu { top: auto; right: auto; bottom: calc(100% + 6px); left: 0; }
    .obr-status-menu .obr-pop-lab { max-width: 300px; }
    /* The page count and key hint start after the pill (its width is measured into the variable by
       fitStatus), and the hint gives way first when the row is tight. */
    .obr-has-status .obr-footer { padding-left: calc(var(--obr-status-w, 0px) + 28px); }

    /* Empty state — shown instead of the article when extraction found nothing. Deliberately
       calm: this is not a failure state, it is a page that is not an article. Colour comes from
       the theme (currentColor at reduced opacity), never from an alert palette, so it reads the
       same on all three themes and never fights the paper. */
    .obr-empty { text-align: center; padding: 8% 4% 0; }
    .obr-empty-ico { font-size: 30px; opacity: .45; line-height: 1; }
    .obr-empty-head { font-size: 1.15em; margin: 14px 0 6px; }
    .obr-empty-body { font-family: ${FONT_STACKS.sans}; font-size: .82em; line-height: 1.55;
      opacity: .68; margin: 0 auto 18px; max-width: 26em; }
    .obr-empty-acts { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
    .obr-empty .obr-btn { font-family: ${FONT_STACKS.sans}; }
    .obr-empty-go { background: #7c6cff; color: #fff; }
    .obr-empty-go:hover { background: #6a59f2; }
    /* Both dark rules are needed and for the same reason: .obr-overlay.dark .obr-btn(:hover) is
       (0,4,0) and outranks a bare .obr-empty-go(:hover) at (0,2,0). Fixing only the rest state
       leaves the button losing its purple the moment the pointer touches it. */
    .obr-overlay.dark .obr-empty-go { background: #7c6cff; }
    .obr-overlay.dark .obr-empty-go:hover { background: #6a59f2; }
    .obr-empty-alt { font-family: ${FONT_STACKS.sans}; font-size: .72em; opacity: .8; margin-top: 16px; }

    /* Back-cover colophon — the reward page at the article's end. Lives IN the column
       flow (break-before starts its own column; height set per layout() so it fills
       exactly one page): it lands on the final spread's blank page when one exists, or
       forms its own back-cover spread one flip past the end — never over article text.
       Deliberately set like a page a book designer would close with: muted ink, small
       caps, text-styled links, no fills, no motion beyond the one-time fade-in. */
    .obr-colophon { break-before: column; position: relative; display: flex;
      flex-direction: column; align-items: center; justify-content: center;
      text-align: center; gap: 8px; padding: 0 9%;
      /* The page is fixed-height. Content taller than it (the open share menu on a short
         window) must neither spill into a column of its own, which the spread count never
         sees, nor push The End above the page top: clip it, and centre only while it fits. */
      overflow: clip; justify-content: safe center;
      opacity: 0; transition: opacity ${reduceMotion ? 0 : 600}ms ease; }
    .obr-colophon.obr-colo-in { opacity: 1; }
    .obr-colophon [hidden] { display: none !important; }
    .obr-colo-fin { font-size: .74em; letter-spacing: .3em; opacity: .5; }
    .obr-colo-stats { font-size: 1.02em; opacity: .82; margin-top: .5em; }
    .obr-colo-life { font-size: .78em; font-style: italic; opacity: .58; }
    .obr-colo-hide { border: none; background: transparent; cursor: pointer; color: inherit;
      font: inherit; font-size: .9em; opacity: .7; text-decoration: underline;
      text-underline-offset: 2px; padding: 0 2px; }
    .obr-colo-hide:hover { opacity: 1; }
    /* Share this article: text-styled like the hide link, one step louder than the ask. */
    .obr-colo-share-article { margin-top: .9em; border: none; background: transparent;
      cursor: pointer; color: inherit; font-family: ${FONT_STACKS.sans}; font-size: 13px;
      opacity: .72; text-decoration: underline; text-underline-offset: 3px; padding: 2px 4px; }
    .obr-colo-share-article:hover { opacity: 1; }
    /* The light back cover (a short or one-spread piece) has no lifetime line and no ask. */
    .obr-colo-light .obr-colo-life, .obr-colo-light .obr-colo-ask { display: none !important; }
    /* The end mark: where an article with no back cover ends, right after its last paragraph. */
    .obr-endmark { break-inside: avoid; display: flex; flex-direction: column; align-items: center;
      gap: 6px; margin: 2.4em 0 0; text-align: center; }
    .obr-endmark-fin { font-size: .74em; letter-spacing: .3em; opacity: .5; }
    /* Always one line, so the time read growing under the reader cannot push the mark off its page. */
    .obr-endmark-stats { font-size: min(.9em, 22px); line-height: 1.5; opacity: .82; white-space: nowrap; }
    .obr-endmark-brief { margin-top: .8em; }
    .obr-endmark-share { border: none; background: transparent; cursor: pointer; color: inherit;
      font-family: ${FONT_STACKS.sans}; font-size: 13px; opacity: .72; text-decoration: underline;
      text-underline-offset: 3px; padding: 2px 4px; }
    .obr-endmark-share:hover { opacity: 1; }
    .obr-colophon .obr-share-fallback, .obr-pop .obr-share-fallback { margin-top: .9em; width: 86%; display: flex;
      flex-direction: column; gap: 4px; font-family: ${FONT_STACKS.sans}; font-size: 12px; }
    .obr-colophon .obr-share-fallback .obr-share-field, .obr-pop .obr-share-fallback .obr-share-field { font: inherit; color: inherit;
      background: transparent; border: 1px solid currentColor; border-radius: 4px; padding: 3px 6px; }
    /* The share menu: text-styled actions over a row of monochrome brand marks, in the same
       muted ink as the rest of the page. */
    .obr-share-menu { display: flex; flex-direction: column; align-items: center; gap: 10px;
      font-family: ${FONT_STACKS.sans}; font-size: 12.5px; }
    .obr-share-row { display: flex; flex-wrap: wrap; justify-content: center; gap: 2px 12px; }
    .obr-share-row button, .obr-share-row a { border: none; background: transparent; cursor: pointer;
      color: inherit; font: inherit; opacity: .72; text-decoration: underline;
      text-underline-offset: 3px; padding: 2px 3px; }
    .obr-share-icons { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 14px; }
    .obr-share-icons a { color: inherit; opacity: .6; display: inline-flex; padding: 3px; }
    .obr-share-icons svg { width: 18px; height: 18px; fill: currentColor; }
    .obr-share-row button:hover, .obr-share-row a:hover, .obr-share-icons a:hover { opacity: 1; }
    /* The ask is the QUIETEST thing on the page — a footer line, not a banner. */
    .obr-colo-ask { position: absolute; left: 0; right: 0; bottom: 14px; padding: 0 12px;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 2px 7px;
      font-family: ${FONT_STACKS.sans}; font-size: 11.5px; opacity: .6; }
    .obr-colo-ask:hover { opacity: .9; }
    .obr-colo-ask a, .obr-colo-ask button { border: none; background: transparent;
      cursor: pointer; color: inherit; font: inherit; padding: 2px 3px;
      text-decoration: underline; text-underline-offset: 2px; }
    .obr-colo-x { opacity: .65; text-decoration: none !important; }
    .obr-colo-ok { font-weight: 600; }
    .obr-colo-ask .obr-share-fallback { width: 86%; display: flex; flex-direction: column; gap: 4px; }
    .obr-colo-ask .obr-share-field { font: inherit; color: inherit; background: transparent;
      border: 1px solid currentColor; border-radius: 4px; padding: 3px 6px; }
    .obr-colo-x:hover { opacity: 1; }

    /* Vertical text (reader.js, verticalText): a Chinese or Japanese article set top to bottom,
       its lines and pages running right to left. The strip is laid out with column-wrap: one
       column per row and each row one page wide (layout() sets column-height to the page width
       and row-gap to the gutter), so the rows advance in the block direction, which vertical-rl
       makes right to left. Plain multicol in a vertical writing mode stacks the pages top to
       bottom instead. A percentage width means nothing in a vertical flow (it is a share of an
       open-ended block size), so every cap here is in px, through --obr-colw and --obr-colh. */
    .obr-vertical .obr-pages { writing-mode: vertical-rl; text-orientation: mixed; column-count: 1; column-wrap: wrap; }
    /* The block margins run left in a vertical flow, and the physical top and bottom are a
       line's own two ends, so the spacing is restated in logical terms. A paragraph is indented
       rather than spaced, as in a printed vertical book; one that already opens with an
       ideographic space (reader.js marks it) keeps just that. */
    .obr-vertical .obr-pages p { margin: 0; text-indent: 2em; }
    .obr-vertical .obr-pages p.obr-vindent { text-indent: 0; }
    .obr-vertical .obr-pages h1 { margin: 0; margin-block-end: .6em; }
    .obr-vertical .obr-pages .obr-doc-h1 { margin-inline-start: 30px; }
    .obr-vertical .obr-pages h2 { margin: 0; margin-block: 1.2em .5em; }
    .obr-vertical .obr-pages h3 { margin: 0; margin-block: 1em .4em; }
    .obr-vertical .obr-byline { margin: 0; margin-block-end: 1.4em; }
    .obr-vertical .obr-pages figure { margin: 0; margin-block: 1em; }
    .obr-vertical .obr-pages blockquote { margin: 0; margin-block: 1em; padding: 0; padding-inline-start: 1em;
      border: 0; border-inline-start: 3px solid rgba(127,127,127,.4); }
    .obr-vertical .obr-pages details { margin: 0; margin-block: .8em; padding: 0; padding-inline-start: .9em;
      border: 0; border-inline-start: 2px solid rgba(127,127,127,.35); }
    .obr-vertical .obr-pages summary { margin: 0; margin-block-end: .5em; }
    .obr-vertical .obr-endmark { margin: 0; margin-block-start: 2.4em; }
    .obr-vertical .obr-endmark-brief { margin-block-start: .8em; }
    /* One to three digits stand upright in one character cell (reader.js wraps each run). */
    .obr-vertical .obr-tcy { text-combine-upright: all; }
    /* A paired curly quote (reader.js wraps each) is drawn as a corner bracket. The quote stays in
       the text at no size, so find-in-page still reads it, and at its own size while a copy is
       taken (reader.js, the copy listener). The bracket has no spoken text of its own, and is on
       the quote's outer side, where a line may break. A caption in a plate box is set horizontally
       and keeps its curly quotes. */
    .obr-vertical:not(.obr-copying) .obr-vquote:not(.obr-plate-box *) > span { font-size: 0; }
    .obr-vertical .obr-vquote[data-open]:not(.obr-plate-box *)::before { content: attr(data-open) / ""; }
    .obr-vertical .obr-vquote[data-close]:not(.obr-plate-box *)::after { content: attr(data-close) / ""; }
    /* Drawn things keep their own orientation: an inline SVG would otherwise turn its text,
       and a player its controls. */
    .obr-vertical .obr-pages svg, .obr-vertical .obr-pages video, .obr-vertical .obr-pages audio { writing-mode: horizontal-tb; }
    .obr-vertical .obr-pages img, .obr-vertical .obr-pages svg, .obr-vertical .obr-pages video {
      max-width: calc(var(--obr-colw, 40vw) - 2px);
    }
    /* A picture left in the flow is centred down the line it stands in. */
    .obr-vertical .obr-pages img { margin: 0; margin-inline: auto; }
    /* A picture about one character tall stays inside the line of text. */
    .obr-vertical .obr-pages img.obr-vinline { display: inline; vertical-align: middle; margin: 0;
      max-width: 1.2em; max-height: 1.2em; border-radius: 0; }
    /* A page of its own, set horizontally: a table, a strip of a long picture, and the back
       cover. Each is one page wide and as tall as its place allows: the page, or less inside a
       list or a quote, whose inline padding is at the top in a vertical flow (--obr-room,
       reader.js sizeIslands). The 2px keeps a rounding from pushing it onto the next page; it
       starts and ends a page. */
    .obr-vertical .obr-pages .obr-vtable, .obr-vertical .obr-pages .obr-strip-page {
      writing-mode: horizontal-tb; break-before: column; break-after: column; break-inside: avoid;
      width: calc(var(--obr-colw, 40vw) - 2px); height: calc(var(--obr-room, var(--obr-colh, 82vh)) - 2px);
      max-width: none; max-height: none; margin: 0; text-indent: 0;
    }
    /* A strip keeps its band's own size, centred on its page, so a click beside it turns the page. */
    .obr-vertical .obr-pages .obr-strip-page { display: flex; align-items: center; justify-content: center; }
    .obr-vertical .obr-pages .obr-strip { flex: none; }
    /* A plate (reader.js classifyPlates, which in vertical text plates a picture too big for the
       line or with a caption) flows on with the text, never split across pages: as wide as its
       picture, which fits the page and the height its place allows, never larger than its pixels.
       It is centred down the page, and a gutter of 1em sets it off from the lines on either side.
       When it does not fit the room left on its page, reader.js fitVerticalFigures narrows it
       into that room (--obr-fw) down to a floor; below the floor it starts the next page. A bare
       picture is its own box. */
    .obr-vertical .obr-pages img.obr-plate {
      break-before: auto; break-after: auto; break-inside: avoid; border-radius: 0;
      width: auto; height: auto; object-fit: contain;
      max-width: var(--obr-fw, calc(var(--obr-colw, 40vw) - 2px));
      max-height: calc(var(--obr-room, var(--obr-colh, 82vh)) - 2px);
      margin: 0; margin-inline: auto; margin-block: 1em;
    }
    /* With a caption the box spans the page from top to bottom, as wide as its picture
       (--obr-fw, set by reader.js), and the picture sits just above its caption, the pair
       centred down the page: it shrinks to the room the caption leaves but does not grow,
       unlike a horizontal plate. */
    .obr-vertical .obr-pages .obr-plate-box {
      writing-mode: horizontal-tb; break-before: auto; break-after: auto; break-inside: avoid;
      width: var(--obr-fw, calc(var(--obr-colw, 40vw) - 2px)); height: calc(var(--obr-room, var(--obr-colh, 82vh)) - 2px);
      max-width: calc(var(--obr-colw, 40vw) - 2px); max-height: none; margin: 0 1em; text-indent: 0;
    }
    .obr-vertical .obr-pages .obr-plate-box, .obr-vertical .obr-pages .obr-vtable {
      display: flex; flex-direction: column; align-items: safe center; justify-content: safe center; overflow: hidden;
    }
    .obr-vertical .obr-pages .obr-plate-box .obr-plate-pass { flex: 0 1 auto; align-items: center; max-width: 100%; }
    .obr-vertical .obr-pages .obr-plate-box img.obr-plate {
      flex: 0 1 auto; min-height: 0; margin: 0;
      width: auto; height: auto; max-width: 100%; max-height: 100%;
    }
    .obr-vertical .obr-pages .obr-plate-box figcaption, .obr-vertical .obr-pages .obr-plate-box p {
      flex: none; max-width: 100%; margin: .6em 0 0; line-height: 1.4; text-indent: 0; text-align: center;
    }
    .obr-vertical .obr-pages .obr-plate-box figcaption { font-size: .82em; opacity: .8; }
    /* A table larger than its page scrolls inside it. */
    .obr-vertical .obr-pages .obr-vtable { overflow: auto; }
    .obr-vertical .obr-pages .obr-vtable table { flex: none; margin: 0; }
    /* Code keeps its lines: a horizontal block in the flow, capped to a page, scrolling past it. */
    .obr-vertical .obr-pages pre { writing-mode: horizontal-tb; width: max-content; margin: 0 .6em;
      max-width: calc(var(--obr-colw, 40vw) - 2px); max-height: calc(var(--obr-room, var(--obr-colh, 82vh)) - 2px); overflow: auto; }
    /* An element the site draws itself (reader.js marks it): horizontal, at most about a phone's
       width of its text and never wider than the page. Its own cap is usually a percentage, which is
       no cap here. An icon keeps its size and its place in the line; a card scrolls past a page's height. */
    .obr-vertical .obr-pages .obr-vembed { writing-mode: horizontal-tb; text-indent: 0; break-inside: avoid;
      max-width: min(24em, calc(var(--obr-colw, 40vw) - 1.2em - 2px)); }
    .obr-vertical .obr-pages .obr-vcard { margin: 0 .6em; overflow: auto;
      max-height: calc(var(--obr-room, var(--obr-colh, 82vh)) - 2px); }
    .obr-vertical .obr-colophon { writing-mode: horizontal-tb; width: calc(var(--obr-colw, 40vw) - 2px); }
    /* The next page is to the left, so progress grows from the right. */
    .obr-vertical .obr-progress-fill { margin-left: auto; }
    /* Aa's vertical-text row. */
    .obr-vert-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px 4px; font-size: 12.5px; cursor: pointer; }
    .obr-vert-row input { margin: 0; flex: none; }
    .obr-vert-row[hidden], .obr-vert-note[hidden] { display: none; }
    .obr-vert-row.obr-vert-off { cursor: default; opacity: .6; }
    .obr-vert-note { font-size: 11.5px; opacity: .8; padding: 0 8px 4px 28px; }
    `;
  };
})();
