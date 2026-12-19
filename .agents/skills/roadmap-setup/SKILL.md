---
name: roadmap-setup
description: Bootstrap the portable roadmap workflow in any repository — scaffold the roadmap, log, ideas, and decision files, record the human team, configure the optional external tracker (YouTrack via built-in Streamable HTTP MCP, or GitHub Projects via gh CLI/GraphQL), and lift the methodology's core files with a new repository profile. Run once per project.
---

# Roadmap setup (per project)

Rules: [roadmap-workflow.md](../../rules/roadmap-workflow.md); the core/profile seam is in the `sync-agent-docs` skill. Bootstraps the workflow and configures an optional external tracker (**YouTrack**, **GitHub Projects**, or **None**) across coding agents (Claude Code, Antigravity, Kilo, Codex). Re-run it only for a new repository or a tracker change; a repository that already has a tracker block in its roadmap is set up.

## 1. Scaffold the methodology files (if missing)

- `docs/roadmap/roadmap.md` (with `Order of work`, `Open questions`, and the status legend `Todo | Decide | Doing | Done (not deployed) | Staged | Live | Dropped`), `docs/roadmap/worklog.md`, `docs/roadmap/archive/`.
- `docs/ideas/README.md` (statuses and index), `docs/decisions.md` (header rules and an empty table), `docs/plans/`, and `docs/DOCUMENTATION_STANDARD.md` (where each document lives; the core skills link it).
- `.agents/rules/roadmap-workflow.md` and the core skills `idea`, `roadmap-{setup,tracker,intake,plan,item,release}`, `edit`, `review`, `ui-check`, `verify`, `commit`, `sync-agent-docs`, each with its agent wrapper, linked from `AGENTS.md`.

## 2. Record the human team and choose the tracker

Humans — never LLM sessions — own every work item. Ask the user for:
1. **Human team and default owner:** `Name (@handle)` for each teammate and which `@handle` owns unannotated items.
2. **Tracker:** `youtrack` (YouTrack Cloud's built-in Streamable HTTP MCP) · `github-projects` (Projects v2 via `gh` CLI + GraphQL) · `none` (the roadmap is the only queue).

## 3. Configure the tracker

Follow the matching recipe in [tracker-recipes.md](tracker-recipes.md): A (YouTrack: secrets contract, per-agent wiring, State mapping) or B (GitHub Projects: auth, board, `Staged`/`Live` columns). The only credential lives in the user's environment, never in a repository file or in chat.

## 4. Save the tracker block

Add a `## Team & External Tracker` block near the top of `docs/roadmap/roadmap.md` with only non-secret identifiers:
- The human team (`Name (@handle)`) and default owner.
- Tracker `type` (`youtrack` | `github-projects` | `none`), repository or MCP URL, project number or key.
- The cached GraphQL IDs (GitHub Projects: project ID, `Status` field ID, option IDs) or the `State` mapping (YouTrack), so `roadmap-tracker` does not re-query metadata every turn.
- Before committing, check `git diff` for any token (YouTrack permanent tokens start with `perm:`) or literal `Bearer` secret in tracked files.

## 5. Lifting checklist (new repository)

1. Copy the core files verbatim (step 1's rule and skills); never edit them for the new repository.
2. Write the profile: `.agents/rules/platform-principles.md` (server gates, shared libraries, frameworks, test commands, how-to pointers), a UI rule if the repository has screens, and how-to skills such as `schema-change` and an endpoint recipe.
3. Provide the gate: `pnpm verify` mapping changed paths to the repository's checks, plus the built-in `hygiene` and `agent-config` checks; start from this methodology's `scripts/verify.mjs` and rewrite its path map.
4. Write `AGENTS.md`: the invariants, the architecture map, and the work-modes routing table, ≤ 70 lines.
5. Add a wrapper per skill for each agent product in use, and record MCP wiring in `.agents/rules/mcp-servers.md`.
6. Run the seam sweep of `sync-agent-docs` and `pnpm verify`; both must be clean before the first roadmap item.
