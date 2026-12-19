---
name: commit
description: Commit already-verified changes with pre-commit safety checks and a conventional commit message — roadmap items by the agent, edit-session checkpoints only on the user's approval.
---

Read and follow the canonical skill at `.agents/skills/commit/SKILL.md` exactly (it is the shared source of truth for all AI agents in this repo).

The user typing `/commit` is the explicit approval to commit an `edit` checkpoint or any other non-roadmap change. Roadmap items are the delegated exception: commit them locally after `pnpm verify` passes and any required review has run, without waiting for `/commit` (one item, one commit, never pushed). Still run every pre-commit safety check in the canonical skill, and stop to ask if anything staged differs from what was verified and reviewed.
