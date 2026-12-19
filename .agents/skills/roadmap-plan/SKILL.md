---
name: roadmap-plan
description: Plan a roadmap item or multi-item section before coding. Performs read-only codebase inspection, interviews the user on genuine ambiguities (portable grill-me style), and produces either a persisted docs/plans/<slug>.md blueprint (Tier 1: epics, schema, auth, credits/billing) or a 5-bullet inline chat micro-plan with zero new files (Tier 2: small 1-commit tasks).
---

# Roadmap plan

Rules: [.agents/rules/roadmap-workflow.md](../../rules/roadmap-workflow.md) and [docs/DOCUMENTATION_STANDARD.md](../../../docs/DOCUMENTATION_STANDARD.md).

Use this skill when asked to plan a roadmap ID or section (`/roadmap-plan <ID or Section>`), or when `roadmap-item` encounters an unplanned **Tier 1** item. **Never edit product code during planning.**

## 1. Inspect the codebase read-only first (no guessing)

- Read the target row(s) in `docs/roadmap/roadmap.md`, any linked `docs/plans/` or `docs/adr/` files, and `docs/decisions.md` (never re-ask a recorded decision).
- Open and inspect the actual source files, schema definitions, permission checks, and existing tests, and the profile rules ([platform-principles.md](../../rules/platform-principles.md)) with the how-to skills they link. Never ask the user questions the codebase already answers.

## 2. Size the plan: Tier 1 vs. Tier 2

- **Tier 1 — Blueprint file in `docs/plans/<slug>.md`:**
  Required for multi-item groups/epics (e.g. `G1–G5`), any schema/migration or `ADR` item, auth/onboarding flows, or changes touching credits/billing/usage-metering/tenancy invariants.
- **Tier 2 — Inline 5-bullet micro-plan in chat (zero `.md` files):**
  Used for small, self-contained 1-commit fixes or UI/DX tweaks (e.g. `R2`, `G1`). **Never** create a `docs/plans/` file for Tier 2 work.

## 3. Grill / resolve real ambiguities before locking the plan

- If genuine product, UX, edge-case, or architectural trade-offs remain, ask the user concise, high-leverage questions (leading with your recommended option and why) before finalizing the blueprint. Each product or UX answer gets a row in `docs/decisions.md`.
- Built-in planning modes (Kilo plan mode, `/plan` when available) may be used alongside this step; this step provides the same interview rigor portably across every coding agent.

## 4. Produce the output

### For Tier 1 (`docs/plans/<slug>.md`)
Write or update `docs/plans/<slug>.md` with an unambiguous timestamp header:
```markdown
# <Plan Title>

- **Created:** YYYY-MM-DD HH:MM UTC (HH:MM IST)
- **Roadmap:** <IDs>
- **Status:** Proposed | Approved | Executed
- **Review:** required — the `review` skill runs before every commit that implements this plan (each item or step); the plan-file commit is docs-only
```
Include five concise sections:
1. **Goal & Scope** — exact roadmap IDs covered and non-goals.
2. **Codebase Findings** — exact files, symbols, and the shared libraries the profile names, to reuse or change.
3. **Schema, Migration & ADR** — the migration plan per the profile's `schema-change` skill (new revision; never edit an applied one) and whether an `ADR` must be written first.
4. **Server Gates & Cross-Cutting Edge Cases** — every gate in the profile rules (auth context, permissions, entitlements, approval on mutating AI tools, frontend boundaries, token forwarding), item by item.
5. **Commit-by-Commit Plan (`1 ID = 1 commit`)** — exact files + exact verification (`pnpm verify` plus any manual check) per roadmap ID.

Link `[<slug>.md](../plans/<slug>.md)` on the covered row(s) in `docs/roadmap/roadmap.md`. If planning splits an item or resolves a `Decide` row into `Todo`, update `docs/roadmap/roadmap.md` and sync via `roadmap-tracker` once approved.

### For Tier 2 (Inline in chat — no file created)
Present a compact 5-bullet plan directly in chat:
- **Files & symbols:** exact paths/functions to touch.
- **Reuse:** existing SDK/UI helpers to use instead of duplicating.
- **Server gates:** auth context, permission, and entitlement checks.
- **Edge cases:** side effects verified (token claims, token forwarding, frontend/backend separation).
- **Verify:** `pnpm verify` and any manual check.

## 5. Approval gate

Stop and wait for the user's approval before starting `roadmap-item`. For approved Tier 1 blueprints, set `Status: Approved` and commit the plan + roadmap link locally (`docs(plans): plan <IDs> <summary>`) if not immediately coding the first item.
