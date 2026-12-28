---
name: rickshaw-release
description: Update the tracker after a deployment, so that every item in it shows as Staged or Live. Use when the user says that something was deployed, released or published, or asks what a deployment contains, in a project that has .rickshaw/project.json. It does not deploy anything.
---

# Record a release

You make the tracker match what is running. You do not deploy, publish, tag or push.

The project's own rules (`AGENTS.md` and what it links) add to this skill, for example what Staged and Live mean here. A project without a staging environment goes straight to Live.

1. **Find the commit that is running.** Take it from the deployment itself: its log, its tag, or the version it reports. The newest commit on the main branch is often not the one that was deployed. If you cannot tell, ask the user.
2. **Look:** `rickshaw release Staged <commit>`, or `rickshaw release Live <commit>`. This changes nothing. If the repository has several apps that are deployed separately, add the label of the one that was deployed, such as `--label app:web`. If you do not know its label, or the items have none, ask the user: without `--label`, items of apps that were not deployed would change too. On YouTrack, ask whether these tags are shared with the whole team: a private tag of a colleague does not show, and an item of several apps then looks like an item of one. It lists:
   - the items in that commit, which would change;
   - finished items that were merged later, which stay as they are;
   - with `--label`, items that also belong to other apps, only to other apps, or have no such label. `--yes` changes none of them. For those of several apps, ask the user whether every app that needs them is deployed;
   - items it cannot judge, because they have no finished item file. For each one, look for its ID in `git log <commit>` and in merged pull requests, and tell the user what you found.
3. **Ask the user to approve the list.** Say that Live also closes the issues. If something did not work after the deployment, leave its item out: use `rickshaw move <ID> <status>` for the others instead of step 4.
4. **Apply:** run the same command with `--yes`, and the same `--label` if you used one. If it stops part-way, run it again: it skips what is done. If it says that only maintainers may do this, give the user the list and the names, and do not change the statuses with another tool.
5. **Items it could not judge,** and those of several apps, change one at a time with `rickshaw move <ID> <status>`, and only those the user confirmed.
6. **Tell the user** what changed, and what is merged but not deployed yet. If they want release notes, write them from the Outcomes in the item files, for the people who will read them.

If a deployment was rolled back, ask the user what is running now, and move the affected items back with `rickshaw move <ID> Merged`, or Staged. An issue that was closed by Live has to be reopened in the tracker as well. If the project has maintainers, only they can move an item back from Live.

<!-- Installed by rickshaw 0.22.0. Do not edit: changes are lost on upgrade. eda88f7ad2f4 -->
