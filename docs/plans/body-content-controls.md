# Content controls in the body

- **Created:** 2026-12-19 07:50 UTC (13:20 IST)
- **Roadmap:** L1 (split into L1a and L1b)
- **Status:** Executed (L1a `e4ad24e`, L1b: the commit "content controls in the body and in cells")
- **Review:** required — Tier 1 (document model); the coordinator reviews each step before it lands
- **Base:** `phase-2.5`; `L1b` starts after `L1a` has landed. How to work and hand back: [Roles](../../.agents/rules/roadmap-workflow.md#roles-coordinator-and-implementers)

## Goal and scope

A block-level `w:sdt` in the body or in a table cell is an opaque block today: its text shows without formatting and cannot be edited. It becomes the `sdt_block` node that headers and footers already use: laid out, paginated and edited like the text around it, and still lossless.

In the local corpus, 24 of 137 documents use content controls: 26 directly in a body and 28 in table cells. 44 carry a lock and 31 a data binding.

**Not in scope:** controls around table rows or cells, controls in text boxes, footnotes, inline controls (they stay atoms), and the behaviour of checkboxes, date pickers and drop-down lists.

## Findings

- `convertSdtBlock` in `packages/docx/src/import.ts` and the export case exist. Only `ImportContext.sdtBlocks` keeps the body opaque. `convertSdtBlock` already falls back to opaque for anything unusual; keep that.
- Layout assumes every block is a child of the document. These walk `doc.forEach` and would miss blocks inside a control: `documentSections` and `blockSections` (`sections.ts`), the inset decorations (`layout.ts`), `collectUnits` (`pagination.ts`), and the search for a section's paragraph in `createHeaderFooter` (`editor.ts`).
- Word refills a control that has `w:dataBinding` from the bound XML when it opens the file. An edit made here would silently disappear there.
- While `w:showingPlcHdr` is set, Word treats the content as placeholder text and replaces all of it on the first keystroke.

## Schema, migration and ADR

No schema change: the node exists. No new ADR; [ADR-0001](../adr/0001-ooxml-shaped-model.md) covers it. A document already shared through Yjs keeps its opaque blocks, which still export correctly. Nothing has been published, so no conversion is needed.

---

## L1a — Editing rules for content controls (`item/L1a`)

Headers can already hold `sdt_block`, so this step can be built and tested there first. It can run beside batch 1.

**Decisions**
1. **Read-only content:** a control with `w:lock` of `contentLocked` or `sdtContentLocked`, or with `w:dataBinding`, refuses local changes to its content, formatting included. Changes from collaborators and from loading a document always pass. Deleting a whole control by selecting across it is allowed, except for `sdtLocked` and `sdtContentLocked`.
2. **Placeholder:** the first local change inside a control removes `w:showingPlcHdr` from its properties, in the same undo step.
3. **Edges:** Enter never splits a control or leaves it, even in an empty paragraph. Backspace at its start and Delete at its end do not join across the edge; nor do they from the paragraph outside.
4. **Ids:** copying a control duplicates `w:id` in its `w:sdtPr`. The export gives later duplicates a new unique id and leaves the first alone. Inline and opaque controls count as users of an id but are not rewritten.
5. **Look:** a thin outline on hover and while the cursor is inside, drawn so it takes no space and does not print.

**Files:** new `packages/editor/src/sdt.ts` (plugin and key commands), `editor.ts` (register it for both the body and the header/footer editor), `stylesheet.ts`, `packages/docx/src/export.ts`, `test/editor.test.ts`, `test/roundtrip.test.ts`, `test/browser/pagination.test.ts` if a header test needs a browser, `docs/architecture.md`.

**Acceptance, each with a test**
1. Typing, deleting, pasting and bold are refused in a content-locked and in a data-bound control, and work in an unlocked and in a `sdtLocked` one.
2. A remote Yjs change inside a locked control is applied, and the two editors stay equal.
3. The first edit removes `w:showingPlcHdr`; one undo restores both the text and the property.
4. Enter in an empty paragraph in the middle of a control leaves one control with one more paragraph. Backspace and Delete at both edges, from both sides, leave the structure unchanged.
5. A pasted copy of a control exports with a different `w:id`; an untouched document exports with every id unchanged.

**Traps.** The base keymap's Enter (`liftEmptyBlock`) lifts an empty paragraph out of its wrapper and splits the wrapper; its Backspace lifts the first paragraph out. `atomMarksPlugin` and the sync plugin append their own transactions, which must not be refused. Undo of an allowed change must not be refused.

---

## L1b — Controls in the body and in cells (`item/L1b`, after L1a)

**Decisions**
1. Set `sdtBlocks` for the body, which covers table cells too. Notes stay as they are.
2. Add one shared walk over the body's blocks that goes into `sdt_block`, at any depth, and gives each block's position and parent. Use it in all the places listed under Findings. Do not write five variants.
3. Insets (`--es-l`, `--es-r`) are set on the inner blocks and never on the control. Custom properties are inherited, so setting them on both insets twice.
4. Breaks inside a control behave as outside: page breaks, keep rules, widow control, tables with header rows, split rows, footnotes, and section breaks.
5. Contextual spacing looks at the neighbouring paragraph across a control's edge, as Word does.

**Files:** `packages/docx/src/import.ts`, `packages/editor/src/{sections,layout,pagination,editor,stylesheet}.ts`, `test/{roundtrip,editor}.test.ts`, `test/browser/{entry,pagination.test}.ts`, `README.md`, `docs/architecture.md`.

**Acceptance, each with a test**
1. Import: the sample's block control becomes `sdt_block` with its paragraph inside, and the round trip stays lossless. The count of opaque blocks in `test/roundtrip.test.ts` drops from 3 to 2; that is the only expectation that may change.
2. A control longer than a page splits across pages with every line inside a page body, checked with `inspect`. The same holds for a table with header rows inside a control, and for a control inside a cell of a row that splits.
3. A document with the same text with and without the control has the same page count and the same line positions.
4. A section break inside a control starts a new page with its own size. Blocks inside and after the control get the right insets in a document that mixes portrait and landscape.
5. Numbering continues through a control, and a footnote reference inside one shows its note on that page.
6. A list started right after a control does not depend on it.
7. The printed PDF of a document with a multi-page control has every word inside its page body.
8. Every document in the local corpus still round-trips (the coordinator runs this).

**Traps**
- The export makes sure every cell ends with a paragraph. A cell whose last block is a control must come back exactly as it was.
- Spacers for a break before the first block of a control belong inside it; a break before a table goes before the table, not inside it.
- A control nested in a control occurs in the corpus.
- Bookmark tags between blocks inside a control stay opaque and invisible.
- Once a control is in the body, a section break inside a locked control makes `createHeaderFooter` need `allowLockedContent` (`sdt.ts`).
- The export renumbers a control whose `w:id` another control already uses. A real file that repeats an id will change on export; check the local corpus and say how many documents are affected before accepting it.

## After both

The coordinator compares page counts on the 24 documents before and after, and looks at each one that changed. Read-only data-bound controls go into "Known gaps" in `README.md`.
