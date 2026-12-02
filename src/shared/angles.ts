/**
 * Víc úhlů: klip kamaráda ze stejné chvíle (nebo vlastní druhý klip) na
 * jedné časové ose s mým klipem - přepínání mezi úhly a export do jednoho
 * videa. Čistá logika bez Electronu a DOMu (testy: tests/angles.test.mjs):
 *
 *  - sladění podle zvuku: obálka "nástupů" zvuku (výstřely, hlasy, Discord)
 *    a vzájemná korelace přes FFT -> o kolik je druhý klip posunutý,
 *  - střihy: kdy se přepíná na který úhel; úsek, kde úhel nemá záběr,
 *    připadne prvnímu úhlu (můj klip pokrývá celou osu),
 *  - ffmpeg: každý úsek jako vlastní vstup (-ss/-t), srovnaný na společný
 *    rozměr a snímkovou frekvenci, spojený concat; zvuk z jednoho úhlu.
 *
 * Časová osa = čas prvního úhlu (můj klip). Úhel i má posun `offset`:
 * jeho vlastní čas = čas osy + offset.
 */

export const ANGLES_MAX = 4;
/** Nejkratší úsek mezi střihy (s) - kratší přepnutí by jen bliklo. */
export const ANGLE_MIN_SEGMENT = 0.3;
/** Nejvíc střihů v jednom videu (každý úsek je vstup ffmpeg). */
export const ANGLE_CUTS_MAX = 60;
/** Obálka zvuku: snímků za sekundu (10 ms). */
export const ENVELOPE_FPS = 100;
/** Vzorkovací frekvence zvuku pro sladění (stačí na nástupy, je to rychlé). */
export const SYNC_RATE = 8000;

export type AngleInput = {
  file: string;
  title: string;
  /** Vlastní čas úhlu = čas osy + offset (s). Úhel 0 má 0. */
  offset: number;
  durationSeconds: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  /** Můj klip (ne od kamaráda). */
  own: boolean;
  /** Autor na Kine (klip z odkazu) - nabídne se jako spolutvůrce. */
  owner?: { id: string; username: string } | null;
};

export type AngleCut = { at: number; angle: number };

export type AngleProject = {
  angles: AngleInput[];
  cuts: AngleCut[];
  start: number;
  end: number;
  /** Ze kterého úhlu je zvuk (celé video, ať zvuk na střizích neskáče). */
  audioAngle: number;
};

export type AngleSegment = { from: number; to: number; angle: number };

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Kde má úhel záběr (čas osy). */
export function coverage(a: Pick<AngleInput, 'offset' | 'durationSeconds'>): { from: number; to: number } {
  return { from: -a.offset, to: Math.max(0, a.durationSeconds) - a.offset };
}

/**
 * Výchozí rozsah: společná část všech úhlů (kde jsou všichni), aspoň 1 s;
 * jinak celý první úhel.
 */
export function defaultRange(angles: AngleInput[]): { start: number; end: number } {
  const base = coverage(angles[0]);
  let from = base.from;
  let to = base.to;
  for (const a of angles.slice(1)) {
    const c = coverage(a);
    from = Math.max(from, c.from);
    to = Math.min(to, c.to);
  }
  if (to - from >= 1) return { start: round3(Math.max(0, from)), end: round3(Math.min(base.to, to)) };
  return { start: 0, end: round3(base.to) };
}

/**
 * Srovná střihy: jen uvnitř rozsahu, platný úhel, seřazené, aspoň
 * ANGLE_MIN_SEGMENT od sebe i od konce (pozdější vyhraje), bez střihů, které
 * nic nemění, nejvýš ANGLE_CUTS_MAX. Střih těsně u začátku se posune na
 * začátek - určuje, kterým úhlem video začne.
 */
export function normalizeCuts(cuts: AngleCut[], project: { start: number; end: number; angles: unknown[] }, startAngle = 0): AngleCut[] {
  const valid = (Array.isArray(cuts) ? cuts : [])
    .filter((c) => c && Number.isFinite(c.at) && Number.isInteger(c.angle) && c.angle >= 0 && c.angle < project.angles.length)
    .filter((c) => c.at >= project.start - 1e-6 && c.at < project.end - ANGLE_MIN_SEGMENT + 1e-6)
    .map((c) => ({ at: round3(c.at < project.start + ANGLE_MIN_SEGMENT ? project.start : c.at), angle: c.angle }))
    .sort((a, b) => a.at - b.at);
  const out: AngleCut[] = [];
  for (const c of valid) {
    const prev = out[out.length - 1];
    if (prev && c.at - prev.at < ANGLE_MIN_SEGMENT - 1e-6) out.pop();
    out.push(c);
  }
  // Střih na úhel, který už běží, nic nemění.
  const result: AngleCut[] = [];
  let current = startAngle;
  for (const c of out) {
    if (c.angle === current) continue;
    result.push(c);
    current = c.angle;
  }
  return result.slice(0, ANGLE_CUTS_MAX);
}

/** Úhel v čase t (podle střihů; před prvním střihem úhel 0). */
export function angleAt(cuts: AngleCut[], t: number): number {
  let angle = 0;
  for (const c of cuts) {
    if (c.at <= t + 1e-9) angle = c.angle;
    else break;
  }
  return angle;
}

/**
 * Úseky videa: od začátku do konce, každý s úhlem. Kde úhel záběr nemá,
 * je úhel 0 (můj klip). Sousední úseky se stejným úhlem se slijí; úseky
 * kratší než 0,05 s pryč.
 */
export function segmentsOf(project: AngleProject): AngleSegment[] {
  const { start, end, angles } = project;
  if (!(end > start) || angles.length === 0) return [];
  const cuts = normalizeCuts(project.cuts, project);
  const points = [start, ...cuts.map((c) => c.at), end];
  const raw: AngleSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i];
    const to = points[i + 1];
    const angle = i === 0 ? 0 : cuts[i - 1].angle;
    if (angle === 0) {
      raw.push({ from, to, angle });
      continue;
    }
    const c = coverage(angles[angle]);
    const a = Math.max(from, c.from);
    const b = Math.min(to, c.to);
    if (b - a <= 0.05) {
      raw.push({ from, to, angle: 0 });
      continue;
    }
    if (a > from) raw.push({ from, to: a, angle: 0 });
    raw.push({ from: a, to: b, angle });
    if (b < to) raw.push({ from: b, to, angle: 0 });
  }
  const merged: AngleSegment[] = [];
  for (const s of raw) {
    if (s.to - s.from < 0.05) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.angle === s.angle && Math.abs(prev.to - s.from) < 1e-6) prev.to = s.to;
    else merged.push({ ...s });
  }
  return merged.map((s) => ({ from: round3(s.from), to: round3(s.to), angle: s.angle }));
}

/** Rozměr výsledku: podle prvního úhlu (sudé), nejvýš 1080 na výšku; snímky jako první úhel (nejvýš 60). */
export function outputFormat(angles: AngleInput[]): { width: number; height: number; fps: number } {
  const a = angles[0];
  let w = a.width && a.width > 0 ? a.width : 1920;
  let h = a.height && a.height > 0 ? a.height : 1080;
  if (h > 1080) {
    w = Math.round((w * 1080) / h);
    h = 1080;
  }
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const fps = Math.min(60, Math.max(24, Math.round(a.fps && a.fps > 0 ? a.fps : 60)));
  return { width: even(w), height: even(h), fps };
}

/**
 * ffmpeg pro export: každý úsek je vlastní vstup (rychlé hledání -ss před -i),
 * zmenšený / doplněný černou na společný rozměr, stejné snímky, concat.
 * Zvuk z jednoho úhlu přes celé video (posunutý podle jeho offsetu; kde
 * chybí, ticho). H.264 + AAC, mp4 s faststart.
 */
export function angleExportArgs(project: AngleProject, output: string): { args: string[]; outputSeconds: number; segments: AngleSegment[] } {
  const segments = segmentsOf(project);
  if (segments.length === 0) throw new Error('empty');
  const { width: W, height: H, fps } = outputFormat(project.angles);
  const outputSeconds = round3(project.end - project.start);
  const args: string[] = ['-y'];
  const chains: string[] = [];
  segments.forEach((s, i) => {
    const a = project.angles[s.angle];
    const localFrom = Math.max(0, s.from + a.offset);
    args.push('-ss', localFrom.toFixed(3), '-t', (s.to - s.from).toFixed(3), '-i', a.file);
    chains.push(
      `[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps},format=yuv420p,trim=duration=${(s.to - s.from).toFixed(3)},setpts=PTS-STARTPTS[v${i}]`
    );
  });
  chains.push(`${segments.map((_, i) => `[v${i}]`).join('')}concat=n=${segments.length}:v=1:a=0[vout]`);
  const maps = ['-map', '[vout]'];
  const audio = project.angles[project.audioAngle] ?? project.angles[0];
  if (audio.hasAudio) {
    const audioIndex = segments.length;
    const localStart = project.start + audio.offset;
    const delayMs = localStart < 0 ? Math.round(-localStart * 1000) : 0;
    args.push('-ss', Math.max(0, localStart).toFixed(3), '-t', outputSeconds.toFixed(3), '-i', audio.file);
    const steps = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
    if (delayMs > 0) steps.push(`adelay=delays=${delayMs}:all=1`);
    steps.push(`apad=whole_dur=${outputSeconds.toFixed(3)}`, `atrim=duration=${outputSeconds.toFixed(3)}`);
    chains.push(`[${audioIndex}:a:0]${steps.join(',')}[aout]`);
    maps.push('-map', '[aout]');
  }
  args.push('-filter_complex', chains.join(';'), ...maps);
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
  if (audio.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k');
  else args.push('-an');
  args.push('-t', outputSeconds.toFixed(3), '-movflags', '+faststart', output);
  return { args, outputSeconds, segments };
}

// ---- sladění podle zvuku ---------------------------------------------------------------

/**
 * Obálka nástupů zvuku: hlasitost po 10 ms (log), z ní jen nárůsty
 * (výstřel, slovo) a srovnání na nulový průměr a jednotkový rozptyl. Na
 * nástupech se dva různě smíchané záznamy téže chvíle shodují nejlíp.
 */
export function envelope(samples: Float32Array, rate = SYNC_RATE, fps = ENVELOPE_FPS): Float32Array {
  const hop = Math.max(1, Math.round(rate / fps));
  const frames = Math.floor(samples.length / hop);
  const out = new Float32Array(frames);
  let prev = 0;
  for (let k = 0; k < frames; k++) {
    let sum = 0;
    const base = k * hop;
    for (let i = 0; i < hop; i++) {
      const x = samples[base + i];
      sum += x * x;
    }
    const level = Math.log10(1e-6 + sum / hop);
    out[k] = k === 0 ? 0 : Math.max(0, level - prev);
    prev = level;
  }
  let mean = 0;
  for (let k = 0; k < frames; k++) mean += out[k];
  mean /= Math.max(1, frames);
  let variance = 0;
  for (let k = 0; k < frames; k++) {
    out[k] -= mean;
    variance += out[k] * out[k];
  }
  const sd = Math.sqrt(variance / Math.max(1, frames)) || 1;
  for (let k = 0; k < frames; k++) out[k] /= sd;
  return out;
}

/** Na místě: radix-2 FFT (délka mocnina dvou). */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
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
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ar = re[i + j];
        const ai = im[i + j];
        const br = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const bi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ar + br;
        im[i + j] = ai + bi;
        re[i + j + len / 2] = ar - br;
        im[i + j + len / 2] = ai - bi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export type SyncResult = {
  /** Posun druhého záznamu (s): stejná chvíle je v něm o tolik později (vlastní čas = čas prvního + offset). */
  offset: number;
  /** Normalizovaná korelace v nejlepším místě (0-1). */
  score: number;
  /** Jak moc nejlepší místo vyčnívá nad druhé nejlepší (mimo ±0,5 s): 1 = jasné, kolem 0 = hádání. */
  confidence: number;
};

/**
 * Vzájemná korelace obálek `a` (první) a `b` (druhý) přes FFT, normalizovaná
 * podle energie v překryvu (dlouhý překryv nemá přednost jen proto, že je
 * dlouhý). Posun s (snímky): b[t + s] ≈ a[t]. Hledá se v ±maxLag snímků,
 * s překryvem aspoň `minOverlap` snímků. `hint` (snímky) = nejasný výsledek
 * se rozhodne podle něj (časové značky souborů).
 */
export function correlate(a: Float32Array, b: Float32Array, opts: { maxLag?: number; minOverlap?: number; fps?: number } = {}): SyncResult | null {
  const fps = opts.fps ?? ENVELOPE_FPS;
  const minOverlap = Math.max(10, Math.round(opts.minOverlap ?? 3 * fps));
  if (a.length < minOverlap || b.length < minOverlap) return null;
  let n = 1;
  while (n < a.length + b.length) n <<= 1;
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const br = new Float64Array(n);
  const bi = new Float64Array(n);
  ar.set(a);
  br.set(b);
  fft(ar, ai, false);
  fft(br, bi, false);
  // r[s] = Σ a[t] b[t+s] = IFFT(conj(A) · B)
  for (let k = 0; k < n; k++) {
    const r = ar[k] * br[k] + ai[k] * bi[k];
    const i = ar[k] * bi[k] - ai[k] * br[k];
    ar[k] = r;
    ai[k] = i;
  }
  fft(ar, ai, true);
  const cumA = new Float64Array(a.length + 1);
  const cumB = new Float64Array(b.length + 1);
  for (let t = 0; t < a.length; t++) cumA[t + 1] = cumA[t] + a[t] * a[t];
  for (let t = 0; t < b.length; t++) cumB[t + 1] = cumB[t] + b[t] * b[t];
  const maxLag = Math.min(opts.maxLag ?? Infinity, Math.max(a.length, b.length));
  const scores: { s: number; v: number }[] = [];
  for (let s = -(a.length - minOverlap); s <= b.length - minOverlap; s++) {
    if (Math.abs(s) > maxLag) continue;
    const lo = Math.max(0, -s);
    const hi = Math.min(a.length, b.length - s);
    if (hi - lo < minOverlap) continue;
    const ea = cumA[hi] - cumA[lo];
    const eb = cumB[hi + s] - cumB[lo + s];
    if (ea <= 0 || eb <= 0) continue;
    const r = ar[s >= 0 ? s : n + s];
    scores.push({ s, v: r / Math.sqrt(ea * eb) });
  }
  if (scores.length === 0) return null;
  let best = scores[0];
  for (const x of scores) if (x.v > best.v) best = x;
  const guard = Math.round(0.5 * fps);
  let second = -Infinity;
  for (const x of scores) if (Math.abs(x.s - best.s) > guard && x.v > second) second = x.v;
  const confidence = best.v <= 0 ? 0 : Number.isFinite(second) ? Math.max(0, Math.min(1, (best.v - Math.max(0, second)) / best.v)) : 1;
  return { offset: round3(best.s / fps), score: Math.round(Math.max(0, best.v) * 1000) / 1000, confidence: Math.round(confidence * 100) / 100 };
}

/**
 * Výsledek sladění s pojistkou: když zvuk nic jasného neřekne (nízká jistota)
 * a soubory mají časové značky, vezme se rozdíl značek.
 */
export function pickOffset(sync: SyncResult | null, hintSeconds: number | null): { offset: number; source: 'audio' | 'time' | 'none'; confidence: number } {
  if (sync && sync.confidence >= 0.12 && sync.score >= 0.08) return { offset: sync.offset, source: 'audio', confidence: sync.confidence };
  if (hintSeconds !== null && Number.isFinite(hintSeconds)) return { offset: round3(hintSeconds), source: 'time', confidence: 0 };
  if (sync) return { offset: sync.offset, source: 'audio', confidence: sync.confidence };
  return { offset: 0, source: 'none', confidence: 0 };
}

/** creation_time z výpisu `ffmpeg -i` (ms od epochy), nebo null. */
export function creationTimeFrom(stderr: string): number | null {
  const m = /creation_time\s*:\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?)/.exec(stderr);
  if (!m) return null;
  const t = Date.parse(m[1].endsWith('Z') ? m[1] : `${m[1]}Z`);
  // Výchozí "1970" / "1904" od kodérů bez hodin nic neříká.
  return Number.isFinite(t) && t > Date.UTC(2015, 0, 1) ? t : null;
}

/**
 * Odhad posunu z časových značek: úhel B začal v `bStart`, A v `aStart`
 * (ms). Stejná chvíle je v B o (aStart - bStart) dřív/později.
 */
export function hintOffset(aStart: number | null, bStart: number | null): number | null {
  if (aStart === null || bStart === null) return null;
  const s = (aStart - bStart) / 1000;
  // Víc než hodina = jiná událost (nebo rozhozené hodiny) - nic neříká.
  return Math.abs(s) <= 3600 ? round3(s) : null;
}
