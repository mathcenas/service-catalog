import { useState } from 'react';
import { Activity } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { routerTraffic, fmtBytes, fmtMbps, type TrafficLink, type TrafficReport } from '../lib/routerTraffic';

// Consumo de Internet y de los túneles entre sedes en los últimos 14 días. Se carga al abrirlo.
const DAYS = 14;
const KIND = { internet: 'Internet', ipsec: 'IPsec', wireguard: 'WireGuard' } as const;

export function RouterTraffic({ serviceId }: { serviceId: string }) {
  const [links, setLinks] = useState<TrafficLink[] | null>(null);
  const [state, setState] = useState<'closed' | 'loading' | 'open' | 'error'>('closed');

  const open = async () => {
    if (state === 'open' || state === 'loading') { setState('closed'); return; }
    setState('loading');
    const { data, error } = await supabase.from('service_heartbeats')
      .select('received_at, wans:payload->wans, wireguard:payload->wireguard, ipsec:payload->ipsec_peers')
      .eq('service_id', serviceId).eq('source', 'mk-network')
      .gte('received_at', new Date(Date.now() - DAYS * 86_400_000).toISOString())
      .order('received_at', { ascending: false }).limit(1000);
    if (error) { setState('error'); return; }
    setLinks(routerTraffic((data ?? []) as unknown as TrafficReport[]));
    setState('open');
  };

  const noInternet = links && !links.some(l => l.kind === 'internet');
  return (
    <div className="border-t border-gray-100 pt-2 space-y-2">
      <button onClick={open} aria-expanded={state === 'open'} className="inline-flex items-center gap-1.5 text-xs text-gray-700 hover:text-gray-900">
        <Activity className="w-3.5 h-3.5" /> {state === 'loading' ? 'Cargando consumo…' : state === 'open' ? 'Ocultar consumo' : 'Ver consumo de Internet y VPN'}
      </button>
      {state === 'error' && <p className="text-xs text-red-700">No se pudo cargar el consumo.</p>}
      {state === 'open' && links && (
        <>
          {links.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-gray-400">
                    <th className="font-normal pr-3 py-1">Enlace</th>
                    <th className="font-normal pr-3 py-1 text-right">Recibido</th>
                    <th className="font-normal pr-3 py-1 text-right">Enviado</th>
                    <th className="font-normal py-1 text-right">Hora más cargada</th>
                  </tr>
                </thead>
                <tbody>
                  {links.map(l => (
                    <tr key={l.key} className="border-t border-gray-50 text-gray-700">
                      <td className="pr-3 py-1"><span className="text-gray-400">{KIND[l.kind]}</span> {l.name}
                        {l.days < DAYS - 1 && <span className="block text-gray-400">{l.days < 1 ? 'menos de un día' : `${Math.round(l.days)} días`} de datos</span>}
                      </td>
                      <td className="pr-3 py-1 text-right tabular-nums whitespace-nowrap">{fmtBytes(l.rx)}</td>
                      <td className="pr-3 py-1 text-right tabular-nums whitespace-nowrap">{fmtBytes(l.tx)}</td>
                      <td className="py-1 text-right tabular-nums whitespace-nowrap">{fmtMbps(l.peakMbps)}
                        {l.peakAt && <span className="block text-gray-400">{new Date(l.peakAt).toLocaleString('es-UY', { timeZone: 'America/Montevideo', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-[11px] text-gray-400">
            Últimos {DAYS} días. La hora más cargada es un promedio entre reportes, no un pico de segundos.
            {noInternet && ' Internet e IPsec aparecen con mk-network-report 1.6.0, después de dos reportes.'}
          </p>
        </>
      )}
    </div>
  );
}
