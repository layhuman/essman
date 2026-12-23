---
name: verify
description: Run the repository's single verification gate (pnpm verify), check documentation sync and pending files, and stop for the user's review without committing.
---

Read and follow the canonical skill at `.agents/skills/verify/SKILL.md` exactly (it is the shared source of truth for all AI agents in this repo).

Claude-specific: for work outside an item, when you stop for the user's review, tell the user they can run `/commit` once they have tested and approved the change. An item's lead and workers commit on its own branches without asking.
