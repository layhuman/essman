---
name: edit
description: Make one scoped change per instruction, verify it, and stop; changes stack until the user approves a checkpoint commit.
---

Read and follow the canonical skill at `.agents/skills/edit/SKILL.md` exactly (it is the shared source of truth for all AI agents in this repo).

Claude-specific: this skill edits and verifies only. A checkpoint goes through the `commit` skill and still waits for the user's `/commit`.
