# @essman/model

The [essman](https://github.com/layhuman/essman) document model: a ProseMirror
schema shaped like WordprocessingML, plus pure OOXML → CSS helpers.

## Install

```bash
npm install @essman/model
```

## Example

```ts
import { schema, cssText, fontStack } from "@essman/model";

const empty = schema.nodes.doc.createAndFill();
const style = cssText({ "font-family": fontStack("Calibri") });
```

## Environment

- **ESM only** (`"type": "module"`).
- No DOM required; runs in Node and the browser.

## Links

- [Repository](https://github.com/layhuman/essman/tree/main/packages/model)
- [Documentation](https://github.com/layhuman/essman#readme)
- [Issues](https://github.com/layhuman/essman/issues)

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
