---
name: roadmap-item
description: Take the next item from docs/roadmap/roadmap.md and carry it through to a verified local commit with a work-log entry, so any agent can continue the roadmap without earlier context. Use when asked to "continue the roadmap", "do the next item", or to work on a roadmap ID such as R1, G2 or K2.
---

# Roadmap item

Rules: [.agents/rules/roadmap-workflow.md](../../rules/roadmap-workflow.md) (lifecycle, commits, log) and the profile, [.agents/rules/platform-principles.md](../../rules/platform-principles.md) (server gates, shared libraries, how-to skills, docs).

**Implementer sessions** (see [Roles](../../rules/roadmap-workflow.md#roles-coordinator-and-implementers)) take the item the user names, skip steps 1, 3, 4, 8, 9 and 11, and end with the `ready/<ID>` branch. The coordinator does the skipped steps.

1. **Pick.** Read the newest entry in `docs/roadmap/worklog.md`. If its `Next` names unfinished work owned by the current developer, continue it. Otherwise take the first item in `docs/roadmap/roadmap.md`'s "Order of work" whose Status is `Todo` **and** is owned by the supervising human developer (skip items tagged with another teammate's `@handle` unless the user explicitly asks to work on them). Skip `Decide` items (they wait on the user) and say which answer is missing.
2. **Understand & Plan.** Read the item's row and section (plus any linked `docs/plans/<slug>.md`). Open every file it names; search for the symbols before assuming they exist. Follow the how-to pointers the profile gives for the work at hand (framework guides, new endpoints, schema changes).
   - **Tier 1 check (epics, schema, `ADR`, auth, or credits/billing/metering invariants):** If no approved `docs/plans/<slug>.md` blueprint covers this item yet, run `roadmap-plan` and get user approval before editing code.
   - **Tier 2 micro-plan (small standalone 1-commit items):** Outline the 5-bullet micro-plan inline (files/symbols, shared helpers to reuse, server permission/entitlement gates, edge cases, test command) before editing — do **not** create a `docs/plans/` file for Tier 2 items.
3. **Mark** the row `Doing` (no commit yet); if a tracker issue `[KEY-n]` is linked, move its `State` to `In Progress` via `roadmap-tracker`.
4. **ADR first (only if tagged `ADR` or changing a core rule).** Write `docs/adr/00XX-<slug>.md` (referencing the roadmap ID), and update `AGENTS.md` §1–4 / `.agents/rules/` per `docs/DOCUMENTATION_STANDARD.md` if a canonical one-line rule changed. Commit the ADR (`docs(adr): <ID> ...`) if it stands on its own before schema/code commits — after a `review` of its diff (step 8).
5. **Build** the smallest complete change. Reuse the shared libraries the profile names; add a missing shared piece to the shared library instead of copying code. Apply every server gate of the profile to each new route, tool, and proxy path, and forward the caller's token on service-to-service calls.
   - If running with parallel Agent Manager worktrees, workers edit only their assigned code/tests in their worktrees; only the Coordinator updates `docs/roadmap/roadmap.md` and `docs/roadmap/worklog.md`.
6. **Test.** Add or extend tests next to the code, in the touched area's own test framework (the profile's testing doc names them). For a screen change, run the `ui-check` skill.
7. **Verify** with the `verify` skill (`pnpm verify` runs the checks the touched areas need: typecheck, lint, tests, infrastructure validation). Fix everything it finds.
8. **Review** when [Review](../../rules/roadmap-workflow.md#review-review-skill) in the rules requires it: a fresh-context reviewer checks the diff against the `review` skill's checklist, and you fix every blocker and should-fix (or record why a should-fix stays) before recording.
9. **Record.** Set the row to `Done (not deployed)` (and move any linked tracker issue `[KEY-n]` to the mapped status via `roadmap-tracker`). Add a log entry at the top of `docs/roadmap/worklog.md`:
   ```markdown
   ## YYYY-MM-DD <ID> <title>
    - **What changed:** <what a user sees / what the code now does, plus key file paths>
    - **Verification:** <commands run and results>
    - **Review:** <ran: subagent | new session | author's second pass (never for Tier 1, schema, auth, permission, or billing changes) — findings and fixes — or skipped: reason>
    - **Screens:** <the `ui-check` log line; omit when no screen changed>
    - **Notes:** <decisions, caveats, anything the next agent must know>
    - **Next:** <next item ID, or the unfinished part of this one>
   ```
10. **Commit** per the rules (explicit paths, `type(scope): <ID> summary`, no AI attribution). Include the updated roadmap and worklog in the same commit; do not amend to add the commit hash. Never push.
11. **Continue** with the next item unless the user asked for one item only. Before the session ends, make sure the log's newest `Next` is accurate.
