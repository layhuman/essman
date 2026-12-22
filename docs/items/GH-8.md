---
id: GH-8
title: L5: Different first page, and odd and even pages
issue: https://github.com/layhuman/essman/issues/8
touches: packages/ooxml/src/props.ts, packages/docx/src/story.ts, packages/docx/src/context.ts, packages/editor/src/editor.ts, test/editor.test.ts, test/browser/pagination.test.ts
depends:
schema: no
---

# GH-8: L5: Different first page, and odd and even pages

## Scope

**Different first page, and odd and even pages:** commands to switch them on and off.

Roadmap item `L5`. The queue and its status live in `docs/roadmap/roadmap.md`; this issue mirrors it.

Engine commands only (no `@essman/react` toolbar or context-menu UI in this item).

## Acceptance checks

- `SECTPR_ORDER` and `SETTINGS_ORDER` exist in `packages/ooxml/src/props.ts`, and `w:titlePg` / `w:evenAndOddHeaders` are written via `setProp` and removed via `removeProp`.
- `withTitlePg(sectPr, on)` sets `<w:titlePg/>` in schema order when `on` is `true` and removes it when `false`, preserving attributes and all other children (including header/footer references).
- `setEvenAndOddHeaders(d, on)` sets `<w:evenAndOddHeaders/>` in `word/settings.xml` in schema order when `on` is `true` (creating a minimal `word/settings.xml` part with relationship and content type if missing) and removes it when `false` (no-op if the settings part is missing).
- Reading `evenAndOddHeaders` in `packages/docx/src/context.ts` treats both `w:val="0"` and `w:val="false"` as off (matching `titlePg`).
- `EssmanEditor` exposes `setDifferentFirstPage(on?: boolean, section?: number): boolean`, `differentFirstPage(section?: number): boolean`, `setEvenAndOddHeaders(on?: boolean): boolean`, and `evenAndOddHeaders: boolean` getter, plus `editor.commands.differentFirstPage(on?: boolean, section?: number)` and `editor.commands.evenAndOddHeaders(on?: boolean)`.
- Omitting `on` toggles the current value. For `differentFirstPage`, omitting `section` targets the open header/footer's section or the cursor's section.
- Toggling either setting updates the rendered page frames immediately (without requiring a reload), leaves any existing first/even header and footer parts untouched when switched off, notifies `onChange` and `onUpdate`, and closes the open header/footer editor if the edited page's slot type changed.
- Both settings work on multi-section documents (including sections ending at a paragraph inside a content control) and survive DOCX export and re-import.
- `pnpm verify` passes with no `NOT RUN` line.

## Plan

Approved 2026-12-22: Planned mode, single part assigned to `claude`. Engine commands only; no `@essman/react` changes.

### Part 1: Different first page and odd/even headers commands

**Goal:** Add headless OOXML helpers, editor API methods/getters, and `editor.commands` entries to switch **Different first page** (`w:titlePg`, per section) and **Different odd and even pages** (`w:evenAndOddHeaders` in `word/settings.xml`, document-wide) on and off, with unit and browser tests.

**Why:** Reading and pagination already support both flags (`packages/docx/src/context.ts`, `packages/editor/src/pages.ts`), but there is no API to toggle them.

**Files you may change:**
- `packages/ooxml/src/props.ts`
- `packages/docx/src/story.ts`
- `packages/docx/src/context.ts`
- `packages/editor/src/editor.ts`
- `test/editor.test.ts`
- `test/browser/pagination.test.ts`

**Files to leave alone:**
- Everything in `packages/react/` and `apps/playground/`
- `packages/editor/src/pages.ts` (unless you hit a real bug during testing; `refreshContext()` already calls `frames.invalidate()`)
- `packages/docx/src/export.ts`

**What to follow / existing code:**
- `packages/ooxml/src/props.ts`: follow `PPR_ORDER`, `RPR_ORDER`, `TCPR_ORDER`, `TBLPR_ORDER`. Add `SECTPR_ORDER` (ISO/IEC 29500-1 §17.6.17 `CT_SectPr`) and `SETTINGS_ORDER` (ISO/IEC 29500-1 §17.15.1.78 `CT_Settings`, making sure `evenAndOddHeaders` sits in its valid schema position relative to elements like `defaultTabStop`, `zoom`, `characterSpacingControl`, `compat`).
- `packages/docx/src/story.ts`: follow `withStoryReference` and `setFinalSectPr`. Add:
  - `withTitlePg(sectPr: XElement | undefined, on: boolean): XElement` using `setProp` / `removeProp` with `SECTPR_ORDER` and preserving `sectPr?.a`.
  - `setEvenAndOddHeaders(d: EssmanDocument, on: boolean): void` using `setProp` / `removeProp` with `SETTINGS_ORDER`. When `on` is `true` and `d.pkg.relatedPart(d.mainPart, REL_TYPES.settings)` is missing, create `word/settings.xml` with `ROOT_NS_ATTRS`, `pkg.ensureContentType("word/settings.xml", CT.settings)`, and `pkg.addRelationship(d.mainPart, REL_TYPES.settings, "settings.xml")`.
- `packages/docx/src/context.ts`: line 69 (`evenAndOddHeaders`) — match line 161 (`titlePg`) by checking `!== "0" && !== "false"`.
- `packages/editor/src/editor.ts`: follow `createHeaderFooter` (lines 698–726).
  - Factor a small private helper `updateSectionProps(section: number, update: (sectPr: XElement | undefined) => XElement): void` so both `createHeaderFooter` and `setDifferentFirstPage` share the exact same final-vs-paragraph-level `w:sectPr` logic (including `bodyBlocks` and `allowLockedContent` for content controls).
  - Factor a small private helper `currentSection(): number` that returns the open header/footer's section (via `this.frames?.slotAt(...)`) if `this.story` is open, otherwise the section of the body cursor (`this.view.state.selection.$from.pos`).
  - Add:
    - `differentFirstPage(section = this.currentSection()): boolean`
    - `setDifferentFirstPage(on?: boolean, section?: number): boolean`
    - `get evenAndOddHeaders(): boolean`
    - `setEvenAndOddHeaders(on?: boolean): boolean`
  - Add to `readonly commands`:
    - `differentFirstPage: (on?: boolean, section?: number) => this.setDifferentFirstPage(on, section)`
    - `evenAndOddHeaders: (on?: boolean) => this.setEvenAndOddHeaders(on)`
  - Return `false` if `this.opts.editable === false` (or if `section` is out of range for `setDifferentFirstPage`).
  - Before calling `refreshContext()`, if `this.story` is open, capture its current slot type (`this.frames?.slotAt(this.lastLayout, this.story.target.page, this.story.target.kind)?.type`). After updating and calling `refreshContext()`, check the new slot type; if it changed, call `this.closeHeaderFooter(false)`.
  - Call `this.opts.onChange?.(this)` and `this.opts.onUpdate?.(this)`.
  - When turning either setting **off**, remove the XML element (`w:titlePg` / `w:evenAndOddHeaders`) and leave any existing `first`/`even` header/footer parts and references untouched so nothing is lost.
- `test/editor.test.ts` and `test/browser/pagination.test.ts`: follow existing test helpers (see `test/browser/pagination.test.ts` around line 610 for the existing `w:titlePg` header/footer rendering test).
  - Unit/editor tests: `withTitlePg` on/off & schema order, `setEvenAndOddHeaders` on/off & schema order & missing `settings.xml`, reading `w:val="false"`, editor getters/commands toggling on/off on final section and non-final section (including inside a content control), keeping existing header/footer parts when toggled off, and export/re-import round-trip.
  - Browser test: open a multi-page doc with default, first, and even headers/footers; toggle `differentFirstPage` on/off and `evenAndOddHeaders` on/off; verify rendered `.essman-header`/`.essman-footer` text updates immediately for page 1, page 2, and page 3.

**Traps to watch:**
- `packages/ooxml` and `packages/docx` must use no DOM.
- Lower layers never import higher ones.
- Keep `pnpm verify` passing with **no** `NOT RUN` line.
- Do not touch `packages/editor/src/editor.ts` history behavior unnecessarily (`allowLockedContent` + `setMeta("addToHistory", false)` matches `createHeaderFooter`).
- If `this.lastLayout` exists when checking slot type before/after a toggle, remember that `refreshContext()` updates `this.ctx` immediately, while `this.lastLayout` may still hold the previous `sections` array until layout runs. Recompute slot check carefully (or compare against `sectionInfo(this.documentState, this.sectionProps(pageSection))` + `this.ctx.evenAndOddHeaders` so you don't read a stale `lastLayout.sections`).

## Notes

- Branch created from `main` which has 2 unpushed commits (`2433e56`, `42730b2` — Rickshaw worker config). Mention before pushing / opening PR.

## Outcome

<!-- Written when the work is finished: what changed, which checks ran, who reviewed it, what is left. -->
