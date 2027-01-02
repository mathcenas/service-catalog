import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy } from 'lucide-react';
import { copyText } from '../../lib/infra';

/** Piezas comunes de las pestañas de Infraestructura. */

export function CopyValue({ value, label, mono = true }: { value: string; label?: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" title={`Copiar ${label ?? value}`} onClick={e => { e.stopPropagation(); copyText(value); setDone(true); setTimeout(() => setDone(false), 1500); }}
      className="group inline-flex max-w-full items-center gap-1.5 text-left text-[13px] text-slate-700 hover:text-cyan-700">
      <span className={`min-w-0 truncate ${mono ? 'font-mono' : ''}`}>{value}</span>
      {done ? <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5 shrink-0 text-slate-300 group-hover:text-cyan-700" aria-hidden="true" />}
      <span className="sr-only">{done ? 'Copiado' : 'Copiar'}</span>
    </button>
  );
}

export function Panel({ children }: { children: ReactNode }) {
  return <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">{children}</section>;
}

/** Título de cliente. Con onToggle, un clic pliega o abre su lista. */
export function GroupTitle({ name, right, open = true, onToggle }: { name: string; right: ReactNode; open?: boolean; onToggle?: () => void }) {
  return (
    <div className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-y border-slate-100 bg-slate-50/70 px-5 py-2 text-[13px]">
      <h3 className="min-w-0 font-semibold text-slate-900">
        {onToggle ? (
          <button type="button" onClick={onToggle} aria-expanded={open} className="flex max-w-full items-center gap-1.5 text-left after:absolute after:inset-0 hover:text-cyan-700">
            <ChevronDown className={`-ml-1 h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} aria-hidden="true" />
            <span className="truncate">{name}</span>
          </button>
        ) : name}
      </h3>
      <div className="flex items-center gap-4 text-slate-500 [&_button]:relative [&_button]:z-10">{right}</div>
    </div>
  );
}

/** "Plegar todos / Abrir todos", para listas con varios clientes */
export function CollapseAll({ ids, state }: { ids: string[]; state: { has: (id: string) => boolean; setAll: (ids: string[], collapsed: boolean) => void } }) {
  const all = ids.every(state.has);
  return <button type="button" onClick={() => state.setAll(ids, !all)} className="text-[13px] font-semibold text-cyan-700 hover:text-cyan-900">{all ? 'Abrir todos' : 'Plegar todos'}</button>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-5 py-10 text-center text-sm text-slate-500">{children}</p>;
}

export function LoadError({ onRetry }: { onRetry: () => void }) {
  return <p role="alert" className="rounded-2xl border border-red-200 bg-white px-5 py-4 text-sm text-red-700">No se pudo cargar. <button type="button" onClick={onRetry} className="font-semibold underline">Reintentar</button></p>;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-[13px] text-slate-500">{label}</dt><dd className="mt-0.5 min-w-0 text-sm text-slate-900">{children}</dd></div>;
}
