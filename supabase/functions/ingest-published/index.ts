import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Lo que cada servidor publica (dominios de Nginx Proxy Manager, Tailscale, Cloudflare), informado por
// system-health. Va a published_services y no a service_heartbeats, que el portal del cliente puede leer.
//   POST { service_id, items: [{ source, address, scheme, target, public, restricted }] }
// Lo que se carga a mano en el portal (client_id, note) no se toca. Lo que deja de venir no se borra: queda con
// su last_seen viejo y el portal lo muestra como "ya no se ve".

const SOURCES = ["npm", "tailscale-serve", "tailscale-funnel", "cloudflared"];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = req.headers.get("X-Ingest-Secret");
  if (!secret) return json({ error: "Missing X-Ingest-Secret header" }, 401);
  const body = await req.json().catch(() => null);
  if (!body?.service_id || !Array.isArray(body.items)) return json({ error: "service_id e items son obligatorios" }, 400);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: service } = await supabase.from("services").select("user_id, ingest_secret").eq("id", body.service_id).maybeSingle();
  if (!service?.ingest_secret || service.ingest_secret !== secret) return json({ error: "Invalid credentials" }, 401);

  const now = new Date().toISOString();
  const rows = new Map<string, Record<string, unknown>>();
  for (const i of body.items.slice(0, 500)) {
    const address = text(i?.address, 253)?.toLowerCase();
    if (!address || !SOURCES.includes(i?.source)) continue;
    rows.set(`${i.source}|${address}`, {
      user_id: service.user_id, service_id: body.service_id, source: i.source, address,
      scheme: text(i.scheme, 10),
      target: text(i.target, 300)?.replace(/\/\/[^/@\s]+@/, "//") ?? null,   // sin usuario:clave
      is_public: i.public !== false, restricted: i.restricted === true, last_seen: now,
    });
  }
  if (rows.size) {
    const { error } = await supabase.from("published_services").upsert([...rows.values()], { onConflict: "service_id,source,address" });
    if (error) return json({ error: error.message }, 500);
  }
  return json({ success: true, saved: rows.size }, 201);
});
