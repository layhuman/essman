# ADR-0001: The document model mirrors OOXML and loses nothing

- **Status:** Accepted
- **Date:** 2026-12-18 (written down 2026-12-19)

## Context
Most web editors convert `.docx` to HTML and back, which loses style inheritance, numbering, sections, fields, tracked changes and anything the converter does not know. Lossless DOCX import and export is the core promise of essman: people trust an editor with contracts. Going from CSS back to OOXML loses information, because many different property lists give the same CSS. Real-time collaboration through Yjs was needed from the start, which limits what attributes can hold.

## Decision
1. The ProseMirror schema mirrors WordprocessingML. Formatting is stored as the original property lists; CSS is derived from them.
2. The document keeps its whole OPC package as bytes. On export only the body of the main part is regenerated; other parts are written back unchanged unless an edit changed them.
3. Content without an editable mapping is kept as raw XML in opaque nodes.
4. Every attribute is plain JSON.

## Consequences
- The round trip can be tested mechanically on any document.
- New features must be expressed as OOXML edits, in valid property order, which is more work than styling HTML.
- Formats that are not OOXML (PDF import) must be converted to OOXML first, and are best effort.
- Changes to nodes and attributes affect shared Yjs documents, so they are additive.
