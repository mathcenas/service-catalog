import { useState } from 'react';

/** Clientes plegados en una lista. Se recuerda en este navegador. */
export function useCollapsed(key: string) {
  const [ids, setIds] = useState<Set<string>>(() => {
    try { const v = JSON.parse(localStorage.getItem(key) ?? '[]'); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); }
  });
  const save = (next: Set<string>) => {
    setIds(next);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* sin almacenamiento: dura lo que la pantalla */ }
  };
  return {
    has: (id: string) => ids.has(id),
    toggle: (id: string) => { const next = new Set(ids); if (!next.delete(id)) next.add(id); save(next); },
    setAll: (all: string[], collapsed: boolean) => save(new Set(collapsed ? all : [])),
  };
}
