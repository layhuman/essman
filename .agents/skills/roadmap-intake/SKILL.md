---
name: roadmap-intake
description: Triage new ideas (including promoting validated notes from docs/ideas/), bug reports, owner feedback, or external tracker tickets (YouTrack / GitHub Projects) into docs/roadmap/roadmap.md before coding. Deduplicates against existing items, splits decisions from buildable tasks, assigns IDs (1 small item = 1 commit), and confirms Order of work.
---

# Roadmap intake

Rules: [.agents/rules/roadmap-workflow.md](../../rules/roadmap-workflow.md).

Use this skill whenever the user brings new requirements, bug lists, feedback, external tracker tickets, or promotes a validated idea from `docs/ideas/` into the execution backlog. Do **not** run intake during casual brainstorming or `/idea` exploration unless the user asks to add items to the roadmap or start work.

1. **Read [docs/decisions.md](../../../docs/decisions.md)** before asking the user anything; never re-ask a recorded decision.
2. **Pull from the tracker (if configured).** Per `roadmap-tracker`, list tracker items others filed that have no roadmap row, and treat them as incoming. The user's chat (or a promoted `docs/ideas/<slug>.md` note) is the usual source; the tracker is a mirror. When the tracker also holds the team's pre-existing issues, they are candidates the **user** decides on per issue (close as shipped, pull in as roadmap rows, or leave); never close or edit them yourself. Then list ideas in `docs/ideas/README.md` that have been `Exploring` for more than 14 days (by their `Since` date) and ask the user for a verdict on each.
3. **Deduplicate first.** Read `docs/roadmap/roadmap.md`. Check every incoming item against existing `Todo`, `Doing`, `Done (not deployed)`, `Staged`, and `Live` rows. Report what is already covered so nothing is built twice.
4. **Classify each genuinely new item:**
   - **Needs a decision:** Product, UX, or commercial choice not yet settled → mark `Decide` and add a row to **Open questions** with a clear recommendation. When the user answers a question, add its row to `docs/decisions.md` before removing it from the table.
   - **Needs architecture / schema:** Core rule change or DB change → note `ADR` and/or a schema change (the profile's `schema-change` skill) in the item description.
   - **Ready to build:** Clear scope, small enough for **one commit** → mark `Todo`.
   - **Too small to queue:** a concrete edit the user wants now belongs to the `edit` lane (no roadmap row); say so instead of creating an item.
5. **Split large asks.** Never put a multi-part feature into one giant row. Group related small items under a section (e.g. `## R. Workflow adoption`) with individual IDs (`R1`, `R2`, `R3`) so **1 ID = 1 commit**.
6. **Assign owner & mirror to the tracker.** Every item has a human owner (defaulting to the project's default owner in `docs/roadmap/roadmap.md`, or tagged `@handle` on the row if assigned to another teammate). For each new row, create the issue via `roadmap-tracker` assigned to that owner and append `[KEY-n]` (or `[#n]`) to the item text. Roadmap ID stays the primary key.
7. **Update promoted `docs/ideas/` notes (if applicable).** If an incoming item came from `docs/ideas/<slug>.md` or `docs/ideas/README.md`, mark its status there as `Promoted -> <IDs>`.
8. **Propose Order of work.** Add the new section/items to `docs/roadmap/roadmap.md` (and update `Last updated`), placing them in **Order of work** with a clear rationale, and confirm priority with the user before starting `roadmap-item`.
9. **Commit roadmap-only updates cleanly** if the user asks to save the triaged backlog (`docs(roadmap): intake section <X> items`).
