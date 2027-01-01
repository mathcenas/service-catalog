import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Trash2, CheckCircle2 } from 'lucide-react';
import { supabase, Service, Client } from '../lib/supabase';

// Telemetría → Envíos: lo que los equipos mandaron y el portal no guardó, agrupado por día (tabla ingest_rejects,
// la llenan ingest-heartbeat e ingest-backup). Un equipo apagado o con la anon key mal no aparece: no llega a la función.

type Reason = 'no_secret' | 'bad_secret' | 'unknown_service' | 'bad_json' | 'bad_data' | 'db_error' | 'duplicate';
type Row = {
  id: string; service_id: string | null; match_service_id: string | null; function: string; source: string;
  reason: Reason; detail: string; ip: string; count: number; first_seen: string; last_seen: string;
};

const REASON: Record<Reason, { label: string; fix: string }> = {
  bad_secret:      { label: 'El secreto no es el de este servicio', fix: 'Copiar el secreto de nuevo: Editar servicio → panel de telemetría' },
  no_secret:       { label: 'No mandó el secreto',                  fix: 'Falta el secreto en la configuración del equipo' },
  unknown_service: { label: 'El servicio no existe',                fix: 'Revisar el Service ID en la configuración del equipo' },
  bad_json:        { label: 'El mensaje llegó cortado o mal armado', fix: 'Revisar la configuración (un salto de línea dentro de una clave) y la versión del script' },
  bad_data:        { label: 'Falta un dato o no es válido',         fix: 'Actualizar el script del equipo' },
  db_error:        { label: 'No se pudo guardar',                   fix: 'Error de la base: mirar el detalle' },
  duplicate:       { label: 'Repetido: ya estaba cargado',          fix: '' },
};
const WHAT: Record<string, string> = { 'ingest-heartbeat': 'Estado', 'ingest-backup': 'Respaldo' };
const fmt = (iso: string) => new Date(iso).toLocaleString('es-UY', { timeZone: 'America/Montevideo', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

export function IngestRejectsView({ services, clients, onlyIds }: { services: Service[]; clients: Client[]; onlyIds?: Set<string> }) {
  const [allRows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [withDup, setWithDup] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    let q = supabase.from('ingest_rejects')
      .select('id, service_id, match_service_id, function, source, reason, detail, ip, count, first_seen, last_seen')
      .order('last_seen', { ascending: false }).limit(500);
    if (!withDup) q = q.neq('reason', 'duplicate');
    const { data, error: err } = await q;
    if (err) setError('No se pudieron cargar los envíos.');
    setRows((data ?? []) as Row[]);
    setLoading(false);
  }, [withDup]);
  useEffect(() => { load(); }, [load]);

  const rows = onlyIds ? allRows.filter(r => (r.service_id && onlyIds.has(r.service_id)) || (r.match_service_id && onlyIds.has(r.match_service_id))) : allRows;

  const label = useMemo(() => {
    const company = new Map(clients.map(c => [c.id, c.company_name]));
    const byId = new Map(services.map(s => [s.id, { name: s.business_name || s.name, client: company.get(s.client_id) ?? '' }]));
    return (id: string | null) => (id ? byId.get(id) ?? null : null);
  }, [services, clients]);

  const remove = async (id: string) => {
    const { error: err } = await supabase.from('ingest_rejects').delete().eq('id', id);
    if (err) setError('No se pudo borrar.'); else setRows(r => r.filter(x => x.id !== id));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-gray-600 max-w-3xl">
          Lo que los equipos mandaron y el portal no guardó, en los últimos 30 días. Si un equipo no reporta y no está acá,
          el envío no llegó: está apagado, sin Internet, con la tarea parada o con la anon key mal copiada.
        </p>
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-xs text-gray-700">
            <input type="checkbox" checked={withDup} onChange={e => setWithDup(e.target.checked)} /> Ver repetidos
          </label>
          <button onClick={load} className="inline-flex items-center gap-1.5 border border-gray-200 hover:border-gray-300 bg-white rounded-lg px-2.5 py-1.5 text-xs text-gray-700">
            <RefreshCw className="w-3.5 h-3.5" /> Actualizar
          </button>
        </div>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {loading ? <div className="text-center py-12 text-gray-400 text-sm">Cargando…</div> : rows.length === 0 ? (!error && (
        <div className="bg-white border border-gray-200 rounded-xl p-8 text-center text-sm text-gray-500">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" /> Ningún envío rechazado.
        </div>
      )) : (
        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500 border-b border-gray-100">
              <th className="font-medium px-4 py-2">Equipo</th><th className="font-medium px-4 py-2">Qué mandó</th>
              <th className="font-medium px-4 py-2">Qué pasó</th><th className="font-medium px-4 py-2 text-right">Veces</th>
              <th className="font-medium px-4 py-2">Último</th><th className="px-2 py-2" />
            </tr></thead>
            <tbody>{rows.map(r => {
              const svc = label(r.service_id); const other = label(r.match_service_id); const re = REASON[r.reason];
              return (
                <tr key={r.id} className="border-b border-gray-50 align-top">
                  <td className="px-4 py-2">
                    <span className="text-gray-900">{svc?.name ?? (other ? `Posiblemente ${other.name}` : 'Desconocido')}</span>
                    <span className="block text-xs text-gray-400">{[(svc ?? other)?.client, r.ip].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td className="px-4 py-2 text-gray-700">{WHAT[r.function] ?? r.function}<span className="block text-xs text-gray-400 break-words">{r.source}</span></td>
                  <td className="px-4 py-2">
                    <span className={r.reason === 'duplicate' ? 'text-gray-600' : 'text-red-700'}>{re?.label ?? r.reason}</span>
                    {other && svc && <span className="block text-xs text-gray-900">Es el secreto de {other.name}{other.client ? ` (${other.client})` : ''}</span>}
                    {r.detail && <span className="block text-xs text-gray-500 break-all">{r.detail}</span>}
                    {re?.fix && <span className="block text-xs text-gray-400">{re.fix}</span>}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums text-gray-700">{r.count}</td>
                  <td className="px-4 py-2 whitespace-nowrap text-gray-700">{fmt(r.last_seen)}</td>
                  <td className="px-2 py-2"><button onClick={() => remove(r.id)} title="Borrar de la lista" aria-label="Borrar de la lista" className="p-1 text-gray-300 hover:text-red-600"><Trash2 className="w-4 h-4" /></button></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
