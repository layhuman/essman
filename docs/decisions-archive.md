# Decisions that no longer apply

Moved here from [decisions.md](decisions.md), unchanged except for the last column.

| ID | Date | Decision | Why | Replaces | Source | Replaced by |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| PD-6 | 2026-12-19 | This repository uses the same agent methodology as the user's other platform: portable core files copied unchanged, plus its own profile. It includes delegated local commits for roadmap items and no AI attribution in commits. | One way of working across repositories. | — | User, 2026-12-19 | PD-19 |
| PD-9 | 2026-12-19 | Claude Code plans, stages, reviews and lands work and writes no code. Kilo Code sessions (GLM-5.4) implement roadmap items, side by side where possible. | Claude's effort goes into checking the work so nothing is missed; token-heavy work goes to the implementers. | The one-agent loop of PD-6 | User, 2026-12-19 | PD-17 |
| PD-10 | 2026-12-19 | The agent setup here evolves on its own and may drift from the other platform's. The coordinator may edit the agent files whenever needed. | The setup is still evolving. | "Copied unchanged" in PD-6 | User, 2026-12-19 | PD-19 |
| PD-12 | 2026-12-20 | Implementer sessions use GLM-5.3-flash. | GLM-5.4 used too many tokens and ran into its 5-hour limit. | The model named in PD-9 | User, 2026-12-20 | PD-17 |
| PD-14 | 2026-12-22 | Some items are built with Rickshaw, a new workflow, as a trial, starting with `B3`. Rules and how to end it: [rickshaw-trial.md](../.agents/rules/rickshaw-trial.md). | The method is meant for all of the user's projects and is tried here first. | PD-9, for Rickshaw items only | User, 2026-12-22 | PD-17 |
