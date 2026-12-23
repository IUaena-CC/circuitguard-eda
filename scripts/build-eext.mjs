import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { readZipEntries } from '../src/parser/zip-reader.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

export function normalizeLineEndings(text) {
  return String(text).replace(/\r\n?/g, '\n');
}

// Standard IEEE 802.3 CRC32 table
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateShieldLogoPng(size = 128) {
  const raw = Buffer.alloc((1 + size * 4) * size);
  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const rowStart = y * (1 + size * 4) + 1 + x * 4;
    raw[rowStart] = r;
    raw[rowStart + 1] = g;
    raw[rowStart + 2] = b;
    raw[rowStart + 3] = a;
  };
  const distToSeg = (px, py, x1, y1, x2, y2) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  };

  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0;
    for (let x = 0; x < size; x++) {
      // Rounded square mask
      const margin = 6;
      const rad = 22;
      const cx = Math.max(margin + rad, Math.min(size - margin - rad, x));
      const cy = Math.max(margin + rad, Math.min(size - margin - rad, y));
      const cornerDist = Math.hypot(x - cx, y - cy);
      if (cornerDist > rad + 1) {
        setPx(x, y, 0, 0, 0, 0);
        continue;
      }

      // Background gradient
      const bgR = Math.round(7 + (y / size) * 8);
      const bgG = Math.round(14 + (y / size) * 14);
      const bgB = Math.round(28 + (x / size) * 18);
      setPx(x, y, bgR, bgG, bgB, 255);

      if (cornerDist > rad - 2.5) {
        setPx(x, y, 56, 189, 248, 220);
        continue;
      }

      // Shield polygon normalized around center
      const nx = (x - size / 2) / (size * 0.34);
      const ny = (y - size * 0.47) / (size * 0.38);
      const shieldTop = ny >= -0.82 && ny <= 0.1;
      const shieldBottom = ny > 0.1 && ny <= 1.0 && Math.abs(nx) <= Math.max(0, (1.0 - ny) / 0.9) * 0.85;
      const insideShield = (shieldTop && Math.abs(nx) <= 0.85) || shieldBottom;

      if (insideShield) {
        setPx(x, y, 16, 44, 72, 255);
      }

      // Shield outline edges
      const edges = [
        [64, 21, 100, 34],
        [100, 34, 100, 68],
        [100, 68, 64, 107],
        [64, 107, 28, 68],
        [28, 68, 28, 34],
        [28, 34, 64, 21],
      ];
      for (const [x1, y1, x2, y2] of edges) {
        if (distToSeg(x, y, x1, y1, x2, y2) <= 2.6) {
          setPx(x, y, 56, 189, 248, 255);
        }
      }

      // Emerald checkmark
      if (
        distToSeg(x, y, 47, 63, 60, 77) <= 4.2 ||
        distToSeg(x, y, 60, 77, 84, 50) <= 4.2
      ) {
        setPx(x, y, 74, 222, 128, 255);
      }

      // Gold PCB traces & pads
      if (distToSeg(x, y, 14, 26, 26, 26) <= 1.8 || distToSeg(x, y, 102, 102, 114, 102) <= 1.8) {
        setPx(x, y, 234, 179, 8, 240);
      }
      if (Math.hypot(x - 16, y - 26) <= 3.5 || Math.hypot(x - 112, y - 102) <= 3.5) {
        setPx(x, y, 234, 179, 8, 255);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function buildIifeBundle(srcCode) {
  const normalizedSrc = normalizeLineEndings(srcCode);
  const exportNames = [];
  const transformed = normalizedSrc.replace(
    /^export\s+(async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm,
    (_m, asyncKw, fnName) => {
      exportNames.push(fnName);
      return `${asyncKw || ''}function ${fnName}(`;
    },
  );
  assert.ok(exportNames.length > 0, 'No exported functions found in extension src/index.js');

  return [
    'var edaEsbuildExportName = (function () {',
    '"use strict";',
    transformed,
    `return { ${exportNames.join(', ')} };`,
    '})();',
    '',
  ].join('\n');
}

function createZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const crc = crc32(rawBuf);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHdr.writeUInt16LE(8, 8); // deflate
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0x5421, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(compBuf.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, compBuf);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(8, 10); // deflate
    centralHdr.writeUInt16LE(0, 12);
    centralHdr.writeUInt16LE(0x5421, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(compBuf.length, 20);
    centralHdr.writeUInt32LE(rawBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compBuf.length;
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export function buildEextPackage(options = {}) {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : REPO_ROOT;
  const extDir = options.extDir
    ? path.resolve(options.extDir)
    : path.join(repoRoot, 'extensions', 'circuitguard-jlc-ext');
  const manifestPath = path.join(extDir, 'extension.json');
  const srcPath = path.join(extDir, 'src', 'index.js');
  const iframePath = path.join(extDir, 'iframe', 'index.html');
  const logoPath = path.join(extDir, 'images', 'logo.png');
  const distPath = path.join(extDir, 'dist', 'index.js');
  const licensePath = options.licensePath
    ? path.resolve(options.licensePath)
    : path.join(repoRoot, 'LICENSE');

  const manifestText = normalizeLineEndings(fs.readFileSync(manifestPath, 'utf8'));
  const manifest = JSON.parse(manifestText);
  assert.match(manifest.uuid, /^[0-9a-f]{32}$/i, 'extension.json uuid must be 32 hex chars');
  assert.equal(manifest.entry, './dist/index', 'extension.json entry must be ./dist/index');
  assert.ok(manifest.engines?.eda, 'extension.json must declare engines.eda');

  fs.mkdirSync(path.dirname(logoPath), { recursive: true });
  fs.mkdirSync(path.dirname(distPath), { recursive: true });

  const logoBuf = generateShieldLogoPng(128);
  fs.writeFileSync(logoPath, logoBuf);

  const srcCode = fs.readFileSync(srcPath, 'utf8');
  const bundleCode = buildIifeBundle(srcCode);
  fs.writeFileSync(distPath, bundleCode, 'utf8');

  // Verify IIFE evaluates cleanly and exposes activate + all menu registerFn handlers
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(bundleCode, sandbox);
  const exportsObj = sandbox.edaEsbuildExportName;
  assert.ok(exportsObj && typeof exportsObj === 'object', 'edaEsbuildExportName export missing');
  assert.equal(typeof exportsObj.activate, 'function', 'activate export missing');
  assert.equal(typeof exportsObj.deactivate, 'function', 'deactivate export missing');

  for (const menuArr of Object.values(manifest.headerMenus || {})) {
    for (const top of menuArr) {
      for (const item of top.menuItems || []) {
        if (item.registerFn) {
          assert.equal(
            typeof exportsObj[item.registerFn],
            'function',
            `Missing exported menu handler registerFn="${item.registerFn}"`,
          );
        }
      }
    }
  }

  const iframeHtml = normalizeLineEndings(fs.readFileSync(iframePath, 'utf8'));
  assert.equal(/<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i.test(iframeHtml), false, 'iframe/index.html must not reference external CDN URLs');

  const licenseText = normalizeLineEndings(fs.readFileSync(licensePath, 'utf8'));

  const archiveEntries = [
    { name: 'extension.json', data: Buffer.from(manifestText, 'utf8') },
    { name: 'dist/index.js', data: Buffer.from(bundleCode, 'utf8') },
    { name: 'iframe/index.html', data: Buffer.from(iframeHtml, 'utf8') },
    { name: 'images/logo.png', data: logoBuf },
    { name: 'LICENSE', data: Buffer.from(licenseText, 'utf8') },
  ];

  const zipBuf = createZipArchive(archiveEntries);
  const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const outName = `${manifest.name}-${manifest.version}.eext`;
  const buildDir = options.outDir ? path.resolve(options.outDir) : path.join(extDir, 'build');
  const outPath = options.outPath ? path.resolve(options.outPath) : path.join(buildDir, outName);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, zipBuf);

  // Round-trip verify with CircuitGuard's ZIP reader
  const parsed = readZipEntries(outPath);
  for (const expected of archiveEntries) {
    assert.ok(parsed.has(expected.name), `.eext missing archive entry: ${expected.name}`);
    assert.equal(
      parsed.get(expected.name).equals(expected.data),
      true,
      `.eext entry bytes mismatch after round-trip: ${expected.name}`,
    );
  }

  if (options.copyTo) {
    const absCopy = path.resolve(options.copyTo);
    fs.mkdirSync(path.dirname(absCopy), { recursive: true });
    fs.copyFileSync(outPath, absCopy);
  }

  return {
    outPath,
    bytes: zipBuf.length,
    sha256,
    entries: Array.from(parsed.keys()),
    uuid: manifest.uuid,
    version: manifest.version,
    copiedTo: options.copyTo ? path.resolve(options.copyTo) : null,
  };
}

if (import.meta.main || path.resolve(process.argv[1] || '') === path.resolve(import.meta.filename)) {
  let copyTo;
  const idx = process.argv.indexOf('--copy-to');
  if (idx !== -1 && process.argv[idx + 1]) {
    copyTo = process.argv[idx + 1];
  }
  const res = buildEextPackage({ copyTo });
  console.log(JSON.stringify(res, null, 2));
}
