---
id: GH-5
title: L2: Section geometry for pictures and new objects
issue: https://github.com/layhuman/essman/issues/5
touches: packages/editor/src/layout.ts, packages/editor/src/sections.ts, packages/editor/src/nodeviews.ts, packages/editor/src/editor.ts, packages/editor/src/pages.ts, packages/editor/src/story.ts, test/browser/pagination.test.ts, test/editor.test.ts, docs/architecture.md
depends:
schema: no
---

# GH-5: L2: Section geometry for pictures and new objects

## Scope

**Section geometry for pictures and new objects.** Floating pictures placed relative to the page, and new tables and pictures, use the last section's size and margins.

Roadmap item `L2`. In a document whose sections differ, three things are to use the section or page they stand on:

1. **Floating pictures in the body, horizontally:** the text column, margins and page width of their own section.
2. **Floating pictures in headers and footers:** the geometry of the page they are drawn on.
3. **New tables and pictures:** the width of the section at the cursor or, in a header or footer, of the page being edited.

**It is wider than the title says.** A body picture without wrapping whose vertical position is relative to the page or its margins is never moved there, in any document, even one with a single section: it stays at its paragraph's top. Only headers and footers call `placePageAnchors`.

4. **Body pictures without wrapping, vertically:** placed on their page, by that page's height and margins.

Not in scope: wrapped pictures placed vertically on the page (they stay at their paragraph, the approximation in `anchor.ts`); pictures positioned from a table cell; the width of a table or picture inserted into a table cell.

## Acceptance checks

Checks 1 to 6 are layout tests in Chromium; "two sections" means a landscape section with 36pt margins before a portrait one with 72pt margins. Positions may differ by 1pt.

1. Two sections, pictures without wrapping: 20pt from the page's left edge, aligned right to the page, and aligned right to the margin and to the column. Each is where its own page puts it, in both sections.
2. Two sections, a square-wrapped picture aligned right: it ends at its own section's right margin.
3. Adding or removing a section break moves the pictures before it at once, as if the document were reopened.
4. A picture without wrapping, vertically 20pt from the page's top, and aligned to the bottom of the page and of the margin: placed so on its own page, in one section and in two; also when a page break stands before it in its paragraph, and when its paragraph continues from the page before.
5. A header picture aligned right to the page is at the right edge of every page, in both sections.
6. The PDF of check 4 shows the pictures where the screen does.
7. A table inserted in the first section is as wide as that section's column, and one in the last section as wide as its own. A picture wider than the column is fitted in the same way. Inserted in a header, both use the edited page.
8. Checks 1 to 7 fail without the change, each in at least one test. Existing tests stay as they are.
9. The local documents keep their page counts, or each difference is explained (lead).
10. `pnpm verify --all` passes with no `NOT RUN` line.

## Plan

Planned mode, one part. The change moves floats, so line breaks in earlier sections can change, but not the pagination algorithm. Reviewed by the lead, then by a fresh subagent before the pull request.

### What the probe showed

Measured in Chromium on 2026-12-23, 50pt pictures, distances from the paper's edges.

| Picture | Section | Should be | Is |
| :--- | :--- | :--- | :--- |
| 20pt from the page's left edge | first (landscape) | left 20 | left -16 |
| right of the page | first | right 0 | right 265.9 |
| right of the margin or column, no wrapping | first | right 36 | right 337.9 |
| the same three | last (portrait) | 20, 0, 72 | 20, 0, 72 |
| 20pt from the page's top | last | top 20 | top 72.1 |
| bottom of the page | last | bottom 0 | bottom 648.2 |

A table inserted in the landscape section got the portrait section's width (468pt, not 769.9pt).

Of the 137 local documents, 18 have sections that differ and 8 have floating pictures; none has both. None has a picture that fault 4 affects.

### Part 1: Use the geometry of the picture's own section and page

**Goal:** the four points under Scope. **Why:** `EssmanEditor.geometry` is the last section's, and `anchorFrame()`, `contentWidthPt()` and `PageFrames`' picture drawing all read it.

**Files you may change:** those under `touches`. Leave everything else alone, `packages/model` and `pagination.ts` included.

**What to build:**
1. *Body, horizontally.* `computeDecorations` (`layout.ts`) gives each floating picture in the body a node decoration whose `spec` holds its section's frame. Take the section from `bodyBlocks`, and include pictures inside tables. `opaqueInlineView` reads it from the decorations it is created with, and gets an `update` that applies a changed frame. Let `MediaSource.anchorFrame` take the decorations: the body reads them, `StoryEditor` ignores them and keeps using its page.
2. *One conversion.* `PageGeometry` to `AnchorFrame` is written out three times (`editor.ts`, `pages.ts`, `story.ts`). Make it one helper.
3. *Headers and footers.* Pass the page's geometry through `renderPart` and the functions below it, so `applyAnchor` gets it. `partHeight` already has it as `g`.
4. *Body, vertically.* In `onLayout` (`editor.ts`), call `placePageAnchors` for the body with each picture's own page. The page is the one its paragraph starts on, plus the page spacers before the picture in that paragraph. `placePageAnchors` takes one page for all pictures today; let the callback give both the page and the paper's top.
5. *New objects.* `contentWidthPt()` keeps its signature and returns the width at the active view's selection start: the section there, or the edited page for a header or footer.
6. `docs/architecture.md`: the rule, under "Pictures" and "Sections of different sizes".
7. Tests for checks 1 to 7.

**Follow:** the inset decorations at the end of `computeDecorations`; `placePageAnchors` in `pages.ts`; the tests "places pictures behind text without affecting the flow" and "prints header pictures, including ones behind text".

**Traps:**
- `layoutPlugin` also runs in header and footer editors, where its section is always the last one. Its frames must not be used there.
- ProseMirror compares a decoration's `spec` shallowly: use flat numbers or a string, not a nested object, or every edit redraws.
- `update` must return false for a node with other markup, and must remove styles that the new frame no longer sets (a float can change sides). It also resets `top`, so the layout pass must place the picture again.
- Section insets are margins on the block, and a picture's containing block is its paragraph: do not add the inset twice.
- A break on an exactly full page may leave no spacer. Check that case before you rely on counting them.
- `onLayout` runs on every pass. It must not dispatch or change the text's flow.
- Web layout has no pages: checks 1 and 2 hold there for the column, and nothing is placed vertically.
- Run the new tests once without the change to `src`, and report which fail.
- Use synthetic documents only (`test/build-docx.ts`). Never open, name or quote anything in `fixtures/private/`.

**Checks:** `pnpm verify --base main` passes with no `NOT RUN` line.

### Part 2: Place pictures exactly, and leave table cells alone

**Goal:** correct two faults that the independent review found in part 1, which is merged. **Why:** check 4 fails for a short paragraph low on the page, and pictures in table cells are not in scope.

**Files you may change:** those under `touches`, except `layout.ts` and `sections.ts`. Leave everything else alone. Read part 1's brief and its traps first; they still hold.

1. **Blocker.** Pictures positioned vertically on the page land several points off when their paragraph is short and low on the page.
   `placePageAnchors` in `packages/editor/src/nodeviews.ts` derives the zoom from the paragraph: `para.getBoundingClientRect().height / para.offsetHeight`. `offsetHeight` is a whole number and the rect is fractional, so a 17.36px line gives 1.021 instead of 1, and that error is multiplied by the paragraph's distance from the paper's top.
   Measured at zoom 1, one section, picture meant to be 20pt from the page's top, its one-line paragraph after 22 others: 17.7 at 9pt, 10.2 at 10pt, 27.4 at 10.5pt, 24.2 at 11pt, 16.9 at 12pt, 23.1 at 14pt. A footer picture aligned to the page's bottom is 21.1pt off; that fault is on `main` too, from the same line.
   - Put the scale in `PictureSheet`, supplied by each caller, and remove the paragraph-based one. `placeBodyPictures` (`editor.ts`) already computes a precise one from the tall page element. Headers and footers (`pages.ts`) and `StoryEditor` (`story.ts`) need the same: measure something tall such as the page's frame or the page element, never a line. Check that the measured element's own rounding cannot matter.
   - It must stay right when the editor is inside an element with a CSS transform `scale(...)`.
   - Tests, within 1pt: one-line paragraphs of at least the sizes 9, 10, 10.5, 11, 12 and 14pt low on the page, with a picture 20pt from the page's top and one aligned to the page's bottom; a footer picture aligned to the page's bottom, both drawn and while the footer is being edited; and one body case under `scale(.6)`.

2. **Should fix.** Pictures anchored in table cells are now moved vertically, which the item excludes.
   Their horizontal position still counts from the cell, and in a row split over pages the table's mask hides the moved picture completely. In `placeBodyPictures`, leave any picture inside a table cell alone, so that it stays at its paragraph's top as on `main`; this must also cover the copies in repeated header rows. Add a test for a picture in a cell of an ordinary row and of a row split over pages: it is at its paragraph and not at the page's position. Say in `docs/architecture.md`, in the sentence about vertical placement, that pictures in table cells stay at their paragraph.

Run each new test once without its fix and say which fail. Change nothing else.
Checks: `pnpm verify --base main` passes with no `NOT RUN` line.

### Part 3: A paragraph's top border does not move its pictures

**Goal:** a picture placed vertically on the page is right when its paragraph has a top border. **Why:** `placePageAnchors` measures from the outside of the paragraph's border, but CSS `top` counts from the inside. With a 6pt top border, a picture meant to be 20pt from the page's top is at 26pt, in the body and in headers. The dashed line of `p.essman-pbb` (page break before) adds 0.75pt in the same way. Found by the independent review.

**Files you may change:** `packages/editor/src/nodeviews.ts` and `test/browser/pagination.test.ts`. Leave everything else alone.

**What to build:** subtract the paragraph's computed `border-top-width` in `placePageAnchors`.

**Traps:**
- The computed width is in unscaled CSS px: subtract it after dividing by the scale. Do not use `clientTop`, which is a whole number.
- Horizontal positions have the same fault with a left border, on `main` too. It is not part of this item: leave it.

**Tests,** within 0.3pt, because the page-break line is only 0.75pt: a picture 20pt from the page's top, in a paragraph with a 6pt top border and in one with `w:pageBreakBefore`, in the body and in a header; and the 6pt body case under `scale(.6)`. Run them once without the fix and say which fail.

**Checks:** `pnpm verify --base main` passes with no `NOT RUN` line.

## Notes

Found on the way, reproduced in Chromium, and not part of this item. Each needs its own item:

- **A picture inserted in a header or footer does not show.** `addMedia` stores its relationship for the document's main part, but the header reads its own part, which gets none. The saved header then points to a relationship it does not have.
- **A footnote's height is measured at a width that is not its page's** (`measureNote` in `pages.ts`), when sections differ. A long note in a landscape section reserved 539px and was drawn 502px high.
- **A paragraph's left border moves its floating pictures sideways** by the border's width: with 6pt, a picture 20pt from the page's left edge is at 26pt. Headers on `main` have the same fault.

## Outcome

- **What changed:** floating pictures use the column, margins and page of their own section; in headers and footers, those of the page they are drawn on. Body pictures without wrapping that are positioned vertically on the page or its margins are now placed there. New tables and pictures fit the section at the cursor, or the page whose header or footer is being edited. `contentWidthPt()` keeps its signature and returns that width. `docs/architecture.md` states the rules.
- **Also corrected:**
  - A page break followed by a picture without wrapping could leave blank pages, because pagination measured the picture instead of the text.
  - Footer pictures aligned to the page's bottom were up to 21pt off.
  - In a scaled editor, pictures in the edited footer of a later page were far off.
- **Tests:** 26 new layout tests, a PDF check included. The workers saw each fault's tests fail without its fix. The test that drags an inline picture guards behaviour that was already right.
- **Local documents, 137, before and after:** 136 have identical page breaks. One goes from 10 pages to 7; Word recorded 6 in the file. It has the page break and picture pattern above. The page still left over was not looked into.
- **Checks:** `pnpm verify --all` on the merged item branch: 13 passed, 0 failed, no `NOT RUN` line.
- **Screens:** the playground's sample at 1280 px, and a synthetic document with two sections at 360, 768 and 1280 px, before parts 2 and 3; console clean, screenshots read. At 360 px the top bar is still wider than the screen (see `GH-35`). Parts 2 and 3 were confirmed by measured positions only.
- **Review:** the lead reviewed all three parts, and returned part 1 once: a selected picture without wrapping could not be dragged. A subagent with fresh context that wrote none of the code then found a blocker (pictures up to 10pt off, low on a page) and a should-fix (pictures in table cells were moved), corrected in part 2. Its second pass confirmed both and found the top border fault, corrected in part 3. The lead alone reviewed part 3. Part 1 was built by a Claude Sonnet worker, parts 2 and 3 by a Claude Opus one.
- **Not confirmed:** Word was not run, and only Chromium was used.
- **What is left:**
  - The three items under Notes.
  - When a single line is taller than the page's body, a picture after it in the same paragraph can be placed on the wrong page.
  - Pictures in table cells of headers and footers are still moved vertically, as on `main`; those of the body are not.
  - Each edit walks the body's blocks once more to find floating pictures. No slowdown was seen with 87 pages and 400 pictures.
