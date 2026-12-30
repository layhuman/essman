# @essman/pdf

Server-side PDF export (in headless Chromium using the editor's own page
layout) and best-effort PDF → DOCX import (with optional OCR) for
[essman](https://github.com/layhuman/essman).

## Install

```bash
npm install @essman/pdf
```

For PDF export, install a Chromium binary (`npx playwright-core install
chromium-headless-shell`) or pass `executablePath` to `PdfRenderer.launch()`.
For PDF import, install `poppler-utils` (and optionally `tesseract` for OCR).

## Example

PDF export:

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { PdfRenderer } from "@essman/pdf";

const renderer = await PdfRenderer.launch();
const { pdf, pages } = await renderer.render(readFileSync("contract.docx"));
writeFileSync("contract.pdf", pdf);
await renderer.close();
```

PDF import:

```ts
import { readFileSync } from "node:fs";
import { pdfToDocx, importPdf } from "@essman/pdf";

const doc = await importPdf(readFileSync("contract.pdf"));
const { docx, ocrPages, warnings } = await pdfToDocx(readFileSync("scan.pdf"), {
  ocr: "auto",
});
```

Install the document's fonts on the server (or metric-compatible substitutes:
Carlito for Calibri, Caladea for Cambria, Liberation for Arial/Times New
Roman/Courier New), or lines will break differently from Word.

## Environment

- **ESM only** (`"type": "module"`).
- Node `>= 22.2` only.

## Links

- [Repository](https://github.com/layhuman/essman/tree/main/packages/pdf)
- [Documentation](https://github.com/layhuman/essman#readme)
- [Issues](https://github.com/layhuman/essman/issues)

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
Third-party notices for libraries bundled into `dist/renderer.global.js` are in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
