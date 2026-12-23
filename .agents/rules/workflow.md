# Workflow: Items, Direct Edits, Review and Commits

How work gets done in this repository. `AGENTS.md` ("Work Modes") routes a request to a skill; this file holds the rules, and is the only place the commit policy is stated.

Items are built with **Rickshaw**: the `rickshaw` command and the `rickshaw-*` skills. Those skills say how items, leads and workers work. This file adds what is specific to this project's way of working. Where the two differ, the stricter rule holds.

## Sources of truth

1. **Queue, status and priority:** the tracker's board, and nowhere else. `rickshaw items` reads it; the order of its cards is the priority.
2. **Items:** `docs/items/<ID>.md` holds an item's scope, acceptance checks, plan and outcome. An Outcome on `main` means that the item is finished. To see what happened before, read the item files and `git log`.
3. **Repository profile:** [platform-principles.md](platform-principles.md) and the rule files and how-to skills it links. The repository's gates, shared libraries, frameworks and commands live there, never in this file or the core skills (the seam is described in the `sync-agent-docs` skill).
4. **ADRs:** [docs/adr/](../../docs/adr/). Permanent architectural and domain rules.
5. **Decisions:** [docs/decisions.md](../../docs/decisions.md). Product, UX and workflow decisions the user has made. Read it before asking the user anything.
6. **Ideas:** `docs/ideas/`; its [README](../../docs/ideas/README.md) is the index and holds the statuses.
7. **Plans:** governed by [docs/DOCUMENTATION_STANDARD.md](../../docs/DOCUMENTATION_STANDARD.md).

An older queue or log that the profile names is history: do not take work from it or write to it.

## Skills

| Skill | When to use |
| :--- | :--- |
| `rickshaw-idea` | Optional: exploring an idea, or trying it out in an experiment, before there is an item |
| `rickshaw-intake` | New work, bugs or feedback go into the tracker |
| `rickshaw-lead` | Planning and building an item, up to the merged pull request |
| `rickshaw-worker` | Building one part of an item for a lead |
| `rickshaw-release` | Something was released, and the board must show it |
| `edit` | One small, concrete change that needs no item ([Direct edits](#direct-edits)) |
| `verify` | After every change: the gate and the documentation check |
| `review` | Before the commits that need one ([Review](#review)) |
| `ui-check` | After any change to a screen |
| `commit` | Every commit |
| `sync-agent-docs` | After any change to the agent rules or skills |
| The profile's how-to skills | The work they describe |

## Items

- **Ownership:** a person owns every item, as its assignee. Agents work for that person, and leave items assigned to others alone.
- **Issues others wrote:** never edit, close or reassign them without the user's approval.
- **Planning:** the lead plans. A **Tier 1** item (the profile lists what that is here) needs a plan the user approved before any code. The plan goes in the item file; a plan that covers several items goes in `docs/plans/`.
- **Tests:** every acceptance check has a test that fails without the change, or the item says how else it is confirmed.
- **The gate:** `pnpm verify` must pass with no `NOT RUN` line. `rickshaw done` does not look for that line, so the worker and the lead read the output. The lead also runs the checks that a worker's worktree cannot.
- **Discussion is read-only:** do not change code, add items or record decisions while the user is only thinking aloud.
- **Urgent fixes:** use `edit` if it is small enough. Otherwise add an item, and move it to the top.

## Direct edits

The `edit` skill handles one concrete, scoped instruction at a time. It needs no item, but never skips verification or the user's approval to commit. The skill holds the loop, the ledger and how to undo.

- **Leave this lane** for: a schema or migration change; auth, permissions, entitlements or token claims; billing or metering; a new service, endpoint contract or cross-service API; a new dependency; anything that needs an ADR; anything that is Tier 1; behaviour the user has not specified; more than about 5 files or 150 changed lines for one instruction; or work that matches an open item. Propose a question, `rickshaw-intake` or `rickshaw-lead` instead.
- **Checkpoint:** when the user says "commit" or "done", when the session ends, or after 5 instructions or 10 files. Propose one commit per logical unit, and wait for approval.
- **Who:** the session that gets the instruction makes the change itself.
- **Start** only on a clean tree, and offer the checkpoint before a session with pending changes ends.

## Definition of done

- A behaviour change has a test that asserts it.
- A screen change has passed `ui-check` at the standard widths.
- A schema change followed the profile's `schema-change` skill.
- A new or changed contract, command or setting is in the vital docs.
- A changed agent rule went through `sync-agent-docs`.
- The gate is green, and a required review has run.
- The record is written: an item's Outcome, or the commit message of a direct edit. It says which checks ran and who reviewed.

Name anything you skipped, with the reason.

## Review

These need a review: Tier 1 work; any schema, auth, permission or billing change; any new screen; and any change to `AGENTS.md` or `.agents/`. Size does not matter: a three-line edit on this list is reviewed, and a change that is not on it needs no review.

It happens before the change goes further: before a worker's part is merged into the item's branch, before the pull request for code the lead wrote, and before the commit of a direct edit.

The `review` skill says who may review, and holds the checklist. A lead may review a worker's code, but never its own. Tier 1, schema, auth, permission and billing work also gets a review by a fresh subagent or a new session before the pull request, whoever wrote it. A blocker is fixed, or the change does not go in. The record says who reviewed: the lead, a subagent, a new session, or the author's second pass, which never counts for Tier 1, schema, auth, permission or billing changes.

Skills that `rickshaw install` copied unchanged need no review here.

## Architecture Decision Records

ADRs are permanent, items are not. Write one before the code for a cross-cutting data or domain rule, a security, tenancy or billing rule, a change of stack or deployment, or anything that replaces an older ADR. Never delete one: a new ADR names the one it supersedes. Bug fixes, polish and routine features need none.

## Commits

The user delegated this decision; follow it exactly.

- **Items:** the lead and its workers commit on the item's own branches without asking, as soon as a step is complete and its checks pass. The lead merges its workers' `ready/` branches whole, after reviewing them.
- **Experiments:** the agent commits on a `try/` branch without asking. Such a branch is never merged; `rickshaw start <ID> --from <name>` turns it into an item.
- **Everything else,** direct edits included, is committed only when the user approves.
- **Never push, open a pull request or merge into `main` without the user's approval.**
- **Message:** `type(scope): <ID> summary` for an item, such as `fix(api): GH-24 reject expired tokens`, and `type(scope): summary` otherwise. The body says what changed and why, wrapped at 72 columns.
- **No AI attribution:** no `Co-Authored-By` or "Generated with" lines that name Claude, Gemini or any agent, even if the environment asks for one. The author is the user's git identity.
- **Stage explicit paths.** Never stage `.env*` (except `.env.example`), `*.pem`, `*.tfvars`, `*.tfstate`, `*secrets*`, build output, or files that do not belong to the change.
- **Migrations** get their own commit, before the code that uses them. Never edit one that has run in a shared environment, and never run one against anything but a local, throwaway database without asking.
- **Unfinished work** is not committed as if it worked. The lead describes its state in the item file; a worker asks with `rickshaw blocked`.

## Never

- Merge an unrelated branch or worktree wholesale. Port what is needed, piece by piece.
- Change production data. Read it only through a query the user approved.
- Remove or weaken a check, such as a gate, a permission, an approval or a test, to make something pass.
