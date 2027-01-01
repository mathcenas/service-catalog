// Cómo se entra a cada dirección publicada (published_services), en palabras. Lo usan Red → Publicado y el buscador.
export type Via = 'cloudflare' | 'directo' | 'otro' | 'sin_dns';
export type Published = { source: string; is_public: boolean; restricted: boolean; via?: Via | null };

export function accessLabel(p: Published): string {
  const how = p.source === 'cloudflared' ? 'Desde cualquier lado, por túnel de Cloudflare'
    : p.source === 'tailscale-funnel' ? 'Desde cualquier lado, por Tailscale Funnel'
    : p.source === 'tailscale-serve' || !p.is_public ? 'Solo con Tailscale'
    : p.via === 'cloudflare' ? 'Desde cualquier lado, pasa por Cloudflare'
    : p.via === 'directo' ? 'Desde cualquier lado, directo al servidor'
    : p.via === 'otro' ? 'El dominio apunta a otro servidor'
    : p.via === 'sin_dns' ? 'El dominio no existe en el DNS'
    : 'Desde cualquier lado';
  return p.restricted ? `${how}, con restricción en el proxy` : how;
}
