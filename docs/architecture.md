# essman architecture

This document is for contributors. It explains how a `.docx` file becomes an
editable document and goes back to `.docx` without losing anything.

## Layers

```
@essman/react    React component + toolbar
      │
@essman/editor   EditorView, plugins, commands, generated CSS, collaboration
      │
@essman/docx     import / export, document context (styles, numbering, media)
      │
@essman/model    ProseMirror schema, OOXML → CSS
      │
@essman/ooxml    XNode trees, OPC packages, styles, numbering, themes, units
```

`@essman/ooxml`, `@essman/model` and `@essman/docx` have no DOM dependency
and run in Node, so the same code can power server-side conversion.

## The document: package + content

An `EssmanDocument` is:

```ts
{ doc: PMNode, pkg: OpcPackage, mainPart: "word/document.xml" }
```

- `pkg` holds **every part of the original zip as raw bytes**.
- `doc` is the **body** of the main part as ProseMirror content.

On export, only the body of `document.xml` is regenerated. The rest of that
part (root namespaces, `w:background`, the final `w:sectPr`) is taken from
the stored shell, and every other part is written back unchanged unless the
editor changed it (for example, adding a list writes `numbering.xml`).

## XNode: lossless XML

`XNode` is a compact JSON form of XML: `{ n: "w:b", a: { "w:val": "0" }, c: [...] }`,
with strings for text. Qualified names and attributes are kept exactly as
written, and the serializer emits no namespace declarations of its own, so a
subtree serialises back to equivalent XML. Because XNodes are plain JSON they
can live in ProseMirror attributes and Yjs documents.

## Schema

| Node / mark | OOXML | Attributes |
|---|---|---|
| `paragraph` | `w:p` | `pPr` (children of `w:pPr`), `xa` (raw `w:p` attributes) |
| `table` / `table_row` / `table_cell` | `w:tbl` / `w:tr` / `w:tc` | `tblPr`, `tblGrid`, `trPr`, `tblPrEx`, `tcPr`, `xa` |
| `opaque_block` | anything else in a body or cell (`w:sdt`, body-level bookmarks...) | `x` (XNode) |
| text | `w:t`, `w:delText`; `w:tab` → `\t`; plain `w:br` → `\n` | |
| `break` | `w:br` with attributes (page/column) | `a`, `m` |
| `opaque_inline` | anything else inside a paragraph | `x`, `para`, `m` |
| mark `run` | `w:r` formatting | `rPr` |
| marks `link`, `insertion`, `deletion`, `field` | `w:hyperlink`, `w:ins`/`w:moveTo`, `w:del`/`w:moveFrom`, `w:fldSimple` | raw attributes |

Container marks are exported in a fixed nesting order that is valid OOXML:
`fldSimple > hyperlink > ins > del > r`.

`opaque_inline` with `para: false` is run content (drawings, field
characters, footnote references, symbols). It is written inside a `w:r`
carrying the node's run formatting. With `para: true` it is paragraph content
(bookmarks, comment ranges, inline content controls) and is written as is.

### Marks on atoms and collaboration

`y-prosemirror` does not persist marks on non-text nodes. Inline atoms
therefore mirror their marks as JSON in the `m` attribute
(`atom()` in `@essman/model`). The `atomMarksPlugin` keeps the two in step:
local edits update `m` from the marks, and remote edits restore the marks
from `m`. Tabs and line breaks are text characters for the same reason.

## Rendering

- **Styles**: `stylesheet.ts` generates one CSS rule per style from
  `styles.xml` (doc defaults merged with the resolved `basedOn` chain), keyed
  by `data-pstyle` / `data-cstyle` / `data-tstyle`. Direct formatting is
  inline CSS from `toDOM`. Theme fonts are CSS variables.
- **Numbering**: the `layout` plugin walks the document with
  `NumberingTracker` (Word counter semantics) and adds label widgets. After
  layout, labels are widened to the next tab stop: the hanging indent, then
  custom stops, then default stops.
- **Merged cells**: `vMerge` restart cells get `rowspan` and continuation
  cells are hidden, both through decorations, so the model stays OOXML.
- **Pictures**: a node view turns `a:blip r:embed` into an object URL from the
  package.

## Editing semantics

Commands (in `commands.ts`) edit property lists through `setProp`, which
inserts properties at their **schema position**: Word rejects out-of-order
`w:pPr` / `w:rPr` children. Behaviour follows Word:

- Toggling bold off where a style makes text bold writes `<w:b w:val="0"/>`.
- Enter at the end of a paragraph switches to the style's `w:next` style.
  Enter on an empty list item ends the list.
- New lists add an `abstractNum` + `num` to `numbering.xml`. A list continues
  the list directly above it when the kinds match.

## Export repairs

Editing can duplicate ids that must be unique. The exporter:

- drops duplicate `w14:paraId` / `w14:textId`,
- renumbers revision ids that appear on separate spans,
- adds hyperlink relationships for new link targets,
- ensures every table cell ends with a paragraph.

## Collaboration

With `collab: { ydoc }`:

- the body lives in a `Y.XmlFragment` (`"body"`), synced by `ySyncPlugin`;
- package parts live in a `Y.Map<Uint8Array>` (`"parts"`). The main part is
  stored as a shell without body content.

Part updates are last-writer-wins per part. That is fine for occasional
changes such as adding a list or an image, but concurrent edits to the same
part (for example, two people creating lists at the same instant) can drop
one of them. Moving styles and numbering into finer-grained Yjs structures is
planned.

## Tests

- `test/roundtrip.test.ts`: lossless round trip (fixtures and
  `fixtures/private/*.docx`), import mapping, export repairs, Yjs round trip,
  numbering labels.
- `test/editor.test.ts` (jsdom): rendering, commands, export after editing,
  two collaborating editors.
- `fixtures/samples.ts`: a hand-built agreement that exercises numbering,
  revisions, comments, footnotes, fields, content controls, merged cells,
  pictures and sections.
