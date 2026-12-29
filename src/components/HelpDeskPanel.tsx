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
  onEditMember: (m: UserProfile) => void;
};

const clean10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const STATUS_ML: Record<string, string> = { active: 'Active', pending: 'Pending', expired: 'Expired', rejected: 'Rejected', offline: 'Offline' };

export default function HelpDeskPanel({ members, claims, getStatus, onViewCard, onEditMember }: Props) {
  const [mobile, setMobile] = useState('');
  const [searched, setSearched] = useState('');
  const [found, setFound] = useState<UserProfile[]>([]);
  const [payRows, setPayRows] = useState<any[]>([]);
  const [daysDone, setDaysDone] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});
  const [server, setServer] = useState<any>(null);       // server view of records for this mobile
  const [serverErr, setServerErr] = useState('');
  const [payErr, setPayErr] = useState('');
  const [recBusy, setRecBusy] = useState('');
  const [recNote, setRecNote] = useState<Record<string, string>>({});
  const [openForm, setOpenForm] = useState<{ uid: string; kind: 'renew' | 'password' } | null>(null);
  const [renewMode, setRenewMode] = useState<'cash' | 'transaction' | 'online'>('cash');
  const [renewTxn, setRenewTxn] = useState('');
  const [renewDate, setRenewDate] = useState(() => ymd(new Date()));
  const [renewNote, setRenewNote] = useState('');
  const [newPw, setNewPw] = useState('');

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
    setLoading(true); setPayErr('');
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
      setPayErr(e?.message || 'Payment lookup failed');
    } finally {
      setLoading(false);
    }
  };

  const search = async () => {
    const num = clean10(mobile);
    if (!/^\d{10}$/.test(num)) { setError('10 അക്ക മൊബൈൽ നമ്പർ നൽകുക (Enter a 10-digit mobile)'); return; }
    setError(''); setSearched(num); setPayRows([]); setNote({}); setRecNote({}); setDaysDone(0); setServer(null); setServerErr('');
    // Quick local view (deduplicated by record ID), then the server's authoritative view.
    const local = members.filter(m => clean10((m as any).mobile) === num || clean10((m as any).alternateMobile) === num);
    setFound(Array.from(new Map(local.map(m => [m.uid, m])).values()));
    loadRecords(num);
    await loadPayments(num, 0, 60);
  };

  const loadRecords = async (num: string) => {
    try { setServer(await authedFetch(`/api/admin/helpdesk-records?mobile=${num}`)); }
    catch (e: any) { setServerErr(e?.message || 'Record check failed'); }
  };

  const archive = async (rec: any, keep: any) => {
    const ok = window.confirm(
      `ഈ അധിക രേഖ മാറ്റിവെക്കട്ടേ (Archive)?\n\nമാറ്റിവെക്കുന്നത്: ${rec.name} • ${rec.membershipId || '-'} • രേഖ …${rec.uidShort}\n` +
      `നിലനിർത്തുന്നത്: ${keep?.name || '-'} • ${keep?.membershipId || '-'} • രേഖ …${keep?.uidShort || ''}\n\n` +
      `ഇത് സ്ഥിരമായി മായ്ക്കില്ല; ആവശ്യമെങ്കിൽ തിരികെ കൊണ്ടുവരാം.`
    );
    if (!ok) return;
    setRecBusy(rec.uid);
    try {
      await authedFetch('/api/admin/helpdesk-archive', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: searched, archiveUid: rec.uid }) });
      setRecNote(n => ({ ...n, [rec.uid]: '✓ മാറ്റിവെച്ചു (Archived). ലിസ്റ്റ് പുതുക്കാൻ Sync DB അമർത്തുക.' }));
      await loadRecords(searched);
    } catch (e: any) {
      setRecNote(n => ({ ...n, [rec.uid]: `⚠ ${e?.message || 'Archive failed'}` }));
    } finally { setRecBusy(''); }
  };

  const moveClaims = async (rec: any, keep: any) => {
    const ok = window.confirm(
      `ഈ രേഖയിലെ ${rec.claims} സ്റ്റേറ്റ്മെന്റ് ഫോം(കൾ) KEEP രേഖയിലേക്ക് മാറ്റട്ടേ?\n\n` +
      `നിന്ന്: രേഖ …${rec.uidShort}\nലേക്ക്: ${keep?.name || '-'} • രേഖ …${keep?.uidShort || ''}\n\nഫോമിലെ വിവരങ്ങൾ ഒന്നും മാറില്ല; ഏത് രേഖയുടേതാണ് എന്ന ബന്ധം മാത്രം മാറും.`
    );
    if (!ok) return;
    setRecBusy(rec.uid);
    try {
      const r = await authedFetch('/api/admin/helpdesk-move-claims', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: searched, fromUid: rec.uid }) });
      setRecNote(n => ({ ...n, [rec.uid]: `✓ ${r.moved} ഫോം KEEP രേഖയിലേക്ക് മാറ്റി.` }));
      await loadRecords(searched);
    } catch (e: any) {
      setRecNote(n => ({ ...n, [rec.uid]: `⚠ ${e?.message || 'Move failed'}` }));
    } finally { setRecBusy(''); }
  };

  const doRenew = async (rec: any) => {
    if (renewMode === 'transaction' && !renewTxn.trim()) { setRecNote(n => ({ ...n, [rec.uid]: '⚠ Transaction ID നൽകുക' })); return; }
    const modeLabel = renewMode === 'cash' ? 'Cash' : renewMode === 'online' ? 'Online payment' : `Transaction ID: ${renewTxn.trim()}`;
    if (!window.confirm(`${rec.name} (${rec.membershipId || '-'})\n₹100 renewal • ${modeLabel}\nപണം കിട്ടിയ തീയതി: ${renewDate}\n\nRenew ചെയ്ത് രസീത് ഉണ്ടാക്കട്ടേ?`)) return;
    setRecBusy(rec.uid);
    const send = async (force: boolean) => authedFetch('/api/admin/helpdesk-renew', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: rec.uid, mode: renewMode, txnId: renewTxn.trim(), receivedDate: renewDate, note: renewNote.trim(), force })
    });
    try {
      let r: any;
      try { r = await send(false); }
      catch (e: any) {
        if (!String(e?.message || '').includes('RECENT_RENEWAL')) throw e;
        if (!window.confirm('ഈ അംഗത്തെ കഴിഞ്ഞ 2 ദിവസത്തിനുള്ളിൽ renew ചെയ്തിട്ടുണ്ട്. എന്നിട്ടും വീണ്ടും renew ചെയ്യണോ?')) return;
        r = await send(true);
      }
      setRecNote(n => ({ ...n, [rec.uid]: `✓ Renew ചെയ്തു • രസീത് ${r.receiptNo} • പുതിയ കാലാവധി ${fmtDate(r.newExpiry)}. Sync DB അമർത്തുക.` }));
      setOpenForm(null); setRenewTxn(''); setRenewNote('');
      await loadRecords(searched);
    } catch (e: any) {
      setRecNote(n => ({ ...n, [rec.uid]: `⚠ ${e?.message || 'Renewal failed'}` }));
    } finally { setRecBusy(''); }
  };

  const doPassword = async (rec: any) => {
    if (!/^\d{6}$/.test(newPw)) { setRecNote(n => ({ ...n, [rec.uid]: '⚠ 6 അക്ക പാസ്‌വേഡ് നൽകുക' })); return; }
    if (!window.confirm(`${searched} എന്ന നമ്പറിന്റെ login പാസ്‌വേഡ് മാറ്റട്ടേ?`)) return;
    setRecBusy(rec.uid);
    try {
      await authedFetch('/api/admin/helpdesk-set-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: searched, newPassword: newPw }) });
      setRecNote(n => ({ ...n, [rec.uid]: '✓ പാസ്‌വേഡ് മാറ്റി. പുതിയ പാസ്‌വേഡ് അംഗത്തെ നേരിട്ട് അറിയിക്കുക.' }));
      setOpenForm(null); setNewPw('');
    } catch (e: any) {
      setRecNote(n => ({ ...n, [rec.uid]: `⚠ ${e?.message || 'Password change failed'}` }));
    } finally { setRecBusy(''); }
  };

  const restore = async (uid: string) => {
    if (!window.confirm('ഈ രേഖ തിരികെ കൊണ്ടുവരട്ടേ (Restore)?')) return;
    setRecBusy(uid);
    try {
      await authedFetch('/api/admin/helpdesk-restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uid }) });
      setRecNote(n => ({ ...n, [uid]: '✓ തിരികെ കൊണ്ടുവന്നു (Restored). Sync DB അമർത്തുക.' }));
      await loadRecords(searched);
    } catch (e: any) {
      setRecNote(n => ({ ...n, [uid]: `⚠ ${e?.message || 'Restore failed'}` }));
    } finally { setRecBusy(''); }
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
        `അംഗം: ${d.memberName || '-'} • ${d.membershipId || '-'} • ${d.mobile || '-'}\n` +
        (d.keepNote ? `(ഡ്യൂപ്ലിക്കേറ്റ് ഉള്ളതിനാൽ KEEP രേഖയിലേക്ക് ചേർക്കുന്നു)\n` : '') +
        `\nശരിയാണോ? (Confirm)`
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
            {!server && !serverErr && <p className="text-sm font-bold text-slate-600 mt-1">ഡാറ്റാബേസ് പരിശോധിക്കുന്നു...</p>}
            {serverErr && <p className="text-xs font-bold text-amber-700 mt-1">⚠ ഡാറ്റാബേസ് പരിശോധന നടന്നില്ല ({serverErr}) — താഴെയുള്ളത് ഫോണിലെ ലിസ്റ്റിൽ നിന്ന്.</p>}
            {(() => {
              const recs: any[] = server?.records || (serverErr ? found.map(m => ({ uid: m.uid, uidShort: String(m.uid).slice(-6), name: (m as any).name, membershipId: (m as any).membershipId, district: (m as any).district, status: getStatus(m), expiryDate: (m as any).expiryDate })) : []);
              if (!server && !serverErr) return null;
              if (recs.length === 0) return <p className="font-bold text-rose-700 mt-1">❌ ഈ നമ്പറിൽ അംഗമില്ല (No member with {searched})</p>;
              const keep = recs.find(r => r.keep);
              return (
                <div className="space-y-2 mt-1">
                  {recs.length > 1 && (
                    <p className="text-xs font-black text-amber-700">
                      ⚠ ഡാറ്റാബേസിൽ ഈ നമ്പറിൽ {recs.length} രേഖകൾ ഉണ്ട് (duplicate records).
                      {server?.recommendation === 'MANUAL_REVIEW' ? ' ഏത് നിലനിർത്തണമെന്ന് സിസ്റ്റത്തിന് ഉറപ്പില്ല — കൈകൊണ്ട് പരിശോധിക്കുക.' : ''}
                      {server?.recommendation === 'MERGE_NEEDED' ? ' വിവരങ്ങൾ ഒരുമിപ്പിക്കേണ്ടതുണ്ട് (merge) — ഇപ്പോൾ ഒന്നും മാറ്റിവെക്കരുത്.' : ''}
                    </p>
                  )}
                  {recs.map(r => {
                    const m = members.find(x => x.uid === r.uid);
                    const st = m ? getStatus(m) : r.status;
                    return (
                      <div key={r.uid} className={`rounded-lg border p-2.5 ${r.keep ? 'border-emerald-400 bg-emerald-50' : recs.length > 1 ? 'border-amber-300 bg-amber-50/50' : 'border-slate-200'}`}>
                        {recs.length > 1 && server && (
                          <p className={`text-[11px] font-black ${r.keep ? 'text-emerald-700' : 'text-rose-700'}`}>{r.keep ? '✅ നിലനിർത്തുക (KEEP)' : '❌ അധിക രേഖ (Extra)'}</p>
                        )}
                        <p className="font-black text-slate-900">{r.name || '-'} <span className="text-purple-700">• {r.membershipId || '-'}</span></p>
                        <p className="text-xs font-bold text-slate-600">
                          ജില്ല: {r.district || '-'} • Status: <span className={st === 'active' ? 'text-emerald-700' : 'text-rose-700'}>{STATUS_ML[st] || st || '-'}</span>
                          {r.expiryDate ? ` • കാലാവധി: ${fmtDate(r.expiryDate)}` : ''}
                        </p>
                        <p className="text-[11px] font-bold text-slate-500">
                          രേഖ …{r.uidShort}{r.registrationDate ? ` • ചേർന്നത്: ${fmtDate(r.registrationDate)}` : ''}{r.renewalDate ? ` • Renewal: ${fmtDate(r.renewalDate)}` : ''}{r.paymentId ? ` • ${r.paymentId}` : ''}
                        </p>
                        {server && (
                          <p className="text-[11px] font-bold text-slate-500">
                            {r.mobileLogin ? '📱 മൊബൈൽ നമ്പർ കൊണ്ട് കയറുമ്പോൾ ഈ രേഖ തുറക്കും • ' : r.hasLogin ? 'Login: മറ്റൊരു അക്കൗണ്ട് • ' : 'Login: ഇല്ല • '}രസീത്: {r.receipts} • പേയ്മെന്റ്: {r.payments} • ഫോം: {r.claims}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-2 mt-2">
                          {m && <button type="button" onClick={() => onViewCard(m)} className="text-xs font-black bg-slate-900 text-white rounded-lg px-3 py-1.5">🪪 കാർഡ് കാണുക</button>}
                          {(r.keep || recs.length === 1) && m && (
                            <button type="button" onClick={() => onEditMember(m)} className="text-xs font-black bg-white border border-slate-300 text-slate-800 rounded-lg px-3 py-1.5">✏️ വിവരങ്ങൾ തിരുത്തുക</button>
                          )}
                          {(r.keep || recs.length === 1) && server && (
                            <button type="button" onClick={() => setOpenForm(f => f?.uid === r.uid && f.kind === 'renew' ? null : { uid: r.uid, kind: 'renew' })} className="text-xs font-black bg-emerald-700 text-white rounded-lg px-3 py-1.5">💵 Renewal (₹100)</button>
                          )}
                          {(r.keep || recs.length === 1) && r.mobileLogin && (
                            <button type="button" onClick={() => setOpenForm(f => f?.uid === r.uid && f.kind === 'password' ? null : { uid: r.uid, kind: 'password' })} className="text-xs font-black bg-amber-600 text-white rounded-lg px-3 py-1.5">🔑 പാസ്‌വേഡ് മാറ്റുക</button>
                          )}
                          {server?.keepUid && !r.keep && r.claims > 0 && (
                            <button type="button" disabled={recBusy === r.uid} onClick={() => moveClaims(r, keep)} className="text-xs font-black bg-blue-700 text-white rounded-lg px-3 py-1.5 disabled:opacity-60">
                              {recBusy === r.uid ? '...' : `📄 ${r.claims} ഫോം KEEP രേഖയിലേക്ക് മാറ്റുക`}
                            </button>
                          )}
                          {r.canArchive && (
                            <button type="button" disabled={recBusy === r.uid} onClick={() => archive(r, keep)} className="text-xs font-black bg-rose-600 text-white rounded-lg px-3 py-1.5 disabled:opacity-60">
                              {recBusy === r.uid ? '...' : '🗂 അധിക രേഖ മാറ്റിവെക്കുക (Archive)'}
                            </button>
                          )}
                        </div>
                        {!r.keep && recs.length > 1 && server && !r.canArchive && (
                          <p className="text-[11px] font-black text-amber-800 mt-1">
                            {r.blockReason === 'merge' ? '⚠ വിവരങ്ങൾ ഒരു രേഖയിലും മൊബൈൽ login മറ്റേതിലുമാണ് — ഒരുമിപ്പിക്കേണ്ടതുണ്ട് (merge)'
                              : r.blockReason === 'login' ? '⚠ ഈ രേഖയ്ക്ക് login അക്കൗണ്ട് ഉണ്ട് — കൈകൊണ്ട് പരിശോധിക്കണം'
                              : r.blockReason === 'linked-data' ? '⚠ ഇതിൽ രസീത്/പേയ്മെന്റ്/ഫോം ഉണ്ട് — കൈകൊണ്ട് പരിശോധിക്കണം'
                              : '⚠ കൈകൊണ്ട് പരിശോധിക്കണം (manual review)'}
                          </p>
                        )}
                        {openForm?.uid === r.uid && openForm.kind === 'renew' && (
                          <div className="mt-2 rounded-lg border border-emerald-300 bg-white p-2.5 space-y-2">
                            <p className="text-xs font-black text-emerald-800">💵 Renewal – ₹100</p>
                            <div className="flex flex-wrap gap-3 text-xs font-bold text-slate-700">
                              {(['cash', 'transaction', 'online'] as const).map(mo => (
                                <label key={mo} className="flex items-center gap-1">
                                  <input type="radio" checked={renewMode === mo} onChange={() => setRenewMode(mo)} />
                                  {mo === 'cash' ? 'Cash' : mo === 'transaction' ? 'Transaction ID' : 'Online payment'}
                                </label>
                              ))}
                            </div>
                            {renewMode === 'transaction' && (
                              <input value={renewTxn} onChange={e => setRenewTxn(e.target.value)} placeholder="Transaction ID / UTR" className="w-full h-9 rounded-lg border border-slate-300 px-2 text-sm font-bold" />
                            )}
                            <label className="block text-xs font-bold text-slate-600">പണം കിട്ടിയ തീയതി
                              <input type="date" value={renewDate} max={ymd(new Date())} onChange={e => setRenewDate(e.target.value)} className="block w-full h-9 rounded-lg border border-slate-300 px-2 text-sm font-bold mt-0.5" />
                            </label>
                            <input value={renewNote} onChange={e => setRenewNote(e.target.value)} placeholder="കുറിപ്പ് (optional)" className="w-full h-9 rounded-lg border border-slate-300 px-2 text-sm font-bold" />
                            <p className="text-[11px] font-bold text-slate-500">കാലാവധി കഴിഞ്ഞെങ്കിൽ പണം കിട്ടിയ തീയതി മുതൽ, ഇല്ലെങ്കിൽ ഇപ്പോഴത്തെ കാലാവധി തീരുന്ന തീയതി മുതൽ 1 വർഷം.</p>
                            <button type="button" disabled={recBusy === r.uid} onClick={() => doRenew(r)} className="text-xs font-black bg-emerald-700 text-white rounded-lg px-3 py-1.5 disabled:opacity-60">{recBusy === r.uid ? '...' : 'Renew ചെയ്ത് രസീത് ഉണ്ടാക്കുക'}</button>
                          </div>
                        )}
                        {openForm?.uid === r.uid && openForm.kind === 'password' && (
                          <div className="mt-2 rounded-lg border border-amber-300 bg-white p-2.5 space-y-2">
                            <p className="text-xs font-black text-amber-800">🔑 പുതിയ 6 അക്ക പാസ്‌വേഡ്</p>
                            <input value={newPw} onChange={e => setNewPw(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="off" placeholder="6 അക്കം" className="w-full h-9 rounded-lg border border-slate-300 px-2 text-sm font-bold tracking-widest" />
                            <button type="button" disabled={recBusy === r.uid} onClick={() => doPassword(r)} className="text-xs font-black bg-amber-600 text-white rounded-lg px-3 py-1.5 disabled:opacity-60">{recBusy === r.uid ? '...' : 'പാസ്‌വേഡ് മാറ്റുക'}</button>
                          </div>
                        )}
                        {recNote[r.uid] && <p className="text-xs font-bold mt-1 text-slate-800">{recNote[r.uid]}</p>}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
            {server?.archived?.length > 0 && (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <p className="text-[11px] font-black text-slate-600">🗂 മാറ്റിവെച്ച രേഖകൾ (Archived)</p>
                {server.archived.map((a: any) => (
                  <div key={a.uid} className="flex flex-wrap items-center justify-between gap-2 mt-1">
                    <span className="text-xs font-bold text-slate-700">{a.name || '-'} • {a.membershipId || '-'} • …{String(a.uid).slice(-6)}{a.archivedAt ? ` • ${fmtDate(a.archivedAt)}` : ''}</span>
                    <button type="button" disabled={recBusy === a.uid} onClick={() => restore(a.uid)} className="text-[11px] font-black bg-white border border-slate-300 rounded-lg px-2 py-1">↩ തിരികെ കൊണ്ടുവരിക</button>
                    {recNote[a.uid] && <p className="w-full text-xs font-bold text-slate-800">{recNote[a.uid]}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-white border border-slate-200 p-3">
            <p className="text-xs font-black text-slate-500 uppercase">2. പേയ്മെന്റുകൾ (Payments) – കഴിഞ്ഞ {daysDone || 60} ദിവസം</p>
            {loading && <p className="text-sm font-bold text-slate-600 mt-1">Razorpay പരിശോധിക്കുന്നു...</p>}
            {payErr && <p className="text-sm font-bold text-rose-700 mt-1">⚠ പേയ്മെന്റ് പരിശോധിക്കാൻ കഴിഞ്ഞില്ല ({payErr})</p>}
            {!loading && !payErr && payRows.length === 0 && <p className="text-sm font-bold text-slate-600 mt-1">ഈ നമ്പറിൽ നിന്ന് പേയ്മെന്റ് കണ്ടെത്തിയില്ല.</p>}
            <div className="space-y-2 mt-1">
              {payRows.map(r => {
                const refunded = !!r.refunded || r.status === 'refunded';
                const captured = r.status === 'captured' && !refunded;
                const needsRepair = captured && !r.hcrsRecorded;
                return (
                  <div key={r.paymentId} className={`rounded-lg border p-2.5 ${needsRepair ? 'border-rose-300 bg-rose-50' : refunded ? 'border-slate-200 bg-slate-100 opacity-80' : 'border-slate-200'}`}>
                    <p className="font-black text-slate-900">₹{r.amount} <span className="text-xs text-slate-500">{r.paymentType} • {r.createdAt ? fmtDateTime(r.createdAt) : ''}</span></p>
                    <p className="text-[11px] font-mono text-slate-500 break-all">{r.paymentId}</p>
                    <p className={`text-xs font-black mt-0.5 ${needsRepair ? 'text-rose-700' : captured ? 'text-emerald-700' : 'text-slate-500'}`}>
                      {refunded ? '↩ Refund ചെയ്തു – ഈ പേയ്മെന്റും രസീതും റദ്ദാക്കി (Refunded – cancelled in HCRS)' : needsRepair ? (String(r.paymentType || '').toLowerCase() === 'renewal' || Number(r.amount) === 100 ? '🔴 പണം വന്നു, പക്ഷേ Renewal രേഖപ്പെടുത്തിയിട്ടില്ല' : String(r.paymentType || '').toLowerCase() === 'registration' || Number(r.amount) === 200 ? '🔴 പണം വന്നു, പക്ഷേ അംഗത്വം രേഖപ്പെടുത്തിയിട്ടില്ല' : '🔴 പണം വന്നു, പക്ഷേ HCRS രേഖയിൽ ചേർന്നിട്ടില്ല') : captured ? '🟢 ശരിയായി ചേർന്നു' : `Razorpay status: ${r.status}`}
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
            {!loading && !payErr && daysDone > 0 && (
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
