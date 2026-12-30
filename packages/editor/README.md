# @essman/editor

The [essman](https://github.com/layhuman/essman) editor: a framework-agnostic,
Word-compatible document editor with live pagination, headers and footers,
tracked changes, comments, legal drafting tools and Yjs collaboration.

## Install

```bash
npm install @essman/editor
```

## Example

```ts
import { EssmanEditor, importDocx } from "@essman/editor";

const editor = new EssmanEditor(document.getElementById("editor")!, {
  document: importDocx(await file.arrayBuffer()),
});
editor.commands.bold();
const docx: Uint8Array = editor.exportDocx();
```

For real-time collaboration, install `yjs` and a provider (for example `y-websocket`), then pass a `Y.Doc` and awareness:

```bash
npm install yjs y-websocket
```

```ts
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { EssmanEditor } from "@essman/editor";

const ydoc = new Y.Doc();
const provider = new WebsocketProvider("wss://your-server/collab", "doc-id", ydoc);
provider.once("sync", () => {
  new EssmanEditor(el, { collab: { ydoc, awareness: provider.awareness } });
});
```

## Environment

- **ESM only** (`"type": "module"`).
- Requires a DOM (browser).

## Links

- [Repository](https://github.com/layhuman/essman/tree/main/packages/editor)
- [Documentation](https://github.com/layhuman/essman#readme)
- [Issues](https://github.com/layhuman/essman/issues)

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
