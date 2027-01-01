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

  try {
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      await logReject(req, "ingest-heartbeat", "bad_json");
      return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const { service_id, source, payload, status, message } = body;
    const reject = (reason: Parameters<typeof logReject>[2], detail?: string) =>
      logReject(req, "ingest-heartbeat", reason, { serviceId: service_id, source, detail });

    const ingestSecret = req.headers.get("X-Ingest-Secret");
    if (!ingestSecret) {
      await reject("no_secret");
      return new Response(
        JSON.stringify({ error: "Missing X-Ingest-Secret header" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (!service_id) {
      await reject("bad_data", "Falta el service_id");
      return new Response(
        JSON.stringify({ error: "service_id is required" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: service, error: svcErr } = await supabaseAdmin
      .from("services")
      .select("user_id, ingest_secret, ip_public, ip_internal, server_ip, specifications, name, mac_address, infrastructure_type, site_id")
      .eq("id", service_id)
      .maybeSingle();

    if (svcErr || !service) {
      await reject("unknown_service");
      return new Response(
        JSON.stringify({ error: "Service not found" }),
        {
          status: 404,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    if (!service.ingest_secret || service.ingest_secret !== ingestSecret) {
      await reject("bad_secret", service.ingest_secret ? "" : "El servicio todavía no tiene secreto generado");
      return new Response(
        JSON.stringify({ error: "Invalid secret" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { error: insertErr } = await supabaseAdmin
      .from("service_heartbeats")
      .insert({
        user_id: service.user_id,
        service_id,
        source: source || "speedtest",
        payload: payload || {},
        status: status || "ok",
        message: message || null,
      });

    // Auto-update service fields from system-health heartbeats.
    if (source === "system-health" && payload) {
      const svcUpdate: Record<string, unknown> = {};

      // IPs
      const reportedPublic   = typeof payload.public_ip === "string" ? payload.public_ip.trim() : null;
      const reportedInternal = typeof payload.local_ip  === "string" ? payload.local_ip.trim()  : null;
      if (reportedPublic   && reportedPublic   !== service.ip_public)   svcUpdate.ip_public   = reportedPublic;
      if (reportedInternal && reportedInternal !== service.ip_internal) svcUpdate.ip_internal = reportedInternal;
      // "Server IP" (cargada a mano): se corrige sola si es una IP privada que el equipo ya no tiene.
      // Si el equipo la sigue teniendo (ej. una segunda IP para un servicio) se respeta.
      const localIps = Array.isArray(payload.local_ips) ? (payload.local_ips as unknown[]).map(String)
        : typeof payload.local_ips === "string" ? [payload.local_ips] : null;
      const isPrivate = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
      const curServerIp = String(service.server_ip ?? "").trim();
      if (reportedInternal && isPrivate(reportedInternal) && localIps?.length && localIps.includes(reportedInternal)
          && (!curServerIp || (isPrivate(curServerIp) && !localIps.includes(curServerIp)))) {
        svcUpdate.server_ip = reportedInternal;
      }

      // Hardware specs — merge into existing specs JSONB, only overwrite when value is present
      const specsUpdate: Record<string, unknown> = {};
      const cpuModel   = typeof payload.cpu_model    === "string" ? payload.cpu_model.trim()    : null;
      const cpuName    = typeof payload.cpu_name     === "string" ? payload.cpu_name.trim()     : null;
      const cpuCores   = typeof payload.cpu_cores    === "number" ? payload.cpu_cores            : null;
      const cpuThreads = typeof payload.cpu_threads  === "number" ? payload.cpu_threads          : null;
      const ramGB      = typeof payload.ram_total_gb === "number" ? payload.ram_total_gb         : null;
      const osName     = typeof payload.os_name      === "string" ? payload.os_name.trim()      : null;
      const osCaption  = typeof payload.os_caption   === "string" ? payload.os_caption.trim()   : null;
      const hostname   = typeof payload.hostname     === "string" ? payload.hostname.trim()     : null;
      const diskPct    = typeof payload.disk_pct     === "number" ? payload.disk_pct             : null;
      const diskFreeGB = typeof payload.disk_free_gb === "number" ? payload.disk_free_gb         : null;
      const diskTotalGB= typeof payload.disk_total_gb=== "number" ? payload.disk_total_gb        : null;

      if (cpuModel || cpuName)  specsUpdate.cpu        = cpuModel || cpuName;
      if (cpuCores)             specsUpdate.cpu_cores  = cpuCores;
      if (cpuThreads)           specsUpdate.cpu_threads= cpuThreads;
      if (ramGB)                specsUpdate.ram        = `${ramGB} GB`;
      if (osName || osCaption)  specsUpdate.os         = osName || osCaption;
      if (hostname)             specsUpdate.hostname   = hostname;
      if (diskPct != null)      specsUpdate.disk_used_pct = diskPct;
      if (diskFreeGB != null)   specsUpdate.disk_free_gb  = diskFreeGB;
      if (diskTotalGB != null)  specsUpdate.disk_total_gb = diskTotalGB;

      // IP de Tailscale: Windows la manda suelta (tailscale_ip), Linux dentro de tailscale.self
      const tsIp = typeof payload.tailscale_ip === "string" ? payload.tailscale_ip.trim()
        : typeof payload.tailscale?.self?.ip === "string" ? String(payload.tailscale.self.ip).trim() : null;
      if (tsIp && /^100\.\d+\.\d+\.\d+$/.test(tsIp)) specsUpdate.tailscale_ip = tsIp;

      if (Object.keys(specsUpdate).length > 0) {
        const existingSpecs = (service.specifications && typeof service.specifications === "object") ? service.specifications as Record<string, unknown> : {};
        svcUpdate.specifications = { ...existingSpecs, ...specsUpdate };
      }

      // Uso de disco y RAM: el portal del cliente los muestra como barras en la ficha del servicio
      const ramPct = typeof payload.ram_pct === "number" ? payload.ram_pct : null;
      if (diskPct != null) svcUpdate.storage_used_pct = Math.round(diskPct);
      if (ramPct != null) svcUpdate.ram_used_pct = Math.round(ramPct);
      if (diskPct != null || ramPct != null) svcUpdate.resource_updated_at = new Date().toISOString();

      // Solo si están vacíos (lo cargado a mano no se pisa): MAC de la placa principal (para unir el
      // equipo con lo que descubre el router en el mapa) y tipo de infraestructura (un VPS tiene la
      // IP pública en su propia placa)
      const mac = typeof payload.mac_address === "string" ? payload.mac_address.trim().toUpperCase() : "";
      if (!service.mac_address && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) svcUpdate.mac_address = mac;
      if (!service.infrastructure_type && reportedPublic && reportedInternal && reportedPublic === reportedInternal) {
        svcUpdate.infrastructure_type = "Cloud";
      }

      if (Object.keys(svcUpdate).length > 0) {
        await supabaseAdmin.from("services").update(svcUpdate).eq("id", service_id);
      }
    }

    // source = "mk-network" (scripts/mikrotik/mk-network-report.rsc): IP pública, LAN y datos
    // del router quedan en el servicio. Sin claves: el script solo manda claves públicas.
    if (source === "mk-network" && payload && typeof payload === "object") {
      try {
        const svcUpdate: Record<string, unknown> = {};
        const pub = typeof payload.public_ip === "string" ? payload.public_ip.trim() : "";
        if (pub && pub !== service.ip_public) svcUpdate.ip_public = pub;
        const lans = Array.isArray(payload.lans) ? payload.lans : [];
        // La LAN es la primera red de una interfaz real: "*B" es una interfaz borrada y las de loopback no son la oficina
        const firstLan = lans.find((l: any) => typeof l?.address === "string" && !/^\*|loopback/i.test(String(l?.interface ?? "")))
          ?? lans.find((l: any) => typeof l?.address === "string");
        const lanIp = firstLan ? String(firstLan.address).split("/")[0] : "";
        if (lanIp && lanIp !== service.ip_internal) svcUpdate.ip_internal = lanIp;

        const specsUpdate: Record<string, unknown> = {};
        if (typeof payload.board === "string" && payload.board) specsUpdate.model = payload.board;
        if (typeof payload.routeros_version === "string" && payload.routeros_version) specsUpdate.routeros_version = payload.routeros_version;
        if (typeof payload.identity === "string" && payload.identity) specsUpdate.hostname = payload.identity;
        if (typeof payload.ddns_name === "string" && payload.ddns_name) specsUpdate.ddns_name = payload.ddns_name;
        const nets = lans.map((l: any) => l?.network).filter((n: unknown) => typeof n === "string");
        if (nets.length) specsUpdate.lan_networks = [...new Set(nets)];
        const wg = Array.isArray(payload.wireguard) ? payload.wireguard : [];
        if (wg.length) {
          specsUpdate.wireguard = wg.map((w: any) => ({
            name: w?.name, address: w?.address, listen_port: w?.listen_port,
            peers: (Array.isArray(w?.peers) ? w.peers : []).map((p: any) => ({
              name: p?.name || p?.comment || "", endpoint: p?.endpoint || "", allowed_address: p?.allowed_address || "",
            })),
          }));
        }
        if (Object.keys(specsUpdate).length) {
          const existingSpecs = (service.specifications && typeof service.specifications === "object") ? service.specifications as Record<string, unknown> : {};
          svcUpdate.specifications = { ...existingSpecs, ...specsUpdate };
        }
        // MAC del router: une el servicio con el equipo que descubre el mapa
        const rMac = typeof payload.router_mac === "string" ? payload.router_mac.trim().toUpperCase() : "";
        if (!service.mac_address && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(rMac)) svcUpdate.mac_address = rMac;
        if (Object.keys(svcUpdate).length) {
          await supabaseAdmin.from("services").update(svcUpdate).eq("id", service_id);
        }
      } catch (e) {
        console.error("mk-network: no se pudo actualizar el servicio", e);
      }

      // Vecinos LLDP/CDP/MNDP (script 1.1.0+): van al mapa del sitio del router, con la misma lógica
      // que net-topology-report.rsc (ingest-net-topology). Sin sitio asignado no hay mapa que armar.
      const topo = payload.topology;
      if (service.site_id && topo && Array.isArray(topo.devices) && topo.devices.length) {
        try {
          // Llamada interna entre funciones (no sale del servidor): pasa la verificación de JWT
          const anon = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
          const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/ingest-net-topology`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json", "X-Ingest-Secret": ingestSecret,
              apikey: anon, Authorization: `Bearer ${anon}`,
            },
            body: JSON.stringify({
              site_id: service.site_id, source: "mikrotik",
              devices: topo.devices, edges: Array.isArray(topo.edges) ? topo.edges : [],
            }),
          });
          if (!r.ok) console.error("mk-network: topología", r.status, (await r.text()).slice(0, 200));
        } catch (e) {
          console.error("mk-network: no se pudo mandar la topología", e);
        }
      }

      // Equipos de la LAN (tabla ARP): solo se guardan en los sitios que lo activaron (sites.keep_lan_hosts).
      // A los que ya existen (vecinos o guardados antes) solo se les actualiza IP, puerto y última vez visto:
      // nombre, tipo, visibilidad y servicio asignados a mano no se tocan. Nunca se borra ninguno.
      const hosts = Array.isArray(payload.hosts) ? payload.hosts : [];
      if (service.site_id && hosts.length) {
        try {
          const { data: site } = await supabaseAdmin.from("sites").select("keep_lan_hosts").eq("id", service.site_id).maybeSingle();
          if (site?.keep_lan_hosts) {
            const now = new Date().toISOString();
            const macRe = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
            const seen = new Map<string, { ip: string; port: string; host: string; comment: string }>();
            for (const h of hosts) {
              const mac = String(h?.mac ?? "").trim().toUpperCase();
              if (macRe.test(mac)) seen.set(mac, {
                ip: String(h?.ip ?? ""), port: String(h?.port ?? ""),
                host: String(h?.name ?? "").trim().slice(0, 60), comment: String(h?.comment ?? "").trim().slice(0, 80),
              });
            }
            const { data: existing } = await supabaseAdmin.from("net_devices")
              .select("mac_address, name, ip_address, raw_data").eq("site_id", service.site_id).in("mac_address", [...seen.keys()]);
            const known = new Map((existing ?? []).map((d: any) => [String(d.mac_address).toUpperCase(), d]));
            // mk-network 1.4.3+: nombre del lease del DHCP (comentario puesto a mano, si no el host-name del equipo).
            // Reemplaza solo un nombre automático (la IP o la MAC); uno puesto a mano en el portal no se toca.
            const dhcpName = (h: { host: string; comment: string }) => h.comment || h.host;
            // Uno por uno (un upsert parcial choca con el NOT NULL de name)
            const updates = [...seen].filter(([m]) => known.has(m)).map(([m, h]) => {
              const prev = known.get(m);
              const raw = prev?.raw_data;
              const autoName = !prev?.name || prev.name === prev.ip_address || prev.name.toUpperCase() === m || /^\d+\.\d+\.\d+\.\d+$/.test(prev.name);
              const nm = dhcpName(h);
              return supabaseAdmin.from("net_devices").update({
                ip_address: h.ip || null, last_seen: now, updated_at: now,
                ...(nm && autoName ? { name: nm } : {}),
                raw_data: { ...(raw && typeof raw === "object" ? raw : {}), lan_port: h.port,
                  ...(h.host ? { dhcp_host: h.host } : {}), ...(h.comment ? { dhcp_comment: h.comment } : {}) },
              }).eq("site_id", service.site_id).eq("mac_address", m);
            });
            const inserts = [...seen].filter(([m]) => !known.has(m)).map(([m, h]) => ({
              site_id: service.site_id, mac_address: m, ip_address: h.ip || null, name: dhcpName(h) || h.ip || m,
              device_type: "endpoint", status: "online", source: "mikrotik-lan",
              raw_data: { lan_port: h.port, ...(h.host ? { dhcp_host: h.host } : {}), ...(h.comment ? { dhcp_comment: h.comment } : {}) },
              last_seen: now, updated_at: now,
            }));
            const failed = (await Promise.all(updates)).filter(r => r.error).length;
            if (failed) console.error(`mk-network: hosts (actualizar) ${failed} con error`);
            if (inserts.length) {
              const { error } = await supabaseAdmin.from("net_devices").insert(inserts);
              if (error) console.error("mk-network: hosts (nuevos)", error.message);
            }
          }
        } catch (e) {
          console.error("mk-network: no se pudieron guardar los equipos de la LAN", e);
        }
      }
    }

    // source = "rdp" — persistir anydesk_id en specifications
    if (source === "rdp" && payload) {
      // Solo IDs válidos (numérico o alias nombre@ad). Scripts < 1.9.3 mandaban "a" por un bug.
      const raw = payload.anydesk_id != null ? String(payload.anydesk_id).replace(/\s/g, "") : "";
      const anydeskId = /^(\d{6,12}|[\w.-]+@[\w.-]+)$/.test(raw) ? raw : null;
      if (anydeskId) {
        const existingSpecs = (service.specifications && typeof service.specifications === "object") ? service.specifications as Record<string, unknown> : {};
        if (existingSpecs.anydesk_id !== anydeskId) {
          await supabaseAdmin.from("services").update({
            specifications: { ...existingSpecs, anydesk_id: anydeskId },
          }).eq("id", service_id);
        }
      }
    }

    if (insertErr) {
      await reject("db_error", insertErr.message);
      return new Response(
        JSON.stringify({ error: insertErr.message }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    return new Response(
      JSON.stringify({ success: true, received_at: new Date().toISOString() }),
      {
        status: 201,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
