import { useState } from 'react';
import { auth } from '../lib/firebase';
import { fmtDateTime } from '../lib/format';

/**
 * Main-admin Razorpay panel: every Razorpay payment of one day with its HCRS state,
 * duplicate (double payment) warning, repair (KEEP record) and refund.
 * Refund is allowed only for a payment HCRS has not recorded, or when the member has
 * another successful payment of the same type. Refunded payments are cancelled in HCRS automatically.
 */
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const shiftDay = (s: string, n: number) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(Date.UTC(y, m - 1, d + n, 6))); };
const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

type Filter = 'all' | 'unrecorded' | 'duplicate' | 'refunded' | 'failed';

const STATE_UI: Record<string, { label: string; cls: string }> = {
  recorded: { label: '🟢 HCRS-ൽ ചേർന്നു', cls: 'text-emerald-700' },
  unrecorded: { label: '🔴 പണം വന്നു, HCRS-ൽ ചേർന്നിട്ടില്ല', cls: 'text-rose-700' },
  refunded: { label: '↩ Refund ചെയ്തു – HCRS-ൽ റദ്ദാക്കി', cls: 'text-slate-500' },
  failed: { label: '⚪ പരാജയപ്പെട്ടു (പണം വന്നില്ല)', cls: 'text-slate-500' },
};

export default function RazorpayPanel() {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(() => ymd(new Date()));
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<Record<string, string>>({});
  const [refundFor, setRefundFor] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [q, setQ] = useState('');
  const [searchMode, setSearchMode] = useState('');   // the query whose results are shown

  const authedFetch = async (url: string, init?: RequestInit) => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('Admin login required');
    const res = await fetch(url, { ...init, headers: { ...(init?.headers || {}), Authorization: `Bearer ${token}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
    return body;
  };

  const load = async (d = date) => {
    if (searchMode) return search(searchMode);
    setLoading(true); setErr('');
    try { setData(await authedFetch(`/api/admin/razorpay-day?date=${d}`)); }
    catch (e: any) { setErr(e?.message || 'Load failed'); setData(null); }
    finally { setLoading(false); }
  };
  const go = (d: string) => { setDate(d); setNote({}); setSearchMode(''); loadDay(d); };
  const loadDay = async (d: string) => {
    setLoading(true); setErr('');
    try { setData(await authedFetch(`/api/admin/razorpay-day?date=${d}`)); }
    catch (e: any) { setErr(e?.message || 'Load failed'); setData(null); }
    finally { setLoading(false); }
  };
  const search = async (term: string) => {
    const t = term.trim();
    if (t.length < 6) { setErr('Payment ID, മൊബൈൽ നമ്പർ, 12 അക്ക UPI UTR, അല്ലെങ്കിൽ UPI ID നൽകുക'); return; }
    setLoading(true); setErr(''); setFilter('all'); setSearchMode(t);
    try { setData(await authedFetch(`/api/admin/razorpay-search?q=${encodeURIComponent(t)}`)); }
    catch (e: any) { setErr(e?.message || 'Search failed'); setData(null); }
    finally { setLoading(false); }
  };

  const repair = async (r: any) => {
    setBusy(r.paymentId);
    try {
      const v = await authedFetch('/api/admin/payment-recovery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paymentId: r.paymentId, action: 'verify' }) });
      const d = v.details || {};
      const ok = window.confirm(
        `ഈ പേയ്മെന്റ് ഈ അംഗത്തിന് ചേർത്ത് Active ആക്കട്ടേ?\n\nതുക: ₹${d.amount} (${d.paymentType || ''})\nPayment ID: ${r.paymentId}\n` +
        `അംഗം: ${d.memberName || '-'} • ${d.membershipId || '-'} • ${d.mobile || '-'}\n` +
        (d.keepNote ? `(ഡ്യൂപ്ലിക്കേറ്റ് ഉള്ളതിനാൽ KEEP രേഖയിലേക്ക് ചേർക്കുന്നു)\n` : '') +
        (r.duplicate ? `\n⚠ ഈ നമ്പറിൽ നിന്ന് ഇന്ന് ഒന്നിലധികം പേയ്മെന്റ് ഉണ്ട്. ഒന്ന് മാത്രം ചേർക്കുക, ബാക്കി refund ചെയ്യുക.\n` : '') +
        `\nശരിയാണോ? (Confirm)`
      );
      if (!ok) return;
      const out = await authedFetch('/api/admin/payment-recovery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paymentId: r.paymentId, action: 'repair' }) });
      setNote(n => ({ ...n, [r.paymentId]: out.alreadyRecovered ? '✓ മുമ്പേ ശരിയാക്കിയതാണ്' : '✓ ശരിയാക്കി Active ആക്കി' }));
      await load();
    } catch (e: any) {
      setNote(n => ({ ...n, [r.paymentId]: `⚠ ${e?.message || 'Repair failed'}` }));
    } finally { setBusy(''); }
  };

  const doRefund = async () => {
    const r = refundFor; if (!r) return;
    if (reason.trim().length < 4) { setNote(n => ({ ...n, [r.paymentId]: '⚠ Refund ചെയ്യാനുള്ള കാരണം എഴുതുക' })); return; }
    const ok = window.confirm(
      `ഉറപ്പാണോ? ഈ പണം അംഗത്തിന് തിരികെ അയയ്ക്കും. ഇത് പിന്നീട് തിരുത്താൻ കഴിയില്ല.\n\n` +
      `തുക: ₹${r.amount}\nPayment ID: ${r.paymentId}\nഅംഗം: ${r.name || '-'} • ${r.membershipId || '-'} • ${r.mobile || '-'}\nകാരണം: ${reason.trim()}\n\nRefund ചെയ്യട്ടേ?`
    );
    if (!ok) return;
    setBusy(r.paymentId);
    try {
      const out = await authedFetch('/api/admin/razorpay-refund', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paymentId: r.paymentId, reason: reason.trim() }) });
      setNote(n => ({ ...n, [r.paymentId]: `✓ Refund തുടങ്ങി (${out.refundId}). 5–7 പ്രവൃത്തി ദിവസത്തിനകം അംഗത്തിന്റെ അക്കൗണ്ടിൽ എത്തും. HCRS-ൽ ഈ പേയ്മെന്റും രസീതും റദ്ദാക്കി.` }));
      setRefundFor(null); setReason('');
      await load();
    } catch (e: any) {
      setNote(n => ({ ...n, [r.paymentId]: `⚠ ${e?.message || 'Refund failed'}` }));
    } finally { setBusy(''); }
  };

  const rows: any[] = (data?.rows || []).filter((r: any) =>
    filter === 'all' ? true : filter === 'duplicate' ? r.duplicate : r.state === filter);
  const s = data?.summary;

  return (
    <div className="w-full rounded-2xl border-2 border-indigo-300 bg-indigo-50/60 p-3 sm:p-4 space-y-3">
      <button type="button" onClick={() => { const n = !open; setOpen(n); if (n && !data) load(); }} className="w-full flex items-center justify-between text-left cursor-pointer">
        <div>
          <h3 className="font-black text-slate-950 text-base">💳 Razorpay പേയ്മെന്റുകൾ</h3>
          <p className="text-xs font-bold text-slate-600">ദിവസം തിരിച്ച്: ചേർന്നവ, ചേരാത്തവ, ഇരട്ട പേയ്മെന്റ്, Refund</p>
        </div>
        <span className="text-xl font-black text-indigo-800">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <>
          <div className="flex gap-2">
            <input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') search(q); }}
              placeholder="മൊബൈൽ / UPI UTR (12 അക്കം) / Payment ID / UPI ID"
              className="flex-1 min-w-0 h-11 px-3 rounded-xl border bg-white text-sm font-bold" />
            <button type="button" onClick={() => search(q)} className="h-11 px-4 rounded-xl bg-indigo-700 text-white font-black cursor-pointer shrink-0">🔍 തിരയുക</button>
          </div>
          <p className="text-[11px] font-bold text-slate-500 -mt-1">കഴിഞ്ഞ 30 ദിവസത്തെ പേയ്മെന്റുകളിൽ തിരയും. Google Pay-യിലെ "CICA…" ID അല്ല, 12 അക്ക UPI UTR / Transaction ID നൽകുക.</p>
          {searchMode && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-indigo-100 px-3 py-2">
              <p className="text-xs font-black text-indigo-900 break-all">🔍 "{searchMode}" – തിരയൽ ഫലം ({data?.rows?.length ?? 0})</p>
              <button type="button" onClick={() => { setSearchMode(''); setQ(''); loadDay(date); }} className="text-xs font-black text-indigo-800 underline cursor-pointer shrink-0">ദിവസത്തിലേക്ക് മടങ്ങുക</button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => go(shiftDay(date, -1))} className="h-10 px-3 rounded-xl bg-white border font-black cursor-pointer">◀</button>
            <input type="date" value={date} max={ymd(new Date())} onChange={e => e.target.value && go(e.target.value)} className="h-10 px-3 rounded-xl border bg-white font-bold" />
            <button type="button" disabled={date >= ymd(new Date())} onClick={() => go(shiftDay(date, 1))} className="h-10 px-3 rounded-xl bg-white border font-black cursor-pointer disabled:opacity-40">▶</button>
            <button type="button" onClick={() => load()} className="h-10 px-4 rounded-xl bg-indigo-700 text-white font-black cursor-pointer">{loading ? 'ലോഡ് ചെയ്യുന്നു...' : '↻ പുതുക്കുക'}</button>
          </div>

          {err && <p className="text-sm font-bold text-rose-700">⚠ {err}</p>}

          {s && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-xl bg-white border p-2.5"><p className="text-[11px] font-bold text-slate-500">ആകെ പണം വന്നത്</p><p className="font-black text-slate-900">{inr(s.amountCaptured)} <span className="text-xs text-slate-500">({s.captured})</span></p></div>
              <div className="rounded-xl bg-white border p-2.5"><p className="text-[11px] font-bold text-slate-500">HCRS-ൽ ചേർന്നവ</p><p className="font-black text-emerald-700">{s.recorded}</p></div>
              <div className={`rounded-xl border p-2.5 ${s.unrecorded ? 'bg-rose-50 border-rose-300' : 'bg-white'}`}><p className="text-[11px] font-bold text-slate-500">ചേരാത്തവ</p><p className="font-black text-rose-700">{s.unrecorded}</p></div>
              <div className={`rounded-xl border p-2.5 ${s.duplicates ? 'bg-amber-50 border-amber-300' : 'bg-white'}`}><p className="text-[11px] font-bold text-slate-500">ഇരട്ട പേയ്മെന്റ് / Refund</p><p className="font-black text-amber-700">{s.duplicates} <span className="text-slate-500">/ {s.refunded} ({inr(s.amountRefunded)})</span></p></div>
            </div>
          )}

          {data && (
            <div className="flex flex-wrap gap-1.5">
              {([['all', 'എല്ലാം'], ['unrecorded', 'ചേരാത്തവ'], ['duplicate', 'ഇരട്ട'], ['refunded', 'Refund'], ['failed', 'പരാജയം']] as [Filter, string][]).map(([k, l]) => (
                <button key={k} type="button" onClick={() => setFilter(k)} className={`h-8 px-3 rounded-full text-xs font-black cursor-pointer border ${filter === k ? 'bg-indigo-700 text-white border-indigo-700' : 'bg-white text-slate-700'}`}>{l}</button>
              ))}
            </div>
          )}

          {data && rows.length === 0 && !loading && <p className="text-sm font-bold text-slate-600">{searchMode ? 'ഈ വിവരത്തിൽ കഴിഞ്ഞ 30 ദിവസത്തിൽ Razorpay പേയ്മെന്റ് കണ്ടെത്തിയില്ല. പണം സൊസൈറ്റിയുടെ UPI / QR-ലേക്ക് നേരിട്ട് അടച്ചതാകാം.' : 'ഈ ദിവസം ഈ വിഭാഗത്തിൽ പേയ്മെന്റുകളില്ല.'}</p>}

          <div className="space-y-2">
            {rows.map((r: any) => {
              const ui = STATE_UI[r.state] || { label: `Razorpay: ${r.status}`, cls: 'text-slate-500' };
              return (
                <div key={r.paymentId} className={`rounded-xl border p-3 bg-white ${r.state === 'unrecorded' ? 'border-rose-300 bg-rose-50' : r.duplicate ? 'border-amber-300 bg-amber-50' : r.state === 'refunded' || r.state === 'failed' ? 'opacity-75' : ''}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-1">
                    <p className="font-black text-slate-900">{inr(r.amount)} <span className="text-xs text-slate-500">{r.paymentType || '-'} • {r.createdAt ? fmtDateTime(r.createdAt) : ''}</span></p>
                    {r.duplicate && <span className="text-[11px] font-black text-amber-800 bg-amber-100 rounded-full px-2 py-0.5">⚠ ഇരട്ട പേയ്മെന്റ്</span>}
                  </div>
                  <p className="text-sm font-bold text-slate-800 mt-0.5">{r.name || 'അംഗം കണ്ടെത്തിയില്ല'} {r.membershipId && <span className="text-indigo-700">• {r.membershipId}</span>} {r.mobile && <span className="text-slate-600">• {r.mobile}</span>}</p>
                  <p className="text-[11px] font-mono text-slate-500 break-all">{r.paymentId}{r.vpa ? ` • ${r.vpa}` : ''}{r.utr ? ` • UTR ${r.utr}` : ''}</p>
                  <p className={`text-xs font-black mt-0.5 ${ui.cls}`}>{ui.label}{r.state === 'failed' && r.errorReason ? ` – ${r.errorReason}` : ''}</p>
                  {r.duplicate && r.state !== 'refunded' && <p className="text-[11px] font-bold text-amber-800 mt-0.5">ഒരേ നമ്പറിൽ നിന്ന് ഈ ദിവസം ഒന്നിലധികം {r.paymentType} പേയ്മെന്റ്. ഒന്ന് മാത്രം HCRS-ൽ ചേർക്കുക, ബാക്കി refund ചെയ്യുക.</p>}

                  <div className="flex flex-wrap gap-2 mt-2">
                    {r.state === 'unrecorded' && (
                      <button type="button" disabled={busy === r.paymentId} onClick={() => repair(r)} className="text-xs font-black bg-rose-600 text-white rounded-lg px-3 py-1.5 cursor-pointer disabled:opacity-50">🛠 ശരിയാക്കി Active ആക്കുക</button>
                    )}
                    {r.canRefund && (
                      <button type="button" disabled={busy === r.paymentId} onClick={() => { setRefundFor(r); setReason(r.duplicate ? 'ഇരട്ട പേയ്മെന്റ് (Duplicate payment)' : ''); }} className="text-xs font-black bg-white text-amber-800 border border-amber-400 rounded-lg px-3 py-1.5 cursor-pointer disabled:opacity-50">↩ Refund ചെയ്യുക</button>
                    )}
                    {r.refundBlock === 'only_payment' && r.state === 'recorded' && (
                      <span className="text-[11px] font-bold text-slate-500">Refund: അംഗത്തിന്റെ ഒരേയൊരു പേയ്മെന്റ് ആയതിനാൽ ഇവിടെ നിന്ന് അനുവദിക്കില്ല</span>
                    )}
                  </div>

                  {refundFor?.paymentId === r.paymentId && (
                    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 space-y-2">
                      <p className="text-xs font-black text-amber-900">{inr(r.amount)} അംഗത്തിന് തിരികെ അയയ്ക്കും. കാരണം എഴുതുക:</p>
                      {!r.hcrsRecorded && <p className="text-[11px] font-bold text-amber-800">ഈ പേയ്മെന്റ് HCRS-ൽ ചേർത്തിട്ടില്ല. Refund ചെയ്താൽ ഇതിന്റെ പേരിൽ അംഗത്വം പുതുക്കില്ല.</p>}
                      <input value={reason} onChange={e => setReason(e.target.value)} placeholder="ഉദാ: ഇരട്ട പേയ്മെന്റ്" className="w-full h-10 px-3 rounded-lg border bg-white text-sm font-bold" />
                      <div className="flex gap-2">
                        <button type="button" disabled={busy === r.paymentId} onClick={doRefund} className="text-xs font-black bg-amber-600 text-white rounded-lg px-3 py-1.5 cursor-pointer disabled:opacity-50">{busy === r.paymentId ? 'ചെയ്യുന്നു...' : 'Refund ഉറപ്പിക്കുക'}</button>
                        <button type="button" onClick={() => { setRefundFor(null); setReason(''); }} className="text-xs font-black bg-white border rounded-lg px-3 py-1.5 cursor-pointer">റദ്ദാക്കുക</button>
                      </div>
                    </div>
                  )}
                  {note[r.paymentId] && <p className="text-xs font-bold text-slate-700 mt-1.5">{note[r.paymentId]}</p>}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
