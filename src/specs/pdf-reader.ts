import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { DatasheetSpec } from './datasheet-db.ts';
import { extractSpecFromDatasheetText } from './spec-cache.ts';

export interface PdfPageText {
  pageNumber: number;
  text: string;
}

export interface PdfExtractResult {
  pageCount: number;
  totalChars: number;
  title: string | null;
  docCode: string | null;
  pages: PdfPageText[];
  fullText: string;
}

export interface LayoutGuidelineCitation {
  pageNumber: number;
  sectionTitle: string;
  ruleText: string;
  metrics: string[];
}

export interface LayoutGuidelinesResult {
  status: 'ok' | 'blocked';
  reason: string | null;
  partHint: string | null;
  sourcePages: number[];
  guidelines: LayoutGuidelineCitation[];
}

export interface DatasheetFileExtractResult {
  filePath: string;
  format: 'pdf' | 'text';
  pdfMeta: Omit<PdfExtractResult, 'pages' | 'fullText'> | null;
  electricalSpec: DatasheetSpec | null;
  layoutGuidelines: LayoutGuidelinesResult;
}

function unescapePdfString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const esc = raw[i];
    if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === '(' || esc === ')' || esc === '\\') out += esc;
    else if (/[0-7]/.test(esc)) {
      let oct = esc;
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (esc === '\r' && raw[i + 1] === '\n') {
      i++;
    } else if (esc !== '\n' && esc !== '\r') {
      out += esc;
    }
  }
  return out;
}

function decodePdfHexString(hexRaw: string): string {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let u = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      u += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return u;
  }
  // Printable ASCII / Latin-1 heuristic
  let ascii = '';
  for (const b of bytes) {
    if ((b >= 32 && b <= 126) || b === 10 || b === 13 || b === 9) {
      ascii += String.fromCharCode(b);
    }
  }
  return ascii;
}

function readBalancedLiteralString(src: string, openParenIdx: number): { value: string; endIdx: number } {
  let depth = 1;
  let i = openParenIdx + 1;
  let raw = '';
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (ch === '\\') {
      raw += ch;
      if (i + 1 < src.length) raw += src[++i];
      i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) break;
    }
    raw += ch;
    i++;
  }
  return { value: unescapePdfString(raw), endIdx: i };
}

function isPdfBoundary(ch: string | undefined): boolean {
  return ch === undefined || /[\s()<>[\]{}/%]/.test(ch);
}

function extractTextFromPdfContentStream(content: string): string {
  const chunks: string[] = [];
  let inTextBlock = false;
  let tjArrayDepth = 0;
  let i = 0;

  while (i < content.length) {
    if (
      isPdfBoundary(content[i - 1]) &&
      content[i] === 'B' &&
      content[i + 1] === 'T' &&
      isPdfBoundary(content[i + 2])
    ) {
      inTextBlock = true;
      i += 2;
      continue;
    }
    if (
      isPdfBoundary(content[i - 1]) &&
      content[i] === 'E' &&
      content[i + 1] === 'T' &&
      isPdfBoundary(content[i + 2])
    ) {
      if (inTextBlock) chunks.push('\n');
      inTextBlock = false;
      tjArrayDepth = 0;
      i += 2;
      continue;
    }
    if (!inTextBlock) {
      i++;
      continue;
    }

    const ch = content[i];
    if (ch === '[') {
      tjArrayDepth++;
      i++;
      continue;
    }
    if (ch === ']') {
      if (tjArrayDepth > 0) tjArrayDepth--;
      i++;
      continue;
    }
    if (ch === '(') {
      const { value, endIdx } = readBalancedLiteralString(content, i);
      chunks.push(value);
      i = endIdx + 1;
      continue;
    }
    if (ch === '<' && content[i + 1] !== '<') {
      const closeIdx = content.indexOf('>', i + 1);
      if (closeIdx !== -1) {
        chunks.push(decodePdfHexString(content.slice(i + 1, closeIdx)));
        i = closeIdx + 1;
        continue;
      }
    }
    if (tjArrayDepth > 0 && ch === '-' && /\d/.test(content[i + 1] ?? '')) {
      const numMatch = content.slice(i).match(/^-(\d+(?:\.\d+)?)/);
      if (numMatch) {
        if (Number(numMatch[1]) >= 150 && chunks.length > 0 && !chunks[chunks.length - 1].endsWith(' ')) {
          chunks.push(' ');
        }
        i += numMatch[0].length;
        continue;
      }
    }
    if (
      isPdfBoundary(content[i - 1]) &&
      ch === 'T' &&
      (content[i + 1] === 'd' || content[i + 1] === 'D' || content[i + 1] === '*') &&
      isPdfBoundary(content[i + 2])
    ) {
      chunks.push('\n');
      i += 2;
      continue;
    }
    if (
      isPdfBoundary(content[i - 1]) &&
      ch === 'T' &&
      content[i + 1] === 'J' &&
      isPdfBoundary(content[i + 2])
    ) {
      chunks.push(' ');
      i += 2;
      continue;
    }
    i++;
  }

  return chunks
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function inflatePdfStream(dictText: string, rawBytes: Buffer): Buffer | null {
  if (/\/FlateDecode\b/.test(dictText)) {
    try {
      return zlib.inflateSync(rawBytes);
    } catch {
      try {
        return zlib.inflateRawSync(rawBytes);
      } catch {
        return null;
      }
    }
  }
  if (!/\/Filter\b/.test(dictText)) {
    return rawBytes;
  }
  return null;
}

/**
 * Pure-Node zero-dependency PDF text extractor supporting uncompressed and `/FlateDecode` streams.
 */
export function extractPdfPagesText(pdfPathOrBuffer: string | Buffer): PdfExtractResult {
  const buf = typeof pdfPathOrBuffer === 'string' ? fs.readFileSync(pdfPathOrBuffer) : pdfPathOrBuffer;
  const latin1 = buf.toString('latin1');
  if (!latin1.startsWith('%PDF-')) {
    throw new Error('Input is not a valid %PDF- file');
  }

  interface PdfObj {
    id: number;
    dict: string;
    streamData: Buffer | null;
    body: string;
  }
  const objs = new Map<number, PdfObj>();
  const objRe = /(\d+)\s+\d+\s+obj\b/g;
  const objStarts: Array<{ id: number; start: number; bodyStart: number }> = [];
  let om: RegExpExecArray | null;
  while ((om = objRe.exec(latin1)) !== null) {
    objStarts.push({ id: Number(om[1]), start: om.index, bodyStart: om.index + om[0].length });
  }

  for (let idx = 0; idx < objStarts.length; idx++) {
    const cur = objStarts[idx];
    const nextStart = idx + 1 < objStarts.length ? objStarts[idx + 1].start : latin1.length;
    const endObjIdx = latin1.indexOf('endobj', cur.bodyStart);
    const sliceEnd = endObjIdx !== -1 && endObjIdx < nextStart ? endObjIdx : nextStart;
    const body = latin1.slice(cur.bodyStart, sliceEnd);

    const streamMatch = body.match(/>>\s*stream(?=\r\n|\n|\r)/) ?? body.match(/(?:^|[\s>])stream(?=\r\n|\n|\r)/);
    let streamData: Buffer | null = null;
    let dict = body;
    if (streamMatch && streamMatch.index !== undefined) {
      const kwOffset = streamMatch.index + streamMatch[0].length - 'stream'.length;
      dict = body.slice(0, kwOffset);
      let dataStart = cur.bodyStart + kwOffset + 'stream'.length;
      if (latin1[dataStart] === '\r' && latin1[dataStart + 1] === '\n') dataStart += 2;
      else if (latin1[dataStart] === '\n' || latin1[dataStart] === '\r') dataStart += 1;
      const endStreamIdx = latin1.indexOf('endstream', dataStart);
      if (endStreamIdx !== -1) {
        let dataEnd = endStreamIdx;
        if (latin1[dataEnd - 1] === '\n') dataEnd--;
        if (latin1[dataEnd - 1] === '\r') dataEnd--;
        if (dataEnd >= dataStart) {
          streamData = buf.subarray(dataStart, dataEnd);
        }
      }
    }

    objs.set(cur.id, { id: cur.id, dict, streamData, body });
  }

  const resolvePageContentRefs = (dictText: string): number[] => {
    const arrMatch = dictText.match(/\/Contents\s*\[([^\]]+)\]/);
    if (arrMatch) {
      return Array.from(arrMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)).map((m) => Number(m[1]));
    }
    const singleMatch = dictText.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
    if (singleMatch) {
      const refId = Number(singleMatch[1]);
      const target = objs.get(refId);
      if (target && !target.streamData) {
        const indArr = target.body.match(/\[([^\]]+)\]/);
        if (indArr) {
          const innerRefs = Array.from(indArr[1].matchAll(/(\d+)\s+\d+\s+R/g)).map((m) => Number(m[1]));
          if (innerRefs.length > 0) return innerRefs;
        }
      }
      return [refId];
    }
    return [];
  };

  // Resolve ordered /Type /Page objects via Catalog -> /Pages /Kids tree first, falling back to object scan
  const pageContentsList: number[][] = [];
  const visitedTree = new Set<number>();
  const walkPagesTree = (objId: number) => {
    if (visitedTree.has(objId)) return;
    visitedTree.add(objId);
    const obj = objs.get(objId);
    if (!obj) return;
    if (/\/Type\s*\/Pages\b/.test(obj.dict) || /\/Kids\s*\[/.test(obj.dict)) {
      const kidsMatch = obj.dict.match(/\/Kids\s*\[([^\]]+)\]/);
      if (kidsMatch) {
        for (const m of kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
          walkPagesTree(Number(m[1]));
        }
        return;
      }
    }
    if (/\/Type\s*\/Page\b/.test(obj.dict) && !/\/Type\s*\/Pages\b/.test(obj.dict)) {
      const refs = resolvePageContentRefs(obj.dict);
      if (refs.length > 0) pageContentsList.push(refs);
    }
  };

  for (const obj of objs.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      const pagesRef = obj.dict.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
      if (pagesRef) {
        walkPagesTree(Number(pagesRef[1]));
        break;
      }
    }
  }
  if (pageContentsList.length === 0) {
    for (const obj of objs.values()) {
      if (/\/Type\s*\/Pages\b/.test(obj.dict) && !obj.dict.includes('/Parent')) {
        walkPagesTree(obj.id);
        if (pageContentsList.length > 0) break;
      }
    }
  }
  if (pageContentsList.length === 0) {
    for (const obj of objs.values()) {
      if (!/\/Type\s*\/Page\b/.test(obj.dict) || /\/Type\s*\/Pages\b/.test(obj.dict)) continue;
      const refs = resolvePageContentRefs(obj.dict);
      if (refs.length > 0) pageContentsList.push(refs);
    }
  }

  const pages: PdfPageText[] = [];
  const usedStreams = new Set<number>();

  if (pageContentsList.length > 0) {
    pageContentsList.forEach((refs, idx) => {
      const pageChunks: string[] = [];
      for (const refId of refs) {
        usedStreams.add(refId);
        const sObj = objs.get(refId);
        if (!sObj?.streamData) continue;
        const inflated = inflatePdfStream(sObj.dict, sObj.streamData);
        if (!inflated) continue;
        const txt = extractTextFromPdfContentStream(inflated.toString('latin1'));
        if (txt) pageChunks.push(txt);
      }
      pages.push({ pageNumber: idx + 1, text: pageChunks.join('\n').trim() });
    });
  }

  // Fallback when /Page dictionaries reside in compressed object streams
  if (pages.length === 0 || pages.every((p) => !p.text)) {
    pages.length = 0;
    let pNum = 1;
    for (const obj of objs.values()) {
      if (!obj.streamData) continue;
      if (/\/Subtype\s*\/Image\b|\/Type\s*\/XRef\b|\/Type\s*\/ObjStm\b/.test(obj.dict)) continue;
      const inflated = inflatePdfStream(obj.dict, obj.streamData);
      if (!inflated) continue;
      const txt = extractTextFromPdfContentStream(inflated.toString('latin1'));
      if (txt) {
        pages.push({ pageNumber: pNum++, text: txt });
      }
    }
  }

  const fullText = pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n').trim();
  const titleMatch = latin1.match(/\/Title\s*\(([^)]{1,180})\)/);
  const title = titleMatch ? unescapePdfString(titleMatch[1]).trim() : null;
  const docMatch = fullText.match(/\b((?:SLVS|SNVS|SLVA|DS|AN)[A-Z0-9-]{3,16})\b/);

  return {
    pageCount: pages.length,
    totalChars: pages.reduce((acc, p) => acc + p.text.length, 0),
    title,
    docCode: docMatch ? docMatch[1] : null,
    pages,
    fullText,
  };
}

const LAYOUT_HEADER_RE =
  /\b(?:PCB\s+Layout\s+Guidelines?|Layout\s+Guidelines?|Layout\s+Considerations?|Layout\s+Recommendations?|Thermal\s+(?:and\s+)?Layout|Board\s+Layout)\b|(?:PCB\s*布局(?:建议|指南|规范)|Layout\s*注意事项)/i;

const CONCRETE_METRIC_RE =
  /(\d+(?:\.\d+)?\s*(?:mm|mil|um|µm|inch|in\.|cm|mm2|mm²|oz|via|vias|°C|A|mA|V|MHz|GHz)|\b(?:GND|PGND|AGND|SW|FB|VIN|VOUT|thermal\s+pad|ground\s+plane|via|copper|decoupling|trace|loop|short|wide|kelvin|shield)\b|铺铜|过孔|热回路|接地|退耦|去耦|采样|净空|电感|反馈)/gi;

/**
 * Extract concrete PCB layout rules with exact 1-based page citations from parsed datasheet pages.
 * Enforces zero-hallucination blocking when no layout section is present (`status: 'blocked'`).
 */
export function extractLayoutGuidelinesFromPages(
  pages: PdfPageText[],
  partHint?: string | null,
): LayoutGuidelinesResult {
  const nonEmptyPages = pages.filter((p) => p.text.trim().length > 0);
  if (nonEmptyPages.length === 0) {
    return {
      status: 'blocked',
      reason: 'Datasheet PDF contains no extractable text streams (likely scanned image-only PDF).',
      partHint: partHint ?? null,
      sourcePages: [],
      guidelines: [],
    };
  }

  const matchedPageNums = new Set<number>();
  const sectionTitles = new Map<number, string>();
  for (let i = 0; i < nonEmptyPages.length; i++) {
    const page = nonEmptyPages[i];
    const m = page.text.match(LAYOUT_HEADER_RE);
    if (m) {
      matchedPageNums.add(page.pageNumber);
      sectionTitles.set(page.pageNumber, m[0].trim());
      if (i + 1 < nonEmptyPages.length) {
        const nextPage = nonEmptyPages[i + 1];
        if (/(?:^\s*(?:\d+[\.\)]|[•\-*])\s+|\bLayout\b|铺铜|过孔)/m.test(nextPage.text)) {
          matchedPageNums.add(nextPage.pageNumber);
          if (!sectionTitles.has(nextPage.pageNumber)) {
            sectionTitles.set(nextPage.pageNumber, `${m[0].trim()} (cont.)`);
          }
        }
      }
    }
  }

  if (matchedPageNums.size === 0) {
    return {
      status: 'blocked',
      reason: 'No dedicated PCB Layout / Layout Guidelines section found in datasheet; refusing to fabricate layout criteria.',
      partHint: partHint ?? null,
      sourcePages: [],
      guidelines: [],
    };
  }

  const guidelines: LayoutGuidelineCitation[] = [];
  const seen = new Set<string>();

  for (const page of nonEmptyPages) {
    if (!matchedPageNums.has(page.pageNumber)) continue;
    const secTitle = sectionTitles.get(page.pageNumber) ?? 'Layout Guidelines';
    const rawLines = page.text
      .split(/\r?\n|(?<=[。.;])\s+/)
      .map((s) => s.replace(/^[\s•\-*·\d\.\)]+/, '').trim())
      .filter((s) => s.length >= 12 && s.length <= 280);

    for (const line of rawLines) {
      if (LAYOUT_HEADER_RE.test(line) && line.length < 48) continue;
      const metrics = Array.from(new Set(line.match(CONCRETE_METRIC_RE) ?? []));
      if (metrics.length === 0) continue;
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      guidelines.push({
        pageNumber: page.pageNumber,
        sectionTitle: secTitle,
        ruleText: line,
        metrics,
      });
      if (guidelines.length >= 15) break;
    }
    if (guidelines.length >= 15) break;
  }

  if (guidelines.length === 0) {
    return {
      status: 'blocked',
      reason: 'Found Layout heading but no concrete verifiable layout directives or geometric metrics; refusing to fabricate.',
      partHint: partHint ?? null,
      sourcePages: Array.from(matchedPageNums).sort((a, b) => a - b),
      guidelines: [],
    };
  }

  return {
    status: 'ok',
    reason: null,
    partHint: partHint ?? null,
    sourcePages: Array.from(new Set(guidelines.map((g) => g.pageNumber))).sort((a, b) => a - b),
    guidelines,
  };
}

/**
 * Ingest either a `.pdf` or plain-text datasheet file, extracting both deterministic electrical limits
 * and page-cited PCB layout guidelines (returning `blocked` when absent).
 */
export function extractDatasheetConstraintsFromFile(
  filePath: string,
  partKey?: string,
): DatasheetFileExtractResult {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Datasheet file not found: ${abs}`);
  }
  const isPdf = abs.toLowerCase().endsWith('.pdf');
  if (isPdf) {
    const pdf = extractPdfPagesText(abs);
    return {
      filePath: abs,
      format: 'pdf',
      pdfMeta: {
        pageCount: pdf.pageCount,
        totalChars: pdf.totalChars,
        title: pdf.title,
        docCode: pdf.docCode,
      },
      electricalSpec: extractSpecFromDatasheetText(pdf.fullText, partKey),
      layoutGuidelines: extractLayoutGuidelinesFromPages(pdf.pages, partKey ?? pdf.title),
    };
  }

  const text = fs.readFileSync(abs, 'utf8');
  return {
    filePath: abs,
    format: 'text',
    pdfMeta: null,
    electricalSpec: extractSpecFromDatasheetText(text, partKey),
    layoutGuidelines: extractLayoutGuidelinesFromPages([{ pageNumber: 1, text }], partKey),
  };
}
