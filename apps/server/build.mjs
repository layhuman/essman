// Bundles the server, and the process that converts files, into dist/.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const common = { absWorkingDir: here, bundle: true, logLevel: "warning", outdir: "dist" };

await build({
  ...common,
  entryPoints: ["src/main.ts", "src/server.ts", "src/convert-worker.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  // yjs must be loaded once, and playwright-core finds its files next to itself.
  external: ["ws", "yjs", "y-protocols", "lib0", "playwright-core", "esbuild"],
});
// The page that @essman/pdf renders documents in; it looks for it next to itself.
await build({ ...common, entryPoints: { "renderer.global": "../../packages/pdf/src/renderer.ts" }, format: "iife", platform: "browser", target: "es2022" });
