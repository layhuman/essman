# Testing & Debugging Guide

## 1. The gate

```bash
pnpm verify                 # checks for what changed in the working tree
pnpm verify --base main     # checks for everything that differs from main
pnpm verify --all           # everything; what CI runs
pnpm verify --only layout   # one area
pnpm verify --list          # show the plan, run nothing
```

The path map is `AREAS` in `scripts/verify.mjs`. Checks are independent and run side by side.

| Area | Command | Covers |
| :--- | :--- | :--- |
| `typecheck` | `pnpm typecheck` | All packages, the playground and the tests |
| `build` | `pnpm build` | Every package builds `dist/index.js` and `dist/index.d.ts`; `@essman/pdf` also its browser bundle; the bundles import `@essman/*` and React rather than inlining them; `pnpm pack` ships versions instead of `workspace:` ranges and nothing under `src/` |
| `roundtrip` | `pnpm exec vitest run test/roundtrip.test.ts` | Lossless round trip (the sample and `fixtures/private/`), import mapping, export repairs, Yjs round trip, numbering, units. The gate runs the documents in three parts (`ESSMAN_CORPUS_PART=1/3`, …) |
| `editor` | `pnpm exec vitest run test/editor.test.ts test/anchor.test.ts` | Rendering, commands and collaboration in jsdom; floating picture placement |
| `layout` | `pnpm exec vitest run test/browser` | Pagination, footnotes, tables, headers and footers, sections, print, in Chromium |
| `pdf` | `pnpm exec vitest run test/pdf.test.ts` | `@essman/pdf` output, word by word |
| `react` | `pnpm exec vitest run packages/react/test` | The React view and the right-click menu, in Chromium |
| `playground` | `pnpm --filter playground build` | The demo app bundle |
| `tooling` | `node --test scripts/__tests__/verify.test.mjs` | The gate itself |
| `agent-config` | built in | Links in the agent files, and a wrapper for every skill |

Two checks do not depend on an area. `hygiene` rejects private documents, document files, compiled output in `src/`, and environment or secrets files. A line starting `NOT RUN` means tests were skipped: the result is green, but that part was not checked. The `build` check reads `dist/` only inside its own check, right after the build: nothing else in the gate may read `dist/`, because the build cleans it first.

## 2. Requirements for the layout and PDF tests

- **Chromium:** `npx playwright-core install chromium-headless-shell`, or set `ESSMAN_CHROMIUM` to a Chrome or Chromium binary. Without it these tests are skipped.
- **`pdftotext`** (poppler-utils): without it the word-position checks are skipped.

## 3. Real documents

Put `.docx` files under `fixtures/private/` (subfolders work; git-ignored). The round-trip test picks them up. The `fidelity-check` skill describes layout comparison. Do not commit them or quote them.

## 4. Known failure modes

- **Page breaks differ from Word:** usually fonts. A missing font is replaced by one with other widths. Install the document's fonts, or metric-compatible ones (Liberation, Carlito, Caladea). To use fonts from another folder without installing them, point `FONTCONFIG_FILE` at a fontconfig file that lists it.
- **Layout never runs in jsdom:** jsdom does not measure anything. Test layout in `test/browser/`.
- **One page in the PDF, or too few:** pagination ran on a hidden view. It skips views without client rectangles; make sure the element is displayed.
- **Home and End keys do nothing in headless Chromium:** set the selection with a transaction in the test.
- **A line or row is missing at a page edge in print:** Chromium does not split a line box or table row across pages; spacers must be split at the paper edge (`Spacer.tail`).
- **`.js` files appear in `packages/*/src`:** `tsc -b` emits. Use `pnpm typecheck`.
- **`pnpm install` fails with `ERR_PNPM_IGNORED_BUILDS`:** pnpm runs a dependency's build script only once it is allowed in `pnpm-workspace.yaml` (`allowBuilds`). `esbuild` is allowed; allow a new one with `pnpm approve-builds <package>`.
