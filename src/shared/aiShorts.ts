/**
 * Z dlouhého videa (nebo víc klipů) několik samostatných krátkých videí na výšku - Shorts, Reels,
 * TikTok a Sparks. Plán je stejný jako u sestřihu, jen každý střih = jedno hotové video.
 */
import { keepSpeech, spokenLines } from './aiSpeech';
import type { AiClipInfo, AiCut, AiPlan } from './aiEdit';

export const SHORTS_FRAMES = ['blur', 'center'] as const;
/** Jak se obraz na šířku vejde na výšku: celý s rozmazanými okraji, nebo výřez prostředku. */
export type ShortsFrame = (typeof SHORTS_FRAMES)[number];
export const shortsFrameOf = (v: unknown): ShortsFrame | undefined => (v === 'blur' || v === 'center' ? v : undefined);

export const SHORT_MIN = 8;
export const SHORT_MAX = 60;
export const SHORTS_MAX = 10;

/** Kolik krátkých videí zkusit: zhruba jedno na minutu a půl záznamu. */
export function shortsCount(totalSeconds: number, clips: number): number {
  return Math.max(1, Math.min(SHORTS_MAX, Math.max(clips > 1 ? Math.min(clips, 5) : 1, Math.round(totalSeconds / 90) + (totalSeconds > 60 ? 1 : 0))));
}

export function shortsBrief(count: number, brief: string): string {
  return [
    `OUTPUT FORMAT - several separate videos, NOT one edit: pick up to ${count} moments that each work as a complete standalone short (YouTube Shorts, Reels, TikTok). Every item in "cuts" is ONE finished short of its own: 15-50 seconds, one continuous piece of the recording, no title cards, no transitions. Each must make sense to someone who sees nothing else: start right before the thing that sets it up (the first 2 seconds must already be interesting), include the pay-off and the reaction, and end soon after it. Moments must not overlap and must differ from each other. Put them in order from the strongest. Write a catchy title for that short (max 60 characters, same language as the title) into its "note". Return fewer if there are not enough good moments.`,
    ...(brief ? [brief] : []),
  ].join('\n\n');
}

type Peak = { t: number; strength: number };

/** Bez AI: chvíle podle událostí hry, smíchu a křiku, hlasitých míst a řeči; každá s rozjezdem a doznění. */
export function localShorts(clips: readonly AiClipInfo[], count: number, title: string, peaks: (id: string) => readonly Peak[]): AiPlan {
  const found: { cut: AiCut; score: number }[] = [];
  for (const clip of clips) {
    const dur = clip.durationSeconds;
    const anchors: { t: number; score: number }[] = [
      ...(clip.happened ?? []).map((e) => ({ t: e.t, score: e.big ? 60 : 40 })),
      ...clip.lines.filter((l) => l.kind === 'laugh' || l.kind === 'shout').map((l) => ({ t: l.t0, score: 18 + Math.min(8, (l.t1 - l.t0) * 2) })),
      ...clip.lines.filter((l) => l.kind === 'scene' && (l.interest ?? 0) >= 2).map((l) => ({ t: l.t0, score: 12 * (l.interest ?? 2) })),
      ...peaks(clip.id).filter((p) => p.strength >= 3).map((p) => ({ t: p.t, score: 5 })),
      ...spokenLines(clip.lines).map((l) => ({ t: l.t0, score: Math.min(4, l.text.length / 25) })),
    ];
    if (anchors.length === 0) anchors.push({ t: Math.max(0, dur - 8), score: 1 });
    // Okno 30 s posouvané po chvílích: skóre = co všechno je uvnitř.
    for (const a of anchors) {
      const start = Math.max(0, Math.min(a.t - 9, dur - 24));
      const end = Math.min(dur, start + 30);
      const inside = anchors.filter((x) => x.t >= start + 1 && x.t <= end - 2);
      if (end - start < 4) continue;
      // Konec kousek po poslední silné chvíli, ať video nedojíždí naprázdno.
      const strong = inside.filter((x) => x.score >= 5).map((x) => x.t);
      const last = strong.length > 0 ? Math.max(...strong) : end;
      const cut: AiCut = { clip: clip.id, start: r2(start), end: r2(Math.min(end, Math.max(start + Math.min(15, dur), last + 5))), note: '' };
      found.push({ cut, score: inside.reduce((n, x) => n + x.score, 0) });
    }
  }
  const cuts: AiCut[] = [];
  for (const f of found.sort((a, b) => b.score - a.score || a.cut.start - b.cut.start)) {
    if (cuts.length >= count) break;
    if (cuts.some((c) => c.clip === f.cut.clip && f.cut.start < c.end + 1 && f.cut.end > c.start - 1)) continue;
    cuts.push(f.cut);
  }
  return { title, description: '', hashtags: [], cuts, source: 'local' };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Úklid návrhu (od AI i bez ní): rozumné délky, žádné překryvy, bez přechodů a titulkových karet. */
export function tidyShorts(plan: AiPlan, clips: readonly AiClipInfo[], frame: ShortsFrame): AiPlan {
  const info = new Map(clips.map((c) => [c.id, c]));
  const out: AiCut[] = [];
  for (const raw of plan.cuts) {
    const dur = info.get(raw.clip)?.durationSeconds ?? raw.end;
    const { transition: _t, card: _c, ...cut } = raw;
    let { start, end } = cut;
    const want = Math.min(SHORT_MIN, dur);
    if (end - start < want) {
      // Krátký úsek: hlavně víc před ním (co k tomu vedlo).
      start = Math.max(0, start - (want - (end - start)) * 0.7);
      end = Math.min(dur, start + want);
      start = Math.max(0, end - want);
    }
    if (end - start > SHORT_MAX) end = start + SHORT_MAX;
    if (out.some((c) => c.clip === cut.clip && Math.min(c.end, end) - Math.max(c.start, start) > 1)) continue;
    // Časy efektů jsou od začátku střihu - s posunutým začátkem by nesedly, proto jen u nezměněného.
    out.push(start === cut.start ? { ...cut, end: r2(end) } : { clip: cut.clip, start: r2(start), end: r2(end), note: cut.note });
    if (out.length >= SHORTS_MAX) break;
  }
  const lines = (id: string) => info.get(id)?.lines ?? [];
  const spoken = keepSpeech(out, lines, (id) => info.get(id)?.durationSeconds ?? 0, () => 'free');
  const { needs: _n, ...rest } = plan;
  return { ...rest, cuts: spoken.length > 0 ? spoken : out, shorts: frame };
}
