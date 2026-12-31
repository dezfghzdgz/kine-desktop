/**
 * Sestřih přímo pro YouTube (0.42.0). YouTube měří hlavně to, kolik lidí vydrží prvních 30 vteřin a jak
 * daleko dokoukají - podle toho se video staví: na začátku ukázka toho nejlepšího (utnutá těsně před
 * pointou), pak hned děj, žádné hluché místo, změna co chvíli a konec hned po poslední silné chvíli.
 * AI to dostane v zadání (youtubeBrief) a počítač pak pohlídá to, co se dá spočítat (tidyYoutube).
 */
import { spokenLines } from './aiSpeech';
import { cutOutputSeconds } from './aiEffects';
import type { AiClipInfo, AiCut, AiPlan } from './aiEdit';

/** Ukázka na začátku (s). */
export const HOOK_MIN = 2.5;
export const HOOK_MAX = 6;
/** Tak dlouhý střih bez jediné změny v obraze už lidi pouští. */
const STILL_CUT = 14;
/** YouTube bere kapitoly od tří a každá aspoň 10 s. */
const CHAPTER_MIN = 10;

export function youtubeBrief(brief: string): string {
  return [
    'OUTPUT FORMAT - one horizontal YouTube video built for audience retention. Structure: (1) COLD OPEN: the FIRST cut is a 3-6 second teaser of the single strongest moment of the whole material, cut off right BEFORE its pay-off, so people stay to see how it ends. No greeting, no logo, no title card. The full moment comes later in its place - this one repeat is intended. (2) Right after the teaser start the story: the first full scene must explain within 10 seconds what is going on. (3) Order the scenes so tension grows; put the strongest full moment in the last third, and a second strong one near the middle where viewers usually leave. (4) No dead air: cut waiting, walking, menus and repeated talk; every scene must add something new. (5) Change something in the picture at least every 10-15 seconds (cut, zoom, text, sound). (6) End within 3 seconds after the last pay-off or reaction - no slow outro. Title: max 60 characters, curiosity without lying about what happens in the video. Give each cut a short "note" that works as a chapter name.',
    ...(brief ? [brief] : []),
  ].join('\n\n');
}

const r2 = (n: number) => Math.round(n * 100) / 100;
type Peak = { t: number; strength: number };
type Moment = { clip: string; t: number; score: number };

/** Silné chvíle klipu: co ohlásila hra, smích a křik, popis dění od AI, nejhlasitější rány. */
function moments(clip: AiClipInfo, peaks: readonly Peak[]): Moment[] {
  return [
    ...(clip.happened ?? []).map((e) => ({ t: e.t, score: e.big ? 60 : 40 })),
    ...clip.lines.filter((l) => l.kind === 'shout' || l.kind === 'laugh').map((l) => ({ t: l.t0, score: (l.kind === 'shout' ? 22 : 18) + Math.min(8, (l.t1 - l.t0) * 2) })),
    ...clip.lines.filter((l) => l.kind === 'scene' && (l.interest ?? 0) >= 2).map((l) => ({ t: l.t0, score: 12 * (l.interest ?? 2) })),
    ...peaks.filter((p) => p.strength >= 3).map((p) => ({ t: p.t, score: 5 + Math.min(5, p.strength) })),
  ].map((m) => ({ ...m, clip: clip.id }));
}

/** Je první střih ukázka? Krátký a stejná chvíle je ve videu ještě jednou celá. */
export function isHook(cuts: readonly AiCut[]): boolean {
  const [first, ...rest] = cuts;
  if (!first || cutOutputSeconds(first) > HOOK_MAX + 4) return false;
  return rest.some((c) => c.clip === first.clip && c.start < first.end && c.end > first.end + 0.3);
}

/** Úklid návrhu pro YouTube (od AI i bez ní). */
export function tidyYoutube(plan: AiPlan, clips: readonly AiClipInfo[], peaksOf: (id: string) => readonly Peak[]): AiPlan {
  if (plan.cuts.length === 0) return plan;
  const info = new Map(clips.map((c) => [c.id, c]));
  let cuts = plan.cuts.map((c) => ({ ...c }));
  const inVideo = (m: Moment, list: readonly AiCut[]) => list.findIndex((c) => c.clip === m.clip && m.t > c.start + 0.5 && m.t < c.end - 0.3);
  const all = clips.flatMap((c) => moments(c, peaksOf(c.id))).sort((a, b) => b.score - a.score);

  // 1) Konec: hned po poslední silné chvíli nebo větě (aspoň 1,5 s doznění), ne naprázdno.
  const last = cuts[cuts.length - 1];
  const lastLines = spokenLines(info.get(last.clip)?.lines ?? []);
  const lastEvent = Math.max(
    ...all.filter((m) => m.clip === last.clip && m.t >= last.start && m.t < last.end).map((m) => m.t + 1),
    ...lastLines.filter((l) => l.t0 < last.end && l.t1 > last.start).map((l) => Math.min(l.t1, last.end)),
    -1
  );
  if (lastEvent > last.start && last.end - lastEvent > 3) last.end = r2(Math.max(last.start + 3, lastEvent + 1.8));

  // 2) Začátek: ukázka nejlepší chvíle, utnutá kousek před ní. Když ji AI udělala, nesahat na ni.
  if (!isHook(cuts) && cuts.length > 0) {
    const total = cuts.reduce((n, c) => n + cutOutputSeconds(c), 0);
    const best = all.find((m) => {
      const k = inVideo(m, cuts);
      // Co je hned na začátku, to se samo ukáže - ukázka by byla dvakrát po sobě.
      return k >= 0 && (k > 0 || m.t - cuts[0].start > 12);
    });
    if (best && total >= 20) {
      const home = cuts[inVideo(best, cuts)];
      const end = r2(best.t - 0.15);
      const start = r2(Math.max(0, home.start, end - 4));
      if (end - start >= HOOK_MIN) {
        const { transition: _t, card: _c, ...opening } = cuts[0];
        cuts = [{ clip: best.clip, start, end, note: '', push: true, zoom: 1.12 }, { ...opening, transition: 'flash' }, ...cuts.slice(1)];
      }
    }
  }
  // Ukázka nikdy nezačíná titulkovou kartou ani přechodem.
  if (cuts[0]) {
    const { transition: _t, card: _c, ...first } = cuts[0];
    cuts[0] = first;
  }

  // 3) Dlouhý střih, ve kterém se nic nemění: jemné přiblížení, ať obraz žije.
  cuts = cuts.map((c) => {
    const busy = c.zoom || c.push || c.hits?.length || c.keys?.length || c.ramp || c.speed || c.scene?.length || c.freeze || c.insert || c.text;
    return cutOutputSeconds(c) > STILL_CUT && !busy ? { ...c, zoom: 1.1, push: true } : c;
  });
  const title = plan.title.length > 70 ? `${plan.title.slice(0, 67).replace(/\s+\S*$/, '')}…` : plan.title;
  return { ...plan, title, cuts };
}

const stamp = (s: number) => {
  const n = Math.floor(s);
  const mm = Math.floor((n % 3600) / 60);
  const ss = String(n % 60).padStart(2, '0');
  return n >= 3600 ? `${Math.floor(n / 3600)}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
};

/** Kapitoly do popisu (YouTube je pozná samy); null = na kapitoly je video moc krátké nebo střihy nemají názvy. */
export function youtubeChapters(cuts: readonly AiCut[]): string | null {
  const list: { at: number; name: string }[] = [];
  let at = 0;
  for (const c of cuts) {
    const seconds = cutOutputSeconds(c);
    const name = c.note.trim().slice(0, 60);
    // Kapitola je jen scéna, která sama vydrží 10 s; ukázka na začátku patří k té první.
    if (name && seconds >= CHAPTER_MIN) list.push({ at: list.length === 0 ? 0 : at, name });
    at += seconds;
  }
  return list.length >= 3 ? list.map((c) => `${stamp(c.at)} ${c.name}`).join('\n') : null;
}
