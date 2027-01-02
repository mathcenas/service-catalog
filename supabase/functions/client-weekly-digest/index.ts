import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { B, EMAIL_FONT, emailHeader, emailPortalPanel, emailMeta } from "../_shared/emailBrand.ts";
import { clientShareUrl } from "../_shared/shareLink.ts";
import { REPLY_TO } from "../_shared/replyTo.ts";
import { fetchHealth, fmtDay } from "../_shared/hardwareWeek.ts";
import { callerAuth } from "../_shared/callerAuth.ts";
import { monthlyEmail, previousMonth } from "../_shared/monthlyEmail.ts";

// POST body options:
//   { preview: true, client_id: "uuid", frequency?: "daily"|"weekly"|"monthly" }
//                                          → returns { html, subject, recipients } without sending
//   { client_id: "uuid" }                 → sends to that client only
//   {}                                     → pg_cron: daily contacts always, weekly contacts only on Monday

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

/** Datos del resumen mensual: solo lo que el cliente ya puede ver en su portal. */
async function buildMonthly(supabase: any, client: any, serviceList: any[], portalUrl: string | null) {
  const now = new Date();
  const { start, end } = previousMonth(now);
  const nameOf = (s: any) => s.business_name || s.name;
  const backed = serviceList.filter((s: any) => s.last_backup_at && s.backup_max_age_hours !== 0);
  const monitored = serviceList.filter((s: any) => s.telemetry_enabled === true);
  const today = now.toISOString().slice(0, 10);
  const in30d = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);

  // Copias buenas de cada servicio, de a 1000 (un cliente puede pasar esa cantidad en un mes)
  const goodOf = async (id: string) => {
    const out: string[] = [];
    for (let from = 0; from < 10000; from += 1000) {
      const { data } = await supabase.from("service_backups").select("backed_up_at").eq("service_id", id)
        .in("status", ["success", "warning"]).gte("backed_up_at", new Date(start.getTime() - 10 * 86_400_000).toISOString())
        .order("backed_up_at", { ascending: false }).range(from, from + 999);
      out.push(...(data ?? []).map((b: any) => b.backed_up_at));
      if (!data || data.length < 1000) break;
    }
    return out;
  };
  const online = async (id: string) => {
    const { data } = await supabase.from("service_heartbeats").select("received_at").eq("service_id", id)
      .in("source", ["system-health", "mikrotik", "mk-network", "smb-check"])
      .gte("received_at", new Date(now.getTime() - 3 * 3_600_000).toISOString()).limit(1);
    return !!data?.length;
  };
  // Días de Uruguay con alguna copia fallida (sin los trabajos dados de baja)
  const failedDays = async () => {
    if (!backed.length) return 0;
    const { data } = await supabase.from("service_backups").select("backed_up_at, expected_interval_hours").in("service_id", backed.map((s: any) => s.id))
      .eq("status", "failed").gte("backed_up_at", start.toISOString()).lt("backed_up_at", end.toISOString()).limit(1000);
    return new Set((data ?? []).filter((b: any) => (b.expected_interval_hours ?? 0) < 80000)
      .map((b: any) => new Date(new Date(b.backed_up_at).getTime() - 3 * 3_600_000).toISOString().slice(0, 10))).size;
  };
  const [good, up, failed, { data: road }, { data: lics }] = await Promise.all([
    Promise.all(backed.map((s: any) => goodOf(s.id))),
    Promise.all(monitored.map((s: any) => online(s.id))),
    failedDays(),
    supabase.from("roadmap_items").select("title, status, category, notified_at, updated_at, roadmap_item_updates(note, created_at)").eq("client_id", client.id).eq("is_public", true),
    supabase.from("client_licenses").select("software_name, expiration_date").eq("client_id", client.id)
      .gte("expiration_date", today).lte("expiration_date", in30d).order("expiration_date"),
  ]);
  const recent = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  return monthlyEmail({
    company: client.company_name, monthStart: start, monthEnd: end, now, portalUrl,
    backups: backed.map((s: any, i: number) => ({ name: nameOf(s), maxAgeHours: s.backup_max_age_hours ?? null, good: good[i] })),
    failedDays: failed,
    devices: { total: monitored.length, online: up.filter(Boolean).length },
    finished: (road ?? []).filter((r: any) => r.status === "Released" && r.updated_at >= start.toISOString() && r.updated_at < end.toISOString()).map((r: any) => r.title),
    // Problemas ya avisados en los últimos 90 días y todavía abiertos
    open: (road ?? []).filter((r: any) => r.category === "problem" && r.status !== "Released" && r.notified_at && r.notified_at >= recent)
      .sort((a: any, b: any) => b.notified_at.localeCompare(a.notified_at)).map((r: any) => ({
        title: r.title, since: r.notified_at,
        note: (r.roadmap_item_updates ?? []).filter((u: any) => u.note).sort((a: any, b: any) => b.created_at.localeCompare(a.created_at))[0]?.note?.split("\n")[0].slice(0, 200) ?? null,
      })),
    expiring: (lics ?? []).map((l: any) => ({ name: l.software_name, date: l.expiration_date.slice(0, 10) })),
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: cors });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: cors });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
  const FROM_EMAIL = Deno.env.get("RESEND_FROM_EMAIL") || "Cenas-Support Alerts <alerts@updates.cenas.uy>";

  let body: Record<string, any> = {};
  try { body = await req.json(); } catch {}

  const previewMode: boolean = body?.preview === true;
  const previewFreq: "daily" | "weekly" | "monthly" | null =
    ["daily", "weekly", "monthly"].includes(body?.frequency) ? body.frequency : null;
  const targetClientId: string | null = body?.client_id || null;

  if (!RESEND_API_KEY && !previewMode) {
    return new Response(JSON.stringify({ error: "RESEND_API_KEY not configured" }), { status: 500, headers: cors });
  }

  // Solo el cron (X-Cron-Secret) o una sesión del portal; con sesión, solo los clientes de ese usuario
  const caller = await callerAuth(supabase, req);
  if (!caller.ok) return new Response(JSON.stringify({ error: "No autorizado" }), { status: 401, headers: cors });
  const userId: string | null = caller.userId;

  const now = new Date();
  const isMonday      = now.getUTCDay() === 1;
  // First Monday of the month: day-of-month ≤ 7
  const isFirstMonday = isMonday && now.getUTCDate() <= 7;

  // Frequencies:
  //   'all'     → every day (formerly 'daily')
  //   'weekly'  → Mondays only
  //   'monthly' → first Monday of the month
  //   'none'    → never
  type ContactRow = { id: string; client_id: string; name: string; email: string; digest_frequency: string };
  let contactsQuery = supabase
    .from("client_contacts")
    .select("id, client_id, name, email, digest_frequency");

  if (targetClientId) {
    contactsQuery = contactsQuery.eq("client_id", targetClientId).neq("digest_frequency", "none");
  } else {
    const freqFilter: string[] = ["all"];
    if (isMonday)      freqFilter.push("weekly");
    if (isFirstMonday) freqFilter.push("monthly");
    contactsQuery = contactsQuery.in("digest_frequency", freqFilter);
  }

  const { data: allContacts } = await contactsQuery;
  if (!allContacts || allContacts.length === 0) {
    return new Response(JSON.stringify({ sent: 0, reason: "No contacts with active digest" }), { status: 200, headers: cors });
  }

  // Group contacts by client_id
  const contactsByClient = new Map<string, ContactRow[]>();
  for (const c of allContacts as ContactRow[]) {
    const arr = contactsByClient.get(c.client_id) || [];
    arr.push(c);
    contactsByClient.set(c.client_id, arr);
  }

  // Fetch clients for those IDs
  const clientIds = [...contactsByClient.keys()];
  let clientsQuery = supabase
    .from("clients")
    .select("id, company_name, uptime_status_url, user_id")
    .in("id", clientIds)
    .eq("status", "Active");
  if (userId) clientsQuery = clientsQuery.eq("user_id", userId);

  const { data: targetClients } = await clientsQuery;
  if (!targetClients || targetClients.length === 0) {
    return new Response(JSON.stringify({ sent: 0, reason: "No clients found" }), { status: 200, headers: cors });
  }

  const since7d  = new Date(Date.now() - 7 * 86400000).toISOString();
  const since24h = new Date(Date.now() - 86400000).toISOString();
  const in60d    = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  let sent = 0, failed = 0;

  for (const client of targetClients) {
    // User settings (for company name / logo)
    const { data: settings } = await supabase
      .from("user_settings")
      .select("company_name, logo_url")
      .eq("user_id", client.user_id)
      .maybeSingle();

    const senderName = settings?.company_name || "Cenas IT";
    const portalUrl  = await clientShareUrl(supabase, client.id);

    // Services for this client
    const { data: services } = await supabase
      .from("services")
      .select("id, name, business_name, client_id, last_backup_at, last_restore_test_at, next_renewal_date, billing_cycle, status, uptime_badge_url, backup_max_age_hours, telemetry_enabled")
      .eq("client_id", client.id)
      .eq("status", "Active");

    const serviceList = services || [];
    const serviceIds  = serviceList.map((s: any) => s.id);

    // Determine which contact types are receiving this run for this client
    const clientContacts = contactsByClient.get(client.id) || [];
    const hasDailyContact  = clientContacts.some(c => c.digest_frequency === "all");
    const hasWeeklyContact = clientContacts.some(c => c.digest_frequency === "weekly" || c.digest_frequency === "monthly");
    // Daily email covers 24h; weekly email covers 7d — fetch the broader window needed
    const backupSince = since7d;

    const in30d = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const [
      { data: backups },
      health,
      { data: changes },
      { data: renewals },
      { data: expiringLics },
    ] = await Promise.all([
      serviceIds.length
        ? supabase.from("service_backups").select("service_id, status, backed_up_at, job_name").gte("backed_up_at", backupSince).in("service_id", serviceIds).order("backed_up_at", { ascending: false })
        : { data: [] },
      // Último system-health de cada servidor y los errores de disco de toda la semana
      fetchHealth(supabase, serviceIds, since7d),
      serviceIds.length
        ? supabase.from("service_changes").select("service_id, summary, change_date").gte("change_date", since7d).in("service_id", serviceIds).order("change_date", { ascending: false })
        : { data: [] },
      // Licencias renovadas esta semana (botón Renovar) y las que vencen en 30 días
      supabase.from("license_renewals").select("renewed_at, new_expiration, client_licenses(software_name)")
        .eq("client_id", client.id).gte("renewed_at", since7d).order("renewed_at", { ascending: false }),
      supabase.from("client_licenses").select("software_name, expiration_date")
        .eq("client_id", client.id).gte("expiration_date", today).lte("expiration_date", in30d).order("expiration_date"),
    ]);

    // ── Helpers ──────────────────────────────────────────────
    const svcName = (id: string) => {
      const s = serviceList.find((x: any) => x.id === id);
      return s?.business_name || s?.name || id;
    };

    const PILL_PAIRS: Record<string, { text: string; bg: string; border: string }> = {
      '#22c55e': { text: '#059669', bg: '#ECFDF5', border: '#A7F3D0' },
      '#f59e0b': { text: '#B45309', bg: '#FFFBEB', border: '#FDE68A' },
      '#ef4444': { text: '#DC2626', bg: '#FEF2F2', border: '#FECACA' },
    };
    const pill = (text: string, color: string) => {
      const p = PILL_PAIRS[color.toLowerCase()] || { text: '#334155', bg: '#F1F5F9', border: '#CBD5E1' };
      return `<span style="display:inline-block;background:${p.bg};color:${p.text};border:1px solid ${p.border};padding:1px 8px;border-radius:10px;font-size:11px;font-weight:700;">${text}</span>`;
    };

    const statusPill = (s: string) =>
      s === 'ok' || s === 'success'  ? pill('OK', '#22c55e') :
      s === 'warning'                ? pill('⚠ Warning', '#f59e0b') :
                                       pill('✕ Error', '#ef4444');

    const tableWrap = (rows: string, headers: string[]) =>
      `<table style="width:100%;border-collapse:collapse;margin-top:4px;">
        <tr>${headers.map(h => `<th style="text-align:left;padding:4px 8px;font-size:10px;color:${B.textSoft};font-weight:600;text-transform:uppercase;letter-spacing:.5px;">${h}</th>`).join('')}</tr>
        ${rows}
      </table>`;

    const section = (title: string, icon: string, content: string) =>
      `<div style="margin-bottom:24px;">
        <h3 style="font-size:12px;font-weight:700;color:${B.primary};margin:0 0 8px;padding-bottom:5px;border-bottom:2px solid ${B.accent};">
          ${icon} ${title}
        </h3>
        ${content}
      </div>`;

    const emptyNote = (msg: string) =>
      `<p style="font-size:12px;color:${B.textSoft};margin:4px 0;">${msg}</p>`;

    // ── Backups ────────────────────────────────────────────────
    // Latest backup per service
    const latestBackupPerSvc: Record<string, any> = {};
    for (const b of (backups || []) as any[]) {
      if (!latestBackupPerSvc[b.service_id]) latestBackupPerSvc[b.service_id] = b;
    }
    const backupRows = serviceList
      .filter((s: any) => s.last_backup_at || latestBackupPerSvc[s.id])
      .map((s: any) => {
        const latest = latestBackupPerSvc[s.id];
        const dateStr = latest?.backed_up_at || s.last_backup_at;
        const daysAgo = Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000);
        // Según la frecuencia del servicio (NULL = diario 26 h, 0 = no se controla)
        const hoursAgo = (Date.now() - new Date(dateStr).getTime()) / 3600000;
        const maxAge   = s.backup_max_age_hours === 0 ? null : (s.backup_max_age_hours ?? 26);
        const color    = maxAge === null ? '#64748b' : hoursAgo <= maxAge ? '#22c55e' : hoursAgo <= maxAge * 2 ? '#f59e0b' : '#ef4444';
        const age     = daysAgo === 0 ? 'Hoy' : daysAgo === 1 ? 'Ayer' : `${daysAgo}d atrás`;
        return `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${s.business_name || s.name}</td>
          <td style="padding:5px 8px;">${latest ? statusPill(latest.status) : ''}</td>
          <td style="padding:5px 8px;font-size:12px;color:${color};font-weight:600;">${age}</td>
        </tr>`;
      }).join('');

    // ── System Health ──────────────────────────────────────────
    const healthMap: Record<string, any> = Object.fromEntries(health.latest);
    const healthRows = Object.values(healthMap).map((h: any) => {
      const p = h.payload || {};
      const chips = [
        p.cpu_pct   != null ? `CPU ${p.cpu_pct}%`    : null,
        p.ram_pct   != null ? `RAM ${p.ram_pct}%`    : null,
        p.disk_pct  != null ? `Disk ${p.disk_pct}%`  : null,
        (p.disk_free_gb ?? p.free_gb) != null ? `Libre ${p.disk_free_gb ?? p.free_gb} GB` : null,
        (p.uptime_str ?? p.uptime) != null ? `Encendido ${p.uptime_str ?? p.uptime}` : null,
      ].filter(Boolean).join(' &bull; ');
      return `<tr>
        <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${svcName(h.service_id)}</td>
        <td style="padding:5px 8px;">${statusPill(h.status)}</td>
        <td style="padding:5px 8px;font-size:11px;color:${B.textMid};">${chips || h.message || ''}</td>
      </tr>`;
    }).join('');

    // ── Disk SMART ─────────────────────────────────────────────
    // Al cliente no le sirve la lista de todos los discos: si están todos bien, una línea de OK;
    // si alguno no, solo esos.
    let disksTotal = 0;
    const diskServers = new Set<string>();
    const diskRows = Object.values(healthMap).flatMap((h: any) => {
      const disks: any[] = Array.isArray(h.payload?.disk_smart) ? h.payload.disk_smart : [];
      return disks.flatMap((d: any) => {
        // El estado lo calcula el script (ok / warning / error). smart_health es el texto
        // del sistema ("Healthy", "PASSED"…) y no sirve para decidir el color.
        const diskStatus = ["ok", "warning", "error"].includes(d.status)
          ? d.status
          : /^(healthy|passed|ok)$/i.test(String(d.smart_health ?? "")) ? "ok" : "warning";
        disksTotal++;
        diskServers.add(h.service_id);
        if (diskStatus === "ok") return [];
        const details = [
          d.smart_health ? `SMART ${d.smart_health}` : null,
          d.temp_c        != null ? `${d.temp_c}°C` : null,
          d.pct_used      != null ? `${d.pct_used}% usado` : null,
          d.reallocated_sectors > 0 ? `⚠ ${d.reallocated_sectors} sect.` : null,
        ].filter(Boolean).join(' · ');
        return `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${svcName(h.service_id)}</td>
          <td style="padding:5px 8px;font-size:11px;font-family:monospace;color:${B.textMid};">${d.dev || ''} ${d.type || ''}</td>
          <td style="padding:5px 8px;">${statusPill(diskStatus)}</td>
          <td style="padding:5px 8px;font-size:11px;color:${B.textMid};">${details}</td>
        </tr>`;
      });
    }).join('');
    // Errores de disco de la semana (Visor de eventos): aunque ya no estén en el último reporte
    const eventRows = health.diskIssues.map(g => `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${svcName(g.service_id)}</td>
          <td style="padding:5px 8px;font-size:11px;color:${B.textMid};">${g.disk}</td>
          <td style="padding:5px 8px;">${statusPill(g.severity === 'error' ? 'error' : 'warning')}</td>
          <td style="padding:5px 8px;font-size:11px;color:${B.textMid};">${g.what.charAt(0).toUpperCase() + g.what.slice(1)} (${g.count.toLocaleString('es-UY')} ${g.count === 1 ? 'evento registrado' : 'eventos registrados'})${g.first ? ` · ${fmtDay(g.first) === fmtDay(g.last) ? `el ${fmtDay(g.first)}` : `del ${fmtDay(g.first)} al ${fmtDay(g.last)}`}` : ''}</td>
        </tr>`).join('');
    const hwError = health.diskIssues.some(g => g.severity === 'error');
    const hwNote = hwError
      ? `<p style="margin:6px 0 0;font-size:11px;color:#B91C1C;">Un disco que registra errores físicos puede dejar de funcionar en cualquier momento. Recomendamos revisarlo y, si se confirma, reemplazarlo; te contactamos para coordinar.</p>`
      : '';
    const diskSection = !disksTotal && !eventRows ? '' : (eventRows || diskRows)
      ? section('Discos que requieren atención', '💾', tableWrap(eventRows + diskRows, ['Servidor', 'Disco', 'Estado', 'Detalles']) + hwNote)
      : section('Estado de Discos', '💾', `<p style="margin:4px 0;font-size:12px;color:#059669;font-weight:600;">✓ Todos los discos en buen estado <span style="color:${B.textMid};font-weight:400;">(${disksTotal} ${disksTotal === 1 ? 'disco' : 'discos'} en ${diskServers.size} ${diskServers.size === 1 ? 'servidor' : 'servidores'})</span></p>`);

    // ── Renewals ───────────────────────────────────────────────
    const renewalCycles = new Set(['Annually', 'Biennially', 'Semi-Annually', 'One-Time']);
    const renewalRows = serviceList
      .filter((s: any) => s.next_renewal_date && renewalCycles.has(s.billing_cycle) && s.next_renewal_date <= in60d)
      .sort((a: any, b: any) => a.next_renewal_date.localeCompare(b.next_renewal_date))
      .map((s: any) => {
        const d    = new Date(s.next_renewal_date);
        const days = Math.ceil((d.getTime() - Date.now()) / 86400000);
        const color = days <= 14 ? '#f59e0b' : B.textMid;
        return `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${s.business_name || s.name}</td>
          <td style="padding:5px 8px;font-size:12px;color:${color};font-weight:600;">${d.toLocaleDateString('es-UY', { day: 'numeric', month: 'short' })} (${days}d)</td>
        </tr>`;
      }).join('');

    // ── Licencias ──────────────────────────────────────────────
    const fmtD = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString('es-UY', { day: 'numeric', month: 'short', year: 'numeric' });
    const renewedRows = (renewals || []).map((r: any) => `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${r.client_licenses?.software_name ?? 'Licencia'}</td>
          <td style="padding:5px 8px;font-size:12px;color:#059669;font-weight:600;">Renovada el ${fmtD(r.renewed_at)}</td>
          <td style="padding:5px 8px;font-size:12px;color:${B.textMid};">${r.new_expiration ? `hasta el ${fmtD(r.new_expiration)}` : ''}</td>
        </tr>`).join('');
    const expiringRows = (expiringLics || []).map((l: any) => {
      const days = Math.ceil((new Date(`${l.expiration_date}T12:00:00`).getTime() - Date.now()) / 86_400_000);
      return `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${l.software_name}</td>
          <td style="padding:5px 8px;font-size:12px;color:${days <= 7 ? '#dc2626' : '#f59e0b'};font-weight:600;">${fmtD(l.expiration_date)} (${days}d)</td>
        </tr>`;
    }).join('');

    // ── Changes ────────────────────────────────────────────────
    const changeItems = (changes || []).slice(0, 5).map((c: any) =>
      `<li style="font-size:12px;color:${B.textMain};margin-bottom:5px;">
        <span style="color:${B.textSoft};font-size:11px;">${new Date(c.change_date).toLocaleDateString('es-UY', { day: 'numeric', month: 'short' })}</span>
        &nbsp;${c.summary}
      </li>`
    ).join('');

    // ── Compose HTML per frequency ──────────────────────────────
    const dateLabel = new Date().toLocaleDateString('es-UY', { day: 'numeric', month: 'long', year: 'numeric' });

    const backups24h = (backups || []).filter((b: any) => b.backed_up_at >= since24h);
    const backupRows24h = serviceList
      .filter((s: any) => backups24h.some((b: any) => b.service_id === s.id) || s.last_backup_at >= since24h)
      .map((s: any) => {
        const latest = backups24h.find((b: any) => b.service_id === s.id);
        const age = latest ? 'Hoy' : 'Ayer';
        return `<tr>
          <td style="padding:5px 8px;font-size:12px;color:${B.primary};">${s.business_name || s.name}</td>
          <td style="padding:5px 8px;">${latest ? statusPill(latest.status) : ''}</td>
          <td style="padding:5px 8px;font-size:12px;color:${B.textMid};">${age}</td>
        </tr>`;
      }).join('');

    const buildHtml = (frequency: "daily" | "weekly") => {
      const isDaily = frequency === "daily";
      const label   = isDaily ? 'Resumen Diario' : 'Resumen Semanal';
      const bRows   = isDaily ? backupRows24h : backupRows;
      const bLabel  = isDaily ? 'Backups — últimas 24h' : 'Backups — últimos 7 días';
      const bEmpty  = isDaily ? 'Sin backups en las últimas 24h.' : 'Sin servicios con backup monitoreado esta semana.';

      const bodyContent = `
        ${emailHeader({ senderName, label, accentColor: B.accent, title: client.company_name, subtitle: dateLabel })}
        ${section(bLabel, '📦',
          bRows ? tableWrap(bRows, ['Servicio', 'Resultado', 'Último backup']) : emptyNote(bEmpty)
        )}
        ${!isDaily ? diskSection : ''}
        ${!isDaily && healthRows ? section('Salud del Sistema',        '🖥️', tableWrap(healthRows, ['Servicio', 'Estado', 'Detalles'])) : ''}
        ${!isDaily && renewalRows ? section('Próximas Renovaciones', '📅', tableWrap(renewalRows, ['Servicio', 'Fecha'])) : ''}
        ${!isDaily && renewedRows ? section('Licencias renovadas', '✅', tableWrap(renewedRows, ['Licencia', 'Renovación', 'Vigencia'])) : ''}
        ${!isDaily && expiringRows ? section('Licencias por vencer', '🔑', tableWrap(expiringRows, ['Licencia', 'Vence'])) : ''}
        ${!isDaily && changeItems ? section('Cambios realizados esta semana', '🔧', `<ul style="margin:4px 0;padding-left:16px;">${changeItems}</ul>`) : ''}
        ${emailPortalPanel({ companyName: client.company_name, portalUrl })}
        ${portalUrl ? `<p style="text-align:center;margin:10px 0 0;font-size:11px;"><a href="${portalUrl}#referencias" style="color:${B.textMid};text-decoration:underline;">¿Qué significa cada estado?</a></p>` : ""}
        ${emailMeta(senderName)}
      `;
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${B.bg};font-family:${EMAIL_FONT};">
        <tr><td align="center" style="padding:32px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;border:1px solid ${B.border};">
        <tr><td style="padding:28px;">${bodyContent}</td></tr>
        </table>
        </td></tr>
      </table>`;
    };

    if (previewMode) {
      const freq = previewFreq ?? (hasDailyContact ? "daily" : "weekly");
      const monthly = freq === "monthly" ? await buildMonthly(supabase, client, serviceList, portalUrl) : null;
      const html = monthly?.html ?? buildHtml(freq);
      const groupKey = freq === "daily" ? "all" : freq;
      const recipients = clientContacts.filter(c => c.digest_frequency === groupKey).map(c => ({ name: c.name, email: c.email }));
      const subjLabel = freq === "daily" ? "Resumen diario" : "Resumen semanal";
      return new Response(JSON.stringify({
        html, client_name: client.company_name, frequency: freq, recipients,
        subject: monthly?.subject ?? `${subjLabel} — ${client.company_name} — ${dateLabel}`,
      }), {
        status: 200,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    // Send one email per frequency group, to the matching contacts
    // 'all' → daily email, 'weekly'/'monthly' → weekly email
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    for (const frequency of (["all", "weekly", "monthly"] as const)) {
      const group = clientContacts.filter(c => c.digest_frequency === frequency);
      if (group.length === 0) continue;
      if (frequency === "weekly"  && !isMonday      && !targetClientId) continue;
      if (frequency === "monthly" && !isFirstMonday && !targetClientId) continue;

      const monthly   = frequency === "monthly" ? await buildMonthly(supabase, client, serviceList, portalUrl) : null;
      const html      = monthly?.html ?? buildHtml(frequency === "all" ? "daily" : frequency);
      const label       = frequency === "all" ? "Resumen diario" : "Resumen semanal";
      const subject     = monthly?.subject ?? `${label} — ${client.company_name} — ${dateLabel}`;
      // Un correo por persona, cada uno con su registro (píxel + número de Resend): así la entrega, la
      // apertura y los clics quedan a nombre de quien corresponde y los contactos no se ven entre sí.
      const people = [...new Map(group.map(c => [c.email.trim().toLowerCase(), c.email.trim()])).values()].filter(Boolean);
      const mails  = people.map(email => ({ email, trackingId: crypto.randomUUID() }));
      if (mails.length === 0) continue;

      await supabase.from("email_opens").insert(mails.map(m => ({
        user_id:      userId || client.user_id,
        client_id:    client.id,
        client_email: m.email,
        tracking_id:  m.trackingId,
        email_type:   frequency === "all" ? "digest_daily" : `digest_${frequency}`,
        subject,
      })));

      const res = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(mails.map(m => ({
          from: FROM_EMAIL, reply_to: REPLY_TO, to: [m.email], subject,
          html: html + `<img src="${supabaseUrl}/functions/v1/track-open?t=${m.trackingId}" width="1" height="1" alt="" style="border:0;" />`,
        }))),
      });
      if (!res.ok) {
        // No salió: que no quede en el historial como enviado
        console.error("[client-weekly-digest] Resend:", res.status, (await res.text().catch(() => "")).slice(0, 300));
        await supabase.from("email_opens").delete().in("tracking_id", mails.map(m => m.trackingId));
        failed += mails.length;
        continue;
      }
      const ids = (await res.json().catch(() => null))?.data;
      await Promise.all(mails.map((m, n) => ids?.[n]?.id
        ? supabase.from("email_opens").update({ resend_email_id: ids[n].id }).eq("tracking_id", m.trackingId)
        : Promise.resolve()));

      sent += mails.length;
    }
  }

  if (failed > 0 && sent === 0) {
    return new Response(JSON.stringify({ sent, failed, error: "Resend rechazó el envío" }), { status: 502, headers: cors });
  }
  return new Response(JSON.stringify({ sent, failed }), { status: 200, headers: cors });
});
