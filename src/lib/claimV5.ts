/**
 * v5 phase 2 helpers shared by the member form, the member print and the admin screens.
 * Nothing here writes data. Old records (no highrichIds / no v5.1 consent ticks) keep working.
 */

/** Version id of the consent tick texts below. Bump when any tick text changes. */
export const CONSENT_TEXT_VERSION = 'v5.3';

/** Consent ticks (Section 5). `declaration_true_correct` is the existing advocate-approved declaration tick. */
export const CONSENT_TICKS = {
  use: {
    id: 'data_use_and_company_verification',
    ml: 'എന്റെ വിവരങ്ങൾ ഈ രേഖ തയ്യാറാക്കാനും, കമ്പനി നിയോഗിച്ച ജീവനക്കാർക്ക് കമ്പനി രേഖകളുമായി ഒത്തുനോക്കാനും ഉപയോഗിക്കാൻ സമ്മതിക്കുന്നു.',
    en: 'I agree that my details may be used to prepare this record and for company-appointed staff to verify them against company records.',
  },
  noAssurance: {
    id: 'record_for_proof_not_payment_application',
    ml: 'ഈ സ്റ്റേറ്റ്മെന്റ് ഇപ്പോൾ പണം ലഭിക്കുന്നതിനുള്ളതല്ല. കോടതിയിലുള്ള കേസിന്റെ ഗതിയും തീർപ്പും അനുസരിച്ച്, എന്റെ തുക ആവശ്യപ്പെടുന്നതിനോ ക്ലെയിം നൽകുന്നതിനോ ഏത് ഘട്ടത്തിലും തെളിവായി ഉപയോഗിക്കാൻ എന്റെ തുകയുടെ വിവരങ്ങൾ രേഖപ്പെടുത്തി വെക്കുന്നതാണെന്ന് മനസ്സിലാക്കുന്നു.',
    en: 'I understand that this statement is not for receiving payment now. It records my amounts so that, depending on the course and outcome of the pending court proceedings, it can be used as proof at any stage to ask for my amount or to file a claim.',
  },
  authorise: {
    id: 'authorise_hcrs_submit_and_share_phone',
    ml: 'ഈ സ്റ്റേറ്റ്മെന്റ് കമ്പനിക്കോ Competent Authority-ക്കോ കോടതിക്കോ മറ്റ് ബന്ധപ്പെട്ട അധികാരികൾക്കോ മുമ്പാകെ ഉപയോഗിക്കുന്നതിനും, ആവശ്യമെങ്കിൽ എനിക്ക് വേണ്ടി HCRS സമർപ്പിക്കുന്നതിനും എനിക്ക് സമ്മതമാണ്. അവർക്ക് എന്നെ നേരിട്ട് ബന്ധപ്പെടാൻ എന്റെ ഫോൺ നമ്പർ നൽകാനും സമ്മതിക്കുന്നു.',
    en: 'I consent to this statement being used before the Company, the Competent Authority, the Court or other concerned authorities, and to HCRS submitting it on my behalf if needed; my phone number may be given to them so they can contact me directly.',
  },
} as const;
export const HEALTH_CONSENT = {
  id: 'health_info_for_priority_by_hcrs_committee',
  ml: 'എന്റെ ആരോഗ്യ വിവരം മുൻഗണന നിർണ്ണയിക്കാൻ HCRS കമ്മിറ്റി മാത്രം ഉപയോഗിക്കാൻ സമ്മതിക്കുന്നു.',
  en: 'I agree that my health information may be used only by the HCRS committee to decide priority.',
};
export const NEW_CONSENT_TICK_IDS = [CONSENT_TICKS.use.id, CONSENT_TICKS.noAssurance.id, CONSENT_TICKS.authorise.id];
export const MIGRATION_CONSENT_LABEL = 'HCRS അംഗത്വ സമ്മതം പ്രകാരം (migration)';

/** Latest consent entry of a claim (consentRecord, else the last consentHistory entry). */
export function latestConsent(c: any): any {
  if (c?.consentRecord && typeof c.consentRecord === 'object') return c.consentRecord;
  const h = Array.isArray(c?.consentHistory) ? c.consentHistory : [];
  return h.length ? h[h.length - 1] : null;
}

/** True only when the member actually ticked all three v5.1 consent ticks (never assumed for old records). */
export function hasV51Consent(rec: any): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const ticks: string[] = Array.isArray(rec.ticks) ? rec.ticks : [];
  return NEW_CONSENT_TICK_IDS.every(id => ticks.includes(id));
}

/** Mobile → 10 digits: strips +91 / 91 country code, leading 0, spaces and hyphens. Returns '' when not 10 digits. */
export function normMobile10(v: any): string {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^\d{10}$/.test(d) ? d : '';
}

/** All Highrich IDs of a claim: highrichIds[] when present, else the single highrichId (old records). */
export function claimHighrichIds(c: any): string[] {
  const out: string[] = [];
  const push = (v: any) => {
    const s = String(v ?? '').trim();
    if (s && s.toUpperCase() !== 'N/A' && !out.some(x => x.toUpperCase() === s.toUpperCase())) out.push(s);
  };
  if (Array.isArray(c?.highrichIds) && c.highrichIds.length) c.highrichIds.forEach(push);
  push(c?.highrichId);
  return out;
}
export const claimHighrichIdsText = (c: any) => claimHighrichIds(c).join(', ');

export type FilledBy = { type: 'self' | 'family' | 'volunteer'; name?: string; phone?: string };
export function filledByLabel(fb: any, mode: 'ml' | 'en' | 'both' = 'both', withPhone = true): string {
  if (!fb || typeof fb !== 'object') return typeof fb === 'string' ? fb : '';
  const base = fb.type === 'self' ? ['സ്വയം', 'Self'] : fb.type === 'family' ? ['കുടുംബാംഗം', 'Family member'] : fb.type === 'volunteer' ? ['HCRS volunteer', 'HCRS volunteer'] : ['', ''];
  if (!base[1]) return '';
  const txt = mode === 'ml' ? base[0] : mode === 'en' ? base[1] : (base[0] === base[1] ? base[0] : `${base[0]} (${base[1]})`);
  if (fb.type !== 'volunteer') return txt;
  const extra = [fb.name, withPhone ? fb.phone : ''].map(x => String(x ?? '').trim()).filter(Boolean).join(', ');
  return extra ? `${txt}: ${extra}` : txt;
}

/** PAN normalised for comparison (uppercase, no spaces). */
export const panKey = (v: any) => String(v ?? '').replace(/\s/g, '').toUpperCase();

/**
 * Claim ids whose PAN also appears on another claim (warning only — never blocks anything).
 * Duplicate docs of the very same person/relation in one household are counted once.
 */
export function samePanClaimIds(claims: any[]): Set<string> {
  const byPan = new Map<string, Map<string, string[]>>();
  (claims || []).forEach(c => {
    if (!c || c.deletedAt || c.status === 'deleted') return;
    const p = panKey(c.panNumber || c.pan);
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(p)) return;
    const person = `${c.uid || String(c.userMobile || '').replace(/\D/g, '').slice(-10)}|${c.relation || 'Self'}|${c.childSlot || 1}`;
    const m = byPan.get(p) || byPan.set(p, new Map()).get(p)!;
    (m.get(person) || m.set(person, []).get(person)!).push(String(c.id || ''));
  });
  const out = new Set<string>();
  byPan.forEach(persons => { if (persons.size > 1) persons.forEach(ids => ids.forEach(id => id && out.add(id))); });
  return out;
}
export const SAME_PAN_LABEL = 'ഒരേ PAN – ഒന്നിലധികം ഫോം (Same PAN on multiple forms)';
