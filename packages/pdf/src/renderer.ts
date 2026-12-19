/**
 * Runs inside headless Chromium: lays a .docx out with the editor's print
 * layout so the PDF matches what the editor shows on screen.
 */
import { EssmanEditor, importDocx } from "@essman/editor";

declare global {
  interface Window {
    essmanRender(base64: string): Promise<{ pages: number; widthPt: number; heightPt: number; pageSizes: { widthPt: number; heightPt: number }[] }>;
  }
}

window.essmanRender = async (base64: string) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const mount = document.getElementById("essman")!;
  const editor = new EssmanEditor(mount, { document: importDocx(bytes), editable: false, pageGap: 0 });
  await editor.layoutSettled();
  await editor.printLayout();
  await editor.layoutSettled();
  // Pictures must finish decoding before Chromium prints.
  await Promise.all([...document.images].map((img) => img.decode().catch(() => undefined)));
  const g = editor.pageGeometry();
  const pageSizes = editor.pageGeometries().map((p) => ({ widthPt: p.widthPt, heightPt: p.heightPt }));
  return { pages: editor.pageCount, widthPt: g.widthPt, heightPt: g.heightPt, pageSizes };
};
