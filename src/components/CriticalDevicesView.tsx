import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Phone, Wifi, Network, Video, HardDrive, Server, MonitorSmartphone, Globe, Circle, Printer,
  Router as RouterIcon, RefreshCw, Copy, Check, AlertTriangle, Clock, Activity,
  StickyNote, Plus, Pin, Trash2,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { RouterSecurity } from '../lib/routerBaseline';

// Equipos críticos sin agente (telefonía, APs, switches, NVR, NAS…) que el MikroTik
// vigila por netwatch. Pensado para tener a mano ante un incidente: qué está caído,
// desde cuándo, y un bloque de PowerShell listo para pegar que pinguea todo agrupado.

type NetPayload = { identity?: string; board?: string; security?: RouterSecurity };
type Hb = { service_id: string; payload: NetPayload | null; received_at: string };

type DeviceKind = 'tel' | 'ap' | 'sw' | 'nvr' | 'nas' | 'srv' | 'fact' | 'printer' | 'net' | 'otros';

type Device = {
  host: string;
  comment: string;
  kind: DeviceKind;
  status: 'up' | 'down' | 'unknown';
  since?: string;
};

type SiteGroup = {
  serviceId: string;
  siteName: string;   // business_name / name del router
  identity?: string;
  clientName: string;
  at: string;
  devices: Device[];
  down: number;
  /** vigila solo conectividad (gateway/Internet), sin equipos críticos cargados */
  thin: boolean;
};

const KIND_META: Record<DeviceKind, { label: string; icon: typeof Phone; psKey: string; order: number }> = {
  tel:   { label: 'Telefonía',       icon: Phone,             psKey: 'Telefonia',  order: 0 },
  ap:    { label: 'APs / WiFi',      icon: Wifi,              psKey: 'AP-WiFi',    order: 1 },
  sw:    { label: 'Switches',        icon: Network,           psKey: 'Switch',     order: 2 },
  nvr:   { label: 'NVR / Cámaras',   icon: Video,             psKey: 'NVR-Camaras', order: 3 },
  nas:   { label: 'NAS / Respaldo',  icon: HardDrive,         psKey: 'NAS-Respaldo', order: 4 },
  srv:   { label: 'Servidores',      icon: Server,            psKey: 'Servidor',   order: 5 },
  fact:  { label: 'Facturación / POS', icon: MonitorSmartphone, psKey: 'Facturacion', order: 6 },
  printer: { label: 'Impresoras',    icon: Printer,           psKey: 'Impresora',  order: 6.5 },
  net:   { label: 'Conectividad',    icon: Globe,             psKey: 'Conectividad', order: 7 },
  otros: { label: 'Otros',           icon: Circle,            psKey: 'Otros',      order: 8 },
};

const KIND_ORDER = (Object.keys(KIND_META) as DeviceKind[]).sort((a, b) => KIND_META[a].order - KIND_META[b].order);

/**
 * Clasifica un equipo de netwatch por tipo. Prioriza una etiqueta explícita en el
 * comentario — [tel] [ap] [sw] [nvr] [nas] [srv] [fact] [net] — y si no hay, deduce
 * por palabras clave. Estandarizar esos prefijos en los comentarios del netwatch hace
 * que este panel sea exacto; sin prefijo, el matcheo por palabra alcanza para la mayoría.
 */
function classify(comment: string, host: string): DeviceKind {
  const c = (comment || '').toLowerCase();
  const tag = c.match(/[[(](tel|ap|sw|switch|nvr|cctv|nas|srv|server|fact|pos|printer|print|net|gw)[\])]/);
  if (tag) {
    const t = tag[1];
    if (t === 'switch') return 'sw';
    if (t === 'cctv') return 'nvr';
    if (t === 'server') return 'srv';
    if (t === 'pos') return 'fact';
    if (t === 'print') return 'printer';
    if (t === 'gw') return 'net';
    return t as DeviceKind;
  }
  // Conectividad: sondas de salida a Internet / gateway
  if (host === '8.8.8.8' || host === '1.1.1.1' || host === '8.8.4.4' ||
      /gateway|internet|\bwan\b|salida|uplink|antel|fibra/.test(c)) return 'net';
  if (/tel|voip|sip|nec|c200|central|fanvil|grandstream|yealink|cisco\s*spa|ata|phone/.test(c)) return 'tel';
  if (/\bap\b|unifi|wi-?fi|access\s*point|deco|omada|ubiquiti|aruba/.test(c)) return 'ap';
  if (/switch|\bsw-?\d|bdcom|\bl2\b|poe/.test(c)) return 'sw';
  if (/nvr|cctv|c[aá]mara|hikvision|dahua|\bdvr\b/.test(c)) return 'nvr';
  if (/nas|respaldo|backup|\bomv\b|synology|qnap|truenas/.test(c)) return 'nas';
  if (/srv|server|servidor|\bhost\b|lenovo|superserver|\bvm\b|hyper-?v|proxmox/.test(c)) return 'srv';
  if (/factura|\bpos\b|caja|punto\s*de\s*venta/.test(c)) return 'fact';
  if (/impresora|printer|laserjet|officejet|deskjet|ecotank|epson|brother|kyocera|ricoh|lexmark|\bmfp\b|t[oó]ner/.test(c)) return 'printer';
  return 'otros';
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('es-UY', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const ago = (iso: string) => {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  return h < 1 ? 'hace minutos' : h < 48 ? `hace ${Math.round(h)} h` : `hace ${Math.round(h / 24)} días`;
};

/** Genera un bloque de PowerShell que pinguea los equipos del sitio, agrupados por tipo. */
function powershellFor(site: SiteGroup): string {
  const groups = new Map<string, string[]>();
  for (const k of KIND_ORDER) {
    if (k === 'net') continue; // la conectividad se ve igual; el foco son los equipos
    const ips = site.devices.filter(d => d.kind === k).map(d => d.host);
    if (ips.length) groups.set(KIND_META[k].psKey, ips);
  }
  if (groups.size === 0) return '';
  const lines: string[] = [];
  lines.push(`# Ping agrupado - ${site.identity || site.siteName} (${new Date().toLocaleDateString('es-UY')})`);
  lines.push('# Correlo en una PC de la red interna del sitio.');
  lines.push('$grupos = [ordered]@{');
  for (const [key, ips] of groups) {
    const arr = ips.map(ip => `'${ip}'`).join(',');
    lines.push(`  '${key}' = @(${arr})`);
  }
  lines.push('}');
  lines.push('foreach ($g in $grupos.Keys) {');
  lines.push('  Write-Host "`n== $g ==" -ForegroundColor Cyan');
  lines.push('  foreach ($ip in $grupos[$g]) {');
  lines.push('    $ok = Test-Connection -ComputerName $ip -Count 1 -Quiet -ErrorAction SilentlyContinue');
  lines.push('    if ($ok) { Write-Host ("  [ OK ]  {0}" -f $ip) -ForegroundColor Green }');
  lines.push('    else     { Write-Host ("  [CAIDO] {0}" -f $ip) -ForegroundColor Red }');
  lines.push('  }');
  lines.push('}');
  lines.push('# Para monitoreo continuo, envolvelo: while ($true) { <lo de arriba>; Start-Sleep 5; Clear-Host }');
  return lines.join('\n');
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* noop */ }
      document.body.removeChild(ta);
    }
    setDone(true);
    setTimeout(() => setDone(false), 1800);
  };
  return (
    <button onClick={copy}
      className="inline-flex items-center gap-1.5 border border-gray-200 hover:border-gray-300 bg-white rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-700">
      {done ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
      {done ? 'Copiado' : label}
    </button>
  );
}

// Monitores de Uptime Kuma (puertos NAT / servicios publicados) que sync-kuma refresca cada 5 min.
type KumaRow = { id: number; name: string; type: string; status: number; since?: string; uptime24: number | null; site: string };
// Orden: caído (0) → pendiente (2) → mantenimiento (3) → arriba (1)
const kumaRank = (m: KumaRow) => (m.status === 0 ? 0 : m.status === 2 ? 1 : m.status === 3 ? 2 : 3);
function kumaStatus(s: number) {
  if (s === 0) return { glyph: '▼', cls: 'text-red-600' };
  if (s === 2) return { glyph: '◴', cls: 'text-amber-500' };
  if (s === 3) return { glyph: '◆', cls: 'text-gray-400' };
  return { glyph: '▲', cls: 'text-emerald-600' };
}

// Notas operativas / de incidente, atadas a un sitio (servicio del router). ABM simple desde el panel.
type Note = { id: string; site_service_id: string | null; label: string | null; body: string; kind: string; pinned: boolean; created_at: string };

function NotesBlock({ serviceId, notes, onChanged }: { serviceId: string; notes: Note[]; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!body.trim()) return;
    setBusy(true);
    await supabase.from('critical_notes').insert({ site_service_id: serviceId, label: label.trim() || null, body: body.trim(), kind: 'note' });
    setBusy(false); setLabel(''); setBody(''); setAdding(false); onChanged();
  };
  const del = async (id: string) => { await supabase.from('critical_notes').delete().eq('id', id); onChanged(); };
  const togglePin = async (n: Note) => { await supabase.from('critical_notes').update({ pinned: !n.pinned }).eq('id', n.id); onChanged(); };

  return (
    <div className="border-t border-gray-100 pt-2.5 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-gray-600 inline-flex items-center gap-1">
          <StickyNote className="w-3.5 h-3.5 text-gray-400" /> Notas{notes.length > 0 && <span className="font-normal text-gray-400">{notes.length}</span>}
        </span>
        <button onClick={() => setAdding(a => !a)} className="text-xs text-sky-600 hover:text-sky-700 font-medium inline-flex items-center gap-0.5">
          <Plus className="w-3 h-3" /> Nota
        </button>
      </div>
      {adding && (
        <div className="space-y-1.5 bg-slate-50 border border-slate-200 rounded-lg p-2">
          <input value={label} onChange={e => setLabel(e.target.value)} placeholder="Título (opcional)"
            className="w-full text-xs border border-gray-200 rounded px-2 py-1 bg-white" />
          <textarea value={body} onChange={e => setBody(e.target.value)} placeholder="Qué pasó / cómo se resolvió / config…" rows={3}
            className="w-full text-xs border border-gray-200 rounded px-2 py-1 bg-white resize-y" />
          <div className="flex gap-1.5 justify-end">
            <button onClick={() => { setAdding(false); setLabel(''); setBody(''); }} className="text-xs px-2 py-1 text-gray-500">Cancelar</button>
            <button onClick={add} disabled={busy || !body.trim()} className="text-xs px-2.5 py-1 rounded bg-sky-600 text-white disabled:opacity-40">Guardar</button>
          </div>
        </div>
      )}
      {notes.map(n => (
        <div key={n.id} className={`rounded-lg border px-2.5 py-2 text-xs ${n.kind === 'incident' ? 'bg-amber-50 border-amber-200' : 'bg-white border-gray-200'}`}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              {n.label && (
                <div className="font-semibold text-gray-800 flex items-center gap-1">
                  {n.pinned && <Pin className="w-3 h-3 text-amber-500 shrink-0" />}{n.label}
                </div>
              )}
              <div className="text-gray-600 whitespace-pre-wrap break-words mt-0.5">{n.body}</div>
              <div className="text-[10px] text-gray-400 mt-1">{new Date(n.created_at).toLocaleDateString('es-UY', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
            </div>
            <div className="flex flex-col items-center gap-1.5 shrink-0">
              <button onClick={() => togglePin(n)} title={n.pinned ? 'Dejar de fijar' : 'Fijar'} className={n.pinned ? 'text-amber-500' : 'text-gray-300 hover:text-gray-500'}>
                <Pin className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => del(n.id)} title="Borrar" className="text-gray-300 hover:text-red-500">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function CriticalDevicesView() {
  const [sites, setSites] = useState<SiteGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [openPs, setOpenPs] = useState<string | null>(null);
  const [kuma, setKuma] = useState<KumaRow[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);

  const loadNotes = useCallback(async () => {
    const { data } = await supabase.from('critical_notes')
      .select('id, site_service_id, label, body, kind, pinned, created_at')
      .order('created_at', { ascending: false });
    setNotes((data ?? []) as Note[]);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const [{ data: svcData }, { data: cliData }, { data: kumaData }, { data: notesData }] = await Promise.all([
      supabase.from('services').select('id, name, business_name, client_id, status'),
      supabase.from('clients').select('id, company_name'),
      supabase.from('kuma_monitors').select('monitor_id, name, type, status, status_since, uptime_24, service_id').neq('type', 'group'),
      supabase.from('critical_notes').select('id, site_service_id, label, body, kind, pinned, created_at').order('created_at', { ascending: false }),
    ]);
    setNotes((notesData ?? []) as Note[]);
    const services = (svcData ?? []) as { id: string; name: string; business_name?: string; client_id: string; status: string }[];
    const clientName = new Map((cliData ?? []).map((c: { id: string; company_name: string }) => [c.id, c.company_name]));
    const ids = services.map(s => s.id);

    // Monitores de Kuma (ya los refresca sync-kuma): puertos NAT / servicios publicados.
    const svcById = new Map(services.map(s => [s.id, s]));
    const kumaRows: KumaRow[] = ((kumaData ?? []) as { monitor_id: number; name: string | null; type: string; status: number; status_since: string | null; uptime_24: number | string | null; service_id: string | null }[])
      .map(m => {
        const svc = m.service_id ? svcById.get(m.service_id) : undefined;
        return {
          id: m.monitor_id,
          name: (m.name ?? '').trim() || `Monitor ${m.monitor_id}`,
          type: m.type,
          status: m.status,
          since: m.status_since ?? undefined,
          uptime24: m.uptime_24 == null ? null : Number(m.uptime_24),
          site: svc ? (clientName.get(svc.client_id) ?? '') : '',
        };
      })
      .sort((a, b) => kumaRank(a) - kumaRank(b) || (a.uptime24 ?? 1) - (b.uptime24 ?? 1) || a.name.localeCompare(b.name));
    setKuma(kumaRows);

    const { data } = ids.length
      ? await supabase.from('service_heartbeats').select('service_id, payload, received_at')
          .in('service_id', ids).eq('source', 'mk-network')
          .gte('received_at', new Date(Date.now() - 14 * 86_400_000).toISOString())
          .order('received_at', { ascending: false }).limit(1000)
      : { data: [] };

    const seen = new Set<string>();
    const result: SiteGroup[] = [];
    for (const h of (data ?? []) as Hb[]) {
      if (seen.has(h.service_id)) continue;
      seen.add(h.service_id);
      const svc = services.find(s => s.id === h.service_id);
      if (!svc) continue;
      const nw = (h.payload?.security?.netwatch ?? []).filter(n => !n.disabled);
      if (nw.length === 0) continue;
      const devices: Device[] = nw.map(n => ({
        host: n.host,
        comment: n.comment || n.host,
        kind: classify(n.comment || '', n.host),
        status: n.status === 'down' ? 'down' : n.status === 'up' ? 'up' : 'unknown',
        since: n.since,
      }));
      const vip = devices.filter(d => d.kind !== 'net');
      result.push({
        serviceId: svc.id,
        siteName: svc.business_name || svc.name,
        identity: h.payload?.identity,
        clientName: clientName.get(svc.client_id) ?? '',
        at: h.received_at,
        devices,
        down: devices.filter(d => d.status === 'down').length,
        thin: vip.length === 0,
      });
    }
    // Primero los sitios con algo caído, luego por nombre
    result.sort((a, b) => (b.down > 0 ? 1 : 0) - (a.down > 0 ? 1 : 0) || a.siteName.localeCompare(b.siteName));
    setSites(result);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const totalDown = useMemo(() => sites.reduce((n, s) => n + s.down, 0), [sites]);
  const kumaDown = useMemo(() => kuma.filter(m => m.status === 0).length, [kuma]);
  const notesBySite = useMemo(() => {
    const m = new Map<string, Note[]>();
    for (const n of notes) {
      if (!n.site_service_id) continue;
      const arr = m.get(n.site_service_id) ?? [];
      arr.push(n); m.set(n.site_service_id, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at.localeCompare(a.created_at));
    return m;
  }, [notes]);

  if (loading) return <div className="text-center py-12 text-gray-400 text-sm">Cargando equipos críticos…</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-gray-600 max-w-3xl">
          Equipos críticos sin agente (telefonía, APs, switches, NVR, NAS) que cada MikroTik vigila por{' '}
          <span className="font-mono">netwatch</span>. Para tener a mano ante un incidente: qué está caído y desde cuándo.
          Cada sitio trae un bloque de <span className="font-semibold">PowerShell</span> listo para pegar que pinguea todo agrupado.
          {' '}Etiquetá el comentario del netwatch con <span className="font-mono">[tel] [ap] [sw] [nvr] [nas] [srv] [fact]</span> para que el tipo sea exacto.
        </p>
        <button onClick={load} className="inline-flex items-center gap-1.5 border border-gray-200 hover:border-gray-300 bg-white rounded-lg px-2.5 py-1.5 text-xs text-gray-700">
          <RefreshCw className="w-3.5 h-3.5" /> Actualizar
        </button>
      </div>

      {totalDown > 0 ? (
        <div className="flex items-center gap-2 px-4 py-2.5 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800">
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          <span className="font-semibold">{totalDown} equipo{totalDown === 1 ? '' : 's'} sin respuesta ahora</span>
          <span className="text-red-600">· en {sites.filter(s => s.down > 0).length} sitio{sites.filter(s => s.down > 0).length === 1 ? '' : 's'}</span>
        </div>
      ) : sites.length > 0 ? (
        <div className="flex items-center gap-2 px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-800">
          <Check className="w-4 h-4 text-emerald-600 shrink-0" />
          <span className="font-medium">Todos los equipos vigilados responden</span>
        </div>
      ) : null}

      {sites.length === 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-8 text-center text-sm text-gray-400">
          Ningún router reportó netwatch en las últimas dos semanas. Cargá los equipos críticos en{' '}
          <span className="font-mono">/tool netwatch</span> de cada MikroTik.
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {sites.map(site => {
          const ps = powershellFor(site);
          const byKind = KIND_ORDER
            .map(k => ({ k, list: site.devices.filter(d => d.kind === k) }))
            .filter(g => g.list.length > 0);
          return (
            <div key={site.serviceId} className={`bg-white rounded-xl border p-4 space-y-3 min-w-0 ${site.down > 0 ? 'border-red-300' : 'border-gray-200'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium text-gray-900">
                    <RouterIcon className="w-4 h-4 text-gray-400 shrink-0" />
                    <span className="truncate">{site.siteName}</span>
                  </div>
                  <div className="text-xs text-gray-500 truncate">{site.clientName}{site.identity ? ` · ${site.identity}` : ''}</div>
                  <div className="text-xs text-gray-400">Reporte {fmtDate(site.at)} ({ago(site.at)})</div>
                </div>
                {site.down > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 whitespace-nowrap">
                    {site.down} caído{site.down === 1 ? '' : 's'}
                  </span>
                )}
              </div>

              {site.thin && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Solo vigila la conectividad a Internet. Agregá los equipos críticos (telefonía, AP, switch, NVR) al netwatch para verlos acá.
                </p>
              )}

              <div className="space-y-2.5">
                {byKind.map(({ k, list }) => {
                  const Icon = KIND_META[k].icon;
                  const sorted = [...list].sort((a, b) => (b.status === 'down' ? 1 : 0) - (a.status === 'down' ? 1 : 0));
                  return (
                    <div key={k} className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700 mb-1">
                        <Icon className="w-3.5 h-3.5 text-gray-400" /> {KIND_META[k].label}
                        <span className="font-normal text-gray-400">{list.length}</span>
                      </div>
                      <div className="space-y-1">
                        {sorted.map(d => (
                          <div key={d.host} className={`flex items-center gap-2 rounded-md border px-2 py-1 text-xs min-w-0 ${
                            d.status === 'down' ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-100'}`}>
                            <span className={`shrink-0 ${d.status === 'down' ? 'text-red-600' : d.status === 'up' ? 'text-emerald-600' : 'text-gray-400'}`}>
                              {d.status === 'down' ? '▼' : d.status === 'up' ? '▲' : '○'}
                            </span>
                            <span className="truncate text-gray-800">{d.comment}</span>
                            <code className="ml-auto shrink-0 font-mono text-[11px] text-gray-500 tabular-nums">{d.host}</code>
                            {d.status === 'down' && d.since && (
                              <span className="shrink-0 inline-flex items-center gap-0.5 text-[11px] text-red-600" title={`caído desde ${d.since}`}>
                                <Clock className="w-3 h-3" />{d.since}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {ps && (
                <div className="border-t border-gray-100 pt-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-gray-500">PowerShell · ping agrupado (telefonía · AP · switch)</span>
                    <div className="flex items-center gap-1.5">
                      <CopyButton text={ps} label="Copiar ping" />
                      <button onClick={() => setOpenPs(openPs === site.serviceId ? null : site.serviceId)}
                        className="text-xs text-sky-600 hover:text-sky-700 font-medium">
                        {openPs === site.serviceId ? 'Ocultar' : 'Ver'}
                      </button>
                    </div>
                  </div>
                  {openPs === site.serviceId && (
                    <pre className="text-[11px] bg-slate-900 text-slate-100 rounded-lg p-3 overflow-x-auto font-mono leading-relaxed">{ps}</pre>
                  )}
                </div>
              )}

              <NotesBlock serviceId={site.serviceId} notes={notesBySite.get(site.serviceId) ?? []} onChanged={loadNotes} />
            </div>
          );
        })}
      </div>

      {kuma.length > 0 && (
        <div className="space-y-2 pt-1">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-gray-800">
            <Activity className="w-4 h-4 text-gray-400" /> Servicios publicados · Kuma
            <span className="font-normal text-gray-400">{kuma.length}</span>
            {kumaDown > 0 && <span className="text-red-600 font-medium">· {kumaDown} caído{kumaDown === 1 ? '' : 's'}</span>}
          </div>
          <p className="text-xs text-gray-400">Puertos NAT y servicios que Uptime Kuma chequea desde afuera. Se refresca solo cada 5 min.</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {kuma.map(m => {
              const st = kumaStatus(m.status);
              const deg = m.status === 1 && m.uptime24 != null && m.uptime24 < 0.98;
              return (
                <div key={m.id} className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs min-w-0 ${
                  m.status === 0 ? 'bg-red-50 border-red-200' : deg ? 'bg-amber-50 border-amber-100' : 'bg-gray-50 border-gray-100'}`}>
                  <span className={`shrink-0 ${st.cls}`}>{st.glyph}</span>
                  <span className="truncate text-gray-800">{m.name}</span>
                  {m.site && <span className="shrink-0 text-gray-400 truncate">· {m.site}</span>}
                  {m.status === 0 && m.since && (
                    <span className="shrink-0 inline-flex items-center gap-0.5 text-[11px] text-red-600" title={`caído desde ${m.since}`}>
                      <Clock className="w-3 h-3" />{ago(m.since)}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 inline-flex items-center gap-1.5">
                    {m.uptime24 != null && (
                      <span className={`tabular-nums ${deg ? 'text-amber-700 font-medium' : 'text-gray-400'}`}>
                        {(m.uptime24 * 100).toFixed(m.uptime24 < 0.9995 ? 1 : 0)}% 24h
                      </span>
                    )}
                    <span className="rounded border border-gray-200 px-1 text-[10px] text-gray-500 uppercase">{m.type}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
