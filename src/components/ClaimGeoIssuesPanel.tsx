import { useState } from 'react';
import { authenticatedFetch } from '../lib/authenticatedFetch';
import { districtLabel } from '../lib/geo';
import { toast } from 'sonner';

/** Main admin: statement forms whose district / mandalam is not recognised. Read-only — nothing is changed here. */
export default function ClaimGeoIssuesPanel() {
  const [data, setData] = useState<{ count: number; issues: any[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const scan = async () => {
    setBusy(true);
    try {
      const res = await authenticatedFetch('/api/admin/claim-geo-issues');
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(j.error || 'Scan failed');
      setData({ count: j.count, issues: j.issues || [] });
    } catch { toast.error('Network problem'); } finally { setBusy(false); }
  };
  return <div className="rounded-2xl border border-slate-200 bg-white p-4 my-4 space-y-2">
    <p className="font-bold">ജില്ല/മണ്ഡലം ശരിയാക്കേണ്ടവ (District / mandalam not recognised)</p>
    <p className="text-sm text-slate-600">ജില്ലയോ മണ്ഡലമോ ലിസ്റ്റിലെ പേരുമായി ഒത്തുപോകാത്ത ഫോമുകൾ. ഇവിടെ ഒന്നും മാറ്റില്ല; അംഗത്തെ വിളിച്ച് ഫോമിൽ ശരിയായത് തിരഞ്ഞെടുപ്പിക്കുക. "Suggested" നിർദ്ദേശം മാത്രമാണ്.</p>
    <button type="button" disabled={busy} onClick={scan} className="text-sm font-bold bg-slate-900 text-white rounded-lg px-3 py-1.5 disabled:opacity-50">{busy ? 'Scanning…' : 'Scan'}</button>
    {data && <p className="text-sm font-bold">{data.count} ഫോമുകൾ ശരിയാക്കാനുണ്ട്.</p>}
    {data && <div className="space-y-1 max-h-72 overflow-auto text-xs">{data.issues.map(f => <div key={f.id} className="rounded border p-2">
      <p className="font-bold">{f.name || '—'} <span className="text-slate-500">({f.relation}) • {f.mobile || '—'} • token {f.token || '—'}</span></p>
      <p className={f.badDistrict ? 'text-rose-700 font-bold' : ''}>ജില്ല: {f.district || '(ശൂന്യം)'}{f.badDistrict && f.suggestedDistrict ? ` → Suggested: ${districtLabel(f.suggestedDistrict)}` : ''}</p>
      <p className={f.badConstituency ? 'text-rose-700 font-bold' : ''}>മണ്ഡലം: {f.constituency || '(ശൂന്യം)'}{f.badConstituency && f.suggestedConstituency ? ` → Suggested: ${f.suggestedConstituency}` : ''}</p>
    </div>)}</div>}
  </div>;
}
