---
trigger: always_on
description: Core engineering, fidelity, privacy, documentation, and git rules for essman.
---

# essman Core Rules (repository profile)

The invariants are in `AGENTS.md` §2 and explained in [docs/DEVELOPMENT_PRINCIPLES.md](../../docs/DEVELOPMENT_PRINCIPLES.md). This file fills the slots the core skills leave open.

1. **Gates ("server gates" in the core skills).** essman has no server, auth or billing. The checks every change must keep instead:
   - the DOCX round trip stays lossless, for the sample and for every file in `fixtures/private/`;
   - properties are written with `setProp` (`packages/ooxml/src/props.ts`), so their order stays valid for Word;
   - attributes are plain JSON, and inline atoms mirror their marks in `m`;
   - print and PDF use the screen's pagination;
   - `@essman/{ooxml,model,docx}` use no DOM, and lower layers never import higher ones;
   - opened documents are untrusted input: nothing from a file reaches the page as HTML or script, and link targets are checked before use.
2. **Shared libraries.** XML, units, styles and numbering helpers in `@essman/ooxml`; `anchorCss`, `pPrCss`, `rPrCss` and the atom helpers in `@essman/model`; `readStory` and `writeStory` in `@essman/docx`. Extend them; never copy them.
3. **Tier 1 here** (plan and approval first): a change to the document model or the export path, the pagination algorithm, the collaboration format, the public API of a published package, or a new runtime dependency.
4. **How-to skills.** A node, mark, attribute or OOXML mapping change: [schema-change](../skills/schema-change/SKILL.md). Checking import, export or layout against real documents: [fidelity-check](../skills/fidelity-check/SKILL.md).
5. **Migrations.** There is no database. Where the core rules say "migration", read: a change that makes existing Yjs documents unreadable.
6. **Tests.** Vitest, in `test/`; which file covers what, and the commands, are in [docs/testing-and-debugging.md](../../docs/testing-and-debugging.md). Layout is asserted on measured positions in Chromium, not on jsdom.
7. **UI rule:** [ui-ux.md](ui-ux.md). **MCP servers:** [mcp-servers.md](mcp-servers.md).
8. **Release stages.** The board's columns keep their older names (`tracker.columns` in `.rickshaw/project.json`): `Done (not deployed)` is Rickshaw's *In Review*, on the item's branch with its pull request open; `Staged` is *Merged*, on `main`; `Live` is in a published package version. There is no staging environment, so a release goes straight to `Live`.
9. **Team.** `@tnuocca-wen` alone ([PD-8](../../docs/decisions.md)). Add nobody else as an owner until the user says so, even if GitHub lists them.
10. **Older queue and log.** `docs/roadmap/` was used until 2026-12-23 and is history. An ID from that time, such as `B4`, stands at the start of its issue's title. Items finished back then have no file in `docs/items/`: never resume them, even if `rickshaw items` lists them.
