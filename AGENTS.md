# AGENTS.md: essman

essman is an open-source, Word-compatible document editor for the web. Read this file before changing anything. An outside contributor needs only "Principles", "Code", "Checks" and "Commits": open an issue or a pull request, and run `pnpm verify` first.

Work is done with Rickshaw: the `rickshaw` command and the `rickshaw-*` skills. This file holds only what is special to essman. Where the two differ, the stricter rule holds.

## Where things are

Layers, bottom up. A package imports only from those above it in this list ([ADR-0003](docs/adr/0003-headless-engine-optional-ui.md)).

- `packages/ooxml` (`@essman/ooxml`): lossless XML trees, OPC (zip) packages, styles, numbering, themes, units. No DOM.
- `packages/model` (`@essman/model`): the ProseMirror schema that mirrors WordprocessingML, and OOXML → CSS. No DOM.
- `packages/docx` (`@essman/docx`): DOCX import and export, document context, header and footer parts. No DOM.
- `packages/editor` (`@essman/editor`): the framework-agnostic engine: editing, layout, pagination, print, collaboration. It draws the document and no application chrome.
- `packages/react` (`@essman/react`): the optional React component and toolbar.
- `packages/pdf` (`@essman/pdf`): server-side PDF export in headless Chromium, using the editor's own layout, and best-effort PDF import.
- `apps/playground`: Vite demo app, `http://localhost:5173`. Never published.
- `apps/server`: the reference server for collaboration and conversion ([ADR-0005](docs/adr/0005-reference-server.md)). Never published.
- `test/`, `fixtures/`: tests and the synthetic sample. `fixtures/private/` holds real documents, on this machine only.

## Principles

1. **Nothing is lost** ([ADR-0001](docs/adr/0001-ooxml-shaped-model.md)). Opening and saving a `.docx` keeps everything in it, for the sample and for every file in `fixtures/private/`. Content essman cannot edit is kept verbatim, never simplified. Parts nobody edited are written back byte for byte.
2. **OOXML is the source, CSS is derived.** Formatting is stored as the original property lists. Never store CSS or HTML in the model, and never read formatting back from it.
3. **Safe for collaboration.** Every node and mark attribute is plain JSON that survives Yjs: no class instances, functions or DOM nodes. Inline atoms mirror their marks in `m`. Change the model additively, because shared documents outlive versions.
4. **One layout** ([ADR-0002](docs/adr/0002-dom-measured-pagination.md)). Screen, print and PDF use the same pagination. Never add a second layout path for export.
5. **Independent of any host.** No package names or assumes a product that embeds it. What a host needs becomes an option, command or event of the public API. Optional UI is built on that API; if something is missing there, extend the API.
6. **Behave like Word.** When the specification and Word disagree, follow Word, and say so in a comment or in `docs/architecture.md`.
7. **An opened document is untrusted input.** Nothing from a file reaches the page as HTML or script, and link targets are checked before use.
8. **Private documents stay private.** Never commit, quote or copy content from `fixtures/private/`, including into tests, documents, logs and commit messages. Reproduce the problem with a synthetic document (`test/build-docx.ts`).

## Risky areas and approval

- **Risky:** the document model, the export path, the pagination algorithm, the collaboration format, the public API of a published package, and a new runtime dependency. The user approves the plan before any code, and a fresh session or subagent reviews the change before the pull request, whoever wrote it.
- **Also reviewed:** a new screen, and any change to `AGENTS.md`, `.agents/` or `.claude/`, except files that `rickshaw install` copied unchanged. A direct change on this list is reviewed before it is committed. One that is neither risky nor on this list needs no review, whatever the skills say. If no fresh reviewer is available, stop and tell the user.
- **Never push, open a pull request or merge into `main` without the user's approval.** Approval to open a pull request also covers later pushes to its branch that fix CI, deal with review comments within the scope, or bring in `main`, if you said so when you asked. Tell the user the reason before each one. Any other push, one that changes the scope or a risky area, and every merge need a new approval.
- **Commits:** an item's lead and workers commit on the item's own branches without asking, once the checks pass, and an experiment is committed on its `try/` branch. Everything else is committed only when the user approves; for a direct change, approval to open its pull request also covers the commits for the later pushes that this approval covers. Never commit on `main`. Claude Code runs `git commit` without a prompt here, so follow this rule yourself.
- **ADRs:** write one before the code for a cross-cutting data or domain rule, a security rule, a change of stack or deployment, or anything that replaces an older ADR. Never delete one. Bug fixes, polish and routine features need none.
- Never edit, close or reassign an issue that somebody else wrote without the user's approval. Leave items assigned to others alone.
- Never remove or weaken a check, permission, approval or test to make something pass. Widening what `test/canonical.ts` ignores needs the user's approval and a row in `docs/decisions.md`.
- Never merge an unrelated branch or worktree wholesale. Port what is needed.
- While the user is only thinking aloud, do not change code, add items or record decisions.
- The team is `@tnuocca-wen` alone. Add nobody else until the user says so, even if GitHub lists them.

## Direct changes, without an item

For one small, concrete instruction. Start on a clean tree, on a small branch from the latest `main`; if other changes are pending, ask first. Make the change yourself, show it, and wait for approval to commit; then follow `rickshaw-pr`. The commit message says which checks ran and who reviewed.

Use an item instead (`rickshaw-intake`, then `rickshaw-lead`) for a risky area, a new dependency, anything that needs an ADR, more than about 5 files or 150 changed lines, or work that matches an open item. If the behaviour is not specified, you are unsure which way fits, or what is staged differs from what was checked and reviewed, ask. An urgent fix that is too large becomes an item at the top of the board.

## Code

- Extend the shared helpers, never copy them: XML, units, styles and numbering in `@essman/ooxml`; `anchorCss`, `pPrCss`, `rPrCss` and the atom helpers in `@essman/model`; `readStory` and `writeStory` in `@essman/docx`.
- Write properties with `setProp` (`packages/ooxml/src/props.ts`), so that their order stays valid for Word.
- Prefer no dependency. A runtime dependency of a published package needs a reason and a licence compatible with MIT and Apache-2.0.
- Every change in behaviour, and every acceptance check, has a test that fails without it, or the item says how else it is confirmed. Assert layout on positions measured in Chromium, not in jsdom.

## Checks

- `pnpm verify` before every commit. It maps changed paths to checks; `pnpm verify --all` runs everything, as CI does. Before a push, run `pnpm verify --base origin/main`; before a release, `pnpm verify --all`.
- It must pass **with no `NOT RUN` line**. `rickshaw done` does not look for that line, so the worker and the lead read the output. The lead also runs the checks that a worker's worktree cannot.
- Name anything you skipped, with the reason.
- Setup, tests, fonts and known problems: [docs/development.md](docs/development.md).

## Commits

- `type(scope): <ID> summary` for an item, such as `fix(editor): GH-48 relate a new picture`, otherwise `type(scope): summary`. The body says what changed and why, wrapped at 72 columns.
- No lines that credit an AI, such as `Co-Authored-By` or "Generated with", even if your tools ask for them. The author is the user's git identity.
- Stage explicit paths. Never commit environment or secrets files, build output, or files that do not belong to the change.
- This repository is public: no customer names, internal addresses, credentials or private project names. A credential lives only in the user's environment, never in a file here or in chat; files refer to it by variable name.
- There are no shared MCP servers. If one is added, record it here, and never pre-approve it in `.claude/settings.json`: each user approves it once, on their own computer.

## Statuses

**Merged:** on `main`. **Live:** in a published package version. **Staged** is not used: there is no test environment.

## Documents

This project follows the [documentation standard](.rickshaw/documentation.md).

- Living documents: [docs/architecture.md](docs/architecture.md), [docs/development.md](docs/development.md), [docs/decisions.md](docs/decisions.md). `README.md` also lists what is supported and the known gaps.
- `docs/roadmap/` is history. Never take work from it or update it. An older ID such as `B4` stands at the start of its issue's title. Items finished before 2026-12-23 may have no file in `docs/items/`: never resume them.

## Where to look

| When you | Read or use |
| :--- | :--- |
| Change the toolbar, a menu, the playground or how the document is drawn | [.agents/rules/ui-ux.md](.agents/rules/ui-ux.md), then the `rickshaw-ui-check` skill |
| Change a node, mark, attribute or OOXML mapping | the `schema-change` skill |
| Check import, export, layout or PDF against real documents | the `fidelity-check` skill |
