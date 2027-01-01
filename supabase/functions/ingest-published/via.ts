// Por dónde llega un dominio, según a qué IP apunta el DNS.
export type Via = "cloudflare" | "directo" | "otro" | "sin_dns";

// https://www.cloudflare.com/ips-v4
const CLOUDFLARE = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
  "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14",
  "172.64.0.0/13", "131.0.72.0/22"];
const num = (ip: string) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
const inRange = (ip: string, cidr: string) => {
  const [base, bits] = cidr.split("/");
  const size = 2 ** (32 - Number(bits));
  return Math.floor(num(ip) / size) === Math.floor(num(base) / size);
};

/** dns: respuesta de DNS sobre HTTPS. null = no se pudo saber (se reintenta en el próximo reporte) */
export function classify(dns: { Status?: number; Answer?: { type?: number; data?: string }[] } | null, serverIps: (string | null)[]): Via | null {
  if (!dns || (dns.Status !== 0 && dns.Status !== 3)) return null;
  const ips = (dns.Answer ?? []).filter(a => a.type === 1 && a.data).map(a => a.data!);
  if (!ips.length) return "sin_dns";
  if (ips.some(ip => CLOUDFLARE.some(c => inRange(ip, c)))) return "cloudflare";
  const own = serverIps.filter(Boolean);
  if (!own.length) return null;
  return ips.some(ip => own.includes(ip)) ? "directo" : "otro";
}

export async function lookup(host: string, serverIps: (string | null)[]): Promise<Via | null> {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?type=A&name=${encodeURIComponent(host)}`,
      { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) });
    return r.ok ? classify(await r.json(), serverIps) : null;
  } catch { return null; }
}
