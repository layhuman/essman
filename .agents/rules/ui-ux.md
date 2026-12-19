---
description: "UI rules for this repository: engine versus optional UI, toolbar conventions, states, minimum sizes, and the standard widths and URL for browser checks."
---

# UI & UX Rules

Two things render here, with different rules: the **document** (pages, text, headers) and the **chrome** around it (toolbar, menus, the playground).

## The document
1. It looks like Word. Sizes, colours and fonts come from the file, so no theme tokens apply to it.
2. Its CSS is generated in `packages/editor/src/stylesheet.ts`, scoped to the editor's own root, and must not leak into or depend on the host page.
3. The evidence for a layout change is a layout test that measures positions; a screenshot is extra.

## The chrome
1. It lives in `@essman/react` or the playground, never in `@essman/editor` ([ADR-0003](../../docs/adr/0003-headless-engine-optional-ui.md)). It is optional and drives the editor only through the public API.
2. Reuse the toolbar's existing classes and colours (`packages/react/src/Toolbar.tsx`) and the icons in `icons.tsx`.
3. Minimum text size 12 px; controls at least 28 px high; a visible focus ring; an accessible name on every control; toggles carry `aria-pressed`.
4. Clicking a control never takes the selection away from the document.
5. Behaviour follows Word where Word has one (shortcuts, toggles, menu wording).
6. No `window.alert`, `confirm` or `prompt` in a package. The playground's one `alert` is known; replace it when touched.
7. The toolbar wraps on narrow screens. Only the document area may scroll sideways, because a page has a fixed width.

## Browser checks (`ui-check`)
- **URL:** `http://localhost:5173` (`pnpm dev`). It opens the sample agreement.
- **Standard widths:** 360, 768 and 1280 px.
- **States worth capturing:** the sample, a new document, a header being edited, the collaboration demo.
- **Dark mode:** none.
