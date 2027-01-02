import { useEffect, useState } from 'react';
import { supabase, type Client, type RoadmapCategory, type Service } from '../../lib/supabase';
import { KIND_LABEL, KINDS } from '../../lib/roadmapView';
import { field, label } from './ItemRow';

type TtProject = { tt_project_id: string; project_name: string; is_default: boolean };
export type NewItemData = {
  title: string; description: string; category: RoadmapCategory; client_id: string; service_id: string; scheduled_date: string;
  amount: string; requested_by: string; is_public: boolean; ttProjectId: string;
};

export function NewItem({ clients, services, clientId, onSave, onCancel }: {
  clients: Client[]; services: Service[]; clientId: string; onSave: (d: NewItemData) => Promise<string | null>; onCancel: () => void;
}) {
  const [d, setD] = useState<NewItemData>({ title: '', description: '', category: 'problem', client_id: clientId, service_id: '', scheduled_date: '', amount: '', requested_by: '', is_public: false, ttProjectId: '' });
  const [projects, setProjects] = useState<TtProject[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (p: Partial<NewItemData>) => setD(prev => ({ ...prev, ...p }));

  const ttClient = clients.find(c => c.id === d.client_id)?.task_tracker_id;
  useEffect(() => {
    let alive = true;
    setProjects([]); setD(prev => ({ ...prev, ttProjectId: '' }));
    if (!ttClient) return;
    supabase.from('task_tracker_projects').select('tt_project_id, project_name, is_default').eq('tt_client_id', ttClient).order('project_name')
      .then(({ data }) => { if (!alive) return;
        const list = (data as TtProject[]) ?? [];
        setProjects(list);
        const def = list.find(p => p.is_default) ?? (list.length === 1 ? list[0] : undefined);
        if (def) setD(prev => ({ ...prev, ttProjectId: def.tt_project_id }));
      });
    return () => { alive = false; };
  }, [ttClient]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!d.title.trim()) return;
    setBusy(true);
    const err = await onSave(d);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
      <label className={label}>Título
        <input autoFocus value={d.title} onChange={e => set({ title: e.target.value })} className={`mt-1 ${field}`} placeholder="Ej.: Cambiar el disco del servidor de respaldo" /></label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={label}>Tipo
          <select value={d.category} onChange={e => set({ category: e.target.value as RoadmapCategory })} className={`mt-1 ${field}`}>{KINDS.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></label>
        <label className={label}>Cliente
          <select value={d.client_id} onChange={e => set({ client_id: e.target.value, service_id: '' })} className={`mt-1 ${field}`}>
            <option value="">Ninguno</option>{clients.filter(c => c.status === 'Active').map(c => <option key={c.id} value={c.id}>{c.company_name}</option>)}</select></label>
        <label className={label}>Fecha
          <input type="date" value={d.scheduled_date} onChange={e => set({ scheduled_date: e.target.value })} className={`mt-1 ${field}`} /></label>
      </div>
      <label className={label}>Descripción
        <textarea value={d.description} onChange={e => set({ description: e.target.value })} rows={4} className={`mt-1 resize-y ${field}`} /></label>
      <details>
        <summary className="cursor-pointer text-[13px] font-semibold text-cyan-700">Más datos</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          <label className={label}>Servicio
            <select value={d.service_id} onChange={e => set({ service_id: e.target.value })} className={`mt-1 ${field}`}>
              <option value="">Ninguno</option>{services.filter(s => !d.client_id || s.client_id === d.client_id).map(s => <option key={s.id} value={s.id}>{s.business_name || s.name}</option>)}</select></label>
          <label className={label}>Horas estimadas
            <input inputMode="decimal" value={d.amount} onChange={e => set({ amount: e.target.value })} className={`mt-1 ${field}`} /></label>
          <label className={label}>Lo pidió
            <input value={d.requested_by} onChange={e => set({ requested_by: e.target.value })} className={`mt-1 ${field}`} /></label>
        </div>
      </details>
      <div className="space-y-2 text-sm text-slate-700">
        {d.client_id && <label className="flex items-center gap-2"><input type="checkbox" checked={d.is_public} onChange={e => set({ is_public: e.target.checked })} className="accent-cyan-700" /> Visible en el portal del cliente</label>}
        {projects.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!d.ttProjectId} className="accent-cyan-700"
              onChange={e => set({ ttProjectId: e.target.checked ? (projects.find(p => p.is_default) ?? projects[0]).tt_project_id : '' })} /> Crear también la tarea en TaskTracker</label>
            {d.ttProjectId && projects.length > 1 && <select aria-label="Proyecto de TaskTracker" value={d.ttProjectId} onChange={e => set({ ttProjectId: e.target.value })} className={`${field} !w-auto !py-1`}>{projects.map(p => <option key={p.tt_project_id} value={p.tt_project_id}>{p.project_name}</option>)}</select>}
          </div>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !d.title.trim()} className="rounded-lg bg-[#0B192C] px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50">{busy ? 'Guardando…' : 'Agregar'}</button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:border-slate-300">Cancelar</button>
      </div>
    </form>
  );
}
