import { useState, useEffect, useRef } from 'react';
import { collection, getDocs, addDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { UserProfile, PaymentReceipt } from '../types';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Receipt, Printer, Download, Eye, X, ShieldCheck, FileDown, Image as ImageIcon } from 'lucide-react';
import { toast } from 'sonner';
import { buildRegistrationReceipt, buildProfileRenewalReceipt, displayReceiptLabel, buildReceiptCardHtml, RECEIPT_CARD_CSS, makeReceiptQr, printA4Receipts, downloadSingleReceipt } from '../lib/receiptUtils';
import { getReceiptPaymentKey } from '../lib/paymentReceiptInvariants';

interface PaymentReceiptsProps {
  user: UserProfile;
  /** 'compact' renders a slim list for coloured dashboard cards (same data, same receipt modal). */
  variant?: 'default' | 'compact';
}

// Shows the fixed-size (198 mm) receipt scaled down to fit the modal width.
function ScaledReceipt({ html }: { html: string }) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState<number | undefined>(undefined);
  useEffect(() => {
    const fit = () => {
      const outer = outerRef.current, inner = innerRef.current;
      if (!outer || !inner) return;
      const s = Math.min(1, outer.clientWidth / inner.scrollWidth);
      setScale(s);
      setHeight(inner.scrollHeight * s);
    };
    fit();
    const t = setTimeout(fit, 300);
    window.addEventListener('resize', fit);
    return () => { clearTimeout(t); window.removeEventListener('resize', fit); };
  }, [html]);
  return (
    <div ref={outerRef} className="w-full overflow-hidden" style={{ height }}>
      <div ref={innerRef} style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: 'max-content' }} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

export default function PaymentReceipts({ user, variant = 'default' }: PaymentReceiptsProps) {
  const [receipts, setReceipts] = useState<PaymentReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);
  const [receiptQr, setReceiptQr] = useState('');
  useEffect(() => {
    let alive = true;
    if (selectedReceipt) makeReceiptQr(user).then(q => { if (alive) setReceiptQr(q); });
    return () => { alive = false; };
  }, [selectedReceipt, user.uid]);

  const isLifeMember = user.membership_type === 'LIFE_MEMBER' || user.membershipType === 'Life';

  // Format date safely
  const getFormattedDate = (dateVal: any) => {
    if (!dateVal) return '';
    if (dateVal.toDate) return dateVal.toDate().toISOString().split('T')[0];
    if (dateVal.seconds) return new Date(dateVal.seconds * 1000).toISOString().split('T')[0];
    return new Date(dateVal).toISOString().split('T')[0];
  };

  useEffect(() => {
    const fetchReceipts = async () => {
      if (!user?.uid) {
        console.warn('PaymentReceipts: user.uid is missing or uninitialized. Skipping fetch.');
        setLoading(false);
        return;
      }
      setLoading(true);

      // Every member keeps the historical registration receipt. Newer payment fields
      // are included when available; legacy members use joining date + serial number.
      const registrationReceipt = buildRegistrationReceipt(user);

      let dbReceipts: PaymentReceipt[] = [];
      try {
        console.log(`PaymentReceipts: Fetching receipts for user UID: ${user.uid}`);
        const querySnapshot = await getDocs(collection(db, 'users', user.uid, 'receipts'));
        dbReceipts = querySnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        })) as PaymentReceipt[];
        console.log(`PaymentReceipts: Successfully fetched ${dbReceipts.length} receipts from database.`);
      } catch (error) {
        console.warn('PaymentReceipts: Could not load extra subcollection receipts, falling back to profile record:', error);
      }

      let combined: PaymentReceipt[] = [registrationReceipt];

      // Some verified legacy renewals updated the member profile successfully but
      // pre-date the deterministic receipt write. Recover that latest legitimate
      // renewal for display from its persisted transaction marker; never infer a
      // financial receipt from expiry/renewal dates alone.
      const profileRenewalReceipt = buildProfileRenewalReceipt(user);
      if (profileRenewalReceipt) {
        const profilePaymentKey = getReceiptPaymentKey(profileRenewalReceipt as any);
        const alreadyStored = dbReceipts.some(receipt =>
          getReceiptPaymentKey(receipt as any) === profilePaymentKey
        );
        if (!alreadyStored) combined.push(profileRenewalReceipt);
      }

      if (dbReceipts.length > 0) {
        // Keep genuine registration receipts from Firestore and only de-duplicate the
        // rendered view by stable receipt/payment identity.
        const nonRegReceipts: PaymentReceipt[] = [];

        for (const r of dbReceipts) {
          const isReg = r.id === `reg-${user.uid}` || 
                        (!!registrationReceipt && r.receiptNo === registrationReceipt.receiptNo) ||
                        r.receiptType === 'Membership Fee' || 
                        r.receiptType === 'Life Membership' ||
                        r.receiptLabel?.includes('Registration');
          if (isReg) {
            const duplicate = combined.some(existing =>
              (r.receiptNo && existing.receiptNo === r.receiptNo) ||
              (r.paymentId && existing.paymentId === r.paymentId) ||
              (r.transactionId && existing.transactionId === r.transactionId)
            );
            if (!duplicate) {
              const legacyIndex = combined.findIndex(existing => existing.id === `reg-${user.uid}`);
              const legacyReceipt = legacyIndex >= 0 ? combined[legacyIndex] : null;
              if (legacyReceipt && !legacyReceipt.paymentId && !legacyReceipt.transactionId) {
                // Prefer a genuine stored registration receipt over the legacy fallback.
                combined[legacyIndex] = r;
              } else {
                combined.push(r);
              }
            }
          } else {
            nonRegReceipts.push(r);
          }
        }

        // De-duplicate only records representing the same payment. Calendar year is
        // not an identity: two genuinely captured payments must remain visible.
        const renewalMap = new Map<string, { primary: PaymentReceipt; docIdsToDelete: string[] }>();

        for (const r of nonRegReceipts) {
          const year = (r as any).year || (r.paymentDate ? new Date(r.paymentDate).getFullYear() : new Date().getFullYear());
          const key = getReceiptPaymentKey(r as any);

          const isUserApproved = user.isApproved && !user.renewalPending;
          const cleanReceipt: PaymentReceipt = {
            ...r,
            status: isUserApproved && (r.status === 'Pending Verification' || !r.status) ? 'Paid' : (r.status || 'Paid'),
            receiptLabel: 'Annual Renewal Receipt',
            receiptType: 'Annual Renewal',
            amount: r.amount || 100,
            year: year
          };

          if (!renewalMap.has(key)) {
            renewalMap.set(key, { primary: cleanReceipt, docIdsToDelete: [] });
          } else {
            const entry = renewalMap.get(key)!;
            const existing = entry.primary;

            // Determine which receipt document to retain as the primary:
            // Prefer official HCRS-REN format over temporary RCP-REN format
            const existingIsOfficial = existing.receiptNo?.startsWith('HCRS-REN-');
            const cleanIsOfficial = cleanReceipt.receiptNo?.startsWith('HCRS-REN-');

            if (cleanIsOfficial && !existingIsOfficial) {
              if (existing.id && !existing.id.startsWith('reg-')) {
                entry.docIdsToDelete.push(existing.id);
              }
              entry.primary = {
                ...cleanReceipt,
                transactionId: cleanReceipt.transactionId || (existing as any).transactionId || (existing as any).paymentId || '',
                paymentId: cleanReceipt.paymentId || (existing as any).paymentId || ''
              };
            } else {
              if (cleanReceipt.id && !cleanReceipt.id.startsWith('reg-')) {
                entry.docIdsToDelete.push(cleanReceipt.id);
              }
              entry.primary = {
                ...existing,
                transactionId: existing.transactionId || (cleanReceipt as any).transactionId || (cleanReceipt as any).paymentId || '',
                paymentId: existing.paymentId || (cleanReceipt as any).paymentId || '',
                status: cleanReceipt.status === 'Paid' ? 'Paid' : existing.status
              };
            }
          }
        }

        // Display one derived receipt per renewal cycle without mutating receipt history.
        for (const [_, entry] of renewalMap) {
          combined.push(entry.primary);
          if (entry.docIdsToDelete.length > 0) {
            console.warn('PaymentReceipts: Duplicate renewal receipts detected; no records were deleted:', entry.docIdsToDelete);
          }
        }
      }

      // Sort chronologically, newest first
      combined.sort((a, b) => {
        const dateA = new Date(a.paymentDate || 0).getTime();
        const dateB = new Date(b.paymentDate || 0).getTime();
        return dateB - dateA;
      });

      setReceipts(combined);
      setLoading(false);
    };

    fetchReceipts();
  }, [user.uid, user.registrationDate, user.serialNo, user.isApproved, user.renewalPending, isLifeMember]);


  const handlePrint = () => {
    if (!selectedReceipt) return;
    if (!printA4Receipts([{ member: user, receipt: selectedReceipt }], `HCRS Receipt - ${selectedReceipt.receiptNo}`)) {
      toast.error('Please allow pop-ups to print the receipt.');
    }
  };

  const downloadReceiptImage = async () => {
    if (!selectedReceipt) return;
    const loadingToast = toast.loading('Generating receipt image...');
    try {
      await downloadSingleReceipt(user, selectedReceipt, 'png');
      toast.success('Receipt image downloaded successfully!', { id: loadingToast });
    } catch (error) {
      console.error('Error generating receipt image:', error);
      toast.error('Could not generate image. Please try Print / Save as PDF.', { id: loadingToast });
    }
  };

  const downloadReceiptPDF = async () => {
    if (!selectedReceipt) return;
    const loadingToast = toast.loading('Generating PDF document...');
    try {
      await downloadSingleReceipt(user, selectedReceipt, 'pdf');
      toast.success('Receipt PDF downloaded successfully!', { id: loadingToast });
    } catch (error) {
      console.error('Error generating receipt PDF:', error);
      toast.error('Could not generate PDF. Please try Print / Save as PDF.', { id: loadingToast });
    }
  };

  const isCompact = variant === 'compact';

  const compactList = (
    <div className="space-y-2">
      <p className="text-xs font-black" style={{ color: '#CECBF6' }}>പേയ്‌മെന്റ് രസീതുകൾ</p>
      {loading ? (
        <p className="text-xs font-bold py-2" style={{ color: '#CECBF6' }}>രസീതുകൾ ലോഡ് ചെയ്യുന്നു...</p>
      ) : receipts.length === 0 ? (
        <p className="text-xs font-bold py-2" style={{ color: '#CECBF6' }}>രസീതുകൾ ഒന്നുമില്ല.</p>
      ) : (
        receipts.map((receipt) => (
          <div key={receipt.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5 bg-white/10 border border-white/10">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-black text-white truncate">{displayReceiptLabel(receipt)} • ₹{receipt.amount}</p>
              <p className="text-xs font-bold truncate" style={{ color: '#CECBF6' }}>{receipt.paymentDate} • No: {receipt.receiptNo}</p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedReceipt(receipt)}
              className="w-10 h-10 rounded-lg bg-white text-[#3C3489] flex items-center justify-center shrink-0 cursor-pointer hover:bg-slate-100"
              title="രസീത് കാണുക / ഡൗൺലോഡ്"
              aria-label="രസീത് ഡൗൺലോഡ്"
            >
              <Download className="w-4 h-4" />
            </button>
          </div>
        ))
      )}
    </div>
  );

  return (
    <Card className={isCompact
      ? "w-full bg-transparent border-0 ring-0 shadow-none rounded-none p-0 m-0 overflow-visible gap-0 text-white"
      : "w-full bg-white border border-slate-150/80 shadow-2xl shadow-slate-100/40 rounded-3xl p-6 mt-6 overflow-hidden"}>
      {isCompact ? compactList : (<>
      <div className="flex items-center gap-3.5 mb-6 pb-4 border-b border-slate-100">
        <div className="bg-brand-magenta/5 border border-brand-magenta/10 p-2.5 rounded-2xl text-brand-magenta shadow-sm">
          <Receipt className="w-5 h-5" />
        </div>
        <div className="flex-1">
          <h3 className="font-black text-slate-900 tracking-tight text-sm sm:text-base flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 leading-tight">
            <span>Payment Receipts</span>
            <span className="text-[11px] sm:text-xs text-slate-700 font-extrabold sm:before:content-['•'] sm:before:mr-2">പേയ്‌മെന്റ് രസീതുകൾ</span>
          </h3>
          <p className="text-[10px] sm:text-xs text-slate-700 font-extrabold mt-0.5">Your official financial records with HCRS.</p>
        </div>
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-10 text-slate-300">
          <span className="w-8 h-8 border-4 border-brand-magenta border-t-transparent rounded-full animate-spin"></span>
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-500 mt-3">Loading Receipts...</p>
        </div>
      ) : receipts.length === 0 ? (
        <div className="text-center py-10 text-slate-500 font-bold text-xs">
          No receipts found.
        </div>
      ) : (
        <div className="space-y-3.5">
          {receipts.map((receipt) => (
            <div
              key={receipt.id}
              className="flex items-center justify-between p-4 bg-gradient-to-r from-slate-50 to-slate-100/30 border border-slate-100 rounded-2xl hover:border-brand-magenta/25 hover:from-white hover:to-white hover:shadow-md hover:shadow-slate-150/40 transition-all duration-300 group"
            >
              <div className="flex items-center gap-3.5">
                <div className="bg-white p-2.5 rounded-xl border border-slate-200/60 shadow-sm text-slate-500 group-hover:text-brand-magenta transition-colors">
                  <Receipt className="w-4.5 h-4.5" />
                </div>
                <div>
                  <h4 className="font-extrabold text-slate-950 text-xs sm:text-sm">{displayReceiptLabel(receipt)}</h4>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-1 text-[10px] text-slate-600 font-extrabold">
                    <span>No: {receipt.receiptNo}</span>
                    <span className="hidden sm:inline">•</span>
                    <span>Date: {receipt.paymentDate}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-4">
                <div className="text-right">
                  <p className="text-sm sm:text-md font-black text-brand-magenta">₹{receipt.amount}</p>
                  <span className="inline-flex items-center gap-1 bg-green-50 border border-green-200/50 text-green-700 text-[8px] font-black px-1.5 py-0.5 rounded-full uppercase tracking-wider">
                    {receipt.status}
                  </span>
                </div>

                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSelectedReceipt(receipt)}
                  className="h-9 px-3 border-slate-200 font-black rounded-xl text-[10px] uppercase hover:bg-brand-magenta/5 hover:text-brand-magenta transition-all cursor-pointer shadow-sm"
                >
                  <Eye className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      </>)}

      {/* Printable Receipt Modal */}
      {selectedReceipt && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in duration-200">
          <div className="bg-white rounded-[32px] w-full max-w-3xl shadow-2xl border border-slate-100 overflow-hidden flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
              <span className="text-[10px] font-black uppercase text-brand-magenta tracking-widest">Official Document</span>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setSelectedReceipt(null)}
                className="rounded-full w-8 h-8 text-slate-400 hover:text-slate-950 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            {/* Modal Scrollable Container: the same receipt design used for print and PDF */}
            <div className="overflow-y-auto p-3 sm:p-5 flex-1 bg-slate-100">
              <style>{RECEIPT_CARD_CSS}</style>
              <ScaledReceipt html={buildReceiptCardHtml(user, selectedReceipt, receiptQr)} />
            </div>

            {/* Modal Actions */}
            <div className="flex flex-col sm:flex-row gap-2 px-6 py-5 border-t border-slate-100 bg-slate-50">
              <Button
                onClick={handlePrint}
                className="flex-1 bg-slate-900 hover:bg-slate-800 text-white font-black text-[10px] uppercase tracking-wider h-11 rounded-xl flex items-center justify-center gap-2 cursor-pointer transition-all shadow-sm"
              >
                <Printer className="w-4 h-4" />
                <span>Print Receipt</span>
              </Button>
              <Button
                onClick={downloadReceiptPDF}
                className="flex-1 bg-[#0054A6] hover:bg-[#004ca0] text-white font-black text-[10px] uppercase tracking-wider h-11 rounded-xl flex items-center justify-center gap-2 cursor-pointer transition-all shadow-sm"
              >
                <FileDown className="w-4 h-4" />
                <span>Download PDF</span>
              </Button>
              <Button
                variant="outline"
                onClick={downloadReceiptImage}
                className="flex-1 border-slate-200 hover:bg-slate-100 text-slate-700 font-black text-[10px] uppercase tracking-wider h-11 rounded-xl flex items-center justify-center gap-2 cursor-pointer transition-all shadow-sm"
              >
                <ImageIcon className="w-4 h-4" />
                <span>Download Image</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
