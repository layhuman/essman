# ADR-0003: A host-independent engine with optional UI

- **Status:** Accepted
- **Date:** 2026-12-19

## Context
essman is published as open source and embedded in other products, which have their own toolbars, menus and frameworks. Some uses need no screen at all: conversion on a server, and PDF export.

## Decision
1. `@essman/ooxml`, `@essman/model` and `@essman/docx` use no DOM and run in Node.
2. `@essman/editor` is an engine: it draws the document and offers commands, state and events, without application chrome or a framework.
3. Toolbars and menus are optional and live in separate packages such as `@essman/react`. They use only the public API.
4. No package knows about a product that embeds it.

## Consequences
- A host can replace all of the UI, or use none.
- Anything the optional UI needs must first exist in the public API.
- Editing aids drawn inside the page, such as the header and footer label, belong to the engine and stay minimal.
