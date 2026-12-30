# @essman/docx

Lossless DOCX import and export for [essman](https://github.com/layhuman/essman)
documents. Only the body of the main document part becomes ProseMirror content;
all other parts of the package are kept untouched.

## Install

```bash
npm install @essman/docx
```

## Example

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { importDocx, exportDocx } from "@essman/docx";

const doc = importDocx(readFileSync("contract.docx"));
// ...inspect or transform doc.doc (a ProseMirror node)...
writeFileSync("out.docx", exportDocx(doc));
```

## Environment

- **ESM only** (`"type": "module"`).
- No DOM required; runs in Node and the browser.

## Links

- [Repository](https://github.com/layhuman/essman/tree/main/packages/docx)
- [Documentation](https://github.com/layhuman/essman#readme)
- [Issues](https://github.com/layhuman/essman/issues)

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
