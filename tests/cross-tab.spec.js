import { test, expect, promptAsk } from './fixtures.js';
import { CONTENT_FILES, gotoArticle } from './helpers.js';

async function openOptions(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  return page;
}

// Pause the real write after it has prepared its value. An unlocked competitor
// can commit before release. A serialized competitor gets its turn after release.
async function overlapWrite(page, area, key, operation, compete) {
  await page.evaluate(({ area, key, operation }) => {
    const storage = chrome.storage[area];
    const originalSet = storage.set;
    storage.set = function (values, ...args) {
      if (!Object.hasOwn(values, key)) return originalSet.call(storage, values, ...args);
      storage.set = originalSet;
      globalThis.releaseWrite = () => originalSet.call(storage, values, ...args);
    };
    globalThis.firstWrite = OBR[operation.name](...operation.args);
  }, { area, key, operation });
  await page.waitForFunction(() => typeof globalThis.releaseWrite === 'function');

  const competingWrites = compete();
  let timer;
  try {
    await Promise.race([competingWrites, new Promise((resolve) => { timer = setTimeout(resolve, 1000); })]);
  } finally {
    clearTimeout(timer);
    await page.evaluate(() => globalThis.releaseWrite());
  }
  return [await page.evaluate(() => globalThis.firstWrite), await competingWrites];
}

test('overlapping settings saves preserve changes from two tabs and the worker', async ({
  context, extensionId, serviceWorker,
}) => {
  const first = await openOptions(context, extensionId);
  const second = await openOptions(context, extensionId);
  const [saved, competitors] = await overlapWrite(first, 'sync', 'obr_settings', {
    name: 'saveSettings', args: [{ fontSize: 27 }],
  }, () => Promise.all([
    second.evaluate(() => OBR.saveSettings({ columns: 3 })),
    serviceWorker.evaluate(() => OBR.storeAutoRule('example.test')),
  ]));

  expect([saved, ...competitors]).toEqual([true, true, true]);
  const settings = await second.evaluate(() => OBR.loadSettings());
  expect(settings).toMatchObject({
    fontSize: 27,
    columns: 3,
    siteRules: [{ match: 'example.test', auto: true }],
  });
});

test('two tabs finishing the same article record only one first finish', async ({ context, extensionId }) => {
  const first = await openOptions(context, extensionId);
  const second = await openOptions(context, extensionId);
  const article = 'https://example.test/article';
  const [firstFinished, secondFinished] = await overlapWrite(first, 'local', 'obr_positions', {
    name: 'markPositionFinished', args: [article],
  }, () => second.evaluate((article) => OBR.markPositionFinished(article), article));

  const entry = await second.evaluate((article) => OBR.loadPositionEntry(article), article);
  expect(entry).toMatchObject({ fin: 1 });
  expect([firstFinished, secondFinished]).toEqual([true, false]);
  expect(await second.evaluate(() => OBR.loadLifetime())).toMatchObject({ articles: 1 });
});

test('page edits reach the worker once, even if a reply is lost, and private activity stays out', async ({
  page, context, serviceWorker, extensionId,
}) => {
  // Forward the page's messages through a real extension tab. Keep its writable
  // storage shim, so a local fallback or replay is observable.
  await gotoArticle(page);
  const bridge = await openOptions(context, extensionId);
  let loseReply = false;
  await page.exposeFunction('relay', async (msg) => {
    const result = await bridge.evaluate((msg) => chrome.runtime.sendMessage(msg), msg);
    return loseReply ? null : result;
  });
  await page.evaluate((id) => {
    chrome.runtime = { id, sendMessage(msg, cb) { window.relay(msg).then(cb); } };
  }, extensionId);
  await page.addScriptTag({ path: CONTENT_FILES[0] });

  const addTime = () => page.evaluate(() => OBR.addReadingTime('article', 1000));
  expect(await addTime()).toBe(true);
  loseReply = true;
  expect(await addTime()).toBe(false);
  expect(await page.evaluate(() => OBR.markPositionFinished('article'))).toBe(false);
  loseReply = false;
  expect(await page.evaluate(() => OBR.markPositionFinished('article'))).toBe(false);
  expect(await serviceWorker.evaluate(() => OBR.loadLifetime())).toMatchObject({ articles: 1 });
  // The worker also checks the actual sender, even before the page gets its flag.
  const denied = await serviceWorker.evaluate(() => new Promise((resolve) => {
    handleMessage({ type: 'obr-storage-write', name: 'addReadingTime', args: ['article', 1000] },
      { tab: { incognito: true }, frameId: 0 }, resolve);
  }));
  expect(denied).toEqual({ value: false });
  await page.evaluate(() => { OBR._incognito = true; });
  expect(await addTime()).toBe(false);
  expect(await page.evaluate(() => OBR.saveSettings({ theme: 'dark' }))).toBe(true);
  expect(await page.evaluate(() => OBR.loadPositionEntry('article'))).toBeNull();
  expect(await serviceWorker.evaluate(() => OBR.loadPositionEntry('article'))).toMatchObject({ ms: 2000, fin: 1 });
  expect(await serviceWorker.evaluate(async () => (await OBR.loadSettings()).theme)).toBe('dark');
});

test('closing two tabs together claims a rating prompt only once', async ({ context, extensionId }) => {
  const first = await openOptions(context, extensionId);
  const second = await openOptions(context, extensionId);
  await first.evaluate(() => chrome.storage.local.set({ obr_usage: { opens: 10, days: 3 } }));
  const results = await Promise.all([first, second].map((tab) => tab.evaluate(() => {
    OBR._showEngageChip = () => {};
    return OBR._maybeEngageAsk();
  })));
  expect(results.sort()).toEqual([false, true]);
  expect(await first.evaluate(() => OBR.loadEngage())).toMatchObject({ asks: 1 });
});

test('a menu enable during a rule release checks the grant after the release', async ({ serviceWorker }) => {
  const released = await serviceWorker.evaluate(async () => {
    let held = true;
    globalThis.prompts = [];
    chrome.windows.create = (options, done) => {
      globalThis.prompts.push(options.url);
      done({ id: 1234 });
    };
    chrome.permissions.contains = (_, done) => done(held);
    chrome.permissions.remove = (_, done) => {
      // The old grant is still visible while Chrome is processing the removal.
      enableAutoOpen('again.test', { id: 1 });
      enableAutoOpen('closed.test', { id: 2 });
      queueMicrotask(() => {
        cancelPerms(2);
        held = false;
        done(true);
      });
    };
    return OBR.releaseRuleChange([{ match: 'again.test', mode: 'auto', auto: true }], []);
  });
  expect(released).toBe(true);
  await expect.poll(() => serviceWorker.evaluate(() => globalThis.prompts.length)).toBe(1);
  const [prompt] = await serviceWorker.evaluate(() => globalThis.prompts);
  expect((await promptAsk(serviceWorker, prompt)).host).toBe('again.test');
  expect(await serviceWorker.evaluate(async () => {
    await OBR._settingsWriteChain;
    return { checking: permChecks.size, waiting: permWaiters.size, rules: (await OBR.loadSettings()).siteRules };
  })).toEqual({ checking: 0, waiting: 1, rules: [] });
});
