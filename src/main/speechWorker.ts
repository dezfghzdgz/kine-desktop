/**
 * Rozpoznávání řeči pro titulky - ve vlastním procesu (Electron utilityProcess; v testech
 * obyčejný podproces Node).
 *
 * Proč zvlášť: model má přes 1 GB a přepis jedné minuty zvuku zaměstná procesor na několik
 * vteřin - hlavní proces appky (zkratky, ukládání klipů, okna) se tím nesmí zdržet. Když
 * tenhle proces spadne (nativní knihovna), appka jede dál a jen řekne, že se přepis nepovedl.
 *
 * Postup pro každou zvukovou stopu (WAV 16 kHz mono, připraví ho hlavní proces přes ffmpeg):
 *   1. hlídání řeči (Silero VAD) najde úseky, kde je slyšet hlas,
 *   2. z mikrofonu se vyřadí přeslech (kamarád z reproduktorů - kopíruje druhou stopu a je tichý),
 *   3. model na zvuky (když je stažený) vyřadí, co hlas není (střelba, hudba), a smích / křik beze
 *      slov označí jako zvuk; po celé stopě navíc najde smích, křik, střelbu a výbuchy,
 *   4. řeč přepíše Whisper - několik úseků za sebou najednou (víc slov pohromadě = lepší
 *      porozumění) a ke každé větě vrátí čas; podle něj se věta umístí do času klipu. Úseky, na
 *      které text nevyšel (model se zacyklil nebo skončil dřív), se přepíšou ještě jednou zvlášť,
 *   5. u stop, kde mluví víc lidí, se z delších vět spočítá otisk hlasu (kdo mluví).
 * Text se nijak neupravuje. Nic se nikam neposílá a nic se neukládá.
 */
import { join } from 'node:path';
import { createReadStream, createWriteStream, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  ENVELOPE_HOP,
  SOUND_HOP_SECONDS,
  SOUND_UNCLEAR_SPEECH,
  SOUND_WINDOW_SECONDS,
  SPEECH_GROUP_GAP,
  SPEECH_SAMPLE_RATE,
  SPEECH_VOICE_MIN_SECONDS,
  bleedFlags,
  bleedFrames,
  classifyVoiceRange,
  cleanTimedSegments,
  distributeText,
  envelopeMatch,
  groupRanges,
  loudnessEnvelope,
  ownVoiceLevel,
  placeTimedSegments,
  soundEventsFrom,
  soundScores,
  voiceNoiseRanges,
  type PlacedLine,
  type SoundScores,
  type SpeechExtractMessage,
  type SpeechInMessage,
  type SpeechOutMessage,
  type SpeechPiece,
  type SpeechRangesMessage,
  type SpeechRunMessage,
  type SpeechSegment,
  type SpeechTrackResult,
  type TimedText,
} from '../shared/speech';
import type { SubEvent, SubEventKind } from '../shared/subtitles';

type RunMessage = SpeechRunMessage & {
  /** Složka balíčku sherpa-onnx-node mimo archiv asar (nativní knihovna se z archivu načíst nedá). */
  nativeDir: string;
};
type ExtractMessage = SpeechExtractMessage;
type InMessage = RunMessage | ExtractMessage | (SpeechRangesMessage & { nativeDir: string }) | Exclude<SpeechInMessage, SpeechRunMessage | SpeechExtractMessage | SpeechRangesMessage>;

type Stream = { acceptWaveform(o: { sampleRate: number; samples: Float32Array }): void; setOption?(key: string, value: string): void; inputFinished?(): void };
type Recognizer = { createStream(): Stream; decode(s: Stream): void; getResult(s: Stream): { text?: string } };
type Tagger = { createStream(): Stream; compute(s: Stream, topK?: number): { name: string; prob: number }[] };
type Vad = { acceptWaveform(s: Float32Array): void; isEmpty(): boolean; front(external?: boolean): { start: number; samples: Float32Array }; pop(): void; flush(): void };
type Extractor = { createStream(): Stream; isReady(s: Stream): boolean; compute(s: Stream, external?: boolean): Float32Array };
type Sherpa = {
  OfflineRecognizer: new (config: unknown) => Recognizer;
  Vad: new (config: unknown, bufferSeconds: number) => Vad;
  SpeakerEmbeddingExtractor: new (config: unknown) => Extractor;
  AudioTagging: new (config: unknown) => Tagger;
};

const parent = (process as unknown as { parentPort?: { on(ev: 'message', cb: (e: { data: InMessage }) => void): void; postMessage(m: SpeechOutMessage): void } }).parentPort;
const post = (m: SpeechOutMessage): void => {
  if (parent) parent.postMessage(m);
  else process.send?.(m);
};
/** Pustit ke slovu frontu zpráv (průběh má dojít hned, ne až na konci). */
const breathe = () => new Promise<void>((r) => setImmediate(r));

let sherpa: Sherpa | null = null;
let recognizer: { key: string; rec: Recognizer } | null = null;
let extractor: { key: string; ext: Extractor } | null = null;
let tagger: { key: string; tag: Tagger | null } | null = null;

function load(nativeDir: string): Sherpa {
  if (!sherpa) sherpa = require(join(nativeDir, 'sherpa-onnx.js')) as Sherpa;
  return sherpa;
}

/** WAV (PCM 16 bitů, mono) -> vzorky -1..1. Vlastní čtení: knihovní vrací paměť, kterou Electron v podprocesu nepovolí. */
export function readWav(file: string): { samples: Float32Array; sampleRate: number } {
  const buf = readFileSync(file);
  if (buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a wav file');
  let pos = 12;
  let sampleRate = SPEECH_SAMPLE_RATE;
  let channels = 1;
  let bits = 16;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      if (bits !== 16) throw new Error(`unsupported wav (${bits} bit)`);
      // ffmpeg do roury píše délku 0xFFFFFFFF; u souboru platí skutečná délka do konce.
      const end = Math.min(buf.length, size === 0xffffffff || size === 0 ? buf.length : body + size);
      const frames = Math.floor((end - body) / 2 / channels);
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) samples[i] = buf.readInt16LE(body + i * 2 * channels) / 32768;
      return { samples, sampleRate };
    }
    pos = body + size + (size % 2);
  }
  throw new Error('wav has no data');
}

function getRecognizer(so: Sherpa, m: RunMessage): Recognizer {
  // Jazyk se nastavuje u každého kusu zvlášť (decode), ne tady - jeden model v paměti pro všechny jazyky.
  const key = [m.models.encoder, m.models.decoder, m.threads].join('|');
  if (recognizer?.key === key) return recognizer.rec;
  const rec = new so.OfflineRecognizer({
    featConfig: { sampleRate: SPEECH_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      // Časy vět: číslo 1, ne true - knihovna volbu čte jako číslo. Bez ní se text nedá spolehlivě umístit do času.
      whisper: { encoder: m.models.encoder, decoder: m.models.decoder, language: '', task: 'transcribe', enableSegmentTimestamps: 1 },
      tokens: m.models.tokens,
      numThreads: m.threads,
      provider: 'cpu',
      debug: 0,
    },
  });
  recognizer = { key, rec };
  return rec;
}

function getExtractor(so: Sherpa, m: RunMessage): Extractor | null {
  if (!m.models.speaker) return null;
  const key = `${m.models.speaker}|${m.threads}`;
  if (extractor?.key === key) return extractor.ext;
  const ext = new so.SpeakerEmbeddingExtractor({ model: m.models.speaker, numThreads: m.threads, debug: 0 });
  extractor = { key, ext };
  return ext;
}

/** Úseky řeči ve stopě: začátek a konec ve vzorcích. */
function speechRanges(so: Sherpa, vadModel: string, samples: Float32Array, threshold = 0.5): { start: number; end: number }[] {
  const window = 512;
  const vad = new so.Vad(
    {
      sileroVad: { model: vadModel, threshold, minSilenceDuration: 0.45, minSpeechDuration: 0.25, windowSize: window, maxSpeechDuration: 10 },
      sampleRate: SPEECH_SAMPLE_RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    60
  );
  const out: { start: number; end: number }[] = [];
  const take = () => {
    while (!vad.isEmpty()) {
      const seg = vad.front(false);
      vad.pop();
      out.push({ start: seg.start, end: seg.start + seg.samples.length });
    }
  };
  for (let i = 0; i + window <= samples.length; i += window) {
    vad.acceptWaveform(samples.subarray(i, i + window));
    take();
  }
  vad.flush();
  take();
  return out;
}

function voiceprint(ext: Extractor, samples: Float32Array): number[] | null {
  const st = ext.createStream();
  st.acceptWaveform({ sampleRate: SPEECH_SAMPLE_RATE, samples });
  st.inputFinished?.();
  if (!ext.isReady(st)) return null;
  const e = ext.compute(st, false);
  let norm = 0;
  for (const v of e) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return Array.from(e, (v) => Math.round((v / norm) * 1e4) / 1e4);
}

/** Model na zvuky - null, když není stažený nebo se nepovedl načíst (přepis se bez něj obejde). */
function getTagger(so: Sherpa, m: RunMessage): Tagger | null {
  if (!m.models.tag || !m.models.tagLabels) return null;
  const key = `${m.models.tag}|${m.models.tagLabels}`;
  if (tagger?.key === key) return tagger.tag;
  let tag: Tagger | null = null;
  try {
    tag = new so.AudioTagging({ model: { ced: m.models.tag, numThreads: 1, debug: 0, provider: 'cpu' }, labels: m.models.tagLabels, topK: 40 });
  } catch {
    tag = null;
  }
  tagger = { key, tag };
  return tag;
}

function tagScores(tag: Tagger, samples: Float32Array): SoundScores {
  const st = tag.createStream();
  st.acceptWaveform({ sampleRate: SPEECH_SAMPLE_RATE, samples });
  return soundScores(tag.compute(st, 40));
}

/** `speech` = jak moc v úseku slyší řeč model na zvuky (0-1; bez modelu chybí). */
type Range = { start: number; end: number; speech?: number };
type Decoded = { text: string; lang: string; segments: TimedText[] };
type Group = { track: number; ranges: Range[]; pieces: SpeechPiece[]; samples: Float32Array; seconds: number; decoded?: Decoded };

/**
 * Jeden průchod modelem: `language` null = ať jazyk pozná model sám (vrátí ho v `lang`). Vedle
 * celého textu vrací věty s časem (vteřiny od začátku předaného zvuku).
 */
function decode(rec: Recognizer, samples: Float32Array, language: string | null): Decoded {
  const st = rec.createStream();
  try {
    // Výchozích 6 slovních dílků za vteřinu rychlou řeč usekne uprostřed věty.
    st.setOption?.('max_tokens_per_second', '25');
    if (language) st.setOption?.('language', language);
  } catch {
    // starší knihovna volby nezná - přepíše se s výchozí mezí a jazyk pozná sama
  }
  st.acceptWaveform({ sampleRate: SPEECH_SAMPLE_RATE, samples });
  rec.decode(st);
  const r = rec.getResult(st) as { text?: string; lang?: string; segment_texts?: unknown; segment_timestamps?: unknown; segment_durations?: unknown };
  const lang = String(r.lang ?? '').replace(/[^a-z]/gi, '').toLowerCase();
  const texts = Array.isArray(r.segment_texts) ? r.segment_texts : [];
  const starts = Array.isArray(r.segment_timestamps) ? r.segment_timestamps : [];
  const lengths = Array.isArray(r.segment_durations) ? r.segment_durations : [];
  const segments: TimedText[] = [];
  texts.forEach((text, i) => {
    const start = Number(starts[i]);
    const length = Number(lengths[i]);
    if (Number.isFinite(start) && start >= 0) segments.push({ start, end: start + (Number.isFinite(length) && length > 0 ? length : 1), text: String(text ?? '') });
  });
  return { text: String(r.text ?? '').trim(), lang: /^[a-z]{2,3}$/.test(lang) ? lang : '', segments };
}

/**
 * Jakým jazykem se v nahrávce mluví: model to pozná z nejdelších souvislých kusů řeči (mikrofon
 * má přednost - je čistý), hlasuje se podle délky. Při nerozhodném výsledku rozhodne jazyk appky.
 */
function detectLanguage(rec: Recognizer, groups: Group[], kinds: string[], hint: string): string {
  const candidates = [...groups].sort((a, b) => Number(kinds[b.track] === 'mic') - Number(kinds[a.track] === 'mic') || b.seconds - a.seconds).slice(0, 3);
  const votes = new Map<string, number>();
  let total = 0;
  for (const g of candidates) {
    const r = decode(rec, g.samples, null);
    g.decoded = r;
    if (!r.lang) continue;
    votes.set(r.lang, (votes.get(r.lang) ?? 0) + g.seconds);
    total += g.seconds;
  }
  let best = '';
  for (const [lang, weight] of votes) if (!best || weight > (votes.get(best) ?? 0)) best = lang;
  if (!best) return hint || 'en';
  if (hint && hint !== best && (votes.get(hint) ?? 0) >= total * 0.4) return hint;
  return best;
}

/**
 * Úseky řeči spojí do jednoho zvuku (s krátkým tichem mezi nimi) a zapíše, kde který leží - model
 * tak slyší víc slov pohromadě a rozumí líp, než když dostane každý výkřik zvlášť.
 */
function joinRanges(samples: Float32Array, ranges: readonly Range[]): { joined: Float32Array; pieces: SpeechPiece[] } {
  const sr = SPEECH_SAMPLE_RATE;
  const gap = Math.round(SPEECH_GROUP_GAP * sr);
  const parts: { from: number; to: number }[] = [];
  const pieces: SpeechPiece[] = [];
  let at = 0;
  for (const r of ranges) {
    // Kousek zvuku před a za úsekem: hlídání řeči ořezává těsně a model by spolkl krajní slova.
    const from = Math.max(0, r.start - Math.round(0.15 * sr));
    const to = Math.min(samples.length, r.end + Math.round(0.2 * sr));
    parts.push({ from, to });
    pieces.push({ at: at / sr, length: (to - from) / sr, from: from / sr, t0: r.start / sr, t1: r.end / sr });
    at += to - from + gap;
  }
  const joined = new Float32Array(at);
  let pos = 0;
  for (const p of parts) {
    joined.set(samples.subarray(p.from, p.to), pos);
    pos += p.to - p.from + gap;
  }
  return { joined, pieces };
}

/** Text bez časů (model je nevrátil) rozdělí mezi kusy podle jejich délky - nouzová cesta. */
function spread(text: string, pieces: readonly SpeechPiece[]): PlacedLine[] {
  const texts = distributeText(text, pieces.map((p) => p.t1 - p.t0));
  const out: PlacedLine[] = [];
  pieces.forEach((p, piece) => {
    if (texts[piece]) out.push({ t0: Math.round(p.t0 * 100) / 100, t1: Math.round(p.t1 * 100) / 100, text: texts[piece], piece });
  });
  return out;
}

/**
 * Přepis jedné skupiny úseků: věty s časy od modelu se umístí do času stopy; na které úseky text
 * nevyšel (model se zacyklil nebo skončil dřív), ty se přepíšou ještě jednou samostatně.
 */
function transcribeGroup(rec: Recognizer, samples: Float32Array, g: Group, language: string): { lines: PlacedLine[]; empty: number[] } {
  const first = g.decoded && g.decoded.lang === language ? g.decoded : decode(rec, g.samples, language);
  const timed = cleanTimedSegments(first.segments);
  if (first.segments.length === 0 && first.text) return { lines: spread(first.text, g.pieces), empty: [] };
  const placed = placeTimedSegments(timed, g.pieces);
  const again = placed.empty.filter((i) => g.pieces[i].t1 - g.pieces[i].t0 >= 0.35);
  const seconds = again.reduce((sum, i) => sum + (g.pieces[i].t1 - g.pieces[i].t0), 0);
  // Stejný zvuk podruhé by dopadl stejně - znovu se zkouší jen menší díl skupiny.
  if (again.length === 0 || again.length === g.pieces.length || seconds < 0.8) return placed;
  const sr = SPEECH_SAMPLE_RATE;
  const retry = joinRanges(samples, again.map((i) => ({ start: Math.round(g.pieces[i].t0 * sr), end: Math.round(g.pieces[i].t1 * sr) })));
  const second = decode(rec, retry.joined, language);
  const more = second.segments.length === 0 && second.text ? spread(second.text, retry.pieces) : placeTimedSegments(cleanTimedSegments(second.segments), retry.pieces).lines;
  const lines = [...placed.lines, ...more.map((l) => ({ ...l, piece: again[l.piece] }))];
  const filled = new Set(lines.map((l) => l.piece));
  return { lines, empty: g.pieces.map((_, i) => i).filter((i) => !filled.has(i)) };
}

/**
 * Úseky řeči ve stopě (vzorky). V mikrofonu bez přeslechu: celé úseky, které jsou jen kamarád
 * z reproduktorů, pryč; uvnitř zbylých se přeslech ztlumí (vrací i takhle upravené vzorky).
 */
function voiceRanges(so: Sherpa, vadModel: string, track: { kind: SpeechTrackResult['kind']; samples: Float32Array }, referenceEnvelope: ReturnType<typeof loudnessEnvelope> | null): { samples: Float32Array; ranges: Range[] } {
  let samples = track.samples;
  let ranges: Range[] = speechRanges(so, vadModel, samples);
  if (track.kind === 'mic' && referenceEnvelope && ranges.length > 0) {
    const envelope = loudnessEnvelope(samples);
    const stats = ranges.map((r) => {
      const a = Math.floor(r.start / ENVELOPE_HOP);
      const b = Math.min(envelope.length, Math.floor(r.end / ENVELOPE_HOP));
      let sum = 0;
      for (let i = a; i < b; i++) sum += envelope[i] * envelope[i];
      return { rms: b > a ? Math.sqrt(sum / (b - a)) : 0, match: envelopeMatch(envelope, referenceEnvelope, a, b) };
    });
    // Kopie stopy se ztlumeným přeslechem - hlídání řeči na ní pak úsek začne až tam, kde mluví hráč sám.
    const flags = bleedFlags(stats);
    const mask = bleedFrames(envelope, referenceEnvelope, ownVoiceLevel(stats));
    if (mask.some((v) => v === 1)) {
      samples = samples.slice();
      for (let i = 0; i < mask.length; i++) if (mask[i]) samples.fill(0, i * ENVELOPE_HOP, (i + 1) * ENVELOPE_HOP);
      const kept = ranges.filter((_, i) => !flags[i]);
      // Po ztlumení se úseky hledají znovu, ale jen tam, kde byly předtím a nebyly celé přeslech.
      ranges = speechRanges(so, vadModel, samples).filter((r) => kept.some((k) => Math.min(k.end, r.end) - Math.max(k.start, r.start) > (r.end - r.start) * 0.5));
    } else ranges = ranges.filter((_, i) => !flags[i]);
  }
  return { samples, ranges };
}

/**
 * Jen úseky řeči v každé stopě (Kine AI Pro: slova napíše Gemini, počítač dodá přesné časy a pozná,
 * kdy mluví hráč do mikrofonu). Stačí malý model hlídání řeči - bez modelu přepisu.
 */
function rangesOnly(m: SpeechRangesMessage & { nativeDir: string }): { kind: SpeechTrackResult['kind']; ranges: { t0: number; t1: number }[] }[] {
  const so = load(m.nativeDir);
  const sr = SPEECH_SAMPLE_RATE;
  const loaded = m.tracks.map((track) => {
    const wav = readWav(track.wav);
    if (wav.sampleRate !== sr) throw new Error(`wav must be ${sr} Hz (got ${wav.sampleRate})`);
    return { kind: track.kind, samples: wav.samples };
  });
  const reference = loaded.find((t) => t.kind === 'game');
  const referenceEnvelope = reference ? loudnessEnvelope(reference.samples) : null;
  const round = (v: number) => Math.round((m.offset + v) * 100) / 100;
  return loaded.map((track) => ({
    kind: track.kind,
    ranges: voiceRanges(so, m.vad, track, referenceEnvelope).ranges.map((r) => ({ t0: round(r.start / sr), t1: round(r.end / sr) })),
  }));
}

async function run(m: RunMessage): Promise<{ tracks: SpeechTrackResult[]; language: string }> {
  const so = load(m.nativeDir);
  const rec = getRecognizer(so, m);
  const tag = getTagger(so, m);
  const sr = SPEECH_SAMPLE_RATE;
  const round = (v: number) => Math.round((m.offset + v) * 100) / 100;
  const loaded = m.tracks.map((track) => {
    const wav = readWav(track.wav);
    if (wav.sampleRate !== sr) throw new Error(`wav must be ${sr} Hz (got ${wav.sampleRate})`);
    return { kind: track.kind, voices: track.voices, samples: wav.samples };
  });
  // Přeslech v mikrofonu se pozná proti stopě, ze které hrají reproduktory (hlasy ostatních / zvuk hry).
  const reference = loaded.find((t) => t.kind === 'game');
  const referenceEnvelope = reference ? loudnessEnvelope(reference.samples) : null;
  const plan: { kind: SpeechTrackResult['kind']; samples: Float32Array; ranges: Range[]; sounds: SubEvent[]; unclear: boolean; voices: boolean }[] = [];
  for (const track of loaded) {
    const voiced = voiceRanges(so, m.models.vad, track, referenceEnvelope);
    const samples = voiced.samples;
    let ranges: Range[] = voiced.ranges;
    const strict = ranges;
    let sounds: SubEvent[] = [];
    if (tag) {
      // Co hlídání řeči označilo, ale hlas to není (střelba, hudba, zvuky hry), se nepřepisuje vůbec;
      // smích a křik beze slov taky ne - vyšel by z nich nesmysl - a jdou dál jako zvuk.
      const kept: Range[] = [];
      const least = Math.round(SOUND_WINDOW_SECONDS * sr);
      for (const r of ranges) {
        // Krátký úsek se posuzuje i s okolím - na půl vteřině zvuku se model plete.
        const extra = Math.max(0, Math.ceil((least - (r.end - r.start)) / 2));
        const scores = tagScores(tag, samples.subarray(Math.max(0, r.start - extra), Math.min(samples.length, r.end + extra)));
        const what = classifyVoiceRange(scores, track.kind === 'mic');
        if (what === 'speech') kept.push({ start: r.start, end: r.end, speech: scores.speech });
        else if (what !== 'drop') sounds.push({ t0: r.start / sr, t1: r.end / sr, kind: what });
      }
      ranges = kept;
      // Po celé stopě: smích a křik (pro hlášky i plán sestřihu), ve zvuku hry i střelba a výbuchy (jen pro plán).
      const windows: { t0: number; t1: number; scores: SoundScores }[] = [];
      const size = Math.round(SOUND_WINDOW_SECONDS * sr);
      const hop = Math.round(SOUND_HOP_SECONDS * sr);
      for (let at = 0; at + size <= samples.length; at += hop) {
        let sum = 0;
        for (let i = at; i < at + size; i += 4) sum += samples[i] * samples[i];
        // Skoro ticho se neposlouchá (šetří čas a model si v šumu nic nevymyslí).
        if (Math.sqrt(sum / (size / 4)) < 0.004) continue;
        windows.push({ t0: at / sr, t1: (at + size) / sr, scores: tagScores(tag, samples.subarray(at, at + size)) });
        if (windows.length % 40 === 0) await breathe();
      }
      const kinds: SubEventKind[] = track.kind === 'mic' ? ['laugh', 'shout'] : ['laugh', 'shout', 'gunfire', 'explosion'];
      sounds = [...sounds, ...soundEventsFrom(windows, kinds)];
    } else if (track.kind === 'mic') {
      // Bez modelu na zvuky: hlasitý hlas mimo řeč podle citlivějšího hlídání - jen v mikrofonu
      // (ve zvuku hry by se takhle za "řev" vydávala střelba).
      try {
        const rms = (start: number, end: number) => {
          const a = Math.max(0, start);
          const b = Math.min(samples.length, end);
          let sum = 0;
          for (let i = a; i < b; i++) sum += samples[i] * samples[i];
          return b > a ? Math.sqrt(sum / (b - a)) : 0;
        };
        sounds = voiceNoiseRanges(speechRanges(so, m.models.vad, samples, 0.3), strict, sr, rms).map((r) => ({ t0: r.start / sr, t1: r.end / sr, kind: 'shout' as const }));
      } catch {
        // bez hlášek se titulky obejdou
      }
    }
    // Úsek řeči, ze kterého nevyšel text ("všichni naráz"), se hlásí jen tam, kde víme, že to řeč je:
    // s modelem na zvuky podle něj (u každého úseku zvlášť), bez něj jen v mikrofonu.
    plan.push({ kind: track.kind, samples, ranges, sounds, unclear: !!tag || track.kind === 'mic', voices: track.voices });
  }
  const total = plan.reduce((sum, p) => sum + p.ranges.length, 0);
  let done = 0;
  post({ type: 'progress', id: m.id, done, total });
  const groups: Group[] = [];
  plan.forEach((p, track) => {
    for (const ranges of groupRanges(p.ranges, sr)) {
      const { joined, pieces } = joinRanges(p.samples, ranges);
      groups.push({ track, ranges, pieces, samples: joined, seconds: ranges.reduce((sum, r) => sum + (r.end - r.start) / sr, 0) });
    }
  });
  const language = m.language && m.language !== 'auto' ? m.language : detectLanguage(rec, groups, plan.map((p) => p.kind), m.hint ?? '');
  await breathe();
  const out: SpeechTrackResult[] = plan.map((p) => ({ kind: p.kind, segments: [] }));
  for (const g of groups) {
    const p = plan[g.track];
    const ext = p.voices ? getExtractor(so, m) : null;
    const { lines, empty } = transcribeGroup(rec, p.samples, g, language);
    const pieceVoice = new Map<number, number[] | null>();
    for (const line of lines) {
      const seg: SpeechSegment = { t0: round(line.t0), t1: round(line.t1), text: line.text };
      if (ext) {
        // Otisk hlasu z věty samotné, když je dost dlouhá; jinak z celého úseku řeči (stejný mluvčí bez nádechu).
        const piece = g.pieces[line.piece];
        if (line.t1 - line.t0 >= SPEECH_VOICE_MIN_SECONDS) seg.emb = voiceprint(ext, p.samples.subarray(Math.round(line.t0 * sr), Math.round(line.t1 * sr)));
        else if (piece.t1 - piece.t0 >= SPEECH_VOICE_MIN_SECONDS) {
          if (!pieceVoice.has(line.piece)) pieceVoice.set(line.piece, voiceprint(ext, p.samples.subarray(Math.round(piece.t0 * sr), Math.round(piece.t1 * sr))));
          seg.emb = pieceVoice.get(line.piece) ?? null;
        }
      }
      out[g.track].segments.push(seg);
    }
    // I úsek řeči, ze kterého text nevyšel: že se tam mluvilo, se hodí vědět (hlášky místo ničeho).
    if (p.unclear) {
      for (const i of empty) {
        const speech = g.ranges[i]?.speech;
        if (speech === undefined || speech >= SOUND_UNCLEAR_SPEECH) out[g.track].segments.push({ t0: round(g.pieces[i].t0), t1: round(g.pieces[i].t1), text: '' });
      }
    }
    done += g.ranges.length;
    post({ type: 'progress', id: m.id, done, total });
    await breathe();
  }
  plan.forEach((p, track) => {
    for (const e of p.sounds) out[track].segments.push({ t0: round(e.t0), t1: round(e.t1), text: '', noise: true, sound: e.kind });
    out[track].segments.sort((a, b) => a.t0 - b.t0);
  });
  return { tracks: out, language };
}

/**
 * Archiv modelu (.tar.bz2) rozbalí jen na soubory, které appka potřebuje. Vlastní rozbalení
 * v JavaScriptu: systémový tar ve Windows 10 bzip2 neumí. Trvá to desítky vteřin - proto tady
 * a ne v hlavním procesu.
 */
function extract(m: ExtractMessage): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const bz2 = require('unbzip2-stream') as () => NodeJS.ReadWriteStream;
    const tar = require('tar-stream') as { extract(): NodeJS.WritableStream & { on(ev: 'entry', cb: (header: { name: string; type: string }, stream: NodeJS.ReadableStream, next: () => void) => void): unknown } };
    const want = new Set(m.files);
    const total = statSync(m.archive).size;
    let read = 0;
    let lastPercent = -1;
    const found = new Set<string>();
    const source = createReadStream(m.archive);
    source.on('data', (chunk: string | Buffer) => {
      read += chunk.length;
      const percent = Math.floor((read / total) * 100);
      if (percent !== lastPercent) {
        lastPercent = percent;
        post({ type: 'progress', id: m.id, done: percent, total: 100 });
      }
    });
    const ex = tar.extract();
    ex.on('entry', (header, stream, next) => {
      const name = header.name.replace(/^\.\//, '');
      // Jen soubory ze seznamu - nic z archivu se nezapíše jinam než do složky modelů.
      if (header.type !== 'file' || !want.has(name)) {
        stream.resume();
        stream.on('end', next);
        return;
      }
      const target = join(m.dir, ...name.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      const out = createWriteStream(target);
      out.on('error', reject);
      out.on('finish', () => {
        found.add(name);
        next();
      });
      stream.pipe(out);
    });
    (ex as unknown as NodeJS.EventEmitter).on('finish', () => (found.size === want.size ? resolve() : reject(new Error(`archive is missing files (${found.size}/${want.size})`))));
    (ex as unknown as NodeJS.EventEmitter).on('error', reject);
    source.on('error', reject);
    const unpacked = source.pipe(bz2());
    unpacked.on('error', reject);
    unpacked.pipe(ex as unknown as NodeJS.WritableStream);
  });
}

let busy = false;
function onMessage(m: InMessage): void {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'stop') {
    process.exit(0);
  } else if (m.type === 'extract') {
    if (busy) return post({ type: 'error', id: m.id, message: 'busy' });
    busy = true;
    extract(m)
      .then(() => post({ type: 'extracted', id: m.id }))
      .catch((e: Error) => post({ type: 'error', id: m.id, message: String(e?.message ?? e).slice(0, 500) }))
      .finally(() => {
        busy = false;
      });
  } else if (m.type === 'ranges') {
    if (busy) return post({ type: 'error', id: m.id, message: 'busy' });
    busy = true;
    Promise.resolve()
      .then(() => post({ type: 'ranges', id: m.id, tracks: rangesOnly(m) }))
      .catch((e: Error) => post({ type: 'error', id: m.id, message: String(e?.message ?? e).slice(0, 500) }))
      .finally(() => {
        busy = false;
      });
  } else if (m.type === 'run') {
    if (busy) return post({ type: 'error', id: m.id, message: 'busy' });
    busy = true;
    run(m)
      .then((r) => post({ type: 'result', id: m.id, tracks: r.tracks, language: r.language }))
      .catch((e: Error) => post({ type: 'error', id: m.id, message: String(e?.message ?? e).slice(0, 500) }))
      .finally(() => {
        busy = false;
      });
  }
}

if (parent) parent.on('message', (e) => onMessage(e.data));
else process.on('message', (m) => onMessage(m as InMessage));
post({ type: 'ready' });
