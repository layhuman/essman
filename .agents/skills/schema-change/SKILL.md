---
name: schema-change
description: Change the document model safely — add or alter a ProseMirror node, mark or attribute, or the mapping of an OOXML element — keeping the DOCX round trip lossless and existing collaborative documents readable. Use before touching the schema, import, export, or the shape of an attribute.
---

# Schema change (repository profile)

Rules: [platform-principles.md](../../rules/platform-principles.md) (the gates) and [ADR-0001](../../../docs/adr/0001-ooxml-shaped-model.md). In this repository "schema" means the document model; there is no database. It is Tier 1: plan first, and an independent reviewer.

## Where the model lives

| Piece | File |
| :--- | :--- |
| Nodes, marks, attributes, `toDOM` / `parseDOM` | `packages/model/src/schema.ts` |
| OOXML → CSS | `packages/model/src/css.ts`, `anchor.ts` |
| Valid order of properties | `packages/ooxml/src/props.ts` |
| Import (OOXML → nodes) | `packages/docx/src/import.ts` |
| Export (nodes → OOXML) | `packages/docx/src/export.ts` |
| Marks on inline atoms under Yjs | `packages/editor/src/atom-marks.ts` |

## Steps

1. **Write the failing test first:** add the construct to a synthetic document (`test/build-docx.ts` or `fixtures/samples.ts`) and assert that it round-trips and imports as intended (`test/roundtrip.test.ts`).
2. **Schema:** attributes are plain JSON with a default, and keep the original OOXML (property lists, raw attributes), not an interpretation of it. An inline atom needs the `m` attribute and the `atom()` helper.
3. **Import:** convert only what can be written back exactly. Anything unexpected inside the element stays in an `opaque_block` or `opaque_inline`; never drop it.
4. **Export:** write the stored OOXML back; insert new properties with `setProp`.
5. **Clipboard:** copy and paste keeps the attributes (`dataAttrs` / `readData`).
6. **Walk the consumers:** code that matches on node names — layout, pagination, sections, commands, tables, notes — must handle the new node, or be shown not to meet it.
7. **Gate:** `pnpm verify`, then the [fidelity-check](../fidelity-check/SKILL.md) skill. Update the schema table in `docs/architecture.md`.

## Safety rules

- **Additive first.** A Yjs document stores node names and attributes, so renaming or removing one breaks documents already shared. Add the new form, read both, and remove the old one in a later release.
- A construct that used to be opaque changes the shape of shared documents too. Say so in the item's Outcome.
- Never relax `test/canonical.ts` (what the round trip ignores) to make a change pass. Widening it needs the user's approval and a row in `docs/decisions.md`.
