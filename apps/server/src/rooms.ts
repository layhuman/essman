/** Documents that are open: they pass changes between the connections, and are saved. Speaks the protocol of y-websocket. */
import * as Y from "yjs";
import { WebSocket } from "ws";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { DocumentStore } from "./store.js";

const SYNC = 0;
const AWARENESS = 1;
const QUERY_AWARENESS = 3;
/** Data that may wait for a slow connection before it is closed; it catches up when it comes back. */
const MAX_BUFFERED = 32 * 1024 * 1024;

export type Access = "read" | "write";

interface Room {
  ydoc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  /** Each connection, with the awareness clients that it introduced. */
  connections: Map<WebSocket, Set<number>>;
  /** Something changed since it was saved. */
  dirty: boolean;
  timer?: NodeJS.Timeout;
  /** The save that is running. */
  saving?: Promise<void>;
}

interface Entry {
  /** The document, also while it is being loaded; null if there is none. */
  room: Promise<Room | null>;
  /** Connections and requests that use it, or wait for it. It stays open while there are any. */
  users: number;
}

export class Rooms {
  private readonly rooms = new Map<string, Entry>();

  constructor(private readonly store: DocumentStore, private readonly saveDelayMs = 2000) {}

  /** Use a document without a connection, such as for exporting it. Null if there is none. */
  async use<T>(id: string, fn: (ydoc: Y.Doc) => T): Promise<T | null> {
    const held = await this.hold(id);
    if (!held) return null;
    try {
      return fn(held.room.ydoc);
    } finally {
      held.release();
    }
  }

  async connect(id: string, ws: WebSocket, access: Access): Promise<void> {
    // Messages can arrive while the document is loaded.
    const early: Uint8Array[] = [];
    const collect = (data: Uint8Array) => early.push(data);
    ws.on("message", collect);
    const held = await this.hold(id);
    if (!held || ws.readyState !== WebSocket.OPEN) {
      ws.close(1011);
      held?.release();
      return;
    }
    const { room, release } = held;
    const clients = new Set<number>();
    room.connections.set(ws, clients);
    ws.on("close", () => {
      room.connections.delete(ws);
      awarenessProtocol.removeAwarenessStates(room.awareness, [...clients], null);
      release();
    });
    const receive = (data: Uint8Array) => {
      if (ws.readyState !== WebSocket.OPEN) return; // told to go: see EssmanServer.disconnect
      try {
        this.receive(room, ws, access, data);
      } catch {
        ws.close(1007); // not the protocol
      }
    };
    ws.off("message", collect);
    ws.on("message", receive);

    const sync = encoding.createEncoder();
    encoding.writeVarUint(sync, SYNC);
    syncProtocol.writeSyncStep1(sync, room.ydoc);
    this.send(ws, encoding.toUint8Array(sync));
    this.sendAwareness(room, [ws], [...room.awareness.getStates().keys()]);
    early.forEach(receive);
  }

  private receive(room: Room, ws: WebSocket, access: Access, data: Uint8Array) {
    const decoder = decoding.createDecoder(new Uint8Array(data));
    const type = decoding.readVarUint(decoder);
    if (type === SYNC) {
      const step = decoding.peekVarUint(decoder);
      // Step 1 asks for what is missing. The others bring changes.
      if (step !== syncProtocol.messageYjsSyncStep1 && access !== "write") return;
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, SYNC);
      syncProtocol.readSyncMessage(decoder, reply, room.ydoc, ws, (e) => {
        throw e;
      });
      if (encoding.length(reply) > 1) this.send(ws, encoding.toUint8Array(reply));
    } else if (type === AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws);
    } else if (type === QUERY_AWARENESS) {
      this.sendAwareness(room, [ws], [...room.awareness.getStates().keys()]);
    }
  }

  private send(ws: WebSocket, data: Uint8Array) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate();
    ws.send(data);
  }

  private sendAwareness(room: Room, to: Iterable<WebSocket>, clients: number[]) {
    if (!clients.length) return;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, AWARENESS);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(room.awareness, clients));
    for (const ws of to) this.send(ws, encoding.toUint8Array(e));
  }

  /** Open a document and keep it open until `release`. It counts from the start, so that nobody closes it before the caller has it. */
  private async hold(id: string): Promise<{ room: Room; release: () => void } | null> {
    let entry = this.rooms.get(id);
    if (!entry) this.rooms.set(id, (entry = { room: this.load(id), users: 0 }));
    const held = entry;
    held.users++;
    const room = await held.room.catch((e) => {
      this.forget(id, held);
      throw e;
    });
    if (!room) {
      this.forget(id, held);
      return null;
    }
    return {
      room,
      release: () => {
        held.users--;
        void this.closeIfUnused(id, held, room);
      },
    };
  }

  private forget(id: string, entry: Entry) {
    if (this.rooms.get(id) === entry) this.rooms.delete(id);
  }

  private async load(id: string): Promise<Room | null> {
    const state = await this.store.load(id);
    if (!state) return null;
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, state);
    const awareness = new awarenessProtocol.Awareness(ydoc);
    awareness.setLocalState(null);
    const room: Room = { ydoc, awareness, connections: new Map(), dirty: false };
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, SYNC);
      syncProtocol.writeUpdate(e, update);
      for (const ws of room.connections.keys()) if (ws !== origin) this.send(ws, encoding.toUint8Array(e));
      room.dirty = true;
      room.timer ??= setTimeout(() => void this.save(id, room), this.saveDelayMs);
    });
    awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const own = origin instanceof WebSocket ? room.connections.get(origin) : undefined;
      // Somebody who comes back is "updated". Others may pass on a cursor that is not theirs.
      for (const c of [...added, ...updated]) if (![...room.connections.values()].some((clients) => clients.has(c))) own?.add(c);
      for (const c of removed) own?.delete(c);
      this.sendAwareness(room, room.connections.keys(), [...added, ...updated, ...removed]);
    });
    return room;
  }

  /** Save until nothing is left to save. Failures are tried again. */
  private save(id: string, room: Room): Promise<void> {
    clearTimeout(room.timer);
    room.timer = undefined;
    room.saving ??= (async () => {
      try {
        while (room.dirty) {
          room.dirty = false;
          try {
            await this.store.save(id, Y.encodeStateAsUpdate(room.ydoc));
          } catch (e) {
            room.dirty = true;
            console.error(`Could not save document ${id}:`, e);
            room.timer ??= setTimeout(() => void this.save(id, room).then(() => this.closeIfUnused(id, this.rooms.get(id), room)), Math.max(this.saveDelayMs, 5000));
            return;
          }
        }
      } finally {
        room.saving = undefined;
      }
    })();
    return room.saving;
  }

  private async closeIfUnused(id: string, entry: Entry | undefined, room: Room): Promise<void> {
    if (!entry || entry.users) return;
    if (room.dirty || room.saving) await this.save(id, room);
    // Somebody may have come back, or saving failed: then it stays open.
    if (entry.users || room.dirty || room.saving || this.rooms.get(id) !== entry) return;
    this.rooms.delete(id);
    room.awareness.destroy();
    room.ydoc.destroy();
  }

  /** Save everything that is open, before the server stops. Fails if a document cannot be saved after several attempts. */
  async saveAll(attempts = 4): Promise<void> {
    const lost: string[] = [];
    await Promise.all(
      [...this.rooms].map(async ([id, entry]) => {
        const room = await entry.room.catch(() => null);
        if (!room) return;
        for (let i = 0; i < attempts; i++) {
          if (i) await new Promise((r) => setTimeout(r, 250 * 2 ** i));
          await this.save(id, room);
          if (!room.dirty) return;
        }
        clearTimeout(room.timer);
        lost.push(id);
      }),
    );
    if (lost.length) throw new Error(`These documents have changes that could not be saved: ${lost.join(", ")}`);
  }
}
