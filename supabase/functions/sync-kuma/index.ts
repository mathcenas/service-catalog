import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { callerAuth } from "../_shared/callerAuth.ts";

// Lee Uptime Kuma (status.cenas-support.com) cada 5 min (cron) desde las páginas de estado públicas: las mismas que
// ve el cliente, sin clave. Por cada monitor guarda su estado en kuma_monitors y, cuando cambia (cae o vuelve),
// lo anota en uptime_events del servicio (con cuánto estuvo caído). El servicio se asocia por el número de
// monitor de services.uptime_badge_url (…/api/badge/<id>/status).
// Solo nuestro Kuma: los números de monitor de otra instancia (ej. el de Proyecto ECHO) chocarían con los nuestros.

const KUMA = "status.cenas-support.com";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
// Kuma da la hora en UTC sin zona: "2026-12-10 01:02:48.536"
const ts = (t: string) => new Date(t.replace(" ", "T") + "Z").toISOString();

type Beat = { status: number; time: string; msg?: string };
type Prev = { monitor_id: number; status: number | null; status_since: string | null; last_heartbeat: string | null };

Deno.serve(async (req: Request) => {
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const auth = await callerAuth(supabase, req);
  if (!auth.ok) return json({ error: "No autorizado" }, 401);

  // Páginas de estado de nuestro Kuma (de los servicios y de los clientes) y qué monitor es cada servicio
  const [{ data: svcs }, { data: cls }] = await Promise.all([
    supabase.from("services").select("id, user_id, uptime_status_url, uptime_badge_url"),
    supabase.from("clients").select("uptime_status_url"),
  ]);
  const slugs = new Set<string>();
  for (const u of [...(svcs ?? []), ...(cls ?? [])].map((x: any) => x.uptime_status_url).filter(Boolean)) {
    try {
      const p = new URL(u);
      const m = p.pathname.match(/^\/status\/([a-z0-9_-]+)/i);
      if (p.hostname === KUMA && m) slugs.add(m[1]);
    } catch { /* URL mal cargada */ }
  }
  const svcOf = new Map<number, { id: string; user_id: string }>();
  for (const s of (svcs ?? []) as any[]) {
    const m = String(s.uptime_badge_url ?? "").match(/\/\/status\.cenas-support\.com\/api\/badge\/(\d+)\//);
    if (m && !svcOf.has(Number(m[1]))) svcOf.set(Number(m[1]), { id: s.id, user_id: s.user_id });
  }

  const { data: prevRows } = await supabase.from("kuma_monitors").select("monitor_id, status, status_since, last_heartbeat");
  const prev = new Map(((prevRows ?? []) as Prev[]).map(p => [p.monitor_id, p]));

  const rows: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const errors: string[] = [];
  for (const slug of slugs) {
    try {
      const [page, hb] = await Promise.all([
        fetch(`https://${KUMA}/api/status-page/${slug}`).then(r => r.ok ? r.json() : Promise.reject(new Error(`página ${r.status}`))),
        fetch(`https://${KUMA}/api/status-page/heartbeat/${slug}`).then(r => r.ok ? r.json() : Promise.reject(new Error(`latidos ${r.status}`))),
      ]);
      const monitors = ((page?.publicGroupList ?? []) as any[]).flatMap(g => g?.monitorList ?? []);
      for (const m of monitors) {
        const id = Number(m.id);
        if (!id || rows.some(r => r.monitor_id === id)) continue;   // un monitor puede estar en varias páginas
        const beats = ((hb?.heartbeatList?.[String(id)] ?? []) as Beat[]).filter(b => b?.time).sort((a, b) => a.time.localeCompare(b.time));
        const p = prev.get(id);
        const svc = svcOf.get(id);
        // Solo cuenta caído (0) o arriba (1): "pendiente" (2, reintentando) y mantenimiento (3) no cambian el estado
        let status = p?.status ?? null;
        let since = p?.status_since ?? null;
        const lastSeen = p?.last_heartbeat ?? null;
        for (const b of beats) {
          const at = ts(b.time);
          if (b.status !== 0 && b.status !== 1) continue;
          if (lastSeen && at <= lastSeen) continue;               // ya procesado en una corrida anterior
          if (status === b.status) continue;
          // Cambio de estado. En la primera corrida (sin estado previo) solo se toma el estado, sin eventos.
          if (p && status !== null && svc) {
            const down = b.status === 0;
            events.push({
              user_id: svc.user_id, service_id: svc.id, monitor_name: m.name ?? null, monitor_url: `https://${KUMA}/status/${slug}`,
              event_type: down ? "down" : "up", message: down ? (b.msg || "Sin respuesta") : "Volvió a responder",
              duration_seconds: !down && since ? Math.round((Date.parse(at) - Date.parse(since)) / 1000) : null,
              occurred_at: at,
            });
          }
          status = b.status;
          since = at;
        }
        // Primera vez: desde cuándo está en el estado actual, según los latidos que da la página
        if (!p && beats.length) {
          const cur = [...beats].reverse().find(b => b.status === 0 || b.status === 1);
          if (cur) {
            status = cur.status;
            let first = cur;
            for (let i = beats.length - 1; i >= 0 && (beats[i].status === cur.status || beats[i].status > 1); i--) if (beats[i].status === cur.status) first = beats[i];
            since = ts(first.time);
          }
        }
        const last = beats.at(-1);
        rows.push({
          monitor_id: id, slug, name: m.name ?? null, type: m.type ?? null, service_id: svc?.id ?? null,
          status, status_since: since, last_heartbeat: last ? ts(last.time) : lastSeen,
          last_msg: last?.msg || null, uptime_24: hb?.uptimeList?.[`${id}_24`] ?? null, updated_at: new Date().toISOString(),
        });
      }
    } catch (e) {
      errors.push(`${slug}: ${e instanceof Error ? e.message : e}`);
    }
  }

  if (rows.length) {
    const { error } = await supabase.from("kuma_monitors").upsert(rows, { onConflict: "monitor_id" });
    if (error) return json({ error: error.message }, 500);
  }
  if (events.length) {
    const { error } = await supabase.from("uptime_events").insert(events);
    if (error) return json({ error: error.message }, 500);
  }
  return json({ pages: slugs.size, monitors: rows.length, events: events.length, errors });
});
