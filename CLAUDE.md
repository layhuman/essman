# CLAUDE.md

`AGENTS.md` and `.agents/` are the single source of truth for every AI coding agent. They are imported below; do not duplicate their content here.

@AGENTS.md
@.agents/rules/platform-principles.md
@.agents/rules/workflow.md

## Claude Code specifics
- **Skills**: `.claude/skills/*/SKILL.md` are thin wrappers that load the canonical `.agents/skills/*/SKILL.md`. Edit the `.agents/` version, never the wrapper body, and neither for the installed `rickshaw-*` skills.
- **Commits**: the policy lives in `.agents/rules/workflow.md` ("Commits"), including its rule against AI-attribution lines.
- **Permissions** (`.claude/settings.json`): verification commands and `git commit` are pre-approved, so follow the commit policy yourself; `git push` always prompts; reading environment and secrets files is denied. Personal overrides go in the git-ignored `.claude/settings.local.json`.
