import { useState } from 'react';
import { authenticatedFetch } from '../lib/authenticatedFetch';
import { toast } from 'sonner';

/**
 * Main admin: list of mobiles that appear on more than one person's statement form. Nothing is removed.
 * v5: a family member's own mobile can be corrected here (server checks uniqueness and writes an audit entry).
 * Self forms are not edited here – the main member's mobile is changed in the member profile.
 */
export default function ClaimMobileConflictsPanel() {
  const [data, setData] = useState<{ count: number; conflicts: any[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editId, setEditId] = useState('');
  const [newMobile, setNewMobile] = useState('');
  const [saving, setSaving] = useState(false);
  const scan = async () => {
    setBusy(true);
    try {
      const res = await authenticatedFetch('/api/admin/claim-mobile-conflicts');
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(j.error || 'Scan failed');
      setData({ count: j.count, conflicts: j.conflicts || [] });
    } catch { toast.error('Network problem'); } finally { setBusy(false); }
  };
  const save = async (claimId: string) => {
    let d = newMobile.replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (!/^\d{10}$/.test(d)) return toast.error('10 അക്ക മൊബൈൽ നൽകുക (Enter a 10-digit mobile)');
    setSaving(true);
    try {
      const res = await authenticatedFetch('/api/admin/claim-mobile-update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ claimId, mobile: d }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(j.error || 'Update failed');
      toast.success(`മൊബൈൽ മാറ്റി: ${j.oldValue || '—'} → ${j.newValue} (audit log saved)`);
      setEditId(''); setNewMobile('');
      await scan();
    } catch { toast.error('Network problem'); } finally { setSaving(false); }
  };
  const isSelf = (rel: any) => !rel || rel === 'Self' || rel === 'self';
  return <div className="rounded-2xl border border-slate-200 bg-white p-4 my-4 space-y-2">
    <p className="font-bold">ഒരേ മൊബൈൽ – പരിഹരിക്കേണ്ടവ (Same mobile on more than one form)</p>
    <p className="text-sm text-slate-600">ഒരു മൊബൈൽ നമ്പർ ഒന്നിലധികം വ്യക്തികളുടെ ഫോമിൽ ഉള്ളവ. ഒന്നും നീക്കം ചെയ്യില്ല. കുടുംബാംഗത്തിന്റെ ഫോമിൽ "മൊബൈൽ മാറ്റുക" ഉപയോഗിച്ച് ശരിയായ നമ്പർ നൽകാം (ഓരോ മാറ്റവും audit log-ൽ രേഖപ്പെടുത്തും). സ്വന്തം (Self) ഫോമിന്റെ നമ്പർ അംഗത്തിന്റെ പ്രൊഫൈലിൽ മാറ്റുക.</p>
    <button type="button" disabled={busy} onClick={scan} className="text-sm font-bold bg-slate-900 text-white rounded-lg px-3 py-1.5 disabled:opacity-50">{busy ? 'Scanning…' : 'Scan'}</button>
    {data && <p className="text-sm font-bold">{data.count} മൊബൈൽ നമ്പറുകൾ ഒന്നിലധികം ഫോമിൽ.</p>}
    {data && <div className="space-y-1 max-h-96 overflow-auto text-xs">{data.conflicts.map(g => <div key={g.mobile} className="rounded border p-2">
      <p className="font-mono font-black">{g.mobile} <span className="font-bold text-slate-500">({g.forms.length} forms)</span></p>
      {g.forms.map((f: any) => <div key={f.id} className="py-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-mono">{f.relation} • {f.name || '—'} • token {f.token || '—'} • main {f.primary || '—'} • {f.district || '—'}</p>
          {!isSelf(f.relation) && editId !== f.id && (
            <button type="button" onClick={() => { setEditId(f.id); setNewMobile(''); }} className="text-[11px] font-bold border border-blue-300 text-blue-800 bg-blue-50 rounded px-2 py-0.5">✎ മൊബൈൽ മാറ്റുക (Edit mobile)</button>
          )}
        </div>
        {editId === f.id && <div className="flex flex-wrap items-center gap-2 mt-1">
          <input value={newMobile} onChange={e => setNewMobile(e.target.value.replace(/[^\d+\-\s]/g, '').slice(0, 16))} placeholder="പുതിയ 10 അക്ക മൊബൈൽ" inputMode="tel" className="border rounded px-2 py-1 font-mono w-40" />
          <button type="button" disabled={saving} onClick={() => save(f.id)} className="text-[11px] font-bold bg-emerald-700 text-white rounded px-2 py-1 disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" disabled={saving} onClick={() => { setEditId(''); setNewMobile(''); }} className="text-[11px] font-bold border rounded px-2 py-1">Cancel</button>
        </div>}
      </div>)}
    </div>)}</div>}
  </div>;
}
