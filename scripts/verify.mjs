import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_TIMEOUT_MINUTES = 10;
export const DEFAULT_CONCURRENCY = 4;
const FAILURE_TAIL_LINES = 60;
const IGNORED_DIRECTORIES = new Set([
  ".git",
  "dist",
  "node_modules",
]);
const SKILLS_DIR = ".agents/skills";
const WRAPPERS_DIR = ".claude/skills";
const BUILD_ENTRY = "src/index.ts";
const BUILD_OUTPUTS = ["dist/index.js", "dist/index.d.ts"];
const BROWSER_OUTPUTS = { pdf: ["dist/renderer.global.js"] };
const SHARED_PACKAGE = /^(@essman\/|react$)/;
const LICENSE_FILES = ["LICENSE-MIT", "LICENSE-APACHE"];
const NOTICES_FILE = "THIRD-PARTY-NOTICES.md";

const pnpm = (...args) => ({ commands: [["pnpm", ...args]] });
const vitest = (...paths) => pnpm("exec", "vitest", "run", ...paths);

// Each area is an independent check, so the gate can run them side by side.
export const AREAS = [
  {
    id: "core",
    paths: ["packages/ooxml/**", "packages/model/**", "packages/docx/**"],
    checks: [],
    dependents: ["typecheck", "roundtrip", "editor", "layout", "pdf", "react", "playground", "server"],
  },
  {
    id: "engine",
    paths: ["packages/editor/**"],
    checks: [],
    dependents: ["typecheck", "roundtrip", "editor", "layout", "pdf", "react", "playground", "server"],
  },
  {
    id: "test-support",
    paths: ["fixtures/**", "test/build-docx.ts", "test/canonical.ts", "test/pdf-words.ts", "test/browser/**"],
    checks: [],
    dependents: ["typecheck", "roundtrip", "editor", "layout", "pdf", "react", "playground", "server"],
  },
  {
    id: "typecheck",
    paths: ["packages/**", "apps/**", "test/**", "fixtures/**"],
    checks: [{ id: "tsc", ...pnpm("typecheck") }],
    dependents: [],
  },
  {
    id: "build",
    paths: ["packages/**"],
    checks: [{ id: "packages", ...pnpm("build"), verify: () => buildProblems() }],
    dependents: [],
  },
  {
    id: "roundtrip",
    paths: ["test/roundtrip.test.ts"],
    checks: ["1/3", "2/3", "3/3"].map((part) => ({
      id: `part ${part}`,
      ...vitest("test/roundtrip.test.ts"),
      env: { ESSMAN_CORPUS_PART: part },
    })),
    dependents: [],
  },
  {
    id: "editor",
    paths: ["test/editor.test.ts", "test/anchor.test.ts"],
    checks: [{ id: "vitest", ...vitest("test/editor.test.ts", "test/anchor.test.ts") }],
    dependents: [],
  },
  {
    id: "layout",
    paths: ["test/browser/**"],
    checks: [{ id: "vitest", ...vitest("test/browser") }],
    dependents: [],
  },
  {
    id: "pdf",
    paths: ["packages/pdf/**", "test/pdf.test.ts", "test/pdf-words.ts"],
    checks: [{ id: "vitest", ...vitest("test/pdf.test.ts") }],
    dependents: ["server"],
  },
  {
    id: "react",
    paths: ["packages/react/**"],
    checks: [{ id: "vitest", ...vitest("packages/react/test") }],
    dependents: ["playground"],
  },
  {
    id: "playground",
    paths: ["apps/playground/**"],
    checks: [{ id: "build", ...pnpm("--filter", "playground", "build") }],
    dependents: [],
  },
  {
    id: "server",
    paths: ["apps/server/**"],
    checks: [{ id: "vitest", ...vitest("apps/server/test") }],
    dependents: [],
  },
  { id: "tooling", paths: ["scripts/**"], checks: [], dependents: [] },
  {
    id: "agent-config",
    paths: [".agents/**", ".claude/**", "AGENTS.md", "CLAUDE.md"],
    checks: [{ id: "links-and-wrappers", run: () => agentConfigOutcome() }],
    dependents: [],
    markdown: true,
  },
  { id: "docs", paths: ["docs/**", "**/*.md"], checks: [], dependents: [], markdown: true },
  {
    id: "workspace",
    paths: [
      ".github/workflows/**",
      "package.json",
      "packages/*/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.json",
      "vitest.config.ts",
    ],
    checks: [],
    dependents: [],
    selectAll: true,
  },
];

const SENSITIVE_FILE_RULES = [
  {
    reason: "private document (fixtures/private is local only; tests use synthetic documents)",
    test: (file) => file.startsWith("fixtures/private/") && file !== "fixtures/private/README.md",
  },
  {
    reason: "document file (build test documents in code, see test/build-docx.ts)",
    test: (file) => /\.(docx?|dotx|pdf)$/i.test(file),
  },
  { reason: "shared document of the reference server", test: (file) => file.endsWith(".yjs") },
  {
    reason: "compiled output next to its source",
    test: (file) => /^(packages|apps)\/[^/]+\/src\/.+\.(js|jsx|d\.ts)(\.map)?$/.test(file),
  },
  {
    reason: "env file (only .env.example, .env.sample and .env.*.sample may be committed)",
    test: (file) => {
      const name = path.posix.basename(file);
      return /^\.env(\..+)?$/.test(name) && !/^\.env\.(example|sample|.+\.sample)$/.test(name);
    },
  },
  { reason: "terraform state", test: (file) => /\.tfstate(\.|$)/.test(file) },
  { reason: "terraform plan", test: (file) => file.endsWith(".tfplan") },
  { reason: "terraform variables", test: (file) => file.endsWith(".tfvars") },
  { reason: "private key", test: (file) => file.endsWith(".pem") },
  { reason: "secrets file", test: (file) => /secrets/i.test(path.posix.basename(file)) },
];

class UsageError extends Error {}

const toPosix = (value) => value.split(path.sep).join("/");

export function globToRegExp(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char !== "*") {
      source += char.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    } else if (glob[index + 1] === "*") {
      source += ".*";
      index += glob[index + 2] === "/" ? 2 : 1;
    } else {
      source += "[^/]*";
    }
  }
  return new RegExp(`^${source}$`);
}

const matchesAny = (file, globs) => globs.some((glob) => globToRegExp(glob).test(file));

const selects = (file, area) => {
  if (!matchesAny(file, area.paths)) return false;
  return !file.endsWith(".md") || area.markdown === true || area.selectAll === true;
};

const orderedIds = (ids, areas) => areas.map((area) => area.id).filter((id) => ids.includes(id));

export function resolveAreas(changed, areas = AREAS) {
  const files = changed.map(toPosix);
  const hitsPerFile = files.map((file) => areas.filter((area) => selects(file, area)));
  if (hitsPerFile.some((hits) => hits.some((area) => area.selectAll))) {
    return { areas: areas.map((area) => area.id), unmapped: [] };
  }
  const hitIds = new Set(hitsPerFile.flat().map((area) => area.id));
  const unmapped = files.filter((_, index) => hitsPerFile[index].length === 0);
  return { areas: orderedIds([...hitIds], areas), unmapped };
}

export function expandDependents(areaIds, areas = AREAS) {
  const dependentsOf = new Map(areas.map((area) => [area.id, area.dependents ?? []]));
  const reached = new Set();
  const queue = [...areaIds];
  while (queue.length > 0) {
    const id = queue.shift();
    if (reached.has(id)) continue;
    reached.add(id);
    queue.push(...(dependentsOf.get(id) ?? []));
  }
  return orderedIds([...reached], areas);
}

export function hygieneViolations(changed) {
  return changed.map(toPosix).flatMap((file) => {
    const rule = SENSITIVE_FILE_RULES.find((candidate) => candidate.test(file));
    return rule ? [{ file, reason: rule.reason }] : [];
  });
}

const packageName = (specifier) => specifier.match(/^((?:@[^/]+\/)?[^/]+)/)[1];

const isBare = (specifier) =>
  !specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:");

const IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g;

const namedOutputs = (script) =>
  [...script.matchAll(/--outfile=dist\/([\w.-]+)/g)].map((match) => `dist/${match[1]}`);

async function reachedPackages(entry) {
  const { build } = await import("esbuild");
  const { metafile } = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    packages: "external",
    metafile: true,
    logLevel: "silent",
  });
  const specifiers = Object.values(metafile.outputs).flatMap((output) =>
    output.imports.map((item) => item.path),
  );
  return new Set(specifiers.filter(isBare).map(packageName));
}

export async function builtProblems(root = ROOT) {
  const problems = [];
  const directory = path.join(root, "packages");
  for (const name of readdirSync(directory).sort()) {
    const dir = path.join(directory, name);
    const manifest = path.join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const outputs = [
      ...BUILD_OUTPUTS,
      ...(BROWSER_OUTPUTS[name] ?? []),
      ...namedOutputs(pkg.scripts?.build ?? ""),
    ];
    for (const file of outputs) {
      if (!existsSync(path.join(dir, file))) problems.push(`packages/${name}: ${file} was not built`);
    }
    const [bundle] = BUILD_OUTPUTS;
    if (!existsSync(path.join(dir, bundle))) continue;
    const code = readFileSync(path.join(dir, bundle), "utf8");
    const imported = new Set([...code.matchAll(IMPORT)].map((match) => match[1]).filter(isBare).map(packageName));
    for (const dependency of await reachedPackages(path.join(dir, BUILD_ENTRY))) {
      if (dependency !== pkg.name && SHARED_PACKAGE.test(dependency) && !imported.has(dependency)) {
        problems.push(`packages/${name}: ${bundle} does not import ${dependency}, so its code is bundled`);
      }
    }
  }
  return problems;
}

function tarEntries(tar) {
  const entries = [];
  for (let offset = 0; offset + 512 <= tar.length && tar[offset] !== 0; ) {
    const size = Number.parseInt(tar.toString("utf8", offset + 124, offset + 136).trim(), 8) || 0;
    const name = tar.toString("utf8", offset, offset + 100).replace(/\0[\s\S]*$/, "");
    entries.push({ name, data: tar.subarray(offset + 512, offset + 512 + size) });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

export function packedPackages(root = ROOT) {
  const destination = mkdtempSync(path.join(tmpdir(), "verify-pack-"));
  try {
    const pack = spawnSync(
      "pnpm",
      ["-r", "--filter", "./packages/**", "pack", "--pack-destination", destination],
      { cwd: root, encoding: "utf8" },
    );
    if (pack.status !== 0) throw new Error(`pnpm pack failed:\n${pack.stderr || pack.stdout}`);
    return readdirSync(destination)
      .filter((file) => file.endsWith(".tgz"))
      .sort()
      .map((file) => {
        const entries = tarEntries(gunzipSync(readFileSync(path.join(destination, file))));
        const manifest = JSON.parse(
          entries.find((entry) => entry.name === "package/package.json").data.toString(),
        );
        return {
          name: manifest.name,
          manifest,
          files: entries.map((entry) => entry.name),
          contents: Object.fromEntries(entries.map((entry) => [entry.name, entry.data])),
        };
      });
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}

export async function bundledPackages(entry) {
  const { build } = await import("esbuild");
  const { metafile } = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    metafile: true,
    logLevel: "silent",
  });
  const names = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const posix = toPosix(input);
    const marker = posix.lastIndexOf("/node_modules/");
    if (marker === -1) continue;
    const rest = posix.slice(marker + "/node_modules/".length);
    const match = rest.match(/^((?:@[^/]+\/)?[^/]+)/);
    if (match) names.add(match[1]);
  }
  return [...names].sort();
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const stringsIn = (value) =>
  value == null
    ? []
    : typeof value === "string"
      ? [value]
      : typeof value === "object"
        ? Object.values(value).flatMap(stringsIn)
        : [];

const pointsAtSource = (file) => file === "src" || /^src\/|\/src\//.test(file);

export function publishedProblems(packed, { root = ROOT, bundled = {} } = {}) {
  const problems = [];
  for (const { name, manifest, files, contents = {} } of packed) {
    if (/workspace:/.test(JSON.stringify(manifest))) {
      problems.push(`${name}: its published manifest keeps a workspace: range`);
    }
    if ([manifest.main, manifest.types, manifest.exports, manifest.files].flatMap(stringsIn).some(pointsAtSource)) {
      problems.push(`${name}: its published manifest points at src/`);
    }
    if (files.some((file) => file.startsWith("package/src/"))) problems.push(`${name}: its tarball contains src/`);
    if (!files.includes("package/README.md")) problems.push(`${name}: its tarball is missing README.md`);
    for (const license of LICENSE_FILES) {
      const entry = `package/${license}`;
      if (!files.includes(entry)) {
        problems.push(`${name}: its tarball is missing ${license}`);
        continue;
      }
      const rootLicense = path.join(root, license);
      if (existsSync(rootLicense) && entry in contents) {
        const expected = readFileSync(rootLicense);
        const actual = Buffer.from(contents[entry]);
        if (!actual.equals(expected)) {
          problems.push(`${name}: its tarball ${license} differs from the root ${license}`);
        }
      }
    }
    const libraries = bundled[name];
    if (libraries) {
      const entry = `package/${NOTICES_FILE}`;
      if (!files.includes(entry)) {
        problems.push(`${name}: its tarball is missing ${NOTICES_FILE}`);
      } else if (entry in contents) {
        const text = Buffer.from(contents[entry]).toString("utf8");
        for (const library of libraries) {
          if (!new RegExp(`^##\\s+${escapeRegExp(library)}(?:\\s|$)`, "m").test(text)) {
            problems.push(`${name}: ${NOTICES_FILE} is missing notice for ${library}`);
          }
        }
      }
    }
  }
  return problems;
}

export async function buildProblems(root = ROOT, { pack = packedPackages } = {}) {
  const bundled = {};
  const problems = [];
  for (const [name, outputs] of Object.entries(BROWSER_OUTPUTS)) {
    const manifest = path.join(root, "packages", name, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const entry = path.join(root, "packages", name, "src/renderer.ts");
    if (outputs.includes("dist/renderer.global.js")) {
      if (existsSync(entry)) {
        bundled[pkg.name] = await bundledPackages(entry);
      } else {
        problems.push(`packages/${name}: src/renderer.ts is missing`);
      }
    }
  }
  return [...problems, ...(await builtProblems(root)), ...publishedProblems(pack(root), { root, bundled })];
}

function walkFiles(directory, ignored = IGNORED_DIRECTORIES) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (ignored.has(entry.name)) return [];
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(absolute, ignored) : [absolute];
  });
}

const listTestFiles = (root = ROOT) =>
  walkFiles(path.join(root, "scripts/__tests__"))
    .filter((file) => file.endsWith(".test.mjs") || file.endsWith(".test.js"))
    .sort();

export function toolingChecks(testFiles) {
  return testFiles.length === 0 ? [] : [{ id: "unit-tests", commands: [["node", "--test", ...testFiles]] }];
}

function checksFor(area, context) {
  if (area.id === "tooling") return toolingChecks(context.testFiles);
  return area.checks;
}

export function buildPlan({
  changed,
  all = false,
  only = [],
  areas = AREAS,
  testFiles = listTestFiles(),
}) {
  const resolved = all
    ? { areas: areas.map((area) => area.id), unmapped: [] }
    : resolveAreas(changed, areas);
  const selected =
    only.length > 0 ? orderedIds(only, areas) : expandDependents(resolved.areas, areas);
  const checks = selected.flatMap((id) => {
    const area = areas.find((candidate) => candidate.id === id);
    return checksFor(area, { testFiles }).map((check) => ({ area: id, ...check }));
  });
  return { areas: selected, checks, hygiene: hygieneViolations(changed), unmapped: resolved.unmapped };
}

export function stripCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "")
    .replace(/`[^`\n]*`/g, "");
}

export function linkTargets(text) {
  return [...text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]);
}

export function frontmatterName(text) {
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const name = frontmatter?.[1].match(/^name:[ \t]*(.+?)[ \t]*$/m);
  return name ? name[1].replace(/^["']|["']$/g, "") : null;
}

const listSkillDirectories = (root, directory) => {
  const absolute = path.join(root, directory);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
};

export function agentConfigProblems(root = ROOT) {
  const problems = [];
  const markdownFiles = [
    "AGENTS.md",
    "CLAUDE.md",
    ...walkFiles(path.join(root, ".agents"))
      .filter((file) => file.endsWith(".md"))
      .map((file) => path.relative(root, file)),
  ];
  for (const relative of markdownFiles) {
    const absolute = path.join(root, relative);
    if (!existsSync(absolute)) continue;
    const raw = readFileSync(absolute, "utf8");
    const directory = path.dirname(absolute);
    for (const target of linkTargets(stripCode(raw))) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const filePart = target.split("#")[0];
      if (filePart && !existsSync(path.resolve(directory, decodeURIComponent(filePart)))) {
        problems.push(`${toPosix(relative)}: broken link to ${target}`);
      }
    }
    if (relative === "CLAUDE.md") {
      for (const match of raw.matchAll(/^@(\S+)/gm)) {
        if (!existsSync(path.resolve(directory, match[1]))) {
          problems.push(`CLAUDE.md: broken import @${match[1]}`);
        }
      }
    }
  }
  const skills = listSkillDirectories(root, SKILLS_DIR);
  const wrappers = listSkillDirectories(root, WRAPPERS_DIR);
  for (const skill of skills) {
    const file = path.join(root, SKILLS_DIR, skill, "SKILL.md");
    if (!existsSync(file)) {
      problems.push(`${SKILLS_DIR}/${skill}: no SKILL.md`);
      continue;
    }
    const name = frontmatterName(readFileSync(file, "utf8"));
    if (name !== skill) {
      problems.push(
        `${SKILLS_DIR}/${skill}/SKILL.md: frontmatter name is ${name === null ? "missing" : `"${name}"`}`,
      );
    }
    if (!wrappers.includes(skill)) problems.push(`${WRAPPERS_DIR}/${skill}: missing wrapper`);
  }
  for (const wrapper of wrappers) {
    if (!skills.includes(wrapper)) problems.push(`${WRAPPERS_DIR}/${wrapper}: wrapper without a canonical skill`);
  }
  return problems;
}

function agentConfigOutcome() {
  const problems = agentConfigProblems();
  return { ok: problems.length === 0, details: problems };
}

export function parseArgs(argv) {
  const options = {
    paths: [],
    all: false,
    list: false,
    base: null,
    only: [],
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
    concurrency: DEFAULT_CONCURRENCY,
    help: false,
  };
  const valueFor = (flag, inlineValue, index) => {
    if (inlineValue !== undefined) return [inlineValue, index];
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    return [next, index + 1];
  };
  const positiveNumber = (flag, value, integer) => {
    const number = Number(value);
    const valid = integer ? Number.isInteger(number) : Number.isFinite(number);
    if (!valid || number <= 0) throw new UsageError(`${flag} needs ${integer ? "an integer" : "a number"} > 0`);
    return number;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const [flag, inlineValue] = arg.includes("=") ? arg.split(/=(.*)/, 2) : [arg, undefined];
    if (flag === "--all") options.all = true;
    else if (flag === "--list") options.list = true;
    else if (flag === "-h" || flag === "--help") options.help = true;
    else if (flag === "--base") {
      [options.base, index] = valueFor(flag, inlineValue, index);
    } else if (flag === "--only") {
      const [value, nextIndex] = valueFor(flag, inlineValue, index);
      options.only = value.split(",").map((item) => item.trim()).filter(Boolean);
      index = nextIndex;
    } else if (flag === "--timeout") {
      const [value, nextIndex] = valueFor(flag, inlineValue, index);
      options.timeoutMinutes = positiveNumber(flag, value, false);
      index = nextIndex;
    } else if (flag === "--concurrency") {
      const [value, nextIndex] = valueFor(flag, inlineValue, index);
      options.concurrency = positiveNumber(flag, value, true);
      index = nextIndex;
    } else if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    else options.paths.push(arg);
  }
  return options;
}

function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const splitZeroDelimited = (output) => output.split("\0").filter(Boolean);

const deriveUntracked = () =>
  splitZeroDelimited(git(["ls-files", "--others", "--exclude-standard", "-z"]).stdout);

export function deriveChanged(base = null) {
  const reference = base ?? "HEAD";
  const diff = git(["diff", "--name-only", "-z", reference]);
  if (diff.status === 0) return [...splitZeroDelimited(diff.stdout), ...deriveUntracked()];
  if (base === null) {
    const tracked = git(["ls-files", "-z"]);
    return [...splitZeroDelimited(tracked.stdout), ...deriveUntracked()];
  }
  throw new UsageError(`git diff --name-only ${reference} failed: ${diff.stderr.trim()}`);
}

export function expandDirectories(paths, root = ROOT) {
  return paths.flatMap((file) => {
    const absolute = path.resolve(root, file);
    if (!existsSync(absolute) || !statSync(absolute).isDirectory()) return [toPosix(file)];
    return walkFiles(absolute).map((child) => toPosix(path.relative(root, child)));
  });
}

function normalizePaths(inputs) {
  const inside = [];
  const outside = [];
  for (const input of inputs) {
    const absolute = path.resolve(process.cwd(), input);
    const relative = path.relative(ROOT, absolute);
    if (relative.startsWith("..") || path.isAbsolute(relative)) outside.push(toPosix(absolute));
    else inside.push(relative === "" ? "." : toPosix(relative));
  }
  return { inside, outside };
}

function runCommand(command, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let log = "";
    let timedOut = false;
    let settled = false;
    let timer;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, ms: Date.now() - started, log });
    };
    const child = spawn(command[0], command.slice(1), {
      cwd: path.join(ROOT, cwd ?? ""),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const collect = (chunk) => {
      log += chunk;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) => finish({ ok: false, timedOut, spawnError: error.message }));
    child.on("close", (code) => finish({ ok: !timedOut && code === 0, timedOut, spawnError: null }));
  });
}

function hintFor(command, check, result) {
  if (result.timedOut) return "timed out; raise the limit with --timeout <minutes>";
  if (result.spawnError) return `could not start ${command[0]}: ${result.spawnError}`;
  if (command[0] === "pnpm" && /ERR_PNPM/.test(result.log)) {
    return "dependencies may be missing: pnpm install (repo root)";
  }
  return null;
}

export function skippedTests(log) {
  const plain = log.replace(/\u001b\[[0-9;]*m/g, "");
  const match = plain.match(/^\s*Tests\s.*?(\d+) skipped/m);
  return match ? Number(match[1]) : 0;
}

const describe = (command, check) => `${command.join(" ")}${check.cwd ? `  (in ${check.cwd})` : ""}`;

const logName = (check) => `${check.area}-${check.id}`.replace(/[^a-z0-9.-]+/gi, "-");

export async function runCheck(check, context) {
  const started = Date.now();
  const logPath = path.join(context.logDir, `${logName(check)}.log`);
  if (check.run) {
    const outcome = check.run();
    writeFileSync(logPath, outcome.details.length === 0 ? "" : `${outcome.details.join("\n")}\n`);
    return { ok: outcome.ok, ms: Date.now() - started, hint: null, logPath };
  }
  let log = "";
  let hint = null;
  let ok = true;
  for (const command of check.commands) {
    log += `$ ${describe(command, check)}\n`;
    const result = await runCommand(command, { cwd: check.cwd, env: check.env, timeoutMs: context.timeoutMs });
    log += result.log;
    if (!result.ok) {
      ok = false;
      hint = hintFor(command, check, result);
      break;
    }
  }
  if (ok && check.verify) {
    const findings = await check.verify();
    if (findings.length > 0) {
      ok = false;
      log += `${findings.join("\n")}\n`;
    }
  }
  writeFileSync(logPath, log);
  return { ok, ms: Date.now() - started, hint, logPath, skipped: skippedTests(log) };
}

async function runAll(checks, context) {
  const results = new Array(checks.length);
  let next = 0;
  const widths = {
    area: Math.max(...checks.map((check) => check.area.length)),
    check: Math.max(...checks.map((check) => check.id.length)),
  };
  const worker = async () => {
    while (next < checks.length) {
      const index = next;
      next += 1;
      const result = await runCheck(checks[index], context);
      results[index] = { ...checks[index], ...result };
      process.stdout.write(
        `${result.ok ? "PASS" : "FAIL"}  ${checks[index].area.padEnd(widths.area)}  ${checks[index].id.padEnd(widths.check)}  ${(result.ms / 1000).toFixed(1)}s\n`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(context.concurrency, checks.length) }, worker));
  return results;
}

const tail = (log) => log.trimEnd().split("\n").slice(-FAILURE_TAIL_LINES).join("\n");

function printFailure(result) {
  const log = existsSync(result.logPath) ? readFileSync(result.logPath, "utf8") : "";
  console.log(`\n--- ${result.area} / ${result.id} failed${result.hint ? `: ${result.hint}` : ""} ---`);
  if (tail(log)) console.log(tail(log));
  console.log(`(full log: ${result.logPath})`);
}

const HELP = `pnpm verify — the single local gate: maps changed paths to the checks CI runs

Usage
  pnpm verify                  changed paths = staged + unstaged + untracked vs HEAD
  pnpm verify <path>...        only the areas these files or directories belong to
  pnpm verify --base <ref>     everything that differs from <ref> (e.g. origin/main) plus untracked files
  pnpm verify --all            every area: what CI runs
  pnpm verify --only <a,b>     exactly these areas, whatever changed (no dependents)
  pnpm verify --list           print the plan and run nothing

Options
  --timeout <minutes>    per-command timeout, default ${DEFAULT_TIMEOUT_MINUTES}
  --concurrency <n>      commands run at once, default ${DEFAULT_CONCURRENCY}
  -h, --help             this text

Areas
  ${AREAS.map((area) => area.id).join(", ")}

Exit codes: 0 every check passed, 1 a check failed, 2 usage error.`;

const describeMode = (options, count) => {
  if (options.all) return `all areas; ${count} changed path(s) for hygiene`;
  if (options.paths.length > 0) return `${count} path(s) given explicitly`;
  if (options.base) return `changes since ${options.base} plus untracked: ${count} path(s)`;
  return `working tree vs HEAD: ${count} changed path(s)`;
};

export async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(HELP);
    return 0;
  }
  const unknown = options.only.filter((id) => !AREAS.some((area) => area.id === id));
  if (unknown.length > 0) {
    throw new UsageError(`unknown area ${unknown.join(", ")}; areas are ${AREAS.map((area) => area.id).join(", ")}`);
  }
  let changed;
  if (options.paths.length > 0) {
    const { inside, outside } = normalizePaths(options.paths);
    for (const file of outside) console.log(`outside the repository, ignored: ${file}`);
    changed = expandDirectories(inside);
  } else {
    changed = deriveChanged(options.base);
  }
  const plan = buildPlan({ changed, all: options.all, only: options.only });
  console.log(`pnpm verify — ${describeMode(options, changed.length)}`);
  console.log(`areas: ${plan.areas.join(", ") || "none"}`);
  if (plan.unmapped.length > 0) console.log(`no checks map to: ${plan.unmapped.join(", ")}`);
  for (const violation of plan.hygiene) console.log(`hygiene: ${violation.file} — ${violation.reason}`);
  if (options.list) {
    const widths = {
      area: Math.max(9, ...plan.checks.map((check) => check.area.length)),
      check: Math.max(7, ...plan.checks.map((check) => check.id.length)),
    };
    console.log("");
    console.log(`${"AREA".padEnd(widths.area)}  ${"CHECK".padEnd(widths.check)}  COMMAND`);
    for (const check of plan.checks) {
      const command = check.run ? "(built in)" : check.commands.map((item) => describe(item, check)).join(" && ");
      console.log(`${check.area.padEnd(widths.area)}  ${check.id.padEnd(widths.check)}  ${command}`);
    }
    return 0;
  }
  const started = Date.now();
  const results = [
    { area: "hygiene", id: "sensitive files", ok: plan.hygiene.length === 0, ms: 0, hint: null },
  ];
  let context = null;
  if (plan.checks.length > 0) {
    context = {
      logDir: mkdtempSync(path.join(tmpdir(), "verify-")),
      concurrency: options.concurrency,
      timeoutMs: options.timeoutMinutes * 60 * 1000,
    };
    results.push(...(await runAll(plan.checks, context)));
  } else if (plan.hygiene.length === 0) {
    console.log("nothing to run: no checks map to the changed paths");
  }
  const widths = {
    area: Math.max(...results.map((result) => result.area.length)),
    check: Math.max(...results.map((result) => result.id.length)),
  };
  console.log("");
  console.log(`${"RESULT".padEnd(6)}  ${"AREA".padEnd(widths.area)}  ${"CHECK".padEnd(widths.check)}  TIME`);
  for (const result of results) {
    console.log(
      `${(result.ok ? "PASS" : "FAIL").padEnd(6)}  ${result.area.padEnd(widths.area)}  ${result.id.padEnd(widths.check)}  ${(result.ms / 1000).toFixed(1)}s`,
    );
  }
  for (const result of results) {
    if (result.skipped > 0) {
      console.log(
        `NOT RUN: ${result.skipped} ${result.area} test(s) skipped; layout and PDF tests need Chromium, some need pdftotext (docs/development.md)`,
      );
    }
  }
  const failed = results.filter((result) => !result.ok);
  if (failed.length > 0) {
    for (const result of failed) {
      if (result.logPath) printFailure(result);
    }
    console.log(`logs: ${context.logDir}`);
  }
  console.log("");
  console.log(
    `${results.length - failed.length} passed, ${failed.length} failed in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  console.log(
    "Reminders: docs cannot be checked automatically — update those the change makes untrue (.rickshaw/documentation.md); the rules for commits are in AGENTS.md.",
  );
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof UsageError ? `${error.message} (see pnpm verify --help)` : error);
      process.exitCode = 2;
    },
  );
}
