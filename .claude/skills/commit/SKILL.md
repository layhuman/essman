---
name: commit
description: Commit already-verified changes with pre-commit safety checks and a conventional commit message — items by the agent on their own branches, edit-session checkpoints only on the user's approval.
---

Read and follow the canonical skill at `.agents/skills/commit/SKILL.md` exactly (it is the shared source of truth for all AI agents in this repo).

The user typing `/commit` is the explicit approval to commit an `edit` checkpoint or any other change outside an item. Items are the delegated exception: the lead and its workers commit on the item's own branches without waiting for `/commit`, and never push without approval. Still run every pre-commit safety check in the canonical skill, and stop to ask if anything staged differs from what was verified and reviewed.
