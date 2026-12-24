/**
 * Registro durable, por SOLICITUD (no por intento), de los assets ya
 * resueltos para cada shot — el reintento de un render reutiliza lo ya
 * descargado/generado en vez de volver a pagarlo. Antes de esto los assets
 * se subían bajo `${requestId}/attempt-N/...`, así que cada intento
 * regeneraba todas las imágenes IA.
 *
 * Estados:
 * - COMPLETED: objeto subido — se reutiliza.
 * - STARTED: una llamada pagada empezó y no hay constancia de su
 *   resultado — costo incierto: NUNCA se regenera (el shot cae a fallback).
 * - FAILED_NO_CHARGE: el proveedor rechazó con costo conocido cero.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssetIdentity } from "./asset-identity";

export type ShotAssetKind = "stock" | "ai_image" | "ai_video";

/**
 * Qué ES el recurso mostrado (calidad visual M1). Nunca se presenta una
 * recreación como documento histórico:
 * - archival_documentary: documento/archivo histórico auténtico (ningún proveedor actual lo entrega todavía).
 * - stock_illustrative: material de archivo moderno (Pexels) que ILUSTRA, no documenta.
 * - ai_recreation: imagen/video generado por IA — recreación, no registro histórico.
 */
export type AssetProvenanceKind = "archival_documentary" | "stock_illustrative" | "ai_recreation";

export type AssetProvenance = {
  kind: AssetProvenanceKind;
  provider: string;
  /** Licencia disponible declarada por el proveedor (no una revisión legal). */
  license?: string;
  author?: string;
  pageUrl?: string;
  /** Crédito VISIBLE en el video (obligatorio con CC BY; lo dibuja SceneLabels). */
  credit?: string;
  /** Solo de un registro VERIFICADO: regiones curadas (0–1) y tamaño de la fuente, para la animación de documento. */
  regions?: { label: "headline" | "date" | "subject" | "detail"; x: number; y: number; w: number; h: number }[];
  sourceWidth?: number;
  sourceHeight?: number;
};

/** Por qué se eligió (o no) este recurso — la pertinencia es LÉXICA, nunca se afirma validación semántica. */
export type AssetSelectionTrace = {
  query?: string;
  tier?: number;
  relevance: "keyword_match" | "unverified" | "generated_from_intent";
  score?: number;
  matchedTerms?: string[];
  candidateDescription?: string;
  candidatesConsidered?: number;
  rejected?: { sourceId?: string; query: string; reason: string }[];
  /** Persona cuyo vínculo con el recurso confirmó el verificador del servidor (nunca el texto del proveedor). */
  entityLink?: { name: string };
  /** Fuentes que el verificador del servidor confirma que el recurso documenta (escenas EVIDENCE). */
  evidenceLink?: { sourceIds: string[] };
  /** Generated image: passed the automatic check; still pending human review of its match with the narration. */
  review?: { status: "pendiente_revision_humana"; qc: { name: string; ok: boolean; detail: string }[] };
  /** Reutilización verificada y justificada de un recurso que ya ocupa otra escena. */
  reuse?: { of: string; justification: "verified_identity_reuse" | "verified_evidence_reuse" };
  /** Pixel-level multimodal vision review trace (autoApproved is always false). */
  visionReview?: {
    status: string;
    autoApproved: false;
    cacheKey?: string;
    promptVersion?: string;
    evaluatorVersion?: string;
    processingVersion?: string;
    provider?: string;
    model?: string;
    costUsd?: number;
    cacheHit?: boolean;
    reason?: string;
  };
};

export type ShotAssetRecord = {
  shotId: string;
  kind: ShotAssetKind;
  /** QC_REJECTED (chosen provider only): paid and committed, but it failed the automatic check — never used. */
  status: "STARTED" | "COMPLETED" | "FAILED_NO_CHARGE" | "QC_REJECTED";
  objectPath?: string;
  contentType?: string;
  mediaType?: "image" | "video";
  costUsd?: number;
  provider?: string;
  bytes?: number;
  updatedAtIso: string;
  // --- Aditivos (planes v3+); registros anteriores no los traen ---
  identity?: AssetIdentity;
  provenance?: AssetProvenance;
  selection?: AssetSelectionTrace;
  /** Chosen image provider only: zero-charge refusals so far (each later try uses a new ledger key). */
  noChargeFailures?: number;
  /** Chosen image provider only: images of this scene rejected by the automatic check (each regeneration: new key). */
  qcRejections?: number;
  /** Recraft style_id used to produce this ai_image (lets retries distinguish V2 full-bleed replacements from legacy V1). */
  styleId?: string;
};

export interface ShotAssetStore {
  read(shotId: string, kind: ShotAssetKind): Promise<ShotAssetRecord | null>;
  write(record: ShotAssetRecord): Promise<void>;
  putObject(objectPath: string, buffer: Buffer, contentType: string): Promise<void>;
  /** Lectura opcional de bytes en caché (usada para revisión visual multimodal de aprobaciones heredadas). */
  getObject?(objectPath: string): Promise<Buffer | null>;
  signedUrl(objectPath: string): Promise<string>;
  objectPathFor(shotId: string, kind: ShotAssetKind, extension: string): string;
}

// Shots are signed when they execute and fetched by Remotion during the final render. A 30-min documentary runs
// hundreds of shots plus a long render inside one job (up to ~5 h), so the link must outlive the whole job.
const SIGNED_URL_TTL_SECONDS = 8 * 60 * 60;

export function supabaseShotAssetStore(supabase: SupabaseClient, requestId: string, bucket = "videos"): ShotAssetStore {
  const recordPath = (shotId: string, kind: ShotAssetKind) => `${requestId}/state/shots/${shotId}.${kind}.json`;
  return {
    async read(shotId, kind) {
      const { data, error } = await supabase.storage.from(bucket).download(recordPath(shotId, kind));
      if (error || !data) return null;
      const text = await data.text();
      return text ? (JSON.parse(text) as ShotAssetRecord) : null;
    },
    async write(record) {
      const path = recordPath(record.shotId, record.kind);
      const { error } = await supabase.storage
        .from(bucket)
        .upload(path, Buffer.from(JSON.stringify(record)), { contentType: "application/json", upsert: true });
      if (error) throw new Error(`No se pudo guardar el registro del shot ("${path}"): ${error.message}`);
    },
    async putObject(objectPath, buffer, contentType) {
      const { error } = await supabase.storage.from(bucket).upload(objectPath, buffer, { contentType, upsert: true });
      if (error) throw new Error(`No se pudo subir ${objectPath}: ${error.message}`);
    },
    async getObject(objectPath) {
      const { data, error } = await supabase.storage.from(bucket).download(objectPath);
      if (error || !data) return null;
      return Buffer.from(await data.arrayBuffer());
    },
    async signedUrl(objectPath) {
      const { data, error } = await supabase.storage.from(bucket).createSignedUrl(objectPath, SIGNED_URL_TTL_SECONDS);
      if (error || !data) throw new Error(`No se pudo firmar la URL de ${objectPath}: ${error?.message ?? "desconocido"}`);
      return data.signedUrl;
    },
    objectPathFor(shotId, kind, extension) {
      return `${requestId}/assets/${shotId}.${kind}.${extension}`;
    },
  };
}

/** Implementación en memoria (pruebas / inyección de fallos). */
export function memoryShotAssetStore(opts: { failPutObject?: (path: string) => boolean } = {}) {
  const records = new Map<string, ShotAssetRecord>();
  const objects = new Map<string, Buffer>();
  const store: ShotAssetStore = {
    async read(shotId, kind) {
      const r = records.get(`${shotId}.${kind}`);
      return r ? { ...r } : null;
    },
    async write(record) {
      records.set(`${record.shotId}.${record.kind}`, { ...record });
    },
    async putObject(objectPath, buffer) {
      if (opts.failPutObject?.(objectPath)) throw new Error(`storage caído: ${objectPath}`);
      objects.set(objectPath, Buffer.from(buffer));
    },
    async getObject(objectPath) {
      const buf = objects.get(objectPath);
      return buf ? Buffer.from(buf) : null;
    },
    async signedUrl(objectPath) {
      if (!objects.has(objectPath)) throw new Error(`no existe ${objectPath}`);
      return `memory://${objectPath}`;
    },
    objectPathFor(shotId, kind, extension) {
      return `req/assets/${shotId}.${kind}.${extension}`;
    },
  };
  return { store, records, objects };
}
