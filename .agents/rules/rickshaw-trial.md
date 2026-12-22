---
trigger: always_on
description: Which items use the Rickshaw workflow during its trial, and which rules of this repository it changes.
---

# Rickshaw trial ([PD-14](../../docs/decisions.md))

An item started with `rickshaw start` follows the `rickshaw-lead` and `rickshaw-worker` skills. Every other item keeps [roadmap-workflow.md](roadmap-workflow.md). Never use both on one item.

**For a Rickshaw item, these replace the usual rules**
- The skills replace the `roadmap-item` skill and "Roles", including who writes code. In live mode, and for shared pieces, the lead does.
- Commits go on the item's own branch. The lead merges its workers' `ready/` branches whole; the rule against merging a branch wholesale still holds for everything else.
- The item's record is `docs/items/<ID>.md`. Before opening the pull request, the lead sets the item's row in `docs/roadmap/roadmap.md` to `Staged` and adds a one-line work log entry that links to the item file.

**These still apply**
- A Tier 1 item needs a plan the user has approved before any code. It goes in the item file.
- `pnpm verify` must pass with no `NOT RUN` line. `rickshaw done` does not check for that line, so workers and the lead read the output.
- The `review` skill's checklist, and everything in `AGENTS.md` §2.

**For everyone else**
- Before taking a `Todo` item from the roadmap, check that it has no `GH-<number>-` branch and is not `Doing` on the board: its row on `main` stays `Todo` until it merges.
- `rickshaw items` also lists finished items that the board still shows as `Done (not deployed)`. Without a file in `docs/items/` they belong to the old workflow, so do not resume them.

The two skills are installed copies, so the 60-line limit does not apply to them. Change them in the Rickshaw repository, not here. To end the trial, delete `.rickshaw/`, the two skills with their Claude Code wrappers, this file, and the lines in `AGENTS.md` that name them.
