import type { AppKind } from './supabase';
import { guessRole, type Container } from './serviceMap';

/** Qué puede correr en un equipo. El emoji se usa también en el portal del cliente y en el mapa. */
export const APP_KINDS: { value: AppKind; label: string; icon: string }[] = [
  { value: 'app',      label: 'App de proveedor',     icon: '🧩' },
  { value: 'printer',  label: 'Impresora compartida', icon: '🖨️' },
  { value: 'share',    label: 'Carpeta compartida',   icon: '📁' },
  { value: 'database', label: 'Base de datos',        icon: '🗄️' },
  { value: 'service',  label: 'Servicio / rol',       icon: '⚙️' },
  { value: 'other',    label: 'Otro',                 icon: '•' },
];

export const appKind = (k?: string | null) => APP_KINDS.find(x => x.value === k) ?? APP_KINDS[0];

/** Lo que el script de salud de Windows detecta solo (payload.server_roles). */
export type DetectedRoles = {
  shares?: { name: string; path?: string; description?: string }[];
  printers?: { name: string; share_name?: string; driver?: string }[];
  services?: { name: string; svc: string; status?: string }[];
};

export type Detected = { kind: AppKind; name: string; notes: string; running: boolean };
export const appKey = (a: { kind?: string | null; name: string }) => `${a.kind ?? 'app'}:${a.name.toLowerCase()}`;

/** Lo que corre en un equipo según su último system-health: roles, impresoras y carpetas de Windows, y contenedores. */
export function detectApps(roles: DetectedRoles | null | undefined, containers: Container[] | null | undefined): Detected[] {
  const all: Detected[] = [
    ...(roles?.services ?? []).map(s => ({
      kind: (/sql|postgres|mysql/i.test(s.svc) ? 'database' : 'service') as AppKind, name: s.name,
      notes: `Servicio ${s.svc}${s.status ? ` (${s.status})` : ''}`, running: !s.status || s.status === 'Running',
    })),
    ...(Array.isArray(containers) ? containers : []).map(c => {
      const role = guessRole(c.name);
      return {
        kind: (role === 'db' ? 'database' : role === 'app' || role === 'testing' ? 'app' : 'service') as AppKind,
        name: c.name, notes: `Contenedor${c.status ? ` · ${c.status}` : ''}`, running: c.state === 'running',
      };
    }),
    ...(roles?.shares ?? []).map(s => ({ kind: 'share' as AppKind, name: s.name, notes: [s.path, s.description].filter(Boolean).join(' — '), running: true })),
    ...(roles?.printers ?? []).map(p => ({ kind: 'printer' as AppKind, name: p.share_name || p.name, notes: p.driver ?? '', running: true })),
  ];
  return [...new Map(all.map(a => [appKey(a), a])).values()];
}
