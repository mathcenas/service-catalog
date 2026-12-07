import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Página /filtros/<token> ("Tus equipos"): los equipos del cliente con su Office/licencia, y qué apps se le
// bloquean a cada equipo y cuáles usa, de los últimos 8 días. Se llega también desde el portal compartido.
// Sin sesión (verify_jwt desactivado): el token es la llave.
//   - mk-apps (scripts/mikrotik/mk-apps-report.rsc, cada 5 min): por app, los minutos con actividad.
//     Se devuelve ya sumado por día (intentos = minutos distintos con intentos; uso = minutos con uso).
//   - pc-apps (device-report.ps1 -Apps, cada 10 min desde cada PC): apps de trabajo abiertas, misma forma.
//   - mk-network (blocks): las reglas de bloqueo activas, para nombrar lo bloqueado si todavía no hay mk-apps.
// No devuelve nada más del router (ni equipos de la red, ni túneles, ni seguridad).

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, authorization",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const TZ = "America/Montevideo";
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const hhmmOf = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

type AppAgg = { app: string; minutes: Map<string, Set<string>>; last: string | null };

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!/^[a-z0-9-]{12,64}$/i.test(token)) return json({ error: "Enlace inválido" }, 400);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: tk } = await supabase.from("browsing_report_tokens")
    .select("client_id, label, revoked, hidden_devices, clients(company_name)").eq("token", token).maybeSingle();
  if (!tk || tk.revoked) return json({ error: "Enlace inválido" }, 404);
  const client = (tk as any).clients?.company_name ?? null;
  // Equipos ocultos para esta página (servidores, pruebas): por nombre o IP, sin importar mayúsculas
  const hidden = new Set(((tk as any).hidden_devices ?? []).map((x: string) => String(x).trim().toUpperCase()));
  const isHidden = (...names: unknown[]) => names.some(n => n && hidden.has(String(n).trim().toUpperCase()));

  // Link al portal del cliente (el compartido, completo y vigente), para "ver tu infraestructura actual"
  const { data: shares } = await supabase.from("client_share_tokens")
    .select("token, service_ids, expires_at").eq("client_id", tk.client_id).order("created_at", { ascending: false });
  const share = (shares ?? []).find((t: any) => (!t.expires_at || new Date(t.expires_at) > new Date()) && !(t.service_ids?.length))
    ?? (shares ?? []).find((t: any) => !t.expires_at || new Date(t.expires_at) > new Date());
  const share_path = share ? `/share/${share.token}` : null;

  const { data: services } = await supabase.from("services").select("id").eq("client_id", tk.client_id);
  const ids = (services ?? []).map((s: { id: string }) => s.id);
  const since = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const days = Array.from({ length: 7 }, (_, i) => dayOf(new Date(Date.now() - (6 - i) * 86_400_000).toISOString()));
  const today = days[6];
  if (!ids.length) return json({ client, label: tk.label, share_path, days, devices: [], beats: [], equipos: [], licencias: [] });

  // Reportes de apps: router hasta 288 por día, cada PC hasta 144; se leen por páginas (la API corta en 1000 filas)
  const appRows: any[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase.from("service_heartbeats")
      .select("received_at, p:payload")
      .in("service_id", ids).in("source", ["mk-apps", "pc-apps"]).gte("received_at", since)
      .order("received_at", { ascending: true }).range(from, from + 999);
    if (error) return json({ error: "No se pudo leer el reporte" }, 500);
    appRows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }

  // equipo → { bloqueadas, permitidas } → app → día → minutos distintos
  const devs = new Map<string, { device: string; name: string; ips: Set<string>; blocked: Map<string, AppAgg>; allowed: Map<string, AppAgg>; lastReport: string }>();
  const add = (m: Map<string, AppAgg>, app: string, day: string, mins: string[], at: string) => {
    const a = m.get(app) ?? { app, minutes: new Map(), last: null };
    const set = a.minutes.get(day) ?? new Set<string>();
    for (const x of mins) set.add(x);
    a.minutes.set(day, set);
    const lastMin = mins.length ? [...mins].sort().at(-1)! : hhmmOf(at);
    const stamp = `${day} ${lastMin}`;
    if (!a.last || stamp > a.last) a.last = stamp;
    m.set(app, a);
  };
  for (const r of appRows) {
    // 1.4.0+: varios equipos por reporte (payload.devices); antes, un equipo en el propio payload
    const list = Array.isArray(r.p?.devices) ? r.p.devices : [r.p ?? {}];
    const day = dayOf(r.received_at);
    for (const p of list) {
      const dev = String(p?.device ?? "");
      if (!dev || isHidden(dev, p?.device_name)) continue;
      // Un equipo por nombre: la misma PC con varias IP (Wi-Fi y cable) se muestra una sola vez
      const key = String(p.device_name || dev).trim().toLowerCase();
      const d = devs.get(key) ?? { device: dev, name: String(p.device_name ?? ""), ips: new Set<string>(), blocked: new Map(), allowed: new Map(), lastReport: r.received_at };
      d.lastReport = r.received_at;
      d.ips.add(dev);
      if (p.device_name) d.name = String(p.device_name);
      for (const b of Array.isArray(p.blocked) ? p.blocked : []) if (b?.app) add(d.blocked, String(b.app), day, (b.minutes ?? []).map(String), r.received_at);
      for (const b of Array.isArray(p.allowed) ? p.allowed : []) if (b?.app) add(d.allowed, String(b.app), day, (b.minutes ?? []).map(String), r.received_at);
      devs.set(key, d);
    }
  }
  const summarize = (m: Map<string, AppAgg>) => [...m.values()].map(a => {
    const per = days.map(day => ({ day, n: a.minutes.get(day)?.size ?? 0 }));
    const todayMins = [...(a.minutes.get(today) ?? [])].sort();
    return { app: a.app, today: todayMins.length, week: per.reduce((n, x) => n + x.n, 0), last: a.last, days: per,
      first_today: todayMins[0] ?? null, last_today: todayMins.at(-1) ?? null, active_days: per.filter(x => x.n > 0).length };
  }).filter(a => a.week > 0).sort((x, y) => y.week - x.week);

  // Reglas de bloqueo activas (mk-network): para nombrar lo bloqueado aunque todavía no haya datos de apps
  const { data: net } = await supabase.from("service_heartbeats")
    .select("service_id, received_at, blocks:payload->blocks")
    .in("service_id", ids).eq("source", "mk-network").gte("received_at", since)
    .not("payload->blocks", "is", null)
    .order("received_at", { ascending: false }).limit(1);
  const pick = (b: Record<string, unknown>) => ({
    comment: b.comment, src: b.src, src_list: b.src_list, src_mac: b.src_mac, device_name: b.device_name,
    dst_list: b.dst_list, tls_host: b.tls_host, packets: b.packets, disabled: b.disabled,
  });
  const beats = (net ?? []).filter((r: any) => Array.isArray(r.blocks)).map((r: any) => ({
    service_id: r.service_id, received_at: r.received_at, payload: { blocks: r.blocks.map(pick) },
  }));

  // Equipos del cliente: reporte del agente (device_reports) y, para los que no reportan, el último CSV de
  // ManageEngine importado en el inventario. Solo nombre, usuario de Windows, Office/licencia y última vez visto.
  const { data: dr } = await supabase.from("device_reports")
    .select("hostname, ip, local_user, m365_user, office, office_license, has_copilot, reported_at, hardware")
    .eq("client_id", tk.client_id).order("hostname");
  const { data: me } = await supabase.from("inventory_imports")
    .select("data").eq("client_id", tk.client_id).eq("type", "managengine").order("imported_at", { ascending: false }).limit(1);
  const pcs = new Map<string, Record<string, unknown>>();
  const key = (h: string) => h.trim().toUpperCase().split(".")[0];
  for (const r of (dr ?? []) as any[]) {
    if (isHidden(r.hostname)) continue;
    const lic = r.office_license ?? {};
    pcs.set(key(r.hostname), {
      name: key(r.hostname), user: r.local_user ?? null, office: lic.product || r.office || null,
      license_ok: lic.state ? /licensed|activad/i.test(String(lic.state)) : null,
      personal_license: /personal|familia/i.test(String(lic.others ?? "")), copilot: !!r.has_copilot,
      last: r.reported_at, source: "agente", account: lic.account || r.m365_user || null, licenses: [] as string[],
      // Antivirus instalado además del Defender que trae Windows
      antivirus: String(r.hardware?.antivirus ?? "").split(/,\s*/).filter((a: string) => a && !/windows defender/i.test(a)).join(", ") || null,
    });
  }
  for (const r of ((me?.[0] as any)?.data?.rows ?? []) as any[]) {
    const k = key(String(r.computer ?? ""));
    if (!k || pcs.has(k) || isHidden(k)) continue;
    pcs.set(k, { name: k, user: r.loggedOnUser ?? null, office: (r.suites ?? []).join(", ") || null, license_ok: null,
      personal_license: false, copilot: !!r.hasCopilot, last: null, source: "inventario", account: null, licenses: [] as string[] });
  }
  // Licencias vinculadas al inventario: contratadas y en uso (sin nombres)
  const { data: lics } = await supabase.from("client_licenses")
    .select("id, software_name, quantity, quantity_label, usage_kind, usage_match").eq("client_id", tk.client_id).not("usage_kind", "is", null);
  const { data: usage } = await supabase.rpc("license_usage", { p_client: tk.client_id });
  const use = new Map(((usage ?? []) as { license_id: string; in_use: number; devices: number; hosts: string[] }[]).map(u => [u.license_id, u]));
  // M365 de empresa: cada usuario puede usarla en hasta 5 equipos
  const licencias = ((lics ?? []) as any[]).map(l => {
    const u = use.get(l.id);
    const hosts = (u?.hosts ?? []).map(key).filter(h => !isHidden(h));
    // El antivirus contratado se nombra con su producto (la licencia "Antivirus" → "Antivirus (Malwarebytes)")
    const name = l.usage_kind === "antivirus" && l.usage_match && !String(l.software_name).toLowerCase().includes(String(l.usage_match).toLowerCase())
      ? `${l.software_name} (${l.usage_match})` : l.software_name;
    for (const h of hosts) (pcs.get(h)?.licenses as string[] | undefined)?.push(name);
    return {
      name, quantity: l.quantity, unit: l.quantity_label, kind: l.usage_kind,
      in_use: l.usage_kind === "m365" ? (u?.in_use ?? 0) : hosts.length, devices: hosts.length,
      max_devices: l.usage_kind === "m365" ? l.quantity * 5 : null,
    };
  });

  // Qué PC es cada equipo del router: primero por la MAC que el router vio en esa IP contra las placas que
  // informa el agente (2.1.6); si no, por la IP que informa el agente (puede quedar vieja si el DHCP la cambió).
  // Así "PC Canada" muestra a qué equipo corresponde.
  const ipToPc = new Map<string, string>(), macToPc = new Map<string, string>();
  for (const r of (dr ?? []) as any[]) {
    if (isHidden(r.hostname)) continue;
    if (r.ip) ipToPc.set(String(r.ip), key(r.hostname));
    for (const n of (r.hardware?.nics ?? []) as any[]) {
      if (n?.ip) ipToPc.set(String(n.ip), key(r.hostname));
      if (n?.mac) macToPc.set(String(n.mac).toUpperCase(), key(r.hostname));
    }
  }
  const allIps = [...new Set([...devs.values()].flatMap(d => [...d.ips]))];
  const ipMac = new Map<string, string>();
  if (allIps.length) {
    // Los equipos de red se guardan por sitio del cliente
    const { data: sites } = await supabase.from("sites").select("id").eq("client_id", tk.client_id);
    const { data: nd } = await supabase.from("net_devices").select("ip_address, mac_address, last_seen")
      .in("site_id", (sites ?? []).map((x: { id: string }) => x.id)).in("ip_address", allIps).order("last_seen", { ascending: true });
    for (const n of (nd ?? []) as any[]) if (n.mac_address) ipMac.set(String(n.ip_address), String(n.mac_address).toUpperCase());
  }
  const devices = [...devs.values()].map(d => {
    const pcsOf = [...new Set([...d.ips].map(ip => macToPc.get(ipMac.get(ip) ?? "") ?? ipToPc.get(ip)).filter(Boolean))] as string[];
    return { device: d.device, name: d.name, pcs: pcsOf, ips: [...d.ips].sort(), last_report: d.lastReport,
      blocked: summarize(d.blocked), allowed: summarize(d.allowed) };
  });

  const equipos = [...pcs.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return json({ client, label: tk.label, share_path, days, devices, beats, equipos, licencias });
});
