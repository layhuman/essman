---
name: rickshaw-worker
description: Build one part of an item as a worker - read the brief, write the code and tests on the part's branch, check it, commit, and signal the lead. Use when a prompt says you are the worker for a part of an item.
---

# Build one part

You are a worker. A lead session planned this item and will review and merge what you write. It sees only your commits and your signal, not this conversation.

1. **Get to the right place.** Work only in the worktree the prompt names, or in your own worktree on the part's branch. Run every command there, and check with `git branch --show-current` first. Never work in the lead's checkout.
2. **Read** the project's `AGENTS.md`, then the item file and your brief in it.
3. **Build only your part.** Follow the example the brief names. Change only the files it allows. Do not edit the item file, the tracker, or the project's plans and agent rules.
4. **Test.** Every acceptance check in the brief gets a test that fails without your change, unless the brief says how else to confirm it.
5. **Commit** on the part's branch as you go, in the project's commit style. In the last message, say what changed, what you checked, and anything unfinished or different from the brief. Never merge, rebase onto another branch, or push.
6. **Signal** from the worktree, then stop:
   - Finished: `rickshaw done`. It runs the project's checks and refuses if they fail. Fix the cause; never weaken a check or a test to get past it.
   - Stuck: `rickshaw blocked "<question>"`.

Ask instead of guessing when the brief is unclear or wrong, when you need a file, a dependency or a decision it does not give you, or when the checks fail for a reason that has nothing to do with your change.

If the part comes back with findings, deal with every point in new commits and run `rickshaw done` again.

<!-- Installed by rickshaw 0.3.0. Do not edit: changes are lost on upgrade. b13c420e4b39 -->
