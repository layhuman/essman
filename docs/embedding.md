# Embedding essman

How to put essman into a product: the editor in a page, a server for people who edit together, and conversion between Word and PDF. [architecture.md](architecture.md) explains how it works inside.

| You need | Use |
| :--- | :--- |
| Editing one person's `.docx` in the browser | [`@essman/react`](../packages/react), or [`@essman/editor`](../packages/editor) without a framework. No server |
| Several people in one document | The above, and a server that speaks the protocol of `y-websocket`: [`apps/server`](../apps/server), or your own |
| PDF from Word, Word from PDF | [`@essman/pdf`](../packages/pdf) on a server, or the conversions of `apps/server` |
| Programs and agents that read or change documents | [`@essman/docx`](../packages/docx) in Node, without a browser |

## 1. The editor

```tsx
import { EssmanEditorView, importDocx, type EssmanEditor } from "@essman/react";

function Contract({ bytes, onSave }: { bytes: Uint8Array; onSave: (docx: Uint8Array) => void }) {
  const editor = useRef<EssmanEditor>(null);
  const document = useMemo(() => importDocx(bytes), [bytes]);
  return (
    <>
      <button onClick={() => onSave(editor.current!.exportDocx())}>Save</button>
      <EssmanEditorView ref={editor} document={document} author="Ada" style={{ height: "80vh" }} />
    </>
  );
}
```

- The element needs a height and must be visible: pages are measured in the page.
- `editable={false}` shows a document without letting it be changed.
- `importDocx` throws on a file that is not a readable `.docx`. Show the person a message.
- Keep the `.docx` as the document. Everything in it survives, also what essman does not show.
- Content Security Policy:
  - `style-src 'unsafe-inline'`: for the styles essman generates for the document.
  - `img-src data: blob:`: `blob:` for pixel pictures (PNG, JPEG, GIF, BMP, WebP) on screen; `data:` for SVG pictures and for printing.
  - `connect-src` needs nothing for the document's pictures. It must allow `blob:` if a plugin of yours shows pixel pictures with `blob:` URLs that should print; an SVG picture of a plugin prints only with a `data:` URL.
  - `print()` writes a page into an `about:blank` frame, which inherits the host's policy. That page, which `printableHtml()` returns too, also carries a policy of its own (`default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`), so a script, or a picture or font from elsewhere, does not work in it.

## 2. People who edit together

```bash
ESSMAN_SERVER_TOKEN=... pnpm --filter server start   # http://127.0.0.1:8787
```

**First create the shared document from a file**, once, from your backend:

```ts
await fetch(`${server}/documents/${id}`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: docxBytes });
// 201 created, 409 exists already
```

Then connect to it, and create the editor **after the first sync**:

```tsx
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

function SharedContract({ id, token, user }: { id: string; token: string; user: { name: string; color: string } }) {
  const [collab, setCollab] = useState<CollabOptions | null>(null);
  useEffect(() => {
    const ydoc = new Y.Doc();
    const provider = new WebsocketProvider("wss://docs.example.com/collab", id, ydoc, { params: { token } });
    provider.awareness.setLocalStateField("user", user); // the name and colour of the cursor
    // The token is part of the address, so a new connection needs a fresh one: getToken asks your backend.
    provider.on("connection-close", async () => {
      const token = await getToken(id).catch(() => null); // offline: asked again at the next attempt
      if (token) provider.params = { token };
    });
    provider.once("sync", () => setCollab({ ydoc, awareness: provider.awareness }));
    return () => {
      setCollab(null);
      provider.destroy();
      ydoc.destroy();
    };
  }, [id]);
  return collab ? <EssmanEditorView collab={collab} author={user.name} style={{ height: "80vh" }} /> : <p>Opening…</p>;
}
```

An editor that is created on an empty shared document fills it with a blank one. When the real document then arrives, both are in it. Waiting for the sync, and creating the document on the server, prevent that.

A cursor colour is `#` followed by six hex digits (`#rrggbb`); any other text becomes orange (`#ffa500`). A cursor whose `name` or `color` is not text is not drawn.

What merges and what does not is described in [architecture.md](architecture.md#collaboration). Every version of essman that opens a shared document can read it, but let everybody load the same version of your app.

### The reference server

`apps/server` is a working example, not a published package ([ADR-0005](adr/0005-reference-server.md)). Copy what you need, or build on `EssmanServer`:

| Request | Does |
| :--- | :--- |
| `PUT /documents/:id` | Creates a shared document from the `.docx` in the body: `201`, or `409` if it exists |
| `GET /documents/:id` | The document as it is now, as `.docx`. `?format=pdf` gives a PDF |
| `WebSocket /collab/:id` | Edits a document that exists (`y-websocket`) |
| `POST /convert/docx-to-pdf` | Converts the body |
| `POST /convert/pdf-to-docx` | Converts the body. `?ocr=auto` reads scans with `tesseract`; without it they stay pictures |
| `GET /health` | `ok` |

Errors are JSON, `{ "error": "..." }`, with a message that may be shown; details are only in the log of the server. A status of 500 or more is a fault of the server, not of the file. Conversions report what they noticed in the header `Essman-Info`, which is percent-encoded JSON such as `{ "pages": 3, "warnings": [] }`.

| Variable | Meaning | Default |
| :--- | :--- | :--- |
| `ESSMAN_SERVER_TOKEN` | The token for every request. Required to listen beyond this computer | none |
| `ESSMAN_SERVER_HOST`, `ESSMAN_SERVER_PORT` | Where it listens | `127.0.0.1`, `8787` |
| `ESSMAN_SERVER_ORIGINS` | Sites whose pages may use it, separated by commas | `http://localhost:5173` |
| `ESSMAN_SERVER_DATA` | Folder for the documents | `apps/server/data` |
| `ESSMAN_CHROMIUM` | Path to a Chromium, for PDF | the one Playwright installed |

It needs `poppler-utils` to read PDFs, a Chromium to write them (`npx playwright-core install --with-deps chromium-headless-shell`), and the fonts of your documents.

### Before you use it for real

- **Access.** One shared token lets everybody do everything. Replace `authorize` in `main.ts`: look up who sends the request and return `"write"`, `"read"` or `null` for this document. A browser cannot send headers with a WebSocket, so the token travels in the address, where proxies may log it: issue one that works for one document and a few minutes, and never your session token. Access is checked when a connection opens. When somebody loses it, call `server.disconnect(documentId)`: everybody connects again by themselves, and `authorize` is asked again.
- **Names.** The server checks who may write, but not the author's name on a change or comment: the client sends it.
- **Storage.** `FileStore` writes files into one folder. Implement `DocumentStore` (`load`, `save`, `exists`) for your database. Back up the `.docx` too: `GET /documents/:id` gives it at any time.
- **One process per document.** Everybody who edits a document must reach the same process. With several servers, route by document id, or use a Yjs server made for this, and call `seedSharedDocument` and `readSharedDocument` there.
- **Size.** A shared document keeps its history of deletions and grows. To start afresh, export it and create a new one from the file.
- **TLS** belongs in a proxy in front of it, which must pass WebSocket upgrades.

## 3. Conversion

In your own backend, call the packages directly:

```ts
import { PdfRenderer, pdfToDocx } from "@essman/pdf";

const renderer = await PdfRenderer.launch(); // keep one, it starts a browser
const { pdf, pages } = await renderer.render(docxBytes);
const { docx, picturePages, warnings } = await pdfToDocx(pdfBytes);
```

**Files from other people are untrusted.** A small file can take a gigabyte of memory and many seconds. Run each conversion in a process of its own with a limit on time, as `apps/server/src/convert.ts` does, and limit how many run at once. Its `memoryMb` limits only JavaScript data, **not Chromium, Poppler or Tesseract**: run the server in a container with a memory limit, and without access to your network.

### Showing a PDF, and editing it only when asked

PDF import is a best effort, so show the original first. The browser does this well by itself:

```tsx
const url = useMemo(() => URL.createObjectURL(new Blob([pdfBytes], { type: "application/pdf" })), [pdfBytes]);

<iframe title={name} src={url} />
<button onClick={async () => {
  const res = await fetch("/convert/pdf-to-docx", { method: "POST", body: pdfBytes });
  if (!res.ok) return showMessage((await res.json()).error);
  setDocument(importDocx(new Uint8Array(await res.arrayBuffer()))); // now show EssmanEditorView
}}>Edit a copy</button>
```

Always set the type `application/pdf` yourself: a file that calls itself HTML would otherwise run in your page. Keep the original PDF, and show the `warnings`. A scanned page stays a picture; offer OCR as a separate choice. The playground does all this: open a PDF there with the server running.

## 4. Programs and agents

An agent does not need the editor. It can work on the `.docx`, or on the document people are editing:

```ts
import { importDocx, exportDocx } from "@essman/docx";

const doc = importDocx(bytes);
doc.doc.descendants((node) => { /* a ProseMirror tree that mirrors WordprocessingML */ });
const changed = exportDocx({ ...doc, doc: newTree });
```

- **Read** a shared document with `GET /documents/:id`, or connect with `y-websocket` in Node and call `readSharedDocument(ydoc)`.
- **Change** a shared document as a client that is connected to it. Its edits merge with everybody else's. Do not replace the document with an edited export, which would undo what people did meanwhile.
- **Let a person decide.** An `EssmanEditor` with `trackChanges: true` and the agent's name as `author` records its edits as tracked changes, which somebody can accept or reject. The editor needs a browser, also a headless one; a program that changes the tree itself has to add the `insertion` and `deletion` marks.
