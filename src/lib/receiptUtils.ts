import { PaymentReceipt, UserProfile } from '../types';
import { FALLBACK_LOGO_URL, HCRS_OFFICIAL_DETAILS } from '../constants';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { html2canvasOklchOnClone } from './imageUtils';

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

const buildReceiptCardHtml = (member: UserProfile, receipt: PaymentReceipt): string => {
  const sealUrl = `${window.location.origin}/hcrs-official-seal.png`;
  const transactionId = receipt.transactionId || '-';
  const paymentId = receipt.paymentId || '-';
  const orderId = receipt.orderId || '-';
  const paymentTime = receipt.paymentTime || '-';
  const category = getReceiptMembershipCategory(member);
  return `
    <section class="receipt-half">
      <div class="receipt-shell">
        <header>
          <img class="logo" src="${escapeHtml(FALLBACK_LOGO_URL)}" alt="HCRS Logo" />
          <h1>HIGHRICH COMMUNITY REVIVAL<br/>SOCIETY</h1>
          <p class="reg">REG. NO: ${HCRS_OFFICIAL_DETAILS.registrationNumber} &nbsp;|&nbsp; ${HCRS_OFFICIAL_DETAILS.website.toUpperCase()}</p>
          <p class="address">${HCRS_OFFICIAL_DETAILS.addressLine1}<br/>${HCRS_OFFICIAL_DETAILS.addressLine2}</p>
        </header>
        <div class="receipt-title">${receiptTitleFor(member, receipt)}<br/><small>(അംഗത്വ രസീത്)</small></div>
        <div class="grid member-grid">
          <div><label>Receipt Number</label><strong>${escapeHtml(receipt.receiptNo)}</strong></div>
          <div><label>Date of Payment / Joining</label><strong>${escapeHtml(receipt.paymentDate)}</strong></div>
          <div><label>Received From</label><strong>${escapeHtml(member.name || '-')}</strong></div>
          <div><label>Membership ID</label><strong>${escapeHtml(member.membershipId || '-')}</strong></div>
          <div><label>Mobile Number</label><strong>${escapeHtml(member.mobile || '-')}</strong></div>
          <div><label>District / Assembly</label><strong>${escapeHtml(member.district || '-')} / ${escapeHtml(member.assemblyConstituency || '-')}</strong></div>
          <div><label>Membership Category</label><strong class="category">${category}</strong></div>
          <div><label>Payment Status</label><strong>${escapeHtml(receipt.status)}</strong></div>
        </div>
        <div class="payment-box">
          <div><label>Purpose of Payment</label><strong>${escapeHtml(displayReceiptLabel(receipt))}</strong><small style="display:block;font-weight:700;color:#475569;margin-top:2px">${escapeHtml(receiptPurposeDetailMl(receipt))} (${escapeHtml(receiptPurposeDetailEn(receipt))})</small></div>
          <div class="amount"><label>Amount</label><strong>₹${escapeHtml(receipt.amount)}.00</strong></div>
        </div>
        <div class="total"><span>TOTAL PAID</span><strong>₹${escapeHtml(receipt.amount)}.00</strong></div>
        <h2>Transaction Details</h2>
        <div class="transaction-grid">
          <div><label>Razorpay Order ID</label><span>${escapeHtml(orderId)}</span></div>
          <div><label>Razorpay Payment ID</label><span>${escapeHtml(paymentId)}</span></div>
          <div><label>Transaction ID</label><span>${escapeHtml(transactionId)}</span></div>
          <div><label>Payment Time</label><span>${escapeHtml(paymentTime)}</span></div>
        </div>
        <footer>
          <div class="verified"><span class="tick">✓</span> APPROVED &amp; VERIFIED</div>
          <div class="seal-block"><img src="${escapeHtml(sealUrl)}" alt="Official HCRS Seal"/><b>Authorized Signatory</b></div>
        </footer>
      </div>
    </section>`;
};

const RECEIPT_PRINT_CSS = `
      @page { size: A4 portrait; margin: 7mm; }
      * { box-sizing: border-box; }
      body { margin: 0; font-family: Arial, sans-serif; color: #182238; background: white; }
      .receipt-page { width: 100%; height: 283mm; display: grid; grid-template-rows: 1fr 1fr; gap: 5mm; page-break-after: always; break-after: page; position: relative; }
      .receipt-page:last-child { page-break-after: auto; break-after: auto; }
      .receipt-half { min-height: 0; position: relative; overflow: hidden; }
      .receipt-shell { height: 100%; border: 1.5px dashed #b9c7d8; border-top: 3px solid #1e66dc; border-radius: 12px; padding: 4mm 6mm; position: relative; }
      .receipt-shell:before { content: ''; position: absolute; top: -3px; right: 0; width: 28%; height: 3px; background: #c9a227; border-radius: 0 10px 0 0; }
      header { min-height: 28mm; text-align: center; border-bottom: 1px solid #dbe5f0; padding: 0 0 5px; position: relative; }
      .logo { display: block; width: 16mm; height: 16mm; object-fit: contain; margin: 0 auto 1mm; }
      h1 { margin: 0; color: #111827; font-size: 13px; line-height: 1.05; }
      header p { margin: 2px 0 0; font-weight: 700; }
      .reg { color: #64748b; letter-spacing: .07em; font-size: 7px; }
      .address { color: #64748b; font-size: 8px; }
      .receipt-title { margin: 5px 0; padding: 5px; border-radius: 6px; color: white; background: #1e66dc; text-align: center; font-weight: 900; letter-spacing: .05em; font-size: 10px; }
      .receipt-title small { font-size: 8px; }
      .grid, .transaction-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 16px; }
      .grid div, .transaction-grid div { padding: 2px 0; min-width: 0; }
      label { display: block; color: #64748b; font-size: 6.5px; font-weight: 900; text-transform: uppercase; margin-bottom: 1px; }
      strong, span { font-size: 8.5px; overflow-wrap: anywhere; }
      .category { color: #075985; }
      .payment-box { margin-top: 4px; border: 1px solid #dbe5f0; border-radius: 7px 7px 0 0; padding: 4px 7px; display: grid; grid-template-columns: 1fr auto; gap: 12px; }
      .amount { text-align: right; }
      .amount strong, .total strong { font-size: 10px; color: #b58a15; }
      .total { border: 1px solid #dbe5f0; border-top: 0; border-radius: 0 0 7px 7px; padding: 3px 7px; display: flex; justify-content: flex-end; gap: 18px; align-items: center; font-size: 8px; font-weight: 900; }
      h2 { margin: 4px 0 2px; font-size: 7px; color: #334155; text-transform: uppercase; }
      .transaction-grid { border: 1px solid #dbe5f0; border-radius: 7px; padding: 3px 7px; }
      footer { position: absolute; left: 6mm; right: 6mm; bottom: 3mm; border-top: 1px solid #dbe5f0; padding-top: 3px; display: flex; justify-content: space-between; align-items: center; }
      .verified { color: #059669; background: #ecfdf5; border: 1px solid #10b981; border-radius: 20px; padding: 3px 7px; font-size: 7px; font-weight: 900; }
      .tick { display: inline-flex; width: 12px; height: 12px; border: 1px solid #10b981; border-radius: 50%; align-items: center; justify-content: center; margin-right: 3px; font-size: 8px; }
      .seal-block { display: flex; flex-direction: column; align-items: center; font-size: 6px; color: #475569; }
      .seal-block img { width: 19mm; height: 19mm; object-fit: contain; mix-blend-mode: multiply; margin-bottom: 0; }
      @media screen { body { background: #e2e8f0; } .receipt-page { max-width: 210mm; margin: 12px auto; background: white; } }
      @media print { .receipt-page { background: white; } }
`;

export const printA4Receipts = (
  entries: Array<{ member: UserProfile; receipt: PaymentReceipt }>,
  title = 'HCRS Membership Receipts'
): boolean => {
  const printWindow = window.open('', '_blank');
  if (!printWindow) return false;

  const receiptCards = entries.map(({ member, receipt }) => buildReceiptCardHtml(member, receipt));

  const pages: string[] = [];
  for (let index = 0; index < receiptCards.length; index += 2) {
    pages.push(`<section class="receipt-page">${receiptCards.slice(index, index + 2).join('')}</section>`);
  }

  printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
    <style>
${RECEIPT_PRINT_CSS}
    </style></head><body>${pages.join('')}<script>window.onload=()=>{window.print();};<\/script></body></html>`);
  printWindow.document.close();
  return true;
};

/**
 * TOTAL RECEIPTS PDF (for auditors): every receipt as real PDF files, 2 receipts per A4
 * page (same layout as the print view). Pages are rendered one at a time and the result
 * is split into several PDF files of `pagesPerFile` pages so large lists do not crash
 * the browser. Returns how many files / receipts were produced.
 */
export const downloadReceiptsPdf = async (
  entries: Array<{ member: UserProfile; receipt: PaymentReceipt }>,
  options: { fileLabel?: string; pagesPerFile?: number; onProgress?: (done: number, total: number) => void } = {}
): Promise<{ files: number; receipts: number; pages: number }> => {
  const pagesPerFile = Math.max(10, options.pagesPerFile || 50);
  const label = (options.fileLabel || 'HCRS_Receipts').replace(/[^A-Za-z0-9_-]/g, '_');
  if (entries.length === 0) throw new Error('No receipts available to generate PDF');

  if (document.fonts) {
    try { await document.fonts.ready; } catch { /* ignore */ }
  }

  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;top:0;left:0;width:210mm;background:#fff;color:#182238;z-index:-999999;opacity:0.01;pointer-events:none;overflow:visible;';
  const styleEl = document.createElement('style');
  styleEl.innerHTML = RECEIPT_PRINT_CSS.replace(/@page[^}]*}/, '') + `
    .receipt-page { width: 210mm !important; max-width: none !important; height: 297mm !important; margin: 0 !important; padding: 7mm !important; page-break-after: auto !important; }
  `;
  container.appendChild(styleEl);
  const slot = document.createElement('div');
  container.appendChild(slot);
  document.body.appendChild(container);

  const totalPages = Math.ceil(entries.length / 2);
  const totalFiles = Math.ceil(totalPages / pagesPerFile);
  const date = new Date().toISOString().slice(0, 10);
  let pdf: jsPDF | null = null;
  let files = 0;

  const saveCurrent = (partNo: number) => {
    if (!pdf) return;
    const name = totalFiles > 1 ? `${label}_${date}_Part${partNo}of${totalFiles}.pdf` : `${label}_${date}.pdf`;
    const url = URL.createObjectURL(pdf.output('blob'));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    files++;
    pdf = null;
  };

  try {
    for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
      const pair = entries.slice(pageIdx * 2, pageIdx * 2 + 2);
      slot.innerHTML = `<section class="receipt-page">${pair.map(e => buildReceiptCardHtml(e.member, e.receipt)).join('')}</section>`;
      await new Promise(r => setTimeout(r, 60));
      const pageEl = slot.querySelector('.receipt-page') as HTMLElement;
      const canvas = await html2canvas(pageEl, {
        scale: 1.6, useCORS: true, allowTaint: true, backgroundColor: '#FFFFFF', logging: false,
        scrollX: 0, scrollY: 0, onclone: html2canvasOklchOnClone
      });
      const img = canvas.toDataURL('image/jpeg', 0.88);
      if (!pdf) pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      else pdf.addPage('a4', 'portrait');
      pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
      canvas.width = 0; canvas.height = 0;
      options.onProgress?.(Math.min(entries.length, (pageIdx + 1) * 2), entries.length);

      if ((pageIdx + 1) % pagesPerFile === 0 || pageIdx === totalPages - 1) {
        saveCurrent(Math.floor(pageIdx / pagesPerFile) + 1);
        await new Promise(r => setTimeout(r, 400));
      }
    }
  } finally {
    if (document.body.contains(container)) document.body.removeChild(container);
  }
  return { files, receipts: entries.length, pages: totalPages };
};

// ---------------------------------------------------------------------------
// FAST RECEIPTS PDF (text-drawn, no html2canvas). Used for the district-wise
// receipt files. Same fields as the on-screen receipt, 2 receipts per A4 page.
// jsPDF's built-in font is Latin-only: any text with other characters (e.g. a
// name typed in Malayalam) is drawn through a small canvas image instead.
// ---------------------------------------------------------------------------
const loadImageData = async (url: string): Promise<string | null> => {
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
};

const NON_LATIN = /[^\x20-\x7E]/;

export const downloadReceiptsPdfFast = async (
  entries: Array<{ member: UserProfile; receipt: PaymentReceipt }>,
  options: { fileName: string; heading?: string; onProgress?: (done: number, total: number) => void }
): Promise<{ receipts: number; pages: number }> => {
  if (entries.length === 0) throw new Error('No receipts available to generate PDF');
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const [logo, seal] = await Promise.all([
    loadImageData(FALLBACK_LOGO_URL),
    loadImageData(`${window.location.origin}/hcrs-official-seal.png`)
  ]);
  const textCanvas = document.createElement('canvas');

  const text = (value: unknown, x: number, y: number, size: number, bold = false, color: [number, number, number] = [24, 34, 56], maxW?: number) => {
    const str = String(value ?? '-').trim() || '-';
    if (NON_LATIN.test(str)) {
      const px = 6; // canvas pixels per mm
      const ctx = textCanvas.getContext('2d')!;
      const fontPx = Math.round(size * 0.3528 * px * 1.05);
      const font = `${bold ? '700' : '500'} ${fontPx}px "Noto Sans Malayalam", "Manjari", Arial, sans-serif`;
      ctx.font = font;
      const w = Math.min(Math.ceil(ctx.measureText(str).width) + 4, Math.round((maxW || 90) * px));
      textCanvas.width = Math.max(4, w); textCanvas.height = Math.round(fontPx * 1.4);
      ctx.font = font; ctx.fillStyle = `rgb(${color.join(',')})`; ctx.textBaseline = 'alphabetic';
      ctx.fillText(str, 2, Math.round(fontPx * 1.05));
      const hmm = textCanvas.height / px;
      pdf.addImage(textCanvas.toDataURL('image/png'), 'PNG', x, y - hmm * 0.75, textCanvas.width / px, hmm);
      return;
    }
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.setTextColor(color[0], color[1], color[2]);
    const out = maxW ? (pdf.splitTextToSize(str, maxW)[0] as string) : str;
    pdf.text(out, x, y);
  };
  const field = (label: string, value: unknown, x: number, y: number, w = 88) => {
    text(label.toUpperCase(), x, y, 6.2, true, [100, 116, 139]);
    text(value, x, y + 4.2, 8.6, true, [15, 23, 42], w);
  };

  const drawReceipt = (member: UserProfile, receipt: PaymentReceipt, top: number) => {
    const L = 10, W = 190, H = 136;
    pdf.setDrawColor(203, 213, 225); pdf.setLineWidth(0.35);
    pdf.roundedRect(L, top, W, H, 3, 3, 'S');
    if (logo) { try { pdf.addImage(logo, 'PNG', L + 5, top + 4, 17, 17, 'hcrs-logo', 'FAST'); } catch { /* ignore */ } }
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(13); pdf.setTextColor(26, 43, 92);
    pdf.text('HIGHRICH COMMUNITY REVIVAL SOCIETY', 107, top + 10, { align: 'center' });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7.5); pdf.setTextColor(71, 85, 105);
    pdf.text(`REG. NO: ${HCRS_OFFICIAL_DETAILS.registrationNumber}  |  ${HCRS_OFFICIAL_DETAILS.website.toUpperCase()}`, 105, top + 15, { align: 'center' });
    pdf.text(`${HCRS_OFFICIAL_DETAILS.addressLine1}  |  ${HCRS_OFFICIAL_DETAILS.addressLine2}`, 105, top + 19, { align: 'center' });
    pdf.setFillColor(30, 102, 220);
    pdf.roundedRect(L + 4, top + 23, W - 8, 8, 2, 2, 'F');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10.5); pdf.setTextColor(255, 255, 255);
    pdf.text(receiptTitleFor(member, receipt), 105, top + 28.6, { align: 'center' });

    const c1 = L + 6, c2 = 107;
    let y = top + 37;
    field('Receipt Number', receipt.receiptNo, c1, y); field('Date of Payment', receipt.paymentDate, c2, y);
    y += 10.5;
    field('Received From', member.name, c1, y); field('Membership ID', member.membershipId, c2, y);
    y += 10.5;
    field('Mobile Number', member.mobile, c1, y);
    field('District / Assembly', `${member.district || '-'} / ${member.assemblyConstituency || '-'}`, c2, y);
    y += 10.5;
    field('Membership Category', getReceiptMembershipCategory(member), c1, y); field('Payment Status', receipt.status, c2, y);

    y += 8;
    pdf.setDrawColor(226, 232, 240); pdf.roundedRect(L + 4, y, W - 8, 15, 2, 2, 'S');
    field('Purpose of Payment', `${displayReceiptLabel(receipt)} - ${receiptPurposeDetailEn(receipt)}`, c1, y + 5, 135);
    field('Amount', `Rs. ${Number(receipt.amount || 0).toLocaleString('en-IN')}.00`, L + W - 40, y + 5, 32);
    y += 15;
    pdf.setFillColor(241, 245, 249); pdf.rect(L + 4, y, W - 8, 7, 'F');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9); pdf.setTextColor(15, 23, 42);
    pdf.text(`TOTAL PAID:  Rs. ${Number(receipt.amount || 0).toLocaleString('en-IN')}.00`, L + W - 8, y + 4.8, { align: 'right' });

    y += 12;
    text('TRANSACTION DETAILS', c1, y, 7, true, [51, 65, 85]);
    y += 4;
    field('Order ID', receipt.orderId || '-', c1, y, 58); field('Razorpay Payment ID', receipt.paymentId || '-', c1 + 62, y, 58);
    field('Transaction ID', receipt.transactionId || '-', c1 + 124, y, 56);
    y += 10;
    field('Payment Time', receipt.paymentTime || '-', c1, y, 80);

    // footer
    pdf.setDrawColor(16, 185, 129); pdf.setFillColor(236, 253, 245);
    pdf.roundedRect(c1, top + H - 13, 44, 7, 3.5, 3.5, 'FD');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7); pdf.setTextColor(5, 150, 105);
    pdf.text('APPROVED & VERIFIED', c1 + 22, top + H - 8.5, { align: 'center' });
    if (seal) { try { pdf.addImage(seal, 'PNG', L + W - 32, top + H - 26, 20, 20, 'hcrs-seal', 'FAST'); } catch { /* ignore */ } }
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.5); pdf.setTextColor(71, 85, 105);
    pdf.text('Authorized Signatory', L + W - 22, top + H - 3.5, { align: 'center' });
  };

  const pages = Math.ceil(entries.length / 2);
  for (let i = 0; i < entries.length; i++) {
    const half = i % 2;
    if (i > 0 && half === 0) pdf.addPage('a4', 'portrait');
    drawReceipt(entries[i].member, entries[i].receipt, half === 0 ? 8 : 152);
    if (half === 1 || i === entries.length - 1) {
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(6.5); pdf.setTextColor(148, 163, 184);
      pdf.text(`${options.heading || 'HCRS Receipts'}  -  Page ${Math.floor(i / 2) + 1} of ${pages}`, 105, 292, { align: 'center' });
    }
    if (i % 50 === 49) {
      options.onProgress?.(i + 1, entries.length);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  options.onProgress?.(entries.length, entries.length);

  const url = URL.createObjectURL(pdf.output('blob'));
  const a = document.createElement('a');
  a.href = url; a.download = options.fileName.replace(/[^A-Za-z0-9_.-]/g, '_');
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 20000);
  return { receipts: entries.length, pages };
};
