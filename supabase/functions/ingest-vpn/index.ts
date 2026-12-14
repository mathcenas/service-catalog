import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Recibe del MikroTik las sesiones VPN activas y los fallos de login de usuarios.
// SENSIBLE (usuario + IP de origen): escribe en vpn_events, tabla solo-interna (sin acceso share).
// NO devuelve datos. Autentica con service_id + X-Ingest-Secret, igual que los demás ingest.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, X-Ingest-Secret",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (s: unknown, n = 120) => (s == null ? null : String(s).slice(0, n));
const KEEP_FAIL_DAYS = 30;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  try {
    const body = await req.json();
    const { service_id, active, failures } = body;
    if (!service_id || !UUID_RE.test(service_id)) return new Response(JSON.stringify({ error: "service_id must be a valid UUID" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    const ingestSecret = req.headers.get("X-Ingest-Secret");
    if (!ingestSecret) return new Response(JSON.stringify({ error: "Missing X-Ingest-Secret header" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: service } = await admin.from("services").select("user_id, client_id, ingest_secret").eq("id", service_id).maybeSingle();
    if (!service) return new Response(JSON.stringify({ error: "Service not found" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    if (!service.ingest_secret || service.ingest_secret !== ingestSecret) return new Response(JSON.stringify({ error: "Invalid secret" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const now = new Date().toISOString();
    const base = { user_id: service.user_id, client_id: service.client_id ?? null, service_id };

    // Sesiones activas: snapshot. Se reemplaza el anterior de este router.
    const act = Array.isArray(active) ? active.slice(0, 200) : [];
    await admin.from("vpn_events").delete().eq("service_id", service_id).eq("kind", "active");
    if (act.length) {
      await admin.from("vpn_events").insert(act.map((a: any) => ({
        ...base, kind: "active",
        username: clip(a.user), vpn_service: clip(a.service, 16), src_ip: clip(a.src_ip, 64), vpn_ip: clip(a.vpn_ip, 64),
        uptime_s: Number.isFinite(Number(a.uptime_s)) ? Math.trunc(Number(a.uptime_s)) : null,
        occurred_at: now,
      })));
    }

    // Fallos: se agregan (append). El router manda solo los del último intervalo.
    const fails = Array.isArray(failures) ? failures.slice(0, 200) : [];
    let failN = 0;
    if (fails.length) {
      const rows = fails.map((f: any) => ({
        ...base, kind: "fail",
        username: clip(f.user), vpn_service: clip(f.service, 16), src_ip: clip(f.src_ip, 64),
        reason: clip(f.reason, 160),
        occurred_at: f.at && !isNaN(Date.parse(f.at)) ? new Date(f.at).toISOString() : now,
      }));
      const { error } = await admin.from("vpn_events").insert(rows);
      if (!error) failN = rows.length;
    }

    // Retención de fallos
    await admin.from("vpn_events").delete().eq("service_id", service_id).eq("kind", "fail")
      .lt("occurred_at", new Date(Date.now() - KEEP_FAIL_DAYS * 86_400_000).toISOString());

    return new Response(JSON.stringify({ ok: true, active: act.length, failures: failN }), { status: 201, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
