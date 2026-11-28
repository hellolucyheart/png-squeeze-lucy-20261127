// squeeze.ts — the compressor: turn one RGBA screenshot into the smallest PNG we can write.
//
// The house baseline writes every screenshot as RGBA, every row Paeth, zlib level 9. We beat it
// by screening every lossless form the checker accepts — a palette when the image holds at most
// 256 colours, grey or grey+alpha when every pixel is grey, RGB when opaque (or keyed by tRNS),
// RGBA otherwise — and, for each form, several ways of filtering its rows (fixed filters, the
// PNG minimum-sum heuristic, a fewest-distinct-pairs heuristic, a per-row entropy choice and a
// brute-force choice that deflates each row's trials against the bytes already written).
// Candidates are screened by a real zlib run at level 6; the best two of each form are deflated
// at level 9 and the smallest file wins, PLTE and tRNS chunks counted. Everything is a fixed
// function of the pixels: no clock, no randomness, so two runs of the program write
// byte-identical files.
import { constants, deflateSync } from 'node:zlib';
import { filterRow, pngFile } from './pngio.ts';

interface ColourInfo {
  word: number; // r | g<<8 | b<<16 | a<<24
  count: number;
  first: number; // index of first appearance, for the appearance palette order
}

interface Analysis {
  opaque: boolean;
  grey: boolean;
  colours: ColourInfo[] | null; // null when the image holds more than 256 colours
}

function analyse(rgba: Uint8Array): Analysis {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map<number, ColourInfo>();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || r !== b) grey = false;
    if (!many) {
      const word = r | (g << 8) | (b << 16) | (a << 24);
      const known = counts.get(word);
      if (known === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(word, { word, count: 1, first: i });
      } else known.count++;
    }
  }
  return { opaque, grey, colours: many ? null : [...counts.values()] };
}

/**
 * The one fully transparent value an image may key by tRNS instead of carrying an alpha
 * channel: every pixel is opaque or exactly this value at alpha 0, and no opaque pixel uses
 * it. Returns the grey value or packed RGB, or -1 when there is no such key.
 */
function transparentKey(rgba: Uint8Array, grey: boolean): number {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return -1;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return -1;
  }
  if (key === -1) return -1;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return -1;
  }
  return key;
}

/** The image's samples in colour type `ct` (0 grey, 2 RGB, 4 grey+alpha, 6 RGBA). */
function samplesOf(rgba: Uint8Array, ct: number): Uint8Array {
  if (ct === 6) return rgba;
  const n = rgba.length >>> 2;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    out[s] = rgba[d];
    if (ct === 4) out[s + 1] = rgba[d + 3];
    else if (ct === 2) {
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

type PaletteOrder = 'count' | 'luminance' | 'appearance';

interface PaletteForm {
  plte: Uint8Array;
  trns: Uint8Array | null;
  indices: Uint8Array;
}

/**
 * A palette form of the image. Entries with alpha below 255 come first (so tRNS, which gives
 * the alphas of a prefix of the palette, stays short), ordered among themselves by alpha; the
 * opaque rest follow the requested order.
 */
function paletteForm(rgba: Uint8Array, colours: ColourInfo[], order: PaletteOrder): PaletteForm {
  const red = (c: ColourInfo) => c.word & 0xff;
  const green = (c: ColourInfo) => (c.word >>> 8) & 0xff;
  const blue = (c: ColourInfo) => (c.word >>> 16) & 0xff;
  const alpha = (c: ColourInfo) => (c.word >>> 24) & 0xff;
  const luminance = (c: ColourInfo) => 299 * red(c) + 587 * green(c) + 114 * blue(c);
  const entries = [...colours].sort((x, y) => {
    const ax = alpha(x);
    const ay = alpha(y);
    const tx = ax === 255 ? 1 : 0;
    const ty = ay === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (tx === 0 && ax !== ay) return ax - ay;
    if (order === 'luminance') return luminance(x) - luminance(y) || x.word - y.word;
    if (order === 'appearance') return x.first - y.first;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map<number, number>(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let lastTransparent = -1;
  entries.forEach((c, i) => {
    plte[i * 3] = red(c);
    plte[i * 3 + 1] = green(c);
    plte[i * 3 + 2] = blue(c);
    if (alpha(c) !== 255) lastTransparent = i;
  });
  const trns =
    lastTransparent < 0
      ? null
      : Uint8Array.from(entries.slice(0, lastTransparent + 1), (c) => alpha(c));
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const word = rgba[d] | (rgba[d + 1] << 8) | (rgba[d + 2] << 16) | (rgba[d + 3] << 24);
    indices[i] = index.get(word) as number;
  }
  return { plte, trns, indices };
}

type FilterChoice = number | 'minsum' | 'pairs' | 'entropy' | 'brute';

const LOG2 = new Float64Array(921601);
for (let i = 1; i < LOG2.length; i++) LOG2[i] = Math.log2(i);

/** Sum of the absolute values of a filtered row's bytes read as signed (the PNG heuristic). */
function signedSum(row: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    sum += v < 128 ? v : 256 - v;
  }
  return sum;
}

/** Estimated bits of one filtered row under its own histogram. */
function rowEntropyBits(row: Uint8Array, histogram: Uint32Array): number {
  histogram.fill(0);
  for (let i = 0; i < row.length; i++) histogram[row[i]]++;
  let bits = 0;
  for (let v = 0; v < 256; v++) {
    const c = histogram[v];
    if (c > 0) bits += c * (LOG2[row.length] - LOG2[c]);
  }
  return bits;
}

/**
 * The filtered bytes of an image's samples under one filter choice: a fixed filter number for
 * every row, or a heuristic that picks each row's filter ('minsum', 'pairs' or 'entropy'), or
 * 'brute': each row's filter is the one whose bytes deflate smallest after the 32 KiB written
 * before it (the choice is made with a level-4 trial; the file itself is deflated whole).
 */
function filteredData(
  samples: Uint8Array,
  width: number,
  height: number,
  bpp: number,
  choice: FilterChoice,
): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  if (typeof choice === 'number') {
    for (let y = 0; y < height; y++) {
      const at = y * (stride + 1);
      raw[at] = choice;
      filterRow(
        choice,
        samples.subarray(y * stride, (y + 1) * stride),
        y === 0 ? null : samples.subarray((y - 1) * stride, y * stride),
        bpp,
        raw.subarray(at + 1, at + 1 + stride),
      );
    }
    return raw;
  }
  const trials: Uint8Array[] = [];
  for (let t = 0; t < 5; t++) trials.push(new Uint8Array(stride));
  const histogram = new Uint32Array(256);
  const seen = new Uint32Array(65536);
  let stamp = 0;
  const bruteTrial = choice === 'brute' ? new Uint8Array(stride + 1) : null;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    let bestType = 0;
    let bestCost = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trials[t]);
      let cost: number;
      if (choice === 'minsum') cost = signedSum(trials[t]);
      else if (choice === 'entropy') cost = rowEntropyBits(trials[t], histogram);
      else if (choice === 'brute') {
        const trial = bruteTrial as Uint8Array;
        trial[0] = t;
        trial.set(trials[t], 1);
        const before = raw.subarray(Math.max(0, at - 32768), at);
        cost = deflateSync(
          trial,
          before.length === 0
            ? { level: 4, memLevel: 9 }
            : { level: 4, memLevel: 9, dictionary: before },
        ).length;
      } else {
        // 'pairs': how many distinct neighbouring byte pairs the row holds.
        stamp++;
        let pairs = 0;
        const row = trials[t];
        for (let i = 1; i < row.length; i++) {
          const pair = (row[i - 1] << 8) | row[i];
          if (seen[pair] !== stamp) {
            seen[pair] = stamp;
            pairs++;
          }
        }
        cost = pairs;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestType = t;
      }
    }
    raw[at] = bestType;
    raw.set(trials[bestType], at + 1);
  }
  return raw;
}

interface Form {
  colourType: number;
  bpp: number;
  samples: Uint8Array;
  plte: Uint8Array | null;
  trns: Uint8Array | null;
  choices: FilterChoice[];
}

const CHANNEL_CHOICES: FilterChoice[] = [0, 1, 2, 4, 'minsum', 'pairs', 'entropy', 'brute'];
const PALETTE_CHOICES: FilterChoice[] = [0, 'minsum', 'pairs', 'entropy', 'brute'];

/** Every lossless form of the image worth screening (the same families the contest screens). */
function formsOf(rgba: Uint8Array, analysis: Analysis): Form[] {
  const forms: Form[] = [];
  if (analysis.colours !== null) {
    for (const order of ['count', 'luminance', 'appearance'] as PaletteOrder[]) {
      const p = paletteForm(rgba, analysis.colours, order);
      forms.push({
        colourType: 3,
        bpp: 1,
        samples: p.indices,
        plte: p.plte,
        trns: p.trns,
        choices: PALETTE_CHOICES,
      });
    }
    if (!analysis.grey) return forms;
  }
  const key = analysis.opaque ? -1 : transparentKey(rgba, analysis.grey);
  let ct: number;
  let trns: Uint8Array | null = null;
  if (analysis.grey) {
    ct = analysis.opaque || key >= 0 ? 0 : 4;
    if (key >= 0) trns = Uint8Array.of(0, key);
  } else {
    ct = analysis.opaque || key >= 0 ? 2 : 6;
    if (key >= 0) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = ct === 0 ? 1 : ct === 4 ? 2 : ct === 2 ? 3 : 4;
  forms.push({
    colourType: ct,
    bpp,
    samples: samplesOf(rgba, ct),
    plte: null,
    trns,
    choices: CHANNEL_CHOICES,
  });
  return forms;
}

interface Candidate {
  form: Form;
  choice: FilterChoice;
  data: Uint8Array;
  screenBytes: number; // the filtered data's zlib stream at the screening level, plus chunks
}

function deflate(data: Uint8Array, strategy: number): Uint8Array {
  const out = deflateSync(data, { level: 9, memLevel: 9, strategy });
  return new Uint8Array(out.buffer, out.byteOffset, out.length);
}

function deflateScreen(data: Uint8Array): number {
  return deflateSync(data, { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY }).length;
}

const chunkBytes = (form: Form): number =>
  (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

/** Squeeze one screenshot: the smallest PNG (bytes) we found for it, losslessly. */
export function squeezePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const analysis = analyse(rgba);
  const forms = formsOf(rgba, analysis);
  // Screen every (form, filter choice) with a real zlib run at level 6 — an entropy estimate
  // cannot see LZ77 matches and mis-ranks the choices — then deflate the best two of each form
  // at level 9 and keep the smallest file, PLTE and tRNS chunks counted.
  let bestFile: Uint8Array | null = null;
  let bestData: Uint8Array | null = null;
  let bestForm: Form | null = null;
  let bestBytes = Infinity;
  for (const form of forms) {
    const candidates: Candidate[] = [];
    for (const choice of form.choices) {
      const data = filteredData(form.samples, width, height, form.bpp, choice);
      candidates.push({ form, choice, data, screenBytes: deflateScreen(data) + chunkBytes(form) });
    }
    candidates.sort((a, b) => a.screenBytes - b.screenBytes);
    for (const candidate of candidates.slice(0, 2)) {
      const stream = deflate(candidate.data, constants.Z_DEFAULT_STRATEGY);
      const total = stream.length + chunkBytes(form) + 57; // signature + IHDR + IDAT + IEND overhead
      if (total < bestBytes) {
        bestBytes = total;
        bestData = candidate.data;
        bestForm = form;
        bestFile = pngFile(width, height, form.colourType, form.plte, form.trns, stream);
      }
    }
  }
  if (bestFile === null || bestData === null || bestForm === null) {
    throw new Error('no form screened');
  }
  // The winner earns two more deflate trials under other strategies; keep whichever is least.
  for (const strategy of [constants.Z_FILTERED, constants.Z_RLE]) {
    const stream = deflate(bestData, strategy);
    const file = pngFile(width, height, bestForm.colourType, bestForm.plte, bestForm.trns, stream);
    if (file.length < bestFile.length) bestFile = file;
  }
  return bestFile;
}
