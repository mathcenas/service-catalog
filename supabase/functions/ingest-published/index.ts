import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { lookup } from "./via.ts";

// Lo que cada servidor publica (dominios de Nginx Proxy Manager, Tailscale, Cloudflare), informado por
// system-health. Va a published_services y no a service_heartbeats, que el portal del cliente puede leer.
//   POST { service_id, items: [{ source, address, scheme, target, public, restricted }], legacy?: [texto] }
// legacy: restos del agente de monitoreo viejo en el equipo (tabla interna legacy_agents); [] = revisado, no hay.
// Lo que se carga a mano en el portal (client_id, note) no se toca. Lo que deja de venir no se borra: queda con
// su last_seen viejo y el portal lo muestra como "ya no se ve".

const SOURCES = ["npm", "tailscale-serve", "tailscale-funnel", "cloudflared"];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

// Una vez por día y por dominio: ¿pasa por el proxy de Cloudflare o va directo al servidor? Si falla, no corta el reporte.
// deno-lint-ignore no-explicit-any
async function checkVia(supabase: any, serviceId: string, ips: (string | null)[]) {
  try {
    const before = new Date(Date.now() - 23 * 3_600_000).toISOString();
    const { data } = await supabase.from("published_services").select("id, address").eq("service_id", serviceId).eq("source", "npm")
      .or(`via_checked_at.is.null,via_checked_at.lt.${before}`).order("via_checked_at", { nullsFirst: true }).limit(40);
    await Promise.all((data ?? []).map(async (p: { id: string; address: string }) => {
      const host = p.address.split(/[/:]/)[0];
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /\.(local|lan|home)$/.test(host) || /^[\d.]+$/.test(host)) return;
      const via = await lookup(host, ips);
      if (!via) return;
      const { error } = await supabase.from("published_services").update({ via, via_checked_at: new Date().toISOString() }).eq("id", p.id);
      if (error) console.error("[ingest-published] via:", error.message);
    }));
  } catch (e) {
    console.error("[ingest-published] via:", e instanceof Error ? e.message : e);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = req.headers.get("X-Ingest-Secret");
  if (!secret) return json({ error: "Missing X-Ingest-Secret header" }, 401);
  const body = await req.json().catch(() => null);
  if (!body?.service_id || !Array.isArray(body.items)) return json({ error: "service_id e items son obligatorios" }, 400);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: service } = await supabase.from("services").select("user_id, ingest_secret, ip_public, server_ip").eq("id", body.service_id).maybeSingle();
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
    await checkVia(supabase, body.service_id, [service.ip_public, service.server_ip]);
  }
  if (Array.isArray(body.legacy)) {
    const found = body.legacy.slice(0, 30).map((v: unknown) => text(v, 200)).filter(Boolean);
    const { error } = await supabase.from("legacy_agents").upsert({ service_id: body.service_id, user_id: service.user_id, found, seen_at: now });
    if (error) return json({ error: error.message }, 500);
  }
  return json({ success: true, saved: rows.size }, 201);
});
