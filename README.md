# essman

**An open-source, Word-compatible document editor for the web.**

essman edits `.docx` files directly, in the browser, without converting them
to HTML first. Its document model *is* WordprocessingML, so styles, numbering,
tracked changes, fields, content controls and everything else in the file
survive editing, and real-time collaboration comes built in.

> Status: **all 5 roadmap phases done (early release, `0.2.0`)**. The core
> model, lossless DOCX round-tripping, the editor, collaboration, pagination,
> legal drafting tools, PDF export, best-effort PDF import and the reference
> server work today. See the [roadmap](#roadmap).

## Why another editor?

Most web editors convert `.docx` to HTML and back. That loses things that
matter in professional documents: style inheritance, multi-level numbering,
section settings, fields, tracked changes, comments, bookmarks.

essman takes a different approach:

- **The model mirrors OOXML.** Paragraph and run formatting are stored as the
  original `w:pPr` / `w:rPr` property lists. CSS is derived from them, never
  the other way round.
- **Nothing is dropped.** Content essman cannot edit yet is kept verbatim and
  written back unchanged. Parts it does not edit (headers, footers, footnotes,
  comments, media, settings, custom XML) are copied through byte for byte.
- **Fidelity is tested.** Every `.docx` in the test corpus must round-trip
  (import → export) with no semantic change.
- **Collaboration-ready.** Every attribute is plain JSON, so documents sync
  through [Yjs](https://yjs.dev), including package parts such as
  `numbering.xml` and images.

## What works today

| Area | Supported |
|---|---|
| DOCX import/export | Lossless round trip of the whole package; unknown content preserved |
| Styles | Paragraph, character and table styles with `basedOn` inheritance, doc defaults, theme fonts |
| Text formatting | Bold, italic, underline styles, strike, caps, super/subscript, fonts, sizes, colours, highlight, shading, character spacing. Word-correct toggling (`w:val="0"` against style formatting) |
| Paragraphs | Alignment, indents, spacing, line spacing, borders, shading, page-break-before |
| Lists | Word numbering engine: multi-level, legal (`1.1.1`), letters, roman, bullets, `startOverride`, style-linked numbering, shared counters. Create, continue and indent lists |
| Tables | Grid widths, merged cells (`gridSpan`, `vMerge`), borders, shading, cell margins, nested tables, Tab navigation |
| Tracked changes | Record insertions, deletions, paragraph breaks, and run/paragraph formatting (`w:ins`, `w:del`, `w:rPrChange`, `w:pPrChange`, `w:trackRevisions`); navigate, accept and reject individually or all at once (`Ctrl+Shift+E`, toolbar and right-click menu) |
| Comments | Show, add, reply (`commentsExtended.xml`), resolve/reopen and delete comments anchored to document ranges, with highlight decorations and a collapsible Comments side panel |
| Legal drafting | Clause outline, move clause with nested sub-clauses, insert sub-clauses, live `REF` cross-references (simple and complex fields, stale refresh, broken-ref highlight), and defined-term detection with usage counts |
| Other content | Hyperlinks, bookmarks, fields (simple and complex), footnote references, comment ranges, content controls, symbols (Symbol/Wingdings → Unicode), inline pictures. Block content controls in the body and in table cells lay out, paginate and edit like the text around them, honouring Word's locks; inline ones stay intact |
| Floating pictures | `wp:anchor` with square/tight/through wrapping (text flows around the picture's box), top-and-bottom, in front of and behind text; aligned or offset positions; a click selects a picture behind the text where no text lies on it; the toolbar's "Picture layout", or `commands.pictureLayout`, switches a plain picture between in line, behind and in front of text, aligns it to the page or margins, and makes it as wide as the page |
| Tab stops | Left, right, centre and decimal stops from styles and paragraphs, dot/hyphen/underscore leaders, default stops |
| Pages | Live pagination as you type: page size, orientation and margins per section, changed for one section or the whole document from the toolbar or with `setPageSetup` (printed and exported to PDF at each page's size), page breaks, page-break-before, section breaks (next/even/odd page), keep with next, keep lines together, widow/orphan control, tables split between rows and inside rows, with header rows repeated on each page |
| Headers and footers | Edited in place: double-click a header or footer (or call `editHeaderFooter`) to edit it on every page that shows it, Esc or a double-click on the body to return; a page without one gets a new one. Default, first-page and even-page headers/footers with inheritance between sections; pictures (inline, in front of and behind text); tall headers and footers push the body as in Word; `PAGE`, `NUMPAGES` and `SECTIONPAGES` fields; page-number restart and formats |
| PDF export | In the browser through the print dialog, or on a server with [`@essman/pdf`](packages/pdf); both use the editor's own page layout |
| PDF import | Best-effort server-side PDF → DOCX import in [`@essman/pdf`](packages/pdf) (`pdfToDocx` / `importPdf`): paragraphs, headings, inline styles, lists, tables, embedded pictures at about their place, repeated page tops/bottoms as headers and footers with `PAGE` / `NUMPAGES` fields, mixed page sizes. Vector drawings on pages with text are left out, with a warning if the page has little text. Scanned pages are shown as pictures, or read with OCR (pluggable, or Tesseract) on request |
| Collaboration | Yjs binding (`y-prosemirror`). Edits to the body, headers and footers merge as people type; lists, comments, pictures, links, styles and settings made at the same moment are all kept. Remote cursors, and undo of one's own changes only |

## Packages

| Package | Purpose |
|---|---|
| [`@essman/ooxml`](packages/ooxml) | Lossless XML trees, OPC (zip) packages, styles, numbering, themes, units |
| [`@essman/model`](packages/model) | The ProseMirror schema and OOXML → CSS conversion |
| [`@essman/docx`](packages/docx) | DOCX import/export (works in Node and the browser) |
| [`@essman/editor`](packages/editor) | The framework-agnostic editor |
| [`@essman/react`](packages/react) | React component, toolbar and context menu |
| [`@essman/pdf`](packages/pdf) | Server-side PDF export in headless Chromium and best-effort PDF import (with OCR) |

## Quick start

Install the packages you need from npm (ESM only):

```bash
npm install @essman/react react   # React component, toolbar and editor
npm install @essman/editor        # framework-agnostic editor
npm install @essman/docx          # DOCX import/export (Node and browser)
npm install @essman/pdf           # server-side PDF export and PDF import
```

Or run this repository locally:

```bash
pnpm install
pnpm dev        # playground at http://localhost:5173
pnpm test       # round-trip, editor, layout and PDF tests
pnpm verify     # the checks your change needs
```

Layout and PDF tests run in headless Chromium and are skipped when none is
found. Install one with `npx playwright-core install chromium-headless-shell`,
or point `ESSMAN_CHROMIUM` at an existing Chrome/Chromium binary. The PDF
geometry test also uses `pdftotext` (poppler-utils) when it is available.

### Use it in a React app

```tsx
import { EssmanEditorView, importDocx, type EssmanEditor } from "@essman/react";

function Editor({ bytes }: { bytes: Uint8Array }) {
  const ref = useRef<EssmanEditor>(null);
  const doc = useMemo(() => importDocx(bytes), [bytes]);
  return (
    <>
      <button onClick={() => save(ref.current!.exportDocx())}>Save</button>
      <EssmanEditorView ref={ref} document={doc} style={{ height: "100vh" }} />
    </>
  );
}
```

The view shows a toolbar and a right-click menu (cut, copy, paste, links, table rows, headers and footers). Switch either off with `toolbar={false}` or `contextMenu={false}`.

### Without a framework

```ts
import { EssmanEditor, importDocx } from "@essman/editor";

const editor = new EssmanEditor(document.getElementById("editor")!, {
  document: importDocx(await file.arrayBuffer()),
});
editor.commands.bold();
const docx: Uint8Array = editor.exportDocx();
```

### Real-time collaboration

```ts
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const ydoc = new Y.Doc();
const provider = new WebsocketProvider("wss://your-server/collab", "doc-id", ydoc);
// Create the editor when the document has arrived: an editor on an empty one fills it.
provider.once("sync", () => {
  new EssmanEditor(el, { collab: { ydoc, awareness: provider.awareness } });
});
```

[`apps/server`](apps/server) is a reference server that keeps shared documents
and converts between Word and PDF. [Embedding essman](docs/embedding.md)
explains how to use it, or your own.

### Server-side conversion (Node)

```ts
import { importDocx, exportDocx } from "@essman/docx";

const doc = importDocx(readFileSync("contract.docx"));
// ...inspect or transform doc.doc (a ProseMirror node)...
writeFileSync("out.docx", exportDocx(doc));
```

### PDF export

In the browser, `editor.print()` opens the print dialog with the document laid
out exactly as on screen; choose "Save as PDF". On a server, use
`@essman/pdf`, which renders with the same layout engine in headless Chromium
([playwright-core](https://playwright.dev)):

```ts
import { PdfRenderer } from "@essman/pdf";

const renderer = await PdfRenderer.launch(); // or { executablePath: "/usr/bin/chromium" }
const { pdf, pages } = await renderer.render(readFileSync("contract.docx"));
writeFileSync("contract.pdf", pdf);
await renderer.close();
```

Text is laid out with the fonts installed where it renders. Install the
document's fonts on the server (or metric-compatible substitutes: Carlito for
Calibri, Caladea for Cambria, Liberation for Arial/Times New Roman/Courier
New), or lines will break differently from Word.

### PDF import

`@essman/pdf` also provides best-effort PDF → DOCX import using Poppler
(`poppler-utils`). A scanned page becomes a picture of the page, so that it
looks as it did; so does a page of drawings with hardly any text. To get its text instead, ask for OCR, by a custom
`OcrProvider` or an installed `tesseract`:

```ts
import { pdfToDocx, importPdf } from "@essman/pdf";

const doc = await importPdf(readFileSync("contract.pdf")); // scans stay pictures
const { docx, ocrPages, warnings } = await pdfToDocx(readFileSync("scan.pdf"), {
  ocr: "auto", // read pages without text; uses tesseract, or pass ocrProvider
});
```

The result is a starting point for editing, not a copy of the PDF. Not
imported today: vector drawings on pages with text are left out (a
warning names pages with little text, where that may matter), and so is a
picture behind most of the text of a page, as in a scan with its recognised
text (with a warning); a picture that the PDF clips, fades or slightly tilts
shows whole, solid and upright; the invisible text that
scanning software adds is not used, text outside a page's crop box is kept,
links inside the document keep their text but lose their target, text set in
columns may come out as a table, and header/footer detection leaves out items
that appear on only one page (including a single-page letterhead), odd/even
headers, non-decimal or Roman page numbers, and titles that change on every
page (such as chapter titles). Pages larger than
Word's 22 inches are reduced to that. Always compare the result with the PDF.

A PDF from someone else is untrusted input. A file with more
than 5,000 pages, or 50,000 pieces of text (`maxTextPieces`, about 1,000 pages
of a contract), is refused, and `maxBytes`, `timeoutMs` (per program that is
run), `maxScannedPages` and `maxEmbeddedImages` (1,000 pictures on pages with
text) limit what one file can cost. Rendering pages for OCR, rendering
pages as pictures, and extracting the pictures of pages with text may each take
about five times `timeoutMs` in total: pages
that OCR does not reach are shown as pictures if they have little text, pages
and pictures that are not reached are left out, and a warning names their pages. Even so, a file
can take 1 GB of memory and, at the defaults, about fifteen minutes. OCR comes on
top: it can take up to `timeoutMs` for each of `maxScannedPages` pages, which is
over three hours at the defaults. For a public service, run the import in a
process of its own, with limits on both.

## Testing fidelity with your own documents

Put `.docx` files in [`fixtures/private/`](fixtures/private) (git-ignored)
and run `pnpm test`. Each file must round-trip with no semantic change: all
parts other than `document.xml` byte-identical, and `document.xml` equal after
canonicalisation. Only rendering-irrelevant noise is ignored: revision-save
ids, spell-check markers, and how text is split across identically formatted
runs. Please open an issue for any file that fails, ideally with a minimal
reproduction.

## Roadmap

1. **Foundation** *(done)*: OOXML model, lossless DOCX round trip, editor, numbering, tables, collaboration.
2. **Pages** *(done)*: a pagination engine (page breaks, headers/footers, page numbers, sections, custom tab stops, floating images, long footnotes, endnotes) and PDF export.
3. **Legal drafting** *(done)*: track-changes recording with accept/reject, comments UI, cross-references, defined terms, clause tools.
4. **PDF import** *(done)*: best-effort reconstruction of paragraphs, tables and styles, plus OCR for scans. PDF is a layout format, so this will never be lossless.
5. **Integrations** *(done)*: a reference server for [collaboration and conversion](apps/server), and an [embedding guide](docs/embedding.md).

Known gaps in the page layout today:

- Floating pictures positioned relative to the page edge, and new tables and pictures sized to the text width, use the last section's page size and margins, even in sections with another size.
- Table rows split across pages between lines, and header rows repeat on each page a table continues to. Vertically merged rows are never split, and widow/orphan control does not apply inside cells.
- Footnotes are laid out at the bottom of the page that references them, numbered with the document's format and restart setting, and a note too long for that page continues on the following ones (cut between lines and blocks, not inside a table), but per-page numbering restart is not applied. Endnotes are laid out at the end of the document, or of each section when the document asks for that, and continue on further pages in the same way. Notes are displayed, not yet editable.
- In collaboration, page numbers in a header or footer that is open for editing show as stored, not as on the page. Two people who each add the first header at the same moment keep one of the two.
- Multiple text columns are not laid out.
- Content controls bound to data (`w:dataBinding`) are read-only: Word refills them from the bound data when it opens the file. Editing their content waits until essman can update that data too.
- Floating tables (`w:tblpPr`) are laid out in the text flow, so a page that has one can break differently from Word.
- Text-wrapped floating pictures positioned vertically relative to the page are placed relative to their paragraph (pictures in front of or behind text are placed on the page correctly); text wraps around the picture's box rather than its outline.

Planned work and known bugs are in the [issues](https://github.com/layhuman/essman/issues).
See [docs/architecture.md](docs/architecture.md) for how it fits together.

## Contributing

Run `pnpm verify` before you open a pull request. [AGENTS.md](AGENTS.md) has
the rules for people and coding agents alike;
[docs/development.md](docs/development.md) covers setup, tests and debugging,
and [docs/decisions.md](docs/decisions.md) holds the choices made so far.
[CHANGELOG.md](CHANGELOG.md) lists what each version changed.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option. Unless you explicitly state otherwise, any contribution
intentionally submitted for inclusion in the work by you, as defined in the
Apache-2.0 license, shall be dual licensed as above, without any additional
terms or conditions.
