/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from "react";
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

/** The reference server (apps/server), which turns a PDF into a document. */
const SERVER = (import.meta.env.VITE_ESSMAN_SERVER as string | undefined) ?? "http://127.0.0.1:8787";

async function pdfToDocx(pdf: Blob): Promise<{ docx: Uint8Array; warnings: string[] }> {
  const res = await fetch(`${SERVER}/convert/pdf-to-docx`, { method: "POST", body: pdf }).catch(() => {
    throw new Error("the server for conversions does not answer. Start it with: pnpm --filter server start");
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `the server answered ${res.status}`);
  const info = JSON.parse(decodeURIComponent(res.headers.get("Essman-Info") ?? "%7B%7D")) as { warnings?: string[] };
  return { docx: new Uint8Array(await res.arrayBuffer()), warnings: info.warnings ?? [] };
}

const bar: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "8px 12px", borderBottom: "1px solid #dadce0", background: "#fff" };

export function App() {
  const [doc, setDoc] = useState<EssmanDocument>(() => importDocx(legalAgreementDocx()));
  const [name, setName] = useState("Master Services Agreement.docx");
  const [collab, setCollab] = useState(false);
  const [pages, setPages] = useState(0);
  /** A PDF that is shown as it is. */
  const [pdf, setPdf] = useState<{ file: Blob; url: string } | null>(null);
  const [converting, setConverting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  /** The file that was opened last: a conversion that ends later is ignored. */
  const opened = useRef(0);
  const editor = useRef<EssmanEditor | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => void (pdf && URL.revokeObjectURL(pdf.url)), [pdf]);

  const show = (d: EssmanDocument, n: string, note: string | null = null) => {
    opened.current++;
    setDoc(d);
    setName(n);
    setPdf(null);
    setConverting(false);
    setMessage(note);
  };

  const open = async (f: File) => {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
      opened.current++;
      const file = new Blob([bytes], { type: "application/pdf" });
      setPdf({ file, url: URL.createObjectURL(file) });
      setName(f.name);
      setConverting(false);
      setMessage(null);
      return;
    }
    try {
      show(importDocx(bytes), f.name);
    } catch (err) {
      setMessage(`Could not open ${f.name}: ${(err as Error).message}`);
    }
  };

  const editPdf = async () => {
    if (!pdf) return;
    const turn = opened.current;
    setConverting(true);
    setMessage(null);
    try {
      const { docx, warnings } = await pdfToDocx(pdf.file);
      if (turn !== opened.current) return;
      show(importDocx(docx), name.replace(/\.pdf$/i, "") + ".docx", ["This is an editable copy. Compare it with the PDF.", ...warnings].join(" "));
    } catch (err) {
      if (turn !== opened.current) return;
      setConverting(false);
      setMessage(`Could not convert ${name}: ${(err as Error).message}`);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header style={bar}>
        <strong style={{ fontSize: 16, marginRight: 12 }}>essman</strong>
        <button onClick={() => show(createDocument(), "Untitled.docx")}>New</button>
        <button onClick={() => fileInput.current?.click()}>Open…</button>
        <button onClick={() => show(importDocx(legalAgreementDocx()), "Master Services Agreement.docx")}>Sample</button>
        <button disabled={!!pdf} onClick={() => editor.current && download(editor.current.exportDocx(), name)}>Download .docx</button>
        <button disabled={!!pdf} onClick={() => editor.current?.print()} title="Opens the print dialog; choose “Save as PDF”">Print / PDF…</button>
        <span style={{ flex: 1 }} />
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={collab} disabled={!!pdf} onChange={(e) => setCollab(e.target.checked)} />
          Collaboration demo (two editors)
        </label>
        <span style={{ color: "#5f6368" }}>{name}{!collab && !pdf && pages > 0 && ` · ${pages} page${pages === 1 ? "" : "s"}`}</span>
        <input
          ref={fileInput}
          type="file"
          accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void open(f);
          }}
        />
      </header>
      {(pdf || message) && (
        <div role="status" style={{ ...bar, background: "#e8f0fe" }}>
          {pdf && (
            <>
              <span>The PDF as it is. To change it, make an editable copy.</span>
              <button disabled={converting} onClick={() => void editPdf()}>{converting ? "Converting…" : "Edit a copy"}</button>
            </>
          )}
          {message && <span style={{ flex: "1 1 240px" }}>{message}</span>}
          {message && !pdf && <button onClick={() => setMessage(null)}>Close</button>}
        </div>
      )}
      {pdf ? (
        <iframe title={name} src={pdf.url} style={{ flex: 1, border: 0 }} />
      ) : collab ? (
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
