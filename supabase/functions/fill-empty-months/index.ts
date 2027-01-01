import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Carga en el Task Tracker una tarea terminada con horas en los meses donde un cliente no tiene nada.
//   POST { dry_run, description, entries: [{ client_id, month: "2026-04", hours }] }
// dry_run es true salvo que se mande false. Va al proyecto por defecto del cliente, con fecha del último
// día del mes. Si el mes ya tiene una tarea con horas no carga nada, así que repetir el pedido no duplica.
// Solo desde la base (X-Cron-Secret): el cliente ve estas horas y desde acá no se pueden borrar.

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const TT_API_KEY = Deno.env.get("TASK_TRACKER_API_KEY");
const TT_BASE = Deno.env.get("TASK_TRACKER_URL");
const SOURCE = "fill-empty-months";

type Entry = { client_id: string; month: string; hours: number };
const lastDay = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);

Deno.serve(async (req) => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  const secret = req.headers.get("X-Cron-Secret");
  const { data: allowed } = secret ? await supabase.rpc("check_cron_secret", { s: secret }) : { data: false };
  if (allowed !== true) return json({ error: "No autorizado" }, 401);
  if (!TT_API_KEY || !TT_BASE) return json({ error: "Task Tracker no configurado" }, 500);

  const body = await req.json().catch(() => ({}));
  const dryRun = body.dry_run !== false;
  const description = String(body.description ?? "").trim();
  const entries: Entry[] = Array.isArray(body.entries) ? body.entries : [];
  const valid = (e: Entry) => e?.client_id && /^\d{4}-(0[1-9]|1[0-2])$/.test(e.month) && Number(e.hours) > 0 && Number(e.hours) <= 24;
  if (!description || !entries.length || !entries.every(valid)) return json({ error: "description y entries (client_id, month AAAA-MM, hours 0-24) son obligatorios" }, 400);

  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${TT_API_KEY}` };
  const months = entries.map(e => e.month).sort();
  const res = await fetch(`${TT_BASE}/api/integrations/hours?from=${months[0]}-01&to=${lastDay(months[months.length - 1])}`, { headers });
  const current = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(current?.tasks)) return json({ error: `No se pudieron leer las tareas actuales (${res.status})` }, 502);
  const busy = new Set(current.tasks.map((t: { clientId: string; date: string }) => `${t.clientId}|${t.date.slice(0, 7)}`));

  const { data: clients, error: e1 } = await supabase.from("clients").select("id, company_name, task_tracker_id").in("id", entries.map(e => e.client_id));
  const { data: projects, error: e2 } = await supabase.from("task_tracker_projects").select("tt_client_id, tt_project_id, project_name").eq("is_default", true);
  if (e1 || e2) return json({ error: (e1 ?? e2)!.message }, 500);

  const results = [];
  for (const e of entries) {
    const client = clients?.find(c => c.id === e.client_id);
    const project = projects?.find(p => p.tt_client_id === client?.task_tracker_id);
    const item = { client: client?.company_name ?? e.client_id, project: project?.project_name, date: lastDay(e.month), hours: Number(e.hours), result: "", task_id: null as string | null };
    results.push(item);
    if (!client?.task_tracker_id || !project) { item.result = "sin proyecto por defecto"; continue; }
    const key = `${client.task_tracker_id}|${e.month}`;
    if (busy.has(key)) { item.result = "el mes ya tiene tareas"; continue; }
    busy.add(key);
    if (dryRun) { item.result = "se cargaría"; continue; }

    const id = crypto.randomUUID();
    let status = 0, error: string | null = null;
    try {
      const r = await fetch(`${TT_BASE}/api/tasks`, {
        method: "POST", headers,
        body: JSON.stringify({
          id, clientId: client.task_tracker_id, projectId: project.tt_project_id, description,
          hours: item.hours, date: item.date, type: "request", status: "completed", priority: "low",
          finished: true, completedAt: `${item.date}T15:00:00.000Z`, reportedBy: "integration:service-catalog",
        }),
      });
      status = r.status;
      const text = await r.text();
      let ok = r.ok;
      try { ok = ok && JSON.parse(text).success === true; } catch { ok = false; }
      if (!ok) error = `${status}: ${text.slice(0, 200)}`;
    } catch (err) { error = String(err); }
    item.result = error ?? "cargada";
    item.task_id = error ? null : id;
    await supabase.from("task_tracker_log").insert({
      source: SOURCE, client_id: client.id, tt_project_id: project.tt_project_id, tt_task_id: item.task_id,
      title: description.slice(0, 200), hours: item.hours, status: error ? "error" : "ok", error_message: error, http_status: status || null,
    });
    if (error) break; // no seguir a ciegas
  }
  return json({ dry_run: dryRun, results });
});
