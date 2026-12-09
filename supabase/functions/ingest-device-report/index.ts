import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Recibe la fila de un equipo desde device-report.ps1 y hace upsert por
// (cliente, hostname). Autentica con service_id + X-Ingest-Secret de un
// servicio del cliente (recomendado: uno dedicado "Inventario de equipos",
// porque el secret queda en el script que se distribuye a todas las PCs).

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://servicios.cenas-support.com",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Client-Info, Apikey, X-Ingest-Secret",
};

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown, max = 200): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json();
    const serviceId = body?.service_id;
    if (!serviceId || !UUID_RE.test(serviceId)) return json({ error: "service_id must be a valid UUID" }, 400);

    const hostname = str(body?.hostname, 63)?.toUpperCase();
    if (!hostname) return json({ error: "hostname is required" }, 400);

    const ingestSecret = req.headers.get("X-Ingest-Secret");
    if (!ingestSecret) return json({ error: "Missing X-Ingest-Secret header" }, 401);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: service, error: svcErr } = await admin
      .from("services")
      .select("user_id, client_id, ingest_secret")
      .eq("id", serviceId)
      .maybeSingle();

    if (svcErr || !service) return json({ error: "Service not found" }, 404);
    if (!service.ingest_secret || service.ingest_secret !== ingestSecret) {
      return json({ error: "Invalid secret" }, 401);
    }
    if (!service.client_id) return json({ error: "Service has no client" }, 400);

    // Modo apps (device-report.ps1 -Apps, cada 10 min): qué apps de la lista tiene abiertas el usuario.
    // Se guarda como heartbeat "pc-apps" con la misma forma que mk-apps (la página /filtros los suma).
    // Solo nombres de apps de la lista del script; nunca títulos de ventana ni páginas.
    if (body?.mode === "apps") {
      const apps = (Array.isArray(body?.apps) ? body.apps : []).slice(0, 40)
        .map((a: any) => ({
          app: str(a?.app, 60),
          minutes: (Array.isArray(a?.minutes) ? a.minutes : []).map(String).filter((m: string) => /^\d{2}:\d{2}$/.test(m)).slice(0, 60),
        }))
        .filter((a: { app: string | null }) => a.app);
      const { error: hbErr } = await admin.from("service_heartbeats").insert({
        user_id: service.user_id,
        service_id: serviceId,
        source: "pc-apps",
        status: "ok",
        payload: {
          script_version: str(body?.script_version, 20),
          devices: [{ device: hostname, device_name: hostname, user: str(body?.local_user, 100), blocked: [], allowed: apps }],
        },
      });
      if (hbErr) return json({ error: hbErr.message }, 500);
      return json({ success: true, hostname, apps: apps.length }, 200);
    }

    const lic = body?.office_license && typeof body.office_license === "object" ? body.office_license : null;
    const office_license = lic ? {
      product: str(lic.product, 120),
      product_id: str(lic.product_id, 80),
      state: str(lic.state, 60),
      account: str(lic.account, 200),
      kind: str(lic.kind, 30),
      expires: str(lic.expires, 40),
      others: str(lic.others, 200),   // otras licencias en el perfil (ej. una Familia personal)
      tenant_id: str(lic.tenant_id, 40),  // tenant de M365 de la licencia elegida (vacío = cuenta personal)
    } : null;

    // 2.1.7: todas las cuentas con sesión en Office (empresa o personal)
    const office_accounts = Array.isArray(body?.office_accounts)
      ? body.office_accounts.slice(0, 20).map((a: any) => ({
          email: str(a?.email, 200)?.toLowerCase() ?? null,
          tenant_id: str(a?.tenant_id, 40)?.toLowerCase() ?? null,
          kind: a?.kind === "personal" ? "personal" : "empresa",
        })).filter((a: any) => a.email)
      : null;

    // La cuenta de una licencia de empresa tiene que ser del mismo tenant. Los scripts viejos (y el 2.1.8 si no la
    // encuentra) mandan la cuenta principal del perfil, que puede ser personal (ej. una cuenta Microsoft creada con
    // un mail de Google Workspace): esa no se atribuye a la licencia de la empresa.
    if (office_license?.tenant_id && office_accounts) {
      const t = office_license.tenant_id.toLowerCase();
      const same = office_accounts.find((a: any) => a.tenant_id === t);
      const acc = office_license.account?.toLowerCase() ?? null;
      office_license.account = same?.email
        ?? (acc && office_accounts.some((a: any) => a.email === acc && (a.kind === "personal" || (a.tenant_id && a.tenant_id !== t))) ? null : office_license.account);
    }

    const hw = body?.hardware && typeof body.hardware === "object" ? body.hardware : {};
    const hardware = {
      manufacturer: str(hw.manufacturer, 100),
      model: str(hw.model, 100),
      serial: str(hw.serial, 100),
      ram_gb: num(hw.ram_gb),
      disk_total_gb: num(hw.disk_total_gb),
      disk_free_gb: num(hw.disk_free_gb),
      os_build: str(hw.os_build, 50),
      last_boot: str(hw.last_boot, 40),
      antivirus: str(hw.antivirus, 200),
      // 2.1.9: nombre completo de la PC (el hostname viene cortado en 15 caracteres)
      full_name: str(hw.full_name, 63),
      // 2.1.6: placas conectadas (cable/Wi-Fi) con IP y MAC, para cruzar con el router
      nics: Array.isArray(hw.nics) ? hw.nics.slice(0, 8).map((n: any) => ({
        ip: str(n?.ip, 45), mac: str(n?.mac, 17)?.toUpperCase() ?? null, kind: n?.kind === "wifi" ? "wifi" : "cable",
      })).filter((n: any) => n.mac) : undefined,
    };

    const { error: upErr } = await admin
      .from("device_reports")
      .upsert({
        user_id: service.user_id,
        client_id: service.client_id,
        service_id: serviceId,
        hostname,
        ip: str(body?.ip, 45),
        local_user: str(body?.local_user, 100),
        m365_user: str(body?.m365_user, 200),
        nas_user: str(body?.nas_user, 100),
        os: str(body?.os, 100),
        office: str(body?.office, 100),
        has_copilot: body?.has_copilot === true,
        ...(office_license ? { office_license } : {}),
        ...(office_accounts ? { office_accounts } : {}),
        hardware,
        script_version: str(body?.script_version, 20),
        reported_at: new Date().toISOString(),
      }, { onConflict: "client_id,hostname" });

    if (upErr) return json({ error: upErr.message }, 500);
    return json({ success: true, hostname }, 200);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});
