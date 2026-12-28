# Documentation standard

Which documents a project has, what goes in each, and when it changes. It is for the developers and agents who build the project. Documentation for the people who use the product is separate, and does not belong in `docs/`.

**It applies only if the project's `AGENTS.md` links to it.** Until then, the project's own rules apply. A project's own documents and its exceptions go in its `AGENTS.md`, under "Documents". They come before this standard.

Rickshaw, the tool that this project uses to work with agents, installs this file and replaces it on an upgrade. So do not edit it.

| Word | Meaning |
| :--- | :--- |
| Tracker | Where planned work is listed, such as GitHub Projects or YouTrack |
| Item | One piece of work in the tracker, with an ID |
| ADR | Architecture decision record: one file about one major technical decision |
| Living document | One that must be true today. All are, except ADRs, item files, plans, ideas and the archive of decisions, which are records |

## Rules

1. **Living documents describe only what exists now.** Planned work is in the tracker. History is in Git and the item files.
2. **Each fact has one home.** Other places link to it.
3. **A document changes in the same pull request as the behaviour it describes.**
4. **Rules go in `AGENTS.md` or a file it links, reasons in ADRs.** There is no separate document for principles.
5. **No roadmap, work log or handover files.** The tracker and the item files replace them. Existing ones stay as history.
6. **No "start here" page.** The README does that.
7. **No document has "secrets" in its name,** because rules that keep agents away from real secret files would block it.

## Rules and skills for agents

Agent tools look in different places. So each rule and each skill has one home that all of them can use, and the files for one tool only point there.

| What | Its one home | What Claude Code reads |
| :--- | :--- | :--- |
| The project's rules | `AGENTS.md`, and what it links | `CLAUDE.md`, which only imports it, with the line `@AGENTS.md` |
| A skill of the project | `.agents/skills/<name>/SKILL.md` | `.claude/skills/<name>/SKILL.md`, a thin wrapper: the same `name` and `description` at the top, then only "Read `.agents/skills/<name>/SKILL.md` and follow it exactly." |

What a project tells its agents has four layers. Small and medium projects usually need no scoped rules.

| Layer | Holds | When |
| :--- | :--- | :--- |
| `AGENTS.md` | The rules that every session needs. Keep it short: about 60 to 100 lines | Always |
| `.agents/rules/<topic>.md` | The rules for one area, such as tenancy or the user interface | Only in a large repository or one with several areas, where these rules would make `AGENTS.md` too long |
| `.agents/skills/<name>/SKILL.md` | Procedures with steps, never rules alone | A task comes back and is easy to get wrong |
| The project's `verify` command and CI | What must hold without exception, and rules that agents keep breaking | A program can check it |

- `AGENTS.md` links every file in `.agents/rules/` and says when to read it: "When you change sign-in, read `.agents/rules/auth.md`". Do not rely on settings at the top of such a file that make one tool load it by itself (`trigger:`, `paths:`, `globs:`), because other tools ignore them.
- Rules about approval and risky areas stay in `AGENTS.md`, even if the details are elsewhere.
- Do not write rules files for the workflow, which Rickshaw's skills hold, or for general principles.
- Hooks of one agent tool can help, but are never the only protection.
- Never put a rule only in `CLAUDE.md`, or a skill only in `.claude/skills/`: other tools would not see it.
- Use real files, never symlinks. They do not work reliably on Windows, and Claude Code needs files of its own.
- Do not start the name of a project's skill with `rickshaw-`. Those belong to Rickshaw, and an upgrade replaces them.

## Every project

| Document | Purpose | Changes when | Does not belong in it |
| :--- | :--- | :--- | :--- |
| `README.md` | What the project is, how to start it, and links to the rest | The purpose or the first steps change, or a document is added or removed | Details that another document holds |
| `AGENTS.md` | Rules, commands and risky areas, for people and agents, and what is different from this standard. `CLAUDE.md` only imports it | One of these changes | Reasons and explanations; how the system works |
| `docs/architecture.md` | How the system works now: its parts, how they work together, and where data lives | A part, a connection or a flow of data changes | Plans, history, and why something was chosen: link to the ADR |
| `docs/development.md` | Local setup, tests, debugging and common problems | Setup, tools, ports or tests change, or a problem comes up twice | Deployed environments |
| `docs/decisions.md` | Product and workflow choices that later work must respect | Such a choice is made, changed or dropped | Choices that matter to one item only, and major technical decisions |
| `docs/adr/` | Major technical decisions, one file each, with context and consequences | Such a decision is made; the first one creates the folder. A later decision gets a new ADR, and the old one says what replaced it | Choices that are easy to reverse; how things work now |
| `docs/items/`, or the folder that `itemsDir` names in `.rickshaw/project.json` | One file for each item: scope, plan, notes and outcome | The item is worked on | Anything that must stay true after the item is finished |

## Only when needed

| Document | When | Purpose | Changes when | Does not belong in it |
| :--- | :--- | :--- | :--- | :--- |
| `docs/operations.md` | The project is deployed | Environments, deployment, settings, how secrets are handled, and recovery | A step, an environment or a setting changes, or an incident teaches something | Local setup; the values of secrets |
| `docs/domain-model.md` | It has complex business rules | The terms and rules that are true now, by subject | A rule or a term changes | Sections by version; rules that no longer apply |
| `docs/api.md` | Others call its API | How to sign in, conventions, errors, and where the list of endpoints is | A convention or a promise to callers changes | A list of endpoints written by hand, if it can be generated |
| `docs/design-system.md` | It has a substantial user interface | Components, styles, and when to use which | A shared component or style changes | Screens that exist once |
| `docs/specs/` | There is something to put in it | How one feature behaves. It is written on the branch that builds the feature, so it is true once that is merged | The feature changes | Features that nobody is building; tasks |
| `docs/plans/` | Three or more items belong together, or items share context; see [Where a plan goes](#where-a-plan-goes) | How that work is divided, and why | The plan changes. When the work is finished, it stays as history | The status of the items, which is in the tracker; their full scopes; the plan of a single item |
| `docs/ideas/` | There is something to put in it | A proposal before there is an item, with its status on the first line | The idea is discussed or decided | Decided work, which is in the tracker |
| `docs/decisions-archive.md` | A choice in `docs/decisions.md` no longer applies | Those choices, with their IDs and what replaced them | A row moves here | Choices that still apply |
| A README for a service | The repository has several services | What that service does, and how to run and test it alone | The service changes | What is true for the whole project |

## Where a plan goes

| Plan | Where it goes |
| :--- | :--- |
| How one item is built, with its parts and the briefs for workers | That item's file |
| How a piece of work is divided into three or more items, a migration in phases, or work whose later items need shared context | `docs/plans/<name>.md` |

Do not leave a plan only in a chat or in a tool's own folder, where nobody else can read it.

A file in `docs/plans/` holds:

- directly under its title, the line `Status: active`, `Status: carried out` or `Status: abandoned`. It is about the plan as a whole;
- the goal;
- the decisions and constraints that its items share;
- the IDs of its items, in order, with a few words about each;
- what it does not cover.

A new plan reaches the main branch in the pull request of its first item. If several items start at the same time, it goes first, in a small pull request of its own. The last item to finish sets it to `carried out`. If the rest of the work is dropped instead, a small pull request sets it to `carried out` or `abandoned`, whichever is true.

## Where a choice is recorded

The test for `docs/decisions.md`: would someone who builds a different item need to know this?

| Choice | Where it goes |
| :--- | :--- |
| "Version 1 has light mode only" | `docs/decisions.md` |
| "Staging comes before production" | `docs/decisions.md` |
| "Read PDFs with library A, not B, because of its licence" | An ADR |
| "The app uses port 3003" | `docs/development.md` |
| A choice that affects one item only | That item's file |

Each row in `docs/decisions.md` has an ID that never changes, the date, the choice, and the reason in one sentence. When a choice no longer applies, move its row to `docs/decisions-archive.md` with the same ID, and say what replaced it. The first file then holds only what is true now.

## Moving existing documents

Do this as a change of its own, with a review. Move a fact, do not copy it. Correct the links to it, and delete nothing that is recorded nowhere else.

| Existing | Goes to |
| :--- | :--- |
| A deployment guide or runbook that also covers local setup | Local setup to `docs/development.md`, the rest to `docs/operations.md` |
| A testing and debugging guide | `docs/development.md`; problems of deployed environments to `docs/operations.md` |
| A principles document | Rules to `AGENTS.md`, reasons to ADRs |
| A guide on handling secrets | `docs/operations.md` |
| Roadmap, work log, handover notes | Stay where they are, marked as history |
| A domain document organised by version | Rewritten to describe only what is true now |
| A long decision log | Rows that pass the test above stay. The others go where the table above says, and those that no longer apply to the archive |
| The project's own copy of a documentation standard | Its exceptions to `AGENTS.md`, under "Documents". Then the copy can go |

<!-- Installed by rickshaw 0.22.0. Do not edit: changes are lost on upgrade. 260b1ed5ca12 -->
