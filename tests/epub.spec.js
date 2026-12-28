/* The ⤓ EPUB export: what is IN the saved book, not only that a file was saved.
 *
 * Every test runs the real button through the real fetch steps; only the worker is stood in for,
 * and its stand-in answers the way background.js does: the permission ask first, then one picture
 * per message, {pending: true} for a site it has no access to. The refused site is the fixture
 * server under its other name, 127.0.0.1. */

import { test, expect } from './fixtures.js';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { storageShim, i18nShim, EN_MESSAGES, injectReader, openReader, clickReaderAction, readStatus, clickInReader } from './helpers.js';

/** The worker's side of the fetch: `denied` answers the ask with a no. */
function workerStub() {
  window.__obrMsgs = [];
  window.__obrDenied = false;
  globalThis.chrome = globalThis.chrome || {};
  globalThis.chrome.runtime = {
    lastError: null,
    sendMessage(msg, cb) {
      window.__obrMsgs.push(msg);
      const answer = async () => {
        if (msg.type !== 'obr-fetch-bytes') return { ok: true };
        if (msg.askOnly) return window.__obrDenied ? { results: [], denied: true } : { ok: true };
        const url = msg.urls[0];
        if (window.__obrDenied || new URL(url).hostname === '127.0.0.1') return { pending: true };
        const res = await fetch(url, { referrerPolicy: 'no-referrer' }); // as a worker's request goes out
        if (!res.ok) return { results: [{ url, ok: false, refused: true }] };
        const bytes = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return { results: [{ url, ok: true, b64: btoa(bin) }] };
      };
      answer().then((r) => cb && cb(r));
    },
  };
}

async function gotoEpub(page, url = '/epub-article.html') {
  await page.addInitScript(storageShim);
  await page.addInitScript(i18nShim, EN_MESSAGES);
  await page.addInitScript(workerStub);
  await page.goto(url);
  await injectReader(page);
}

/** The same, on an article written in the test: `inner` stands inside prose enough to be one. */
async function gotoMade(page, inner, { attrs = 'lang="en"', head = '', prose } = {}) {
  const p = '<p>' + (prose || 'The boat comes on the first dry day of the month, and the keeper counts every crate twice before signing for it. ').repeat(4) + '</p>';
  await page.route('**/made.html', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html ${attrs}><head><meta charset="utf-8"><title>Made</title>${head}</head><body><article><h1>Made</h1>${p}${p}${inner}${p}${p}</article></body></html>` }));
  await gotoEpub(page, '/made.html');
}

/** Hold back the worker's pictures until `release`. */
const holdPictures = (page) => page.evaluate(() => {
  const real = chrome.runtime.sendMessage;
  window.__held = [];
  chrome.runtime.sendMessage = (msg, cb) => (msg.type === 'obr-fetch-bytes' && !msg.askOnly ? void window.__held.push(() => real(msg, cb)) : real(msg, cb));
  window.__release = () => { chrome.runtime.sendMessage = real; window.__held.splice(0).forEach((go) => go()); };
});

/** Press ⤓ EPUB and unpack what was saved. */
async function saveBook(page, dir) {
  const [dl] = await Promise.all([page.waitForEvent('download'), clickReaderAction(page, 'epub')]);
  const file = path.join(dir, 'book.epub');
  await dl.saveAs(file);
  const names = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n');
  const bytes = (name) => execFileSync('unzip', ['-p', file, name], { maxBuffer: 1 << 28 });
  const text = (name) => bytes('OEBPS/' + name).toString('utf8');
  return { file, name: dl.suggestedFilename(), names, bytes, text, article: text('article.xhtml') };
}
const picturesIn = (book) => book.names.filter((n) => n.startsWith('OEBPS/images/'));

/** Run `fn(document)` on a file of the book, parsed as the XML an e-reader sees. */
const inBook = (page, xml, fn) => page.evaluate(([x, f]) => {
  const doc = new DOMParser().parseFromString(x, 'application/xhtml+xml');
  if (doc.querySelector('parsererror')) throw new Error(doc.querySelector('parsererror').textContent);
  return new Function('doc', 'return (' + f + ')(doc)')(doc);
}, [xml, fn.toString()]);

/** Size and kind of a picture in the book, read from its own header. */
function pictureInfo(b) {
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') {
    return { kind: 'png', w: b.readUInt32BE(16), h: b.readUInt32BE(20), depth: b[24], interlaced: b[28] };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length;) {
      const m = b[i + 1], len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
        return { kind: 'jpg', baseline: m === 0xc0, w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5), channels: b[i + 9] };
      }
      i += 2 + len;
    }
  }
  return { kind: 'other' };
}

/** [red, green, blue] of a picture file, at each place given as a share of its width and height. */
const colours = (page, bytes, at) => page.evaluate(async ([b64, places]) => {
  const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
  const c = document.createElement('canvas');
  c.width = im.width; c.height = im.height;
  const cx = c.getContext('2d');
  cx.drawImage(im, 0, 0);
  return places.map(([x, y]) => Array.from(cx.getImageData(Math.floor(x * im.width), Math.floor(y * im.height), 1, 1).data.slice(0, 3)));
}, [bytes.toString('base64'), at]);

/** The pictures of a book by their words: { words: file name }. */
const shownIn = (page, book) => inBook(page, book.article, (doc) => Object.fromEntries(Array.from(doc.querySelectorAll('img'), (i) => [i.getAttribute('alt'), i.getAttribute('src')])));

test('the whole article is saved as a book: files, metadata and contents list', async ({ page }, info) => {
  await gotoEpub(page);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());

  // The shape of the file: the type first and stored as it is, so a reader knows it from byte 38.
  expect(book.names.slice(0, 2)).toEqual(['mimetype', 'META-INF/container.xml']);
  expect(fs.readFileSync(book.file).subarray(30, 58).toString('latin1')).toBe('mimetypeapplication/epub+zip');
  expect(book.bytes('META-INF/container.xml').toString()).toContain('full-path="OEBPS/package.opf"');
  // Windows refuses \ / : * ? " < > | in a name; all of them are in this title.
  expect(book.name).toBe('Lamps why a b c how d e now.epub');

  const opf = book.text('package.opf');
  expect(opf).toContain('<dc:title>Lamps: &quot;why&quot; a/b\\c &lt;how&gt; d|e? *now*</dc:title>');
  expect(opf).toContain('<dc:creator>Mara &amp; Finn Holt</dc:creator>');
  expect(opf).toContain('<dc:language>en-GB</dc:language>');
  expect(opf).toContain('<dc:source>' + page.url() + '</dc:source>');
  expect(opf).toMatch(/<dc:identifier id="id">urn:uuid:[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}</);
  // Every picture in the file is declared, and nothing else is.
  const pics = book.names.filter((n) => n.startsWith('OEBPS/images/')).map((n) => n.slice(6));
  expect(pics.length).toBeGreaterThan(0);
  expect(Array.from(opf.matchAll(/href="(images\/[^"]+)"/g), (m) => m[1])).toEqual(pics);

  // Headings are the contents list, nested by level with the page's gap (h2 to h4) closed.
  const toc = await inBook(page, book.text('nav.xhtml'), (doc) => {
    const read = (ol) => Array.from(ol.children, (li) => {
      const a = li.querySelector('a'), kids = li.querySelector('ol');
      return kids ? [a.textContent, read(kids)] : a.textContent;
    });
    return read(doc.querySelector('nav > ol'));
  });
  expect(toc).toEqual(['Lamps: "why" a/b\\c <how> d|e? *now*',
    ['Oil & wick', ['Trimming, step by step', 'What the boat brings']], 'Pictures from the gallery rail']);
  const heads = await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('h1,h2,h3,h4,h5,h6'), (h) => h.localName + '#' + h.id));
  expect(heads).toEqual(['h1#title', 'h2#h1', 'h4#h2', 'h3#h3', 'h2#h4']);
  // Each contents entry, in both lists, lands on something that exists.
  for (const list of ['nav.xhtml', 'toc.ncx']) {
    const ids = Array.from(book.text(list).matchAll(/article\.xhtml#([^"]+)"/g), (m) => m[1]);
    expect(ids).toEqual(['title', 'h1', 'h2', 'h3', 'h4']);
  }
});

test('text keeps its shape: marks, lists, tables, code, quotes, links and note anchors', async ({ page }, info) => {
  await gotoEpub(page);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const r = await inBook(page, book.article, (doc) => {
    const $ = (s) => doc.querySelector(s), t = (e) => e && e.textContent.replace(/\s+/g, ' ').trim();
    const link = (text) => { const a = Array.from(doc.querySelectorAll('a')).find((x) => t(x) === text); return a && a.getAttribute('href'); };
    const ref = link('1'), back = link('Back');
    return {
      bold: Array.from(doc.querySelectorAll('b, strong'), t), em: t($('em')), u: t($('u')),
      ol: { start: $('ol').getAttribute('start'), items: Array.from($('ol').children, (li) => t(li)) },
      strayList: Array.from(doc.querySelectorAll('ul > ul, ol > ul')).length,
      inner: t($('ol ul ul li')),
      cells: Array.from(doc.querySelectorAll('tr'), (tr) => Array.from(tr.children, (c) => c.localName + (c.getAttribute('colspan') || '') + ':' + t(c))),
      caption: t($('caption')), quote: t($('blockquote')), pre: $('pre').textContent,
      space: link('with a space'), rel: link('to the notes'), away: link('to a place outside this story'),
      card: Array.from(doc.querySelectorAll('a[href$="/story/two"]'), t),
      note: t(doc.getElementById(ref.slice(1)).parentElement), backTo: !!doc.getElementById(back.slice(1)).closest('p'),
      figcap: t($('.figure .caption')),
      terms: Array.from(doc.querySelectorAll('.indent'), t),
      source: $('.source a').getAttribute('href'),
      badTags: Array.from(doc.querySelectorAll('font, section, details, center')).length,
      dupIds: Array.from(doc.querySelectorAll('[id]'), (e) => e.id).filter((id, i, all) => all.indexOf(id) !== i),
    };
  });
  const origin = new URL(page.url()).origin;
  expect(r.bold).toEqual(expect.arrayContaining(['bold', 'How long a can lasts', 'Gallery',
    'This whole line is bold because the page put the paragraph inside the mark, not the other way round.']));
  expect(r.em).toBe('even');
  expect(r.u).toBe('Nobody');
  expect(r.ol.start).toBe('3');
  expect(r.ol.items[1]).toBe('Cut the wick straight across.Then cut it once more.');
  expect(r.strayList).toBe(0);                       // the page's <ul> straight inside a <ul> moved into the item above
  expect(r.inner).toBe('Not merely cool.');
  expect(r.cells).toEqual([['th:Item', 'th:Cans'], ['td:Oil', 'td:12'], ['td2:Wicks come in a paper bag.Matches come in a tin.']]);
  expect(r.caption).toBe('Spring deliveries');
  expect(r.quote).toBe('“A lamp is a promise,” the keeper says, “and a dark one is a broken promise.”');
  expect(r.pre).toBe('light(lamp);\nif (lamp.dark && !storm) {\n  climb();\n}');
  expect(r.space).toBe('http://example.test/find%20me?q=oil%20lamp&p=2');
  expect(r.rel).toBe(origin + '/notes/keeper.html');
  expect(r.away).toBe(page.url() + '#nowhere');      // its target is not in the book, so it goes to the page
  expect(r.card).toEqual(['A card that is one big link', 'and has two lines in it']);
  expect(r.note).toContain('Not since the rope was put in');
  expect(r.backTo).toBe(true);
  expect(r.figcap).toBe('The lake, seen from the rail');
  expect(r.terms).toEqual(['The walkway around the lamp room.', 'The glass case that keeps the wind off.']);
  expect(r.source).toBe(page.url());
  expect(r.badTags).toBe(0);
  expect(r.dupIds).toEqual([]);
  expect(book.article).toContain('a control character that');      // the character XML cannot hold is gone
});

test('pictures: every format becomes a plain JPEG or PNG within the size cap', async ({ page }, info) => {
  await gotoEpub(page);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const shown = await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('img'),
    (i) => ({ alt: i.getAttribute('alt'), src: i.getAttribute('src'), width: i.getAttribute('width') })));
  const by = (alt) => shown.filter((s) => s.alt === alt);
  const file = (alt) => pictureInfo(book.bytes('OEBPS/' + by(alt)[0].src));
  for (const n of book.names.filter((x) => x.startsWith('OEBPS/images/'))) {
    const p = pictureInfo(book.bytes(n));
    expect(['jpg', 'png'], n).toContain(p.kind);
    expect(n.endsWith(p.kind), n).toBe(true);
    if (p.kind === 'jpg') expect(p, n).toMatchObject({ baseline: true, channels: 3 });
    else expect(p, n).toMatchObject({ depth: 8, interlaced: 0 });
    expect(p.w <= 1440 && p.h <= 1920, n + ' ' + p.w + 'x' + p.h).toBe(true);
  }
  expect(file('The lake at dusk')).toMatchObject({ w: 640, h: 400 });         // WebP
  expect(file('The lake again')).toMatchObject({ w: 640, h: 400 });           // AVIF
  expect(file('The lake, a third time')).toMatchObject({ kind: 'jpg', w: 640, h: 400 }); // was progressive
  expect(file('The signal lamp blinking')).toMatchObject({ w: 60, h: 40 });   // GIF, its first frame
  expect(file('The whole bay')).toMatchObject({ kind: 'jpg', w: 1440, h: 720 }); // was 2400x1200
  // A drawing: made at twice its size so it stays sharp, shown at its own.
  expect(file('The hill behind the tower')).toMatchObject({ kind: 'png', w: 240, h: 160 });
  expect(by('The hill behind the tower')[0].width).toBe('120');
  expect(file('A small sun')).toMatchObject({ w: 96, h: 96 }); // inline <svg>, too small to say which kind wins (see near)
  // One file for a picture used twice.
  expect(by('The lake, repeated')[0].src).toBe(by('The lake at dusk')[0].src);
  // A 750x4600 picture was made to scroll: pieces with a page's shape, all its pixels kept.
  const cut = by('The stairs, top to bottom').map((s) => pictureInfo(book.bytes('OEBPS/' + s.src)));
  expect(cut.length).toBeGreaterThan(2);
  expect(new Set(cut.map((c) => c.w)).size).toBe(1);
  expect(cut.reduce((h, c) => h + c.h, 0) - 24 * (cut.length - 1)).toBe(Math.round(cut[0].w * 4600 / 750));

  // The pictures travelled one per message, after a single ask that named them all.
  const msgs = await page.evaluate(() => window.__obrMsgs.filter((m) => m.type === 'obr-fetch-bytes'));
  expect(msgs[0].askOnly).toBe(true);
  expect(msgs.slice(1).every((m) => m.noPrompt && m.urls.length === 1)).toBe(true);
  expect(new Set(msgs.slice(1).map((m) => m.urls[0]))).toEqual(new Set(msgs[0].urls));
});

test('a refused site and a broken picture: the book is saved with their words in place, and the reader says how many', async ({ page }, info) => {
  await gotoEpub(page);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const gaps = await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('.missing'),
    (s) => [s.textContent, (s.closest('.figure') || s.parentElement).textContent.replace(/\s+/g, ' ').trim()]));
  expect(gaps).toEqual([
    ['[A lamp nobody could draw]', '[A lamp nobody could draw]'],
    ['[Picture not saved]', '[Picture not saved]The bay, from a site that says no'], // no alt text: its caption stays with it
  ]);
  const total = await page.evaluate(() => document.querySelectorAll('article img, article svg').length);
  expect((await readStatus(page)).label).toBe(`EPUB saved · pictures missing: 2 of ${total}`);
});

test('a picture host that refuses the worker is read from the page instead', async ({ page }, info) => {
  await gotoEpub(page);
  // The premise: the worker's own request for it is turned away.
  expect(await page.evaluate(() => fetch('/epub/lake.webp?hotlink', { referrerPolicy: 'no-referrer' }).then((r) => r.status))).toBe(403);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const src = await inBook(page, book.article, (doc) => doc.querySelector('img[alt="The lake, from a host that asks who sent you"]').getAttribute('src'));
  expect(pictureInfo(book.bytes('OEBPS/' + src))).toMatchObject({ w: 640, h: 400 });
});

test('an address the worker will not touch is not fetched from the page either', async ({ page }) => {
  await gotoEpub(page);
  const got = await page.evaluate(async () => {
    const url = new URL('/epub/lake.webp', location.href).href, asked = [];
    const real = globalThis.fetch;
    globalThis.fetch = (u, o) => { asked.push(u); return real(u, o); };
    const run = async (refused) => {
      chrome.runtime.sendMessage = (msg, cb) => setTimeout(() => cb({ results: [{ url, ok: false, refused }] }), 0);
      return (await OBR.fetchPictures([url], (bytes) => bytes.length))[0];
    };
    return { blocked: await run(false), askedThen: asked.length, refused: await run(true) > 0, askedLast: asked.length };
  });
  expect(got).toEqual({ blocked: null, askedThen: 0, refused: true, askedLast: 1 });
});

test('access refused for every picture still saves the whole text', async ({ page }, info) => {
  await gotoEpub(page);
  await page.evaluate(() => { window.__obrDenied = true; });
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.article).toContain('That is the whole of the work');
  expect(book.article).toContain('[The lake at dusk]');
  // Only the drawing that is part of the page itself needs nobody's leave.
  expect(book.names.filter((n) => n.startsWith('OEBPS/images/'))).toHaveLength(1);
  expect((await readStatus(page)).label).toMatch(/^EPUB saved · pictures missing: 11 of 12$/);
});

test('a blob picture stays in the page and counts toward the EPUB budget', async ({ page }, info) => {
  await gotoMade(page, '<p>Photo: <img alt="the coast"></p>');
  const size = await page.evaluate(async () => {
    const blob = await (await fetch('/photo-400.png')).blob();
    const img = document.querySelector('article img');
    img.src = URL.createObjectURL(blob);
    await img.decode();
    return blob.size;
  });
  await openReader(page);
  const full = await saveBook(page, info.outputPath());
  expect(picturesIn(full)).toHaveLength(1);
  await page.evaluate((limit) => { OBR.ZIP_MAX_BYTES = limit; }, size - 1);
  const limited = await saveBook(page, info.outputPath());
  expect(picturesIn(limited)).toHaveLength(0);
  expect(limited.article).toContain('[the coast]');
  expect((await readStatus(page)).label).toBe('EPUB saved · pictures missing: 1 of 1');
  expect(await page.evaluate(() => window.__obrMsgs.filter((m) => m.type === 'obr-fetch-bytes'))).toEqual([]);
});

test('the picture budget cancels concurrent blob streams before a whole image is buffered', async ({ page }) => {
  await gotoEpub(page);
  const result = await page.evaluate(async () => {
    OBR.ZIP_MAX_BYTES = 4096;
    let started = 0, canceled = 0, chunks = 0;
    window.fetch = async (url) => {
      started++;
      let left = 10;
      const body = new ReadableStream({
        pull(stream) {
          if (!left--) return stream.close();
          chunks++;
          stream.enqueue(new Uint8Array(2048));
        },
        cancel() { canceled++; },
      }, { highWaterMark: 0 });
      return { url, ok: true, body, headers: new Headers({ 'content-type': 'image/png' }) };
    };
    const urls = Array.from({ length: 6 }, (_, i) => 'blob:' + location.origin + '/' + i);
    const out = await OBR.fetchPictures(urls, (bytes) => bytes.length);
    return { started, canceled, chunks, tooLarge: out.tooLarge, accepted: out.filter(Boolean).length };
  });
  expect(result.tooLarge).toBe(true);
  expect(result.started).toBeGreaterThan(1);
  expect(result.canceled).toBe(result.started);
  expect(result.chunks).toBeLessThan(10);
  expect(result.accepted).toBe(0);
});

test('a picked block is saved alone, with its pictures', async ({ page }, info) => {
  await gotoEpub(page);
  await openReader(page);
  await clickReaderAction(page, 'pick');
  const at = await page.evaluate(() => {
    const f = document.querySelector('figure');
    f.scrollIntoView({ block: 'center' });
    const r = f.querySelector('figcaption').getBoundingClientRect();
    return { x: r.left + 5, y: r.top + r.height / 2 };
  });
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('ArrowUp'); // the caption's figure
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.getElementById('obr-host').shadowRoot.querySelectorAll('.obr-content img').length)).toBe(1);
  const book = await saveBook(page, info.outputPath());
  expect(book.article).toContain('The lake, seen from the rail');
  expect(book.article).not.toContain('The lamp room sits');
  expect(book.names.filter((n) => n.startsWith('OEBPS/images/'))).toHaveLength(1);
});

test('a selection is saved whole: named by its own heading, with its pictures, its quote set off by a bar', async ({ page }, info) => {
  await page.route('**/wave.svg', (route) => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#f00"/></svg>' }));
  await gotoEpub(page, '/selection-feed.html');
  await page.evaluate(async () => {
    const wave = new Image(); // a large drawing the page's stylesheet shows small, as emoji are
    wave.className = 'icon';
    wave.alt = 'wave';
    wave.src = '/wave.svg';
    document.querySelector('.author-bio').append(wave);
    await wave.decode();
    const range = document.createRange();
    range.setStart(document.querySelector('#card h2'), 0);
    range.setEndAfter(document.querySelector('.date'));
    getSelection().addRange(range);
  });
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.name).toBe('How is a lighthouse lens cleaned.epub');
  expect(book.article).toContain('<h1 id="title">How is a lighthouse lens cleaned?</h1>');
  for (const kept of ['Mara Voss', '2122 people agreed', 'Posted on a Tuesday']) expect(book.article).toContain(kept);
  expect(await inBook(page, book.article, (doc) => doc.querySelector('blockquote').textContent)).toBe('Never touch the brass with the same cloth.');
  expect(await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('img'), (i) => i.alt))).toEqual(['Mara', 'wave', '', 'The lens']); // the icon has no words
  expect(await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('img'), (i) => i.getAttribute('width')).slice(0, 2))).toEqual(['38', '14']); // as the page shows them
  expect(book.text('style.css')).toMatch(/blockquote \{[^}]*border-left: 3px solid/);
});

test('a plain-http page, where crypto.randomUUID does not exist, saves a book with a valid id', async ({ page }, info) => {
  // localhost counts as secure, so the page is served under an ordinary http name.
  const dir = path.resolve('tests/fixtures');
  await page.context().route('http://plain.example.test/**', (route) => {
    const f = path.join(dir, new URL(route.request().url()).pathname);
    return fs.existsSync(f) ? route.fulfill({ path: f }) : route.fulfill({ status: 404, body: '' });
  });
  await gotoEpub(page, 'http://plain.example.test/epub-article.html');
  expect(await page.evaluate(() => [isSecureContext, typeof crypto.randomUUID])).toEqual([false, 'undefined']);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.text('package.opf')).toMatch(/urn:uuid:[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}</);
  expect(book.text('package.opf')).toContain('<dc:source>http://plain.example.test/epub-article.html</dc:source>');
});

test('a second press while a book is being made does not start another', async ({ page }) => {
  await gotoEpub(page);
  await openReader(page);
  let saved = 0;
  page.on('download', () => { saved++; });
  await page.evaluate(() => {
    const b = document.getElementById('obr-host').shadowRoot.querySelector('.obr-menuitem[data-act="epub"]');
    b.click(); b.click();
  });
  await expect.poll(() => readStatus(page).then((s) => s.label)).toContain('EPUB saved');
  await page.waitForTimeout(300);
  expect(saved).toBe(1);
  expect(await page.evaluate(() => window.__obrMsgs.filter((m) => m.askOnly).length)).toBe(1);
});

test('EPUB sits in the ⋯ menu only, and stays there when Markdown is switched off', async ({ page }) => {
  await gotoEpub(page);
  await openReader(page);
  const at = () => page.evaluate(() => {
    const sr = document.getElementById('obr-host').shadowRoot;
    return { bar: !!sr.querySelector('.obr-controls [data-act="epub"]'), menu: !sr.querySelector('.obr-menuitem[data-act="epub"]').hidden };
  });
  expect(await at()).toEqual({ bar: false, menu: true });
  await page.evaluate(() => OBR.saveSettings({ markdownExport: false }));
  await page.waitForTimeout(300);
  expect(await at()).toEqual({ bar: false, menu: true });
});

test('the file name fits every system: device names, and 255 bytes for a long Chinese title', async ({ page }) => {
  await gotoEpub(page);
  const names = await page.evaluate(() => ['Con', 'nul.txt report', 'COM1', 'Console', '灯'.repeat(150), '...', 'a/b:c'].map(OBR._epubFilename));
  expect(names.slice(0, 4)).toEqual(['Con_.epub', 'nul_.txt report.epub', 'COM1_.epub', 'Console.epub']);
  expect(names[4]).toMatch(/^灯+\.epub$/);
  expect(Buffer.byteLength(names[4])).toBeLessThanOrEqual(255);
  expect(names.slice(5)).toEqual(['article.epub', 'a b c.epub']);
});

test('the book says it is Chinese when the text is, whatever the page template claims', async ({ page }, info) => {
  await gotoEpub(page, '/vertical-zh.html');
  await page.evaluate(() => { document.documentElement.lang = 'en'; });
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.text('package.opf')).toContain('<dc:language>zh</dc:language>');
});

test('a book is Chinese when its article is, English names and all, and English when it only quotes Chinese', async ({ page }, info) => {
  for (const [prose, want] of [
    ['先打开 LighthouseController 的 Preferences，再把 KeyboardShortcuts 换成 CommandOptionShift，灯塔就会自己亮起来。', 'zh'],
    ['The keeper wrote four words above the door, 灯不可灭, and told every visitor what they meant. ', 'en'],
  ]) {
    await gotoMade(page, '', { prose });
    await openReader(page);
    const book = await saveBook(page, info.outputPath());
    expect(book.text('package.opf')).toContain(`<dc:language>${want}</dc:language>`);
    await page.unroute('**/made.html');
  }
});

test('a quote the page draws only with a left bar is a quote in the book, and a barred title is not', async ({ page }, info) => {
  await gotoMade(page, '<section style="border-left: 4px solid #c66"><p>After the crane</p></section>'
    + '<section style="border-left: 3px solid rgba(180, 90, 60, 0.4); border-top: 0px solid #555"><p>Never touch the brass.</p><p>Not with the same cloth.</p></section>');
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('blockquote'), (q) => Array.from(q.querySelectorAll('p'), (p) => p.textContent))))
    .toEqual([['Never touch the brass.', 'Not with the same cloth.']]);
  expect(book.article).toContain('After the crane');
});

test('a borrowed kana does not make a Chinese book Japanese', async ({ page }, info) => {
  for (const [prose, want] of [
    ['守灯人约翰・史密斯每天傍晚提着一小罐油走上塔顶，把灯点亮，然后坐下来看の海。', 'zh'],
    ['灯台守は毎日夕方になると小さな油の缶を持って塔に登り、灯をともしてから海を眺めます。', 'ja'],
  ]) {
    await gotoMade(page, '', { prose });
    await openReader(page);
    const book = await saveBook(page, info.outputPath());
    expect(book.text('package.opf')).toContain(`<dc:language>${want}</dc:language>`);
    await page.unroute('**/made.html');
  }
});

/* ---------------------------------------------------------------- pictures that never come */

test('a picture host that stops answering costs its picture, not the book, and the button works again', async ({ page }, info) => {
  await gotoMade(page, '<p>One: <img src="/epub/lake.webp" alt="the lake"></p><p>Two: <img src="/epub/wide.jpg?hotlink&stall" alt="the bay"></p>');
  await page.evaluate(() => { OBR.PAGE_FETCH_MS = 400; }); // 30 seconds for real
  await openReader(page);
  for (let i = 0; i < 2; i++) {
    const book = await saveBook(page, info.outputPath());
    expect(book.article).toContain('[the bay]');
    expect(picturesIn(book)).toHaveLength(1);
    expect((await readStatus(page)).label).toBe('EPUB saved · pictures missing: 1 of 2');
  }
});

test('a slow line that keeps moving is waited for, and its site is asked for every picture', async ({ page }) => {
  await gotoEpub(page);
  const got = await page.evaluate(async () => {
    OBR.PAGE_FETCH_MS = 500; // each picture takes a second, a piece every tenth of one
    const urls = Array.from({ length: 8 }, (_, i) => location.origin + '/epub/wide.jpg?hotlink&' + (i ? 'drip&' : 'stall&') + i);
    chrome.runtime.sendMessage = (msg, cb) => setTimeout(() => cb({ results: [{ url: msg.urls[0], ok: false, refused: true }] }), 0);
    return OBR.fetchPictures(urls, (bytes) => bytes.length);
  });
  const whole = fs.statSync('tests/fixtures/epub/wide.jpg').size;
  expect(got).toEqual([null, ...new Array(7).fill(whole)]); // one that stops half way costs only itself
});

test('a host that sent no reply at all is not asked for the rest of its pictures', async ({ page }) => {
  await gotoEpub(page);
  const got = await page.evaluate(async () => {
    OBR.PAGE_FETCH_MS = 200;
    const urls = Array.from({ length: 12 }, (_, i) => location.origin + '/epub/wide.jpg?hotlink&mute&' + i);
    const asked = [], real = globalThis.fetch;
    globalThis.fetch = (u, o) => { asked.push(u); return real(u, o); };
    chrome.runtime.sendMessage = (msg, cb) => setTimeout(() => cb({ results: [{ url: msg.urls[0], ok: false, refused: true }] }), 0);
    return { out: await OBR.fetchPictures(urls, () => 1), asked: asked.length };
  });
  expect(got.out).toEqual(new Array(12).fill(null));
  expect(got.asked).toBe(5); // the ones already under way
});

test('closing the reader frees the button: the next open saves a book, and only that one', async ({ page }, info) => {
  await gotoEpub(page);
  await openReader(page);
  await holdPictures(page);
  let saved = 0;
  page.on('download', () => { saved++; });
  await clickReaderAction(page, 'epub');
  await expect.poll(() => page.evaluate(() => window.__held.length)).toBeGreaterThan(0);
  await page.evaluate(() => { const real = window.__held; OBR.close(); window.__first = real.splice(0); window.__release(); });
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.article).toContain('That is the whole of the work');
  await page.evaluate(() => window.__first.forEach((go) => go())); // the first book's pictures, at last
  await page.waitForTimeout(800);
  expect(saved).toBe(1);
});

test('a book under way when the reader closes is still saved', async ({ page }) => {
  await gotoEpub(page);
  await openReader(page);
  await holdPictures(page);
  await clickReaderAction(page, 'epub');
  await expect.poll(() => page.evaluate(() => window.__held.length)).toBeGreaterThan(0);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => { OBR.close(); window.__release(); })]);
  expect(dl.suggestedFilename()).toBe('Lamps why a b c how d e now.epub');
});

test('the message of the last book does not wipe the progress of the next', async ({ page }) => {
  await page.clock.install();
  await gotoEpub(page);
  await openReader(page);
  await Promise.all([page.waitForEvent('download'), clickReaderAction(page, 'epub')]);
  await expect.poll(() => readStatus(page).then((s) => s.label)).toContain('EPUB saved'); // up for six seconds
  await holdPictures(page);
  await clickReaderAction(page, 'epub');
  await expect.poll(() => readStatus(page).then((s) => s.label)).toContain('Making the EPUB');
  await page.clock.fastForward(7000);
  expect((await readStatus(page)).label).toContain('Making the EPUB');
});

test('a second try that a redirect takes to another host is thrown away', async ({ page }, info) => {
  await gotoEpub(page); // a page the server itself sends: Chrome keeps a made one from reaching 127.0.0.1
  const alt = 'The lake, from a host that asks who sent you';
  const there = await page.evaluate(async (alt) => {
    const to = location.origin.replace('localhost', '127.0.0.1') + '/epub/lake.webp?hotlink';
    const img = document.querySelector(`img[alt="${alt}"]`);
    img.src += '&to=' + encodeURIComponent(to);
    const res = await fetch(img.src); // the premise: the page can follow it and read the file
    return [res.status, new URL(res.url).hostname];
  }, alt);
  expect(there).toEqual([200, '127.0.0.1']);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.article).toContain(`[${alt}]`);
});

for (const [how, attr, head] of [
  ['the picture', 'referrerpolicy="no-referrer"', ''],
  ['the page', '', '<meta name="referrer" content="no-referrer">'],
]) {
  test(`no second try where ${how} asked for no referrer`, async ({ page }, info) => {
    await gotoMade(page, `<p>One: <img src="/epub/lake.webp?hotlink" ${attr} alt="the lake"></p>`, { head });
    await openReader(page);
    const asked = [];
    page.on('request', (r) => { if (r.resourceType() === 'fetch' && r.url().includes('hotlink')) asked.push(r.url()); });
    const book = await saveBook(page, info.outputPath());
    expect(asked).toHaveLength(1); // the worker's
    expect(book.article).toContain('[the lake]');
  });
}

for (const [how, inner, head] of [
  // The CDN's picture has no address yet: that is no reason to give up on the page's own.
  ['another picture, not loaded yet, asked for no referrer', '<p>Two: <img referrerpolicy="no-referrer" class="later" alt="later"></p>', ''],
  ['the page keeps its address for itself', '', '<meta name="referrer" content="same-origin">'],
]) {
  test(`the page's own picture still gets its second try where ${how}`, async ({ page }, info) => {
    await gotoMade(page, `<p>One: <img src="/epub/lake.webp?hotlink" alt="the lake"></p>${inner}`, { head });
    await openReader(page);
    const book = await saveBook(page, info.outputPath());
    expect(await shownIn(page, book)).toHaveProperty(['the lake']);
  });
}

/* ---------------------------------------------------------------- drawings */

// A colour, give or take 5. A drawing is saved as whichever of PNG and JPEG is smaller; for a small
// one that differs between platforms, and a JPEG comes back a shade off.
const near = (rgb) => rgb.map((v) => expect.closeTo(v, -1));

test('an inline drawing keeps the pictures it takes from elsewhere', async ({ page }, info) => {
  const lake = '/epub/lake.webp', wide = '/epub/wide.jpg';
  const line = (n, svg) => `<section><p>Drawing number ${n} hangs in the hall, and people stop in front of it on the way up.</p>${svg}</section>`;
  await gotoMade(page, [
    // An article editor's photo: nothing in the drawing but its background.
    `<svg aria-label="background" viewBox="0 0 320 160" style="width: 320px; background-image: url(&quot;${wide}&quot;); background-size: cover"><rect width="320" height="160" opacity="0"></rect><text>&nbsp;</text></svg>`,
    `<svg aria-label="image" viewBox="0 0 640 400" width="640" height="400"><image href="${lake}" width="640" height="400"></image></svg>`,
    // Layers, drawn together at the width of a page: a photo in a nested drawing, a red square over it.
    `<svg aria-label="layers" viewBox="0 0 640 400" style="width: 100%"><foreignObject width="640" height="400"><section><svg viewBox="0 0 640 400" style="width: 640px; background: url(${lake}) 0 0 / cover"></svg></section></foreignObject><image href="${lake}" x="0" y="300" width="160" height="100"></image><rect width="100" height="100" fill="#f00"></rect></svg>`,
    `<svg aria-label="one part gone" viewBox="0 0 640 400" width="640"><image href="${lake}" width="320" height="400"></image><image href="/epub/gone.webp" x="320" width="320" height="400"></image></svg>`,
    `<svg aria-label="not yet shown" viewBox="0 0 640 400" width="640"><g opacity="0"><animate attributeName="opacity" begin="9s" dur="1s" values="0;1" fill="freeze"></animate><image href="${lake}" width="320" height="400"></image><image href="${wide}" x="320" width="320" height="400"></image></g></svg>`,
    '<svg aria-label="spacer" viewBox="0 0 640 40"></svg>',
    // Attribute names that HTML takes and XML does not, and a comment with a -- in it.
    '<svg aria-label="clickable" width="60" height="60" viewBox="0 0 60 60" @click="go" x-bind:class="big"><!-- -- the dial -- --><linearGradient id="tone"><stop stop-color="#070"></stop></linearGradient><circle cx="30" cy="30" r="25" style="fill: url(#tone)"></circle></svg>',
    '<svg aria-label="no size of its own" viewBox="0 0 800 400"><rect x="100" y="100" width="600" height="200" fill="#070"></rect></svg>',
    '<svg aria-label="a formula" width="20ex" height="10ex" viewBox="0 0 4000 2000"><rect width="4000" height="900" fill="#070"></rect></svg>',
  ].map((svg, i) => line(i + 1, svg)).join(''));
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const shown = await shownIn(page, book);
  const info2 = Object.fromEntries(Object.entries(shown).map(([alt, src]) => [alt, pictureInfo(book.bytes('OEBPS/' + src))]));
  expect(Object.keys(shown)).toEqual(['background', 'image', 'layers', 'clickable', 'no size of its own', 'a formula']);
  expect(picturesIn(book)).toHaveLength(6); // and no file in the book that no page shows
  expect(info2.background).toMatchObject({ kind: 'jpg', w: 1440, h: 720 }); // the photo itself, at its own size
  expect(info2.image).toMatchObject({ w: 640, h: 400 });
  expect(info2.layers).toMatchObject({ w: 1440, h: 900 });
  expect(info2.clickable).toMatchObject({ w: 120, h: 120 });
  expect(info2['no size of its own']).toMatchObject({ w: 1440, h: 720 });
  expect(info2['a formula'].w).toBeLessThan(400); // 20ex, not the 4000 of its viewBox

  const pixels = (alt, at) => colours(page, book.bytes('OEBPS/' + shown[alt]), at);
  const [corner, middle, inset] = await pixels('layers', [[0.03, 0.05], [0.5, 0.5], [0.07, 0.9]]);
  expect(corner[0]).toBeGreaterThan(230);
  expect(corner[1] + corner[2]).toBeLessThan(40);
  for (const p of [middle, inset]) expect(Math.min(...p), 'the photo, not white paper').toBeLessThan(200);
  expect((await pixels('clickable', [[0.5, 0.5]]))[0]).toEqual(near([0, 0x77, 0]));

  const gaps = await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('.missing'), (s) => s.textContent));
  expect(gaps).toEqual(['[one part gone]', '[not yet shown]']); // the spacer is no picture, so it leaves no gap
  expect((await readStatus(page)).label).toBe('EPUB saved · pictures missing: 2 of 8');
});

test('every way a drawing can name a picture is followed, and one that comes out blank is counted', async ({ page }, info) => {
  const lake = '/epub/lake.webp', wide = '/epub/wide.jpg';
  const red = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#f00"/></svg>');
  const dot = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; // one see-through pixel
  const mark = '<rect width="64" height="40" fill="#f00"></rect>';
  const drawings = {
    'a photo written in': `<svg viewBox="0 0 320 160" style="width: 320px; background-image: url(&quot;${red}&quot;); background-size: cover"></svg>`,
    'an image set': `<svg viewBox="0 0 320 160" style="width: 320px; background-image: image-set('${lake}' 1x); background-size: cover"></svg>`,
    'one of each kind': `<svg viewBox="0 0 640 400" width="640" style="background: url(${lake}) 0 0 / cover"><image href="${red}" width="80" height="40"></image></svg>`,
    'a picture element': `<svg viewBox="0 0 640 400" width="640"><foreignObject width="640" height="400"><picture><source srcset="${lake}" type="image/webp"><img src="${wide}" width="640" height="400"></picture></foreignObject>${mark}</svg>`,
    'half as wide as the window': `<svg viewBox="0 0 320 160" style="width: 50vw"><image href="${lake}" width="320" height="160"></image>${mark}</svg>`,
    'no size given': `<svg viewBox="0 0 100 50"><image href="${lake}" width="100" height="50"></image><rect width="10" height="10" fill="#f00"></rect></svg>`,
    'placed off the page': '<svg viewBox="0 0 320 160" style="width: 320px; margin: 40px; padding: 9px; position: absolute; left: -200px; transform: translateX(150px)"><rect width="320" height="160" fill="#f00"></rect></svg>',
    'names from a drawing program': '<svg viewBox="0 0 60 60" width="60"><sodipodi:namedview><inkscape:grid></inkscape:grid></sodipodi:namedview><circle cx="30" cy="30" r="25" fill="#070"></circle><text y="9">a&#12;b</text></svg>',
    'half a letter': '<svg viewBox="0 0 60 60" width="60"><circle cx="30" cy="30" r="25" fill="#070"></circle><text id="half" y="9">x</text></svg>',
    'a plain bar': '<svg viewBox="0 0 320 10" width="320"><rect width="320" height="10" fill="#070"></rect></svg>',
    'a pale bar': '<svg viewBox="0 0 320 10" width="320"><rect width="320" height="10" fill="#eee"></rect></svg>',
    'a photo still to come': `<svg viewBox="0 0 320 160" style="width: 320px; background-image: url(&quot;${dot}&quot;)"></svg>`,
    'a film': `<svg viewBox="0 0 320 160" width="320"><foreignObject width="320" height="160"><video src="/clip.webm" poster="${lake}" width="320" height="160"></video></foreignObject></svg>`,
    'a sign from another file': '<svg viewBox="0 0 24 24" width="24"><circle cx="4" cy="4" r="4"></circle><use xlink:href="/signs.svg#sign"></use></svg>',
    'a gap': '<svg viewBox="0 0 320 10" width="320"><rect width="320" height="10" fill="#fff"></rect></svg>',
  };
  await gotoMade(page, Object.entries(drawings).map(([words, svg], i) => `<section><p>Drawing number ${i + 1} hangs in the hall, and people stop in front of it on the way up.</p>${svg.replace('<svg', `<svg aria-label="${words}"`)}</section>`).join('')
    + `<p>And once more:</p>${drawings['a plain bar'].replace('<svg', '<svg aria-label="a plain bar"')}`);
  await page.evaluate(() => { document.getElementById('half').textContent = 'cut \ud83d here'; }); // no HTML file can hold one, a script can
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const shown = await shownIn(page, book);
  const gaps = await inBook(page, book.article, (doc) => Array.from(doc.querySelectorAll('.missing'), (s) => s.textContent));
  expect(gaps).toEqual(['[a photo still to come]', '[a film]', '[a sign from another file]']);
  expect(Object.keys(shown)).toEqual(Object.keys(drawings).slice(0, -4));
  expect((await readStatus(page)).label).toBe('EPUB saved · pictures missing: 3 of 15'); // the gap is no picture
  expect(book.article.split(`<img src="${shown['a plain bar']}"`)).toHaveLength(3); // twice in the text, one file

  const look = async (words, ...at) => (await colours(page, book.bytes('OEBPS/' + shown[words]), at.length ? at : [[0.5, 0.5]]))
    .map(([r, g, b]) => (r > 230 && g < 40 ? 'red' : g > 90 && r + b < 60 ? 'green' : Math.min(r, g, b) > 230 ? 'white' : 'photo'));
  const corner = [0.02, 0.02], middle = [0.5, 0.5], end = [0.98, 0.98];
  expect(await look('a photo written in', corner, middle, end)).toEqual(['red', 'red', 'red']);
  expect(await look('an image set')).toEqual(['photo']);
  for (const words of ['one of each kind', 'a picture element', 'half as wide as the window', 'no size given']) {
    expect(await look(words, corner, middle), words).toEqual(['red', 'photo']);
  }
  for (const words of ['names from a drawing program', 'half a letter', 'a plain bar']) {
    expect(await look(words), words).toEqual(['green']);
  }
  expect(await look('placed off the page', corner, middle, end)).toEqual(['red', 'red', 'red']);
  const width = (words) => pictureInfo(book.bytes('OEBPS/' + shown[words])).w;
  expect([width('half as wide as the window'), width('no size given')]).toEqual([720, 1440]); // half a page, a page
});

test('whatever goes wrong with one drawing costs that drawing, not the book', async ({ page }, info) => {
  const disc = (words, more = '') => `<p>Here it is: <svg aria-label="${words}" viewBox="0 0 40 40" width="40">${more}<circle cx="20" cy="20" r="15"></circle></svg></p>`;
  await gotoMade(page, disc('empty address', '<use href="#"></use>') + disc('cursed') + disc('late') + disc('the last'));
  await openReader(page);
  await page.evaluate(() => { // two failures nobody foresaw: one while the drawings are listed, one while they are drawn
    const write = XMLSerializer.prototype.serializeToString, draw = OBR._epubImage;
    XMLSerializer.prototype.serializeToString = function (n) {
      if (n.getAttribute('aria-label') === 'cursed') throw new RangeError('no');
      return write.call(this, n);
    };
    OBR._epubImage = (bytes) => { if (new TextDecoder().decode(bytes).includes('"late"')) throw new RangeError('no'); return draw(bytes); };
  });
  const book = await saveBook(page, info.outputPath());
  expect(Object.keys(await shownIn(page, book))).toEqual(['empty address', 'the last']);
  for (const words of ['cursed', 'late']) expect(book.article).toContain(`[${words}]`);
  expect((await readStatus(page)).label).toBe('EPUB saved · pictures missing: 2 of 4');
});

test('a drawing keeps the colours it takes from the page, and a nearer one wins', async ({ page }, info) => {
  const box = (words, style = '') => `<p>Here it is: <svg aria-label="${words}" viewBox="0 0 40 40" width="40" style="${style}"><rect width="40" height="20" fill="var(--paper)"></rect><rect y="20" width="40" height="20" style="fill: var(--ink)"></rect></svg></p>`;
  await gotoMade(page, box('the page') + box('its own', '--ink: #00f'), { head: '<style>:root { --cream: #fc0; --paper: var(--cream); --ink: #070; }</style>' });
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const shown = await shownIn(page, book);
  const look = (words) => colours(page, book.bytes('OEBPS/' + shown[words]), [[0.5, 0.25], [0.5, 0.75]]);
  expect(await look('the page')).toEqual([near([255, 0xcc, 0]), near([0, 0x77, 0])]);
  expect(await look('its own')).toEqual([near([255, 0xcc, 0]), near([0, 0, 255])]);
});

test('a drawing with no size of its own fills the page, unless it is small on both sides', async ({ page }, info) => {
  const inner = '<rect width="99%" height="50%" fill="#070"></rect>';
  await page.route('**/box.svg?*', (route) => route.fulfill({ contentType: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${route.request().url().split('?')[1].replace('x', ' ')}">${inner}</svg>` }));
  await gotoMade(page, `<p>One: <svg aria-label="ornament" viewBox="0 0 10 6">${inner}</svg></p><p>Two: <svg aria-label="icon" viewBox="0 0 24 24">${inner}</svg></p>
    <p>Three: <img alt="chart" src="/box.svg?60x70"></p><p>Four: <img alt="icon file" src="/box.svg?24x24"></p><p>Five: <img alt="made small" src="/box.svg?512x512" width="20"></p>
    <p>Six: <svg aria-label="by its height" viewBox="0 0 100 40" height="20">${inner}</svg></p><p>Seven: <svg aria-label="divider" viewBox="0 0 300 40">${inner}</svg></p>`);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(await inBook(page, book.article, (doc) => Object.fromEntries(Array.from(doc.querySelectorAll('img'), (i) => [i.getAttribute('alt'), i.getAttribute('width')])))).toEqual(
    { ornament: '10', icon: '24', chart: '720', 'icon file': '24', 'made small': '20', 'by its height': '50', divider: '720' });
});

test('an icon or a formula letter kept elsewhere on the page comes along, and one found nowhere leaves no gap', async ({ page }, info) => {
  await gotoMade(page, `<p>Read <svg aria-label="icon" width="12" height="12"><use xlink:href="#sign"></use></svg> the note first.</p>
    <p>Then <svg aria-label="formula" width="40" height="20" viewBox="0 0 40 20"><g><use href="#letter"></use></g></svg> follows.</p>
    <p>And <svg aria-label="nowhere" width="12" height="12"><use href="#nobody"></use></svg> nothing.</p>`);
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0"><symbol id="sign" viewBox="0 0 10 10"><use href="#square"></use></symbol>
    <defs><path id="square" fill="#070" d="M0 0h10v10H0z"></path><path id="letter" fill="#070" d="M0 0h40v20H0z"></path></defs></svg>`));
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const shown = await shownIn(page, book);
  expect(Object.keys(shown)).toEqual(['icon', 'formula']);
  for (const src of Object.values(shown)) expect(await colours(page, book.bytes('OEBPS/' + src), [[0.5, 0.5]])).toEqual([near([0, 0x77, 0])]);
  expect(book.article).not.toContain('class="missing"');
  expect((await readStatus(page)).label).toBe('EPUB saved');
});

test('white shapes made for a dark page do not vanish on white paper, and nothing else loses it', async ({ page }, info) => {
  await page.route('**/dot.svg?*', (route) => route.fulfill({ contentType: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700">${decodeURIComponent(route.request().url().split('?')[1])}</svg>` }));
  const pictures = {
    // A logo, with a word on it in a shade that white paper would hide as well.
    white: '<circle cx="350" cy="350" r="200" fill="#fff"/><path d="M0 600h90v9H0z" fill="#efefef"/>',
    black: '<circle cx="350" cy="350" r="200"/>',
    hairline: '<path d="M0 350.5h700" stroke="#000"/><path d="M0 0h1v1z" fill="#fff"/>',
    'pale bar': '<path d="M0 0h700v700H0z" fill="#eee"/>',
  };
  await gotoMade(page, Object.entries(pictures).map(([words, inner]) => `<p>One of them: <img alt="${words}" src="/dot.svg?${encodeURIComponent(inner)}"></p>`).join(''));
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  const shown = await shownIn(page, book);
  const at = async (words) => (await colours(page, book.bytes('OEBPS/' + shown[words]), [[0.02, 0.02], [0.5, 0.5]])).map(([r]) => r); // the paper, the shape
  expect(await at('white')).toEqual([0x66, 255]);
  expect(await at('black')).toEqual([255, 0]);
  expect((await at('hairline'))[0]).toBe(255);
  expect(await at('pale bar')).toEqual([0xee, 0xee]);
});

test('a video with an empty poster is not a missing picture, and its fallback text does not replace it', async ({ page }, info) => {
  await gotoMade(page, '<p>One: <img src="/epub/lake.webp" alt="the lake"></p><video poster="" src="/clip.webm" title="clip" controls><p>This browser cannot play it.</p></video>');
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect((await readStatus(page)).label).toBe('EPUB saved');
  expect(book.article).toMatch(/<a href="[^"]*\/clip\.webm">▶ clip<\/a>/);
  expect(book.article).not.toContain('cannot play it');
});

/* ---------------------------------------------------------------- the text, again */

test('a tag named like a built-in property of an object is only a tag', async ({ page }, info) => {
  await gotoMade(page, '<p>The <constructor>constructor element</constructor> and <valueof>its friend</valueof> stand here.</p>');
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(await inBook(page, book.article, (doc) => doc.body.textContent)).toContain('The constructor element and its friend stand here.');
  expect(book.article).not.toContain('native code');
});

test('a numbered list keeps its letters, its order and the numbers it was given', async ({ page }, info) => {
  await gotoMade(page, `<ol type="a"><li>First clause of the lease.</li><li>Second clause of the lease.</li></ol><p>See clause (b), and step 7 below.</p>
    <ol><li value="7">Step seven of the climb.</li><li>Step eight of the climb.</li></ol>
    <ol reversed><li>Third place in the race.</li><li>Second place in the race.</li></ol>
    <ol><li></li><li>The second item keeps its number.</li></ol>
    <ol type="disc" start="x"><li value="many">Nothing here is a number.</li></ol><ul><li value="3">Nor is this list numbered.</li></ul>`);
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(Array.from(book.article.matchAll(/<[ou]l[^>]*><li[^>]*>/g), (m) => m[0])).toEqual([
    '<ol type="a"><li>', '<ol><li value="7">', '<ol reversed="reversed"><li>', '<ol><li>', '<ol><li>', '<ul><li>']);
  expect(book.article).toContain('<ol><li></li><li>The second item');
});

test('an article read from the right is a book read from the right', async ({ page }, info) => {
  await gotoMade(page, '<table><tr><th>زيت</th><td>١٢</td></tr></table>', { attrs: 'lang="ar" dir="rtl"', prose: 'يصعد الحارس إلى أعلى البرج كل مساء ومعه علبة زيت صغيرة ويد ثابتة. ' });
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  for (const f of ['article.xhtml', 'nav.xhtml']) expect(book.text(f)).toMatch(/<html [^>]*dir="rtl"/);
  expect(book.text('package.opf')).toContain('<spine toc="ncx" page-progression-direction="rtl">');
  expect(book.text('style.css')).not.toContain('left');
  // The same where the article is a list, with no paragraph to go by.
  await page.evaluate(() => {
    OBR.close();
    document.querySelector('article').innerHTML = '<h1>المنارة</h1><ul>' + ('<li>' + 'يصعد الحارس إلى أعلى البرج كل مساء ومعه علبة زيت صغيرة ويد ثابتة. '.repeat(4) + '</li>').repeat(6) + '</ul>';
  });
  await openReader(page);
  expect(await page.evaluate(() => document.querySelector('#obr-host').shadowRoot.querySelectorAll('.obr-content p').length)).toBe(0); // the premise
  expect((await saveBook(page, info.outputPath())).article).toMatch(/<html [^>]*dir="rtl"/);
});

test('one line read from the right does not turn an English book around', async ({ page }, info) => {
  const p = '<p dir="rtl">يصعد الحارس إلى أعلى البرج كل مساء ومعه علبة زيت صغيرة.</p>';
  await gotoMade(page, '');
  await page.evaluate((html) => document.querySelector('article p').insertAdjacentHTML('beforebegin', html), p);
  await openReader(page);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#obr-host').shadowRoot.querySelector('.obr-content p')).direction)).toBe('rtl'); // the premise
  const book = await saveBook(page, info.outputPath());
  expect(book.article).not.toContain('dir="rtl"');
  expect(book.text('package.opf')).not.toContain('page-progression-direction');
});

test('a language tag written with an underscore still names the language', async ({ page }, info) => {
  for (const [attrs, prose, want] of [['lang="en_US"', '', 'en-US'], ['lang="zh_TW"', '守燈人每天傍晚提著一小罐油走上塔頂，把燈點亮，然後坐下來看海。', 'zh-TW']]) {
    await gotoMade(page, '', { attrs, prose });
    await openReader(page);
    const book = await saveBook(page, info.outputPath());
    expect(book.text('package.opf')).toContain(`<dc:language>${want}</dc:language>`);
    expect(book.article).toContain(`lang="${want}"`);
    await page.unroute('**/made.html');
  }
});

test('a page opened from a file has no address to give, and the book holds no empty one', async ({ page }, info) => {
  await gotoEpub(page, 'file://' + path.resolve('tests/fixtures/epub-article.html'));
  await openReader(page);
  const book = await saveBook(page, info.outputPath());
  expect(book.article).toContain('That is the whole of the work');
  expect(book.text('package.opf')).not.toContain('dc:source');
  expect(book.article).not.toContain('class="source"');
  expect(book.article).not.toContain('href=""');
});
