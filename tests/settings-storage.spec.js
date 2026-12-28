/* Stored maps and objects survive a failed storage read.
 *
 * settings.js runs in a VM realm with a synthetic chrome.storage, so a read can fail with a
 * callback-scoped runtime.lastError exactly as Chrome reports it. */

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../src/content/settings.js', import.meta.url), 'utf8');

// When requested, the first read of the seeded key fails once.
function settingsRealm(seed, { rejectRead = false } = {}) {
  const data = structuredClone(seed);
  const runtime = { lastError: null };
  let writes = 0;
  const area = {
    get(keys, callback) {
      const snapshot = structuredClone(data);
      const failed = rejectRead && (Array.isArray(keys) ? keys : [keys]).includes(Object.keys(seed)[0]);
      queueMicrotask(() => {
        runtime.lastError = failed ? { message: 'Synthetic storage read failure' } : null;
        try { callback(failed ? undefined : snapshot); }
        finally { runtime.lastError = null; if (failed) rejectRead = false; }
      });
    },
    set(values, callback) {
      writes++;
      Object.assign(data, structuredClone(values));
      queueMicrotask(() => callback());
    },
  };
  const realm = vm.createContext({
    chrome: { runtime, storage: { sync: area, local: area } },
    URL, TextEncoder, console, setTimeout, clearTimeout,
  });
  const script = new vm.Script(source, { filename: 'settings.js' });
  const inject = () => script.runInContext(realm);
  inject();
  return { OBR: realm.OBR, inject, data, get writes() { return writes; } };
}

test('a second injection shares the pending pick write with the first one', async () => {
  const { OBR, inject } = settingsRealm({});
  const first = OBR.savePick('first.example', '#first');
  inject();
  const second = OBR.savePick('second.example', '#second');
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(await OBR.loadPick('first.example')).toBe('#first');
  expect(await OBR.loadPick('second.example')).toBe('#second');
});

const cases = [
  {
    name: 'saved picks (map replacement)',
    seed: { obr_picks: { 'kept.example': { sel: '#kept', t: 1 } } },
    mutate: (obr) => obr.savePick('added.example', '#new', 2),
    failure: false,
  },
  {
    name: 'reading positions (map merge update)',
    seed: { obr_positions: { 'https://kept.example/article': { f: 0.5, ms: 300, t: 1 } } },
    mutate: (obr) => obr.savePosition('https://added.example/article', 0.2, 2),
    failure: false,
  },
  {
    name: 'removal rules (map merge update)',
    seed: { obr_removed: { 'kept.example': { r: ['css:.promo', 'Also:'], t: 1 } } },
    mutate: (obr) => obr.editRemoved('added.example', (rules) => rules.concat('css:.card'), 2),
    failure: false,
  },
  {
    name: 'lifetime totals (object patch)',
    seed: { obr_lifetime: { articles: 9, ms: 500 } },
    mutate: (obr) => obr.bumpLifetime({ articles: 1 }),
    failure: null,
  },
];

for (const { name, seed, mutate, failure } of cases) {
  test(`${name}: a failed read keeps the stored records and the next save still works`, async () => {
    const realm = settingsRealm(seed, { rejectRead: true });
    expect(await mutate(realm.OBR)).toBe(failure);
    expect(realm.writes).toBe(0);
    expect(realm.data).toEqual(seed);

    const success = await mutate(realm.OBR);
    expect(success).not.toBe(false);
    expect(success).not.toBeNull();
    expect(realm.writes).toBe(1);
    if (seed.obr_picks) expect(realm.data.obr_picks['kept.example']).toEqual(seed.obr_picks['kept.example']);
    if (seed.obr_removed) expect(realm.data.obr_removed['kept.example']).toEqual(seed.obr_removed['kept.example']);
    if (seed.obr_positions) expect(realm.data.obr_positions['https://kept.example/article']).toEqual(seed.obr_positions['https://kept.example/article']);
    if (seed.obr_lifetime) expect(realm.data.obr_lifetime).toEqual({ articles: 10, ms: 500 });
  });
}

test('removal rules: tidied, never doubled, the newest kept past the limit, an emptied site gone', async () => {
  const { OBR, data } = settingsRealm({});
  const rules = () => data.obr_removed && data.obr_removed['a.example'] && Array.from(data.obr_removed['a.example'].r);
  await OBR.editRemoved('a.example', (r) => r.concat('  Also: \n more ', 'css:', '', 'css:.card', 'x'.repeat(OBR.REMOVED_RULE_MAX_LEN + 1)));
  await OBR.editRemoved('a.example', (r) => r.concat('css:.card'));
  expect(rules()).toEqual(['Also: more', 'css:.card']);
  await OBR.saveRemoved('a.example', Array.from({ length: OBR.REMOVED_PER_HOST_MAX + 1 }, (_, i) => 'css:.n' + i));
  expect(rules().length).toBe(OBR.REMOVED_PER_HOST_MAX);
  expect(rules().at(-1)).toBe('css:.n' + OBR.REMOVED_PER_HOST_MAX);
  await OBR.editRemoved('a.example', () => []);
  expect(rules()).toBeUndefined();
  expect(Object.keys(data.obr_removed)).toEqual([]);
});

for (const { key, field, edit, load, prefix, success, failure } of [
  {
    key: 'obr_hidden', field: 'p', edit: 'editHidden', load: 'loadHidden',
    prefix: 'images.example/', success: (rules) => rules, failure: null,
  },
  {
    key: 'obr_removed', field: 'r', edit: 'editRemoved', load: 'loadRemoved',
    prefix: 'css:.', success: () => true, failure: false,
  },
]) {
  const rulesFor = (count) => Array.from({ length: count }, (_, i) =>
    prefix + '文🙂'.repeat(80) + i);

  test(`${key}: multibyte edits prune the oldest sites and preserve the complete new rules`, async () => {
    const rules = rulesFor(2);
    const seed = Object.fromEntries(Array.from({ length: 6 }, (_, i) =>
      [`site${i}.example`, { [field]: rules, t: 1000 + i }]));
    const { OBR, data } = settingsRealm({ [key]: seed });

    expect(await OBR[edit]('new.example', () => rules, 2000)).toEqual(success(rules));
    expect(Buffer.byteLength(key + JSON.stringify(data[key]), 'utf8')).toBeLessThanOrEqual(7500);
    expect(await OBR[load]('new.example')).toEqual(rules);
    expect(await OBR[load]('site5.example')).toEqual(rules);
    expect(await OBR[load]('site0.example')).toEqual([]);
  });

  test(`${key}: rejects a single oversize entry and keeps unrelated rules`, async () => {
    const seed = { [key]: { 'kept.example': { [field]: rulesFor(1), t: 1000 } } };
    const realm = settingsRealm(seed);

    expect(await realm.OBR[edit]('new.example', () => rulesFor(14), 2000)).toBe(failure);
    expect(realm.writes).toBe(0);
    expect(realm.data).toEqual(seed);
  });
}

test('savePick keeps the current edit in a full map when this device clock is behind', async () => {
  const picks = Object.fromEntries(Array.from({ length: 50 }, (_, i) =>
    [`site${i}.example`, { sel: '#article', t: 1000 + i }]));
  const { OBR, data } = settingsRealm({ obr_picks: picks });

  expect(await OBR.savePick('new.example', '#new', 1)).toBe(true);
  expect(await OBR.loadPick('new.example')).toBe('#new');
  expect(await OBR.loadPick('site0.example')).toBeNull();
  expect(await OBR.loadPick('site49.example')).toBe('#article');
  expect(Object.keys(data.obr_picks)).toHaveLength(50);
});

test('savePick counts the storage key in the per-item budget', async () => {
  const { OBR } = settingsRealm({});
  const selector = '#' + 'x'.repeat(7460);
  // The JSON value occupies 7491 bytes. The nine-byte key brings it to 7500.
  expect(await OBR.savePick('a.example', selector, 1)).toBe(true);
  expect(await OBR.savePick('a.example', selector + 'x', 2)).toBe(false);
  expect(await OBR.loadPick('a.example')).toBe(selector);
});
