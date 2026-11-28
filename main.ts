// Squeeze Lucy — an adaptive PNG compressor for make.fun's "Squeeze screenshots into the
// smallest PNG" bounty ($100 in USDC).
//
// For every instance of the set (i001..i008 under the input directory) this reads the stored
// screenshot, decodes it to RGBA, and writes the same image again as the smallest lossless PNG
// the compressor in squeeze.ts can find: it screens palettes, grey, RGB and RGBA forms with
// several per-row filter strategies and keeps the smallest file zlib level 9 writes. The run
// is a fixed function of the pixels — no clock, no randomness — so two executions write
// byte-identical answers.
//
// Local run on the kit's practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './pngio.ts';
import { squeezePng } from './squeeze.ts';

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(inputDir).sort()) {
  const stored = new Uint8Array(readFileSync(join(inputDir, id, 'image.png')));
  const image = decodePng(stored);
  const squeezed = squeezePng(image.rgba, image.width, image.height);
  mkdirSync(join(outputDir, id), { recursive: true });
  writeFileSync(join(outputDir, id, 'image.png'), squeezed);
}
