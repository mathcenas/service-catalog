import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { mergeTasksInTracker } from "../_shared/taskTracker.ts";

// Unifica los tickets automáticos de una misma alerta que se abrieron y cerraron varias veces
// seguidas (entre el cierre de uno y la apertura del siguiente pasaron menos de gap_hours): es un solo
// problema que no se terminó de arreglar a tiempo. En Task Tracker las tareas se juntan en una (con
// las notas de todas) y se carga 1 h, salvo en los clientes de no_hours_clients (ej. un problema de
// hardware conocido, donde repetirse no es trabajo hecho).
//   POST { dry_run: true }  → muestra qué haría, sin tocar nada
//   POST { dry_run: false } → lo hace
// Opcionales: gap_hours (48), no_hours_clients (["Regional"]: coincide con el nombre del cliente).

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const TT_API_KEY = Deno.env.get("TASK_TRACKER_API_KEY");
const TT_BASE = Deno.env.get("TASK_TRACKER_URL");
const fmt = (iso: string) => new Date(iso).toLocaleString("es-UY", { timeZone: "America/Montevideo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

type Row = { id: string; alert_key: string; title: string; status: string; client_id: string | null; tt_task_id: string | null; opened_at: string; resolved_at: string | null };

Deno.serve(async (req) => {
  const body = await req.json().catch(() => ({}));
  const dryRun = body.dry_run !== false;
  const gapH = Number(body.gap_hours) || 48;
  const noHours: string[] = Array.isArray(body.no_hours_clients) ? body.no_hours_clients : ["Regional"];

  const { data: rows } = await supabase.from("alert_tickets")
    .select("id, alert_key, title, status, client_id, tt_task_id, opened_at, resolved_at")
    .in("status", ["open", "resolved"]).is("merged_into", null).not("tt_task_id", "is", null)
    .order("alert_key").order("opened_at");
  const { data: clients } = await supabase.from("clients").select("id, company_name");
  const clientName = new Map((clients ?? []).map((c: { id: string; company_name: string }) => [c.id, c.company_name]));

  // Cadenas por alerta: el siguiente se abrió menos de gapH después del cierre del anterior
  const groups: Row[][] = [];
  let cur: Row[] = [];
  for (const r of (rows ?? []) as Row[]) {
    const prev = cur[cur.length - 1];
    const chained = prev && prev.alert_key === r.alert_key &&
      (new Date(r.opened_at).getTime() - new Date(prev.resolved_at ?? r.opened_at).getTime()) / 3_600_000 <= gapH;
    if (chained) cur.push(r);
    else { if (cur.length > 1) groups.push(cur); cur = [r]; }
  }
  if (cur.length > 1) groups.push(cur);

  const plan = [];
  for (const g of groups) {
    const keep = g.find(r => r.status === "open") ?? g[0];
    const others = g.filter(r => r !== keep);
    const client = clientName.get(keep.client_id ?? "") ?? "";
    const hours = noHours.some(n => client.toLowerCase().includes(n.toLowerCase())) ? 0 : 1;
    const first = g[0].opened_at;
    const last = g[g.length - 1].resolved_at ?? g[g.length - 1].opened_at;
    const note = `Unificadas ${g.length} tareas de la misma alerta (del ${fmt(first)} al ${fmt(last)}): el problema se repitió hasta resolverse.${hours ? " Se cargó 1 h de trabajo." : ""}`;
    const item = { client, title: keep.title, tasks: g.length, from: fmt(first), to: fmt(last), hours, done: false as boolean, error: null as string | null };
    if (!dryRun) {
      if (!TT_API_KEY || !TT_BASE) { item.error = "Task Tracker no configurado"; plan.push(item); continue; }
      const r = await mergeTasksInTracker(keep.tt_task_id!, others.map(o => o.tt_task_id!), note, hours || undefined, TT_API_KEY, TT_BASE);
      if (!r.ok) { item.error = r.error ?? "error"; plan.push(item); continue; }
      await supabase.from("alert_tickets").update({ merged_into: keep.id, status: "resolved", resolve_note: `Unificada en el ticket del ${fmt(keep.opened_at)}` })
        .in("id", others.map(o => o.id));
      if (keep.status === "resolved") {
        const lastResolved = g.map(x => x.resolved_at).filter(Boolean).sort().pop();
        await supabase.from("alert_tickets").update({ resolved_at: lastResolved, resolve_note: note }).eq("id", keep.id);
      }
      item.done = true;
    }
    plan.push(item);
  }
  return new Response(JSON.stringify({ dry_run: dryRun, groups: plan.length, tasks_merged: plan.reduce((n, p) => n + p.tasks - 1, 0), plan }, null, 1), {
    headers: { "Content-Type": "application/json" },
  });
});
