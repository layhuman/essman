---
name: review
description: Review a diff with fresh eyes before it is committed — a fixed checklist run by a reviewer that did not write the change; also use when the user asks for a review of pending work.
---

Read and follow the canonical skill at `.agents/skills/review/SKILL.md` exactly (it is the shared source of truth for all AI agents in this repo).

Claude-specific: launch the reviewer as a fresh subagent (Task tool) so it has none of the author's context; the reviewer reports findings and never edits.
