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

## Notes

Found while planning, from reading the code and not yet reproduced. Neither is part of this item:

- A picture inserted in a header or footer is stored as a relationship of the document's main part (`addMedia`), but read from the header's own part. It would not show, and the saved header would point to a missing or a wrong relationship.
- A footnote's height is measured at the last section's width (`measureNote` in `pages.ts`), but drawn at its page's width. In a document whose sections differ, too much or too little room is kept for it.

## Outcome

<!-- Written when the work is finished: what changed, which checks ran, who reviewed it, what is left. -->
