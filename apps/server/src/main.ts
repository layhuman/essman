/** Starts the server from environment variables: see docs/embedding.md. */
import { timingSafeEqual, createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { EssmanServer, FileStore } from "./server.js";

const env = process.env;
const token = env.ESSMAN_SERVER_TOKEN;
const host = env.ESSMAN_SERVER_HOST ?? "127.0.0.1";
const LOOPBACK = ["127.0.0.1", "::1", "localhost"];

if (!token && !LOOPBACK.includes(host)) {
  console.error("Set ESSMAN_SERVER_TOKEN: without it, anybody who reaches this address could read and change every document.");
  process.exit(1);
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** One token for everything. A real host looks up who it is and what they may do with this document. */
function authorize(req: IncomingMessage): "write" | null {
  if (!token) {
    // Another site can make its own name point here (DNS rebinding); its requests carry that name.
    const name = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    return LOOPBACK.includes(name) ? "write" : null;
  }
  // A browser cannot send headers with a WebSocket, so the token may be in the address too.
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? new URL(req.url ?? "/", "http://server").searchParams.get("token");
  return given && timingSafeEqual(digest(given), digest(token)) ? "write" : null;
}

const server = new EssmanServer({
  store: new FileStore(env.ESSMAN_SERVER_DATA ?? "data"),
  authorize,
  allowedOrigins: (env.ESSMAN_SERVER_ORIGINS ?? "http://localhost:5173").split(",").map((o) => o.trim()).filter(Boolean),
  converter: { chromiumPath: env.ESSMAN_CHROMIUM },
});
const port = await server.listen(Number(env.ESSMAN_SERVER_PORT ?? 8787), host);
console.log(`essman server on http://${host.includes(":") ? `[${host}]` : host}:${port}`);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close().then(() => process.exit(0), (e) => {
      console.error(e);
      process.exit(1);
    });
  });
}
