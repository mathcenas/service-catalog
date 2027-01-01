import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { Client } from '../../lib/supabase';

type Props = { clients: Client[]; value: string; onChange: (id: string) => void; problems?: Map<string, number> };

/** Un solo selector de cliente para todas las pestañas: se busca escribiendo y muestra quién tiene problemas. */
export function ClientPicker({ clients, value, onChange, problems }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const selected = clients.find(c => c.id === value);

  const options = useMemo(() => {
    const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const list = clients
      .filter(c => norm(c.company_name).includes(norm(q.trim())))
      .sort((a, b) => a.company_name.localeCompare(b.company_name, 'es'))
      .map(c => ({ id: c.id, name: c.company_name }));
    return q.trim() ? list : [{ id: 'all', name: 'Todos los clientes' }, ...list];
  }, [clients, q]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const toggle = () => { setQ(''); setCursor(0); setOpen(o => !o); };
  const pick = (id: string) => { onChange(id); setOpen(false); button.current?.focus(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); button.current?.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => Math.min(c + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(c - 1, 0)); }
    else if (e.key === 'Enter' && options[cursor]) { e.preventDefault(); pick(options[cursor].id); }
  };

  return (
    <div ref={box} className="relative w-full sm:w-60">
      <div className={`flex items-center rounded-xl border bg-white ${selected ? 'border-cyan-600' : 'border-slate-200'}`}>
        <button ref={button} type="button" onClick={toggle} aria-haspopup="listbox" aria-expanded={open}
          className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-left text-sm text-slate-900">
          <span className="truncate">{selected?.company_name ?? 'Todos los clientes'}</span>
          {!selected && <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />}
        </button>
        {selected && (
          <button type="button" onClick={() => onChange('all')} aria-label="Ver todos los clientes" title="Ver todos los clientes"
            className="mr-1 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-full min-w-[16rem] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg" onKeyDown={onKey}>
          <div className="relative border-b border-slate-100">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input autoFocus value={q} onChange={e => { setQ(e.target.value); setCursor(0); }} placeholder="Buscar cliente" aria-label="Buscar cliente"
              className="w-full py-2.5 pl-9 pr-3 text-sm outline-none" />
          </div>
          <ul role="listbox" className="max-h-72 overflow-y-auto p-1">
            {options.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">Ningún cliente con ese nombre.</li>}
            {options.map((o, i) => {
              const n = problems?.get(o.id) ?? 0;
              const on = o.id === value || (o.id === 'all' && !selected);
              return (
                <li key={o.id} role="option" aria-selected={on}>
                  <button type="button" onClick={() => pick(o.id)} onMouseEnter={() => setCursor(i)}
                    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${i === cursor ? 'bg-slate-100' : ''} ${on ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>
                    <span className="min-w-0 flex-1 truncate">{o.name}</span>
                    {n > 0 && <span className="rounded-md bg-amber-50 px-1.5 text-xs font-medium text-amber-700" title={`${n} para mirar`}>{n}</span>}
                    {on && <Check className="h-4 w-4 shrink-0 text-cyan-700" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
