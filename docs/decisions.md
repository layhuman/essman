# Decisions

Product and workflow choices that later work must respect. Read it before asking the user anything, and do not re-open a choice without naming its ID. Major technical decisions are in [docs/adr/](adr/).

IDs never change. A choice that no longer applies moves to [decisions-archive.md](decisions-archive.md), with what replaced it.

| ID | Date | Decision | Why | Replaces | Source |
| :--- | :--- | :--- | :--- | :--- | :--- |
| PD-1 | 2026-12-18 | Build our own editor instead of embedding an existing office suite. | Not recorded. | — | User, 2026-12-18 |
| PD-2 | 2026-12-18 | The name is `essman`; the licence is MIT or Apache-2.0, at the user's choice. | The work is to be published as open source. | — | User, 2026-12-18 |
| PD-3 | 2026-12-18 | Real-time collaboration is needed early. | Not recorded. | — | User, 2026-12-18 |
| PD-4 | 2026-12-19 | UI quality comes from written rules plus an agent browser check with the `agent-browser` CLI. | Part of the adopted methodology (PD-6). | — | User, 2026-12-19 |
| PD-5 | 2026-12-18 | The known layout gaps are closed as phase 2.5, before phase 3: footnotes, table header rows and row splitting, editable headers and footers, per-section page size, then content controls in the body. Columns and outline wrapping are deferred. | Not recorded. | — | User, 2026-12-18 |
| PD-7 | 2026-12-19 | The repository is `layhuman/essman` on GitHub, and the tracker is a GitHub Projects board there. | Not recorded. | — | Open question `Q1` of 2026-12-19 (since removed) |
| PD-8 | 2026-12-19 | The team is `@tnuocca-wen` alone; the owner says when a member joins. | Not recorded. | — | User, 2026-12-19 |
| PD-11 | 2026-12-19 | Content controls bound to data are read-only until essman can update the bound data too. Locked controls stay locked, as in Word, but collaborators' changes pass. | Word refills a bound control when it opens the file, so an edit made here would silently disappear. | — | User, 2026-12-19; [plan](plans/body-content-controls.md) |
| PD-13 | 2026-12-22 | An address typed into the link field without a scheme, such as `www.example.com`, becomes `https://www.example.com` (`B3`). The user interface completes it; the engine's `setLink` still refuses it. | It is what people expect from a link button. `S1` left this as a choice for the user interface. | — | User, 2026-12-22; [plan](plans/links-builds-context-menu.md) |
| PD-15 | 2026-12-22 | A Rickshaw lead may start GLM-5.3-flash workers through Kilo's command line, at most two at a time. | Nothing has to be pasted. The owner accepts that Z.ai's list of supported tools names only Kilo's VS Code extension; two at a time keeps usage of the plan modest. | — | User, 2026-12-22 |
| PD-16 | 2026-12-22 | A Rickshaw lead may be Claude Code or Antigravity, and either may start the other as a worker (`claude`, `gemini` in `.rickshaw/project.json`), one of each at a time. | The user leads from Claude Code in some projects and from Antigravity in others. | — | User, 2026-12-22 |
| PD-17 | 2026-12-23 | Rickshaw is the only workflow for items: adding them, building them and recording releases. The GitHub board alone holds status and priority; `docs/roadmap/` is history. Small direct edits need no item. | Three items (`B3`, `L5`, `L10`) went through the trial. One queue, instead of a file and a board that must agree. | PD-14, whose rules file is gone; the roles and models in PD-9 and PD-12; the roadmap part of PD-6 | User, 2026-12-23 |
| PD-18 | 2026-12-23 | Ideas and experiments use the `rickshaw-idea` skill, which replaces the `idea` skill. The stage is optional. An experiment lives on a `try/` branch and can become an item at any time, keeping its code. | Experiments should not touch the project until they are worth it, and their work should not be done twice. | The `idea` skill of PD-6 | User, 2026-12-23 |
| PD-19 | 2026-12-28 | essman follows Rickshaw completely: its skills for the workflow and its documentation standard. There are no workflow rules or skills of our own beside them; `AGENTS.md` holds only what is special to essman. What Rickshaw lacks is proposed there. | So that the project cannot drift from Rickshaw. | PD-6 and PD-10; the skills `edit`, `review`, `verify`, `commit`, `sync-agent-docs` and `ui-check`, and the documentation map | User, 2026-12-28 |
| PD-20 | 2026-12-28 | Approval to open a pull request also covers the follow-up pushes that `AGENTS.md` names. | Fixes for CI and review comments need not wait for an answer. | Approval of every push | User, 2026-12-28 |
