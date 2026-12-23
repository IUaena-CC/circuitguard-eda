import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { readZipEntries } from '../src/parser/zip-reader.ts';
import {
  buildEextPackage,
  buildIifeBundle,
  normalizeLineEndings,
} from '../scripts/build-eext.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_EXT_DIR = path.join(REPO_ROOT, 'extensions', 'circuitguard-jlc-ext');

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toCrlf(text) {
  return normalizeLineEndings(text).replace(/\n/g, '\r\n');
}

function toMixedLineEndings(text) {
  const lines = normalizeLineEndings(text).split('\n');
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    out += lines[i];
    if (i < lines.length - 1) {
      // Simulate historical working tree where most lines are CRLF and some edited lines are LF
      out += i % 25 === 0 ? '\n' : '\r\n';
    }
  }
  return out;
}

function stageExtensionWorkspace(rootDir, transformByFile) {
  const extDir = path.join(rootDir, 'extensions', 'circuitguard-jlc-ext');
  fs.mkdirSync(path.join(extDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(extDir, 'iframe'), { recursive: true });

  const files = [
    ['extension.json', path.join(REPO_EXT_DIR, 'extension.json'), path.join(extDir, 'extension.json')],
    ['src/index.js', path.join(REPO_EXT_DIR, 'src', 'index.js'), path.join(extDir, 'src', 'index.js')],
    ['iframe/index.html', path.join(REPO_EXT_DIR, 'iframe', 'index.html'), path.join(extDir, 'iframe', 'index.html')],
    ['LICENSE', path.join(REPO_ROOT, 'LICENSE'), path.join(rootDir, 'LICENSE')],
  ];

  for (const [key, srcFile, dstFile] of files) {
    const raw = fs.readFileSync(srcFile, 'utf8');
    const transform = transformByFile[key] || normalizeLineEndings;
    fs.writeFileSync(dstFile, transform(raw), 'utf8');
  }

  return { repoRoot: rootDir, extDir };
}

test('normalizeLineEndings canonicalizes CRLF, CR, and mixed newlines to LF', () => {
  assert.equal(normalizeLineEndings('a\r\nb\nc\rd\r\n'), 'a\nb\nc\nd\n');
  assert.equal(normalizeLineEndings('pure\nlf\n'), 'pure\nlf\n');
  assert.equal(
    buildIifeBundle('export function activate() {\r\n  return 1;\r\n}\r\n'),
    buildIifeBundle('export function activate() {\n  return 1;\n}\n'),
  );
});

test('buildEextPackage produces byte-identical canonical .eext across LF, CRLF, and mixed line-ending inputs', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-eext-repro-'));
  try {
    const lfTree = stageExtensionWorkspace(path.join(tmpBase, 'lf'), {
      'extension.json': normalizeLineEndings,
      'src/index.js': normalizeLineEndings,
      'iframe/index.html': normalizeLineEndings,
      LICENSE: normalizeLineEndings,
    });
    const crlfTree = stageExtensionWorkspace(path.join(tmpBase, 'crlf'), {
      'extension.json': toCrlf,
      'src/index.js': toCrlf,
      'iframe/index.html': toCrlf,
      LICENSE: toCrlf,
    });
    const mixedTree = stageExtensionWorkspace(path.join(tmpBase, 'mixed'), {
      'extension.json': toCrlf,
      'src/index.js': toMixedLineEndings,
      'iframe/index.html': toCrlf,
      LICENSE: normalizeLineEndings,
    });

    // Sanity check: the three staged inputs actually differ in raw bytes before build
    assert.notEqual(
      sha256Hex(fs.readFileSync(path.join(lfTree.extDir, 'src', 'index.js'))),
      sha256Hex(fs.readFileSync(path.join(crlfTree.extDir, 'src', 'index.js'))),
    );
    assert.notEqual(
      sha256Hex(fs.readFileSync(path.join(crlfTree.extDir, 'src', 'index.js'))),
      sha256Hex(fs.readFileSync(path.join(mixedTree.extDir, 'src', 'index.js'))),
    );
    assert.notEqual(
      sha256Hex(fs.readFileSync(path.join(lfTree.repoRoot, 'LICENSE'))),
      sha256Hex(fs.readFileSync(path.join(crlfTree.repoRoot, 'LICENSE'))),
    );

    const lfRes = buildEextPackage(lfTree);
    const crlfRes = buildEextPackage(crlfTree);
    const mixedRes = buildEextPackage(mixedTree);

    const lfZip = fs.readFileSync(lfRes.outPath);
    const crlfZip = fs.readFileSync(crlfRes.outPath);
    const mixedZip = fs.readFileSync(mixedRes.outPath);

    assert.equal(lfRes.sha256, sha256Hex(lfZip));
    assert.equal(lfRes.sha256, crlfRes.sha256, 'LF and CRLF builds must produce identical .eext SHA256');
    assert.equal(lfRes.sha256, mixedRes.sha256, 'LF and mixed CRLF/LF builds must produce identical .eext SHA256');
    assert.equal(lfZip.equals(crlfZip), true, 'LF and CRLF .eext archives must be byte-for-byte identical');
    assert.equal(lfZip.equals(mixedZip), true, 'LF and mixed .eext archives must be byte-for-byte identical');

    // Verify entry list, LF canonicalization of text entries, binary integrity of logo, and semantics
    const entries = readZipEntries(lfRes.outPath);
    assert.deepEqual(Array.from(entries.keys()), [
      'extension.json',
      'dist/index.js',
      'iframe/index.html',
      'images/logo.png',
      'LICENSE',
    ]);

    for (const textEntry of ['extension.json', 'dist/index.js', 'iframe/index.html', 'LICENSE']) {
      const buf = entries.get(textEntry);
      assert.equal(buf.includes(0x0d), false, `Canonical text entry ${textEntry} must not contain CR bytes`);
    }

    const manifest = JSON.parse(entries.get('extension.json').toString('utf8'));
    assert.equal(manifest.version, '0.2.5');
    assert.equal(manifest.entry, './dist/index');
    assert.equal(manifest.uuid, 'a7c3e91b4f204d8a9c6e1b2d3f4a5c6d');
    assert.equal(manifest.images.logo, './images/logo.png');

    // Binary PNG logo preserved byte-for-byte with tracked repository logo
    const logoEntry = entries.get('images/logo.png');
    assert.deepEqual(logoEntry.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const trackedLogo = fs.readFileSync(path.join(REPO_EXT_DIR, 'images', 'logo.png'));
    assert.equal(logoEntry.equals(trackedLogo), true, 'images/logo.png must match tracked PNG byte-for-byte');

    // JS bundle semantics preserved in VM
    const sandbox = { console };
    vm.createContext(sandbox);
    vm.runInContext(entries.get('dist/index.js').toString('utf8'), sandbox);
    assert.equal(typeof sandbox.edaEsbuildExportName.activate, 'function');
    assert.equal(typeof sandbox.edaEsbuildExportName.deactivate, 'function');
    assert.equal(typeof sandbox.edaEsbuildExportName.openAssistantPanel, 'function');
    assert.equal(typeof sandbox.edaEsbuildExportName.quickAuditHighlight, 'function');
    assert.equal(typeof sandbox.edaEsbuildExportName.clearCanvasHighlights, 'function');
    assert.equal(typeof sandbox.edaEsbuildExportName.showAbout, 'function');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
