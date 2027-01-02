# essman architecture

This document is for contributors. It explains how a `.docx` file becomes an
editable document and goes back to `.docx` without losing anything.

## Layers

```
@essman/react    React component, toolbar, context menu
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
| `sdt_block` | block-level `w:sdt` whose content is editable blocks (the body, table cells, headers/footers) | `sdtPr`, `sdtEndPr`, `xa` |
| `opaque_block` | anything else in a body or cell (`w:sdt` that cannot be edited, body-level bookmarks...) | `x` (XNode) |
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
  package. Anchored pictures (`wp:anchor`) are placed by `@essman/model`'s
  `anchorCss`: square/tight/through wrapping becomes a CSS float, top-and-bottom
  a block, and no wrapping an absolutely positioned box (behind text uses a
  negative `z-index` inside the editor's own stacking context). Each floating
  picture is placed against its own section and page: in the body the layout
  plugin puts the section's column and page on the picture as a decoration; a
  header or footer uses the page it is drawn on. Once laid out, pictures
  positioned vertically on the page or its margins are moved there: a body
  picture's page is the one its paragraph starts on, plus the page breaks
  inside the paragraph before it, and body pictures in table cells stay at
  their paragraph. A body picture without wrapping keeps an
  empty element in its line and positions a box inside it, because pagination
  measures the node's element to find the text around it. New tables and
  pictures take the width of the section at the cursor, or of the page whose
  header or footer is being edited. A new picture's relationship goes to the
  part being edited (the main part, or that header or footer), since an
  `r:embed` id is looked up in the relationships of its own part. Copying a
  picture carries its bytes in a clipboard-only `data-essman-media` attribute
  (never stored in the model): pasting keeps the id in the same part when the
  bytes still match, relates the existing media part in another part of the
  same document (`relateMedia`), adds the image in another document
  (`addMedia`), or removes an unresolvable reference so it never shows a wrong
  picture. Body picture object URLs are kept alive across `refreshContext()`
  while a mounted picture still shows the same bytes, updated in place before
  revoking when the bytes change, and revoked once the last picture using them
  leaves the page. Because a picture behind text sits at `z-index: -1` under the
  paragraph, `behind-pictures.ts` selects it on a plain click (and in
  `placeCursor`) by walking `elementsFromPoint` past blank space inside the
  view, returning null if another inline object, label, shading (`background-color`
  or a paragraph's `--ps`) or a character rectangle lies over it. The hit test
  measures character rectangles rather than trusting the `<p>` element, because
  a paragraph spans the full column width even where no text is drawn.
  `pictureLayout` and `withPictureLayout` (`@essman/model`'s `anchor.ts`)
  inspect and rewrite a plain `w:drawing`/`pic:pic` between `wp:inline` and
  `wp:anchor` with `wp:wrapNone`, updating alignment (`wp:align`) and scaling
  `wp:extent` and `a:xfrm/a:ext` proportionally while dropping
  `wp14:sizeRelH`/`wp14:sizeRelV`. `commands.pictureLayout` applies the result
  with `setNodeAttribute`, keeping the selection and marks intact without
  recording a tracked change. In a table cell, essman measures a horizontal
  position from the cell's text as if that were the page's text column, and in
  the body it draws a picture placed vertically on the page at its paragraph,
  so a page-wide picture in a cell does not reach the page's edges.
- **Tab stops**: each tab is a `\t` character wrapped in a decoration with a
  stable id. After layout, `fitTabs` measures where each tab starts and writes
  its width (and leader) into a per-editor `CSSStyleSheet`. Widths live in a
  stylesheet rather than on the elements because ProseMirror redraws
  decoration DOM it owns.
- **Links**: a link is live only for `http`, `https`, `mailto`, `tel` and
  `ftp` URLs and `#anchor` links in the document. `safeLinkTarget`
  (`@essman/model`) reads the target the way a browser does (scheme case,
  tabs, newlines and leading spaces or control characters do not count);
  any other target is rendered without `href`, so it cannot run or leave
  the page. Such a link keeps its class and title, the model keeps the
  original target, and export writes it back unchanged; `setLink` refuses
  one.
- **Tracked changes**: `track-changes.ts` records local edits while tracking
  is on (persisting `w:trackRevisions` in `settings.xml`, `Ctrl+Shift+E` to
  toggle): inline insertions (`w:ins`, coalescing same-author typing),
  deletions (`w:del`, removing the same author's own insertions directly and
  moving the cursor past already-deleted text), paragraph-break revisions
  (`w:pPr/w:rPr/w:ins` and `w:del`), run formatting revisions (`w:rPrChange`),
  and paragraph formatting revisions (`w:pPrChange`). Remote Yjs sync,
  undo/redo, document loads, and accept/reject bypass recording. Changes can
  be listed (`trackedChanges()`), navigated (`nextChange`, `previousChange`),
  and accepted or rejected individually or all at once in a single undoable
  transaction. Zero-width paragraph-break markers, formatting cues, and margin
  change bars are drawn as decorations without affecting pagination.
- **Comments**: `@essman/docx` (`comments.ts`) reads and writes
  `word/comments.xml` and Word 2013+ `word/commentsExtended.xml` (threading via
  `w15:paraIdParent` and resolved flags via `w15:done`), syncing through
  `OpcPackage` / Yjs parts automatically. `comments.ts` in `@essman/editor`
  maps threads onto body `w:commentRangeStart` / `w:commentRangeEnd` /
  `w:commentReference` anchor atoms and draws zero-layout-impact range
  highlights.
- **Clauses, cross-references and defined terms**: `clauses.ts` lists numbered
  clauses and headings with live `NumberingTracker` numbers, moves a clause
  together with its nested sub-clauses as one undoable edit, lists/inserts/updates
  both simple (`w:fldSimple`) and complex (`w:fldChar` / `w:instrText`) `REF`
  cross-references (creating `_Ref_*` bookmarks when needed and flagging broken
  references), and detects legal defined terms and their usages.

## Pagination

The editor shows real pages without taking the document apart. ProseMirror
renders the whole document in one transparent column, and `PageFrames` draws
the paper, headers and footers behind it, one frame every `pageHeight + gap`
pixels. After each change, `paginate()` measures the rendered lines and
inserts *spacer* widgets that push content past the bottom margin, the gap and
the next page's top margin:

- between blocks, a `div`;
- inside a paragraph that splits across pages, an inline-block on its own line
  (so the line before it stays justified) followed by a block for the rest of
  the distance;
- between table rows, a spacer row.

The layout depends only on the document, not on earlier passes. When the
document or a layout input changes (a `REFRESH_LAYOUT` transaction, fonts, a
picture not seen before), the next pass first removes the old spacers and
measures in the same frame, before the browser paints, so it starts from the
same unspaced DOM as a freshly opened document; an old spacer left inside an
edited paragraph would otherwise hold a line break that no longer belongs
there. It puts the new spacers back, and scrolled ancestors where they were,
before the page frames and floating pictures are placed. It waits while an
input method is composing. The passes that verify the result leave the spacers
in place and convert measurements to "natural" coordinates by subtracting
them, and compare the result with the current spacers so a settled layout does
not redraw. The pass applies page breaks, section breaks, page-break-before,
keep-with-next chains, keep-lines-together and widow/orphan control (with
binary search over `coordsAtPos` to find line boundaries). Vertically merged
rows are moved as a group. An empty section-break paragraph that follows a
page break takes no page of its own: it stays on the break's page, clipped to
the room left in that page's body, so it never crosses the paper edge in print.
A page break followed in its paragraph only by content that draws nothing
(bookmarks, comment, custom XML and other ranges, a field's end, soft hyphens)
counts as the paragraph's end. Hidden text is not in that list: the editor
shows it, so it takes space.

Paragraph borders are drawn by a box around the text (`p::after`, from the
`--pb-*` variables of `pPrCss`). As in Word, side borders stand outside the
indents at their `w:space` and move neither text nor pictures. Only the widths
of the top and bottom borders take room.

Tables continue across pages the way Word's do:

- Header rows (`w:tblHeader`) repeat: the row spacer where a table continues on
  a new page carries the header rows' positions, and the decoration adds
  non-editable copies of their rendered rows after it (keyed on the rows'
  content, so edits show up in the copies). Measurement subtracts the copies
  like any spacer.
- A row that does not fit splits between lines unless it has `w:cantSplit`.
  In each cell, the first line below the body gets an inline spacer that moves
  it to the next page's body, repeated for rows taller than a page. If no cell
  would keep a line on the page, the row moves instead.
- The table is clipped where a split row crosses the page edge, so cell borders
  do not run through the margins and the gap. Chromium applies a clip again on
  each printed fragment, so print turns the clip off and lays white covers over
  those margin bands instead.
- Header rows also repeat above each continuation of a split row. A row cannot
  hold other rows, so the continued lines start lower by the header's height,
  the clip and covers hide the split row in that band too, and the copies are
  drawn there as separate, non-editable tables in an out-of-flow box before the
  table. They take their column widths from the header cells as drawn, which
  body rows can widen, so they are filled in after the table is rendered and
  checked again after each pass. A header that would fill the page is not
  repeated.

Each page's body starts below its header when the header reaches past the
top margin (`PageFrames.extents`: header distance + measured header height,
floating pictures excluded), and likewise above a tall footer; pagination asks
for these offsets as it creates each page.

Footnotes are numbered in reference order (`noteLabels`, from `footnotePr`:
format, start, restart per section) and the label is shown with a node
decoration, so references and notes always agree. While paginating, every
reference a line carries reserves room at the bottom of its page: the
separator plus the height of each note, measured by rendering it from
`footnotes.xml` (`PageFrames.noteHeight`). A line is moved to the next page
when it and its notes no longer fit, so that a note that fits a page shares
one with its reference. A note too long for that starts below its line
(or moves with it when not even its first line fits) and continues at the
bottom of the following pages, under `w:continuationSeparator` (else
`w:separator`); the body of the first page ends at that line. A page the rest
of a note fills holds nothing else, in the middle of the document or after its
end. Notes are cut between lines and blocks, at a text offset
(`PageFrames.fitNote`), so that pages of other widths rewrap the rest, and each
page's DOM holds only its own part: clipped text would still be in the PDF. A
table is not cut, and in a table row split over pages a note too long for its
reference's page starts below the row's end. `PageFrames` then draws each
page's notes above the bottom margin.

Endnotes are drawn after the last text of the document, or, with `w:pos`
`sectEnd` (from the section's `w:endnotePr`, else the document's), after the
last text of each section. A section with `w:noEndnote` leaves its endnotes to
the next one that shows them; the end of the document shows all that are left.
They are measured, cut and continued like footnotes, from `endnotes.xml`, and
drawn over the page frames under its separator, above the page's footnotes,
which come first when one is still continuing. Those that do not fit go to
further pages. Where a continuous section break lets text follow on the same
page, a spacer moves it below them (`LayoutResult.endnotes`).

Paragraph spacing follows Word where CSS margins would not: a line is as tall
as the fonts on it, not the paragraph mark's font (when every run has a direct
size, the paragraph font size is the smallest of them), and
`w:contextualSpacing` drops the space between neighbouring paragraphs of the
same style, across a content control's edge included (as in Word).
When a node decoration goes away, ProseMirror removes its inline properties by
name, so a decoration must not set inline a property the element sets itself,
unless it states the right value in every state; otherwise it uses a class with
`!important`.

Content controls in the body and in cells are no exception to any of this:
`bodyBlocks` (`sections.ts`) is the one walk over the body's blocks that goes
into `sdt_block` at any depth, giving each block's position, parent and
section. Pagination, the section geometry, the insets and the search for a
section's paragraph all use it, so a control's blocks paginate like the blocks
around them: a control longer than a page splits with the spacers inside it,
a table inside one repeats its header rows, a section break inside one starts
a page of its own, and a control inside a splitting table cell is cut at its
own blocks. Numbering continues through a control, and a footnote referenced
inside one shows its note on that page.

Headers and footers are separate renders of their parts (`header1.xml`,
...), chosen per page with Word's rules (first page, even/odd, inheritance
from earlier sections), with `PAGE`, `NUMPAGES` and `SECTIONPAGES` filled in.

Editing one (`editHeaderFooter`, or a double-click on its area) opens a
second ProseMirror view (`StoryEditor`) over the part's content, in a layer
above the body at the header's position on that page; the frame leaves that
page's box empty and the body is dimmed and read-only. `readStory` converts
the part losslessly (block content controls become `sdt_block` nodes, which
Word's page-number galleries use) and every change is written back with
`writeStory`, so the other pages, the header's push on the body and export
see it at once. Presses in header and footer areas never reach the body
view. A page without a header gets a new part (`addHeaderFooterPart`) in
the Header/Footer style; a default one is referenced from the first section,
so later sections inherit it as Word links sections to the previous one.
Commands, `formatState` and undo act on whichever view is being edited.

## Sections of different sizes

Each section has its own page size, orientation and margins. Pages carry
their section's geometry and paper top (`PageInfo.top`, `PageInfo.geometry`),
so pagination, frames, headers and the header/footer editor place each page
by its own size; a continuous section break that changes the page size starts
a new page, as in Word. A break's type is read from the section that starts
after it, since `w:type` in a `w:sectPr` says how that section itself starts.
A page is its section's first (first-page header, start value) only if nothing
of the section comes before it, not even the start of a paragraph or row. A
section that starts mid-page counts its start value on that shared page, so the
next page shows the number after it. `w:keepNext` does not reach across a
section break. Horizontally the body is still one column: the page
element is as wide as the widest page, pages are centred on it, and each block
is inset to its section's text column with `--es-l` / `--es-r` (sections.ts;
tables use them in their margins, cells reset them). The blocks inside a
content control carry the insets, the control itself never: custom properties
are inherited, so the same values may be set again deeper down.
Anything sized or placed by a page (floating pictures, new tables and
pictures) takes the geometry of its own section or page, never the body's
final section (see "Pictures").

`setPageSetup` changes the size, orientation and margins of one section, of the
`"current"` one (that of the open header or footer, or else of the cursor) or of
all; `withPageSetup` (`@essman/docx`) rewrites `w:pgSz` and `w:pgMar` and leaves
the rest of the `w:sectPr` alone. All sections are checked before any changes,
so a value that leaves one of them without room for text changes none. As in
Word, turning a page turns its margins (top becomes right, right becomes
bottom), and a negative top or bottom margin, which a tall header does not push,
stays negative; a negative side margin becomes 0 there. New paper for all
sections keeps each one's orientation. The paper code `w:code` goes when the
paper changes. Section properties sit in the package or in a paragraph's `pPr`,
so collaborators get the change as they get any other; like "Different first
page", it is left out of Undo and of tracked changes.

## Printing and PDF

Print layout is the screen layout with a zero gap: `printLayout()` (used by
`@essman/pdf`) re-paginates in place with `gap = 0`, hides editing chrome and
adds an `@page` rule with the document's page size, so page `n` of the layout
is page `n` of the PDF. `printableHtml()` / `print()` do the same into a
standalone document for the browser's print dialog.

With several page sizes, consecutive pages of one size form a run
(`printRuns`), and each run is printed as a CSS named page of its size: the
stack's blocks are stamped with their run (`stampRuns`) and Chromium fragments
the one stack into the runs' page sizes, so one PDF mixes portrait and
landscape pages. The stack is as wide as the widest page, which Chromium
answers by shrinking the whole print; the print document hides that overflow
(`overflow-x:hidden`). Page-filling spacers that cross a run boundary get a
zero strut: an empty box is moved whole to the next page instead of being cut.

Chromium cannot split a line box or table row across printed pages; it moves
it to the next page instead. That is why inline and row spacers are split at
the paper edge (`Spacer.tail`): every line and row then sits wholly on one
page, and only plain blocks cross page edges. Spacers inside paragraphs are
`span`s (the tail is `display:block`), never `div`s: the print document is
serialised and re-parsed, and the HTML parser would close the `<p>` at a
`<div>`. Pictures are embedded as `data:` URLs so the print document does not
depend on the editor's object URLs. Chromium's page boundaries drift by a
fraction of a pixel per page, so print frames are clipped to their paper to
keep the next page's top edge from leaking onto the previous page.

## PDF import

`@essman/pdf` also provides best-effort PDF → DOCX import (`pdfToDocx` and
`importPdf`). Poppler's `pdftohtml -xml` extracts positioned text runs,
font metadata, colors and links; `reconstructDocxFromPages` clusters visual
lines into headings (`Title`, `Heading1`–`Heading3`), merged paragraphs
(with alignment, indents and spacing), bullet/numbered lists, multi-column
tables (`w:tbl` / `w:tblGrid` / `w:tblHeader`), safe external hyperlinks
(`safeLinkTarget`) and per-section page sizes, writing a standard lossless
`.docx` package (`blankDocx` + `setProp`).

- **A page without text of its own looks as it did.** That is a page at least
  half covered by images (`pdfimages -list`) with no more text than a stamp or
  fax header, or one of drawings with hardly any text. It becomes a JPEG of what a
  viewer shows of the page (its crop box), behind the text of a section of its
  own. Warnings name such pages if they had text, and pages with little text
  whose drawings were left out.
  OCR runs only on request: `ocr` is
  `"off"` by default. With `"auto"`, pages without text are rendered with
  `pdftoppm` and go to the caller's `OcrProvider` or to `tesseractOcr()`, and a
  scan it cannot read becomes a picture. With `"always"`, pages with text are
  read too, and a failure of OCR ends the import. In both, pages beyond
  `maxScannedPages` or the time limit are not read, with a warning: they become
  pictures if they have little text, up to the same limits.
- **Embedded pictures of other pages stay pictures** (`pictures.ts`). For each
  such page `pdftohtml` gives the boxes and `pdfimages` the pixels, matched by
  order; `pdftohtml`'s own picture files lose transparency and rotation. A gray
  or RGB JPEG keeps its bytes, except that its EXIF orientation is set to
  upright, as PDF viewers ignore it. A mask becomes the transparency of a PNG
  of the larger of the two sizes. A picture that is turned, mirrored, a stencil,
  or a JPEG in another colour space (CMYK, a spot colour) or of another size
  than the PDF declares is cut out of the page as `pdftoppm`
  renders it, unless text lies on it. Text flows on from page to page, so a
  picture is tied to a paragraph, not to a page: one with no text beside it is
  inline in its own paragraph, or, if it does not fit the text column, floats
  from an empty one of its height (a negative indent is not laid out); pictures
  that touch it or share its band float from that paragraph (one nearly as tall
  as its page may push text to the next, as margins are at least 36 pt); any other floats behind the text from the nearest
  paragraph. On a page at least half covered by pictures with most of its text
  on them, they are left out: it may be a scan with its recognised text, whose
  words would show twice. Poppler's lists do not show some things, so
  a clipped picture shows whole, a faint one (`/ca`) solid, a slightly tilted
  one upright, a square one that is both turned and mirrored unturned, and a
  JPEG with an inverting `/Decode` inverted. The number
  (`maxEmbeddedImages`) and the pixels are checked in the list from
  `pdfimages` before anything is decoded, and the pixels again in a JPEG's own
  header; the bytes, where a repeated picture counts once, and the time are
  limited too. A picture that fails does not cost the page's others. One warning per reason names the pages where something was left out.
- **Repeated page tops and bottoms become headers and footers**
  (`headers-footers.ts`). Within each contiguous text section of at least two
  pages, bounded edge bands (at most 6 lines and 6 pictures per edge per page,
  keeping the check linear in the number of pages) are compared for identical
  running text, identical embedded pictures (matched by SHA-256 hash and box
  within 4 pt), and explicit sequential page numbers (`PAGE` / `NUMPAGES` as
  `w:fldSimple`). Matched items move into `word/headerN.xml` /
  `word/footerN.xml` with part-local image and hyperlink relationships
  (`word/_rels/headerN.xml.rels`), and are removed from the body. Multi-segment
  lines keep their tab stops. On sections of three or more pages where a
  header or footer repeats on pages 2..N only, `w:titlePg` is set and page 1's
  unique content stays in the body; if the other slot repeats on all pages, it
  is also referenced as `first`. Empty parts are emitted on later sections that
  lack one so earlier headers and footers do not inherit onto them. Items on a
  single page, odd/even headers, non-decimal/Roman page numbers, similar but
  non-identical text, and changing per-page titles stay in the body.
- **A hyphen at a line's end stays**, unless the document has the word elsewhere
  in one piece and nowhere with the hyphen. That is still a guess: "re-" and
  "sign" become "resign" if that word is used elsewhere.
- **Numbers are never changed.** A numbered paragraph becomes a list item only
  where the list prints the same number: it continues the last list, or starts
  one at its own number if the next one follows on. Otherwise the number stays
  text. Heading levels come from the order of the font sizes used.
- **A crafted file must not stop the server.** Reconstruction runs in the
  process, where no timeout applies, so its steps are linear in the input, the
  vain part of table detection has a budget per page, and what is taken from
  one PDF is limited (pages, pieces of text, characters, table cells, bytes of
  pictures, time for rendering). Rendering a page is held under a number of pixels by lowering the
  resolution, which `OcrPageInfo.dpi` reports.

## Editing semantics

Commands (in `commands.ts`) edit property lists through `setProp`, which
inserts properties at their **schema position**: Word rejects out-of-order
`w:pPr` / `w:rPr` children. Behaviour follows Word:

- Toggling bold off where a style makes text bold writes `<w:b w:val="0"/>`.
- Enter at the end of a paragraph switches to the style's `w:next` style.
  Enter on an empty list item ends the list.
- New lists add an `abstractNum` + `num` to `numbering.xml`. A list continues
  the list directly above it when the kinds match.

Content controls (`sdt_block`) follow Word's locks (the sdt plugin,
`packages/editor/src/sdt.ts`, registered for the body and for header/footer
editors):

- `w:lock` `contentLocked`/`sdtContentLocked` and `w:dataBinding` refuse local
  changes to the control's content, formatting included (a transaction is
  filtered out unless it leaves the control's exported content unchanged).
  Changes from collaborators and from loading a document pass. Deleting a
  whole control by selecting across it is allowed unless the lock is
  `sdtLocked` or `sdtContentLocked`.
- The first local change inside a control removes `w:showingPlcHdr`, in the
  same undo step (an appended transaction of the plugin).
- Backspace at a control's start and Delete at its end do not join across the
  edge, from either side; Enter never splits a control or leaves it.
- The export gives a `w:sdtPr`/`w:id` that copying duplicated a fresh unique
  id; inline and opaque controls count as users of an id but are not rewritten.
- A thin outline (`essman-sdt-active`, or hover) marks the control under the
  pointer or the cursor; an outline takes no space and is never printed.
- Adding a header/footer reference to a section-ending paragraph inside a
  locked control passes the lock (`allowLockedContent`): Word stores the
  reference in that paragraph's own properties, so it is bookkeeping on the
  file, not a change to the control's content.

## Export repairs

Editing can duplicate ids that must be unique. The exporter:

- drops duplicate `w14:paraId` / `w14:textId`,
- renumbers revision ids that appear on separate spans,
- adds hyperlink relationships for new link targets,
- declares any missing XML namespace prefixes (from `ROOT_NS_ATTRS`) used by
  written parts (`word/document.xml`, edited headers/footers, and
  `setFinalSectPr`), leaving untouched parts byte for byte unchanged,
- ensures every table cell ends with a paragraph.

## Collaboration

With `collab: { ydoc }`:

- the body lives in a `Y.XmlFragment` (`"body"`), synced by `ySyncPlugin`;
- package parts live in a `Y.Map<Uint8Array>` (`"parts"`), as complete bytes.
  The main part is stored as a shell without body content;
- changes that people make to one part at the same moment are merged through
  three more shared types ([ADR-0004](adr/0004-shared-parts-merge.md)),
  which `SharedPackage` (`packages/editor/src/shared.ts`) keeps in step with
  the package:

| Shared type | Holds | Merges |
| :--- | :--- | :--- |
| `parts.entries` | Changed entries of numbering, comments, replies, relationships, content types, styles and settings (`packages/docx/src/entries.ts`) | Entry by entry |
| `parts.stories` | A `Y.XmlFragment` for each header or footer opened for editing | Character by character |
| `parts.stamps` | Hash of the bytes last written, and the fragment they came from | Tells the writes of an older essman apart |

The package in the editor is always derived from these, so every peer has the
same bytes. A part that nobody edited keeps the bytes it was shared with. In a
shared document `pkg.ids` chooses ids, so that two people who create a list, a
comment or a picture at once do not give them the same one; code that creates
such things must take its ids from there.

The rest is last-writer-wins: other parts, such as the main part's final
section properties, and two changes to the same entry.

A server that needs the document, to export it for example, calls
`readSharedDocument(ydoc)`; `seedSharedDocument(ydoc, document)` starts a
shared document. Both work without a DOM. `apps/server` does this
([ADR-0005](adr/0005-reference-server.md)): it speaks the protocol of
`y-websocket`, creates a document from a file before anybody opens it, and runs
every conversion in a process of its own.

## Tests

- `test/roundtrip.test.ts`: lossless round trip (fixtures and
  `fixtures/private/*.docx`), import mapping, export repairs, Yjs round trip,
  numbering labels.
- `test/editor.test.ts` (jsdom): rendering, commands, export after editing,
  two collaborating editors.
- `test/anchor.test.ts`: floating picture placement.
- `test/browser/*.test.ts` (headless Chromium, skipped when none is
  installed): pagination checked against measured line positions, page
  breaks, keep rules, tables, headers/footers and fields, tab stops, floating
  pictures, re-pagination while typing, print output.
- `packages/react/test/*.test.ts` (headless Chromium): the React view and the
  right-click menu — which entries appear where, cut/copy/paste through the
  clipboard, links, table rows, header/footer entries, keyboard use.
- `test/pdf.test.ts`: `@essman/pdf` output, including a check with poppler's
  `pdftotext -bbox` that every word of a multi-page document lies inside its
  page's body and nothing is clipped or duplicated.
- `fixtures/samples.ts`: a hand-built agreement that exercises numbering,
  revisions, comments, footnotes, fields, content controls, merged cells,
  pictures and sections.
