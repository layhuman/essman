/** The reference server: shared documents over WebSocket, and conversions over HTTP. See docs/embedding.md. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { open } from "node:fs/promises";
import { WebSocketServer, type WebSocket } from "ws";
import { encodeStateAsUpdate } from "yjs";
import { ConversionError, Converter, type ConverterOptions } from "./convert.js";
import { Rooms, type Access } from "./rooms.js";
import type { Duplex } from "node:stream";
import type { DocumentStore } from "./store.js";

export { FileStore, type DocumentStore } from "./store.js";
export type { Access } from "./rooms.js";

export interface EssmanServerOptions {
  store: DocumentStore;
  /**
   * What the sender of a request may do with a document, or with conversions
   * (`documentId` is null). Called for each request and connection.
   */
  authorize: (req: IncomingMessage, documentId: string | null) => Promise<Access | null> | Access | null;
  /** Origins whose pages may use the server, such as "https://app.example.com". Requests without an origin do not come from a page. */
  allowedOrigins?: string[];
  /** Largest file that may be sent, in bytes. Default 50 MB. */
  maxFileBytes?: number;
  /** Largest message on a connection, in bytes. Default 50 MB, as a picture is one message. */
  maxMessageBytes?: number;
  /** Time without data after which an upload is given up, in milliseconds. Default 15 000. */
  uploadIdleMs?: number;
  /** Time after a change until the document is saved, in milliseconds. Default 2000. */
  saveDelayMs?: number;
  /** Time between checks that a connection is alive, in milliseconds. Default 30 000. */
  pingMs?: number;
  converter?: ConverterOptions;
}

export const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF = "application/pdf";

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The address of a request; clients can send anything there. */
function urlOf(req: IncomingMessage): URL {
  try {
    return new URL(req.url ?? "/", "http://server");
  } catch {
    throw new HttpError(400, "The address of the request is not valid");
  }
}

/** What a conversion reports, for a header: percent-encoded, as that holds only ASCII, and without the last warnings if there are too many. */
function infoHeader(info: Record<string, unknown>, max = 8000): string {
  const encode = (value: unknown) => encodeURIComponent(JSON.stringify(value));
  const all = Array.isArray(info.warnings) ? (info.warnings as string[]) : [];
  const whole = encode(info);
  if (whole.length <= max || !all.length) return whole;
  const withWarnings = (warnings: string[]) => encode({ ...info, warnings });
  const more = (n: number) => `${n} more warnings are not shown.`;
  const kept: string[] = [];
  let size = withWarnings([more(all.length)]).length;
  for (const w of all) {
    size += encode(w).length + 3; // and an encoded comma
    if (size > max) break;
    kept.push(w);
  }
  return withWarnings([...kept, more(all.length - kept.length)]);
}

export class EssmanServer {
  readonly http: Server;
  private readonly sockets: WebSocketServer;
  private readonly rooms: Rooms;
  private readonly converter: Converter;
  /** Documents that are being created. */
  private readonly creating = new Set<string>();
  private readonly alive = new WeakSet<WebSocket>();
  /** The document of each connection. */
  private readonly documents = new WeakMap<WebSocket, string>();
  private readonly pings: NodeJS.Timeout;
  /** Connections that are being let in. `refuse`: something changed meanwhile. */
  private readonly accepting = new Set<{ id?: string; refuse?: HttpError; socket: Duplex }>();
  private closing = false;

  constructor(private readonly opts: EssmanServerOptions) {
    this.rooms = new Rooms(opts.store, opts.saveDelayMs);
    this.converter = new Converter(opts.converter);
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: opts.maxMessageBytes ?? 50 * 1024 * 1024 });
    this.http = createServer((req, res) => void this.answer(req, res));
    this.http.on("upgrade", (req, socket, head) => {
      socket.on("error", () => socket.destroy());
      this.accept(req, socket).then(
        ({ id, access }) => this.sockets.handleUpgrade(req, socket, head, (ws) => this.connected(ws, id, access)),
        (e) => {
          const status = e instanceof HttpError ? e.status : 500;
          if (status === 500) console.error(e);
          socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        },
      );
    });
    this.pings = setInterval(() => {
      for (const ws of this.sockets.clients) {
        if (!this.alive.has(ws)) ws.terminate();
        this.alive.delete(ws);
        ws.ping();
      }
    }, opts.pingMs ?? 30_000);
    this.pings.unref();
  }

  listen(port: number, host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(port, host, () => {
        this.http.off("error", reject);
        resolve((this.http.address() as { port: number }).port);
      });
    });
  }

  /**
   * Close the connections to a document. Clients connect again by themselves,
   * and `authorize` is asked again: call this when somebody loses access to it.
   * Nothing that they send from now on is used.
   */
  disconnect(documentId: string): void {
    for (const pending of this.accepting) if (pending.id === documentId) pending.refuse = new HttpError(503, "Connect again");
    for (const ws of this.sockets.clients) {
      if (this.documents.get(ws) !== documentId) continue;
      ws.close(4000, "Connect again");
      setTimeout(() => ws.terminate(), 1000).unref(); // does not wait for an answer
    }
  }

  /** Close every connection, and save what is open. Fails if a document could not be saved. */
  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.pings);
    this.converter.close();
    for (const ws of this.sockets.clients) ws.close(1001);
    const closed = new Promise<void>((resolve) => this.http.close(() => resolve()));
    this.http.closeIdleConnections();
    setTimeout(() => {
      for (const ws of this.sockets.clients) ws.terminate();
      for (const { socket } of this.accepting) socket.destroy();
      this.http.closeAllConnections();
    }, 1000).unref();
    await closed;
    await this.rooms.saveAll();
  }

  // -- connections -----------------------------------------------------------

  private async accept(req: IncomingMessage, socket: Duplex): Promise<{ id: string; access: Access }> {
    const pending: { id?: string; refuse?: HttpError; socket: Duplex } = { socket };
    this.accepting.add(pending);
    try {
      const accepted = await this.check(req, pending);
      if (pending.refuse) throw pending.refuse;
      if (this.closing) throw new HttpError(503, "The server is stopping");
      return accepted;
    } finally {
      this.accepting.delete(pending);
    }
  }

  private async check(req: IncomingMessage, pending: { id?: string }): Promise<{ id: string; access: Access }> {
    const url = urlOf(req);
    const id = /^\/collab\/([^/]+)$/.exec(url.pathname)?.[1];
    // Browsers let any page open a WebSocket, so the server has to look at the origin.
    if (!this.originAllowed(req)) throw new HttpError(403, "Origin not allowed");
    if (!id || !DOCUMENT_ID.test(id)) throw new HttpError(404, "Not found");
    pending.id = id;
    const access = await this.opts.authorize(req, id);
    if (!access) throw new HttpError(401, "Not allowed");
    if (!(await this.opts.store.exists(id))) throw new HttpError(404, "No such document");
    return { id, access };
  }

  private connected(ws: WebSocket, id: string, access: Access) {
    this.alive.add(ws);
    this.documents.set(ws, id);
    ws.on("pong", () => this.alive.add(ws));
    ws.on("error", () => ws.terminate());
    this.rooms.connect(id, ws, access).catch((e) => {
      console.error(`Could not open document ${id}:`, e);
      ws.close(1011);
    });
  }

  private originAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    return origin === undefined || (this.opts.allowedOrigins ?? []).includes(origin);
  }

  // -- requests --------------------------------------------------------------

  private async answer(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    try {
      if (!this.originAllowed(req)) throw new HttpError(403, "Origin not allowed");
      if (req.headers.origin) {
        res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Expose-Headers", "Essman-Info");
        if (req.method === "OPTIONS") {
          res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT");
          res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
          res.writeHead(204).end();
          return;
        }
      }
      await this.route(req, res);
    } catch (e) {
      const known = e instanceof HttpError || e instanceof ConversionError;
      if (!known) console.error(e);
      if (res.headersSent) return void res.destroy();
      // What is left of a refused upload is not read.
      if (!req.complete) res.setHeader("Connection", "close");
      res.writeHead(known ? e.status : 500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: known ? e.message : "The server failed." }));
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse) {
    const url = urlOf(req);
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /health") return this.reply(res, 200, "text/plain", "ok");

    if (route === "POST /convert/docx-to-pdf" || route === "POST /convert/pdf-to-docx") {
      if (!(await this.opts.authorize(req, null))) throw new HttpError(401, "Not allowed");
      const toPdf = url.pathname.endsWith("pdf");
      const ocr = url.searchParams.get("ocr") ?? "off";
      if (!["off", "auto", "always"].includes(ocr)) throw new HttpError(400, "ocr must be off, auto or always");
      const { output, info } = await this.converter.run(toPdf ? "docx-to-pdf" : "pdf-to-docx", this.file(req, toPdf ? "docx" : "pdf"), { ocr });
      return this.reply(res, 200, toPdf ? PDF : DOCX, output, { "Essman-Info": infoHeader(info) });
    }

    const id = /^\/documents\/([^/]+)$/.exec(url.pathname)?.[1];
    if (!id || !DOCUMENT_ID.test(id)) throw new HttpError(404, "Not found");
    const access = await this.opts.authorize(req, id);
    if (!access) throw new HttpError(401, "Not allowed");

    if (req.method === "PUT") {
      if (access !== "write") throw new HttpError(403, "This document may only be read");
      const taken = () => new HttpError(409, "The document exists already");
      if (this.creating.has(id) || (await this.opts.store.exists(id))) throw taken();
      if (this.creating.has(id)) throw taken(); // asked for at the same moment
      this.creating.add(id);
      try {
        const { output } = await this.converter.run("docx-to-ydoc", this.file(req, "docx"));
        await this.opts.store.save(id, output);
      } finally {
        this.creating.delete(id);
      }
      return this.reply(res, 201, "application/json", JSON.stringify({ id }));
    }

    if (req.method === "GET") {
      const format = url.searchParams.get("format") ?? "docx";
      if (format !== "docx" && format !== "pdf") throw new HttpError(400, "format must be docx or pdf");
      const state = await this.rooms.use(id, encodeStateAsUpdate);
      if (!state) throw new HttpError(404, "No such document");
      return this.reply(res, 200, format === "docx" ? DOCX : PDF, (await this.converter.run(`ydoc-to-${format}`, state)).output);
    }
    throw new HttpError(405, "Method not allowed");
  }

  private reply(res: ServerResponse, status: number, type: string, body: string | Uint8Array, headers: Record<string, string> = {}) {
    res.writeHead(status, { ...headers, "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  }

  /** Writes the file in the body of a request to a path, piece by piece. */
  private file(req: IncomingMessage, kind: "docx" | "pdf"): (path: string) => Promise<void> {
    const max = this.opts.maxFileBytes ?? 50 * 1024 * 1024;
    return async (path) => {
      const tooLarge = () => new HttpError(413, `The file is larger than ${Math.floor(max / 1024 / 1024)} MB`);
      if (Number(req.headers["content-length"] ?? 0) > max) throw tooLarge();
      const file = await open(path, "w");
      let start = Buffer.alloc(0);
      let size = 0;
      // A sender that stops would keep its place until Node gives up, after minutes.
      const idle = setTimeout(() => req.destroy(new HttpError(408, "The upload stopped")), this.opts.uploadIdleMs ?? 15_000);
      try {
        // Leaving the loop must not close the connection, or the sender never gets the answer.
        for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
          idle.refresh();
          size += chunk.length;
          if (size > max) throw tooLarge();
          if (start.length < 1024) start = Buffer.concat([start, chunk.subarray(0, 1024 - start.length)]);
          await file.writeFile(chunk);
        }
      } finally {
        clearTimeout(idle);
        await file.close();
      }
      const looksRight = kind === "docx" ? start.subarray(0, 2).toString("latin1") === "PK" : start.includes("%PDF-");
      if (!looksRight) throw new HttpError(415, kind === "docx" ? "Not a .docx file" : "Not a PDF file");
    };
  }
}
