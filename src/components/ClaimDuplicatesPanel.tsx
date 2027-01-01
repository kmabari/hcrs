import { useState } from 'react';
import { authenticatedFetch } from '../lib/authenticatedFetch';
import { toast } from 'sonner';

/**
 * Main admin: statement forms saved more than once for the same family slot (Submit tapped again while the
 * first save was still running). Extras are archived (status 'deleted', reason duplicate_submission) – never
 * hard-deleted – and each change is written to claimAuditLog. Company-verified copies are never archived.
 */
export default function ClaimDuplicatesPanel() {
  const [data, setData] = useState<{ groups: number; extraForms: number; identicalGroups: number; list: any[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState('');
  const inr = (n: any) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`;

  const scan = async () => {
    setBusy(true);
    try {
      const res = await authenticatedFetch('/api/admin/claim-duplicates');
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(j.error || 'Scan failed');
      setData({ groups: j.groups, extraForms: j.extraForms, identicalGroups: j.identicalGroups, list: j.list || [] });
    } catch { toast.error('Network problem'); } finally { setBusy(false); }
  };

  const archive = async (body: any, label: string) => {
    if (!window.confirm(`${label}\n\nഅധികമുള്ള പകർപ്പുകൾ archive ചെയ്യും (ഡിലീറ്റ് ചെയ്യില്ല, audit log-ൽ രേഖപ്പെടുത്തും). തുടരണോ?`)) return;
    setWorking(body.key || body.mode);
    try {
      const res = await authenticatedFetch('/api/admin/claim-duplicates-archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(j.error || 'Archive failed');
      toast.success(`${j.archived} അധിക ഫോമുകൾ archive ചെയ്തു${j.skippedVerified ? ` (കമ്പനി പരിശോധിച്ച ${j.skippedVerified} എണ്ണം ഒഴിവാക്കി)` : ''}.`);
      await scan();
    } catch { toast.error('Network problem'); } finally { setWorking(''); }
  };

  return (
    <div className="mb-4 rounded-2xl border-2 border-rose-300 bg-rose-50/60 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div>
          <h3 className="font-black text-rose-900 text-sm sm:text-base">🧾 ഒന്നിലധികം തവണ സേവ് ആയ ഫോമുകൾ (Duplicate forms)</h3>
          <p className="text-[11px] font-bold text-rose-800">ഒരേ അംഗത്തിന്റെ ഒരേ ഫോം (Self / Spouse / മക്കൾ…) ഒന്നിലധികം തവണ വന്നവ. ഏറ്റവും പുതിയതോ കമ്പനി പരിശോധിച്ചതോ നിലനിർത്തും.</p>
        </div>
        <button onClick={scan} disabled={busy} className="h-9 px-4 rounded-xl bg-rose-700 text-white text-xs font-black disabled:opacity-60">{busy ? 'പരിശോധിക്കുന്നു…' : 'Scan ചെയ്യുക'}</button>
      </div>

      {data && (
        <div className="mt-3 space-y-2">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-white border p-2"><p className="text-[10px] font-bold text-slate-500">അംഗങ്ങൾ / ഫോം ഗ്രൂപ്പുകൾ</p><p className="font-black text-lg">{data.groups}</p></div>
            <div className="rounded-xl bg-white border p-2"><p className="text-[10px] font-bold text-slate-500">അധിക പകർപ്പുകൾ</p><p className="font-black text-lg text-rose-700">{data.extraForms}</p></div>
            <div className="rounded-xl bg-white border p-2"><p className="text-[10px] font-bold text-slate-500">തുക ഒരുപോലെ</p><p className="font-black text-lg">{data.identicalGroups}</p></div>
          </div>
          {data.identicalGroups > 0 && (
            <button onClick={() => archive({ mode: 'all_identical' }, `തുകയും പേരും ഒരുപോലെയുള്ള ${data.identicalGroups} ഗ്രൂപ്പുകളിലെ അധിക പകർപ്പുകൾ`)}
              disabled={!!working} className="w-full h-10 rounded-xl bg-rose-600 text-white text-xs font-black disabled:opacity-60">
              {working === 'all_identical' ? 'Archive ചെയ്യുന്നു…' : `ഒരുപോലെയുള്ള എല്ലാ അധിക പകർപ്പുകളും archive ചെയ്യുക (${data.identicalGroups} ഗ്രൂപ്പ്)`}
            </button>
          )}
          {data.list.length === 0 && <p className="text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl p-2">✅ ഇരട്ട ഫോമുകൾ ഒന്നുമില്ല.</p>}
          {data.list.map((g: any) => (
            <div key={g.key} className={`rounded-xl border bg-white p-2 ${g.identical ? 'border-slate-200' : 'border-amber-400'}`}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <p className="text-xs font-black text-slate-900">{g.forms[0]?.name || '—'} • {g.forms[0]?.relation} • {g.forms[0]?.mobile || ''} <span className="text-slate-500 font-bold">({g.forms.length} പകർപ്പ്)</span></p>
                {!g.identical && <span className="text-[10px] font-black text-amber-800 bg-amber-100 rounded px-1.5">തുക വ്യത്യസ്തം – പരിശോധിക്കുക</span>}
              </div>
              <div className="space-y-1">
                {g.forms.map((f: any) => (
                  <div key={f.id} className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] rounded-lg px-2 py-1 ${f.id === g.keepId ? 'bg-emerald-50 border border-emerald-200' : 'bg-slate-50'}`}>
                    <span className="font-black">{f.id === g.keepId ? '✔ നിലനിർത്തും' : '✖ അധികം'}</span>
                    <span>നൽകിയത് {inr(f.totalPaid)}</span><span>ലഭിച്ചത് {inr(f.totalReceived)}</span><span>ബാക്കി {inr(f.totalPending)}</span>
                    <span className="text-slate-500">{f.timeIso ? new Date(f.timeIso).toLocaleString('en-IN') : ''}</span>
                    {f.verified && <span className="font-black text-emerald-700">Company verified</span>}
                    <span className="text-slate-400 font-mono">{f.token || f.id.slice(0, 6)}</span>
                    {f.id !== g.keepId && !g.identical && (
                      <button onClick={() => archive({ mode: 'group', key: g.key, keepId: f.id }, `ഇത് (${inr(f.totalPending)}) നിലനിർത്തി ബാക്കി archive ചെയ്യുക`)}
                        disabled={!!working} className="ml-auto text-[10px] font-black text-sky-700 underline">ഇത് നിലനിർത്തുക</button>
                    )}
                  </div>
                ))}
              </div>
              <button onClick={() => archive({ mode: 'group', key: g.key }, `${g.forms[0]?.name || ''}: ✔ അടയാളമുള്ളത് നിലനിർത്തി ബാക്കി archive ചെയ്യുക`)}
                disabled={!!working} className="mt-1.5 w-full h-8 rounded-lg border border-rose-300 text-rose-800 text-[11px] font-black disabled:opacity-60">
                {working === g.key ? 'Archive ചെയ്യുന്നു…' : '✔ നിലനിർത്തി ബാക്കി archive ചെയ്യുക'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
