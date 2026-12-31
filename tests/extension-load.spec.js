/* Confirms the extension actually loads in a real Chromium: the background
 * service worker registers and Chrome parses the manifest we ship. */

import { test, expect, promptAsk, seedPrompt } from './fixtures.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gotoArticle, injectReader, openReader, readState, ALL_FILES } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('background service worker registers with a valid extension id', async ({ extensionId }) => {
  expect(extensionId).toMatch(/^[a-p]{32}$/); // Chrome extension IDs are 32 chars, a-p
});

test('the SW importScripts settings.js — shared helpers are live in the worker', async ({ serviceWorker }) => {
  // background.js reuses settings.js (host normalization + the legacy sites→siteRules
  // migration) via importScripts. A wrong path would make the SW throw at load and never
  // register, so this both proves the import resolved AND that the shared helpers are usable
  // server-side (the context-menu "Always open this site as …" rule handler depends on them).
  const out = await serviceWorker.evaluate(() => ({
    hasNormalizeHost: typeof globalThis.OBR?.normalizeHost === 'function',
    hasUpsert: typeof globalThis.OBR?.upsertSiteRule === 'function',
    normalized: globalThis.OBR?.normalizeHost('https://WWW.Example.com/p?x=1'),
  }));
  expect(out.hasNormalizeHost).toBe(true);
  expect(out.hasUpsert).toBe(true);
  expect(out.normalized).toBe('example.com');
});

test('Chrome loads the shipped manifest (name + minimal install permissions)', async ({ page, extensionId }) => {
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  const manifest = JSON.parse(await page.locator('body').innerText());

  expect(manifest.manifest_version).toBe(3);
  expect(manifest.default_locale).toBe('en');
  // Name + summary are localized via _locales/*, so the raw manifest carries the
  // __MSG__ placeholder that Chrome resolves per locale at load.
  expect(manifest.name).toBe('__MSG_extName__');
  // Install asks for only the minimal set — nothing scary at install time.
  // (contextMenus adds the right-click "Open in Book Reader" surface; no install warning.)
  expect(manifest.permissions.sort()).toEqual(['activeTab', 'contextMenus', 'scripting', 'storage']);
  expect(manifest.host_permissions).toBeUndefined();
  // downloads + <all_urls> are OPTIONAL, requested on first image download.
  expect(manifest.optional_permissions).toEqual(['downloads']);
  expect(manifest.optional_host_permissions).toEqual(['<all_urls>']);
  // The only web page that can message the extension is the share landing page (site/read.html
  // asks "installed?"). Not a permission, so no install warning — but every origin added here
  // can talk to the worker, so it stays exactly this one.
  expect(manifest.externally_connectable).toEqual({ matches: ['https://openbook.peach-studio.com/*'] });
  // Auto-open ships with ZERO manifest delta: per-site origin requests ride the
  // optional <all_urls> above, registerContentScripts + persistAcrossSessions are
  // Chrome 96+ — a bump past 102 (once proposed off a wrong claim; 105 is Firefox's
  // milestone) would strand users for nothing.
  expect(manifest.minimum_chrome_version).toBe('102');

  // The resolved English (default-locale) store name lives in the messages catalog.
  // Assert the INVARIANTS, not the exact copy: the title is ASO-tuned and gets
  // rewritten whenever `npm run ranking` says a keyword is winnable, so pinning the
  // literal string only guarantees this test breaks on every marketing edit while
  // catching no bug. What must hold is that the catalog resolves at all (a broken
  // __MSG_extName__ ships an extension literally named "__MSG_extName__") and that
  // the name stays inside the store's hard 75-character limit.
  await page.goto(`chrome-extension://${extensionId}/_locales/en/messages.json`);
  const messages = JSON.parse(await page.locator('body').innerText());
  expect(messages.extName.message).toMatch(/^Open Book\b/);
  expect(messages.extName.message.length).toBeLessThanOrEqual(75);
  expect(messages.extSummary.message.length).toBeLessThanOrEqual(132);
});

// Regression: onInstalled and onStartup BOTH fire in one worker activation when Chrome
// applies an update while the browser is closed, so createMenus() can run twice back-to-back.
// The old fire-and-forget version queued both removeAll()s before either batch of creates,
// so the second batch collided on every id ("Cannot create item with duplicate id obr-open",
// ... — 8 unchecked lastErrors on the extension's error page).
test('racing createMenus() calls rebuild the menu without duplicate-id errors', async ({ serviceWorker }) => {
  const { builds, errs } = await serviceWorker.evaluate(async () => {
    // Drain the extension's own onInstalled build first, so the counts below are ours alone.
    await createMenus();

    // Segment creates into BUILDS instead of counting them globally. Each build starts with
    // removeAll and awaits every create (background.js `createMenus`), and the menuBuild chain
    // serializes builds — so a create can never be attributed to the wrong segment.
    // Counting globally was FLAKY: the drain above only settles builds queued so far, so under
    // parallel load the extension's OWN onStartup build lands inside this window and every
    // total reads 3 instead of 2. That extra build is just another racer, which is precisely
    // what the test is about — so measure the invariant that actually matters: every build
    // that completes creates the full set, and nothing collides, however many race.
    const builds = [], errs = [];
    const realCreate = chrome.contextMenus.create;
    const realRemoveAll = chrome.contextMenus.removeAll;
    chrome.contextMenus.removeAll = function (cb) {
      builds.push([]);                       // a build begins
      return realRemoveAll.call(chrome.contextMenus, cb);
    };
    chrome.contextMenus.create = function (props, cb) {
      return realCreate.call(chrome.contextMenus, props, () => {
        if (chrome.runtime.lastError) errs.push(chrome.runtime.lastError.message);
        else if (builds.length) builds[builds.length - 1].push(props.id);
        if (cb) cb();
      });
    };
    try {
      createMenus();        // onInstalled …
      await createMenus();  // … and onStartup, same task. The chain settles both.
    } finally {
      chrome.contextMenus.create = realCreate;
      chrome.contextMenus.removeAll = realRemoveAll;
    }
    return { builds, errs };
  });

  // Positive landmark FIRST: both racing builds ran to completion, each creating all 15
  // ALWAYS-present items. (The fresh test profile has no rules, so the state-scoped
  // "Current selection"/"Stop"/"Clear" rows aren't created here — that's the whole point of the
  // redesign, and it's covered by the state-aware test below.) Without this, a build that
  // silently created nothing would satisfy the no-errors assertion.
  const ids = ['obr-open', 'obr-open-auto', 'obr-open-text', 'obr-open-images',
    'obr-sep', 'obr-configure-default', 'obr-def-auto', 'obr-def-text', 'obr-def-images',
    'obr-sep2', 'obr-rule-auto', 'obr-rule-auto-url', 'obr-sep-opts', 'obr-report-page',
    'obr-open-options'];
  const sorted = (a) => a.slice().sort();
  const want = JSON.stringify(sorted(ids));
  const complete = builds.filter((b) => JSON.stringify(sorted(b)) === want);
  // Our two racing builds both ran to completion. A THIRD build may also appear (the
  // extension's own onStartup under load) and the LAST one may be truncated by un-patching
  // mid-flight — neither is a defect, so require at least two complete ones rather than an
  // exact count. Without this landmark, a build that silently created nothing would still
  // satisfy the no-errors assertion below.
  expect(complete.length,
    `complete builds (saw ${builds.length}, sizes ${JSON.stringify(builds.map((b) => b.length))})`)
    .toBeGreaterThanOrEqual(2);
  // No build invented an id outside the known set (a partial trailing build is a subset).
  builds.forEach((b, i) => b.forEach((id) => {
    expect(ids, `build ${i + 1} created unexpected id ${id}`).toContain(id);
  }));
  // …and the racing builds' creates collided with nothing (the bug: 8 duplicate-id errors).
  expect(errs).toEqual([]);
});

test('by default the SW holds no downloads/host access (opt-in only)', async ({ serviceWorker }) => {
  // The privacy-by-default posture: until the user grants the optional permissions
  // on first download, the SW has neither chrome.downloads nor cross-origin fetch.
  const caps = await serviceWorker.evaluate(async () => {
    const hasDownloads = typeof chrome?.downloads?.download === 'function';
    const containsDownloads = await chrome.permissions.contains({ permissions: ['downloads'] });
    const containsHost = await chrome.permissions.contains({ origins: ['<all_urls>'] });
    let fetchBlocked = false;
    try { await fetch('http://localhost:5099/pic.png'); } catch (e) { fetchBlocked = true; }
    return { hasDownloads, containsDownloads, containsHost, fetchBlocked };
  });
  expect(caps.containsDownloads).toBe(false); // optional permission not yet granted
  expect(caps.containsHost).toBe(false);      // optional host access not yet granted
  expect(caps.hasDownloads).toBe(false);      // chrome.downloads appears only after grant
  expect(caps.fetchBlocked).toBe(true);       // cross-origin fetch blocked without host access
});

test('syncSentinelRegistration tracks the auto rules: register, skip invalid globs, unregister', async ({ serviceWorker }) => {
  // Headless can't GRANT an origin, but registration itself is drivable: stub only the
  // grant check and exercise the real registerContentScripts round-trip in the real SW.
  const r = await serviceWorker.evaluate(async () => {
    const out = {};
    const realContains = chrome.permissions.contains;
    const realGet = chrome.storage.sync.get;
    chrome.permissions.contains = (_need, cb) => cb(true); // pretend the origins are granted
    try {
      await new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteRules: [
        { match: 'example.com', mode: 'text', auto: true },
        { match: 'ex*ample.com', mode: 'text', auto: true }, // originsForRule → [] — must not poison the batch
        { match: 'ex＊ample.test', mode: 'text', auto: true },
        { match: 'https://malformed.test/blog', mode: 'text', auto: true },
        { match: 'malformed.test:abc/blog', mode: 'text', auto: true },
        { match: '192.0.2.1/blog', mode: 'text', auto: true },
      ] } }, res));
      await syncSentinelRegistration();
      const regged = await chrome.scripting.getRegisteredContentScripts({ ids: ['obr-sentinel'] });
      out.matches = regged[0] && regged[0].matches.slice().sort();
      out.persist = regged[0] && regged[0].persistAcrossSessions;
      out.js = regged[0] && regged[0].js.map((p) => p.split('/').pop());

      const currentMatches = async () => (await chrome.scripting.getRegisteredContentScripts(
        { ids: ['obr-sentinel'] }))[0]?.matches.slice().sort();
      chrome.storage.sync.get = () => { throw new Error('Settings unavailable'); };
      await syncSentinelRegistration();
      out.thrownRead = await currentMatches();
      chrome.storage.sync.get = (_key, cb) => cb();
      await syncSentinelRegistration();
      out.emptyRead = await currentMatches();
      chrome.storage.sync.get = realGet;

      chrome.permissions.contains = () => { throw new Error('Grant check unavailable'); };
      await syncSentinelRegistration();
      out.thrownGrant = await currentMatches();
      chrome.permissions.contains = (_need, cb) => cb();
      await syncSentinelRegistration();
      out.emptyGrant = await currentMatches();

      // A valid empty settings read must unregister the sentinel.
      await chrome.storage.sync.remove('obr_settings');
      await syncSentinelRegistration();
      out.after = (await chrome.scripting.getRegisteredContentScripts({ ids: ['obr-sentinel'] })).length;
    } finally {
      chrome.storage.sync.get = realGet;
      chrome.permissions.contains = realContains;
    }
    return out;
  });
  expect(r.matches).toEqual(['*://192.0.2.1/*', '*://example.com/*', '*://www.example.com/*']);
  expect(r.persist).toBe(true); // survives browser restarts without re-registration
  expect(r.js).toEqual(['settings.js', 'sentinel.js']);
  for (const fault of ['thrownRead', 'emptyRead', 'thrownGrant', 'emptyGrant']) {
    expect(r[fault], fault).toEqual(r.matches);
  }
  expect(r.after).toBe(0);
});

test('the "Auto-open on this site" context item is created (real SW build)', async ({ serviceWorker }) => {
  // The exact item a user right-clicks to turn the feature on. Capture what createMenus()
  // actually creates in the LIVE service worker (there's no contextMenus "get all" API).
  const created = await serviceWorker.evaluate(async () => {
    const seen = [];
    const real = chrome.contextMenus.create;
    chrome.contextMenus.create = function (props, cb) {
      return real.call(chrome.contextMenus, props, () => { void chrome.runtime.lastError; seen.push({ id: props.id, title: props.title }); if (cb) cb(); });
    };
    try { await createMenus(); } finally { chrome.contextMenus.create = real; }
    return seen;
  });
  const auto = created.find((m) => m.id === 'obr-rule-auto');
  expect(auto, 'obr-rule-auto must be among the created menu items').toBeTruthy();
  expect(auto.title).toBe('Auto-open on this site'); // resolved i18n, not a blank/placeholder title

  const opts = created.find((m) => m.id === 'obr-open-options');
  expect(opts, 'the "Settings…" jump to the options page must be present').toBeTruthy();
  expect(opts.title).toBe('Settings…'); // resolved i18n
});

test('the menu is state-aware: Clear only where a rule exists, Stop only on auto sites', async ({ serviceWorker }) => {
  // The redesign: menu rows follow the SITE's saved rules via documentUrlPatterns (rebuilt
  // on rule changes), since Chrome can't morph the menu at click time without the `tabs`
  // permission. Seed two rules and capture what the REAL service worker builds.
  const created = await serviceWorker.evaluate(async () => {
    await new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteRules: [
      { match: 'ruled.com', mode: 'text' },              // a view rule, NOT auto
      { match: 'auto.com', mode: 'auto', auto: true },   // auto-open on
    ] } }, res));
    const seen = [];
    const real = chrome.contextMenus.create;
    chrome.contextMenus.create = function (props, cb) {
      return real.call(chrome.contextMenus, props, () => {
        void chrome.runtime.lastError;
        seen.push({ id: props.id, patterns: props.documentUrlPatterns || null });
        if (cb) cb();
      });
    };
    try { await createMenus(); } finally { chrome.contextMenus.create = real; }
    return seen;
  });
  const byId = (id) => created.find((m) => m.id === id);
  expect(byId('obr-rule-auto'), '"Auto-open" (turn-on) is always present').toBeTruthy();

  const clear = byId('obr-rule-clear');
  expect(clear, 'Clear appears once a whole-site rule exists').toBeTruthy();
  expect(clear.patterns.slice().sort())
    .toEqual(['*://auto.com/*', '*://ruled.com/*', '*://www.auto.com/*', '*://www.ruled.com/*']); // scoped to BOTH ruled sites

  const stop = byId('obr-rule-auto-stop');
  expect(stop, 'Stop appears only where auto-open is on').toBeTruthy();
  expect(stop.patterns.slice().sort()).toEqual(['*://auto.com/*', '*://www.auto.com/*']);
  expect(stop.patterns).not.toContain('*://ruled.com/*'); // NOT offered on the non-auto site
});

test('enabling auto-open (the menu-click path) writes the rule and registers the sentinel', async ({ serviceWorker }) => {
  // This is the whole "turn it on" flow the user drives from the context menu, run against
  // the REAL service worker: enableAutoOpen() upserts an auto rule and syncs registration.
  // Only the native permission PROMPT is unavailable headless, so we stub contains→granted
  // (the popup's job) and drive the rest for real.
  const r = await serviceWorker.evaluate(async () => {
    const realContains = chrome.permissions.contains;
    chrome.permissions.contains = (_need, cb) => cb(true); // as if the site origin were already granted
    try {
      await new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteRules: [] } }, res));
      enableAutoOpen('example.com', { id: 999999 }); // bogus tab id: injectSentinelNow just no-ops (caught)
      // enableAutoOpen is fire-and-forget AND lands its two effects — the stored rule and the
      // sentinel registration — as separate async steps. Poll until BOTH are in, or whichever
      // finishes second races the assertions below (observed: the rule present, registration
      // still empty, so `matches` came back undefined).
      let rule = null, regged = [];
      for (let i = 0; i < 40 && !(rule && regged.length); i++) {
        await new Promise((res) => setTimeout(res, 50));
        const s = await new Promise((res) => chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings || {})));
        rule = (s.siteRules || []).find((x) => x.match === 'example.com') || null;
        regged = await chrome.scripting.getRegisteredContentScripts({ ids: ['obr-sentinel'] });
      }
      return { rule, matches: regged[0] && regged[0].matches.slice().sort() };
    } finally {
      chrome.permissions.contains = realContains;
    }
  });
  expect(r.rule).toEqual({ match: 'example.com', mode: 'auto', auto: true }); // flagged in real storage
  expect(r.matches).toEqual(['*://example.com/*', '*://www.example.com/*']);  // sentinel registered for it
});


// LEAST PRIVILEGE for the ZIP fetch. The old code keyed off the message TYPE and always asked
// for <all_urls>, so downloading one album granted read access to every site — and that one
// broad grant then subsumed every per-site auto-open grant. The exact URLs are in the message,
// so the request is now derived from them.
test('permsFor derives ZIP origins from the actual image URLs, never <all_urls>', async ({ serviceWorker }) => {
  const r = await serviceWorker.evaluate(() => ({
    single: permsFor({ type: 'obr-fetch-bytes', urls: ['https://i.cdn.test/a/1.jpg'] }),
    // several images on one host collapse to ONE origin; two hosts give two
    multi: permsFor({ type: 'obr-fetch-bytes', urls: [
      'https://i.cdn.test/a/1.jpg', 'https://i.cdn.test/b/2.jpg', 'https://img.other.test/3.png',
    ] }),
    // a match pattern's host may NOT carry a port, so it is stripped; the path never appears
    port: permsFor({ type: 'obr-fetch-bytes', urls: ['http://host.test:8080/deep/path/x.png'] }),
    // data:/blob: need no host permission -> nothing to ask for -> no prompt at all
    dataOnly: permsFor({ type: 'obr-fetch-bytes', urls: ['data:image/png;base64,AAAA'] }),
    junk: permsFor({ type: 'obr-fetch-bytes', urls: ['not a url'] }),
    // a `*` in the host can't form a valid pattern, and ONE bad entry fails the whole request
    starHost: permsFor({ type: 'obr-fetch-bytes', urls: ['https://foo*bar.test/x.png'] }),
    // the single-file download path is unchanged: a plain `downloads` permission, no origins
    one: permsFor({ type: 'obr-download-one', url: 'https://x.test/a.png' }),
  }));
  // `*://host/*` — host granularity, BOTH schemes. Scheme-pinning looks narrower but breaks
  // the common case: an http image URL 301s to https and the SW fetch follows the redirect
  // straight out of its own grant.
  expect(r.single).toEqual({ origins: ['*://i.cdn.test/*'] });
  expect(r.multi).toEqual({ origins: ['*://i.cdn.test/*', '*://img.other.test/*'] });
  // Port stripped — a port-less pattern matches ANY port, and it keeps the shape identical to
  // originsForRule. (Not because Chrome rejects ports: contains() accepts `host:8080` patterns.)
  expect(r.port).toEqual({ origins: ['*://host.test/*'] });
  expect(r.dataOnly).toBeNull();
  expect(r.junk).toBeNull();
  // A `*` typed into a host is percent-encoded by the URL parser ('foo%2Abar.test'), so it
  // never reaches permsFor's wildcard guard and the pattern stays well-formed. Asserting the
  // OBSERVED behaviour, not the guard's premise.
  expect(r.starHost).toEqual({ origins: ['*://foo%2Abar.test/*'] });
  expect(r.one).toEqual({ permissions: ['downloads'] });
  // The regression that matters: no code path hands back the blanket grant on its own.
  const asked = JSON.stringify([r.single, r.multi, r.port]);
  expect(asked).not.toContain('<all_urls>');

  // Every generated pattern must be WELL-FORMED: permissions.contains validates its input
  // (it rejects e.g. a pathless 'http://host.test' with "Empty path"), and one invalid entry
  // sinks an entire permissions request. It does NOT police ports — 'http://h:8080/*' is
  // accepted here — so the port strip is about matching the documented match-pattern grammar
  // and staying consistent with originsForRule, not about dodging an API error.
  const wellFormed = await serviceWorker.evaluate(async (origins) => {
    const out = {};
    for (const o of origins) {
      out[o] = await new Promise((res) => {
        try {
          chrome.permissions.contains({ origins: [o] }, () => res(
            chrome.runtime.lastError ? chrome.runtime.lastError.message : 'ok'));
        } catch (e) { res('threw: ' + (e && e.message)); }
      });
    }
    return out;
  }, [...r.single.origins, ...r.multi.origins, ...r.port.origins, ...r.starHost.origins]);
  Object.entries(wellFormed).forEach(([pattern, verdict]) => {
    expect(verdict, `pattern ${pattern}`).toBe('ok');
  });
});


// stopAutoOpen is what the context menu, the reader's status pill AND the gallery's chip all go
// through (the in-page two relay via 'obr-stop-auto' because a content script cannot call
// permissions.remove). It must
// clear only the auto flag, keep the mode rule, and hand the site grant back.
test('stopAutoOpen clears the auto flag, keeps the mode, and releases the site grant', async ({ serviceWorker }) => {
  const out = await serviceWorker.evaluate(async () => {
    const removed = [];
    const realRemove = chrome.permissions.remove;
    chrome.permissions.remove = (need, cb) => { removed.push(need); if (cb) cb(true); };
    await new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteRules: [
      { match: 'stopme.test', mode: 'text', auto: true },
      { match: 'other.test', mode: 'auto', auto: true },
    ] } }, res));
    const ok = await new Promise((res) => stopAutoOpen('https://stopme.test/thread/1', res));
    const rules = await new Promise((res) =>
      chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings.siteRules)));
    chrome.permissions.remove = realRemove;
    return { ok, rules, removed };
  });
  expect(out.ok).toBe(true);
  // auto gone, mode kept — "stop automating" must not also forget "this site reads as text".
  expect(out.rules).toEqual([
    { match: 'stopme.test', mode: 'text' },
    { match: 'other.test', mode: 'auto', auto: true },
  ]);
  // …and only THAT site's origins are handed back; the untouched rule keeps its grant.
  expect(out.removed).toEqual([{ origins: ['*://stopme.test/*', '*://www.stopme.test/*'] }]);
});

// The context menu's "Clear rule" is setSiteRule(host, null). Deleting an auto-open rule must
// give its site access back, as unchecking or deleting it in Options does. The stub is a granted
// SET, so remove() and contains() agree on what is still held.
const withGrants = (serviceWorker, granted, rules, act) => serviceWorker.evaluate(async ({ granted, rules, act }) => {
  const held = new Set(granted);
  const real = { remove: chrome.permissions.remove, contains: chrome.permissions.contains };
  chrome.permissions.remove = (need, cb) => { (need.origins || []).forEach((o) => held.delete(o)); if (cb) cb(true); };
  chrome.permissions.contains = (need, cb) => cb((need.origins || []).every((o) => held.has(o)));
  try {
    await new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteRules: rules } }, res));
    const saved = await self[act.fn](...act.args);
    const left = await new Promise((res) =>
      chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings.siteRules)));
    return { saved, held: [...held].sort(), rules: left };
  } finally {
    chrome.permissions.remove = real.remove;
    chrome.permissions.contains = real.contains;
  }
}, { granted, rules, act });

test('Clear rule on an auto-open site hands its site access back', async ({ serviceWorker }) => {
  const out = await withGrants(serviceWorker,
    ['*://clearme.test/*', '*://www.clearme.test/*', '*://other.test/*', '*://www.other.test/*'],
    [{ match: 'clearme.test', mode: 'text', auto: true }, { match: 'other.test', mode: 'auto', auto: true }],
    { fn: 'setSiteRule', args: ['clearme.test', null] });
  expect(out.saved).toBe(true);
  expect(out.rules).toEqual([{ match: 'other.test', mode: 'auto', auto: true }]);
  expect(out.held).toEqual(['*://other.test/*', '*://www.other.test/*']); // the other rule keeps its own
});

test('Clear rule on a site that never auto-opened leaves the site\'s access alone', async ({ serviceWorker }) => {
  // No auto rule asked for this pair, so it belongs to something else (a ZIP download of the
  // site's images): a rule change has nothing of its own to give back.
  const out = await withGrants(serviceWorker,
    ['*://zip.test/*', '*://www.zip.test/*'],
    [{ match: 'zip.test', mode: 'images' }],
    { fn: 'setSiteRule', args: ['zip.test', null] });
  expect(out.saved).toBe(true);
  expect(out.rules).toEqual([]);
  expect(out.held).toEqual(['*://www.zip.test/*', '*://zip.test/*']);
});

test('Clear rule keeps the access another auto-open rule on the same host still needs', async ({ serviceWorker }) => {
  // Access is per host: shared.test/forum/* runs on the same pair the whole-site rule asked for.
  const out = await withGrants(serviceWorker,
    ['*://shared.test/*', '*://www.shared.test/*'],
    [{ match: 'shared.test', mode: 'text', auto: true }, { match: 'shared.test/forum/*', mode: 'text', auto: true }],
    { fn: 'setSiteRule', args: ['shared.test', null] });
  expect(out.saved).toBe(true);
  expect(out.rules).toEqual([{ match: 'shared.test/forum/*', mode: 'text', auto: true }]);
  expect(out.held).toEqual(['*://shared.test/*', '*://www.shared.test/*']);
});


// The two ways a trigger does NOTHING from the user's seat. Each also logs a console.warn, but
// that lands in a console no ordinary user opens — so without a badge a dead click is all they
// get, which is indistinguishable from a broken extension.
test('a blocked page gets a "!" badge + tooltip, and Chrome retires it on navigation', async ({ page, serviceWorker }) => {
  // Learn the tab id from the navigation itself. tabs.query({active, currentWindow}) hands
  // back a DIFFERENT tab here (the fixture's worker-wake page leaves another window focused),
  // and querying by URL needs the `tabs` permission this extension deliberately doesn't hold —
  // so the badge would land on a tab Playwright cannot navigate, and every assertion about what
  // a navigation does to it would be vacuous.
  await serviceWorker.evaluate(() => {
    globalThis.__navTab = null;
    chrome.tabs.onUpdated.addListener((id, info) => { if (info && info.status === 'loading') globalThis.__navTab = id; });
  });
  await page.goto('/');
  const tabId = await serviceWorker.evaluate(() => globalThis.__navTab);
  expect(tabId, 'the test must act on the tab Playwright drives').toBeTruthy();

  const shown = await serviceWorker.evaluate(async (id) => {
    await invokeReader(id, 'chrome://settings/', 'auto', {}); // the URL guard's early return
    return { text: await chrome.action.getBadgeText({ tabId: id }), title: await chrome.action.getTitle({ tabId: id }) };
  }, tabId);
  expect(shown.text).toBe('!');
  expect(shown.title).toContain("can't run on this page"); // the tooltip carries the message

  // The tooltip must resolve from the CATALOG, not from the English fallback baked into
  // background.js: the two strings are identical, so a typo'd key would read correctly here
  // while silently shipping English to the other seven locales. Resolve the key the code uses.
  const resolved = await serviceWorker.evaluate(() => ({
    blocked: chrome.i18n.getMessage(FAILURE_TEXT.blocked[0]),
    reload: chrome.i18n.getMessage(FAILURE_TEXT.reload[0]),
  }));
  expect(resolved.blocked).not.toBe('');
  expect(resolved.reload).not.toBe('');

  // The state expires on its own. background.js registers NO tabs.onUpdated listener to clear
  // it (that listener would wake the worker on every navigation in every tab); it relies on
  // Chrome dropping tab-specific badge text + title when the tab does a cross-document
  // navigation. That is the load-bearing assumption, so pin BOTH halves of it here.
  //   1. a same-document (SPA) navigation must NOT clear it — the diagnosis is still true…
  await page.evaluate(() => history.pushState({}, '', '/?spa=1'));
  await page.waitForTimeout(300);
  expect(await serviceWorker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)).toBe('!');
  //   2. …and a real navigation must, tooltip included.
  await page.goto('/article.html');
  await expect.poll(() => serviceWorker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)).toBe('');
  const title = await serviceWorker.evaluate((id) => chrome.action.getTitle({ tabId: id }), tabId);
  expect(title).not.toContain("can't run on this page");
  expect(title).not.toBe(''); // back to the extension's own tooltip, not a blank one

  // Auto-open has nobody waiting on a click, so it stays console-only.
  const auto = await serviceWorker.evaluate(async (id) => {
    await invokeReader(id, 'chrome://settings/', 'auto', { auto: true });
    return chrome.action.getBadgeText({ tabId: id });
  }, tabId);
  expect(auto).toBe('');
});

test('a page auto-open left closed gets a grey mark, a note once per site, and opens by hand', async ({ page, serviceWorker }) => {
  await serviceWorker.evaluate(() => {
    globalThis.__navTab = null;
    chrome.tabs.onUpdated.addListener((id, info) => { if (info && info.status === 'loading') globalThis.__navTab = id; });
  });
  await page.goto('/article.html');
  const tabId = await serviceWorker.evaluate(() => globalThis.__navTab);
  const out = await serviceWorker.evaluate(async (id) => {
    const tell = (url, msg, tab = {}) => new Promise((reply) => handleMessage(
      { type: 'obr-auto-skipped', pageKey: OBR._autoPageKey(new URL(url)), note: true, ...msg },
      { tab: { id, url, ...tab }, url, frameId: 0 }, reply));
    const icon = async () => [await chrome.action.getBadgeText({ tabId: id }), await chrome.action.getTitle({ tabId: id })];
    const A = 'https://one.test/a', out = {};
    out.start = await icon();
    out.stale = [await tell(A, { pageKey: 'https://one.test/b' }), await icon()];
    out.listPage = (await tell(A, { note: false })).first; // no note asked for, so none is used up
    // An incognito tab's sites are kept apart, until the last incognito window closes.
    const priv = async () => (await tell(A, {}, { incognito: true })).first;
    const windows = chrome.windows.getAll;
    out.priv = [await priv(), await priv()];
    chrome.windows.getAll = async () => [{ incognito: false }, { incognito: true }];
    await forgetPrivateSkips();
    out.priv.push(await priv());
    chrome.windows.getAll = async () => [{ incognito: false }];
    await forgetPrivateSkips();
    out.stored = await chrome.storage.session.get(null);
    out.priv.push(await priv());
    chrome.windows.getAll = windows;
    out.wired = chrome.windows.onRemoved.hasListener(forgetPrivateSkips);
    out.both = (await Promise.all([tell(A), tell('https://www.one.test/c')])).map((r) => r.first);
    out.other = (await tell('https://two.test/')).first;
    out.marked = await icon();
    await tell(A, { off: true });
    out.off = await icon();
    await tell(A);
    await chrome.action.setTitle({ tabId: id, title: 'the same, in the language before a switch' });
    await tell(A, { off: true });
    out.offOtherLanguage = await icon();
    await tell(A);
    await invokeReader(id, 'chrome://settings/', 'auto', { auto: true }); // any open clears it; this one paints nothing of its own
    out.opened = await icon();
    // An open by hand on a page that takes the reader: its working badge must not hide the mark from the clearing.
    await tell(A);
    const exec = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async () => [{ result: { engine: true, ctxAlive: true, did: 'dispatched' } }];
    try { await invokeReader(id, A, 'auto', {}); } finally { chrome.scripting.executeScript = exec; }
    out.byHand = await icon();
    // Another state's badge is not this one's to clear.
    await invokeReader(id, 'chrome://settings/', 'auto', {});
    await tell(A, { off: true });
    out.failure = (await icon())[0];
    // Open anyway is a click on the icon: the pick between the modes is the engine's.
    const calls = [];
    invokeReader = async (...a) => { calls.push(a); };
    await tell(A, { type: 'obr-open-skipped' });
    await tell(A, { type: 'obr-open-skipped', pageKey: 'https://one.test/b' });
    out.calls = calls.map(([, url, mode, opts]) => [url, mode, !!opts.auto]);
    out.catalog = chrome.i18n.getMessage('actionSkipped');
    return out;
  }, tabId);
  expect(out.start[0]).toBe('');
  expect(out.stale).toEqual([{ ok: false, why: 'the address changed meanwhile' }, out.start]);
  expect(out.listPage).toBe(false);
  expect(out.priv).toEqual([true, false, false, true]);
  expect(out.stored).toEqual({}); // nothing of it outlives the window
  expect(out.wired).toBe(true);
  expect(out.both.sort()).toEqual([false, true]); // two tabs of one site at once: one note
  expect(out.other).toBe(true);
  expect(out.marked).toEqual(['\u2013', out.catalog]);
  expect(out.off).toEqual(out.start);
  expect(out.offOtherLanguage).toEqual(out.start);
  expect(out.opened).toEqual(out.start);
  expect(out.byHand).toEqual(out.start);
  expect(out.failure).toBe('!');
  expect(out.calls).toEqual([['https://one.test/a', 'auto', false]]);
});

test('a blocked page also arms a per-tab popup, and navigation disarms it', async ({ page, serviceWorker }) => {
  await serviceWorker.evaluate(() => {
    globalThis.__navTab = null;
    chrome.tabs.onUpdated.addListener((id, info) => { if (info && info.status === 'loading') globalThis.__navTab = id; });
  });
  await page.goto('/');
  const tabId = await serviceWorker.evaluate(() => globalThis.__navTab);

  const armed = await serviceWorker.evaluate(async (id) => {
    // Suppress the once-per-profile explainer TAB so this test measures the popup alone.
    await chrome.storage.local.set({ obr_blocked_seen: 1 });
    await invokeReader(id, 'chrome://settings/', 'auto', {});
    return { tab: await chrome.action.getPopup({ tabId: id }), global: await chrome.action.getPopup({}) };
  }, tabId);
  expect(armed.tab).toMatch(/src\/blocked\.html$/); // the click now has an answer…
  expect(armed.global).toBe('');                    // …on THIS tab only

  // THE load-bearing assumption. A per-tab popup suppresses action.onClicked for that tab, so if
  // Chrome ever stopped clearing it on navigation, this tab would keep the popup after moving to
  // a real article and the icon would never open the reader there again. Same lifecycle as the
  // badge, which is why no listener of ours cleans it up.
  await page.goto('/article.html');
  await expect.poll(() => serviceWorker.evaluate((id) => chrome.action.getPopup({ tabId: id }), tabId)).toBe('');
});

test('a SOFT block (a normal URL that would not inject) offers Report; a real chrome:// page does not', async ({ page, serviceWorker }) => {
  // `blocked` has two sources: the restricted-scheme guard, and the catch-all around a failed
  // injection. The second fires on ordinary pages too, and THAT is a fault worth hearing about —
  // so the popup carries a Report link exactly there, and stays a plain explanation on a page
  // the browser genuinely blocks. The scheme test is the only thing separating them.
  await serviceWorker.evaluate(() => {
    globalThis.__navTab = null;
    chrome.tabs.onUpdated.addListener((id, info) => { if (info && info.status === 'loading') globalThis.__navTab = id; });
  });
  await page.goto('/');
  const tabId = await serviceWorker.evaluate(() => globalThis.__navTab);

  const popups = await serviceWorker.evaluate(async (id) => {
    await chrome.storage.local.set({ obr_blocked_seen: 1 }); // suppress the once-per-profile tab
    const real = chrome.scripting.executeScript;
    const get = () => chrome.action.getPopup({ tabId: id });
    // Hard: the URL guard short-circuits before any injection is attempted.
    await invokeReader(id, 'chrome://settings/', 'auto', {});
    const hard = await get();
    // Hard with no URL at all — how a restricted tab looks to a worker holding no host access.
    chrome.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page'); };
    try {
      await invokeReader(id, '', 'auto', {});
      const blind = await get();
      // Soft: a perfectly ordinary article URL whose injection blew up anyway.
      await invokeReader(id, 'https://news.test/story/7?utm=x#frag', 'auto', {});
      return { hard, blind, soft: await get() };
    } finally { chrome.scripting.executeScript = real; }
  }, tabId);

  expect(popups.hard).toMatch(/src\/blocked\.html$/);   // a Chrome rule — nothing to report
  expect(popups.blind).toMatch(/src\/blocked\.html$/);  // unknown URL is treated as restricted
  expect(popups.soft).toContain('src/blocked.html?soft=1&u=');
  // The page URL rides in the popup's own query string so it survives the worker being evicted —
  // already stripped to origin+pathname, since the report throws the rest away regardless.
  expect(decodeURIComponent(popups.soft.split('&u=')[1])).toBe('https://news.test/story/7');
});

test('auto-open and Stop follow the live tab route when the sender still names the first page', async ({ serviceWorker }) => {
  const out = await serviceWorker.evaluate(async () => {
    const original = 'https://site.test/stories/one';
    const current = 'https://site.test/photos/two?album=2';
    const sender = { url: original, frameId: 0, documentId: 'doc', tab: { id: 1, url: current + '#photo' } };
    const send = (msg) => new Promise((reply) => handleMessage(msg, sender, reply));
    const open = (mode, pageKey) => send({ type: 'obr-auto-open', mode, pageKey });
    const calls = [];
    invokeReader = (id, url, mode, opts) => calls.push({ id, url, mode, documentId: opts.documentId });
    await chrome.storage.sync.set({ obr_settings: { siteRules: [
      { match: 'site.test/stories/*', mode: 'text', auto: true },
      { match: 'site.test/photos/*', mode: 'images', auto: true },
    ] } });
    const stale = await open('text', original);
    const wrongMode = await open('text', current);
    const wrongQuery = await open('images', current + '0');
    const fresh = await open('images', current);
    const stop = await send({ type: 'obr-stop-auto' });
    return { stale, wrongMode, wrongQuery, fresh, calls, stop, rules: (await OBR.loadSettings()).siteRules };
  });
  expect(out).toEqual({
    stale: { ok: false, why: 'the address changed meanwhile' },
    wrongMode: { ok: false, why: 'no auto-open rule allows this mode here now' },
    wrongQuery: { ok: false, why: 'the address changed meanwhile' },
    fresh: { ok: true }, stop: { ok: true },
    calls: [{ id: 1, url: 'https://site.test/photos/two?album=2#photo', mode: 'images', documentId: 'doc' }],
    rules: [
      { match: 'site.test/stories/*', mode: 'text', auto: true },
      { match: 'site.test/photos/*', mode: 'images' },
    ],
  });
});

test('sentinel dispatch stays on the original document and route; shared and manual opens stay independent', async ({ serviceWorker, page }) => {
  await gotoArticle(page);
  await injectReader(page);
  const calls = await serviceWorker.evaluate(async (url) => {
    const real = chrome.scripting.executeScript;
    const seen = [];
    chrome.scripting.executeScript = async (inj) => {
      seen.push({ target: inj.target, args: inj.args, src: inj.func?.toString() });
      if (!inj.args) return [{ result: { engine: true, ctxAlive: true } }];
      return [{ result: { did: 'dispatched' } }];
    };
    try {
      await invokeReader(1, url, 'text', { auto: true, documentId: 'sentinel-document' });
      await invokeReader(1, url, 'text', { auto: true, trigger: 'shared' });
      await invokeReader(1, url, 'text');
    } finally { chrome.scripting.executeScript = real; }
    return seen;
  }, page.url());
  expect(calls.slice(0, 2).map((call) => call.target)).toEqual([
    { tabId: 1, documentIds: ['sentinel-document'] },
    { tabId: 1, documentIds: ['sentinel-document'] },
  ]);
  const [sentinel, shared, manual] = calls.filter((call) => call.args);
  const run = (call, route, suppress = false) => page.evaluate(({ src, args, route, suppress }) => {
    history.replaceState(null, '', route);
    if (suppress) OBR._autoSuppress();
    const opened = [];
    OBR.open = (opts) => opened.push(opts.trigger);
    OBR.openWhenReady = (opts) => opened.push('when ready: ' + opts.trigger);
    OBR.toggle = () => opened.push('toggle');
    new Function('return (' + src + ')')()(...args);
    return opened;
  }, { ...call, route, suppress });
  const { pathname } = new URL(page.url());
  expect(await run(sentinel, pathname + '#section')).toEqual(['auto']);
  expect(await run(sentinel, pathname + '?page=2')).toEqual([]);
  expect(await run(sentinel, '/another-story.html')).toEqual([]);
  expect(await run(sentinel, pathname, true)).toEqual([]);
  expect(await run(shared, pathname)).toEqual(['when ready: shared']);
  expect(await run(manual, pathname)).toEqual(['toggle']);
});

// The working badge is up until the page call ends, and an open can be slow after injection is done
// (storage, a very long article). So the call must end when the reader is on screen, not when the
// open has merely started: otherwise the badge goes and nothing shows that the click was heard.
// The functions are captured from the real invokeReader and run against the real engines.
test('the page call of a click ends once the reader or the gallery is on screen, however slow the open', async ({ serviceWorker, page }) => {
  const calls = await serviceWorker.evaluate(async () => {
    const real = chrome.scripting.executeScript;
    const seen = [];
    let badgeAtDispatch = null;
    chrome.scripting.executeScript = async (inj) => {
      if (!inj.args) return [{ result: { engine: true, ctxAlive: true } }]; // the probe: a live engine
      seen.push({ args: inj.args, src: inj.func.toString() });
      await new Promise((r) => setTimeout(r, BADGE_DELAY_MS + 250)); // a page call slower than the badge's delay
      badgeAtDispatch = await chrome.action.getBadgeText({ tabId: inj.target.tabId });
      return [{ result: { did: 'dispatched' } }];
    };
    const [tab] = await chrome.tabs.query({ active: true });
    const badges = [];
    try {
      for (const mode of ['text', 'images', 'auto']) {
        await invokeReader(tab.id, 'https://news.test/story/7', mode, {});
        badges.push([badgeAtDispatch, await chrome.action.getBadgeText({ tabId: tab.id })]);
      }
    } finally { chrome.scripting.executeScript = real; }
    return { seen, badges };
  });
  expect(calls.badges).toEqual([['...', ''], ['...', ''], ['...', '']]); // up while the call runs, then gone

  for (const [i, host] of [[0, 'obr-host'], [1, 'obr-gallery-host'], [2, 'obr-host']]) {
    await gotoArticle(page);
    for (const file of ALL_FILES) await page.addScriptTag({ path: file });
    const r = await page.evaluate(async ({ src, args, host }) => {
      const load = OBR.loadSettings;
      OBR.loadSettings = () => new Promise((res) => setTimeout(() => res(load()), 700));
      const t0 = performance.now();
      // eslint-disable-next-line no-new-func
      const out = await new Function('return (' + src + ')')()(...args);
      const el = document.getElementById(host);
      return { did: out.did, waited: performance.now() - t0 >= 700, shown: !!el && getComputedStyle(el).display !== 'none' };
    }, { ...calls.seen[i], host });
    expect(r).toEqual({ did: 'dispatched', waited: true, shown: true });
    if (host === 'obr-host') expect((await readState(page)).indicator).toContain('pages'); // laid out, not only shown
  }
});

// Nobody clicked for these, so there is no badge to keep up and nothing to wait for.
test('the page call of an auto-open or a shared link does not wait for the open', async ({ serviceWorker, page }) => {
  await gotoArticle(page);
  const seen = await serviceWorker.evaluate(async (url) => {
    const real = chrome.scripting.executeScript;
    const seen = [];
    chrome.scripting.executeScript = async (inj) => {
      if (!inj.args) return [{ result: { engine: true, ctxAlive: true } }];
      seen.push({ args: inj.args, src: inj.func.toString() });
      return [{ result: { did: 'dispatched' } }];
    };
    const [tab] = await chrome.tabs.query({ active: true });
    try {
      await invokeReader(tab.id, url, 'text', { auto: true });
      await invokeReader(tab.id, url, 'images', { auto: true });
      await invokeReader(tab.id, url, 'text', { auto: true, trigger: 'shared' });
    } finally { chrome.scripting.executeScript = real; }
    return seen;
  }, page.url());
  for (const call of seen) {
    await gotoArticle(page);
    for (const file of ALL_FILES) await page.addScriptTag({ path: file });
    expect(await page.evaluate(async ({ src, args }) => {
      let release;
      const load = OBR.loadSettings, held = new Promise((r) => { release = r; });
      OBR.loadSettings = () => held.then(load);
      // eslint-disable-next-line no-new-func
      const out = await new Function('return (' + src + ')')()(...args);
      release();
      return out.did;
    }, call)).toBe('dispatched');
  }
});

// A page kept for the Back button is frozen, not gone: a call still waiting there would hold the badge of
// the page that came after it.
test('the page call of a click ends when the page is left, open or not', async ({ serviceWorker, page }) => {
  await gotoArticle(page);
  const call = await serviceWorker.evaluate(async () => {
    const real = chrome.scripting.executeScript;
    let seen;
    chrome.scripting.executeScript = async (inj) => {
      if (inj.args) seen = { args: inj.args, src: inj.func.toString() };
      return [{ result: { engine: true, ctxAlive: true, did: 'dispatched' } }];
    };
    const [tab] = await chrome.tabs.query({ active: true });
    try { await invokeReader(tab.id, 'https://news.test/story/7', 'text', {}); } finally { chrome.scripting.executeScript = real; }
    return seen;
  });
  for (const file of ALL_FILES) await page.addScriptTag({ path: file });
  expect(await page.evaluate(async ({ src, args }) => {
    OBR.loadSettings = () => new Promise(() => {}); // an open that never ends
    // eslint-disable-next-line no-new-func
    const ended = new Function('return (' + src + ')')()(...args).then(() => 'ended');
    const soon = () => Promise.race([ended, new Promise((r) => setTimeout(() => r('waiting'), 400))]);
    const before = await soon();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    return [before, await soon()];
  }, call)).toEqual(['waiting', 'ended']);
});

// Other calls come and go while a click's open is under way. Its badge ends with it, not with them, and the
// grey mark of a page left closed is not drawn over an open that is on its way.
test('the working badge stays up until its own click is answered', async ({ serviceWorker, page }) => {
  await page.goto('/');
  const out = await serviceWorker.evaluate(async () => {
    const url = 'https://news.test/story/7', real = chrome.scripting.executeScript;
    const [{ id }] = await chrome.tabs.query({ active: true });
    const ends = []; // one per click still opening
    chrome.scripting.executeScript = (inj) => {
      if (!inj.args) return Promise.resolve([{ result: { engine: true, ctxAlive: true } }]);
      const done = [{ result: { did: 'dispatched' } }];
      return inj.args[1] ? Promise.resolve(done) : new Promise((r) => ends.push(() => r(done))); // args[1]: auto
    };
    const icon = async () => [await chrome.action.getBadgeText({ tabId: id }), await chrome.action.getTitle({ tabId: id }) === OBR.t('actionTitle')];
    const later = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {};
    try {
      const first = invokeReader(id, url, 'auto', {});
      await later(BADGE_DELAY_MS + 150);
      out.click = await icon();
      await invokeReader(id, url, 'text', { auto: true });
      out.afterAuto = await icon();
      out.refused = await showSkipped(id);
      out.afterSkipped = await icon();
      const second = invokeReader(id, url, 'images', {});
      await later(BADGE_DELAY_MS + 150);
      ends[0]();
      await first;
      out.firstDone = await icon();
      ends[1]();
      await second;
      out.bothDone = await icon();
      await showSkipped(id);
      out.markDrawn = (await icon())[0];
    } finally { chrome.scripting.executeScript = real; }
    return out;
  });
  expect(out).toEqual({ click: ['...', true], afterAuto: ['...', true], refused: false, afterSkipped: ['...', true],
    firstDone: ['...', true], bothDone: ['', true], markDrawn: '\u2013' });
});

// The page call lasts as long as the open does, so the page can go away under it: the tab moved on or
// closed. That is not a page we cannot run on, and saying so would mark the page they went to.
test('leaving the page while the reader is still opening is not reported as a page we cannot open', async ({ serviceWorker, page }) => {
  await page.goto('/');
  const after = await serviceWorker.evaluate(async () => {
    const real = chrome.scripting.executeScript;
    const [tab] = await chrome.tabs.query({ active: true });
    chrome.scripting.executeScript = async (inj) => {
      if (inj.args) throw new Error('Frame with ID 0 was removed.');
      return [{ result: { engine: true, ctxAlive: true } }];
    };
    try {
      await invokeReader(tab.id, 'https://news.test/story/7', 'auto', {});
      return { popup: await chrome.action.getPopup({ tabId: tab.id }), badge: await chrome.action.getBadgeText({ tabId: tab.id }) };
    } finally { chrome.scripting.executeScript = real; }
  });
  expect(after).toEqual({ popup: '', badge: '' });
});

test('isHardBlock covers what blocked.html actually claims, not just the URL scheme', async ({ serviceWorker }) => {
  // The popup's bullet list names the Web Store and local files as browser rules. A classifier
  // that reads only the scheme calls both "a normal page" one line below that list and asks for
  // a report about something no release can change. These are the cases that discrepancy hides.
  const got = await serviceWorker.evaluate(() => [
    'chrome://settings/', 'https://chromewebstore.google.com/detail/x',
    'https://chrome.google.com/webstore/detail/x', 'file:///Users/me/a.pdf',
    'https://example.com/paper.pdf', 'devtools://devtools/bundled/x.html',
    'data:text/html,<p>x</p>', 'blob:https://x.com/a', '',
    'https://news.test/story/7',           // the one that SHOULD offer Report
  ].map((u) => [u, isHardBlock(u)]));
  const hard = got.filter(([, h]) => h).map(([u]) => u);
  const soft = got.filter(([, h]) => !h).map(([u]) => u);
  expect(soft).toEqual(['https://news.test/story/7']); // exactly one, and it is a real article URL
  expect(hard).toHaveLength(9);                        // positive landmark: nothing silently dropped
});

test('a report never carries a local path — origin+pathname is not a strip on an opaque origin', async ({ serviceWorker }) => {
  // Chrome reports `new URL('file:///Users/me/tax.pdf').origin` as "file://" and the pathname as
  // the whole local path, so the documented "stripped to origin+pathname" guarantee inverts into
  // mailing someone their own filesystem. Same shape for data: (the entire payload). This runs in
  // a REAL service worker on purpose: Node reports that origin as "null" instead, so a check
  // written against Node's value passes in a unit harness and still leaks in the browser.
  const built = await serviceWorker.evaluate(() => [
    'file:///Users/me/Documents/tax-return.pdf', 'data:text/html,<p>private note</p>',
    'blob:https://x.com/abc', 'https://news.test/story/7?utm=x#frag',
  ].map((u) => OBR._buildReportMeta({ source: 't', mode: 'none', pageUrl: u }).pageUrl));
  expect(built).toEqual(['(local file)', '(data URL)', '(blob URL)', 'https://news.test/story/7']);
  expect(built.join(' ')).not.toContain('tax-return');  // the assertion that matters
  expect(built.join(' ')).not.toContain('private note');
});

test('invokeReader stamps the uninstall survey with the page — never incognito, never a query, not without the flag', async ({ serviceWorker, page }) => {
  // Driven through invokeReader, the one path every trigger shares. Each trigger listener passes
  // { incognito: tab.incognito }; one that stopped passing it would stamp nothing (fail closed),
  // which this test does not see — it pins the stamp rule, not the listeners' wiring.
  await serviceWorker.evaluate(() => {
    globalThis.__navTab = null;
    chrome.tabs.onUpdated.addListener((id, info) => { if (info && info.status === 'loading') globalThis.__navTab = id; });
  });
  await page.goto('/');
  const tabId = await serviceWorker.evaluate(() => globalThis.__navTab);
  expect(tabId).toBeTruthy();

  const stamps = await serviceWorker.evaluate(async (id) => {
    await chrome.storage.local.set({ obr_blocked_seen: 1 }); // suppress the once-per-profile tab
    const seen = [];
    const realSet = chrome.runtime.setUninstallURL;
    const realExec = chrome.scripting.executeScript;
    chrome.runtime.setUninstallURL = async (u) => { seen.push(u); };
    chrome.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page'); };
    try {
      await invokeReader(id, 'https://news.test/story/7?session=abc#frag', 'auto', { incognito: false });
      await invokeReader(id, 'https://private.test/secret-article', 'text', { incognito: true });
      await invokeReader(id, 'https://unflagged.test/page', 'auto', {}); // a caller that forgot the flag
      await invokeReader(id, 'chrome://settings/', 'auto', { incognito: false });
      await invokeReader(id, 'file:///Users/me/notes.html', 'auto', { incognito: false });
      await invokeReader(id, 'https://long.test/' + 'a'.repeat(1200), 'images', { incognito: false });
    } finally {
      chrome.runtime.setUninstallURL = realSet;
      chrome.scripting.executeScript = realExec;
    }
    return seen;
  }, tabId);

  const SURVEY = 'https://openbook.peach-studio.com/uninstall.html#url=';
  expect(stamps).toEqual([
    SURVEY + 'https%3A%2F%2Fnews.test%2Fstory%2F7', // query + fragment stripped
    SURVEY + 'https%3A%2F%2Flong.test%2F',          // over Chrome's 1023-char cap → origin only
  ]);
  expect(stamps.join(' ')).not.toContain('private.test');   // the incognito read left no trace
  expect(stamps.join(' ')).not.toContain('unflagged.test'); // no flag means no stamp: fails closed
});

test('an extension update keeps the survey page stamp on the current base; install and an empty store stay bare', async ({ serviceWorker }) => {
  const seen = await serviceWorker.evaluate(async () => {
    const out = [];
    const realSet = chrome.runtime.setUninstallURL;
    chrome.runtime.setUninstallURL = async (u) => { out.push(u); };
    try {
      await chrome.storage.local.remove('obr_uninstall_stamp');
      await restoreUninstallSurvey('update');                  // nothing saved yet → bare
      stampUninstallSurvey('https://news.test/story/7?x=1', false);
      await new Promise((r) => setTimeout(r, 50));             // let the storage write land
      await restoreUninstallSurvey('update');                  // stamp carried over
      await restoreUninstallSurvey('install');                 // install never carries one
    } finally {
      chrome.runtime.setUninstallURL = realSet;
      await chrome.storage.local.remove('obr_uninstall_stamp');
    }
    return out;
  });
  const BASE = 'https://openbook.peach-studio.com/uninstall.html';
  const PAGE = BASE + '#url=https%3A%2F%2Fnews.test%2Fstory%2F7';
  expect(seen).toEqual([BASE, PAGE, PAGE, BASE]);
});

test('the report path survives a page the reader cannot draw on: menu item + worker-built meta', async ({ context, serviceWorker }) => {
  // Every ⚠ Report button lives inside an overlay, so the failures worth reporting are exactly
  // the ones that hide it. This entry point runs entirely in the worker — no content script.
  const created = await serviceWorker.evaluate(async () => {
    const seen = [];
    const real = chrome.contextMenus.create;
    chrome.contextMenus.create = function (props, cb) {
      return real.call(chrome.contextMenus, props, () => { void chrome.runtime.lastError; seen.push({ id: props.id, title: props.title }); if (cb) cb(); });
    };
    try { await createMenus(); } finally { chrome.contextMenus.create = real; }
    return seen;
  });
  const item = created.find((m) => m.id === 'obr-report-page');
  expect(item, 'the report entry must be in the menu').toBeTruthy();
  expect(item.title).toBe('Report that this page doesn’t work…'); // resolved i18n, not a raw key
  expect(await serviceWorker.evaluate(() => OBR._menuAction('obr-report-page'))).toEqual({ do: 'report' });

  // …and it opens the bundled report page carrying the PAGE's url. Inside the worker `location`
  // is the worker's own chrome-extension:// URL, so the url has to be passed in explicitly —
  // this asserts the built meta, which is the whole value of the entry point.
  const opening = context.waitForEvent('page', (p) => p.url().includes('/src/report.html'));
  await serviceWorker.evaluate(() => openReportPage({ source: 'context-menu', mode: 'none', pageUrl: 'https://news.test/story/7?utm=x#frag' }));
  const report = await opening;
  await expect(report.locator('#diag')).toContainText('"pageUrl"');
  const meta = JSON.parse(await report.locator('#diag').textContent());
  // Chrome keeps the tab's address in the browsing history, so it must not name the page, and the
  // copy in memory goes once it is read.
  expect(decodeURIComponent(report.url())).not.toContain('news.test');
  await expect.poll(() => serviceWorker.evaluate(async () => Object.keys(await chrome.storage.session.get(null))
    .filter((k) => k.startsWith(OBR.REPORT_PREFIX)))).toEqual([]);
  expect(meta.reportSource).toBe('context-menu');
  expect(meta.app).toBe('open-book-reader');
  expect(meta.version).toMatch(/^\d+\.\d+\.\d+$/);
  // Query + fragment stripped, exactly as the in-page path strips them: a session token must
  // not reach the draft even though the user reviews it before sending.
  expect(meta.pageUrl).toBe('https://news.test/story/7');
});

// The worker half of the full-screen button in the browser's OWN full screen (the page half is in
// gallery.spec.js): the sender's window is read through the real chrome.windows, and leaving
// takes the state the page saw before full screen, since 'normal' would un-maximize the window.
test('obr-window reads the sender window and leaves full screen to the state it had before', async ({ page, extensionId }) => {
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  const setWin = async (windowState) => {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState } });
    await expect.poll(async () => (await cdp.send('Browser.getWindowBounds', { windowId })).bounds.windowState).toBe(windowState);
  };
  const ask = (m) => page.evaluate((m) => new Promise((r) => chrome.runtime.sendMessage(m, r)), m);
  const leave = (restore) => ask({ type: 'obr-window', exitFullscreen: true, restore });

  await setWin('maximized');
  expect(await ask({ type: 'obr-window' })).toEqual({ state: 'maximized' });
  expect(await leave('normal')).toEqual({ state: 'maximized' }); // not in full screen: nothing changes
  await setWin('fullscreen');
  expect(await ask({ type: 'obr-window' })).toEqual({ state: 'fullscreen' });
  expect(await leave('maximized')).toEqual({ state: 'maximized' });
  await setWin('normal');
  await setWin('fullscreen');
  expect(await leave('normal')).toEqual({ state: 'normal' });
});

test('an orphaned engine gets the "reload this page" state, not another dead click', async ({ page, serviceWorker }) => {
  await page.goto('/');
  const out = await serviceWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const real = chrome.scripting.executeScript;
    // Content scripts surviving a previous extension instance can't be staged headlessly, so
    // stub the page PROBE to report what that state looks like — engine loaded, extension
    // context dead. Everything after the probe (skip injection, dispatch into a corpse) is the
    // real code path, and it is exactly the silent no-op the user cannot diagnose unaided.
    chrome.scripting.executeScript = async () => [{ result: { engine: true, gallery: false, ctxAlive: false, reader: null, gal: null } }];
    try {
      await invokeReader(tab.id, 'http://localhost:5099/article.html', 'auto', {});
    } finally { chrome.scripting.executeScript = real; }
    return { text: await chrome.action.getBadgeText({ tabId: tab.id }), title: await chrome.action.getTitle({ tabId: tab.id }) };
  });
  expect(out.text).toBe('!');
  expect(out.title).toContain('Reload this page');
});

test('core settings: enabling auto-open preserves an open reader’s incognito protection', async ({ page, serviceWorker }) => {
  await gotoArticle(page);
  await injectReader(page);
  await page.evaluate(() => { OBR._incognito = true; });
  await openReader(page);
  expect(await page.evaluate(() => OBR._diagReader().active)).toBe(true);

  // Replay the worker's actual injection instructions in the harness's page world. Only
  // Chrome's scripting boundary is replaced: the injected files and sentinel run unchanged.
  const injections = await serviceWorker.evaluate(async () => {
    const instructions = [];
    const real = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async (spec) => {
      instructions.push(spec.files ? { files: spec.files } : { func: spec.func.toString(), args: spec.args || [] });
      return [];
    };
    try { await injectSentinelNow(1); } finally { chrome.scripting.executeScript = real; }
    return instructions;
  });
  await page.evaluate(() => {
    window.__workerMessages = [];
    chrome.runtime = { sendMessage(msg, cb) { window.__workerMessages.push(msg); if (cb) cb(); } };
  });
  for (const instruction of injections) {
    if (instruction.files) {
      for (const file of instruction.files) await page.addScriptTag({ path: path.join(ROOT, file) });
    } else {
      await page.evaluate(({ func, args }) => (0, eval)('(' + func + ')')(...args), instruction);
    }
  }
  await expect.poll(() => page.evaluate(() => OBR._sentinelState?.outcome)).toBe('overlay-open');
  expect(await page.evaluate(() => window.__workerMessages)).toEqual([]);
  expect(await page.evaluate(() => OBR._incognito)).toBe(true);

  await page.keyboard.press('End');
  await page.evaluate(() => OBR.close());
  const stored = await page.evaluate(() => new Promise((resolve) => chrome.storage.local.get(
    ['obr_positions', 'obr_lifetime', 'obr_usage'], resolve)));
  expect(stored).toEqual({});
  expect(await page.evaluate(() => OBR.saveSettings({ theme: 'dark' }))).toBe(true);
});

test('core settings: overlapping worker rule and preference writes retain every change', async ({ serviceWorker }) => {
  const out = await serviceWorker.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: { fontSize: 18 } }, resolve));
    const realGet = chrome.storage.sync.get;
    chrome.storage.sync.get = function (keys, callback) {
      return realGet.call(this, keys, (data) => setTimeout(() => callback(data), 25));
    };
    try {
      await Promise.all([
        new Promise((resolve) => setSiteRule('first.test', 'text', null, resolve)),
        new Promise((resolve) => setSiteRule('second.test', 'images', null, resolve)),
        new Promise((resolve) => OBR.storeAutoRule('third.test', resolve)),
        OBR.saveSettings({ theme: 'dark' }),
      ]);
      return await new Promise((resolve) => realGet.call(chrome.storage.sync, 'obr_settings',
        (data) => resolve(data.obr_settings)));
    } finally { chrome.storage.sync.get = realGet; }
  });
  expect(out.fontSize).toBe(18);
  expect(out.theme).toBe('dark');
  expect(out.siteRules).toEqual([
    { match: 'first.test', mode: 'text' },
    { match: 'second.test', mode: 'images' },
    { match: 'third.test', mode: 'auto', auto: true },
  ]);
});

test('core settings: a failed stop write retains the rule and its permission', async ({ serviceWorker }) => {
  const out = await serviceWorker.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: {
      siteRules: [{ match: 'stopme.test', mode: 'text', auto: true }],
    } }, resolve));
    const realSet = chrome.storage.sync.set;
    const realRemove = chrome.permissions.remove;
    const removed = [];
    chrome.storage.sync.set = function (items, callback) {
      const oversized = { ...items, obr_settings: { ...items.obr_settings, padding: 'x'.repeat(9000) } };
      return realSet.call(this, oversized, callback); // real Chrome quota failure and lastError
    };
    chrome.permissions.remove = (need, callback) => { removed.push(need); if (callback) callback(true); };
    try {
      const ok = await new Promise((resolve) => stopAutoOpen('https://stopme.test/article', resolve));
      const settings = await new Promise((resolve) => chrome.storage.sync.get('obr_settings',
        (data) => resolve(data.obr_settings)));
      return { ok, settings, removed };
    } finally {
      chrome.storage.sync.set = realSet;
      chrome.permissions.remove = realRemove;
    }
  });
  expect(out.ok).toBe(false);
  expect(out.removed).toEqual([]);
  expect(out.settings.siteRules).toEqual([{ match: 'stopme.test', mode: 'text', auto: true }]);
});

test('core settings: an unrelated preference save migrates legacy rules without baking defaults', async ({ serviceWorker }) => {
  const out = await serviceWorker.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: {
      fontSize: 18, sites: { 'legacy.test': { mode: 'images' } },
    } }, resolve));
    const before = (await OBR.loadSettings()).siteRules;
    const saved = await OBR.saveSettings({ theme: 'dark' });
    const after = await new Promise((resolve) => chrome.storage.sync.get('obr_settings',
      (data) => resolve(data.obr_settings)));
    const cleared = await OBR.saveSettings({ siteRules: [] });
    return { before, saved, after, cleared, remaining: (await OBR.loadSettings()).siteRules };
  });
  expect(out.before).toEqual([{ match: 'legacy.test', mode: 'images' }]);
  expect(out.saved).toBe(true);
  expect(out.after).toEqual({
    fontSize: 18, theme: 'dark', siteRules: [{ match: 'legacy.test', mode: 'images' }],
  });
  expect(out.cleared).toBe(true);
  expect(out.remaining).toEqual([]);
});

test('core settings: a failed read cannot replace settings and does not poison the next save', async ({ serviceWorker }) => {
  const out = await serviceWorker.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: { fontSize: 18 } }, resolve));
    const realGet = chrome.storage.sync.get;
    const realSet = chrome.storage.sync.set;
    chrome.storage.sync.get = function (_keys, callback) {
      // Supply a real callback-scoped lastError without changing the settings item.
      return realSet.call(chrome.storage.sync, { readFailure: 'x'.repeat(9000) }, () => callback(undefined));
    };
    let failed;
    try { failed = await OBR.saveSettings({ theme: 'dark' }); }
    finally { chrome.storage.sync.get = realGet; }
    const saved = await OBR.saveSettings({ columns: 3 });
    const settings = await new Promise((resolve) => realGet.call(chrome.storage.sync, 'obr_settings',
      (data) => resolve(data.obr_settings)));
    return { failed, saved, settings };
  });
  expect(out.failed).toBe(false);
  expect(out.saved).toBe(true);
  expect(out.settings).toMatchObject({ fontSize: 18, columns: 3 });
  expect(out.settings.theme).toBeUndefined();
});

test('core settings: Smart pick reads the auto-open flag after an overlapping enable commits', async ({ serviceWorker }) => {
  const rules = await serviceWorker.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: { siteRules: [] } }, resolve));
    const realGet = chrome.storage.sync.get;
    const realSet = chrome.storage.sync.set;
    let pending = 0;
    chrome.storage.sync.get = function (keys, callback) {
      pending++;
      return realGet.call(this, keys, (data) => setTimeout(() => {
        try { callback(data); } finally { pending--; }
      }, 25));
    };
    chrome.storage.sync.set = function (items, callback) {
      pending++;
      return realSet.call(this, items, () => {
        try { if (callback) callback(); } finally { pending--; }
      });
    };
    try {
      await Promise.all([
        new Promise((resolve) => OBR.storeAutoRule('shared.test', resolve)),
        configureDefault('shared.test', 'auto'),
      ]);
      while (pending) await new Promise((resolve) => setTimeout(resolve, 0));
      return await new Promise((resolve) => realGet.call(chrome.storage.sync, 'obr_settings',
        (data) => resolve(data.obr_settings.siteRules)));
    } finally {
      chrome.storage.sync.get = realGet;
      chrome.storage.sync.set = realSet;
    }
  });
  expect(rules).toEqual([{ match: 'shared.test', mode: 'auto', auto: true }]);
});

test('core settings: the permission page keeps a failed auto-open save available to retry', async ({ page, extensionId, serviceWorker }) => {
  const origins = ['*://retry.test/*', '*://www.retry.test/*'];
  await page.goto(await seedPrompt(serviceWorker, extensionId, { reason: 'auto-open', host: 'retry.test', origins }));
  const saveError = await page.evaluate(() => {
    window.__permissionReports = [];
    window.__closeCount = 0;
    window.close = () => { window.__closeCount++; };
    chrome.permissions.request = (_need, callback) => callback(true);
    chrome.runtime.sendMessage = (msg, callback) => { window.__permissionReports.push(msg); if (callback) callback(); };
    const realSet = chrome.storage.sync.set;
    chrome.storage.sync.set = function (items, callback) {
      return realSet.call(this, { ...items, obr_settings: { ...items.obr_settings, padding: 'x'.repeat(9000) } }, callback);
    };
    return chrome.i18n.getMessage('optSaveFailed');
  });
  await page.locator('#allow').click();
  await expect(page.locator('#why')).toHaveText(saveError);
  expect(await page.evaluate(() => window.__permissionReports)).toEqual([]);
  expect(await page.evaluate(() => window.__closeCount)).toBe(0);
  await expect(page.locator('#allow')).toBeEnabled();
});

for (const action of ['cancel', 'close', 'retry']) {
  test(`core settings: after a failed popup save, ${action} does not turn the grant into an unsaved rule`, async ({ context, serviceWorker }) => {
    await serviceWorker.evaluate(async () => {
      await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: { siteRules: [] } }, resolve));
      globalThis.__grantHeld = false;
      globalThis.__workerRuleWrites = 0;
      globalThis.__sentinelInjections = 0;
      const realStore = OBR.storeAutoRule;
      OBR.storeAutoRule = (...args) => { globalThis.__workerRuleWrites++; return realStore(...args); };
      chrome.permissions.contains = (_need, callback) => callback
        ? callback(globalThis.__grantHeld) : Promise.resolve(globalThis.__grantHeld);
      chrome.scripting.executeScript = async () => { globalThis.__sentinelInjections++; return []; };
      enableAutoOpen('popup.test', { id: 1 });
    });
    let popup;
    await expect.poll(() => {
      popup = context.pages().find((candidate) => candidate.url().includes('/src/permission.html?'));
      return !!popup;
    }).toBe(true);
    await popup.waitForLoadState('domcontentloaded');
    await expect(popup.locator('#allow')).toBeVisible();
    const saveError = await popup.evaluate(() => {
      chrome.permissions.request = (_need, callback) => callback(true);
      const realSet = chrome.storage.sync.set;
      window.__restoreSaving = () => { chrome.storage.sync.set = realSet; };
      chrome.storage.sync.set = function (items, callback) {
        return realSet.call(this, { ...items, obr_settings: { ...items.obr_settings, padding: 'x'.repeat(9000) } }, callback);
      };
      return chrome.i18n.getMessage('optSaveFailed');
    });
    await serviceWorker.evaluate(() => { globalThis.__grantHeld = true; });
    await popup.locator('#allow').click();
    await expect(popup.locator('#why')).toHaveText(saveError);
    expect(await serviceWorker.evaluate(() => permWaiters.size)).toBe(1);

    if (action === 'close') await popup.close();
    else {
      if (action === 'retry') await popup.evaluate(() => window.__restoreSaving());
      await popup.locator(action === 'retry' ? '#allow' : '#cancel').click();
      await expect.poll(() => popup.isClosed()).toBe(true);
    }
    await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(0);
    const out = await serviceWorker.evaluate(async () => {
      await OBR._settingsWriteChain;
      await syncSentinelRegistration();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const rules = await new Promise((resolve) => chrome.storage.sync.get('obr_settings',
        (data) => resolve(data.obr_settings.siteRules)));
      return {
        rules, grantHeld: globalThis.__grantHeld,
        workerRuleWrites: globalThis.__workerRuleWrites,
        injections: globalThis.__sentinelInjections,
      };
    });
    expect(out.grantHeld).toBe(true);
    if (action === 'retry') {
      expect(out.rules).toEqual([{ match: 'popup.test', mode: 'auto', auto: true }]);
      expect(out.injections).toBeGreaterThan(0);
    } else {
      expect(out.rules).toEqual([]);
      expect(out.injections).toBe(0);
    }
    expect(out.workerRuleWrites).toBe(0);
  });
}

test('core settings: a ZIP popup’s broad grant completes a queued auto-open request', async ({ context, serviceWorker }) => {
  await serviceWorker.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.sync.set({ obr_settings: { siteRules: [] } }, resolve));
    globalThis.__grantHeld = false;
    globalThis.__sentinelInjections = 0;
    chrome.permissions.contains = (_need, callback) => callback
      ? callback(globalThis.__grantHeld) : Promise.resolve(globalThis.__grantHeld);
    chrome.scripting.executeScript = async () => { globalThis.__sentinelInjections++; return []; };
    requestPerm({ origins: ['*://images.test/*'] }, () => {});
    enableAutoOpen('queued.test', { id: 1 });
  });
  let popup;
  await expect.poll(() => {
    popup = context.pages().find((candidate) => candidate.url().includes('/src/permission.html?'));
    return !!popup;
  }).toBe(true);
  await expect(popup.locator('#allowAll')).toBeVisible();
  expect(await serviceWorker.evaluate(() => permWaiters.size)).toBe(2);
  await popup.evaluate(() => { chrome.permissions.request = (_need, callback) => callback(true); });
  await serviceWorker.evaluate(() => { globalThis.__grantHeld = true; });
  await popup.locator('#allowAll').click();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(0);
  const out = await serviceWorker.evaluate(async () => {
    await OBR._settingsWriteChain;
    await syncSentinelRegistration();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rules = await new Promise((resolve) => chrome.storage.sync.get('obr_settings',
      (data) => resolve(data.obr_settings.siteRules)));
    return { rules, injections: globalThis.__sentinelInjections };
  });
  expect(out.rules).toEqual([{ match: 'queued.test', mode: 'auto', auto: true }]);
  expect(out.injections).toBeGreaterThan(0);
});

test('a permission answer settles only its prompt, even before the window id arrives', async ({ page, serviceWorker }) => {
  await serviceWorker.evaluate(() => {
    self.prompts = [];
    self.replies = [];
    self.granted = false;
    chrome.windows.create = ({ url }, created) => self.prompts.push({ url, created });
    chrome.permissions.contains = (need, cb) => cb(self.granted && !!need.permissions);
    const ask = (name, need) => requestPerm(need, (ok) => self.replies.push([name, ok]));
    ask('zip', { origins: ['*://a.test/*', '*://b.test/*'] });
    ask('one', { permissions: ['downloads'] });
    ask('epub', { origins: ['*://b.test/*', '*://a.test/*'] });
    ask('two', { permissions: ['downloads'] });
  });
  const prompted = async (n) => {
    await expect.poll(() => serviceWorker.evaluate(() => self.prompts.length)).toBe(n);
    return serviceWorker.evaluate((n) => self.prompts[n - 1].url, n);
  };
  const first = await prompted(1);
  const answer = () => page.evaluate(() => chrome.runtime.sendMessage({ type: 'obr-perms-result' }));
  await page.goto(first);
  await answer();
  const declined = [['zip', false], ['epub', false]];
  await expect.poll(() => serviceWorker.evaluate(() => self.replies)).toEqual(declined);
  const second = await prompted(2);
  await serviceWorker.evaluate(() => {
    self.prompts[1].created({ id: 222 });
    self.prompts[0].created({ id: 111 }); // obsolete create callback
  });
  expect(await promptAsk(serviceWorker, second)).toEqual({ permissions: ['downloads'] });
  await answer(); // duplicate from the first page must not decline the second ask
  expect(await serviceWorker.evaluate(() => self.replies)).toEqual(declined);
  await page.goto(second);
  await serviceWorker.evaluate(() => { self.granted = true; });
  await answer();
  await expect.poll(() => serviceWorker.evaluate(() => self.replies))
    .toEqual([...declined, ['one', true], ['two', true]]);
  expect(await serviceWorker.evaluate(() => self.prompts.length)).toBe(2);
});

test('a later grant starts downloads only for tabs that are still waiting', async ({ context, page, extensionId, serviceWorker }) => {
  const popup = context.waitForEvent('page', (p) => p.url().includes('/src/permission.html?'));
  await serviceWorker.evaluate(() => {
    self.started = [];
    self.allowed = false;
    chrome.permissions.contains = (_, cb) => cb(self.allowed);
    chrome.downloads = { download: ({ url }, cb) => { self.started.push(url); cb(17); } };
    requestPerm({ origins: ['*://cdn.test/*'] }, () => {});
  });
  const zip = await popup;
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto(`chrome-extension://${extensionId}/manifest.json`);
    await tab.evaluate((url) => {
      chrome.runtime.sendMessage({ type: 'obr-download-one', url }, () => void chrome.runtime.lastError);
    }, tab === page ? 'https://cdn.test/closed.jpg' : 'https://cdn.test/live.jpg');
  }
  await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(3);
  await page.close();
  await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(2);
  await serviceWorker.evaluate(() => { self.allowed = true; });
  await zip.locator('#cancel').click();
  await expect.poll(() => serviceWorker.evaluate(() => self.started)).toEqual(['https://cdn.test/live.jpg']);
});

test('a permission window that fails to open returns download failure without denial', async ({ page, extensionId, serviceWorker }) => {
  await serviceWorker.evaluate(() => {
    chrome.permissions.contains = (_, callback) => callback(false);
    chrome.windows.create = (_, callback) => callback();
  });
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  const ask = () => page.evaluate(() => chrome.runtime.sendMessage({
    type: 'obr-fetch-bytes',
    urls: ['https://cdn.test/photo.jpg'],
    askOnly: true,
  }));
  expect(await ask()).toEqual({ ok: false });
  // Nor may the download hang when what to ask for cannot be left for the window.
  await serviceWorker.evaluate(() => { chrome.storage.session.set = () => Promise.reject(new Error('full')); });
  expect(await ask()).toEqual({ ok: false });
});

test('a permission window names no site in its address, still asks after a reload, and leaves nothing behind', async ({ context, serviceWorker }) => {
  const kept = () => serviceWorker.evaluate(async () => Object.keys(await chrome.storage.session.get(null))
    .filter((k) => k.startsWith(OBR.PERM_PREFIX)));
  const ask = async () => {
    const opened = context.waitForEvent('page', (p) => p.url().includes('/src/permission.html?'));
    await serviceWorker.evaluate(() => {
      chrome.permissions.contains = (_, cb) => cb(false);
      requestPerm({ origins: ['*://pictures.test/*'] }, () => {}, { tabId: 987654 });
    });
    return opened;
  };
  for (const end of ['answer', 'close', 'its tab leaves']) {
    const popup = await ask();
    // Chrome keeps the address in the browsing history.
    expect(decodeURIComponent(popup.url())).toMatch(/\/src\/permission\.html\?request=[0-9a-f-]+$/);
    await expect(popup.locator('#origins')).toContainText('pictures.test');
    await popup.reload();
    await expect(popup.locator('#origins')).toContainText('pictures.test');
    expect(await kept()).toHaveLength(1);
    if (end === 'answer') await popup.locator('#cancel').click();
    else if (end === 'close') await popup.close();
    else await serviceWorker.evaluate(() => cancelPerms(987654));
    await expect.poll(() => popup.isClosed()).toBe(true);
    await expect.poll(kept).toEqual([]);
  }
  // Its tab leaves before the window is even asked for: no window, nothing kept.
  await serviceWorker.evaluate(() => {
    self.windowsAsked = 0;
    chrome.windows.create = () => { self.windowsAsked++; };
    requestPerm({ origins: ['*://pictures.test/*'] }, () => {}, { tabId: 987654 });
    cancelPerms(987654);
  });
  await expect.poll(kept).toEqual([]);
  expect(await serviceWorker.evaluate(() => self.windowsAsked)).toBe(0);
});

test('a closed permission page cannot answer a later request for identical access', async ({ context, serviceWorker }) => {
  const ask = async () => {
    const opened = context.waitForEvent('page', (p) => p.url().includes('/src/permission.html?'));
    await serviceWorker.evaluate(() => {
      chrome.permissions.contains = (_, cb) => cb(false);
      requestPerm({ permissions: ['downloads'] }, () => {});
    });
    return opened;
  };
  const first = await ask();
  const stale = first.url();
  await first.close();
  await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(0);
  const next = await ask();
  // Reopened from the history: it has nothing left to ask, so it answers for itself alone and closes.
  const old = await context.newPage();
  const closed = old.waitForEvent('close');
  await old.goto(stale).catch(() => { /* it can close before the load ends */ });
  await closed;
  expect(await serviceWorker.evaluate(() => permWaiters.size)).toBe(1);
  await next.locator('#cancel').click();
  await expect.poll(() => serviceWorker.evaluate(() => permWaiters.size)).toBe(0);
});
