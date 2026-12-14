import type { NotePipelineStatus } from '@inkdrop/protocol';
import type { QueuedNote, QueuedNoteStatus } from '../capture/imageValidator.js';

export interface IQueueStorage {
  put(note: QueuedNote): Promise<void>;
  get(noteId: string): Promise<QueuedNote | undefined>;
  getAll(): Promise<QueuedNote[]>;
  delete(noteId: string): Promise<void>;
}

/**
 * Deterministic in-memory storage adapter used in Vitest and fallback environments.
 */
export class InMemoryQueueStorage implements IQueueStorage {
  private readonly records = new Map<string, QueuedNote>();

  async put(note: QueuedNote): Promise<void> {
    this.records.set(note.noteId, {
      ...note,
      tags: [...note.tags],
      files: note.files.map((f) => ({ ...f })),
    });
  }

  async get(noteId: string): Promise<QueuedNote | undefined> {
    return this.records.get(noteId);
  }

  async getAll(): Promise<QueuedNote[]> {
    return Array.from(this.records.values());
  }

  async delete(noteId: string): Promise<void> {
    this.records.delete(noteId);
  }
}

const DB_NAME = 'InkDropMobileDB';
const DB_VERSION = 1;
const STORE_NOTES = 'notes';

/**
 * Browser IndexedDB durable storage for offline photos and sync status.
 */
export class IndexedDbQueueStorage implements IQueueStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NOTES)) {
          db.createObjectStore(STORE_NOTES, { keyPath: 'noteId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
    return this.dbPromise;
  }

  async put(note: QueuedNote): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readwrite');
      tx.objectStore(STORE_NOTES).put(note);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed'));
    });
  }

  async get(noteId: string): Promise<QueuedNote | undefined> {
    const db = await this.openDb();
    return new Promise<QueuedNote | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readonly');
      const req = tx.objectStore(STORE_NOTES).get(noteId);
      req.onsuccess = () => resolve(req.result as QueuedNote | undefined);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB get failed'));
    });
  }

  async getAll(): Promise<QueuedNote[]> {
    const db = await this.openDb();
    return new Promise<QueuedNote[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readonly');
      const req = tx.objectStore(STORE_NOTES).getAll();
      req.onsuccess = () => resolve((req.result as QueuedNote[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB getAll failed'));
    });
  }

  async delete(noteId: string): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readwrite');
      tx.objectStore(STORE_NOTES).delete(noteId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
    });
  }
}

export function createDefaultQueueStorage(): IQueueStorage {
  if (typeof indexedDB !== 'undefined') {
    return new IndexedDbQueueStorage();
  }
  return new InMemoryQueueStorage();
}

export class OfflineNoteQueue {
  private sequence = 0;

  constructor(private readonly storage: IQueueStorage = createDefaultQueueStorage()) {}

  async enqueue(note: QueuedNote): Promise<QueuedNote> {
    this.sequence += 1;
    const item: QueuedNote = {
      ...note,
      createdOrder: Date.now() * 1000 + (this.sequence % 1000),
      status: 'PENDING',
    };
    await this.storage.put(item);
    return item;
  }

  async get(noteId: string): Promise<QueuedNote | undefined> {
    return this.storage.get(noteId);
  }

  async listAll(): Promise<QueuedNote[]> {
    const all = await this.storage.getAll();
    return all.sort((a, b) => a.createdOrder - b.createdOrder);
  }

  async listPendingFifo(): Promise<QueuedNote[]> {
    const all = await this.listAll();
    return all.filter((n) => n.status === 'PENDING');
  }

  async countPending(): Promise<number> {
    const pending = await this.listPendingFifo();
    return pending.length;
  }

  async markStatus(
    noteId: string,
    status: QueuedNoteStatus,
    extra?: { savedDateFolder?: string; errorReason?: string },
  ): Promise<QueuedNote | undefined> {
    const existing = await this.storage.get(noteId);
    if (!existing) return undefined;

    const updated: QueuedNote = {
      ...existing,
      status,
    };
    if (extra?.savedDateFolder !== undefined) {
      updated.savedDateFolder = extra.savedDateFolder;
    }
    if (extra?.errorReason !== undefined) {
      updated.errorReason = extra.errorReason;
    } else if (status === 'PENDING' || status === 'SYNCED') {
      delete updated.errorReason;
    }

    await this.storage.put(updated);
    return updated;
  }

  async markPending(noteId: string): Promise<QueuedNote | undefined> {
    return this.markStatus(noteId, 'PENDING');
  }

  async reassignStream(noteId: string, newStreamId: string): Promise<QueuedNote | undefined> {
    const existing = await this.storage.get(noteId);
    if (!existing) return undefined;
    if (!newStreamId.trim()) {
      throw new Error('newStreamId is required');
    }
    const updated: QueuedNote = {
      ...existing,
      streamId: newStreamId.trim(),
      status: 'PENDING',
    };
    delete updated.errorReason;
    await this.storage.put(updated);
    return updated;
  }

  async updatePipelineStatus(
    noteId: string,
    pipelineStatus: NotePipelineStatus,
    detail?: string,
  ): Promise<QueuedNote | undefined> {
    const existing = await this.storage.get(noteId);
    if (!existing) return undefined;
    const updated: QueuedNote = {
      ...existing,
      pipelineStatus,
      ...(detail ? { pipelineDetail: detail } : {}),
    };
    await this.storage.put(updated);
    return updated;
  }

  async remove(noteId: string): Promise<void> {
    await this.storage.delete(noteId);
  }
}
