"use client";

import type { ReactNode } from "react";

export const BULK_FORM_ID = "library-bulk-delete";

/** Submit only after an explicit confirmation. The server re-checks everything; this only prevents accidents. */
export function ConfirmSubmit({ message, children, className, name, value, form }: { message: string; children: ReactNode; className?: string; name?: string; value?: string; form?: string }) {
  return (
    <button type="submit" form={form} name={name} value={value} className={className}
      onClick={(e) => {
        if (form) {
          const f = document.getElementById(form) as HTMLFormElement | null;
          const n = f ? document.querySelectorAll(`input[type=checkbox][form="${form}"]:checked`).length : 0;
          if (!n) { e.preventDefault(); window.alert("Selecciona al menos un proyecto fallido o incompleto."); return; }
          if (!window.confirm(message.replace("{n}", String(n)))) e.preventDefault();
          return;
        }
        if (!window.confirm(message)) e.preventDefault();
      }}>
      {children}
    </button>
  );
}

/** Checkbox tied to the bulk form (it can live anywhere in the page). */
export function SelectForDelete({ name, value, label }: { name: "script_job_id" | "request_id"; value: string; label: string }) {
  return (
    <label className="inline-flex min-h-11 items-center gap-2 text-sm text-ink-muted">
      <input type="checkbox" name={name} value={value} form={BULK_FORM_ID} className="h-4 w-4 accent-[var(--color-accent)]" aria-label={`Seleccionar «${label}» para eliminar`} />
      Seleccionar
    </label>
  );
}
