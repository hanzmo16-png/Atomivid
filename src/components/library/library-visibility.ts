/** Browser-only presentation preference. No jobs, files, ledger or reservations are changed. */
export type LibraryVisibilityItem = { key: string; failed: boolean };
export const MAX_HIDDEN_ITEMS = 1000;
export const visibilityKey = (ownerId: string) => `atomivid:library-hidden:v1:${ownerId}`;
export function readHidden(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string" && /^(script|request):[0-9a-f-]{36}$/i.test(v)))].slice(-MAX_HIDDEN_ITEMS) : [];
  } catch { return []; }
}
export function hideFailed(hidden: string[], selected: string[], items: LibraryVisibilityItem[]): string[] {
  const allowed = new Set(items.filter(i => i.failed).map(i => i.key));
  return [...new Set([...hidden, ...selected.filter(key => allowed.has(key))])].slice(-MAX_HIDDEN_ITEMS);
}
export function isHidden(key: string, failed: boolean, hidden: string[]): boolean {
  // Recovered, running and completed projects always reappear, even with an old preference.
  return failed && hidden.includes(key);
}

type Snapshot = { hidden: string[]; persistent: boolean; ready: boolean };
const SERVER_SNAPSHOT: Snapshot = { hidden: [], persistent: true, ready: false };
export function visibilityStore(key: string, storage: () => Pick<Storage, "getItem" | "setItem">) {
  let memory = "[]", memoryOnly = false, cachedKey = "", cached: Snapshot = SERVER_SNAPSHOT;
  const listeners = new Set<() => void>();
  function snapshot(): Snapshot {
    let raw = memory;
    if (!memoryOnly) {
      try { raw = storage().getItem(key) ?? "[]"; }
      catch { memoryOnly = true; }
    }
    const signature = `${memoryOnly}:${raw}`;
    if (signature !== cachedKey) { cachedKey = signature; cached = { hidden: readHidden(raw), persistent: !memoryOnly, ready: true }; }
    return cached;
  }
  return {
    snapshot, serverSnapshot: () => SERVER_SNAPSHOT,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh() { for (const listener of listeners) listener(); },
    save(next: string[]) {
      memory = JSON.stringify(next);
      try { storage().setItem(key, memory); memoryOnly = false; }
      catch { memoryOnly = true; }
      for (const listener of listeners) listener();
    },
  };
}
