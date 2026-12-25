/**
 * Střih a řeč (0.39.0): kdy se smí stříhat, když někdo mluví.
 *
 * AI pozná, co je důležité, ale na vteřinu přesné časy jí nejdou - konec střihu proto často padl
 * doprostřed věty. Tady se kraje střihů srovnají podle přepisu: buď se počká, až člověk domluví, nebo
 * se skončí dřív, než začne. Vybírá se místo, které přeruší nejmíň lidí a je nejblíž tomu, co chtěla AI.
 * Když AI označí střih "loose" (řeč tam není důležitá, šum v pozadí), nechá se být.
 *
 * Čistá logika - má test (tests/aiSpeech.test.mjs).
 */
import { shiftCutStart, type AiCutFx } from './aiEffects';

export type SpeechLine = { t0: number; t1: number; who: string; text: string; kind?: string };
type Cut = { clip: string; start: number; end: number; loose?: boolean } & AiCutFx;

const r2 = (n: number) => Math.round(n * 100) / 100;
/** Kolik vteřin od kraje, který navrhla AI, se ještě hledá lepší místo (ven ze střihu / dovnitř). */
export const SPEECH_REACH_OUT = 5;
export const SPEECH_REACH_IN = 2.5;
const MIN_LENGTH = 1.2;
/** Přerušená věta "stojí" tolik co tolik vteřin posunu; přeskok mezi dvěma kusy jedné věty méně. */
const COST_LINE = 8;
const COST_SENTENCE = 4;

/** Jen řeč (i hlasy, kterým nebylo rozumět; bez smíchu, střelby, popisu obrazu), seřazená. */
export function spokenLines(lines: readonly SpeechLine[]): SpeechLine[] {
  return lines.filter((l) => l.text.trim() !== '' && l.t1 > l.t0 && (l.kind === 'voices' || (!l.kind && !['sound', 'scene', 'audio'].includes(l.who)))).sort((a, b) => a.t0 - b.t0);
}

/** Jak moc vadí střihnout klip v čase `t`: 0 = nikdo nemluví a žádná věta neběží. */
export function speechCost(lines: readonly SpeechLine[], t: number): number {
  let cost = 0;
  for (const l of lines) if (t > l.t0 + 0.12 && t < l.t1 - 0.12) cost += COST_LINE;
  if (cost > 0) return cost;
  // Dlouhá věta bývá v přepisu rozdělená na víc řádků hned za sebou - mezi nimi se nestříhá taky.
  for (const a of lines) {
    if (/[.!?…]["')\]]*\s*$/.test(a.text) || t < a.t1 - 0.12) continue;
    const b = lines.find((x) => x !== a && x.who === a.who && x.t0 >= a.t1 - 0.1 && x.t0 - a.t1 < 0.25);
    if (b && t <= b.t0 + 0.12) return COST_SENTENCE;
  }
  return 0;
}

const END_TAIL = 0.25;
const START_LEAD = 0.15;

function bestEdge(lines: readonly SpeechLine[], side: 'start' | 'end', t: number, lo: number, hi: number): number {
  const options = [t];
  for (const l of lines) {
    if (l.t1 < lo - 1 || l.t0 > hi + 1) continue;
    // Za větou: krátký dojezd, ale ne do další věty. Před větou: krátký náběh, ale ne do té předchozí.
    const next = lines.reduce((m, x) => (x !== l && x.t0 >= l.t1 - 0.05 ? Math.min(m, x.t0) : m), Infinity);
    const prev = lines.reduce((m, x) => (x !== l && x.t1 <= l.t0 + 0.05 ? Math.max(m, x.t1) : m), -Infinity);
    options.push(Math.min(l.t1 + (side === 'end' ? END_TAIL : 0.05), Math.max(l.t1, next - 0.02)));
    options.push(Math.max(l.t0 - (side === 'start' ? START_LEAD : 0.05), Math.min(l.t0, prev + 0.02)));
  }
  const out = side === 'end' ? 1 : -1;
  let best = t;
  let bestCost = Infinity;
  for (const x of options) {
    if (x !== t && (x < lo || x > hi)) continue;
    const move = (x - t) * out;
    // Prodloužit (nechat domluvit) je levnější než useknout kus, který AI chtěla.
    const cost = speechCost(lines, x) + (move >= 0 ? move : -move * 1.5);
    if (cost < bestCost - 1e-6) {
      best = x;
      bestCost = cost;
    }
  }
  return r2(best);
}

/** Vteřiny (od začátku střihu), kde má střih efekt vázaný na okamžik - o ten se posunem kraje nesmí přijít. */
function effectTimes(cut: Cut): number[] {
  return [...(cut.hits ?? []), ...(cut.scene ?? []), ...(cut.ramp ? [cut.ramp] : []), ...(cut.freeze ? [cut.freeze] : []), ...(cut.detail ? [cut.detail] : []), ...(cut.insert ? [cut.insert] : []), ...(cut.sfx ? [{ at: cut.sfxAt ?? 0 }] : [])].map((x) => x.at);
}

/**
 * Srovná kraje střihů podle řeči. `fixed` = kraje, které se nesmí posunout ven (společná chvíle už
 * je v jiném střihu) nebo vůbec (hráč si je nastavil sám).
 */
export function keepSpeech<C extends Cut>(
  cuts: readonly C[],
  linesOf: (clip: string) => readonly SpeechLine[],
  duration: (clip: string) => number,
  fixed: (cut: C, side: 'start' | 'end') => 'free' | 'inward' | 'fixed' = () => 'free'
): C[] {
  const out = [...cuts];
  const cache = new Map<string, SpeechLine[]>();
  for (let i = 0; i < out.length; i++) {
    const asked = cuts[i];
    if (asked.loose) continue;
    if (!cache.has(asked.clip)) cache.set(asked.clip, spokenLines(linesOf(asked.clip)));
    const lines = cache.get(asked.clip)!;
    if (lines.length === 0) continue;
    const others = out.filter((c, j) => j !== i && c.clip === asked.clip);
    let cut = out[i];
    const fx = effectTimes(cut);

    const startRule = fixed(asked, 'start');
    // Dva střihy, které na sebe v klipu přímo navazují, řeč nepřeruší.
    if (startRule !== 'fixed' && !others.some((o) => Math.abs(o.end - cut.start) < 0.3)) {
      const lo = Math.max(0, startRule === 'inward' ? cut.start : cut.start - SPEECH_REACH_OUT, ...others.filter((o) => o.end <= cut.start).map((o) => o.end));
      const hi = Math.min(cut.start + SPEECH_REACH_IN, cut.end - MIN_LENGTH, ...fx.map((at) => cut.start + at));
      const start = bestEdge(lines, 'start', cut.start, lo, hi);
      if (Math.abs(start - cut.start) >= 0.03) cut = shiftCutStart(cut, start - cut.start);
    }
    const endRule = fixed(asked, 'end');
    if (endRule !== 'fixed' && !others.some((o) => Math.abs(o.start - cut.end) < 0.3)) {
      const last = Math.max(MIN_LENGTH, ...effectTimes(cut).map((at) => at + 0.3));
      const lo = Math.max(cut.end - SPEECH_REACH_IN, cut.start + last);
      const hi = Math.min(duration(cut.clip) || cut.end, endRule === 'inward' ? cut.end : cut.end + SPEECH_REACH_OUT, ...others.filter((o) => o.start >= cut.end).map((o) => o.start));
      const end = bestEdge(lines, 'end', cut.end, lo, hi);
      if (Math.abs(end - cut.end) >= 0.03) cut = { ...cut, end };
    }
    out[i] = cut;
  }
  return out;
}

/**
 * Montáž jen na přání: mimo styl Montáž (a bez vlastního zadání hráče) z plánu zmizí, co dělá z videa
 * herní edit na hudbu. Zůstanou nejvýš dvě jemná přiblížení na úder a jedna rampa.
 */
export function calmEffects<C extends AiCutFx>(cuts: readonly C[], style: string): C[] {
  let hits = 0;
  let ramps = 0;
  return cuts.map((cut) => {
    const next: C = { ...cut };
    delete next.pulse;
    if (next.filter === 'teal' || next.filter === 'neon') delete next.filter;
    if (style !== 'cinematic') delete next.bars;
    if (style !== 'meme') delete next.textStyle;
    if (next.hits) {
      const keep = next.hits.slice(0, Math.max(0, 2 - hits)).map((x) => ({ ...x, kind: 'punch' as const }));
      hits += keep.length;
      if (keep.length > 0) next.hits = keep;
      else delete next.hits;
    }
    if (next.ramp && ++ramps > 1) delete next.ramp;
    if (!next.ramp && !next.hits) delete next.blur;
    return next;
  });
}
