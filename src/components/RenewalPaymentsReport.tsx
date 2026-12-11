import { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { authenticatedFetch } from '../lib/authenticatedFetch';
import { toast } from 'sonner';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const inr = (n: number) => '₹' + n.toLocaleString('en-IN');

/** Renewal payments only (paid & verified) — count, amount, month-wise and member-wise, for yearly calculation. Read-only. */
export default function RenewalPaymentsReport() {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [year, setYear] = useState<string>('all');

  const load = async () => {
    setLoading(true);
    try {
      const res = await authenticatedFetch('/api/admin/payments?limit=10000');
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(j.error || 'Load failed'); setRows([]); return; }
      setRows(Array.isArray(j.payments) ? j.payments : []);
    } catch { toast.error('Network problem'); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const renewals = useMemo(() => {
    const seen = new Set<string>();
    return rows.filter(p => {
      if (String(p.paymentType).toLowerCase() !== 'renewal') return false;
      const ok = String(p.status).toUpperCase() === 'SUCCESS' || String(p.paymentStatus).toUpperCase() === 'PAYMENT_VERIFIED';
      if (!ok) return false;
      const k = String(p.paymentId || p.id);
      if (seen.has(k)) return false;
      seen.add(k); return true;
    }).map(p => ({ ...p, date: String(p.paymentDate || '').slice(0, 10) }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [rows]);

  const years = useMemo(() => Array.from(new Set(renewals.map(r => r.date.slice(0, 4)).filter(Boolean))).sort().reverse(), [renewals]);
  const list = useMemo(() => year === 'all' ? renewals : renewals.filter(r => r.date.startsWith(year)), [renewals, year]);
  const total = list.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const people = new Set(list.map(r => String(r.mobile || '').replace(/\D/g, '').slice(-10) || r.membershipId || r.id)).size;
  const monthly = useMemo(() => {
    const m = new Map<string, { n: number; amt: number }>();
    list.forEach(r => { const k = r.date.slice(0, 7) || 'unknown'; const c = m.get(k) || { n: 0, amt: 0 }; c.n++; c.amt += Number(r.amount) || 0; m.set(k, c); });
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [list]);

  const exportXlsx = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(list.map(r => ({
      Date: r.date, Name: r.name || '', 'Membership ID': r.membershipId || '', Mobile: r.mobile || '', Amount: Number(r.amount) || 0, Method: r.method || '', 'Payment ID': r.paymentId || ''
    }))), 'Renewals');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(monthly.map(([k, v]) => ({ Month: k, Renewals: v.n, Amount: v.amt }))), 'Month-wise');
    XLSX.writeFile(wb, `HCRS_Renewal_Payments_${year}.xlsx`);
  };

  const Stat = ({ label, value }: { label: string; value: string }) => (
    <div className="rounded-xl border p-3 bg-white"><p className="text-[11px] font-bold text-slate-500">{label}</p><p className="text-xl font-black font-mono">{value}</p></div>
  );

  return (
    <section className="w-full space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-black text-lg mr-auto">Renewal Payments (റിന്യൂവൽ പേയ്മെന്റ് മാത്രം)</h3>
        <select value={year} onChange={e => setYear(e.target.value)} className="border rounded-lg px-2 py-1.5 text-sm font-bold">
          <option value="all">All years</option>
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <button type="button" onClick={load} disabled={loading} className="text-sm font-bold border rounded-lg px-3 py-1.5 disabled:opacity-50">Refresh</button>
        <button type="button" onClick={exportXlsx} disabled={!list.length} className="text-sm font-bold bg-slate-900 text-white rounded-lg px-3 py-1.5 disabled:opacity-50">Download Excel</button>
      </div>
      {loading ? <p className="text-sm text-slate-500">Loading…</p> : <>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="റിന്യൂവൽ പേയ്മെന്റുകൾ" value={list.length.toLocaleString('en-IN')} />
          <Stat label="ആകെ തുക" value={inr(total)} />
          <Stat label="വ്യത്യസ്ത അംഗങ്ങൾ" value={people.toLocaleString('en-IN')} />
        </div>
        <div>
          <p className="text-sm font-black mb-1">മാസം തിരിച്ച്</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {monthly.map(([k, v]) => <div key={k} className="rounded-lg border bg-white p-2 text-xs"><p className="font-black">{k.length === 7 ? `${MONTHS[Number(k.slice(5)) - 1]} ${k.slice(0, 4)}` : k}</p><p className="font-mono">{v.n} • {inr(v.amt)}</p></div>)}
          </div>
        </div>
        <div className="overflow-x-auto max-h-[60vh] overflow-y-auto rounded-xl border bg-white">
          <table className="w-full text-xs">
            <thead className="bg-slate-100 sticky top-0"><tr>{['Date', 'Name', 'Member ID', 'Mobile', 'Amount', 'Payment ID'].map(h => <th key={h} className="text-left px-2 py-1.5">{h}</th>)}</tr></thead>
            <tbody>{list.map(r => <tr key={r.id} className="border-t"><td className="px-2 py-1 font-mono">{r.date}</td><td className="px-2 py-1">{r.name || '—'}</td><td className="px-2 py-1 font-mono">{r.membershipId || '—'}</td><td className="px-2 py-1 font-mono">{r.mobile || '—'}</td><td className="px-2 py-1 font-mono">{inr(Number(r.amount) || 0)}</td><td className="px-2 py-1 font-mono break-all">{r.paymentId}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="text-[11px] text-slate-500">സൈറ്റിലൂടെ (Razorpay) അടച്ച് വെരിഫൈ ആയ റിന്യൂവലുകൾ മാത്രം. ഓഫ്‌ലൈൻ/മാനുവൽ എൻട്രികൾ ഇതിൽ ഉൾപ്പെടില്ല.</p>
      </>}
    </section>
  );
}
