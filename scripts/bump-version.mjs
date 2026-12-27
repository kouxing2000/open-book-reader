#!/usr/bin/env node

/**
 * Bump the extension version in lock-step across manifest.json + package.json,
 * then commit + tag; pushing the tag, once master's CI is green, triggers the release workflow.
 *
 * The Chrome Web Store rejects any upload whose version is not strictly higher
 * than the live one, so every release MUST move this number. This script is the
 * single source of that bump — never edit the two files by hand and let them drift.
 *
 * Usage:
 *   npm run bump            # patch: 0.1.0 -> 0.1.1
 *   npm run bump -- minor   # 0.1.0 -> 0.2.0
 *   npm run bump -- major   # 0.1.0 -> 1.0.0
 *   npm run bump -- 0.4.2   # explicit version
 *   npm run bump -- minor --no-git   # edit files only, no commit/tag
 *   npm run bump -- patch --allow-empty-changelog   # skip the empty-[Unreleased] guard
 *
 * Refuses to run if "## [Unreleased]" in CHANGELOG.md is empty (a shipped version with no
 * release notes is almost always a forgotten step) — override with --allow-empty-changelog.
 *
 * After it runs:  git push origin master, wait for its CI to pass, then git push origin <tag>
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { isDeepStrictEqual } from 'node:util';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(rootDir, 'manifest.json');
const pkgPath = path.join(rootDir, 'package.json');
const lockPath = path.join(rootDir, 'package-lock.json');
const changelogPath = path.join(rootDir, 'CHANGELOG.md');

const args = process.argv.slice(2);
const noGit = args.includes('--no-git');
const allowEmptyChangelog = args.includes('--allow-empty-changelog');
const bumpArg = args.find((a) => !a.startsWith('--')) || 'patch';

function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new Error(`Cannot parse version "${v}" (expected X.Y.Z)`);
  return m.slice(1, 4).map(Number);
}

function nextVersion(current, kind) {
  if (/^\d+\.\d+\.\d+$/.test(kind)) return kind; // explicit version
  const [maj, min, pat] = parse(current);
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  if (kind === 'patch') return `${maj}.${min}.${pat + 1}`;
  throw new Error(`Unknown bump "${kind}" (use patch|minor|major|X.Y.Z)`);
}

const manifestText = fs.readFileSync(manifestPath, 'utf8');
const pkgText = fs.readFileSync(pkgPath, 'utf8');
const manifest = JSON.parse(manifestText);
const current = manifest.version;
const next = nextVersion(current, bumpArg);

// Guard: must move strictly forward.
const cmp = (a, b) => {
  const A = parse(a);
  const B = parse(b);
  for (let i = 0; i < 3; i++) if (A[i] !== B[i]) return A[i] - B[i];
  return 0;
};
if (cmp(next, current) <= 0) {
  console.error(`❌ New version ${next} is not greater than current ${current}. Aborting.`);
  process.exit(1);
}

const tag = `v${next}`;
if (!noGit) {
  const existing = execFileSync('git', ['tag', '-l'], { cwd: rootDir, encoding: 'utf8' }).split('\n');
  if (existing.includes(tag)) {
    console.error(`❌ Tag ${tag} already exists. Aborting.`);
    process.exit(1);
  }
  // Check even optional files before deciding which ones to stamp. A pending deletion
  // would otherwise leave the previous version's lockfile or notes in the tag.
  const inputs = [manifestPath, pkgPath, lockPath, changelogPath].map((file) => path.basename(file));
  const dirty = execFileSync('git', ['status', '--porcelain', '--', ...inputs], { cwd: rootDir, encoding: 'utf8' });
  if (dirty) {
    console.error(`Release files have pending changes. Aborting before the bump.\n${dirty}`);
    process.exit(1);
  }
}

// Guard: refuse to roll an EMPTY "## [Unreleased]" into the release. Shipping a version
// with no release notes is almost always a forgotten step (it was this repo's v1.4.0
// near-miss — an empty section got promoted, then backfilling forced an amend + re-tag).
// Run BEFORE any file write so an abort leaves a clean tree. Escape hatch for a genuine
// no-notes release: --allow-empty-changelog.
if (fs.existsSync(changelogPath) && !allowEmptyChangelog) {
  const cl = fs.readFileSync(changelogPath, 'utf8');
  const hasUnreleased = /##[ \t]*\[Unreleased\]/.test(cl);
  if (hasUnreleased && !cl.includes(`## [${next}]`)) {
    const afterHeading = cl.slice(cl.search(/##[ \t]*\[Unreleased\]/)).replace(/##[ \t]*\[Unreleased\][^\n]*\n/, '');
    const nextIdx = afterHeading.search(/\n##[ \t]*\[/);
    // Body up to the next version heading — but drop link-reference-definition lines
    // (e.g. "[Unreleased]: https://.../compare/vX.Y.Z...HEAD"), which aren't release notes.
    // Without this, an empty [Unreleased] that is the LAST section would count its link def
    // as content and slip through.
    const body = (nextIdx === -1 ? afterHeading : afterHeading.slice(0, nextIdx))
      .replace(/^\[[^\]]+\]:\s.*$/gm, '')
      .trim();
    if (body.length === 0) {
      console.error(`❌ CHANGELOG.md "## [Unreleased]" is empty — refusing to cut ${next} with no release notes.`);
      console.error('   Add what changed under "## [Unreleased]", then re-run the bump.');
      console.error('   (Genuinely no user-facing notes? Re-run with --allow-empty-changelog.)');
      process.exit(1);
    }
  }
}

// Prepare every edit before writing. Preserve formatting and verify that the text
// replacement changed exactly the intended fields, including both lockfile versions.
const edits = new Map();
function planVersion(file, text) {
  const expected = JSON.parse(text);
  const targets = file === lockPath ? [expected, expected.packages?.['']] : [expected];
  for (const target of targets) {
    if (target?.version !== current) throw new Error(`Expected version ${current} in ${path.basename(file)}`);
    target.version = next;
  }
  let seen = 0;
  const updated = text.replace(/("version"\s*:\s*)"\d+\.\d+\.\d+"/g,
    (m, prefix) => seen++ < targets.length ? `${prefix}"${next}"` : m);
  if (!isDeepStrictEqual(JSON.parse(updated), expected)) throw new Error(`Unexpected version fields in ${path.basename(file)}`);
  edits.set(file, updated);
}
planVersion(manifestPath, manifestText);
planVersion(pkgPath, pkgText);
if (fs.existsSync(lockPath)) planVersion(lockPath, fs.readFileSync(lockPath, 'utf8'));

// Roll CHANGELOG.md: the entries under "## [Unreleased]" become the new version's section.
// Leaves an empty [Unreleased] on top and updates the compare link to point at the new tag.
// (Emptiness was already gated above, before any file write.)
if (fs.existsSync(changelogPath)) {
  let cl = fs.readFileSync(changelogPath, 'utf8');
  const today = new Date().toISOString().slice(0, 10);
  if (cl.includes(`## [${next}]`)) {
    console.warn(`⚠️  CHANGELOG.md already has a [${next}] section — leaving it untouched.`);
  } else if (/##\s*\[Unreleased\]/.test(cl)) {
    cl = cl.replace(/##\s*\[Unreleased\]/, `## [Unreleased]\n\n## [${next}] - ${today}`);
    // Re-point the [Unreleased] compare link and add a tag link for the new version.
    cl = cl.replace(
      /(\[Unreleased\]:\s*)(\S+?\/compare\/)v\d+\.\d+\.\d+(?:\.\.\.|\.\.\.)?HEAD/,
      (_m, label, base) =>
        `${label}${base}${tag}...HEAD\n[${next}]: ${base.replace(/\/compare\/$/, '/releases/tag/')}${tag}`
    );
    edits.set(changelogPath, cl);
  } else {
    console.warn('⚠️  CHANGELOG.md has no "## [Unreleased]" section — skipping changelog roll.');
  }
}

const files = [...edits.keys()].map((file) => path.basename(file));
for (const [file, text] of edits) fs.writeFileSync(file, text);
console.log(`✓ Version ${current} -> ${next}  (${files.join(', ')})`);

if (noGit) {
  console.log('ℹ️  --no-git: files edited, no commit/tag created.');
  process.exit(0);
}

// --only includes the named working-tree files and leaves other staged changes alone.
execFileSync('git', ['commit', '--only', '-m', `chore(release): ${tag}`, '--', ...files], { cwd: rootDir, stdio: 'inherit' });
execFileSync('git', ['tag', '-a', tag, '-m', `Open Book Reader ${tag}`], { cwd: rootDir, stdio: 'inherit' });

console.log(`\n✓ Committed and tagged ${tag}.`);
console.log(`\nNext steps — push master, wait for its CI, then push the tag to start the release:`);
console.log(`   git push origin master`);
console.log(`   gh run list --workflow ci.yml --commit "$(git rev-parse HEAD)"   # re-run until it lists the run`);
console.log(`   gh run watch <that run's id> --exit-status`);
console.log(`   git push origin ${tag}\n`);
