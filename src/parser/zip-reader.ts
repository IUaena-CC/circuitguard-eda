import fs from 'node:fs';
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/**
 * Zero-dependency ZIP archive reader for JLCEDA Pro `.epro2` files (supporting
 * STORE method 0 and DEFLATE method 8).
 */
export function readZipEntries(input: Buffer | string): Map<string, Buffer> {
  const buf = typeof input === 'string' ? fs.readFileSync(input) : input;
  if (buf.length < 22) {
    throw new Error('Invalid ZIP archive: file too small');
  }

  let eocdOffset = -1;
  const searchStart = Math.max(0, buf.length - 65558);
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: End of Central Directory record not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();

  let off = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== CD_SIG) {
      throw new Error(`Invalid ZIP Central Directory header at offset ${off}`);
    }

    const method = buf.readUInt16LE(off + 10);
    const compressedSize = buf.readUInt32LE(off + 20);
    const uncompressedSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localHeaderOffset = buf.readUInt32LE(off + 42);

    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commentLen;

    // Skip directory markers
    if (name.endsWith('/')) continue;

    if (
      localHeaderOffset + 30 > buf.length ||
      buf.readUInt32LE(localHeaderOffset) !== LFH_SIG
    ) {
      throw new Error(`Invalid ZIP Local File Header for "${name}"`);
    }

    const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Truncated ZIP entry data for "${name}"`);
    }

    const payload = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(payload);
    } else if (method === 8) {
      content = zlib.inflateRawSync(payload);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);
    }

    if (uncompressedSize > 0 && content.length !== uncompressedSize) {
      throw new Error(
        `Size mismatch decompressing "${name}": expected ${uncompressedSize}, got ${content.length}`,
      );
    }

    entries.set(name, content);
  }

  return entries;
}
