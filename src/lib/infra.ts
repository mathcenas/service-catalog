// Ayudas comunes de las pestañas de Infraestructura (sin React).

export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* sin permiso para copiar */ }
    document.body.removeChild(ta);
  }
}

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Busca sin tildes ni mayúsculas en cualquiera de los valores */
export const matches = (q: string, ...values: (string | null | undefined)[]) => !q.trim() || values.some(v => v && norm(v).includes(norm(q.trim())));

/** Notas internas de un servicio (critical_notes): cómo entrar, cómo quedó armado, incidentes. El cliente no las ve. */
export type Note = { id: string; site_service_id: string | null; label: string | null; body: string; kind: string; pinned: boolean; created_at: string };
export const NOTE_COLS = 'id, site_service_id, label, body, kind, pinned, created_at';
export const sortNotes = (notes: Note[]) => [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at.localeCompare(a.created_at));
