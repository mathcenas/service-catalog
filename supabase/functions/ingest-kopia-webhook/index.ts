import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, X-Ingest-Secret, X-Service-Id",
};

// Kopia da "fatal" aunque la copia esté hecha y solo falten archivos abiertos ("Failed Entries"). Igual que en
// kopia-report.ps1, unos pocos sin leer son advertencia. Kopia lista como mucho 10, así que con 10 pueden ser
// más y se deja como falla. Con "Error:" o 0 archivos no hubo copia.
const MAX_FAILED_ENTRIES = 9;
function onlyOpenFiles(raw: string): boolean {
  const [head, list] = raw.split(/Failed Entries:/i);
  if (!list || /^\s*Error:/mi.test(head) || !(Number(head.match(/^\s*Files:\s*(\d+)/mi)?.[1]) > 0)) return false;
  const n = (list.match(/^\s*- \S/gm) ?? []).length;
  return n > 0 && n <= MAX_FAILED_ENTRIES;
}

// "13m49.8s" / "1h2m3s" / "29s": la línea Duration de la plantilla de Kopia
function kopiaDuration(raw: string): number | null {
  const m = raw.match(/^\s*Duration:\s*(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?\s*$/mi);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  return Math.round(Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const ingestSecret = req.headers.get("X-Ingest-Secret");
    const serviceId = req.headers.get("X-Service-Id");

    if (!ingestSecret || !serviceId) {
      return new Response(JSON.stringify({ error: "Missing X-Ingest-Secret or X-Service-Id header" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: service } = await supabase
      .from("services")
      .select("user_id, ingest_secret, name, business_name, notification_email")
      .eq("id", serviceId)
      .maybeSingle();

    if (!service || service.ingest_secret !== ingestSecret) {
      return new Response(JSON.stringify({ error: "Invalid credentials" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const contentType = req.headers.get("content-type") || "";
    const rawBody = await req.text();

    // Notificación de prueba de Kopia: no es un backup
    if (/test notification from Kopia/i.test(rawBody)) {
      return new Response(JSON.stringify({ success: true, skipped: "test notification" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Operaciones que no son un snapshot (mantenimiento del repositorio): no son un backup, van a la
    // telemetría como "kopia-maintenance". Antes quedaban como un backup "Kopia Backup" y además
    // movían la fecha del último backup del servicio.
    const operation = rawBody.match(/Operation:\s*([^\n\r<]+)/i)?.[1]?.trim() ?? "";
    if (operation && !/snapshot/i.test(operation)) {
      const failed = /unable to|despite \d+ retries|no such host|dial tcp|\bfailed\b|\berror:/i.test(rawBody);
      const firstError = rawBody.split(/\r?\n/).map(l => l.trim()).find(l => /unable to|no such host|dial tcp|error/i.test(l)) ?? "";
      const { error: hbErr } = await supabase.from("service_heartbeats").insert({
        user_id: service.user_id,
        service_id: serviceId,
        source: "kopia-maintenance",
        status: failed ? "failed" : "success",
        message: failed ? `${operation}: ${firstError.slice(0, 200)}` : `${operation}: OK`,
        payload: { operation, details: rawBody.slice(0, 1000) },
      });
      return new Response(JSON.stringify(hbErr ? { error: hbErr.message } : { success: true, kind: "maintenance" }), {
        status: hbErr ? 500 : 201, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let status = "success";
    let jobName = "Kopia Backup";
    let sizeBytes: number | null = null;
    let durationSeconds: number | null = null;
    const backedUpAt = new Date().toISOString();

    let hostname = "";
    let sourcePath = "";

    // Kopia puede mandar su plantilla de texto ("Path: …  Status: fatal …") con Content-Type JSON: si no se
    // puede leer como JSON se trata como texto (antes quedaba "success" aunque el snapshot hubiera fallado).
    let parsedJson = false;
    if (contentType.includes("application/json")) {
      try {
        const body = JSON.parse(rawBody);
        parsedJson = true;
        const kopiaStatus: string = body.status || body.eventType || "";
        status = kopiaStatus.toUpperCase().includes("SUCCESS") ? "success"
          : kopiaStatus.toUpperCase().includes("FAIL") ? "failed" : "warning";

        hostname = body.source?.host || body.hostname || "";
        sourcePath = body.source?.path || body.sourcePath || "";
        if (sourcePath) jobName = `Kopia - ${sourcePath.split(/[/\\]/).pop() || sourcePath}`;
        else if (hostname) jobName = `Kopia - ${hostname}`;

        sizeBytes = body.stats?.totalSize ?? body.totalSize ?? null;

        const startTime = body.startTime ? new Date(body.startTime).getTime() : null;
        const endTime   = body.endTime   ? new Date(body.endTime).getTime()   : null;
        if (startTime && endTime) durationSeconds = Math.round((endTime - startTime) / 1000);

        if (Array.isArray(body.failedEntries) && body.failedEntries.length > 0 && status === "success") {
          status = "warning";
        }
      } catch { /* fallthrough to HTML */ }
    }

    if (!parsedJson || !sourcePath) {
      // Plain text or HTML fallback — parse what we can
      const lower = rawBody.toLowerCase();
      if (!parsedJson) {
        // La línea "Status:" de la plantilla de Kopia manda: success / fatal / failed / canceled…
        const st = rawBody.match(/status:\s*([a-z]+)/i)?.[1]?.toLowerCase();
        if (st) status = st === "success" ? "success" : /fatal|fail|error/.test(st) ? "failed" : "warning";
        else if (lower.includes("fail") || lower.includes("error") || lower.includes("fallido")) status = "failed";
        else if (lower.includes("warn") || lower.includes("advertenc")) status = "warning";
        if (status === "failed" && onlyOpenFiles(rawBody)) status = "warning";
      }

      if (!sourcePath) {
        const pathMatch = rawBody.match(/(?:path|source|fuente)[:\s]+([^\n\r<,]+)/i);
        if (pathMatch) {
          sourcePath = pathMatch[1].trim().replace(/<[^>]*>/g, "");
          jobName = `Kopia - ${sourcePath.split(/[/\\]/).pop() || sourcePath}`;
        }
      }

      if (!hostname) {
        const hostMatch = rawBody.match(/(?:hostname|servidor|host)[:\s]+([^\n\r<,]+)/i);
        if (hostMatch) hostname = hostMatch[1].trim().replace(/<[^>]*>/g, "");
      }

      if (!sizeBytes) {
        const sizeMatch = rawBody.match(/(\d+(?:\.\d+)?)\s*(GB|MB|KB|B)\b/i);
        if (sizeMatch) {
          const num = parseFloat(sizeMatch[1]);
          const unit = sizeMatch[2].toUpperCase();
          sizeBytes = unit === "GB" ? Math.round(num * 1073741824)
            : unit === "MB" ? Math.round(num * 1048576)
            : unit === "KB" ? Math.round(num * 1024) : Math.round(num);
        }
      }

      if (durationSeconds === null) durationSeconds = kopiaDuration(rawBody);
      if (durationSeconds === null) {
        const durMatch = rawBody.match(/(\d+(?:\.\d+)?)\s*(second|minute|hour|min|seg|seg\.|s\b|m\b|h\b)/i);
        if (durMatch) {
          const num = parseFloat(durMatch[1]);
          const unit = durMatch[2].toLowerCase();
          durationSeconds = unit.startsWith("h") ? Math.round(num * 3600)
            : (unit.startsWith("m") && !unit.startsWith("ms")) ? Math.round(num * 60) : Math.round(num);
        }
      }
    }

    const { error: insertErr } = await supabase.from("service_backups").insert({
      user_id: service.user_id,
      service_id: serviceId,
      job_name: jobName,
      status,
      size_bytes: sizeBytes || null,
      duration_seconds: durationSeconds,
      details: rawBody.slice(0, /Failed Entries:/i.test(rawBody) ? 3000 : 500),   // con la lista completa de archivos
      backed_up_at: backedUpAt,
    });

    if (insertErr) {
      return new Response(JSON.stringify({ error: insertErr.message }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (status !== "failed") {
      const update: Record<string, unknown> = { last_backup_at: backedUpAt };
      if (sizeBytes) update.last_backup_size_bytes = sizeBytes;
      await supabase.from("services").update(update).eq("id", serviceId);
    }

    // No per-event email: backup-alert-digest sends one daily summary per client
    // when there are failed/warning backups, same as ingest-backup.

    return new Response(JSON.stringify({ success: true }), {
      status: 201, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
