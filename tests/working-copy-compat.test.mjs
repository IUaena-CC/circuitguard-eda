import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';

const LINKED = /Cannot isolate a linked project entry/;
const dirLink = process.platform === 'win32' ? 'junction' : 'dir';

function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-wc-compat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(src) {
  fs.mkdirSync(path.join(src, 'nested', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(src, 'nested', 'empty-sub'));
  fs.mkdirSync(path.join(src, '.hidden-dir'));
  fs.writeFileSync(path.join(src, 'project.json'), 'root');
  fs.writeFileSync(path.join(src, '.hidden'), 'dot');
  fs.writeFileSync(path.join(src, '.hidden-dir', '.inner'), 'inner');
  fs.writeFileSync(path.join(src, 'nested', 'sub', 'board.txt'), 'deep');
}

function assertCopied(dst) {
  assert.equal(fs.readFileSync(path.join(dst, 'project.json'), 'utf8'), 'root');
  assert.equal(fs.readFileSync(path.join(dst, '.hidden'), 'utf8'), 'dot');
  assert.equal(fs.readFileSync(path.join(dst, '.hidden-dir', '.inner'), 'utf8'), 'inner');
  assert.equal(fs.readFileSync(path.join(dst, 'nested', 'sub', 'board.txt'), 'utf8'), 'deep');
  assert.deepEqual(fs.readdirSync(path.join(dst, 'nested', 'empty-sub')), []);
}

test('copies into a new path and into a pre-created empty directory', (t) => {
  const base = tempRoot(t);
  const src = path.join(base, 'src');
  fixture(src);
  const fresh = path.join(base, 'a', 'b', 'fresh');
  const empty = path.join(base, 'empty');
  fs.mkdirSync(empty);
  const original = fs.statSync(empty, { bigint: true }).ino;
  copyProjectToEmptyDir(src, fresh);
  copyProjectToEmptyDir(src, empty);
  assert.equal(fs.statSync(empty, { bigint: true }).ino, original, 'keep the pre-created directory in place');
  assertCopied(fresh);
  assertCopied(empty);
});

test('an empty source is copied to new and existing empty destinations', (t) => {
  const base = tempRoot(t);
  const src = path.join(base, 'src');
  const empty = path.join(base, 'empty');
  fs.mkdirSync(src);
  fs.mkdirSync(empty);
  copyProjectToEmptyDir(src, empty);
  copyProjectToEmptyDir(src, path.join(base, 'fresh'));
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.deepEqual(fs.readdirSync(path.join(base, 'fresh')), []);
});

test('non-empty destinations and existing files are preserved', (t) => {
  const base = tempRoot(t);
  const src = path.join(base, 'src');
  fixture(src);
  const hidden = path.join(base, 'hidden');
  const subdir = path.join(base, 'subdir');
  const file = path.join(base, 'file.txt');
  fs.mkdirSync(hidden);
  fs.writeFileSync(path.join(hidden, '.keep'), 'keep');
  fs.mkdirSync(path.join(subdir, 'existing'), { recursive: true });
  fs.writeFileSync(file, 'keep');
  for (const dst of [hidden, subdir, file]) {
    assert.throws(() => copyProjectToEmptyDir(src, dst), /must be new or empty/);
  }
  assert.equal(fs.readFileSync(path.join(hidden, '.keep'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(hidden), ['.keep']);
  assert.deepEqual(fs.readdirSync(subdir), ['existing']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('linked project entries are rejected for new and pre-created destinations', (t) => {
  const base = tempRoot(t);
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  const cases = [
    ['top', 'link', outside, dirLink],
    ['nested', path.join('nested', 'link'), outside, dirLink],
  ];
  // Windows junctions work without the privilege required for file symlinks.
  if (process.platform !== 'win32') cases.push(['file', 'link.txt', path.join(outside, 'secret.txt'), 'file']);
  for (const [name, rel, target, type] of cases) {
    const src = path.join(base, `src-${name}`);
    fs.mkdirSync(path.join(src, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(src, 'nested', 'ok.txt'), 'ok');
    fs.symlinkSync(target, path.join(src, rel), type);
    const fresh = path.join(base, `${name}-fresh`);
    const empty = path.join(base, `${name}-empty`);
    fs.mkdirSync(empty);
    for (const dst of [fresh, empty]) {
      assert.throws(() => copyProjectToEmptyDir(src, dst), LINKED);
      assert.throws(() => fs.lstatSync(path.join(dst, rel)), { code: 'ENOENT' });
    }
  }
});
