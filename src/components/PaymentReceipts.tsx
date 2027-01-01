import { useState, useEffect } from 'react';
import { collection, getDocs, addDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { UserProfile, PaymentReceipt } from '../types';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Receipt, Printer, Download, Eye, X, ShieldCheck, FileDown, Image as ImageIcon } from 'lucide-react';
import { FALLBACK_LOGO_URL, HCRS_OFFICIAL_DETAILS } from '../constants';
import html2canvas from 'html2canvas';
import { html2canvasOklchOnClone, imageUrlToDataUrl, triggerFileDownload } from '../lib/imageUtils';
import { jsPDF } from 'jspdf';
import { toast } from 'sonner';
import { buildRegistrationReceipt, buildProfileRenewalReceipt, getReceiptMembershipCategory, displayReceiptLabel, receiptPurposeDetailEn, receiptPurposeDetailMl, receiptTitleFor } from '../lib/receiptUtils';
import { getReceiptPaymentKey } from '../lib/paymentReceiptInvariants';

interface PaymentReceiptsProps {
  user: UserProfile;
  /** 'compact' renders a slim list for coloured dashboard cards (same data, same receipt modal). */
  variant?: 'default' | 'compact';
}

export default function PaymentReceipts({ user, variant = 'default' }: PaymentReceiptsProps) {
  const [receipts, setReceipts] = useState<PaymentReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);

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

  const convertNumberToWords = (num: number) => {
    const a = ['', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ', 'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'Seventeen ', 'Eighteen ', 'Nineteen '];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    
    if (num === 0) return 'Zero';
    if (num < 20) return a[num];
    if (num < 100) return b[Math.floor(num / 10)] + (num % 10 !== 0 ? ' ' + a[num % 10] : '');
    if (num < 1000) return a[Math.floor(num / 100)] + 'Hundred ' + (num % 100 !== 0 ? 'and ' + convertNumberToWords(num % 100) : '');
    return num.toString();
  };

  const handlePrint = () => {
    const printContent = document.getElementById('printable-receipt-card');
    if (!printContent) return;
    
    const originalContent = document.body.innerHTML;
    const printWindow = window.open('', '_blank');
    if (printWindow) {
      printWindow.document.write(`
        <html>
          <head>
            <title>HCRS Receipt - ${selectedReceipt?.receiptNo}</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <style>
              @media print {
                body {
                  padding: 20px;
                  background: white;
                }
              }
            </style>
          </head>
          <body onload="window.print(); window.close();">
            <div class="max-w-xl mx-auto p-4">
              ${printContent.innerHTML}
            </div>
          </body>
        </html>
      `);
      printWindow.document.close();
    }
  };

  const renderReceiptCanvas = async () => {
    const cardElement = document.getElementById('printable-receipt-card');
    if (!cardElement) throw new Error('Receipt element not found');

    const images = Array.from(cardElement.querySelectorAll('img')) as HTMLImageElement[];
    const originalSources = images.map(image => ({ image, src: image.src }));

    try {
      // Cross-origin logos can taint a mobile canvas. Inline them before capture;
      // if an external image cannot be inlined, use the bundled official seal.
      for (const image of images) {
        if (!image.src || image.src.startsWith('data:')) continue;
        const dataUrl = await imageUrlToDataUrl(image.src);
        image.src = dataUrl.startsWith('data:')
          ? dataUrl
          : new URL('/hcrs-official-seal.png', window.location.origin).href;
        try {
          await image.decode();
        } catch {
          // html2canvas will retry the local fallback during rendering.
        }
      }

      const mobile = window.matchMedia('(max-width: 768px)').matches;
      return await html2canvas(cardElement, {
        scale: mobile ? 2 : 2.5,
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#FFFFFF',
        logging: false,
        imageTimeout: 10000,
        scrollX: 0,
        scrollY: -window.scrollY,
        onclone: clonedDoc => {
          html2canvasOklchOnClone(clonedDoc);
          const clonedCard = clonedDoc.getElementById('printable-receipt-card');
          if (clonedCard) {
            clonedCard.style.contentVisibility = 'visible';
            clonedCard.style.overflow = 'visible';
          }
        }
      });
    } finally {
      originalSources.forEach(({ image, src }) => {
        image.src = src;
      });
    }
  };

  const downloadReceiptImage = async () => {
    const loadingToast = toast.loading('Generating receipt image download...');
    try {
      await new Promise(resolve => setTimeout(resolve, 150));
      const canvas = await renderReceiptCanvas();
      
      const imageBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image conversion failed')), 'image/png');
      });
      if (!triggerFileDownload(imageBlob, `Receipt_${selectedReceipt?.receiptNo || 'HCRS'}.png`)) {
        throw new Error('Browser blocked the image download');
      }
      
      toast.success('Receipt image downloaded successfully!', { id: loadingToast });
    } catch (error) {
      console.error('Error generating receipt image:', error);
      toast.error('Could not generate image. Please try Print/Save as PDF.', { id: loadingToast });
    }
  };

  const downloadReceiptPDF = async () => {
    const loadingToast = toast.loading('Generating PDF document...');
    try {
      if (!selectedReceipt) throw new Error('Receipt not selected');

      // Generate a real half-A4 (A5) receipt instead of taking a large mobile
      // screenshot. This avoids the canvas-memory failures seen on Android while
      // keeping text and transaction references sharp and selectable.
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5', compress: true });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const margin = 10;
      const contentWidth = pageWidth - (margin * 2);
      const rightColumn = pageWidth / 2 + 4;
      const valueWidth = contentWidth / 2 - 7;

      const drawField = (label: string, value: unknown, x: number, y: number, width = valueWidth) => {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(6.5);
        pdf.setTextColor(100, 116, 139);
        pdf.text(label.toUpperCase(), x, y);
        pdf.setFontSize(8.5);
        pdf.setTextColor(15, 23, 42);
        const lines = pdf.splitTextToSize(String(value || '-'), width);
        pdf.text(lines.slice(0, 2), x, y + 4);
      };

      pdf.setFillColor(248, 250, 252);
      pdf.roundedRect(5, 5, pageWidth - 10, 200, 5, 5, 'F');
      pdf.setDrawColor(203, 213, 225);
      pdf.setLineDashPattern([1.5, 1.5], 0);
      pdf.roundedRect(7, 7, pageWidth - 14, 196, 5, 5, 'S');
      pdf.setLineDashPattern([], 0);

      // HCRS blue/gold identity lines keep the compact receipt visually official.
      pdf.setFillColor(30, 102, 220);
      pdf.rect(9, 8, contentWidth * 0.72, 1.6, 'F');
      pdf.setFillColor(201, 162, 39);
      pdf.rect(9 + (contentWidth * 0.72), 8, contentWidth * 0.28, 1.6, 'F');

      // The organisation logo belongs in the header; the official seal is only
      // used beside the authorised-signatory block in the footer.
      const [logoData, sealData] = await Promise.all([
        imageUrlToDataUrl(FALLBACK_LOGO_URL),
        imageUrlToDataUrl(new URL('/hcrs-official-seal.png', window.location.origin).href)
      ]);
      if (logoData.startsWith('data:')) {
        const logoSize = 19;
        pdf.addImage(logoData, 'PNG', (pageWidth - logoSize) / 2, 9, logoSize, logoSize, undefined, 'FAST');
      }

      pdf.setFont('helvetica', 'bold');
      pdf.setTextColor(15, 23, 42);
      pdf.setFontSize(13);
      pdf.text('HIGHRICH COMMUNITY REVIVAL SOCIETY', pageWidth / 2, 31, { align: 'center' });
      pdf.setFontSize(6.5);
      pdf.setTextColor(100, 116, 139);
      pdf.text(`REG. NO: ${HCRS_OFFICIAL_DETAILS.registrationNumber}  |  ${HCRS_OFFICIAL_DETAILS.website.toUpperCase()}`, pageWidth / 2, 35, { align: 'center' });
      pdf.text(HCRS_OFFICIAL_DETAILS.addressLine1, pageWidth / 2, 39, { align: 'center' });
      pdf.text(HCRS_OFFICIAL_DETAILS.addressLine2, pageWidth / 2, 42, { align: 'center' });

      pdf.setFillColor(30, 102, 220);
      pdf.roundedRect(margin, 46, contentWidth, 13, 4, 4, 'F');
      pdf.setTextColor(255, 255, 255);
      pdf.setFontSize(11);
      pdf.text(receiptTitleFor(user, selectedReceipt), pageWidth / 2, 54, { align: 'center' });

      drawField('Receipt Number', selectedReceipt.receiptNo, margin + 3, 65);
      drawField('Date of Payment', selectedReceipt.paymentDate, rightColumn, 65);
      drawField('Received From', user.name, margin + 3, 80);
      drawField('Membership ID', user.membershipId, rightColumn, 80);
      drawField('Mobile Number', user.mobile, margin + 3, 95);
      drawField('District / Assembly', `${user.district || '-'} / ${user.assemblyConstituency || '-'}`, rightColumn, 95);
      drawField('Membership Category', getReceiptMembershipCategory(user), margin + 3, 110);
      drawField('Payment Status', selectedReceipt.status, rightColumn, 110);

      pdf.setDrawColor(226, 232, 240);
      pdf.setFillColor(255, 255, 255);
      pdf.roundedRect(margin, 120, contentWidth, 25, 3, 3, 'FD');
      drawField('Purpose of Payment', `${displayReceiptLabel(selectedReceipt)} - ${receiptPurposeDetailEn(selectedReceipt)}`, margin + 3, 127, contentWidth - 43);
      drawField('Amount', `Rs. ${Number(selectedReceipt.amount || 0).toLocaleString('en-IN')}.00`, pageWidth - 42, 127, 29);
      pdf.setDrawColor(226, 232, 240);
      pdf.line(margin, 136, pageWidth - margin, 136);
      pdf.setFontSize(8);
      pdf.setTextColor(51, 65, 85);
      pdf.text('AMOUNT IN WORDS', margin + 3, 141);
      pdf.setFont('helvetica', 'bold');
      pdf.setTextColor(15, 23, 42);
      pdf.text(`Rupees ${convertNumberToWords(Number(selectedReceipt.amount || 0)).trim()} Only`, margin + 33, 141);

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.setTextColor(51, 65, 85);
      pdf.text('TRANSACTION DETAILS', margin, 153);
      pdf.setFillColor(255, 255, 255);
      pdf.roundedRect(margin, 156, contentWidth, 28, 3, 3, 'FD');
      drawField('Razorpay Order ID', selectedReceipt.orderId || '-', margin + 3, 163);
      drawField('Razorpay Payment ID', selectedReceipt.paymentId || '-', rightColumn, 163);
      drawField('Transaction ID', selectedReceipt.transactionId || '-', margin + 3, 175);
      drawField('Payment Time', selectedReceipt.paymentTime || '-', rightColumn, 175);

      pdf.setDrawColor(5, 150, 105);
      pdf.setFillColor(236, 253, 245);
      pdf.roundedRect(margin + 2, 187, 48, 10, 5, 5, 'FD');
      pdf.circle(margin + 8, 192, 3, 'S');
      pdf.setLineWidth(0.7);
      pdf.line(margin + 6.7, 192, margin + 7.7, 193);
      pdf.line(margin + 7.7, 193, margin + 9.6, 190.7);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.5);
      pdf.setTextColor(5, 150, 105);
      pdf.text('APPROVED & VERIFIED', margin + 13, 193.4);
      if (sealData.startsWith('data:')) {
        pdf.addImage(sealData, 'PNG', pageWidth - 36, 178, 18, 18, undefined, 'FAST');
      }
      pdf.setFontSize(6.5);
      pdf.setTextColor(71, 85, 105);
      pdf.text('Authorized Signatory', pageWidth - 27, 198, { align: 'center' });

      const pdfBlob = pdf.output('blob');
      if (!triggerFileDownload(pdfBlob, `Receipt_${selectedReceipt?.receiptNo || 'HCRS'}.pdf`)) {
        throw new Error('Browser blocked the PDF download');
      }
      
      toast.success('Receipt PDF downloaded successfully!', { id: loadingToast });
    } catch (error) {
      console.error('Error generating PDF:', error);
      toast.error('Could not generate PDF. Please try Print/Save as PDF instead.', { id: loadingToast });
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
          <div className="bg-white rounded-[32px] w-full max-w-lg shadow-2xl border border-slate-100 overflow-hidden flex flex-col max-h-[90vh]">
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

            {/* Modal Scrollable Container */}
            <div className="overflow-y-auto p-6 flex-1">
              <div
                id="printable-receipt-card"
                className="bg-white border-2 border-dashed border-slate-300 rounded-3xl p-6 font-sans relative overflow-hidden"
                style={{ contentVisibility: 'visible' }}
              >
                {/* Official Stamp Watermark background */}
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 opacity-[0.03] select-none pointer-events-none">
                  <img src={FALLBACK_LOGO_URL} alt="HCRS Logo Watermark" className="w-72 h-72 object-contain" crossOrigin="anonymous" referrerPolicy="no-referrer" />
                </div>

                {/* Receipt Header */}
                <div className="flex flex-col items-center text-center border-b border-slate-200 pb-4 mb-5">
                  <div className="w-16 h-16 rounded-full p-1 border border-slate-200 shadow-sm bg-gradient-to-b from-white via-slate-50 to-slate-100 flex items-center justify-center mb-2 overflow-hidden">
                    <div className="bg-white rounded-full p-0.5 w-full h-full flex items-center justify-center overflow-hidden">
                      <img 
                        src={FALLBACK_LOGO_URL} 
                        alt="HCRS Logo" 
                        className="w-12 h-12 object-contain" 
                        crossOrigin="anonymous" 
                        referrerPolicy="no-referrer"
                      />
                    </div>
                  </div>
                  <h2 className="text-md font-black text-slate-900 tracking-tight leading-none uppercase">
                    Highrich Community Revival Society
                  </h2>
                  <p className="text-[7px] text-slate-400 font-extrabold uppercase tracking-widest mt-1">
                    Reg. No: {HCRS_OFFICIAL_DETAILS.registrationNumber} | {HCRS_OFFICIAL_DETAILS.website}
                  </p>
                  <p className="text-[8px] text-slate-500 font-bold mt-1.5 max-w-xs leading-normal">
                    {HCRS_OFFICIAL_DETAILS.addressLine1}<br />
                    {HCRS_OFFICIAL_DETAILS.addressLine2}
                  </p>
                </div>

                {/* Receipt Sub-header */}
                <div className="bg-slate-950 text-white text-center rounded-xl py-1.5 mb-5 font-black text-[10px] tracking-widest uppercase shadow-sm">
                  {receiptTitleFor(user, selectedReceipt)} (അംഗത്വ രസീത്)
                </div>

                {/* Grid Details */}
                <div className="grid grid-cols-2 gap-y-3.5 gap-x-6 text-[11px] mb-5 border-b border-slate-100 pb-5">
                  <div>
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">Receipt Number</span>
                    <span className="font-extrabold text-slate-900 font-mono text-xs">{selectedReceipt.receiptNo}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">Date of Payment</span>
                    <span className="font-extrabold text-slate-900 font-mono">{selectedReceipt.paymentDate}</span>
                  </div>
                  <div>
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">Received From (അംഗത്തിന്റെ പേര്)</span>
                    <span className="font-black text-slate-900 uppercase text-xs">{user.name}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">Membership ID</span>
                    <span className="font-extrabold text-brand-blue font-mono text-xs">{user.membershipId}</span>
                  </div>
                  <div>
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">Mobile Number</span>
                    <span className="font-extrabold text-slate-900 font-mono">{user.mobile}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">District / Assembly</span>
                    <span className="font-extrabold text-slate-900 truncate">
                      {user.district} / {user.assemblyConstituency}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-700 font-extrabold uppercase text-[9px] block">Membership Category</span>
                    <span className="font-black text-brand-blue text-xs">{getReceiptMembershipCategory(user)}</span>
                  </div>
                </div>

                {/* Payment Breakdown / Items Table */}
                <div className="border border-slate-200 rounded-2xl overflow-hidden mb-5">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[9px] font-black uppercase text-slate-500">
                        <th className="py-2 px-3">Purpose of Payment</th>
                        <th className="py-2 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="text-[11px] font-bold text-slate-700">
                      <tr>
                        <td className="py-3 px-3">
                          <p className="font-black text-slate-900">{displayReceiptLabel(selectedReceipt)}</p>
                          <p className="text-[9.5px] text-slate-600 font-bold mt-0.5">
                            {receiptPurposeDetailMl(selectedReceipt)} ({receiptPurposeDetailEn(selectedReceipt)})
                          </p>
                        </td>
                        <td className="py-3 px-3 text-right text-slate-950 font-black">₹{selectedReceipt.amount}.00</td>
                      </tr>
                      <tr className="border-t border-slate-100 bg-slate-50/40 text-slate-900 text-[11px]">
                        <td className="py-2.5 px-3 font-extrabold text-slate-700 uppercase text-[9px] text-right">Total Paid:</td>
                        <td className="py-2.5 px-3 text-right font-black text-brand-magenta text-xs">₹{selectedReceipt.amount}.00</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* Amount in words */}
                <div className="mb-6 bg-slate-50 border border-slate-100 rounded-xl p-3 text-[10px] text-slate-700 font-bold leading-relaxed">
                  <span className="font-black text-slate-600 uppercase text-[8px] block mb-0.5">Amount in Words</span>
                  Rupees <span className="font-extrabold text-slate-900">{convertNumberToWords(selectedReceipt.amount)}Only</span>
                </div>

                {/* Genuine transaction references are shown when the payment source supplied them. */}
                <div className="mb-6 border border-slate-200 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-[9px]">
                  <div>
                    <span className="block uppercase font-black text-slate-500">Razorpay Order ID</span>
                    <b className="block text-slate-900 font-mono break-all mt-0.5">{selectedReceipt.orderId || '-'}</b>
                  </div>
                  <div>
                    <span className="block uppercase font-black text-slate-500">Razorpay Payment ID</span>
                    <b className="block text-slate-900 font-mono break-all mt-0.5">{selectedReceipt.paymentId || '-'}</b>
                  </div>
                  <div>
                    <span className="block uppercase font-black text-slate-500">Transaction ID</span>
                    <b className="block text-slate-900 font-mono break-all mt-0.5">{selectedReceipt.transactionId || '-'}</b>
                  </div>
                  <div>
                    <span className="block uppercase font-black text-slate-500">Payment Time</span>
                    <b className="block text-slate-900 font-mono break-all mt-0.5">{selectedReceipt.paymentTime || '-'}</b>
                  </div>
                </div>

                {/* Footer seal and verify signature block */}
                <div className="flex justify-between items-end pt-4 border-t border-slate-200/60">
                  <div className="flex items-center gap-1.5 text-green-600">
                    <ShieldCheck className="w-4 h-4" />
                    <span className="text-[9px] font-black uppercase tracking-wider">Secured & Verified</span>
                  </div>
                  <div className="text-right flex flex-col items-center">
                    <img
                      src="/hcrs-official-seal.png"
                      alt="Official HCRS Seal"
                      className="w-16 h-16 object-contain mix-blend-multiply mb-1"
                    />
                    <p className="text-[8px] font-extrabold text-slate-600">Authorized Signatory</p>
                  </div>
                </div>
              </div>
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
