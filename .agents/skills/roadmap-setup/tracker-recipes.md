# Tracker setup recipes (used by the `roadmap-setup` skill)

Reference for step 3 of [SKILL.md](SKILL.md). Values in `<angle brackets>` come from the user.

## A. Setup Recipe: YouTrack MCP (`type: youtrack`)

Uses YouTrack Cloud's built-in Streamable HTTP MCP endpoint (`https://<instance>.youtrack.cloud/mcp` — no package to install, no stdio), keeping `.agents/` + `AGENTS.md` as the single source of truth.

1. **Secrets contract:**
   - Only one credential: `YOUTRACK_TOKEN` (Hub → Profile → Authentication → New permanent token, scope *YouTrack*).
   - Lives **only** in the user's environment, never in repo files or chat.
2. **Agent-created repo files (the repository records them in `.agents/rules/mcp-servers.md`):**
   - **`.agents/rules/mcp-servers.md`** (linked from `AGENTS.md`): documents the `youtrack` endpoint, token contract, per-tool wiring below, read-only verification (`get_current_user`), and troubleshooting (`401` = token/env visibility to IDE process; `404` = URL missing `/mcp` or old YouTrack version; OAuth registration error = CIMD disabled).
   - **`.mcp.json`** (Claude Code, repo root, committed):
     ```json
     {
       "mcpServers": {
         "youtrack": {
           "type": "http",
           "url": "https://<instance>.youtrack.cloud/mcp",
           "headers": { "Authorization": "Bearer ${YOUTRACK_TOKEN}" }
         }
       }
     }
     ```
     **Security rule:** Do **not** pre-approve `youtrack` in shared `.claude/settings.json` (`enabledMcpjsonServers`). Each user approves once into git-ignored `.claude/settings.local.json` so a `.mcp.json` URL change cannot silently send the token elsewhere.
   - **`.agents/mcp_config.json`** (Antigravity workspace config, committed, secret-free):
     ```json
     {
       "mcpServers": {
         "youtrack": { "serverUrl": "https://<instance>.youtrack.cloud/mcp" }
       }
     }
     ```
     *(Fallback if OAuth/CIMD fails: move the entry to global `~/.gemini/config/mcp_config.json` with a literal `Authorization: Bearer <token>` header and delete `.agents/mcp_config.json`.)*
3. **User steps (outside repo):**
   - Store the permanent token where each tool's process can read it (Claude Code env, Kilo global config, Antigravity OAuth sign-in).
   - For Antigravity OAuth: in YouTrack Admin, *Administration → Access Management → OAuth Clients → enable "Allow automatic OAuth client registration via CIMD"*, then sign in via `/mcp` in Antigravity.
   - In Kilo global `~/.config/kilo/kilo.jsonc` inside `"mcp"` (`{env:VAR}` resolves only in global config, never project config):
     ```jsonc
     "youtrack": {
       "type": "remote",
       "url": "https://<instance>.youtrack.cloud/mcp",
       "headers": { "Authorization": "Bearer {env:YOUTRACK_TOKEN}" }
     }
     ```
     *(If `{env:YOUTRACK_TOKEN}` is not interpolated in remote headers, use the literal token in that global file outside the repo.)*
4. **Verify connection & project States:**
   - Run read-only `get_current_user` and `find_projects` on the `youtrack` MCP server to confirm the project key, assignable user logins, and `State` field values via `get_issue_fields_schema` (mapping or adding `Staged` and `Live` equivalents). Record the mapping in the tracker block.

## B. Setup Recipe: GitHub Projects (`type: github-projects`) — alternative

Uses `gh` CLI directly across all agents (Claude Code, Antigravity, Kilo, Codex) — no MCP files needed.

1. **User auth (outside repo):**
   - Install `gh`, run `gh auth login`, then grant Projects v2 scope:
     ```bash
     gh auth refresh -s project
     ```
2. **Verify auth & assignees:**
   - Run `gh auth status` (confirm `repo` and `project` scopes).
   - Confirm assignable team handles: `gh api repos/<owner>/<repo>/assignees --jq '.[].login'`.
3. **Locate or create the Project v2 board:**
   - Check `gh project list --owner <owner> --format json` (or create one with `gh project create --owner <owner> --title "<title>"`).
4. **Ensure `Staged` and `Live` board columns exist (preserving existing option IDs):**
   - Query the project node `id` and `Status` single-select field (`id` and `options { id name color description }`) via `gh api graphql`.
   - If `Staged` or `Live` are missing, run `updateProjectV2Field` **passing every existing option's `id` unchanged** (so existing cards keep their status) and adding `Staged` and `Live` so the columns cover: `Backlog`, `Ready`, `In progress`, `In review`, `Staged`, `Live` (plus `Done` if legacy items use it).
