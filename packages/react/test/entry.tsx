/** Bundled into the context-menu test page: mounts the React view. */
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { EssmanEditorView } from "../src/EssmanEditorView.js";
import { importDocx } from "@essman/editor";
import { buildDocx } from "../../../test/build-docx.js";

declare global {
  interface Window {
    /** Mount a fresh `EssmanEditorView` and resolve once its editor exists (on `window.ed`). */
    mountView(opts: { body: string; header?: string; editable?: boolean; contextMenu?: boolean; trackChanges?: boolean; author?: string }): Promise<void>;
    /** The mounted editor, once mountView resolves. */
    ed: unknown;
  }
}

let root: Root | null = null;
window.mountView = ({ body, header, editable, contextMenu, trackChanges, author }) => {
  const host = document.getElementById("m")!;
  host.replaceChildren();
  root?.unmount();
  root = createRoot(host);
  const bytes = buildDocx(body, header ? { header: `<w:p><w:r><w:t>${header}</w:t></w:r></w:p>` } : {});
  flushSync(() => {
    root!.render(
      createElement(EssmanEditorView, {
        ref: (ed) => {
          window.ed = ed;
        },
        document: importDocx(bytes),
        editable,
        contextMenu,
        trackChanges,
        author,
        style: { height: "100%" },
      }),
    );
  });
  // The editor is created in an effect, after the commit.
  return new Promise((resolve) => {
    const check = () => (window.ed ? resolve() : window.setTimeout(check, 10));
    check();
  });
};
