/**
 * Slova přes obraz a dva styly střihu, které na nich stojí (0.43.0):
 *   - story ("Filmové hlášky"): celá hláška, slova naskakují tak, jak je člověk říká, hudba se pod ní
 *     ztiší; mezi hláškami krátké záběry akce;
 *   - words ("Velká slova"): slova hráče přes celý obraz, každé na dobu hudby, pod nimi klidné záběry.
 * Počítač hlídá časy (řeč, doby), AI vybírá chvíle. Čistá logika - test tests/aiWords.test.mjs.
 */
import { AI_WORDS_MAX, cutOutputSeconds, cutTimeIn, sanitizeCutFx, type AiCutFx, type AiWord, type AiWords } from './aiEffects';
import { spokenLines, type SpeechLine } from './aiSpeech';
import { montageMoments, type MontageClip } from './aiMontage';
import type { AiClipInfo, AiCut } from './aiEdit';

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Vlastní slova hráče: každý řádek je jedna věta (mezi řádky je pauza). */
export const AI_WORDS_TEXT_MAX = 800;
export function aiWordsTextOf(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f{}\\]/g, ' ').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').slice(0, AI_WORDS_TEXT_MAX)
    : '';
}
export const wordLines = (text: string): string[][] => text.split('\n').map((l) => l.split(/\s+/).filter(Boolean)).filter((l) => l.length > 0);

/** Slova řeči ve střihu s časem od začátku střihu. Jen věty, které ve střihu zazní (skoro) celé. */
export function spokenWords(cut: { start: number; end: number }, lines: readonly SpeechLine[]): AiWord[] {
  const out: AiWord[] = [];
  for (const l of [...spokenLines(lines)].sort((a, b) => a.t0 - b.t0)) {
    if (l.t0 < cut.start - 0.25 || l.t1 > cut.end + 0.4) continue;
    // Dva lidi přes sebe: vyhrává, kdo začal - dvě hlášky naráz se přečíst nedají.
    if (out.length > 0 && l.t0 - cut.start < out[out.length - 1].at + 0.1) continue;
    const words = l.text.replace(/[{}\\]/g, ' ').split(/\s+/).filter(Boolean);
    const total = words.reduce((n, w) => n + w.length + 1.5, 0);
    const span = Math.max(0.2, (l.t1 - l.t0) * 0.95);
    let at = l.t0 - cut.start;
    for (const text of words) {
      out.push({ at: r2(Math.max(0, at)), text });
      at += (span * (text.length + 1.5)) / total;
    }
  }
  return out.filter((w) => w.at < cut.end - cut.start - 0.1).slice(0, AI_WORDS_MAX);
}

/** Kdy v hotovém videu které slovo padne: věty rozložené po celé délce, uvnitř slovo na (každou druhou) dobu. */
export function placeWords(lines: readonly (readonly string[])[], total: number, beats: readonly number[] | null): AiWord[] {
  const raw = beats && beats.length > 1 ? beats : Array.from({ length: Math.floor(total / 0.5) }, (_, i) => 0.3 + i * 0.5);
  const grid: number[] = [];
  // Rychlejší než 0,3 s na slovo už se nedá číst (rychlá hudba = každá druhá doba).
  for (const b of raw) if (b >= 0.15 && b <= total - 0.35 && (grid.length === 0 || b - grid[grid.length - 1] >= 0.3)) grid.push(b);
  const all = lines.reduce((n, l) => n + l.length, 0);
  if (all === 0 || grid.length === 0) return [];
  const out: AiWord[] = [];
  let used = 0;
  let free = 0;
  for (const line of lines) {
    const slot = (grid.length * line.length) / all;
    let k = Math.max(free, Math.floor((grid.length * used) / all));
    const step = Math.max(1, Math.min(2, Math.floor(slot / line.length)));
    for (const text of line) {
      if (k >= grid.length) return out;
      out.push({ at: r2(grid[k]), text });
      k += step;
    }
    free = k;
    used += line.length;
  }
  return out;
}

/** Slova v čase videa rozdělí do střihů (a z těch, které už slova měly, je nahradí). */
export function wordsIntoCuts<C extends AiCut>(cuts: readonly C[], words: readonly AiWord[]): C[] {
  let t = 0;
  return cuts.map((cut, i) => {
    const from = t + (cut.card?.dur ?? 0);
    t += cutOutputSeconds(cut);
    const last = i === cuts.length - 1;
    // Slovo těsně před koncem střihu by jen bliklo: patří až na začátek dalšího.
    const list = words.filter((w) => w.at >= (i === 0 ? 0 : from - (cut.card?.dur ?? 0) - 0.18) && w.at < t - (last ? 0 : 0.18)).map((w) => ({ at: r2(cutTimeIn({ ...cut, card: undefined }, Math.max(0, w.at - from))), text: w.text }));
    const { words: _w, ...rest } = cut;
    return (list.length > 0 ? { ...rest, words: { style: 'big' as const, list: list.slice(0, AI_WORDS_MAX) } } : rest) as C;
  });
}

/** Velká slova znovu na (jiné) doby - po změně hudby nebo jejího začátku. */
export function rebeatWords<C extends AiCut>(cuts: readonly C[], beats: readonly number[]): C[] {
  const lines: string[][] = [];
  for (const c of cuts) if (c.words?.style === 'big') lines.push(c.words.list.map((w) => w.text));
  return lines.length > 0 ? wordsIntoCuts(cuts, placeWords(lines, cuts.reduce((n, c) => n + cutOutputSeconds(c), 0), beats)) : [...cuts];
}

/** Co z efektů pod velkými slovy ruší: obraz má být klidný, hýbou se slova. */
function quiet<C extends AiCut>(cut: C): C {
  const next: C = { ...cut };
  for (const k of ['text', 'textStyle', 'scene', 'shake', 'hits', 'ramp', 'pulse', 'blur', 'detail'] as const) delete next[k];
  return next;
}

/** Styl "Velká slova": klidné záběry a slova na doby. Bez slov od hráče vezme nápisy od AI, jinak řeč z klipů. */
export function dressWords<C extends AiCut>(cuts: readonly C[], o: { text: string; beats: readonly number[] | null; linesOf: (clip: string) => readonly SpeechLine[]; each?: boolean }): C[] {
  const own = wordLines(o.text);
  const lines = own.length > 0 ? own : wordLines(cuts.map((c) => c.text ?? '').join('\n'));
  const look = cuts.map((c) => c.filter).find(Boolean) ?? 'cinematic';
  const calm = cuts.map((c) => {
    const cut = quiet(c);
    cut.filter ??= look;
    if (!cut.zoom && !cut.keys && !cut.speed && !cut.freeze) Object.assign(cut, { zoom: 1.1, push: true });
    return cut;
  });
  if (lines.length === 0)
    return calm.map((cut) => {
      const list = spokenWords(cut, o.linesOf(cut.clip));
      return list.length > 0 ? { ...cut, words: { style: 'big' as const, list } } : cut;
    });
  // Několik krátkých videí: každé je samostatné, slova dostane každé celá.
  if (o.each) return calm.flatMap((cut) => wordsIntoCuts([cut], placeWords(lines, cutOutputSeconds(cut), o.beats)));
  return wordsIntoCuts(calm, placeWords(lines, calm.reduce((n, c) => n + cutOutputSeconds(c), 0), o.beats));
}

/** Styl "Filmové hlášky": řeč po slovech a klid v obraze, mezi tím akce s údery na skutečné rány. */
export function dressStory<C extends AiCut>(cuts: readonly C[], linesOf: (clip: string) => readonly SpeechLine[], peaksOf: (clip: string) => readonly { t: number; strength: number }[]): C[] {
  const look = cuts.map((c) => c.filter).find(Boolean) ?? 'cinematic';
  return cuts.map((raw, i) => {
    const list = spokenWords(raw, linesOf(raw.clip));
    let cut: C = { ...raw };
    cut.filter ??= look;
    cut.bars = true;
    if (list.length > 0) {
      cut = quiet(cut);
      // Zrychlený nebo zastavený hlas by hlášku zabil.
      delete cut.speed;
      delete cut.freeze;
      cut.words = { style: 'quote', list };
      if (!cut.zoom && !cut.keys) Object.assign(cut, { zoom: 1.1, push: true });
    } else {
      delete cut.text;
      delete cut.textStyle;
      if (!cut.hits?.length) {
        const best = peaksOf(cut.clip).filter((p) => p.t > cut.start + 0.05 && p.t < cut.end - 0.1).sort((a, b) => b.strength - a.strength || a.t - b.t).slice(0, 2);
        const kind = i === cuts.length - 1 ? ('slam' as const) : ('punch' as const);
        if (best.length > 0) cut.hits = best.map((p, k) => ({ at: r2(p.t - cut.start), kind: k === 0 ? kind : ('punch' as const) })).sort((a, b) => a.at - b.at);
      }
    }
    if (i === 0 && !cut.card) cut.transition ??= 'fade';
    return cut;
  });
}

export type Quote = { clip: string; start: number; end: number; score: number; order: number };
/** Hlášky: věta (nebo dvě těsně po sobě od stejného člověka) dlouhá tak, aby se dala přečíst. */
export function quotesOf(clips: readonly AiClipInfo[]): Quote[] {
  const out: Quote[] = [];
  clips.forEach((clip, order) => {
    const said = [...spokenLines(clip.lines)].sort((a, b) => a.t0 - b.t0);
    const joined: { t0: number; t1: number; who: string; text: string }[] = [];
    for (const l of said) {
      const prev = joined[joined.length - 1];
      if (prev && prev.who === l.who && l.t0 - prev.t1 < 0.45 && l.t1 - prev.t0 <= 6 && !/[.!?…]$/.test(prev.text.trim())) Object.assign(prev, { t1: l.t1, text: `${prev.text} ${l.text}` });
      else joined.push({ t0: l.t0, t1: l.t1, who: l.who, text: l.text });
    }
    const events = [...(clip.happened ?? []).map((e) => e.t), ...clip.lines.filter((l) => l.kind === 'laugh' || l.kind === 'shout').map((l) => l.t0)];
    for (const q of joined) {
      const words = q.text.split(/\s+/).filter(Boolean).length;
      const length = q.t1 - q.t0;
      if (words < 2 || words > 18 || length < 0.5 || length > 7) continue;
      // Hláška těsně před akcí nebo po ní, krátká a s důrazem, je lepší než dlouhé vysvětlování.
      const near = events.some((t) => t > q.t0 - 5 && t < q.t1 + 5) ? 3 : 0;
      const score = near + (words >= 3 && words <= 10 ? 2 : 0) + (/[!?]/.test(q.text) ? 1 : 0);
      out.push({ clip: clip.id, start: r2(Math.max(0, q.t0 - 0.25)), end: r2(Math.min(clip.durationSeconds, q.t1 + 0.45)), score, order });
    }
  });
  return out.sort((a, b) => b.score - a.score || a.order - b.order || a.start - b.start);
}

/** Filmový edit bez AI: hláška, dvě rány, hláška... a nejsilnější chvíle na konec. Bez řeči vrátí []. */
export function storyCuts(clips: readonly AiClipInfo[], momentsOf: (id: string) => MontageClip['moments'], target: number): AiCut[] {
  const quotes = quotesOf(clips);
  if (quotes.length === 0) return [];
  const order = new Map(clips.map((c, i) => [c.id, i]));
  const time = (a: { clip: string; start: number }, b: { clip: string; start: number }) => order.get(a.clip)! - order.get(b.clip)! || a.start - b.start;
  const taken: { clip: string; start: number; end: number }[] = [];
  const free = (x: { clip: string; start: number; end: number }) => !taken.some((y) => y.clip === x.clip && x.start < y.end && x.end > y.start);
  const picked: Quote[] = [];
  let seconds = 0;
  for (const q of quotes) {
    // Řeč smí zabrat něco přes polovinu videa, zbytek je akce; jedna hláška tam ale být musí.
    if (picked.length > 0 && seconds + (q.end - q.start) > target * 0.55) continue;
    if (picked.length >= 12 || !free(q)) continue;
    picked.push(q);
    taken.push(q);
    seconds += q.end - q.start;
  }
  const action: { clip: string; start: number; end: number }[] = [];
  let left = target - seconds;
  for (const m of montageMoments(clips.map((c) => ({ id: c.id, durationSeconds: c.durationSeconds, moments: momentsOf(c.id) })))) {
    if (action.length >= 26 || (left < 1.2 && action.length > 0)) break;
    const dur = clips[m.order].durationSeconds;
    // Nejlepší chvíle (první v seznamu) půjde na konec a dostane víc místa.
    const x = { clip: m.clip, start: r2(Math.max(0, m.t - (action.length === 0 ? 1.4 : 0.7))), end: r2(Math.min(dur, m.t + (action.length === 0 ? 1.6 : 0.9))) };
    if (x.end - x.start < 0.6 || !free(x)) continue;
    action.push(x);
    taken.push(x);
    left -= x.end - x.start;
  }
  const finale = action.shift();
  picked.sort(time);
  action.sort(time);
  const cuts: AiCut[] = [];
  const add = (x: { clip: string; start: number; end: number }) => cuts.push({ clip: x.clip, start: x.start, end: x.end, note: '' });
  picked.forEach((q, i) => {
    add(q);
    const upto = Math.round((action.length * (i + 1)) / picked.length);
    const done = Math.round((action.length * i) / picked.length);
    action.slice(done, upto).forEach(add);
  });
  if (finale) add(finale);
  return cuts;
}

/** Úprava plánu slovy: AI pole `words` nevrací, slova se vrátí ke stejným střihům (posunutá podle nového začátku). */
export function keepWords<C extends AiCut>(cut: C, old: (AiCutFx & { clip: string; start: number; end: number }) | undefined): C {
  const words = old ? sanitizeCutFx(old).words : undefined;
  if (!old || !words || cut.words) return cut;
  const list = words.list.map((w) => ({ ...w, at: r2(w.at + old.start - cut.start) })).filter((w) => w.at >= 0 && w.at < cut.end - cut.start);
  return list.length > 0 ? { ...cut, words: { ...words, list } } : cut;
}

/** Nový text ke slovům střihu: stejný počet slov si nechá časy, jinak se rozloží rovnoměrně. */
export function retextWords(words: AiWords | undefined, text: string, seconds: number, style: AiWords['style'] = words?.style ?? 'big'): AiWords | undefined {
  const next = text.replace(/[\u0000-\u001f{}\\]/g, ' ').split(/\s+/).filter(Boolean).slice(0, AI_WORDS_MAX);
  if (next.length === 0) return undefined;
  const old = words?.list ?? [];
  if (old.length === next.length) return { style, list: old.map((w, i) => ({ at: w.at, text: next[i] })) };
  const from = old[0]?.at ?? 0.1;
  const to = Math.max(from + 0.2, Math.min(seconds - 0.2, old.length > 1 ? Math.max(old[old.length - 1].at, from + next.length * 0.3) : from + next.length * 0.45));
  return { style, list: next.map((t, i) => ({ at: r2(from + ((to - from) * i) / Math.max(1, next.length - 1)), text: t })) };
}
