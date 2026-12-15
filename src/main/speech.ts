/**
 * Rozpoznávání řeči v hlavním procesu: stažení modelů (jednou, s ověřením otisku), proces
 * s modelem (src/main/speechWorker.ts) a přepis klipu po kusech.
 *
 * Bez Electronu - spuštění podprocesu, stahování a ffmpeg dostane zvenku (main.ts), takže jde
 * celé vyzkoušet v testu (tests/speechEngine.test.mjs).
 */
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import {
  SPEECH_CHUNK_SECONDS,
  SPEECH_MODELS,
  speechModelSet,
  type SpeechModelId,
  type SpeechOutMessage,
  type SpeechSegment,
  type SpeechStatus,
  type SpeechTrackKind,
  type SpeechTrackResult,
  trustedLanguage,
} from '../shared/speech';

export type SpeechWorker = {
  postMessage(message: unknown): void;
  on(event: 'message', cb: (m: SpeechOutMessage) => void): void;
  on(event: 'exit', cb: (code: number | null) => void): void;
  kill(): void;
  pid?: number;
};

export type SpeechDeps = {
  /** Složka pro modely (userData/speech-models). */
  modelsDir: string;
  /** Dočasná složka pro zvuk vytažený z klipu. */
  tempDir: string;
  /** Složka balíčku sherpa-onnx-node mimo archiv asar. */
  nativeDir: string;
  fork: () => SpeechWorker;
  fetch: (url: string, signal: AbortSignal) => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }>;
  /** Zvuková stopa klipu jako WAV 16 kHz mono (ffmpeg). */
  extractAudio: (input: string, trackIndex: number, startSeconds: number, seconds: number, output: string) => Promise<void>;
  threads: () => number;
  log: (line: string) => void;
  /** Po jak dlouhé nečinnosti se proces s modelem ukončí (uvolní přes 1 GB paměti). */
  idleMs?: number;
  /** Přesnější přepis (větší model řeči) - nastavení hráče; bez funkce platí rychlý model. */
  accurate?: () => boolean;
  /** Jiné adresy modelů (testy). */
  urls?: Partial<Record<SpeechModelId, string>>;
};

export type SpeechJob = {
  input: string;
  durationSeconds: number;
  tracks: { kind: SpeechTrackKind; index: number; voices: boolean }[];
  /** Kód jazyka, nebo 'auto' = poznat z řeči (pozná se z prvního kusu a platí pro celý klip). */
  language: string;
  /** Jazyk appky - rozhodne při nerozhodném rozpoznání. */
  hint?: string;
};

type Pending = { resolve: (m: SpeechOutMessage) => void; reject: (e: Error) => void; onProgress?: (done: number, total: number) => void };

export class SpeechEngine {
  private child: SpeechWorker | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<string, Pending>();
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | null = null;
  private download: { percent: number; abort: AbortController; promise: Promise<void> } | null = null;
  private lastError: string | null = null;
  private cancelled = false;

  constructor(private deps: SpeechDeps) {}

  // ---- modely --------------------------------------------------------------------------------

  private marker(id: SpeechModelId): string {
    return join(this.deps.modelsDir, `${id}.ok`);
  }

  installed(id: SpeechModelId): boolean {
    const spec = SPEECH_MODELS[id];
    try {
      if (readFileSync(this.marker(id), 'utf8').trim() !== spec.sha256) return false;
    } catch {
      return false;
    }
    return spec.files.every((f) => existsSync(join(this.deps.modelsDir, ...f.split('/'))));
  }

  modelFile(id: SpeechModelId, index = 0): string {
    return join(this.deps.modelsDir, ...SPEECH_MODELS[id].files[index].split('/'));
  }

  /** Co stáhnout: nic, dokud nechybí žádný povinný model (malý model na zvuky se pak dotahuje sám - fetchOptional). */
  private missing(): SpeechModelId[] {
    const set = this.models();
    if (set.required.every((id) => this.installed(id))) return [];
    return set.order.filter((id) => !this.installed(id));
  }

  /** Modely pro zvolenou přesnost (rychlý / přesnější model řeči). */
  private models(): ReturnType<typeof speechModelSet> {
    return speechModelSet(this.deps.accurate?.() === true);
  }

  status(): SpeechStatus {
    const missing = this.missing();
    const missingBytes = missing.reduce((sum, id) => sum + SPEECH_MODELS[id].bytes, 0);
    if (this.download) return { state: 'downloading', missingBytes, percent: this.download.percent };
    if (missing.length === 0) return { state: 'ready', missingBytes: 0 };
    return this.lastError ? { state: 'error', missingBytes, error: this.lastError } : { state: 'missing', missingBytes };
  }

  /** Stáhne, co chybí. Druhé volání během stahování se připojí k prvnímu. */
  ensureModels(onProgress?: (percent: number) => void): Promise<void> {
    if (this.download) return this.download.promise;
    const missing = this.missing();
    if (missing.length === 0) return Promise.resolve();
    const abort = new AbortController();
    const total = missing.reduce((sum, id) => sum + SPEECH_MODELS[id].bytes, 0);
    let before = 0;
    const state = { percent: 0, abort, promise: Promise.resolve() };
    this.lastError = null;
    const report = (bytes: number, extra = 0) => {
      // Stažení 0-90 %, rozbalení archivu posledních 10 %.
      const percent = Math.min(99, Math.floor(((before + bytes) / total) * 90 + extra));
      if (percent !== state.percent) {
        state.percent = percent;
        onProgress?.(percent);
      }
    };
    state.promise = (async () => {
      mkdirSync(this.deps.modelsDir, { recursive: true });
      for (const id of missing) {
        await this.downloadModel(id, abort.signal, (bytes) => report(bytes), (percent) => report(SPEECH_MODELS[id].bytes, percent / 10));
        before += SPEECH_MODELS[id].bytes;
      }
    })()
      .catch((e: Error) => {
        this.lastError = abort.signal.aborted ? null : String(e?.message ?? e).slice(0, 300);
        this.deps.log(`řeč: stažení modelů se nepovedlo (${abort.signal.aborted ? 'zrušeno' : this.lastError})`);
        throw e;
      })
      .finally(() => {
        this.download = null;
      });
    this.download = state;
    return state.promise;
  }

  cancelDownload(): void {
    this.download?.abort.abort();
  }

  private single = new Map<SpeechModelId, Promise<void>>();

  /**
   * Jeden malý model bez ostatních (Kine AI Pro potřebuje jen hlídání řeči, 0,6 MB - kvůli němu
   * se nestahuje přes půl gigabajtu modelu přepisu). Druhé volání během stahování se připojí.
   */
  ensureModel(id: SpeechModelId): Promise<void> {
    if (this.installed(id)) return Promise.resolve();
    const running = this.single.get(id);
    if (running) return running;
    mkdirSync(this.deps.modelsDir, { recursive: true });
    const abort = new AbortController();
    const promise = this.downloadModel(id, abort.signal, () => undefined, () => undefined).finally(() => {
      this.single.delete(id);
    });
    this.single.set(id, promise);
    return promise;
  }

  private optional: Promise<void> | null = null;
  private optionalTried = false;

  /**
   * Model na zvuky pro toho, kdo má ostatní modely stažené ze starší verze: dotáhne se sám na
   * pozadí (28 MB ze stejného místa jako ostatní), jednou za běh appky; do té doby se přepisuje
   * bez něj. Nikdy nepřekáží - chyba se jen zapíše do deníku.
   */
  fetchOptional(): void {
    if (this.optional || this.optionalTried || this.download || this.installed('tag') || !this.models().required.every((id) => this.installed(id))) return;
    this.optionalTried = true;
    const abort = new AbortController();
    this.optional = this.downloadModel('tag', abort.signal, () => undefined, () => undefined)
      .catch((e: Error) => this.deps.log(`řeč: model na zvuky se nestáhl (${String(e?.message ?? e).slice(0, 200)}) - přepis jede bez něj`))
      .finally(() => {
        this.optional = null;
      });
  }

  private async downloadModel(id: SpeechModelId, signal: AbortSignal, onBytes: (bytes: number) => void, onExtract: (percent: number) => void): Promise<void> {
    const spec = SPEECH_MODELS[id];
    const url = this.deps.urls?.[id] ?? spec.url;
    const part = join(this.deps.modelsDir, `${id}.part`);
    rmSync(part, { force: true });
    rmSync(this.marker(id), { force: true });
    this.deps.log(`řeč: stahuji model ${id} (${Math.round(spec.bytes / 1e6)} MB)`);
    const res = await this.deps.fetch(url, signal);
    if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status})`);
    const hash = createHash('sha256');
    const out = createWriteStream(part);
    const reader = res.body.getReader();
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal.aborted) throw new Error('cancelled');
        hash.update(value);
        bytes += value.length;
        if (bytes > spec.bytes * 1.05 + 1024) throw new Error('download is larger than expected');
        if (!out.write(value)) await once(out, 'drain');
        onBytes(bytes);
      }
    } catch (e) {
      out.destroy();
      rmSync(part, { force: true });
      throw e;
    }
    out.end();
    await once(out, 'finish');
    const digest = hash.digest('hex');
    if (digest !== spec.sha256) {
      rmSync(part, { force: true });
      throw new Error(`model ${id}: checksum does not match`);
    }
    if (spec.archive) {
      try {
        await this.call({ type: 'extract', id: randomUUID(), archive: part, dir: this.deps.modelsDir, files: spec.files }, (done) => onExtract(done));
      } finally {
        rmSync(part, { force: true });
      }
    } else {
      const target = this.modelFile(id);
      rmSync(target, { force: true });
      renameSync(part, target);
    }
    for (const f of spec.files) {
      if (!existsSync(join(this.deps.modelsDir, ...f.split('/')))) throw new Error(`model ${id}: file ${f} is missing after install`);
    }
    writeFileSync(this.marker(id), spec.sha256);
    this.deps.log(`řeč: model ${id} připraven`);
  }

  // ---- proces s modelem ----------------------------------------------------------------------

  private ensureChild(): Promise<void> {
    if (this.child && this.ready) return this.ready;
    const child = this.deps.fork();
    this.child = child;
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('speech process did not start')), 30000);
      child.on('message', (m) => {
        if (m.type === 'ready') {
          clearTimeout(timer);
          resolve();
          return;
        }
        const waiting = 'id' in m ? this.pending.get(m.id) : undefined;
        if (!waiting) return;
        if (m.type === 'progress') waiting.onProgress?.(m.done, m.total);
        else {
          this.pending.delete(m.id);
          if (m.type === 'error') waiting.reject(new Error(m.message));
          else waiting.resolve(m);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (this.child === child) {
          this.child = null;
          this.ready = null;
        }
        const reason = this.cancelled ? 'cancelled' : `speech process ended (code ${code})`;
        reject(new Error(reason));
        for (const [id, waiting] of this.pending) {
          this.pending.delete(id);
          waiting.reject(new Error(reason));
        }
      });
    });
    // Chyba startu se hlásí tomu, kdo zrovna čeká; samotný slib nesmí zůstat bez posluchače.
    this.ready.catch(() => undefined);
    return this.ready;
  }

  /** Jedna práce pro proces s modelem; práce jdou za sebou (model je v paměti jen jednou). */
  private call(message: { type: string; id: string; [key: string]: unknown }, onProgress?: (done: number, total: number) => void): Promise<SpeechOutMessage> {
    const job = async () => {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = null;
      this.cancelled = false;
      await this.ensureChild();
      const result = new Promise<SpeechOutMessage>((resolve, reject) => this.pending.set(message.id, { resolve, reject, onProgress }));
      this.child!.postMessage({ ...message, nativeDir: this.deps.nativeDir });
      try {
        return await result;
      } finally {
        this.armIdle();
      }
    };
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), this.deps.idleMs ?? 90000);
    this.idleTimer.unref?.();
  }

  /** Ukončí proces s modelem (uvolní paměť); další přepis ho spustí znovu. */
  stop(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const child = this.child;
    this.child = null;
    this.ready = null;
    try {
      child?.kill();
    } catch {
      // už neběží
    }
  }

  /** Zruší běžící přepis (proces s modelem se ukončí - uprostřed výpočtu ho jinak zastavit nejde). */
  cancel(): void {
    this.cancelled = true;
    this.stop();
  }

  // ---- přepis --------------------------------------------------------------------------------

  /**
   * Přepíše klip. Dlouhý záznam jde po kusech (zvuk se vytáhne do dočasných souborů WAV,
   * každý kus zvlášť), časy úseků jsou vždy od začátku klipu.
   */
  async transcribe(job: SpeechJob, onProgress?: (percent: number) => void): Promise<{ tracks: SpeechTrackResult[]; language: string }> {
    const set = this.models();
    if (!set.required.every((id) => this.installed(id))) throw new Error('models-missing');
    const sounds = this.installed('tag');
    if (!sounds) this.fetchOptional();
    const duration = Math.max(0.1, job.durationSeconds);
    const chunks = Math.max(1, Math.ceil(duration / SPEECH_CHUNK_SECONDS));
    const merged = new Map<SpeechTrackKind, SpeechSegment[]>();
    mkdirSync(this.deps.tempDir, { recursive: true });
    const started = Date.now();
    this.cancelled = false;
    let language = job.language || 'auto';
    for (let c = 0; c < chunks; c++) {
      if (this.cancelled) throw new Error('cancelled');
      const offset = c * SPEECH_CHUNK_SECONDS;
      const seconds = Math.min(SPEECH_CHUNK_SECONDS, duration - offset);
      const id = randomUUID();
      const wavs = job.tracks.map((t, i) => ({ ...t, wav: join(this.deps.tempDir, `kine-speech-${id}-${i}.wav`) }));
      try {
        for (const t of wavs) await this.deps.extractAudio(job.input, t.index, offset, seconds, t.wav);
        const usable = wavs.filter((t) => existsSync(t.wav) && statSync(t.wav).size > 1000);
        if (usable.length === 0) continue;
        const result = await this.call(
          {
            type: 'run',
            id,
            models: {
              encoder: this.modelFile(set.asr, 0),
              decoder: this.modelFile(set.asr, 1),
              tokens: this.modelFile(set.asr, 2),
              vad: this.modelFile('vad'),
              speaker: this.modelFile('speaker'),
              tag: sounds ? this.modelFile('tag', 0) : null,
              tagLabels: sounds ? this.modelFile('tag', 1) : null,
            },
            tracks: usable.map((t) => ({ kind: t.kind, wav: t.wav, voices: t.voices })),
            offset,
            language,
            hint: job.hint,
            threads: this.deps.threads(),
          },
          (done, total) => onProgress?.(Math.min(99, ((c + (total > 0 ? done / total : 0)) / chunks) * 100))
        );
        if (result.type !== 'result') throw new Error('unexpected answer from the speech process');
        // Jazyk poznaný v prvním kusu s řečí platí pro zbytek klipu (ať se v půlce nezmění).
        if (language === 'auto' && result.language && result.tracks.some((t) => t.segments.length > 0)) {
          const trusted = trustedLanguage(result.language, job.hint);
          language = trusted;
          if (trusted !== result.language) {
            // Model "poznal" podobný jazyk (polštinu místo češtiny): tenhle kus znovu, jazykem appky.
            this.deps.log(`řeč: poznaný jazyk ${result.language} nahrazen jazykem appky ${trusted} - kus se přepíše znovu`);
            c--;
            continue;
          }
        }
        for (const track of result.tracks) merged.set(track.kind, [...(merged.get(track.kind) ?? []), ...track.segments]);
      } finally {
        for (const t of wavs) rmSync(t.wav, { force: true });
      }
    }
    const out = [...merged.entries()].map(([kind, segments]) => ({ kind, segments }));
    const count = out.reduce((sum, t) => sum + t.segments.length, 0);
    if (language === 'auto') language = job.hint || 'en';
    this.deps.log(`řeč: přepis ${Math.round(duration)} s zvuku za ${((Date.now() - started) / 1000).toFixed(1)} s, ${count} úseků, jazyk ${language}${job.language === 'auto' || !job.language ? ' (rozpoznaný)' : ''}`);
    onProgress?.(100);
    return { tracks: out, language };
  }

  /**
   * Jen kdy kdo mluví (úseky řeči ve stopách, vteřiny od začátku klipu) - pro Kine AI Pro, kde slova
   * píše Gemini. Stačí model hlídání řeči; když chybí, stáhne se (0,6 MB).
   */
  async speechRanges(job: Pick<SpeechJob, 'input' | 'durationSeconds' | 'tracks'>): Promise<{ kind: SpeechTrackKind; ranges: { t0: number; t1: number }[] }[]> {
    await this.ensureModel('vad');
    const duration = Math.max(0.1, job.durationSeconds);
    const chunks = Math.max(1, Math.ceil(duration / SPEECH_CHUNK_SECONDS));
    const merged = new Map<SpeechTrackKind, { t0: number; t1: number }[]>();
    mkdirSync(this.deps.tempDir, { recursive: true });
    this.cancelled = false;
    for (let c = 0; c < chunks; c++) {
      if (this.cancelled) throw new Error('cancelled');
      const offset = c * SPEECH_CHUNK_SECONDS;
      const seconds = Math.min(SPEECH_CHUNK_SECONDS, duration - offset);
      const id = randomUUID();
      const wavs = job.tracks.map((t, i) => ({ ...t, wav: join(this.deps.tempDir, `kine-ranges-${id}-${i}.wav`) }));
      try {
        for (const t of wavs) await this.deps.extractAudio(job.input, t.index, offset, seconds, t.wav);
        const usable = wavs.filter((t) => existsSync(t.wav) && statSync(t.wav).size > 1000);
        for (const t of wavs) if (!merged.has(t.kind)) merged.set(t.kind, []);
        if (usable.length === 0) continue;
        const result = await this.call({ type: 'ranges', id, vad: this.modelFile('vad'), tracks: usable.map((t) => ({ kind: t.kind, wav: t.wav })), offset });
        if (result.type !== 'ranges') throw new Error('unexpected answer from the speech process');
        for (const track of result.tracks) merged.set(track.kind, [...(merged.get(track.kind) ?? []), ...track.ranges]);
      } finally {
        for (const t of wavs) rmSync(t.wav, { force: true });
      }
    }
    return [...merged.entries()].map(([kind, ranges]) => ({ kind, ranges }));
  }
}
