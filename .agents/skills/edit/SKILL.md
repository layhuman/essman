---
name: edit
description: Make one concrete, scoped change the user asked for, verify it, and stop for the next instruction — the instruction-by-instruction alternative to planning ahead. Use when the user gives a direct edit instruction (a UI tweak, copy, small logic or config change, known-cause bug fix) or an urgent fix that needs no roadmap row. Changes stack until the user approves a checkpoint commit.
---

# Direct edit

Rules: [roadmap-workflow.md](../../rules/roadmap-workflow.md) ("Direct Edits" and "Commits") and [platform-principles.md](../../rules/platform-principles.md) (invariants and, for screens, the UI rule it names).

## Start

Only on a clean tree. If unrelated changes are pending, stop and ask what to do with them first.

## Loop — once per instruction

1. **Restate** in one line what will change and where (files, symbols), then open the files. If an escalation trigger applies, or the desired behaviour is unspecified, stop and propose a question, `roadmap-intake`, or `roadmap-plan`. Never guess product behaviour.
2. **Edit:** the smallest complete change; shared primitives first; no new dependency without asking.
3. **Verify:** `pnpm verify` for the touched area (the `verify` skill); a screen change also runs `ui-check`; a behaviour change adds or extends a test. Fix what the checks find before handing back.
4. **Stop and report** one ledger row and anything that could not be verified, then wait. Never chain instructions unasked.

**Ledger** (kept in chat — the unit of undo and of commit grouping): `| # | Files | Intent | Checks |` — for a screen change, `Checks` carries the `ui-check` log line.

## Escalation triggers (leave the lane)

A schema or migration change; auth, permissions, entitlements, or token claims; billing, credits, or metering; a new service, tool, endpoint contract, or cross-service API; a new dependency; anything ADR-worthy; a product or UX behaviour the user has not specified; more than ~5 files or ~150 changed lines for one instruction; anything that matches a `Todo` or `Decide` roadmap row — do it as that item instead.

## Undo

"undo #n" reverses that row by an inverse edit, never by `git checkout` (the other rows must survive); re-run the checks.

## Checkpoint

When the user says "commit" or "done", the session is ending, or the ledger passes 5 rows or 10 files: group the rows into logical units → `pnpm verify` over all of it → run the `review` skill when [Review](../../rules/roadmap-workflow.md#review-review-skill) in the rules requires it → propose one commit per unit through the `commit` skill → **wait for approval**. Never commit without it; never push. If the checkpoint touched code or agent config, add a short worklog entry (`## YYYY-MM-DD Direct: <title>`, same bullets as a roadmap entry, no roadmap ID, no tracker issue).

Never edit `docs/roadmap/roadmap.md` or the tracker from this lane; if the session uncovers work worth tracking, say so and offer `roadmap-intake`.
