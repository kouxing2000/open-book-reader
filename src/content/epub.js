/* Open Book Reader — the article as an EPUB, pictures inside.
 * Turns extracted article HTML into an e-book and pictures into files an e-reader can draw.
 * No chrome.*, no network and no reader state: reader.js (saveEpub) asks for access, fetches,
 * calls these and saves the file. Why each choice: docs/reader.md, "Save as EPUB".
 * Exposes OBR._epubPictures, OBR._epubImage and OBR._buildEpub.
 */
(function () {
  const OBR = (globalThis.OBR = globalThis.OBR || {});
  if (OBR._buildEpub) return;

  /* ---------------------------------------------------------------- pictures */
  // The biggest e-reader screen this is made for; under every size limit found in e-reader
  // firmware (docs/reader.md lists them).
  const MAX_W = 1440, MAX_H = 1920;
  const JPEG_QUALITY = 0.85;
  // A picture this many times taller than wide, and taller than MAX_H, was made to scroll. An
  // e-reader fits a picture to its page and cannot zoom, so it is cut into page-shaped pieces,
  // each repeating CUT_OVERLAP px so a line of text at a cut is whole on one side of it.
  const LONG_ASPECT = 3, CUT_OVERLAP = 24;
  const VECTOR_SCALE = 2; // an SVG is drawn at twice its size, and shown at its own
  const COLUMN_W = MAX_W / VECTOR_SCALE; // so one drawn at this width fills the biggest page

  /** The pictures under `root`, in order: { el, url }, or for an inline <svg> { el, outside, draw }:
   *  the addresses to fetch for it, and draw(got), which gives what _epubImage gives once `got`
   *  maps each of them to its bytes. draw() gives null for one that comes out blank; one that holds
   *  no picture it takes out of `root`, and that is no missing picture. */
  OBR._epubPictures = function (root) {
    const out = [], made = new Map();
    root.querySelectorAll('img, svg, video[poster]:not([poster=""])').forEach((el) => {
      if (el.parentElement && el.parentElement.closest('svg')) return; // part of another drawing
      try {
        out.push(el.localName === 'svg' ? drawing(el, made)
          : { el, url: absolute(el.localName === 'video' ? el.getAttribute('poster') : imgSrc(el)) });
      } catch (e) { out.push({ el, url: '' }); } // whatever is wrong with one, it is one missing picture
    });
    return out;
  };
  const imgSrc = (img) => OBR.srcsetImageUrl(img) || img.getAttribute('src');
  // The characters that would end the quotes it is written into (the drawings below) go out encoded.
  const absolute = (raw) => {
    try { return raw ? new URL(raw, document.baseURI).href.replace(/["\\\n]/g, encodeURIComponent) : ''; } catch (e) { return ''; }
  };

  /* A browser loads nothing for an SVG drawn as a picture, so what an inline one names elsewhere
   * would come out blank with no error. An <svg> with nothing in it but one outside photo, as some
   * article editors write every photo, is that photo. Anything else is drawn with its pictures
   * written into it. */
  const DRAWS = 'path, rect, circle, ellipse, line, polygon, polyline, text, image, use, foreignObject';
  const DRAWS_NOT = 'defs, symbol, clipPath, mask, pattern, marker'; // only shown where something else points at them
  const XML_NAME = /^[A-Za-z_][\w.-]*$/;
  function drawing(el, made) {
    const svg = el.cloneNode(true);
    // A film, or a shape from another file, cannot be drawn.
    if (svg.querySelector('video, use[*|href]:not([*|href^="#"])')) return { el, url: '' };
    // What it takes from the page around it: an icon or a formula's letters kept in another <svg>,
    // a colour in a CSS variable.
    const defs = svg.appendChild(el.ownerDocument.createElementNS(svg.namespaceURI, 'defs'));
    for (const use of svg.getElementsByTagName('use')) { // a live list: what is copied in may use more
      const id = (use.getAttribute('href') || use.getAttribute('xlink:href') || '').slice(1);
      const far = id && !svg.querySelector('#' + CSS.escape(id)) && document.getElementById(id);
      if (far) defs.append(far.cloneNode(true));
    }
    const page = getComputedStyle(document.documentElement);
    for (const [, name] of svg.outerHTML.matchAll(/var\(\s*(--[^\s,)]+)/g)) {
      if (!svg.style.getPropertyValue(name)) svg.style.setProperty(name, page.getPropertyValue(name));
    }
    const named = new Set();
    eachPicture(svg, (url) => { named.add(url); return url; });
    const outside = Array.from(named).filter((url) => !/^data:/i.test(url));
    // The see-through shape that takes a tap, and the blank line of text, are no part of the picture.
    const drawn = Array.from(svg.querySelectorAll(DRAWS)).filter((n) => !n.closest(DRAWS_NOT)
      && n.getAttribute('opacity') !== '0' && (n.localName !== 'text' || n.textContent.trim()));
    if (named.size === 1 && outside.length && drawn.length < 2 && drawn.every((n) => n.localName === 'image')) return { el, url: outside[0] };

    // The page's HTML may hold names XML does not allow (@click, x-bind:class, <o:p>).
    for (const n of [svg, ...svg.querySelectorAll('*')]) {
      for (const a of Array.from(n.attributes)) if (!a.namespaceURI && !XML_NAME.test(a.name)) n.removeAttribute(a.name);
      if (!XML_NAME.test(n.localName)) n.replaceWith(...n.childNodes);
    }
    // Its place on the page would push it out of its own picture.
    for (const name of ['margin', 'padding', 'position']) svg.style.removeProperty(name);
    if (/translate/i.test(svg.style.transform)) svg.style.removeProperty('transform');

    // Nor does XML allow every character, or a -- in a comment.
    const xml = () => new XMLSerializer().serializeToString(svg).replace(/<!--[^]*?-->/g, '').replace(NOT_XML, '');
    const key = xml(); // the same drawing twice is one file in the book
    return { el, outside, draw: async (got) => {
      if (!made.has(key)) {
        const data = new Map();
        for (const url of outside) {
          const pic = await decode(got.get(url)); // throws when it is no picture
          data.set(url, await dataUrl(got.get(url), pic.close ? 'image/png' : 'image/svg+xml'));
        }
        eachPicture(svg, (url) => data.get(url) || url);
        const parts = await OBR._epubImage(new TextEncoder().encode(xml()));
        made.set(key, parts.blank ? null : parts);
      }
      if (!made.get(key) && !named.size) el.remove();
      return made.get(key);
    } };
  }

  // Calls give(address) for every picture `svg` names, one written into it as data: included, and
  // writes in what it returns.
  function eachPicture(svg, give) {
    const at = (raw) => (!raw || /^\s*#/.test(raw) ? raw || '' : give(absolute(raw)));
    for (const n of [svg, ...svg.querySelectorAll('*')]) {
      if (n.localName === 'img') {
        n.setAttribute('src', at(imgSrc(n)));
        n.removeAttribute('srcset');
      } else if (/^(image|feImage)$/.test(n.localName)) {
        for (const name of ['href', 'xlink:href']) if (n.hasAttribute(name)) n.setAttribute(name, at(n.getAttribute(name)));
      }
      // Read as the browser wrote it out again: image-set('a.png' 1x) comes as url("a.png") too.
      if (n.style && /url\(/i.test(n.style.cssText)) {
        n.style.removeProperty('cursor');
        n.setAttribute('style', n.style.cssText.replace(/url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)]*?))\s*\)/gi,
          (m, a, b, c) => 'url("' + at((a || b || c || '').replace(/\\(.)/g, '$1')) + '")'));
      }
    }
    svg.querySelectorAll('source').forEach((n) => n.remove()); // it would be picked over the <img> beside it
  }

  const dataUrl = (bytes, type) => new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = no;
    r.readAsDataURL(new Blob([bytes], { type }));
  });

  function sheet(width, height, paper) {
    const cx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { alpha: false });
    cx.fillStyle = paper;
    cx.fillRect(0, 0, width, height);
    return cx;
  }

  // The paper a see-through picture goes on: white, or grey for one of white and near-white shapes
  // only, made for a dark page, which white paper would swallow. Undefined when neither shows a thing.
  function paperFor(pic) {
    const on = (paper) => { // 480 px: fine enough that a hairline does not fade into the paper
      const cx = sheet(480, 480, paper);
      cx.drawImage(pic, 0, 0, 480, 480);
      return cx.getImageData(0, 0, 480, 480).data;
    };
    const white = on('#fff');
    if (white.some((v) => v < 230)) return '#fff';
    const grey = on('#666');
    if (grey.some((v, i) => Math.abs(v - grey[i % 4]) > 4)) return '#666';
    return white.some((v) => v < 251) ? '#fff' : undefined;
  }

  /** One picture file as the files a book holds: [{ bytes, ext, type, width? }], more than one
   *  for a cut picture, and `blank` on the list when there is nothing to see in it. Always drawn
   *  again, never passed through: that turns WebP, AVIF, GIF and SVG into JPEG or PNG, a progressive
   *  or CMYK JPEG into a plain one, applies the size cap, and leaves the camera's own data (place,
   *  time) behind. Throws when the bytes are no picture. */
  OBR._epubImage = async function (bytes) {
    const pic = await decode(bytes), vector = !pic.close, w = pic.width || 300, h = pic.height || 150;
    const long = h >= w * LONG_ASPECT && h > MAX_H;
    const scale = Math.min(vector ? VECTOR_SCALE : 1, MAX_W / w, long ? Infinity : MAX_H / h);
    const outW = Math.max(1, Math.round(w * scale)), outH = Math.max(1, Math.round(h * scale));
    const pieceH = long ? Math.max(MAX_H / 2, Math.round(outW * MAX_H / MAX_W)) : outH;
    const jpegIn = bytes[0] === 0xff && bytes[1] === 0xd8, paper = paperFor(pic);
    const parts = [];
    parts.blank = !paper;
    for (let top = 0; top === 0 || top < outH - CUT_OVERLAP; top += pieceH - CUT_OVERLAP) {
      const cx = sheet(outW, Math.min(pieceH, outH - top), paper || '#fff');
      cx.drawImage(pic, 0, -top, outW, outH);
      const part = await encode(cx.canvas, jpegIn);
      if (vector) part.width = Math.round(outW / VECTOR_SCALE);
      parts.push(part);
      if (!long) break;
    }
    if (pic.close) pic.close();
    return parts;
  };

  // An SVG file, which createImageBitmap refuses, is drawn through an <img>. As a data: URL, since
  // Chrome treats a canvas as unreadable after some SVGs loaded from a blob: URL.
  const decode = (bytes) => createImageBitmap(new Blob([bytes])).catch(async () => {
    const svg = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'image/svg+xml').documentElement;
    size(svg);
    const im = new Image();
    im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await new Promise((ok, no) => { im.onload = ok; im.onerror = no; });
    return im;
  });

  // One rule for an inline drawing and a file. Drawn as a picture it has no column to fill, and only
  // its width and height attributes count: without them a browser makes it 300x150. A length goes
  // over as it is, and a share of the column or the window becomes that share of a page. With only
  // a viewBox it fills the page, unless that box is small on both sides: an icon, an ornament.
  const LENGTH = /^(?=.*[1-9])[\d.]+(px|pt|pc|cm|mm|in|q|r?em|ex|ch)?$/i, ICON = 64;
  function size(svg) {
    const [width, height] = ['width', 'height'].map((side) => svg.style[side] || svg.getAttribute(side) || '');
    const [, , w, h] = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const share = /^([\d.]+)(%|vw)$/i.exec(width);
    const set = (side, v) => (v ? svg.setAttribute(side, v) : svg.removeAttribute(side)); // the viewBox's shape gives the other side
    set('height', LENGTH.test(height) && height);
    set('width', LENGTH.test(width) ? width : share && share[1] > 0 ? COLUMN_W * Math.min(100, share[1]) / 100
      : w && !LENGTH.test(height) && (w <= ICON && h <= ICON ? w : COLUMN_W));
  }

  // JPEG, or PNG when that is smaller: a drawing or a screenshot stays sharp and small as PNG, a
  // photo is several times bigger. A JPEG stays a JPEG.
  async function encode(canvas, jpegIn) {
    const as = (type) => new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('not encoded'))), type, JPEG_QUALITY));
    const jpg = await as('image/jpeg');
    const png = jpegIn ? null : await as('image/png');
    const best = png && png.size < jpg.size ? png : jpg;
    return { bytes: new Uint8Array(await best.arrayBuffer()), type: best.type, ext: best === png ? 'png' : 'jpg' };
  }

  /* ---------------------------------------------------------------- the text */
  // What XML cannot hold at all, not even escaped (a lone surrogate is caught by the u flag).
  const NOT_XML = /[^\t\n\r -\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
  const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  const esc = (s) => String(s == null ? '' : s).replace(NOT_XML, '').replace(/[&<>"]/g, (c) => ENTITY[c]);
  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // An http(s) or mailto address made absolute, '' for anything else. A browser's URL keeps some
  // characters as typed (a brace, a bracket outside an IPv6 host, a stray %) that a book may not hold.
  function webUrl(raw, base) {
    let u;
    try { u = new URL(raw, base); } catch (e) { return ''; }
    if (!/^(https?|mailto):$/.test(u.protocol)) return '';
    return u.href.replace(/^\w+:\/\/\[[\da-f:.]+\]|[|\\^`{}<>"[\]\s]|%(?![\da-f]{2})/gi, (m) => (m.length > 1 ? m : encodeURIComponent(m)));
  }

  const BLOCK_TAGS = ['address', 'article', 'aside', 'blockquote', 'center', 'dd', 'details', 'dir', 'div', 'dl', 'dt',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr',
    'legend', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul'];
  const BLOCKS = new Set(BLOCK_TAGS), BLOCK_SEL = BLOCK_TAGS.join(',');
  const NO_TEXT = new Set(['script', 'style', 'template', 'noscript', 'head', 'title', 'canvas', 'select', 'textarea',
    'datalist', 'iframe', 'track', 'source', 'param', 'rp']);
  // One thing each, whatever blocks they hold: a drawing's <foreignObject>, a player's fallback text.
  const WHOLE = new Set(['svg', 'math', 'video', 'audio']);
  // Marks kept inside a line. Tags XHTML no longer has go out as their present-day twin.
  const MARKS = { __proto__: null, b: 'b', strong: 'strong', i: 'i', em: 'em', u: 'u', ins: 'ins', s: 's', strike: 's', del: 'del',
    code: 'code', kbd: 'kbd', samp: 'samp', tt: 'code', sub: 'sub', sup: 'sup', small: 'small', mark: 'mark', q: 'q',
    cite: 'cite', var: 'var' };

  /** The article body as XHTML, plus its headings for the table of contents.
   *
   *  Written out tag by tag rather than serialized, because a browser's DOM holds shapes an e-book
   *  may not: a paragraph inside <b> or a link, a list straight inside a list, <font>, one id
   *  twice. There are two kinds of content. INLINE is text and the marks in it. FLOW is a list of
   *  blocks: each run of inline content becomes a <p>, and a wrapper such as <div> or <section>
   *  dissolves. A mark or link around blocks goes around each run inside them instead. */
  function writeBody(body, { url, pictures, missing }) {
    const headings = [];
    const names = new Map(); // a picture's parts -> the files they are saved as
    let count = 0;
    for (const parts of new Set(pictures.values())) {
      if (parts) names.set(parts, parts.map((p) => 'images/' + String(++count).padStart(3, '0') + '.' + p.ext));
    }

    // Ids are kept only where a link in the article points, and renamed: a page may use one id
    // twice, or one that XML does not allow. The first element with an id is the one a link finds.
    const page = url.split('#')[0];
    const fragOf = (raw) => {
      try {
        const u = new URL(raw, url);
        return u.hash.length > 1 && u.href.split('#')[0] === page ? decodeURIComponent(u.hash.slice(1)) : '';
      } catch (e) { return ''; }
    };
    const linked = new Set(Array.from(body.querySelectorAll('a[href]'), (a) => fragOf(a.getAttribute('href'))).filter(Boolean));
    const idOf = new Map(), byFrag = new Map();
    if (linked.size) body.querySelectorAll('[id], a[name]').forEach((el) => {
      for (const frag of [el.id, el.localName === 'a' && el.getAttribute('name')]) {
        if (!frag || !linked.has(frag) || byFrag.has(frag)) continue;
        if (!idOf.has(el)) idOf.set(el, 'ref' + (idOf.size + 1));
        byFrag.set(frag, idOf.get(el));
      }
    });
    const placed = new Set();
    const anchor = (el) => {
      const id = idOf.get(el);
      if (!id || placed.has(id)) return '';
      placed.add(id);
      return '<span id="' + id + '"></span>';
    };

    // A link into the exported text stays inside the book; any other goes to the web page.
    const hrefOf = (raw) => {
      const id = byFrag.get(fragOf(raw));
      if (id) return '#' + id;
      return webUrl(raw, url);
    };
    const link = (href, s) => '<a href="' + esc(href) + '">' + s + '</a>';

    // c: { link: inside a link already, pre: line breaks count, wrap: marks to put around each run,
    //      bare: the first run needs no <p> (a list item, a table cell), cls: the runs' class }
    const inline = (nodes, c) => Array.from(nodes, (n) => (n.nodeType === 3 ? esc(n.nodeValue)
      : n.nodeType === 1 ? inlineEl(n, c) : '')).join('');

    function inlineEl(el, c) {
      const tag = el.localName;
      if (NO_TEXT.has(tag) || el.hidden === true) return '';
      const at = anchor(el);
      if (tag === 'br') return at + (c.pre ? '\n' : '<br/>');
      if (tag === 'img' || tag === 'svg') return at + picture(el);
      if (tag === 'video' || tag === 'audio') return at + media(el, c);
      if (tag === 'math') return at + esc(squash(el.getAttribute('alttext')
        || (el.querySelector('annotation[encoding="application/x-tex"]') || el).textContent));
      if (tag === 'input') return el.type === 'checkbox' ? (el.hasAttribute('checked') ? '☑' : '☐') : '';
      if (tag === 'ruby') return at + ruby(el, c);
      if (tag === 'a') {
        const href = c.link ? '' : hrefOf(el.getAttribute('href') || '');
        const s = inline(el.childNodes, href ? Object.assign({}, c, { link: true }) : c);
        return at + (href && s.trim() ? link(href, s) : s);
      }
      const s = inline(el.childNodes, c);
      if (BLOCKS.has(tag)) return at + (c.pre ? s.replace(/\n?$/, '\n') : ' ' + s + ' '); // a block where only a line fits
      return at + (MARKS[tag] && s.trim() ? '<' + MARKS[tag] + '>' + s + '</' + MARKS[tag] + '>' : s);
    }

    function picture(el) {
      const parts = pictures.get(el);
      const alt = esc(squash(el.getAttribute('alt') || el.getAttribute('aria-label')));
      // Never a silent gap: the picture's own words stand where it would have been.
      if (!parts) return '<span class="missing">[' + (alt || esc(missing)) + ']</span>';
      const src = names.get(parts), own = el.localName === 'img' && parseFloat(el.getAttribute('width'));
      const small = el.localName === 'img' && /^\d+px$/.test(el.style.width) && parseInt(el.style.width, 10); // a face, an emoji
      return parts.map((p, i) => '<img src="' + src[i] + '" alt="' + alt + '"'
        + (small && small <= 64 ? ' width="' + small + '"' : p.width ? ' width="' + Math.min(p.width, own || p.width) + '"' : '') + '/>').join('<br/>');
    }

    // A book cannot play these: the still picture, and a link to the file (or to the page).
    function media(el, c) {
      const from = el.querySelector('source[src]');
      const href = hrefOf(el.getAttribute('src') || (from && from.getAttribute('src')) || '') || hrefOf(url);
      const name = '▶ ' + esc(squash(el.getAttribute('title') || el.getAttribute('aria-label')) || href.split(/[?#]/)[0].split('/').pop() || href);
      return (el.localName === 'video' && el.getAttribute('poster') ? picture(el) + '<br/>' : '') + (href && !c.link ? link(href, name) : name);
    }

    // The reading in brackets for a reader that does not know <ruby>, above the text for one that does.
    function ruby(el, c) {
      let base = '', out = '';
      for (const n of el.childNodes) {
        if (n.localName !== 'rt') { base += inline([n], c); continue; }
        const rt = inline(n.childNodes, c).trim();
        if (!rt) continue;
        if (!base.trim()) { // two readings of one base, or a reading of nothing
          if (out) out = out.replace(/<\/rt><rp>\)<\/rp>$/, (end) => ' ' + rt + end); else base += rt;
          continue;
        }
        out += base + '<rp>(</rp><rt>' + rt + '</rt><rp>)</rp>';
        base = '';
      }
      return (out ? '<ruby>' + out + '</ruby>' : '') + base;
    }

    const EDGES = /^(?:\s|<br\/>)+|(?:\s|<br\/>)+$/g;
    const ANCHORS = /<span id="ref\d+"><\/span>/g;
    function flow(nodes, c, lead) {
      let out = '', run = lead || '';
      const flush = () => {
        const s = run.replace(EDGES, '');
        if (!s.replace(ANCHORS, '').trim()) { run = s; return; } // nothing to read: a link's target waits for the next line
        run = '';
        out += c.bare && !out ? s : '<p' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + s + '</p>';
      };
      const settle = () => { if (run) out += '<div>' + run + '</div>'; run = ''; };
      const put = (html) => { flush(); if (html) { settle(); out += html; } };
      const mark = (s) => (c.wrap && s.replace(ANCHORS, '').trim() ? c.wrap(s) : s);
      for (const n of nodes) {
        if (n.nodeType === 3) { run += mark(esc(n.nodeValue)); continue; }
        if (n.nodeType !== 1 || NO_TEXT.has(n.localName) || n.hidden === true) continue;
        const tag = n.localName;
        if (!BLOCKS.has(tag)) {
          if (WHOLE.has(tag) || !n.querySelector(BLOCK_SEL)) { run += mark(inlineEl(n, c)); continue; }
          put(flow(n.childNodes, around(n, c), anchor(n)));
          continue;
        }
        flush();
        if (/^h[1-6]$/.test(tag) && squash(n.textContent)) {
          const id = 'h' + (headings.length + 1);
          headings.push({ id, level: Number(tag[1]), text: esc(squash(n.textContent)) });
          out += '<' + tag + ' id="' + id + '">' + run + anchor(n) + mark(inline(n.childNodes, c).replace(EDGES, '')) + '</' + tag + '>';
          run = '';
        } else if (tag === 'blockquote') {
          const s = flow(n.childNodes, plain(c), anchor(n));
          put(s && '<blockquote>' + s + '</blockquote>');
        } else if (tag === 'ul' || tag === 'ol' || tag === 'menu' || tag === 'dir') put(list(n, c));
        else if (tag === 'table') put(table(n, c));
        else if (tag === 'pre') {
          const s = inline(n.childNodes, Object.assign({}, c, { pre: true })).replace(/^\n|\s+$/g, '');
          run += anchor(n);
          put(s.trim() && '<pre>' + mark(s) + '</pre>');
        } else if (tag === 'hr') put('<hr/>');
        else if (tag === 'figure') {
          const s = flow(n.childNodes, plain(c), anchor(n));
          put(s && '<div class="figure">' + s + '</div>');
        } else {
          // A paragraph, or a wrapper that dissolves into what it holds.
          const own = tag === 'dt' || tag === 'summary' ? around(n, c)
            : Object.assign(plain(c), { cls: tag === 'figcaption' ? 'caption' : tag === 'dd' ? 'indent' : c.cls });
          const s = flow(n.childNodes, own, run + anchor(n));
          run = '';
          out += s;
        }
      }
      flush();
      settle();
      return out;
    }
    const plain = (c) => Object.assign({}, c, { bare: false });
    // The context inside a mark or a link that holds blocks: it goes around each run in there.
    function around(el, c) {
      const tag = el.localName;
      const href = tag === 'a' && !c.link ? hrefOf(el.getAttribute('href') || '') : '';
      const m = tag === 'dt' || tag === 'summary' ? 'strong' : MARKS[tag];
      const own = href ? (s) => link(href, s) : m ? (s) => '<' + m + '>' + s + '</' + m + '>' : null;
      const outer = c.wrap;
      return Object.assign(plain(c), { link: c.link || !!href,
        wrap: own && outer ? (s) => outer(own(s)) : own || outer });
    }

    function list(el, c) {
      const tag = el.localName === 'ol' ? 'ol' : 'ul';
      // How a numbered list counts, since the text may name its numbers ("see clause (b)").
      const number = (n, name) => {
        const v = tag === 'ol' ? parseInt(n.getAttribute(name), 10) : NaN;
        return Math.abs(v) < 1e9 ? ' ' + name + '="' + v + '"' : '';
      };
      const items = []; // [attributes, content]
      for (const n of el.childNodes) {
        if (n.localName === 'li') items.push([number(n, 'value'), flow(n.childNodes, Object.assign({}, c, { bare: true, cls: '' }), anchor(n))]);
        // A list straight inside a list belongs to the item above it.
        else if (items.length) items[items.length - 1][1] += flow([n], plain(c));
        else {
          const s = flow([n], Object.assign({}, c, { bare: true }));
          if (s.trim()) items.push(['', s]);
        }
      }
      if (!items.some(([, s]) => s.trim())) return '';
      // An empty item still takes its number.
      const lis = items.filter(([, s]) => tag === 'ol' || s.trim()).map(([at, s]) => '<li' + at + '>' + s + '</li>').join('');
      const kind = tag === 'ol' && /^[aAiI]$/.test(el.getAttribute('type')) ? ' type="' + el.getAttribute('type') + '"' : '';
      const down = tag === 'ol' && el.hasAttribute('reversed') ? ' reversed="reversed"' : '';
      return anchorBox(el) + '<' + tag + kind + number(el, 'start') + down + '>' + lis + '</' + tag + '>';
    }
    const anchorBox = (el) => { const a = anchor(el); return a && '<div>' + a + '</div>'; };

    function table(el, c) {
      const cell = (td) => {
        const tag = td.localName === 'th' ? 'th' : 'td';
        return '<' + tag + (td.colSpan > 1 ? ' colspan="' + td.colSpan + '"' : '') + (td.rowSpan > 1 ? ' rowspan="' + td.rowSpan + '"' : '')
          + '>' + flow(td.childNodes, Object.assign({}, c, { bare: true, cls: '' }), anchor(td)) + '</' + tag + '>';
      };
      const group = (tag, part) => {
        const rows = part ? Array.from(part.rows).filter((r) => r.cells.length)
          .map((r) => '<tr>' + Array.from(r.cells, cell).join('') + '</tr>').join('') : '';
        return rows && '<' + tag + '>' + rows + '</' + tag + '>';
      };
      const rows = group('thead', el.tHead) + Array.from(el.tBodies, (b) => group('tbody', b)).join('') + group('tfoot', el.tFoot);
      const cap = Array.from(el.children, (n) => (n.localName === 'caption' ? inline([n], c) : '')).join(' ').replace(EDGES, '');
      if (!rows) return cap && '<p class="caption">' + cap + '</p>';
      return anchorBox(el) + '<table>' + (cap && '<caption>' + cap + '</caption>') + rows + '</table>';
    }

    let html = flow(body.childNodes, {});
    // A target inside something left out (a script, an empty row) still has to exist, or the link to it is broken.
    const lost = Array.from(idOf.values()).filter((id) => !html.includes('<span id="' + id + '">'));
    if (lost.length) html += '<div>' + lost.map((id) => '<span id="' + id + '"></span>').join('') + '</div>';
    return { html, headings, files: Array.from(names, ([parts, src]) => parts.map((p, i) => ({ name: src[i], bytes: p.bytes, type: p.type }))).flat() };
  }

  /* ---------------------------------------------------------------- the book */
  const css = (near) => `body { margin: 0 5%; }
img { max-width: 100%; height: auto; }
.byline, .source { font-size: 0.85em; }
.source { margin-top: 2em; word-wrap: break-word; }
.figure { margin: 1em 0; text-align: center; page-break-inside: avoid; }
.caption { font-size: 0.85em; text-align: center; }
.indent { margin-${near}: 2em; }
blockquote { margin: 1em 0; margin-${near}: 0.5em; padding-${near}: 1em; border-${near}: 3px solid #888; }
pre { white-space: pre-wrap; word-wrap: break-word; font-size: 0.85em; }
table { border-collapse: collapse; }
th, td { border: 1px solid; padding: 0.2em 0.4em; text-align: ${near}; vertical-align: top; }
`;

  // crypto.randomUUID exists only on https pages.
  function uuid() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  }

  function language(tag) {
    try { return Intl.getCanonicalLocales(tag)[0] || 'und'; } catch (e) { return 'und'; }
  }

  // Headings as a nested list: a heading holds the deeper ones up to the next of its own level.
  function nest(list, render) {
    let s = '';
    for (let i = 0; i < list.length;) {
      let j = i + 1;
      while (j < list.length && list[j].level > list[i].level) j++;
      s += render(list[i], nest(list.slice(i + 1, j), render));
      i = j;
    }
    return s;
  }

  /** The EPUB 3 file. `body` is the parsed article body (its headings already renumbered from
   *  h2), `pictures` maps each picture element in it to what _epubImage gave, or to null for one
   *  that is missing, and `missing` stands in for a missing picture that has no words of its own.
   *  `rtl` is for a script read from the right: the text starts there and the pages turn that way. */
  OBR._buildEpub = function ({ title, byline, url, lang, rtl, body, pictures, missing }) {
    const t = esc(squash(title)) || esc(new URL(url).hostname) || 'Article';
    const by = esc(squash(byline)), src = esc(webUrl(url)), lg = language(lang), id = 'urn:uuid:' + uuid();
    const { html, headings, files } = writeBody(body, { url, pictures, missing });
    // One flat start: the title sits beside the top headings, so no contents list opens folded shut.
    const toc = [{ id: 'title', level: 2, text: t }, ...headings];
    const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
    const xhtml = (head, inner) => XML + '<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="'
      + lg + '" xml:lang="' + lg + '"' + (rtl ? ' dir="rtl"' : '') + '>\n<head><meta charset="UTF-8"/><title>' + t + '</title>' + head + '</head>\n<body>\n' + inner + '\n</body>\n</html>\n';
    const text = {
      'META-INF/container.xml': XML + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
        + '<rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n',
      'OEBPS/package.opf': XML + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">\n'
        + '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n<dc:identifier id="id">' + id + '</dc:identifier>\n<dc:title>' + t
        + '</dc:title>\n<dc:language>' + lg + '</dc:language>\n' + (by && '<dc:creator>' + by + '</dc:creator>\n')
        + (src && '<dc:source>' + src + '</dc:source>\n') + '<meta property="dcterms:modified">' + new Date().toISOString().replace(/\.\d+Z$/, 'Z') + '</meta>\n</metadata>\n<manifest>\n'
        + '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n'
        + '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>\n<item id="css" href="style.css" media-type="text/css"/>\n'
        + '<item id="article" href="article.xhtml" media-type="application/xhtml+xml"/>\n'
        + files.map((f, i) => '<item id="pic' + (i + 1) + '" href="' + f.name + '" media-type="' + f.type + '"/>\n').join('')
        + '</manifest>\n<spine toc="ncx"' + (rtl ? ' page-progression-direction="rtl"' : '') + '><itemref idref="article"/></spine>\n</package>\n',
      'OEBPS/nav.xhtml': xhtml('', '<nav epub:type="toc"><h1>' + t + '</h1><ol>' + nest(toc, (h, kids) =>
        '<li><a href="article.xhtml#' + h.id + '">' + h.text + '</a>' + (kids && '<ol>' + kids + '</ol>') + '</li>') + '</ol></nav>'),
      // The contents list of EPUB 2, for a reader too old for nav.xhtml.
      'OEBPS/toc.ncx': XML + '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="' + id
        + '"/></head><docTitle><text>' + t + '</text></docTitle><navMap>' + nest(toc, (h, kids) => '<navPoint id="nav-' + h.id + '"><navLabel><text>'
        + h.text + '</text></navLabel><content src="article.xhtml#' + h.id + '"/>' + kids + '</navPoint>') + '</navMap></ncx>\n',
      'OEBPS/style.css': css(rtl ? 'right' : 'left'),
      'OEBPS/article.xhtml': xhtml('<link rel="stylesheet" type="text/css" href="style.css"/>', '<h1 id="title">' + t + '</h1>\n'
        + (by && '<p class="byline">' + by + '</p>\n') + html
        + (src && '\n<p class="source"><a href="' + src + '">' + src + '</a></p>')), // none for a page opened from a file
    };
    const enc = new TextEncoder();
    return OBR._buildZip([{ name: 'mimetype', bytes: enc.encode('application/epub+zip') }] // first, or it is no EPUB
      .concat(Object.keys(text).map((name) => ({ name, bytes: enc.encode(text[name]) })))
      .concat(files.map((f) => ({ name: 'OEBPS/' + f.name, bytes: f.bytes }))));
  };
})();
