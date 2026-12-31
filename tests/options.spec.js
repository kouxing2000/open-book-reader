/* Options-page UX: the how-to-use guide, shortcut docs, and first-run open.
 * Uses the REAL unpacked extension (options runs in a genuine extension context
 * with real chrome.storage / chrome.runtime — no shim needed). */
import { test, expect, seedPrompt } from './fixtures.js';
import { openReaderInExtension, openReader, clickInReader, readState } from './helpers.js';

const optionsUrl = (id) => `chrome-extension://${id}/src/options/options.html`;

// Settings groups are collapsible <details class="card"> now: Reader is open by default, the
// rest (Image gallery / Smart open / Per-site data) start collapsed to keep the page short.
// Read-only assertions still work on collapsed content, but click/fill/selectOption need the
// section expanded first — call this after a navigation before interacting with those controls.
const openSections = (page) =>
  page.evaluate(() => document.querySelectorAll('details.card').forEach((d) => { d.open = true; }));

// Seed chrome.permissions with a real granted SET, so getAll/contains/remove stay coherent
// with each other (a request-only stub lets revoke paths pass vacuously). A headless profile
// cannot answer the native grant prompt, so the card's data has to be stubbed. Installed via
// addInitScript — call it, then reload, so the shim is in place before options.js first renders.
async function stubGrants(page, granted) {
  await page.addInitScript((seed) => {
    const iv = setInterval(() => {
      if (!globalThis.chrome || !chrome.permissions) return;
      clearInterval(iv);
      window.__granted = seed.slice();
      const has = (o) => window.__granted.indexOf(o) !== -1;
      chrome.permissions = {
        request: (need, cb) => {
          (need.origins || []).forEach((o) => { if (!has(o)) window.__granted.push(o); });
          cb(true);
        },
        remove: (need, cb) => {
          window.__granted = window.__granted.filter((o) => (need.origins || []).indexOf(o) === -1);
          cb(true);
        },
        contains: (need, cb) => cb((need.origins || []).every(has)),
        getAll: (cb) => cb({ origins: window.__granted.slice() }),
      };
    }, 0);
  }, granted);
}

test('the options page shows the how-to-use guide with the trigger + shortcut docs', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));

  const guide = page.locator('details.guide');
  await expect(guide).toBeVisible();
  await guide.locator('summary').click(); // collapsed by default — expand to read the docs
  await expect(guide).toContainText('Toolbar icon');
  await expect(guide).toContainText('Right-click');
  await expect(guide).toContainText('Per-site rules');
  await expect(guide).toContainText('Picked the wrong content'); // the override docs are discoverable
  // Both shipped shortcuts are documented: Alt+B and Alt+Shift+B each end in <kbd>B</kbd>.
  await expect(guide.locator('kbd', { hasText: /^B$/ })).toHaveCount(2);
  await expect(guide.locator('kbd', { hasText: 'Esc' }).first()).toBeVisible();
  // The customize story: a button into Chrome's own editor (not an in-page editor).
  await expect(page.locator('#shortcutsBtn')).toBeVisible();
});

test('the guide is collapsed by default and expands on click (native <details>)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const guide = page.locator('details.guide');
  await expect(guide).toHaveJSProperty('open', false); // collapsed by default — settings come first
  await guide.locator('summary').click();
  await expect(guide).toHaveJSProperty('open', true);
});

test('settings are grouped into collapsible Language / Reader / Image gallery / Smart open / Per-site data cards', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const cards = page.locator('details.card');
  await expect(cards).toHaveCount(5);
  await expect(cards.nth(0).locator('summary')).toContainText('Language');
  await expect(cards.nth(1).locator('summary')).toContainText('Reader');
  await expect(cards.nth(2).locator('summary')).toContainText('Image gallery');
  await expect(cards.nth(3).locator('summary')).toContainText('Smart open');
  await expect(cards.nth(4).locator('summary')).toContainText('Per-site data');
  // Language (one row) and Reader are open by default; the rest collapse so the page stays short.
  await expect(cards.nth(0)).toHaveJSProperty('open', true);
  await expect(cards.nth(1)).toHaveJSProperty('open', true);
  await expect(cards.nth(2)).toHaveJSProperty('open', false);
  await expect(cards.nth(3)).toHaveJSProperty('open', false);
  await expect(cards.nth(4)).toHaveJSProperty('open', false);
  // A representative control lives in each group (the language menu under Language, print under
  // Reader, gallery column under Image gallery, a threshold under Smart open, per-site rules under
  // Per-site data). The collapsed ones are asserted attached rather than visible.
  await expect(cards.nth(0).locator('#uiLanguage')).toBeVisible();
  await expect(cards.nth(1).locator('#printSourceUrl')).toBeVisible();
  await expect(cards.nth(2).locator('#galleryColumns')).toBeAttached();
  await expect(cards.nth(3).locator('#autoGalleryMin')).toBeAttached();
  await expect(cards.nth(4).locator('#siteHost')).toBeAttached();
});

test('the Per-site data header badges the count of sites with saved data (visible while collapsed)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await expect(page.locator('#perSiteCount')).toHaveText(''); // fresh profile → nothing saved → no badge

  // A rule on one host + a saved pick on another = two distinct sites (the focus-host count).
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'a.test', mode: 'text' }] },
    obr_picks: { 'b.test': { sel: '#x', t: 1 } },
  }, res)));
  await page.reload();

  // The count shows on the still-COLLAPSED section (no openSections) — that's the whole point.
  await expect(page.locator('details.card', { hasText: 'Per-site data' })).toHaveJSProperty('open', false);
  await expect(page.locator('#perSiteCount')).toHaveText('(2)');
});

test('sections remember their open/closed state across reloads (per-device localStorage)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const galleryCard = () => page.locator('details.card').filter({ has: page.locator('summary [data-i18n="optSecGallery"]') });
  const gallery = galleryCard(); // collapsed by default
  await expect(gallery).toHaveJSProperty('open', false);

  await gallery.locator('summary').click();
  await expect(gallery).toHaveJSProperty('open', true);
  // The <details> `toggle` event is async, so wait for the write to land before reloading.
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('obr_options_open') || '{}').optSecGallery))
    .toBe(true);

  await page.reload();
  await expect(galleryCard()).toHaveJSProperty('open', true); // restored
});

test('the per-site rules editor renders (empty state) below the guide', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await openSections(page); // Per-site data starts collapsed
  await expect(page.locator('#siteHost')).toBeVisible();
  await expect(page.locator('#sites')).toContainText('No per-site rules yet.');
});

test('first install opens the welcome page automatically (onboarding)', async ({ context, extensionId }) => {
  // The fixture launches a fresh profile, so onInstalled fires with reason 'install' and
  // background.js opens the one-screen WELCOME page (activation — pin/shortcuts/sample),
  // NOT the settings form it used to dump new users into.
  await expect
    .poll(() => context.pages().some((p) => p.url().includes('/src/welcome.html')), { timeout: 8000 })
    .toBe(true);
});

test('the report page runs its external (CSP-safe) script: diagnostics fill + Send enables on input', async ({ page, extensionId }) => {
  // report.html is a bundled extension page. MV3's CSP (script-src 'self') BLOCKS inline
  // <script>, so the page logic MUST live in an external file (src/report.js). If it ever
  // regresses to inline, the script silently never runs — the diagnostics box stays empty and
  // the Send button never enables. This test reproduces exactly that failure surface.
  const meta = { app: 'open-book-reader', version: '9.9.9', mode: 'text', pageUrl: 'https://example.com/a' };
  await page.goto(optionsUrl(extensionId)); // any page of the extension can leave them where the worker does
  const key = await page.evaluate(async (m) => {
    const k = OBR.REPORT_PREFIX + 'test';
    await chrome.storage.session.set({ [k]: m });
    return k;
  }, meta);
  await page.goto(`chrome-extension://${extensionId}/src/report.html#${key}`);

  // Script ran → diagnostics picked up from memory by the key after the #.
  await expect(page.locator('#diag')).toContainText('"version": "9.9.9"');
  // Send starts disabled and enables once a description is typed.
  await expect(page.locator('#send')).toBeDisabled();
  await page.locator('#desc').fill('the reader grabbed the comments');
  await expect(page.locator('#send')).toBeEnabled();
});

test('saved content picks render their host + selector and can be removed', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));

  // Empty state first (fresh profile → no saved picks).
  await expect(page.locator('#picks')).toContainText('No saved picks yet.');

  // Seed two picks directly into the real chrome.storage.sync, then reload so the
  // options page lists them (this is what the reader's "Save for this site" writes).
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: {
      'example.com': { sel: '#main > article', t: 2 },
      'blog.test': { sel: '#post-body', t: 1 },
    },
  }, res)));
  await page.reload();
  await openSections(page);

  const picks = page.locator('#picks');
  await expect(picks.locator('.pick-host')).toHaveCount(2);
  await expect(page.locator('#picksCount')).toHaveText('(2)'); // count badge tracks the list
  await expect(picks).toContainText('example.com');
  await expect(picks).toContainText('blog.test');
  // The stored selector is shown in an editable input.
  await expect(picks.locator('.pick-row', { hasText: 'example.com' }).locator('.pick-sel-input'))
    .toHaveValue('#main > article');

  // Remove the example.com row → it disappears AND is gone from storage.
  await picks.locator('.pick-row', { hasText: 'example.com' }).locator('.site-remove').click();
  await expect(picks.locator('.pick-host')).toHaveCount(1);
  await expect(page.locator('#picksCount')).toHaveText('(1)'); // count updates on remove
  await expect(picks).not.toContainText('example.com');

  const remaining = await page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_picks', (d) => res(d.obr_picks || {}))));
  expect(Object.keys(remaining)).toEqual(['blog.test']);
});

test('a saved pick selector is editable: valid edits persist, invalid ones are rejected', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: { 'example.com': { sel: '#old-selector', t: 1 } },
  }, res)));
  await page.reload();
  await openSections(page);

  const input = page.locator('#picks .pick-sel-input').first();
  await expect(input).toHaveValue('#old-selector');

  // Edit to a valid selector → ✓ and persisted to storage.
  await input.fill('.article-body');
  await expect(page.locator('#picks .pick-valid.ok')).toBeVisible();
  await input.blur();
  await expect
    .poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.sync.get('obr_picks', (d) => res(d.obr_picks['example.com'].sel)))))
    .toBe('.article-body');

  // Edit to a syntactically broken selector → ✗ and NOT persisted (last good value stays).
  await input.fill(':::');
  await expect(page.locator('#picks .pick-valid.bad')).toBeVisible();
  await input.blur();
  const stored = await page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_picks', (d) => res(d.obr_picks['example.com'].sel))));
  expect(stored).toBe('.article-body');
});

test('a live pick change updates open Options without disturbing another selector draft', async ({ page, context, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await expect(page.locator('#picks .site-empty')).toBeVisible();
  const writer = await context.newPage();
  await writer.goto(`chrome-extension://${extensionId}/src/welcome.html`);
  await writer.evaluate(() => OBR.savePick('blog.test', 'article'));
  const draft = page.locator('#picks .pick-row', { hasText: 'blog.test' }).locator('input');
  await expect(draft).toHaveValue('article');
  await page.bringToFront();
  await draft.fill('#pending');
  await writer.evaluate(() => OBR.savePick('a.test', 'main'));
  const other = page.locator('#picks .pick-row', { hasText: 'a.test' }).locator('input');
  await expect(other).toHaveValue('main');
  await writer.evaluate(() => OBR.savePick('a.test', '#post'));
  await expect(other).toHaveValue('#post');
  await writer.evaluate(() => OBR.clearPick('a.test'));
  await expect(other).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('#pending');
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await writer.evaluate(() => OBR.clearPick('blog.test'));
  await expect(draft).toHaveCount(0);
  expect(await page.evaluate(() => OBR.loadPick('blog.test'))).toBeNull();
  expect(errors).toEqual([]);
});

test('removing a hidden image keeps a newer gallery entry while the list is refreshing', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await page.evaluate(() => OBR.saveHidden('blog.test', ['css:.old']));
  await expect(page.locator('#hidden .pick-sel-input')).toHaveText('css:.old');
  await page.evaluate(() => {
    // The save has arrived from the gallery, but its updated list is still loading.
    OBR.loadHiddenMap = () => new Promise(() => {});
    return OBR.saveHidden('blog.test', ['css:.old', 'css:.new']);
  });
  await page.locator('#hidden .site-remove').click();
  await expect.poll(() => page.evaluate(() => OBR.loadHidden('blog.test'))).toEqual(['css:.new']);
});

test('a failed pick edit or deletion keeps the last saved selector and reports failure', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => OBR.savePick('blog.test', 'article'));
  await page.reload();
  await openSections(page);
  const input = page.locator('#picks .pick-sel-input');
  await expect(input).toHaveValue('article');
  await page.evaluate(() => {
    const set = chrome.storage.sync.set.bind(chrome.storage.sync);
    chrome.storage.sync.set = (items, cb) => set({ ...items, obr_picks: 'x'.repeat(9000) }, cb);
  });
  await input.fill('main');
  await input.blur();
  await expect(page.locator('#saved')).toHaveClass(/error/);
  await input.press('Escape');
  await expect(input).toHaveValue('article');
  await page.evaluate(() => document.getElementById('saved').classList.remove('error'));
  await page.locator('#picks .site-remove').click();
  await expect(page.locator('#saved')).toHaveClass(/error/);
  await expect(input).toHaveValue('article');
  expect(await page.evaluate(() => OBR.loadPick('blog.test'))).toBe('article');
});

test('reverting a selector while its blur save is pending restores the original', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await page.evaluate(() => OBR.savePick('blog.test', 'article'));
  const input = page.locator('#picks .pick-sel-input');
  await expect(input).toHaveValue('article');
  await page.evaluate(() => {
    const sync = chrome.storage.sync;
    const set = sync.set.bind(sync);
    sync.set = (items, cb) => {
      sync.set = set;
      window.finishBlur = () => set(items, cb);
    };
  });
  await input.fill('main');
  await page.locator('#picks .pick-revert').click();
  await page.waitForFunction(() => !!window.finishBlur);
  await page.evaluate(async () => {
    window.finishBlur();
    // Wait for the pick write queue, including any save from the click.
    await OBR.clearPick('unused.test');
  });
  expect(await page.evaluate(() => OBR.loadPick('blog.test'))).toBe('article');
  await expect(input).toHaveValue('article');
});

test('a wrongly-edited selector can be cancelled with Escape or reverted with ↶', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: { 'example.com': { sel: '#good', t: 1 } },
  }, res)));
  await page.reload();
  await openSections(page);

  const row = page.locator('#picks .pick-row', { hasText: 'example.com' });
  const input = row.locator('.pick-sel-input');
  const revert = row.locator('.pick-revert');
  const stored = () => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_picks', (d) => res(d.obr_picks['example.com'].sel))));

  await expect(revert).toBeHidden(); // nothing to undo yet

  // Escape cancels an in-progress edit BEFORE it commits → back to last saved, nothing written.
  await input.fill('.typo-in-progress');
  await expect(revert).toBeVisible();
  await input.press('Escape');
  await expect(input).toHaveValue('#good');
  await expect(revert).toBeHidden();
  expect(await stored()).toBe('#good');

  // Now commit a valid-but-wrong edit (blur), then ↶ Revert restores AND re-saves the original.
  await input.fill('.bad-but-valid');
  await input.blur();
  await expect.poll(stored).toBe('.bad-but-valid');
  await expect(revert).toBeVisible();
  await revert.click();
  await expect(input).toHaveValue('#good');
  await expect.poll(stored).toBe('#good');
  await expect(revert).toBeHidden();
});

test('?site= scopes the rules + picks lists to one site, and "Show all" clears it', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: { 'example.com': { sel: '#a', t: 2 }, 'other.test': { sel: '#b', t: 1 } },
    obr_settings: { siteRules: [
      { match: 'example.com', mode: 'text' },
      { match: 'example.com/blog/*', mode: 'images' }, // PATH-scoped rule for the same host
      { match: 'other.test', mode: 'images' },
    ] },
  }, res)));

  // Open scoped to example.com.
  await page.goto(optionsUrl(extensionId) + '?site=example.com');
  await expect(page.locator('#siteFilterBar')).toBeVisible();
  await expect(page.locator('#siteFilterName')).toHaveText('example.com');
  // Scoping auto-expands the (otherwise-collapsed) Per-site data section so the filtered
  // rules/picks lists are actually visible — the ⚙ deep-link and focus dropdown rely on this.
  await expect(page.locator('#perSiteSection')).toHaveJSProperty('open', true);

  // example.com's pick shows; its whole-site AND path-scoped rules both show; other.test hidden.
  await expect(page.locator('#picks .pick-host')).toHaveText(['example.com']);
  const scopedPats = page.locator('#sites .site-pat-input'); // the pattern is now an editable field
  await expect(scopedPats).toHaveCount(2);
  await expect(scopedPats.nth(0)).toHaveValue('example.com');
  await expect(scopedPats.nth(1)).toHaveValue('example.com/blog/*');

  // "Show all" → everything visible again, banner gone, ?site dropped from the URL.
  await page.locator('#siteFilterClear').click();
  await expect(page.locator('#siteFilterBar')).toBeHidden();
  await expect(page.locator('#picks .pick-host')).toHaveCount(2);
  await expect(page.locator('#sites .site-pat-input')).toHaveCount(3);
  expect(new URL(page.url()).search).toBe('');
});

test('each per-site rule shows a plain-English gloss of what it does (scope + mode + auto)', async ({ page, extensionId }, testInfo) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [
      { match: 'example.com', mode: 'auto', auto: true },        // whole site, auto-open, smart pick
      { match: 'example.com/forum/t/*', mode: 'text', auto: true }, // path-scoped, auto-open, forced Reader
      { match: 'other.test/blog/*', mode: 'images' },            // path-scoped, click-only, forced Gallery
      { match: '*.sub.test', mode: 'auto' },                     // all subdomains, click-only, smart pick
    ] },
  }, res)));
  await page.goto(optionsUrl(extensionId));
  await openSections(page); // Per-site data starts collapsed; the mode <select> + screenshot need it open

  // The gloss is derived (nothing stored), so it always matches the live rule.
  await expect(page.locator('#sites .site-sub')).toHaveText([
    'Whole site · opens by itself when the page looks like an article or gallery',
    'Only /forum/t/* · opens by itself, always as Reader',
    'Only /blog/* · sets the default mode to Gallery; opens on click',
    'All subdomains · sets the default mode; opens on click',
  ]);

  // Flipping mode updates the gloss in place (no full re-render).
  const forumRow = page.locator('.site-row', { hasText: '/forum/t/*' });
  await forumRow.locator('.site-mode').selectOption('images');
  await expect(forumRow.locator('.site-sub')).toHaveText('Only /forum/t/* · opens by itself, always as Gallery');

  await testInfo.attach('per-site-rules', { body: await page.locator('#sites').screenshot(), contentType: 'image/png' });
});

test('a site stashed in storage.local scopes a freshly-opened options page, then is cleared (the ⚙ deep-link path)', async ({ page, context, serviceWorker, extensionId }) => {
  // Mirror the REAL flow: the SERVICE WORKER writes the picks + stashes the site (background.js
  // does this on the ⚙ message) with NO options page open yet — so nothing consumes the stash
  // early — then openOptionsPage() loads a fresh page that must come up scoped to that site.
  //
  // Onboarding now opens a WELCOME tab (no options storage.onChanged listener), so there's no
  // onboarding race to defend against — but still guarantee ZERO options tabs/listeners are live
  // when we stash: park our own page off any options URL and close any that slipped open.
  await page.goto('about:blank');
  for (const p of context.pages()) { if (p.url().includes('/options.html')) await p.close(); }

  await serviceWorker.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: { 'example.com': { sel: '#a', t: 2 }, 'other.test': { sel: '#b', t: 1 } },
  }, res)));
  await serviceWorker.evaluate(() => new Promise((res) => chrome.storage.local.set({ obr_options_site: 'example.com' }, res)));
  await page.goto(optionsUrl(extensionId)); // fresh load, no ?site=
  await expect(page.locator('#siteFilterBar')).toBeVisible();
  await expect(page.locator('#siteFilterName')).toHaveText('example.com');
  await expect(page.locator('#picks .pick-host')).toHaveText(['example.com']);
  // The stash is consumed so a LATER plain open isn't stuck on a stale site.
  await expect
    .poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.local.get('obr_options_site', (d) => res(d.obr_options_site || null)))))
    .toBe(null);
});

test('the "auto-open on pages like this" prefill fills + focuses the add-rule form (the menu URL deep-link)', async ({ page, context, serviceWorker, extensionId }) => {
  // Mirror the REAL flow (like the stash test): the SW writes the one-shot prefill key with NO
  // options page open (so no live onChanged listener consumes it early), then openOptionsPage()
  // loads a fresh page that must come up pre-filled. Park off any options URL + close stragglers.
  await page.goto('about:blank');
  for (const p of context.pages()) { if (p.url().includes('/options.html')) await p.close(); }

  await serviceWorker.evaluate(() => new Promise((res) => chrome.storage.local.set({
    obr_options_prefill: { pattern: 'example.com/forum/*', auto: true },
  }, res)));
  await page.goto(optionsUrl(extensionId)); // fresh load consumes it

  // Per-site data is expanded (scoped), the add-rule field carries the full pattern (not just the
  // host), Auto-open is ticked, and focus lands on the field — the "scroll to the edit area" intent.
  await expect(page.locator('#perSiteSection')).toHaveJSProperty('open', true);
  await expect(page.locator('#siteHost')).toHaveValue('example.com/forum/*');
  await expect(page.locator('#siteAuto')).toBeChecked();
  await expect(page.locator('#siteHost')).toBeFocused();
  // The stash is consumed so a later plain open doesn't re-fill the form.
  await expect
    .poll(() => page.evaluate(() => new Promise((res) =>
      chrome.storage.local.get('obr_options_prefill', (d) => res(d.obr_options_prefill || null)))))
    .toBe(null);
});

test('a storage.local site change re-scopes an already-open options tab (so ⚙ need not duplicate it)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: { 'example.com': { sel: '#a', t: 2 }, 'other.test': { sel: '#b', t: 1 } },
  }, res)));
  await page.reload();
  await expect(page.locator('#picks .pick-host')).toHaveCount(2); // unscoped to start

  // The user clicks ⚙ from example.com while this tab is already open → SW stashes the site.
  // The onChanged listener must re-scope live (no new tab).
  await page.evaluate(() => new Promise((res) => chrome.storage.local.set({ obr_options_site: 'example.com' }, res)));
  await expect(page.locator('#siteFilterBar')).toBeVisible();
  await expect(page.locator('#siteFilterName')).toHaveText('example.com');
  await expect(page.locator('#picks .pick-host')).toHaveText(['example.com']);
});

for (const [label, prefix] of [['ASCII', 'x'], ['CJK', '文']]) {
  test(`savePick bounds the map by bytes and reads back the newest ${label} selector`, async ({ page, extensionId }) => {
    await page.goto(optionsUrl(extensionId));
    const result = await page.evaluate(async (prefix) => {
      // 190 characters including the # and the two-digit suffix, and valid CSS identifiers.
      const selector = (i) => '#' + prefix.repeat(187) + String(i).padStart(2, '0');
      const statuses = [];
      for (let i = 0; i < 60; i++) {
        statuses.push(await OBR.savePick('site' + i + '.example', selector(i), 1000 + i));
      }
      return {
        allSaved: statuses.every(Boolean),
        bytes: await chrome.storage.sync.getBytesInUse('obr_picks'),
        count: Object.keys(await OBR.loadPicks()).length,
        newest: await OBR.loadPick('site59.example'),
        oldest: await OBR.loadPick('site0.example'),
      };
    }, prefix);

    expect(result.allSaved).toBe(true);
    expect(result.bytes).toBeLessThanOrEqual(7500);
    expect(result.count).toBeLessThan(50);
    expect(result.newest).toBe('#' + prefix.repeat(187) + '59');
    expect(result.oldest).toBeNull();
  });
}

test('Columns per view is a 2/3/4 group: a press saves it, a reload shows it, Reset restores 2', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const pressed = () => page.locator('#columns [aria-pressed="true"]');
  await expect(pressed()).toHaveText('2'); // the default
  await page.locator('#columns [data-val="3"]').click();
  await expect(pressed()).toHaveText('3');
  await expect.poll(() => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_settings', (d) => res((d.obr_settings || {}).columns))))).toBe(3);
  await page.reload();
  await expect(pressed()).toHaveText('3');
  await page.locator('#reset').click();
  await expect(pressed()).toHaveText('2');
});

test('reset to defaults also clears saved content picks', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_picks: { 'example.com': { sel: '#main', t: 1 } },
  }, res)));
  await page.reload();
  await expect(page.locator('#picks .pick-host')).toHaveCount(1);

  await page.locator('#reset').click();
  await expect(page.locator('#picks')).toContainText('No saved picks yet.');
  const after = await page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_picks', (d) => res(d.obr_picks || null))));
  expect(after === null || Object.keys(after).length === 0).toBe(true);
});

// The settings write carries the rules. When Chrome refuses it, the rules are still stored, so
// Reset must not revoke the site access they use, clear the lists, or say "Saved".
test('reset whose settings write fails keeps the rules, their site access and the picks', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const rule = { match: 'reset.test', mode: 'text', auto: true };
  await page.evaluate((rule) => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [rule] },
    obr_picks: { 'example.com': { sel: '#main', t: 1 } },
  }, res)), rule);
  await page.reload();
  await expect(page.locator('.site-row')).toHaveCount(1);
  await expect(page.locator('#picks .pick-host')).toHaveCount(1);
  const failedText = await page.evaluate(() => {
    window.__removed = [];
    chrome.permissions.remove = (need, cb) => { window.__removed.push(need); if (cb) cb(true); };
    const realSet = chrome.storage.sync.set;
    // Oversize the item so Chrome itself rejects the write with a real runtime.lastError.
    chrome.storage.sync.set = function (items, cb) {
      return realSet.call(this, { ...items, obr_settings: { ...items.obr_settings, padding: 'x'.repeat(9000) } }, cb);
    };
    return chrome.i18n.getMessage('optSaveFailed');
  });

  await page.locator('#reset').click();
  await expect(page.locator('#saved')).toHaveText(failedText);
  await expect(page.locator('#saved')).toHaveClass(/error/);
  const stored = await page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get(['obr_settings', 'obr_picks'], res)));
  expect(stored.obr_settings.siteRules).toEqual([rule]);
  expect(Object.keys(stored.obr_picks)).toEqual(['example.com']);
  await expect(page.locator('.site-row')).toHaveCount(1);
  await expect(page.locator('#picks .pick-host')).toHaveCount(1);
  expect(await page.evaluate(() => window.__removed)).toEqual([]);
});

const failNextSettingsWrite = (page) => page.evaluate(() => {
  const realSet = chrome.storage.sync.set;
  // Oversize the item so Chrome itself rejects the write with a real runtime.lastError.
  chrome.storage.sync.set = function (items, cb) {
    this.set = realSet;
    return realSet.call(this, { ...items, obr_settings: { ...items.obr_settings, padding: 'x'.repeat(9000) } }, cb);
  };
  return chrome.i18n.getMessage('optSaveFailed');
});

for (const sameRow of [false, true]) {
  test(`a failed rename rolls back only its own draft, keeping new text in ${sameRow ? 'the same' : 'another'} row`, async ({ page, extensionId }) => {
    await page.goto(optionsUrl(extensionId));
    const rules = [{ match: 'a.test', mode: 'text' }, { match: 'other.test', mode: 'images' }];
    await page.evaluate(siteRules => chrome.storage.sync.set({ obr_settings: { siteRules } }), rules);
    await openSections(page);
    const failedText = await failNextSettingsWrite(page);
    await page.evaluate(() => {
      chrome.permissions.contains = (_, cb) => { window.finishCheck = () => cb(false); };
    });
    const inputs = page.locator('#sites .site-pat-input');
    await inputs.first().fill('b.test');
    await inputs.first().press('Enter');
    const draft = sameRow ? inputs.first() : inputs.last();
    await draft.fill('newer.test');
    await page.evaluate(() => window.finishCheck());
    await expect(page.locator('#saved')).toHaveText(failedText);
    if (!sameRow) {
      await expect(inputs.first()).toHaveValue('a.test');
      await expect(page.locator('#sites .pick-revert').first()).toBeHidden();
    }
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue('newer.test');
    expect((await storedRaw(page)).siteRules).toEqual(rules);
  });
}

// The site access goes back only once the rule write has landed: a refused write leaves the
// rule auto in storage, and it still needs its access.
test('unchecking Auto-open when the settings write fails keeps the site access', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'keep.test', mode: 'auto', auto: true }] },
  }, res)));
  await stubGrants(page, ['*://keep.test/*', '*://www.keep.test/*']);
  await page.reload();
  await openSections(page);
  const failedText = await failNextSettingsWrite(page);
  await page.locator('.site-row .site-auto input').click();
  await expect(page.locator('#saved')).toHaveText(failedText);
  await expect(page.locator('.site-row .site-auto input')).toBeChecked();
  // A later successful edit must not silently commit the failed one.
  await page.fill('#siteHost', 'other.test');
  await page.click('#siteAddBtn');
  await expect.poll(async () => (await storedRaw(page)).siteRules).toEqual([
    { match: 'keep.test', mode: 'auto', auto: true }, { match: 'other.test', mode: 'auto' },
  ]);
  expect(await page.evaluate(() => window.__granted)).toEqual(['*://keep.test/*', '*://www.keep.test/*']);
});

test('adding a rule after a failed initial read keeps rules missing from the editor', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const existing = { match: 'old.test', mode: 'text' };
  await page.evaluate(rule => chrome.storage.sync.set({ obr_settings: { siteRules: [rule] } }), existing);
  await page.addInitScript(() => {
    const sync = chrome.storage.sync;
    const get = sync.get;
    sync.get = function (key, cb) {
      if (key !== 'obr_settings') return get.call(this, key, cb);
      this.get = get;
      throw new Error('one failed settings read');
    };
  });
  await page.reload();
  await openSections(page);
  await expect(page.locator('#sites .site-empty')).toBeVisible();
  expect((await storedRaw(page)).siteRules).toEqual([existing]);
  await page.fill('#siteHost', 'new.test');
  await page.click('#siteAddBtn');
  await expect.poll(async () => (await storedRaw(page)).siteRules).toEqual([
    existing, { match: 'new.test', mode: 'auto' },
  ]);
  await expect(page.locator('#sites .site-row')).toHaveCount(2);
});

test('reset to defaults hands back the site access its auto-open rules used', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'reset.test', mode: 'text', auto: true }, { match: 'plain.test', mode: 'text' }] },
  }, res)));
  await stubGrants(page, ['*://reset.test/*', '*://www.reset.test/*', '*://plain.test/*']);
  await page.reload();
  await expect(page.locator('.site-row')).toHaveCount(2);
  await page.locator('#reset').click();
  await expect(page.locator('.site-row')).toHaveCount(0);
  // The auto rule's pair goes back; a grant no rule asked for (plain.test's) is not a rule's to give.
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual(['*://plain.test/*']);
});

test('reset retains access for a rule re-enabled from another tab during the clear', async ({
  page, extensionId, serviceWorker,
}) => {
  const shared = ['*://shared.test/*', '*://www.shared.test/*'];
  await stubGrants(page, [...shared, '*://old.test/*', '*://www.old.test/*']);
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(async () => {
    await OBR.storeAutoRule('shared.test');
    await OBR.storeAutoRule('old.test');
    const sync = chrome.storage.sync;
    const remove = sync.remove.bind(sync);
    sync.remove = (keys, done) => { window.finishClear = () => remove(keys, done); };
  });
  await expect(page.locator('.site-row')).toHaveCount(2);
  await page.locator('#reset').click();
  await page.waitForFunction(() => !!window.finishClear);
  await serviceWorker.evaluate(() => { globalThis.enabled = OBR.storeAutoRule('shared.test'); });
  await page.evaluate(() => window.finishClear());
  expect(await serviceWorker.evaluate(() => globalThis.enabled)).toBe(true);
  await expect(page.locator('.site-row')).toHaveCount(1);
  // The unrelated site's pair going away proves the release has run.
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual(shared);
});

test('the Auto-open checkbox asks for the site permission — grant, uncheck, and deny paths', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  // Stub the permission prompt: a real permissions.request pops a native dialog headless
  // can't answer. NOTE this assumes chrome.* stays monkey-patchable on extension pages
  // (true today; if Chrome ever freezes it, this coverage moves to the manual checklist).
  // The shim models a real GRANTED SET so contains/getAll/remove stay coherent with each
  // other — a request-only stub made the uncheck path pass vacuously (no `remove` meant the
  // revoke silently no-opped) while asserting the opposite of the shipped behaviour.
  await page.evaluate(() => {
    window.__permCalls = [];
    window.__permRemoved = [];
    window.__permGrant = true;
    window.__granted = [];
    chrome.permissions = {
      request: (need, cb) => {
        window.__permCalls.push(need);
        if (window.__permGrant) (need.origins || []).forEach((o) => window.__granted.push(o));
        cb(window.__permGrant);
      },
      remove: (need, cb) => {
        window.__permRemoved.push(need);
        window.__granted = window.__granted.filter((o) => (need.origins || []).indexOf(o) === -1);
        cb(true);
      },
      contains: (need, cb) => cb((need.origins || []).every((o) => window.__granted.indexOf(o) !== -1)),
      getAll: (cb) => cb({ origins: window.__granted.slice() }),
    };
  });

  await openSections(page); // Per-site data starts collapsed
  await page.fill('#siteHost', 'example.com');
  await page.click('#siteAddBtn');
  const row = page.locator('.site-row'); // the only rule (fresh storage per test)
  await expect(row).toBeVisible();
  await expect(row.locator('.site-pat-input')).toHaveValue('example.com');
  const cb = row.locator('.site-auto input');
  await expect(cb).not.toBeChecked();

  const storedRule = () => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_settings', (d) => res(((d.obr_settings || {}).siteRules || [])[0]))));

  // GRANT: checking asks for exactly the rule's origins, then persists the flag.
  await cb.click();
  await expect.poll(storedRule).toEqual({ match: 'example.com', mode: 'auto', auto: true });
  expect(await page.evaluate(() => window.__permCalls)).toEqual([
    { origins: ['*://example.com/*', '*://www.example.com/*'] },
  ]);

  // UNCHECK: clears the flag AND hands the site permission back (nothing else needs it).
  // NOTE the stub's contains() is exact-string membership with no pattern subsumption, so it
  // cannot exercise the case the verify-after-remove exists for (removing under a COVERING
  // grant, where remove succeeds but access remains). That path is manual — spec §10 5c.
  await cb.click();
  await expect.poll(storedRule).toEqual({ match: 'example.com', mode: 'auto' });
  await expect.poll(() => page.evaluate(() => window.__permRemoved)).toEqual([
    { origins: ['*://example.com/*', '*://www.example.com/*'] },
  ]);
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual([]);
  expect(await page.evaluate(() => window.__permCalls.length)).toBe(1); // no re-request

  // DENY: the checkbox reverts and nothing persists.
  await page.evaluate(() => { window.__permGrant = false; });
  await cb.click();
  await expect(cb).not.toBeChecked();
  await expect.poll(storedRule).toEqual({ match: 'example.com', mode: 'auto' });
});

test('a rule whose host cannot form a match pattern gets a disabled Auto checkbox', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  // A mid-host wildcard is fine as a RULE glob but cannot become a Chrome origin
  // pattern (originsForRule → []) — auto-open must be visibly unavailable, with the
  // why in the tooltip, not silently broken.
  await openSections(page); // Per-site data starts collapsed
  await page.fill('#siteHost', 'ex*mple.com');
  await page.click('#siteAddBtn');
  const row = page.locator('.site-row'); // the only rule (fresh storage per test)
  await expect(row).toBeVisible();
  await expect(row.locator('.site-pat-input')).toHaveValue('ex*mple.com');
  await expect(row.locator('.site-auto input')).toBeDisabled();
  await expect(row.locator('.site-auto')).toHaveAttribute('title', /can.t auto-open/);
});

test('at phone width no control on the options page runs off the right edge', async ({ page, extensionId }) => {
  // A control past the edge is unreachable without a sideways scroll, and the page gives no
  // sign it is there. A saved rule is added first: its row is the widest line on the page.
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await page.fill('#siteHost', 'example.com');
  await page.click('#siteAddBtn');
  await expect(page.locator('.site-row')).toHaveCount(1);
  for (const width of [412, 360]) {
    await page.setViewportSize({ width, height: 915 });
    await page.reload();
    await openSections(page);
    await expect(page.locator('.site-row')).toHaveCount(1);
    const fit = await page.evaluate(() => {
      // The visible area: a classic scrollbar (Linux) takes its width out of the viewport.
      const W = document.documentElement.clientWidth;
      const past = [...document.querySelectorAll('button, input, select')]
        .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > W + 0.5)
        .map((el) => el.id || el.className || el.tagName);
      return { width: innerWidth, sideways: document.documentElement.scrollWidth - W, past };
    });
    expect(fit).toEqual({ width, sideways: 0, past: [] });
  }
});

const storedFirstRule = (page) => page.evaluate(() => new Promise((res) =>
  chrome.storage.sync.get('obr_settings', (d) => res(((d.obr_settings || {}).siteRules || [])[0]))));

test('a rule pattern is editable in place: refine a whole-site auto rule to a path (auto survives a same-host edit)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'example.com', mode: 'auto', auto: true }] },
  }, res)));
  await page.goto(optionsUrl(extensionId));
  // Same-host edit → origins unchanged → already granted, so auto is kept.
  await page.evaluate(() => { chrome.permissions = { contains: (n, cb) => cb(true), request: (n, cb) => cb(true) }; });

  await openSections(page); // Per-site data starts collapsed; the pattern field needs it open
  const pat = page.locator('.site-pat-input');
  await expect(pat).toHaveValue('example.com');
  await expect(page.locator('.site-row .site-auto input')).toBeChecked();

  await pat.fill('example.com/blog/*');
  await pat.press('Enter');

  await expect.poll(() => storedFirstRule(page)).toEqual({ match: 'example.com/blog/*', mode: 'auto', auto: true });
  await expect(page.locator('.site-sub')).toHaveText('Only /blog/* · opens by itself when the page looks like an article or gallery');
});

test('editing a rule pattern to a new, ungranted host turns Auto-open off (re-grant via the checkbox)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'example.com', mode: 'auto', auto: true }] },
  }, res)));
  await page.goto(optionsUrl(extensionId));
  // New host is NOT granted → auto must drop (silently keeping it would be a dead flag).
  await page.evaluate(() => { chrome.permissions = { contains: (n, cb) => cb(false), request: (n, cb) => cb(false) }; });

  await openSections(page); // Per-site data starts collapsed; the pattern field needs it open
  const pat = page.locator('.site-pat-input');
  await pat.fill('other.test');
  await pat.press('Enter');

  await expect.poll(() => storedFirstRule(page)).toEqual({ match: 'other.test', mode: 'auto' });
  await expect(page.locator('.site-row .site-auto input')).not.toBeChecked();
});

// A rename moves the rule to another host, so the old host's access is no longer used by it:
// it is given back, as deleting the rule gives it back. The new host is treated as before:
// never asked for here, auto-open kept only when that host is already granted.
const renameAutoRule = async (page, extensionId, granted) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'old.test', mode: 'auto', auto: true }] },
  }, res)));
  await stubGrants(page, granted);
  await page.reload();
  await openSections(page);
  await page.evaluate(() => { window.__requested = []; const r = chrome.permissions.request;
    chrome.permissions.request = (need, cb) => { window.__requested.push(need); return r(need, cb); }; });
  const pat = page.locator('.site-pat-input');
  await pat.fill('new.test');
  await pat.press('Enter');
};

test('renaming an auto-open rule to an ungranted host gives back the old host\'s access', async ({ page, extensionId }) => {
  await renameAutoRule(page, extensionId, ['*://old.test/*', '*://www.old.test/*']);
  await expect.poll(() => storedFirstRule(page)).toEqual({ match: 'new.test', mode: 'auto' });
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual([]);
  expect(await page.evaluate(() => window.__requested)).toEqual([]);
});

test('renaming an auto-open rule to a granted host keeps auto-open and gives back the old host\'s access', async ({ page, extensionId }) => {
  await renameAutoRule(page, extensionId,
    ['*://old.test/*', '*://www.old.test/*', '*://new.test/*', '*://www.new.test/*']);
  await expect.poll(() => storedFirstRule(page)).toEqual({ match: 'new.test', mode: 'auto', auto: true });
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual(['*://new.test/*', '*://www.new.test/*']);
  expect(await page.evaluate(() => window.__requested)).toEqual([]);
});

// Under an all-sites grant, removing a site's own entries leaves its access in place. Deleting
// the rule must then say the site is still granted, never that its access was removed.
test('under an all-sites grant, deleting an auto-open rule says the site is still granted', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'cover.test', mode: 'auto', auto: true }] },
  }, res)));
  await page.addInitScript(() => {
    const iv = setInterval(() => {
      if (!globalThis.chrome || !chrome.permissions) return;
      clearInterval(iv);
      window.__granted = ['<all_urls>', '*://cover.test/*', '*://www.cover.test/*'];
      const covers = (o) => window.__granted.includes('<all_urls>') || window.__granted.includes(o);
      chrome.permissions = {
        request: (need, cb) => cb(true),
        remove: (need, cb) => {
          window.__granted = window.__granted.filter((o) => !(need.origins || []).includes(o));
          cb(true);
        },
        contains: (need, cb) => cb((need.origins || []).every(covers)), // the broad grant covers every site
        getAll: (cb) => cb({ origins: window.__granted.slice() }),
      };
    }, 0);
  });
  await page.reload();
  await openSections(page);
  const still = await page.evaluate(() => chrome.i18n.getMessage('optAccessStillGranted'));
  await page.locator('.site-row .site-remove').click();
  await expect(page.locator('#saved')).toHaveText(still);
  expect(await page.evaluate(() => window.__granted)).toEqual(['<all_urls>']);
});

test('Escape cancels an in-progress pattern edit without persisting', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'example.com', mode: 'text' }] },
  }, res)));
  await page.goto(optionsUrl(extensionId));

  await openSections(page); // Per-site data starts collapsed; the pattern field needs it open
  const pat = page.locator('.site-pat-input');
  await pat.fill('example.com/typo');
  await pat.press('Escape');
  await expect(pat).toHaveValue('example.com');
  await expect.poll(() => storedFirstRule(page)).toEqual({ match: 'example.com', mode: 'text' });
});

test('the "focus on a site" dropdown scopes the lists (manual, since the current tab can\'t be auto-detected)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [
      { match: 'example.com', mode: 'text' },
      { match: 'other.test/blog/*', mode: 'images' },
    ] },
  }, res)));
  await page.goto(optionsUrl(extensionId));

  const focusBar = page.locator('#siteFocusBar');
  const focus = page.locator('#siteFocus');
  await expect(focusBar).toBeVisible();
  await expect(focus.locator('option')).toHaveText(['All sites', 'example.com', 'other.test']);

  // Focusing a site scopes the rules list, shows the scope banner, and hides the focus bar.
  await focus.selectOption('other.test');
  await expect(page.locator('#siteFilterBar')).toBeVisible();
  await expect(page.locator('#siteFilterName')).toHaveText('other.test');
  await expect(focusBar).toBeHidden();
  await expect(page.locator('#sites .site-pat-input')).toHaveValue('other.test/blog/*'); // only other.test's rule

  // "Show all" restores the global list + the focus bar.
  await page.locator('#siteFilterClear').click();
  await expect(focusBar).toBeVisible();
  await expect(page.locator('#sites .site-pat-input')).toHaveCount(2);
});

test('toggling Auto-open after a mode change repaints the gloss with the CURRENT mode (not the stale one)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'example.com/forum/t/*', mode: 'text' }] },
  }, res)));
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => { chrome.permissions = { contains: (n, cb) => cb(true), request: (n, cb) => cb(true) }; });

  await openSections(page); // Per-site data starts collapsed; the mode <select> needs it open
  const row = page.locator('.site-row');
  await row.locator('.site-mode').selectOption('images'); // Reader -> Gallery
  await expect(row.locator('.site-sub')).toContainText('Gallery');
  // Now toggle Auto-open: the gloss must still read Gallery, not repaint the stale Reader.
  await row.locator('.site-auto input').check();
  await expect(row.locator('.site-sub')).toHaveText('Only /forum/t/* · opens by itself, always as Gallery');
});

test('a subdomain-wildcard rule WITH a path shows both facets in the gloss', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: '*.example.com/blog/*', mode: 'text' }] },
  }, res)));
  await page.goto(optionsUrl(extensionId));
  await expect(page.locator('.site-sub')).toHaveText('Only /blog/* (all subdomains) · sets the default mode to Reader; opens on click');
});

test('editing a rule pattern to duplicate another rule is rejected (marked invalid, not persisted)', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [
      { match: 'a.test', mode: 'text' },
      { match: 'b.test', mode: 'images' },
    ] },
  }, res)));
  await page.goto(optionsUrl(extensionId));

  await openSections(page); // Per-site data starts collapsed; the pattern field needs it open
  const firstPat = page.locator('#sites .site-pat-input').first();
  await firstPat.fill('b.test'); // collide with the 2nd rule
  await expect(firstPat).toHaveClass(/invalid/); // live ✗
  await firstPat.press('Enter');
  const matches = () => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_settings', (d) => res(((d.obr_settings || {}).siteRules || []).map((r) => r.match)))));
  await expect.poll(matches).toEqual(['a.test', 'b.test']); // unchanged — the collision was not written
});

// Origins are HOST-scoped, so two PATH rules on one host share ONE grant. Releasing it on
// behalf of one would silently pause the other while its checkbox still read "on".
// Proven: this fails (the grant is revoked out from under the sibling) without the
// stillNeeded guard in releaseRuleOrigins.
test('unchecking one rule does NOT revoke a host grant a sibling auto rule still needs', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => {
    window.__permRemoved = []; window.__granted = [];
    chrome.permissions = {
      request: (need, cb) => { (need.origins||[]).forEach(o => { if (window.__granted.indexOf(o) === -1) window.__granted.push(o); }); cb(true); },
      remove: (need, cb) => { window.__permRemoved.push(need);
        window.__granted = window.__granted.filter(o => (need.origins||[]).indexOf(o) === -1); cb(true); },
      contains: (need, cb) => cb((need.origins||[]).every(o => window.__granted.indexOf(o) !== -1)),
      getAll: (cb) => cb({ origins: window.__granted.slice() }),
    };
  });
  await openSections(page);
  // Two PATH rules on the SAME host -> one shared host-scoped grant.
  for (const p of ['example.com/blog/*', 'example.com/forum/*']) {
    await page.fill('#siteHost', p); await page.click('#siteAddBtn');
  }
  const rows = page.locator('.site-row');
  await expect(rows).toHaveCount(2);
  await rows.nth(0).locator('.site-auto input').click();
  await rows.nth(1).locator('.site-auto input').click();
  await expect.poll(() => page.evaluate(() => window.__granted.length)).toBe(2);

  // Uncheck ONE. The other still needs the shared grant -> must NOT revoke.
  await rows.nth(0).locator('.site-auto input').click();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__permRemoved)).toEqual([]);
  expect(await page.evaluate(() => window.__granted.length)).toBe(2);

  // Uncheck the LAST one -> now nothing needs it -> revoke fires.
  await rows.nth(1).locator('.site-auto input').click();
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual([]);
  expect(await page.evaluate(() => window.__permRemoved.length)).toBe(1);
});


/* ---- Site access card ----------------------------------------------------------------
 * The card is driven by chrome.permissions.getAll() (ground truth) rather than by testing
 * each rule, because a broad <all_urls> grant COVERS every per-site pair — a per-rule check
 * would mark every site "granted" once a ZIP has been downloaded. These pin the parts that
 * are easy to get subtly wrong; the pair-grouping one is a real regression guard (the card
 * shipped rendering the same host twice, and every test passed — a screenshot caught it). */

// getAll reports each half of a granted pair separately. They are ONE grant, so they must
// render as ONE row, and revoking it must free BOTH halves or the site stays granted.
test('Site access groups a granted origin pair into one row and revokes both halves', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await stubGrants(page, ['*://forum.test/*', '*://www.forum.test/*']);
  await page.reload();
  await openSections(page);

  await expect(page.locator('.acc-row')).toHaveCount(1);          // not two
  await expect(page.locator('.acc-org').first()).toContainText('forum.test');
  await expect(page.locator('#accessCount')).toHaveText('(1)');

  await page.locator('.acc-revoke').first().click();
  await expect.poll(() => page.evaluate(() => window.__granted)).toEqual([]);  // both halves
  await expect(page.locator('#siteAccess')).toContainText('No site access granted');
});

for (const apiError of [false, true]) {
  test(`Site access reports failure when revocation ${apiError ? 'returns an API error' : 'leaves half the pair'}`, async ({ page, extensionId }) => {
    await page.goto(optionsUrl(extensionId));
    await stubGrants(page, ['*://forum.test/*', '*://www.forum.test/*']);
    await page.reload();
    await openSections(page);
    const rows = page.locator('.acc-row');
    await expect(rows).toHaveCount(1);
    await page.evaluate((fail) => {
      chrome.permissions.remove = (_need, cb) => {
        if (fail) {
          Object.defineProperty(chrome.runtime, 'lastError', {
            configurable: true, value: { message: 'Removal unavailable' },
          });
          try { cb(); } finally { delete chrome.runtime.lastError; }
        } else {
          window.__granted.shift();
          cb(true);
        }
      };
    }, apiError);
    await rows.locator('.acc-revoke').click();
    await expect(page.locator('#saved.error')).toHaveText("Couldn't save — try again");
    await expect(rows).toHaveCount(1);
    expect(await page.evaluate(() => window.__granted)).toEqual(apiError
      ? ['*://forum.test/*', '*://www.forum.test/*'] : ['*://www.forum.test/*']);
  });
}

test('a saved rule and an unsuccessful access release are reported separately', async ({ page, extensionId }) => {
  const rule = { match: 'forum.test', mode: 'text' };
  const grants = ['*://forum.test/*', '*://www.forum.test/*'];
  await page.goto(optionsUrl(extensionId));
  await page.evaluate((rule) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ ...rule, auto: true }] },
  }), rule);
  await stubGrants(page, grants);
  await page.reload();
  await openSections(page);
  await page.evaluate(() => { chrome.permissions.remove = () => { throw new Error('Unavailable'); }; });
  await page.locator('.site-row .site-auto input').uncheck();
  await expect(page.locator('#saved.error')).toHaveText('Change saved. Please check the Site access section.');
  await expect(page.locator('#saved.error')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.acc-why')).toHaveText('Not used by any auto-open rule.');
  expect(await page.evaluate(() => window.__granted)).toEqual(grants);
  expect(await page.evaluate(async () => (await chrome.storage.sync.get('obr_settings')).obr_settings.siteRules))
    .toEqual([rule]);
});

test('Site access reports failure when verification of a removed grant returns an API error', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await stubGrants(page, ['*://forum.test/*']);
  await page.reload();
  await openSections(page);
  await expect(page.locator('.acc-row')).toHaveCount(1);
  await page.evaluate(() => {
    chrome.permissions.contains = (_need, cb) => {
      Object.defineProperty(chrome.runtime, 'lastError', {
        configurable: true, value: { message: 'Verification unavailable' },
      });
      try { cb(); } finally { delete chrome.runtime.lastError; }
    };
  });
  await page.locator('.acc-revoke').click();
  await expect(page.locator('.acc-row')).toHaveCount(0);
  await expect(page.locator('#saved.error')).toHaveText("Couldn't save — try again");
});

test('Site access includes a parent wildcard used by a scoped subdomain rule', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId) + '?site=forum.example.test');
  await page.evaluate(() => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'forum.example.test', mode: 'auto', auto: true }] },
  }));
  await stubGrants(page, ['*://*.example.test/*', '*://other.test/*']);
  await page.reload();
  await openSections(page);
  const rows = page.locator('.acc-row');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('*.example.test');
  await expect(rows.locator('.acc-why')).toHaveText('Granted for auto-open.');
});

for (const action of ['uncheck the last auto rule', 'revoke the redundant grant']) {
  test(`Site access keeps the parent wildcard and shows Saved when you ${action}`, async ({ page, extensionId }) => {
    const parent = '*://*.example.test/*';
    const explicit = '*://forum.example.test/*';
    const uncheck = action === 'uncheck the last auto rule';
    await page.goto(optionsUrl(extensionId));
    if (uncheck) {
      await page.evaluate(() => chrome.storage.sync.set({
        obr_settings: { siteRules: [{ match: 'forum.example.test', mode: 'auto', auto: true }] },
      }));
    }
    await stubGrants(page, uncheck ? [parent] : [parent, explicit]);
    await page.reload();
    await openSections(page);
    await expect(page.locator('.acc-row')).toHaveCount(uncheck ? 1 : 2);
    await page.evaluate(() => {
      chrome.permissions.contains = ({ origins }, cb) => cb(origins.every((origin) =>
        window.__granted.includes(origin) || (window.__granted.includes('*://*.example.test/*')
          && /^\*:\/\/(?:.+\.)?example\.test\/\*$/.test(origin))));
    });
    if (uncheck) {
      await page.locator('.site-row .site-auto input').uncheck();
      await expect(page.locator('.acc-why')).toHaveText('Not used by any auto-open rule.');
    } else {
      await page.locator('.acc-row', { hasText: 'forum.example.test' }).locator('.acc-revoke').click();
      await expect(page.locator('.acc-row')).toHaveCount(1);
    }
    await expect(page.locator('#saved.show')).toHaveText('Saved ✓');
    expect(await page.evaluate(() => window.__granted)).toEqual([parent]);
  });
}

// The broad grant subsumes every row under it, so its explanation has to read first.
test('Site access lists the broad grant first, labelled as covering everything', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await stubGrants(page, ['*://zzz.test/*', '<all_urls>', '*://aaa.test/*']);
  await page.reload();
  await openSections(page);

  const rows = page.locator('.acc-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('.acc-org')).toContainText('All sites');
  await expect(rows.nth(0).locator('.acc-why')).toContainText('Covers every site');
  await expect(rows.nth(1).locator('.acc-org')).toContainText('aaa.test'); // then alphabetical
  await expect(rows.nth(2).locator('.acc-org')).toContainText('zzz.test');
});

// A per-site origin normally comes from an auto-open rule — but Chrome lets the user add
// sites by hand in its own Site access box, and those have no rule behind them. Asserting
// "Granted for auto-open" there would be a lie on the card built to avoid exactly that.
test('Site access only claims "for auto-open" when a rule actually uses the grant', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'ruled.test', mode: 'auto', auto: true }] },
  }, res)));
  await stubGrants(page, ['*://ruled.test/*', '*://www.ruled.test/*', '*://handadded.test/*']);
  await page.reload();
  await openSections(page);

  const rowFor = (host) => page.locator('.acc-row', { hasText: host }).locator('.acc-why');
  await expect(rowFor('ruled.test')).toHaveText('Granted for auto-open.');
  await expect(rowFor('handadded.test')).toHaveText('Not used by any auto-open rule.');
});

// Scoping follows the rule/pick lists, with one deliberate exception: the broad grant stays
// visible, because it is what explains why the focused site still counts as granted.
test('Site access scopes to ?site= but always keeps the broad grant', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId) + '?site=kept.test');
  await stubGrants(page, ['<all_urls>', '*://kept.test/*', '*://other.test/*']);
  await page.reload();
  await openSections(page);

  const rows = page.locator('.acc-row');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#siteAccess')).toContainText('All sites');
  await expect(page.locator('#siteAccess')).toContainText('kept.test');
  await expect(page.locator('#siteAccess')).not.toContainText('other.test');
});

// With <all_urls> held, contains() is true for every site — so a per-site grant adds nothing.
// The card must SAY so rather than let the user find out by clicking Revoke, and the checkbox
// must not request access it already has (which is what put a redundant example.com row beside
// "All sites" in the first place).
test('under a broad grant, per-site rows read as redundant and Auto-open asks for nothing', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({
    obr_settings: { siteRules: [{ match: 'example.com', mode: 'auto' }] },   // rule exists, auto OFF
  }, res)));
  await stubGrants(page, ['<all_urls>', '*://legacy.test/*']);
  await page.reload();
  await openSections(page);
  await page.evaluate(() => { window.__requested = []; const r = chrome.permissions.request;
    chrome.permissions.request = (need, cb) => { window.__requested.push(need); return r(need, cb); }; });

  // The pre-existing per-site row is labelled redundant, not "granted for auto-open".
  await expect(page.locator('.acc-row', { hasText: 'legacy.test' }).locator('.acc-why'))
    .toContainText('Redundant');

  // Ticking Auto-open must NOT ask for an origin the broad grant already covers.
  await page.locator('.site-row .site-auto input').first().click();
  await expect.poll(() => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings.siteRules[0].auto)))))
    .toBe(true);
  // Neither must adding a rule with Auto-open ticked.
  await page.locator('#siteHost').fill('added.test');
  await page.locator('#siteAuto').check();
  await page.locator('#siteAddBtn').click();
  await expect.poll(() => page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings.siteRules.find((r) => r.match === 'added.test')))))).toMatchObject({ auto: true });
  expect(await page.evaluate(() => window.__requested)).toEqual([]); // no redundant grant created
});

test('without a broad grant, adding a rule with Auto-open ticked asks for that site, and a refusal leaves it off', async ({ page, extensionId }) => {
  await stubGrants(page, []);
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await page.evaluate(() => { window.__requested = [];
    chrome.permissions.request = (need, cb) => { window.__requested.push(need); cb(false); }; });
  await page.locator('#siteHost').fill('added.test');
  await page.locator('#siteAuto').check();
  await page.locator('#siteAddBtn').click();
  await expect(page.locator('.site-row')).toHaveCount(1); // the rule is kept
  await expect(page.locator('.site-row .site-auto input')).not.toBeChecked();
  expect(await page.evaluate(() => window.__requested)).toEqual([{ origins: ['*://added.test/*', '*://www.added.test/*'] }]);
});

// The ZIP prompt now names the exact origins it will fetch from, with a quiet opt-out to a
// broad grant. Regression guard for a CSS trap: `.link { display: block }` beats the UA's
// `[hidden] { display: none }` (equal specificity, later rule), so the hidden attribute alone
// did NOT hide the all-sites button — it leaked into the auto-open flow, which must never
// offer it. The `hidden` attribute is load-bearing here; assert both flows.
test('the permission prompt lists the ZIP origins and offers all-sites only for ZIP', async ({ page, extensionId, serviceWorker }) => {
  const permUrl = (ask) => seedPrompt(serviceWorker, extensionId, ask);

  await page.goto(await permUrl({ origins: ['https://i.cdn.test/*', 'https://img.other.test/*'] }));
  await expect(page.locator('#origins li')).toHaveCount(2);
  await expect(page.locator('#origins')).toContainText('i.cdn.test');
  await expect(page.locator('#origins')).toContainText('img.other.test');
  await expect(page.locator('#allowAll')).toBeVisible();      // the deliberate escape hatch
  await expect(page.locator('#allowAllHint')).toBeVisible();  // …with its tradeoff explained
  await expect(page.locator('#allowAllHint')).toContainText('all sites');

  // Auto-open asks for ONE site and names it in the prose — no list, and crucially no
  // one-tap upgrade to every site.
  await page.goto(await permUrl({ reason: 'auto-open', host: 'example.com', origins: ['*://example.com/*'] }));
  await expect(page.locator('#why')).toContainText('example.com'); // drawn: the rest is hidden before that too
  await expect(page.locator('#origins')).toBeHidden();
  await expect(page.locator('#allowAll')).toBeHidden();
  await expect(page.locator('#allowAllHint')).toBeHidden();   // no broad-grant pitch in the auto-open flow
});

// The ZIP flow mints host patterns, and Chrome's own Site access box (plus older installs) can
// produce SCHEME-SPECIFIC ones. originHost must parse those too: an unparsed grant loses its
// label, is dropped by ?site= scoping (the scoped view would claim no access while access
// exists), and reads as unused. Every other card test seeds only `*://` shapes, so this is the
// one that would have caught it.
test('Site access parses scheme-specific grants, not just the *:// shape', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await stubGrants(page, ['https://i.cdn.test/*', 'http://legacy.test/*', '*://plain.test/*']);
  await page.reload();
  await openSections(page);

  const labels = () => page.locator('.acc-org').allInnerTexts();
  await expect(page.locator('.acc-row')).toHaveCount(3);
  const shown = (await labels()).map((t) => t.split('\n')[0]);
  expect(shown).toEqual(['i.cdn.test', 'legacy.test', 'plain.test']); // hosts, not raw patterns

  // …and site scoping finds a scheme-specific grant for the focused host.
  await page.goto(optionsUrl(extensionId) + '?site=i.cdn.test');
  await openSections(page);
  await expect(page.locator('.acc-row')).toHaveCount(1);
  await expect(page.locator('.acc-org').first()).toContainText('i.cdn.test');
});

// Both extension-page footers carry "Share with a friend". What the click handed the clipboard
// is the outcome, so capture it, and check each page tags the link with its own surface.
test('the welcome + options "Share with a friend" links copy their own tagged invite', async ({ page, extensionId }) => {
  for (const [file, surface] of [['src/welcome.html', 'welcome'], ['src/options/options.html', 'options']]) {
    await page.goto(`chrome-extension://${extensionId}/${file}`);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } } }));
    const link = page.locator('#share-link');
    await expect(link).toHaveText('Share with a friend');
    await link.click();
    await expect.poll(() => page.evaluate(() => window.__copied || '')).toContain(`?ref=share-${surface}`);
    await expect(link).toContainText('Invite copied');
    await expect(link).toHaveText('Share with a friend', { timeout: 5000 }); // the label comes back
  }
});

// Reading font → Your fonts. Chrome's installed-font list (queryLocalFonts) and its permission
// are stubbed: a headless profile cannot answer the permission prompt, and the fonts a CI
// machine has installed are not ours to assert on.
async function stubLocalFonts(page, { state = 'prompt', refuse = false } = {}) {
  await page.addInitScript(({ state, refuse }) => {
    window.__lfCalls = 0;
    window.__lfState = state;
    window.queryLocalFonts = async () => {
      window.__lfCalls++;
      if (refuse) { window.__lfState = 'denied'; throw new DOMException('denied', 'NotAllowedError'); } // Block on the prompt
      return [{ family: 'Zeta Sans' }, { family: '.Hidden System' }, { family: 'Alpha Serif' }, { family: 'Alpha Serif' }];
    };
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (d) => (d && d.name === 'local-fonts'
      ? Promise.resolve({ state: window.__lfState }) : query(d));
  }, { state, refuse });
}
// The raw stored settings (not merged over the defaults), so an unwritten key reads undefined.
const storedRaw = (page) => page.evaluate(() => new Promise((res) =>
  chrome.storage.sync.get('obr_settings', (d) => res(d.obr_settings || {}))));
const chipNames = (page) => page.locator('#fontChips .font-chip > span');

test('Your fonts: typing adds only a value CSS takes, and adding never changes the reading font', async ({ page, extensionId }) => {
  await stubLocalFonts(page);
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await expect(chipNames(page)).toHaveText(['Serif', 'Sans-serif', "This site's font"]);
  expect(await page.locator('#fontFamily option').evaluateAll((os) => os.map((o) => o.value))).toEqual(['serif', 'sans', 'site']);
  await expect(page.locator('#fontAddBack')).toBeHidden();

  await page.fill('#fontInput', 'Courier New, monospace');
  // The preview draws the typed value, backed by the reader's own serif stack.
  expect(await page.locator('#fontPreview').evaluate((el) => el.style.fontFamily)).toMatch(/^"?Courier New"?, monospace, Georgia/);
  await page.locator('#fontInput').press('Enter');
  await expect.poll(() => storedRaw(page).then((s) => s.fontList)).toEqual(['serif', 'sans', 'site', 'Courier New, monospace']);
  expect((await storedRaw(page)).fontFamily).toBeUndefined();
  await expect(page.locator('#fontInput')).toHaveValue('');
  await expect(chipNames(page)).toHaveText(['Serif', 'Sans-serif', "This site's font", 'Courier New']);

  await page.fill('#fontInput', 'Broken "Quote');
  await expect(page.locator('#fontInputError')).toBeVisible();
  await page.locator('#fontInput').press('Enter');
  await page.waitForTimeout(300);
  expect((await storedRaw(page)).fontList).toHaveLength(4); // refused: the error line says why
  await page.fill('#fontInput', '');

  await page.selectOption('#fontFamily', 'Courier New, monospace'); // the dropdown is what picks
  await expect.poll(() => storedRaw(page).then((s) => s.fontFamily)).toBe('Courier New, monospace');
});

test('Your fonts: removing the font in use moves to the first one left, and a built-in can come back', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_settings: { fontFamily: 'sans', siteFonts: { 'a.example': 'serif' } } }, res)));
  await page.reload();
  await openSections(page);
  await expect(page.locator('#fontFamily')).toHaveValue('sans');

  await page.locator('#fontChips .font-chip', { hasText: 'Sans-serif' }).locator('button').click();
  await expect.poll(() => storedRaw(page)).toMatchObject({ fontList: ['serif', 'site'], fontFamily: 'serif' });
  expect((await storedRaw(page)).siteFonts).toEqual({ 'a.example': 'serif' }); // a read-modify-write
  await expect(page.locator('#fontFamily')).toHaveValue('serif');

  await expect(page.locator('#fontAddBack button')).toHaveText(['+ Sans-serif']);
  await page.click('#fontAddBack button');
  await expect.poll(() => storedRaw(page).then((s) => s.fontList)).toEqual(['serif', 'site', 'sans']);
  await expect(page.locator('#fontAddBack')).toBeHidden();
});

test('Your fonts: removing one not in use keeps the font; removing the last switches to This site\'s font', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_settings: { fontList: ['Yeti Mono', 'Xena Serif', 'Zeta Sans'], fontFamily: 'Zeta Sans' } }, res)));
  await page.reload();
  await openSections(page);
  await expect(page.locator('#fontFamily')).toHaveValue('Zeta Sans');
  const remove = (name) => page.locator('#fontChips .font-chip', { hasText: name }).locator('button').click();

  await remove('Yeti Mono'); // not the one in use, and not the first left after it goes
  await expect.poll(() => storedRaw(page)).toMatchObject({ fontList: ['Xena Serif', 'Zeta Sans'], fontFamily: 'Zeta Sans' });
  await remove('Xena Serif');
  await expect.poll(() => storedRaw(page).then((s) => s.fontList)).toEqual(['Zeta Sans']);
  await remove('Zeta Sans');
  await expect.poll(() => storedRaw(page)).toMatchObject({ fontList: [], fontFamily: 'site' });
  await expect(page.locator('#fontFamily')).toHaveValue('site');
  await expect(page.locator('#fontAddBack button')).toHaveText(['+ Serif', '+ Sans-serif', "+ This site's font"]);
});

test('Your fonts: a full list refuses more, and says how many it holds', async ({ page, extensionId }) => {
  await stubLocalFonts(page, { state: 'granted' });
  await page.goto(optionsUrl(extensionId));
  const ten = ['serif', 'sans', 'site', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'Zeta Sans'];
  await page.evaluate((fontList) => new Promise((res) => chrome.storage.sync.set({ obr_settings: { fontList } }, res)), ten);
  await page.reload();
  await openSections(page);
  await expect(page.locator('#fontAddBtn')).toBeDisabled();
  await expect(page.locator('#fontFullNote')).toHaveText('Up to 10 fonts. Remove one to add another.');
  // Granted earlier: the list shows at once. A listed font can still be taken off; others can't go on.
  await expect(page.locator('#fontList button', { hasText: 'Alpha Serif' })).toBeDisabled();
  await expect(page.locator('#fontList button', { hasText: 'Zeta Sans' })).toBeEnabled();
});

test('Your fonts: the installed-font list asks only on click, then filters, and a click stars or unstars', async ({ page, extensionId }) => {
  await stubLocalFonts(page, { state: 'prompt' });
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await expect(page.locator('#fontListBtn')).toBeVisible();
  expect(await page.evaluate(() => window.__lfCalls)).toBe(0); // nothing asked before the click

  await page.click('#fontListBtn');
  const names = page.locator('#fontList button');
  await expect(names).toHaveText(['Alpha Serif', 'Zeta Sans']); // deduped, sorted, hidden faces dropped
  await expect(page.locator('#fontListBtn')).toBeHidden();
  expect(await names.nth(1).evaluate((el) => el.style.fontFamily)).toMatch(/^"?Zeta Sans"?, Georgia/); // drawn in itself

  await page.fill('#fontInput', 'zet');
  await expect(names).toHaveText(['Zeta Sans']);
  await names.first().click();
  await expect.poll(() => storedRaw(page).then((s) => s.fontList)).toEqual(['serif', 'sans', 'site', 'Zeta Sans']);
  await expect(names.first()).toHaveAttribute('aria-selected', 'true');
  await names.first().click(); // unstar
  await expect.poll(() => storedRaw(page).then((s) => s.fontList)).toEqual(['serif', 'sans', 'site']);
  await expect(names.first()).toHaveAttribute('aria-selected', 'false');
});

test('Your fonts: a refused font permission leaves typing working', async ({ page, extensionId }) => {
  await stubLocalFonts(page, { state: 'prompt', refuse: true });
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await page.click('#fontListBtn');
  await expect(page.locator('#fontListNote')).toBeVisible();
  await expect(page.locator('#fontListBtn')).toBeHidden(); // blocked: asking again would do nothing
  await expect(page.locator('#fontList')).toBeHidden();
  await page.fill('#fontInput', 'Georgia');
  await page.click('#fontAddBtn');
  await expect.poll(() => storedRaw(page).then((s) => s.fontList)).toEqual(['serif', 'sans', 'site', 'Georgia']);
});

test('Site fonts: listed with the per-site data, and removing one keeps the others', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteFonts: { 'b.example': '"Obr X", serif', 'a.example': 'sans' } } }, res)));
  await page.reload();
  await openSections(page);
  const rows = page.locator('#siteFonts .pick-row');
  await expect(rows.locator('.pick-host')).toHaveText(['a.example', 'b.example']);
  await expect(rows.nth(1)).toContainText('Obr X');
  await expect(page.locator('#siteFontsCount')).toHaveText('(2)');
  await rows.nth(0).locator('.site-remove').click();
  await expect.poll(() => storedRaw(page).then((s) => s.siteFonts)).toEqual({ 'b.example': '"Obr X", serif' });
  await expect(rows.locator('.pick-host')).toHaveText(['b.example']);
});

test('Site fonts: scoped to one site from the reader, Show all lists every site again', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_settings: { siteFonts: { 'a.example': 'sans', 'b.example': 'serif' } } }, res)));
  await page.goto(optionsUrl(extensionId) + '?site=a.example');
  await openSections(page);
  const hosts = page.locator('#siteFonts .pick-host');
  await expect(hosts).toHaveText(['a.example']);
  await page.click('#siteFilterClear');
  await expect(hosts).toHaveText(['a.example', 'b.example']);
});

test('Removed from articles: one box per site, a rule a line, edited and deleted in place', async ({ page, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await openSections(page);
  await expect(page.locator('#removed')).toContainText('No removal rules yet.');
  const stored = () => page.evaluate(() => new Promise((res) => chrome.storage.sync.get('obr_removed', (d) =>
    res(Object.fromEntries(Object.entries(d.obr_removed || {}).map(([h, e]) => [h, e.r]))))));
  // Written by a reader in another tab: the open list follows.
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_removed: {
    'a.example': { r: ['css:.promo', 'Also:'], t: 1 }, 'b.example': { r: ['css:.card'], t: 2 },
  } }, res)));
  await expect(page.locator('#removed .pick-host')).toHaveText(['a.example', 'b.example']);
  await expect(page.locator('#removedCount')).toHaveText('(3)');
  const area = page.locator('#removed .pick-row', { hasText: 'a.example' }).locator('textarea');
  await expect(area).toHaveValue('css:.promo\nAlso:');

  await area.fill('css:.promo >\nAlso:');                        // half-typed: shown as wrong, not saved
  await expect(page.locator('#removed .pick-valid.bad')).toHaveCount(1);
  await area.blur();
  expect((await stored())['a.example']).toEqual(['css:.promo', 'Also:']);
  await area.fill('css:.promo > p\n\nRead more');
  await expect(page.locator('#removed .pick-valid.bad')).toHaveCount(0);
  await area.blur();
  await expect.poll(async () => (await stored())['a.example']).toEqual(['css:.promo > p', 'Read more']);

  // A box by its words is no plain selector, and one such line must not hold up the list.
  await area.fill('css:div.box "Reader offers" +\ncss:a "Our "partner""*');
  await expect(page.locator('#removed .pick-valid.bad')).toHaveCount(0);
  await area.blur();
  await expect.poll(async () => (await stored())['a.example']).toEqual(['css:div.box "Reader offers" +', 'css:a "Our "partner""*']);
  await area.fill('css:div > "Reader offers"');                  // its selector is still read
  await expect(page.locator('#removed .pick-valid.bad')).toHaveCount(1);

  // What the store would drop is wrong too, not lost in silence.
  await area.fill('Read more\n' + 'x'.repeat(301));
  await expect(page.locator('#removed .pick-valid.bad')).toHaveCount(1);
  await area.fill(Array.from({ length: 41 }, (_, i) => 'Line ' + i).join('\n'));
  await expect(page.locator('#removed .pick-valid.bad')).toHaveCount(1);

  // On to the next site's list: saving the first one leaves the caret and the typed text alone.
  await area.fill('Read more');
  const next = page.locator('#removed .pick-row', { hasText: 'b.example' }).locator('textarea');
  await next.click();
  await page.keyboard.press('End');
  await page.keyboard.type('-wide');
  await expect.poll(async () => (await stored())['a.example']).toEqual(['Read more']);
  await page.waitForTimeout(200);
  await page.keyboard.type(' > p');
  await expect(next).toHaveValue('css:.card-wide > p');
  await expect(page.locator('#removedCount')).toHaveText('(2)');

  await area.fill('');                                           // no line left: the site goes
  await area.blur();
  await expect(page.locator('#removed .pick-host')).toHaveText(['b.example']);
  await page.locator('#removed .site-remove').click();
  await expect(page.locator('#removed')).toContainText('No removal rules yet.');
  expect(await stored()).toEqual({});
});

test('Edit rules lands on that site’s removal rules; Reset clears them all', async ({ page, serviceWorker, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) => chrome.storage.sync.set({ obr_removed: {
    'a.example': { r: ['css:.promo'], t: 1 }, 'b.example': { r: ['css:.card'], t: 2 },
  } }, res)));
  await serviceWorker.evaluate(() => openOptionsForSite('b.example', 'removed'));
  await expect(page.locator('#perSiteSection')).toHaveJSProperty('open', true);
  await expect(page.locator('#removed .pick-host')).toHaveText(['b.example']);
  await expect(page.locator('#removed')).toBeInViewport();
  await page.locator('#siteFilterClear').click();
  await expect(page.locator('#removed .pick-host')).toHaveCount(2);
  await page.locator('#reset').click();
  await expect(page.locator('#removed')).toContainText('No removal rules yet.');
  expect(await page.evaluate(() => new Promise((res) => chrome.storage.sync.get('obr_removed', res)))).toEqual({});
});

test("More fonts lands on the font setting, even with the Reader card collapsed", async ({ page, serviceWorker, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  const card = page.locator('details.card', { has: page.locator('#fontRow') });
  await card.evaluate((d) => { d.open = false; });
  // The worker's side of the Aa menu's More fonts: stash, then focus this open Options tab.
  await serviceWorker.evaluate(() => openOptionsForSite('', 'font'));
  await expect.poll(() => card.evaluate((d) => d.open)).toBe(true);
  await expect(page.locator('#fontRow')).toBeInViewport();
  await expect.poll(() => page.evaluate(() => new Promise((res) =>
    chrome.storage.local.get('obr_options_focus', (d) => res(d.obr_options_focus ?? null))))).toBeNull(); // consumed
});

/* The reader's own settings, shared with an OPEN reader in another tab. The reader runs as an
 * extension page (openReaderInExtension), so both tabs read and write the one real
 * chrome.storage.sync and every change crosses tabs the way it does for a user. */
const readerSpine = (reader) => reader.evaluate(() => {
  const sr = document.getElementById('obr-host').shadowRoot;
  return { shown: getComputedStyle(sr.querySelector('.obr-spine')).display !== 'none',
    gap: sr.querySelector('.obr-pages').style.columnGap };
});
const readerPaperW = (reader) => reader.evaluate(() =>
  document.getElementById('obr-host').shadowRoot.querySelector('.obr-paper').getBoundingClientRect().width);
const readerAaWidth = (reader) => reader.evaluate(() => {
  const sr = document.getElementById('obr-host').shadowRoot;
  return { value: sr.querySelector('input.obr-width').value, readout: sr.querySelector('.obr-width-val').textContent };
});
// Set an Options slider the way a drag does: input while moving, change on release.
const setSlider = (page, id, value) => page.locator('#' + id).evaluate((el, v) => {
  el.value = String(v === 'top' ? el.max : v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, value);

test('Spine shadow: ticked for settings saved before it existed, and the open reader follows the box', async ({ page, context, extensionId }) => {
  await page.goto(optionsUrl(extensionId));
  await page.evaluate(() => new Promise((res) =>
    chrome.storage.sync.set({ obr_settings: { gutter: 100, fontSize: 22 } }, res))); // no spineShadow key
  const reader = await context.newPage();
  await openReaderInExtension(reader, extensionId);
  await page.reload();
  await openSections(page);
  const box = page.locator('#spineShadow');
  await expect(box).toBeChecked();
  expect(await readerSpine(reader)).toEqual({ shown: true, gap: '100px' });

  await box.uncheck();
  await expect.poll(() => readerSpine(reader)).toEqual({ shown: false, gap: '100px' }); // the gap stays
  expect(await storedRaw(page)).toMatchObject({ gutter: 100, fontSize: 22, spineShadow: false });

  await box.check();
  await expect.poll(() => readerSpine(reader)).toEqual({ shown: true, gap: '100px' });
});

test('Font size has the same limits on the Options slider and in the open reader', async ({ page, context, extensionId }) => {
  const reader = page;
  await openReaderInExtension(reader, extensionId);
  const options = await context.newPage();
  await options.goto(optionsUrl(extensionId));
  await expect(options.locator('#fontSize')).toHaveValue('19'); // the default
  const size = async () => (await readState(reader)).fontSize;
  // At each end the slider takes the reader there, one more press goes no further, and one back works.
  for (const [end, px, past, back, step] of [['top', 60, '+', '-', 59], [0, 14, '-', '+', 15]]) {
    await setSlider(options, 'fontSize', end); // below the range, a slider stops at its lowest
    await expect.poll(size).toBe(px);
    await reader.keyboard.press(past);
    expect(await size()).toBe(px);
    await reader.keyboard.press(back);
    expect(await size()).toBe(step);
  }
});

test('Max book width is one setting: set in Aa it shows in Options, set in Options it shows in the open reader', async ({ page, context, extensionId }) => {
  const reader = page;
  await openReaderInExtension(reader, extensionId);
  await clickInReader(reader, '[data-pop="type"]');
  await reader.locator('#obr-host >> input.obr-width').focus();
  await reader.keyboard.press('Home'); // the track's narrowest stop, not the first page
  await expect.poll(() => readerPaperW(reader)).toBe(800);

  const options = await context.newPage();
  await options.goto(optionsUrl(extensionId));
  await expect(options.locator('#maxBookWidth')).toHaveValue('800');
  await expect(options.locator('#maxBookWidthVal')).toHaveText('800');

  await setSlider(options, 'maxBookWidth', 1000);
  await expect.poll(() => readerPaperW(reader)).toBe(1000); // live, no reload
  expect(await readerAaWidth(reader)).toEqual({ value: '1000', readout: '1000 px' });
  await reader.evaluate(() => OBR.close());
  await openReader(reader);
  expect(await readerPaperW(reader)).toBe(1000);

  // Options' Full is Aa's Full.
  await setSlider(options, 'maxBookWidth', 'top');
  await expect.poll(() => readerAaWidth(reader)).toEqual({ value: '1240', readout: 'Full' });
  expect((await storedRaw(options)).maxBookWidth).toBe(0);
});
