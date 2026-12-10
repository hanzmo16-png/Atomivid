"use client";

import { useEffect, useState } from "react";

/** Costo MÁXIMO del guion para la duración escrita (peor caso calculado en el servidor con script-cost-ceiling.ts).
 * Solo informa: el límite real lo imponen las reservas del registro de gasto antes de cada llamada. */
export function ScriptCostNote({ ceilings, initialMinutes }: { ceilings: Record<number, number>; initialMinutes: number }) {
  const [minutes, setMinutes] = useState(initialMinutes);
  useEffect(() => {
    const input = document.getElementById("duration_minutes") as HTMLInputElement | null;
    if (!input) return;
    const update = () => { const n = Math.round(Number(input.value)); if (Number.isFinite(n)) setMinutes(n); };
    input.addEventListener("input", update);
    return () => input.removeEventListener("input", update);
  }, []);
  const usd = ceilings[minutes];
  return (
    <p className="text-xs text-ink-muted" data-testid="costo-guion" aria-live="polite">
      {usd !== undefined
        ? <>Costo máximo del guion para {minutes} min: <strong className="text-ink">hasta USD {usd.toFixed(2)}</strong> (peor caso con las tarifas configuradas del proveedor; lo habitual es bastante menos). La producción audiovisual se presupuesta aparte, antes de confirmarla.</>
        : "Escribe una duración entre 3 y 30 minutos para ver el costo máximo del guion."}
    </p>
  );
}
