"use client";

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { hideFailed, isHidden, visibilityKey, visibilityStore, type LibraryVisibilityItem } from "./library-visibility";

const Context = createContext<{
  hidden: string[]; selected: string[]; showHidden: boolean; ready: boolean;
  hide(keys: string[]): void; restore(key: string): void; select(key: string, value: boolean): void;
} | null>(null);
const button = "min-h-11 rounded-md border border-border-strong px-3 py-2 text-sm text-ink";

export function LibraryVisibility({ ownerId, items, children }: { ownerId: string; items: LibraryVisibilityItem[]; children: ReactNode }) {
  const storageKey = visibilityKey(ownerId);
  const store = useMemo(() => visibilityStore(storageKey, () => window.localStorage), [storageKey]);
  const { hidden, persistent, ready } = useSyncExternalStore(store.subscribe, store.snapshot, store.serverSnapshot);
  const [selected, setSelected] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) store.refresh();
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [storageKey, store]);
  function hide(keys: string[]) {
    store.save(hideFailed(store.snapshot().hidden, keys, items));
    setSelected([]);
    setShowHidden(false);
  }
  const count = items.filter(i => isHidden(i.key, i.failed, hidden)).length;
  return <Context.Provider value={{ hidden, selected, showHidden, ready, hide,
    restore: key => store.save(store.snapshot().hidden.filter(k => k !== key)),
    select: (key, value) => setSelected(current => value ? [...new Set([...current, key])] : current.filter(k => k !== key)) }}>
    {/* Solo cuando hay algo que ocultar: los videos usan ahora «Archivar» (reversible y en la cuenta). */}
    {(items.some(i => i.failed) || count > 0) && <section className="mt-4 rounded-lg border border-border p-3" aria-label="Visibilidad de la biblioteca">
      <p className="text-sm text-ink-muted">Retira proyectos fallidos de tu vista inmediatamente. Solo en este navegador y para tu cuenta. No elimina archivos, no cancela trabajos ni cambia cobros.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!ready || selected.length === 0} onClick={() => hide(selected)}>Ocultar seleccionados</button>
        <button type="button" className={button} disabled={!ready || !items.some(i => i.failed && !hidden.includes(i.key))} onClick={() => hide(items.filter(i => i.failed).map(i => i.key))}>Ocultar todos los fallidos</button>
        <button type="button" className={button} disabled={!ready || count === 0} onClick={() => setShowHidden(value => !value)}>{showHidden ? "Volver a mi vista" : `Mostrar ocultos (${count})`}</button>
      </div>
      <p role="status" className="mt-2 text-xs text-ink-muted">{count} proyecto(s) oculto(s). Puedes restaurarlos desde «Mostrar ocultos». La eliminación física conserva sus controles de seguridad.</p>
      {!persistent && <p role="alert" className="mt-2 text-sm text-warning">No se pudo guardar la preferencia; los proyectos se ocultan solo hasta recargar.</p>}
    </section>}
    {children}
  </Context.Provider>;
}

/** Renders an actual list item, keeping ul/li semantics with streamed server cards. */
export function LibraryVisibilityItem({ itemKey, failed, children }: { itemKey: string; failed: boolean; children: ReactNode }) {
  const context = useContext(Context);
  const hidden = context ? isHidden(itemKey, failed, context.hidden) : false;
  if (hidden && !context?.showHidden) return null;
  return <li data-library-key={itemKey}>
    {children}
    {context && failed && <div className="mt-1 flex flex-wrap items-center gap-2 px-1">
      {hidden ? <button type="button" className={button} onClick={() => context.restore(itemKey)}>Restaurar en mi vista</button> : <>
        <label className="inline-flex min-h-11 items-center gap-2 text-sm text-ink-muted"><input type="checkbox" aria-label="Seleccionar proyecto para ocultar" checked={context.selected.includes(itemKey)} onChange={e => context.select(itemKey, e.target.checked)} />Seleccionar para ocultar</label>
        <button type="button" className={button} disabled={!context.ready} onClick={() => context.hide([itemKey])}>Ocultar de mi vista</button>
      </>}
    </div>}
  </li>;
}
