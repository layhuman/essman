---
id: GH-9
title: L6: Header rows above the continuation of a split row
issue: https://github.com/layhuman/essman/issues/9
touches:
  - packages/editor/src/pagination.ts
  - packages/editor/src/stylesheet.ts
  - test/browser/entry.ts
  - test/browser/pagination.test.ts
  - test/pdf.test.ts
  - docs/architecture.md
  - README.md
depends:
schema: no
---

# GH-9: L6: Header rows above the continuation of a split row

## Scope

**Header rows above the continuation of a split row**, so tables with header rows can split a row that would fit on a page. Tier 1 (pagination).

Roadmap item `L6`.

## Acceptance checks

- [x] In a table with leading `w:tblHeader` rows, a body row without `w:cantSplit` that would fit on a fresh page splits across the page edge (whenever at least one cell keeps a line on the starting page) instead of moving whole to the next page.
- [x] Above each continuation page of a split row, the table's header rows are drawn at the top of the page body (`pageStart(k)`), and the split row's continued cell lines start directly below the repeated header with no overlap and no extra gap.
- [x] Column borders and horizontal alignment of the repeated split-row header match the split row beneath it within 1px (including `w:tblW="auto"`, `w:tblInd`, centered/right-aligned tables, content controls `w:sdt`, and multi-section documents).
- [x] Editing text inside a header row refreshes its repeated split-row copies without leaving stale content, and a row taller than a page repeats its header rows on every continuation page.
- [x] Rows with `w:cantSplit`, vertically merged row groups, or rows where nothing fits on the starting page still move whole and repeat header rows once via the normal row spacer (never duplicated).
- [x] Printing / PDF export (`@essman/pdf` and `printableHtml()`) renders the repeated header rows at the top of each continuation page above the split row, with clean page margins (no table borders leaking into margins) and no lost or duplicated body text.
- [x] Private corpus (`fixtures/private/`) before/after layout comparison confirms every page-count change is explained and there are 0 new violations or page errors.
- [x] `docs/architecture.md` and `README.md` ("Known gaps") are updated to reflect that header rows now repeat above split-row continuations.
- [x] `pnpm verify --all` passes with no `NOT RUN` lines.

## Plan

Single part (Part 1), followed by independent fresh review (`rickshaw-review`), visual browser check (`rickshaw-ui-check` / PDF visual confirmation), full 137-doc private corpus comparison (`fidelity-check`), and `pnpm verify --all`.

### Part 1: Repeat header rows above split-row continuations

**Goal and why:**
Previously, `paginate()` refused to split a row that would fit on a fresh page in tables with `w:tblHeader` rows (`pagination.ts:640-646`) because a `<tr>` cannot be inserted inside another `<tr>`. Implement repeated header rows above every continuation page of a split row using a non-editable overlay widget positioned at the table's continuation pages, and remove the move-instead-of-split workaround so tables with header rows split rows like Word.

**Files you may change:**
- `packages/editor/src/pagination.ts`
- `packages/editor/src/stylesheet.ts`
- `test/browser/entry.ts`
- `test/browser/pagination.test.ts`
- `test/pdf.test.ts`
- `docs/architecture.md`
- `README.md`

**Files you must leave alone:**
- Everything else (do not change public APIs, document schema, or `test/canonical.ts`).

**Design details and traps to watch for:**
1. **Remove the move-instead-of-split workaround (`packages/editor/src/pagination.ts`):**
   - At lines ~640-646, remove the `!(u.header?.length && fitsPage && top > pageStart(k) + EPS)` guard so `splitRow(u, top, bottom)` runs for tables with header rows too (still falling back to `moveWhole` when `splitRow` returns `false`, e.g. `w:cantSplit`, vertically merged group `u.doms.length !== 1`, or nothing fits on the current page).

2. **Reserve header space on every continuation page inside `splitRow()` (`packages/editor/src/pagination.ts`):**
   - Inside `splitRow()`, track `let curStart = atPageTop ? top : pageStart(k);` (updated to `next` after each page break) and pass `curStart` as `prevStart` to `cut(...)`, so a single line taller than the remaining body below a repeated header on a continuation page does not loop.
   - Maintain a local array `const splitHeaders: { top: number; rows: number[] }[] = [];` (only emitted if `splitRow` succeeds, so rolling back on `guard === 0` leaves no orphan headers!).
   - On each iteration of `splitRow()` after `newPage(true)`:
     - Check `const rep = headerFor(u);`.
     - Guard against an oversized header that leaves no room on page `k`: only use `rep` if `rep && pageStart(k) + rep.height < limitWith(k) - EPS` (Wait: compute `limitWith(k)` or `bodyEnd(k)` — use `bodyEnd(k) - pageStart(k) - rep.height > EPS` so a page-filling header does not leave zero body room).
     - Set `const next = pageStart(k) + (useRep ? rep.height : 0);`.
     - If `useRep`, record `splitHeaders.push({ top: pageStart(k), rows: rep.rows })` (only when `any` is true / after the rollback check!).
     - Push `[limit, next, bodyEnd(k - 1), edge]` into `zones` as before: because `next` includes `rep.height`, the screen `mask-image` masks the real table across the bottom margin, gap, top margin, AND the repeated header band `[pageStart(k), next]`, while print white covers cover the margins AND the band behind the repeated header (`[edge, next]`).
   - Emit `headers` on the `kind: "clip"` spacer (table-relative unscaled px):
     `headers: splitHeaders.map((h) => ({ top: (h.top - tableTop) / scale, rows: h.rows }))` when `splitHeaders.length > 0`.

3. **Data model, mapping, and equality (`packages/editor/src/pagination.ts`):**
   - Extend `Spacer` with `headers?: { top: number; rows: number[] }[];` (on `kind: "clip"` spacers).
   - In `paginationPlugin.apply()`, map `s.headers`'s `rows` positions via `tr.mapping.map(r, 1)` (just like `s.repeat`).
   - In `sameSpacers()`, compare `headers` (same length, each `Math.abs(a.top - b.top) <= 0.5` and identical `rows`).
   - **CRITICAL:** In `paginate()`'s `existing` query (used by `natural()` during verify passes), exclude repeated headers inside `.essman-split-headers` (e.g. `.filter((el) => !el.closest(".essman-split-headers"))`) because `.essman-split-headers` is `height: 0` out-of-flow and does NOT add vertical flow height!

4. **Rendering the repeated split-row header overlay (`packages/editor/src/pagination.ts` and `packages/editor/src/stylesheet.ts`):**
   - In `spacerDecorations()`, collect both `zones` and `headers` per table `pos` (a single table can have multiple split rows).
   - Emit `.essman-table-covers` at `side: -2` and `.essman-split-headers` at `side: -1` (before the `<table>` node), so in print the white margin/header-band covers paint first and the repeated header tables paint cleanly on top!
   - Include each header's `top.toFixed(1)` AND `hashString(JSON.stringify(rowNode.toJSON()))` of each header row in the widget `key`, so edits to header cells refresh the overlay copies immediately.
   - In the widget factory `(view) => ...`:
     - Look up `srcTable = view.nodeDOM(pos) as HTMLTableElement | null`.
     - Create `<div class="essman-split-headers" contenteditable="false" aria-hidden="true">`.
     - Copy `--es-l` and `--es-r` inline CSS custom properties from `srcTable.style` onto `.essman-split-headers` when present (so `stampRuns` in `print.ts` shifts the overlay along with `<table>` in mixed portrait/landscape printing).
     - Compute `scale = screenScale(view.dom as HTMLElement, view.dom.getBoundingClientRect())`, `tblW = tblRect.width / scale`, `esLPx = (parseFloat(srcTable.style.getPropertyValue("--es-l")) || 0) * (96 / 72)`, and `leftPx = (tblRect.left - parentRect.left) / scale - esLPx` (handles left-aligned, `w:tblInd`, centered, right-aligned, `sdt_block`, and multi-section tables!).
     - Ensure column widths match the rendered `srcTable` to the pixel (even under `table-layout: auto` where body rows determine column widths, and with `colspan` / `rowspan` in header rows):
       Measure actual column boundaries from `srcTable`'s rendered `<td>`s (or measure each source header cell's rendered `getBoundingClientRect().width / scale` and set explicit `width` + `box-sizing: border-box` on its cloned `<td>`, plus build a `<colgroup>` of exact column widths from the table's rendered cell boundaries, with `table-layout: fixed; width: ${tblW.toFixed(2)}px`). Test column alignment explicitly with an auto-width table whose body row widens a column!
     - Build each overlay `<table class="essman-table essman-split-header-table">`, copying `data-tstyle` (if present) and table CSS custom properties (`--tb-*`, `--tc-pad-*`) from `srcTable`, positioned at `position: absolute; top: ${h.top.toFixed(2)}px; left: ${leftPx.toFixed(2)}px; width: ${tblW.toFixed(2)}px;`. Append cloned header rows (via `repeatedRow(view, rowPos)`) into its `<tbody>`.
   - In `packages/editor/src/stylesheet.ts`:
     - `.essman-split-headers{position:relative;height:0;z-index:1;pointer-events:none;user-select:none}`
     - `.essman-split-headers>table.essman-split-header-table{position:absolute;margin:0!important}`
     - `table.essman-split-header-table>tbody>tr:last-child>td{border-bottom:var(--tb-insideH)}` (so the last header row keeps the `insideH` border instead of the table's outer `bottom` border!).
   - Verify how `inspect()` in `test/browser/entry.ts` treats `.essman-split-headers`: also check `tr.essman-repeat-header` inside the table's `.essman-split-headers` sibling so any split header overflowing a margin is caught by `inspect()`.

5. **Tests (`test/browser/pagination.test.ts` and `test/pdf.test.ts`):**
   - In `test/browser/pagination.test.ts`:
     - Table with `w:tblHeader` (1 and 2 header rows) and a body row that fits on a fresh page (no `w:cantSplit`): assert the row splits across page 1 → page 2 (not moved whole), repeated header rows appear at top of page 2 (`72pt`), continued lines of the split row start immediately below the repeated header without overlap, column left/right edges of the repeated header align within 1px with the split row's cells (with `w:tblW="auto"` and a wide body cell), and editing the header row updates the repeated copy.
     - Single row taller than a page spanning 3 pages in a table with header rows: repeated header appears at top of both page 2 and page 3.
     - Table with `w:tblHeader` and `w:cantSplit` on the tall row: row still moves whole to page 2 and repeats headers once (not duplicated).
     - Table with `w:tblHeader` where nothing of the row fits on page 1: row moves whole to page 2 and repeats headers once (no `.essman-split-headers` created).
     - Table with `w:tblHeader` whose header contains an image and splits a row: settles cleanly without infinite re-layout.
     - Table with `w:tblHeader` inside a content control (`w:sdt`) or centered/indented: repeated split header aligns with the table.
   - In `test/pdf.test.ts`:
     - Render a bordered table with `w:tblHeader` whose row splits across pages to PDF (`@essman/pdf`): assert all words are inside page margins, the header text appears at the top of page 2 above the continued row text, no borders leak into bottom/top margins (`darkPixelsOnLine`), and no body text is lost or doubled.

6. **Documentation (`docs/architecture.md` and `README.md`):**
   - Update `docs/architecture.md` ("Pagination") to explain how header rows repeat above split-row continuations (both screen and print).
   - Update `README.md` ("Known gaps") line ~178 to remove the outdated note that header rows do not repeat above split rows.

**Checks to run before `rickshaw done`:**
Run `pnpm exec vitest run test/browser/pagination.test.ts test/pdf.test.ts` and `pnpm verify` (confirm zero `NOT RUN` lines), commit cleanly (`feat(editor): GH-9 ...`, no AI attribution, 72-col body), and run `rickshaw done`.

## Notes

- 3 of 137 private corpus documents use `w:tblHeader`; baseline for all 137 documents is already captured from `main` (`16c97d4`).

## Outcome

- **What changed:**
  - `packages/editor/src/pagination.ts`:
    - Removed the move-instead-of-split workaround for tables with `w:tblHeader` rows so fitting rows split across pages whenever content stays on the starting page.
    - Extended `splitRow()` to reserve header height at the top of each continuation page (unless the header would fill the page), record `SplitHeader` entries on `kind: "clip"` spacers, roll back the speculative page when `cut()` moves nothing (returning `true` on `guard === 0` so rows whose cell `<p>` box alone crosses `bodyEnd` stay on their page without an empty trailing page or unsplit print spacer), and track `curStart` across continuation pages.
    - Added out-of-flow `.essman-split-headers` overlay tables (`fillSplitHeaders` / `splitHeaderTable`), positioned after `.essman-table-covers` (`side: -0.5` vs `-0.6`) so print white covers paint underneath and repeated header tables paint on top; measured rendered column edges so auto-width and merged-column headers align with the split row beneath; guarded mapped row positions against structural edits, bounded sibling traversal to widget siblings, propagated `--es-l`/`--es-r` for `stampRuns`, and excluded `.essman-split-headers` from `natural()` subtraction.
  - `packages/editor/src/stylesheet.ts`: Added `.essman-split-headers` and `.essman-split-header-table` styles (using `--tb-insideH` for the repeated header's bottom border).
  - `test/browser/entry.ts`, `test/browser/pagination.test.ts`, `test/pdf.test.ts`: Added `inspect()` coverage for `.essman-split-headers`, 17 Chromium layout tests (1/2-row headers, live edits, 3-page split rows, `w:cantSplit`, whole-row move, centred/right/indented/SDT/multi-section alignment, merged header columns, vertically merged body rows, removed header row guard, nested table overflow rollback, padded trailing/followed row in print, `printableHtml()`, and header pictures), and a `@essman/pdf` test verifying repeated headers and clean margins.
  - `docs/architecture.md` and `README.md`: Updated pagination documentation and removed the outdated split-row known gap.
- **Checks run:**
  - `pnpm verify --all` on `6c7becb`: 13 passed, 0 failed, 0 `NOT RUN` (including all 137 private `.docx` round-trip tests, Chromium layout, React, PDF, typecheck, and builds).
  - Private corpus before/after layout comparison across all 137 documents in `fixtures/private/`: 136/137 identical (all 3 `w:tblHeader` documents unchanged with 0 new violations), 1 document improved from 3 pages to 2 pages (phantom empty trailing page removed by the `splitRow()` rollback), 23 pre-existing violations unchanged, 0 page errors.
  - Visual browser check (`rickshaw-ui-check`) on the playground at 360, 768, and 1280 px (sample agreement) plus a synthetic bordered 2-row `w:tblHeader` split-row document at 1280 px: 0 page errors, 0 console errors, 0 failed requests; repeated headers sit cleanly at page 2's top margin with column borders aligned to the split row below (the 341px top-bar overflow at 360 px is pre-existing in `apps/playground`).
- **Reviews:**
  - Five rounds of fresh independent subagent review (`rickshaw-review`): Round 1 (`1e6d86b`, 3 `should-fix`, 2 nits → fixed in `cc0444f`), Round 2 (`cc0444f`, 1 `should-fix`, 2 nits → fixed in `0d1aeb0` & `c132e37`), Round 3 (`c132e37`, 0 findings), Round 4 (`59b8977`, 1 blocker & 1 `should-fix` → fixed in `6c7becb`), Round 5 (`6c7becb`, 0 findings).
- **What is left:** Nothing within scope.
