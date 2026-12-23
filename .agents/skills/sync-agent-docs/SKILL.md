---
name: sync-agent-docs
description: Keep the agent rules and skills consistent after any change to AGENTS.md, .agents/, or the agent wrappers — where each kind of change is recorded, the one-statement-one-file rule, the seam between the portable core and the repository profile, size limits, and the sweep that proves the seam still holds.
---

# Sync agent docs

Rules: [workflow.md](../../rules/workflow.md) (Definition of Done: an agent-facing rule change ends with this skill; "Review": such a change is always reviewed).

## Where a change is recorded

| The change is… | Record it in | Elsewhere |
| :--- | :--- | :--- |
| A workflow rule (modes, lifecycle, commits, review, definition of done) | `.agents/rules/workflow.md` | one-line pointers only |
| A step-by-step procedure | its skill in `.agents/skills/<name>/SKILL.md` | the workflow's skill table names it |
| How items, leads, workers or releases work | the Rickshaw repository, then `rickshaw install` here | nothing: never edit an installed `rickshaw-*` skill |
| A repository rule, path, framework, or command | the profile: `.agents/rules/platform-principles.md` and the rule files and how-to skills it links | — |
| A product, UX, or workflow decision of the user | `docs/decisions.md` | — |
| Where documents live and their lifecycle | `docs/DOCUMENTATION_STANDARD.md` | — |
| An invariant every agent must always see, or the routing table | `AGENTS.md` (kept ≤ 70 lines) | — |

**One statement, one file.** Other files hold a one-line pointer, never a paraphrase that can drift. When you find a restatement, cut it down to the pointer.

## The seam (core vs. profile)

- **Core** files are liftable verbatim into another repository: `workflow.md` and the skills `idea`, `edit`, `review`, `ui-check`, `verify`, `commit`, `sync-agent-docs`.
- **Profile** files are rewritten per repository: `platform-principles.md`, `ui-ux.md`, `mcp-servers.md`, the skills `schema-change` and `fidelity-check`, the gate's path map, and `.rickshaw/project.json`.
- **Installed** files belong to Rickshaw: the `rickshaw-*` skills and their wrappers. The rules on size and single statements below do not apply to them.
- **A core file never names** this repository's source paths, frameworks, services, test or build commands, ADR numbers, or tracker keys. It names a slot instead ("the shared libraries the profile names", "the profile's `schema-change` skill").
- **Allowed in core:** `pnpm verify` (the gate is part of the contract); the methodology's own files (`AGENTS.md`, `.agents/`, the agent wrapper folders, `docs/items/`, `docs/ideas/`, `docs/plans/`, `docs/decisions.md`, `docs/DOCUMENTATION_STANDARD.md`); and the methodology's own tooling — `git`, `rickshaw`, the browser tool `agent-browser` ([PD-4](../../../docs/decisions.md)), and the agent products it runs on.

## Procedure

1. Record the change in the file the table names; turn restatements elsewhere into pointers.
2. A new skill gets its wrapper in `.claude/skills/<name>/SKILL.md`, a row in the workflow's skill table, and a mention in the agent-configuration section of `AGENTS.md`.
3. Keep every `SKILL.md` that is not installed ≤ 60 lines (move long reference material into a file beside it) and `AGENTS.md` ≤ 70 lines.
4. **Seam sweep:** search the core files for repository names — top-level source folders, framework and tool names, test commands, `ADR-` numbers, the tracker key — and move every hit into the profile or replace it with a slot. Hits that are allowed in core (above) stay.
5. `pnpm verify` (links resolve, every skill has its wrapper, names match folders); single-sourcing and anchors are checked by hand.
