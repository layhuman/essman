---
name: review
description: Review a diff with fresh eyes before it is committed — a fixed checklist (scope, server gates, tests that assert, docs sync, no weakened check, secrets, UI rules, migration safety) run by a reviewer that did not write the change. Required for the changes the workflow rule names (Tier 1, schema, auth, permission, billing, new screens, agent rules); also use when the user asks for a review of pending work.
---

# Independent review

Rules: [workflow.md](../../rules/workflow.md) ("Review" says when a review is required and what happens to a blocker) and [platform-principles.md](../../rules/platform-principles.md) (the gates every change must keep).

## Who reviews

A reviewer that did not write the change: a fresh subagent (the agent's subagent mechanism — the Task tool in Kilo and Claude Code) or a new session, given only the inputs below. A lead may review its workers' parts before merging them. For Tier 1 and any schema, auth, permission, or billing change, a fresh subagent or a new session must also review before the pull request; if neither is available, stop and tell the user instead of self-reviewing. For any other required review where neither is available, the author makes a second pass reading only the diff and the checklist — and says which of the three happened.

## Procedure

1. **Hand over** the item or ledger, every pending change — staged, unstaged, and untracked files (`git status -u`, `git diff`, `git diff --cached`, and the new files themselves) — and the plan if one exists. The reviewer gets no narration of intent beyond the item text: the diff must speak for itself.
2. **Check** against the checklist below, in order.
3. **Report** a findings table — `severity | file:line | issue | fix` — where severity is blocker, should-fix, or nit, quoting the line that proves each finding. The reviewer does not edit.
4. **Fix:** inside a lane (`rickshaw-lead`, `edit`) the author fixes every blocker and should-fix (a worker's part goes back to the worker) — a blocker is fixed or the commit does not happen, and a disputed blocker goes to the user while the commit waits; a should-fix that stays is recorded with its reason — then re-runs `pnpm verify` and continues the lane's own commit path. A stand-alone review (the user asked for a review) stops at the table and offers `edit` to apply the fixes.

## Checklist

- **Scope:** the diff contains only the item or ledger — no stray reformatting, debug code, or unrelated files.
- **Server gates:** every new or changed route, tool, and BFF path has the fail-closed auth context, permission, and entitlement checks the platform rules require, and the caller's token is forwarded on service-to-service calls.
- **Tests:** a behaviour change has a test, and the test asserts the outcome — not only a status code or that nothing threw.
- **Docs:** contracts, env vars, ports, and commands described in the vital docs still match the code.
- **Nothing weakened:** no auth check, permission, approval, test, or lint rule was removed or relaxed to make something pass, and no allowlist grew.
- **Secrets and hygiene:** no credential, token, or environment file in the diff, and nothing logged that should not be.
- **Screens:** a UI change keeps the shared primitives, semantic tokens, async states, and minimum sizes of the UI rule named in `platform-principles.md`, and `ui-check` ran with its evidence in the log.
- **Schema:** the profile's `schema-change` skill was followed: a migration is additive or split expand → backfill → contract, never edits an applied revision, and ships before the code that needs it.
- **Agent rules:** a change to `AGENTS.md` or `.agents/` followed `sync-agent-docs`: one statement in one file, and no repository specifics in a core file; `pnpm verify` resolves links and wrappers, while single-sourcing, the seam, and anchors are checked by hand.
