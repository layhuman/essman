---
name: verify
description: Run the repository's single verification gate (pnpm verify, which maps changed paths to the checks CI runs), then check documentation sync and pending files, and stop for the user's review without committing. Use after any code, config, schema, or agent-documentation change.
---

# Verify Changes and Doc Sync

Rules: [.agents/rules/platform-principles.md](../../rules/platform-principles.md) (what the gate runs in this repository) and [.agents/rules/roadmap-workflow.md](../../rules/roadmap-workflow.md) (commit policy).

## 1. Run the gate

```bash
pnpm verify                     # changed paths = staged + unstaged + untracked vs HEAD
pnpm verify --base origin/main  # everything unpushed (before a release or a push)
pnpm verify --all               # CI-equivalent: release gates, CI changes, "is main green"
pnpm verify --list              # show which checks a change would run
```

- The gate maps changed paths to areas, adds dependents, and runs only those checks — the commands CI runs — plus two built-ins: `hygiene` (no `.env`, `*.tfstate`, `*.tfplan`, `*.tfvars`, `*.pem`, `*secrets*` among changed files) and `agent-config` (links in `AGENTS.md`, `CLAUDE.md`, and `.agents/` resolve; every skill has its wrapper). `pnpm verify --all --list` prints every command; the per-area reference is the profile's testing doc.
- **Fix everything it finds and re-run. Never skip, narrow, or weaken a failing check to get a pass.** `pnpm verify --only <area>` re-runs one area.
- A docs-only change runs nothing: the gate prints a reminder because it cannot check docs — do step 2 by hand.

## 2. Check documentation sync

Per `docs/DOCUMENTATION_STANDARD.md`, confirm the root `README.md`, the runbook, the testing guide, and `docs/adr/` reflect any new or changed services, ports, env vars, or architectural decisions.

## 3. Check pending files

Run `git status` and confirm only the files of this change are pending (the `hygiene` check already covers sensitive names).

## 4. Stop and present results

Summarize the gate's result table, any doc updates, and a proposed conventional commit message. **Committing follows the policy in [roadmap-workflow.md](../../rules/roadmap-workflow.md):** roadmap items are committed locally by the agent after the gate passes and the required review has run (one item, one commit, never pushed); everything else waits for the user's explicit approval.
