import { utilityProcess, type UtilityProcess } from 'electron';
import type { Settings } from '../shared/types';
import { voiceCommandOf, voiceKeywords, voiceTuning, type VoiceCommandId, type VoiceState, type VoiceStatus } from '../shared/voice';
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
  | { type: 'hit'; id: string; startWall: number; endWall: number };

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
    const key = s.voiceSensitivity;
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
    child.postMessage({
      type: 'init',
      modelDir: this.deps.modelDir,
      wasmDir: this.deps.wasmDir,
      keywords: voiceKeywords(),
      tuning: voiceTuning(s.voiceSensitivity),
    });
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
      this.heard = { id, at: now, done };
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
