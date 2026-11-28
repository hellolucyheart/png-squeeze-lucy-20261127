# png-squeeze-lucy-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/hellolucyheart/png-squeeze-lucy-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/hellolucyheart/png-squeeze-lucy-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

**Squeeze Lucy — an adaptive PNG compressor.** For every screenshot of the set it writes the
same image again as a PNG, losslessly — every pixel's red, green, blue and alpha decode
exactly, a fully transparent pixel's colour too — in as few bytes as it can find.

## How it squeezes

The house baseline (make.fun's fixed-paeth 1.0.0) writes every screenshot as RGBA, every row
with the Paeth filter, at zlib level 9. This entry screens every lossless form the checker
accepts and keeps the smallest file:

- **Forms.** A palette (colour type 3, transparent entries first so tRNS stays short, in count,
  luminance and first-appearance orders) when the image holds at most 256 colours; grey
  (type 0) or grey+alpha (type 4) when every pixel is grey; RGB (type 2) when the image is
  opaque — or keyed by a single tRNS colour instead of an alpha channel — and RGBA (type 6)
  otherwise.
- **Filters.** For each form: the fixed filters, the PNG minimum-sum heuristic, a
  fewest-distinct-pairs heuristic, a per-row entropy choice, and a brute-force choice that
  deflates each row's five trials against the 32 KiB written before it.
- **Deflate.** Candidates are screened by a real zlib run at level 6; the best two of each form
  are deflated at level 9, the winner earns extra trials under zlib's filtered and RLE
  strategies, and the smallest whole file (PLTE and tRNS chunks counted) is the answer.

The run is a fixed function of the pixels — no clock, no randomness, no network — so two
executions write byte-identical files, well inside the set's 60-second wall (about 20 s for
the practice set on one core).

## Practice set (the kit's, scored with the kit's own scorer)

| instance | theme | scale bytes | this entry | house baseline |
|---|---|---:|---:|---:|
| i001 | flat | 13,547 | **12,496** | 25,099 |
| i002 | rich | 55,063 | **52,273** | 59,994 |
| i003 | alpha | 107,892 | 108,156 | **107,297** |
| i004 | grey | 110,521 | **106,248** | 159,860 |
| i005 | flat | 18,669 | **16,552** | 30,157 |
| i006 | rich | 185,295 | **178,840** | 203,550 |
| i007 | alpha | 64,285 | **60,890** | 78,176 |
| i008 | grey | 26,807 | **24,900** | 44,018 |
| **score** | | | **703,048** | 420,399 |

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is the entrypoint; `squeeze.ts` holds the compressor (analysis, forms, filter
screen, deflate trials) and `pngio.ts` the PNG reader/writer. Node 22, built-in modules only,
nothing to install.

---

<sub>Entered on [make.fun](https://make.fun/?ref=68wvraae&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
