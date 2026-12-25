import { useState } from 'react';
import { authenticatedFetch } from '../lib/authenticatedFetch';
import { toast } from 'sonner';

/** Main admin: list of mobiles that appear on more than one person's statement form. Read-only — nothing is removed. */
export default function ClaimMobileConflictsPanel() {
  const [data, setData] = useState<{ count: number; conflicts: any[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const scan = async () => {
    setBusy(true);
    try {
      const res = await authenticatedFetch('/api/admin/claim-mobile-conflicts');
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return toast.error(j.error || 'Scan failed');
      setData({ count: j.count, conflicts: j.conflicts || [] });
    } catch { toast.error('Network problem'); } finally { setBusy(false); }
  };
  return <div className="rounded-2xl border border-slate-200 bg-white p-4 my-4 space-y-2">
    <p className="font-bold">ഒരേ മൊബൈൽ – പരിഹരിക്കേണ്ടവ (Same mobile on more than one form)</p>
    <p className="text-sm text-slate-600">ഒരു മൊബൈൽ നമ്പർ ഒന്നിലധികം വ്യക്തികളുടെ ഫോമിൽ ഉള്ളവ. ഒന്നും നീക്കം ചെയ്യില്ല; ഓരോ വ്യക്തിക്കും വ്യത്യസ്ത നമ്പർ ആക്കാൻ ഉപയോഗിക്കുക.</p>
    <button type="button" disabled={busy} onClick={scan} className="text-sm font-bold bg-slate-900 text-white rounded-lg px-3 py-1.5 disabled:opacity-50">{busy ? 'Scanning…' : 'Scan'}</button>
    {data && <p className="text-sm font-bold">{data.count} മൊബൈൽ നമ്പറുകൾ ഒന്നിലധികം ഫോമിൽ.</p>}
    {data && <div className="space-y-1 max-h-72 overflow-auto text-xs">{data.conflicts.map(g => <div key={g.mobile} className="rounded border p-2">
      <p className="font-mono font-black">{g.mobile} <span className="font-bold text-slate-500">({g.forms.length} forms)</span></p>
      {g.forms.map((f: any) => <p key={f.id} className="font-mono">{f.relation} • {f.name || '—'} • token {f.token || '—'} • main {f.primary || '—'} • {f.district || '—'}</p>)}
    </div>)}</div>}
  </div>;
}
