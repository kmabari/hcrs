import { useState } from 'react';
import { auth } from '../lib/firebase';
import { UserProfile } from '../types';
import { fmtDate, fmtDateTime } from '../lib/format';

/**
 * Main-admin Help Desk: type one mobile number →
 *  1) is this person in the system (status, expiry, statement forms, ID card), and
 *  2) Razorpay payments from that number in the last 60 days (+ older on request),
 *     with a confirmed "repair & activate" for captured payments HCRS did not record.
 * Repair reuses the existing /api/admin/payment-recovery endpoint (verify first, then repair).
 */
type Props = {
  members: UserProfile[];
  claims: any[];
  getStatus: (m: UserProfile) => string;
  onViewCard: (m: UserProfile) => void;
};

const clean10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const STATUS_ML: Record<string, string> = { active: 'Active', pending: 'Pending', expired: 'Expired', rejected: 'Rejected', offline: 'Offline' };

export default function HelpDeskPanel({ members, claims, getStatus, onViewCard }: Props) {
  const [mobile, setMobile] = useState('');
  const [searched, setSearched] = useState('');
  const [found, setFound] = useState<UserProfile[]>([]);
  const [payRows, setPayRows] = useState<any[]>([]);
  const [daysDone, setDaysDone] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});

  const authedFetch = async (url: string, init?: RequestInit) => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('Admin login required');
    const res = await fetch(url, { ...init, headers: { ...(init?.headers || {}), Authorization: `Bearer ${token}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
    return body;
  };

  // Walk back `days` more days from `startOffset`, 15 days per request.
  const loadPayments = async (num: string, startOffset: number, days: number) => {
    setLoading(true); setError('');
    try {
      const out: any[] = [];
      for (let off = startOffset; off < startOffset + days; off += 15) {
        const to = new Date(Date.now() - off * 86400000);
        const from = new Date(Date.now() - (off + 14) * 86400000);
        const body = await authedFetch(`/api/admin/helpdesk-payments?mobile=${num}&from=${ymd(from)}&to=${ymd(to)}`);
        out.push(...(Array.isArray(body.rows) ? body.rows : []));
      }
      setPayRows(prev => {
        const map = new Map<string, any>(prev.map(r => [r.paymentId, r]));
        out.forEach(r => map.set(r.paymentId, r));
        return Array.from(map.values()).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      });
      setDaysDone(startOffset + days);
    } catch (e: any) {
      setError(e?.message || 'Payment lookup failed');
    } finally {
      setLoading(false);
    }
  };

  const search = async () => {
    const num = clean10(mobile);
    if (!/^\d{10}$/.test(num)) { setError('10 അക്ക മൊബൈൽ നമ്പർ നൽകുക (Enter a 10-digit mobile)'); return; }
    setSearched(num); setPayRows([]); setNote({}); setDaysDone(0);
    setFound(members.filter(m => clean10((m as any).mobile) === num || clean10((m as any).alternateMobile) === num));
    await loadPayments(num, 0, 60);
  };

  const repair = async (row: any) => {
    setBusyId(row.paymentId);
    try {
      const v = await authedFetch('/api/admin/payment-recovery', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: row.paymentId, action: 'verify' })
      });
      const d = v.details || {};
      const ok = window.confirm(
        `ഈ പേയ്മെന്റ് ഈ അംഗത്തിന് ചേർത്ത് Active ആക്കട്ടേ?\n\n` +
        `തുക: ₹${d.amount} (${d.paymentType || ''})\nPayment ID: ${row.paymentId}\n` +
        `അംഗം: ${d.memberName || '-'} • ${d.membershipId || '-'} • ${d.mobile || '-'}\n\nശരിയാണോ? (Confirm)`
      );
      if (!ok) return;
      const r = await authedFetch('/api/admin/payment-recovery', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: row.paymentId, action: 'repair' })
      });
      setNote(n => ({ ...n, [row.paymentId]: r.alreadyRecovered ? '✓ മുമ്പേ ശരിയാക്കിയതാണ് (Already recovered)' : '✓ ശരിയാക്കി Active ആക്കി (Repaired) — Sync DB അമർത്തി ലിസ്റ്റ് പുതുക്കുക' }));
      setPayRows(rows => rows.map(x => x.paymentId === row.paymentId ? { ...x, hcrsRecorded: true } : x));
    } catch (e: any) {
      setNote(n => ({ ...n, [row.paymentId]: `⚠ ${e?.message || 'Repair failed'} — manual review` }));
    } finally {
      setBusyId('');
    }
  };

  // Statement forms of this household (every form carries the main member's mobile in userMobile).
  const claimCount = (m: UserProfile) => {
    const mob = clean10((m as any).mobile);
    return claims.filter(c => c && c.recordType !== 'janamail_submission' && clean10(c.userMobile) === mob).length;
  };

  return (
    <div className="w-full rounded-2xl border-2 border-emerald-300 bg-emerald-50/60 p-3 sm:p-4 space-y-3">
      <div>
        <h3 className="font-black text-slate-950 text-base">🔎 സഹായ കേന്ദ്രം (Help Desk)</h3>
        <p className="text-xs font-bold text-slate-600">മൊബൈൽ നമ്പർ നൽകുക: അംഗം സിസ്റ്റത്തിലുണ്ടോ, കാർഡ്, കഴിഞ്ഞ 60 ദിവസത്തെ പേയ്മെന്റുകൾ എന്നിവ കാണാം.</p>
      </div>
      <div className="flex gap-2">
        <input
          value={mobile}
          onChange={e => setMobile(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') search(); }}
          inputMode="numeric"
          placeholder="മൊബൈൽ നമ്പർ (Mobile number)"
          className="flex-1 min-w-0 h-11 rounded-xl border border-slate-300 bg-white px-3 font-bold text-slate-900"
        />
        <button type="button" onClick={search} disabled={loading} className="h-11 px-4 rounded-xl bg-emerald-600 text-white font-black disabled:opacity-60">
          {loading ? '...' : 'തിരയുക'}
        </button>
      </div>
      {error && <p className="text-sm font-bold text-rose-700">{error}</p>}

      {searched && (
        <div className="space-y-3">
          <div className="rounded-xl bg-white border border-slate-200 p-3">
            <p className="text-xs font-black text-slate-500 uppercase">1. സിസ്റ്റത്തിലുണ്ടോ? (Member)</p>
            {found.length === 0 ? (
              <p className="font-bold text-rose-700 mt-1">❌ ഈ നമ്പറിൽ അംഗമില്ല (No member with {searched})</p>
            ) : (
              <div className="space-y-2 mt-1">
                {found.length > 1 && <p className="text-xs font-black text-amber-700">⚠ ഈ നമ്പറിൽ {found.length} രേഖകൾ ഉണ്ട് (duplicate records)</p>}
                {found.map(m => {
                  const st = getStatus(m);
                  return (
                    <div key={m.uid} className="rounded-lg border border-slate-200 p-2.5">
                      <p className="font-black text-slate-900">{(m as any).name || '-'} <span className="text-purple-700">• {(m as any).membershipId || '-'}</span></p>
                      <p className="text-xs font-bold text-slate-600">
                        ജില്ല: {(m as any).district || '-'} • Status: <span className={st === 'active' ? 'text-emerald-700' : 'text-rose-700'}>{STATUS_ML[st] || st}</span>
                        {(m as any).expiryDate ? ` • കാലാവധി: ${fmtDate((m as any).expiryDate)}` : ''} • സ്റ്റേറ്റ്മെന്റ് ഫോം: {claimCount(m)}
                      </p>
                      <button type="button" onClick={() => onViewCard(m)} className="mt-2 text-xs font-black bg-slate-900 text-white rounded-lg px-3 py-1.5">🪪 കാർഡ് കാണുക (View card)</button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-white border border-slate-200 p-3">
            <p className="text-xs font-black text-slate-500 uppercase">2. പേയ്മെന്റുകൾ (Payments) – കഴിഞ്ഞ {daysDone || 60} ദിവസം</p>
            {loading && <p className="text-sm font-bold text-slate-600 mt-1">Razorpay പരിശോധിക്കുന്നു...</p>}
            {!loading && payRows.length === 0 && <p className="text-sm font-bold text-slate-600 mt-1">ഈ നമ്പറിൽ നിന്ന് പേയ്മെന്റ് കണ്ടെത്തിയില്ല.</p>}
            <div className="space-y-2 mt-1">
              {payRows.map(r => {
                const captured = r.status === 'captured';
                const needsRepair = captured && !r.hcrsRecorded;
                return (
                  <div key={r.paymentId} className={`rounded-lg border p-2.5 ${needsRepair ? 'border-rose-300 bg-rose-50' : 'border-slate-200'}`}>
                    <p className="font-black text-slate-900">₹{r.amount} <span className="text-xs text-slate-500">{r.paymentType} • {r.createdAt ? fmtDateTime(r.createdAt) : ''}</span></p>
                    <p className="text-[11px] font-mono text-slate-500 break-all">{r.paymentId}</p>
                    <p className={`text-xs font-black mt-0.5 ${needsRepair ? 'text-rose-700' : captured ? 'text-emerald-700' : 'text-slate-500'}`}>
                      {needsRepair ? '🔴 പണം വന്നു, പക്ഷേ HCRS-ൽ ചേർന്നിട്ടില്ല' : captured ? '🟢 ശരിയായി ചേർന്നു' : `Razorpay status: ${r.status}`}
                    </p>
                    {needsRepair && (
                      <button type="button" disabled={busyId === r.paymentId} onClick={() => repair(r)} className="mt-2 text-xs font-black bg-rose-600 text-white rounded-lg px-3 py-1.5 disabled:opacity-60">
                        {busyId === r.paymentId ? 'പരിശോധിക്കുന്നു...' : '🛠 ശരിയാക്കി Active ആക്കുക'}
                      </button>
                    )}
                    {note[r.paymentId] && <p className="text-xs font-bold mt-1 text-slate-800">{note[r.paymentId]}</p>}
                  </div>
                );
              })}
            </div>
            {!loading && daysDone > 0 && (
              <button type="button" onClick={() => loadPayments(searched, daysDone, 60)} className="mt-2 text-xs font-black text-emerald-800 bg-emerald-100 border border-emerald-300 rounded-lg px-3 py-1.5">
                ⏪ കൂടുതൽ പഴയത് (60 ദിവസം കൂടി)
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
