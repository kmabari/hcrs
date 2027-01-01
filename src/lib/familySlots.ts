/**
 * v5 family structure: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2 (7 forms).
 * Stored data: relation 'Son' | 'Daughter' (+ childSlot: 2 for the second son/daughter). Old docs have no childSlot → slot 1.
 * Old relation 'Child' / 'മക്കൾ' without gender is shown as മകൻ/മകൾ in the first son slot. Nothing here writes data.
 */
export type ChildSlot = { rel: 'Son' | 'Daughter'; n: 1 | 2 };
export const MAX_FORMS = 7;
export const CHILD_SLOTS: ChildSlot[] = [{ rel: 'Son', n: 1 }, { rel: 'Son', n: 2 }, { rel: 'Daughter', n: 1 }, { rel: 'Daughter', n: 2 }];
export const isChildRelation = (r: any) => ['son', 'daughter', 'child', 'മകൻ', 'മകൾ', 'മക്കൾ', 'മകൻ/മകൾ'].includes(String(r ?? '').trim().toLowerCase());
export const childGenderKnown = (c: any) => ['Son', 'Daughter', 'മകൻ', 'മകൾ'].includes(String(c?.relation ?? '').trim()) || /^(f|female|m|male)$/i.test(String(c?.gender ?? '').trim());
export const childRelOf = (c: any): 'Son' | 'Daughter' => {
  const r = String(c?.relation ?? '').trim();
  if (r === 'Son' || r === 'മകൻ') return 'Son';
  if (r === 'Daughter' || r === 'മകൾ') return 'Daughter';
  return /^(f|female)$/i.test(String(c?.gender ?? '').trim()) ? 'Daughter' : 'Son';
};
export const childSlotNo = (c: any): 1 | 2 => (Number(c?.childSlot) === 2 ? 2 : 1);
export const childSlotOf = (c: any): ChildSlot => ({ rel: childRelOf(c), n: childSlotNo(c) });
export const childSlotKey = (s: ChildSlot) => `${s.rel}${s.n}`;
export const childSlotFormNo = (s: ChildSlot) => (s.rel === 'Son' ? 3 + s.n : 5 + s.n);
export const childSlotMl = (s: ChildSlot) => `${s.rel === 'Son' ? 'മകൻ' : 'മകൾ'} ${s.n}`;
export const childSlotEn = (s: ChildSlot) => `${s.rel} ${s.n}`;

/** Relation label for any claim, e.g. "മകൻ 2 (Son 2)", "ഭാര്യ (Wife)". */
export function relationLabelOf(c: any, mode: 'ml' | 'en' | 'both' = 'both'): string {
  const r = String(c?.relation ?? '').trim();
  let ml = r, en = r;
  if (!r || r === 'Self' || r === 'self' || r.startsWith('സ്വന്തം')) { ml = 'സ്വന്തം'; en = 'Self'; }
  else if (r === 'Wife') { ml = 'ഭാര്യ'; en = 'Wife'; }
  else if (r === 'Husband') { ml = 'ഭർത്താവ്'; en = 'Husband'; }
  else if (r === 'Mother') { ml = 'അമ്മ'; en = 'Mother'; }
  else if (r === 'Father') { ml = 'അച്ഛൻ'; en = 'Father'; }
  else if (isChildRelation(r)) {
    if (childGenderKnown(c)) { const s = childSlotOf(c); ml = childSlotMl(s); en = childSlotEn(s); }
    else { ml = 'മകൻ/മകൾ'; en = 'Son/Daughter'; }
  }
  return mode === 'ml' ? ml : mode === 'en' ? en : `${ml} (${en})`;
}

/** Sort order for printing/listing a household: Self, Spouse, Parent, Son 1, Son 2, Daughter 1, Daughter 2. */
export function familyOrder(c: any): number {
  const r = String(c?.relation ?? '').trim();
  if (!r || r === 'Self' || r === 'self' || r.startsWith('സ്വന്തം')) return 0;
  if (r === 'Wife' || r === 'Husband' || r === 'Spouse') return 1;
  if (r === 'Mother' || r === 'Father' || r === 'Parent') return 2;
  if (isChildRelation(r)) return 2 + childSlotFormNo(childSlotOf(c)) - 3;
  return 9;
}


/**
 * A form submitted more than once (e.g. Submit tapped again while the first save was
 * still running) leaves extra identical copies. Show ONE form per family slot: Self,
 * Spouse, Mother, Father, Son/Daughter slot 1 and 2. Deleted forms are never shown.
 * Keeps the company-verified copy, else the most recently updated one. Display only:
 * nothing in the database is changed here.
 */
export const claimSlotKey = (c: any): string => {
  const rel = String(c?.relation || 'Self').trim();
  const r = rel.toLowerCase();
  if (r === 'self') return 'self';
  if (r === 'wife' || r === 'husband' || r === 'spouse') return 'spouse';
  if (r === 'mother' || r === 'father') return r;
  if (isChildRelation(rel)) return `child-${childRelOf(c)}-${childSlotNo(c)}`;
  return `other-${r}-${String(c?.userName || c?.name || '').trim().toLowerCase()}`;
};
const claimTime = (c: any) => {
  const v = c?.updatedAt || c?.submittedAt || c?.createdAt;
  if (!v) return 0;
  if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
};
export const collapseDuplicateClaims = <T = any>(list: T[]): T[] => {
  const best = new Map<string, any>();
  const order: string[] = [];
  (list || []).forEach((c: any) => {
    if (!c || c.deletedAt || String(c.status || '').toLowerCase() === 'deleted') return;
    const key = claimSlotKey(c);
    const cur = best.get(key);
    if (!cur) { best.set(key, c); order.push(key); return; }
    const score = (x: any) => (x?.companyVerification ? 1e15 : 0) + claimTime(x);
    if (score(c) > score(cur)) best.set(key, c);
  });
  return order.map(k => best.get(k));
};
