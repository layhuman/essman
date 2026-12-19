---
trigger: always_on
description: MCP servers of record for AI coding agents, and the secrets contract for server credentials.
---

# MCP Servers (Source of Truth)

1. **Servers of record: none**, so there is no `.mcp.json`. The tracker is GitHub Projects, reached with the `gh` CLI under the user's own login (scopes `repo` and `project`); its IDs are in the [roadmap](../../docs/roadmap/roadmap.md).
2. **Adding one:** record it here with its wiring per tool. For a tracker, follow the recipes of the `roadmap-setup` skill.
3. **Secrets contract:** a credential lives only in the user's environment, never in a repository file or in chat. Repository files refer to it by variable name.
4. **Approval:** never pre-approve a server in the shared `.claude/settings.json`; each user approves it once, locally.
5. This repository is public: no private server URL, organisation name or project key belongs here.
