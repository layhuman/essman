# Roadmap

Last updated: 2026-12-19. Owner: `@tnuocca-wen`.

Track progress by changing the **Status** column. Each item is one reviewable change (one commit or a small series). Statuses: `Todo`, `Decide` (waiting on an answer in [Open questions](#open-questions)), `Doing`, `Done (not deployed)`, `Staged`, `Live`, `Dropped`. What the last three mean here is in [platform-principles.md](../../.agents/rules/platform-principles.md).

## Team & External Tracker

- **Human team:** `@tnuocca-wen` (default owner of every row).
- **Tracker:** `none`; this roadmap is the only queue ([Q1](#open-questions)).

## Order of work

Proposed 2026-12-19, to be confirmed by the owner:

1. **S1** unsafe link targets: a small security fix.
2. **L1** content controls in the body, the last item of phase 2.5 ([PD-5](../decisions.md)).
3. **U1** context menu.
4. **R1** package builds, so the packages can be published.
5. **L** remaining layout gaps, then **T** legal drafting (phase 3), **I** PDF import (phase 4), **C** integrations (phase 5).

Done before this roadmap existed: phase 1 (model, round trip, editor, collaboration), phase 2 (pagination, headers and footers, tab stops, floating pictures, PDF export), and phase 2.5 steps 1–4 (footnotes; table header rows and row splitting; editing headers and footers; page size per section). See `git log`.

---

## S. Safety

| ID | Item | Status |
| :--- | :--- | :--- |
| S1 | **Check link targets.** The `link` mark writes a file's hyperlink target straight into `href` (`packages/model/src/schema.ts`), and `setLink` and pasted links accept any target. Allow known safe schemes and in-document anchors, render others without an active `href`, and keep the original target for export. | Todo |

## L. Layout and document features (phase 2.5 and its leftovers)

| ID | Item | Status |
| :--- | :--- | :--- |
| L1 | **Content controls in the body.** Block-level `w:sdt` in the body is an opaque block; make its content editable with the `sdt_block` node that headers already use, and paginate inside it. Tier 1 (document model). | Todo |
| L2 | **Section geometry for pictures and new objects.** Floating pictures placed relative to the page, and new tables and pictures, use the last section's size and margins. | Todo |
| L3 | **Long footnotes** continue on the next page. | Todo |
| L4 | **Endnotes** shown at the end of the document or section. | Todo |
| L5 | **Different first page, and odd and even pages:** commands to switch them on and off. | Todo |
| L6 | **Header rows above the continuation of a split row**, so tables with header rows can split a row that would fit on a page. | Todo |
| L7 | **Text columns.** Deferred by PD-5. | Decide |
| L8 | **Wrapping around a picture's outline.** Deferred by PD-5. | Decide |
| L9 | **Corpus leftovers:** three public test documents still have one or two lines outside the page body (`tdf143384`, `FDO77715`, `tdf81345`). | Todo |

## U. Optional UI

| ID | Item | Status |
| :--- | :--- | :--- |
| U1 | **Context menu** in `@essman/react`: cut, copy, paste, link, table and header/footer actions through the public API; Ctrl+right-click keeps the browser's own menu; paste explains itself when the browser refuses clipboard access. | Todo |

## T. Legal drafting (phase 3)

Needs `roadmap-plan` before any code; the rows are the known scope, not yet commit-sized.

| ID | Item | Status |
| :--- | :--- | :--- |
| T1 | **Record tracked changes** while editing. | Todo |
| T2 | **Accept and reject** tracked changes. | Todo |
| T3 | **Comments:** show, add, reply, resolve. | Todo |
| T4 | **Cross-references, defined terms and clause tools.** | Todo |

## I. PDF import (phase 4)

| ID | Item | Status |
| :--- | :--- | :--- |
| I1 | **Best-effort PDF import:** paragraphs, tables and styles; OCR for scans. Needs `roadmap-plan`. | Todo |

## C. Integrations (phase 5)

| ID | Item | Status |
| :--- | :--- | :--- |
| C1 | **Collaboration server, conversion service and embedding guide.** Needs `roadmap-plan`. | Todo |
| C2 | **Merge concurrent edits to the same part** (headers, numbering) instead of last writer wins. Tier 1 (collaboration format). | Todo |

## R. Release

| ID | Item | Status |
| :--- | :--- | :--- |
| R1 | **Package builds fail.** `pnpm build` writes the JavaScript but no type declarations: tsup needs the TypeScript compiler API, which TypeScript 7 does not include. Either add `@typescript/typescript6` as a dev dependency or emit declarations with `tsc`. Then add the build to `pnpm verify`. | Todo |
| R2 | **Publish to npm.** | Decide |

---

## Open questions

| ID | Question | Recommendation |
| :--- | :--- | :--- |
| Q1 | Which tracker, if any? | GitHub Projects once the repository is on GitHub, because outside contributors can use it; `none` until then. |
| Q2 | When do `L7` and `L8` get built? | After phase 3, unless a real document needs columns sooner. |
| Q3 | When is the first npm release (`R2`), and under which npm scope? | After `S1`, `L1` and `R1`, as `0.x` under `@essman` if the scope is free. |
