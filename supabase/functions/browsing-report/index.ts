import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Página /filtros/<token>: los filtros de navegación de la red de un cliente (mk-network-report 1.4.0+,
// payload.blocks) de los últimos 8 días. Sin sesión (verify_jwt desactivado): el token es la llave y
// solo devuelve los bloqueos (nada más del reporte del router: ni equipos, ni túneles, ni seguridad).

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, authorization",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!/^[a-z0-9-]{12,64}$/i.test(token)) return json({ error: "Enlace inválido" }, 400);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: tk } = await supabase.from("browsing_report_tokens")
    .select("client_id, label, revoked, clients(company_name)").eq("token", token).maybeSingle();
  if (!tk || tk.revoked) return json({ error: "Enlace inválido" }, 404);

  const { data: services } = await supabase.from("services").select("id").eq("client_id", tk.client_id);
  const ids = (services ?? []).map((s: { id: string }) => s.id);
  if (!ids.length) return json({ client: (tk as any).clients?.company_name ?? null, label: tk.label, beats: [] });

  const since = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const { data: rows, error } = await supabase.from("service_heartbeats")
    .select("service_id, received_at, blocks:payload->blocks")
    .in("service_id", ids).eq("source", "mk-network").gte("received_at", since)
    .not("payload->blocks", "is", null)
    .order("received_at", { ascending: true }).limit(1000);
  if (error) return json({ error: "No se pudo leer el reporte" }, 500);

  // Solo los campos que la página muestra
  const pick = (b: Record<string, unknown>) => ({
    comment: b.comment, src: b.src, src_list: b.src_list, src_mac: b.src_mac, device_name: b.device_name,
    dst_list: b.dst_list, tls_host: b.tls_host, packets: b.packets, disabled: b.disabled, sites: b.sites,
  });
  const beats = (rows ?? []).filter((r: any) => Array.isArray(r.blocks)).map((r: any) => ({
    service_id: r.service_id, received_at: r.received_at, payload: { blocks: r.blocks.map(pick) },
  }));
  return json({ client: (tk as any).clients?.company_name ?? null, label: tk.label, beats });
});
