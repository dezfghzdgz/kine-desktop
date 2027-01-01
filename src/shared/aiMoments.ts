/**
 * Přesné okamžiky ze zvuku klipu - podklad pro AI sestřih (0.34.0).
 *
 * AI čas neumí: vidí snímek za vteřinu (nebo jen přepis), takže efekt, zvuk nebo zastavení
 * dává o vteřinu dvě vedle. Počítač to naopak změří na setiny: tady se ze zvuku najdou
 * údery (výstřel, rána, výkřik, drop v hudbě) a tichá místa. AI dostane jejich seznam
 * (momentsLine) a časy efektů z jejího plánu se na údery přichytí (snapFxToMoments).
 *
 * Čistá logika bez Electronu a ffmpeg (vzorky dodá hlavní proces) - test tests/aiMoments.test.mjs.
 */
import type { AiCutFx } from './aiEffects';

/** Úder ve zvuku: čas (s) a síla 1-3 (3 = nejvýraznější v klipu). */
export type AudioPeak = { t: number; strength: 1 | 2 | 3 };
/** `still` = úseky, kde se v obraze nic nehýbe (tabulka, menu, čekání) - z rozboru obrazu (stillRanges). */
export type AudioMoments = { peaks: AudioPeak[]; quiet: { t0: number; t1: number }[]; still?: { t0: number; t1: number }[]; motion?: number[] };

/** Vzorkovací frekvence, ve které se zvuk pro rozbor dekóduje (na údery bohatě stačí). */
export const MOMENTS_SAMPLE_RATE = 8000;
const HOP_S = 0.01;
const FRAME_S = 0.02;
/** Dva údery blíž než tohle se berou jako jeden (dávka ze samopalu = jeden okamžik). */
const MIN_GAP_S = 0.35;
const QUIET_MIN_S = 2.5;

const round2 = (n: number) => Math.round(n * 100) / 100;

function quantile(sorted: Float32Array | number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.max(0, Math.min(sorted.length - 1, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

/**
 * Údery a tichá místa z mono vzorků. Úder = hlasitost vyskočí proti průměru posledních ~0,3 s
 * výrazně víc, než je v klipu běžné (práh se bere z klipu samotného - hlasitá střílečka i tichý
 * rozhovor dají rozumný počet). Tiché místo = aspoň 2,5 s hluboko pod běžnou hlasitostí klipu.
 */
export function audioMoments(samples: Float32Array, sampleRate = MOMENTS_SAMPLE_RATE): AudioMoments {
  const hop = Math.max(1, Math.round(sampleRate * HOP_S));
  const frame = Math.max(hop, Math.round(sampleRate * FRAME_S));
  const n = Math.floor((samples.length - frame) / hop) + 1;
  if (n < 30) return { peaks: [], quiet: [] };
  // Hlasitost po 10 ms v dB (podlaha -80).
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const from = i * hop;
    for (let k = 0; k < frame; k++) {
      const v = samples[from + k];
      sum += v * v;
    }
    db[i] = Math.max(-80, 10 * Math.log10(sum / frame + 1e-10));
  }
  const sortedDb = Float32Array.from(db).sort();
  const loud = quantile(sortedDb, 0.95);
  const usual = quantile(sortedDb, 0.5);
  // Nárůst proti klouzavému průměru předchozích 30 kroků (0,3 s) - a zároveň proti běžné hlasitosti
  // klipu: když se zvuk po tichu jen vrátí na obvyklou úroveň, není to úder.
  const rise = new Float32Array(n);
  let acc = 0;
  const win = 30;
  for (let i = 0; i < n; i++) {
    const avg = i === 0 ? db[0] : acc / Math.min(i, win);
    rise[i] = Math.max(0, db[i] - Math.max(avg, usual));
    acc += db[i];
    if (i >= win) acc -= db[i - win];
  }
  const sortedRise = Float32Array.from(rise).sort();
  const median = quantile(sortedRise, 0.5);
  const high = quantile(sortedRise, 0.98);
  // Práh: aspoň 6 dB skok, a zároveň jasně nad tím, co je v klipu běžné.
  const threshold = Math.max(6, median + (high - median) * 0.45);
  const gap = Math.round(MIN_GAP_S / HOP_S);
  const found: { i: number; rise: number }[] = [];
  for (let i = 1; i < n - 1; i++) {
    // Úder musí být i sám o sobě slyšet (ne šum, který vyskočil z úplného ticha).
    if (rise[i] < threshold || rise[i] < rise[i - 1] || rise[i] < rise[i + 1] || db[i] < loud - 25 || db[i] < -55) continue;
    const last = found[found.length - 1];
    if (last && i - last.i < gap) {
      if (rise[i] > last.rise) found[found.length - 1] = { i, rise: rise[i] };
    } else found.push({ i, rise: rise[i] });
  }
  // Síla podle odstupu od nejsilnějšího úderu v klipu: do 3 dB = výrazný (3), do 9 dB = střední (2).
  // (Kraje klipu se do síly nepočítají - naskočení zvuku na začátku bývá nejhlasitější "úder" a ostatní by zastínilo.)
  const edge = Math.round(0.35 / HOP_S);
  const top = found.filter((f) => f.i >= edge && f.i <= n - edge).reduce((max, f) => Math.max(max, f.rise), 0);
  const peaks: AudioPeak[] = found.map((f) => ({ t: round2(f.i * HOP_S), strength: f.rise >= top - 3 ? 3 : f.rise >= top - 9 ? 2 : 1 }));
  return { peaks: calmPeaks(peaks, n * HOP_S), quiet: quietRanges(db, loud, n) };
}

/**
 * Úklid úderů podle skutečných klipů (19. 12.): ve 30 s klipu s hovorem našel rozbor 30
 * "úderů" - každá slabika je pro něj skok hlasitosti. Proto:
 *  - kraj klipu není úder (zvuk tam naskočí / utne se střihem, ne dějem),
 *  - když je úderů víc než jeden za dvě vteřiny, je to řeč nebo rušná scéna: zůstanou jen
 *    výrazné (síla 2-3), při hustém sledu i těch jen nejsilnější, a když nevyčnívá nic, tak nic -
 *    radši žádný údaj než špatný.
 */
export function calmPeaks(peaks: AudioPeak[], durationSeconds: number): AudioPeak[] {
  const inner = peaks.filter((p) => p.t >= 0.35 && p.t <= durationSeconds - 0.35);
  if (inner.length <= durationSeconds / 2) return inner;
  const clear = inner.filter((p) => p.strength >= 2);
  if (clear.length <= durationSeconds / 3) return clear;
  // Pořád hustě: jen ty nejvýraznější - a když je i těch moc (všechny "údery" jsou stejně silné,
  // typicky plynulý hovor), nevyčnívá nic a AI se neřekne nic.
  const strong = clear.filter((p) => p.strength === 3);
  return strong.length <= durationSeconds / 3 ? strong : [];
}

function quietRanges(db: Float32Array, loud: number, n: number): { t0: number; t1: number }[] {
  // Ticho: souvislé úseky aspoň 25 dB pod běžnou hlasitostí klipu (nebo pod -55 dB).
  const quietBelow = Math.max(-55, loud - 25);
  const quiet: { t0: number; t1: number }[] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const isQuiet = i < n && db[i] < quietBelow;
    if (isQuiet && start < 0) start = i;
    else if (!isQuiet && start >= 0) {
      if ((i - start) * HOP_S >= QUIET_MIN_S) quiet.push({ t0: round2(start * HOP_S), t1: round2(i * HOP_S) });
      start = -1;
    }
  }
  return quiet;
}

/** Obraz pro rozbor pohybu: malý šedý snímek, pár snímků za vteřinu (hlavní proces ho dekóduje přes ffmpeg). */
export const MOTION_W = 64;
export const MOTION_H = 36;
export const MOTION_FPS = 4;
const STILL_MIN_S = 2.5;
/** Průměrný rozdíl jasu mezi snímky (0-255), pod kterým se "nic nehýbe" (skutečný klip: čekání 0,1-0,8, hra 17-43). */
const STILL_BELOW = 2;

/**
 * Kde se v obraze nic nehýbe: z malých šedých snímků za sebou (MOTION_W × MOTION_H, MOTION_FPS za
 * vteřinu) spočítá průměrný rozdíl sousedních snímků a vrátí úseky aspoň 2,5 s, kde je skoro nulový.
 * Podle skutečného herního klipu (19. 12.): 5 s tabulka, 14 s hra, 11 s čekání na ostatní - zvuk to
 * nepozná (mluví se pořád), obraz ano.
 */
export function stillRanges(frames: Uint8Array, fps = MOTION_FPS, w = MOTION_W, h = MOTION_H): { t0: number; t1: number }[] {
  const size = w * h;
  const n = Math.floor(frames.length / size);
  if (n < 2) return [];
  const out: { t0: number; t1: number }[] = [];
  let start = -1;
  for (let i = 1; i <= n; i++) {
    let moving = true;
    if (i < n) {
      let sum = 0;
      const a = (i - 1) * size;
      const b = i * size;
      for (let k = 0; k < size; k++) sum += Math.abs(frames[b + k] - frames[a + k]);
      moving = sum / size >= STILL_BELOW;
    }
    if (!moving && start < 0) start = i - 1;
    else if (moving && start >= 0) {
      if ((i - 1 - start) / fps >= STILL_MIN_S) out.push({ t0: round2(start / fps), t1: round2((i - 1) / fps) });
      start = -1;
    }
  }
  return out;
}

/** Kolik se v obraze hýbe po vteřinách (průměrný rozdíl jasu, stejná míra jako STILL_BELOW) - montáž podle toho pozná akci od čekání. */
export function motionLevels(frames: Uint8Array, fps = MOTION_FPS, w = MOTION_W, h = MOTION_H): number[] {
  const size = w * h;
  const n = Math.floor(frames.length / size);
  const sums: number[] = [];
  const counts: number[] = [];
  for (let i = 1; i < n; i++) {
    let d = 0;
    for (let k = 0; k < size; k++) d += Math.abs(frames[i * size + k] - frames[(i - 1) * size + k]);
    const sec = Math.floor(i / fps);
    sums[sec] = (sums[sec] ?? 0) + d / size;
    counts[sec] = (counts[sec] ?? 0) + 1;
  }
  return sums.map((v, i) => round2(v / counts[i]));
}

/** Nejvýš kolik úderů / tichých míst se AI napíše k jednomu klipu (nejsilnější mají přednost). */
export const MOMENTS_MAX_PEAKS = 14;
export const MOMENTS_MAX_QUIET = 4;

/**
 * Řádek pro AI (who "audio"): přesné časy úderů a tichá místa. Prochází stejnou cestou jako
 * přepis (i na server Kine), takže ho dostane každá AI. Bez úderů i ticha null.
 */
export function momentsLine(m: AudioMoments | null | undefined, durationSeconds: number): { t0: number; t1: number; who: string; text: string } | null {
  if (!m || !(durationSeconds > 0)) return null;
  // Slabé údery (síla 1) AI jen matou, když je jich hodně - do zadání jdou jen u klipu, kde je úderů pár.
  const worth = m.peaks.length <= 6 ? m.peaks : m.peaks.filter((p) => p.strength >= 2);
  const top = [...worth].sort((a, b) => b.strength - a.strength || a.t - b.t).slice(0, MOMENTS_MAX_PEAKS).sort((a, b) => a.t - b.t);
  const quiet = [...m.quiet].sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0)).slice(0, MOMENTS_MAX_QUIET).sort((a, b) => a.t0 - b.t0);
  const parts: string[] = [];
  if (top.length > 0) parts.push(`loud hits at ${top.map((p) => `${p.t}${p.strength === 3 ? ' (strong)' : ''}`).join(', ')}`);
  if (quiet.length > 0) parts.push(`quiet ${quiet.map((q) => `${q.t0}-${q.t1}`).join(', ')}`);
  const still = [...(m.still ?? [])].sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0)).slice(0, MOMENTS_MAX_QUIET).sort((a, b) => a.t0 - b.t0);
  if (still.length > 0) parts.push(`picture still ${still.map((q) => `${q.t0}-${q.t1}`).join(', ')}`);
  if (parts.length === 0) return null;
  return { t0: 0, t1: round2(durationSeconds), who: 'audio', text: `(measured from the sound and picture, exact seconds: ${parts.join('; ')})` };
}

/** Věta do zadání pro AI, co řádky "audio" znamenají (stejná je na serveru Kine). */
export const MOMENTS_PROMPT =
  'Lines from "audio" are measurements, not speech: exact times (seconds in the clip) of loud hits - shots, impacts, shouts, bass drops - and of quiet stretches. They are precise, unlike your own guess from frames or transcript: put sound effects, freezes, shakes and scene effects exactly on a hit time, start a cut shortly before the hit it is about, and leave quiet stretches out unless someone is talking there. When you get still frames, some of them are larger and taken right after a loud hit - look at those closely for what actually happened (score, kill feed, the ball, faces) before you decide. "picture still" means nothing moves on screen in that stretch (a scoreboard, a menu, waiting for other players): the viewer sees a frozen picture there, so keep such a stretch only when what is said in it is clearly worth it - otherwise cut it out or keep just its best few seconds.';

/**
 * Časy efektů z plánu AI na skutečné údery. `time` je čas v klipu, který AI myslela (už případně
 * přichycený na událost z titulků): nejbližší úder do 0,6 s vyhraje vždy (je to tentýž okamžik,
 * jen přesně), jinak nejbližší výrazný úder (síla 2-3) do `window` s. Bez vhodného úderu beze změny.
 */
export function nearestPeak(time: number, peaks: readonly AudioPeak[], window = 1.5): number | null {
  let close: number | null = null;
  let wide: number | null = null;
  for (const p of peaks) {
    const d = Math.abs(p.t - time);
    if (d <= 0.6 && (close === null || d < Math.abs(close - time))) close = p.t;
    if (p.strength >= 2 && d <= window && (wide === null || d < Math.abs(wide - time))) wide = p.t;
  }
  return close ?? wide;
}

export function snapFxToMoments<C extends { start: number; end: number } & AiCutFx>(cut: C, peaks: readonly AudioPeak[]): C {
  const inside = peaks.filter((p) => p.t >= cut.start - 0.05 && p.t <= cut.end);
  if (inside.length === 0) return cut;
  const length = cut.end - cut.start;
  const snap = (at: number, lead = 0, window?: number): number => {
    const hit = nearestPeak(cut.start + at + lead, inside, window);
    return hit === null ? at : round2(Math.max(0, Math.min(length, hit - cut.start - lead)));
  };
  const out: C = { ...cut };
  if (out.sfx && out.sfxAt !== undefined && out.sfxAt > 0) out.sfxAt = snap(out.sfxAt, 0, 0.7);
  // Zastavení kousek před úderem (ať je vidět, co přichází), efekt ve scéně přesně na něj.
  if (out.freeze) out.freeze = { ...out.freeze, at: snap(out.freeze.at, 0.15) };
  if (out.hits) out.hits = out.hits.map((h) => ({ ...h, at: snap(h.at) }));
  if (out.ramp) out.ramp = { ...out.ramp, at: snap(out.ramp.at) };
  if (out.scene) out.scene = out.scene.map((sc) => (sc.kind === 'lines' ? sc : { ...sc, at: snap(sc.at) }));
  return out;
}

/** Špičky pro křivku zvuku na časové ose: `buckets` hodnot 0-1 (poslední kousek se nezahodí). Čisté - má test. */
export function peakBuckets(samples: Float32Array, buckets: number): number[] {
  const n = Math.max(1, Math.floor(buckets));
  const out = new Array<number>(n).fill(0);
  if (samples.length === 0) return out;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    const b = Math.min(n - 1, Math.floor((i * n) / samples.length));
    if (v > out[b]) out[b] = v;
  }
  return out.map((v) => Math.round(Math.min(1, v) * 1000) / 1000);
}
