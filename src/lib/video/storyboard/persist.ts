import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { GeneratedScript, ScriptLanguage } from "@/lib/providers/types";
import { StoryboardSchema, type Storyboard } from "./types";
import type { StoryboardSource } from "./index";

export type RealStoryboardSource = Exclude<StoryboardSource, "simulated">;

export type PersistedStoryboardEnvelope = {
  version: 1;
  source: RealStoryboardSource;
  scriptHash: string;
  sceneCount: number;
  language: ScriptLanguage;
  savedAt: string;
  storyboard: Storyboard;
};

export type StoryboardStorageLike = Pick<SupabaseClient, "storage">;

export class StoryboardRequiredError extends Error {
  readonly code = "STORYBOARD_REQUIRED";
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "StoryboardRequiredError";
  }
}

export const storyboardStoragePath = (requestId: string) => `${requestId}/state/storyboard.json`;

/** Deterministic SHA-256 fingerprint of the script text/segments/language. */
export function scriptStoryboardHash(script: GeneratedScript, language: ScriptLanguage): string {
  const canonical = JSON.stringify({
    language,
    title: script.title ?? "",
    segments: script.segments.map((s) => ({ text: s.text, visualQuery: s.visualQuery ?? "" })),
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 24);
}

/** Strict validator for a persisted storyboard envelope (schema + hash + source + count + narration parity). */
export function parsePersistedStoryboard(
  raw: unknown,
  script: GeneratedScript,
  language: ScriptLanguage,
): { source: RealStoryboardSource; storyboard: Storyboard } | null {
  if (!raw || typeof raw !== "object") return null;
  const env = raw as Record<string, unknown>;
  if (env.version !== 1) return null;
  if (env.source !== "gemini" && env.source !== "claude") return null;
  if (env.language !== language) return null;
  const expectedHash = scriptStoryboardHash(script, language);
  if (env.scriptHash !== expectedHash) return null;
  if (env.sceneCount !== script.segments.length) return null;
  const checked = StoryboardSchema.safeParse(env.storyboard);
  if (!checked.success) return null;
  const sb = checked.data;
  if (sb.scenes.length !== script.segments.length) return null;
  for (let i = 0; i < script.segments.length; i++) {
    if (sb.scenes[i].narrationText !== script.segments[i].text) return null;
  }
  return { source: env.source, storyboard: sb };
}

async function readPersistedStoryboard(
  supabase: StoryboardStorageLike,
  bucket: string,
  requestId: string,
  script: GeneratedScript,
  language: ScriptLanguage,
): Promise<{ source: RealStoryboardSource; storyboard: Storyboard } | null> {
  const path = storyboardStoragePath(requestId);
  try {
    const { data, error } = await supabase.storage.from(bucket).download(path);
    if (error || !data) return null;
    const text = typeof data.text === "function" ? await data.text() : Buffer.from(await (data as Blob).arrayBuffer()).toString("utf8");
    const parsedJson = JSON.parse(text) as unknown;
    return parsePersistedStoryboard(parsedJson, script, language);
  } catch {
    return null;
  }
}

async function writePersistedStoryboard(
  supabase: StoryboardStorageLike,
  bucket: string,
  requestId: string,
  script: GeneratedScript,
  language: ScriptLanguage,
  source: RealStoryboardSource,
  storyboard: Storyboard,
): Promise<void> {
  const envelope: PersistedStoryboardEnvelope = {
    version: 1,
    source,
    scriptHash: scriptStoryboardHash(script, language),
    sceneCount: script.segments.length,
    language,
    savedAt: new Date().toISOString(),
    storyboard,
  };
  const body = Buffer.from(JSON.stringify(envelope, null, 2), "utf8");
  const { error } = await supabase.storage
    .from(bucket)
    .upload(storyboardStoragePath(requestId), body, { contentType: "application/json", upsert: true });
  if (error) {
    throw new Error(`No se pudo guardar el storyboard validado (${storyboardStoragePath(requestId)}): ${error.message}`);
  }
}

// Single-flight dedup map keyed by (bucket, requestId, scriptHash) so concurrent resumes never double-call Gemini.
const inFlightStoryboards = new Map<string, Promise<{ source: RealStoryboardSource; storyboard: Storyboard; reused: boolean }>>();

/**
 * Resolves a validated real storyboard with durable Storage persistence and concurrent single-flight idempotency.
 * When `requireReal` is true (Premium Reels), throws `StoryboardRequiredError` on failure or `simulated` output
 * so zero paid TTS or image calls ever run without a real storyboard.
 */
export async function resolveOrPersistStoryboard(args: {
  supabase: StoryboardStorageLike;
  bucket: string;
  requestId: string;
  script: GeneratedScript;
  language: ScriptLanguage;
  requireReal: boolean;
  build: () => Promise<{ storyboard: Storyboard; source: StoryboardSource }>;
}): Promise<{ source: RealStoryboardSource; storyboard: Storyboard; reused: boolean }> {
  const { supabase, bucket, requestId, script, language, requireReal, build } = args;
  const cached = await readPersistedStoryboard(supabase, bucket, requestId, script, language);
  if (cached) {
    return { ...cached, reused: true };
  }

  const key = `${bucket}:${requestId}:${scriptStoryboardHash(script, language)}`;
  const existingFlight = inFlightStoryboards.get(key);
  if (existingFlight) {
    const shared = await existingFlight;
    return { source: shared.source, storyboard: shared.storyboard, reused: true };
  }

  const task = (async (): Promise<{ source: RealStoryboardSource; storyboard: Storyboard; reused: boolean }> => {
    // Double-check cache right inside single-flight entry in case a peer just finished persisting.
    const rechecked = await readPersistedStoryboard(supabase, bucket, requestId, script, language);
    if (rechecked) {
      return { ...rechecked, reused: true };
    }

    let built: { storyboard: Storyboard; source: StoryboardSource };
    try {
      built = await build();
    } catch (err) {
      if (requireReal) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new StoryboardRequiredError(
          `Storyboard real obligatorio en Premium falló antes de llamadas pagadas: ${msg}`,
          err,
        );
      }
      throw err;
    }

    if (built.source !== "gemini" && built.source !== "claude") {
      throw new StoryboardRequiredError(
        `Storyboard simulado prohibido en Premium (source="${built.source}"). Se detiene antes de llamadas pagadas.`,
      );
    }

    const validated = StoryboardSchema.safeParse(built.storyboard);
    if (!validated.success || validated.data.scenes.length !== script.segments.length) {
      throw new StoryboardRequiredError(
        `Storyboard real no cumplió el esquema o conteo de escenas (${built.storyboard.scenes.length} vs ${script.segments.length}).`,
      );
    }
    const normalized: Storyboard = {
      ...validated.data,
      scenes: validated.data.scenes.map((scene, i) => ({
        ...scene,
        id: `scene-${i}`,
        order: i,
        narrationText: script.segments[i].text,
      })),
    };

    try {
      await writePersistedStoryboard(supabase, bucket, requestId, script, language, built.source, normalized);
    } catch (writeErr) {
      // If another concurrent worker persisted a valid storyboard in the meantime, reuse it idempotently.
      const raced = await readPersistedStoryboard(supabase, bucket, requestId, script, language);
      if (raced) return { ...raced, reused: true };
      if (requireReal) {
        throw new StoryboardRequiredError(
          `No se pudo persistir el storyboard real validado: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`,
          writeErr,
        );
      }
      throw writeErr;
    }

    return { source: built.source, storyboard: normalized, reused: false };
  })();

  inFlightStoryboards.set(key, task);
  try {
    return await task;
  } finally {
    inFlightStoryboards.delete(key);
  }
}
