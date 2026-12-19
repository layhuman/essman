# CLAUDE.md

`AGENTS.md` and `.agents/` are the single source of truth for every AI coding agent. They are imported below; do not duplicate their content here.

@AGENTS.md
@.agents/rules/platform-principles.md
@.agents/rules/roadmap-workflow.md

## Claude Code specifics
- **Role**: coordinator (`.agents/rules/roadmap-workflow.md`, "Roles").
- **Skills**: `.claude/skills/{verify,commit,schema-change,fidelity-check,sync-agent-docs,edit,review,ui-check,idea,roadmap-setup,roadmap-tracker,roadmap-intake,roadmap-plan,roadmap-item,roadmap-release}` are thin wrappers that load the canonical `.agents/skills/*/SKILL.md`. Edit the `.agents/` version, never the wrapper body.
- **Commits**: the policy lives in `.agents/rules/roadmap-workflow.md` ("Commits"), including its rule against AI-attribution lines.
- **Permissions** (`.claude/settings.json`): verification commands are pre-approved; `git commit` and `git push` always prompt; reading environment and secrets files is denied. Personal overrides go in the git-ignored `.claude/settings.local.json`.
