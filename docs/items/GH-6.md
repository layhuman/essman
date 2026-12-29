---
id: GH-6
title: L3: Long footnotes
issue: https://github.com/layhuman/essman/issues/6
touches:
  - packages/editor/src/pagination.ts
  - packages/editor/src/pages.ts
  - packages/editor/src/editor.ts
  - test/browser/pagination.test.ts
  - test/pdf.test.ts
  - docs/architecture.md
  - README.md
depends:
schema: no
---

# GH-6: L3: Long footnotes

## Scope

**Long footnotes** continue on the next page. Tier 1 (pagination).

Roadmap item `L3`.

## Acceptance checks

- [ ] A footnote too long to fit whole with its reference line on one page starts at the bottom of its reference's page (below the normal `w:separator`) and continues at the bottom of the following page (below `w:continuationSeparator`, falling back to `w:separator` if absent), never crossing page margins or overlapping body text.
- [ ] A footnote longer than a full page continues across as many pages as needed, inserting footnote-only continuation pages when the continuation fills an entire page — both in the middle of the document (pushing later body text past the footnote-only page) and at the end of the document (creating trailing continuation pages).
- [ ] Both single-paragraph long footnotes (splitting cleanly between lines via DOM `Range`, dropping `padding-bottom` on the cut half and `padding-top`/`text-indent` on the continued half) and multi-paragraph long footnotes split cleanly with no clipped text, no lost words, and no duplicated words.
- [ ] Short footnotes that fit whole on a fresh page keep their existing behaviour: when they do not fit on the remainder of the current page, the reference line moves to the next page with its whole footnote so reference and note stay on the same page.
- [ ] Multiple footnotes on the same page or same line (including a second footnote after a continued footnote on a continuation page, or two footnotes on one line that together exceed a page) lay out in reference order without overlapping body text or margins.
- [ ] Printing / PDF export (`@essman/pdf` and `printableHtml()`) renders every word of a long footnote exactly once on its own page within the page margins, with the normal separator on the first page and the continuation separator on continuation pages.
- [ ] Private corpus (`fixtures/private/`) before/after layout comparison across all 137 documents confirms 0 regressions and 0 new violations or page errors.
- [ ] `docs/architecture.md` and `README.md` ("Known gaps") are updated to reflect that long footnotes continue onto the next page.
- [ ] `pnpm verify --all` passes with no `NOT RUN` lines.

## Plan

Single part (Part 1), followed by fresh independent review (`rickshaw-review`), visual browser check (`rickshaw-ui-check`), full 137-doc private corpus comparison (`fidelity-check`), and `pnpm verify --all`.

### Part 1: Split and continue long footnotes across pages

**Goal and why:**
Previously, `paginate()` assumed every footnote appears whole on its reference's page, so a footnote taller than the available page body overflowed the page. Extend the internal `NoteMetrics` / `LayoutResult.footnotes` contract between `pagination.ts`, `pages.ts`, and `editor.ts` so long footnotes slice cleanly at line/block boundaries and continue onto subsequent pages with `w:continuationSeparator`.

**Files you may change:**
- `packages/editor/src/pagination.ts`
- `packages/editor/src/pages.ts`
- `packages/editor/src/editor.ts`
- `test/browser/pagination.test.ts`
- `test/pdf.test.ts`
- `docs/architecture.md`
- `README.md`

**Files you must leave alone:**
- Everything else (do not change public exports in `packages/editor/src/index.ts`, document schema, or `test/canonical.ts`).

**Design details and traps to watch for:**
1. **Internal types (`packages/editor/src/pagination.ts`):**
   - Define:
     - `export interface NoteCursor { block: number; offset: number }` — 0-based block index inside the footnote and UTF-16 text offset within that block (`{ block: 0, offset: 0 }` is the start). Using logical text offsets instead of pixel/line indices keeps continuation accurate even if the next page belongs to a section with a different width.
     - `export interface NoteSlice { id: string; from?: NoteCursor; to?: NoteCursor; continued: boolean }` — `from` undefined means start of note; `to` undefined means end of note; `continued` is true on continuation slices.
   - Change `LayoutResult.footnotes` from `string[][]` to `NoteSlice[][]` (internal only; check all callers in `pages.ts` and `pagination.ts`).
   - Extend `NoteMetrics`:
     - `height(id: string, g: PageGeometry): number` (keep fast cached whole-note height for short notes)
     - `separator(g: PageGeometry): number`
     - `continuationSeparator(g: PageGeometry): number` (height of `{ type: "continuationSeparator" }`, falling back to `{ type: "separator" }` if absent/empty)
     - `fit(id: string, g: PageGeometry, from: NoteCursor | undefined, maxPx: number, atLeastOne: boolean): { height: number; next: NoteCursor | null }` — fits as many lines/blocks of footnote `id` starting at `from` as fit within `maxPx` on geometry `g`. If `atLeastOne` is true and even the first line/block exceeds `maxPx`, still consumes that first line/block so pagination always terminates. Returns `{ height, next }` where `next === null` means the remainder of the note finished.

2. **DOM-clean slicing and measurement (`packages/editor/src/pages.ts`):**
   - **CRITICAL FOR PDF:** Never use CSS `overflow: hidden` / negative `margin-top` clipping to slice a footnote — Chromium's PDF output still embeds clipped text into `pdftotext` (`words(pdf)`), duplicating words across pages! Instead, slice the rendered DOM cleanly so each page's `.essman-note` contains ONLY the blocks/text in `[from, to)`.
   - Implement a helper `sliceNoteDom(noteEl: HTMLElement, from?: NoteCursor, to?: NoteCursor)` that:
     - Removes block children before `from.block` and after `to.block` (if `to.offset === 0`, `to.block` itself is excluded — only blocks `< to.block` are kept).
     - When `to` is mid-block (`to.offset > 0`): trims from `to` to the end of that block using a DOM `Range` (`deleteContents()`), and sets `blockEl.style.paddingBottom = "0"`.
     - When `from` is mid-block (`from.offset > 0`): trims from the start of that block to `from` using a DOM `Range` (`deleteContents()`), and sets `blockEl.style.paddingTop = "0"; blockEl.style.textIndent = "0";`.
     - **ORDER TRAP:** When `from` and `to` are inside the **same block** (`from.block === to.block`), delete the suffix (`to..end`) FIRST and then delete the prefix (`0..from`), so the `from.offset` text offsets are not shifted before deleting the prefix!
     - Be careful with empty/inline-only elements at the start of a continued block (e.g. `<span class="essman-note-ref">` at offset 0 of paragraph 0): when `from.offset > 0`, deleting from `(blockEl, 0)` to `(textNode, localOffset)` automatically removes `<span class="essman-note-ref">` so the footnote number is NOT repeated on continuation pages!
   - Implement `fitNote(id: string, g: PageGeometry, from: NoteCursor | undefined, maxPx: number, atLeastOne: boolean)` in `PageFrames`:
     - Render the footnote (sliced from `from` to end) in the hidden measurement box (`width: frame.contentWidthPt`, `right: "auto"`, `top: "0"`, `visibility: "hidden"`, `fitTabs(box, ...)`).
     - Check total height `h = note.offsetHeight + lastMarginBottom(note)`: if `h <= maxPx + 0.5`, return `{ height: h, next: null }` immediately!
     - Otherwise, inspect block children of `note` (keeping track of original block indices starting at `from?.block ?? 0`):
       - Walk blocks in order. If a whole block fits (`blockBottom <= maxPx + 0.5`), keep it.
       - When a `<p>` block crosses `maxPx + 0.5`: collect its visual lines using text-node `Range` rects (or binary search over UTF-16 text offsets in that `<p>` to find the exact start of the first line whose `bottom > maxPx + 0.5`!).
         - Note: remember to adjust returned `offset` by `from.offset` if this block is `from.block`!
         - Make sure the cut happens cleanly at the **start of the overflowing line** (never mid-line!).
         - If `atLeastOne` is true and nothing before this line fit (we are at line 0 of `from`), advance past that first overflowing line (to the start of the next line, or next block if it's the last line of this `<p>`) so pagination always makes progress!
         - If `cutOffset === 0` (not even line 0 of this `<p>` fits, and earlier blocks already fit): cut cleanly at `{ block: origBlockIdx, offset: 0 }`.
       - When a non-`<p>` block (e.g. `<table>`) crosses `maxPx + 0.5`: if earlier blocks fit, cut before it (`{ block: origBlockIdx, offset: 0 }`); else if `atLeastOne`, consume this block and cut at `{ block: origBlockIdx + 1, offset: 0 }` (or `null` if last block); else return `{ height: 0, next: from ?? { block: 0, offset: 0 } }`.
     - Measure the exact height of the accepted slice `[from, next)` (via `sliceNoteDom` in the hidden box, or `cutBottom` — measuring the sliced box guarantees the reserved height in `paginate()` matches what `PageFrames.render()` actually draws to the pixel!).
     - Cache `fit()` / `noteHeight()` / `continuationSeparatorHeight()` in `PageFrames` (cleared by `refresh()` and `invalidate()`).
   - In `PageFrames.render(layout)`:
     - Update `noteLabels` / `key` for `NoteSlice[][]` (including `id`, `from`, `to`, `continued`).
     - When `notes.length > 0` on page `i`:
       - If `notes[0].continued` is true, render separator `{ type: "continuationSeparator" }` if `noteBlocks({ type: "continuationSeparator" }).length > 0`, else fall back to `{ type: "separator" }`.
       - Otherwise render `{ type: "separator" }`.
       - Render each `slice` via `renderNote({ id: slice.id }, ctx, g)` + `sliceNoteDom(el, slice.from, slice.to)` (and set `el.dataset.continued = "true"` when `slice.continued`).
   - Wire `continuationSeparator` and `fit` in `packages/editor/src/editor.ts` (`paginationHost().notes`).

3. **Pagination allocation of long footnotes (`packages/editor/src/pagination.ts`):**
   - Maintain per-page finalized/active slices `pageNotes: NoteSlice[][]` (indexed by page `k`), a `carry: { id: string; from?: NoteCursor }[]` queue of notes waiting to continue on the next page, and track which footnotes are already placed/queued so each footnote id is placed once in reference order.
   - **Draining carryover when opening a new page (`drainCarry()` inside `newPage()`):**
     - Whenever `newPage()` advances to page `k` and `carry.length > 0`:
       - While `carry.length > 0`:
         - Available height on page `k`: `avail = bodyEnd(k) - pageStart(k) - contSepH(k)`.
         - Drain as many entries from `carry` onto `pageNotes[k]` as fit in `avail` (passing `atLeastOne = pageNotes[k].length === 0` so at least one line/block is always consumed on an empty continuation page!).
         - If `carry` STILL has remaining entries after filling page `k`, page `k` is a **footnote-only continuation page**: advance `k` with another raw page (`pages.push(...)`) and keep draining until `carry` is empty!
       - Note on `addSpacer()` for `kind === "row"` when `newPage()` skipped over one or more footnote-only continuation pages: if a table row spacer spans more than one paper edge, ensure it doesn't emit a single unsplit `<tr>` taller than a printed page (for `kind === "block"` and `kind === "inline"`, `tail` is already a breakable block, so Chromium splits it cleanly across pages).
   - **Placing a line / unit with footnote references on page `k`:**
     - **Keep short footnotes whole (preserving existing behaviour & tests!):**
       - When a line `L` (at `[lineTop, lineBottom]`) references new footnote(s) `extra`:
         - First compute whether `extra` fits **whole** below `L` on page `k` (after `pageNotes[k]` + separator): if YES, commit `extra` whole onto `pageNotes[k]` (identical to today!).
         - If NO, check whether `L` can move (`lineTop > pageStart(k) + EPS` and not forced to stay) AND whether `extra` WOULD fit whole with `L` on an empty page (`lineH + sepH + sum(height(extra)) <= emptyPageAvail`):
           - If YES: let `L` overflow and move to page `k + 1`, so `L` and all of `extra` stay together on page `k + 1`! (Preserves `test/browser/pagination.test.ts:2066-2110`!)
           - If NO (the footnote(s) on `L` are too long to fit whole on one page, OR `L` is already at page top and cannot move):
             - Check whether at least the first slice of `extra[0]` fits in the remaining space below `L` on page `k` (`avail = bodyEnd(k) - lineBottom - existingNotesH(k) - additionalSepH`):
               - If `avail > 0` and `notes.fit(extra[0], g, undefined, avail / scale, false).height > 0` — OR if `L` is at page top and `pageNotes[k].length === 0`:
                 - Keep `L` on page `k`! Place slices of `extra` into `avail` on `pageNotes[k]` (using `atLeastOne = pageNotes[k].length === 0` if at page top), and push any remaining parts onto `carry`!
                 - Once `carry.length > 0`, `limitWith(k)` returns `lineBottom` (or `<= lineBottom`), so the very next line/block automatically breaks to the next page and triggers `drainCarry()`!
               - Else (`L` is NOT at page top, or `pageNotes[k]` already has carryover filling the page so not even 1 line of `extra[0]` fits): let `L` move to the next page, where `L` sits at the top of the new page and splits cleanly across pages!
     - **Keep-with-next (`moveWhole`):** If `moveWhole` moves `units[j..i-1]` from page `k` to page `k + 1`, remove any note slices added by `units[j..i-1]` from `pageNotes[k]` (and `carry`, if any) before `addSpacer`, and re-commit them on the new page `k`.
     - **Split table rows (`splitRow`):** When `splitRow` commits footnote refs of a split row, commit each ref onto its assigned page `p` (slicing into `carry` if long, and draining trailing `carry` onto continuation pages if needed).
     - **End of document:** After the main `units` loop finishes, while `carry.length > 0`, create trailing continuation pages (`newPage(false)`) until `carry` is completely empty!

4. **Tests (`test/browser/pagination.test.ts` and `test/pdf.test.ts`):**
   - In `test/browser/pagination.test.ts`:
     - **Long single-paragraph footnote (> 1 page, e.g. ~1.5 pages) in the middle of a document:** starts on page 1 below `w:separator` (`.essman-note-sep:not(.essman-note-sep-cont)`), continues on page 2 below `w:continuationSeparator` (`.essman-note-sep-cont`), body text on page 1 and page 2 clears the footnote box, no line crosses margins (`violations === []`), footnote number (`1`) appears only on page 1 (not repeated on page 2), every marker word in the footnote appears once across pages 1–2 in order.
     - **Very long footnote (> 2 pages, e.g. ~2.5 pages) in the middle of a document:** creates a footnote-only continuation page (page 2 has 0 body lines and a full page of footnote continuation under `w:continuationSeparator`), and body text resumes on page 3 above the remaining tail of the footnote!
     - **Long footnote at the end of a document:** creates trailing continuation page(s) so the entire footnote renders within margins without overflowing.
     - **Multi-paragraph long footnote** (e.g. 25 short paragraphs in one footnote) + **long footnote followed by a second footnote referenced on the continuation page** (continuation slice appears first under `w:continuationSeparator`, followed by the new footnote with its label `2`).
     - **Fallback when `footnotes.xml` omits `continuationSeparator`:** still renders a separator on the continuation page without crashing.
     - **Long footnote crossing a section width change** (e.g. landscape page 1 → portrait page 2) or referenced halfway down page 1 (starts on page 1 when room exists, or moves reference to page 2 when not even 1 line fits below it).
   - In `test/pdf.test.ts`:
     - Render a document with a >1.5-page long footnote to PDF via `@essman/pdf` (and check `printableHtml()` too if helpful): assert `pages >= 3`, every word is inside `[72, pageH - 72]`, every distinct numbered word/marker of the footnote appears **exactly once** across the PDF pages (proving DOM-clean slicing with zero clipped/duplicated text!), and the first words appear on page 1 while the tail words appear on page 2+.

5. **Documentation (`docs/architecture.md` and `README.md`):**
   - Update `docs/architecture.md` ("Pagination", around line 190) to describe how long footnotes split at line/block boundaries and continue onto following pages with `w:continuationSeparator`, including footnote-only continuation pages.
   - Update `README.md` ("Known gaps", around line 179) to remove *"a long note is never continued onto the next page"* (keeping per-page numbering restart, endnotes, and read-only notes).

**Checks to run before `rickshaw done`:**
Run `pnpm exec vitest run test/browser/pagination.test.ts test/pdf.test.ts` and `pnpm verify` (confirm zero `NOT RUN` lines), commit cleanly (`feat(editor): GH-6 ...`, no AI attribution, 72-col body), and run `rickshaw done`.

## Notes

- All 7 private corpus documents with footnotes have short footnotes (<= 193 chars); baseline across all 137 private corpus documents is captured from `main` (`16ea346`).

## Outcome

<!-- Written when the work is finished: what changed, which checks ran, who reviewed it, what is left. -->
