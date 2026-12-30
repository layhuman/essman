/** The built server, used by the client that hosts use (y-websocket), and over HTTP. */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { WebSocket as WsClient } from "ws";
import * as encoding from "lib0/encoding";
import { WebsocketProvider } from "y-websocket";
import { importDocx, readSharedDocument } from "@essman/editor";
import { buildDocx } from "../../../test/build-docx.js";
import { findChromium } from "../../../test/browser/harness.js";
import type { DocumentStore, EssmanServer, EssmanServerOptions } from "../src/server.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://app.example.com";
const chromium = findChromium();
const hasPoppler = spawnSync("pdftohtml", ["-v"]).status === 0;
const docx = (text: string) => buildDocx(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`);
const textOf = (bytes: Uint8Array) => importDocx(bytes).doc.textContent;

let built: typeof import("../src/server.js");
let folder: string;
beforeAll(async () => {
  execFileSync(process.execPath, ["build.mjs"], { cwd: root, stdio: "inherit" });
  built = (await import(join(root, "dist/server.js"))) as typeof built;
  folder = mkdtempSync(join(tmpdir(), "essman-server-test-"));
}, 60_000);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** Tokens: "write", "read", or nothing. */
async function start(options: Partial<EssmanServerOptions> = {}, dir = mkdtempSync(join(folder, "data-"))) {
  const server: EssmanServer = new built.EssmanServer({
    store: new built.FileStore(dir),
    authorize: (req) => {
      const token = req.headers.authorization?.slice(7) ?? new URL(req.url!, "http://x").searchParams.get("token");
      return token === "write" || token === "read" ? token : null;
    },
    allowedOrigins: [ORIGIN],
    saveDelayMs: 20,
    ...options,
    converter: { chromiumPath: chromium, ...options.converter },
  });
  const port = await server.listen(0, "127.0.0.1");
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await server.close();
  };
  cleanup.push(close);
  const url = `http://127.0.0.1:${port}`;
  const request = (path: string, init: RequestInit & { token?: string } = {}) =>
    fetch(url + path, { ...init, headers: { ...(init.token === "" ? {} : { Authorization: `Bearer ${init.token ?? "write"}` }), ...init.headers } });
  const put = (id: string, body: Uint8Array) => request(`/documents/${id}`, { method: "PUT", body: body as BodyInit });
  const get = async (path: string) => new Uint8Array(await (await request(path)).arrayBuffer());
  return { server, url, dir, close, request, put, get };
}

function join_(url: string, id: string, token = "write") {
  const ydoc = new Y.Doc();
  // Unlike a browser, the WebSocket of Node 22 does not report "close" when a connection is refused.
  const provider = new WebsocketProvider(url.replace("http", "ws") + "/collab", id, ydoc, { params: { token }, disableBc: true, WebSocketPolyfill: WsClient as unknown as typeof WebSocket });
  cleanup.push(() => provider.destroy());
  return { ydoc, provider, text: () => readSharedDocument(ydoc)?.doc.textContent };
}
const synced = (p: WebsocketProvider) => (p.synced ? Promise.resolve() : new Promise<void>((r) => p.once("sync", () => r())));
const until = async (ok: () => unknown, what = "condition") => {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${what}`);
};
const insert = (ydoc: Y.Doc, text: string) => ((ydoc.getXmlFragment("body").get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, text);

describe("shared documents", () => {
  it("creates one from a .docx, passes changes and cursors between people, and exports it as it is now", async () => {
    const s = await start();
    expect((await s.put("a", docx("Agreement"))).status).toBe(201);
    const [one, two] = [join_(s.url, "a"), join_(s.url, "a")];
    await Promise.all([synced(one.provider), synced(two.provider)]);
    expect(one.text()).toBe("Agreement");
    insert(one.ydoc, "The ");
    await until(() => two.text() === "The Agreement", "the change");
    insert(two.ydoc, "> ");
    await until(() => one.text() === "> The Agreement", "the change back");
    one.provider.awareness.setLocalStateField("user", { name: "One" });
    const seen = () => [...two.provider.awareness.getStates().values()].map((x) => x.user?.name);
    await until(() => seen().includes("One"), "the cursor");
    expect(textOf(await s.get("/documents/a"))).toBe("> The Agreement");
    one.provider.destroy();
    await until(() => !seen().includes("One"), "the cursor to go");
  }, 30_000);

  it("keeps documents over a restart, also changes made just before it", async () => {
    const s = await start({ saveDelayMs: 60_000 });
    await s.put("a", docx("Agreement"));
    const one = join_(s.url, "a");
    await synced(one.provider);
    insert(one.ydoc, "The ");
    await until(async () => textOf(await s.get("/documents/a")) === "The Agreement");
    await s.close();
    const again = await start({}, s.dir);
    expect(textOf(await again.get("/documents/a"))).toBe("The Agreement");
    expect(readdirSync(s.dir)).toEqual(["a.yjs"]);
  }, 30_000);

  it("tries again when a document cannot be saved, and does not drop it meanwhile", async () => {
    let state: Uint8Array | null = null;
    let failures = 0;
    const store: DocumentStore = {
      load: async () => state,
      exists: async () => state !== null,
      save: async (_, update) => {
        if (state && failures++ < 1) throw new Error("disk full (expected in this test)");
        state = update;
      },
    };
    const s = await start({ store });
    await s.put("a", docx("Agreement"));
    const one = join_(s.url, "a");
    await synced(one.provider);
    insert(one.ydoc, "The ");
    await until(() => failures === 1);
    one.provider.destroy();
    expect(textOf(await s.get("/documents/a"))).toBe("The Agreement");
    await s.close(); // saves again
    const kept = new Y.Doc();
    Y.applyUpdate(kept, state!);
    expect(readSharedDocument(kept)!.doc.textContent).toBe("The Agreement");
  }, 30_000);

  it("keeps the edits of somebody who opens a document just as somebody else is done with it", async () => {
    const s = await start();
    const before: Record<string, (id: string) => unknown> = {
      export: (id) => s.get(`/documents/${id}`),
      // Such as a page that is reloaded at once.
      connection: (id) => {
        const ws = new WebSocket(`${s.url.replace("http", "ws")}/collab/${id}?token=write`);
        ws.onopen = () => ws.close();
      },
    };
    await Promise.all(
      Object.entries(before).flatMap(([what, first]) =>
        [0, 1, 2, 3].map(async (i) => {
          const id = `${what}-${i}`;
          await s.put(id, docx("Agreement"));
          void first(id);
          const [one, two] = [join_(s.url, id), join_(s.url, id)];
          await Promise.all([synced(one.provider), synced(two.provider)]);
          insert(one.ydoc, "The ");
          await until(() => two.text() === "The Agreement", `the change (${id})`);
          await until(async () => textOf(await s.get(`/documents/${id}`)) === "The Agreement", `the export (${id})`);
        }),
      ),
    );
  }, 60_000);

  it("closes a document only when nobody waits for it", async () => {
    // Every step in a fixed order: one is done with the document while another is still being let in.
    const { Rooms } = await import("../src/rooms.js");
    let state = Y.encodeStateAsUpdate(new Y.Doc());
    const rooms = new Rooms({ load: async () => state, save: async (_, s) => void (state = s), exists: async () => true }, 5);
    const docs = await Promise.all([1, 2, 3].map(() => rooms.use("a", (d) => d)));
    expect(new Set(docs).size).toBe(1);
    const edits = [1, 2, 3].map((i) => rooms.use("a", (d) => void d.getMap("m").set(String(i), i)));
    await Promise.all(edits);
    await rooms.saveAll();
    const kept = new Y.Doc();
    Y.applyUpdate(kept, state);
    expect(kept.getMap("m").toJSON()).toEqual({ 1: 1, 2: 2, 3: 3 });
  });

  it("says so when it stops and a document cannot be saved", async () => {
    let state: Uint8Array | null = null;
    let saves = 0;
    const store: DocumentStore = {
      load: async () => state,
      exists: async () => state !== null,
      save: async (_, update) => {
        if (saves++) throw new Error("disk full (expected in this test)");
        state = update;
      },
    };
    const s = await start({ store, saveDelayMs: 60_000 });
    await s.put("a", docx("Agreement"));
    const one = join_(s.url, "a");
    await synced(one.provider);
    insert(one.ydoc, "The ");
    await until(async () => textOf(await s.get("/documents/a")) === "The Agreement");
    await expect(s.close()).rejects.toThrow(/could not be saved: a$/);
    expect(saves).toBeGreaterThan(3);
  }, 30_000);

  it("removes the cursor of somebody who leaves after connecting again", async () => {
    const s = await start();
    await s.put("a", docx("Agreement"));
    const [one, two] = [join_(s.url, "a"), join_(s.url, "a")];
    await Promise.all([synced(one.provider), synced(two.provider)]);
    const seen = () => [...two.provider.awareness.getStates().values()].some((x) => x.user?.name === "One");
    one.provider.awareness.setLocalStateField("user", { name: "One" });
    await until(seen, "the cursor");
    one.provider.disconnect();
    await until(() => !seen(), "the cursor to go");
    one.provider.connect();
    one.provider.awareness.setLocalStateField("user", { name: "One" });
    await until(seen, "the cursor again");
    // Gone without a word, as when a laptop is closed.
    (one.provider.ws as unknown as WebSocket).onclose = null;
    one.provider.shouldConnect = false;
    one.provider.ws!.close();
    await until(() => !seen(), "the cursor to go again");
  }, 30_000);

  it("asks again who may open a document after disconnect()", async () => {
    let allowed = true;
    const s = await start({ authorize: (req) => (allowed || !req.url!.startsWith("/collab") ? "write" : null) });
    await s.put("a", docx("Agreement"));
    const one = join_(s.url, "a");
    await synced(one.provider);
    s.server.disconnect("other");
    allowed = false;
    await new Promise((r) => setTimeout(r, 50));
    expect(one.provider.wsconnected).toBe(true);
    s.server.disconnect("a");
    await until(() => !one.provider.wsconnected);
    await new Promise((r) => setTimeout(r, 300)); // it tries again meanwhile
    expect(one.provider.wsconnected).toBe(false);
    allowed = true;
    await until(() => one.provider.wsconnected, "the connection after access is back");
    // Somebody who does not go is not heard any more, and is cut off.
    const ws = one.provider.ws as unknown as WsClient;
    s.server.disconnect("a");
    const sync = Y.encodeStateAsUpdate(((): Y.Doc => { const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(one.ydoc)); insert(d, "Forged "); return d; })());
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, 0);
    encoding.writeVarUint(message, 2);
    encoding.writeVarUint8Array(message, sync);
    ws.send(encoding.toUint8Array(message));
    await until(() => ws.readyState === WsClient.CLOSED);
    expect(textOf(await s.get("/documents/a"))).toBe("Agreement");
  }, 30_000);

  it("refuses connections that were being let in when it stops, or when access changes", async () => {
    let waiting: (() => void)[] = [];
    const s = await start({ authorize: (req) => (req.url!.startsWith("/collab") ? new Promise((r) => waiting.push(() => r("write"))) : "write") });
    await s.put("a", docx("Agreement"));
    const connect = () => {
      const ws = new WsClient(`${s.url.replace("http", "ws")}/collab/a`);
      return new Promise((r) => (ws.on("open", () => r("open")), ws.on("error", (e) => r(e.message))));
    };
    const changed = connect();
    await until(() => waiting.length);
    s.server.disconnect("a");
    waiting.splice(0).forEach((go) => go());
    expect(await changed).toContain("503");
    const [late, never] = [connect(), connect()];
    await until(() => waiting.length === 2);
    const closed = s.close();
    waiting[0]!(); // the other one never gets an answer
    expect([await late, await never]).not.toContain("open");
    await closed;
  }, 15_000);

  it("lets somebody who may only read see changes, and drops theirs", async () => {
    const s = await start();
    await s.put("a", docx("Agreement"));
    const [reader, writer] = [join_(s.url, "a", "read"), join_(s.url, "a")];
    await Promise.all([synced(reader.provider), synced(writer.provider)]);
    insert(reader.ydoc, "Forged ");
    insert(writer.ydoc, "The ");
    await until(() => reader.text()?.includes("The "));
    expect(textOf(await s.get("/documents/a"))).toBe("The Agreement");
    expect(writer.text()).toBe("The Agreement");
    expect((await s.request("/documents/b", { method: "PUT", token: "read", body: docx("x") as BodyInit })).status).toBe(403);
  }, 30_000);

  it("creates a document once, also when two ask at the same moment", async () => {
    const s = await start();
    const statuses = (await Promise.all([s.put("a", docx("First")), s.put("a", docx("Second"))])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect((await s.put("a", docx("Third"))).status).toBe(409);
    expect(["First", "Second"]).toContain(textOf(await s.get("/documents/a")));
  }, 30_000);

  /** The status with which a connection is refused, or "open". */
  const connect = (url: string, headers: Record<string, string> = {}) => {
    const out = execFileSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "2", "-H", "Connection: Upgrade", "-H", "Upgrade: websocket", "-H", "Sec-WebSocket-Version: 13", "-H", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...Object.entries(headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`]), url], { encoding: "utf8" });
    return Number(out);
  };
  it("refuses connections without access, from other sites, and to documents that do not exist", async () => {
    // The server runs in this process, and curl blocks it: so it runs in another one here.
    const child = await cli({ ESSMAN_SERVER_TOKEN: "secret", ESSMAN_SERVER_ORIGINS: ORIGIN });
    const made = await fetch(`${child.url}/documents/a`, { method: "PUT", headers: { Authorization: "Bearer secret" }, body: docx("x") as BodyInit });
    expect(made.status).toBe(201);
    expect(connect(`${child.url}/collab/a`)).toBe(401);
    expect(connect(`${child.url}/collab/a?token=wrong`)).toBe(401);
    expect(connect(`${child.url}/collab/a?token=secret`, { Origin: "https://evil.example" })).toBe(403);
    expect(connect(`${child.url}/collab/none?token=secret`)).toBe(404);
    expect(connect(`${child.url}/collab/..%2Fa?token=secret`)).toBe(404);
  }, 30_000);

  it("survives messages that are not of the protocol", async () => {
    const s = await start();
    await s.put("a", docx("Agreement"));
    for (const bytes of [[], [0], [0, 2, 200], [1, 5, 1], [0, 9], [9]]) {
      const ws = new WebSocket(`${s.url.replace("http", "ws")}/collab/a?token=write`);
      await new Promise((r) => (ws.onopen = r));
      ws.send(Uint8Array.from(bytes));
      ws.close();
    }
    const one = join_(s.url, "a");
    await synced(one.provider);
    expect(one.text()).toBe("Agreement");
  }, 30_000);
});

describe("requests", () => {
  it("need access, and pages only from allowed origins", async () => {
    const s = await start();
    expect((await s.request("/health", { token: "" })).status).toBe(200);
    expect((await s.request("/documents/a", { token: "" })).status).toBe(401);
    expect((await s.request("/convert/docx-to-pdf", { method: "POST", token: "", body: "x" })).status).toBe(401);
    expect((await s.request("/health", { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    const preflight = await s.request("/documents/a", { method: "OPTIONS", token: "", headers: { Origin: ORIGIN } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect((await s.request("/documents/none")).status).toBe(404);
    expect((await s.request("/documents/a%2Fb")).status).toBe(404);
    expect((await s.request("/documents/a", { method: "DELETE" })).status).toBe(405);
    expect((await fetch(`${s.url}//`)).status).toBe(400);
  });

  it("refuse files that are too large or of another kind, and say what is wrong with a broken one", async () => {
    const s = await start({ maxFileBytes: 1000 });
    expect((await s.put("a", new Uint8Array(1001))).status).toBe(413);
    // Without a length, it is counted while it arrives.
    let left = 5;
    const stream = new ReadableStream({
      pull: async (c) => {
        await new Promise((r) => setTimeout(r, 20));
        if (left-- > 0) c.enqueue(new Uint8Array(600));
        else c.close();
      },
    });
    expect((await s.request("/documents/a", { method: "PUT", body: stream, duplex: "half" } as RequestInit)).status).toBe(413);
    expect((await s.put("a", new TextEncoder().encode("hello"))).status).toBe(415);
    const broken = await s.put("a", new TextEncoder().encode("PK broken"));
    expect(broken.status).toBe(422);
    expect(((await broken.json()) as { error: string }).error).toBe("The file is damaged, or is not a Word document (.docx).");
    expect((await s.request("/documents/a")).status).toBe(404);
  }, 30_000);
});

describe("conversions", () => {
  it.skipIf(!chromium || !hasPoppler)("turn a .docx into a PDF and back", async () => {
    const s = await start();
    const pdf = await s.request("/convert/docx-to-pdf", { method: "POST", body: docx("A sentence that is long enough to be read back.") as BodyInit });
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(JSON.parse(decodeURIComponent(pdf.headers.get("essman-info")!))).toEqual({ pages: 1 });
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    const back = await s.request("/convert/pdf-to-docx", { method: "POST", body: bytes as BodyInit });
    expect(textOf(new Uint8Array(await back.arrayBuffer()))).toBe("A sentence that is long enough to be read back.");
    expect(JSON.parse(decodeURIComponent(back.headers.get("essman-info")!))).toMatchObject({ pages: 1, picturePages: [], ocrPages: [], warnings: [] });
    expect((await s.request("/convert/pdf-to-docx?ocr=please", { method: "POST", body: bytes as BodyInit })).status).toBe(400);
    await s.put("a", docx("Shared"));
    expect(Buffer.from((await s.get("/documents/a?format=pdf")).slice(0, 5)).toString()).toBe("%PDF-");
  }, 60_000);

  it("end when they take too long or use too much memory, and leave the server and the next one alone", async () => {
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith("essman-convert-"));
    const slow = await start({ converter: { timeoutMs: 50 } });
    const late = await slow.put("a", docx("x"));
    expect([late.status, ((await late.json()) as { error: string }).error]).toEqual([422, "The conversion took too long."]);
    const small = await start({ converter: { memoryMb: 32 } });
    const big = buildDocx(`<w:p><w:r><w:t>${"word ".repeat(20)}</w:t></w:r></w:p>`.repeat(60_000));
    const full = await small.put("a", big);
    expect([full.status, ((await full.json()) as { error: string }).error]).toEqual([422, "The file could not be converted."]);
    expect((await small.request("/health")).status).toBe(200);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith("essman-convert-") && !before.includes(f))).toEqual([]);
  }, 60_000);

  it("say what is wrong without the details of the server, and tell its faults from those of the file", async () => {
    // A stand-in that fails as the real one does with a damaged file.
    const bin = mkdtempSync(join(folder, "bin-"));
    const tool = (name: string, script: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    tool("pdftohtml", 'echo "Syntax Error: no trailer in $0" >&2; exit 1');
    const path = process.env.PATH;
    const pdf = new TextEncoder().encode("%PDF-1.4 this is not one");
    const post = async (what: string, body: Uint8Array, s: Awaited<ReturnType<typeof start>>) => {
      const res = await s.request(`/convert/${what}`, { method: "POST", body: body as BodyInit });
      return [res.status, ((await res.json()) as { error: string }).error];
    };
    try {
      process.env.PATH = `${bin}:${path}`;
      const s = await start({ converter: { chromiumPath: "/home/somebody/no-chromium" } });
      expect(await post("pdf-to-docx", pdf, s)).toEqual([422, "The file is damaged, or is not a PDF that can be read."]);
      expect(await post("docx-to-pdf", docx("x"), s)).toEqual([500, "The conversion failed."]);
      expect(await post("docx-to-pdf", new TextEncoder().encode("PK broken"), s)).toEqual([422, "The file is damaged, or is not a Word document (.docx)."]);
      process.env.PATH = mkdtempSync(join(folder, "empty-"));
      expect(await post("pdf-to-docx", pdf, s)).toEqual([501, "This server is not set up for this conversion."]);
      // Many warnings: the header stays complete JSON.
      const pages = Array.from({ length: 150 }, (_, i) => `<page number="${i + 1}" position="absolute" top="0" left="0" height="792" width="612"></page>`).join("");
      tool("pdftohtml", `echo '<?xml version="1.0"?><pdf2xml>${pages}</pdf2xml>'`);
      tool("pdfimages", `echo 'page num type width height color comp bpc enc interp object ID x-ppi y-ppi size ratio'; echo '---'; i=1; while [ $i -le 150 ]; do echo "$i 0 image 1700 2200 rgb 3 8 jpeg no 5 0 200 200 9K 1%"; i=$((i+1)); done`);
      tool("pdftoppm", 'echo "cannot draw this page, for a reason that takes a whole sentence" >&2; exit 1');
      process.env.PATH = `${bin}:${path}`;
      const res = await s.request("/convert/pdf-to-docx", { method: "POST", body: pdf as BodyInit });
      expect(res.status).toBe(200);
      const header = res.headers.get("essman-info")!;
      expect(header.length).toBeLessThanOrEqual(8000);
      const { warnings } = JSON.parse(decodeURIComponent(header)) as { warnings: string[] };
      expect(warnings.length).toBeGreaterThan(5);
      expect(warnings.at(-1)).toMatch(/^\d+ more warnings are not shown\.$/);
      expect(warnings.join()).not.toContain("essman-convert-");
    } finally {
      process.env.PATH = path;
    }
  }, 60_000);

  it("refuse a crowd of uploads before they are read", async () => {
    const s = await start({ converter: { maxUploads: 2 }, uploadIdleMs: 1500 });
    await s.put("shared", docx("Shared"));
    const ends: (() => void)[] = [];
    const slow = () => new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode("PK")), void ends.push(() => c.close())) });
    const send = (id: string, body: BodyInit) => s.request(`/documents/${id}`, { method: "PUT", body, duplex: "half" } as RequestInit);
    const open = [send("a", slow()), send("b", slow())];
    await new Promise((r) => setTimeout(r, 200));
    expect((await send("c", docx("c") as BodyInit)).status).toBe(503);
    // Exports do not wait for slow senders.
    expect(textOf(await s.get("/documents/shared"))).toBe("Shared");
    for (const end of ends) end();
    expect((await Promise.all(open)).map((r) => r.status)).toEqual([422, 422]);
    expect((await send("c", docx("c") as BodyInit)).status).toBe(201);
    // Senders that stop lose their place.
    const stalled = [send("d", slow()), send("e", slow())].map((r) => r.then((x) => x.status, () => "closed"));
    for (const status of await Promise.all(stalled)) expect(["closed", 408]).toContain(status);
    await until(async () => (await send("d", docx("d") as BodyInit)).status === 201, "the place and the name to be free");
  }, 30_000);

  it("wait for their turn, up to a limit", async () => {
    const s = await start({ converter: { concurrency: 1, maxQueue: 1 } });
    const statuses = (await Promise.all(["a", "b", "c"].map((id) => s.put(id, docx(id))))).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 201, 503]);
    expect((await s.put("d", docx("d"))).status).toBe(201);
  }, 30_000);
});

/** The server as `pnpm --filter server start` runs it. */
async function cli(env: Record<string, string>): Promise<{ url: string; child: ChildProcess; dir: string }> {
  const dir = env.ESSMAN_SERVER_DATA ?? mkdtempSync(join(folder, "cli-"));
  const child = spawn(process.execPath, [join(root, "dist/main.js")], { env: { PATH: process.env.PATH, ESSMAN_SERVER_PORT: "0", ESSMAN_SERVER_DATA: dir, ...env }, stdio: ["ignore", "pipe", "inherit"] });
  cleanup.push(() => child.kill("SIGKILL"));
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout!.on("data", (d: Buffer) => /(http:\S+)/.exec(d.toString())?.[1] && resolve(/(http:\S+)/.exec(d.toString())![1]!));
    child.on("exit", (code) => reject(new Error(`ended with ${code}`)));
  });
  return { url, child, dir };
}

describe("the command", () => {
  it("does not listen beyond this computer without a token", () => {
    const run = spawnSync(process.execPath, [join(root, "dist/main.js")], { env: { PATH: process.env.PATH, ESSMAN_SERVER_HOST: "0.0.0.0", ESSMAN_SERVER_PORT: "0" }, encoding: "utf8", timeout: 10_000 });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ESSMAN_SERVER_TOKEN");
  });

  it("saves what is open when it is stopped", async () => {
    const first = await cli({});
    await fetch(`${first.url}/documents/a`, { method: "PUT", body: docx("Agreement") as BodyInit });
    const one = join_(first.url, "a");
    await synced(one.provider);
    insert(one.ydoc, "The ");
    await until(async () => textOf(new Uint8Array(await (await fetch(`${first.url}/documents/a`)).arrayBuffer())) === "The Agreement");
    const ended = new Promise((r) => first.child.once("exit", r));
    first.child.kill("SIGTERM");
    expect(await ended).toBe(0);
    const second = await cli({ ESSMAN_SERVER_DATA: first.dir });
    expect(textOf(new Uint8Array(await (await fetch(`${second.url}/documents/a`)).arrayBuffer()))).toBe("The Agreement");
  }, 30_000);
});
