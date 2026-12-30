import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AREAS,
  agentConfigProblems,
  buildPlan,
  buildProblems,
  builtProblems,
  bundledPackages,
  expandDependents,
  frontmatterName,
  globToRegExp,
  hygieneViolations,
  linkTargets,
  parseArgs,
  publishedProblems,
  resolveAreas,
  runCheck,
  skippedTests,
  stripCode,
} from "../verify.mjs";

const planFor = (changed, extra = {}) => buildPlan({ changed, testFiles: [], ...extra });
const checksOf = (plan, area) => plan.checks.filter((check) => check.area === area).map((check) => check.id);
const checkedAreas = (plan) => [...new Set(plan.checks.map((check) => check.area))];
const CODE_AREAS = ["typecheck", "build", "roundtrip", "editor", "layout", "pdf", "react", "playground", "server"];

test("glob patterns match like pathspecs", () => {
  assert.equal(globToRegExp("*.md").test("README.md"), true);
  assert.equal(globToRegExp("*.md").test("docs/README.md"), false);
  assert.equal(globToRegExp("**/*.md").test("docs/roadmap/roadmap.md"), true);
  assert.equal(globToRegExp("packages/pdf/**").test("packages/pdf/src/index.ts"), true);
  assert.equal(globToRegExp("packages/pdf/**").test("packages/pdfx/src/index.ts"), false);
  assert.equal(globToRegExp("package.json").test("package.json"), true);
  assert.equal(globToRegExp("package.json").test("packages/pdf/package.json"), false);
});

test("a docs-only change selects no runnable check", () => {
  const plan = planFor(["docs/roadmap/roadmap.md", "README.md"]);
  assert.deepEqual(plan.areas, ["docs"]);
  assert.deepEqual(plan.checks, []);
  assert.deepEqual(plan.hygiene, []);
});

test("a change to a document layer or the engine runs every code check once", () => {
  for (const file of ["packages/ooxml/src/units.ts", "packages/docx/src/import.ts", "packages/editor/src/pagination.ts"]) {
    const plan = planFor([file]);
    assert.deepEqual(checkedAreas(plan), CODE_AREAS, file);
  }
  assert.deepEqual(checkedAreas(planFor(["fixtures/samples.ts"])), CODE_AREAS.filter((area) => area !== "build"));
});

test("a toolbar change runs the typecheck, the build, the react tests and the playground build", () => {
  const plan = planFor(["packages/react/src/Toolbar.tsx"]);
  assert.deepEqual(plan.areas, ["typecheck", "build", "react", "playground"]);
  const [build, react, playground] = plan.checks.slice(1);
  assert.deepEqual(build.commands, [["pnpm", "build"]]);
  assert.equal(typeof build.verify, "function");
  assert.deepEqual(react.commands, [["pnpm", "exec", "vitest", "run", "packages/react/test"]]);
  assert.deepEqual(playground.commands, [["pnpm", "--filter", "playground", "build"]]);
});

test("a react test file runs the typecheck, the build, itself and the playground build", () => {
  const plan = planFor(["packages/react/test/context-menu.test.ts"]);
  assert.deepEqual(plan.areas, ["typecheck", "build", "react", "playground"]);
  assert.deepEqual(plan.checks[2].commands, [["pnpm", "exec", "vitest", "run", "packages/react/test"]]);
});

test("a PDF package change runs the typecheck, the build, the PDF tests and the server's", () => {
  assert.deepEqual(planFor(["packages/pdf/src/renderer.ts"]).areas, ["typecheck", "build", "pdf", "server"]);
});

test("a server change runs the typecheck and the server's tests", () => {
  assert.deepEqual(planFor(["apps/server/src/rooms.ts"]).areas, ["typecheck", "server"]);
});

test("a single test file runs the typecheck and itself", () => {
  const plan = planFor(["test/roundtrip.test.ts"]);
  assert.deepEqual(plan.areas, ["typecheck", "roundtrip"]);
  assert.deepEqual(plan.checks[1].commands, [["pnpm", "exec", "vitest", "run", "test/roundtrip.test.ts"]]);
  const parts = checksOf(plan, "roundtrip").length;
  assert.deepEqual(
    plan.checks.slice(1).map((check) => check.env.ESSMAN_CORPUS_PART),
    Array.from({ length: parts }, (_, index) => `${index + 1}/${parts}`),
  );
});

test("every test file belongs to the area that runs it", () => {
  const roots = [["test", readdirSync(new URL("../../test", import.meta.url), { recursive: true }).map(String)]];
  for (const parent of ["packages", "apps"]) {
    for (const name of readdirSync(new URL(`../../${parent}`, import.meta.url))) {
      const dir = new URL(`../../${parent}/${name}/test`, import.meta.url);
      if (existsSync(dir)) roots.push([`${parent}/${name}/test`, readdirSync(dir, { recursive: true }).map(String)]);
    }
  }
  for (const [root, files] of roots) {
    for (const file of files.filter((name) => name.endsWith(".test.ts"))) {
      const path = `${root}/${file}`;
      const plan = planFor([path]);
      const ran = plan.checks.flatMap((check) => (check.commands ?? []).flat());
      assert.ok(ran.some((arg) => arg.includes("/") && !arg.startsWith("-") && path.startsWith(arg)), path);
    }
  }
});

test("markdown inside a package only selects the docs area", () => {
  assert.deepEqual(resolveAreas(["packages/pdf/README.md"]).areas, ["docs"]);
  assert.deepEqual(resolveAreas(["AGENTS.md"]).areas, ["agent-config", "docs"]);
  assert.deepEqual(resolveAreas([".claude/settings.json"]).areas, ["agent-config"]);
});

test("agent config changes run the built-in check", () => {
  const plan = planFor([".agents/skills/verify/SKILL.md"]);
  assert.deepEqual(plan.areas, ["agent-config", "docs"]);
  assert.equal(typeof plan.checks[0].run, "function");
});

test("a workflow, dependency or compiler setting change selects every area", () => {
  for (const file of [".github/workflows/ci.yml", "package.json", "packages/docx/package.json", "pnpm-lock.yaml", "tsconfig.json"]) {
    assert.deepEqual(resolveAreas([file]).areas, AREAS.map((area) => area.id), file);
  }
});

test("paths outside every area are reported, never dropped", () => {
  const resolved = resolveAreas([".gitignore", ".mcp.json", "apps/playground/src/App.tsx"]);
  assert.deepEqual(resolved.areas, ["typecheck", "playground"]);
  assert.deepEqual(resolved.unmapped, [".gitignore", ".mcp.json"]);
});

test("--all selects every area including the tooling tests", () => {
  const plan = planFor([], { all: true, testFiles: ["/repo/scripts/__tests__/verify.test.mjs"] });
  assert.deepEqual(plan.areas, AREAS.map((area) => area.id));
  assert.deepEqual(checkedAreas(plan), [...CODE_AREAS, "tooling", "agent-config"]);
});

test("--only runs exactly the named areas, without dependents", () => {
  const plan = planFor(["docs/roadmap/roadmap.md"], { only: ["layout", "docs"] });
  assert.deepEqual(plan.areas, ["layout", "docs"]);
  assert.equal(plan.checks.length, 1);
});

test("dependents expand transitively and stop on cycles", () => {
  const areas = [
    { id: "a", paths: [], checks: [], dependents: ["b"] },
    { id: "b", paths: [], checks: [], dependents: ["c"] },
    { id: "c", paths: [], checks: [], dependents: ["a"] },
  ];
  assert.deepEqual(expandDependents(["a"], areas), ["a", "b", "c"]);
  assert.deepEqual(expandDependents(["c"], areas), ["a", "b", "c"]);
});

test("hygiene flags private documents, document files, stray output and secrets", () => {
  assert.deepEqual(
    hygieneViolations(["fixtures/private/README.md", "fixtures/samples.ts", ".env.example", "packages/docx/src/import.ts", "scripts/verify.mjs"]),
    [],
  );
  const bad = [
    "fixtures/private/notes.txt",
    "fixtures/private/a/b.docx",
    "test/contract.DOCX",
    "out.pdf",
    "packages/docx/src/import.js",
    "packages/docx/src/import.d.ts",
    ".env",
    "cert.pem",
    "apps/server/data/contract.yjs",
    "config/secrets.yaml",
  ];
  assert.deepEqual(hygieneViolations(bad).map((violation) => violation.file), bad);
  assert.match(hygieneViolations([bad[0]])[0].reason, /private document/);
});

test("hygiene runs on the changed set even with --all", () => {
  assert.equal(planFor(["fixtures/private/x.docx"], { all: true }).hygiene.length, 1);
});

test("a check passes only when its command exits 0", async () => {
  const logDir = mkdtempSync(path.join(os.tmpdir(), "verify-run-"));
  const run = (code) =>
    runCheck(
      { area: "a", id: String(code), commands: [[process.execPath, "-e", `console.log("output"); process.exit(${code})`]] },
      { logDir, timeoutMs: 20_000 },
    );
  try {
    const [passed, failed] = await Promise.all([run(0), run(1)]);
    assert.equal(passed.ok, true);
    assert.equal(failed.ok, false);
    assert.equal(failed.hint, null);
  } finally {
    rmSync(logDir, { recursive: true, force: true });
  }
});

test("the build check runs its verification only after its commands pass", async () => {
  const logDir = mkdtempSync(path.join(os.tmpdir(), "verify-verify-"));
  const failedCommand = {
    area: "build",
    id: "fail-first",
    commands: [[process.execPath, "-e", "process.exit(1)"]],
    verify: () => {
      throw new Error("must not run");
    },
  };
  const findings = {
    area: "build",
    id: "findings",
    commands: [[process.execPath, "-e", ""]],
    verify: () => ["packages/x: dist/index.js was not built"],
  };
  try {
    const [command, output] = await Promise.all(
      [failedCommand, findings].map((check) => runCheck(check, { logDir, timeoutMs: 20_000 })),
    );
    assert.equal(command.ok, false);
    assert.equal(command.hint, null);
    assert.equal(output.ok, false);
    assert.match(readFileSync(output.logPath, "utf8"), /packages\/x: dist\/index\.js was not built/);
  } finally {
    rmSync(logDir, { recursive: true, force: true });
  }
});

test("the built packages must have their output and import shared packages, never bundle them", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-built-"));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  };
  const script = { build: "tsup src/index.ts --format esm --dts --clean && esbuild src/page.ts --bundle --outfile=dist/page.js" };
  try {
    write("packages/good/package.json", JSON.stringify({ name: "@essman/good", scripts: script }));
    write("packages/good/src/index.ts", "import { part } from '@essman/dep';\nimport 'react';\nexport const good = part;\n");
    write("packages/good/src/page.ts", "export const page = 1;\n");
    write("packages/good/dist/index.js", "import { part } from '@essman/dep';\nimport 'react';\nexport const good = part;\n");
    write("packages/good/dist/index.d.ts", "export declare const good: unknown;\n");
    write("packages/good/dist/page.js", "export const page = 1;\n");
    write("packages/bad/package.json", JSON.stringify({ name: "@essman/bad", scripts: script }));
    write("packages/bad/src/index.ts", "import { part } from '@essman/dep';\nexport const bad = part;\n");
    write("packages/bad/src/page.ts", "export const page = 1;\n");
    write("packages/bad/dist/index.js", "const part = {};\nexport const bad = part;\n");
    write("packages/bad/dist/index.d.ts", "export declare const bad: unknown;\n");
    write("packages/pdf/package.json", JSON.stringify({ name: "@essman/pdf", scripts: { build: "tsup src/index.ts --format esm --dts --clean" } }));
    write("packages/pdf/src/index.ts", "export const pdf = 1;\n");
    write("packages/pdf/dist/index.js", "export const pdf = 1;\n");
    write("packages/pdf/dist/index.d.ts", "export declare const pdf: number;\n");
    assert.deepEqual(await builtProblems(root), [
      "packages/bad: dist/page.js was not built",
      "packages/bad: dist/index.js does not import @essman/dep, so its code is bundled",
      "packages/pdf: dist/renderer.global.js was not built",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundledPackages lists scoped and unscoped dependencies from node_modules", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-bundled-"));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  };
  try {
    write("node_modules/alpha/package.json", JSON.stringify({ name: "alpha", main: "index.js" }));
    write("node_modules/alpha/index.js", "export const alpha = 1;\n");
    write("node_modules/@scope/beta/package.json", JSON.stringify({ name: "@scope/beta", main: "index.js" }));
    write("node_modules/@scope/beta/index.js", "export const beta = 2;\n");
    write("src/local.ts", "export const local = 3;\n");
    write(
      "src/entry.ts",
      "import { alpha } from 'alpha';\nimport { beta } from '@scope/beta';\nimport { local } from './local';\nconsole.log(alpha, beta, local);\n",
    );
    assert.deepEqual(await bundledPackages(path.join(root, "src/entry.ts")), ["@scope/beta", "alpha"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildProblems reports a missing src/renderer.ts", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-missing-renderer-"));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  };
  try {
    write(
      "packages/pdf/package.json",
      JSON.stringify({ name: "@essman/pdf", scripts: { build: "tsup src/index.ts --format esm --dts --clean" } }),
    );
    write("packages/pdf/src/index.ts", "export const pdf = 1;\n");
    write("packages/pdf/dist/index.js", "export const pdf = 1;\n");
    write("packages/pdf/dist/index.d.ts", "export declare const pdf: number;\n");
    write("packages/pdf/dist/renderer.global.js", "(() => {})();\n");
    assert.deepEqual(await buildProblems(root, { pack: () => [] }), ["packages/pdf: src/renderer.ts is missing"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a published manifest keeps no workspace range and points nowhere at src", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-published-"));
  const mit = Buffer.from("MIT license text\n");
  const apache = Buffer.from("Apache license text\n");
  const baseFiles = [
    "package/package.json",
    "package/dist/index.js",
    "package/dist/index.d.ts",
    "package/README.md",
    "package/LICENSE-MIT",
    "package/LICENSE-APACHE",
  ];
  const baseContents = {
    "package/LICENSE-MIT": mit,
    "package/LICENSE-APACHE": apache,
  };
  const good = {
    name: "@essman/good",
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js", default: "./dist/index.js" } },
    files: ["dist"],
    dependencies: { "@essman/dep": "1.0.0", react: "^19.0.0" },
  };
  try {
    writeFileSync(path.join(root, "LICENSE-MIT"), mit);
    writeFileSync(path.join(root, "LICENSE-APACHE"), apache);
    assert.deepEqual(
      publishedProblems([{ name: "@essman/good", manifest: good, files: baseFiles, contents: baseContents }], { root }),
      [],
    );
    const leaked = { ...good, main: "./src/index.ts", dependencies: { "@essman/dep": "workspace:*" }, files: ["dist", "src"] };
    assert.deepEqual(
      publishedProblems([{ name: "@essman/leak", manifest: leaked, files: ["package/package.json", "package/src/index.ts"] }], { root }),
      [
        "@essman/leak: its published manifest keeps a workspace: range",
        "@essman/leak: its published manifest points at src/",
        "@essman/leak: its tarball contains src/",
        "@essman/leak: its tarball is missing README.md",
        "@essman/leak: its tarball is missing LICENSE-MIT",
        "@essman/leak: its tarball is missing LICENSE-APACHE",
      ],
    );
    assert.deepEqual(
      publishedProblems(
        [
          {
            name: "@essman/stale-license",
            manifest: good,
            files: baseFiles,
            contents: { ...baseContents, "package/LICENSE-MIT": Buffer.from("different\n") },
          },
        ],
        { root },
      ),
      ["@essman/stale-license: its tarball LICENSE-MIT differs from the root LICENSE-MIT"],
    );
    const pdfBundled = { "@essman/pdf": ["fflate", "yjs"] };
    assert.deepEqual(
      publishedProblems([{ name: "@essman/pdf", manifest: good, files: baseFiles, contents: baseContents }], {
        root,
        bundled: pdfBundled,
      }),
      ["@essman/pdf: its tarball is missing THIRD-PARTY-NOTICES.md"],
    );
    assert.deepEqual(
      publishedProblems(
        [
          {
            name: "@essman/pdf",
            manifest: good,
            files: [...baseFiles, "package/THIRD-PARTY-NOTICES.md"],
            contents: { ...baseContents, "package/THIRD-PARTY-NOTICES.md": Buffer.from("## fflate (0.8.4)\n") },
          },
        ],
        { root, bundled: pdfBundled },
      ),
      ["@essman/pdf: THIRD-PARTY-NOTICES.md is missing notice for yjs"],
    );
    assert.deepEqual(
      publishedProblems(
        [
          {
            name: "@essman/pdf",
            manifest: good,
            files: [...baseFiles, "package/THIRD-PARTY-NOTICES.md"],
            contents: {
              ...baseContents,
              "package/THIRD-PARTY-NOTICES.md": Buffer.from("## fflate (0.8.4)\n\n## yjs (13.6.33)\n"),
            },
          },
        ],
        { root, bundled: pdfBundled },
      ),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skipped tests are counted from vitest's summary", () => {
  assert.equal(skippedTests("\n Test Files  1 skipped (1)\n      Tests  25 skipped (25)\n"), 25);
  assert.equal(skippedTests("\u001b[2m      Tests \u001b[22m \u001b[32m5 passed\u001b[39m | \u001b[33m3 skipped\u001b[39m (8)\n"), 3);
  assert.equal(skippedTests("      Tests  5 passed (5)\n"), 0);
});

test("arguments parse into modes and values", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.all, false);
  assert.equal(defaults.list, false);
  assert.equal(defaults.timeoutMinutes, 10);
  assert.equal(defaults.concurrency, 4);

  const full = parseArgs(["--base", "origin/main", "--only=layout,pdf", "--timeout", "20", "--concurrency=2", "--list", "docs/x.md"]);
  assert.equal(full.base, "origin/main");
  assert.deepEqual(full.only, ["layout", "pdf"]);
  assert.equal(full.timeoutMinutes, 20);
  assert.equal(full.concurrency, 2);
  assert.equal(full.list, true);
  assert.deepEqual(full.paths, ["docs/x.md"]);

  assert.equal(parseArgs(["--all"]).all, true);
  assert.equal(parseArgs(["-h"]).help, true);
  assert.throws(() => parseArgs(["--nope"]), /unknown option --nope/);
  assert.throws(() => parseArgs(["--base"]), /--base needs a value/);
  assert.throws(() => parseArgs(["--timeout", "abc"]), /--timeout needs a number > 0/);
  assert.throws(() => parseArgs(["--concurrency", "1.5"]), /--concurrency needs an integer > 0/);
});

test("markdown links ignore code blocks, inline code, anchors and URLs", () => {
  const text = [
    "See [guide](../GUIDE.md) and [section](#section) and [site](https://example.com/x).",
    "Link `[<slug>.md](../plans/<slug>.md)` on the row.",
    "```markdown",
    "[template](../TEMPLATE.md)",
    "```",
    "`[inline](../INLINE.md)`",
  ].join("\n");
  assert.deepEqual(linkTargets(stripCode(text)), ["../GUIDE.md", "#section", "https://example.com/x"]);
  assert.equal(frontmatterName("---\nname: review\ndescription: x\n---\n# Body"), "review");
  assert.equal(frontmatterName("---\ndescription: x\n---\n"), null);
  assert.equal(frontmatterName("# No frontmatter"), null);
});

test("agent config problems cover links, imports, names and wrappers", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-agent-config-"));
  const write = (relative, content) => {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  };
  try {
    write("AGENTS.md", "# Agents\n[stale](docs/missing.md)\n");
    write(".agents/skills/good/SKILL.md", "---\nname: good\n---\nSee [rule](../../rules/rule.md).\n");
    write(".agents/rules/rule.md", "# Rule\n");
    write(".claude/skills/good/SKILL.md", "wrapper\n");
    write(".agents/skills/misnamed/SKILL.md", "---\nname: other\n---\n[broken](../../missing.md)\n");
    write(".claude/skills/orphan/SKILL.md", "wrapper\n");
    write("CLAUDE.md", "@AGENTS.md\n@.agents/rules/rule.md\n@.agents/rules/gone.md\n");
    assert.deepEqual(agentConfigProblems(root), [
      "AGENTS.md: broken link to docs/missing.md",
      "CLAUDE.md: broken import @.agents/rules/gone.md",
      ".agents/skills/misnamed/SKILL.md: broken link to ../../missing.md",
      ".agents/skills/misnamed/SKILL.md: frontmatter name is \"other\"",
      ".claude/skills/misnamed: missing wrapper",
      ".claude/skills/orphan: wrapper without a canonical skill",
    ]);
    write(".agents/skills/misnamed/SKILL.md", "---\nname: misnamed\n---\n[rule](../../rules/rule.md)\n");
    write(".claude/skills/misnamed/SKILL.md", "wrapper\n");
    rmSync(path.join(root, ".claude/skills/orphan"), { recursive: true });
    write("AGENTS.md", "# Agents\n[ok](docs/development.md) [anchor](#x)\n");
    write("docs/development.md", "# Development\n");
    write("CLAUDE.md", "@AGENTS.md\n@.agents/rules/rule.md\n");
    assert.deepEqual(agentConfigProblems(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the repository's own agent config is consistent", () => {
  assert.deepEqual(agentConfigProblems(), []);
});
