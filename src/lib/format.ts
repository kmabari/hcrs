/**
 * Shared display formatting for the HCRS site (v5 phase 1).
 * - Dates always DD/MM/YYYY (time as hh:mm AM/PM, IST).
 * - Rupee amounts always with Indian grouping (₹1,00,000).
 * - Never returns "[object Object]": unknown/invalid input gives the fallback.
 */

export const NOT_PROVIDED = 'നൽകിയിട്ടില്ല';

/** Converts Firestore Timestamp (client or JSON `_seconds`), Date, ms number, ISO / YYYY-MM-DD / DD-MM-YYYY strings to a Date. */
export function toDateValue(v: any): Date | null {
  if (v === null || v === undefined || v === '') return null;
  try {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'object') {
      if (typeof v.toDate === 'function') {
        const d = v.toDate();
        return d instanceof Date && !isNaN(d.getTime()) ? d : null;
      }
      const secs = v.seconds ?? v._seconds;
      if (secs !== undefined && secs !== null && !isNaN(Number(secs))) return new Date(Number(secs) * 1000);
      return null;
    }
    if (typeof v === 'number') {
      const d = new Date(v < 1e12 ? v * 1000 : v);
      return isNaN(d.getTime()) ? null : d;
    }
    const s = String(v).trim();
    const m = s.match(/^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})$/);
    if (m) {
      const [a, b, c] = [m[1], m[2], m[3]];
      const d = a.length === 4
        ? new Date(Number(a), Number(b) - 1, Number(c))
        : new Date(Number(c), Number(b) - 1, Number(a));
      return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** DD/MM/YYYY */
export function fmtDate(v: any, fallback = ''): string {
  const d = toDateValue(v);
  if (!d) return typeof v === 'string' && v.trim() ? v : fallback;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** DD/MM/YYYY, hh:mm AM/PM */
export function fmtDateTime(v: any, fallback = ''): string {
  const d = toDateValue(v);
  if (!d) return typeof v === 'string' && v.trim() ? v : fallback;
  let h = d.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${fmtDate(d)}, ${pad(h)}:${pad(d.getMinutes())} ${ampm}`;
}

/** 100000 -> "1,00,000" (no symbol). Non-numbers give "0". */
export function fmtNum(n: any): string {
  const x = Number(n);
  return (Number.isFinite(x) ? x : 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

/** 100000 -> "₹1,00,000" */
export function fmtINR(n: any): string {
  return `₹${fmtNum(n)}`;
}

/** Safe text for any value: objects/arrays never render as "[object Object]". */
export function safeText(v: any, fallback = ''): string {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  const d = toDateValue(v);
  if (d) return fmtDateTime(d);
  if (Array.isArray(v)) return v.map(x => safeText(x)).filter(Boolean).join(', ') || fallback;
  if (typeof v === 'object') {
    const label = v.label ?? v.name ?? v.value ?? v.text;
    if (label !== undefined) return safeText(label, fallback);
    return fallback;
  }
  return fallback;
}

/** Customer / Highrich ID display: empty → നൽകിയിട്ടില്ല */
export function fmtId(v: any): string {
  const s = safeText(v).trim();
  return s && s.toUpperCase() !== 'N/A' ? s : NOT_PROVIDED;
}

/** Highrich joining date is valid only between 01/01/2016 and 07/12/2023. Anything else
 *  (e.g. the HCRS registration date picked up by mistake) is treated as not given. */
export const validJoiningDate = (v: any): any => {
  const d = toDateValue(v);
  if (!d) return '';
  const t = d.getTime();
  if (t < new Date(2016, 0, 1).getTime() || t > new Date(2023, 11, 7, 23, 59, 59).getTime()) return '';
  return v;
};
