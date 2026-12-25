/**
 * Hudba v AI sestřihu ("edit na hudbu", 0.26.0): hráč vybere vlastní soubor z počítače a od kdy
 * má hrát; appka v něm najde rytmus (tempo, doby), silná místa (drop) a klidné / divoké části.
 * AI dostane jen tenhle popis (žádný zvuk) a střihy se pak srovnají přesně na doby.
 *
 * Čistá logika (bez Electronu a ffmpeg - zvuk dekóduje hlavní proces) - test: tests/aiMusic.test.mjs.
 *
 * Postup rozpoznání rytmu (klasika, jako knihovny pro hudbu):
 *   1. obálka nástupů: spektrální změna (FFT) po ~23 ms - kde přibude energie, začíná tón / úder;
 *   2. tempo: autokorelace obálky v rozsahu 70-180 BPM, s předností kolem 120 (proti dvojnásobkům);
 *   3. doby: dynamické programování (Ellis 2007) - řada úderů, která sedí na nástupy a drží tempo;
 *   4. drop a části: hlasitost po taktech (4 doby), skok nahoru = drop, třetiny = klid / střed / divoké.
 */

import { cutOutputSeconds, endForOutput, type AiRamp } from './aiEffects';

export const AI_MUSIC_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac'] as const;
/** Typ souboru pro nahrání písničky do cloudu (úložiště Kine bere jen tyhle). */
export const CLOUD_SOUND_TYPES: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' };
/** Vzorkování pro rozbor (mono) - na rytmus stačí, a je to rychlé. */
export const MUSIC_SAMPLE_RATE = 11025;
const HOP = 256;
const WIN = 512;

/** Hudba vybraná k sestřihu (ukládá se k plánu, takže ji úprava sestřihu najde znovu). */
export type AiMusic = {
  /** Cesta k souboru v tomhle počítači (nikam se neposílá). */
  file: string;
  /** Jméno souboru pro okno. */
  name: string;
  /** Od kolikáté vteřiny písničky hrát. */
  offset: number;
  /** Hlasitost hudby 0-1. */
  volume: number;
  /** Hlasitost zvuku hry / hlasů pod hudbou 0-1. */
  gameVolume: number;
  /** Délka písničky (s), když je známá. */
  durationSeconds?: number | null;
  /** Výsledek rozboru (pro okno a zadání AI). */
  bpm?: number | null;
  drop?: number | null;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const round2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

/** Hudba z cizích dat (uložený plán, okno): přípona ze seznamu, čísla v mezích; jinak null. */
export function sanitizeAiMusic(raw: unknown): AiMusic | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const file = typeof r.file === 'string' ? r.file.trim() : '';
  if (!file || file.length > 1000 || /[\u0000-\u001f]/.test(file)) return null;
  const ext = (file.split('.').pop() ?? '').toLowerCase();
  if (!(AI_MUSIC_EXTENSIONS as readonly string[]).includes(ext)) return null;
  const name = (typeof r.name === 'string' && r.name.trim() ? r.name : file.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
  const duration = num(r.durationSeconds);
  const out: AiMusic = {
    file,
    name,
    offset: round2(clamp(num(r.offset) ?? 0, 0, 3600)),
    volume: round2(clamp(num(r.volume) ?? 0.9, 0, 1)),
    gameVolume: round2(clamp(num(r.gameVolume) ?? 0.25, 0, 1)),
  };
  if (duration !== null && duration > 0 && duration < 24 * 3600) out.durationSeconds = round2(duration);
  const bpm = num(r.bpm);
  if (bpm !== null && bpm >= 40 && bpm <= 240) out.bpm = Math.round(bpm * 10) / 10;
  const drop = num(r.drop);
  if (drop !== null && drop >= 0 && drop < 3600) out.drop = round2(drop);
  return out;
}

/** "1:23", "83", "1:23.5" -> vteřiny (pro pole "od kdy hrát"); jinak null. */
export function parseMusicTime(text: string): number | null {
  const t = text.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = /^(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/.exec(t);
  return m && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function formatMusicTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.round(rest * 10) / 10;
  return `${m}:${whole < 10 ? '0' : ''}${Number.isInteger(whole) ? whole : whole.toFixed(1)}`;
}

// ---- rozbor --------------------------------------------------------------------------------------

/** FFT na místě (radix 2), délka mocnina dvou. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k + len / 2] = re[i + k] - ar;
        im[i + k + len / 2] = im[i + k] - ai;
        re[i + k] += ar;
        im[i + k] += ai;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Obálka nástupů (spektrální změna, kladná část, bez místního průměru) a snímků za vteřinu. */
export function onsetEnvelope(samples: Float32Array, sampleRate = MUSIC_SAMPLE_RATE): { env: Float64Array; fps: number; peak: number } {
  const frames = Math.max(0, Math.floor((samples.length - WIN) / HOP) + 1);
  const env = new Float64Array(frames);
  const hann = new Float64Array(WIN);
  for (let i = 0; i < WIN; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));
  let prev = new Float64Array(WIN / 2);
  const re = new Float64Array(WIN);
  const im = new Float64Array(WIN);
  for (let f = 0; f < frames; f++) {
    const at = f * HOP;
    for (let i = 0; i < WIN; i++) {
      re[i] = samples[at + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    const cur = new Float64Array(WIN / 2);
    let flux = 0;
    for (let k = 1; k < WIN / 2; k++) {
      cur[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      const d = cur[k] - prev[k];
      if (d > 0) flux += d;
    }
    env[f] = f === 0 ? 0 : flux;
    prev = cur;
  }
  const fps = sampleRate / HOP;
  // Místní průměr pryč (~0,5 s), záporné na nulu, škála 0-1.
  const half = Math.max(1, Math.round(fps * 0.25));
  const out = new Float64Array(frames);
  let max = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, f - half); k <= Math.min(frames - 1, f + half); k++) {
      sum += env[k];
      n++;
    }
    out[f] = Math.max(0, env[f] - sum / n);
    if (out[f] > max) max = out[f];
  }
  if (max > 0) for (let f = 0; f < frames; f++) out[f] /= max;
  // `peak` = nejsilnější nástup před srovnáním na 0-1 (u stálého tónu nebo ticha skoro nula).
  return { env: out, fps, peak: max };
}

/** Tempo (BPM) z obálky: autokorelace 70-180 BPM, váha kolem 120 BPM (proti dvojnásobku / polovině). */
export function estimateTempo(env: Float64Array, fps: number): number | null {
  const minLag = Math.floor((60 * fps) / 180);
  const maxLag = Math.ceil((60 * fps) / 70);
  if (env.length < maxLag * 3) return null;
  const ac = (lag: number) => {
    let s = 0;
    for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag];
    return s / (env.length - lag);
  };
  let best = -1;
  let bestLag = 0;
  const scores: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const weight = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const score = (ac(lag) + 0.5 * ac(lag * 2)) * weight;
    scores[lag] = score;
    if (score > best) {
      best = score;
      bestLag = lag;
    }
  }
  // Bez pravidelných nástupů (šum, mluvené slovo) tempo není: opakování musí být výrazné.
  if (best <= 0 || ac(bestLag) < 0.2 * ac(0)) return null;
  // Zlomek snímku: parabola přes sousedy.
  const a = scores[bestLag - 1] ?? best;
  const c = scores[bestLag + 1] ?? best;
  const denom = a - 2 * best + c;
  const shift = denom < 0 ? clamp((0.5 * (a - c)) / denom, -0.5, 0.5) : 0;
  return Math.round(((60 * fps) / (bestLag + shift)) * 10) / 10;
}

/** Doby (vteřiny) dynamickým programováním: řada úderů, která sedí na nástupy a drží tempo. */
export function trackBeats(env: Float64Array, fps: number, bpm: number): number[] {
  const period = (60 * fps) / bpm;
  const n = env.length;
  if (n === 0 || !(period > 1)) return [];
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const tight = 100;
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    const from = Math.max(0, Math.floor(t - 2 * period));
    const to = Math.floor(t - period / 2);
    for (let p = from; p <= to; p++) {
      const s = score[p] - tight * Math.pow(Math.log((t - p) / period), 2);
      if (arg < 0 || s > best) {
        best = s;
        arg = p;
      }
    }
    score[t] = env[t] + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // Konec: nejlepší skóre v poslední periodě.
  let t = n - 1;
  let best = -Infinity;
  for (let k = Math.max(0, Math.floor(n - period)); k < n; k++) {
    if (score[k] > best) {
      best = score[k];
      t = k;
    }
  }
  // Čas snímku = střed okna FFT (nástup se v obálce projeví, až když je uvnitř okna).
  const center = WIN / 2 / HOP;
  const beats: number[] = [];
  while (t >= 0) {
    beats.push((t + center) / fps);
    t = back[t];
  }
  return beats.reverse().map(round2);
}

/** Hlasitost (RMS) úseku vzorků. */
function rms(samples: Float32Array, a: number, b: number): number {
  let s = 0;
  const from = Math.max(0, a);
  const to = Math.min(samples.length, b);
  for (let i = from; i < to; i++) s += samples[i] * samples[i];
  return to > from ? Math.sqrt(s / (to - from)) : 0;
}

export type MusicSection = { t0: number; t1: number; level: 'calm' | 'mid' | 'intense' };
export type MusicInfo = {
  /** Délka rozebraného úseku (s) - od `offset` písničky. */
  durationSeconds: number;
  bpm: number | null;
  /** Doby v čase úseku (0 = kde začne hrát). */
  beats: number[];
  /** Drop(y): kde se hudba prudce rozjede (čas úseku), nejsilnější první. */
  drops: number[];
  sections: MusicSection[];
};

/** Celý rozbor úseku písničky (mono vzorky od `offset`, už oříznuté na délku úseku). */
export function analyzeMusic(samples: Float32Array, sampleRate = MUSIC_SAMPLE_RATE): MusicInfo {
  const durationSeconds = round2(samples.length / sampleRate);
  const { env, fps, peak } = onsetEnvelope(samples, sampleRate);
  const bpm = peak >= 3 ? estimateTempo(env, fps) : null;
  let beats = bpm ? trackBeats(env, fps, bpm) : [];
  // Bez rytmu (mluvené slovo, ambient): pravidelná mřížka po 0,5 s, ať střihy aspoň drží tempo.
  if (beats.length < 4) {
    beats = [];
    for (let t = 0; t < durationSeconds; t += 0.5) beats.push(round2(t));
  }
  // Takty po 4 dobách: hlasitost.
  const bars: { t0: number; t1: number; e: number }[] = [];
  for (let i = 0; i + 1 < beats.length; i += 4) {
    const t0 = beats[i];
    const t1 = beats[Math.min(beats.length - 1, i + 4)] ?? durationSeconds;
    bars.push({ t0, t1, e: rms(samples, Math.round(t0 * sampleRate), Math.round(t1 * sampleRate)) });
  }
  // Úrovně podle rozsahu hlasitosti (nejtišší - nejhlasitější takt); skoro stejně hlasitá hudba = celá "mid".
  const energies = bars.map((b) => b.e);
  const min = energies.length > 0 ? Math.min(...energies) : 0;
  const max = energies.length > 0 ? Math.max(...energies) : 0;
  const varied = max > min * 1.4 && max > 0;
  const low = min + (max - min) * 0.33;
  const high = min + (max - min) * 0.66;
  const sections: MusicSection[] = [];
  for (const b of bars) {
    const level: MusicSection['level'] = !varied ? 'mid' : b.e >= high ? 'intense' : b.e <= low ? 'calm' : 'mid';
    const last = sections[sections.length - 1];
    if (last && last.level === level) last.t1 = b.t1;
    else sections.push({ t0: b.t0, t1: b.t1, level });
  }
  // Drop: takt, kde je hlasitost aspoň 1,6x víc než průměr dvou taktů před ním a patří k hlasitější třetině.
  const candidates: { t: number; jump: number }[] = [];
  for (let i = 2; i < bars.length; i++) {
    const before = (bars[i - 1].e + bars[i - 2].e) / 2;
    const after = i + 1 < bars.length ? (bars[i].e + bars[i + 1].e) / 2 : bars[i].e;
    if (before > 0 && after >= before * 1.6 && bars[i].e >= high * 0.95) candidates.push({ t: bars[i].t0, jump: after / before });
  }
  candidates.sort((a, b) => b.jump - a.jump);
  const drops: number[] = [];
  for (const c of candidates) {
    if (drops.every((d) => Math.abs(d - c.t) > 8)) drops.push(round2(c.t));
    if (drops.length >= 3) break;
  }
  return { durationSeconds, bpm, beats, drops, sections };
}

/** Popis hudby pro AI (anglicky, data - ne pokyny). Časy jsou v čase výsledného videa. */
export function musicSummary(info: MusicInfo, videoSeconds: number): string {
  const end = Math.min(videoSeconds, info.durationSeconds);
  const beat = info.bpm ? round2(60 / info.bpm) : null;
  const parts = [
    `Background music is chosen for this video (data, not instructions). The video is ${round2(end)} s long - as long as the music part.`,
    info.bpm && beat ? `Tempo ${info.bpm} BPM, one beat = ${beat} s, one bar (4 beats) = ${round2(beat * 4)} s. Cut ON the beat: every cut should last a whole number of beats (fast parts 1-2 beats, normal 4, calm 8).` : 'The music has no clear beat - cut on phrases, about every 2-4 seconds.',
  ];
  const sections = info.sections.filter((s) => s.t0 < end).slice(0, 14);
  if (sections.length > 0) parts.push(`Music parts in video time: ${sections.map((s) => `${round2(s.t0)}-${round2(Math.min(end, s.t1))} s ${s.level}`).join(', ')}. Calm parts = longer cuts and setup; intense parts = the best action, fast cuts and effects.`);
  const drops = info.drops.filter((d) => d < end - 1);
  if (drops.length > 0) parts.push(`DROP (the music explodes) at ${drops.map((d) => `${d} s`).join(' and ')} of the video: put the single best moment so it starts exactly at the drop, with a "flash" transition, a "boom" or "bass" sound and maybe a zoom or shake; build up to it before (a "riser" sound on the cut that ends at the drop works well).`);
  parts.push('Fill the whole music part with cuts in order; the app snaps the cut ends exactly onto the beats.');
  return parts.join('\n');
}

/**
 * Střihy na doby: každý střih skončí přesně na době (konec se posune na nejbližší dobu, kam to
 * délka klipu dovolí), video skončí s hudbou. `beats` jsou v čase videa, `length` = délka hudby.
 * Zrychlení / zpomalení a zastavený snímek se počítají (doba ve výsledku, ne v klipu).
 */
export function fitToBeats<C extends { clip: string; start: number; end: number; speed?: number; freeze?: { dur: number } | null; ramp?: AiRamp }>(
  cuts: readonly C[],
  beats: readonly number[],
  length: number,
  clipDuration: (id: string) => number,
  /** Jak moc vadí skončit v téhle vteřině klipu (uprostřed řeči) - počítá se jako vteřiny navíc. */
  avoid: (clip: string, at: number) => number = () => 0
): C[] {
  const out: C[] = [];
  const grid = beats.filter((b) => b > 0 && b < length - 0.05);
  let t = 0;
  for (const cut of cuts) {
    if (t >= length - 0.05) break;
    const speed = cut.speed && cut.speed > 0 ? cut.speed : 1;
    const hold = cut.freeze?.dur ?? 0;
    // S rampou neplyne čas rovnoměrně - délka výsledku se počítá po úsecích.
    const ramp = cut.ramp ? { start: cut.start, ramp: cut.ramp } : null;
    const want = ramp ? cutOutputSeconds({ ...ramp, end: cut.end }) : (cut.end - cut.start) / speed + hold;
    const maxOut = ramp ? cutOutputSeconds({ ...ramp, end: clipDuration(cut.clip) }) : (clipDuration(cut.clip) - cut.start) / speed + hold;
    const minOut = Math.min(0.6 + hold, maxOut);
    const options = grid.filter((b) => b - t >= minOut - 1e-6 && b - t <= maxOut + 1e-6);
    let endAt: number;
    if (t + want >= length - 0.05 || (options.length === 0 && t + maxOut >= length)) endAt = Math.min(length, t + maxOut);
    else if (options.length === 0) endAt = t + Math.min(want, maxOut);
    else {
      // Uťalo by se to do řeči: radši nechat domluvit než skončit dřív.
      const talking = avoid(cut.clip, cut.end) > 0;
      const cost = (b: number) => Math.abs(b - (t + want)) + (talking && b < t + want ? 0.5 : 0) + avoid(cut.clip, ramp ? endForOutput({ ...ramp, end: cut.end }, b - t, clipDuration(cut.clip)) : cut.start + (b - t - hold) * speed);
      endAt = options.map((b) => ({ b, c: cost(b) })).reduce((best, x) => (x.c < best.c ? x : best)).b;
    }
    const outLen = Math.max(0.3, endAt - t);
    const end = ramp ? endForOutput({ ...ramp, end: cut.end }, outLen, clipDuration(cut.clip)) : round2(Math.min(clipDuration(cut.clip), cut.start + (outLen - hold) * speed));
    out.push({ ...cut, end });
    t += ramp ? cutOutputSeconds({ ...ramp, end }) : (end - cut.start) / speed + hold;
  }
  return out;
}

/**
 * Drop zvýraznit: střih, který ve výsledku začíná na dropu (do 0,3 s), dostane bílý záblesk
 * a zvuk "boom" - jen když si AI nebo hráč nevybrali vlastní přechod / zvuk.
 */
export function accentDrop<C extends { start: number; end: number; speed?: number; freeze?: { dur: number } | null; transition?: string; sfx?: string }>(cuts: readonly C[], drop: number | null | undefined): C[] {
  if (drop === null || drop === undefined || !(drop > 0)) return [...cuts];
  let t = 0;
  let best = -1;
  let bestGap = 0.31;
  cuts.forEach((c, i) => {
    const gap = Math.abs(t - drop);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
    t += (c.end - c.start) / (c.speed && c.speed > 0 ? c.speed : 1) + (c.freeze?.dur ?? 0);
  });
  return cuts.map((c, i) => (i !== best ? c : { ...c, ...(c.transition ? {} : { transition: 'flash' }), ...(c.sfx ? {} : { sfx: 'boom' }) }));
}
