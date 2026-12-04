/**
 * Eliminación autorizada por el propietario (4-dic-2026) del episodio de Podcast VIDEO fallido «El pasillo del horror en
 * la base Dulce» (The Nightmare Hall; Hans y Valeria Montclair). Usa la misma regla que el botón de la interfaz
 * (src/lib/podcast/v3/delete-failed.ts): solo «failed», respaldo verificado en Storage privado antes de borrar, nunca el
 * historial financiero, nada con cargos sin conciliar. Identificación inequívoca: id, dueño, tabla del estudio de video
 * (no Audio Studio), título y modo. USD 0. Log público: solo estados.
 */
import { createClient } from "@supabase/supabase-js";
import { deleteFailedEpisode, type DeletableRow } from "../../src/lib/podcast/v3/delete-failed";
const OWNER = "d2064950-7a95-4208-8dfb-d93b470d141d", EP = "21dbd6ce-558a-41dd-a4ad-26fe28f7c4ee";
async function main() {
  const s = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const { data: row } = await s.from("podcast_studio_episodes").select("*").eq("id", EP).eq("user_id", OWNER).maybeSingle();
  if (!row) { console.log("DEL no existe (ya eliminado o ajeno): nada que hacer"); return; }
  const r = row as DeletableRow & { mode: string; run_started_at: string | null; updated_at: string };
  const ok = r.title === "El pasillo del horror en la base  Dulce" && r.mode === "dialogo" && r.status === "failed";
  console.log("DEL identificado", JSON.stringify({ table: "podcast_studio_episodes", id: r.id, mode: r.mode, status: r.status, titleMatches: r.title === "El pasillo del horror en la base  Dulce" }));
  if (!ok) { console.log("DEL ABORTADO: no coincide la identificación"); process.exit(1); }
  const out = await deleteFailedEpisode(OWNER, EP, {
    load: async () => r,
    ops: async (x) => { const { data, error } = await s.from("podcast_studio_operations").select("state").eq("episode_id", x); return error || !Array.isArray(data) ? null : data as { state: string }[]; },
    backup: async (path, json) => {
      const { error } = await s.storage.from("videos").upload(path, new Blob([json], { type: "application/json" }), { contentType: "application/json", upsert: true });
      if (error) return false;
      const { data } = await s.storage.from("videos").download(path);
      return !!data && (await data.text()) === json;
    },
    remove: async (x) => { const { data } = await s.from("podcast_studio_episodes").delete().eq("id", x).eq("user_id", OWNER).eq("status", "failed").select("id"); return (data?.length ?? 0) === 1; },
    archive: async (x) => { const { data } = await s.from("podcast_studio_episodes").update({ archived_at: new Date().toISOString() }).eq("id", x).eq("user_id", OWNER).is("archived_at", null).select("id"); return (data?.length ?? 0) === 1; },
  });
  console.log("DEL resultado", JSON.stringify({ status: out.status, deleted: out.body.deleted ?? false, archived: out.body.archived ?? false, error: out.body.error ?? null, backupStored: !!out.body.backup }));
  // Comprobaciones: el episodio de audio sigue intacto y el respaldo se puede leer.
  const audio = await s.storage.from("videos").download(`audio-studio/v1/${OWNER}/4693d320-069c-4ece-885f-a1392c87110b.json`);
  console.log("DEL audioIntacto", !!audio.data);
  if (out.body.backup) { const b = await s.storage.from("videos").download(String(out.body.backup)); const j = b.data ? JSON.parse(await b.data.text()) : null; console.log("DEL respaldoLegible", JSON.stringify({ ok: !!j, scriptChars: typeof j?.episode?.spec?.script === "string" ? j.episode.spec.script.length : null })); }
  if (out.status !== 200) process.exit(1);
}
main().catch((e) => { console.log("DEL ERROR", e instanceof Error ? e.message : String(e)); process.exit(1); });
