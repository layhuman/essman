---
name: rickshaw-setup
description: Set up or improve what a project tells its agents - write or rewrite AGENTS.md, split rules by area, choose and write the project's own skills, and turn rules that keep being broken into checks. Use after the first rickshaw install, when the user wants to create, shorten or review the project's rules or skills, or when agents keep making the same mistake, in a project that has .rickshaw/project.json. Not for one item's plan (use rickshaw-lead) or for new work (use rickshaw-intake).
---

# Set up a project's rules and skills

Rickshaw's skills say how work is done in every project. You write what is special to this one: its rules, its settings and its own skills. This is needed once at the start, and again when something is missing, wrong or too long. The project's own rules, such as when a commit needs approval, come before this skill.

Three rules have no exception:

- **Never guess** a risky area, an approval rule, or how the project makes versions and releases. Ask. If nobody can answer, leave it out and list it as open.
- **Never lose or weaken a rule.** An existing rule goes, or changes its meaning, only if the user agreed to exactly that.
- **Never edit what Rickshaw installed:** the `rickshaw-*` skills and `.rickshaw/documentation.md`. An upgrade replaces them.

## 1. Inspect

Work on a small branch from the latest main branch (the local one if there is no remote), or on the item's branch if there is an item. If there is uncommitted work, ask what to do with it first.

Read, and change nothing yet. Try things out in a temporary copy:

- the languages, and the commands that build, test, lint and check types. Run those that only check, to see that they work;
- `.rickshaw/project.json`, and whether it still holds placeholders in `<...>`. Does its `verify` command, or the one that CI runs, fail when a check fails? Try it with a deliberate fault in the copy;
- CI: what it runs, and on which systems;
- services, databases, migrations, web interfaces, and how it is deployed;
- how versions and releases were made until now: version files, tags, a changelog;
- whether the repository holds several apps or packages, for example workspaces, or several version files or deployments. For each one: where its version is, how it is deployed, and which packages they share;
- every place that holds rules or skills: `AGENTS.md`, `CLAUDE.md`, also in subfolders, `.agents/`, `.claude/`, the folders of other agent tools, and the documents they link.

Leave out personal files, such as `CLAUDE.local.md`, `.claude/settings.local.json` and whatever git ignores: they are one person's choice, not the project's. If you would have to change or replace a file that git ignores, ask first, because git cannot bring it back. What a tool is permitted to run is not an approval rule either.

An existing rule is the project's rule until the user says otherwise. Two rules that contradict each other are a question for the user.

## 2. Ask

Show in a few lines what you found, with the rules that contradict each other. Then ask what no written rule answers. How things were done until now is not a rule, and neither is a `CODEOWNERS` file alone: for risky areas, approval, versions and releases, say what you saw, and ask whether it is meant to be one.

- Which areas are risky, and who approves a change there? You may name candidates that you saw, such as payments or sign-in, but the user decides.
- What must never happen without approval?
- Who may approve and merge, and does the project have other developers?
- Does the project bump versions? If so, when, where, and who decides on the number?
- How does it reach its users, and what do Staged and Live mean here?
- If it holds several apps or packages: are they versioned and deployed together or separately? If separately, ask the two questions above for each one, and when an item that touches several of them counts as Live.
- Which mistakes do agents make here again and again?
- Should the project follow the documentation standard in `.rickshaw/documentation.md`? It is a whole set of rules, so do not link it without a yes.
- What do the placeholders in the settings need, such as the tracker's owner, repository and project?
- Which of the project skills under "Settings and project skills" that fit this project do they want?
- If the check command hides failures: may you repair it?
- What does this change need that the rules ask for but do not say, such as its ticket number or its new version?

Do not write a guess into a file for the user to correct later. It would be read as a rule. What nobody can answer yet goes in your report and the pull request, not in `AGENTS.md`.

## 3. Choose the layers

Rules start in `AGENTS.md`, and go elsewhere only for the reason in the last column. Most projects need no scoped rules.

| Layer | Holds | When |
| :--- | :--- | :--- |
| `AGENTS.md` | What every session must know | Always |
| `.agents/rules/<topic>.md` | Many rules about one area, such as tenancy, sign-in or the user interface | Only in a large repository or one with several areas, where they would make `AGENTS.md` too long |
| `.agents/skills/<name>/SKILL.md` | A procedure with steps | A task comes back, and is easy to get wrong |
| The `verify` command and CI | What a program can check | A rule is broken repeatedly, or must hold without exception |

**Scoped rules.** `AGENTS.md` links each file in a short table, such as "When you change sign-in, read `.agents/rules/auth.md`". Do not rely on settings at the top of the file that make one tool load it by itself (`trigger:`, `paths:`, `globs:`): other tools ignore them. Do not create a file for the workflow, which Rickshaw's skills hold, or for general principles: rules for the whole repository go in `AGENTS.md`, reasons in ADRs.

**Checks.** If agents break a rule again and again, do not write it a second time in stronger words. Suggest a lint rule, a test or a script that `verify` and CI run. Confirm that it fails when the rule is broken. Then suggest shortening the rule to what the check does not say; that is a change to a rule, so it needs the user's yes, as under "If there are rules already". Hooks of one agent tool may help on one computer, but are never the only protection, because other tools do not run them.

## 4. Write `AGENTS.md`

Aim for about 60 to 100 lines. This is a guide, not a limit: never drop a rule to reach it, and a small project needs fewer. If there is little to shorten, say so. Write short instructions that somebody can check: "Run `make test` before every commit", not "Take care of quality".

| Section | Holds |
| :--- | :--- |
| Beginning | What the project is, in one sentence, and its main folders, one line each |
| Checks | The commands, and a link to `docs/development.md` for details, if it exists |
| Risky areas and approval | What a person confirmed: the areas, who approves, and what is never done without asking |
| Code | Rules for the code and for working on it that fit nowhere else |
| Commits and versions | The project's commit style, and how it bumps versions, if it does. With several apps: whether they share a version, and where each version is |
| Statuses | What Live means here, and Staged if the project uses it. With several apps that are deployed separately: what they mean for each |
| Documents | The link to `.rickshaw/documentation.md`, if the project follows that standard, with its own documents and exceptions |
| Where to look | Only if there are any: the table of scoped rules, and the project's own skills with when to use each |

Leave out a section that has nothing to say.

These do not belong in it:

- Rickshaw's own workflow, such as items, parts and reviews: the `rickshaw-*` skills hold it;
- procedures with steps: a skill;
- how the system works: `docs/architecture.md`;
- why something was chosen: `docs/adr/`;
- pieces of code and full lists of files, because they are soon out of date;
- what any agent does anyway, and what a check already says clearly. This never applies to a rule about safety or approval.

If several apps have long rules of their own for versions or deployment, put them in a scoped rule for each app, or in a skill if they are steps, as under "Choose the layers". `AGENTS.md` still says which apps there are, whether they are versioned and deployed together, and who approves what.

If the project does not follow the documentation standard, use its own places instead of the documents named here.

`CLAUDE.md` holds only the line `@AGENTS.md`. If it holds more now, those are existing rules: go on with the next section before you change it.

### If there are rules already

This applies whenever you remove, move or reword a rule in any file, also if there is no `AGENTS.md` yet and the rules are in `CLAUDE.md` or in the folder of one tool, and also for a small correction later. Nothing may be lost, so work from a list and not from memory:

1. List every rule in every file that you will change. One sentence can hold several.
2. Give each rule one result: **kept** in the same words, **reworded**, **moved** to `AGENTS.md`, a file that it links or a skill, **replaced by a check**, or **dropped**. "Moved" means in the same words. A rule that is moved and also shortened or split counts as reworded. Something that is wrong, out of date or that Rickshaw's skills already say is a suggestion to drop it, not a silent deletion. If a skill says only part of it, tell the user what would be lost.
3. Other wording must keep the meaning: who, when, "never", "always" and every exception. If you are not sure that it does, keep the old words.
4. Rules about safety, approval or a risky area get more care:
   - They stay in `AGENTS.md`, wherever the details go. The line there says by itself what is forbidden or who approves what, with every exception, because nobody is sure to open the linked file.
   - Never suggest dropping one because a Rickshaw skill says something similar, or because agents do it anyway. The skill's rule may be weaker: one approval in `rickshaw-pr`, for example, also covers some later pushes. If the two differ, tell the user how.
   - A new, general answer, such as "Anna approves what is risky", does not replace an older rule for one area, or its exceptions. Keep both, and ask if they do not fit together.
5. Show the user the list as a short table, "Rule | Result | Where". Put every rule that would be dropped or replaced by a check as a question, unless the user has answered it already. Show the old and the new words of every reworded rule, and for a rule about safety or approval whose details move elsewhere, the line that stays in `AGENTS.md`. Only rules that stay in the same words may be grouped. Below it, list the new rules, and for each the answer that it comes from.
6. Before you replace, shorten or delete a file, go through its old text line by line, and check for each rule there that it is in the list. Do this with the file open: a list made from memory or from headings misses rules. Look also in examples, tables, comments and half-sentences. Add every rule that is missing, with its result, and show the user the additions as in point 5, or say that there are none. An answer given before does not cover them.
7. Change the files only after the answer. A rule without a clear yes stays as it is. A rule that a new check will replace goes only once you saw that check fail.
8. Compare the old files with the new ones, `git diff` included, and go through the list once more.

## 5. Settings and project skills

Replace the placeholders in `.rickshaw/project.json` with what you found and what the user told you. `verify` must fail when a check fails, as you tried under "Inspect"; try it again if you changed it. Never put a token in the file. Then run `rickshaw doctor`. It also asks the tracker: if that cannot be reached yet, say so and go on.

Suggest a skill only for something that the project has and does repeatedly:

| The project has | Worth considering |
| :--- | :--- |
| A database, migrations or stored documents with a structure | `schema-change`: how to write, test and undo such a change |
| Several services or modules built the same way | `add-endpoint` or `add-module`: which files, in which order, and which existing one to follow |
| A web interface | Rickshaw's optional `ui-check`: add it to `skills` in `.rickshaw/project.json` and run `rickshaw install`. Do not write your own |
| A check that needs knowledge of its subject, such as prices or medical data | A skill for that check |

Do not repeat what a `rickshaw-*` skill does, such as planning, reviewing or opening pull requests. One or two good skills are better than many. Let the user choose before you write any.

Each one is two real files, never symlinks:

- `.agents/skills/<name>/SKILL.md`: at the top `name` and a `description` that says what it does and when to use it, because tools choose a skill by its description. Then the steps, the commands, an existing example in the code to follow, and how to tell that it worked. Rules without steps belong in `AGENTS.md` or a scoped file.
- `.claude/skills/<name>/SKILL.md`: the same `name` and `description`, then only "Read `.agents/skills/<name>/SKILL.md` and follow it exactly."

The name never starts with `rickshaw-`. If a shared skill or rule exists only in the folder of one tool, suggest moving it to `.agents/` or `AGENTS.md`, and let that tool's file point there.

## 6. Check and hand over

1. Every link leads to a file that exists, and every command that you wrote down exists. Run those that only build or check on this computer. Never run one to try it that deploys, publishes, migrates, or changes data or a shared system: list it as not run.
2. Each fact has one home; other places link to it.
3. Every risky area, approval rule and version rule was written down before or came from the user. Say which.
4. Run the `verify` command.
5. Commit on your branch, in the project's style.
6. Changed rules affect all later work, so get a review by a fresh session or subagent that follows the `rickshaw-review` skill (`.agents/skills/rickshaw-review/SKILL.md`). Its scope is the table of rules, if there were any, and the user's answers, word for word. Ask the reviewer to compare the old files with the new ones too, because the table may have missed a rule.
7. Show the user the result after the review: the new `AGENTS.md`, what moved where, what was dropped with their consent, and what is still open. If the project follows the documentation standard, name the documents that it still lacks, and suggest them as separate work: do not write them now.
8. Follow the `rickshaw-pr` skill (`.agents/skills/rickshaw-pr/SKILL.md`). Never push or merge without the user's approval.

For later upkeep, do only the steps that the request needs. A single new rule needs no full inspection. But whatever removes, moves or rewords a rule goes through the list under "If there are rules already", and "Check and hand over" always applies.

<!-- Installed by rickshaw 0.22.0. Do not edit: changes are lost on upgrade. 6824b3070e7a -->
