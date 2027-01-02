# Changelog

All `@essman/*` packages share one version.

## 0.2.0

**Security**

- Text from a document is escaped wherever it reaches generated CSS, and the print page has its own Content Security Policy.
- SVG pictures are shown with `data:` URLs.
- Cursor states of other people are checked before they are drawn.

Everybody on `0.1.0` should update. `^0.1.0` does not include this version.

**Added**

- Change page size, orientation and margins.
- Choose how a picture is placed: in line, behind or in front of the text, aligned, or as wide as the page.
- Select a picture behind the text with a click.
- PDF import keeps embedded pictures.

**Changed for hosts**

- A strict Content Security Policy must allow `img-src data: blob:` ([embedding](docs/embedding.md)).
- The page from `printableHtml()` allows inline styles and `data:` pictures only: no scripts, web fonts or remote pictures.
- A cursor colour must be `#` and six hex digits; any other becomes orange.

## 0.1.0

First release, 2026-12-30.
