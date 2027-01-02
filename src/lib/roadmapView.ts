// Roadmap sin React: a quién se le escribe, qué pasó con cada correo y cómo se agrupa la lista.
import type { Client, RoadmapCategory, RoadmapItem, RoadmapStatus } from './supabase';

export const KIND_LABEL: Record<RoadmapCategory, string> = {
  problem: 'Problema', change_request: 'Cambio', visit: 'Visita', idea: 'Mejora', backup: 'Respaldo', payment: 'Pago', audit: 'Revisión de accesos',
};
export const KINDS = Object.keys(KIND_LABEL) as RoadmapCategory[];
export const STATUS_LABEL: Record<RoadmapStatus, string> = { Planned: 'Planificado', 'In Progress': 'En curso', 'Next Release': 'Por cerrar', Released: 'Hecho' };
/** Problemas y cambios: lo que el cliente ve como ticket en su portal. */
export const isTicketKind = (c: RoadmapCategory) => c === 'problem' || c === 'change_request';

export type RecipientOption = { email: string; label: string; source: string };
export type ContactRow = { client_id: string; name: string; email: string; role?: string | null };

const splitEmails = (v?: string | null) => (v || '').split(',').map(e => e.trim()).filter(Boolean);

/** Todas las direcciones posibles de un cliente: principal, alternativo, CC y lista de contactos */
export function recipientOptionsFor(client: Client | undefined, contacts: ContactRow[]): RecipientOption[] {
  if (!client) return [];
  const out: RecipientOption[] = [];
  const seen = new Set<string>();
  const add = (email: string, label: string, source: string) => {
    const key = email.toLowerCase();
    if (!email || seen.has(key)) return;
    seen.add(key);
    out.push({ email, label, source });
  };
  if (client.email) add(client.email, client.contact_name || client.company_name, 'Principal');
  if (client.alt_email) add(client.alt_email, client.alt_email, 'Alternativo');
  splitEmails(client.cc_emails).forEach(e => add(e, e, 'CC'));
  contacts.filter(c => c.client_id === client.id).forEach(c => add(c.email, c.name, c.role || 'Contacto'));
  return out;
}

/** Default histórico: principal + alternativo + CC */
export function defaultRecipients(client: Client | undefined): string[] {
  if (!client) return [];
  return Array.from(new Set([client.email, client.alt_email, ...splitEmails(client.cc_emails)].filter(Boolean) as string[]));
}

export function recipientsFor(item: RoadmapItem, client: Client | undefined): string[] {
  return item.notify_emails && item.notify_emails.length > 0 ? item.notify_emails : defaultRecipients(client);
}

export type EmailOpenRow = {
  roadmap_item_id: string; client_email: string; created_at: string;
  delivered_at: string | null; opened_at: string | null; resend_email_id: string | null;
};
export type EmailClickRow = { resend_email_id: string; clicked_at: string };

/** Estado del último envío a un destinatario de un ítem */
export type RecipientTracking = {
  email: string;
  sentAt: string;
  deliveredAt: string | null;
  openedAt: string | null;
  /** Primer clic que no parece de un escáner de seguridad */
  clickedAt: string | null;
  /** Hubo clics, pero todos con patrón de escáner */
  scannerOnly: boolean;
};

// Los filtros de seguridad (Safe Links de M365, Mimecast…) abren todos los links
// apenas llega el mail. Un clic dentro de esta ventana desde la entrega no cuenta.
const SCANNER_WINDOW_MS = 2 * 60 * 1000;

export function buildTracking(opens: EmailOpenRow[], clicks: EmailClickRow[]): Record<string, RecipientTracking[]> {
  const clicksById = new Map<string, string[]>();
  for (const c of clicks) {
    const list = clicksById.get(c.resend_email_id) ?? [];
    list.push(c.clicked_at);
    clicksById.set(c.resend_email_id, list);
  }
  // Último envío por (ítem, destinatario)
  const latest = new Map<string, EmailOpenRow>();
  for (const o of opens) {
    const key = `${o.roadmap_item_id}|${o.client_email.toLowerCase()}`;
    const prev = latest.get(key);
    if (!prev || o.created_at > prev.created_at) latest.set(key, o);
  }
  const out: Record<string, RecipientTracking[]> = {};
  for (const o of latest.values()) {
    const base = new Date(o.delivered_at ?? o.created_at).getTime();
    const times = (o.resend_email_id ? clicksById.get(o.resend_email_id) ?? [] : []).sort();
    const human = times.find(t => new Date(t).getTime() - base > SCANNER_WINDOW_MS) ?? null;
    (out[o.roadmap_item_id] ??= []).push({
      email: o.client_email,
      sentAt: o.created_at,
      deliveredAt: o.delivered_at,
      openedAt: o.opened_at,
      clickedAt: human,
      scannerOnly: times.length > 0 && !human,
    });
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.email.localeCompare(b.email));
  return out;
}


export const shortDate = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('es-UY', { day: 'numeric', month: 'short' }).replace('.', '');
export const todayIso = () => new Date().toLocaleDateString('en-CA');
/** Fecha que ya pasó en algo que sigue abierto. */
export const isOverdue = (i: RoadmapItem, today = todayIso()) => i.status !== 'Released' && !!i.scheduled_date && i.scheduled_date < today;

/** Una frase sobre el correo, para la fila: "Sin avisar", "Avisado 19 nov, lo abrió 1 de 3". */
export function mailSummary(item: RoadmapItem, tracking: RecipientTracking[]): string {
  if (!item.client_id) return '';
  const sent = item.notified_at ?? tracking.map(t => t.sentAt).sort().pop();
  if (!sent) return 'Sin avisar';
  const base = `Avisado ${shortDate(sent)}`;
  if (!tracking.length) return base;
  const seen = tracking.filter(t => t.openedAt || t.clickedAt).length;
  if (!seen) return `${base}, sin abrir`;
  return tracking.length === 1 ? `${base}, lo abrió` : `${base}, lo abrió ${seen} de ${tracking.length}`;
}

export const ARCHIVE_AFTER_DAYS = 60;
export type RoadmapGroups = Record<'active' | 'planned' | 'done' | 'archived', RoadmapItem[]>;

/** En curso: lo último tocado primero. Planificado: por fecha. Lo hecho hace más de 60 días queda archivado. */
export function groupItems(items: RoadmapItem[], now = Date.now()): RoadmapGroups {
  const touch = (i: RoadmapItem) => i.updated_at || i.created_at;
  const byRecent = (a: RoadmapItem, b: RoadmapItem) => touch(b).localeCompare(touch(a));
  const date = (i: RoadmapItem) => i.scheduled_date || '9999';
  const limit = new Date(now - ARCHIVE_AFTER_DAYS * 86_400_000).toISOString();
  const released = items.filter(i => i.status === 'Released').sort(byRecent);
  return {
    active: items.filter(i => i.status === 'In Progress' || i.status === 'Next Release').sort(byRecent),
    planned: items.filter(i => i.status === 'Planned').sort((a, b) => date(a).localeCompare(date(b)) || byRecent(a, b)),
    done: released.filter(i => touch(i) >= limit),
    archived: released.filter(i => touch(i) < limit),
  };
}
