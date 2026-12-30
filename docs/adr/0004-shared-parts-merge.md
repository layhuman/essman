# ADR-0004: Concurrent edits to one package part are merged

- **Status:** Accepted
- **Date:** 2026-12-30

## Context
A shared document is a Yjs document with the body in a `Y.XmlFragment` (`"body"`) and every other part of the package as bytes in a `Y.Map` (`"parts"`). The body merges; a part does not. When two people edit one header, or both start a list, the part written last replaces the other, and paragraphs are left that refer to a list which no longer exists. Ids make it worse: `max + 1` gives both people the same number, so even a merge of the two parts would mix up their lists or comments.

The format is stored by hosts and outlives versions of essman. Documents shared before this decision must open, and an older essman must be able to open documents shared after it.

## Decision
1. **`"body"` and `"parts"` stay as they are.** `"parts"` still holds the complete bytes of every part. Three more top-level types stand beside it, named after it: `"parts.entries"`, `"parts.stories"` and `"parts.stamps"`. They are empty until somebody edits a part, so a part nobody edited keeps its bytes.
2. **Lists of things merge entry by entry.** For numbering, comments, comment replies, relationships, content types, styles and settings, each child of the root element is an entry with a key of its own (a list's id, a style's id). A change writes the changed entries to `"parts.entries"`, a `Y.Map` with keys `<part>|<entry>`; the value is the element as JSON, or `""` for a deleted one. The part everybody sees is the bytes with the entries laid over them. A part with a missing or repeated key is not split, and the last writer wins as before.
3. **Headers and footers merge character by character.** `"parts.stories"` holds a `Y.XmlFragment` for each header or footer that was opened for editing, with the same schema as the body. The part is written from it.
4. **A fragment is made the same way by everybody.** Two people can open one header at the same moment, and their two copies of its text must not add up. The fragment is therefore built in a separate Yjs document whose client id is a hash of the content, so that both produce the same update, which Yjs applies once. Its key holds a hash of the bytes it was made from and the Yjs id of the write that put them there, so that a fragment is never used again when the same bytes are written later. A cell, row, table or content control that a merge leaves empty, because two people each deleted one half of it, is dropped, whether or not anybody has the text open. A fragment that cannot be read (a newer essman, a faulty program) leaves the part as it was last written, and cannot be opened for editing.
5. **Stamps show who wrote last.** Each writer that knows this format also writes `"parts.stamps"`: the hash of the bytes and the key of the fragment they came from. If the hash does not match the bytes, an older essman wrote them: then its version of an entry wins over the stored one, also over a deleted one, and the fragment is made anew from its bytes.
6. **New ids belong to one client.** In a shared document, ids of lists, comments and new parts are drawn from a block of 1024 numbers that each session chooses at random among 2^20, below 2^30. The id of a relationship is a hash of its type and target, so that everybody gives the same link the same id. Documents that are not shared are numbered as before.

## Alternatives
- **One `Y.XmlFragment` per header, created by whoever comes first:** two people who open it together each create one, and one is lost, or both are filled and the text is there twice.
- **Every part as a Yjs tree:** merges everything, but changes the format for all documents, costs memory for parts that nobody edits, and gives up writing them back byte for byte.
- **Repairing duplicate ids after a merge:** the paragraphs of both people already use the same number, and nothing tells which list was meant.

## Consequences
- Two people can edit one header, and lists, comments, pictures and links made at the same moment all stay.
- Two changes to the same entry, such as the same setting, or resolving a comment while somebody writes its first reply, still end with the last one. So do the last section's properties, which are in the main part: two people who each add the first header at the same moment keep one of the two.
- An older essman sees the bytes last written, which can lack a change made at the same moment. When it deletes an entry that others have changed since the document was shared, the entry comes back. When it writes a part that still has an entry which others deleted, that comes back too. What it writes replaces entries that others changed at the same moment, as before. Each such write to a header leaves the old fragment behind in the document. All clients should be updated together.
- Block ids can collide, with a chance of about one in a million for each pair of sessions that create something at the same moment.
- Page numbers in a shared header are shown as stored while it is being edited, not as on the page, because the text is the same for everybody.
- If content that this version does not know arrives while somebody has the header open, the binding removes it for everybody, as it always did in the body. All clients should therefore be updated together, also for a later version that adds a kind of node.
- A program that reads the shared document itself must use `readSharedDocument` of `@essman/editor`, not the bytes in `"parts"`.
