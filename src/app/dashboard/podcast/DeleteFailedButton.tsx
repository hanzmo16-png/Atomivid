"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { safeParseJsonResponse } from "@/lib/http/safe-json";
import { classifyClientFetchError } from "@/lib/http/client-error";

/**
 * Eliminar un episodio de Podcast Video con error. Pide confirmación en el mismo lugar. Antes de borrar se guarda un
 * respaldo del guion y la configuración; el historial de costos nunca se borra (si lo hay, el episodio se archiva).
 */
export function DeleteFailedButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);
  async function remove() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/podcast/v3/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "eliminar" }) });
      const out = await safeParseJsonResponse<{ ok?: boolean; deleted?: boolean; note?: string }>(res);
      if (!out.ok) { setMsg({ kind: "error", text: out.error }); return; }
      setConfirming(false);
      setMsg({ kind: "ok", text: out.data.deleted ? "Episodio eliminado. Se guardó un respaldo del guion y la configuración." : out.data.note ?? "Episodio archivado." });
      router.refresh();
    } catch (e) { setMsg({ kind: "error", text: classifyClientFetchError(e) }); }
    finally { setBusy(false); }
  }
  return (
    <div className="mt-2 text-xs" data-testid={`eliminar-fallido-${id}`}>
      {confirming ? (
        <div role="alertdialog" aria-label={`Eliminar «${title}»`} className="grid gap-2 rounded border border-danger p-2">
          <p className="text-ink">¿Eliminar «{title}»? Este episodio tuvo un error y no se cobró nada por él. Se guarda un respaldo del guion y la configuración y el episodio desaparece de tu lista. No se puede deshacer desde aquí.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="danger" loading={busy} onClick={() => void remove()}>Eliminar definitivamente</Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>Eliminar episodio con error</Button>
      )}
      {msg && <p role={msg.kind === "error" ? "alert" : "status"} className={`mt-1 ${msg.kind === "error" ? "text-danger" : "text-ink-muted"}`}>{msg.text}</p>}
    </div>
  );
}
