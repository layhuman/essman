---
name: roadmap-tracker
description: Adapter for the project's external tracker (YouTrack via built-in Streamable HTTP MCP, or GitHub Projects via gh CLI/GraphQL). Create or update an issue for a roadmap item, assign its human owner, move its status, and pull items others filed. Used by roadmap-setup, roadmap-intake, roadmap-item, and roadmap-release.
---

# Roadmap tracker adapter

Rules: [roadmap-workflow.md](../../rules/roadmap-workflow.md) (humans own every item; chat-first, repo-canonical, tracker-mirrored; repo wins conflicts; the agent only manages issues it created for roadmap rows).

Read the `## Team & External Tracker` block at the top of `docs/roadmap/roadmap.md`. If missing or `type: none`, do nothing and say so. Never store or read tokens in repo files.

## Reference format & Status Mapping

- **Roadmap ID stays primary** (`R1`, `G2`, `U8`); append the tracker reference at the end of the item text: `[KEY-234]` for YouTrack, `[#42]` for GitHub Issues/Projects.
- **Status mapping:** use the `State` mapping recorded in the tracker block (populated by `roadmap-setup` from `get_issue_fields_schema`). If the block has no mapping yet, read the permitted `State` values with `get_issue_fields_schema` before creating issues, and fall back to: `Todo` → `Open`, `Doing` → `In Progress`, `Done (not deployed)` / `Staged` → `In Review`, `Live` → `Done`, `Dropped` → `Canceled`, `Decide` → `On hold`.

## Operations by Tracker Type

### 1. YouTrack (`type: youtrack`, via the official `youtrack` Streamable HTTP MCP)

Configured per `roadmap-setup` (`.agents/rules/mcp-servers.md`, `.mcp.json` for Claude Code, `.agents/mcp_config.json` for Antigravity OAuth/CIMD, `~/.config/kilo/kilo.jsonc` for Kilo). Project key and State mapping come from the tracker block.

- **Check auth:** call read-only `get_current_user` (and `find_projects` if the project key isn't verified). If unauthorized (`401` / disconnected), report whether the token or Antigravity `/mcp` OAuth sign-in is needed (see `.agents/rules/mcp-servers.md`) and continue repo work without blocking.
- **Create, assign & set State:** call `create_issue` in project `<KEY>` with summary `"<ID>: <title>"`, a markdown description, `Assignee` set to the human owner's YouTrack login (from the tracker block), and `State` set to the mapped status; append `[<KEY>-<num>]` to the row in `docs/roadmap/roadmap.md`.
- **Change assignee:** `change_issue_assignee` on `<KEY>-<num>`.
- **Move status (`Doing` / `Done (not deployed)` / `Staged` / `Live` / `Dropped`):** `update_issue` with the `customFields` `State` set to the mapped value (`In Progress`, `In Review`, `Done`, `Canceled`, ...).
- **Read an issue:** `get_issue` returns summary, description, links, and custom fields (`State`, `Type`, `Assignee`, ...).
- **Pull items filed by others:** call `search_issues` with query `project: <KEY> #Unresolved` (or `get_issue` for a specific ticket); any issue ID `[<KEY>-<num>]` not present in `docs/roadmap/roadmap.md` is an intake candidate. The team's pre-existing issues are reconciliation candidates for the user to decide on — never close or edit them unilaterally.

### 2. GitHub Projects (`type: github-projects`, via `gh` CLI & `gh api graphql`) — alternative

Use cached project/field/option node IDs from `docs/roadmap/roadmap.md` when present to avoid extra queries.

- **Check auth:** `gh auth status` (needs `repo` and `project` scopes; if `project` is missing, tell the user to run `gh auth refresh -s project`; for full board bootstrap see `roadmap-setup`).
- **Create, assign & set board column:**
  1. Create issue with human owner: `gh issue create --repo <owner>/<repo> --title "<ID>: <title>" --assignee <owner-handle> --body ...` (or GraphQL `createIssue`).
  2. Add to project: `gh project item-add <num> --owner <owner> --url <issue-url> --format json` (or GraphQL `addProjectV2ItemById` returning `item.id`).
  3. Set board `Status`: `gh project item-edit --id <item-id> --project-id <project-id> --field-id <status-field-id> --single-select-option-id <option-id>` (or GraphQL `updateProjectV2ItemFieldValue`).
- **Change assignee:** `gh issue edit <issue-num> --repo <owner>/<repo> --add-assignee <handle>`.
- **Move status (`Doing` / `Done (not deployed)` / `Staged` / `Live`):** locate the project item ID for `#<issue-num>` (via `gh project item-list <num> --owner <owner> --format json` or GraphQL `issue.projectItems`) and run `gh project item-edit` / `updateProjectV2ItemFieldValue` with the mapped option ID.
- **Pull items filed by others:** `gh project item-list <num> --owner <owner> --limit 100 --format json`; any open item whose issue `#n` is not referenced in `docs/roadmap/roadmap.md` is an intake candidate.

## Guardrails

- **Ask before bulk-creating** more than ~10 tracker issues at once.
- **Review mutating calls:** never delete tracker issues or overwrite human-written issue comments.
- **Non-blocking:** if the `youtrack` MCP or `gh` fails due to network or auth, report the exact failure to the user and continue updating `docs/roadmap/roadmap.md` so development is never blocked on the external tracker.
