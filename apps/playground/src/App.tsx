import { useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { EssmanEditorView, importDocx, createDocument, type EssmanEditor, type EssmanDocument } from "@essman/react";
import { legalAgreementDocx } from "../../../fixtures/samples";

function download(bytes: Uint8Array, name: string) {
  const blob = new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const bar: React.CSSProperties = { display: "flex", gap: 8, alignItems: "center", padding: "8px 12px", borderBottom: "1px solid #dadce0", background: "#fff" };

export function App() {
  const [doc, setDoc] = useState<EssmanDocument>(() => importDocx(legalAgreementDocx()));
  const [name, setName] = useState("Master Services Agreement.docx");
  const [collab, setCollab] = useState(false);
  const [pages, setPages] = useState(0);
  const editor = useRef<EssmanEditor | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header style={bar}>
        <strong style={{ fontSize: 16, marginRight: 12 }}>essman</strong>
        <button onClick={() => { setDoc(createDocument()); setName("Untitled.docx"); }}>New</button>
        <button onClick={() => fileInput.current?.click()}>Open .docx…</button>
        <button onClick={() => { setDoc(importDocx(legalAgreementDocx())); setName("Master Services Agreement.docx"); }}>Sample</button>
        <button onClick={() => editor.current && download(editor.current.exportDocx(), name)}>Download .docx</button>
        <button onClick={() => editor.current?.print()} title="Opens the print dialog; choose “Save as PDF”">Print / PDF…</button>
        <span style={{ flex: 1 }} />
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={collab} onChange={(e) => setCollab(e.target.checked)} />
          Collaboration demo (two editors)
        </label>
        <span style={{ color: "#5f6368" }}>{name}{!collab && pages > 0 && ` · ${pages} page${pages === 1 ? "" : "s"}`}</span>
        <input
          ref={fileInput}
          type="file"
          accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            try {
              setDoc(importDocx(new Uint8Array(await f.arrayBuffer())));
              setName(f.name);
            } catch (err) {
              alert(`Could not open ${f.name}: ${(err as Error).message}`);
            }
          }}
        />
      </header>
      {collab ? (
        <CollabDemo key={name} seed={doc} />
      ) : (
        <EssmanEditorView ref={editor} document={doc} onLayout={(ed) => setPages(ed.pageCount)} style={{ flex: 1 }} />
      )}
    </div>
  );
}

/** Two editors on two Yjs documents, linked in memory (stand-in for a server). */
function CollabDemo({ seed }: { seed: EssmanDocument }) {
  const [a, b] = useMemo(() => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.on("update", (u: Uint8Array, origin: unknown) => origin !== "peer" && Y.applyUpdate(b, u, "peer"));
    b.on("update", (u: Uint8Array, origin: unknown) => origin !== "peer" && Y.applyUpdate(a, u, "peer"));
    return [a, b];
  }, []);
  return (
    <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
      <EssmanEditorView document={seed} collab={{ ydoc: a }} style={{ flex: 1, minWidth: 0, borderRight: "2px solid #dadce0" }} />
      <EssmanEditorView collab={{ ydoc: b }} style={{ flex: 1, minWidth: 0 }} />
    </div>
  );
}
