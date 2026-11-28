// pngio.ts — PNG reading and writing for the squeeze entry.
//
// decodePng turns any PNG the contest can hand us (bit depth 8, not interlaced, colour types
// 0, 2, 3, 4 or 6) into a flat RGBA buffer, so the compressor always works on the same shape.
// The writer assembles exactly the chunks the contest's checker accepts — IHDR, PLTE (palette
// only), tRNS, one IDAT holding a single zlib stream, IEND — each with a correct CRC.
import { inflateSync } from 'node:zlib';

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

// CRC-32 (PNG polynomial 0xEDB88320), table built once.
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

export function ihdrData(width: number, height: number, colourType: number): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8; // bit depth 8
  data[9] = colourType;
  // data[10] compression 0, data[11] filter 0, data[12] interlace 0.
  return data;
}

/** The whole PNG file: signature, IHDR, optional PLTE and tRNS, one IDAT, IEND. */
export function pngFile(
  width: number,
  height: number,
  colourType: number,
  plte: Uint8Array | null,
  trns: Uint8Array | null,
  idat: Uint8Array,
): Uint8Array {
  const parts: Uint8Array[] = [SIGNATURE, chunk('IHDR', ihdrData(width, height, colourType))];
  if (plte !== null) parts.push(chunk('PLTE', plte));
  if (trns !== null) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', idat), chunk('IEND', new Uint8Array(0)));
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function paeth(left: number, above: number, upLeft: number): number {
  const p = left + above - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - above);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return above;
  return upLeft;
}

/** Apply filter `type` to one raw row into `out` (PNG filtering, bpp bytes per pixel). */
export function filterRow(
  type: number,
  cur: Uint8Array,
  prev: Uint8Array | null,
  bpp: number,
  out: Uint8Array,
): void {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  for (let i = 0; i < n; i++) {
    const left = i >= bpp ? cur[i - bpp] : 0;
    const above = prev !== null ? prev[i] : 0;
    const upLeft = prev !== null && i >= bpp ? prev[i - bpp] : 0;
    let predictor = 0;
    if (type === 1) predictor = left;
    else if (type === 2) predictor = above;
    else if (type === 3) predictor = (left + above) >> 1;
    else predictor = paeth(left, above, upLeft);
    out[i] = (cur[i] - predictor) & 0xff;
  }
}

/** Undo one row's filter in place (recon holds the row being rebuilt, prior the finished row above). */
function unfilterRow(type: number, row: Uint8Array, prior: Uint8Array | null, bpp: number): void {
  const n = row.length;
  if (type === 0) return;
  for (let i = 0; i < n; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const above = prior !== null ? prior[i] : 0;
    const upLeft = prior !== null && i >= bpp ? prior[i - bpp] : 0;
    let predictor = 0;
    if (type === 1) predictor = left;
    else if (type === 2) predictor = above;
    else if (type === 3) predictor = (left + above) >> 1;
    else if (type === 4) predictor = paeth(left, above, upLeft);
    row[i] = (row[i] + predictor) & 0xff;
  }
}

export interface DecodedImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** Decode a PNG of bit depth 8 (colour types 0, 2, 3, 4, 6) to RGBA bytes, exactly per pixel. */
export function decodePng(bytes: Uint8Array): DecodedImage {
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== SIGNATURE[i]) throw new Error('not a PNG (bad signature)');
  }
  let width = 0;
  let height = 0;
  let colourType = -1;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let idatLength = 0;
  let at = 8;
  while (at + 12 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at);
    const length = view.getUint32(0);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = new DataView(data.buffer, data.byteOffset).getUint32(0);
      height = new DataView(data.buffer, data.byteOffset).getUint32(4);
      if (data[8] !== 8) throw new Error(`unsupported bit depth ${data[8]}`);
      if (data[12] !== 0) throw new Error('interlaced PNG not supported');
      colourType = data[9];
    } else if (type === 'PLTE') plte = data.slice();
    else if (type === 'tRNS') trns = data.slice();
    else if (type === 'IDAT') {
      idatParts.push(data);
      idatLength += length;
    } else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (colourType < 0) throw new Error('missing IHDR');
  const channels = colourType === 0 ? 1 : colourType === 4 ? 2 : colourType === 2 ? 3 : colourType === 6 ? 4 : 1;
  const joined = new Uint8Array(idatLength);
  let joinedAt = 0;
  for (const part of idatParts) {
    joined.set(part, joinedAt);
    joinedAt += part.length;
  }
  const raw = inflateSync(joined);
  const stride = width * channels;
  const rgba = new Uint8Array(width * height * 4);
  let prior: Uint8Array | null = null;
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const row = raw.slice(rowStart + 1, rowStart + 1 + stride);
    unfilterRow(raw[rowStart], row, prior, channels);
    const out = y * width * 4;
    if (colourType === 6) {
      rgba.set(row, out);
    } else if (colourType === 2) {
      for (let x = 0, s = 0; x < width; x++, s += 3) {
        const d = out + x * 4;
        rgba[d] = row[s];
        rgba[d + 1] = row[s + 1];
        rgba[d + 2] = row[s + 2];
        rgba[d + 3] = 255;
      }
      if (trns !== null && trns.length >= 6) {
        const kr = (trns[0] << 8) | trns[1];
        const kg = (trns[2] << 8) | trns[3];
        const kb = (trns[4] << 8) | trns[5];
        for (let x = 0; x < width; x++) {
          const d = out + x * 4;
          if (rgba[d] === kr && rgba[d + 1] === kg && rgba[d + 2] === kb) rgba[d + 3] = 0;
        }
      }
    } else if (colourType === 0) {
      const key = trns !== null && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
      for (let x = 0; x < width; x++) {
        const d = out + x * 4;
        rgba[d] = row[x];
        rgba[d + 1] = row[x];
        rgba[d + 2] = row[x];
        rgba[d + 3] = row[x] === key ? 0 : 255;
      }
    } else if (colourType === 4) {
      for (let x = 0, s = 0; x < width; x++, s += 2) {
        const d = out + x * 4;
        rgba[d] = row[s];
        rgba[d + 1] = row[s];
        rgba[d + 2] = row[s];
        rgba[d + 3] = row[s + 1];
      }
    } else if (colourType === 3) {
      if (plte === null) throw new Error('palette PNG without PLTE');
      for (let x = 0; x < width; x++) {
        const d = out + x * 4;
        const index = row[x];
        rgba[d] = plte[index * 3];
        rgba[d + 1] = plte[index * 3 + 1];
        rgba[d + 2] = plte[index * 3 + 2];
        rgba[d + 3] = trns !== null && index < trns.length ? trns[index] : 255;
      }
    } else {
      throw new Error(`unsupported colour type ${colourType}`);
    }
    prior = row;
  }
  return { width, height, rgba };
}
