/**
 * Dohled nad efekty v plánu od AI (0.43.2). AI obraz vidí jen po vteřině, takže zvuky dává vedle a když
 * si neví rady, přidá emoji. Tady to podle změřených věcí (rány ve zvuku, události hry, řeč, stojící obraz)
 * spraví počítač:
 *   - zvukový efekt zůstane jen tam, kde se něco opravdu stalo, ne přes řeč a ne pořád dokola;
 *   - emoji a "BOOM" mají místo jen v Meme a TikToku; jinde je nahradí pohyb kamery na skutečné ráně;
 *   - hluché místo bez řeči se zrychlí, nejlepší chvíle zpomalí.
 * Montáž, Filmové hlášky, Velká slova a Klidný mají vlastní pravidla. Čistá logika - test tests/aiDirector.test.mjs.
 */
import { cutOutputSeconds, type AiCutFx, type AiStyle } from './aiEffects';
import { spokenLines, type SpeechLine } from './aiSpeech';

type Cut = { clip: string; start: number; end: number } & AiCutFx;
type Peak = { t: number; strength: number };
export type DirectorFacts = {
  linesOf: (clip: string) => readonly SpeechLine[];
  peaksOf: (clip: string) => readonly Peak[];
  /** Co ohlásila hra (zabití, gól). */
  eventsOf: (clip: string) => readonly { t: number; big?: boolean }[];
};
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Nejvýš jeden zvukový efekt za tolik vteřin videa. */
export const SOUND_EVERY = 6;
const NEAR = 0.45;

/** Pokyn pro AI: čím vyprávět, než sáhne po emoji (jde do zadání, server ho nemusí znát). */
export const AI_CRAFT_PROMPT =
  'Tools to prefer, in this order: the choice and length of cuts; pace (speed 1.5-2 for walking and waiting nobody talks over, "ramp" or speed 0.5 on the single best instant); camera ("zoom" with "push" on a reaction, a "punch" hit exactly on an impact); "freeze" before a punchline; "detail" on a small thing that matters; transitions between places. Emoji, stickers and bursts are the last resort, not decoration. A sound effect must sit exactly on something visible or audible (a hit, a shot, a freeze, a transition), never over someone talking, and never just to fill silence.';

/** Zvukový efekt jen tam, kde má proč být; jinak pryč. */
export function fitSounds<C extends Cut>(cuts: readonly C[], f: DirectorFacts): C[] {
  let t = 0;
  let last = -Infinity;
  let lastKind = '';
  return cuts.map((cut) => {
    const from = t;
    t += cutOutputSeconds(cut);
    if (!cut.sfx) return cut;
    const { sfx, sfxAt, ...rest } = cut;
    const without = rest as unknown as C;
    const at = sfxAt ?? 0;
    const real = cut.start + at;
    const onPeak = f.peaksOf(cut.clip).some((p) => Math.abs(p.t - real) <= NEAR && p.strength >= 2) || f.eventsOf(cut.clip).some((e) => Math.abs(e.t - real) <= 0.8);
    const onEdit = (cut.freeze && Math.abs(cut.freeze.at - at) <= NEAR) || (cut.ramp && Math.abs(cut.ramp.at - at) <= NEAR) || (cut.scene ?? []).some((s) => Math.abs(s.at - at) <= NEAR) || (at <= 0.3 && !!(cut.transition || cut.card));
    // Svist patří k přechodu, náběh končí na ráně; ostatní na událost, nebo na efekt v obraze.
    const fits = sfx === 'whoosh' ? onEdit : sfx === 'riser' ? onPeak || onEdit : onPeak || onEdit;
    if (!fits) return without;
    const talking = spokenLines(f.linesOf(cut.clip)).some((l) => real > l.t0 + 0.15 && real < l.t1 - 0.25);
    if (talking && !onPeak) return without;
    const now = from + at;
    if (now - last < SOUND_EVERY || (sfx === lastKind && now - last < SOUND_EVERY * 3)) return without;
    last = now;
    lastKind = sfx!;
    return cut;
  });
}

const PLAIN = /\b(bez|žádn\w*|no|without|ohne|sans|sin)\s+(efekt\w*|effect\w*|effekt\w*|effet\w*|efecto\w*)/i;
const WANTS_EMOJI = /emoji|smajl|smile|sticker|nálepk/i;

/** Pohyb a tempo místo ozdob. `music` = střihy jsou na dobách, délky se nesmí hnout. */
export function directCuts<C extends Cut>(cuts: readonly C[], style: AiStyle, f: DirectorFacts, o: { wish?: string; music?: boolean } = {}): C[] {
  if (style === 'montage' || style === 'story' || style === 'words') return [...cuts];
  const wish = o.wish ?? '';
  let out = fitSounds(cuts, f);
  if (style !== 'meme' && style !== 'tiktok' && !WANTS_EMOJI.test(wish))
    out = out.map((cut) => {
      const scene = (cut.scene ?? []).filter((s) => s.kind !== 'emoji' && s.kind !== 'burst');
      if (scene.length === (cut.scene ?? []).length) return cut;
      const next: C = { ...cut };
      if (scene.length > 0) next.scene = scene;
      else delete next.scene;
      return next;
    });
  if (style === 'calm' || PLAIN.test(wish)) return out;

  const total = out.reduce((n, c) => n + cutOutputSeconds(c), 0);
  const speech = (cut: C) => spokenLines(f.linesOf(cut.clip)).filter((l) => l.t1 > cut.start + 0.2 && l.t0 < cut.end - 0.2);
  /** Nejsilnější chvíle střihu (vteřina klipu) a její síla. */
  const best = (cut: C): { t: number; score: number } | null => {
    const inside = (t: number) => t > cut.start + 0.4 && t < cut.end - 0.35;
    const found = [...f.eventsOf(cut.clip).filter((e) => inside(e.t)).map((e) => ({ t: e.t, score: e.big ? 9 : 6 })), ...f.peaksOf(cut.clip).filter((p) => inside(p.t) && p.strength >= 3).map((p) => ({ t: p.t, score: 3 }))];
    // Událost hry se hlásí na vteřiny - přesný okamžik dá rána vedle ní.
    const top = found.sort((a, b) => b.score - a.score || a.t - b.t)[0];
    if (!top) return null;
    const near = f.peaksOf(cut.clip).filter((p) => Math.abs(p.t - top.t) <= 0.8 && inside(p.t)).sort((a, b) => b.strength - a.strength || Math.abs(a.t - top.t) - Math.abs(b.t - top.t))[0];
    return near ? { t: near.t, score: top.score } : top;
  };
  const free = (cut: C) => !cut.speed && !cut.ramp && !cut.freeze && !cut.keys;
  let ramps = out.filter((c) => c.ramp || (c.speed ?? 1) < 1).length;
  let punches = out.reduce((n, c) => n + (c.hits?.length ?? 0), 0);
  const maxRamps = Math.max(1, Math.min(3, Math.round(total / 25)));
  const maxPunches = Math.max(1, Math.round(total / 7));
  const ranked = out.map((cut, i) => ({ i, best: best(cut) })).filter((x) => x.best).sort((a, b) => b.best!.score - a.best!.score || a.i - b.i);
  const next = out.map((c) => ({ ...c }));
  for (const { i, best: moment } of ranked) {
    const cut = next[i];
    const at = r2(moment!.t - cut.start);
    const quiet = speech(cut).length === 0;
    if (quiet && !o.music && ramps < maxRamps && free(cut) && moment!.score >= 3 && cut.end - cut.start >= 2) {
      // Rampa zrychlí i okolí, proto jen kde nikdo nemluví.
      cut.ramp = { at, slow: 0.5 };
      ramps++;
    } else if (!cut.hits?.length && punches < maxPunches && !cut.keys) {
      cut.hits = [{ at, kind: 'punch' }];
      punches++;
    }
  }
  // Skok na jiné místo: mezi dvěma živými střihy švih nebo průlet se svistem, jinak obyčejný střih. Nejvýš jeden za 9 s.
  let t = 0;
  let last = -Infinity;
  let turn = 0;
  next.forEach((cut, i) => {
    const prev = next[i - 1];
    const from = t;
    t += cutOutputSeconds(cut);
    if (!prev || cut.transition || cut.card || from - last < 9 || cutOutputSeconds(prev) < 1 || cutOutputSeconds(cut) < 1) return;
    if (prev.clip === cut.clip && Math.abs(cut.start - prev.end) < 15) return;
    // Do řeči se nešvihá: předchozí střih nesmí končit a tenhle začínat uprostřed věty.
    const cutsTalk = (clip: string, at: number) => spokenLines(f.linesOf(clip)).some((l) => at > l.t0 + 0.1 && at < l.t1 - 0.1);
    if (cutsTalk(prev.clip, prev.end - 0.2) || cutsTalk(cut.clip, cut.start + 0.2)) return;
    if (style === 'cinematic') cut.transition = turn++ % 2 === 0 ? 'dissolve' : 'light';
    else if (best(prev) || best(cut)) {
      cut.transition = turn++ % 2 === 0 ? 'whip' : 'punch';
      if (!cut.sfx) Object.assign(cut, { sfx: 'whoosh', sfxAt: undefined });
    } else return;
    last = from;
  });
  if (!o.music && style !== 'cinematic')
    for (const cut of next) {
      const length = cut.end - cut.start;
      if (length < 4 || !free(cut) || cut.hits?.length || cut.sfx || cut.scene?.length || cut.insert || cut.detail || speech(cut).length > 0) continue;
      if (f.eventsOf(cut.clip).some((e) => e.t >= cut.start && e.t <= cut.end) || f.peaksOf(cut.clip).some((p) => p.strength >= 2 && p.t >= cut.start && p.t <= cut.end)) continue;
      cut.speed = length >= 7 ? 2 : 1.5;
    }
  return next;
}
