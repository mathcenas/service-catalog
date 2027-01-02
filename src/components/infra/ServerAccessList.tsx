import { useMemo, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import type { Client, Service } from '../../lib/supabase';
import { AnyDeskButton, anydeskIdOf } from '../AnyDeskButton';
import { CollapseAll, CopyValue, Empty, Field, GroupTitle, Panel } from './parts';
import { matches, type Note } from '../../lib/infra';
import { useCollapsed } from '../../lib/useCollapsed';
import { NotesBlock } from './NotesBlock';

// Infraestructura → Servidores: cómo se entra a cada equipo. AnyDesk, IP y nombre los completan solos los scripts.

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const STATUS_ES: Record<string, string> = { Suspended: 'Suspendido', Pending: 'Pendiente' };

type Entry = {
  s: Service; client: Client; name: string; sub: string; domain: string; anydesk: string | null;
  ips: { label: string; value: string }[]; provider: string;
};

function toEntry(s: Service, client: Client): Entry {
  const spec = (k: string) => { const v = (s.specifications as Record<string, unknown> | null)?.[k]; return v == null ? '' : String(v); };
  // server_ip se carga a mano y puede ser de la red local
  const manual = s.server_ip?.trim() || '';
  const manualLan = PRIVATE.test(manual);
  const pub = s.ip_public || (manualLan ? '' : manual);
  const lan = s.ip_internal || (manualLan ? manual : '');
  return {
    s, client, name: s.business_name?.trim() || s.name, sub: [spec('hostname'), spec('os').replace(/^Microsoft /, '')].filter(Boolean).join(' · '),
    domain: (s.reverse_proxy_domain ?? '').trim(), anydesk: anydeskIdOf(s), provider: s.provider || s.cloud_provider || '',
    ips: [{ label: 'Tailscale', value: spec('tailscale_ip') }, { label: 'Internet', value: pub }, { label: 'Red local', value: lan !== pub ? lan : '' }].filter(i => i.value),
  };
}

const COLS = 'lg:grid lg:grid-cols-[minmax(0,1.5fr)_14.5rem_minmax(0,1fr)_minmax(0,1.1fr)_1.25rem] lg:items-center lg:gap-5';

export function ServerAccessList({ services, clients, clientId, query, notes, onNotesChanged }: {
  services: Service[]; clients: Client[]; clientId: string; query: string; notes: Map<string, Note[]>; onNotesChanged: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const collapsed = useCollapsed('infra-servidores-plegados');

  const groups = useMemo(() => {
    const byId = new Map(clients.map(c => [c.id, c]));
    const map = new Map<string, Entry[]>();
    // Varios equipos detrás del mismo router comparten la IP de Internet: ahí lo que los distingue es la local
    const publicOf = (s: Service) => `${s.client_id}|${s.ip_public}`;
    const uses = new Map<string, number>();
    for (const s of services) if (s.ip_public && s.status !== 'Cancelled') uses.set(publicOf(s), (uses.get(publicOf(s)) ?? 0) + 1);
    for (const s of services) {
      const client = byId.get(s.client_id);
      if (!client || s.status === 'Cancelled' || (clientId !== 'all' && client.id !== clientId)) continue;
      const e = toEntry(s, client);
      if ((uses.get(publicOf(s)) ?? 0) > 1) {
        const rank = (label: string) => ['Tailscale', 'Red local', 'Internet'].indexOf(label);
        e.ips.sort((a, b) => rank(a.label) - rank(b.label));
      }
      if (!e.domain && !e.anydesk && !e.ips.length && !notes.get(s.id)?.length) continue;
      if (!matches(query, e.name, s.name, e.sub, e.domain, e.anydesk, e.provider, client.company_name, ...e.ips.map(i => i.value))) continue;
      map.set(client.id, [...(map.get(client.id) ?? []), e]);
    }
    return [...map.values()].map(list => ({ client: list[0].client, list: list.sort((a, b) => a.name.localeCompare(b.name, 'es')) }))
      .sort((a, b) => a.client.company_name.localeCompare(b.client.company_name, 'es'));
  }, [services, clients, clientId, query, notes]);

  // Buscando o con un cliente elegido se ve todo: lo plegado no puede esconder un resultado
  const foldable = clientId === 'all' && !query.trim();

  return (
    <div className="space-y-2">
    {foldable && groups.length > 1 && <div className="text-right"><CollapseAll ids={groups.map(g => g.client.id)} state={collapsed} /></div>}
    <Panel>
      {groups.length === 0 && <Empty>{query ? 'Nada coincide con la búsqueda.' : 'Este cliente no tiene equipos con IP, dominio o AnyDesk cargado.'}</Empty>}
      {groups.length > 0 && (
        <div className={`hidden px-5 py-2 text-[13px] text-slate-500 ${COLS}`} aria-hidden="true"><span>Equipo</span><span>AnyDesk</span><span>IP</span><span>Dominio</span><span /></div>
      )}
      {groups.map(({ client, list }) => {
        const shown = !foldable || !collapsed.has(client.id);
        return (
        <div key={client.id}>
          <GroupTitle name={client.company_name} right={`${list.length} ${list.length === 1 ? 'equipo' : 'equipos'}`} open={shown} onToggle={foldable ? () => collapsed.toggle(client.id) : undefined} />
          {shown && <ul className="divide-y divide-slate-100">
            {list.map(e => {
              const open = openId === e.s.id;
              const own = notes.get(e.s.id) ?? [];
              const main = e.ips[0];
              return (
                <li key={e.s.id}>
                  <div className={`relative px-5 py-2.5 hover:bg-slate-50 ${open ? 'bg-slate-50' : ''} ${COLS}`}>
                    {/* El botón cubre toda la fila; AnyDesk, IP y dominio quedan por encima y se usan sin abrirla */}
                    <button type="button" onClick={() => setOpenId(open ? null : e.s.id)} aria-expanded={open} className="block w-full min-w-0 pr-8 text-left after:absolute after:inset-0 lg:pr-0">
                      <span className="block truncate text-sm font-medium text-slate-900">{e.name}{STATUS_ES[e.s.status] && <span className="ml-2 rounded-md bg-slate-100 px-1.5 text-[13px] font-normal text-slate-600">{STATUS_ES[e.s.status]}</span>}</span>
                      <span className="block truncate text-[13px] text-slate-500">{[e.sub || e.provider, own.length ? `${own.length} ${own.length === 1 ? 'nota' : 'notas'}` : ''].filter(Boolean).join(' · ')}</span>
                    </button>
                    <div className={`relative z-10 mt-1.5 lg:mt-0 ${e.anydesk ? '' : 'hidden lg:block'}`}>{e.anydesk ? <AnyDeskButton id={e.anydesk} /> : <span className="text-slate-300">—</span>}</div>
                    <div className={`relative z-10 mt-1 min-w-0 lg:mt-0 ${main ? '' : 'hidden lg:block'}`}>
                      {main ? <><CopyValue value={main.value} /><span className="ml-2 text-[13px] text-slate-500 lg:ml-0 lg:block">{main.label}</span></> : <span className="text-slate-300">—</span>}
                    </div>
                    <div className={`relative z-10 mt-1 min-w-0 lg:mt-0 ${e.domain ? '' : 'hidden lg:block'}`}>
                      {e.domain ? (
                        <a href={/^https?:/.test(e.domain) ? e.domain : `https://${e.domain}`} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1.5 text-[13px] text-cyan-700 hover:underline">
                          <span className="min-w-0 truncate">{e.domain.replace(/^https?:\/\//, '')}</span><ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        </a>
                      ) : <span className="text-slate-300">—</span>}
                    </div>
                    <ChevronDown className={`pointer-events-none absolute right-5 top-3.5 h-4 w-4 text-slate-400 transition-transform lg:static ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </div>
                  {open && (
                    <div className="grid gap-5 border-t border-slate-100 bg-slate-50/60 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                      <dl className="grid content-start gap-3 sm:grid-cols-2">
                        {e.ips.map(i => <Field key={i.label} label={`IP ${i.label}`}><CopyValue value={i.value} /></Field>)}
                        {e.domain && <Field label="Dominio"><CopyValue value={e.domain} /></Field>}
                        {e.provider && <Field label="Proveedor">{e.provider}</Field>}
                        {e.s.name !== e.name && <Field label="En el catálogo">{e.s.name}</Field>}
                      </dl>
                      <NotesBlock serviceId={e.s.id} notes={own} onChanged={onNotesChanged} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>}
        </div>
        );
      })}
    </Panel>
    </div>
  );
}
