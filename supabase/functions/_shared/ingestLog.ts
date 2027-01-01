import { createClient } from "npm:@supabase/supabase-js@2";

// Registra un envío que no se guardó (Telemetría → Envíos). Nunca corta la respuesta al equipo: si falla, solo avisa
// en el log. El secreto se usa para ver si es de otro servicio; no se guarda.
export type RejectReason = "no_secret" | "bad_secret" | "unknown_service" | "bad_json" | "bad_data" | "db_error" | "duplicate";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function logReject(req: Request, fn: string, reason: RejectReason, o: { serviceId?: unknown; source?: unknown; detail?: string } = {}) {
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const id = String(o.serviceId ?? "").trim();
    const isId = UUID.test(id);
    // Un ID mal copiado no se muestra: alguien pudo pegar el secreto en su lugar
    const detail = o.detail ?? (reason !== "unknown_service" ? "" : isId ? `ID ${id}` : "El ID no tiene el formato correcto");
    const { error } = await db.rpc("log_ingest_reject", {
      p_service: isId ? id : null, p_function: fn, p_source: typeof o.source === "string" ? o.source : "",
      p_reason: reason, p_detail: detail,
      p_ip: (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim(),
      p_secret: req.headers.get("X-Ingest-Secret"),
    });
    if (error) console.error(`[${fn}] registro de envíos:`, error.message);
  } catch (e) {
    console.error(`[${fn}] registro de envíos:`, e instanceof Error ? e.message : e);
  }
}
