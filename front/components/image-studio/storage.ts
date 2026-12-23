import { type Sheet, type Binding } from "./document";
import type { Receipt } from "@/lib/image-studio-api";
export type Pending = { data: Receipt; binding: Binding; versions: Record<string, number>; paths: string[] };
export type Workspace = {
  files: Sheet[];
  current: string;
  folders: { binding?: Binding; path: string }[];
  project: number;
  binding?: Binding;
  pending?: Pending;
  session?: string;
};
let connection: Promise<IDBDatabase> | undefined;
function storage() {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("kunbuddy.image-studio.v1", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("workspace");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}
export async function restore(owner: string) {
  const db = await storage();
  return new Promise<Workspace | undefined>((resolve, reject) => {
    const r = db.transaction("workspace").objectStore("workspace").get(owner);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
// Keep up to ten edits and a bounded set of previous image sources so a saved
// redraw can still be undone after reopening the draft.
function recentHistory(file: Sheet, history: Sheet["undo"]) {
  const sources = new Set(file.art.layers.map(l => l.src));
  let remaining = 16 * 1024 * 1024;
  let first = history.length;
  while (first > 0 && history.length - first < 10) {
    for (const l of history[first - 1].layers) {
      if (l.src && !sources.has(l.src)) {
        remaining -= l.src.length;
        if (remaining < 0) return history.slice(first);
        sources.add(l.src);
      }
    }
    first--;
  }
  return history.slice(first);
}

export async function persist(owner: string, w: Workspace) {
  const db = await storage();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction("workspace", "readwrite");
    tx.objectStore("workspace").put({ ...w, files: w.files.map(f => ({ ...f, undo: recentHistory(f, f.undo), redo: recentHistory(f, f.redo) })) }, owner);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}
