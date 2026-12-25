import { useState } from 'react';
import { Check, Pencil, Sparkles } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { appKind, appKey, type Detected } from '../lib/appKinds';

/** Lo detectado en un equipo que todavía no está en client_apps: se marca lo que el cliente puede ver y se agrega junto. */
export function DetectedPicker({ detected, serviceId, clientId, sortFrom, onAdded, onEdit }: {
  detected: Detected[]; serviceId: string; clientId: string; sortFrom: number; onAdded: () => void; onEdit?: (d: Detected) => void;
}) {
  const { user } = useAuth();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const chosen = detected.filter(d => picked.has(appKey(d)));
  if (!detected.length) return null;

  const toggle = (d: Detected) => setPicked(prev => {
    const next = new Set(prev);
    if (!next.delete(appKey(d))) next.add(appKey(d));
    return next;
  });
  const add = async () => {
    if (!user || !chosen.length) return;
    setSaving(true); setError('');
    // Sin notas: la ruta, el nombre del servicio de Windows y el estado son datos internos
    const { error: err } = await supabase.from('client_apps').insert(chosen.map((d, i) => ({
      user_id: user.id, client_id: clientId, service_id: serviceId, kind: d.kind, name: d.name, sort_order: sortFrom + i,
    })));
    setSaving(false);
    if (err) { setError(err.message); return; }
    setPicked(new Set());
    onAdded();
  };

  return (
    <div className="rounded-lg border border-dashed border-gray-300 p-2.5 space-y-2">
      <p className="text-xs text-gray-600"><Sparkles className="w-3.5 h-3.5 inline -mt-0.5" /> <span className="font-medium">Detectado, solo interno.</span> Marcá lo que el cliente puede ver en su portal.</p>
      <div className="flex flex-wrap gap-1.5">
        {detected.map(d => {
          const on = picked.has(appKey(d));
          return (
            <button key={appKey(d)} type="button" aria-pressed={on} onClick={() => toggle(d)} title={`${appKind(d.kind).label}${d.notes ? ` · ${d.notes}` : ''}`}
              className={`inline-flex items-center gap-1 text-xs border rounded-full px-2 py-0.5 max-w-full ${on ? 'border-blue-500 bg-blue-50 text-blue-800' : 'border-gray-200 bg-white text-gray-700 hover:border-blue-400'}`}>
              {on ? <Check className="w-3 h-3 shrink-0" /> : <span aria-hidden="true">{appKind(d.kind).icon}</span>}
              <span className="truncate">{d.name}</span>
              {!d.running && <span className="text-red-600 shrink-0">· detenido</span>}
            </button>
          );
        })}
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <button type="button" onClick={() => setPicked(chosen.length === detected.length ? new Set() : new Set(detected.map(appKey)))} className="text-blue-600 hover:text-blue-700 font-medium">
          {chosen.length === detected.length ? 'Desmarcar todos' : 'Marcar todos'}
        </button>
        {chosen.length > 0 && (
          <button type="button" onClick={add} disabled={saving} className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-md disabled:opacity-50">
            {saving ? 'Agregando…' : `Mostrar ${chosen.length} al cliente`}
          </button>
        )}
        {onEdit && chosen.length === 1 && (
          <button type="button" onClick={() => onEdit(chosen[0])} className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900"><Pencil className="w-3 h-3" /> Completar datos antes</button>
        )}
      </div>
    </div>
  );
}
