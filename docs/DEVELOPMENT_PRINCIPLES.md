# Development Principles

The lasting engineering rules of essman, with their reasons. `AGENTS.md` §2 has the short form.

## 1. Fidelity
- **Never lose content.** People trust an editor with contracts. A construct essman does not understand is kept verbatim and written back, not simplified.
- **The stored form is OOXML.** CSS is derived from it. The other direction loses information: many different property lists give the same CSS.
- **Fidelity is tested, not claimed.** Every document in the corpus must round-trip. The canonicalisation in `test/canonical.ts` lists exactly what may differ.
- **Behave like Word.** When the specification and Word disagree, follow Word and note it in a comment or in `architecture.md`.

## 2. Layers and independence
- **Lower layers never import higher ones** ([ADR-0003](adr/0003-headless-engine-optional-ui.md)). The document layers run in Node, so a server can convert without a browser.
- **The engine has no chrome.** Toolbars and menus are optional packages built on the public API. If one needs something the API lacks, extend the API.
- **No host knowledge.** essman is a library. Nothing in it names or assumes a product that embeds it.

## 3. Layout
- **One pagination** for screen, print and PDF ([ADR-0002](adr/0002-dom-measured-pagination.md)), so the page number on screen is the page number in the PDF.
- **Assert on measured positions.** A layout test checks where lines land, not that some element exists.

## 4. Collaboration
- **Attributes are plain JSON**, because Yjs stores them. No class instances, functions or DOM nodes.
- **Shared documents outlive versions.** Change the model additively.

## 5. Safety
- **An opened file is untrusted.** Its text is inserted as text, its markup is never interpreted as HTML, and its link targets are checked before they reach the page.
- **Private documents stay on the machine they are on.** See `fixtures/private/README.md`.

## 6. Dependencies
- Prefer none. Each runtime dependency of a published package needs a reason, a licence compatible with MIT and Apache-2.0, and the user's approval.

## 7. Verification and history
- Every behaviour change has a test that asserts it. `pnpm verify` passes before a commit.
- A test is never weakened, skipped or deleted to get a pass.
- Commits follow `.agents/rules/roadmap-workflow.md`, section "Commits".
