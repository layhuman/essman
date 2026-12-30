import { mkdir, open, readFile, rename, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** Where shared documents are kept, as Yjs updates. A host puts its database here. */
export interface DocumentStore {
  load(id: string): Promise<Uint8Array | null>;
  save(id: string, state: Uint8Array): Promise<void>;
  exists(id: string): Promise<boolean>;
}

/** Documents as files in one folder. Ids are checked by the server (DOCUMENT_ID), so they are safe as names. */
export class FileStore implements DocumentStore {
  constructor(private readonly dir: string) {}

  private path(id: string) {
    return join(this.dir, `${id}.yjs`);
  }

  async load(id: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.path(id)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async save(id: string, state: Uint8Array): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // Written completely before it takes the old one's place, so that a crash loses neither.
    const temp = join(this.dir, `.${id}.${randomUUID()}`);
    try {
      const file = await open(temp, "w");
      try {
        await file.writeFile(state);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, this.path(id));
    } catch (e) {
      await rm(temp, { force: true });
      throw e;
    }
    // The new name is kept over a power cut only once the folder is written too. Windows cannot do this.
    const folder = await open(this.dir, "r").catch(() => null);
    await folder?.sync().catch(() => {});
    await folder?.close();
  }

  async exists(id: string): Promise<boolean> {
    return access(this.path(id)).then(() => true, () => false);
  }
}
