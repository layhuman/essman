# Development

## Local setup

Node 22 and pnpm. `pnpm install`, then `pnpm dev` starts the playground at `http://localhost:5173`. `pnpm --filter server start` starts the reference server ([embedding.md](embedding.md)), which the playground needs for editing a PDF.

The `rickshaw` command reaches the board through the `gh` CLI, under your own login with the scopes `repo` and `project`. `rickshaw doctor` checks this.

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
| `build` | `pnpm build` | Every package builds `dist/index.js` and `dist/index.d.ts`; `@essman/pdf` also its browser bundle; the bundles import `@essman/*` and React rather than inlining them; `pnpm pack` ships versions instead of `workspace:` ranges, nothing under `src/`, a `README.md`, `LICENSE-MIT` and `LICENSE-APACHE` matching the root, and `THIRD-PARTY-NOTICES.md` for every library bundled into `@essman/pdf`'s browser bundle |
| `roundtrip` | `pnpm exec vitest run test/roundtrip.test.ts` | Lossless round trip (the sample and `fixtures/private/`), import mapping, export repairs, Yjs round trip, numbering, units. The gate runs the documents in three parts (`ESSMAN_CORPUS_PART=1/3`, …) |
| `editor` | `pnpm exec vitest run test/editor.test.ts test/anchor.test.ts` | Rendering, commands and collaboration in jsdom; floating picture placement |
| `layout` | `pnpm exec vitest run test/browser` | Pagination, footnotes, tables, headers and footers, sections, print, in Chromium |
| `pdf` | `pnpm exec vitest run test/pdf.test.ts` | `@essman/pdf` export (word by word) and best-effort PDF import (paragraphs, tables, styles, OCR) |
| `react` | `pnpm exec vitest run packages/react/test` | The React view and the right-click menu, in Chromium |
| `playground` | `pnpm --filter playground build` | The demo app bundle |
| `server` | `pnpm exec vitest run apps/server/test` | The reference server: shared documents through a real `y-websocket` client, conversions, limits and access |
| `tooling` | `node --test scripts/__tests__/verify.test.mjs` | The gate itself |
| `agent-config` | built in | Links in the agent files, and a wrapper for every skill |

Two checks do not depend on an area. `hygiene` rejects private documents, document files, compiled output in `src/`, and environment or secrets files. A line starting `NOT RUN` means tests were skipped: the result is green, but that part was not checked. The `build` check reads `dist/` only inside its own check, right after the build: nothing else in the gate may read `dist/`, because the build cleans it first.

## 2. Requirements for the layout, PDF and server tests

- **Chromium:** `npx playwright-core install chromium-headless-shell`, or set `ESSMAN_CHROMIUM` to a Chrome or Chromium binary. Without it these tests are skipped. CI and the gate use the build playwright-core pins (`chromium_headless_shell-<revision>` in `~/.cache/ms-playwright`); another build may paginate or print differently.
- **Poppler** (`poppler-utils`): without it the word-position checks and the PDF import tests are skipped.
- **Fonts change line breaks, and the layout tests run with whatever is installed.** The test documents take the theme's default font stack (`Aptos, Calibri, Carlito, Segoe UI, Helvetica Neue, Arial, sans-serif`), so the font they get is the first one a machine has:
  - **CI** (`.github/workflows/ci.yml`, ubuntu-24.04) installs `fonts-liberation`, `fonts-crosextra-carlito` and `fonts-crosextra-caladea`, so the tests run in **Carlito** (Calibri's widths), with Liberation (Times New Roman's and Arial's widths) for anything that names those.
  - **A machine with only DejaVu** falls back to DejaVu Sans, which is much wider: the same text takes about 70% more lines.

  Tests that need a page count therefore use `fill(pages)` in `test/browser/pagination.test.ts`, sized for the narrow case, and never assert an upper bound that a wide font would cross. To run the tests with CI's fonts without installing them:

  ```bash
  apt-get download fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea
  mkdir -p /tmp/essman-ci-fonts && for d in fonts-*.deb; do dpkg -x "$d" /tmp/essman-ci-fonts; done
  cat > /tmp/essman-ci-fonts.conf <<'EOF'
  <?xml version="1.0"?>
  <!DOCTYPE fontconfig SYSTEM "fonts.dtd">
  <fontconfig>
    <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
    <dir>/tmp/essman-ci-fonts/usr/share/fonts</dir>
  </fontconfig>
  EOF
  FONTCONFIG_FILE=/tmp/essman-ci-fonts.conf pnpm exec vitest run test/browser test/pdf.test.ts
  ```

  The same file with `/mnt/c/Windows/Fonts` as the `<dir>` (WSL) runs the tests with Calibri, Times New Roman and Arial, which have Carlito's and Liberation's widths. `apt-get download` leaves the `.deb` files in the current directory: remove them, the gate's hygiene check rejects them.

## 3. Real documents

Put `.docx` files under `fixtures/private/` (subfolders work; git-ignored). The round-trip test picks them up. The `fidelity-check` skill describes layout comparison. Do not commit them or quote them. `test/canonical.ts` lists exactly what a round trip may change.

## 4. Known failure modes

- **Page breaks differ from Word:** usually fonts. A missing font is replaced by one with other widths. Install the document's fonts, or metric-compatible ones (Liberation, Carlito, Caladea). To use fonts from another folder without installing them, point `FONTCONFIG_FILE` at a fontconfig file that lists it.
- **Layout never runs in jsdom:** jsdom does not measure anything. Test layout in `test/browser/`.
- **One page in the PDF, or too few:** pagination ran on a hidden view. It skips views without client rectangles; make sure the element is displayed.
- **Home and End keys do nothing in headless Chromium:** set the selection with a transaction in the test.
- **A line or row is missing at a page edge in print:** Chromium does not split a line box or table row across pages; spacers must be split at the paper edge (`Spacer.tail`).
- **`.js` files appear in `packages/*/src`:** `tsc -b` emits. Use `pnpm typecheck`.
- **`pnpm install` fails with `ERR_PNPM_IGNORED_BUILDS`:** pnpm runs a dependency's build script only once it is allowed in `pnpm-workspace.yaml` (`allowBuilds`). `esbuild` is allowed; allow a new one with `pnpm approve-builds <package>`.
- **A page printed smaller than its text expects, or at the wrong page size (`prints each section at its own page size and orientation`):** Chromium 1208 (the build playwright-core 1.58.2 pins) shrinks the whole print when the stack is wider than the first page, and misnames page boxes of a fixed-height container. `print.ts` hides the overflow (`overflow-x:hidden` on `html,body`) and prints the one stack with `stampRuns`; if this test fails again with the first word at about 55.6pt instead of 72pt, the overflow rule has stopped working on the Chromium in use.

## 5. Publishing

The six packages under `packages/` are published together under the `@essman` scope (ESM only, dual-licensed MIT or Apache-2.0):

1. Bump the `version` field in all six `packages/*/package.json` files together (pnpm skips versions already on npm without failing). While the version is `0.x`, bug fixes alone raise the patch number, and new features or breaking changes raise the minor number (PD-22). A patch release breaks nothing, including documents that are already shared. Describe the version in `CHANGELOG.md`.
2. From a clean `main`, run `pnpm verify --all` and confirm it passes with no `NOT RUN` lines.
3. Nothing builds on publish, so build right before publishing:

   ```bash
   pnpm install --frozen-lockfile && pnpm build
   ```
4. Preview the file lists with a dry run:

   ```bash
   pnpm -r --filter "./packages/**" publish --dry-run
   ```
5. Sign in with `npm login` if needed, then publish the packages (two-factor authentication is required):

   ```bash
   pnpm -r --filter "./packages/**" publish
   ```
6. Check afterwards that all six packages are listed on npm at the new version (for example, `npm view @essman/<name> version` for each of `ooxml`, `model`, `docx`, `editor`, `react` and `pdf`). A new version, and above all a new package, can take a few minutes to appear: wait before publishing again.
7. Tag the released commit with `v<version>` (for example, `v0.1.0`) and push the tag:

   ```bash
   git tag v0.1.0 && git push origin v0.1.0
   ```
