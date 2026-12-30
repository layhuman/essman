/**
 * Conversions, each in a process of its own (ADR-0005): the files are
 * untrusted, and one that uses up the memory must not take the server with it.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What the process can do. A "ydoc" is the state of a shared document, as a Yjs update. */
export type Job = "docx-to-pdf" | "pdf-to-docx" | "docx-to-ydoc" | "ydoc-to-docx" | "ydoc-to-pdf";

export interface ConverterOptions {
  /** Conversions at one time. Default 2. */
  concurrency?: number;
  /** Conversions that may wait for their turn; more are refused. Default 20. */
  maxQueue?: number;
  /** Files that may be received at one time; more are refused. Default 10. */
  maxUploads?: number;
  /** Time for one conversion, in milliseconds. Default 120 000. */
  timeoutMs?: number;
  /** Memory of the process for JavaScript data, in megabytes. Default 1536. Chromium, Poppler and Tesseract are not limited by it: see docs/embedding.md. */
  memoryMb?: number;
  /** Largest result, in bytes. Default 200 MB. */
  maxOutputBytes?: number;
  /** Path to a Chromium. Default: the one that Playwright installed. */
  chromiumPath?: string;
}

/** An error whose message may be shown to the person who sent the file. */
export class ConversionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface JobResult {
  output: Uint8Array;
  /** What the job reports, such as `warnings`. */
  info: Record<string, unknown>;
}

/** What the process writes to result.json. `error` may be shown to the sender; `log` is for the server's log only. */
export type WorkerResult = { info?: Record<string, unknown> } | { error: string; status: number; log?: string };

const WORKER = fileURLToPath(new URL("./convert-worker.js", import.meta.url));

export class Converter {
  private running = 0;
  /** Conversions that run or wait. */
  private admitted = 0;
  /** Files that are being received. They do not count as waiting, or slow ones would keep others from exporting. */
  private uploads = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly stops = new Set<() => void>();
  private closed = false;

  constructor(private readonly opts: ConverterOptions = {}) {}

  /** `input` is the data, or writes it to a path: files that wait for their turn are on disk, not in memory. */
  async run(job: Job, input: Uint8Array | ((path: string) => Promise<void>), options: Record<string, unknown> = {}): Promise<JobResult> {
    this.refuseIfClosed();
    this.refuseIfFull(); // before a file is read for nothing
    const dir = await mkdtemp(join(tmpdir(), "essman-convert-"));
    let admitted = false;
    try {
      const path = join(dir, "input");
      if (typeof input === "function") await this.receive(() => input(path));
      else await writeFile(path, input);
      this.refuseIfFull();
      this.admitted++;
      admitted = true;
      await this.turn();
      try {
        this.refuseIfClosed();
        await this.spawn(job, dir, options);
      } finally {
        this.release();
      }
      const result = JSON.parse(await readFile(join(dir, "result.json"), "utf8")) as WorkerResult;
      if ("error" in result) {
        if (result.log) console.error(`Conversion ${job} failed: ${result.log}`);
        throw new ConversionError(result.error, result.status);
      }
      if ((await stat(join(dir, "output"))).size > (this.opts.maxOutputBytes ?? 200 * 1024 * 1024)) throw new ConversionError("The converted file is too large.", 422);
      return { output: new Uint8Array(await readFile(join(dir, "output"))), info: result.info ?? {} };
    } finally {
      if (admitted) this.admitted--;
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async receive(read: () => Promise<void>) {
    if (this.uploads >= (this.opts.maxUploads ?? 10)) throw new ConversionError("Too many files at the moment. Try again later.", 503);
    this.uploads++;
    try {
      await read();
    } finally {
      this.uploads--;
    }
  }

  private refuseIfFull() {
    if (this.admitted >= (this.opts.concurrency ?? 2) + (this.opts.maxQueue ?? 20)) throw new ConversionError("Too many conversions at the moment. Try again later.", 503);
  }

  private refuseIfClosed() {
    if (this.closed) throw new ConversionError("The server is stopping.", 503);
  }

  private async turn(): Promise<void> {
    if (this.running < (this.opts.concurrency ?? 2)) this.running++;
    else await new Promise<void>((resolve) => this.waiting.push(resolve)); // the one that ends hands its place on
  }

  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }

  private spawn(job: Job, dir: string, options: Record<string, unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [`--max-old-space-size=${this.opts.memoryMb ?? 1536}`, WORKER, job, dir, JSON.stringify({ ...options, chromiumPath: this.opts.chromiumPath })], {
        // Only what the programs need to run: none of the server's secrets.
        env: Object.fromEntries(["PATH", "HOME", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "TESSDATA_PREFIX"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
        // Temporary files of the programs go into the folder that is removed afterwards.
        cwd: dir,
        stdio: ["ignore", "ignore", "pipe"],
        // A group of its own, so that the programs it starts are stopped with it.
        detached: true,
      });
      let stderr = "";
      child.stderr!.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
      const kill = (signal: NodeJS.Signals) => {
        try {
          process.kill(-child.pid!, signal);
        } catch {
          // It has ended already.
        }
      };
      let why: ConversionError | undefined;
      const stop = (reason: ConversionError) => {
        why ??= reason;
        kill("SIGTERM"); // lets Playwright close its browser
        setTimeout(() => kill("SIGKILL"), 2000).unref();
      };
      const onClose = () => stop(new ConversionError("The server is stopping.", 503));
      this.stops.add(onClose);
      const timer = setTimeout(() => stop(new ConversionError("The conversion took too long.", 422)), this.opts.timeoutMs ?? 120_000);
      const done = () => {
        clearTimeout(timer);
        this.stops.delete(onClose);
        kill("SIGKILL"); // whatever it left behind
      };
      child.on("error", (e) => {
        done();
        reject(e);
      });
      child.on("exit", (code) => {
        done();
        if (why) return reject(why);
        if (code === 0) return resolve();
        // Out of memory, or a crash. The details are for the log, not for the sender.
        console.error(`Conversion ${job} ended with ${code ?? "a signal"}: ${stderr.split("\n").find((l) => /error/i.test(l)) ?? ""}`);
        reject(new ConversionError("The file could not be converted.", 422));
      });
    });
  }

  /** Stop what is running and refuse the rest. */
  close() {
    this.closed = true;
    for (const next of this.waiting.splice(0)) next();
    for (const stop of [...this.stops]) stop();
  }
}
