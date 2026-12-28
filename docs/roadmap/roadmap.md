# Roadmap (history)

> **No longer used since 2026-12-23.** Status and priority are on the GitHub board, and each item's record is in [docs/items/](../items/) ([PD-17](../decisions.md)). This file shows the state on that day. Do not take work from it or update it. Some links in this file no longer work, because the files they name were removed on 2026-12-28.

Last updated: 2026-12-23. Owner: `@tnuocca-wen`.

Track progress by changing the **Status** column. Each item is one reviewable change (one commit or a small series). Statuses: `Todo`, `Decide` (waiting on an answer in [Open questions](#open-questions)), `Doing`, `Done (not deployed)`, `Staged`, `Live`, `Dropped`. What the last three mean here is in [platform-principles.md](../../.agents/rules/platform-principles.md).

## Team & External Tracker

- **Human team:** `@tnuocca-wen` (default owner of every row). Add a member only when the owner says so, even if GitHub lists others as assignable ([PD-8](../decisions.md)).
- **Tracker:** `github-projects`; repository `layhuman/essman`, project number `2`, owner `layhuman` (https://github.com/orgs/layhuman/projects/2). Issue numbers stand at the end of a row as `[#n]`. This file wins conflicts.
- **Cached IDs:** project `PVT_kwDOD3P1Ps4BwZnR`; `Status` field `PVTSSF_lADOD3P1Ps4BwZnRzhuWFnE`.
- **Status options** (the board uses the roadmap's own names): `Decide` `780038fc`, `Todo` `f75ad846`, `Doing` `47fc9ee4`, `Done (not deployed)` `e54437a2`, `Staged` `188ec18e`, `Live` `98236657`, `Dropped` `91036470`.

## Order of work

Batch 1 approved 2026-12-19. Implementer sessions build; the coordinator plans, reviews and lands.

1. Side by side: **S1** unsafe link targets, **R1** package builds, **U1** context menu ([plan](../plans/links-builds-context-menu.md)).
2. Batch 1 is done. `R4` is done and CI now gets as far as the tests; `R5` and `R6` are in; push and read CI; then the bugs `B1`–`B3` and `L10`; `B3` reuses the context menu's link field.
3. `B1`–`B3` and `L10` are done. Next the bugs found while building `L10`: `B4` first (it can misplace page breaks in any document that mixes break types), then `B5` and `B6`; `B7` is rare and can wait.
4. **L** remaining layout gaps, starting with `L2`, then **T** legal drafting (phase 3), **I** PDF import (phase 4), **C** integrations (phase 5).

Done before this roadmap existed: phase 1 (model, round trip, editor, collaboration), phase 2 (pagination, headers and footers, tab stops, floating pictures, PDF export), and phase 2.5 (footnotes; table header rows and row splitting; editing headers and footers; page size per section; content controls in the body). See `git log`.

---

## S. Safety

| ID | Item | Status |
| :--- | :--- | :--- |
| S1 | **Check link targets.** The `link` mark writes a file's hyperlink target straight into `href` (`packages/model/src/schema.ts`), and `setLink` and pasted links accept any target. Allow known safe schemes and in-document anchors, render others without an active `href`, and keep the original target for export. Plan: [batch 1](../plans/links-builds-context-menu.md). [#1] | Done (not deployed) |

## L. Layout and document features (phase 2.5 and its leftovers)

| ID | Item | Status |
| :--- | :--- | :--- |
| L1a | **Editing rules for content controls:** locked and data-bound controls are read-only, placeholders clear on the first edit, Enter and Backspace respect the edges, copies get their own id. Tier 1. Plan: [content controls](../plans/body-content-controls.md). [#2] | Done (not deployed) |
| L1b | **Content controls in the body and in table cells** become editable and are laid out and paginated like other text. Tier 1; after `L1a`. Plan: [content controls](../plans/body-content-controls.md). [#21] | Done (not deployed) |
| L2 | **Section geometry for pictures and new objects.** Floating pictures placed relative to the page, and new tables and pictures, use the last section's size and margins. [#5] | Todo |
| L3 | **Long footnotes** continue on the next page. [#6] | Todo |
| L4 | **Endnotes** shown at the end of the document or section. [#7] | Todo |
| L5 | **Different first page, and odd and even pages:** commands to switch them on and off. [#8] | Staged |
| L6 | **Header rows above the continuation of a split row**, so tables with header rows can split a row that would fit on a page. [#9] | Todo |
| L7 | **Text columns.** Deferred by PD-5. [#11] | Decide |
| L8 | **Wrapping around a picture's outline.** Deferred by PD-5. [#12] | Decide |
| L9 | **Corpus leftovers:** three public test documents still have one or two lines outside the page body (`tdf143384`, `FDO77715`, `tdf81345`). [#10] | Todo |
| L10 | **One public test document, `tdf170602_exportContext`, lays out to 18 pages where Word saved 17** (15 before `L1b`). Almost its whole body sits in a content control that starts with a cover page. Find where the extra page comes from (a section break, a page break after the cover page, spacing) and fix it with a synthetic test. [#25] | Staged |

## B. Bugs found in review

| ID | Item | Status |
| :--- | :--- | :--- |
| B1 | **Copy and paste inside a header or footer loses the file's formatting data.** The header and footer editor (`packages/editor/src/story.ts`) has no clipboard serializer, unlike the body editor (`clipboardSerializer` in `editor.ts`), so a copied run or paragraph comes back as plain HTML: its OOXML properties are gone, and a link with a target that is not live (`S1`) is dropped. Give the story view the same serializer, and test copy and paste inside a header, from the body into a header and back. [#22] | Done (not deployed) |
| B2 | **A link can be dropped when ProseMirror re-reads the link's element from the page.** An attribute change on the `a` element itself makes the view parse it again from the DOM, where the mark's `w:` attributes are not available, and the link mark is lost. Found while reviewing `S1`; it also affects live links, and was seen in jsdom. Find which real actions can trigger it (spell-check, composition, drag), and make the link survive a re-read. [#23] | Done (not deployed) |
| B3 | **The toolbar's link button silently does nothing for an address that is not allowed**, such as `example.com` (`S1` refuses it). Show why, and complete a bare host such as `www.example.com` to `https://` ([PD-13](../decisions.md)). Reuse the inline field and wording of the context menu (`U1`) instead of `window.prompt`. After `U1`. [#24] | Staged |
| B4 | **A section break's type is read from the wrong section.** `paginate` (`packages/editor/src/pagination.ts`) takes `w:type` from the section that ends, but in OOXML it says how its own section starts, so the break before a section must use that section's own type. With sections typed `nextPage`, `continuous`, `nextPage`, essman puts the second on a new page and the third on the same page; it should be the other way round. Take the type from the section that follows (the body's final `w:sectPr` for the last one), keep the rule that a different page size starts a new page, and compare page counts on the corpus. Tier 1 (pagination). [#34] | Todo |
| B5 | **A paragraph loses its own spacing on screen after a neighbour's style changes.** With "don't add space between paragraphs of the same style", `contextualSpacing` (`packages/editor/src/layout.ts`) sets `padding-top:0` or `padding-bottom:0` inline. When that decoration goes away, ProseMirror removes the property by name, and the paragraph's direct spacing with it: in a probe the paragraph stayed 50px high instead of 82px until the document was reopened. The export is not affected. Use classes with `!important` rules, as `essman-fit-flat` does (`GH-25`), and check the other inline decorations in `layout.ts` for the same fault. [#35] | Todo |
| B6 | **A blank page remains when something invisible follows the page break.** `L10` keeps an empty section-break paragraph on the page of the page break before it, but only when the break is the last thing in its paragraph. With a bookmark's end or another marker that draws nothing after the break, the blank page is still there. Treat such markers as the end of the paragraph (`UNSHOWN` in `packages/editor/src/sections.ts`). Tier 1 (pagination). [#33] | Todo |
| B7 | **An edited document can break a line differently from the same document reopened.** It happens when a line lands within about 0.1pt of the page's end (3 to 6 of 150 cases in a sweep of that boundary), also without section breaks. The 0.5px tolerance in `packages/editor/src/pagination.ts` is the likely cause, not a proven one. Find the cause, and make the layout depend only on the document. Tier 1 (pagination). [#36] | Todo |

## U. Optional UI

| ID | Item | Status |
| :--- | :--- | :--- |
| U1 | **Context menu** in `@essman/react`: cut, copy, paste, link, table and header/footer actions through the public API; Ctrl+right-click keeps the browser's own menu; paste explains itself when the browser refuses clipboard access. Plan: [batch 1](../plans/links-builds-context-menu.md). [#3] | Done (not deployed) |

## T. Legal drafting (phase 3)

Needs `roadmap-plan` before any code; the rows are the known scope, not yet commit-sized.

| ID | Item | Status |
| :--- | :--- | :--- |
| T1 | **Record tracked changes** while editing. [#13] | Todo |
| T2 | **Accept and reject** tracked changes. [#14] | Todo |
| T3 | **Comments:** show, add, reply, resolve. [#15] | Todo |
| T4 | **Cross-references, defined terms and clause tools.** [#16] | Todo |

## I. PDF import (phase 4)

| ID | Item | Status |
| :--- | :--- | :--- |
| I1 | **Best-effort PDF import:** paragraphs, tables and styles; OCR for scans. Needs `roadmap-plan`. [#17] | Todo |

## C. Integrations (phase 5)

| ID | Item | Status |
| :--- | :--- | :--- |
| C1 | **Collaboration server, conversion service and embedding guide.** Needs `roadmap-plan`. [#18] | Todo |
| C2 | **Merge concurrent edits to the same part** (headers, numbering) instead of last writer wins. Tier 1 (collaboration format). [#19] | Todo |

## R. Release

| ID | Item | Status |
| :--- | :--- | :--- |
| R1 | **Package builds fail.** `pnpm build` writes the JavaScript but no type declarations: tsup needs the TypeScript compiler API, which TypeScript 7 does not include. Either add `@typescript/typescript6` as a dev dependency or emit declarations with `tsc`. Then add the build to `pnpm verify`. Plan: [batch 1](../plans/links-builds-context-menu.md). [#4] | Done (not deployed) |
| R2 | **Publish to npm.** [#20] | Decide |
| R3 | **The gate fails on 5-second test timeouts when the machine is busy.** Vitest's default limit of 5 seconds is hit by heavy but correct tests (a stress document in `test/roundtrip.test.ts` takes 2.3 seconds alone, and the layout tests that run in Chromium) when several sessions run the gate at once. Raise the limit in `vitest.config.ts` to a value that no healthy run approaches, such as 30 seconds, and confirm a run under heavy load passes while a real hang still fails. Do not skip or remove any test. [#26] | Done (not deployed) |
| R4 | **CI fails at its first run.** `.github/workflows/ci.yml` runs on `ubuntu-latest`, which is now Ubuntu 26.04, and `pnpm exec playwright-core install --with-deps chromium-headless-shell` stops with "Playwright does not support chromium-headless-shell on ubuntu26.04-x64" (Playwright 1.58.2). Install, apt and the earlier steps pass. Pin the job to `ubuntu-24.04`, which Playwright supports, with a comment saying why and when to revisit it (when Playwright supports the newer image). Change nothing else in the workflow. The coordinator checks the result on GitHub after the owner pushes; if the run then fails further on, a later step is a new finding, not part of this item. [#27] | Done (not deployed) |
| R5 | **Layout tests depend on the installed fonts, and CI is red because of it** (run 50751480618, `204bc08`). Locally the tests run with DejaVu, a wide fallback font; CI has Liberation, metric-compatible with Times New Roman and Arial, so the same text takes fewer lines. Four tests in `test/browser/pagination.test.ts` expect a page count that text of that length no longer reaches: `moves the body down on every page when the header grows`, `locks a content control in the header, edits an open one, and outlines controls without taking space` (its `dblclickPage` finds no second page), `splits a control longer than a page with every line inside a page body` (expects more than 2 pages, gets 2), and `lays a footnote referenced inside a control at the bottom of its page` (expects more than 1, gets 1). They fail on this machine too with Windows fonts: `FONTCONFIG_FILE` pointing at a fontconfig file that adds `/mnt/c/Windows/Fonts`. A fifth, `prints each section at its own page size and orientation` in `test/pdf.test.ts` (a word of `PORTRAIT0` is outside page 1's margins), failed only in CI; find out why, which may be the font or the poppler version. Make the tests pass with any reasonable font: give each test enough text that its page count holds with both a narrow and a wide font, or set the font in the test document. Do not loosen what a test asserts (every line inside its page body stays). Show that each fixed test passes with DejaVu and with Times New Roman and Arial or the Liberation fonts. Add to `docs/testing-and-debugging.md` which fonts CI installs and how to run the tests with them locally. [#28] | Done (not deployed) |
| R6 | **PDFs with pages of different sizes are printed shrunk on Chromium 1208**, the build `playwright-core` 1.58.2 installs and CI uses. When the first page is narrower than the widest one, Chromium scales the whole print by first-page width over widest-page width, so a word at the 72pt margin lands at 55.6pt and pages come out the wrong size or number (`test/pdf.test.ts` > `prints each section at its own page size and orientation`; it fails on plain `main` too). `packages/editor/src/print.ts` makes the page stack as wide as the widest page and clips it per run, which Chromium still counts as overflow. Measured by the coordinator on this build: adding `html,body{overflow-x:hidden}` to `printCss` in `print.ts` fixes it (every word at the right margin, all 6 pages); setting the root's width to the first run's width with `overflow:hidden` also works; `overflow:clip` on each run, `contain:paint` on each run, and making the page copies absolutely positioned do not. Use the `html,body` rule unless it fails the existing test. This is a Tier 2 change of a few lines in `printCss` in `print.ts`. Acceptance: the existing test passes on Chromium 1208 with no loosening; every other test in `test/pdf.test.ts` and `test/browser` still passes; with a single page size the printed output is unchanged (the existing PDF tests cover that); and the print document made by `printableHtml()` (the browser's print dialog) has the same rule. Note in the commit body whether the rule is needed on newer Chromium builds, which you can check if one is installed; if you cannot, say so. [#29] | Done (not deployed) |

---

## Open questions

| ID | Question | Recommendation |
| :--- | :--- | :--- |
| Q2 | When do `L7` and `L8` get built? | After phase 3, unless a real document needs columns sooner. |
| Q3 | When is the first npm release (`R2`), and under which npm scope? | After `S1`, `L1b` and `R1`, as `0.x` under `@essman` if the scope is free. |
