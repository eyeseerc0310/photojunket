// On-device storage. Library data and edits live in IndexedDB; originals live
// in the Origin Private File System (falling back to IndexedDB). Nothing is
// ever sent anywhere.
import type { Settings } from '../edit/settings';

export interface Exif {
  make?: string; model?: string; lens?: string; focal?: number; focal35?: number; aperture?: number;
  shutter?: number; iso?: number; taken?: number; width?: number; height?: number; orientation?: number;
}

export interface Snapshot { id: string; name: string; at: number; settings: Settings }

export interface Photo {
  id: string;
  name: string;
  mime: string;
  kind: 'jpeg' | 'png' | 'heic' | 'webp' | 'raw' | 'other';
  size: number;
  importId: string;
  added: number;
  taken: number | null;
  w: number; h: number;
  rating: number;
  flag: 0 | 1 | -1;
  exif: Exif;
  edit: Settings | null;
  edited: boolean;
  snapshots: Snapshot[];
  baseK?: number;
  thumbV: number;
}

export interface Shoot { id: string; at: number; count: number; name: string }
export interface Preset { id: string; name: string; group: string; settings: Partial<Settings>; groups: string[]; at: number }
export interface LutRec { id: string; name: string; size: number; data: Float32Array; at: number }

const DB_NAME = 'photojunket';
let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      const photos = db.createObjectStore('photos', { keyPath: 'id' });
      photos.createIndex('importId', 'importId');
      db.createObjectStore('thumbs');
      db.createObjectStore('blobs');
      db.createObjectStore('imports', { keyPath: 'id' });
      db.createObjectStore('presets', { keyPath: 'id' });
      db.createObjectStore('luts', { keyPath: 'id' });
      db.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function store(name: string, mode: IDBTransactionMode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export const db = {
  async all<T>(name: string): Promise<T[]> { return req((await store(name)).getAll()) as Promise<T[]>; },
  async get<T>(name: string, key: string): Promise<T | undefined> { return req((await store(name)).get(key)) as Promise<T | undefined>; },
  async put(name: string, value: any, key?: string) { await req((await store(name, 'readwrite')).put(value, key as any)); },
  async del(name: string, key: string) { await req((await store(name, 'readwrite')).delete(key)); },
  async clear(name: string) { await req((await store(name, 'readwrite')).clear()); },
};

// ---------- originals ----------

let opfsRoot: Promise<FileSystemDirectoryHandle | null> | null = null;
function opfs() {
  if (!opfsRoot) {
    opfsRoot = (async () => {
      try {
        if (!navigator.storage?.getDirectory) return null;
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('originals', { create: true });
        // Safari needs createWritable; check once so we know whether to fall back
        const probe = await dir.getFileHandle('.probe', { create: true });
        if (!(probe as any).createWritable) return null;
        return dir;
      } catch { return null; }
    })();
  }
  return opfsRoot;
}

export const originals = {
  async put(id: string, file: Blob) {
    const dir = await opfs();
    if (dir) {
      try {
        const fh = await dir.getFileHandle(id, { create: true });
        const w = await (fh as any).createWritable();
        await w.write(file);
        await w.close();
        return;
      } catch { /* fall through */ }
    }
    await db.put('blobs', file, 'orig:' + id);
  },
  async get(id: string): Promise<Blob | null> {
    const dir = await opfs();
    if (dir) {
      try { return await (await dir.getFileHandle(id)).getFile(); } catch { /* not there */ }
    }
    return (await db.get<Blob>('blobs', 'orig:' + id)) ?? null;
  },
  async del(id: string) {
    const dir = await opfs();
    if (dir) { try { await dir.removeEntry(id); } catch { /* ok */ } }
    await db.del('blobs', 'orig:' + id);
  },
};

export async function storageEstimate() {
  const e = (await navigator.storage?.estimate?.()) ?? {};
  const persisted = (await navigator.storage?.persisted?.()) ?? false;
  return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
}

export async function requestPersistence() {
  try { return (await navigator.storage?.persist?.()) ?? false; } catch { return false; }
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
