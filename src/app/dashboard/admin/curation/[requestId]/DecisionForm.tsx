"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { decideLinkAction } from "./actions";

export function DecisionForm({
  requestId,
  proposalId,
  fingerprint,
  requiresCredit,
  initialCreditText,
  inputClass,
  labelClass,
}: {
  requestId: string;
  proposalId: string;
  fingerprint: string;
  requiresCredit: boolean;
  initialCreditText: string;
  inputClass: string;
  labelClass: string;
}) {
  const router = useRouter();
  const [creditText, setCreditText] = useState(initialCreditText);
  const [busy, setBusy] = useState<"APPROVED" | "REJECTED" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(verdict: "APPROVED" | "REJECTED") {
    if (busy) return;
    if (verdict === "APPROVED" && requiresCredit && !creditText.trim()) {
      setMessage({ ok: false, text: "CC BY exige escribir la atribución visible (autor y licencia) antes de aprobar." });
      return;
    }
    setBusy(verdict);
    setMessage(null);
    try {
      const res = await decideLinkAction(requestId, {
        proposalId,
        verdict,
        expectedFingerprint: fingerprint,
        creditText: requiresCredit ? creditText.trim() : undefined,
      });
      if (!res.ok) {
        setMessage({ ok: false, text: res.error });
        return;
      }
      setMessage({
        ok: true,
        text:
          verdict === "APPROVED"
            ? `${res.alreadySaved ? "Ya estaba aprobado" : "Aprobación guardada"} (${res.approvedContracts}/${res.totalContracts} contratos con material aprobado).`
            : "Rechazo guardado. Cargando el siguiente candidato…",
      });
      router.refresh();
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof Error ? err.message : "Error de red al guardar la decisión. Intenta de nuevo.",
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      {requiresCredit && (
        <label className="block">
          <span className={labelClass}>Atribución visible (obligatoria con CC BY)</span>
          <input
            name="creditText"
            value={creditText}
            onChange={(e) => setCreditText(e.target.value)}
            placeholder="Autor · CC BY 4.0 · Fuente"
            disabled={busy !== null}
            className={inputClass}
          />
        </label>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => submit("APPROVED")}
          disabled={busy !== null}
          className="min-h-11 rounded bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy === "APPROVED" ? "Guardando aprobación…" : "Aprobar ESTE vínculo"}
        </button>
        <button
          type="button"
          onClick={() => submit("REJECTED")}
          disabled={busy !== null}
          className="min-h-11 rounded bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy === "REJECTED" ? "Guardando rechazo…" : "Rechazar ESTE vínculo"}
        </button>
      </div>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`rounded border px-3 py-2 text-sm ${message.ok ? "border-emerald-700/40 bg-emerald-950/30 text-emerald-300" : "border-red-700/40 bg-red-950/30 text-red-300"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
