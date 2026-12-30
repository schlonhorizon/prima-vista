import type { RecordingDraft } from './recorder';
import { restoreRecording } from './recorder';
import { summarize, type RecEvent, type Recording, type RecordingMeta, type RecordingSummary } from './types';

const DB_NAME = 'prima-vista-recordings';
const DB_VERSION = 1;

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaktion abgebrochen'));
  });
}

/**
 * Recordings in IndexedDB – nothing leaves the device. Stores:
 * - summaries: small records for the list
 * - recordings: complete recordings (events, markers, context)
 * - drafts / chunks: a recording in progress (context and events in chunks of about
 *   a second), so a reload during the recording loses at most the last second.
 */
export class RecordingStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private factory: IDBFactory = indexedDB) {}

  private db(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise((resolve, reject) => {
      const req = this.factory.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('summaries')) db.createObjectStore('summaries', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('recordings')) db.createObjectStore('recordings', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks', { keyPath: ['id', 'seq'] });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  async list(): Promise<RecordingSummary[]> {
    const db = await this.db();
    const all = await promisify(db.transaction('summaries').objectStore('summaries').getAll() as IDBRequest<RecordingSummary[]>);
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(id: string): Promise<Recording | null> {
    const db = await this.db();
    return ((await promisify(db.transaction('recordings').objectStore('recordings').get(id))) as Recording | undefined) ?? null;
  }

  async save(rec: Recording): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(['recordings', 'summaries'], 'readwrite');
    tx.objectStore('recordings').put(rec);
    tx.objectStore('summaries').put(summarize(rec));
    await done(tx);
  }

  async updateMeta(id: string, meta: RecordingMeta): Promise<Recording | null> {
    const rec = await this.get(id);
    if (!rec) return null;
    const next = { ...rec, meta: { ...meta } };
    await this.save(next);
    return next;
  }

  async delete(id: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(['recordings', 'summaries'], 'readwrite');
    tx.objectStore('recordings').delete(id);
    tx.objectStore('summaries').delete(id);
    await done(tx);
  }

  // --- recording in progress ----------------------------------------------------

  /** Persists the draft and (optionally) a chunk of new events in one transaction. */
  async checkpoint(draft: RecordingDraft, seq: number, events: readonly RecEvent[]): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(['drafts', 'chunks'], 'readwrite');
    tx.objectStore('drafts').put(draft);
    if (events.length) tx.objectStore('chunks').put({ id: draft.id, seq, events });
    await done(tx);
  }

  /** Saves the finished recording and removes its draft and chunks. */
  async finish(rec: Recording | null, draftId: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(['recordings', 'summaries', 'drafts', 'chunks'], 'readwrite');
    if (rec) {
      tx.objectStore('recordings').put(rec);
      tx.objectStore('summaries').put(summarize(rec));
    }
    tx.objectStore('drafts').delete(draftId);
    tx.objectStore('chunks').delete(IDBKeyRange.bound([draftId, -Infinity], [draftId, Infinity]));
    await done(tx);
  }

  /** Turns drafts left by an interrupted recording into recordings. Returns the restored ones. */
  async recover(): Promise<Recording[]> {
    const db = await this.db();
    const drafts = (await promisify(db.transaction('drafts').objectStore('drafts').getAll())) as RecordingDraft[];
    const restored: Recording[] = [];
    for (const draft of drafts) {
      const range = IDBKeyRange.bound([draft.id, -Infinity], [draft.id, Infinity]);
      const chunks = (await promisify(db.transaction('chunks').objectStore('chunks').getAll(range))) as { seq: number; events: RecEvent[] }[];
      const events = chunks.sort((a, b) => a.seq - b.seq).flatMap((c) => c.events);
      const rec = restoreRecording(draft, events);
      await this.finish(rec, draft.id);
      if (rec) restored.push(rec);
    }
    return restored;
  }
}
