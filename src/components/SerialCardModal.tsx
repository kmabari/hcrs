import { useRef, useState } from 'react';
import html2canvas from 'html2canvas';
import { toast } from 'sonner';
import { Download, X } from 'lucide-react';
import { html2canvasOklchOnClone, triggerFileDownload, imageUrlToDataUrl } from '../lib/imageUtils';
import { FALLBACK_LOGO_URL } from '../constants';

/**
 * HCRS statement-form serial card: the serial number is ISSUED BY THE SOCIETY for its own records.
 * It is not a company document and carries no company verification. Plain hex colours + inline styles
 * only, so html2canvas renders it exactly as shown.
 */
export type SerialCardData = { serial: string; name: string; relation: string; memberId?: string; date?: string };

const fmtDate = (v: any): string => {
  if (!v) return '';
  let d: Date;
  if (typeof v === 'object' && typeof v.seconds === 'number') d = new Date(v.seconds * 1000);
  else if (typeof v?.toDate === 'function') d = v.toDate();
  else d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB');
};

export const serialCardFromClaim = (claim: any, relationLabel: string, memberId?: string): SerialCardData => ({
  serial: String(claim?.tokenNo || claim?.serialNo || '').trim(),
  name: String(claim?.userName || claim?.name || '').trim(),
  relation: relationLabel,
  memberId: memberId || claim?.membershipId || '',
  date: fmtDate(claim?.createdAt || claim?.submittedAt || claim?.updatedAt)
});

export function SerialCard({ data, id }: { data: SerialCardData; id?: string }) {
  return (
    <div id={id} style={{ width: 340, borderRadius: 18, overflow: 'hidden', background: '#ffffff', border: '2px solid #1a2b5c', fontFamily: 'Arial, "Noto Sans Malayalam", sans-serif', color: '#0f172a', boxShadow: '0 6px 18px rgba(15,23,42,.18)' }}>
      <div style={{ background: '#1a2b5c', color: '#ffffff', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <img src={FALLBACK_LOGO_URL} alt="HCRS" crossOrigin="anonymous" referrerPolicy="no-referrer" style={{ width: 38, height: 38, objectFit: 'contain', background: '#ffffff', borderRadius: 10, padding: 3 }} />
        <div style={{ lineHeight: 1.25 }}>
          <div style={{ fontSize: 12.5, fontWeight: 800, letterSpacing: 0.3 }}>HIGHRICH COMMUNITY REVIVAL SOCIETY</div>
          <div style={{ fontSize: 10, opacity: 0.85 }}>Reg. No: TSR/TC/93/2025 • www.hcrs.in</div>
        </div>
      </div>
      <div style={{ background: '#C2410C', color: '#ffffff', textAlign: 'center', padding: '5px 8px', fontSize: 11, fontWeight: 800, letterSpacing: 0.4 }}>
        STATEMENT FORM SERIAL CARD • സീരിയൽ കാർഡ്
      </div>
      <div style={{ padding: '14px 16px 10px', textAlign: 'center' }}>
        <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748b' }}>സൊസൈറ്റി നൽകിയ സീരിയൽ നമ്പർ (Serial No. issued by HCRS)</div>
        <div style={{ fontSize: 40, fontWeight: 900, color: '#1a2b5c', letterSpacing: 1.5, lineHeight: 1.15, margin: '4px 0 8px', fontFamily: '"Courier New", monospace' }}>
          {data.serial || '—'}
        </div>
        <div style={{ textAlign: 'left', background: '#f1f5f9', borderRadius: 10, padding: '8px 10px', fontSize: 12, lineHeight: 1.6 }}>
          <div><span style={{ color: '#64748b', fontWeight: 700 }}>പേര് / Name: </span><b>{data.name || '—'}</b></div>
          <div><span style={{ color: '#64748b', fontWeight: 700 }}>ബന്ധം / Relation: </span><b>{data.relation || '—'}</b></div>
          {data.memberId ? <div><span style={{ color: '#64748b', fontWeight: 700 }}>Membership ID: </span><b>{data.memberId}</b></div> : null}
          {data.date ? <div><span style={{ color: '#64748b', fontWeight: 700 }}>സമർപ്പിച്ച തീയതി: </span><b>{data.date}</b></div> : null}
        </div>
      </div>
      <div style={{ background: '#ecfdf5', borderTop: '1px solid #a7f3d0', color: '#065f46', fontSize: 9.5, fontWeight: 700, textAlign: 'center', padding: '6px 10px', lineHeight: 1.4 }}>
        HCRS രേഖകൾക്കായി സൊസൈറ്റി നൽകുന്ന നമ്പർ. ഭാവി ആവശ്യങ്ങൾക്ക് സൂക്ഷിക്കുക.
      </div>
    </div>
  );
}

export async function downloadSerialCardImage(elementId: string, data: SerialCardData) {
  const el = document.getElementById(elementId);
  if (!el) { toast.error('സീരിയൽ കാർഡ് കണ്ടെത്താൻ സാധിച്ചില്ല.'); return; }
  const t = toast.loading('സീരിയൽ കാർഡ് ചിത്രം തയ്യാറാക്കുന്നു...');
  try {
    if ((document as any).fonts?.ready) { try { await (document as any).fonts.ready; } catch { /* ignore */ } }
    // Inline the logo first so the image never comes out without it (cross-origin images).
    for (const img of Array.from(el.querySelectorAll('img')) as HTMLImageElement[]) {
      if (img.src.startsWith('data:')) continue;
      try { const d = await imageUrlToDataUrl(img.src); if (d && d.startsWith('data:')) { img.src = d; await new Promise(r => { if (img.complete) r(0); else { img.onload = img.onerror = () => r(0); } }); } } catch { /* keep */ }
    }
    const canvas = await html2canvas(el, { scale: 3, useCORS: true, allowTaint: false, backgroundColor: '#ffffff', logging: false, onclone: html2canvasOklchOnClone });
    const img = canvas.toDataURL('image/png');
    const name = `HCRS_Serial_${String(data.serial || 'card').replace(/[^A-Za-z0-9_-]/g, '_')}_${String(data.name || '').trim().replace(/[^A-Za-z0-9]+/g, '_')}.png`;
    if (!triggerFileDownload(img, name)) {
      const a = document.createElement('a'); a.href = img; a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 200);
    }
    toast.success('സീരിയൽ കാർഡ് ചിത്രം ഡൗൺലോഡ് ചെയ്തു. ഗാലറിയിൽ സൂക്ഷിക്കുക.', { id: t });
  } catch (e) {
    console.error('serial card image', e);
    toast.error('ചിത്രം തയ്യാറാക്കാൻ കഴിഞ്ഞില്ല. ദയവായി സ്ക്രീൻഷോട്ട് എടുക്കുക.', { id: t });
  }
}

/** Full-screen viewer: one or more serial cards, each with its own image download button. */
export default function SerialCardModal({ cards, onClose }: { cards: SerialCardData[]; onClose: () => void }) {
  const base = useRef(`sc-${Math.random().toString(36).slice(2, 8)}`).current;
  const [busy, setBusy] = useState('');
  return (
    <div className="fixed inset-0 z-[9999] bg-slate-950/80 backdrop-blur-sm flex items-start justify-center overflow-y-auto p-4" onClick={onClose}>
      <div className="w-full max-w-sm my-6 space-y-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between text-white">
          <h3 className="font-black text-base">സീരിয്യൽ കാർഡ് ({cards.length})</h3>
          <button type="button" onClick={onClose} className="w-10 h-10 rounded-full bg-white/15 flex items-center justify-center" aria-label="അടയ്ക്കുക"><X className="w-5 h-5" /></button>
        </div>
        {cards.length === 0 && <p className="rounded-xl bg-white p-4 text-sm font-bold text-slate-700">ഈ ഫോമിന് സീരിയൽ നമ്പർ ലഭ്യമല്ല.</p>}
        {cards.map((c, i) => {
          const elId = `${base}-${i}`;
          return (
            <div key={elId} className="flex flex-col items-center gap-2.5">
              <SerialCard data={c} id={elId} />
              <button type="button" disabled={!!busy || !c.serial}
                onClick={async () => { setBusy(elId); await downloadSerialCardImage(elId, c); setBusy(''); }}
                className="w-[340px] h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-black flex items-center justify-center gap-2 disabled:opacity-60">
                <Download className="w-4 h-4" /> {busy === elId ? 'തയ്യാറാക്കുന്നു…' : 'ചിത്രമായി ഡൗൺലോഡ് ചെയ്യുക'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
