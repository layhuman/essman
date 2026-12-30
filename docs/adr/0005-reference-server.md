# ADR-0005: The server is a reference application, and converts in separate processes

- **Status:** Accepted
- **Date:** 2026-12-30

## Context
A host that embeds essman needs a server for three things: to pass changes between people who edit one document, to keep that document, and to convert between Word and PDF. Hosts already have their own accounts, storage and frameworks (ADR-0003). The files are untrusted: a small one can take a gigabyte of memory, and running out of it ends a Node process with everybody's documents in it.

## Decision
1. `apps/server` is a working example, tested but not published. What a host needs from essman itself is in the packages: `seedSharedDocument` and `readSharedDocument`, `PdfRenderer`, `pdfToDocx`. Its dependencies (`ws`, `yjs`, `y-protocols`) do not reach the packages.
2. It speaks the protocol of `y-websocket`, so that the usual client works, and a host can use another server with the same protocol instead.
3. **A document is created over HTTP, from a file, before anybody opens it.** A connection to a document that does not exist is refused. So two clients never both fill an empty one.
4. **Every file is opened in a process of its own**, with a limit on time and on the memory for JavaScript data, one process for each conversion. The memory of the programs it starts (Chromium, Poppler, Tesseract) is not limited by the server: that is left to a container. The server itself never parses an uploaded file or the content of a document; it receives the finished result.
5. **Access is decided by one function of the host** (`authorize`), for each request and connection: none, read or write. Somebody who may only read receives changes, and theirs are dropped by the server. The command line has a shared token instead, and without one it listens only on this computer. Browsers are let in only from the origins that are listed.

## Alternatives
- **A published `@essman/server`:** a public API and dependencies to maintain, for something that every host builds into its own backend.
- **Worker threads for conversions:** they start faster, but one that runs out of memory outside its own heap still ends the whole process, and they cannot limit Chromium or Poppler.

## Consequences
- A conversion takes about a second longer, for starting a process and, for a PDF, Chromium.
- The example keeps documents as files in one folder, and one document lives in one server process. A host with several servers must send everybody who edits a document to the same one, or use a server made for that.
