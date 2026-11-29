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

type InitMessage = {
  type: 'init';
  /** Složka s modelem (build/voice, v zabalené appce app.asar.unpacked/build/voice). */
  modelDir: string;
  /** Složka balíčku sherpa-onnx (kvůli souboru .wasm mimo archiv asar). */
  wasmDir: string;
  keywords: string;
  tuning: { maxActivePaths: number; keywordsScore: number; keywordsThreshold: number };
};
type AudioMessage = { type: 'audio'; samples: Float32Array | ArrayBuffer; wall: number };
type InMessage = InitMessage | AudioMessage | { type: 'stop' };

type OutMessage =
  | { type: 'ready'; ms: number }
  | { type: 'error'; message: string }
  | { type: 'log'; message: string }
  | { type: 'hit'; id: VoiceCommandId; startWall: number; endWall: number };

type KwsStream = { acceptWaveform(rate: number, samples: Float32Array): void; free(): void };
type Kws = {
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

function load(msg: InitMessage): void {
  const started = Date.now();
  // Balíček sherpa-onnx je sestavený pro Node (WebAssembly, soubory čte přímo z disku - NODERAWFS).
  // Wasm se hledá ve složce mimo app.asar (asarUnpack), ať ho jde načíst bez kouzel s archivem.
  const Module: Record<string, unknown> = {
    locateFile: (file: string) => join(msg.wasmDir, file),
    print: () => undefined,
    printErr: (text: string) => {
      if (/error/i.test(text)) post({ type: 'log', message: `sherpa: ${String(text).slice(0, 200)}` });
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const factory = require(join(msg.wasmDir, 'sherpa-onnx-wasm-nodejs.js')) as (m: Record<string, unknown>) => unknown;
  factory(Module);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const kwsLib = require(join(msg.wasmDir, 'sherpa-onnx-kws.js')) as { createKws(m: Record<string, unknown>, c: unknown): Kws };
  for (const f of Object.values(VOICE_MODEL_FILES)) {
    if (!existsSync(join(msg.modelDir, f))) throw new Error(`chybí soubor modelu ${f}`);
  }
  kws = kwsLib.createKws(Module, {
    featConfig: { samplingRate: VOICE_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(msg.modelDir, VOICE_MODEL_FILES.encoder),
        decoder: join(msg.modelDir, VOICE_MODEL_FILES.decoder),
        joiner: join(msg.modelDir, VOICE_MODEL_FILES.joiner),
      },
      tokens: join(msg.modelDir, VOICE_MODEL_FILES.tokens),
      numThreads: 1,
      debug: 0,
      provider: 'cpu',
    },
    maxActivePaths: msg.tuning.maxActivePaths,
    numTrailingBlanks: 1,
    keywordsScore: msg.tuning.keywordsScore,
    keywordsThreshold: msg.tuning.keywordsThreshold,
    keywords: '',
    keywordsBuf: msg.keywords,
    keywordsBufSize: Buffer.byteLength(msg.keywords),
  });
  if (!kws) throw new Error('model se nenačetl');
  post({ type: 'ready', ms: Date.now() - started });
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
    const id = voiceCommandOf(result.keyword);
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
    post({ type: 'hit', id, startWall, endWall });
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
    else if (msg.type === 'stop') process.exit(0);
  } catch (e) {
    post({ type: 'error', message: (e as Error)?.message ?? String(e) });
  }
});
