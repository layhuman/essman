---
name: fidelity-check
description: Check import, export, layout or PDF output against real Word documents, without leaking any of them — corpus round trip, page-count and layout comparison, and turning a failure into a synthetic test. Use after a change to the model, import, export, pagination or print, and when a user reports that a document looks wrong.
---

# Fidelity check (repository profile)

Rules: [platform-principles.md](../../rules/platform-principles.md); environment and commands: [docs/testing-and-debugging.md](../../../docs/testing-and-debugging.md).

## Privacy

`fixtures/private/` holds real documents on this machine only. Never commit them, quote their text, or describe a party named in them; in logs and commit messages use neutral words ("a 14-page agreement"). Output made from them goes to a temporary directory outside the repository.

## Procedure

1. **Round trip:** `pnpm exec vitest run test/roundtrip.test.ts` covers the sample and every `.docx` under `fixtures/private/`. Say how many private files ran; with none, only the sample was checked.
2. **Layout:** for the documents that use the changed feature, compare with the state before the change:
   - page count;
   - lines outside a page body (`inspect` in `test/browser/entry.ts`);
   - page errors, and whether layout settles.

   Write the probe as a temporary test beside `test/browser/`, run independent groups of documents side by side, and delete it afterwards.
3. **Against Word:** Word's own page count or a PDF saved from Word is the reference. Another application's rendering is only a hint. Lines break differently when a font is missing, so install the document's fonts or metric-compatible substitutes first.
4. **PDF:** `pnpm exec vitest run test/pdf.test.ts`, then look at the pages the change affects.
5. **A failure becomes a synthetic test:** rebuild the smallest document that shows the problem with `test/build-docx.ts`, see it fail, fix it, see it pass.
6. **Report** what ran (number of documents, page counts that changed and why) and what is still wrong. A remaining difference becomes an item (`rickshaw-intake`) or a line under "Known gaps" in `README.md`.
