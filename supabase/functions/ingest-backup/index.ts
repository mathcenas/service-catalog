import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { logReject } from "../_shared/ingestLog.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://servicios.cenas-support.com",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Client-Info, Apikey, X-Ingest-Secret",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      await logReject(req, "ingest-backup", "bad_json");
      return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const { service_id, job_name: rawJobName, status, size_bytes, duration_seconds, details, backed_up_at } = body;
    // El resumen de Cobian traía la cantidad de destinos en el nombre ("(9 destinos)"): cada vez que se
    // agregaba o borraba un destino aparecía un job nuevo y el viejo quedaba con su último estado.
    const job_name = typeof rawJobName === "string"
      ? rawJobName.replace(/^Cobian Reflector\s*[—-]\s*Resumen diario\s*\(\d+\s+(destinos?|jobs?)\)\s*$/i, "Cobian Reflector — Resumen diario")
      : rawJobName;
    // Cada cuánto corre el job según la herramienta (ej. la política de Kopia): opcional
    const expectedRaw = Number(body.expected_interval_hours);
    const expectedInterval = Number.isFinite(expectedRaw) && expectedRaw > 0 && expectedRaw <= 2000 ? expectedRaw : null;

    // Cómo se corrió el script: "manual" (una persona) o "scheduled" (tarea, cron, reintento). null = script viejo
    const runMode = body.run_mode === "manual" || body.run_mode === "scheduled" ? body.run_mode : null;

    const reject = (reason: Parameters<typeof logReject>[2], detail?: string) =>
      logReject(req, "ingest-backup", reason, { serviceId: service_id, source: job_name, detail });

    if (!service_id) {
      await reject("bad_data", "Falta el service_id");
      return new Response(
        JSON.stringify({ error: "service_id is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const validStatuses = ["success", "warning", "failed"];
    const normalizedStatus = (status || "success").toLowerCase();
    if (!validStatuses.includes(normalizedStatus)) {
      await reject("bad_data", `Estado no válido: ${String(normalizedStatus).slice(0, 40)}`);
      return new Response(
        JSON.stringify({ error: `status must be one of: ${validStatuses.join(", ")}` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const ingestSecret = req.headers.get("X-Ingest-Secret");
    if (!ingestSecret) {
      await reject("no_secret");
      return new Response(
        JSON.stringify({ error: "Missing X-Ingest-Secret header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: service, error: svcErr } = await supabaseAdmin
      .from("services")
      .select("user_id, ingest_secret, last_backup_at")
      .eq("id", service_id)
      .maybeSingle();

    if (svcErr || !service) {
      await reject("unknown_service");
      return new Response(
        JSON.stringify({ error: "Service not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!service.ingest_secret || service.ingest_secret !== ingestSecret) {
      await reject("bad_secret", service.ingest_secret ? "" : "El servicio todavía no tiene secreto generado");
      return new Response(
        JSON.stringify({ error: "Invalid secret" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const backedUpAt = backed_up_at || new Date().toISOString();

    // Reenvíos (script cortado a la mitad, lookback largo): mismo servicio, job y hora → ignorar
    if (backed_up_at) {
      let dup = supabaseAdmin
        .from("service_backups")
        .select("id, size_bytes")
        .eq("service_id", service_id)
        .eq("backed_up_at", backedUpAt)
        .limit(1);
      dup = job_name ? dup.eq("job_name", job_name) : dup.is("job_name", null);
      const { data: existing } = await dup;
      if (existing && existing.length > 0) {
        // El mismo snapshot se vuelve a mandar cada día: solo se actualiza la frecuencia si cambió
        // Reenvío que ahora trae el tamaño (ej. veeam-agent-report con la carpeta destino configurada): se completa
        const patch: Record<string, unknown> = {};
        if (expectedInterval !== null) patch.expected_interval_hours = expectedInterval;
        if (Number(size_bytes) > 0 && !(Number(existing[0].size_bytes) > 0)) patch.size_bytes = Number(size_bytes);
        // cobian-backfill 1.3.0 relee los logs: corrige tamaño, duración y detalle de lo ya cargado (no el estado)
        if (body.backfill === true) {
          if (Number(size_bytes) > 0) patch.size_bytes = Number(size_bytes);
          if (Number(duration_seconds) > 0) patch.duration_seconds = Number(duration_seconds);
          if (details) patch.details = details;
        }
        if (Object.keys(patch).length) {
          await supabaseAdmin.from("service_backups").update(patch).eq("id", existing[0].id);
        }
        if (body.backfill !== true) await reject("duplicate");
        return new Response(
          JSON.stringify({ ok: true, duplicate: true }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // Insert backup history record
    const { error: insertErr } = await supabaseAdmin
      .from("service_backups")
      .insert({
        user_id: service.user_id,
        service_id,
        job_name: job_name || null,
        status: normalizedStatus,
        size_bytes: size_bytes ?? null,
        duration_seconds: duration_seconds ?? null,
        details: details || null,
        backed_up_at: backedUpAt,
        expected_interval_hours: expectedInterval,
        run_mode: runMode,
      });

    if (insertErr) {
      await reject("db_error", insertErr.message);
      return new Response(
        JSON.stringify({ error: insertErr.message }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Update last_backup_at and last_backup_size_bytes on the service if successful or warning
    // (un job semanal que se reporta tarde no puede hacer retroceder el último backup del servicio)
    if (normalizedStatus !== "failed" && (!service.last_backup_at || new Date(backedUpAt) >= new Date(service.last_backup_at))) {
      const updatePayload: Record<string, unknown> = { last_backup_at: backedUpAt };
      if (size_bytes != null) updatePayload.last_backup_size_bytes = size_bytes;
      await supabaseAdmin.from("services").update(updatePayload).eq("id", service_id);
    }

    // Sin mail por cada respaldo: backup-alert-digest manda un resumen diario por cliente.

    return new Response(
      JSON.stringify({ success: true, received_at: new Date().toISOString() }),
      { status: 201, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
