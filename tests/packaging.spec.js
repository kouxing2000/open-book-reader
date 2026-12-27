/* Guards the release artifact: `npm run package` must zip exactly the shippable
 * files and never leak dev files (package.json, scripts/, node_modules, .env).
 * No browser — runs the real packaging script and inspects the resulting zip. */

import { test, expect } from '@playwright/test';
import { execSync, spawnSync } from 'child_process';
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('package-extension.js produces a clean, complete zip', () => {
  execSync('node scripts/package-extension.js', { cwd: ROOT, stdio: 'ignore' });

  const entries = execSync('unzip -Z1 dist.zip', { cwd: ROOT })
    .toString()
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  // Shippable files present, manifest at the zip root.
  expect(entries).toContain('manifest.json');
  expect(entries).toContain('src/background.js');
  expect(entries).toContain('src/content/reader.style.js');
  expect(entries).toContain('src/content/reader.js');
  expect(entries).toContain('src/content/sentinel.js'); // auto-open registers this at runtime — a miss ships a dead feature
  expect(entries).toContain('icons/icon128.png');
  // Localization must ship: the default locale is load-bearing (manifest declares
  // default_locale), and the translated locales are the whole point of shipping them.
  expect(entries).toContain('_locales/en/messages.json');
  expect(entries).toContain('_locales/ru/messages.json');

  const shipped = ['manifest.json'];
  for (const dir of ['src', 'icons', '_locales']) {
    for (const file of fs.readdirSync(path.join(ROOT, dir), { recursive: true })) {
      const name = path.join(dir, file);
      if (fs.statSync(path.join(ROOT, name)).isFile()) shipped.push(name);
    }
  }
  expect(entries.filter((e) => !e.endsWith('/')).sort()).toEqual(shipped.sort());

  // Dev / secret files must NOT be in the package.
  const forbidden = ['package.json', 'package-lock.json', '.env', 'node_modules', 'scripts', 'tests'];
  for (const bad of forbidden) {
    const leaked = entries.filter((e) => e === bad || e.startsWith(bad + '/'));
    expect(leaked, `dev file leaked into package: ${leaked.join(', ')}`).toEqual([]);
  }
});

test('packaging rejects missing injected code and extension pages before producing a ZIP', ({}, info) => {
  const dir = info.outputPath('extension');
  const missing = ['src/content/notice.js', 'src/blocked.js', 'src/blocked.html',
    'src/report.js', 'src/report.html', 'src/welcome.js', 'src/welcome.html'];
  for (const name of ['package.json', 'scripts/package-extension.js', 'manifest.json', 'src', 'icons', '_locales']) {
    fs.cpSync(path.join(ROOT, name), path.join(dir, name), {
      recursive: true, filter: (file) => !missing.includes(path.relative(ROOT, file)),
    });
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const result = spawnSync(process.execPath, ['scripts/package-extension.js'], { cwd: dir, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(1);
  for (const file of missing) expect(result.stdout).toContain(file);
  expect(fs.existsSync(path.join(dir, 'dist.zip'))).toBe(false);
});

test('the version script validates all edits first and commits only its own files', ({}, info) => {
  const dir = info.outputPath('version');
  const files = ['manifest.json', 'package.json', 'package-lock.json', 'CHANGELOG.md'];
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'scripts/bump-version.mjs'), path.join(dir, 'scripts/bump-version.mjs'));
  const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
  const initial = '{"version":"1.2.3"}';
  write('manifest.json', initial);
  write('package.json', initial);
  write('CHANGELOG.md', '## [Unreleased]\n\n- Fix\n');
  // Only a recorder is on PATH. No Git operation can reach a real working tree.
  fs.writeFileSync(path.join(dir, 'git'), '#!/bin/sh\necho "$*" >> calls\nif [ "$1" = status ]; then printf "%s" "$DIRTY"; fi\n', { mode: 0o755 });
  const run = (dirty = '') => spawnSync(process.execPath, ['scripts/bump-version.mjs'], {
    cwd: dir, env: { PATH: dir, DIRTY: dirty }, encoding: 'utf8',
  });
  expect(run(' D package-lock.json').status).toBe(1);
  expect(read('calls')).toContain('status --porcelain -- ' + files.join(' '));
  expect(read('manifest.json')).toBe(initial);
  write('package-lock.json', '{"version":"1.2.3","packages":{}}');
  const invalid = run();
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain('package-lock.json');
  expect(read('manifest.json')).toBe(initial);
  expect(read('package.json')).toBe(initial);

  write('package-lock.json', '{"version":"1.2.3","packages":{"":{"version":"1.2.3"},"dep":{"version":"3.0.0"}}}');
  const before = files.map(read);
  expect(run(' M manifest.json').status).toBe(1);
  expect(files.map(read)).toEqual(before);
  expect(read('calls')).not.toContain('commit');
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(read('calls').split('\n').filter((s) => s.startsWith('commit ')))
    .toEqual(['commit --only -m chore(release): v1.2.4 -- ' + files.join(' ')]);
  expect(JSON.parse(read('package-lock.json')).packages).toEqual({ '': { version: '1.2.4' }, dep: { version: '3.0.0' } });
  expect(read('CHANGELOG.md')).toContain('## [1.2.4]');
});

/* Every shipped script must PARSE, AS A CLASSIC SCRIPT. Cheap, browserless guard against a bug
 * class that has bitten this repo three times: reader.style.js returns the whole reader stylesheet
 * as a JS TEMPLATE LITERAL, so a stray backtick inside a CSS comment closes the string early and
 * the file dies with "Invalid or unexpected token". The symptom is remote from the cause — the
 * reader just throws "OBR._readerCSS is not a function" at runtime — and nothing else in the suite
 * fails fast on it, since a broken content script only surfaces once a test opens the reader.
 *
 * Uses `new vm.Script(...)`, NOT `node --check`: package.json sets "type": "module", so
 * `node --check foo.js` parses with the ESM goal, while these files are injected (and
 * importScripts'd) as CLASSIC scripts. Wrong goal = wrong answer in both directions — a stray
 * top-level import/await would pass --check yet be fatal when injected. Walks the filesystem
 * rather than `git ls-files`, so a newly added, not-yet-staged script is covered too — exactly
 * when a syntax slip is most likely. */
test('every shipped script parses as a classic script (no stray backticks in CSS template literals)', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : (e.name.endsWith('.js') ? [full] : []);
  });
  const files = walk(path.join(ROOT, 'src'));
  expect(files.length).toBeGreaterThan(5); // sanity: we really found the shipped set
  const broken = [];
  for (const f of files) {
    try { new vm.Script(fs.readFileSync(f, 'utf8'), { filename: f }); }
    catch (e) { broken.push(path.relative(ROOT, f) + ': ' + e.message); }
  }
  expect(broken).toEqual([]);
});
