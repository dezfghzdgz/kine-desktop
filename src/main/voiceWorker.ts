/**
 * Hlasové povely - rozpoznávání ve vlastním procesu (Electron utilityProcess).
 *
 * Proč zvlášť: model (WebAssembly, ~16 MB) se při načtení chvíli překládá a
 * každých 100 ms zvuku stojí pár milisekund procesoru - hlavní proces appky
 * (zkratky, ukládání klipů, okna) se tím nesmí zdržovat. Když tenhle proces
 * spadne, appka jede dál, jen bez hlasu (src/main/voice.ts ho zkusí znovu).
 *
 * Zvuk: snímací stránka posílá mikrofon hráče převzorkovaný na 16 kHz po
 * kouscích 100 ms (src/renderer/voiceTap.ts) přes hlavní proces. Ticho se
 * modelu vůbec nedává (hlídání hlasitosti s 0,4 s zpětně) - když hráč
 * mlčí, proces skoro nic nedělá.
 *
 * Nic se nikam neposílá a nic se neukládá: zvuk žije jen v paměti
 * po dobu rozpoznání.
 */
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { voiceCommandOf, voiceWallTime, VOICE_MODEL_FILES, VOICE_SAMPLE_RATE, type VoiceCommandId } from '../shared/voice';

type Tuning = { maxActivePaths: number; keywordsScore: number; keywordsThreshold: number };
type InitMessage = {
  type: 'init';
  /** Složka s modelem (build/voice, v zabalené appce app.asar.unpacked/build/voice). */
  modelDir: string;
  /** Složka balíčku sherpa-onnx (kvůli souboru .wasm mimo archiv asar). */
  wasmDir: string;
  keywords: string;
  tuning: Tuning;
  /** Vlastní povely: jméno klíčového slova ("u_p1") -> povel. */
  aliases?: Record<string, VoiceCommandId>;
};
type AudioMessage = { type: 'audio'; samples: Float32Array | ArrayBuffer; wall: number };
/**
 * Učení vlastní fráze: kandidáti na výslovnost a hráčovy nahrávky (16 kHz).
 * Vrátí, které kandidáty model v které nahrávce slyšel.
 */
type EnrollMessage = { type: 'enroll'; modelDir: string; wasmDir: string; candidates: string[]; takes: (Float32Array | ArrayBuffer)[]; tuning: Tuning };
type InMessage = InitMessage | AudioMessage | EnrollMessage | { type: 'stop' };

type OutMessage =
  | { type: 'ready'; ms: number }
  | { type: 'error'; message: string }
  | { type: 'log'; message: string }
  | { type: 'hit'; id: VoiceCommandId; keyword: string; startWall: number; endWall: number }
  | { type: 'enrolled'; hits: number[][]; ms: number };

type KwsStream = { acceptWaveform(rate: number, samples: Float32Array): void; free(): void };
type Kws = {
  free(): void;
  createStream(): KwsStream;
  isReady(s: KwsStream): boolean;
  decode(s: KwsStream): void;
  reset(s: KwsStream): void;
  getResult(s: KwsStream): { keyword?: string; timestamps?: number[] };
};

const parent = (process as unknown as { parentPort?: { on(ev: 'message', cb: (e: { data: InMessage }) => void): void; postMessage(m: OutMessage): void } }).parentPort;

function post(m: OutMessage): void {
  parent?.postMessage(m);
}

/** Hlasitost, od které je v kousku řeč (mikrofon s potlačením šumu má v tichu skoro nulu). */
const SPEECH_RMS = 0.0035;
/** Kolik kousků (po 100 ms) zpětně se dá modelu, když řeč začne - začátek "Kine" nesmí chybět. */
const PREROLL_CHUNKS = 4;
/** Po kolika tichých kouscích za sebou se rozpoznávání uklidí (nový proud). */
const QUIET_CHUNKS_END = 12;
/** Stejný povel dvakrát za sebou do 1,5 s = ozvěna téže věty. */
const SAME_COMMAND_MS = 1500;

let kws: Kws | null = null;
let stream: KwsStream | null = null;
/** Vzorků daných modelu od vzniku proudu a od posledního vynulování (časy hlásek jsou od něj). */
let fed = 0;
let fedAtReset = 0;
let anchors: { sample: number; wall: number }[] = [];
let preroll: { samples: Float32Array; wall: number }[] = [];
let active = false;
let quiet = 0;
let lastHit: { id: VoiceCommandId; at: number } | null = null;
let aliases: Record<string, VoiceCommandId> = {};
let lib: { Module: Record<string, unknown>; kwsLib: { createKws(m: Record<string, unknown>, c: unknown): Kws } } | null = null;

/** Načíst WebAssembly sherpa-onnx (jednou za život procesu). */
function loadLib(wasmDir: string): NonNullable<typeof lib> {
  if (lib) return lib;
  // Balíček sherpa-onnx je sestavený pro Node (WebAssembly, soubory čte přímo z disku - NODERAWFS).
  // Wasm se hledá ve složce mimo app.asar (asarUnpack), ať ho jde načíst bez kouzel s archivem.
  const Module: Record<string, unknown> = {
    locateFile: (file: string) => join(wasmDir, file),
    print: () => undefined,
    printErr: (text: string) => {
      if (/error/i.test(text)) post({ type: 'log', message: `sherpa: ${String(text).slice(0, 200)}` });
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const factory = require(join(wasmDir, 'sherpa-onnx-wasm-nodejs.js')) as (m: Record<string, unknown>) => unknown;
  factory(Module);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const kwsLib = require(join(wasmDir, 'sherpa-onnx-kws.js')) as { createKws(m: Record<string, unknown>, c: unknown): Kws };
  lib = { Module, kwsLib };
  return lib;
}

/** Rozpoznávač s danými klíčovými slovy (řádky "HLÁSKY @jméno"). */
function makeKws(modelDir: string, wasmDir: string, keywords: string, tuning: Tuning): Kws {
  const { Module, kwsLib } = loadLib(wasmDir);
  for (const f of Object.values(VOICE_MODEL_FILES)) {
    if (!existsSync(join(modelDir, f))) throw new Error(`chybí soubor modelu ${f}`);
  }
  const k = kwsLib.createKws(Module, {
    featConfig: { samplingRate: VOICE_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(modelDir, VOICE_MODEL_FILES.encoder),
        decoder: join(modelDir, VOICE_MODEL_FILES.decoder),
        joiner: join(modelDir, VOICE_MODEL_FILES.joiner),
      },
      tokens: join(modelDir, VOICE_MODEL_FILES.tokens),
      numThreads: 1,
      debug: 0,
      provider: 'cpu',
    },
    maxActivePaths: tuning.maxActivePaths,
    numTrailingBlanks: 1,
    keywordsScore: tuning.keywordsScore,
    keywordsThreshold: tuning.keywordsThreshold,
    keywords: '',
    keywordsBuf: keywords,
    keywordsBufSize: Buffer.byteLength(keywords),
  });
  if (!k) throw new Error('model se nenačetl');
  return k;
}

function load(msg: InitMessage): void {
  const started = Date.now();
  aliases = msg.aliases && typeof msg.aliases === 'object' ? { ...msg.aliases } : {};
  kws = makeKws(msg.modelDir, msg.wasmDir, msg.keywords, msg.tuning);
  post({ type: 'ready', ms: Date.now() - started });
}

/** Všechny klíčová slova ("c<index>"), která rozpoznávač v nahrávce zachytí (s tichem kolem, jako v provozu). */
function detectAll(k: Kws, samples: Float32Array): number[] {
  const stream = k.createStream();
  const found: number[] = [];
  try {
    const pad = (seconds: number) => new Float32Array(Math.round(VOICE_SAMPLE_RATE * seconds));
    const audio = [pad(0.3), samples, pad(0.8)];
    for (const part of audio) {
      for (let off = 0; off < part.length; off += 1600) {
        stream.acceptWaveform(VOICE_SAMPLE_RATE, part.subarray(off, off + 1600));
        while (k.isReady(stream)) {
          k.decode(stream);
          const m = /^c(\d+)$/.exec(String(k.getResult(stream).keyword ?? ''));
          if (!m) continue;
          k.reset(stream);
          found.push(Number(m[1]));
        }
      }
    }
  } finally {
    stream.free();
  }
  return found;
}

/**
 * Učení vlastní fráze. Rozpoznávač vrátí z jedné promluvy jen nejlepší
 * kandidát - proto kola: co se našlo, v dalším kole chybí, ať se ukážou
 * i další výslovnosti, které model v hlase slyší. Nakonec se každý
 * nalezený kandidát ověří sám na všech nahrávkách (přesný počet).
 */
const ENROLL_ROUNDS = 5;
const ENROLL_VERIFY_MAX = 10;
function enroll(msg: EnrollMessage): void {
  const started = Date.now();
  const candidates = msg.candidates.slice(0, 64);
  const takes = msg.takes.map((t) => (t instanceof Float32Array ? t : new Float32Array(t))).filter((t) => t.length > 0).slice(0, 5);
  const seen: number[] = [];
  for (let round = 0; round < ENROLL_ROUNDS; round++) {
    const active = candidates.map((c, i) => ({ c, i })).filter((x) => !seen.includes(x.i));
    if (active.length === 0) break;
    const k = makeKws(msg.modelDir, msg.wasmDir, active.map((x) => `${x.c} @c${x.i}`).join('\n') + '\n', msg.tuning);
    let found = 0;
    try {
      for (const take of takes) {
        for (const i of detectAll(k, take)) {
          if (!seen.includes(i)) {
            seen.push(i);
            found++;
          }
        }
      }
    } finally {
      k.free();
    }
    if (found === 0) break;
  }
  // Ověření: každý nalezený kandidát zvlášť - ve kterých nahrávkách ho model slyší.
  const hits: number[][] = takes.map(() => []);
  for (const i of seen.slice(0, ENROLL_VERIFY_MAX)) {
    const k = makeKws(msg.modelDir, msg.wasmDir, `${candidates[i]} @c${i}\n`, msg.tuning);
    try {
      takes.forEach((take, t) => {
        if (detectAll(k, take).includes(i)) hits[t].push(i);
      });
    } finally {
      k.free();
    }
  }
  post({ type: 'enrolled', hits, ms: Date.now() - started });
}

function newStream(): void {
  stream?.free();
  stream = kws ? kws.createStream() : null;
  fed = 0;
  fedAtReset = 0;
  anchors = [];
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

function feed(samples: Float32Array, wall: number): void {
  if (!kws || !stream) return;
  anchors.push({ sample: fed, wall });
  if (anchors.length > 200) anchors.splice(0, anchors.length - 200);
  stream.acceptWaveform(VOICE_SAMPLE_RATE, samples);
  fed += samples.length;
  while (kws.isReady(stream)) {
    kws.decode(stream);
    const result = kws.getResult(stream);
    if (!result.keyword) continue;
    const id = aliases[String(result.keyword)] ?? voiceCommandOf(result.keyword);
    kws.reset(stream);
    const resetAt = fedAtReset;
    fedAtReset = fed;
    if (!id) continue;
    const ts = Array.isArray(result.timestamps) ? result.timestamps.filter((x) => Number.isFinite(x)) : [];
    const startSample = resetAt + Math.round((ts[0] ?? 0) * VOICE_SAMPLE_RATE);
    const endSample = ts.length > 0 ? resetAt + Math.round(((ts[ts.length - 1] ?? 0) + 0.15) * VOICE_SAMPLE_RATE) : fed;
    const startWall = voiceWallTime(startSample, anchors) ?? Date.now() - 1500;
    const endWall = voiceWallTime(Math.min(endSample, fed), anchors) ?? Date.now();
    // Čas podle zvuku (ne podle toho, kdy to proces stihl spočítat).
    if (lastHit && lastHit.id === id && Math.abs(endWall - lastHit.at) < SAME_COMMAND_MS) continue;
    lastHit = { id, at: endWall };
    post({ type: 'hit', id, keyword: String(result.keyword), startWall, endWall });
  }
}

function onAudio(msg: AudioMessage): void {
  if (!kws) return;
  const samples = msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples);
  if (samples.length === 0) return;
  const speech = rms(samples) >= SPEECH_RMS;
  if (!active) {
    preroll.push({ samples, wall: msg.wall });
    if (preroll.length > PREROLL_CHUNKS) preroll.shift();
    if (!speech) return;
    // Řeč začala: nový proud a nejdřív to, co bylo těsně před ní.
    active = true;
    quiet = 0;
    newStream();
    for (const p of preroll) feed(p.samples, p.wall);
    preroll = [];
    return;
  }
  feed(samples, msg.wall);
  quiet = speech ? 0 : quiet + 1;
  if (quiet >= QUIET_CHUNKS_END) {
    // Konec řeči: kousek ticha navíc (model potřebuje dořešit poslední hlásky), pak klid.
    feed(new Float32Array(VOICE_SAMPLE_RATE * 0.3), msg.wall + (samples.length / VOICE_SAMPLE_RATE) * 1000);
    active = false;
    quiet = 0;
    stream?.free();
    stream = null;
  }
}

parent?.on('message', (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') load(msg);
    else if (msg.type === 'audio') onAudio(msg);
    else if (msg.type === 'enroll') enroll(msg);
    else if (msg.type === 'stop') process.exit(0);
  } catch (e) {
    post({ type: 'error', message: (e as Error)?.message ?? String(e) });
  }
});
