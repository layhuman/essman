---
name: commit
description: Commit already-verified changes with pre-commit safety checks and a conventional commit message. Two paths only — an item (the lead or a worker commits on the item's own branch without asking) or an edit-session checkpoint (staged and proposed, committed when the user approves).
---

# Commit Verified Changes

Rules: [workflow.md](../../rules/workflow.md), section "Commits" — the only place the commit policy is stated.

## Which path

- **Item** (delegated): on the item's own branch or a part's branch, commit as soon as a step is complete and its checks pass, without waiting. Never on `main`, and never push.
- **`edit` checkpoint** (human-gated): the user said "commit" or "done". Group the session's ledger into logical units and propose one commit per unit; run `pnpm verify` over all of it; commit only when the user approves (`/commit`). If anything pending differs from the ledger, stop and ask.

## Pre-Commit Safety Checks (both paths)

1. `pnpm verify` passed for everything that will be staged (its `hygiene` check already rejects sensitive files).
2. Run `git status -u` and `git diff` (and `git diff --cached` if anything is already staged); confirm only the intended files are included — no `.env`, `*.tfstate`, `*.tfplan`, `*.tfvars`, `*.pem`, `*secrets*`, build output, or unrelated files.
3. The `review` skill has run when the rules require it; every blocker is fixed and every should-fix is fixed or recorded with its reason.

## Stage and Commit

1. Stage only the intended files by explicit path (never a blind `git add -A`):
    ```bash
    git add <intended-files>
    ```
2. Commit with a conventional message — `type(scope): <ID> summary` for an item, `type(scope): <summary>` for a checkpoint; body: what and why, wrapped at 72 columns, no AI-attribution lines:
    ```bash
    git commit -m "<type>(<scope>): <concise summary>"
    ```
3. Report the resulting commit hash and `git status` output to the user. Never push.
