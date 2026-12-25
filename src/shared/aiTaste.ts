/**
 * Styl hráče: AI si pamatuje, jak kdo stříhá. Po každém hotovém videu se porovná návrh AI s tím, co
 * z něj hráč udělal (délky střihů, o kolik posouvá začátky a konce, které efekty přidává a maže), a
 * příště to dostane AI jako zvyklosti; plán bez AI podle nich rovnou upraví kraje a délky.
 * Zůstává v počítači v nastavení, jde vypnout a smazat. Novější videa váží víc než stará.
 */
import { AI_FX_KEYS, AI_FILTERS, AI_TRANSITIONS } from './aiEffects';
import type { AiCut, AiPlan } from './aiEdit';

export type AiTaste = {
  /** Kolik hotových videí se už započítalo. */
  n: number;
  /** Typická délka střihu a celého videa (s). */
  cut: number;
  total: number;
  /** O kolik hráč posouvá začátek (záporné = dřív) a konec (kladné = později) proti návrhu AI (s). */
  lead: number;
  tail: number;
  /** Podíl střihů s efektem v hotovém videu (0-1). */
  fx: Record<string, number>;
  /** Jak často hráč efekt od AI nechá (1 = vždy, 0 = vždy smaže); jen když ho AI navrhla. */
  kept: Record<string, number>;
  /** Oblíbené filtry a přechody (podíl střihů). */
  filters: Record<string, number>;
  transitions: Record<string, number>;
  music: number;
  subs: number;
};

const NEW: AiTaste = { n: 0, cut: 0, total: 0, lead: 0, tail: 0, fx: {}, kept: {}, filters: {}, transitions: {}, music: 0, subs: 0 };
/** Váha nového videa: prvních pár se průměruje, pak má každé další pětinu. */
const weight = (n: number) => Math.max(0.2, 1 / (n + 1));
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const mix = (old: number, now: number, w: number) => r3(old + (now - old) * w);
const IGNORED = new Set(['focus', 'textStyle', 'sfxAt', 'insert', 'filter', 'transition']);

function shares(cuts: readonly AiCut[], get: (c: AiCut) => string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of cuts) {
    const k = get(c);
    if (k) out[k] = (out[k] ?? 0) + 1 / cuts.length;
  }
  return out;
}
function mixMap(old: Record<string, number>, now: Record<string, number>, w: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of new Set([...Object.keys(old), ...Object.keys(now)])) {
    const v = mix(old[k] ?? 0, now[k] ?? 0, w);
    if (v >= 0.02) out[k] = v;
  }
  return out;
}
const has = (c: AiCut, k: string) => (c as unknown as Record<string, unknown>)[k] !== undefined && (c as unknown as Record<string, unknown>)[k] !== false;

/** Nový profil po hotovém videu. `planAi` = návrh, než na něj hráč sáhl (null = stříhal od nuly). */
export function learnTaste(old: AiTaste | null, planAi: AiPlan | null, planFinal: AiPlan, opts: { subtitles: boolean }): AiTaste {
  const t = old ?? NEW;
  const w = weight(t.n);
  const cuts = planFinal.cuts;
  if (cuts.length === 0) return t;
  const len = (c: AiCut) => c.end - c.start;
  const fx: Record<string, number> = {};
  for (const k of AI_FX_KEYS) if (!IGNORED.has(k)) fx[k] = cuts.filter((c) => has(c, k)).length / cuts.length;
  const kept = { ...t.kept };
  let lead = t.lead;
  let tail = t.tail;
  if (planAi && planAi.cuts.length > 0) {
    // Stejné střihy v návrhu a v hotovém videu: nejvíc společného času ve stejném klipu.
    const used = new Set<number>();
    const pairs: { ai: AiCut; mine: AiCut | null }[] = planAi.cuts.map((ai) => {
      let best = -1;
      let most = 0;
      cuts.forEach((c, i) => {
        const both = Math.min(c.end, ai.end) - Math.max(c.start, ai.start);
        if (c.clip === ai.clip && !used.has(i) && both > most) {
          most = both;
          best = i;
        }
      });
      if (best < 0 || most < Math.min(len(ai), len(cuts[best])) * 0.5) return { ai, mine: null };
      used.add(best);
      return { ai, mine: cuts[best] };
    });
    const same = pairs.filter((p): p is { ai: AiCut; mine: AiCut } => !!p.mine);
    if (same.length > 0) {
      const mid = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
      lead = mix(t.lead, Math.max(-4, Math.min(4, mid(same.map((p) => p.mine.start - p.ai.start)))), w);
      tail = mix(t.tail, Math.max(-4, Math.min(4, mid(same.map((p) => p.mine.end - p.ai.end)))), w);
    }
    for (const k of AI_FX_KEYS) {
      if (IGNORED.has(k)) continue;
      const offered = same.filter((p) => has(p.ai, k));
      if (offered.length > 0) kept[k] = mix(kept[k] ?? 1, offered.filter((p) => has(p.mine, k)).length / offered.length, w);
    }
  }
  return {
    n: t.n + 1,
    cut: mix(t.cut, cuts.reduce((n, c) => n + len(c), 0) / cuts.length, w),
    total: mix(t.total, cuts.reduce((n, c) => n + len(c), 0), w),
    lead,
    tail,
    fx: mixMap(t.fx, fx, w),
    kept,
    filters: mixMap(t.filters, shares(cuts, (c) => c.filter), w),
    transitions: mixMap(t.transitions, shares(cuts, (c) => c.transition), w),
    music: mix(t.music, planFinal.music ? 1 : 0, w),
    subs: mix(t.subs, opts.subtitles ? 1 : 0, w),
  };
}

const NAMES: Record<string, string> = { speed: 'speed changes', zoom: 'zoom', push: 'slow push-in', shake: 'shake', text: 'captions on screen', sfx: 'sound effects', card: 'black title cards', scene: 'emoji and stickers', freeze: 'freeze frames', hits: 'hit accents', ramp: 'speed ramps', blur: 'motion blur', bars: 'cinema bars', pulse: 'pulse on the beat', detail: 'detail close-ups', grade: 'colour grading', keys: 'camera moves' };
const top = (m: Record<string, number>, min: number) => Object.entries(m).filter(([, v]) => v >= min).sort((a, b) => b[1] - a[1]);

/** Zvyklosti hráče pro AI; prázdné, dokud není z čeho (aspoň 2 videa). */
export function tasteText(t: AiTaste | null): string {
  if (!t || t.n < 2) return '';
  const out = [`cuts are usually about ${Math.round(t.cut * 10) / 10} s long`];
  if (t.lead <= -0.4) out.push(`starts cuts about ${Math.abs(Math.round(t.lead * 10) / 10)} s earlier than you suggest`);
  if (t.lead >= 0.4) out.push(`starts cuts about ${Math.round(t.lead * 10) / 10} s later than you suggest`);
  if (t.tail >= 0.4) out.push(`lets cuts run about ${Math.round(t.tail * 10) / 10} s longer than you suggest`);
  if (t.tail <= -0.4) out.push(`ends cuts about ${Math.abs(Math.round(t.tail * 10) / 10)} s sooner than you suggest`);
  const likes = top(t.fx, 0.25).map(([k]) => NAMES[k]).filter(Boolean).slice(0, 5);
  if (likes.length > 0) out.push(`often uses: ${likes.join(', ')}`);
  const drops = Object.entries(t.kept).filter(([k, v]) => v <= 0.35 && NAMES[k]).map(([k]) => NAMES[k]).slice(0, 6);
  if (drops.length > 0) out.push(`usually deletes: ${drops.join(', ')} - leave these out`);
  const filter = top(t.filters, 0.4)[0];
  if (filter) out.push(`favourite colour filter: ${filter[0]}`);
  const trans = top(t.transitions, 0.25).map(([k]) => k).slice(0, 3);
  if (trans.length > 0) out.push(`favourite transitions: ${trans.join(', ')}`);
  return `This creator's own editing habits, learned from ${t.n} videos they finished (follow them unless the brief above says otherwise): ${out.join('; ')}.`;
}

/** Plán bez AI podle zvyklostí: kraje střihů posunuté tak, jak je hráč posouvá. */
export function applyTaste<C extends AiCut>(cuts: readonly C[], t: AiTaste | null, clipSeconds: (id: string) => number): C[] {
  if (!t || t.n < 2 || (Math.abs(t.lead) < 0.3 && Math.abs(t.tail) < 0.3)) return [...cuts];
  return cuts.map((c) => {
    const start = Math.max(0, c.start + t.lead);
    const end = Math.min(clipSeconds(c.clip) || c.end, c.end + t.tail);
    return end - start >= 1.5 ? { ...c, start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100 } : c;
  });
}

export function sanitizeTaste(raw: unknown): AiTaste | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : 0);
  const n = Math.floor(num(r.n, 0, 100000));
  if (n < 1) return null;
  const map = (v: unknown, keys: readonly string[]) => {
    const out: Record<string, number> = {};
    if (v && typeof v === 'object') for (const k of keys) if ((v as Record<string, unknown>)[k] !== undefined) out[k] = num((v as Record<string, unknown>)[k], 0, 1);
    return out;
  };
  return { n, cut: num(r.cut, 0, 3600), total: num(r.total, 0, 36000), lead: num(r.lead, -4, 4), tail: num(r.tail, -4, 4), fx: map(r.fx, AI_FX_KEYS), kept: map(r.kept, AI_FX_KEYS), filters: map(r.filters, AI_FILTERS), transitions: map(r.transitions, AI_TRANSITIONS), music: num(r.music, 0, 1), subs: num(r.subs, 0, 1) };
}
