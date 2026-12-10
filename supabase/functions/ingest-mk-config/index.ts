import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Backup de configuración de un MikroTik (scripts/mikrotik/mk-config-backup.rsc, una vez por día).
// El router manda su /export en partes (RouterOS 7 oculta las contraseñas por defecto). Cuando llegan todas:
//   - se guarda una versión nueva en router_configs SOLO si cambió, con cuántas líneas y qué secciones cambiaron
//   - se anota un heartbeat "mk-backup" con eso y con el estado del backup en la nube de MikroTik (si el router
//     lo usa): falla si no se pudo subir, aviso si el último tiene más de 8 días.
// Autentica con service_id + X-Ingest-Secret del servicio del router, como los otros reportes del MikroTik.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PART = 40_000, MAX_PARTS = 40;

// Líneas lógicas del export: RouterOS corta las líneas largas con "\" + salto + espacios; la cabecera con la fecha
// ("# 2026-12-10 08:00:00 by RouterOS 7.25.2") cambia en cada export y no cuenta como cambio.
function logical(text: string): string[] {
  return text.replace(/\r/g, "").replace(/\\\n\s*/g, "").split("\n")
    .map(l => l.trimEnd()).filter(l => l && !/^# .*by RouterOS/.test(l));
}

// El export trae el código de los scripts del router (System → Scripts), y ahí van en texto plano el ingest
// secret, la anon key, la contraseña de la nube o tokens de otros scripts. Antes de guardar se unen las líneas
// cortadas (un valor puede quedar partido) y se tapan los valores de variables con nombre de clave.
const SECRET_VAR = /(:(?:local|global)\s+\w*(?:secret|password|passwd|pass|anon|token|apikey|api_key|key)\w*\s+\\?")([^"\\]+)(\\?")/gi;
function sanitize(text: string): string {
  return text.replace(/\r/g, "").replace(/\\\n\s*/g, "").replace(SECRET_VAR, "$1***$3");
}

function diff(prev: string[], cur: string[]) {
  const count = (ls: string[]) => { const m = new Map<string, number>(); for (const l of ls) m.set(l, (m.get(l) ?? 0) + 1); return m; };
  const a = count(prev), b = count(cur);
  const sections = new Set<string>();
  const sectionOf = (ls: string[]) => { const m = new Map<string, string>(); let s = ""; for (const l of ls) { if (l.startsWith("/")) s = l; else m.set(l, s); } return m; };
  const secA = sectionOf(prev), secB = sectionOf(cur);
  let added = 0, removed = 0;
  for (const [l, n] of b) { const d = n - (a.get(l) ?? 0); if (d > 0) { added += d; const s = l.startsWith("/") ? l : secB.get(l); if (s) sections.add(s); } }
  for (const [l, n] of a) { const d = n - (b.get(l) ?? 0); if (d > 0) { removed += d; const s = l.startsWith("/") ? l : secA.get(l); if (s) sections.add(s); } }
  return { added, removed, sections: [...sections].slice(0, 20) };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json();
    const serviceId = String(body?.service_id ?? "");
    if (!UUID_RE.test(serviceId)) return json({ error: "service_id inválido" }, 400);
    const run = String(body?.run ?? "").slice(0, 60);
    const part = Number(body?.part), parts = Number(body?.parts);
    const data = typeof body?.data === "string" ? body.data : "";
    if (!run || !Number.isInteger(part) || !Number.isInteger(parts) || part < 1 || parts < 1 || part > parts || parts > MAX_PARTS)
      return json({ error: "run/part/parts inválidos" }, 400);
    if (data.length > MAX_PART) return json({ error: "parte demasiado grande" }, 413);

    const secret = req.headers.get("X-Ingest-Secret");
    if (!secret) return json({ error: "Falta X-Ingest-Secret" }, 401);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: svc } = await admin.from("services").select("user_id, ingest_secret").eq("id", serviceId).maybeSingle();
    if (!svc) return json({ error: "Servicio no encontrado" }, 404);
    if (!svc.ingest_secret || svc.ingest_secret !== secret) return json({ error: "Secret inválido" }, 401);

    const { error: pErr } = await admin.from("router_config_parts")
      .upsert({ service_id: serviceId, run, part, parts, data }, { onConflict: "service_id,run,part" });
    if (pErr) return json({ error: pErr.message }, 500);
    const { data: got } = await admin.from("router_config_parts").select("part, data").eq("service_id", serviceId).eq("run", run).order("part");
    if ((got ?? []).length < parts) return json({ success: true, waiting: parts - (got ?? []).length });

    // Llegaron todas: armar el export. Solo sigue quien logra borrar las partes de esta corrida (si dos partes
    // llegan a la vez, la otra encuentra ya borradas y no guarda una copia repetida).
    const content = sanitize((got ?? []).map((g: { data: string }) => g.data).join(""));
    const { data: taken } = await admin.from("router_config_parts").delete().eq("service_id", serviceId).eq("run", run).select("part");
    if ((taken ?? []).length < parts) return json({ success: true, duplicate: true });
    // Restos de corridas que quedaron por la mitad
    await admin.from("router_config_parts").delete().eq("service_id", serviceId).lt("received_at", new Date(Date.now() - 86_400_000).toISOString());

    const { data: last } = await admin.from("router_configs").select("content").eq("service_id", serviceId)
      .order("captured_at", { ascending: false }).limit(1).maybeSingle();
    const cur = logical(content);
    let changed = true, d: { added: number | null; removed: number | null; sections: string[] } = { added: null, removed: null, sections: [] };
    if (last) {
      const prev = logical(last.content);
      changed = prev.join("\n") !== cur.join("\n");
      if (changed) d = diff(prev, cur);
    }
    const version = typeof body?.routeros_version === "string" ? body.routeros_version.slice(0, 40) : null;
    if (changed && cur.length) {
      const { error } = await admin.from("router_configs").insert({
        user_id: svc.user_id, service_id: serviceId, content, size: content.length, routeros_version: version,
        added: d.added, removed: d.removed, sections: d.sections,
      });
      if (error) return json({ error: error.message }, 500);
    }

    // Backup en la nube de MikroTik (opcional por router): lo que el router informa de su único lugar en la nube
    const c = body?.cloud && typeof body.cloud === "object" ? body.cloud : null;
    const cloud = c ? {
      configured: c.configured === true, uploaded: c.uploaded === true, error: c.error ? String(c.error).slice(0, 200) : null,
      name: c.name ? String(c.name).slice(0, 80) : null, size: c.size ? String(c.size).slice(0, 20) : null, date: c.date ? String(c.date).slice(0, 40) : null,
    } : null;
    const cloudAgeDays = cloud?.date && !Number.isNaN(Date.parse(cloud.date)) ? (Date.now() - Date.parse(cloud.date)) / 86_400_000 : null;
    const issues: string[] = [];
    let status = "success";
    if (!cur.length) { status = "failed"; issues.push("El export llegó vacío"); }
    if (cloud?.configured && cloud.error) { status = "failed"; issues.push(`No se pudo subir el backup a la nube de MikroTik: ${cloud.error}`); }
    else if (cloud?.configured && !cloud.name) { status = status === "failed" ? status : "warning"; issues.push("No hay backup en la nube de MikroTik"); }
    else if (cloud?.configured && cloudAgeDays !== null && cloudAgeDays > 8) { status = status === "failed" ? status : "warning"; issues.push(`El backup en la nube tiene ${Math.floor(cloudAgeDays)} días`); }

    const message = [
      !last ? "Primera copia de la configuración guardada"
        : changed ? `La configuración cambió: +${d.added} / -${d.removed} líneas${d.sections.length ? ` (${d.sections.slice(0, 4).join(", ")})` : ""}`
        : "Configuración sin cambios",
      cloud?.configured ? (cloud.uploaded ? "backup subido a la nube de MikroTik" : cloud.name ? `backup en la nube del ${cloud.date ?? "?"}` : "") : "sin backup en la nube",
      ...issues,
    ].filter(Boolean).join(" · ");
    await admin.from("service_heartbeats").insert({
      user_id: svc.user_id, service_id: serviceId, source: "mk-backup", status, message,
      payload: { script_version: typeof body?.script_version === "string" ? body.script_version.slice(0, 20) : null,
        routeros_version: version, export: { size: content.length, lines: cur.length, changed, ...d }, cloud, issues: issues.join(" · ") || null },
    });
    return json({ success: true, changed, status });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Error" }, 500);
  }
});
