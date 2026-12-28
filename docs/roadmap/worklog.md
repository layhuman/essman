# Roadmap Work Log (history)

> **No longer used since 2026-12-23** ([PD-17](../decisions.md)). What happened after that is in [docs/items/](../items/) and `git log`. Some links in this file no longer work, because the files they name were removed on 2026-12-28.

Step-by-step record of work on [roadmap.md](roadmap.md). Newest entry first. Its rules were removed with the old workflow.

## Context for a new agent (read once)

- **State (2026-12-19):** phases 1 and 2 are on `main`; phase 2.5 steps 1–4 are on the branch `phase-2.5`. Nothing is pushed or published; `origin` is `layhuman/essman`, which is public.
- **Where to start:** [architecture.md](../architecture.md) for how it works, [testing-and-debugging.md](../testing-and-debugging.md) for checks and known failure modes.

---

## 2026-12-22 L10 No blank page for an empty section break (Rickshaw, [GH-25](../items/GH-25.md))

---

## 2026-12-22 L5 Different first page, and odd and even pages (Rickshaw, [GH-8](../items/GH-8.md))

---

## 2026-12-22 B3 The toolbar's link field (Rickshaw, [GH-24](../items/GH-24.md))

---

## 2026-12-22 Direct: set up the Rickshaw trial

- **What changed:** Rickshaw's lead and worker skills, its settings (`.rickshaw/project.json`) and the trial rules (`.agents/rules/rickshaw-trial.md`); `AGENTS.md` routes to them (PD-14). `B3` completes a bare address to `https://` (PD-13).
- **Verification:** `pnpm verify` passes (agent files only); `rickshaw items` reads the board.
- **Review:** a subagent with fresh context: no blockers; its should-fixes are in the trial rules. Those fixes were not reviewed again.
- **Next:** the owner pushes `main`, then a new session leads `GH-24` (`B3`).

## 2026-12-22 R5 Layout tests independent of the installed fonts

- **What changed:** Four tests in `test/browser/pagination.test.ts` no longer depend on which font a machine has. `fill(pages)` builds text for the narrow case (CI's Carlito; DejaVu is about 70% wider and only adds pages), the first line of a page is measured as the line box, and the split-rows test makes every row taller than a page. `docs/testing-and-debugging.md` names the fonts CI installs and how to run the tests with them locally. Nothing asserted was loosened; the row test asserts more.
- **Verification:** `pnpm verify --all` with the private corpus: 13 checks pass, after `R6`. The implementer ran all 40 layout tests with DejaVu, the Windows fonts and CI's fonts.
- **Review:** coordinator session, no findings.
- **Notes:** R5 found that the one CI failure that was not about fonts was a product bug in PDF export (`R6`). The only Chromium installed here is now 1208, the same build as CI.
- **Next:** push `main`; read the CI result.

---

## 2026-12-22 R6 Mixed-size PDFs

- **What changed:** Printing a document whose pages have different sizes no longer shrinks it or misnames page sizes on Chromium 1208 (`packages/editor/src/print.ts`, `editor.ts`). The print document hides horizontal overflow (`overflow-x:hidden` on `html,body`). Instead of one copy of the page stack per run of equal pages, the one stack's blocks are stamped with the run they print on (`stampRuns`) and Chromium fragments it into the runs' named page sizes; each block's text column is shifted into its run's page box, and a page-filling spacer that crosses a run boundary gets a zero strut so it is cut instead of moved whole. Used by both `printableHtml()` and `printLayout()`.
- **Verification:** `pnpm verify --all` with the private corpus: 13 checks pass. On the 5 corpus documents with more than one page size, `main` printed wrongly sized pages in 3 (pages 1 and 2, 2, and 1); with this change none. The test for sections fails on plain `main` and passes.
- **Review:** coordinator session, no findings.
- **Notes:** The coordinator's own suggestion in the row (`overflow-x:hidden` alone) was incomplete: it fixed the scale and the first words but left the last page of a run misnamed; the implementer found that. This is a bigger change than the row said. It could only be tested on Chromium 1208; whether newer builds still need the overflow rule is unknown, and the rule is harmless there. The code uses a few measured offsets (a 2px margin when naming a block's run, a zero-width strut), covered by the PDF tests for sections, split rows, footnotes and content controls.
- **Next:** `R5` (parked on `ready/R5`, font-independent layout tests), then push and read CI.

---

## 2026-12-21 B2 A link survives a re-read of the page

- **What changed:** The link mark always writes `data-essman` on the page, so when something outside the view changes an attribute on a link's element (a browser extension, a host script) and the view re-reads it, the exact mark comes back instead of a bare `href`. Before, a file link lost its `w:` attributes, an in-document link lost its `w:anchor`, and a link with a target that is not live lost its hyperlink entirely.
- **Verification:** `pnpm verify --all` with the private corpus: 13 checks pass. The new test fails without the change.
- **Review:** coordinator session, no findings.
- **Notes:** Only an attribute write on the `a` element triggers it; typing and composition inside a link do not. The field, insertion and deletion marks render their attributes only in clipboard mode and share the exposure (not queued yet).
- **Next:** see the roadmap's order of work.

---

## 2026-12-21 B1 Copy and paste in headers and footers

- **What changed:** The header and footer editor now serializes the clipboard like the body editor, through the shared `packages/editor/src/clipboard.ts`, so a copied run or paragraph keeps its OOXML properties and a link with a target that is not live survives. `buildDocx` can place `{LINK}` targets in any part.
- **Verification:** `pnpm verify --all` with the private corpus: 13 checks pass. The two copy-from-header tests fail with the fix removed.
- **Review:** coordinator session, no findings.
- **Notes:** Copies from the body into a header already worked.
- **Next:** see the roadmap's order of work.

---

## 2026-12-21 R4 CI runner

- **What changed:** The CI job runs on `ubuntu-24.04`. `ubuntu-latest` became Ubuntu 26.04, which Playwright 1.58.2 does not support, so the first CI run stopped at the Chromium install.
- **Verification:** `pnpm verify --base main`: 13 checks pass. The CI result itself is not yet known: it needs a push.
- **Review:** coordinator session, no findings. One changed line plus a comment.
- **Notes:** `phase-2.5` was merged into `main` and pushed on 2026-12-21; the first CI run failed only at this step. Layout tests will run in CI for the first time after the fix, with other fonts than the local machine's.
- **Next:** the owner pushes; the coordinator reads the CI result. Then `B1`–`B3`, `L10`.

---

## 2026-12-21 R3 Test timeout

- **What changed:** `vitest.config.ts` sets `testTimeout` to 30 seconds. The default of 5 seconds failed correct tests when several sessions ran the gate at once.
- **Verification:** `pnpm verify`: 13 checks pass. The implementer showed that a correct 6-second test fails at 5 seconds and passes at 30, and that a 35-second hang still fails at 30; no test was skipped or removed.
- **Review:** coordinator session, no findings.
- **Next:** `B1`, `B2`, `B3` (after `U1`, which has landed), `L10`; merge `phase-2.5` into `main` when the owner says so.

---

## 2026-12-21 U1 Context menu

- **What changed:** `@essman/react` has a right-click menu, on by default and off with `contextMenu={false}` (`packages/react/src/ContextMenu.tsx`). Cut, copy and paste; add, edit and remove a link in an inline field; insert and delete rows and delete the table; edit or close the header and footer; Shift+F10 and the Menu key open it at the cursor. Ctrl+right-click and clicks outside the document keep the browser's menu. The engine gained a public `zoneAt` and a new `placeCursor(clientX, clientY)`. The gate has a `react` area.
- **Verification:** `pnpm verify --all` with the private corpus: 13 checks pass. The resize test fails when its fix is removed.
- **Review:** coordinator session, two rounds. Round 1: the resize listener was the browser's `window.close` (no local `close`), and the browser's own URL validation blocked `#bookmark` and hid the menu's own message. Both fixed.
- **Screens:** the menu at 360, 768 and 1280 px, console clean, screenshots read by the implementer; I read the 360 and 1280 px ones.
- **Notes:** `B3` reuses the menu's link field for the toolbar.
- **Next:** `B1`–`B3` and `L10`; push the branch and see CI run for the first time.

---

## 2026-12-20 L1b Content controls in the body and in table cells

- **What changed:** A block `w:sdt` in the body or in a table cell imports as the `sdt_block` that headers already use, so it is laid out, paginated and edited like the text around it. One walk (`bodyBlocks`, `sections.ts`) replaces the five separate walks over the body's blocks: section geometry, insets, pagination, cell splitting and the search for a section's paragraph. Insets go on the blocks inside a control, spacing looks across a control's edge, and adding a header to a section that ends inside a locked control passes the lock.
- **Verification:** `pnpm verify --all` with the private corpus passed, though two checks needed a re-run: the machine was overloaded by other sessions and two tests hit their 5-second limit (one stress document takes 2.3 seconds with or without this change). Measured on all 137 documents before and after, with the Windows fonts: page counts changed in 4, all of which contain controls; 3 now equal Word's own saved page count and the 4th is 1 over (was 2 short); the number equal to Word's count went from 99 to 102; no document has a new line outside its page body. All 24 documents with controls round-trip with every control id unchanged, including the 7 that repeat an id.
- **Review:** coordinator session, one round, no blockers.
- **Notes:** Without the Windows fonts, two more documents changed their page count, one of them because essman lays out floating tables in the text flow (now listed under known gaps). Content controls bound to data are read-only (PD-11; README).
- **Next:** `U1`; then the follow-ups found in `S1` and here, once queued.

---

## 2026-12-20 R1 Package builds

- **What changed:** `pnpm build` works again and runs in `pnpm verify` (`build` area, about 20 to 40 seconds). The root aliases `typescript` to the TypeScript 6 compatibility package for tsup's declaration step, with TypeScript 7 as `@typescript/native`; `tsc` is still 7.0.2. The build script's filter is quoted, `allowBuilds` lets esbuild's install script run, and `@essman/pdf` builds its browser bundle and ships only `dist/`. The gate checks that each package has its outputs (the PDF bundle by name), that bundles import `@essman/*` and React instead of inlining them, and that `pnpm pack` has no `workspace:` ranges and no `src/`.
- **Verification:** `pnpm verify --all` with the private corpus: 12 checks pass. My own: the packed packages installed in an empty project, converted a document both ways and rendered a PDF from the published layout. With the PDF bundle step removed, the gate fails.
- **Review:** coordinator session, two rounds. Round 1: the PDF bundle was only required because the build script named it, so removing the step would have passed.
- **Notes:** An editor that uses the workspace's `typescript` now sees version 6; `pnpm typecheck` uses 7. tsup 9.0.0 ignores the compatibility package it tells users to install, which may deserve an upstream report. Nothing has been published.
- **Next:** `U1`, then `L1b`.

---

## 2026-12-20 L1a Editing rules for content controls

- **What changed:** Block content controls follow Word's rules (`packages/editor/src/sdt.ts`, used by the body and the header/footer editor). `contentLocked`, `sdtContentLocked` and data-bound controls refuse local changes to their content, `sdtLocked` and `sdtContentLocked` ones cannot be deleted, collaborators' changes, loading and undo or redo always pass. The first edit clears `w:showingPlcHdr` in the same undo step. Backspace and Delete never join across a control's edge, and remove an empty paragraph beside one. The export gives a copy's `w:id` a fresh unique one. Body controls are still opaque until `L1b`, so this shows in headers and footers.
- **Verification:** `pnpm verify` with the private corpus: 9 checks pass. Probes of my own: typing, deleting and bold in all three lock types; insert, undo twice and redo of a locked control; empty paragraphs on both sides; ids in both orders.
- **Review:** coordinator session, two rounds. Round 1 found: the `sdtContentLocked` content lock did not apply at all, undo of an inserted locked control was refused and froze the history, an opaque control's id was not counted, and an empty paragraph beside a control could not be deleted. All fixed in round 2.
- **Notes:** When an `sdt_block` sits in the body (`L1b`), a section break inside a locked control makes `createHeaderFooter` need `allowLockedContent`. Controls are only renumbered when two use the same id, so a real file that already repeats one will change on export; `L1b` must check the corpus for that.
- **Next:** `R1` (one finding open), `U1`, then `L1b`.

---

## 2026-12-20 S1 Check link targets

- **What changed:** A link is clickable only for `http`, `https`, `mailto`, `tel`, `ftp` and `#anchor` targets (`safeLinkTarget`, `packages/model/src/links.ts`). Others render without `href`; the model and the export keep the original target. `setLink` refuses them.
- **Verification:** `pnpm verify` on `phase-2.5` with the private corpus: 9 checks pass. With the old `schema.ts` and `commands.ts`, 4 of the new tests fail.
- **Review:** coordinator session, which did not write the change. No blockers.
- **Notes:** In the local corpus, 4 `file:` links and 1 link without a scheme are no longer clickable, as planned. Found, not yet queued: (1) the header and footer editor has no clipboard serializer, so copy and paste there loses OOXML attributes, and an unsafe link is lost; (2) a DOM re-read of a link element can drop the link; (3) the toolbar does nothing, without saying why, when an address like `example.com` is refused.
- **Next:** `R1`, `U1`, `L1a` as they arrive.

---

## 2026-12-19 Direct: coordinator and implementer roles; batch 1 planned

- **What changed:** The workflow rule has a "Roles" section: Claude Code plans, reviews and lands; Kilo Code sessions implement and signal with a `ready/<ID>` branch (PD-9, PD-10). The plan for `S1`, `R1` and `U1` is approved.
- **Verification:** `pnpm verify` (agent config and hygiene).
- **Review:** author's second pass; no independent reviewer.
- **Next:** implementers build `S1`, `R1` and `U1`; the coordinator plans `L1`.

---

## 2026-12-19 Direct: GitHub tracker

- **What changed:** `origin` added; the board `essman` (project 2) created with the roadmap's statuses; issues #1–#20 created, one for every roadmap row. IDs are in the roadmap's tracker block. The AI credit lines were removed from the five earlier commits, so their hashes changed.
- **Verification:** `pnpm verify`; every issue is on the board with its owner and the status of its row. After the rewrite, content, authors and dates of every commit are unchanged.
- **Review:** author's second pass; no independent reviewer.
- **Next:** `S1`.

---

## 2026-12-19 Direct: adopt the agent methodology

- **What changed:**
  - The portable core (the workflow rule and 13 skills) is copied unchanged. The profile is new: `AGENTS.md`, `CLAUDE.md`, `platform-principles.md`, `ui-ux.md`, `mcp-servers.md`, the skills `schema-change` and `fidelity-check`, and `.claude/`.
  - `pnpm verify` (`scripts/verify.mjs`) maps changed paths to checks and runs them side by side. Its `hygiene` check also rejects private documents. It reports skipped tests.
  - New docs: standard, principles, testing guide, decisions, three ADRs for decisions already in the code, this log and the roadmap. CI runs the gate.
- **Verification:** `pnpm verify --all` passes with no skipped tests. The core files are byte-identical to their source. A failing command turns the gate red. The three round-trip parts together cover every local document once. All links in the docs resolve.
- **Review:** author's second pass over the diff; no independent reviewer.
- **Notes:** The original gate reported a failing check as `PASS` when it had no hint for the failure; this copy fixes that and has a test for it. CI has not run yet, because there is no remote. Found on the way: `S1` and `R1`.
- **Next:** the owner confirms the order of work; then `S1`.
