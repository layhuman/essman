---
id: GH-7
title: L4: Endnotes
issue: https://github.com/layhuman/essman/issues/7
touches:
  - packages/docx/src/context.ts
  - packages/editor/src/pagination.ts
  - packages/editor/src/pages.ts
  - packages/editor/src/editor.ts
  - test/build-docx.ts
  - test/browser/pagination.test.ts
  - test/pdf.test.ts
  - docs/architecture.md
  - README.md
depends:
  - GH-6
schema: no
---

# GH-7: L4: Endnotes

## Scope

**Endnotes** shown at the end of the document or section. Tier 1 (pagination).

Roadmap item `L4`. Batched into the Phase 2.5 PR on branch `GH-6-l3-long-footnotes` (see Part 2 of `docs/items/GH-6.md`).

## Acceptance checks

- [x] Default (`docEnd`) endnotes render directly after the last body block of the document under `w:separator` from `endnotes.xml`, numbered with `endnotePr` (`lowerRoman` by default), clearing any footnotes on that page.
- [x] Long endnotes exceeding the remaining room on a page continue onto subsequent pages under `w:continuationSeparator` (falling back to `w:separator`), using DOM-clean slicing so PDF export contains every word once within margins.
- [x] Section-end (`w:pos="sectEnd"`) endnotes render at the end of each section (both before `nextPage` and `continuous` section breaks, pushing continuous-section content below the endnotes without overlap), and `<w:noEndnote/>` defers a section's endnotes to the next non-suppressed section or end of document.
- [x] Private corpus (`fixtures/private/`) before/after layout comparison confirms all 3 endnote documents render cleanly with 0 new violations or page errors.
- [x] `docs/architecture.md` and `README.md` are updated; `pnpm verify --all` passes with no `NOT RUN` lines.

## Plan

Built as Part 2 of the combined Phase 2.5 branch (`GH-6-l3-long-footnotes`); see `docs/items/GH-6.md` (`### Part 2: Endnotes (GH-7)`).

## Outcome

Implemented endnote layout and rendering as Part 2 of the combined Phase 2.5 batch PR (`GH-6`, `GH-7`, `GH-10`) on branch `GH-6-l3-long-footnotes`.

- **What changed:** Added additive `NotePr.pos?: string` in `packages/docx/src/context.ts`; generalized note measurement and DOM-clean slicing in `packages/editor/src/pages.ts` and `packages/editor/src/editor.ts` for `"footnote" | "endnote"`; added `EndnoteBlock` / `LayoutResult.endnotes` and `flushEndnotes()` in `packages/editor/src/pagination.ts` supporting `docEnd`, `sectEnd`, `w:noEndnote`, continuous-section spacing, multi-page continuation with `w:continuationSeparator` fallback, and coexistence with footnotes; added 9 Chromium pagination tests, `test/build-docx.ts` endnote builders, and a `@essman/pdf` endnote test; updated `docs/architecture.md` and `README.md`.
- **Checks:** `pnpm verify --all` passed (13/13, 0 `NOT RUN`). Before/after comparison across all 137 private corpus documents confirmed all 3 endnote documents render with 0 violations and 0 errors. Visual browser check (`rickshaw-ui-check`) passed with 0 errors and 0 failed requests.
- **Reviews:** Fresh independent reviews (`Phase 2.5 Batch Reviewer`, `Phase 2.5 Final Reviewer`, and `Phase 2.5 MoveWhole Fix Reviewer`) with all findings resolved.
- **Left:** None.
