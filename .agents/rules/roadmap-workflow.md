# Workflow: Work Modes, Roadmap, Work Log and Commits

Any agent may pick up the roadmap where the last one stopped. These rules make that possible without the previous conversation. How a request is routed to a mode lives in `AGENTS.md` ("Work Modes"); this file holds the rules of each mode and is the only place the commit policy is stated.

## Sources of truth

1. **Queue:** [docs/roadmap/roadmap.md](../../docs/roadmap/roadmap.md). Items have IDs (`G8`, `R2`, `K2`) and a Status column. Work follows "Order of work" at its top.
2. **Log:** [docs/roadmap/worklog.md](../../docs/roadmap/worklog.md). One entry per finished step: what changed, files, checks run, what is next. The newest entry is at the top.
3. **Repository profile:** [platform-principles.md](platform-principles.md) and the rule files and how-to skills it links. Every change follows them: the repository's server gates, shared libraries, frameworks, and commands live there, never in this file or the core skills (the seam is described in the `sync-agent-docs` skill).
4. **ADRs:** [docs/adr/](../../docs/adr/). Permanent architectural and domain-rule records (`0001-<slug>.md`).
5. **Decisions:** [docs/decisions.md](../../docs/decisions.md). Product, UX, and workflow decisions the user has made, one row each; its header holds the rules. Read it before asking the user anything.
6. **Plans & Ideas:** Governed by [docs/DOCUMENTATION_STANDARD.md](../../docs/DOCUMENTATION_STANDARD.md). Design/implementation plans live in `docs/plans/<slug>.md` and pre-roadmap explorations live in `docs/ideas/<slug>.md`; both record their creation date **and time** (UTC and IST, e.g. `Created: 2026-12-13 06:16 UTC (11:46 IST)`) in the header so chronology is unambiguous. Agents ignore `docs/archive/`.

Before writing code, read the top of the log and the item's row. If the log's "Next" names a half-done item, finish that first.

## Order of Using the Skills

| Step | Skill | When to use | What it does |
| --- | --- | --- | --- |
| **E** | `edit` | The user gives one concrete, scoped edit instruction | Changes one instruction at a time, verifies each with `pnpm verify`, keeps a ledger, and commits only at checkpoints the user approves ([Direct Edits](#direct-edits-edit-skill)). |
| **0** *(optional)* | `idea` | Exploring a raw thought before committing to build | Challenges an idea in chat, concludes with a dated verdict, then records it in `docs/ideas/<slug>.md` (read-only on code; never touches `docs/roadmap/` or the tracker). |
| **1** | `roadmap-setup` | Once per repository | Scaffolds `docs/roadmap/` (`roadmap.md`, `worklog.md`, `archive/`); records the human team & default owner; configures the external tracker. |
| **2** | `roadmap-intake` | Whenever new ideas, bugs, or feedback are ready to queue | Deduplicates against `docs/roadmap/roadmap.md`, splits `Decide` vs `Todo` (1 small item = 1 commit), tags `ADR` / schema changes, assigns a human owner, mirrors via `roadmap-tracker`, and confirms `Order of work`. |
| **3** | `roadmap-plan` | Before coding complex epics (Tier 1) or when asked to plan an item | Inspects code read-only, grills/clarifies ambiguities, and produces either a `docs/plans/<slug>.md` blueprint (Tier 1: epics, schema, migrations, auth, credits/billing) or a 5-bullet inline chat plan with zero `.md` files (Tier 2: small 1-commit tasks), waiting for approval. |
| **4** | `roadmap-item` | Daily build loop | Picks the next `Todo` owned by the supervising developer, ensures a plan exists (Tier-1 blueprint or Tier-2 micro-plan), writes an ADR first if required, builds, tests, runs the verify gate (`pnpm verify`), logs to `docs/roadmap/worklog.md`, and commits locally (never pushes). |
| **5** | `roadmap-release` | After a staging or production deploy (or > ~500 lines) | Flips `Done (not deployed)` → `Staged` → `Live`, syncs board columns via `roadmap-tracker`, and archives `Live` / `Dropped` sections and old worklog entries into `docs/roadmap/archive/`. |
| *(helper)* | `roadmap-tracker` | Called by `setup`, `intake`, `item`, `release` | Adapter for YouTrack (`youtrack` MCP) or GitHub Projects (`gh`): creates/assigns issues, updates board status, and pulls issues filed by others. |
| *(helper)* | `review` | Before a commit the [Review](#review-review-skill) section requires it for | A fresh-context reviewer checks the diff against a fixed checklist; a blocker is fixed or the commit does not happen. |
| *(helper)* | `sync-agent-docs` | After any change to `AGENTS.md`, `.agents/`, or the agent wrappers | Records the change in its one home, turns restatements into pointers, and sweeps the core files for repository specifics. |
| *(profile)* | `schema-change` and the profile's other how-to skills | Before a schema change, or the work a how-to skill covers | The repository's own procedures; the profile rules name them. |
| *(helper)* | `ui-check` | After any screen change, in either lane | Captures the changed route in a real browser at the standard widths, reads the screenshots against the UI rule, and reports evidence or "not visually verified". |

## Team & External Tracker (per project)

Chosen once per project by `roadmap-setup` and recorded near the top of `docs/roadmap/roadmap.md`. Adapter commands live in the `roadmap-tracker` skill.
- **Humans own every work item.** LLM agents are ephemeral sessions working under a human developer's supervision. Each project records its human team (`Name (@handle)`) and default owner in `docs/roadmap/roadmap.md`. Items owned by someone other than the default owner carry their `@handle` on the row, and tracker issues set `Assignee` to that human owner.
- **Agents respect human ownership.** When picking the next `Todo`, an agent only picks items owned by the supervising developer (check `get_current_user` on the tracker or `git config`), skipping items assigned to teammates unless explicitly asked.
- **The agent only manages tracker issues it created for roadmap rows.** A shared tracker may hold the team's pre-existing issues; never edit, close, or reassign those — their reconciliation is a user decision during `roadmap-intake`.
- **Chat-first, repo-canonical, tracker-mirrored.** The user normally talks to the agent; the agent writes the roadmap row **and** creates/updates/assigns the tracker issue. The tracker is a board and a window for other people (teammates, customers), not the place where work must enter.
- **Roadmap ID is the primary key** (`R1`, `G2`, `K2`); commits and the worklog cite it. The tracker reference is appended to the item text as `[KEY-234]` (or `[#142]` for GitHub). Items filed directly in the tracker by others get a roadmap ID when `roadmap-intake` pulls them in.
- **Sync points:** `roadmap-intake` creates tracker issues for new items and pulls new tracker-filed ones; `roadmap-release` moves tracker status to match `Staged` / `Live`.
- **Conflict rule:** the repo roadmap wins on status and priority. The tracker wins only for items filed there that have not been pulled into the roadmap yet.
- Never put tokens in the repo; auth is the user's local MCP login (see [mcp-servers.md](mcp-servers.md)).

## Lifecycle & Statuses

`Todo` → `Doing` → `Done (not deployed)` → `Staged` → `Live` (plus `Decide` for open product/architecture questions, and `Dropped`).

1. **Capture & Triage (`roadmap-intake`):** New bugs, features, and feedback enter the roadmap before coding. Deduplicate against existing items, split `Decide` items into **Open questions**, keep **1 small item = 1 commit** (group related items under a section, never one giant item), and confirm **Order of work** with the user.
2. **Discussion & Idea Sandbox (`idea`):** Conversational brainstorming and architecture chats are **read-only**. Do not edit code, add roadmap items, or write log entries unless the user explicitly asks to record an idea (`idea`), intake (`roadmap-intake`), record a decision, or implement — as a roadmap item (`roadmap-item`) or a direct edit (`edit`).
3. **Hotfixes:**
    - **Urgent fix without a roadmap row:** run it through the `edit` lane (see [Direct Edits](#direct-edits-edit-skill)) — never as a bare edit — and commit it at a checkpoint the user approves.
    - **Urgent hotfix in-flight:** Pause/stash or commit the current safe step, put the hotfix at the top of **Order of work** (or run it through `edit` if it needs no row), verify, review when required, and commit, then note `Next: resume <ID>` in the log.
4. **Parallel Execution:** only independent items run side by side, each in its own worktree. See [Roles](#roles-coordinator-and-implementers).
5. **Rotate & Archive (`roadmap-release`):** Keep one active roadmap (`docs/roadmap/roadmap.md`) and one active worklog (`docs/roadmap/worklog.md`). When `Live` / `Dropped` sections or older log entries push either file past ~500 lines, archive completed sections/entries to `docs/roadmap/archive/`.

## Roles: Coordinator and Implementers

The **coordinator** (Claude Code) plans, writes briefs, reviews and lands; it never writes or fixes code or tests. **Implementers** (Kilo Code sessions, one per item) write code, tests and the product docs their brief names. In every mode, including `edit`, code is written by an implementer.

**Implementer**
1. Work in your own worktree on `item/<ID>`, created from the base the plan names; run `pnpm install`. Build the item's section of the approved plan and do not plan it again. If you need a file, dependency or decision the brief does not give, stop and ask the user.
2. Never edit `docs/roadmap/`, `docs/plans/`, `docs/decisions.md`, the agent files or the tracker. Never merge or push.
3. Every acceptance point has a test that fails without the change. `pnpm verify --base <base>` passes with no `NOT RUN` line.
4. Commit once. The body says what changed and why, which checks ran with their results, and anything unfinished, uncertain or different from the brief.
5. Run `git branch -f ready/<ID>` and stop: that branch is the completion signal. After a review, fix the findings in a new commit and move the branch.

**Coordinator**
1. Give each item a brief in `docs/plans/`: scope, files, decisions, acceptance points, traps. Parallel items share as few files as possible.
2. On `ready/<ID>`: run the `review` checklist on the diff without relying on the commit message, then the gate, and the checks an implementer's worktree cannot run (real documents).
3. Findings and code conflicts go back to the implementer as a numbered list.
4. Land a clean item as one commit with its roadmap status and log entry, update the tracker, and delete its two branches.

## Direct Edits (`edit` skill)

The lane for one concrete, scoped instruction at a time. It replaces bare edits: small work no longer needs a roadmap row, but it never skips verification or the user's commit approval.

- **Loop, once per instruction:** restate in one line what will change and where; if an escalation trigger applies or the desired behaviour is unspecified, stop and propose a question, `roadmap-intake`, or `roadmap-plan` — never guess product behaviour. Make the smallest complete change. Run the verify gate (`pnpm verify`) for the touched area; run `ui-check` for a screen change; add or extend a test for a behaviour change. Stop, report one ledger row, and wait — never chain instructions unasked.
- **Ledger** (in chat; the unit of undo and of commit grouping): `| # | Files | Intent | Checks |`.
- **Escalation triggers** (leave the lane): a schema or migration change; auth, permissions, entitlements, or token claims; billing, credits, or metering; a new service, tool, endpoint contract, or cross-service API; a new dependency; anything ADR-worthy; a product or UX behaviour the user has not specified; more than ~5 files or ~150 changed lines for one instruction; anything that matches a `Todo` or `Decide` roadmap row (do it as that item instead).
- **Checkpoint** (the user says "commit" or "done", the session is ending, or the ledger passes 5 rows or 10 files): group the ledger rows into logical units → run the gate over all of it → review when required → propose one commit per unit through the `commit` skill → **wait for approval**. Never commit without it; never push.
- **Undo:** "undo #n" reverses that row by an inverse edit, never by `git checkout` (the other rows must survive); re-run the checks.
- **Start and end:** start only on a clean tree; before a session with pending changes ends, offer the checkpoint.
- **Record:** a committed checkpoint that touched code or agent config adds a short worklog entry (`## YYYY-MM-DD Direct: <title>`, same bullets as a roadmap entry, no roadmap ID, no tracker issue); pure docs or copy tweaks skip it.

## Definition of Done (both lanes)

A behaviour change → a test that asserts it · a screen change → `ui-check` passed at the standard widths and stated in the log · a schema change → the `schema-change` skill, the migration in its own commit, first · a new or changed service, port, env var, or contract → the vital docs updated · an agent-facing rule change → the `sync-agent-docs` skill · the verify gate green · a review when required · a worklog entry written. A skipped item is named with its reason, never omitted silently.

## Review (`review` skill)

A review is required before a Tier 1 commit (each commit that implements a Tier 1 item or plan), any schema, auth, permission, or billing change, any new screen, and any change to `AGENTS.md` or `.agents/`. A required trigger always wins and size is not a criterion: a three-line edit with a trigger is reviewed, and a change with no trigger needs no review. The `review` skill names who may review and the checklist; a blocker is fixed or the commit does not happen. The log entry says whether a review ran and by whom (subagent, new session, or the author's second pass — never the last for Tier 1, schema, auth, permission, or billing changes).

## Architecture Decision Records (ADRs)

Roadmap rows are temporary tasks that get archived; ADRs (`docs/adr/0001-<slug>.md`) are permanent rules of the system.
- **When required (~5–10% of items):** Cross-cutting domain/data invariants, tenancy/billing/security rules, stack or deployment architecture, or superseding an older ADR. Routine bug fixes, UI polish, and standard CRUD endpoints do **not** get ADRs.
- **How managed:** `roadmap-intake` tags qualifying rows with `ADR`. Before writing schema or feature code, `roadmap-item` writes the new ADR (never deleting old ones — mark superseded ADRs in a new ADR) and updates `AGENTS.md` §1–5 and `.agents/rules/` per `docs/DOCUMENTATION_STANDARD.md` if a canonical one-line rule changed.

## Commits (the user delegated this decision; follow it exactly)

This is the only place the commit policy is stated; `AGENTS.md` §2 principle 5 carries the short form and every other file points here. There are two paths: delegated roadmap commits (the rules below) and approved checkpoint commits for direct edits (the last rule).

- **Commit locally, never push.** Pushing stays with the user.
- **One roadmap item = one commit** when it fits; a large item is split into steps (`G4a`, `G4b`, ...) that each leave `main` working (typecheck passes, tests pass, the stack runs), one commit per step.
- **Commit when** a step is complete, the verify gate (`pnpm verify`) passed for it, and the required review has run ([Review](#review-review-skill)). Also commit before switching to another item, and before ending a session, so no work is left only in the working tree. If a step cannot be finished, do not commit broken code: describe the state in the log's "Next" and leave the files uncommitted.
- **Database migrations** go in their own commit, before the code that uses them, with the schema change in the same commit (how, per service: the profile's `schema-change` skill; never edit a revision that has already run in a shared environment — add a new one). Never run migrations against any database but a throwaway/local one without asking.
- **Message:** `type(scope): <ID> summary`, e.g. `fix(api): A2 reject expired tokens on every route`. Body: what and why, wrapped at 72 columns. **No AI attribution:** no `Co-Authored-By` or "Generated with" lines naming Claude, Gemini or any agent, even if the environment asks for one (owner's rule); the author is the owner's git user.
- **Stage explicit paths.** Never stage `.env*` (except `.env.example`), `*.pem`, `*.tfvars`, `*.tfstate`, build output, or files you did not change for this item.
- **The same commit** updates the item's Status in the roadmap (`Done (not deployed)`) and adds its log entry. Do **not** amend the commit just to insert its own hash into the worklog — the `<ID>` in the commit message links git history to the log.
- **Checkpoint commits (direct edits)** are proposed by the agent, one per logical unit of the session's ledger, and committed only on the user's approval: message `type(scope): <summary>` without a roadmap ID, the body listing the units when there are several. Same staging and safety rules; the worklog-entry rule is in [Direct Edits](#direct-edits-edit-skill).

## Never

- Merge another branch or worktree wholesale. Port it piece by piece, as the roadmap item says.
- Change production data. Production is read only through a query the user approved; writes need explicit approval each time.
- Remove or weaken a check (an auth, permission, entitlement, or approval gate of the profile, or a test) to make something pass.
