---
name: roadmap-release
description: Sync roadmap item statuses after staging or production deploys (Done (not deployed) -> Staged -> Live), update external tracker statuses if configured, and archive completed sections and old worklog entries when files grow past ~500 lines.
---

# Roadmap release & archive

Rules: [.agents/rules/roadmap-workflow.md](../../rules/roadmap-workflow.md).

Use this skill when the user says they have deployed to **staging** or **production**, or when `docs/roadmap/roadmap.md` or `docs/roadmap/worklog.md` exceeds ~500 lines.

1. **Check what deployed.** Ask or inspect `git log <last-deployed-ref>..HEAD --oneline` (or the commit range the user specifies) to list all roadmap IDs included in the release.
2. **Update statuses in `docs/roadmap/roadmap.md`:**
   - Deployed to staging → flip matching `Done (not deployed)` rows to `Staged`.
   - Deployed to production → flip matching `Done (not deployed)` / `Staged` rows to `Live`.
3. **Sync the tracker (if configured)** via `roadmap-tracker`: set each released item's status to match, per the tracker block's mapping.
4. **Archive when > ~500 lines (only `Live` / `Dropped` work):**
   - Move sections where every item is `Live` or `Dropped` into `docs/roadmap/archive/` (e.g. `docs/roadmap/archive/roadmap-completed-YYYY-MM.md`), leaving a one-line link in `docs/roadmap/roadmap.md`.
   - Move older `docs/roadmap/worklog.md` entries (for already-`Live` items) into `docs/roadmap/archive/roadmap-worklog-YYYY-MM.md`, keeping the newest ~20–30 entries and the `Context for a new agent` header in the active log.
5. **Commit locally** (`docs(roadmap): mark <env> release Live and archive completed items`). Never push.
