/**
 * Draft key of the «new video» form (PR #149, corrección 2). Browser side, storage injected so it is testable.
 *
 * One key per DRAFT, shared by every tab of this browser (localStorage is per origin, not per tab): two tabs, a
 * reload or a lost response re-submit the same key, and the server (submission-key.ts) maps the same key and
 * intent to the same request. The key changes only when the server confirmed the request exists (rotateDraftKey,
 * on /dashboard?created=1&draft=<key>), and only if it is still the key that was used — a newer draft is never
 * discarded. Without storage (private mode, blocked site data) each tab keeps its own key: the server still
 * dedupes repeats of that tab, never more than before.
 */
export const DRAFT_KEY_STORAGE = "atomivid:new-video:draft-key";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type KeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "";
}

/** The current draft key, created and stored if there is none. `fallback` is used when storage throws. */
export function readOrCreateDraftKey(storage: KeyStorage | null, fallback: string, make: () => string = newKey): string {
  try {
    if (!storage) return fallback;
    const current = storage.getItem(DRAFT_KEY_STORAGE);
    if (current && UUID.test(current)) return current;
    const fresh = make();
    if (!fresh) return fallback;
    storage.setItem(DRAFT_KEY_STORAGE, fresh);
    // Two tabs creating at the same instant: the last write wins and both read it back.
    return storage.getItem(DRAFT_KEY_STORAGE) || fresh;
  } catch {
    return fallback;
  }
}

/** The part of the Web Locks API this module uses (navigator.locks): one exclusive lock shared by all tabs. */
export type DraftLocks = { request<T>(name: string, options: { mode: "exclusive" }, cb: () => T | Promise<T>): Promise<T> };
export const DRAFT_KEY_LOCK = "atomivid:new-video:draft-key";

/**
 * readOrCreateDraftKey under the browser's cross-tab lock (C2 residual B): two tabs opened at the same instant with
 * no key yet cannot both read «empty» and write different keys — the second waits and reads the first one's key.
 * Without the Web Locks API (old browsers) or if it fails, the unlocked read is used and that first-creation window
 * remains: then two tabs MAY hold different keys and the server sees two intents. That limit is stated, not hidden.
 */
export async function acquireDraftKey(storage: KeyStorage | null, fallback: string, locks: DraftLocks | null = browserLocks(), make: () => string = newKey): Promise<string> {
  if (!locks) return readOrCreateDraftKey(storage, fallback, make);
  try {
    return await locks.request(DRAFT_KEY_LOCK, { mode: "exclusive" }, () => readOrCreateDraftKey(storage, fallback, make));
  } catch {
    return readOrCreateDraftKey(storage, fallback, make);
  }
}

function browserLocks(): DraftLocks | null {
  try {
    return typeof navigator !== "undefined" && "locks" in navigator ? (navigator.locks as unknown as DraftLocks) : null;
  } catch {
    return null;
  }
}

/** After a CONFIRMED creation: forget the key that was used, never a newer one. */
export function rotateDraftKey(storage: KeyStorage | null, usedKey: string | null | undefined): boolean {
  try {
    if (!storage || !usedKey || !UUID.test(usedKey)) return false;
    if (storage.getItem(DRAFT_KEY_STORAGE)?.toLowerCase() !== usedKey.toLowerCase()) return false;
    storage.removeItem(DRAFT_KEY_STORAGE);
    return true;
  } catch {
    return false;
  }
}

export function browserStorage(): KeyStorage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function browserSessionStorage(): KeyStorage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** Private error recovery for Reels: scoped by verified owner UUID + opaque tab ref UUID, never in URL query strings. */
const REEL_RECOVERY_FIELDS = [
  "topic",
  "style",
  "duration_seconds",
  "language",
  "script_choice",
  "own_script_text",
  "adapt_accepted",
  "reel_image_source",
  "recraft_style_id",
  "recraft_style_match",
  "recraft_style_missing",
  "recraft_style_note",
  "repeat_intent",
  "repeat_request_token",
] as const;

const MAX_REEL_RECOVERY_FIELD_CHARS = 30_000;

function reelRecoveryKey(ownerId: string, ref: string): string | null {
  if (!UUID.test(ownerId) || !UUID.test(ref)) return null;
  return `atomivid:reel-recovery:v1:${ownerId.toLowerCase()}:${ref.toLowerCase()}`;
}

export function saveReelRecovery(
  storage: KeyStorage | null,
  ownerId: string,
  ref: string,
  form: Pick<FormData, "get">,
): boolean {
  const key = reelRecoveryKey(ownerId, ref);
  if (!storage || !key) return false;
  const fields: Record<string, string> = {};
  for (const name of REEL_RECOVERY_FIELDS) {
    const val = form.get(name);
    if (typeof val === "string") {
      if (val.length > MAX_REEL_RECOVERY_FIELD_CHARS) return false;
      fields[name] = val;
    }
  }
  try {
    const raw = JSON.stringify(fields);
    storage.setItem(key, raw);
    return storage.getItem(key) === raw;
  } catch {
    return false;
  }
}

export function readReelRecovery(
  storage: KeyStorage | null,
  ownerId: string,
  ref: string,
): Record<string, string> | null {
  const key = reelRecoveryKey(ownerId, ref);
  if (!storage || !key) return null;
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const name of REEL_RECOVERY_FIELDS) {
      const val = (parsed as Record<string, unknown>)[name];
      if (typeof val === "string" && val.length <= MAX_REEL_RECOVERY_FIELD_CHARS) {
        out[name] = val;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function clearReelRecovery(storage: KeyStorage | null, ownerId: string, ref: string): boolean {
  const key = reelRecoveryKey(ownerId, ref);
  if (!storage || !key) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
