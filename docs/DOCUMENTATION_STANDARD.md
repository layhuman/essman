# Documentation Standard

Where every piece of project knowledge lives, so a contributor or an AI agent can find **what exists**, **how to run and test it**, **why decisions were made**, and **what is next** without loading stale history.

## 1. Map

### Repository root
| File | Purpose | When to update |
| :--- | :--- | :--- |
| [README.md](../README.md) | **For users and newcomers:** what essman does, what is supported, quick start, known gaps. | A feature, supported construct, package or known gap changes. |
| [AGENTS.md](../AGENTS.md), `.agents/`, [CLAUDE.md](../CLAUDE.md), `.claude/` | **Engineering and agent rules.** | Rules, commands or workflows change (`sync-agent-docs` skill). |

### `docs/` root — living documents, one file each
| Document | Purpose | When to update |
| :--- | :--- | :--- |
| [DOCUMENTATION_STANDARD.md](DOCUMENTATION_STANDARD.md) | **The map** you are reading. | Documentation conventions change. |
| [architecture.md](architecture.md) | **How it works:** layers, model, rendering, pagination, print, collaboration. | A mechanism, layer or schema node changes. |
| [testing-and-debugging.md](testing-and-debugging.md) | **Checking and troubleshooting:** the gate, test files, Chromium, fonts, known failure modes. | A test file, command, requirement or failure mode is added. |
| [DEVELOPMENT_PRINCIPLES.md](DEVELOPMENT_PRINCIPLES.md) | **Engineering rules** and the reasons for them. | A convention changes. |
| [decisions.md](decisions.md) | **Decision log:** product and workflow choices (`PD-n`). | The user settles a choice. Never archived. |

### `docs/` folders
| Folder | Purpose | Rules |
| :--- | :--- | :--- |
| [`docs/ideas/`](ideas/README.md) | Ideas (`rickshaw-idea` skill). Optional. | Written once a discussion converges. Nothing reaches `main` from here; an idea becomes an item first. |
| `docs/items/` | One file per item, named after its issue: scope, checks, plan, outcome. | Written by the item's lead on its branch. An Outcome on `main` means finished. Never archived. |
| [`docs/roadmap/`](roadmap/roadmap.md) | The queue and log until 2026-12-23. | History; do not edit. The queue is now the tracker's board. |
| `docs/plans/` | Blueprints that cover several items. A single item's plan is in its item file. | Never archived; set `Status: Executed` when done. |
| [`docs/adr/`](adr/) | Architecture Decision Records: context, decision, consequences. | Before or with a major architectural change. Never deleted; supersede in a new one. |

## 2. Lifecycle

```text
docs/ideas/  -->  tracker  -->  docs/items/  -->  README, architecture.md, docs/adr/
(explore)         (queue)       (plan, outcome)   (living truth)
        user decisions along the way --> docs/decisions.md
```

## 3. Formatting rules

1. **Actionable over prose:** exact commands, exact paths, expected results.
2. **Timestamps:** files in `docs/ideas/` and `docs/plans/` carry `Created: YYYY-MM-DD HH:MM UTC (HH:MM IST)`.
3. **No stale docs:** work is not complete until the affected documents above are updated in the same commit.
4. **One home per fact:** link to it; do not repeat it.
5. **This repository is public:** no private document content, customer names, internal URLs or credentials.
