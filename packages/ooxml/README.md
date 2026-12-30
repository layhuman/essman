# @essman/ooxml

OOXML primitives for [essman](https://github.com/layhuman/essman): lossless XML
trees, Open Packaging Conventions (OPC / `.docx` zip) packages, styles,
numbering, themes and unit conversions.

## Install

```bash
npm install @essman/ooxml
```

## Example

```ts
import { OpcPackage, twipsToPt } from "@essman/ooxml";

const pkg = OpcPackage.fromZip(bytes);
const mainPart = pkg.mainDocumentPart();
const xml = pkg.getXml(mainPart);
const widthPt = twipsToPt("12240"); // 612pt (8.5in)
```

## Environment

- **ESM only** (`"type": "module"`).
- No DOM required; runs in Node and the browser.

## Links

- [Repository](https://github.com/layhuman/essman/tree/main/packages/ooxml)
- [Documentation](https://github.com/layhuman/essman#readme)
- [Issues](https://github.com/layhuman/essman/issues)

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
