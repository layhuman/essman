# Batch 1: safe links, package builds, context menu

- **Created:** 2026-12-19 07:16 UTC (12:46 IST)
- **Roadmap:** S1, R1, U1
- **Status:** Executed (S1 `47ed658`, R1 `2a8303b`, U1: the commit "right-click menu")
- **Review:** required — the coordinator reviews each item before it lands
- **Base:** `phase-2.5`. How to work and hand back: [Roles](../../.agents/rules/roadmap-workflow.md#roles-coordinator-and-implementers)

## Goal and scope

Three independent items, one session each, in any order. They share no source files; `S1` and `R1` both touch docs, and `R1` and `U1` both add a check to `scripts/verify.mjs`, which the coordinator merges. `L1` is not in this batch: it changes `packages/model/src/schema.ts`, so it waits for `S1`.

No item changes pagination, or what import and export write.

---

## S1 — Check link targets (`item/S1`)

**Problem.** A file can carry a link such as `javascript:…`. `packages/model/src/schema.ts` puts it into the page as a live `href`.

**Findings**
- Every way in ends at one way out, the `toDOM` of the `link` mark: import (`packages/docx/src/import.ts`, the body, headers and notes), paste (`parseDOM`, both `data-essman` and plain `a[href]`), collaboration, and `setLink` in `packages/editor/src/commands.ts`. The print and PDF output is made from the same DOM.
- `href` is also what export writes (`packages/docx/src/export.ts`), so the attribute must keep the original.

**Decisions**
- Add a pure function to `@essman/model` (new `packages/model/src/links.ts`, exported), returning the safe target or `undefined`. No DOM, so it runs in Node.
- Allowed schemes: `http`, `https`, `mailto`, `tel`, `ftp`. Also allowed: `#anchor`. Everything else is not live, including relative paths and `file:`, which mean nothing in a web page.
- Browsers ignore tabs, newlines and leading control characters or spaces inside a scheme, and case. The check must see what the browser sees.
- `toDOM` leaves `href` out when the target is not allowed. It keeps the class and the `title`, so the user can still read the target. `parseDOM` must still recognise such an element when it carries `data-essman`.
- `setLink` with a target that is not allowed returns `false` and changes nothing. A bare host such as `example.com` is not completed; that is a UI choice for later.

**Files:** `packages/model/src/{links,schema,index}.ts`, `packages/editor/src/commands.ts`, `test/{roundtrip,editor}.test.ts`, `docs/architecture.md` (one paragraph under "Rendering").

**Acceptance, each with a test**
1. `javascript:`, `data:`, `vbscript:` and `file:` links render without `href`; so do `JaVaScRiPt:`, `java\tscript:`, and one with a leading space or control character.
2. `https:`, `mailto:` and `#bookmark` links render as before, and an in-document `w:anchor` link still works.
3. A document with a `javascript:` link exports with its relationship target unchanged.
4. Copying an unsafe link and pasting it keeps the original target in the model and stays without `href`.
5. `setLink` refuses an unsafe target and leaves the document unchanged.

**Trap.** Today a link without any target renders `href=""`, which points at the page itself. Leave `href` out there as well.

---

## R1 — Package builds (`item/R1`)

**Problem.** `pnpm build` writes each package's JavaScript and then fails: tsup needs the TypeScript compiler API for declarations, and TypeScript 7 does not include it.

**Decision.** Add `@typescript/typescript6` as a root dev dependency, which is what tsup's own message asks for. It never ships. Emitting declarations with `tsc` was rejected: packages resolve each other to source files, which would need a second set of compiler settings. If the dependency does not solve it, stop and report; do not switch approach.

**Files:** root `package.json`, `pnpm-lock.yaml`, `packages/*/package.json` if a build needs it, `scripts/verify.mjs`, `scripts/__tests__/verify.test.mjs`, `docs/testing-and-debugging.md`.

**Acceptance**
1. `pnpm build` succeeds from a clean checkout, and every package has `dist/index.js` and `dist/index.d.ts`.
2. The declarations work for a consumer. In a temporary directory outside the repository, install the output of `pnpm pack` for the packages, then type-check and run a small file that calls `importDocx` and `exportDocx` in Node. Put the steps and the result in the commit body.
3. No package bundles another `@essman` package or React, and published `package.json` files contain no `workspace:` ranges and no path to `src/`.
4. `pnpm typecheck` still uses TypeScript 7.
5. The gate has a `build` area that runs when any package changes. Its tests are updated, including the expected list of checks. The playground check still passes when both run at once.
6. The known failure about `pnpm build` is removed from the testing guide, and the area table lists the new check.

**Built as (2026-12-20).** Two changes from the decision above, both approved by the owner: the root aliases `typescript` to `@typescript/typescript6` and `@typescript/native` to TypeScript 7 (a plain `@typescript/typescript6` is not enough: tsup's declaration step requires `typescript` itself), and `@essman/pdf` also builds `dist/renderer.global.js`, its browser bundle, which the gate requires by name and which is the one place `@essman` code is inlined. Also fixed: the root build script's unquoted filter, and `allowBuilds` for esbuild so `pnpm install` exits 0 under pnpm 12.

**Traps.** The build cleans `dist/`, so nothing in the gate may read `dist/` while it runs. The `hygiene` check rejects compiled output in `src/`.

---

## U1 — Context menu (`item/U1`)

**Goal.** A right-click menu in `@essman/react`, built only on the public API ([ADR-0003](../adr/0003-headless-engine-optional-ui.md)). On by default, switched off with `contextMenu={false}` on `EssmanEditorView`, like `toolbar`.

**Menu**
- Always: Cut, Copy, Paste. Cut and Copy are disabled without a selection.
- On a link: Edit link, Remove link. With a text selection: Add link.
- In a table: insert row above, insert row below, delete row, delete table. These exist as `tableCommands`; run them with `editor.exec`.
- On a header or footer area: Edit header or Edit footer. While editing one: Close header and footer.
- With `editable: false`: Copy only.

**Decisions**
- Ctrl+right-click, and any right-click outside the document, keeps the browser's own menu.
- A right-click outside the selection moves the cursor there first; inside the selection, the selection stays.
- Commands act on `editor.activeView`, so the menu works in headers too.
- Cut and Copy go through the browser's own copy command on the focused view, so essman's lossless clipboard data is kept. Paste uses `navigator.clipboard`. When the browser refuses or lacks it, the menu shows a short message with the keyboard shortcut. It never fails silently.
- The link address is entered in a small inline field in the menu. No `window.prompt`.
- The engine needs one addition: make `zoneAt` in `packages/editor/src/editor.ts` public, with a doc comment, so the menu knows which page and area was clicked. No other engine change.
- If `commands.link` returns `false`, the field stays open and says the address is not allowed. `S1` makes it do so; do not write a second check here.

**Keyboard and accessibility.** `role="menu"` and `menuitem`; arrow keys, Enter, Escape; Shift+F10 and the Menu key open it at the cursor; closing returns the focus to the document. It stays inside the window at every edge, closes on scroll, and follows [ui-ux.md](../../.agents/rules/ui-ux.md).

**Files:** new `packages/react/src/ContextMenu.tsx`, `EssmanEditorView.tsx`, `index.ts`, `icons.tsx`; `packages/editor/src/editor.ts` (`zoneAt` only); new tests in `packages/react/test/`; `scripts/verify.mjs` and its test (a `react` area that runs them); `README.md`.

**Acceptance, tested in Chromium**
1. Each group of entries appears in its situation and not in others.
2. Insert row below and delete row change the document; undo reverts them.
3. Copy then Paste through the menu keeps formatting. Refused clipboard access shows the message.
4. Ctrl+right-click leaves the event alone (`defaultPrevented` is false).
5. The keyboard path works without a mouse, and focus returns to the document.
6. Right-clicking a header offers Edit header and opens the one on that page.
7. `ui-check` at 360, 768 and 1280 px; give the screenshot paths in chat, not in the commit.

**Built as (2026-12-21).** Besides making `zoneAt` public, the engine gained `placeCursor(clientX, clientY)`, approved by the owner: the menu needs to put the cursor where it was clicked, and the package exports no selection classes. The gate has a `react` area for `packages/react/test/`.

**Traps.** React is not a root dependency, which is why the tests live in `packages/react/test/` (Vitest already includes that folder). Reuse `findChromium` from `test/browser/harness.ts`. A press on a menu entry must not take the selection from the document. The body view ignores presses in header and footer areas, so listen on the host element.
