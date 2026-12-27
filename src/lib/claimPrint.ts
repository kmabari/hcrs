import { DISTRICTS, CONSTITUENCIES } from '../constants';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import { html2canvasOklchOnClone } from './imageUtils';
import { sanitizeMemberAddress } from './utils';
import { toast } from 'sonner';
import { fmtDate, fmtDateTime, fmtNum, validJoiningDate } from './format';

// Wording for the company verification block. Placeholder until the company's advocate finalises it.
export const VERIFICATION_NOTE = 'Verified against company records as available on 07.12.2023, without prejudice to the rights and contentions of the company in pending proceedings.';
import { districtName as geoDistrictName, normalizeConstituency } from './geo';
import { familyOrder, relationLabelOf } from './familySlots';
import { claimHighrichIds, latestConsent, hasV51Consent, filledByLabel, MIGRATION_CONSENT_LABEL } from './claimV5';

export const formatClaimDateTime = (ts: any): string => {
  // v5: always DD/MM/YYYY, hh:mm AM/PM; never "[object Object]" (handles JSON `_seconds` timestamps too)
  if (!ts) return fmtDateTime(new Date());
  return fmtDateTime(ts, '');
};

export const formatClaimDateOnly = (ts: any): string => {
  if (!ts) return '';
  return fmtDate(ts, '');
};

export const numberToWordsINR = (num: number): string => {
  if (isNaN(num) || num === 0) return 'Zero';
  num = Math.floor(Math.abs(num));
  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const convertLessThanOneThousand = (n: number): string => {
    let str = '';
    if (n >= 100) {
      str += ones[Math.floor(n / 100)] + ' Hundred ';
      n %= 100;
    }
    if (n >= 20) {
      str += tens[Math.floor(n / 10)] + ' ';
      n %= 10;
    }
    if (n > 0) {
      str += ones[n] + ' ';
    }
    return str.trim();
  };

  let result = '';
  const crore = Math.floor(num / 10000000);
  num %= 10000000;
  const lakh = Math.floor(num / 100000);
  num %= 100000;
  const thousand = Math.floor(num / 1000);
  num %= 1000;
  const remainder = num;

  if (crore > 0) result += convertLessThanOneThousand(crore) + ' Crore ';
  if (lakh > 0) result += convertLessThanOneThousand(lakh) + ' Lakh ';
  if (thousand > 0) result += convertLessThanOneThousand(thousand) + ' Thousand ';
  if (remainder > 0) result += convertLessThanOneThousand(remainder);

  return result.trim();
};

export const getCategoryLabel = (cat: string): string => {
  const c = (cat || '').toLowerCase();
  if (c === 'digital') return 'Digital Redeem Coupon';
  if (c === 'ott') return 'OTT Consignment Advance';
  if (c === 'grocery') return 'Grocery Consignment Advance';
  if (c === 'goodwill') return 'Goodwill Consignment Advance';
  if (c === 'other') return 'Other Consignment Advance';
  return cat || 'Consignment Advance';
};

export const formatClaimCategories = (cats: string[] | string): string => {
  if (!cats) return 'Consignment Advance Account';
  if (Array.isArray(cats)) {
    return cats.map(c => getCategoryLabel(c)).join(', ');
  }
  return getCategoryLabel(String(cats));
};

export const compareMobiles = (m1?: string | number, m2?: string | number): boolean => {
  if (!m1 || !m2) return false;
  const s1 = String(m1).replace(/\D/g, '');
  const s2 = String(m2).replace(/\D/g, '');
  if (!s1 || !s2) return false;
  const last1 = s1.length >= 10 ? s1.slice(-10) : s1;
  const last2 = s2.length >= 10 ? s2.slice(-10) : s2;
  return last1 === last2;
};

export const HARDSHIP_OPTIONS_META: Record<string, {
  id: string;
  titleMl: string;
  titleEn: string;
  fullMl: string;
  fullEn: string;
  icon: string;
  isEmergency: boolean;
}> = {
  bank: {
    id: 'bank',
    titleMl: 'ബാങ്ക് ജപ്തി / loan recovery pressure',
    titleEn: 'Bank recovery / seizure pressure',
    fullMl: 'ബാങ്ക് ജപ്തി / loan recovery pressure നേരിടുന്നു',
    fullEn: 'Bank recovery / seizure pressure',
    icon: '🏦',
    isEmergency: true
  },
  crisis: {
    id: 'crisis',
    titleMl: 'ഗുരുതരമായ സാമ്പത്തിക പ്രതിസന്ധി',
    titleEn: 'Serious financial crisis',
    fullMl: 'ഗുരുതരമായ സാമ്പത്തിക പ്രതിസന്ധി നേരിടുന്നു',
    fullEn: 'Serious financial crisis',
    icon: '⚠️',
    isEmergency: true
  },
  medical: {
    id: 'medical',
    titleMl: 'ചികിത്സാ ആവശ്യങ്ങൾ / medical emergency',
    titleEn: 'Medical emergency / treatment need',
    fullMl: 'ചികിത്സാ ആവശ്യങ്ങൾ / medical emergency ഉണ്ട്',
    fullEn: 'Medical emergency / treatment need',
    icon: '🏥',
    isEmergency: true
  },
  none: {
    id: 'none',
    titleMl: 'അടിയന്തിര പ്രാധാന്യമില്ല',
    titleEn: 'No urgent emergency',
    fullMl: 'അടിയന്തിര പ്രാധാന്യമില്ല',
    fullEn: 'No urgent emergency',
    icon: '✓',
    isEmergency: false
  }
};

// v5: some old/imported records store these as objects ({id,label,...}); coerce so nothing prints "[object Object]".
const coerceKey = (v: any): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (typeof v === 'object') return String(v.id ?? v.value ?? v.key ?? v.label ?? v.title ?? v.name ?? '');
  return '';
};

export const getHardshipDetail = (id: any) => {
  const key = coerceKey(id).trim().toLowerCase();
  if (HARDSHIP_OPTIONS_META[key]) {
    return HARDSHIP_OPTIONS_META[key];
  }
  return {
    id: key,
    titleMl: key,
    titleEn: key,
    fullMl: key,
    fullEn: key,
    icon: '•',
    isEmergency: false
  };
};

export const getHardshipList = (hardshipStatus: any) => {
  if (!hardshipStatus) return [];
  const arr = Array.isArray(hardshipStatus) ? hardshipStatus : [hardshipStatus];
  return arr.map(coerceKey).filter(Boolean).map(h => getHardshipDetail(h));
};

export const getFuturePreferenceDetail = (prefRaw: any) => {
  const pref = coerceKey(prefRaw);
  const p = pref.trim().toLowerCase();
  if (p === 'settlement') {
    return {
      ml: 'ബാക്കി തുക ലഭിച്ചാൽ പിന്മാറാൻ താൽപ്പര്യപ്പെടുന്നു',
      en: 'Prefers to exit on receiving the balance',
      short: 'ബാക്കി തുക ലഭിച്ചാൽ പിന്മാറാൻ താൽപ്പര്യം (Exit on receiving balance)'
    };
  }
  if (p === 'wait') {
    return {
      ml: 'ബാലൻസ് തുകയിൽ നിന്ന് ഒരു ഭാഗം / 1/4 amount ലഭിച്ചാൽ ബാക്കി തുകയ്ക്കായി കാത്തിരിക്കാം',
      en: 'Willing to wait if part payment / 1/4th amount is received',
      short: '1/4 ഭാഗം ലഭിച്ചാൽ കാത്തിരിക്കാം (Wait if 1/4th received)'
    };
  }
  if (p === 'continue') {
    return {
      ml: 'കമ്പനി പ്രവർത്തനം പുനരാരംഭിച്ചാൽ കമ്പനിക്കൊപ്പം തുടർന്നു പോകാൻ തയ്യാറാണ്',
      en: 'Ready to continue with the company if business operations restart',
      short: 'കമ്പനിക്കൊപ്പം തുടർന്നു പോകാൻ തയ്യാറാണ് (Continue with Company)'
    };
  }
  if (p === 'urgent') {
    return {
      ml: 'നിലവിലെ സാഹചര്യത്തിൽ എത്രയും വേഗം payment ലഭിക്കണം',
      en: 'Need urgent payment due to personal/financial situation',
      short: 'എത്രയും വേഗം പേയ്മെന്റ് വേണം (Urgent Payment Needed)'
    };
  }
  return {
    ml: pref ? pref : 'ഉപഭോക്താവ് നൽകിയിട്ടില്ല (Not provided by customer)',
    en: pref ? pref : 'Not provided by customer',
    short: pref ? pref : 'Not provided by customer'
  };
};

export const getCourtReportBaseStyles = (): string => `
  @import url('https://fonts.googleapis.com/css2?family=Manjari:wght@400;700&family=Noto+Sans+Malayalam:wght@400;500;600;700;800;900&family=Inter:wght@400;500;600;700;800;900&display=swap');

  @page {
    size: A4 portrait;
    margin: 6mm 8mm 6mm 8mm;
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0f172a;
    font-family: 'Noto Sans Malayalam', 'Manjari', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 11.5px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  .page-container {
    width: 100%;
    min-height: 282mm;
    max-height: 284mm;
    page-break-after: always;
    break-after: page;
    page-break-inside: avoid;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 4.5mm 6.5mm;
    overflow: hidden;
    position: relative;
    background: #ffffff;
    font-family: 'Noto Sans Malayalam', 'Manjari', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  }
  .page-container:last-child {
    page-break-after: avoid !important;
    break-after: avoid !important;
  }
  .header-table {
    width: 100%;
    border-bottom: 1px solid #cbd5e1;
    padding-bottom: 6px;
    margin-bottom: 6px;
  }
  .org-title {
    font-size: 19px;
    font-weight: 900;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #003366;
    margin: 0 0 2px 0;
    line-height: 1.25;
  }
  .org-sub-meta {
    font-size: 9px;
    color: #334155;
    font-weight: 700;
    margin-top: 3px;
    line-height: 1.4;
  }
  .sub-title {
    font-size: 12px;
    font-weight: 800;
    color: #1e293b;
    margin-top: 3px;
    text-transform: uppercase;
    letter-spacing: 0.3px;
    line-height: 1.35;
  }
  .doc-tag {
    display: inline-block;
    background: #003366;
    color: #ffffff;
    font-size: 9.5px;
    font-weight: 900;
    padding: 4px 10px;
    border-radius: 4px;
    text-transform: uppercase;
    letter-spacing: 0.35px;
    margin-top: 5px;
    line-height: 1.3;
  }
  .meta-box {
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    border-radius: 6px;
    padding: 8px 12px;
    margin-bottom: 6px;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 18px;
  }
  .grid-3 {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 6px 14px;
  }
  .grid-4 {
    display: grid;
    grid-template-columns: 1.1fr 1.1fr 1.35fr 0.95fr;
    gap: 6px 14px;
  }
  .meta-label {
    font-weight: 800;
    color: #475569;
    text-transform: uppercase;
    font-size: 8.5px;
    display: block;
    margin-bottom: 3.5px;
    letter-spacing: 0.35px;
    line-height: 1.3;
  }
  .meta-val {
    font-weight: 800;
    color: #0f172a;
    font-size: 11.5px;
    word-break: break-word;
    line-height: 1.45;
  }
  .section-heading {
    font-size: 11.5px;
    font-weight: 900;
    text-transform: uppercase;
    color: #003366;
    letter-spacing: 0.4px;
    margin: 8px 0 5px 0;
    border-bottom: 1px solid #cbd5e1;
    padding-bottom: 3px;
    line-height: 1.35;
  }
  table.claim-table {
    width: 100%;
    border-collapse: collapse;
    margin: 5px 0 6px 0;
    font-size: 11px;
  }
  table.claim-table th {
    background: #003366;
    color: #ffffff;
    font-weight: 800;
    text-transform: uppercase;
    padding: 8px 12px;
    text-align: left;
    font-size: 9.5px;
    border: 1px solid #003366;
    letter-spacing: 0.3px;
    line-height: 1.35;
  }
  table.claim-table td {
    border: 1px solid #cbd5e1;
    padding: 7px 12px;
    font-size: 11.5px;
    line-height: 1.45;
    vertical-align: middle;
  }
  table.claim-table tr:nth-child(even) {
    background: #f8fafc;
  }
  .total-row td {
    background: #e2e8f0 !important;
    font-weight: 900;
    color: #003366;
    font-size: 12.5px;
    padding: 9px 12px !important;
    border-top: 1.2px solid #003366 !important;
    line-height: 1.4;
  }
  .declaration-box {
    border: 1px solid #94a3b8;
    background: #ffffff;
    border-radius: 6px;
    padding: 10px 14px;
    margin-top: 5px;
    color: #1e293b;
    line-height: 1.55;
  }
  .signatures-grid-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 7px;
  }
  .signatures-grid-3 {
    display: grid;
    grid-template-columns: 1fr 1.15fr 1fr;
    gap: 12px;
    margin-top: 7px;
  }
  .sig-box {
    text-align: center;
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 9px 12px 8px 12px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: 125px;
  }
  .sig-title-main {
    font-size: 9.5px;
    font-weight: 900;
    color: #003366;
    text-transform: uppercase;
    line-height: 1.35;
    border-bottom: 1px solid #e2e8f0;
    padding-bottom: 4px;
    margin-bottom: 5px;
  }
  .sig-title-sub {
    font-size: 8px;
    font-weight: 800;
    color: #475569;
    text-transform: uppercase;
    display: block;
    margin-top: 2px;
    line-height: 1.3;
  }
  .company-audit-box {
    border: 1.2px solid #cbd5e1;
    background: #f8fafc;
    border-radius: 6px;
    padding: 9px 12px 8px 12px;
    margin-top: 5px;
  }
  .audit-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 6px;
  }
  .audit-table td {
    padding: 5px 7px;
    font-size: 10px;
    vertical-align: middle;
    line-height: 1.4;
  }
  .audit-cell-label {
    font-weight: 800;
    color: #334155;
    width: 32%;
    text-transform: uppercase;
    font-size: 8.5px;
    line-height: 1.35;
  }
  .audit-cell-val {
    border-bottom: 1.2px dotted #64748b;
    font-family: monospace;
    font-weight: 900;
    color: #0f172a;
    width: 18%;
    font-size: 11px;
    padding-bottom: 2px;
    line-height: 1.4;
  }
  .audit-status-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 5.5px 10px;
    background: #ffffff;
    border: 1.2px solid #cbd5e1;
    border-radius: 5px;
    margin-bottom: 6px;
  }
  .audit-tag {
    font-size: 8.5px;
    font-weight: 900;
    color: #003366;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  .audit-sig-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 4px;
  }
  .audit-sig-col {
    background: #ffffff;
    border: 1.2px solid #cbd5e1;
    border-radius: 5px;
    padding: 8px 10px 7px 10px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: 98px;
  }
  .audit-sig-role {
    font-size: 9px;
    font-weight: 900;
    color: #003366;
    text-transform: uppercase;
    border-bottom: 1px solid #e2e8f0;
    padding-bottom: 3.5px;
    margin-bottom: 4.5px;
    letter-spacing: 0.35px;
    line-height: 1.3;
  }
  .audit-field-line {
    font-size: 8.5px;
    font-weight: 700;
    color: #475569;
    margin-bottom: 3.5px;
    line-height: 1.45;
  }
  .audit-sig-line {
    border-top: 1.3px solid #003366;
    padding-top: 4.5px;
    font-size: 9px;
    font-weight: 900;
    color: #003366;
    text-transform: uppercase;
    text-align: center;
    line-height: 1.35;
  }
  .audit-sig-caption {
    font-size: 7.5px;
    font-weight: 700;
    color: #64748b;
    text-align: center;
    margin-top: 2px;
    line-height: 1.3;
  }
  .mgmt-verify-table {
    width: 100%;
    font-size: 9px;
    border-collapse: collapse;
    margin: 4px 0 5px 0;
    text-align: left;
  }
  .mgmt-verify-table td {
    padding: 3.5px 4px;
    border: none;
    line-height: 1.4;
  }
  .mgmt-field-label {
    color: #475569;
    font-weight: 800;
    width: 52%;
    font-size: 8.5px;
    text-transform: uppercase;
    line-height: 1.35;
  }
  .mgmt-field-line {
    border-bottom: 1.2px dotted #64748b;
    font-weight: 900;
    font-family: monospace;
    font-size: 10px;
    color: #0f172a;
    padding-bottom: 2px;
  }
  .sig-line {
    border-top: 1.3px solid #0f172a;
    padding-top: 5px;
    font-size: 9.5px;
    font-weight: 800;
    text-transform: uppercase;
    color: #0f172a;
    line-height: 1.35;
  }
  .sig-sub {
    font-size: 8px;
    color: #64748b;
    margin-top: 2px;
    font-weight: 600;
    line-height: 1.3;
  }
  .watermark {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%) rotate(-30deg);
    font-size: 34px;
    font-weight: 900;
    color: rgba(0, 51, 102, 0.035);
    text-transform: uppercase;
    pointer-events: none;
    z-index: -1;
    white-space: nowrap;
  }
  .screen-toolbar {
    position: sticky;
    top: 0;
    left: 0;
    right: 0;
    background: #003366;
    color: #ffffff;
    padding: 10px 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    z-index: 99999;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2);
    margin-bottom: 12px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .toolbar-title {
    display: flex;
    flex-direction: column;
    text-align: left;
  }
  .toolbar-title strong {
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 0.3px;
  }
  .toolbar-title span {
    font-size: 10.5px;
    color: #cbd5e1;
    margin-top: 1px;
  }
  .toolbar-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  .toolbar-actions button {
    cursor: pointer;
    border: none;
    border-radius: 6px;
    padding: 7px 12px;
    font-size: 11px;
    font-weight: 800;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    transition: transform 0.1s ease, opacity 0.2s ease;
  }
  .toolbar-actions button:active {
    transform: scale(0.96);
  }
  .btn-print {
    background: #10b981;
    color: #ffffff;
  }
  .btn-download {
    background: #ffffff;
    color: #003366;
  }
  .btn-share {
    background: #25d366;
    color: #ffffff;
  }
  .btn-close {
    background: #ef4444;
    color: #ffffff;
  }
  @media print {
    html, body {
      background: #ffffff !important;
      print-color-adjust: exact !important;
      -webkit-print-color-adjust: exact !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    .no-print, .screen-toolbar {
      display: none !important;
      visibility: hidden !important;
      height: 0 !important;
      width: 0 !important;
      overflow: hidden !important;
      margin: 0 !important;
      padding: 0 !important;
    }
  }

  /* ===== Redesigned Customer Financial Statement & Verification Form (shared: member print, admin print, PDF) ===== */
  .fx-page { justify-content: flex-start; padding: 3mm 4mm; }
  .fx-frame { border: 2px solid #0b3a66; border-radius: 3px; padding: 0 5mm 3mm 5mm; position: relative; background: #fff; font-family: 'Inter', 'Noto Sans Malayalam', 'Segoe UI', Arial, sans-serif; color: #0f172a; }
  .fx-topbar { display: flex; height: 6px; margin: 0 -5mm 6px -5mm; }
  .fx-topbar b { flex: 1; }
  .fx-topbar b:nth-child(1) { background: #0b6bb0; flex: 2.6; }
  .fx-topbar b:nth-child(2) { background: #00969b; flex: 2.4; }
  .fx-topbar b:nth-child(3) { background: #1fa7c4; flex: 1.7; }
  .fx-topbar b:nth-child(4) { background: #f0952b; flex: 3.3; }
  .fx-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
  .fx-org { font-size: 20px; font-weight: 900; color: #0b3a66; letter-spacing: 0.4px; line-height: 1.15; }
  .fx-meta { font-size: 8px; color: #1e293b; line-height: 1.5; margin-top: 3px; }
  .fx-meta b { font-weight: 800; }
  .fx-title { display: inline-block; margin-top: 5px; background: #0b3a66; color: #fff; font-weight: 800; font-size: 12px; letter-spacing: 0.3px; padding: 5px 14px; border-radius: 6px; }
  .fx-head-date { width: 200px; flex: none; }
  .fx-label { font-size: 9px; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.3px; }
  .fx-datebox { margin-top: 3px; border: 1.4px solid #94a3b8; border-radius: 3px; padding: 7px 9px; font-size: 11px; color: #475569; }
  .fx-page-no { margin-top: 3px; font-size: 8px; color: #64748b; font-weight: 700; text-align: right; }
  .fx-to { margin: 6px 0 6px; padding-bottom: 3px; border-bottom: 1.4px solid #cbd5e1; font-size: 10.5px; font-weight: 800; color: #0b3a66; }
  .fx-sec { display: inline-block; color: #fff; font-weight: 800; font-size: 12px; letter-spacing: 0.2px; padding: 3px 14px; border-radius: 6px 6px 0 0; line-height: 1.35; }
  .fx-sec span { font-size: 10px; }
  .fx-sec-blue { background: #0070b3; }
  .fx-sec-teal { background: #00969b; border-radius: 6px; }
  .fx-sec-navy { background: #0b2f57; }
  .fx-card { border: 1.6px solid #0b6bb0; border-radius: 0 0 8px 8px; background: #fafcfe; position: relative; }
  .fx-card-cyan { border-top: 4px solid #1fa7c4; border-radius: 0 0 8px 8px; }
  .fx-card-teal { border-color: #0b6bb0; border-top: 4px solid #00969b; }
  .fx-card-navy { border-color: #0b2f57; border-radius: 0 0 8px 8px; }
  .fx-info { display: flex; }
  .fx-info-left { flex: 1.35; padding: 5px 12px 4px; border-right: 2.5px solid #00969b; margin: 6px 0; }
  .fx-info-right { flex: 1; padding: 4px 12px; }
  .fx-info .fx-label { display: block; margin-top: 5px; }
  .fx-info .fx-label:first-child { margin-top: 2px; }
  .fx-lines { font-size: 12px; font-weight: 700; color: #0b3a66; line-height: 21px; background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 20px, #94a3b8 20px, #94a3b8 21px); min-height: 21px; word-break: break-word; }
  .fx-lines-1 { min-height: 21px; } .fx-lines-2 { min-height: 42px; } .fx-lines-3 { min-height: 63px; }
  .fx-boxes { display: inline-block; white-space: nowrap; font-size: 0; margin: 3px 0 2px; vertical-align: top; }
  .fx-box { display: inline-block; box-sizing: border-box; margin-right: 2.5px; padding: 0; text-align: center; overflow: hidden; vertical-align: top; border: 1.2px solid #7ea0b8; background: #fff; font-style: normal; font-weight: 800; color: #0b3a66; font-family: 'Inter', Arial, sans-serif; }
  .fx-box:last-child { margin-right: 0; }
  .fx-md .fx-box { width: 16px; height: 19px; line-height: 16px; font-size: 11px; }
  .fx-sm .fx-box { width: 14px; height: 18px; line-height: 15px; font-size: 10px; }
  .fx-lg .fx-box { width: 23px; height: 26px; line-height: 23px; font-size: 15px; }
  .fx-box.fx-gap { margin-right: 8px; }
  .fx-hint { font-size: 8px; color: #64748b; margin-top: 1px; }
  .fx-orange-rule { height: 4px; width: 33%; background: #f0952b; border-radius: 2px; margin: 3px 0 6px; }
  .fx-amount { display: flex; align-items: center; gap: 10px; border: 1.5px solid #94a3b8; border-radius: 8px; padding: 3px 12px; margin-bottom: 3px; }
  .fx-amount-label { flex: 1; font-size: 12px; font-weight: 900; }
  .fx-rs { font-size: 18px; font-weight: 900; color: #0b3a66; }
  .fx-amount-blue { background: #eef5fc; } .fx-amount-blue .fx-amount-label { color: #0070b3; }
  .fx-amount-teal { background: #eff8f6; } .fx-amount-teal .fx-amount-label { color: #00969b; }
  .fx-amount-orange { background: #fff7ec; } .fx-amount-orange .fx-amount-label { color: #c2761a; }
  .fx-decl { padding: 8px 12px 8px; }
  .fx-decl p { margin: 0; font-size: 8.5px; line-height: 1.45; color: #0f172a; text-align: justify; font-weight: 500; }
  .fx-decl-foot { display: flex; justify-content: space-between; gap: 14px; margin-top: 8px; padding-top: 7px; border-top: 1px solid #cbd5e1; }
  .fx-decl-left { flex: 1; }
  .fx-confirm { display: flex; align-items: center; gap: 7px; font-size: 10.5px; font-weight: 800; color: #0f8f6a; }
  .fx-datepl { margin-top: 8px; font-size: 10px; }
  .fx-underline { display: inline-block; min-width: 120px; border-bottom: 1px solid #94a3b8; font-weight: 700; color: #0b3a66; }
  .fx-decl-sig { flex: 1; }
  .fx-sigline { margin-top: 16px; border-bottom: 1px solid #94a3b8; font-size: 10.5px; font-weight: 800; color: #0b3a66; text-align: right; padding-bottom: 2px; }
  .fx-check { display: inline-block; box-sizing: border-box; text-align: center; vertical-align: middle; width: 15px; height: 15px; border: 1.6px solid #0f8f6a; background: #fff; font-style: normal; font-size: 11px; font-weight: 900; color: #0f8f6a; line-height: 12px; flex: none; }
  .fx-verify { padding: 0 10px 8px; }
  .fx-orange-bar { height: 4px; background: #f0952b; margin: 0 -10px 8px; }
  .fx-vgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 14px; }
  .fx-vrow { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .fx-vrow .fx-label { flex: 1; font-size: 8.6px; }
  .fx-checks { display: flex; justify-content: space-between; gap: 6px; margin: 6px 0 6px; padding: 5px 10px; border: 1.2px solid #94a3b8; border-radius: 6px; background: #fff; font-size: 9px; font-weight: 800; color: #475569; }
  .fx-checks span { display: inline-flex; align-items: center; gap: 6px; }
  .fx-sigs { display: flex; gap: 12px; }
  .fx-sigbox { flex: 1; border: 1.4px solid #0b6bb0; border-radius: 8px; padding: 6px 10px; background: #fff; min-height: 76px; }
  .fx-sigbox-teal { border-color: #00969b; text-align: center; display: flex; flex-direction: column; justify-content: space-between; }
  .fx-sig-title { font-size: 10px; font-weight: 900; color: #0b3a66; text-align: left; border-bottom: 1px solid #94a3b8; padding-bottom: 5px; }
  .fx-sig-line { display: flex; gap: 6px; margin-top: 6px; font-size: 9px; font-weight: 700; color: #475569; }
  .fx-sig-k { white-space: nowrap; } .fx-sig-v { flex: 1; border-bottom: 1px solid #94a3b8; color: #0b3a66; font-weight: 800; }
  .fx-sig-date { margin-top: 8px; font-size: 8.4px; color: #475569; }
  .fx-seal { font-size: 8.6px; font-weight: 800; color: #475569; margin: 10px 0 2px; }
  .fx-auth { border-top: 1.4px solid #0b3a66; padding-top: 3px; font-size: 9.4px; font-weight: 900; color: #0b3a66; }

`;

/**
 * Render 1 single A4 Person Page for Court / Customer Settlement Form
 * (Consignment Advance Account Statement & Verification Record)
 * STRICTLY EXCLUDES: Police/court cases, Future Preference, Hardship, Combo Relationship, Admin-only notes.
 * Fills entire A4 page properly with zero extra blank pages.
 */
export const renderPersonCourtClaimPage = (
  claim: any,
  userProf: any,
  pageNum: number = 1,
  totalPages: number = 1
): string => {
  const isSelf = !claim.relation || claim.relation === 'Self';

  // District & Assembly Constituency
  const ownDist = claim.userDistrict || claim.district;
  const mainDist = userProf?.district || userProf?.userDistrict;
  // For Self, the current profile is authoritative; family claims retain their own saved location.
  const distCode = isSelf ? (mainDist || ownDist) : (ownDist || mainDist);
  const districtObj = DISTRICTS.find(d => d.code === distCode);
  const districtName = districtObj?.name || (distCode ? geoDistrictName(distCode) : '') || 'Kerala';

  const ownConsti = claim.userConstituency || claim.constituency;
  const mainConsti = userProf?.assemblyConstituency || userProf?.constituency;
  const asslyNameRaw = isSelf ? (mainConsti || ownConsti || '') : (ownConsti || mainConsti || '');
  const asslyName = asslyNameRaw ? (normalizeConstituency(asslyNameRaw, distCode) || asslyNameRaw) : 'N/A';

  // Residential address: must come from claimant address or synced main claimant address only.
  // Never use HCRS text or membership status.
  const ownAddress = sanitizeMemberAddress(claim.residentialAddress || claim.userAddress || claim.houseName || claim.address);
  const mainAddress = sanitizeMemberAddress(userProf?.residentialAddress || userProf?.userAddress || userProf?.houseName || userProf?.address);
  const addressStr = ownAddress || mainAddress || '';

  const ownPO = claim.postOffice || claim.po;
  const mainPO = userProf?.postOffice || userProf?.po;
  const postOfficeStr = (ownPO || mainPO || '').toString().trim();

  const ownPin = claim.pincode || claim.pin || claim.postalCode;
  const mainPin = userProf?.pincode || userProf?.pin || userProf?.postalCode;
  const pinStr = String(ownPin || mainPin || '').replace(/\D/g, '').slice(0, 6);

  let fullAddress = addressStr;
  if (fullAddress) {
    if (postOfficeStr && !fullAddress.toLowerCase().includes(postOfficeStr.toLowerCase())) {
      fullAddress += `, P.O. ${postOfficeStr}`;
    }
    if (pinStr && !fullAddress.includes(pinStr)) {
      fullAddress += `, PIN: ${pinStr}`;
    }
  } else {
    fullAddress = '................................';
  }

  const tokenDisplay = claim.tokenNo ?? claim.serialNo ?? 'N/A';
  const dateStr = formatClaimDateTime(claim.createdAt);
  const memberName = claim.userName || claim.claimantName || claim.name || claim.spouseName || claim.parentName || claim.childName || claim.selfName || (isSelf ? userProf?.name : '') || 'N/A';
  const individualMobile = claim.individualMobile || (claim.memberMobile && claim.memberMobile !== claim.userMobile ? claim.memberMobile : '');
  const primaryMobile = claim.userMobile || userProf?.mobile || '';
  const mobileStr = (individualMobile && individualMobile !== primaryMobile)
    ? `${individualMobile} (Primary: ${primaryMobile})`
    : (individualMobile || primaryMobile || 'N/A');
  const panStr = (claim.panNumber || claim.pan || (isSelf ? (userProf?.panNumber || userProf?.pan || '') : '')).toString().trim();
  
  const paidVal = Number(claim.totalPaid) || 0;
  const receivedVal = Number(claim.totalReceived) || 0;
  const pendingBalance = paidVal - receivedVal;
  // Company-verified figures (entered by HCRS claim verification staff). Blank lines are printed until then.
  const cv: any = claim.companyVerification || null;
  const cvMoney = (n: any) => (cv && Number.isFinite(Number(n))) ? `₹ ${Number(n).toLocaleString('en-IN')}` : '₹ _____________';
  const cvEsc = (t: any) => String(t ?? '').replace(/[<>&"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' } as any)[ch]);
  const cvDate = cv?.auditDate ? fmtDate(cv.auditDate) : '';

  const joiningDateRaw = validJoiningDate(claim.joiningDate || (isSelf ? userProf?.joiningDate : ''));
  const joiningDateStr = joiningDateRaw ? formatClaimDateOnly(joiningDateRaw) : '................................';

  // ---- Redesigned form (shared by customer print, admin print and PDF) ----
  const fxEsc = (t: any) => String(t ?? '').replace(/[<>&"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' } as any)[ch]);
  const fxDateParts = (ts: any): [string, string, string] => {
    try {
      let d: Date | null = null;
      if (!ts) return ['', '', ''];
      if (typeof ts?.toDate === 'function') d = ts.toDate();
      else if (typeof ts?.seconds === 'number') d = new Date(ts.seconds * 1000);
      else if (typeof ts?._seconds === 'number') d = new Date(ts._seconds * 1000);
      else d = new Date(ts);
      if (!d || isNaN(d.getTime())) return ['', '', ''];
      return [String(d.getDate()).padStart(2, '0'), String(d.getMonth() + 1).padStart(2, '0'), String(d.getFullYear())];
    } catch { return ['', '', '']; }
  };
  // A row of individual character boxes. `align: 'right'` right-aligns the value (used for amounts).
  const fxBoxes = (value: string, count: number, opts: { align?: 'left' | 'right'; size?: 'sm' | 'md' | 'lg'; gapAfter?: number[] } = {}): string => {
    const v = String(value ?? '').toUpperCase().replace(/[<>&"]/g, '');
    const chars = (opts.align === 'right' ? v.padStart(count, ' ') : v.padEnd(count, ' ')).slice(opts.align === 'right' ? -count : 0, opts.align === 'right' ? undefined : count).split('');
    return `<span class="fx-boxes fx-${opts.size || 'md'}">${chars.map((c, i) => `<i class="fx-box${(opts.gapAfter || []).includes(i) ? ' fx-gap' : ''}">${c.trim() ? c : ''}</i>`).join('')}</span>`;
  };
  const fxAmount = (n: any) => {
    const num = Math.round(Number(n));
    return Number.isFinite(num) && num >= 0 ? String(num) : '';
  };
  const stmtParts = fxDateParts(claim.createdAt);
  const joinParts = fxDateParts(joiningDateRaw);
  const stmtDateText = stmtParts[0] ? `${stmtParts[0]} / ${stmtParts[1]} / ${stmtParts[2]}` : 'DD / MM / YYYY';
  const mobileDigits = String(individualMobile || primaryMobile || '').replace(/\D/g, '').slice(-10);
  const hrIds = claimHighrichIds(claim);
  const hrId = hrIds[0] || '';
  const hrBoxCount = Math.min(Math.max(12, hrId.length), 18);
  // v5: more than one Highrich ID → printed as a comma-separated line instead of character boxes.
  const hrIdHtml = hrIds.length > 1
    ? `<div class="fx-lines fx-lines-1" style="font-size: ${hrIds.join(', ').length > 34 ? 9 : 11}px; line-height: 21px;">${fxEsc(hrIds.join(', '))}</div>`
    : fxBoxes(hrId, hrBoxCount);
  const panChars = String(panStr || '').replace(/\s/g, '').toUpperCase().slice(0, 10);
  const nameText = fxEsc(memberName === 'N/A' ? '' : memberName);
  const distText = fxEsc(`${districtName}${asslyName && asslyName !== 'N/A' ? ' • ' + asslyName : ''}`);
  const addrText = fxEsc(addressStr ? fullAddress : '');
  const placeText = fxEsc(claim.place || claim.declarationPlace || userProf?.place || '');
  const cvOn = !!cv;
  // v5 consent record: new forms carry consentRecord; older forms rely on the HCRS membership consent (nothing written to DB).
  // v5.1: the consent/authorisation line is shown only when the member actually ticked the v5.1 ticks;
  // older records are labelled as migration and are never shown as if those ticks were given.
  const consentRec: any = latestConsent(claim);
  const fbText = filledByLabel(consentRec?.filledBy || claim.filledBy, 'both', false);
  const consentLine = consentRec && hasV51Consent(consentRec)
    ? fxEsc(`സമ്മതവും അധികാരപ്പെടുത്തലും ഓൺലൈനായി രേഖപ്പെടുത്തിയത്: ${fmtDateTime(consentRec.acceptedAt) || '-'} – Consent text ${consentRec.consentTextVersion || consentRec.version || ''}${fbText ? ' – Filled by: ' + fbText : ''}`)
    : consentRec
      ? fxEsc(`Consent recorded online: ${fmtDateTime(consentRec.acceptedAt) || '-'} • Consent text ${consentRec.version || ''}${fbText ? ' • Filled by: ' + fbText : ''} • അധിക നിബന്ധനകൾ: ${MIGRATION_CONSENT_LABEL}`)
      : `Form submitted: ${fxEsc(fmtDate(claim.createdAt) || '-')} • അധിക നിബന്ധനകൾ: ${fxEsc(MIGRATION_CONSENT_LABEL)}`;
  // Family forms: say whose household this belongs to and the relation.
  const relText = String(claim.relationLabel || claim.relation || '').trim();
  const mainName = String(userProf?.name || '').trim();
  const familyLine = !isSelf
    ? `<div style="font-size: 9px; font-weight: 800; color: #0f172a; margin: 1px 0 2px;">MAIN MEMBER: ${fxEsc(mainName || '-')}${primaryMobile ? ' (' + fxEsc(primaryMobile) + ')' : ''} &nbsp;•&nbsp; RELATION: ${fxEsc(relText || '-')}</div>`
    : '';
  const cvNum = (n: any) => (cv && Number.isFinite(Number(n))) ? String(Math.round(Number(n))) : '';
  const cvTick = (on: boolean) => `<i class="fx-check${on ? ' on' : ''}">${on ? '✓' : ''}</i>`;
  const auditParts = cv?.auditDate ? String(cv.auditDate).split('-') : [];
  const auditText = auditParts.length === 3 ? `${auditParts[2]} / ${auditParts[1]} / ${auditParts[0]}` : 'DD / MM / YYYY';

  return `
    <div class="page-container fx-page">
      <div class="fx-frame">
        <div class="fx-topbar"><b></b><b></b><b></b><b></b></div>
        <div class="fx-head">
          <div class="fx-head-main">
            <div class="fx-org">HIGHRICH COMMUNITY REVIVAL SOCIETY</div>
            <div class="fx-meta"><b>Registered Society, Thrissur &nbsp;•&nbsp; www.hcrs.in &nbsp;•&nbsp; Member Statement – Facilitation Record</b><br/>Prepared by HCRS for verification by Highrich Online Shoppe Pvt. Ltd. against its own records</div>
            <div class="fx-title">MEMBER STATEMENT &amp; VERIFICATION FORM</div>
          </div>
          <div class="fx-head-date">
            <div class="fx-label">STATEMENT DATE</div>
            <div class="fx-datebox">${stmtDateText}</div>
            <div class="fx-page-no">PAGE ${pageNum}/${totalPages}${tokenDisplay !== 'N/A' ? ' &nbsp;•&nbsp; TOKEN ' + fxEsc(tokenDisplay) : ''}</div>
          </div>
        </div>
        <div class="fx-to">TO: THE MANAGEMENT OF HIGHRICH ONLINE SHOPPE PVT. LTD.</div>
        ${familyLine}

        <div class="fx-sec fx-sec-blue">1. CUSTOMER INFORMATION</div>
        <div class="fx-card fx-card-cyan fx-info">
          <div class="fx-info-left">
            <div class="fx-label">CUSTOMER / DECLARANT NAME:</div>
            <div class="fx-lines fx-lines-1">${nameText}</div>
            <div class="fx-label">DISTRICT &amp; ASSEMBLY CONSTITUENCY:</div>
            <div class="fx-lines fx-lines-1">${distText}</div>
            <div class="fx-label">FULL RESIDENTIAL ADDRESS:</div>
            <div class="fx-lines fx-lines-2">${addrText}</div>
          </div>
          <div class="fx-info-right">
            <div class="fx-label">REGISTERED MOBILE NUMBER</div>
            ${fxBoxes(mobileDigits, 10)}
            <div class="fx-label">CUSTOMER PAN CARD NUMBER</div>
            ${fxBoxes(panChars, 10)}
            <div class="fx-label">CUSTOMER ID / HR ID / MEMBER ID</div>
            ${hrIdHtml}
            <div class="fx-label">JOINING DATE</div>
            ${fxBoxes(joinParts.join(''), 8, { gapAfter: [1, 3] })}
            <div class="fx-hint">DD &nbsp;&nbsp;MM &nbsp;&nbsp;&nbsp;YYYY</div>
          </div>
        </div>

        <div class="fx-sec fx-sec-teal">2. FINANCIAL STATEMENT – AMOUNT RECEIVED IN THE COURSE OF BUSINESS<br/><span>FOR SUPPLY OF GOODS &amp; PROVISION OF SERVICES</span></div>
        <div class="fx-orange-rule"></div>
        <div class="fx-amount fx-amount-blue"><div class="fx-amount-label">CONSIGNMENT ADVANCE PAID (₹)</div><div class="fx-rs">₹</div>${fxBoxes(fxAmount(paidVal), 10, { align: 'right', size: 'lg' })}</div>
        <div class="fx-amount fx-amount-teal"><div class="fx-amount-label">AMOUNT RECEIVED (₹)</div><div class="fx-rs">₹</div>${fxBoxes(fxAmount(receivedVal), 10, { align: 'right', size: 'lg' })}</div>
        <div class="fx-amount fx-amount-orange"><div class="fx-amount-label">BALANCE AMOUNT (₹)${pendingBalance < 0 ? ' <span style="font-size: 11px; color: #0f172a;">— ബാക്കി ഇല്ല / No balance</span>' : ''}</div><div class="fx-rs">₹</div>${fxBoxes(fxAmount(pendingBalance), 10, { align: 'right', size: 'lg' })}</div>

        <div class="fx-sec fx-sec-blue" style="margin-top: 8px;">3. CUSTOMER DECLARATION &amp; CONFIRMATION</div>
        <div class="fx-card fx-card-teal fx-decl">
          <p>I acknowledge that data pertaining to the advance paid by me to HIGHRICH ONLINE SHOPPE PVT. LTD are not readily available with the company as on date due to the pending litigation. In order to ascertain the true facts and figures, I am furnishing the data available with me. I hereby certify and declare that the financial figures and particulars stated in this statement are true, accurate, and correct to the best of my knowledge and records maintained by me. The Advance paid, the amount received, and the final net balance stated herein are subject to verification and final reconciliation with the official corporate books of accounts and bank reconciliation exercise of HIGHRICH ONLINE SHOPPE PVT. LTD. As the matter is presently pending before the Hon’ble Court, this statement is submitted to record my financial entitlement accurately, so that it may be used, as and when required and in accordance with the progress of the proceedings, to receive the same, whether from the Company or from the Competent Authority, subject to verification and reconciliation by the Company and the orders of the Hon’ble Court / Competent Authority. I also affirm and submit that this form is submitted out of my free will and consent. I understand that the action arising out of the verification form is subject to verification and pending litigation in various Forums & Courts of Law.</p>
          <div class="fx-decl-foot">
            <div class="fx-decl-left">
              <div class="fx-confirm">${cvTick(true)} <span>CONDITIONS CONFIRMED &amp; VERIFIED</span></div>
              <div class="fx-consent" style="font-size: 8.5px; font-weight: 700; color: #334155; margin-top: 2px;">${consentLine}</div>
              <div class="fx-datepl"><span class="fx-label">DATE:</span> <b>${stmtParts[0] ? stmtDateText : 'DD &nbsp;/&nbsp; MM &nbsp;/&nbsp; YYYY'}</b> <span class="fx-label" style="margin-left: 18px;">PLACE:</span> <span class="fx-underline">${placeText}</span></div>
            </div>
            <div class="fx-decl-sig">
              <div class="fx-label">CUSTOMER / DECLARANT SIGNATURE</div>
              <div class="fx-sigline"><span></span></div>
              <div style="font-size: 8.5px; font-weight: 700; color: #334155; text-align: right; margin-top: 2px;">(${nameText || 'Name'})</div>
            </div>
          </div>
        </div>

        <div class="fx-sec fx-sec-navy" style="margin-top: 8px;">4. HIGHRICH ONLINE SHOPPE PVT. LTD. — OFFICIAL ACCOUNTS VERIFICATION RECORD</div>
        <div class="fx-card fx-card-navy fx-verify">
          <div class="fx-orange-bar"></div>
          <div class="fx-vgrid">
            <div class="fx-vrow"><span class="fx-label">1. ADVANCE AMOUNT:</span>${fxBoxes(cvNum(cv?.advanceAmount), 10, { align: 'right', size: 'sm' })}</div>
            <div class="fx-vrow"><span class="fx-label">3. BALANCE AS PER COMPANY RECORDS:</span>${fxBoxes(cvNum(cv?.finalNetBalance), 10, { align: 'right', size: 'sm' })}</div>
            <div class="fx-vrow"><span class="fx-label">2. VERIFIED AMOUNT RECEIVED:</span>${fxBoxes(cvNum(cv?.returnReceived), 10, { align: 'right', size: 'sm' })}</div>
            <div class="fx-vrow"><span class="fx-label">4. VERIFICATION REF:</span>${fxBoxes(cv && cv.bankRef ? String(cv.bankRef) : '', 12, { size: 'sm' })}</div>
          </div>
          <div class="fx-checks">
            <span>${cvTick(cvOn)} RECORDS VERIFIED</span>
            <span>${cvTick(cvOn)} ACCOUNTS RECONCILED</span>
            <span>${cvTick(cvOn)} VERIFIED WITH COMPANY RECORDS</span>
          </div>
          <div style="font-size: 8.5px; font-weight: 700; color: #1e293b; margin: 4px 0 2px; font-style: italic;">${fxEsc(VERIFICATION_NOTE)}</div>
          <div class="fx-sigs">
            <div class="fx-sigbox fx-sigbox-blue">
              <div class="fx-sig-title">AUDITED &amp; RECONCILED BY</div>
              <div class="fx-sig-line"><span class="fx-sig-k">Verification Officer:</span><span class="fx-sig-v">${cv && cv.officerName ? cvEsc(cv.officerName) : ''}</span></div>
              <div class="fx-sig-line"><span class="fx-sig-k">Signature:</span><span class="fx-sig-v"></span></div>
              <div class="fx-sig-date">Audit Date: &nbsp;${auditText}</div>
            </div>
            <div class="fx-sigbox fx-sigbox-teal">
              <div class="fx-sig-title">FOR HIGHRICH ONLINE SHOPPE PVT. LTD.</div>
              <div class="fx-seal">OFFICIAL CORPORATE SEAL &amp; SIGNATURE</div>
              <div class="fx-auth">AUTHORIZED SIGNATORY</div>
            </div>
          </div>
        </div>
        <div style="font-size: 7.5px; color: #334155; margin-top: 3px; line-height: 1.25; text-align: center;">
          Any amount, if paid, shall be paid only to the member's own bank account. &nbsp;•&nbsp; Not an application for payment. A record of the member's amounts, prepared by HCRS with the member's consent, to be used as proof at any stage, depending on the course and outcome of the pending proceedings. Creates no new liability.
        </div>
      </div>
    </div>
  `;
};

/**
 * Render 1 Full Admin Page for a Claim (Customer / Admin Print)
 * INCLUDES: All customer details, Combo, Future Preference, Hardship, Priority Category, Notes.
 */
export const renderPersonFullAdminClaimPage = (
  claim: any,
  userProf: any,
  pageNum: number = 1,
  totalPages: number = 1
): string => {
  const isSelf = !claim.relation || claim.relation === 'Self';

  const ownDist = claim.userDistrict || claim.district;
  const mainDist = userProf?.district || userProf?.userDistrict;
  const distCode = ownDist || mainDist;
  const districtObj = DISTRICTS.find(d => d.code === distCode);
  const districtName = districtObj?.name || (distCode ? geoDistrictName(distCode) : '') || 'Kerala';

  const ownConsti = claim.userConstituency || claim.constituency;
  const mainConsti = userProf?.assemblyConstituency || userProf?.constituency;
  const asslyNameRaw = ownConsti || mainConsti || '';
  const asslyName = asslyNameRaw ? (normalizeConstituency(asslyNameRaw, distCode) || asslyNameRaw) : 'N/A';

  // Residential address: must come from claimant address or synced main claimant address only.
  // Never use HCRS text or membership status.
  const ownAddress = sanitizeMemberAddress(claim.residentialAddress || claim.userAddress || claim.houseName || claim.address);
  const mainAddress = sanitizeMemberAddress(userProf?.residentialAddress || userProf?.userAddress || userProf?.houseName || userProf?.address);
  const addressStr = ownAddress || mainAddress || '';

  const ownPO = claim.postOffice || claim.po;
  const mainPO = userProf?.postOffice || userProf?.po;
  const postOfficeStr = (ownPO || mainPO || '').toString().trim();

  const ownPin = claim.pincode || claim.pin || claim.postalCode;
  const mainPin = userProf?.pincode || userProf?.pin || userProf?.postalCode;
  const pinStr = String(ownPin || mainPin || '').replace(/\D/g, '').slice(0, 6);

  let fullAddress = addressStr;
  if (fullAddress) {
    if (postOfficeStr && !fullAddress.toLowerCase().includes(postOfficeStr.toLowerCase())) {
      fullAddress += `, P.O. ${postOfficeStr}`;
    }
    if (pinStr && !fullAddress.includes(pinStr)) {
      fullAddress += `, PIN: ${pinStr}`;
    }
  } else {
    fullAddress = 'Not provided by customer';
  }

  const tokenDisplay = claim.tokenNo ?? claim.serialNo ?? 'N/A';
  const dateStr = formatClaimDateTime(claim.createdAt);
  const memberName = claim.userName || claim.claimantName || claim.name || claim.spouseName || claim.parentName || claim.childName || claim.selfName || (isSelf ? userProf?.name : '') || 'N/A';
  const individualMobile = claim.individualMobile || (claim.memberMobile && claim.memberMobile !== claim.userMobile ? claim.memberMobile : '');
  const primaryMobile = claim.userMobile || userProf?.mobile || '';
  const mobileStr = (individualMobile && individualMobile !== primaryMobile)
    ? `${individualMobile} (Primary: ${primaryMobile})`
    : (individualMobile || primaryMobile || 'N/A');
  const membershipIdStr = claim.membershipId || userProf?.membershipId || 'PENDING';
  const panStr = (claim.panNumber || claim.pan || (isSelf ? (userProf?.panNumber || userProf?.pan || '') : '')).toString().trim() || 'N/A';

  const relStr = (claim.relation || '').toLowerCase();
  const isSpouse = relStr === 'spouse' || relStr === 'wife' || relStr === 'husband';
  const isParent = relStr === 'parent' || relStr === 'mother' || relStr === 'father';
  const isChild = relStr === 'child' || relStr === 'son' || relStr === 'daughter';

  const joiningDateRaw = claim.joiningDate ||
    claim.customerJoiningDate ||
    (isSelf ? claim.selfJoiningDate : (
      isSpouse ? claim.spouseJoiningDate :
      isParent ? claim.parentJoiningDate :
      isChild ? claim.childJoiningDate : ''
    )) ||
    userProf?.joiningDate ||
    '';
  const joiningDateRaw2 = validJoiningDate(joiningDateRaw);
  const joiningDateStr = joiningDateRaw2 ? formatClaimDateOnly(joiningDateRaw2) : 'നൽകിയിട്ടില്ല (Not provided)';

  const adminPaid = Number(claim.totalPaid) || 0;
  const adminReceived = Number(claim.totalReceived) || 0;
  const adminPending = adminPaid - adminReceived;

  const priorityLabel = coerceKey(claim.priorityStatus) || 'GENERAL';
  const priorityBg = priorityLabel === 'EMERGENCY RED' ? '#dc2626' :
                     priorityLabel === 'RED' ? '#ef4444' :
                     priorityLabel === 'ORANGE' ? '#f97316' : '#16a34a';

  const prefDetail = getFuturePreferenceDetail(claim.futurePreference);
  const hardshipList = getHardshipList(claim.hardshipStatus);

  return `
    <div class="page-container">
      <div>
        <!-- Header Table -->
        <table class="header-table">
          <tr>
            <td style="vertical-align: top;">
              <div class="org-title">HIGHRICH COMMUNITY REVIVAL SOCIETY</div>
              <div class="org-sub-meta">
                <span>Registered Society, Thrissur</span> • 
                <span style="font-weight: 800; color: #003366;">www.hcrs.in</span> • 
                <span>HCRS internal record – member statement &amp; follow-up details</span>
              </div>
              <div class="doc-tag" style="background: #003366; margin-top: 4px;">MEMBER STATEMENT – HCRS INTERNAL RECORD</div>
            </td>
            <td style="vertical-align: top; text-align: right; width: 195px;">
              <div style="font-size: 8px; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: 0.3px;">ADMIN REF</div>
              <div style="font-size: 15px; font-weight: 900; color: #7e22ce; font-family: monospace;">#${tokenDisplay}</div>
              <div style="font-size: 8px; color: #64748b; margin-top: 2px;">Registered: ${dateStr}</div>
              <div style="margin-top: 2px; display: inline-block; background: ${priorityBg}; color: #ffffff; font-size: 8.5px; font-weight: 900; padding: 2px 7px; border-radius: 4px; letter-spacing: 0.35px;">
                ${priorityLabel} • PAGE ${pageNum}/${totalPages}
              </div>
            </td>
          </tr>
        </table>

        <!-- Target Authority / Management Line (Cleanly positioned below divider) -->
        <div style="font-size: 8.5px; color: #003366; font-weight: 800; margin-top: 4px; margin-bottom: 6px; padding: 3px 8px; background: #f8fafc; border-left: 2px solid #003366; border-radius: 3px; line-height: 1.4;">
          FOR HCRS COMMITTEE USE • Prepared by HCRS from the member's statement, for follow-up and for verification by Highrich Online Shoppe Pvt. Ltd. against its own records
        </div>

        <!-- Member & Administrative Profile -->
        <!-- 1. Member Profile & Relationship -->
        <div class="section-heading">1. Member Profile & Relationship</div>
        <div class="meta-box" style="padding: 9px 12px;">
          <div class="grid-3" style="gap: 6px 14px;">
            <div>
              <span class="meta-label">Member Name</span>
              <span class="meta-val" style="font-size: 12px; color: #003366;">${memberName}</span>
            </div>
            <div>
              <span class="meta-label">Relationship in Combo</span>
              <span class="meta-val" style="color: #be185d; font-size: 11.5px;">${relationLabelOf(claim, 'en')}</span>
            </div>
            <div>
              <span class="meta-label">Mobile Number</span>
              <span class="meta-val font-mono" style="font-size: 12px;">${mobileStr}</span>
            </div>
            <div>
              <span class="meta-label">Membership ID & Status</span>
              <span class="meta-val font-mono" style="color: #7e22ce; font-size: 11.5px;">${membershipIdStr} • ${(userProf?.status || 'Active').toUpperCase()}</span>
            </div>
            <div>
              <span class="meta-label">Customer ID</span>
              <span class="meta-val font-mono" style="color: #003366; font-size: 12px;">${claimHighrichIds(claim).join(', ') || 'Not provided'}</span>
            </div>
            <div>
              <span class="meta-label">PAN Card Number</span>
              <span class="meta-val font-mono" style="font-size: 12px;">${panStr}</span>
            </div>
            <div>
              <span class="meta-label">Joining Date</span>
              <span class="meta-val font-mono" style="font-size: 11.5px; color: #003366;">${joiningDateStr}</span>
            </div>
            <div style="grid-column: span 2;">
              <span class="meta-label">District & Assembly</span>
              <span class="meta-val">${districtName} (${asslyName})</span>
            </div>
            <div style="grid-column: span 3;">
              <span class="meta-label">Full Address</span>
              <span class="meta-val" style="font-size: 10.5px; line-height: 1.4;">${fullAddress}</span>
            </div>
          </div>
        </div>

        <!-- Financial Summary -->
        <div class="section-heading">2. HIGHRICH ONLINE SHOPPE Pvt. Ltd. Consignment Advance Financials</div>
        <table class="claim-table">
          <thead>
            <tr>
              <th style="width: 37%;">Category / Head</th>
              <th style="text-align: right; width: 21%;">Consignment Advance Paid (₹)</th>
              <th style="text-align: right; width: 21%;">Amount Received (₹)</th>
              <th style="text-align: right; width: 21%;">Balance as stated (₹)</th>
            </tr>
          </thead>
          <tbody>
            ${!claim.noBreakup && claim.categoryDetails && Object.keys(claim.categoryDetails).length > 0 ? (
              Object.entries(claim.categoryDetails).map(([catKey, details]: [string, any]) => `
                <tr>
                  <td style="font-weight: 800; font-size: 11.5px;">${getCategoryLabel(catKey)}</td>
                  <td style="text-align: right; font-family: monospace; font-weight: 700; font-size: 12px;">₹${fmtNum(details.paid)}</td>
                  <td style="text-align: right; font-family: monospace; font-weight: 700; color: #16a34a; font-size: 12px;">₹${fmtNum(details.received)}</td>
                  <td style="text-align: right; font-family: monospace; font-weight: 900; color: #7e22ce; font-size: 12.5px;">₹${((Number(details.paid) || 0) - (Number(details.received) || 0)).toLocaleString('en-IN')}</td>
                </tr>
              `).join('')
            ) : (
              `
                <tr>
                  <td style="font-weight: 800; font-size: 11.5px;">Consignment Advance${claim.categories && formatClaimCategories(claim.categories) ? ` (${formatClaimCategories(claim.categories)})` : ''}</td>
                  <td style="text-align: right; font-family: monospace; font-weight: 700; font-size: 12px;">₹${adminPaid.toLocaleString('en-IN')}</td>
                  <td style="text-align: right; font-family: monospace; font-weight: 700; color: #16a34a; font-size: 12px;">₹${adminReceived.toLocaleString('en-IN')}</td>
                  <td style="text-align: right; font-family: monospace; font-weight: 900; color: #7e22ce; font-size: 12.5px;">₹${adminPending.toLocaleString('en-IN')}</td>
                </tr>
              `
            )}
            <tr class="total-row">
              <td style="font-size: 12px;">BALANCE AS STATED BY MEMBER</td>
              <td style="text-align: right; font-family: monospace; font-size: 12px;">₹${adminPaid.toLocaleString('en-IN')}</td>
              <td style="text-align: right; font-family: monospace; color: #16a34a; font-size: 12px;">₹${adminReceived.toLocaleString('en-IN')}</td>
              <td style="text-align: right; font-family: monospace; color: #7e22ce; font-size: 13.5px; font-weight: 900;">₹${adminPending.toLocaleString('en-IN')}</td>
            </tr>
          </tbody>
        </table>

        <!-- Admin Specific Fields: Priority, Hardship, Future Preference -->
        <div class="section-heading">3. Administrative Assessment Details (അഡ്മിൻ അസസ്സ്മെന്റ് വിവരങ്ങൾ)</div>
        <div class="meta-box" style="border-color: #cbd5e1; background: #fffdf5; padding: 10px 14px;">
          <div style="display: flex; flex-direction: column; gap: 8px;">
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
              <div>
                <span class="meta-label">Priority Status & Category</span>
                <span class="meta-val" style="color: ${priorityBg}; font-size: 11.5px; font-weight: 900;">
                  ${priorityLabel} ${claim.isEmergency ? '• EMERGENCY PRIORITY VERIFIED' : ''}
                </span>
              </div>
              <div>
                <span class="meta-label">Verified / Handled By</span>
                <span class="meta-val" style="font-size: 11px;">${userProf?.registeredByName || userProf?.certAdminName || 'Portal Direct Submission'}</span>
              </div>
            </div>

            <!-- All Selected Hardship & Crisis Factors with Full Details -->
            <div style="border-top: 1px dashed #cbd5e1; padding-top: 6px;">
              <span class="meta-label" style="margin-bottom: 4px; display: block;">
                Selected Hardship & Crisis Factors (അപേക്ഷകൻ തിരഞ്ഞെടുത്ത പ്രതിസന്ധികൾ):
              </span>
              ${hardshipList.length > 0 ? `
                <div style="display: flex; flex-direction: column; gap: 4px;">
                  ${hardshipList.map(h => `
                    <div style="display: flex; align-items: flex-start; gap: 6px; background: ${h.isEmergency ? '#fef2f2' : '#f8fafc'}; border: 1px solid ${h.isEmergency ? '#fecaca' : '#e2e8f0'}; border-radius: 6px; padding: 4px 8px;">
                      <span style="font-size: 12px; line-height: 1;">${h.icon}</span>
                      <div style="font-size: 10px; line-height: 1.35;">
                        <span style="font-weight: 800; color: ${h.isEmergency ? '#b91c1c' : '#334155'};">${h.fullMl}</span>
                        <span style="color: #64748b; font-weight: 600; display: block; font-size: 9px;">(${h.fullEn})</span>
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : `
                <div style="font-size: 10px; color: #64748b; font-style: italic;">Not provided by customer (കസ്റ്റമർ രേഖപ്പെടുത്തിയിട്ടില്ല)</div>
              `}
            </div>

            <!-- Future Preference with Full Detail -->
            <div style="border-top: 1px dashed #cbd5e1; padding-top: 6px;">
              <span class="meta-label" style="margin-bottom: 3px; display: block;">Future Preference (ഭാവിയിലെ തീരുമാനം):</span>
              ${claim.futurePreference ? `
                <div style="font-size: 10.5px; font-weight: 700; color: #003366; line-height: 1.4; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 5px; padding: 5px 9px;">
                  ${prefDetail.ml}
                  <div style="font-size: 9.5px; color: #166534; font-weight: 600;">(${prefDetail.en})</div>
                </div>
              ` : `
                <div style="font-size: 10px; color: #64748b; font-style: italic;">Not provided by customer (കസ്റ്റമർ രേഖപ്പെടുത്തിയിട്ടില്ല)</div>
              `}
            </div>
          </div>
        </div>

        ${claim.notes ? `
          <div class="section-heading">4. Notes & Remarks</div>
          <div class="meta-box" style="padding: 8px 12px;">
            <span class="meta-val" style="font-size: 10px; color: #334155;">${claim.notes}</span>
          </div>
        ` : ''}
      </div>

      <!-- Signatures Grid -->
      <div class="signatures-grid-3">
        <div class="sig-box">
          <div class="sig-title-main">1. CLAIMANT / DECLARANT</div>
          <div class="sig-space" style="display:flex; flex-direction:column; justify-content:center; align-items:center; margin: 8px 0;">
            <span style="font-size:8.5px; color:#059669; font-weight:900; background:#ecfdf5; border: 1px solid #a7f3d0; padding: 3px 8px; border-radius:4px;">✓ CONDITIONS CONFIRMED</span>
            <span style="font-size:7.5px; color:#64748b; font-weight:700; margin-top:3px;">${dateStr}</span>
          </div>
          <div style="border-top: 1.2px dotted #003366; padding-top: 4px;">
            <div class="sig-line" style="font-size: 10px; border-top: none;">${memberName}</div>
            <div class="sig-sub">(Declaration Confirmed by Declarant)</div>
          </div>
        </div>
        <div class="sig-box">
          <div class="sig-title-main">2. VERIFYING OFFICER (ACCOUNTS)</div>
          <div class="sig-space" style="margin: 8px 0; font-size: 8px; color: #64748b; text-align: left; line-height: 1.6;">
            <div>Verification: __________________</div>
            <div>Date: _____ / _____ / 202___</div>
          </div>
          <div style="border-top: 1.2px solid #003366; padding-top: 4px;">
            <div class="sig-line" style="font-size: 9px; border-top: none;">INTERNAL AUDIT & ACCOUNTS</div>
            <div class="sig-sub">Authorized Verification Officer</div>
          </div>
        </div>
        <div class="sig-box">
          <div class="sig-title-main">3. LEGAL COUNSEL / COMPANY SIGNATORY</div>
          <div class="sig-space" style="margin: 8px 0; font-size: 8px; font-weight: 800; color: #64748b;">
            OFFICIAL CORPORATE SEAL
          </div>
          <div style="border-top: 1.2px solid #003366; padding-top: 4px;">
            <div class="sig-line" style="font-size: 9px; border-top: none;">AUTHORIZED SIGNATORY</div>
            <div class="sig-sub">For HIGHRICH ONLINE SHOPPE Pvt. Ltd.</div>
          </div>
        </div>
      </div>
    </div>
  `;
};


/**
 * Print / view target shown as a full-screen layer INSIDE the same page (iframe),
 * instead of window.open('', '_blank'). New blank windows show an empty "about:blank"
 * page in Android in-app browsers / Firefox. The layer keeps the form's own toolbar
 * (Print / WhatsApp / Close), so the "view" (eye) button still shows the real form and
 * it stays on screen after the print dialog closes (screenshots still possible).
 */
export const openPrintTarget = (): Window | null => {
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:#e2e8f0;display:flex;flex-direction:column;';
  const frame = document.createElement('iframe');
  frame.style.cssText = 'flex:1;width:100%;height:100%;border:0;background:#ffffff;';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.style.cssText = 'position:absolute;bottom:16px;right:16px;z-index:2147483647;width:40px;height:40px;border-radius:9999px;border:0;background:#ef4444;color:#fff;font-size:20px;font-weight:900;box-shadow:0 4px 12px rgba(0,0,0,.25);cursor:pointer;';
  overlay.appendChild(frame);
  overlay.appendChild(closeBtn);
  document.body.appendChild(overlay);
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  const remove = () => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    document.body.style.overflow = prevOverflow;
  };
  closeBtn.onclick = remove;
  const w = frame.contentWindow;
  if (!w) { remove(); return null; }
  // The form's own "Close" button calls window.close(); inside the layer that must close the layer.
  const patchClose = () => { try { (frame.contentWindow as any).close = remove; } catch { /* ignore */ } };
  patchClose();
  frame.addEventListener('load', patchClose);
  setTimeout(patchClose, 300);
  setTimeout(patchClose, 1500);
  return w;
};

/**
 * Print Court Claim Report (Single person or individual claim)
 */
export const printCourtClaimReport = (claim: any, memberProfile?: any) => {
  if (!claim) return;
  const tokenDisplay = claim.tokenNo ?? claim.serialNo ?? 'N/A';
  const name = claim.userName || claim.claimantName || claim.name || claim.spouseName || claim.parentName || claim.childName || (claim.relation === 'Self' ? memberProfile?.name : '') || memberProfile?.name || 'Member';

  const printWin = openPrintTarget();
  if (!printWin) {
    alert('Please allow popups to print the report.');
    return;
  }

  printWin.document.write(`
    <!DOCTYPE html>
    <html lang="ml">
      <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes">
        <title>Consignment Advance Statement - ${name}</title>
        <style>
          ${getCourtReportBaseStyles()}
          html, body {
            margin: 0;
            padding: 0;
            background: #f1f5f9;
            width: 100%;
            overflow-x: hidden;
          }
          .page-scaler-wrapper {
            width: 100%;
            display: flex;
            justify-content: center;
            align-items: flex-start;
            box-sizing: border-box;
            margin: 0 0 16px 0;
            padding: 8px 0;
          }
          .page-container {
            width: 760px;
            min-width: 760px;
            box-shadow: 0 4px 20px -2px rgba(0, 0, 0, 0.1), 0 2px 6px -1px rgba(0, 0, 0, 0.06);
            border: 1.5px solid #cbd5e1;
            background: #ffffff;
            margin: 0 auto;
            transform-origin: top center;
            flex-shrink: 0;
          }
          @media print {
            html, body {
              padding: 0 !important;
              background: #ffffff !important;
              overflow: visible !important;
            }
            .page-scaler-wrapper {
              display: block !important;
              height: auto !important;
              margin: 0 !important;
              padding: 0 !important;
            }
            .page-container {
              width: 100% !important;
              min-width: 0 !important;
              transform: none !important;
              box-shadow: none !important;
              border: none !important;
              margin: 0 !important;
              max-width: 100% !important;
            }
          }
        </style>
      </head>
      <body>
        <div class="no-print screen-toolbar">
          <div class="toolbar-title">
            <strong>Member Statement & Verification Form</strong>
            <span>Official Record • ${name}</span>
          </div>
          <div class="toolbar-actions">
            <button onclick="window.print()" class="btn-print">🖨️ പ്രിന്റ് / സേവ് PDF (Print / Save as PDF)</button>
            <button onclick="shareViaWeb()" class="btn-share">📲 വാട്സാപ്പ് / ഷെയർ (WhatsApp)</button>
            <button onclick="window.close()" class="btn-close">✕ ക്ലോസ് (Close)</button>
          </div>
        </div>
        <div class="watermark">MEMBER FINANCIAL REGISTRY</div>
        <div class="page-scaler-wrapper">
          ${renderPersonCourtClaimPage(claim, memberProfile, 1, 1)}
        </div>

        <script>
          function shareViaWeb() {
            var text = "HIGHRICH ONLINE SHOPPE Pvt. Ltd. - Consignment Advance Financial Statement\\n" +
                       "Name: ${name}\\n" +
                       "Consignment Advance Paid: ₹${fmtNum(claim.totalPaid)}\\n" +
                       "Balance as stated: ₹${fmtNum(claim.totalPending)}\\n" +
                       "To: Company Management & Legal Counsels / Hon'ble Court";
            if (navigator.share) {
              navigator.share({
                title: "Consignment Advance Statement - ${name}",
                text: text,
                url: window.location.href
              }).catch(function(e){});
            } else {
              var waUrl = "https://api.whatsapp.com/send?text=" + encodeURIComponent(text);
              window.open(waUrl, '_blank');
            }
          }

          function autoFitDocument() {
            var baseWidth = 760;
            var clientWidth = document.documentElement.clientWidth || window.innerWidth;
            var wrappers = document.querySelectorAll('.page-scaler-wrapper');
            var pages = document.querySelectorAll('.page-container');
            
            if (clientWidth < 776) {
              var padding = 12;
              var availableWidth = Math.max(280, clientWidth - padding);
              var scale = Math.min(1, availableWidth / baseWidth);
              
              for (var i = 0; i < wrappers.length; i++) {
                var wrapper = wrappers[i];
                var page = pages[i];
                if (!page || !wrapper) continue;
                
                page.style.transform = 'scale(' + scale + ')';
                page.style.transformOrigin = 'top center';
                var pageHeight = page.offsetHeight || 1080;
                var scaledHeight = pageHeight * scale;
                wrapper.style.height = (scaledHeight + 10) + 'px';
              }
            } else {
              for (var i = 0; i < wrappers.length; i++) {
                var wrapper = wrappers[i];
                var page = pages[i];
                if (!page || !wrapper) continue;
                
                page.style.transform = 'none';
                wrapper.style.height = 'auto';
              }
            }
          }
          window.addEventListener('load', autoFitDocument);
          window.addEventListener('resize', autoFitDocument);
          if (document.readyState === 'complete' || document.readyState === 'interactive') {
            autoFitDocument();
            setTimeout(autoFitDocument, 50);
            setTimeout(autoFitDocument, 200);
          } else {
            document.addEventListener('DOMContentLoaded', autoFitDocument);
          }

          // Auto-prompt print after DOM renders
          window.addEventListener('DOMContentLoaded', function() {
            setTimeout(function() {
              window.print();
            }, 450);
          });
        </script>
      </body>
    </html>
  `);
  printWin.document.close();
};

/**
 * Get Court Combo Report Complete HTML string for direct in-app preview iframe / modal
 */
export const getCourtComboHtml = (primaryMember: any, memberClaims: any[]): string => {
  if (!memberClaims || memberClaims.length === 0) return '';
  const uniqueMap = new Map<string, any>();
  for (const c of memberClaims) {
    const key = c.id || `${c.userMobile || ''}_${c.userName || ''}_${c.highrichId || ''}_${c.relation || ''}_${c.childSlot || ''}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, c);
    }
  }
  // v5 order: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2
  const cleanClaims = Array.from(uniqueMap.values()).sort((a: any, b: any) => familyOrder(a) - familyOrder(b));
  const totalCount = cleanClaims.length;

  return `<!DOCTYPE html>
<html lang="ml">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes">
    <style>
      ${getCourtReportBaseStyles()}
      *, *:before, *:after {
        box-sizing: border-box;
      }
      html, body {
        margin: 0;
        padding: 0;
        background: #f1f5f9;
        width: 100%;
        overflow-x: hidden;
      }
      .page-scaler-wrapper {
        width: 100%;
        max-width: 100%;
        display: flex;
        justify-content: center;
        align-items: flex-start;
        box-sizing: border-box;
        margin: 0 0 16px 0;
        padding: 8px 0;
        overflow: hidden;
      }
      .page-container {
        width: 760px;
        min-width: 760px;
        box-shadow: 0 4px 20px -2px rgba(0, 0, 0, 0.1), 0 2px 6px -1px rgba(0, 0, 0, 0.06);
        border: 1.5px solid #cbd5e1;
        background: #ffffff;
        margin: 0 auto;
        transform-origin: top center;
        flex-shrink: 0;
      }
      @media print {
        html, body {
          padding: 0 !important;
          background: #ffffff !important;
          overflow: visible !important;
        }
        .page-scaler-wrapper {
          display: block !important;
          height: auto !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: visible !important;
        }
        .page-container {
          width: 100% !important;
          min-width: 0 !important;
          transform: none !important;
          box-shadow: none !important;
          border: none !important;
          margin: 0 !important;
          max-width: 100% !important;
        }
      }
    </style>
  </head>
  <body>
    <div class="watermark">CONSIGNMENT ADVANCE STATEMENT</div>
    ${cleanClaims.map((claim, idx) => {
      return `<div class="page-scaler-wrapper">
        ${renderPersonCourtClaimPage(claim, primaryMember, idx + 1, totalCount)}
      </div>`;
    }).join('')}

    <script>
      function autoFitDocument() {
        var baseWidth = 760;
        var clientWidth = window.innerWidth || document.documentElement.clientWidth || document.body.clientWidth || 360;
        var wrappers = document.querySelectorAll('.page-scaler-wrapper');
        var pages = document.querySelectorAll('.page-container');
        
        if (clientWidth < 776) {
          var padding = 4;
          var availableWidth = Math.max(280, clientWidth - padding);
          var scale = Math.min(1, availableWidth / baseWidth);
          
          for (var i = 0; i < wrappers.length; i++) {
            var wrapper = wrappers[i];
            var page = pages[i];
            if (!page || !wrapper) continue;
            
            page.style.transform = 'scale(' + scale + ')';
            page.style.transformOrigin = 'top center';
            var pageHeight = page.offsetHeight || 1080;
            var scaledHeight = pageHeight * scale;
            wrapper.style.height = (scaledHeight + 8) + 'px';
            wrapper.style.overflow = 'hidden';
            wrapper.style.width = '100%';
            wrapper.style.display = 'flex';
            wrapper.style.justifyContent = 'center';
          }
        } else {
          for (var i = 0; i < wrappers.length; i++) {
            var wrapper = wrappers[i];
            var page = pages[i];
            if (!page || !wrapper) continue;
            
            page.style.transform = 'none';
            wrapper.style.height = 'auto';
            wrapper.style.overflow = 'visible';
          }
        }
      }
      window.addEventListener('load', autoFitDocument);
      window.addEventListener('resize', autoFitDocument);
      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        autoFitDocument();
        setTimeout(autoFitDocument, 50);
        setTimeout(autoFitDocument, 200);
      } else {
        document.addEventListener('DOMContentLoaded', autoFitDocument);
      }
    </script>
  </body>
</html>`;
};

/**
 * Get Single Court Claim Report Complete HTML string for direct in-app preview
 */
export const getSingleCourtClaimHtml = (primaryMember: any, claim: any, pageNum: number = 1, totalPages: number = 1): string => {
  if (!claim) return '';
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes">
    <style>
      ${getCourtReportBaseStyles()}
      *, *:before, *:after {
        box-sizing: border-box;
      }
      html, body {
        margin: 0;
        padding: 0;
        background: #f1f5f9;
        width: 100%;
        overflow-x: hidden;
      }
      .page-scaler-wrapper {
        width: 100%;
        max-width: 100%;
        display: flex;
        justify-content: center;
        align-items: flex-start;
        box-sizing: border-box;
        margin: 0 0 16px 0;
        padding: 8px 0;
        overflow: hidden;
      }
      .page-container {
        width: 760px;
        min-width: 760px;
        box-shadow: 0 4px 20px -2px rgba(0, 0, 0, 0.1), 0 2px 6px -1px rgba(0, 0, 0, 0.06);
        border: 1.5px solid #cbd5e1;
        background: #ffffff;
        margin: 0 auto;
        transform-origin: top center;
        flex-shrink: 0;
      }
      @media print {
        html, body {
          padding: 0 !important;
          background: #ffffff !important;
          overflow: visible !important;
        }
        .page-scaler-wrapper {
          display: block !important;
          height: auto !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: visible !important;
        }
        .page-container {
          width: 100% !important;
          min-width: 0 !important;
          transform: none !important;
          box-shadow: none !important;
          border: none !important;
          margin: 0 !important;
          max-width: 100% !important;
        }
      }
    </style>
  </head>
  <body>
    <div class="watermark">CONSIGNMENT ADVANCE STATEMENT</div>
    <div class="page-scaler-wrapper">
      ${renderPersonCourtClaimPage(claim, primaryMember, pageNum, totalPages)}
    </div>

    <script>
      function autoFitDocument() {
        var baseWidth = 760;
        var clientWidth = window.innerWidth || document.documentElement.clientWidth || document.body.clientWidth || 360;
        var wrappers = document.querySelectorAll('.page-scaler-wrapper');
        var pages = document.querySelectorAll('.page-container');
        
        if (clientWidth < 776) {
          var padding = 4;
          var availableWidth = Math.max(280, clientWidth - padding);
          var scale = Math.min(1, availableWidth / baseWidth);
          
          for (var i = 0; i < wrappers.length; i++) {
            var wrapper = wrappers[i];
            var page = pages[i];
            if (!page || !wrapper) continue;
            
            page.style.transform = 'scale(' + scale + ')';
            page.style.transformOrigin = 'top center';
            var pageHeight = page.offsetHeight || 1080;
            var scaledHeight = pageHeight * scale;
            wrapper.style.height = (scaledHeight + 8) + 'px';
            wrapper.style.overflow = 'hidden';
            wrapper.style.width = '100%';
            wrapper.style.display = 'flex';
            wrapper.style.justifyContent = 'center';
          }
        } else {
          for (var i = 0; i < wrappers.length; i++) {
            var wrapper = wrappers[i];
            var page = pages[i];
            if (!page || !wrapper) continue;
            
            page.style.transform = 'none';
            wrapper.style.height = 'auto';
            wrapper.style.overflow = 'visible';
          }
        }
      }
      window.addEventListener('load', autoFitDocument);
      window.addEventListener('resize', autoFitDocument);
      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        autoFitDocument();
        setTimeout(autoFitDocument, 50);
        setTimeout(autoFitDocument, 200);
      } else {
        document.addEventListener('DOMContentLoaded', autoFitDocument);
      }
    </script>
  </body>
</html>`;
};

/**
 * Print Court Combo Report (All persons in a combo, exactly 1 A4 page per person)
 */
export const printCourtComboReport = (primaryMember: any, memberClaims: any[]) => {
  if (!memberClaims || memberClaims.length === 0) {
    alert('No records found to print.');
    return;
  }

  // Deduplicate
  const uniqueMap = new Map<string, any>();
  for (const c of memberClaims) {
    const key = c.id || `${c.userMobile || ''}_${c.userName || ''}_${c.highrichId || ''}_${c.relation || ''}_${c.childSlot || ''}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, c);
    }
  }
  // v5 order: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2
  const cleanClaims = Array.from(uniqueMap.values()).sort((a: any, b: any) => familyOrder(a) - familyOrder(b));
  const totalCount = cleanClaims.length;

  const printWin = openPrintTarget();
  if (!printWin) {
    alert('Please allow popups to print the report.');
    return;
  }

  const primeName = primaryMember?.name || cleanClaims[0]?.userName || 'Member';
  const firstToken = cleanClaims[0]?.tokenNo ?? cleanClaims[0]?.serialNo ?? 'COMBO';

  printWin.document.write(`
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes">
        <title>Consignment Advance Statement (${totalCount} Pages) - ${primeName}</title>
        <style>
          ${getCourtReportBaseStyles()}
          html, body {
            margin: 0;
            padding: 0;
            background: #f1f5f9;
            width: 100%;
            overflow-x: hidden;
          }
          .page-scaler-wrapper {
            width: 100%;
            display: flex;
            justify-content: center;
            align-items: flex-start;
            box-sizing: border-box;
            margin: 0 0 16px 0;
            padding: 8px 0;
          }
          .page-container {
            width: 760px;
            min-width: 760px;
            box-shadow: 0 4px 20px -2px rgba(0, 0, 0, 0.1), 0 2px 6px -1px rgba(0, 0, 0, 0.06);
            border: 1.5px solid #cbd5e1;
            background: #ffffff;
            margin: 0 auto;
            transform-origin: top center;
            flex-shrink: 0;
          }
          @media print {
            html, body {
              padding: 0 !important;
              background: #ffffff !important;
              overflow: visible !important;
            }
            .page-scaler-wrapper {
              display: block !important;
              height: auto !important;
              margin: 0 !important;
              padding: 0 !important;
            }
            .page-container {
              width: 100% !important;
              min-width: 0 !important;
              transform: none !important;
              box-shadow: none !important;
              border: none !important;
              margin: 0 !important;
              max-width: 100% !important;
            }
          }
        </style>
      </head>
      <body>
        <div class="no-print screen-toolbar">
          <div class="toolbar-title">
            <strong>Member Statement & Verification Form</strong>
            <span>Official Statement Record (${totalCount} Pages) • ${primeName}</span>
          </div>
          <div class="toolbar-actions">
            <button onclick="window.print()" class="btn-print">🖨️ Print / Save as PDF</button>
            <button onclick="shareViaWeb()" class="btn-share">📲 Share via WhatsApp</button>
            <button onclick="window.close()" class="btn-close">✕ Close</button>
          </div>
        </div>
        <div class="watermark">MEMBER FINANCIAL REGISTRY</div>
        ${cleanClaims.map((claim, idx) => {
          return `<div class="page-scaler-wrapper">
            ${renderPersonCourtClaimPage(claim, primaryMember, idx + 1, totalCount)}
          </div>`;
        }).join('')}

        <script>
          function shareViaWeb() {
            var text = "HIGHRICH ONLINE SHOPPE Pvt. Ltd. - Consignment Advance Financial Statement (${totalCount} Persons)\\n" +
                       "Primary Account Holder: ${primeName}\\n" +
                       "Total Statement Pages: ${totalCount}\\n" +
                       "To: Company Management & Legal Counsels / Hon'ble Court";
            if (navigator.share) {
              navigator.share({
                title: "Consignment Advance Statement - ${primeName}",
                text: text,
                url: window.location.href
              }).catch(function(e){});
            } else {
              var waUrl = "https://api.whatsapp.com/send?text=" + encodeURIComponent(text);
              window.open(waUrl, '_blank');
            }
          }

          function autoFitDocument() {
            var baseWidth = 760;
            var clientWidth = document.documentElement.clientWidth || window.innerWidth;
            var wrappers = document.querySelectorAll('.page-scaler-wrapper');
            var pages = document.querySelectorAll('.page-container');
            
            if (clientWidth < 776) {
              var padding = 12;
              var availableWidth = Math.max(280, clientWidth - padding);
              var scale = Math.min(1, availableWidth / baseWidth);
              
              for (var i = 0; i < wrappers.length; i++) {
                var wrapper = wrappers[i];
                var page = pages[i];
                if (!page || !wrapper) continue;
                
                page.style.transform = 'scale(' + scale + ')';
                page.style.transformOrigin = 'top center';
                var pageHeight = page.offsetHeight || 1080;
                var scaledHeight = pageHeight * scale;
                wrapper.style.height = (scaledHeight + 10) + 'px';
              }
            } else {
              for (var i = 0; i < wrappers.length; i++) {
                var wrapper = wrappers[i];
                var page = pages[i];
                if (!page || !wrapper) continue;
                
                page.style.transform = 'none';
                wrapper.style.height = 'auto';
              }
            }
          }
          window.addEventListener('load', autoFitDocument);
          window.addEventListener('resize', autoFitDocument);
          if (document.readyState === 'complete' || document.readyState === 'interactive') {
            autoFitDocument();
            setTimeout(autoFitDocument, 50);
            setTimeout(autoFitDocument, 200);
          } else {
            document.addEventListener('DOMContentLoaded', autoFitDocument);
          }

          window.addEventListener('DOMContentLoaded', function() {
            setTimeout(function() {
              window.print();
            }, 450);
          });
        </script>
      </body>
    </html>
  `);
  printWin.document.close();
};

/**
 * Generate Multi-page or Single-page high-quality A4 PDF Document
 */
/**
 * Render PDF pages inside an isolated off-screen iframe.
 * html2canvas clones the WHOLE document of the element it captures; on the admin page
 * (hundreds of rows) that made phones hang on "Generating PDF". In a tiny iframe it only
 * clones the A4 page itself.
 */
const mountInIsolatedFrame = async (container: HTMLElement): Promise<() => void> => {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:820px;height:1200px;border:0;opacity:0;pointer-events:none;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#ffffff;"></body></html>');
  doc.close();
  container.style.position = 'static';
  container.style.opacity = '1';
  container.style.zIndex = 'auto';
  doc.body.appendChild(container);
  try {
    const fontsReady = (doc as any).fonts?.ready;
    if (fontsReady) await Promise.race([fontsReady, new Promise(r => setTimeout(r, 4000))]);
  } catch { /* ignore */ }
  await new Promise(r => setTimeout(r, 150));
  return () => { if (frame.parentNode) frame.parentNode.removeChild(frame); };
};

export const generateCourtComboPdf = async (primaryMember: any, memberClaims: any[]) => {
  // Support flexible argument order: (claims, memberProfile) or (memberProfile, claims)
  let profile = primaryMember;
  let claimsList = memberClaims;
  if (Array.isArray(primaryMember) && (!memberClaims || !Array.isArray(memberClaims))) {
    claimsList = primaryMember;
    profile = memberClaims;
  }
  if (!Array.isArray(claimsList) && claimsList) {
    claimsList = [claimsList];
  }
  if (!claimsList || claimsList.length === 0) {
    throw new Error('No claim records available to generate PDF');
  }

  // Deduplicate claims
  const uniqueMap = new Map<string, any>();
  for (const c of claimsList) {
    if (!c) continue;
    const key = c.id || `${c.userMobile || ''}_${c.userName || ''}_${c.highrichId || ''}_${c.relation || ''}_${c.childSlot || ''}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, c);
    }
  }
  // v5 order: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2
  const cleanClaims = Array.from(uniqueMap.values()).sort((a: any, b: any) => familyOrder(a) - familyOrder(b));
  if (cleanClaims.length === 0) {
    throw new Error('No valid claim records to render in PDF');
  }
  const totalCount = cleanClaims.length;
  const singleClaim = cleanClaims[0];
  const singleName = singleClaim?.userName || singleClaim?.claimantName || singleClaim?.name || singleClaim?.spouseName || singleClaim?.parentName || singleClaim?.childName || (singleClaim?.relation === 'Self' ? profile?.name : '') || profile?.name || 'Member';
  const primeName = totalCount === 1 ? singleName : (profile?.name || cleanClaims[0]?.userName || 'Member');
  const safeName = primeName.replace(/[^a-zA-Z0-9]/g, '_');
  const fileName = totalCount === 1
    ? `HCRS_Member_Statement_${safeName}.pdf`
    : `HCRS_Member_Statement_${safeName}_Family_${totalCount}P.pdf`;

  const totalPaid = cleanClaims.reduce((sum, c) => sum + (Number(c.totalPaid) || 0), 0);
  const totalReceived = cleanClaims.reduce((sum, c) => sum + (Number(c.totalReceived) || 0), 0);
  const totalPending = cleanClaims.reduce((sum, c) => sum + (Number(c.totalPending) || 0), 0);
  const firstToken = cleanClaims[0]?.tokenNo ?? cleanClaims[0]?.serialNo ?? '1';

  // Ensure fonts are loaded in browser
  if (document.fonts) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font readiness check error
    }
  }

  // Create temporary container off-screen strictly containing only the clean A4 page without toolbar
  const container = document.createElement('div');
  container.id = 'pdf-render-offscreen-' + Date.now();
  container.style.position = 'fixed';
  container.style.top = '0';
  container.style.left = '0';
  container.style.width = '794px'; // Exactly standard A4 width at 96 DPI
  container.style.backgroundColor = '#FFFFFF';
  container.style.color = '#0f172a';
  container.style.zIndex = '-999999';
  container.style.opacity = '0.01'; // renders properly in browser canvas engine
  container.style.pointerEvents = 'none';
  container.style.overflow = 'visible';

  // Inject base styles
  const styleEl = document.createElement('style');
  styleEl.innerHTML = `
    ${getCourtReportBaseStyles()}
    .pdf-single-page {
      width: 794px !important;
      min-height: 1123px !important;
      max-height: 1123px !important;
      background: #ffffff !important;
      padding: 0 !important;
      margin: 0 !important;
      box-sizing: border-box !important;
      overflow: hidden !important;
    }
    .page-container {
      box-shadow: none !important;
      border: 1.5px solid #003366 !important;
      margin: 0 !important;
      width: 100% !important;
      height: 1123px !important;
      max-height: 1123px !important;
    }
  `;
  container.appendChild(styleEl);

  const wrapper = document.createElement('div');
  wrapper.innerHTML = cleanClaims.map((claim, idx) => {
    return `<div class="pdf-single-page">
      ${renderPersonCourtClaimPage(claim, profile, idx + 1, totalCount)}
    </div>`;
  }).join('');
  container.appendChild(wrapper);

  const unmountFrame = await mountInIsolatedFrame(container);

  try {
    // Give browser time to settle DOM & web fonts
    await new Promise(r => setTimeout(r, 250));

    let pageElements = container.querySelectorAll('.pdf-single-page');
    if (!pageElements || pageElements.length === 0) {
      pageElements = container.querySelectorAll('.page-container');
    }
    if (!pageElements || pageElements.length === 0) {
      throw new Error('Court Form elements could not be found for PDF rendering');
    }

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true
    });

    const a4WidthMm = 210;
    const a4HeightMm = 297;

    for (let i = 0; i < pageElements.length; i++) {
      const pageEl = pageElements[i] as HTMLElement;
      const canvas = await html2canvas(pageEl, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#FFFFFF',
        logging: false,
        scrollX: 0,
        scrollY: 0,
        windowWidth: 794,
        windowHeight: 1123,
        onclone: html2canvasOklchOnClone
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.85);
      if (i > 0) {
        pdf.addPage('a4', 'portrait');
      }
      pdf.addImage(imgData, 'JPEG', 0, 0, a4WidthMm, a4HeightMm, undefined, 'FAST');
    }

    return {
      pdf,
      fileName,
      primeName,
      totalCount,
      totalPaid,
      totalReceived,
      totalPending,
      firstToken
    };
  } finally {
    unmountFrame();
  }
};

/**
 * Direct .PDF File Download
 */

export const downloadCourtComboPdf = async (primaryMember: any, memberClaims: any[]) => {
  // Support both (claims, profile) and (profile, claims) call signatures, single claim or array
  let profile = primaryMember;
  let claimsList = memberClaims;

  if (Array.isArray(primaryMember) && (!memberClaims || !Array.isArray(memberClaims))) {
    claimsList = primaryMember;
    profile = memberClaims;
  }
  if (!Array.isArray(claimsList) && claimsList) {
    claimsList = [claimsList];
  }

  if (!claimsList || claimsList.length === 0) {
    toast.error('ഡൗൺലോഡ് ചെയ്യാനുള്ള ക്ലെയിം വിവരങ്ങൾ ലഭ്യമല്ല');
    return;
  }

  const loadingToast = toast.loading('ഔദ്യോഗിക PDF തയ്യാറാക്കുന്നു... (Generating PDF File...)');
  try {
    const { pdf, fileName } = await generateCourtComboPdf(profile, claimsList);
    
    // 1. Ensure real PDF generation completed and output is a valid Blob
    const blob = pdf.output('blob');
    if (!blob || blob.size === 0) {
      throw new Error('Generated PDF blob is empty');
    }

    // 2. Direct blob trigger to guarantee native download across all devices
    const blobUrl = URL.createObjectURL(blob);
    const downloadAnchor = document.createElement('a');
    downloadAnchor.href = blobUrl;
    downloadAnchor.download = fileName;
    downloadAnchor.target = '_blank';
    downloadAnchor.rel = 'noopener noreferrer';
    downloadAnchor.style.display = 'none';
    document.body.appendChild(downloadAnchor);

    // Dispatch real click event for full browser compatibility
    const clickEvt = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window
    });
    downloadAnchor.dispatchEvent(clickEvt);
    downloadAnchor.click();

    // Also trigger jsPDF built-in save as secondary guarantee where available
    try {
      if (typeof pdf.save === 'function') {
        pdf.save(fileName);
      }
    } catch {
      // Ignore if pdf.save is redundant with anchor click
    }

    // Clean up without revoking URL too early
    setTimeout(() => {
      if (document.body.contains(downloadAnchor)) {
        document.body.removeChild(downloadAnchor);
      }
      URL.revokeObjectURL(blobUrl);
    }, 60000);


    // 3. Success message shows ONLY after the download trigger actually runs
    toast.success('PDF തയ്യാർ (PDF ready)', { id: loadingToast });
  } catch (err: any) {
    console.error('Error downloading PDF:', err);
    toast.error('PDF ഡൗൺലോഡ് ചെയ്യാൻ സാധിച്ചില്ല: ' + (err?.message || 'Error'), { id: loadingToast });
  }
};

/**
 * Direct .PDF Document Sharing via Web Share API / WhatsApp
 */
export const shareCourtComboPdf = async (primaryMember: any, memberClaims: any[]) => {
  if (!memberClaims || memberClaims.length === 0) {
    toast.error('ഷെയർ ചെയ്യാനുള്ള ക്ലെയിം വിവരങ്ങൾ ലഭ്യമല്ല');
    return;
  }

  const loadingToast = toast.loading('ഷെയർ ചെയ്യാനായി PDF ഫയൽ തയ്യാറാക്കുന്നു... (Preparing PDF...)');
  try {
    const { pdf, fileName, primeName, totalCount, totalPaid, totalPending, firstToken } = await generateCourtComboPdf(primaryMember, memberClaims);
    
    // Extract real PDF Blob & File
    const pdfBlob = pdf.output('blob');
    const pdfFile = new File([pdfBlob], fileName, { type: 'application/pdf' });

    const shareText = `*HIGHRICH ONLINE SHOPPE Pvt. Ltd. - CONSIGNMENT ADVANCE STATEMENT*\n` +
                      `*Submitted to Company Management & Legal Counsels / Hon'ble Court*\n\n` +
                      `👤 *Name:* ${primeName}\n` +
                      `📄 *Statement Ref:* #${firstToken}\n` +
                      `👥 *Total Pages:* ${totalCount} Persons\n` +
                      `💰 *Consignment Advance Paid:* ₹${totalPaid.toLocaleString('en-IN')}\n` +
                      `🔴 *Balance as stated:* ₹${totalPending.toLocaleString('en-IN')}\n\n` +
                      `To: Management & Advocates of Highrich Online Shoppe Pvt. Ltd. / Hon'ble Court`;

    // Attempt Native Web Share with the actual PDF file
    if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
      toast.dismiss(loadingToast);
      try {
        await navigator.share({
          files: [pdfFile],
          title: `Consignment Advance Refund Form - ${primeName}`,
          text: shareText
        });
        toast.success('PDF വിജയകരമായി ഷെയർ ചെയ്തു!');
        return;
      } catch (shareErr: any) {
        if (shareErr.name === 'AbortError') {
          return; // User cancelled share dialog
        }
        console.warn('Share cancelled or failed:', shareErr);
      }
    }

    // Fallback if browser doesn't support direct file attachment share:
    pdf.save(fileName);
    toast.success('PDF ഫയൽ ഡൗൺലോഡ് ചെയ്തു! വാട്സാപ്പിൽ അയക്കാം.', { id: loadingToast });
    
    const waUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText + "\n\n📄 (PDF File downloaded to your device)")}`;
    window.open(waUrl, '_blank');
  } catch (err) {
    console.error('Error sharing PDF:', err);
    toast.error('PDF തയ്യാറാക്കാൻ സാധിച്ചില്ല. പ്രിന്റ് വിൻഡോ ഉപയോഗിക്കുക.', { id: loadingToast });
    printCourtComboReport(primaryMember, memberClaims);
  }
};

/**
 * Aliases for backwards compatibility
 */
export const shareCourtComboReport = shareCourtComboPdf;
export const downloadCourtComboHtml = downloadCourtComboPdf;
export const downloadCourtClaimPdf = (claim: any, memberProfile?: any) => {
  if (!claim) return Promise.resolve();
  if (Array.isArray(claim)) {
    return downloadCourtComboPdf(memberProfile, claim);
  }
  if (Array.isArray(memberProfile)) {
    return downloadCourtComboPdf(claim, memberProfile);
  }
  const prof = memberProfile || (claim?.userProfile ? claim.userProfile : claim);
  return downloadCourtComboPdf(prof, [claim]);
};
export const shareCourtClaimPdf = (claim: any, memberProfile?: any) => shareCourtComboPdf(memberProfile || claim, Array.isArray(claim) ? claim : [claim]);


/**
 * Print Full Admin Claim Report (Single person)
 */
/** Screen + print shell for the admin (HCRS internal) prints: fixed A4 width (760px) scaled to fit phones. */
export const adminPrintShell = (title: string, pagesHtml: string[]): string => `
    <!DOCTYPE html>
    <html lang="ml">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0, user-scalable=yes">
        <title>${title}</title>
        <style>
          ${getCourtReportBaseStyles()}
          html, body { margin: 0; padding: 0; background: #f1f5f9; width: 100%; overflow-x: hidden; }
          .admin-toolbar { position: sticky; top: 0; z-index: 10; display: flex; gap: 8px; justify-content: flex-end; padding: 8px 10px; background: #0f2a4a; }
          .admin-toolbar button { border: 0; border-radius: 8px; padding: 8px 12px; font-weight: 800; font-size: 13px; cursor: pointer; }
          .page-scaler-wrapper { width: 100%; display: flex; justify-content: center; align-items: flex-start; box-sizing: border-box; margin: 0 0 16px 0; padding: 8px 0; }
          .page-container { width: 760px; min-width: 760px; box-shadow: 0 4px 20px -2px rgba(0,0,0,0.1); border: 1.5px solid #cbd5e1; background: #ffffff; margin: 0 auto; transform-origin: top center; flex-shrink: 0; }
          @media print {
            html, body { padding: 0 !important; background: #ffffff !important; overflow: visible !important; }
            .admin-toolbar { display: none !important; }
            .page-scaler-wrapper { display: block !important; height: auto !important; margin: 0 !important; padding: 0 !important; }
            .page-container { width: 100% !important; min-width: 0 !important; transform: none !important; box-shadow: none !important; border: none !important; margin: 0 !important; max-width: 100% !important; }
          }
        </style>
      </head>
      <body>
        <div class="admin-toolbar no-print">
          <button onclick="window.print()" style="background:#22c55e;color:#fff;">🖨️ പ്രിന്റ് (Print)</button>
          <button onclick="window.close()" style="background:#ef4444;color:#fff;">✕ ക്ലോസ് (Close)</button>
        </div>
        ${pagesHtml.map(p => `<div class="page-scaler-wrapper">${p}</div>`).join('')}
        <script>
          function autoFitDocument() {
            var baseWidth = 760;
            var clientWidth = document.documentElement.clientWidth || window.innerWidth;
            var wrappers = document.querySelectorAll('.page-scaler-wrapper');
            for (var i = 0; i < wrappers.length; i++) {
              var wrapper = wrappers[i];
              var page = wrapper.querySelector('.page-container');
              if (!page) continue;
              if (clientWidth < 776) {
                var scale = Math.min(1, Math.max(280, clientWidth - 12) / baseWidth);
                page.style.transform = 'scale(' + scale + ')';
                page.style.transformOrigin = 'top center';
                wrapper.style.height = ((page.offsetHeight || 1080) * scale + 10) + 'px';
              } else {
                page.style.transform = 'none';
                wrapper.style.height = 'auto';
              }
            }
          }
          window.addEventListener('load', autoFitDocument);
          window.addEventListener('resize', autoFitDocument);
          autoFitDocument(); setTimeout(autoFitDocument, 50); setTimeout(autoFitDocument, 300);
          window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 500); });
        </script>
      </body>
    </html>
  `;

export const printFullAdminClaimReport = (claim: any, memberProfile?: any) => {
  if (!claim) return;
  const tokenDisplay = claim.tokenNo ?? claim.serialNo ?? 'N/A';
  const name = claim.userName || memberProfile?.name || 'Member';

  const printWin = openPrintTarget();
  if (!printWin) {
    alert('Please allow popups to print the report.');
    return;
  }

  printWin.document.write(adminPrintShell(`HCRS Internal Record - #${tokenDisplay} - ${name}`, [renderPersonFullAdminClaimPage(claim, memberProfile, 1, 1)]));
  printWin.document.close();
};

/**
 * Print Full Admin Combo Report (All persons in a combo with full admin fields)
 */
export const printFullAdminComboReport = (primaryMember: any, memberClaims: any[]) => {
  if (!memberClaims || memberClaims.length === 0) {
    alert('No records found to print.');
    return;
  }

  const uniqueMap = new Map<string, any>();
  for (const c of memberClaims) {
    const key = c.id || `${c.userMobile || ''}_${c.userName || ''}_${c.highrichId || ''}_${c.relation || ''}_${c.childSlot || ''}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, c);
    }
  }
  // v5 order: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2
  const cleanClaims = Array.from(uniqueMap.values()).sort((a: any, b: any) => familyOrder(a) - familyOrder(b));
  const totalCount = cleanClaims.length;

  const printWin = openPrintTarget();
  if (!printWin) {
    alert('Please allow popups to print the report.');
    return;
  }

  const primeName = primaryMember?.name || cleanClaims[0]?.userName || 'Combo';

  printWin.document.write(adminPrintShell(`HCRS Internal Record (${totalCount} Pages) - ${primeName}`, cleanClaims.map((claim, idx) => renderPersonFullAdminClaimPage(claim, primaryMember, idx + 1, totalCount))));
  printWin.document.close();
};

/**
 * Generate Full Admin Combo PDF
 */
export const generateFullAdminComboPdf = async (primaryMember: any, memberClaims: any[]) => {
  if (!memberClaims || memberClaims.length === 0) {
    throw new Error('No claim records found.');
  }

  const uniqueMap = new Map<string, any>();
  for (const c of memberClaims) {
    const key = c.id || `${c.userMobile || ''}_${c.userName || ''}_${c.highrichId || ''}_${c.relation || ''}_${c.childSlot || ''}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, c);
    }
  }
  // v5 order: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2
  const cleanClaims = Array.from(uniqueMap.values()).sort((a: any, b: any) => familyOrder(a) - familyOrder(b));
  const totalCount = cleanClaims.length;
  const primeName = primaryMember?.name || cleanClaims[0]?.userName || 'Admin_Record';
  const safeName = primeName.replace(/[^a-zA-Z0-9]/g, '_');
  const fileName = `Admin_Full_Record_${safeName}.pdf`;

  const totalPaid = cleanClaims.reduce((sum, c) => sum + (Number(c.totalPaid) || 0), 0);
  const totalReceived = cleanClaims.reduce((sum, c) => sum + (Number(c.totalReceived) || 0), 0);
  const totalPending = cleanClaims.reduce((sum, c) => sum + (Number(c.totalPending) || 0), 0);
  const firstToken = cleanClaims[0]?.tokenNo ?? cleanClaims[0]?.serialNo ?? '1';

  // Ensure fonts are loaded in browser
  if (document.fonts) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font readiness check error
    }
  }

  // Create temporary container off-screen strictly containing only the clean A4 page without toolbar
  const container = document.createElement('div');
  container.id = 'pdf-admin-render-offscreen';
  container.style.position = 'fixed';
  container.style.top = '0';
  container.style.left = '0';
  container.style.width = '794px';
  container.style.backgroundColor = '#FFFFFF';
  container.style.color = '#0f172a';
  container.style.zIndex = '-999999';
  container.style.opacity = '0.01';
  container.style.pointerEvents = 'none';
  container.style.overflow = 'visible';

  // Inject base styles
  const styleEl = document.createElement('style');
  styleEl.innerHTML = `
    ${getCourtReportBaseStyles()}
    .pdf-single-page {
      width: 794px !important;
      min-height: 1123px !important;
      max-height: 1123px !important;
      background: #ffffff !important;
      padding: 0 !important;
      margin: 0 !important;
      box-sizing: border-box !important;
      overflow: hidden !important;
    }
    .page-container {
      box-shadow: none !important;
      border: 1.5px solid #003366 !important;
      margin: 0 !important;
      width: 100% !important;
      height: 1123px !important;
      max-height: 1123px !important;
    }
  `;
  container.appendChild(styleEl);

  const wrapper = document.createElement('div');
  wrapper.innerHTML = cleanClaims.map((claim, idx) => {
    return `<div class="pdf-single-page">
      ${renderPersonFullAdminClaimPage(claim, primaryMember, idx + 1, totalCount)}
    </div>`;
  }).join('');
  container.appendChild(wrapper);

  const unmountFrame = await mountInIsolatedFrame(container);

  try {
    await new Promise(r => setTimeout(r, 250));

    const pageElements = container.querySelectorAll('.pdf-single-page');
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true
    });

    const a4WidthMm = 210;
    const a4HeightMm = 297;

    for (let i = 0; i < pageElements.length; i++) {
      const pageEl = pageElements[i] as HTMLElement;
      const canvas = await html2canvas(pageEl, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#FFFFFF',
        logging: false,
        scrollX: 0,
        scrollY: 0,
        windowWidth: 794,
        windowHeight: 1123,
        onclone: html2canvasOklchOnClone
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.85);
      if (i > 0) {
        pdf.addPage('a4', 'portrait');
      }
      pdf.addImage(imgData, 'JPEG', 0, 0, a4WidthMm, a4HeightMm, undefined, 'FAST');
    }

    return {
      pdf,
      fileName,
      primeName,
      totalCount,
      totalPaid,
      totalReceived,
      totalPending,
      firstToken
    };
  } finally {
    unmountFrame();
  }
};

/**
 * Direct .PDF File Download for Full Admin Record
 */
export const downloadFullAdminComboPdf = async (primaryMember: any, memberClaims: any[]) => {
  if (!memberClaims || memberClaims.length === 0) {
    toast.error('ഡൗൺലോഡ് ചെയ്യാനുള്ള ക്ലെയിം വിവരങ്ങൾ ലഭ്യമല്ല');
    return;
  }

  const loadingToast = toast.loading('അഡ്മിൻ റെക്കോർഡ് PDF തയ്യാറാക്കുന്നു... (Generating Admin PDF...)');
  try {
    const { pdf, fileName } = await generateFullAdminComboPdf(primaryMember, memberClaims);
    
    const blob = pdf.output('blob');
    const blobUrl = URL.createObjectURL(blob);
    const downloadAnchor = document.createElement('a');
    downloadAnchor.href = blobUrl;
    downloadAnchor.download = fileName;
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    document.body.removeChild(downloadAnchor);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);

    toast.success('Admin PDF വിജയകരമായി ഡൗൺലോഡ് ചെയ്തു!', { id: loadingToast });
  } catch (err: any) {
    console.error('Error downloading Admin PDF:', err);
    toast.error('Admin PDF ഡൗൺലോഡ് ചെയ്യാൻ സാധിച്ചില്ല: ' + (err?.message || 'Error'), { id: loadingToast });
  }
};

export const downloadFullAdminClaimPdf = (claim: any, memberProfile?: any) => downloadFullAdminComboPdf(memberProfile, [claim]);

export const printCustomerClaimReport = printFullAdminClaimReport;
export const printCustomerComboReport = printFullAdminComboReport;
export const printMemberComboReport = printCourtComboReport;
export const printMemberClaimReport = printCourtClaimReport;

export {
  renderPersonCompetentAuthorityClaimPage,
  getCompetentAuthorityStyles,
  getCompetentAuthorityClaimFullHtml,
  printCompetentAuthorityClaimReport,
  generateCompetentAuthorityClaimPdf,
  downloadCompetentAuthorityClaimPdf,
  printManagementAndCompetentAuthorityComboReport,
  generateManagementAndCompetentAuthorityComboPdf,
  downloadManagementAndCompetentAuthorityComboPdf,
  numberToWordsIndian
} from './competentAuthorityPrint';




/**
 * BULK PDF: every claim on its OWN single A4 page, ready to print in one go.
 *
 * - kind 'court' = the claimant's Court / Settlement form, 'admin' = Full Admin record.
 * - Each claim is rendered with its own member profile (not one shared profile).
 * - Pages are rendered one by one (low memory) and the output is split into several
 *   PDF files of `pagesPerFile` pages so very large lists do not crash the browser.
 */
export const downloadAllClaimsPdf = async (
  items: { claim: any; member?: any }[],
  kind: 'court' | 'admin' = 'court',
  options: { pagesPerFile?: number; fileLabel?: string; onProgress?: (done: number, total: number) => void } = {}
): Promise<{ files: number; pages: number }> => {
  const pagesPerFile = Math.max(10, options.pagesPerFile || 50);

  // De-duplicate claims (same claim must not print twice)
  const seen = new Set<string>();
  const list = items.filter(({ claim }) => {
    if (!claim) return false;
    const key = String(claim.id || `${claim.userMobile || ''}_${claim.userName || ''}_${claim.highrichId || ''}_${claim.relation || ''}`);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (list.length === 0) throw new Error('No claim records available to generate PDF');

  if (document.fonts) {
    try { await document.fonts.ready; } catch { /* ignore */ }
  }

  const container = document.createElement('div');
  container.id = 'pdf-bulk-render-offscreen-' + Date.now();
  container.style.cssText = 'position:fixed;top:0;left:0;width:794px;background:#FFFFFF;color:#0f172a;z-index:-999999;opacity:0.01;pointer-events:none;overflow:visible;';
  const styleEl = document.createElement('style');
  styleEl.innerHTML = `
    ${getCourtReportBaseStyles()}
    .pdf-single-page { width: 794px !important; min-height: 1123px !important; max-height: 1123px !important; background: #ffffff !important; padding: 0 !important; margin: 0 !important; box-sizing: border-box !important; overflow: hidden !important; }
    .page-container { box-shadow: none !important; border: 1.5px solid #003366 !important; margin: 0 !important; width: 100% !important; height: 1123px !important; max-height: 1123px !important; }
  `;
  container.appendChild(styleEl);
  const slot = document.createElement('div');
  container.appendChild(slot);
  const unmountFrame = await mountInIsolatedFrame(container);

  const label = (options.fileLabel || (kind === 'admin' ? 'Admin_Full_Records' : 'Court_Claim_Forms')).replace(/[^A-Za-z0-9_-]/g, '_');
  const date = new Date().toISOString().slice(0, 10);
  const totalFiles = Math.ceil(list.length / pagesPerFile);
  let pdf: jsPDF | null = null;
  let filesWritten = 0;

  const saveCurrent = (partNo: number) => {
    if (!pdf) return;
    const name = totalFiles > 1
      ? `HCRS_${label}_${date}_Part${partNo}of${totalFiles}.pdf`
      : `HCRS_${label}_${date}.pdf`;
    const blob = pdf.output('blob');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    filesWritten++;
    pdf = null;
  };

  try {
    for (let i = 0; i < list.length; i++) {
      const { claim, member } = list[i];
      const html = kind === 'admin'
        ? renderPersonFullAdminClaimPage(claim, member, 1, 1)
        : renderPersonCourtClaimPage(claim, member, 1, 1);
      slot.innerHTML = `<div class="pdf-single-page">${html}</div>`;
      await new Promise(r => setTimeout(r, 60));
      const pageEl = slot.querySelector('.pdf-single-page') as HTMLElement;
      const canvas = await html2canvas(pageEl, {
        scale: 1.6, useCORS: true, allowTaint: true, backgroundColor: '#FFFFFF', logging: false,
        scrollX: 0, scrollY: 0, windowWidth: 794, windowHeight: 1123, onclone: html2canvasOklchOnClone
      });
      const img = canvas.toDataURL('image/jpeg', 0.88);
      if (!pdf) pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      else pdf.addPage('a4', 'portrait');
      pdf.addImage(img, 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
      canvas.width = 0; canvas.height = 0;
      options.onProgress?.(i + 1, list.length);

      const endOfPart = (i + 1) % pagesPerFile === 0 || i === list.length - 1;
      if (endOfPart) {
        saveCurrent(Math.floor(i / pagesPerFile) + 1);
        // let the browser start the previous download before the next part
        await new Promise(r => setTimeout(r, 400));
      }
    }
  } finally {
    unmountFrame();
  }
  return { files: filesWritten, pages: list.length };
};
