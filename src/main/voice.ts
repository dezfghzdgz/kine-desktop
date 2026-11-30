import { utilityProcess, type UtilityProcess } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Settings } from '../shared/types';
import { voiceCommandOf, voiceKeywords, voiceTuning, type VoiceCommandId, type VoiceState, type VoiceStatus } from '../shared/voice';
import {
  VOICE_CUSTOM_MIN_PHONES,
  VOICE_ENROLL_SECONDS,
  VOICE_ENROLL_TAKES,
  customKeywordLines,
  parseLexicon,
  phonesCount,
  phraseCandidates,
  pickEnrolled,
} from '../shared/voiceCustom';
import { log } from './log';

/**
 * Hlasové povely v hlavním procesu: drží proces s modelem (voiceWorker.ts),
 * přeposílá mu mikrofon ze snímací stránky a slyšené povely předá appce
 * (uložit klip, nahrávka zápasu, scéna, "Hned jsem zpět").
 *
 * Poslouchá se jen, když je to zapnuté A běží zásobník (snímání) - bez
 * snímání není mikrofon otevřený a appka nic neslyší. Proces s modelem
 * se po konci snímání zavře (paměť), po startu se načte znovu (~1 s).
 */
export type VoicePhrase = { startWall: number; endWall: number };

type TapState = 'on' | 'off' | 'no-mic' | 'error';

type ChildMessage =
  | { type: 'ready'; ms: number }
  | { type: 'error'; message: string }
  | { type: 'log'; message: string }
  | { type: 'hit'; id: string; keyword?: string; startWall: number; endWall: number }
  | { type: 'enrolled'; hits: number[][]; ms: number };

/** Výsledek učení vlastní fráze (okno ho ukáže a při 'ok' / 'weak' uloží). */
export type VoiceEnrollResult = { quality: 'ok' | 'weak' | 'fail' | 'too-short'; prons: string[]; takesHeard: number; takes: number };

export class VoiceCommands {
  private child: UtilityProcess | null = null;
  private ready = false;
  private childKey = '';
  private error: string | null = null;
  private tap: TapState = 'off';
  private tapError: string | null = null;
  private heard: VoiceStatus['heard'] = null;
  /** Pády procesu s modelem (čas) - víc než 3 za 10 minut = vzdát to do další změny nastavení. */
  private crashes: number[] = [];
  private gaveUp = false;

  constructor(
    private readonly deps: {
      settings: () => Settings;
      /** Běží zásobník (snímací stránka má mikrofon)? */
      captureOn: () => boolean;
      /** Snímací stránka: posílat mikrofon k rozpoznávání, nebo ne. */
      setCaptureVoice: (on: boolean) => void;
      /** Povel uslyšen - true = provedlo se (false = teď nejde, třeba scéna bez vysílání). */
      onCommand: (id: VoiceCommandId, phrase: VoicePhrase) => boolean;
      onChange: () => void;
      workerPath: string;
      modelDir: string;
      wasmDir: string;
    }
  ) {}

  /** Srovnat se stavem: nastavení, snímání. Volá se při změně čehokoli z toho. */
  sync(): void {
    const s = this.deps.settings();
    if (!s.voiceCommands) {
      this.gaveUp = false;
      this.crashes = [];
      this.error = null;
      this.stopChild();
      this.deps.setCaptureVoice(false);
      this.deps.onChange();
      return;
    }
    // Jiná citlivost nebo jiné vlastní povely = nový proces s jinými klíčovými slovy.
    const key = `${s.voiceSensitivity}|${JSON.stringify(s.voiceCustom ?? [])}`;
    if (this.child && this.childKey !== key) this.stopChild();
    if (this.deps.captureOn() && !this.gaveUp) {
      this.ensureChild(key);
      this.deps.setCaptureVoice(true);
    } else {
      this.deps.setCaptureVoice(false);
      this.stopChild();
    }
    this.deps.onChange();
  }

  /** Stav odbočky z mikrofonu ve snímací stránce. */
  onTap(state: TapState, message: string | null): void {
    if (this.tap === state && this.tapError === message) return;
    this.tap = state;
    this.tapError = state === 'error' ? message : null;
    this.deps.onChange();
  }

  /** 100 ms mikrofonu ze snímací stránky. */
  feed(data: ArrayBuffer | Uint8Array, wall: number): void {
    if (!this.child || !this.ready) return;
    const buf = data instanceof Uint8Array ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data;
    if (!(buf instanceof ArrayBuffer) || buf.byteLength === 0 || buf.byteLength > 64_000 || buf.byteLength % 4 !== 0) return;
    const at = Number.isFinite(wall) ? Number(wall) : Date.now();
    try {
      this.child.postMessage({ type: 'audio', samples: new Float32Array(buf), wall: at });
    } catch {
      // proces právě končí
    }
  }

  status(): VoiceStatus {
    return { state: this.state(), heard: this.heard, error: this.error ?? this.tapError };
  }

  private state(): VoiceState {
    const s = this.deps.settings();
    if (!s.voiceCommands) return 'off';
    if (this.gaveUp || (this.error && !this.child)) return 'error';
    if (!this.deps.captureOn()) return 'idle';
    if (this.tap === 'no-mic') return 'no-mic';
    if (this.tap === 'error') return 'error';
    if (!this.ready || this.tap !== 'on') return 'loading';
    return 'listening';
  }

  stop(): void {
    this.stopChild();
  }

  private ensureChild(key: string): void {
    if (this.child) return;
    const s = this.deps.settings();
    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(this.deps.workerPath, [], { serviceName: 'Kine voice commands', stdio: 'pipe' });
    } catch (e) {
      this.error = (e as Error).message;
      log(`hlasové povely: proces s modelem nejde spustit (${this.error})`);
      return;
    }
    this.child = child;
    this.childKey = key;
    this.ready = false;
    const started = Date.now();
    child.stderr?.on('data', (d: Buffer) => log(`hlasové povely (stderr): ${String(d).trim().slice(0, 300)}`));
    child.on('message', (m: ChildMessage) => this.onChildMessage(child, m));
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = false;
      log(`hlasové povely: proces s modelem skončil (kód ${code}) po ${Math.round((Date.now() - started) / 1000)} s`);
      const now = Date.now();
      this.crashes = [...this.crashes.filter((t) => now - t < 10 * 60_000), now];
      if (this.crashes.length > 3) {
        this.gaveUp = true;
        this.error = this.error ?? 'crashed';
        this.deps.setCaptureVoice(false);
        this.deps.onChange();
        return;
      }
      // Ještě se má poslouchat - zkusit znovu za chvíli.
      setTimeout(() => this.sync(), 2000).unref?.();
      this.deps.onChange();
    });
    const custom = customKeywordLines(s.voiceCustom ?? []);
    child.postMessage({
      type: 'init',
      modelDir: this.deps.modelDir,
      wasmDir: this.deps.wasmDir,
      keywords: voiceKeywords(undefined, custom.lines),
      tuning: voiceTuning(s.voiceSensitivity),
      aliases: custom.aliases,
    });
  }

  // ---- vlastní povely: výslovnosti a učení -------------------------------------------

  private lexicon: Map<string, string[]> | null = null;
  /** Slovník CMU (anglická slova -> hlásky), načte se při prvním učení. */
  private lexiconLookup(): (word: string) => string[] | undefined {
    if (!this.lexicon) {
      const file = join(this.deps.modelDir, 'en-lexicon.txt.gz');
      try {
        this.lexicon = existsSync(file) ? parseLexicon(gunzipSync(readFileSync(file)).toString('utf8')) : new Map();
      } catch (e) {
        log(`hlasové povely: slovník nejde načíst (${(e as Error).message})`);
        this.lexicon = new Map();
      }
    }
    const lex = this.lexicon;
    return (w) => lex.get(w);
  }

  /** Kandidáti na výslovnost fráze (a jestli není moc krátká) - na kontrolu v okně před nahráváním. */
  candidates(text: string): { candidates: string[]; tooShort: boolean } {
    const candidates = phraseCandidates(text, this.lexiconLookup());
    const shortest = candidates.length ? Math.min(...candidates.map(phonesCount)) : 0;
    return { candidates, tooShort: shortest < VOICE_CUSTOM_MIN_PHONES };
  }

  private enrolling = false;
  /**
   * Učení: hráčovy nahrávky fráze (16 kHz) projde model ve vlastním
   * krátkém procesu (ať to funguje i s vypnutými povely a nezdrží to
   * poslech) a nechají se výslovnosti, které v hlase hráče slyší.
   */
  async enroll(text: string, takes: Float32Array[]): Promise<VoiceEnrollResult> {
    const { candidates, tooShort } = this.candidates(text);
    const clean = takes.filter((t) => t.length >= 16000 * 0.3).slice(0, VOICE_ENROLL_TAKES + 2);
    if (candidates.length === 0 || tooShort) return { quality: 'too-short', prons: [], takesHeard: 0, takes: clean.length };
    if (clean.length === 0) return { quality: 'fail', prons: [], takesHeard: 0, takes: 0 };
    if (this.enrolling) throw new Error('busy');
    this.enrolling = true;
    let child: UtilityProcess | null = null;
    try {
      child = utilityProcess.fork(this.deps.workerPath, [], { serviceName: 'Kine voice training', stdio: 'pipe' });
      const c = child;
      const hits = await new Promise<number[][]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 90_000);
        c.on('message', (m: ChildMessage) => {
          if (m?.type === 'enrolled') {
            clearTimeout(timer);
            log(`hlasové povely: učení fráze (${candidates.length} výslovností, ${clean.length} nahrávek) za ${m.ms} ms`);
            resolve(Array.isArray(m.hits) ? m.hits : []);
          } else if (m?.type === 'error') {
            clearTimeout(timer);
            reject(new Error(String(m.message).slice(0, 200)));
          }
        });
        c.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`exit ${code}`));
        });
        c.postMessage({
          type: 'enroll',
          modelDir: this.deps.modelDir,
          wasmDir: this.deps.wasmDir,
          candidates,
          takes: clean.map((t) => t.slice(0, 16000 * (VOICE_ENROLL_SECONDS + 1))),
          tuning: voiceTuning(this.deps.settings().voiceSensitivity),
        });
      });
      const picked = pickEnrolled(candidates, hits);
      return { quality: picked.quality, prons: picked.prons, takesHeard: picked.takesHeard, takes: clean.length };
    } finally {
      this.enrolling = false;
      try {
        child?.kill();
      } catch {
        // už neběží
      }
    }
  }

  private onChildMessage(child: UtilityProcess, m: ChildMessage): void {
    if (this.child !== child || !m || typeof m !== 'object') return;
    if (m.type === 'ready') {
      this.ready = true;
      this.error = null;
      log(`hlasové povely: model načten za ${m.ms} ms`);
      this.deps.onChange();
    } else if (m.type === 'error') {
      this.error = String(m.message).slice(0, 200);
      log(`hlasové povely: chyba (${this.error})`);
      // Model se nenačetl - nemá smysl posílat zvuk; zkusí se znovu při další změně.
      if (!this.ready) {
        this.gaveUp = true;
        this.stopChild();
        this.deps.setCaptureVoice(false);
      }
      this.deps.onChange();
    } else if (m.type === 'log') {
      log(`hlasové povely: ${String(m.message).slice(0, 300)}`);
    } else if (m.type === 'hit') {
      const id = voiceCommandOf(m.id);
      if (!id) return;
      const now = Date.now();
      const phrase = {
        startWall: Number.isFinite(m.startWall) ? m.startWall : now - 1500,
        endWall: Number.isFinite(m.endWall) ? m.endWall : now,
      };
      log(`hlasový povel: ${id} (fráze ${Math.max(0, phrase.endWall - phrase.startWall)} ms, před ${Math.max(0, now - phrase.endWall)} ms)`);
      let done = false;
      try {
        done = this.deps.onCommand(id, phrase);
      } catch (e) {
        log(`hlasový povel ${id} selhal: ${(e as Error).message}`);
      }
      // Vlastní povel: v okně ukázat hráčovu frázi, ne vestavěnou.
      const custom = typeof m.keyword === 'string' && m.keyword.startsWith('u_') ? (this.deps.settings().voiceCustom ?? []).find((p) => `u_${p.id}` === m.keyword) : null;
      this.heard = { id, at: now, done, ...(custom ? { text: custom.text } : {}) };
      this.deps.onChange();
    }
  }

  private stopChild(): void {
    const child = this.child;
    this.child = null;
    this.ready = false;
    this.childKey = '';
    if (!child) return;
    try {
      child.postMessage({ type: 'stop' });
    } catch {
      // nevadí
    }
    const t = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // už neběží
      }
    }, 1500);
    t.unref?.();
  }
}
