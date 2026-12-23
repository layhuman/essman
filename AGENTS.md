# AGENTS.md — essman

essman is an open-source, Word-compatible document editor for the web. Read this file before making any changes.

## 1. Architecture & Monorepo Map
Layers, bottom up; a package imports only from the ones above it in this list ([ADR-0003](docs/adr/0003-headless-engine-optional-ui.md)). Details: [docs/architecture.md](docs/architecture.md).

- `packages/ooxml` (`@essman/ooxml`): lossless XML trees, OPC (zip) packages, styles, numbering, themes, units. No DOM.
- `packages/model` (`@essman/model`): the ProseMirror schema that mirrors WordprocessingML, and OOXML → CSS. No DOM.
- `packages/docx` (`@essman/docx`): DOCX import and export, document context, header/footer parts. No DOM.
- `packages/editor` (`@essman/editor`): the framework-agnostic engine — editing, layout, pagination, header/footer editing, print, collaboration. Draws the document and no application chrome.
- `packages/react` (`@essman/react`): the optional React component and toolbar.
- `packages/pdf` (`@essman/pdf`): server-side PDF export in headless Chromium, using the editor's own layout.
- `apps/playground`: Vite demo app (`http://localhost:5173`). Never published.
- `test/`: round-trip, editor (jsdom), layout (headless Chromium) and PDF tests; `fixtures/samples.ts` is the synthetic sample; `fixtures/private/` holds local real documents and is never committed.
- `docs/`: `architecture.md`, `testing-and-debugging.md`, `DEVELOPMENT_PRINCIPLES.md`, `DOCUMENTATION_STANDARD.md`, `decisions.md`, plus `adr/`, `items/` (one file per item), `ideas/`, `plans/`, and `roadmap/` (history until 2026-12-23).

## 2. Non-Negotiable Principles
Full rules: [docs/DEVELOPMENT_PRINCIPLES.md](docs/DEVELOPMENT_PRINCIPLES.md) and [docs/DOCUMENTATION_STANDARD.md](docs/DOCUMENTATION_STANDARD.md).
1. **Nothing is lost ([ADR-0001](docs/adr/0001-ooxml-shaped-model.md))**: opening and saving a `.docx` keeps everything in it. Content essman cannot edit is kept verbatim; parts nobody edited are written back byte for byte.
2. **OOXML is the source, CSS is derived**: formatting is stored as the original property lists. Never store CSS or HTML in the model, and never read formatting back from it.
3. **Collaboration-safe model**: every node and mark attribute is plain JSON that survives Yjs.
4. **One layout ([ADR-0002](docs/adr/0002-dom-measured-pagination.md))**: screen, print and PDF use the same pagination. Never add a second layout path for export.
5. **Independent of any host**: no package knows about a product that embeds it. Host needs become options, commands or events of the public API.
6. **Private documents stay private**: never commit, quote or copy content from `fixtures/private/`, including into tests, docs, logs and commit messages. Reproduce the problem with a synthetic document (`test/build-docx.ts`).
7. **Git workflow**: run `pnpm verify` after edits. An item's lead and workers commit on its own branches without asking; everything else is committed only when the user approves. Nothing is pushed, opened as a pull request or merged into `main` without the user's approval. The full policy is in `.agents/rules/workflow.md`.

## 3. Essential Commands & Docs
- `pnpm install`, then `pnpm dev` (playground).
- `pnpm verify`: the single gate; it maps changed paths to checks and runs them side by side. `pnpm verify --all` runs everything.
- Test commands, fonts, Chromium and known failure modes: [docs/testing-and-debugging.md](docs/testing-and-debugging.md).
- Why things are the way they are: [docs/adr/](docs/adr/) (architecture) and [docs/decisions.md](docs/decisions.md) (product and workflow).

## 4. AI Agent Configuration Layout
- `AGENTS.md`, `.agents/rules/` and `.agents/skills/` are the canonical, tool-agnostic rules and workflows. Edit these first.
- `.agents/rules/workflow.md` is the workflow of record, with its skills `edit`, `review`, `ui-check`, `verify`, `commit` and `sync-agent-docs`.
- The `rickshaw-*` skills come from Rickshaw, which covers ideas, experiments and items. Never edit them here: `rickshaw install` replaces them. Settings: `.rickshaw/project.json`.
- `.agents/rules/platform-principles.md` is this repository's profile. It links `ui-ux.md`, `mcp-servers.md` and the how-to skills `schema-change` and `fidelity-check`.
- `CLAUDE.md` imports these files for Claude Code; `.claude/skills/*/SKILL.md` are thin wrappers (add one for every new skill); `.claude/settings.json` is the shared permission policy.

## 5. Work Modes (route every request; no bare edits)

| When the user… | Skill | Commits |
| :--- | :--- | :--- |
| says "lead" or "next item", asks for a plan, or names an item (`GH-34`, or an older ID such as `B4`) | `rickshaw-lead` | on the item's own branch; the user approves each push and merge |
| gives one concrete, scoped edit instruction | `edit` | the user approves at checkpoints |
| brings new work, a bug, feedback, an issue | `rickshaw-intake` | none; the user approves the list of items |
| is exploring a thought, or wants to try something out | `rickshaw-idea` | on an experiment's `try/` branch; none otherwise |
| asks for a review of pending work | `review` | none (read-only) |
| says a release happened | `rickshaw-release` | none; the user approves the status changes |

An outside contributor needs none of this: open an issue or a pull request, and run `pnpm verify` first.

Anything that changes code goes through `rickshaw-lead` or `edit`, or stays in an experiment (`rickshaw-idea`); unsure which, ask before editing. Work comes only from the tracker (`rickshaw items`), never from `docs/roadmap/`. The rules are in `.agents/rules/workflow.md`.
