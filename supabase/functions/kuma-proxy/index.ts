import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const ALLOWED_HOSTS = new Set((Deno.env.get("KUMA_ALLOWED_HOSTS") ?? "status.cenas-support.com").split(",").map(h => h.trim()).filter(Boolean));

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const url = new URL(req.url);
  const statusUrl = url.searchParams.get("url");

  if (!statusUrl) {
    return new Response(JSON.stringify({ error: "Missing url param" }), {
      status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const parsed = new URL(statusUrl);
    // La llama el portal del cliente sin sesión (verify_jwt desactivado): solo hacia nuestro Kuma,
    // para que no sirva de proxy abierto a cualquier sitio.
    if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.hostname)) {
      return new Response(JSON.stringify({ error: "Host not allowed" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const slug = parsed.pathname.replace(/^\/status\//, "").replace(/\/$/, "");
    if (!/^[a-z0-9_-]+$/i.test(slug)) throw new Error("Invalid slug");

    const apiUrl = `${parsed.origin}/api/status-page/heartbeat/${slug}`;
    const res = await fetch(apiUrl, { headers: { "Accept": "application/json" } });

    if (!res.ok) {
      return new Response(JSON.stringify({ error: "Kuma returned " + res.status }), {
        status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const data = await res.json();
    return new Response(JSON.stringify(data), {
      status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
