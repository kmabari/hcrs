import { PaymentReceipt, UserProfile } from '../types';
import { FALLBACK_LOGO_URL, HCRS_OFFICIAL_DETAILS } from '../constants';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { html2canvasOklchOnClone, imageUrlToDataUrl, triggerFileDownload } from './imageUtils';

export const formatReceiptDate = (value: any): string => {
  if (!value) return '-';
  try {
    const date = value?.toDate ? value.toDate() : value?.seconds ? new Date(value.seconds * 1000) : new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toISOString().split('T')[0];
  } catch {
    return '-';
  }
};

export const buildRegistrationReceipt = (member: UserProfile): PaymentReceipt => {
  const isLifeMember = member.membership_type === 'LIFE_MEMBER' || member.membershipType === 'Life';
  const legacyMember = member as any;
  const currentPaymentIsRenewal = Boolean(
    String(member.paymentStatus || '').toUpperCase().includes('RENEWAL') ||
    (member.renewalTransactionId && [member.paymentId, member.transactionId]
      .some(value => String(value || '') === String(member.renewalTransactionId)))
  );
  const registrationPaymentId = legacyMember.registrationPaymentId || legacyMember.initialPaymentId || '';
  const registrationTransactionId = legacyMember.registrationTransactionId || legacyMember.initialTransactionId || '';
  const registrationOrderId = legacyMember.registrationOrderId || legacyMember.initialOrderId || '';
  const receiptNo = legacyMember.registrationReceiptNumber || legacyMember.initialReceiptNumber ||
    (!currentPaymentIsRenewal ? (legacyMember.receiptNumber || member.paymentId || member.transactionId) : '') ||
    `HCRS-REG-${String(member.serialNo || 1000).padStart(4, '0')}`;
  // `paymentAmount` is the latest payment and becomes ₹100 after renewal. The
  // joining receipt must retain the approved membership tariff independently.
  const amount = isLifeMember ? 300 : 200;
  const paid = Boolean(
    member.isPaid ||
    member.isApproved ||
    member.status === 'active' ||
    String(member.paymentStatus || '').toLowerCase().includes('verified')
  );

  return {
    id: `reg-${member.uid}`,
    receiptNo,
    receiptType: isLifeMember ? 'Life Membership' : 'Membership Fee',
    receiptLabel: isLifeMember ? 'Life Membership Receipt' : 'Membership Registration Receipt',
    amount,
    status: paid ? 'Paid' : 'Pending Verification',
    paymentDate: formatReceiptDate(member.paymentDate || member.registrationDate),
    createdAt: member.registrationDate,
    transactionId: registrationTransactionId || (!currentPaymentIsRenewal ? (member.transactionId || member.paymentId || '') : ''),
    paymentId: registrationPaymentId || (!currentPaymentIsRenewal ? (member.paymentId || '') : ''),
    orderId: registrationOrderId || (!currentPaymentIsRenewal ? (member.orderId || '') : ''),
    paymentTime: legacyMember.registrationPaymentTime || (!currentPaymentIsRenewal ? (member.paymentTime || '') : ''),
    paymentStatus: legacyMember.registrationPaymentStatus || (paid ? 'Paid' : 'Pending Verification')
  };
};

export const buildProfileRenewalReceipt = (member: UserProfile): PaymentReceipt | null => {
  const legacyMember = member as any;
  const transactionId = String(member.renewalTransactionId || '').trim();

  // A date/expiry change is not payment evidence. Only recover a receipt when the
  // member record carries the transaction marker written by an approved renewal.
  if (!transactionId) return null;

  const paymentDate = formatReceiptDate(
    legacyMember.renewalPaymentDate || legacyMember.renewalDate || legacyMember.renewalApprovedAt
  );
  const year = paymentDate !== '-' ? new Date(paymentDate).getFullYear() : new Date().getFullYear();
  const serial = String(member.serialNo || '').trim();
  const storedReceiptNo = String(legacyMember.renewalReceiptNumber || legacyMember.receiptNumber || '').trim();

  return {
    id: `profile-renewal-${transactionId}`,
    receiptNo: storedReceiptNo || `HCRS-REN-${serial || 'MEMBER'}-${year}`,
    receiptType: 'Annual Renewal',
    receiptLabel: 'Annual Renewal Receipt',
    amount: Number(legacyMember.renewalAmount || legacyMember.paymentAmount || 100) === 100 ? 100 : 100,
    status: member.isApproved && !member.renewalPending ? 'Paid' : 'Pending Verification',
    paymentDate,
    createdAt: legacyMember.renewalApprovedAt || legacyMember.renewalDate,
    transactionId,
    paymentId: String(member.paymentId || '') === transactionId ? String(member.paymentId) : transactionId,
    orderId: String(member.paymentId || '') === transactionId ? String(member.orderId || '') : '',
    paymentTime: String(legacyMember.renewalPaymentTime || member.paymentTime || ''),
    paymentStatus: String(member.paymentStatus || (member.isApproved && !member.renewalPending ? 'Paid' : 'Pending Verification'))
  };
};

export const getReceiptMembershipCategory = (member: UserProfile): 'LIFE MEMBER' | 'DISTRICT AD HOC MEMBER' =>
  member.membership_type === 'LIFE_MEMBER' || member.membershipType === 'Life'
    ? 'LIFE MEMBER'
    : 'DISTRICT AD HOC MEMBER';

// Display-only wording, matching the printed manual receipt book
// ("DISTRICT AD HOC MEMBERSHIP RECEIPT", "മെമ്പർഷിപ്പ് & വാർഷിക വരിസംഖ്യ").
// Stored receiptType / receiptLabel values in Firestore are NOT changed.
const isLifeReceipt = (r: Partial<PaymentReceipt>) =>
  r?.receiptType === 'Life Membership' || /life/i.test(String(r?.receiptLabel || ''));
export const isRenewalReceipt = (r: Partial<PaymentReceipt>) =>
  String(r?.receiptType || '') === 'Annual Renewal' || String(r?.receiptType || '') === 'Membership Renewal' ||
  /renewal/i.test(String(r?.receiptLabel || ''));

export const displayReceiptLabel = (r: Partial<PaymentReceipt>): string => {
  if (isLifeReceipt(r)) return String(r?.receiptLabel || 'Life Membership Receipt');
  return isRenewalReceipt(r) ? 'District Ad Hoc Membership Renewal' : 'District Ad Hoc Membership';
};

/** English-only detail line (safe for jsPDF, which cannot draw Malayalam). */
export const receiptPurposeDetailEn = (r: Partial<PaymentReceipt>): string => {
  if (isLifeReceipt(r)) return 'Life Membership';
  return isRenewalReceipt(r) ? 'Annual Subscription (Renewal)' : 'Membership & Annual Subscription';
};

export const receiptPurposeDetailMl = (r: Partial<PaymentReceipt>): string => {
  if (isLifeReceipt(r)) return 'ആജീവനാന്ത അംഗത്വം';
  return isRenewalReceipt(r) ? 'വാർഷിക വരിസംഖ്യ (പുതുക്കൽ)' : 'മെമ്പർഷിപ്പ് & വാർഷിക വരിസംഖ്യ';
};

export const receiptTitleFor = (member: UserProfile, r?: Partial<PaymentReceipt>): string =>
  (member.membership_type === 'LIFE_MEMBER' || member.membershipType === 'Life' || (r && isLifeReceipt(r)))
    ? 'OFFICIAL PAYMENT RECEIPT'
    : 'DISTRICT AD HOC MEMBERSHIP RECEIPT';

const escapeHtml = (value: unknown): string => String(value ?? '-')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');

// ---------------------------------------------------------------------------
// ONE receipt design, used everywhere: member modal, member download (image /
// PDF), single print, admin print, district print and bulk PDF. A4 portrait
// holds 3 receipts (198 x ~94 mm each) with a dashed cut line between them.
// ---------------------------------------------------------------------------
const AMOUNT_WORDS: Record<number, string> = { 100: 'One Hundred', 200: 'Two Hundred', 300: 'Three Hundred', 500: 'Five Hundred' };
const amountInWords = (amount: number) => `Rupees ${AMOUNT_WORDS[amount] || String(amount)} Only`;

const paymentModeOf = (member: UserProfile, receipt: PaymentReceipt) => {
  const pid = String(receipt.paymentId || receipt.orderId || '');
  if (/^(pay|order)_/.test(pid)) return 'Online (Razorpay / UPI)';
  const method = String((member as any).paymentMethod || '').trim();
  return method || 'Office / Manual';
};

export const receiptVerifyUrl = (member: UserProfile) =>
  `${(typeof window !== 'undefined' ? window.location.origin : 'https://www.hcrs.in')}/verify/${encodeURIComponent(member.uid || member.membershipId || 'guest')}`;

export const makeReceiptQr = async (member: UserProfile): Promise<string> => {
  try {
    const QRCode: any = await import('qrcode');
    const lib = QRCode.default || QRCode;
    return await lib.toDataURL(receiptVerifyUrl(member), { margin: 0, width: 180, errorCorrectionLevel: 'M' });
  } catch {
    return '';
  }
};

export const buildReceiptCardHtml = (member: UserProfile, receipt: PaymentReceipt, qrDataUrl = ''): string => {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const sealUrl = `${origin}/hcrs-official-seal.png`;
  const renewal = isRenewalReceipt(receipt);
  const life = isLifeReceipt(receipt);
  const amount = Number(receipt.amount || 0);
  const purposeMl = life ? 'ആജീവനാന്ത അംഗത്വം' : renewal ? 'വാർഷിക വരിസംഖ്യ (പുതുക്കൽ) ഇനത്തിൽ' : 'മെമ്പർഷിപ്പ് &amp; വാർഷിക വരിസംഖ്യ ഇനത്തിൽ';
  const purposeEn = life ? 'Life Membership' : renewal ? 'Annual Subscription – Renewal • 1 Year' : 'Membership &amp; Annual Subscription • 1 Year';
  const title = receiptTitleFor(member, receipt);
  const titleMl = title.startsWith('DISTRICT') ? 'ജില്ലാ അഡ്ഹോക്ക് അംഗത്വ രസീത്' : 'അംഗത്വ രസീത്';
  const category = getReceiptMembershipCategory(member) === 'LIFE MEMBER' ? 'Life Member' : 'District Ad Hoc Member';
  const txn = receipt.transactionId && receipt.transactionId !== receipt.paymentId ? receipt.transactionId : '-';
  const e = escapeHtml;
  return `<div class="hr-r">
 <div class="hr-hd"><img class="hr-logo" src="${e(FALLBACK_LOGO_URL)}" alt="HCRS" crossorigin="anonymous" referrerpolicy="no-referrer"/><div class="hr-t">
  <h1>HIGHRICH COMMUNITY REVIVAL SOCIETY</h1>
  <p>${e(HCRS_OFFICIAL_DETAILS.addressLine1)} &nbsp;|&nbsp; ${e(HCRS_OFFICIAL_DETAILS.addressLine2)}</p>
  <p><b>Reg. No: ${e(HCRS_OFFICIAL_DETAILS.registrationNumber)}</b> &nbsp;|&nbsp; ${e(HCRS_OFFICIAL_DETAILS.website)}</p></div><span class="hr-sp"></span></div>
 <div class="hr-band"><b>${e(title)}</b><span>${titleMl}</span></div>
 <div class="hr-bd"><div class="hr-lf">
  <div class="hr-f"><label>Receipt No <i>/ നമ്പർ</i></label><div>${e(receipt.receiptNo)}</div></div>
  <div class="hr-f"><label>Date <i>/ തീയതി</i></label><div>${e(receipt.paymentDate)}</div></div>
  <div class="hr-f hr-full hr-name"><label>Received from <i>/ ശ്രീ/ശ്രീമതി</i></label><div>${e(member.name || '-')}</div></div>
  <div class="hr-f"><label>Membership ID</label><div>${e(member.membershipId || '-')}</div></div>
  <div class="hr-f"><label>Mobile</label><div>${e(member.mobile || '-')}</div></div>
  <div class="hr-f"><label>District / Assembly</label><div>${e(member.district || '-')} / ${e(member.assemblyConstituency || '-')}</div></div>
  <div class="hr-f"><label>Category</label><div>${category}</div></div>
  <div class="hr-f hr-purpose"><label>Purpose of Payment <i>/ ഇനം</i></label><div class="hr-ml">${purposeMl}</div><div class="hr-en">${purposeEn}</div></div>
  <div class="hr-f"><label>Payment Mode</label><div>${e(paymentModeOf(member, receipt))}</div></div>
  <div class="hr-f"><label>Transaction ID / UTR</label><div>${e(txn)}</div></div>
  <div class="hr-f"><label>Razorpay Payment ID</label><div>${e(receipt.paymentId || '-')}</div></div>
  <div class="hr-f"><label>Payment Time</label><div>${e(receipt.paymentTime || '-')}</div></div>
 </div>
 <div class="hr-rt">
  <div class="hr-amt"><label>AMOUNT RECEIVED</label><div>₹ ${e(amount)}/-</div><small>${amountInWords(amount)}</small></div>
  <div class="hr-thanks">നന്ദിപൂർവ്വം കൈപ്പറ്റിയിരിക്കുന്നു</div>
  <div class="hr-vs"><div class="hr-qr">${qrDataUrl ? `<img src="${qrDataUrl}" alt="QR"/>` : '<span class="hr-qrph"></span>'}SCAN TO VERIFY</div>
   <div class="hr-seal"><img src="${e(sealUrl)}" alt="Seal"/>Authorised Signatory<br/>(Secretary)</div></div>
 </div></div>
 <div class="hr-ft"><span><b>${String(receipt.status || 'Paid').toUpperCase() === 'PAID' ? '✓ PAID &amp; VERIFIED' : e(String(receipt.status || '').toUpperCase())}</b> &nbsp;•&nbsp; Computer generated receipt</span><span>ഈ തുക അംഗത്വ ഫീസ് മാത്രമാണ്; നിക്ഷേപമോ വാഗ്ദാനമോ അല്ല.</span></div>
</div>`;
};

export const RECEIPT_CARD_CSS = `
.hr-r { width: 198mm; height: 93mm; border: 1.6px solid #1a2b5c; border-radius: 3mm; overflow: hidden; display: flex; flex-direction: column; background: #fff; color: #0f172a; font-family: Arial, "Noto Sans Malayalam", sans-serif; box-sizing: border-box; }
.hr-r * { box-sizing: border-box; margin: 0; padding: 0; }
.hr-r, .hr-r * { font-family: Arial, Helvetica, "Noto Sans Malayalam", "Manjari", sans-serif !important; line-height: 1.32 !important; letter-spacing: normal; }
.hr-hd { display: flex; align-items: center; gap: 3mm; padding: 1.4mm 4mm 1.2mm; }
.hr-logo, .hr-sp { width: 13mm; height: 14mm; object-fit: contain; flex: none; }
.hr-t { flex: 1; text-align: center; }
.hr-t h1 { font-family: Arial, Helvetica, sans-serif !important; font-size: 13.5pt; color: #1a2b5c; letter-spacing: .3px; font-weight: 800; }
.hr-t p { font-size: 7.4pt; color: #334155; line-height: 1.35; }
.hr-t b { color: #1a2b5c; }
.hr-band { background: #1a2b5c; color: #fff; display: flex; justify-content: space-between; align-items: center; padding: 1mm 4mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.hr-band b { font-size: 10.5pt; letter-spacing: .6px; }
.hr-band span { font-size: 8.5pt; }
.hr-bd { flex: 1; display: flex; gap: 3mm; padding: 1.4mm 4mm .8mm; min-height: 0; overflow: hidden; }
.hr-lf { flex: 1; min-width: 0; display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: .9mm 4mm; align-content: start; }
.hr-f label { display: block; font-size: 6.2pt; color: #64748b; font-weight: 700; text-transform: uppercase; letter-spacing: .3px; }
.hr-f label i { font-style: normal; text-transform: none; font-weight: 400; }
.hr-f div { font-size: 8.2pt; font-weight: 700; white-space: nowrap; overflow: visible; padding-bottom: .25mm; }
.hr-full { grid-column: 1 / 3; }
.hr-name div { font-size: 10.2pt; }
.hr-purpose { grid-column: 1 / 3; background: #f1f5f9; border-radius: 1.5mm; padding: .9mm 2.2mm; margin: .4mm 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.hr-purpose .hr-ml { font-size: 9pt; white-space: normal; }
.hr-purpose .hr-en { font-size: 7.6pt; color: #334155; white-space: normal; }
.hr-rt { width: 47mm; flex: none; display: flex; flex-direction: column; gap: 1.6mm; }
.hr-amt { border: 1.6px solid #C2410C; background: #FFF7ED; border-radius: 2mm; text-align: center; padding: 1.4mm 1mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.hr-amt label { font-size: 6.6pt; color: #9a3412; font-weight: 800; letter-spacing: .5px; }
.hr-amt div { font-size: 19pt; font-weight: 900; color: #9a3412; line-height: 1.15 !important; margin: .4mm 0 .6mm; }
.hr-amt small { display: block; font-size: 6.5pt; color: #9a3412; font-weight: 700; }
.hr-thanks { font-size: 7.4pt; color: #1a2b5c; font-weight: 700; text-align: center; }
.hr-vs { display: flex; justify-content: space-between; align-items: flex-end; }
.hr-qr { width: 18mm; text-align: center; font-size: 5.6pt; color: #475569; font-weight: 700; }
.hr-qr img, .hr-qrph { display: block; width: 16mm; height: 16mm; margin: 0 auto .6mm; }
.hr-qrph { border: 1px dashed #94a3b8; }
.hr-seal { width: 25mm; text-align: center; font-size: 6pt; color: #334155; font-weight: 700; }
.hr-seal img { width: 17mm; height: 17mm; object-fit: contain; mix-blend-mode: multiply; display: block; margin: 0 auto -1mm; }
.hr-ft { display: flex; justify-content: space-between; align-items: center; gap: 2mm; padding: 1.1mm 4mm; background: #ecfdf5; border-top: 1px solid #a7f3d0; font-size: 6.3pt; color: #065f46; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.hr-ft b { color: #047857; }
`;

const RECEIPT_PRINT_CSS = `
@page { size: A4 portrait; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.receipt-page { width: 210mm; height: 297mm; padding: 4mm 6mm; box-sizing: border-box; display: flex; flex-direction: column; justify-content: flex-start; page-break-after: always; break-after: page; overflow: hidden; background: #fff; }
.receipt-page:last-child { page-break-after: auto; break-after: auto; }
.receipt-slot { height: 96mm; padding: 1.5mm 0; box-sizing: border-box; }
.receipt-cut { border-top: 1px dashed #94a3b8; position: relative; height: 0; }
.receipt-cut span { position: absolute; left: 50%; top: -2.2mm; transform: translateX(-50%); background: #fff; padding: 0 2mm; font: 6.5pt Arial, sans-serif; color: #94a3b8; }
@media screen { body { background: #e2e8f0; } .receipt-page { margin: 10px auto; box-shadow: 0 1px 4px rgba(0,0,0,.2); } }
${RECEIPT_CARD_CSS}
`;

const CUT_LINE = '<div class="receipt-cut"><span>✂ cut here</span></div>';
const buildPageHtml = (cards: string[]) =>
  `<section class="receipt-page">${cards.map((c, i) => (i ? CUT_LINE : '') + `<div class="receipt-slot">${c}</div>`).join('')}</section>`;

const buildCardsWithQr = async (entries: Array<{ member: UserProfile; receipt: PaymentReceipt }>) => {
  const qrCache = new Map<string, string>();
  const out: string[] = [];
  for (const { member, receipt } of entries) {
    const key = member.uid || member.membershipId || '';
    if (!qrCache.has(key)) qrCache.set(key, await makeReceiptQr(member));
    out.push(buildReceiptCardHtml(member, receipt, qrCache.get(key) || ''));
  }
  return out;
};

/**
 * Opens a print window: 3 receipts per A4 with cut lines. From the print dialog the
 * admin can print on paper or choose "Save as PDF" (fast, exact, selectable text).
 * The window is opened synchronously (so pop-up blockers allow it) and filled after
 * the QR codes are ready.
 */
export const printA4Receipts = (
  entries: Array<{ member: UserProfile; receipt: PaymentReceipt }>,
  title = 'HCRS Membership Receipts'
): boolean => {
  const printWindow = window.open('', '_blank');
  if (!printWindow) return false;
  printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:Arial,sans-serif;padding:24px">രസീതുകൾ തയ്യാറാക്കുന്നു... (${entries.length})</body></html>`);
  (async () => {
    const cards = await buildCardsWithQr(entries);
    const pages: string[] = [];
    for (let i = 0; i < cards.length; i += 3) pages.push(buildPageHtml(cards.slice(i, i + 3)));
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
      <style>${RECEIPT_PRINT_CSS}</style></head><body>${pages.join('')}<script>
        window.onload = function () {
          var imgs = Array.prototype.slice.call(document.images);
          Promise.all(imgs.map(function (im) { return im.complete ? 0 : new Promise(function (r) { im.onload = im.onerror = r; }); }))
            .then(function () { setTimeout(function () { window.print(); }, 300); });
        };
      <\/script></body></html>`);
    printWindow.document.close();
  })();
  return true;
};

const renderCardsToCanvasPages = async (
  cardsPerPage: string[][],
  onPage: (canvas: HTMLCanvasElement, index: number) => Promise<void> | void
) => {
  if (document.fonts) { try { await document.fonts.ready; } catch { /* ignore */ } }
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;top:0;left:0;width:210mm;background:#fff;z-index:-999999;opacity:0.01;pointer-events:none;';
  const styleEl = document.createElement('style');
  styleEl.innerHTML = RECEIPT_PRINT_CSS.replace(/@page[^}]*}/, '').replace(/@media screen[^\n]*\n/, '');
  container.appendChild(styleEl);
  const slot = document.createElement('div');
  container.appendChild(slot);
  document.body.appendChild(container);
  try {
    for (let i = 0; i < cardsPerPage.length; i++) {
      slot.innerHTML = buildPageHtml(cardsPerPage[i]);
      const imgs = Array.from(slot.querySelectorAll('img')) as HTMLImageElement[];
      for (const img of imgs) {
        if (img.src.startsWith('data:')) continue;
        try {
          const data = await imageUrlToDataUrl(img.src);
          if (data.startsWith('data:')) img.src = data;
        } catch { /* keep */ }
      }
      await Promise.all(imgs.map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = () => r(0); })));
      const pageEl = slot.querySelector('.receipt-page') as HTMLElement;
      const canvas = await html2canvas(pageEl, { scale: 1.8, useCORS: true, allowTaint: false, backgroundColor: '#FFFFFF', logging: false, onclone: html2canvasOklchOnClone });
      await onPage(canvas, i);
      canvas.width = 0; canvas.height = 0;
    }
  } finally {
    if (document.body.contains(container)) document.body.removeChild(container);
  }
};

/** One receipt as a PDF (top slot of an A4 page, with a cut line) or as a PNG image. */
export const downloadSingleReceipt = async (member: UserProfile, receipt: PaymentReceipt, kind: 'pdf' | 'png') => {
  const cards = await buildCardsWithQr([{ member, receipt }]);
  let blob: Blob | null = null;
  await renderCardsToCanvasPages([cards], async (canvas) => {
    if (kind === 'pdf') {
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
      blob = pdf.output('blob');
    } else {
      const crop = document.createElement('canvas');
      const h = Math.round(canvas.height * (101 / 297));
      crop.width = canvas.width; crop.height = h;
      crop.getContext('2d')!.drawImage(canvas, 0, 0, canvas.width, h, 0, 0, canvas.width, h);
      blob = await new Promise<Blob | null>(res => crop.toBlob(res, 'image/png'));
    }
  });
  if (!blob) throw new Error('Could not generate receipt');
  const name = `Receipt_${String(receipt.receiptNo || 'HCRS').replace(/[^A-Za-z0-9_-]/g, '_')}.${kind}`;
  if (!triggerFileDownload(blob, name)) throw new Error('Browser blocked the download');
};

/**
 * Receipts as real PDF files (3 receipts per A4 page, same design as print). Split into
 * several files of `pagesPerFile` pages so large lists do not crash the browser.
 */
export const downloadReceiptsPdf = async (
  entries: Array<{ member: UserProfile; receipt: PaymentReceipt }>,
  options: { fileLabel?: string; pagesPerFile?: number; onProgress?: (done: number, total: number) => void } = {}
): Promise<{ files: number; receipts: number; pages: number }> => {
  const pagesPerFile = Math.max(10, options.pagesPerFile || 50);
  const label = (options.fileLabel || 'HCRS_Receipts').replace(/[^A-Za-z0-9_-]/g, '_');
  if (entries.length === 0) throw new Error('No receipts available to generate PDF');
  const cards = await buildCardsWithQr(entries);
  const pagesCards: string[][] = [];
  for (let i = 0; i < cards.length; i += 3) pagesCards.push(cards.slice(i, i + 3));
  const totalPages = pagesCards.length;
  const totalFiles = Math.ceil(totalPages / pagesPerFile);
  const date = new Date().toISOString().slice(0, 10);
  let pdf: jsPDF | null = null;
  let files = 0;
  const save = (partNo: number) => {
    if (!pdf) return;
    const name = totalFiles > 1 ? `${label}_${date}_Part${partNo}of${totalFiles}.pdf` : `${label}_${date}.pdf`;
    triggerFileDownload(pdf.output('blob'), name);
    files++; pdf = null;
  };
  await renderCardsToCanvasPages(pagesCards, async (canvas, pageIdx) => {
    if (!pdf) pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    else pdf.addPage('a4', 'portrait');
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.88), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
    options.onProgress?.(Math.min(entries.length, (pageIdx + 1) * 3), entries.length);
    if ((pageIdx + 1) % pagesPerFile === 0 || pageIdx === totalPages - 1) {
      save(Math.floor(pageIdx / pagesPerFile) + 1);
      await new Promise(r => setTimeout(r, 400));
    }
  });
  return { files, receipts: entries.length, pages: totalPages };
};
