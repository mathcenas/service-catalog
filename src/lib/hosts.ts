// Varios servicios del catálogo pueden informar el mismo equipo (un VPS y sus apps): se juntan por cliente e IP,
// a nombre del que es servidor.
export type HostSvc = { id: string; client_id: string; service_types: { name: string } | null };
const isServer = (s: HostSvc) => /vps|server|servidor/i.test(s.service_types?.name ?? '');

export function groupByHost<S extends HostSvc, R>(rows: { svc: S; publicIp?: string | null; localIp?: string | null; report: R }[]): { svc: S; ids: string[]; report: R }[] {
  const byHost = new Map<string, { svc: S; ids: string[]; report: R }>();
  for (const { svc, publicIp, localIp, report } of rows) {
    const key = publicIp || localIp ? `${svc.client_id}|${publicIp ?? ''}|${localIp ?? ''}` : svc.id;
    const prev = byHost.get(key);
    if (!prev) { byHost.set(key, { svc, ids: [svc.id], report }); continue; }
    prev.ids.push(svc.id);
    if (!isServer(prev.svc) && isServer(svc)) prev.svc = svc;
  }
  return [...byHost.values()];
}
