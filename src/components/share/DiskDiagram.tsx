import { marketSize } from '../../lib/hardwareAlerts';

// Dibujo de los discos de un servidor para el portal del cliente: un disco por tarjeta y, si hay
// espejo, si los datos están protegidos. El cliente no necesita saber qué es un RAID: ve dos discos
// y entiende cuándo falta o falla uno. Sale del último reporte de system-health (disk_smart,
// disk_raid, disk_events).

type Smart = { dev?: string; model?: string; serial?: string; capacity?: string; type?: string; status?: string; temp_c?: number | null; uncorrectable_errors?: number };
type Raid = { name?: string; status?: string; health?: string; resiliency?: string };
type DiskEvent = { severity?: string; serial?: string | null; count?: number };
type State = 'ok' | 'warning' | 'error' | 'missing';

type Tile = { key: string; label: string; sub: string; state: State; note: string };

const clean = (s: unknown) => String(s ?? '').replace(/^ATA\s+/i, '').trim();

function tilesFrom(payload: Record<string, unknown>) {
  const smart = (Array.isArray(payload.disk_smart) ? payload.disk_smart : []) as Smart[];
  const raid = (Array.isArray(payload.disk_raid) ? payload.disk_raid : []) as Raid[];
  const events = (Array.isArray(payload.disk_events) ? payload.disk_events : []) as DiskEvent[];
  const badSerials = new Set(events.filter(e => e.severity === 'error' && e.serial).map(e => clean(e.serial)));

  let diskNo = 0;   // numeración solo de los discos sueltos (la controladora no cuenta)
  const tiles: Tile[] = [...smart]
    .sort((a, b) => String(a.dev ?? '').localeCompare(String(b.dev ?? ''), undefined, { numeric: true }))
    .map((d, i) => {
      // Una controladora RAID se presenta como un solo disco grande que agrupa varios físicos
      const controller = /raid|perc|megaraid/i.test(String(d.model ?? '')) || d.type === 'Unspecified';
      const failing = d.status === 'error' || badSerials.has(clean(d.serial)) || (d.uncorrectable_errors ?? 0) > 0;
      const state: State = failing ? 'error' : d.status === 'warning' ? 'warning' : 'ok';
      const size = marketSize(d.capacity);
      return {
        key: `d-${d.serial || d.dev || i}`,
        label: controller ? 'Grupo de discos (controladora)' : `Disco ${++diskNo}`,
        sub: controller ? [size, 'varios discos físicos'].filter(Boolean).join(' · ') : [clean(d.model), size].filter(Boolean).join(' · '),
        state,
        note: state === 'error' ? 'Está fallando' : state === 'warning' ? 'Con advertencias' : `Sano${d.temp_c ? ` · ${d.temp_c} °C` : ''}`,
      };
    });

  // Espejos: protegido, verificándose tras un reinicio o sin copia (le falta un disco)
  const mirrors = raid.map(r => {
    const verifying = r.status === 'warning';
    const broken = r.status === 'error';
    return {
      key: `r-${clean(r.name)}`,
      name: clean(r.name).replace(/\s*\(espejo de Windows\)/i, '') || 'Espejo',
      kind: r.resiliency === 'Parity' ? 'Paridad' : 'Espejo',
      state: (broken ? 'error' : verifying ? 'warning' : 'ok') as State,
      label: broken ? 'Sin copia' : verifying ? 'Verificándose' : 'Protegido',
    };
  });
  // Un espejo roto sin ningún disco marcado como fallando: el que falta ya no aparece en la lista
  if (mirrors.some(m => m.state === 'error') && !tiles.some(t => t.state === 'error')) {
    tiles.push({ key: 'missing', label: 'Disco que falta', sub: 'del espejo', state: 'missing', note: 'No se ve' });
  }
  return { tiles, mirrors };
}

/** El dibujo tiene algo que mostrar (discos o espejos informados) */
export function hasDiskData(payload: Record<string, unknown> | null | undefined) {
  const p = payload ?? {};
  return (Array.isArray(p.disk_smart) && p.disk_smart.length > 0) || (Array.isArray(p.disk_raid) && p.disk_raid.length > 0);
}


const TONE: Record<State, { box: string; icon: string; text: string }> = {
  ok:      { box: 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/30 dark:bg-emerald-500/10', icon: 'text-emerald-600 dark:text-emerald-400', text: 'text-emerald-700 dark:text-emerald-300' },
  warning: { box: 'border-amber-200 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-500/10',         icon: 'text-amber-600 dark:text-amber-400',     text: 'text-amber-700 dark:text-amber-300' },
  error:   { box: 'border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10',                     icon: 'text-red-600 dark:text-red-400',         text: 'text-red-700 dark:text-red-300' },
  missing: { box: 'border-2 border-dashed border-red-400 bg-red-50 dark:border-red-500/60 dark:bg-red-500/10', icon: 'text-red-500 dark:text-red-400',     text: 'text-red-700 dark:text-red-300' },
};

function DiskIcon({ state, size = 40 }: { state: State; size?: number }) {
  const h = Math.round(size * 1.26);
  if (state === 'missing') {
    return (
      <svg width={size} height={h} viewBox="0 0 46 58" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className={TONE.missing.icon}>
        <rect x="2" y="2" width="42" height="54" rx="5" strokeDasharray="4 4" />
        <path d="M13 17 L33 41 M33 17 L13 41" />
      </svg>
    );
  }
  return (
    <svg width={size} height={h} viewBox="0 0 46 58" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className={TONE[state].icon}>
      <rect x="2" y="2" width="42" height="54" rx="5" />
      <circle cx="23" cy="24" r="13" />
      <circle cx="23" cy="24" r="3" />
      <path d="M36 46 L27 29" />
      {state === 'error' && <path d="M23 43 L23 48 M23 51 L23 51.5" />}
    </svg>
  );
}

/** Frase de cierre según el peor estado, sin términos técnicos */
function summary(tiles: Tile[], mirrors: { state: State }[]) {
  const mirrorBroken = mirrors.some(m => m.state === 'error');
  const failing = tiles.some(t => t.state === 'error');
  if (mirrorBroken) return { state: 'error' as State, text: 'Los datos siguen disponibles, pero sin copia: si falla el disco que queda, se pierden.' };
  if (failing) return { state: 'error' as State, text: 'Un disco está fallando. Conviene cambiarlo antes de que deje de funcionar.' };
  if (mirrors.some(m => m.state === 'warning')) return { state: 'warning' as State, text: 'El espejo se está verificando después de un reinicio. Se normaliza solo.' };
  if (mirrors.length) return { state: 'ok' as State, text: 'Los datos están guardados en dos discos a la vez: si uno falla, el otro sigue funcionando.' };
  return { state: 'ok' as State, text: 'Los discos funcionan con normalidad.' };
}

export function DiskDiagram({ payload, compact = false }: { payload: Record<string, unknown>; compact?: boolean }) {
  const { tiles, mirrors } = tilesFrom(payload);
  if (!tiles.length && !mirrors.length) return null;
  const s = summary(tiles, mirrors);

  if (compact) {
    return (
      <div className="flex items-center gap-3">
        <div className="flex gap-1.5 shrink-0" role="img" aria-label={tiles.map(t => `${t.label}: ${t.note}`).join(', ')}>
          {tiles.map(t => <DiskIcon key={t.key} state={t.state} size={26} />)}
        </div>
        <p className={`text-sm ${TONE[s.state].text}`}>{s.text}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Discos</p>
        {mirrors.map(m => (
          <span key={m.key} className={`text-[11px] font-semibold rounded-full px-2 py-0.5 border ${TONE[m.state].box} ${TONE[m.state].text}`}>
            {m.kind} {m.name} · {m.label}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {tiles.map(t => (
          <div key={t.key} className={`flex items-center gap-3 rounded-lg border p-3 ${TONE[t.state].box}`}>
            <DiskIcon state={t.state} />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-gray-900 dark:text-white">{t.label}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 truncate" title={t.sub}>{t.sub}</p>
              <p className={`text-xs font-semibold ${TONE[t.state].text}`}>{t.note}</p>
            </div>
          </div>
        ))}
      </div>
      <p className={`text-sm ${TONE[s.state].text}`}>{s.text}</p>
    </div>
  );
}
