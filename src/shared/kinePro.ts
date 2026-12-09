/**
 * Kine AI Pro v appce: Gemini "zhlédne" malou kopii klipu i se zvukem (server Kine ->
 * /api/desktop/ai-watch) a vrátí, co se v něm říká (doslova, s mluvčími), jaké jsou tam zvuky
 * a co se děje v obraze. Počítač k tomu přidá jen to, co umí spolehlivě:
 *   - KDY přesně kdo mluví (hlídání řeči na desetiny vteřiny - časy od Gemini bývají o vteřinu vedle),
 *   - KTERÝ hlas je hráč (mikrofon je samostatná stopa - čí řeč z něj zní, ten je "já").
 * Z toho vznikne dokument titulků (SUB_ENGINE_GEMINI) i s popisem dění pro plán sestřihu.
 *
 * Čistá logika - má test (tests/kinePro.test.mjs).
 */
import { DEFAULT_SUB_STYLE, SUB_ENGINE_GEMINI, SUB_FX, SUB_ME, SUB_OTHERS, speakerColor, type SubEvent, type SubLine, type SubScene, type SubSpeaker, type SubStyle, type SubtitleDoc } from './subtitles';
import { funnySound, splitLongSegment, stripVoiceCommand, type FunnyKind } from './speech';

/** Jak dlouhý kousek videa jde Gemini najednou (vteřiny) - server pustí nejvýš 180 s a 4,2 MB. */
export const PRO_CHUNK_SECONDS = 120;
/** Malá kopie: výška obrazu, snímků za vteřinu (Gemini se víc stejně nedívá), kvalita, zvuk. */
export const PRO_PROXY = { height: 360, fps: 1, crf: 32, audioKbps: 48, audioRate: 24000 } as const;
/** Menší kopie, když se ta první nevejde. */
export const PRO_PROXY_SMALL = { height: 270, fps: 1, crf: 38, audioKbps: 32, audioRate: 16000 } as const;
/** Nejvíc bajtů jednoho kousku (v base64 o třetinu víc; server bere nejvýš 3,9 milionu znaků). */
export const PRO_MAX_CHUNK_BYTES = 2_800_000;

/** Klip na kousky stejné délky, nejvýš `max` vteřin. */
export function proChunks(durationSeconds: number, max = PRO_CHUNK_SECONDS): { start: number; seconds: number }[] {
  const duration = Math.max(0, durationSeconds);
  if (duration <= 0) return [];
  const count = Math.max(1, Math.ceil(duration / max - 1e-6));
  const size = duration / count;
  const out: { start: number; seconds: number }[] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.round(i * size * 100) / 100;
    const end = i === count - 1 ? duration : Math.round((i + 1) * size * 100) / 100;
    out.push({ start, seconds: Math.round((end - start) * 100) / 100 });
  }
  return out;
}

export type ProSpeaker = { id: string; kind: 'player' | 'friend' | 'game'; description: string };
export type ProWatch = {
  language: string | null;
  speakers: ProSpeaker[];
  lines: { t0: number; t1: number; speaker: string; text: string }[];
  sounds: { t0: number; t1: number; kind: 'laugh' | 'shout' | 'gunfire' | 'explosion' }[];
  scenes: { t0: number; t1: number; text: string; interest: number }[];
  /** Co se v kousku děje, krátce (od AI) - podklad pro plán, ať AI chápe děj. */
  summary?: string;
};

const SOUND_KINDS = ['laugh', 'shout', 'gunfire', 'explosion'] as const;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Odpověď serveru -> poznámky ke kousku; i od vlastního serveru jako cizí data. null = nic použitelného. */
export function proWatchFrom(data: unknown, durationSeconds: number): ProWatch | null {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, any>;
  const limit = durationSeconds + 1;
  // Čas jako číslo vteřin, nebo i "MM:SS(.s)" / "H:MM:SS" (vlastní AI to občas tak napíše).
  const seconds = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
    const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/.exec(t);
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
  };
  const time = (v: unknown) => {
    const n = seconds(v);
    return n !== null && n >= 0 && n <= limit ? round2(n) : null;
  };
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const speakers: ProSpeaker[] = [];
  for (const s of Array.isArray(d.speakers) ? d.speakers.slice(0, 12) : []) {
    const id = typeof s?.id === 'string' && /^[A-Za-z0-9_-]{1,8}$/.test(s.id) ? s.id : '';
    if (!id || speakers.some((x) => x.id === id)) continue;
    speakers.push({ id, kind: s.kind === 'player' || s.kind === 'game' ? s.kind : 'friend', description: text(s.description, 120) });
  }
  const pair = (x: any): [number, number] | null => {
    const a = time(x?.t0);
    const b = time(x?.t1);
    return a === null || b === null || b <= a ? null : [a, b];
  };
  const lines: ProWatch['lines'] = [];
  for (const l of Array.isArray(d.lines) ? d.lines.slice(0, 600) : []) {
    const t = pair(l);
    const value = text(l?.text, 300);
    if (!t || !value) continue;
    const speaker = typeof l.speaker === 'string' && speakers.some((s) => s.id === l.speaker) ? l.speaker : '?';
    lines.push({ t0: t[0], t1: t[1], speaker, text: value });
  }
  const sounds: ProWatch['sounds'] = [];
  for (const x of Array.isArray(d.sounds) ? d.sounds.slice(0, 300) : []) {
    const t = pair(x);
    if (t && (SOUND_KINDS as readonly string[]).includes(x.kind)) sounds.push({ t0: t[0], t1: t[1], kind: x.kind });
  }
  const scenes: ProWatch['scenes'] = [];
  for (const x of Array.isArray(d.scenes) ? d.scenes.slice(0, 300) : []) {
    const t = pair(x);
    const value = text(x?.text, 200);
    const interest = typeof x?.interest === 'number' && Number.isFinite(x.interest) ? Math.max(0, Math.min(3, Math.round(x.interest))) : 1;
    if (t && value) scenes.push({ t0: t[0], t1: t[1], text: value, interest });
  }
  if (lines.length === 0 && sounds.length === 0 && scenes.length === 0 && !text(d.summary, 400)) return null;
  const language = typeof d.language === 'string' && /^[a-z]{2,3}$/.test(d.language) ? d.language : null;
  const summary = text(d.summary, 400);
  return { language, speakers, lines, sounds, scenes, ...(summary ? { summary } : {}) };
}

/** Poznámky z kousků jednoho klipu dohromady: časy od začátku klipu, mluvčí bez opakování. */
export function mergeProWatch(parts: readonly { offset: number; watch: ProWatch }[]): ProWatch {
  const out: ProWatch = { language: null, speakers: [], lines: [], sounds: [], scenes: [] };
  const shift = <T extends { t0: number; t1: number }>(x: T, offset: number): T => ({ ...x, t0: round2(x.t0 + offset), t1: round2(x.t1 + offset) });
  const languages = new Map<string, number>();
  for (const { offset, watch } of parts) {
    for (const s of watch.speakers) {
      const known = out.speakers.find((x) => x.id === s.id);
      if (!known) out.speakers.push({ ...s });
      else if (!known.description && s.description) known.description = s.description;
    }
    out.lines.push(...watch.lines.map((l) => shift(l, offset)));
    out.sounds.push(...watch.sounds.map((x) => shift(x, offset)));
    out.scenes.push(...watch.scenes.map((x) => shift(x, offset)));
    if (watch.language) languages.set(watch.language, (languages.get(watch.language) ?? 0) + watch.lines.length + 1);
  }
  // Jazyk: ten, ve kterém bylo nejvíc řečeno.
  out.language = [...languages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // Shrnutí po kouscích za sebou (s časem, kde kousek začíná), nejvýš ~1200 znaků.
  const summaries = parts.filter((p) => p.watch.summary).map((p) => (parts.length > 1 ? `[from ${Math.round(p.offset)} s] ${p.watch.summary}` : p.watch.summary!));
  if (summaries.length > 0) out.summary = summaries.join(' ').slice(0, 1200);
  const byTime = <T extends { t0: number }>(a: T, b: T) => a.t0 - b.t0;
  out.lines.sort(byTime);
  out.sounds.sort(byTime);
  out.scenes.sort(byTime);
  return out;
}

type Range = { t0: number; t1: number };

/**
 * Čas věty od Gemini přichytí na úseky řeči z počítače: začátek na nejbližší začátek úseku
 * (do vteřiny), konec na nejbližší konec úseku (vteřina dřív až 1,2 s později). Bez úseků
 * zůstane čas od Gemini.
 */
export function snapToSpeech(t0: number, t1: number, ranges: readonly Range[] | null): [number, number] {
  if (!ranges || ranges.length === 0) return [round2(t0), round2(t1)];
  let start: number | null = null;
  let bestStart = Number.POSITIVE_INFINITY;
  for (const r of ranges) {
    const d = Math.abs(r.t0 - t0);
    if (d <= 1.0 && d < bestStart) {
      bestStart = d;
      start = r.t0;
    }
  }
  if (start === null) {
    // Věta začíná uprostřed úseku (víc vět jedním dechem): na začátek úseku jen když je blízko.
    const inside = ranges.find((r) => r.t0 <= t0 && r.t1 > t0);
    start = inside && t0 - inside.t0 <= 1.5 ? inside.t0 : t0;
  }
  let end: number | null = null;
  let bestEnd = Number.POSITIVE_INFINITY;
  for (const r of ranges) {
    const d = r.t1 - t1;
    if (d >= -1.0 && d <= 1.2 && r.t1 > start + 0.2 && Math.abs(d) < bestEnd) {
      bestEnd = Math.abs(d);
      end = r.t1;
    }
  }
  let stop = end ?? t1;
  if (stop <= start + 0.2) stop = Math.max(t1, start + 0.5);
  return [round2(start), round2(stop)];
}

const overlap = (a: Range, ranges: readonly Range[]) => ranges.reduce((sum, r) => sum + Math.max(0, Math.min(a.t1, r.t1) - Math.max(a.t0, r.t0)), 0);

/** Kolik času řeči mluvčího musí znít v mikrofonu, aby to byl hráč. */
export const PRO_PLAYER_MIC_RATIO = 0.55;

/**
 * Který z mluvčích od Gemini je hráč: ten, jehož řeč z velké části zní v mikrofonu (aspoň 55 %
 * jeho času, aspoň vteřina; úseky z mikrofonu se o půl vteřiny rozšíří - časy od Gemini bývají
 * kousek vedle). Bez mikrofonu (nebo bez hlídání řeči) ten, koho Gemini označila jako "player",
 * když je takový jediný. null = hráč nemluví.
 */
export function proPlayerSpeaker(watch: ProWatch, mic: readonly Range[] | null): string | null {
  if (mic) {
    const wide = mic.map((r) => ({ t0: r.t0 - 0.5, t1: r.t1 + 0.5 }));
    let best: { id: string; ratio: number } | null = null;
    for (const s of [...watch.speakers, { id: '?', kind: 'friend' as const, description: '' }]) {
      if (s.kind === 'game') continue;
      const mine = watch.lines.filter((l) => l.speaker === s.id);
      const total = mine.reduce((sum, l) => sum + (l.t1 - l.t0), 0);
      if (total < 1) continue;
      const ratio = mine.reduce((sum, l) => sum + Math.min(l.t1 - l.t0, overlap(l, wide)), 0) / total;
      if (ratio >= PRO_PLAYER_MIC_RATIO && (!best || ratio > best.ratio)) best = { id: s.id, ratio };
    }
    // I řádky bez určeného mluvčího ('?'), když zní z mikrofonu - pak jsou to hráčovy.
    return best?.id ?? null;
  }
  const players = watch.speakers.filter((s) => s.kind === 'player');
  return players.length === 1 ? players[0].id : null;
}

export type ProDocOptions = {
  language: string;
  style?: SubStyle;
  /** Hláška ("*smích*") tam, kde je slyšet smích nebo křik a nikdo nemluví. */
  funny?: boolean;
  /** Vyslovený hlasový povel se z vět hráče vynechá. */
  voiceCommands?: boolean;
  names: { me: string; voice: (n: number) => string; others: string };
};

/**
 * Poznámky od Gemini (celý klip) -> dokument titulků. Hlasy hry (postavy, hlasatel) do titulků
 * nejdou. Časy vět se přichytí na řeč z počítače: hráčovy na mikrofon, ostatních na jejich stopu.
 */
export function buildProSubtitleDoc(watch: ProWatch, ranges: { mic: Range[] | null; others: Range[] | null }, o: ProDocOptions): SubtitleDoc {
  const language = watch.language ?? o.language;
  const player = proPlayerSpeaker(watch, ranges.mic);
  const speakers: SubSpeaker[] = [];
  const idOf = new Map<string, string>();
  const ensure = (geminiId: string): string | null => {
    const kind = watch.speakers.find((s) => s.id === geminiId)?.kind;
    if (kind === 'game') return null;
    if (geminiId === player) {
      if (!speakers.some((s) => s.id === SUB_ME)) speakers.unshift({ id: SUB_ME, name: o.names.me, color: speakerColor(0), voice: null });
      return SUB_ME;
    }
    if (geminiId === '?') {
      if (!speakers.some((s) => s.id === SUB_OTHERS)) speakers.push({ id: SUB_OTHERS, name: o.names.others, color: speakerColor(9), voice: null });
      return SUB_OTHERS;
    }
    const known = idOf.get(geminiId);
    if (known) return known;
    const n = idOf.size + 1;
    const id = `s${n}`;
    idOf.set(geminiId, id);
    speakers.push({ id, name: o.names.voice(n), color: speakerColor(n), voice: null });
    return id;
  };
  const lines: SubLine[] = [];
  let counter = 0;
  for (const l of watch.lines) {
    const speaker = ensure(l.speaker);
    if (!speaker) continue;
    const text = o.voiceCommands && speaker === SUB_ME ? stripVoiceCommand(l.text) : l.text;
    if (!text) continue;
    const [t0, t1] = snapToSpeech(l.t0, l.t1, speaker === SUB_ME ? ranges.mic : ranges.others);
    for (const part of splitLongSegment({ t0, t1, text })) lines.push({ id: `l${counter++}`, t0: part.t0, t1: part.t1, text: part.text, speaker });
  }
  // U jednoho mluvčího se řádky nepřekrývají a každý trvá aspoň tak dlouho, jak dlouho se dá přečíst.
  for (const id of new Set(lines.map((l) => l.speaker))) {
    const mine = lines.filter((l) => l.speaker === id).sort((a, b) => a.t0 - b.t0);
    mine.forEach((line, i) => {
      const next = mine[i + 1];
      const need = Math.max(0.6, line.text.length / 20);
      if (line.t1 - line.t0 < need) line.t1 = round2(next ? Math.min(next.t0, line.t0 + need) : line.t0 + need);
      if (next && line.t1 > next.t0) line.t1 = round2(Math.max(line.t0 + 0.3, next.t0));
      if (next && next.t0 < line.t1) next.t0 = line.t1;
    });
  }
  // Hlášky tam, kde je smích nebo křik a nikdo nemluví (stejně jako u titulků z počítače).
  const events: SubEvent[] = watch.sounds.map((x) => ({ t0: x.t0, t1: x.t1, kind: x.kind }));
  if (o.funny) {
    const count: Record<FunnyKind, number> = { laugh: 0, shout: 0, voices: 0 };
    let lastEnd = -10;
    for (const x of watch.sounds) {
      if ((x.kind !== 'laugh' && x.kind !== 'shout') || x.t1 - x.t0 < 0.7 || x.t0 < lastEnd + 2.5) continue;
      const under = lines.reduce((sum, l) => sum + Math.max(0, Math.min(l.t1, x.t1) - Math.max(l.t0, x.t0)), 0);
      if (under > (x.t1 - x.t0) * 0.7) continue;
      const kind: FunnyKind = x.kind;
      lines.push({ id: `l${counter++}`, t0: x.t0, t1: Math.min(x.t1, x.t0 + 4), text: `*${funnySound(language, kind, count[kind]++ + Math.floor(x.t0))}*`, speaker: SUB_FX, fx: true });
      lastEnd = x.t1;
    }
    if (lines.some((l) => l.fx)) speakers.push({ id: SUB_FX, name: '', color: speakerColor(8), voice: null });
  }
  if (speakers.length === 0) speakers.push({ id: SUB_OTHERS, name: o.names.others, color: speakerColor(9), voice: null });
  lines.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  const scenes: SubScene[] = watch.scenes.map((x) => ({ ...x }));
  return {
    version: 1,
    language,
    lines,
    speakers,
    style: o.style ?? { ...DEFAULT_SUB_STYLE },
    burn: true,
    ...(events.length > 0 ? { events } : {}),
    ...(scenes.length > 0 ? { scenes } : {}),
    ...(watch.summary ? { summary: watch.summary } : {}),
    engine: SUB_ENGINE_GEMINI,
  };
}
