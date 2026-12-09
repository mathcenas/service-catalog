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
  const devs = new Map<string, { device: string; name: string; ips: Set<string>; curIps: Set<string>; curAt: string; blocked: Map<string, AppAgg>; allowed: Map<string, AppAgg>; lastReport: string }>();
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
      const d = devs.get(key) ?? { device: dev, name: String(p.device_name ?? ""), ips: new Set<string>(), curIps: new Set<string>(), curAt: "", blocked: new Map(), allowed: new Map(), lastReport: r.received_at };
      d.lastReport = r.received_at;
      d.ips.add(dev);
      // IPs del último reporte: lo que el filtro abarca hoy (las de días anteriores pueden ya no estar en la regla)
      if (d.curAt !== r.received_at) { d.curIps = new Set(); d.curAt = r.received_at; }
      d.curIps.add(dev);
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
    .select("hostname, local_user, m365_user, office, office_license, office_accounts, has_copilot, reported_at, hardware, script_version")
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
      // Estado tal como lo da Office ("Licensed / Deprovisioned": la cuenta se quitó de la PC en el portal)
      state: lic.state ?? null, deprovisioned: /deprovision/i.test(String(lic.state ?? "")),
      script: r.script_version ?? null,
      hw: { maker: r.hardware?.manufacturer ?? null, model: r.hardware?.model ?? null, os_build: r.hardware?.os_build ?? null,
        ram_gb: r.hardware?.ram_gb ?? null, ips: (Array.isArray(r.hardware?.nics) ? r.hardware.nics : []).map((n: any) => n?.ip).filter(Boolean) },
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

  // Qué PC es cada equipo del router: la ficha única de equipos (client_devices) ya cruzó MAC, nombre e IP de
  // todas las fuentes. Así "PC Canada" muestra a qué equipo corresponde.
  const { data: cd } = await supabase.rpc("client_devices", { p_client: tk.client_id });
  const ipToPc = new Map<string, string>();
  // Equipos vistos en la oficina sin el agente: por el NAS (quién entra a las carpetas) o el router
  const seenAt = new Map<string, string[]>();
  for (const d of (cd ?? []) as { device_key: string; name: string | null; sources?: string[] }[]) {
    const nm = d.device_key.startsWith("pc:") ? key(d.device_key.slice(3)) : null;
    const at = (d.sources ?? []).filter(x => x === "nas" || x === "router");
    if (nm && at.length) seenAt.set(nm.slice(0, 15), at);
  }
  for (const d of (cd ?? []) as { device_key: string; name: string | null; hostname: string | null; ips: string[]; in_network: boolean }[]) {
    const nm = d.hostname ?? (d.device_key.startsWith("pc:") ? d.name : null);
    if (!nm || isHidden(nm)) continue;
    for (const ip of d.ips ?? []) if (d.in_network || !ipToPc.has(ip)) ipToPc.set(ip, key(nm));
  }
  const devices = [...devs.values()].map(d => {
    const pcsOf = [...new Set([...d.curIps].map(ip => ipToPc.get(ip)).filter(Boolean))] as string[];
    return { device: d.device, name: d.name, pcs: pcsOf, ips: [...d.curIps].sort(), last_report: d.lastReport,
      blocked: summarize(d.blocked), allowed: summarize(d.allowed) };
  });

  // Cuentas con sesión en Office (device-report 2.1.7; antes, solo la de la licencia). Por cuenta de empresa:
  // en cuántos equipos está (M365 de empresa permite hasta 5 por usuario) y a qué licencia corresponde.
  // Se marcan las personales en PCs de la empresa y las de un tenant que no es de ninguna licencia del cliente.
  const m365 = ((lics ?? []) as any[]).filter(l => l.usage_kind === "m365");
  const licOfTenant = (t: string | null, email: string) => m365.find(l => l.usage_match && (
    String(l.usage_match).toLowerCase() === String(t ?? "").toLowerCase() || email.endsWith("@" + String(l.usage_match).toLowerCase())))?.software_name ?? null;
  const byAccount = new Map<string, { email: string; license: string | null; devices: Set<string> }>();
  for (const r of (dr ?? []) as any[]) {
    if (isHidden(r.hostname)) continue;
    const k = key(r.hostname);
    const pc = pcs.get(k);
    if (!pc) continue;
    let accs: { email: string; tenant_id: string | null; kind: string }[] = Array.isArray(r.office_accounts) ? r.office_accounts : [];
    // Scripts < 2.1.7: solo la cuenta de la licencia, a veces sin tenant (se toma la licencia que ya le asignó license_usage)
    if (!accs.length && r.office_license?.account)
      accs = [{ email: String(r.office_license.account).toLowerCase(), tenant_id: r.office_license.tenant_id ?? null,
        kind: r.office_license.kind === "personal" ? "personal" : "empresa" }];
    const pcM365 = m365.find(l => ((pc.licenses as string[]) ?? []).includes(l.software_name))?.software_name ?? null;
    pc.accounts = accs.map(a => {
      const license = a.kind === "empresa" ? (licOfTenant(a.tenant_id, a.email) ?? (a.tenant_id ? null : pcM365)) : null;
      if (a.kind === "empresa") {
        const g = byAccount.get(a.email) ?? { email: a.email, license, devices: new Set<string>() };
        g.devices.add(k);
        g.license = g.license ?? license;
        byAccount.set(a.email, g);
      }
      // "Otra empresa": cuenta de empresa con un tenant conocido que no es de ninguna licencia del cliente
      return { email: a.email, kind: a.kind, foreign: a.kind === "empresa" && !!a.tenant_id && m365.length > 0 && !license };
    });
  }
  const cuentas = [...byAccount.values()].map(g => ({ email: g.email, license: g.license, devices: g.devices.size, max_devices: 5, equipos: [...g.devices].sort() }))
    .sort((a, b) => b.devices - a.devices || a.email.localeCompare(b.email));

  const equipos = [...pcs.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));

  // Entra: el último listado de cada tenant. Los equipos activos que no vemos por ningún lado (ni agente ni
  // inventario) se devuelven aparte: pueden ser PCs en casa usando la licencia, o equipos viejos a dar de baja.
  const { data: ent } = await supabase.from("inventory_imports").select("data, imported_at")
    .eq("client_id", tk.client_id).eq("type", "entra").order("imported_at", { ascending: false });
  const seenTenant = new Set<string>();
  const known = new Set([...pcs.keys()].map(k => k.slice(0, 15)));
  const entra_sin_ver: Record<string, unknown>[] = [];
  for (const imp of (ent ?? []) as any[]) {
    const t = String(imp.data?.tenant ?? "");
    if (seenTenant.has(t)) continue;
    seenTenant.add(t);
    for (const d of (imp.data?.entraDevices ?? []) as any[]) {
      const nm = key(String(d.deviceName ?? ""));
      if (!nm || known.has(nm.slice(0, 15)) || isHidden(nm) || /inactivo/i.test(String(d.status ?? ""))) continue;
      entra_sin_ver.push({ name: nm, tenant: t.split(".")[0] || null, last_sign_in: d.lastSignIn ?? null,
        os: d.osVersion ?? null, join: d.trustType ?? null, imported_at: imp.imported_at, seen: seenAt.get(nm.slice(0, 15)) ?? [] });
    }
  }
  // Activaciones de Office según Microsoft (Office365ActivationsUserDetail): por tenant, cuántas instalaciones
  // activadas tiene cada usuario. El límite es 5 por plataforma; Microsoft no dice en qué equipos.
  const { data: act } = await supabase.from("inventory_imports").select("data, imported_at")
    .eq("client_id", tk.client_id).eq("type", "m365_activations").order("imported_at", { ascending: false });
  const seenAct = new Set<string>();
  const activaciones: Record<string, unknown>[] = [];
  for (const imp of (act ?? []) as any[]) {
    const t = String(imp.data?.tenant ?? "");
    if (seenAct.has(t)) continue;
    seenAct.add(t);
    const lic = m365.find(l => String(l.usage_match ?? "").toLowerCase() === String(imp.data?.tenant_id ?? "").toLowerCase());
    for (const r of (imp.data?.rows ?? []) as any[])
      activaciones.push({ tenant: t.split(".")[0], license: lic?.software_name ?? null, user: r.user ?? null,
        windows: Number(r.windows ?? 0), mac: Number(r.mac ?? 0), mobile: Number(r.mobile ?? 0), limit: Number(r.limit ?? 5),
        last_activated: r.last_activated ?? null, report_date: imp.data?.report_date ?? null });
  }
  return json({ client, label: tk.label, share_path, days, devices, beats, equipos, licencias, cuentas, entra_sin_ver, activaciones });
});
