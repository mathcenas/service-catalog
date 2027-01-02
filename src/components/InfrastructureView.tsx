import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { supabase, type Client, type Service } from '../lib/supabase';
import { ClientPicker } from './telemetry/ClientPicker';
import { ServerAccessList } from './infra/ServerAccessList';
import { NetworkGearList } from './infra/NetworkGearList';
import { NOTE_COLS, sortNotes, type Note } from '../lib/infra';
import { NetworkInventoryView } from './NetworkInventoryView';

// Infraestructura: cómo entrar a cada servidor, los equipos de red y críticos, y las PC. Un cliente y una búsqueda para todo.

type Tab = 'servidores' | 'red' | 'pcs';
const TABS: { id: Tab; label: string; hint: string; search: string }[] = [
  { id: 'servidores', label: 'Servidores', hint: 'Cómo entrar a cada equipo. Tocá una fila para ver todas sus IP y las notas.', search: 'Equipo, IP, AnyDesk, dominio' },
  { id: 'red', label: 'Red y críticos', hint: 'Routers, switches, access points y los equipos que el router vigila.', search: 'Equipo, IP, tipo' },
  { id: 'pcs', label: 'PC', hint: 'Las PC de la oficina: quién la usa, dónde está conectada y si está al día.', search: 'PC, usuario, IP' },
];

export function InfrastructureView({ services, clients }: { services: Service[]; clients: Client[] }) {
  const [tab, setTab] = useState<Tab>('servidores');
  const [clientId, setClientId] = useState('all');
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const [notesFailed, setNotesFailed] = useState(false);

  const loadNotes = useCallback(async () => {
    const { data, error } = await supabase.from('critical_notes').select(NOTE_COLS);
    setNotesFailed(!!error);
    if (!error) setNotes((data ?? []) as Note[]);
  }, []);
  useEffect(() => { loadNotes(); }, [loadNotes]);

  const notesByService = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const n of sortNotes(notes)) if (n.site_service_id) map.set(n.site_service_id, [...(map.get(n.site_service_id) ?? []), n]);
    return map;
  }, [notes]);

  const current = TABS.find(t => t.id === tab)!;
  const shared = { services, clients, clientId, query, notes: notesByService, onNotesChanged: loadNotes };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Infraestructura</h2>
          <p className="mt-1 text-sm text-slate-600">{current.hint}</p>
        </div>
        <ClientPicker clients={clients.filter(c => c.status === 'Active')} value={clientId} onChange={setClientId} />
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200">
        <div role="tablist" aria-label="Infraestructura" className="flex gap-6">
          {TABS.map(t => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 pb-2.5 pt-1 text-sm ${tab === t.id ? 'border-cyan-700 font-semibold text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>{t.label}</button>
          ))}
        </div>
        <div className="relative mb-2 w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={current.search} aria-label="Buscar en Infraestructura"
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-cyan-600" />
        </div>
      </div>

      {notesFailed && tab !== 'pcs' && <p role="alert" className="text-sm text-red-700">No se pudieron cargar las notas internas. <button type="button" onClick={loadNotes} className="font-semibold underline">Reintentar</button></p>}
      {tab === 'servidores' && <ServerAccessList {...shared} />}
      {tab === 'red' && <NetworkGearList {...shared} />}
      {tab === 'pcs' && <NetworkInventoryView clientId={clientId} query={query} onPickClient={setClientId} />}
    </div>
  );
}
