/**
 * Rozpoznávání řeči pro titulky - ve vlastním procesu (Electron utilityProcess; v testech
 * obyčejný podproces Node).
 *
 * Proč zvlášť: model má přes 1 GB a přepis jedné minuty zvuku zaměstná procesor na několik
 * vteřin - hlavní proces appky (zkratky, ukládání klipů, okna) se tím nesmí zdržet. Když
 * tenhle proces spadne (nativní knihovna), appka jede dál a jen řekne, že se přepis nepovedl.
 *
 * Postup pro každou zvukovou stopu (WAV 16 kHz mono, připraví ho hlavní proces přes ffmpeg):
 *   1. hlídání řeči (Silero VAD) najde úseky, kde někdo mluví - z nich jsou časy titulků,
 *   2. úseky přepíše Whisper - několik za sebou najednou (víc slov pohromadě = lepší porozumění),
 *      text se pak rozdělí zpátky mezi úseky podle jejich délky,
 *   3. u stop, kde mluví víc lidí, se z delších úseků spočítá otisk hlasu (kdo mluví).
 * Text se nijak neupravuje. Nic se nikam neposílá a nic se neukládá.
 */
import { join } from 'node:path';
import { createReadStream, createWriteStream, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { SPEECH_GROUP_GAP, SPEECH_SAMPLE_RATE, SPEECH_VOICE_MIN_SECONDS, distributeText, groupRanges, voiceNoiseRanges, type SpeechExtractMessage, type SpeechInMessage, type SpeechOutMessage, type SpeechRunMessage, type SpeechSegment, type SpeechTrackResult } from '../shared/speech';

type RunMessage = SpeechRunMessage & {
  /** Složka balíčku sherpa-onnx-node mimo archiv asar (nativní knihovna se z archivu načíst nedá). */
  nativeDir: string;
};
type ExtractMessage = SpeechExtractMessage;
type InMessage = RunMessage | ExtractMessage | Exclude<SpeechInMessage, SpeechRunMessage | SpeechExtractMessage>;

type Stream = { acceptWaveform(o: { sampleRate: number; samples: Float32Array }): void; setOption?(key: string, value: string): void; inputFinished?(): void };
type Recognizer = { createStream(): Stream; decode(s: Stream): void; getResult(s: Stream): { text?: string } };
type Vad = { acceptWaveform(s: Float32Array): void; isEmpty(): boolean; front(external?: boolean): { start: number; samples: Float32Array }; pop(): void; flush(): void };
type Extractor = { createStream(): Stream; isReady(s: Stream): boolean; compute(s: Stream, external?: boolean): Float32Array };
type Sherpa = {
  OfflineRecognizer: new (config: unknown) => Recognizer;
  Vad: new (config: unknown, bufferSeconds: number) => Vad;
  SpeakerEmbeddingExtractor: new (config: unknown) => Extractor;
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
      whisper: { encoder: m.models.encoder, decoder: m.models.decoder, language: '', task: 'transcribe' },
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

type Group = { track: number; ranges: { start: number; end: number }[]; samples: Float32Array; seconds: number; text?: string; lang?: string };

/** Jeden průchod modelem: `language` null = ať jazyk pozná model sám (vrátí ho v `lang`). */
function decode(rec: Recognizer, samples: Float32Array, language: string | null): { text: string; lang: string } {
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
  const r = rec.getResult(st) as { text?: string; lang?: string };
  const lang = String(r.lang ?? '').replace(/[^a-z]/gi, '').toLowerCase();
  return { text: String(r.text ?? '').trim(), lang: /^[a-z]{2,3}$/.test(lang) ? lang : '' };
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
    g.text = r.text;
    g.lang = r.lang;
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

async function run(m: RunMessage): Promise<{ tracks: SpeechTrackResult[]; language: string }> {
  const so = load(m.nativeDir);
  const rec = getRecognizer(so, m);
  const sr = SPEECH_SAMPLE_RATE;
  const plan: { kind: SpeechTrackResult['kind']; samples: Float32Array; ranges: { start: number; end: number }[]; noise: { start: number; end: number }[]; voices: boolean }[] = [];
  for (const track of m.tracks) {
    const wav = readWav(track.wav);
    if (wav.sampleRate !== sr) throw new Error(`wav must be ${sr} Hz (got ${wav.sampleRate})`);
    const samples = wav.samples;
    const ranges = speechRanges(so, m.models.vad, samples);
    // Hlas, který není řeč (smích, řev): citlivější průchod hlídáním hlasu, jen hlasitá místa mimo řeč.
    // Přepisovat se nedají - poslouží titulkům jako místa pro hlášku místo ničeho.
    let noise: { start: number; end: number }[] = [];
    try {
      const rms = (start: number, end: number) => {
        const a = Math.max(0, start);
        const b = Math.min(samples.length, end);
        let sum = 0;
        for (let i = a; i < b; i++) sum += samples[i] * samples[i];
        return b > a ? Math.sqrt(sum / (b - a)) : 0;
      };
      noise = voiceNoiseRanges(speechRanges(so, m.models.vad, samples, 0.3), ranges, sr, rms);
    } catch {
      // bez hlášek se titulky obejdou
    }
    plan.push({ kind: track.kind, samples, ranges, noise, voices: track.voices });
  }
  const total = plan.reduce((sum, p) => sum + p.ranges.length, 0);
  let done = 0;
  post({ type: 'progress', id: m.id, done, total });
  // Několik úseků řeči za sebou se přepisuje najednou (s krátkým tichem mezi nimi): model
  // tak slyší víc slov pohromadě a rozumí líp, než když dostane každý výkřik zvlášť.
  const gap = new Float32Array(Math.round(SPEECH_GROUP_GAP * sr));
  const groups: Group[] = [];
  plan.forEach((p, track) => {
    for (const ranges of groupRanges(p.ranges, sr)) {
      const pieces: Float32Array[] = [];
      let seconds = 0;
      for (const r of ranges) {
        // Kousek zvuku před a za úsekem: hlídání řeči ořezává těsně a model by spolkl krajní slova.
        const from = Math.max(0, r.start - Math.round(0.15 * sr));
        const to = Math.min(p.samples.length, r.end + Math.round(0.2 * sr));
        pieces.push(p.samples.subarray(from, to), gap);
        seconds += (r.end - r.start) / sr;
      }
      const joined = new Float32Array(pieces.reduce((sum, x) => sum + x.length, 0));
      let at = 0;
      for (const piece of pieces) {
        joined.set(piece, at);
        at += piece.length;
      }
      groups.push({ track, ranges, samples: joined, seconds });
    }
  });
  const language = m.language && m.language !== 'auto' ? m.language : detectLanguage(rec, groups, plan.map((p) => p.kind), m.hint ?? '');
  await breathe();
  const out: SpeechTrackResult[] = plan.map((p) => ({ kind: p.kind, segments: [] }));
  for (const g of groups) {
    const p = plan[g.track];
    const ext = p.voices ? getExtractor(so, m) : null;
    // Kus přepsaný už při zjišťování jazyka (a ve správném jazyce) se podruhé nepřepisuje.
    const text = g.text !== undefined && g.lang === language ? g.text : decode(rec, g.samples, language).text;
    const texts = distributeText(text, g.ranges.map((r) => (r.end - r.start) / sr));
    g.ranges.forEach((r, i) => {
      const part = texts[i] ?? '';
      const seconds = (r.end - r.start) / sr;
      const seg: SpeechSegment = { t0: Math.round((m.offset + r.start / sr) * 100) / 100, t1: Math.round((m.offset + r.end / sr) * 100) / 100, text: part };
      if (ext && part && seconds >= SPEECH_VOICE_MIN_SECONDS) seg.emb = voiceprint(ext, p.samples.subarray(r.start, r.end));
      // I úsek, ze kterého text nevyšel: že se tam mluvilo, se hodí vědět (hlášky místo ničeho).
      out[g.track].segments.push(seg);
    });
    done += g.ranges.length;
    post({ type: 'progress', id: m.id, done, total });
    await breathe();
  }
  plan.forEach((p, track) => {
    for (const r of p.noise) out[track].segments.push({ t0: Math.round((m.offset + r.start / sr) * 100) / 100, t1: Math.round((m.offset + r.end / sr) * 100) / 100, text: '', noise: true });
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
