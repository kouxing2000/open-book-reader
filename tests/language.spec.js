/* The Options Language menu (uiLanguage): the options page, the reader, the context menu and the
 * toolbar title follow it; Follow Chrome resolves the way chrome.i18n does, except that a Hong
 * Kong, Macau or zh-Hant browser gets Traditional Chinese; and the loader renders a message
 * exactly as chrome.i18n.getMessage does. */
import { test, expect } from './fixtures.js';
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gotoFixture, seedSettings, injectReader } from './helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalog = (loc) => JSON.parse(readFileSync(path.resolve(__dirname, '..', '_locales', loc, 'messages.json'), 'utf8'));
const EN = catalog('en');
const ZH_TW = catalog('zh_TW');
const ZH_CN = catalog('zh_CN');
const ZH_TW_PAGE = '頁'; // the page indicator's unit in zh_TW (readerPageIndicator)

const optionsUrl = (id) => `chrome-extension://${id}/src/options/options.html`;
// helpers.openReader waits for the English page indicator; this waits for the Chinese one.
async function openReaderZh(page) {
  await page.evaluate(() => globalThis.OBR.open());
  await expect.poll(() => page.evaluate(() => {
    const el = document.getElementById('obr-host');
    const ind = el && el.shadowRoot.querySelector('.obr-indicator');
    return ind ? ind.textContent : '';
  })).toContain(ZH_TW_PAGE);
}
const stored = (page) => page.evaluate(() => new Promise((res) =>
  chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings || {}))));
const sectionTitle = (page) => page.locator('[data-i18n="optSecReader"]');

async function openOptions(page, id) {
  await page.goto(optionsUrl(id));
  await expect(page.locator('#uiLanguage option')).toHaveCount(13); // Follow Chrome + 12 locales
}

test('the Language card sits above Reader: Follow Chrome first, then every shipped locale in its own name', async ({ page, extensionId }) => {
  await openOptions(page, extensionId);
  const cards = page.locator('details.card summary [data-i18n]');
  await expect(cards.nth(0)).toHaveAttribute('data-i18n', 'optSecLanguage');
  await expect(cards.nth(1)).toHaveAttribute('data-i18n', 'optSecReader');
  await expect(page.locator('[data-i18n="optLanguageHint"]')).toHaveText(EN.optLanguageHint.message);
  const options = await page.locator('#uiLanguage option').evaluateAll((os) => os.map((o) => [o.value, o.textContent]));
  expect(options).toEqual([
    ['', 'Follow Chrome (English)'],
    ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'], ['ja', '日本語'],
    ['ko', '한국어'], ['pl', 'Polski'], ['pt_BR', 'Português (Brasil)'], ['ru', 'Русский'],
    ['tr', 'Türkçe'], ['zh_CN', '简体中文'], ['zh_TW', '繁體中文'],
  ]);
  await expect(page.locator('#uiLanguage')).toHaveValue(''); // the default follows Chrome
});

test('picking 繁體中文 redraws the options page, the context menu and the toolbar title at once', async ({ page, extensionId, serviceWorker }) => {
  await openOptions(page, extensionId);
  await expect(sectionTitle(page)).toHaveText(EN.optSecReader.message); // positive landmark: English first

  // Record what the worker hands the context menu from here on.
  await serviceWorker.evaluate(() => {
    globalThis.__menus = [];
    const real = chrome.contextMenus.create.bind(chrome.contextMenus);
    chrome.contextMenus.create = (props, cb) => { globalThis.__menus.push(props); return real(props, cb); };
  });

  await page.locator('#uiLanguage').selectOption('zh_TW');
  await expect(sectionTitle(page)).toHaveText(ZH_TW.optSecReader.message);
  await expect(page.locator('[data-i18n="optSecLanguage"]')).toHaveText(ZH_TW.optSecLanguage.message);
  await expect(page.locator('#uiLanguage option').first()).toHaveText('跟隨 Chrome（English）');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
  // A string drawn by script, not by a data-i18n attribute: the font chips' remove buttons.
  await expect(page.locator('#fontChips button').first()).toHaveAttribute('title',
    new RegExp('^' + ZH_TW.optFontRemove.message.split('$')[0]));

  const menuTitle = () => serviceWorker.evaluate(() => {
    const m = globalThis.__menus.filter((p) => p.id === 'obr-open-text').pop();
    return m ? m.title : null;
  });
  await expect.poll(menuTitle).toBe(ZH_TW.ctxReader.message);
  await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getTitle({}))).toBe(ZH_TW.actionTitle.message);
});

test('switching back to Follow Chrome restores Chrome\'s language everywhere', async ({ page, extensionId, serviceWorker }) => {
  await openOptions(page, extensionId);
  await page.locator('#uiLanguage').selectOption('zh_CN');
  await expect(sectionTitle(page)).toHaveText(ZH_CN.optSecReader.message);
  await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getTitle({}))).toBe(ZH_CN.actionTitle.message);

  await page.locator('#uiLanguage').selectOption('');
  await expect(sectionTitle(page)).toHaveText(EN.optSecReader.message);
  await expect(page.locator('#uiLanguage option').first()).toHaveText('Follow Chrome (English)');
  await expect(page.locator('html')).toHaveAttribute('lang', /^en/);
  await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getTitle({}))).toBe(EN.actionTitle.message);
  expect((await stored(page)).uiLanguage).toBe('');

  // A page opened afresh agrees.
  await page.reload();
  await expect(sectionTitle(page)).toHaveText(EN.optSecReader.message);
});

test('a language change keeps every other setting', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const before = {
    theme: 'dark', fontSize: 23, columns: 3, verticalText: true,
    siteRules: [{ match: 'news.test', mode: 'text', auto: false }],
  };
  await page.evaluate((s) => new Promise((res) => chrome.storage.sync.set({ obr_settings: s }, res)), before);
  await openOptions(page, extensionId);
  await page.locator('#uiLanguage').selectOption('ja');
  await expect.poll(async () => (await stored(page)).uiLanguage).toBe('ja');
  await page.locator('#uiLanguage').selectOption('');
  await expect.poll(async () => (await stored(page)).uiLanguage).toBe('');
  expect(await stored(page)).toMatchObject(before);
  await expect(page.locator('#theme')).toHaveValue('dark'); // and the page still shows them
});

test('the reader draws its controls in the chosen language, its catalog handed over by the worker', async ({ page, context, extensionId }) => {
  // The reader runs as a content script, which cannot read the package's catalog files; it asks
  // the worker (obr-ui-catalog). The harness page has no extension messaging, so only the
  // transport is bridged: the page's sendMessage is carried by an extension page to the real
  // worker, and the worker's real handler answers.
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/tests/fixtures/article.html`);
  await page.exposeFunction('__obrToWorker', (msg) =>
    ext.evaluate((m) => new Promise((res) => chrome.runtime.sendMessage(m, res)), msg));
  await gotoFixture(page, 'article.html');
  await page.evaluate(() => {
    const local = chrome.runtime.sendMessage;
    globalThis.__catalogAsks = [];
    chrome.runtime.sendMessage = (msg, cb) => {
      if (!msg || msg.type !== 'obr-ui-catalog') return local(msg, cb);
      globalThis.__catalogAsks.push(msg.locale);
      globalThis.__obrToWorker(msg).then(cb);
    };
  });
  await seedSettings(page, { uiLanguage: 'zh_TW' });
  await injectReader(page);
  await openReaderZh(page);

  expect(await page.evaluate(() => globalThis.__catalogAsks)).toEqual(['zh_TW']);
  const ui = await page.evaluate(() => {
    const r = document.getElementById('obr-host').shadowRoot;
    return {
      close: r.querySelector('[data-act="close"]').getAttribute('title'),
      text: r.querySelector('.obr-seg-btn[data-act="text"] span').textContent,
      lang: globalThis.OBR.uiLang(),
    };
  });
  expect(ui).toEqual({ close: ZH_TW.readerBtnCloseTitle.message, text: ZH_TW.readerSegTextLabel.message, lang: 'zh-TW' });
  await ext.close();
});

test('the reader on the extension\'s own pages reads the catalog itself', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_settings: { uiLanguage: 'zh_TW' } }, res)));
  const base = `chrome-extension://${extensionId}/`;
  await page.goto(base + 'tests/fixtures/article.html');
  for (const f of ['settings.js', 'readability.js', 'reader.style.js', 'qrcode.js', 'turndown.js', 'reader.js', 'notice.js']) {
    await page.addScriptTag({ url: base + 'src/content/' + f });
  }
  await openReaderZh(page);
  const close = await page.evaluate(() => document.getElementById('obr-host').shadowRoot
    .querySelector('[data-act="close"]').getAttribute('title'));
  expect(close).toBe(ZH_TW.readerBtnCloseTitle.message);
});

test('the loader renders every en message exactly as chrome.i18n.getMessage does', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const result = await page.evaluate(async () => {
    const OBR = globalThis.OBR;
    const cat = await OBR.loadUiCatalog('en');
    // Substitutions carrying $ on purpose: Chrome substitutes in one pass and never rescans them.
    const subsSets = [['first', 'sec$1ond', 'th$$ird', '$4'], 'solo$1', undefined];
    const withPh = Object.keys(cat).filter((k) => cat[k].placeholders);
    const diffs = [];
    for (const k of withPh) {
      for (const subs of subsSets) {
        const ours = OBR.formatMessage(cat[k], subs);
        const chromes = chrome.i18n.getMessage(k, subs);
        if (ours !== chromes) diffs.push({ k, subs, ours, chromes });
      }
    }
    return { checked: withPh.length, diffs };
  });
  expect(result.checked).toBeGreaterThan(20); // positive landmark: the keys were actually there
  expect(result.diffs).toEqual([]);
});

// Chromium ignores a graceful close here (tests/fixtures.js has the story), so a browser this
// file launches itself is ended by its profile directory, matched literally.
function killByProfile(dir) {
  let out = '';
  try { out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }); } catch (e) { return; }
  for (const line of out.split('\n')) {
    if (line.indexOf(dir) === -1) continue;
    const pid = parseInt(line, 10);
    if (pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already gone */ } }
  }
}

/* Follow Chrome on a real Hong Kong browser. Both systems ignore --lang. Linux reads LANGUAGE, and
 * macOS AppleLanguages, which a launch can be given as arguments of its own. Never through `defaults
 * write`: that is one setting for every test browser on the Mac, and any other that starts
 * meanwhile, in this run or another, comes up in Chinese. The value is no switch, so Playwright
 * refuses it in `args` (hence the script), and Chrome takes it for a start page as well: the usual
 * about:blank makes way, since headless Chrome opens one, and the tab it leaves is an error page. */
test('Follow Chrome on a Hong Kong browser draws Traditional Chinese', async ({ extensionId }) => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'obr-e2e-hk-'));
  const ext = path.resolve(__dirname, '..');
  const inChinese = {};
  if (os.platform() === 'darwin') {
    inChinese.executablePath = path.join(dir, 'chrome-zh-HK.sh');
    inChinese.ignoreDefaultArgs = ['about:blank'];
    writeFileSync(inChinese.executablePath, `#!/bin/sh\nexec "${chromium.executablePath()}" "$@" -AppleLanguages '(zh-HK)'\n`, { mode: 0o755 });
  } else {
    inChinese.env = { ...process.env, LANGUAGE: 'zh_HK' };
  }
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(dir, {
      headless: false,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--headless=new'],
      locale: 'zh-HK',
      ...inChinese,
    });
    const page = await ctx.newPage();
    await page.goto(optionsUrl(extensionId));
    // The browser really is Traditional Chinese: the language below can come from `locale` alone,
    // which leaves the browser's own in English.
    expect(await page.evaluate(() => chrome.i18n.getMessage('@@ui_locale'))).toBe('zh_TW');
    // macOS reports zh-HK; a platform may report the locale Chrome resolved it to, which is zh-TW.
    expect(await page.evaluate(() => chrome.i18n.getUILanguage())).toMatch(/^zh-(HK|TW)$/);
    await expect(page.locator('#uiLanguage')).toHaveValue('');
    await expect(page.locator('#uiLanguage option').first()).toHaveText('跟隨 Chrome（繁體中文）');
    await expect(sectionTitle(page)).toHaveText(ZH_TW.optSecReader.message);
  } finally {
    if (ctx) await Promise.race([ctx.close().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
    killByProfile(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// Chrome maps a Hong Kong browser to zh_TW itself, so the real browser above cannot show the rule
// doing anything. Here Chrome's own lookup is made to answer English, the way it falls through
// for a language it has no catalog for, and Follow Chrome must still draw Traditional Chinese.
test('the Hong Kong rule holds where Chrome\'s own lookup would answer in English', async ({ page, extensionId }) => {
  await page.addInitScript(() => {
    const iv = setInterval(() => {
      if (!globalThis.chrome || !chrome.i18n) return;
      clearInterval(iv);
      const get = chrome.i18n.getMessage.bind(chrome.i18n);
      chrome.i18n.getUILanguage = () => 'zh-MO';
      chrome.i18n.getMessage = (k, s) => (k === '@@ui_locale' ? 'en' : get(k, s));
    }, 0);
  });
  await page.goto(optionsUrl(extensionId));
  expect(await page.evaluate(() => chrome.i18n.getMessage('optSecReader'))).toBe(EN.optSecReader.message); // Chrome: English
  await expect(page.locator('#uiLanguage option').first()).toHaveText('跟隨 Chrome（繁體中文）');
  await expect(sectionTitle(page)).toHaveText(ZH_TW.optSecReader.message);
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
});
