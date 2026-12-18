/** Headless Chromium harness for layout tests (skips when no browser is found). */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import type { Browser, Page } from "playwright-core";

export function findChromium(): string | undefined {
  if (process.env.ESSMAN_CHROMIUM) return process.env.ESSMAN_CHROMIUM;
  const base = join(homedir(), ".cache/ms-playwright");
  if (!existsSync(base)) return undefined;
  const candidates: string[] = [];
  for (const d of readdirSync(base)) {
    if (d.startsWith("chromium_headless_shell-")) {
      for (const sub of readdirSync(join(base, d))) candidates.push(join(base, d, sub, "chrome-headless-shell"));
    } else if (d.startsWith("chromium-")) {
      candidates.push(join(base, d, "chrome-linux", "chrome"), join(base, d, "chrome-linux64", "chrome"));
    }
  }
  return candidates.find((c) => existsSync(c));
}

let bundle: Promise<string> | undefined;
export function testBundle(): Promise<string> {
  bundle ??= build({
    entryPoints: [join(__dirname, "entry.ts")],
    bundle: true,
    format: "iife",
    write: false,
    platform: "browser",
    target: "es2022",
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text);
  return bundle;
}

export async function launch(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  return chromium.launch({ executablePath: findChromium() });
}

export async function openPage(browser: Browser): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  (page as Page & { errors: string[] }).errors = errors;
  await page.setContent(`<!doctype html><html><body style="margin:0"><div id="m" style="height:900px"></div></body></html>`);
  await page.addScriptTag({ content: await testBundle() });
  return page;
}
