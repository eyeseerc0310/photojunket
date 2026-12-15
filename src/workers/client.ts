// Promise wrapper around the background worker.
let worker: Worker | null = null;
let next = 1;
const pending = new Map<number, { res: (v: any) => void; rej: (e: any) => void }>();

function get() {
  if (!worker) {
    worker = new Worker(new URL('./work.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.res(e.data); else p.rej(new Error(e.data.error));
    };
  }
  return worker;
}

export function work<T = any>(msg: any, transfer: Transferable[] = []): Promise<T> {
  const id = next++;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    get().postMessage({ ...msg, id }, transfer);
  });
}
