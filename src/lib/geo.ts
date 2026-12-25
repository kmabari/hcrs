/**
 * District / Assembly constituency (mandalam) helpers (v5 phase 2).
 * Canonical storage: district = code from DISTRICTS (e.g. "MLP"), constituency = English name from CONSTITUENCIES.
 * Old free-text values ("Malappuram", "malappuram dist", "മലപ്പുറം", "MPM"...) are mapped for display only;
 * stored data is never rewritten here.
 */
import { DISTRICTS, CONSTITUENCIES } from '../constants.js';

export const OUTSIDE_KERALA = { name: 'Outside Kerala', code: 'OUT', ml: 'കേരളത്തിന് പുറത്ത്' };

const DISTRICT_ML: Record<string, string> = {
  KSD: 'കാസർഗോഡ്', KNR: 'കണ്ണൂർ', WYD: 'വയനാട്', KOZ: 'കോഴിക്കോട്', MLP: 'മലപ്പുറം', PKD: 'പാലക്കാട്',
  TCR: 'തൃശ്ശൂർ', EKM: 'എറണാകുളം', IDK: 'ഇടുക്കി', KTM: 'കോട്ടയം', ALP: 'ആലപ്പുഴ', PTA: 'പത്തനംതിട്ട',
  KLM: 'കൊല്ലം', TVM: 'തിരുവനന്തപുരം', OUT: OUTSIDE_KERALA.ml,
};

// Extra spellings / abbreviations seen in old records (lower-case, no spaces/dots)
const DISTRICT_ALIASES: Record<string, string> = {
  kasargod: 'KSD', kasaragode: 'KSD', ksgd: 'KSD', kgd: 'KSD',
  cannanore: 'KNR', kannuur: 'KNR', knr: 'KNR', kannur: 'KNR',
  wayanadu: 'WYD', wyd: 'WYD', wynd: 'WYD',
  calicut: 'KOZ', kozhikkode: 'KOZ', kkd: 'KOZ', clt: 'KOZ', koz: 'KOZ',
  malapuram: 'MLP', malappuran: 'MLP', mlp: 'MLP', mpm: 'MLP', mpl: 'MLP', malappuramdist: 'MLP',
  palghat: 'PKD', palakad: 'PKD', pkd: 'PKD', plkd: 'PKD',
  trichur: 'TCR', thrissure: 'TCR', thrisur: 'TCR', tsr: 'TCR', tcr: 'TCR', trissur: 'TCR',
  ernakulum: 'EKM', kochi: 'EKM', cochin: 'EKM', ekm: 'EKM', eklm: 'EKM',
  idukky: 'IDK', idk: 'IDK',
  kotayam: 'KTM', ktm: 'KTM', ktym: 'KTM',
  alleppey: 'ALP', alapuzha: 'ALP', alappuzh: 'ALP', alp: 'ALP', alpy: 'ALP',
  pathanamthita: 'PTA', pta: 'PTA', pathanamthitta: 'PTA', ptta: 'PTA',
  quilon: 'KLM', klm: 'KLM', kollm: 'KLM',
  trivandrum: 'TVM', tvm: 'TVM', thiruvanathapuram: 'TVM', tvpm: 'TVM',
  out: 'OUT', outsidekerala: 'OUT', otherstate: 'OUT', outside: 'OUT',
};

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

const squash = (v: any) => String(v ?? '').toLowerCase().replace(/district|dist\.?|ജില്ല/g, '').replace(/[\s._\-()]/g, '');

export const DISTRICT_OPTIONS: Array<{ code: string; name: string; ml: string }> = [
  ...DISTRICTS.map(d => ({ code: d.code, name: d.name, ml: DISTRICT_ML[d.code] || d.name })),
  { code: OUTSIDE_KERALA.code, name: OUTSIDE_KERALA.name, ml: OUTSIDE_KERALA.ml },
];

/** Any old value → district code, or '' when it can't be recognised. */
export function normalizeDistrict(v: any): string {
  const raw = String(v ?? '').trim();
  if (!raw) return '';
  const up = raw.toUpperCase();
  if (DISTRICT_OPTIONS.some(d => d.code === up)) return up;
  const s = squash(raw);
  if (!s) return '';
  const byName = DISTRICT_OPTIONS.find(d => squash(d.name) === s || squash(d.ml) === s);
  if (byName) return byName.code;
  if (DISTRICT_ALIASES[s]) return DISTRICT_ALIASES[s];
  const partial = DISTRICT_OPTIONS.find(d => s.startsWith(squash(d.name)) || (DISTRICT_ML[d.code] && raw.includes(DISTRICT_ML[d.code])));
  return partial ? partial.code : '';
}

/** "Malappuram (മലപ്പുറം)" for a recognised value, else the raw text. */
export function districtLabel(v: any, withMl = true): string {
  const code = normalizeDistrict(v);
  if (!code) return String(v ?? '').trim();
  const d = DISTRICT_OPTIONS.find(x => x.code === code)!;
  return withMl ? `${d.name} (${d.ml})` : d.name;
}

/** English district name for prints (raw text if unknown). */
export function districtName(v: any): string {
  return districtLabel(v, false);
}

/** Constituencies for a district code (without the 'NA' placeholder). */
export function constituenciesFor(code: string): string[] {
  return (CONSTITUENCIES[code] || []).filter(c => c && c !== 'NA');
}

/** Old free-text mandalam → canonical name (searches the district first, then all of Kerala); '' if unknown. */
export function normalizeConstituency(v: any, districtCodeOrRaw?: any): string {
  const raw = String(v ?? '').trim();
  if (!raw) return '';
  const s = squash(raw);
  const code = normalizeDistrict(districtCodeOrRaw);
  const pools = code && code !== 'OUT' ? [constituenciesFor(code)] : [];
  pools.push(Object.values(CONSTITUENCIES).flat().filter(c => c !== 'NA'));
  for (const pool of pools) {
    const hit = pool.find(c => squash(c) === s)
      || pool.find(c => s.length >= 4 && (squash(c).startsWith(s) || s.startsWith(squash(c))))
      || (s.length >= 6 ? pool.find(c => editDistance(squash(c), s) <= 2) : undefined);
    if (hit) return hit;
  }
  return '';
}

/** Which district a known constituency belongs to ('' if unknown). */
export function districtOfConstituency(v: any): string {
  const name = normalizeConstituency(v);
  if (!name) return '';
  const entry = Object.entries(CONSTITUENCIES).find(([, list]) => list.includes(name));
  return entry ? entry[0] : '';
}

/** True when a stored district/mandalam pair needs an admin to correct it. */
export function geoNeedsFix(district: any, constituency: any): { district: boolean; constituency: boolean } {
  const dc = normalizeDistrict(district);
  const dBad = !String(district ?? '').trim() || !dc;
  const cBad = dc === 'OUT' ? false : (!String(constituency ?? '').trim() || !normalizeConstituency(constituency, dc));
  return { district: dBad, constituency: cBad };
}
