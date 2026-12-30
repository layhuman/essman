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

- [x] A footnote too long to fit whole with its reference line on one page starts at the bottom of its reference's page (below the normal `w:separator`) and continues at the bottom of the following page (below `w:continuationSeparator`, falling back to `w:separator` if absent), never crossing page margins or overlapping body text.
- [x] A footnote longer than a full page continues across as many pages as needed, inserting footnote-only continuation pages when the continuation fills an entire page — both in the middle of the document (pushing later body text past the footnote-only page) and at the end of the document (creating trailing continuation pages).
- [x] Both single-paragraph long footnotes (splitting cleanly between lines via DOM `Range`, dropping `padding-bottom` on the cut half and `padding-top`/`text-indent` on the continued half) and multi-paragraph long footnotes split cleanly with no clipped text, no lost words, and no duplicated words.
- [x] Short footnotes that fit whole on a fresh page keep their existing behaviour: when they do not fit on the remainder of the current page, the reference line moves to the next page with its whole footnote so reference and note stay on the same page.
- [x] Multiple footnotes on the same page or same line (including a second footnote after a continued footnote on a continuation page, or two footnotes on one line that together exceed a page) lay out in reference order without overlapping body text or margins.
- [x] Printing / PDF export (`@essman/pdf` and `printableHtml()`) renders every word of a long footnote exactly once on its own page within the page margins, with the normal separator on the first page and the continuation separator on continuation pages.
- [x] Private corpus (`fixtures/private/`) before/after layout comparison across all 137 documents confirms 0 regressions and 0 new violations or page errors.
- [x] `docs/architecture.md` and `README.md` ("Known gaps") are updated to reflect that long footnotes continue onto the next page.
- [x] `pnpm verify --all` passes with no `NOT RUN` lines.

## Plan

Batched Phase 2.5 PR combining `GH-6` (Part 1, done), `GH-10` (fixed directly on branch), and `GH-7` (Part 2 below), followed by fresh independent review (`rickshaw-review`), visual browser check (`rickshaw-ui-check`), full 137-doc private corpus comparison (`fidelity-check`), and `pnpm verify --all`.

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

### Part 2: Endnotes (`GH-7` / `L4`)

**Goal and why:**
Endnotes are currently numbered in `notes.ts` and parsed in `loadContext` (`endnotesPart`, `endnotePr`), but never laid out or drawn. Lay out endnotes at the end of the document (`w:pos="docEnd"`, default) or at the end of each section (`w:pos="sectEnd"`, honouring `w:noEndnote`), reusing the `NoteSlice` / `fitNote` / `sliceNoteDom` machinery built in Part 1 so long endnotes also continue cleanly across pages in both screen and print/PDF.

**Files you may change:**
- `packages/docx/src/context.ts`
- `packages/editor/src/pagination.ts`
- `packages/editor/src/pages.ts`
- `packages/editor/src/editor.ts`
- `test/build-docx.ts`
- `test/browser/pagination.test.ts`
- `test/pdf.test.ts`
- `docs/architecture.md`
- `README.md`

**Files you must leave alone:**
- Everything else (do not change public exports in `packages/editor/src/index.ts`, document schema, or `test/canonical.ts`).

**Design details and traps to watch for:**
1. **`packages/docx/src/context.ts`:**
   - Extend `NotePr` with optional `pos?: string` (`"docEnd"` | `"sectEnd"`, parsed from `w:pos/@w:val` inside `w:footnotePr`/`w:endnotePr` in `settings.xml` and section `w:sectPr`). Default `endnotePr.pos` to `"docEnd"`.
   - Note: `DocumentContext` is exported from `@essman/docx`; adding an optional property `pos?: string` on `NotePr` is purely additive and backwards-compatible.
   - Also check per-section `w:endnotePr` and `w:noEndnote`: in `pagination.ts`, `sections[section]` holds each section's `w:sectPr`, so `pagination.ts` can read section-level `w:noEndnote` (present and `w:val` not `"0"` / `"false"`) and section-level `w:endnotePr/w:pos` (falling back to `ctx.endnotePr.pos ?? "docEnd"`).

2. **Reuse note measurement & DOM-clean slicing (`packages/editor/src/pages.ts` and `packages/editor/src/editor.ts`):**
   - Parameterize `PageFrames`'s note helpers (`noteBlocks`, `renderNote`, `measureNote`, `fitNote`, `separatorHeight`, `continuationSeparatorHeight`, `noteHeight`) by `kind: "footnote" | "endnote"` (picking `ctx.footnotesPart` vs `ctx.endnotesPart`, `this.host.footnoteLabel` vs `this.host.endnoteLabel`, and separate cache keys `f:...` vs `e:...`).
   - Add `endnoteLabel(id: string): string` to `FramesHost` (`packages/editor/src/pages.ts`) and wire it in `packages/editor/src/editor.ts` (`endnoteLabel: (id) => this.noteLabels().endnotes.get(id) ?? ""`).
   - Wire `endnotes` (`NoteMetrics`) in `packages/editor/src/editor.ts`'s `paginationHost()` alongside `notes`, only when `this.ctx.endnotesPart` exists (or always backed by `this.frames` returning 0 when no `endnotesPart`!).

3. **Endnote layout in `packages/editor/src/pagination.ts`:**
   - Add `export interface EndnoteBlock { top: number; notes: NoteSlice[] }` (`top` in unscaled CSS px from the page's paper top) and `endnotes: EndnoteBlock[][]` on `LayoutResult` (one array of blocks per page; most pages have `[]`).
   - Add `endnotes?: NoteMetrics` to `PaginationHost` and optional `endnotes?: NoteMetrics` parameter to `paginate()`.
   - Collect endnote references (`ref?.kind === "endnote"`) per unit alongside footnotes (preserving document order, deduplicating ids already queued/placed).
   - Maintain `pendingEndnotes: string[]` (endnote ids referenced since the last endnote dump).
   - Helper `flushEndnotes(startY: number, nextUnit?: Unit)`:
     - If `!endnotes || !pendingEndnotes.length`, return.
     - If `carry.length > 0` (unresolved footnotes on page `k`), advance to a clean page via `newPage(false)` (draining carried footnotes) and set `startY = pageStart(k)`.
     - Remember `const startPage = k; const initialY = startY;`.
     - Loop while `queue` (cloned from `pendingEndnotes` as `{ id, from?: NoteCursor }[]`) is non-empty:
       - `const g = pages[k].geometry;`
       - `const continued = !!queue[0].from;`
       - `const sepH = (continued ? endnotes.continuationSeparator(g) : endnotes.separator(g)) * scale;`
       - Available room on page `k`: `const avail = limitWith(k) - startY;` (above any footnotes on page `k`!).
       - Note: `atPageTop = startY <= pageStart(k) + EPS && !hasNotes(k)`.
       - Fit as many items from `queue` into `avail - sepH` as fit (`atLeastOne = atPageTop && blockNotes.length === 0`).
       - If nothing fit on page `k` (`blockNotes.length === 0`): call `newPage(false)` and set `startY = pageStart(k)` and continue!
       - Record `pageEndnotes[k].push({ top: (startY - paperTop(k)) / scale, notes: blockNotes })` and compute `endY = startY + sepH + sum(n.h * scale)`.
       - If `queue.length > 0`: call `newPage(false)` and set `startY = pageStart(k)`.
       - Else: update `startY = endY` and finish!
     - **Spacing for following content (`sectEnd` before a *continuous* section!):**
       If `nextUnit` exists and will NOT be forced onto a new page (`forceNext === null` — i.e., a continuous section break on the same page!), push `nextUnit` down past the endnote block by adding a `kind: "block"` spacer at `nextUnit.pos` of height `(startY - nextTop) / scale` (where `nextTop = measure(nextUnit).top`) and updating `offset += Math.max(0, startY - nextTop)`! (Handle `nextUnit` being a table's first row by placing the spacer at `nextUnit.table.pos` just like forced breaks!)
   - Call `flushEndnotes(...)`:
     - At the end of a section (`if (u.sectPr)`), when the section's effective endnote pos is `"sectEnd"` and `sectPr` does NOT have `<w:noEndnote/>` (unless `w:val="0"`/`"false"`): flush right after `u` (passing `startY = measure(u).bottom`, and after determining `forceNext`, pass `forceNext === null ? units[i + 1] : undefined`!).
     - After the main `units` loop finishes: first drain any remaining footnote `carry`? Careful: Word places endnotes after the last body line on the last body page (above that page's footnotes, or on the following page if they don't fit between the body's last line and the footnotes — or after drained footnote pages if `carry.length > 0`!). Then if `carry.length > 0`, drain any remaining footnote `carry` too.

4. **Rendering endnotes in `PageFrames.render()` (`packages/editor/src/pages.ts`):**
   - Include `layout.endnotes` and endnote labels in `PageFrames.render()`'s `key`.
   - For each `block` in `layout.endnotes[i] ?? []`:
     - Create `<div class="essman-hf essman-notes essman-endnotes">` with `left: ${g.marginLeftPt}pt`, `right: ${g.marginRightPt}pt`, `top: ${block.top}px`.
     - Render separator (`continuationSeparator` if `block.notes[0]?.continued` and present in `endnotes.xml`, else `separator`) and each sliced endnote (`sliceNoteDom`, `data-endnote=slice.id`, `data-continued="true"` when continued).
     - Remember `fitTabs(this.el, this.host.tabSheet())` already runs at the end of `PageFrames.render()`, sizing tabs inside endnotes too!

5. **Tests (`test/build-docx.ts`, `test/browser/pagination.test.ts`, `test/pdf.test.ts`):**
   - Add `endnotes?: Record<string, string>`, `settingsExtra?: string`, `endnoteXml(text)`, and `endnoteRefRun(id)` to `test/build-docx.ts` (and expose `endnoteXml`/`endnoteRefRun` on `window.essman` in `test/browser/entry.ts` if needed, or import in tests!).
   - In `test/browser/pagination.test.ts`:
     - Default (`docEnd`) endnotes in a multi-page document: numbered (`i`, `ii`, ...), rendered after the body's last line on the last page under `endnotes.xml`'s `w:separator`, above any footnotes on that page, 0 violations.
     - Long endnotes (> 1 page) continuing onto trailing pages under `w:continuationSeparator`, every marker word present once in order, 0 violations.
     - `sectEnd` endnotes with a `nextPage` section break: Section 1's endnotes appear at the end of Section 1, Section 2's endnotes appear at the end of Section 2.
     - `sectEnd` endnotes with a `continuous` section break: Section 1's endnotes sit between Section 1's last line and Section 2's first line with no overlap (`section2Top >= endnotesBottom`).
     - `<w:noEndnote/>` on Section 1 with `sectEnd`: suppresses Section 1's endnotes so they appear at the end of Section 2.
     - Endnotes coexisting with footnotes on the last page (both when endnotes fit between body and footnotes, and when footnotes leave too little room so endnotes start on a new page).
     - Fallback when `endnotes.xml` omits `continuationSeparator`.
   - In `test/pdf.test.ts`:
     - Render a multi-page document with endnotes (including a long endnote spanning onto an extra page) via `@essman/pdf`: verify all words are inside `[72, pageH - 72]`, every endnote marker word appears exactly once in order after the body text.

6. **Documentation (`docs/architecture.md` and `README.md`):**
   - Update `docs/architecture.md` ("Pagination") to document endnote placement (`docEnd`, `sectEnd`, `w:noEndnote`, and multi-page continuation).
   - Update `README.md` ("Known gaps" line ~179) to remove *"and endnotes are numbered but not yet shown at the end of the document"*.

**Checks to run before `rickshaw done`:**
Run `pnpm exec vitest run test/browser/pagination.test.ts test/pdf.test.ts` and `pnpm verify` (confirm zero `NOT RUN` lines), commit cleanly (`feat(editor): GH-7 ...`, no AI attribution, 72-col body), and run `rickshaw done`.

## Notes

- All 7 private corpus documents with footnotes have short footnotes (<= 193 chars); baseline across all 137 private corpus documents is captured from `main` (`16ea346`).

## Outcome

Implemented multi-page continuation for long footnotes as part of the combined Phase 2.5 batch PR (`GH-6`, `GH-7`, `GH-10`) on branch `GH-6-l3-long-footnotes`.

- **What changed:** Added internal `NoteCursor` / `NoteSlice` / `NoteMetrics.fit` and `continuationSeparator` across `packages/editor/src/pagination.ts`, `packages/editor/src/pages.ts`, and `packages/editor/src/editor.ts`; implemented DOM-clean slicing (`sliceNoteDom`) so PDF export never duplicates clipped text; added footnote-only continuation pages, `keepNext` / `keepLines` / split-row / multi-page inline-picture spacer coordination; updated `docs/architecture.md` and `README.md`; added 23 Chromium pagination tests and a `@essman/pdf` test.
- **Checks:** `pnpm verify --all` passed (13/13, 0 `NOT RUN`). Before/after comparison across all 137 documents in `fixtures/private/` showed 0 regressions, 0 errors, 463 pages unchanged, and total violations reduced from 23 to 13 (from `GH-10`). Visual browser check (`rickshaw-ui-check`) on the playground at 360/768/1280 px and on a multi-page long-footnote document at 1280 px confirmed clean rendering below the continuation separator with 0 console/page errors, 0 failed requests, and 0 overflow at 768/1280 px (pre-existing 341 px top-bar overflow at 360 px).
- **Reviews:** Four fresh independent subagent reviews (`GH-6 Independent Reviewer`, `GH-6 Round-2 Reviewer`, `Phase 2.5 Batch Reviewer`, `Phase 2.5 Final Reviewer`, plus `Phase 2.5 MoveWhole Fix Reviewer` on the final `moveWhole` fix); all blockers and should-fix findings resolved.
- **Left:** None.
