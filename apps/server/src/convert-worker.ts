/** One conversion, in a process of its own: `convert-worker <job> <folder> <options>` (see convert.ts). */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { exportDocx, importDocx, readSharedDocument, seedSharedDocument } from "@essman/editor";
import { PdfRenderer, pdfToDocx } from "@essman/pdf";
import type { Job, WorkerResult } from "./convert.js";

const [job, dir, json] = process.argv.slice(2) as [Job, string, string];
const options = JSON.parse(json) as { chromiumPath?: string; ocr?: "off" | "auto" | "always" };
process.env.TMPDIR = dir;

/** A failure with a message for the sender. Every other error is the server's, and only its log shows the details. */
class Failure extends Error {
  constructor(message: string, readonly status: number, cause: unknown) {
    super(message, { cause });
  }
}

function readDocx(input: Uint8Array) {
  try {
    return importDocx(input);
  } catch (e) {
    throw new Failure("The file is damaged, or is not a Word document (.docx).", 422, e);
  }
}

async function readPdf(input: Uint8Array) {
  try {
    return await pdfToDocx(input, { ocr: options.ocr });
  } catch (e) {
    const { message, code } = e as Error & { code?: unknown };
    if (code === "ENOENT" || /^OCR requested/.test(message)) throw new Failure("This server is not set up for this conversion.", 501, e);
    if (/^The PDF is too large/.test(message)) throw new Failure(message, 422, undefined);
    if (/password/i.test(message)) throw new Failure("The PDF is protected with a password.", 422, undefined);
    throw new Failure("The file is damaged, or is not a PDF that can be read.", 422, e);
  }
}

function fromShared(state: Uint8Array): Uint8Array {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, state);
  const d = readSharedDocument(ydoc);
  if (!d) throw new Failure("The document is empty.", 422, undefined);
  return exportDocx(d);
}

async function convert(input: Uint8Array): Promise<{ output: Uint8Array; info?: Record<string, unknown> }> {
  if (job === "docx-to-pdf" || job === "ydoc-to-pdf") {
    if (job === "docx-to-pdf") readDocx(input); // tells a damaged file from a fault of the renderer
    const docx = job === "docx-to-pdf" ? input : fromShared(input);
    const renderer = await PdfRenderer.launch({ executablePath: options.chromiumPath });
    try {
      const { pdf, pages } = await renderer.render(docx);
      return { output: pdf, info: { pages } };
    } finally {
      await renderer.close();
    }
  }
  if (job === "pdf-to-docx") {
    const { docx, warnings, ...info } = await readPdf(input);
    // They can quote the command line of a program that failed, or its folder.
    return { output: docx, info: { ...info, warnings: warnings.map((w) => w.replace(/Command failed: .*/s, "a program failed.").replaceAll(dir, "")) } };
  }
  if (job === "ydoc-to-docx") return { output: fromShared(input) };
  const ydoc = new Y.Doc();
  seedSharedDocument(ydoc, readDocx(input));
  return { output: Y.encodeStateAsUpdate(ydoc) };
}

const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 2000);
let result: WorkerResult;
try {
  const { output, info } = await convert(new Uint8Array(readFileSync(join(dir, "input"))));
  writeFileSync(join(dir, "output"), output);
  result = { info };
} catch (e) {
  result = e instanceof Failure ? { error: e.message, status: e.status, ...(e.cause ? { log: textOf(e.cause) } : {}) } : { error: "The conversion failed.", status: 500, log: textOf(e) };
}
writeFileSync(join(dir, "result.json"), JSON.stringify(result));
process.exit(0);
