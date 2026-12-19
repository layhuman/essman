# ADR-0002: Pages are made by measuring the DOM, with one layout for screen and print

- **Status:** Accepted
- **Date:** 2026-12-18 (written down 2026-12-19)

## Context
Word documents need real pages while editing, and a PDF that matches the screen. Writing a text layout engine would mean redoing shaping, bidirectional text, fonts and cursor movement. The browser already does these, but it has no page model for editable content.

## Decision
1. The document is rendered as one continuous editable column. `paginate()` measures lines and inserts spacer decorations that push content past page edges. The model is never changed by layout.
2. Paper, headers, footers and footnotes are drawn by separate page frames.
3. Print and PDF use the same pagination with a zero gap between pages. There is no second layout path.

## Consequences
- Editing, selection, input methods and accessibility stay native to the browser.
- Layout needs a browser, so server-side PDF runs headless Chromium.
- Line breaks depend on the fonts installed where it renders.
- Features that need text to flow between areas (columns, long footnotes that continue) need more work in this approach.
