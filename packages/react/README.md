# @essman/react

React component, toolbar, side panel and right-click menu for the
[essman](https://github.com/layhuman/essman) editor. Re-exports `@essman/editor`.

## Install

```bash
npm install @essman/react react
```

Requires `react >= 18` as a peer dependency.

## Example

```tsx
import { useMemo, useRef } from "react";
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

Switch the toolbar or right-click menu off with `toolbar={false}` or
`contextMenu={false}`.

## Environment

- **ESM only** (`"type": "module"`).
- Requires a DOM (browser) and React 18 or newer.

## Links

- [Repository](https://github.com/layhuman/essman/tree/main/packages/react)
- [Documentation](https://github.com/layhuman/essman#readme)
- [Issues](https://github.com/layhuman/essman/issues)

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
