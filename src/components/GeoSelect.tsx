import { DISTRICT_OPTIONS, normalizeDistrict, constituenciesFor, normalizeConstituency } from '../lib/geo';

const base = 'w-full h-10 px-3 border rounded-xl font-bold bg-white focus:bg-white focus:border-indigo-600 text-xs sm:text-sm outline-none';

/** District dropdown: 14 Kerala districts + Outside Kerala. Stores the district code. Old unrecognised text stays visible until changed. */
export function DistrictSelect({ value, onChange, invalid }: { value: string; onChange: (code: string) => void; invalid?: boolean }) {
  const code = normalizeDistrict(value);
  const raw = String(value ?? '').trim();
  return (
    <select
      value={code || raw}
      onChange={e => onChange(e.target.value)}
      className={`${base} ${invalid ? 'border-rose-500 bg-rose-50/50' : 'border-slate-300'}`}
    >
      <option value="">ജില്ല തിരഞ്ഞെടുക്കുക (Select district)</option>
      {!code && raw && <option value={raw}>{raw} — ശരിയാക്കുക (please re-select)</option>}
      {DISTRICT_OPTIONS.map(d => (
        <option key={d.code} value={d.code}>{d.ml} ({d.name})</option>
      ))}
    </select>
  );
}

/** Mandalam dropdown filtered by district. For "Outside Kerala" a free-text box (state / place) is shown instead. */
export function ConstituencySelect({ district, value, onChange, invalid }: { district: string; value: string; onChange: (v: string) => void; invalid?: boolean }) {
  const code = normalizeDistrict(district);
  const raw = String(value ?? '').trim();
  if (code === 'OUT') {
    return (
      <input
        value={raw}
        onChange={e => onChange(e.target.value)}
        placeholder="സംസ്ഥാനം / സ്ഥലം (State / place)"
        className={`${base} ${invalid ? 'border-rose-500 bg-rose-50/50' : 'border-slate-300'}`}
      />
    );
  }
  const list = constituenciesFor(code);
  const canon = normalizeConstituency(raw, code);
  const selected = canon && list.includes(canon) ? canon : raw;
  return (
    <select
      value={selected}
      disabled={!code}
      onChange={e => onChange(e.target.value)}
      className={`${base} ${invalid ? 'border-rose-500 bg-rose-50/50' : 'border-slate-300'} disabled:bg-slate-100 disabled:text-slate-400`}
    >
      <option value="">{code ? 'മണ്ഡലം തിരഞ്ഞെടുക്കുക (Select mandalam)' : 'ആദ്യം ജില്ല തിരഞ്ഞെടുക്കുക (Select district first)'}</option>
      {raw && !list.includes(selected) && <option value={raw}>{raw} — ശരിയാക്കുക (please re-select)</option>}
      {list.map(c => <option key={c} value={c}>{c}</option>)}
    </select>
  );
}
