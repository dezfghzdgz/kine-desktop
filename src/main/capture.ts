import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { BrowserWindow, app } from 'electron';
import type { AudioLevels, CaptureCommand, CaptureEvent, CaptureState, ClipCameraStatus, PreviewFrameInfo, PreviewKind, SceneCamera, Settings } from '../shared/types';
import { clipFileBase } from '../shared/clipNaming';
import { log } from './log';
import { probe, runFfmpeg, spawnFfmpeg } from './ffmpeg';
import { chatPlayed, concatScript, expired, parseSegmentCsv, planClip, recordingParts, recoverySegments, reportedSize, selectForClip, sizeRuns, toSegment, totalSeconds, type SavedGeneration, type Segment } from './segments';
import { clipAudioTracks, clipMuxArgs, type AudioTrackKind } from './editPlan';
import { segmentArgs, type NativeInput } from '../shared/nativeVideo';
import { NativeRecorder } from './nativeVideo';
import { voiceMuteWindow } from '../shared/voice';

/**
 * Zásobník posledních sekund obrazu.
 *
 * JAK TO FUNGUJE
 *
 * Skrytá stránka (renderer/capture.ts) snímá obrazovku přes Chromium
 * (getDisplayMedia - na Windows včetně zvuku systému) a kóduje ji
 * MediaRecorderem do jednoho souvislého WebM proudu. Kousky proudu chodí
 * sem a odsud rourou do ffmpeg, který ho BEZ překódování krájí na
 * dvousekundové soubory (segmenty) do dočasné složky a staré maže. Na
 * disku tak leží vždycky jen posledních ~clipSeconds+10 sekund.
 *
 * Stisk zkratky = nahrávání se v ten okamžik zastaví (poslední segment
 * končí přesně tam) a hned se rozjede znovu do nové "generace". Segmenty
 * pokrývající posledních N sekund se slepí (opět bez překódování) do
 * jednoho souboru: mp4 u H.264, webm u VP8/VP9.
 *
 * Proč přes ffmpeg a ne rovnou z MediaRecorderu: jeho kousky nejsou samy
 * o sobě přehratelné (hlavička je jen v prvním, klíčové snímky kdekoli).
 * ffmpeg to řeší a umí to spolehlivě.
 */

const SEGMENT_SECONDS = 2;
/** Rezerva nad délku klipu, ať se nikdy nemaže to, co stisk ještě chce. */
const KEEP_MARGIN_SECONDS = 10;
/** Nejdelší souvislé nahrávání (celý zápas); pak se samo uloží a skončí. */
export const RECORDING_MAX_SECONDS = 3 * 60 * 60;
/** Pod tolik volného místa na disku se nahrávání samo uloží, ať nedojde místo. */
const RECORDING_MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;

type Generation = {
  id: number;
  dir: string;
  csv: string;
  startWall: number | null;
  ffmpeg: ChildProcessWithoutNullStreams | null;
  ffmpegClosed: Promise<void> | null;
  pendingChunks: Buffer[];
  segments: Segment[];
  seen: Set<string>;
  ended: boolean;
  mimeType: string;
  /** Samostatný proud mikrofonu (druhý recorder): vlastní segmenter, CSV a kousky. */
  micCsv: string;
  micFfmpeg: ChildProcessWithoutNullStreams | null;
  micFfmpegClosed: Promise<void> | null;
  micPending: Buffer[];
  micSegments: Segment[];
  micSeen: Set<string>;
  /** Má tahle generace mikrofonní proud? (podle 'started') */
  hasMic: boolean;
  /** Hlasový chat zvlášť (z jiného výstupu, vlastní recorder): segmenter, CSV a kousky jako mikrofon. */
  chatCsv: string;
  chatFfmpeg: ChildProcessWithoutNullStreams | null;
  chatFfmpegClosed: Promise<void> | null;
  chatPending: Buffer[];
  /** Snímání hlásilo start (kráječe běží) - kráječ chatu se pak pouští až s prvními daty. */
  started?: boolean;
  chatSegments: Segment[];
  chatSeen: Set<string>;
  hasChat: boolean;
  /** O kolik je záznam chatu pozadu (ms) - při stavbě klipu se posune dopředu. */
  chatLatencyMs: number;
  /** Kdy chat opravdu hrál (stav "nahrává se" od pomocníka) - klip bez chatu nedostane tichou stopu. */
  chatSpans: { from: number; to: number | null }[];
  /** Kamera zvlášť (třetí recorder, jen obraz): vlastní segmenter, CSV a kousky. */
  camCsv: string;
  camFfmpeg: ChildProcessWithoutNullStreams | null;
  camFfmpegClosed: Promise<void> | null;
  camPending: Buffer[];
  camSegments: Segment[];
  camSeen: Set<string>;
  hasCam: boolean;
  /** Kdy se rozjel recorder kamery (ms od epochy) - může to být později než obraz; null = jako obraz. */
  camStartWall: number | null;
  /** Kamera této generace je v H.264 (kóduje grafika), jinak VP9 / VP8. */
  camH264: boolean;
  /** Obraz v obraze (čtvrtý recorder, jen obraz): jako kamera zvlášť. */
  pipCsv: string;
  pipFfmpeg: ChildProcessWithoutNullStreams | null;
  pipFfmpegClosed: Promise<void> | null;
  pipPending: Buffer[];
  pipSegments: Segment[];
  pipSeen: Set<string>;
  hasPip: boolean;
  pipStartWall: number | null;
  /** Má proud obrazu i zvuk hry? (podle 'started') */
  hasAudio: boolean;
  /** Zpoždění mikrofonu podle Chromia (ms) - při stavbě klipu se o tolik posune dopředu. */
  micLatencyMs: number;
  /** Zpoždění zvuku hry v proudu obrazu (ms) - jen když jde přímo z Windows přes pomocníka; klip ho srovná. */
  systemLatencyMs: number;
  /** Rozměry obrazu na začátku generace ("1920x1080"), podle snímací stránky; null = neví se. */
  size: string | null;
  /** Kdy (hodiny počítače) obrazovka během generace změnila rozměry (hra přepnula rozlišení). */
  resizes: { at: number; size: string }[];
  /** Přímé nahrávání obrazu (nativeVideo.ts): obraz píše kousky sám, ze snímací stránky chodí jen zvuk hry (sys). */
  native: NativeRecorder | null;
  /** Kdy vznikl první snímek přímého nahrávání (hodiny počítače); null = ještě nepřišel. */
  videoStart: number | null;
  /** Kdy přímé nahrávání téhle generace mělo skončit (stisk klipu) - co je v kouscích navíc, se uřízne. */
  endAt: number | null;
  sysCsv: string;
  sysFfmpeg: ChildProcessWithoutNullStreams | null;
  sysFfmpegClosed: Promise<void> | null;
  sysPending: Buffer[];
  sysSegments: Segment[];
  sysSeen: Set<string>;
};

/** Formát kousků z přímého nahrávání - s kousky od Chromia se nesmí míchat (jiná hlavička H.264). */
const NATIVE_MIME = 'video/x-matroska;codecs=avc1;engine=direct';

/** Zvukové vlastnosti generace, podle kterých se lepí klip (zvuk hry ano/ne, zpoždění mikrofonu). */
type GenerationAudio = { id: number; hasAudio: boolean; micLatencyMs: number; systemLatencyMs?: number; chatLatencyMs?: number; chatSpans?: { from: number; to: number | null }[]; native?: unknown; sysSegments?: Segment[] };

/** Nahrávka zápasu slepená po pádu z kousků, které zůstaly na disku. */
export type RecoveredRecording = ClipResult & { since: number; game: string | null };

export type ClipResult = {
  file: string;
  durationSeconds: number;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  thumb: string | null;
  createdAt: Date;
  /** Zvukové stopy v souboru, v pořadí (první hraje přehrávač). */
  audioTracks: AudioTrackKind[];
  /** Kamera nahraná zvlášť (soubor vedle klipu a kde v klipu začíná), nebo null. */
  camera: { file: string; offsetMs: number; width: number | null; height: number | null } | null;
  /** Obraz v obraze nahraný zvlášť ("<klip>.pip.webm"), nebo null. */
  pip?: { file: string; offsetMs: number; width: number | null; height: number | null } | null;
};

export class CaptureManager {
  private window: BrowserWindow | null = null;
  private windowReady: Promise<void> | null = null;
  private generations: Generation[] = [];
  private nextGeneration = 1;
  private _state: CaptureState = 'off';
  private _error: string | null = null;
  private building = 0;
  /**
   * Nahrávání celého zápasu: od `since` se kousky nemažou (zásobník jinak
   * drží jen posledních N sekund) a po zastavení se slepí do jednoho
   * dlouhého souboru. Zkratka na klip mezitím funguje normálně.
   */
  private recording: { since: number; game: string | null } | null = null;
  /**
   * Zastavená nahrávka, která se právě slepuje do souboru (u dlouhé to
   * chvíli trvá). Kousky se pořád nemažou, ale nahrávání už neběží -
   * tlačítko ukazuje "Ukládám…" a další stisk nic nespustí (dřív se tak
   * nahrávka uložila víckrát).
   */
  private finishing: { since: number; game: string | null; percent: number | null; dir: string } | null = null;
  private recordingStopHandler: ((reason: 'max' | 'disk') => void) | null = null;
  /** Rozměry kousků, které už se zjišťovaly (kousek se po zapsání nemění) - další klip se na ně nemusí ptát znovu. */
  private probeCache = new Map<string, string | null>();
  /** Kdy se naposledy měřilo volné místo při nahrávání (statfs jednou za 30 s stačí). */
  private lastDiskCheck = 0;
  /** Poslední hladiny zvuku ze snímací stránky (null = zásobník neběží / ještě nic nepřišlo). */
  levels: AudioLevels | null = null;
  /** Hardwarový kodér H.264 (podle snímací stránky); null = neví se. */
  hwEncoder: boolean | null = null;
  /** Kamera v klipech za běhu (null = vypnutá / snímání neběží / ještě nic nehlásila). */
  clipCamera: ClipCameraStatus | null = null;
  /** Snímky za sekundu, se kterými se opravdu nahrává (bez hardwarového kodéru nejvýš 30). */
  effectiveFps: number | null = null;
  /** Chce někdo plynulé měřáky (nastavení je otevřené na Záznamu)? */
  private metersFast = false;
  private softwareEncoderLogged = false;
  /** Co se právě nahrává (pro diagnostiku). */
  lastStarted: { mimeType: string; audio: boolean; mic: boolean; micLatencyMs: number; systemLatencyMs: number } | null = null;
  private csvTimer: ReturnType<typeof setInterval> | null = null;
  private waiters = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
  /** Složka se zásobníkem (kousky videa). Každá appka svou; když je zamčená, vezme se jiná. */
  private bufferDir: string;
  private readonly bufferName: string;

  constructor(
    private deps: {
      settings: () => Settings;
      preload: string;
      rendererDir: string;
      /** `runtime` = snímání spadlo za běhu (ne při startu) - hlavní proces ho zkusí rozjet znovu. */
      onState: (state: CaptureState, error: string | null, runtime: boolean) => void;
      onWarning?: (kind: Extract<CaptureEvent, { type: 'warning' }>['kind'], message: string) => void;
      /** Hladiny zvuku ze snímací stránky (zhruba každou sekundu). */
      onLevels?: (levels: AudioLevels) => void;
      /** Kamera v klipech změnila stav (otevírá se / v záznamu / nejde). */
      onClipCamera?: (status: ClipCameraStatus) => void;
      /** Výchozí výstup Windows se změnil - snímání se má rozjet znovu (loopback visí na starém). */
      onDefaultOutputChanged?: (device: string) => void;
      /** Název složky v %TEMP% - Kine a Kine Clipper mají každá svou, ať si nesahají na kousky. */
      bufferName?: string;
      /** Rozjetá nahrávka zápasu, kterou přerušil pád, je odložená k obnově - ať ji hlavní proces slepí (recoverLeftovers). */
      onRecoverable?: () => void;
      /** Události recorderu živého vysílání (live.ts). */
      onLiveEvent?: (event: Extract<CaptureEvent, { type: 'live-started' | 'live-stopped' | 'live-error' | 'live-warning' }>) => void;
      /** Průběh ukládání nahrávky zápasu (tlačítko "Ukládám… 40 %"). */
      onSavingProgress?: () => void;
      /** Zvuk hry už v tomhle běhu appky šel přes pomocníka (audioLoopback.ts) - snímací stránka nemusí zkoušet Chromium znovu. */
      nativeLoopbackKnown?: () => boolean;
      /** Zvuk hry z Chromia při hře mlčel - vzít ho rovnou přímo z Windows (pomocník), i když Chromium stopu dalo. */
      preferNativeLoopback?: () => boolean;
      /** Nahrává se monitor, nebo okno aplikace (vysílání z okna má plátno 16:9). */
      sourceKind?: () => 'screen' | 'window';
      /** Snímek náhledu pro okno appky (JPEG). */
      onPreviewFrame?: (data: Uint8Array, info: PreviewFrameInfo) => void;
      /** Obraz v obraze: zdroj běží / zavřel se / nejde otevřít. */
      onPipState?: (state: 'on' | 'ended' | 'error', message: string | null) => void;
      /** Hlasové povely: odbočka z mikrofonu ve snímací stránce běží / neběží / mikrofon není / chyba. */
      onVoiceTap?: (state: 'on' | 'off' | 'no-mic' | 'error', message: string | null) => void;
      /** Nahrávat i hlasový chat z jiného výstupu (nastavení + běží Discord a spol.)? */
      chatAudio?: () => boolean;
      /** Hlasový chat z jiného výstupu: nahrává se / nic navíc. */
      onChatState?: (state: 'on' | 'idle' | null) => void;
      /** Nahrávat obraz přímo grafikou (nativeVideo.ts)? Rozhoduje se při každém startu; null = přes Chromium. */
      nativeVideo?: () => NativeInput | null;
      /** Přímé nahrávání selhalo - appka jede dál přes Chromium. */
      onNativeFailed?: (message: string) => void;
    }
  ) {
    this.bufferName = deps.bufferName ?? 'kine-buffer';
    this.bufferDir = join(app.getPath('temp'), this.bufferName);
  }

  /**
   * Prázdná složka pro zásobník. Obvykle %TEMP%\<název>; když ji nejde
   * vyčistit (drží ji jiný běžící Kine, spadlý ffmpeg z minula - EPERM /
   * EBUSY), vezme se %TEMP%\<název>-<pid> místo toho, aby nahrávání
   * spadlo. Staré složky s pid se při té příležitosti zkusí uklidit.
   */
  private prepareBufferDir(): void {
    const temp = app.getPath('temp');
    const main = join(temp, this.bufferName);
    // Rozjetá nahrávka zápasu z minula (pád) se nemaže - odloží se k obnově.
    if (this.salvageLeftovers().moved > 0) this.deps.onRecoverable?.();
    const busyDir = this.finishing?.dir ?? null;
    try {
      for (const name of readdirSync(temp)) {
        const dir = join(temp, name);
        if (name.startsWith(`${this.bufferName}-`) && name !== basename(this.bufferDir) && dir !== busyDir) {
          try {
            rmSync(dir, { recursive: true, force: true });
          } catch {
            // ještě běží jiná appka - nechat
          }
        }
      }
    } catch {
      // %TEMP% nejde přečíst - nevadí
    }
    try {
      // Nahrávka se z téhle složky právě slepuje (snímání se mezitím rozjíždí znovu) - nesahat na ni.
      if (busyDir === main) throw new Error('slepuje se z ní nahrávka zápasu');
      // Nahrávku, kterou nešlo odložit (soubory ještě drží spadlý ffmpeg), nemazat - zásobník půjde vedle.
      if (existsSync(join(main, 'recording.json'))) throw new Error('čeká tu nahrávka zápasu k obnově');
      rmSync(main, { recursive: true, force: true });
      mkdirSync(main, { recursive: true });
      this.bufferDir = main;
    } catch (e) {
      let alt = join(temp, `${this.bufferName}-${process.pid}`);
      if (alt === busyDir) alt = join(temp, `${this.bufferName}-${process.pid}-${Date.now().toString(36)}`);
      log(`složku zásobníku ${main} nejde vyčistit (${(e as Error).message.split('\n')[0]}) - beru ${alt}`);
      rmSync(alt, { recursive: true, force: true });
      mkdirSync(alt, { recursive: true });
      this.bufferDir = alt;
    }
    this.csvOffsets.clear();
  }

  get state(): CaptureState {
    return this._state;
  }

  get error(): string | null {
    return this._error;
  }

  private setState(state: CaptureState, error: string | null = null, runtime = false): void {
    this._state = state;
    this._error = error;
    if (state !== 'on') this.levels = null;
    // Stav kamery patří k jednomu běhu snímání (nový start ho nahlásí znovu).
    if (state === 'off' || state === 'error') this.clipCamera = null;
    this.deps.onState(state, error, runtime);
  }

  /** Kolik místa zabírají kousky v zásobníku (všechny generace). */
  bufferBytes(): number {
    let total = 0;
    for (const g of this.generations) {
      for (const seg of [...g.segments, ...g.micSegments, ...g.camSegments, ...g.pipSegments, ...g.chatSegments, ...g.sysSegments]) {
        try {
          total += statSync(seg.file).size;
        } catch {
          // kousek už zmizel
        }
      }
    }
    return total;
  }

  recordingInfo(): { since: number; game: string | null } | null {
    return this.recording ? { ...this.recording } : null;
  }

  /** Proces snímací stránky (pro přehled, kolik appka bere); null = snímání neběží. */
  capturePid(): number | null {
    try {
      return this.window && !this.window.isDestroyed() ? this.window.webContents.getOSProcessId() : null;
    } catch {
      return null;
    }
  }

  /** Nahrávka zápasu, která se po zastavení slepuje do souboru (null = žádná). */
  savingInfo(): { since: number; percent: number | null } | null {
    return this.finishing ? { since: this.finishing.since, percent: this.finishing.percent } : null;
  }

  /** Kdo dostane vědět, že se nahrávání zastavilo samo (délka, místo na disku). */
  onRecordingAutoStop(handler: (reason: 'max' | 'disk') => void): void {
    this.recordingStopHandler = handler;
  }

  /** Aktuální generace (běžící nahrávání). */
  private get live(): Generation | null {
    const g = this.generations[this.generations.length - 1];
    return g && !g.ended ? g : null;
  }

  // ---- start / stop ----------------------------------------------------------

  /** Pořadové číslo startu zásobníku (upozornění "jednou za start"). */
  private sessionCounter = 0;
  captureSession(): number {
    return this.sessionCounter;
  }

  async start(): Promise<void> {
    if (this._state === 'on' || this._state === 'starting') return;
    this.sessionCounter += 1;
    this.setState('starting');
    try {
      // Po pádu snímací stránky ještě může dobíhat úklid staré složky - nový start na ni nesmí sáhnout dřív.
      if (this.tearingDown) await this.tearingDown;
      this.prepareBufferDir();
      this.nativeInput = this.deps.nativeVideo?.() ?? null;
      await this.ensureWindow();
      const gen = this.newGeneration('');
      const started = this.waitFor(`started:${gen.id}`, 20000);
      this.deps.onChatState?.(null);
      this.send({
        type: 'start',
        settings: this.deps.settings(),
        generation: gen.id,
        ...(process.env.KINE_TEST_FAKE_LOOPBACK ? { testNativeLoopback: true, testSmallH264: true } : {}),
        ...(this.deps.nativeLoopbackKnown?.() ? { nativeLoopbackKnown: true } : {}),
        ...(this.deps.preferNativeLoopback?.() ? { preferNativeLoopback: true } : {}),
        sourceKind: this.deps.sourceKind?.() ?? 'screen',
        ...(this.deps.chatAudio?.() ? { chatAudio: true } : {}),
        ...(this.nativeInput ? { nativeVideo: true } : {}),
      });
      await started;
      this.startCsvPolling();
      this.setState('on');
      // Nová snímací stránka neví, že se někdo dívá na náhled.
      if (this.previewWant) this.sendSafe({ type: 'preview', want: this.previewWant });
      // Ani o hlasových povelech a obrazu v obraze.
      if (this.voiceWant) this.sendSafe({ type: 'voice', on: true });
      if (this.pipSourceId) this.sendSafe({ type: 'pip', sourceId: this.pipSourceId, fps: this.pipFps });
    } catch (e) {
      const message = (e as Error).message;
      if (this.nativeInput) {
        // Přímé nahrávání nenaběhlo: hráč nic nepozná, rozjede se dnešní způsob.
        log(`přímé nahrávání nenaběhlo (${message}) - jede se přes Chromium`);
        this.nativeInput = null;
        this.deps.onNativeFailed?.(message);
        await this.teardown();
        this._state = 'off';
        return this.start();
      }
      log(`snímání se nerozjelo: ${message}`);
      this.setState('error', message);
      await this.teardown();
      throw e;
    }
  }

  /** Vstup přímého nahrávání, když teď jede (jinak null = snímá Chromium). */
  private nativeInput: NativeInput | null = null;

  get engine(): 'direct' | 'classic' {
    return this.nativeInput && (this._state === 'on' || this._state === 'starting') ? 'direct' : 'classic';
  }

  /** Vysílání umí jen snímání přes Chromium - přepnout na něj (deps.nativeVideo už teď vrátí null). */
  async useClassic(): Promise<void> {
    if (this.engine === 'direct') await this.restartIfOn();
  }

  /** Přímé nahrávání za běhu skončilo (ovladač, změna obrazovky): hned pokračovat přes Chromium. */
  private nativeDied(gen: Generation, message: string): void {
    if (gen.ended || this._state !== 'on' || !this.nativeInput) return;
    log(`přímé nahrávání spadlo: ${message}`);
    this.nativeInput = null;
    this.deps.onNativeFailed?.(message);
    void this.restartIfOn().catch((e) => log(`po pádu přímého nahrávání se snímání nerozjelo: ${(e as Error).message}`));
  }

  /** Jak dlouho už přímé nahrávání nedalo nový snímek (ms); 0 = nejede. */
  get nativeStalledMs(): number {
    return this.live?.native?.stalledMs ?? 0;
  }

  /** Hra běží v popředí, ale obraz nechodí (celá obrazovka, kterou Windows takhle snímat neumí). */
  nativeStalled(): void {
    if (this.live?.native) this.nativeDied(this.live, 'obraz přestal chodit');
  }

  async stop(): Promise<void> {
    if (this._state === 'off') return;
    const live = this.live;
    if (live && this.window && !this.window.isDestroyed()) {
      this.send({ type: 'stop' });
      await this.waitFor(`stopped:${live.id}`, 5000).catch(() => undefined);
    }
    await this.teardown();
    this.setState('off');
  }

  /** Běžící úklid (po pádu snímací stránky se volá bez čekání - start na něj počká). */
  private tearingDown: Promise<void> | null = null;

  private teardown(): Promise<void> {
    if (!this.tearingDown) {
      this.tearingDown = this.doTeardown().finally(() => {
        this.tearingDown = null;
      });
    }
    return this.tearingDown;
  }

  private async doTeardown(): Promise<void> {
    if (this.csvTimer) clearInterval(this.csvTimer);
    this.csvTimer = null;
    for (const g of this.generations) {
      if (!g.ended) await this.endGeneration(g).catch(() => undefined);
    }
    this.generations = [];
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
    this.windowReady = null;
    // Snímání skončilo pod rozjetou nahrávkou zápasu (spadla snímací stránka):
    // kousky se nemažou, odloží se a hlavní proces z nich slepí, co šlo.
    if (this.recording) {
      this.recording = null;
      this.recordingStopHandler = null;
      if (this.setAside(this.bufferDir)) this.deps.onRecoverable?.();
      // Když to nejde přejmenovat, kousky zůstanou, kde jsou - odloží se při dalším startu zásobníku.
      return;
    }
    // Z kousků se právě slepuje nahrávka zápasu - smazat je by ji zničilo.
    // Složku uklidí další start zásobníku (až slepení doběhne a značka zmizí).
    if (this.finishing) return;
    try {
      rmSync(this.bufferDir, { recursive: true, force: true });
    } catch (e) {
      log(`úklid zásobníku: ${(e as Error).message.split('\n')[0]}`);
    }
    this.probeCache.clear();
  }

  /** Změna nastavení, která vyžaduje nový start (rozlišení, kodek, zvuk...). */
  async restartIfOn(): Promise<void> {
    if (this._state !== 'on' && this._state !== 'starting') return;
    await this.stop();
    await this.start();
  }

  private ensureWindow(): Promise<void> {
    if (this.window && !this.window.isDestroyed() && this.windowReady) return this.windowReady;
    const win = new BrowserWindow({
      show: false,
      width: 320,
      height: 200,
      webPreferences: {
        preload: this.deps.preload,
        contextIsolation: true,
        sandbox: true,
        // Skrytá stránka nesmí být brzděná jako okno na pozadí.
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    this.window = win;
    win.webContents.on('render-process-gone', (_e, details) => {
      log(`snímací stránka spadla: ${details.reason}`);
      this.setState('error', `renderer: ${details.reason}`, true);
      void this.teardown();
    });
    this.windowReady = new Promise<void>((resolve, reject) => {
      win.webContents.once('did-finish-load', () => resolve());
      win.webContents.once('did-fail-load', (_e, code, desc) => reject(new Error(`capture.html: ${desc} (${code})`)));
      void win.loadFile(join(this.deps.rendererDir, 'capture.html'));
    });
    return this.windowReady;
  }

  private send(command: CaptureCommand): void {
    if (!this.window || this.window.isDestroyed()) throw new Error('snímací okno není');
    this.window.webContents.send('capture:command', command);
  }

  /** Povel pro recorder živého vysílání; false = snímací stránka neběží. */
  sendLive(command: Extract<CaptureCommand, { type: 'live-start' | 'live-stop' | 'live-scene' }>): boolean {
    if (!this.window || this.window.isDestroyed()) return false;
    // Konec vysílání se doručí vždycky, i když snímání mezitím spadlo do chyby -
    // jinak by snímací stránka dál kódovala a držela kameru.
    if (this._state !== 'on' && command.type !== 'live-stop') return false;
    this.window.webContents.send('capture:command', command);
    return true;
  }

  /** Povel, který nevadí, když snímání neběží (měřáky). */
  private sendSafe(command: CaptureCommand): void {
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send('capture:command', command);
  }

  /** Kamera v klipech za běhu: jiná kamera, poloha, velikost, tvar, zrcadlo - zásobník se nerestartuje. */
  setClipCamera(camera: SceneCamera | null): void {
    if (this._state !== 'on') return;
    this.sendSafe({ type: 'clip-camera', camera });
  }

  /** Náhled pro okno appky (null = nikdo se nedívá - snímací stránka nic neposílá). */
  private previewWant: PreviewKind | null = null;
  setPreview(want: PreviewKind | null): void {
    if (this.previewWant === want) return;
    this.previewWant = want;
    this.sendSafe({ type: 'preview', want });
  }

  /** Obraz v obraze: id zdroje (monitor / okno) pro snímací stránku; null = vypnutý. */
  private pipSourceId: string | null = null;
  setPip(sourceId: string | null): void {
    if (this.pipSourceId === sourceId) return;
    this.pipSourceId = sourceId;
    if (this._state === 'on') this.sendSafe({ type: 'pip', sourceId, fps: this.pipFps });
  }

  /** Snímky druhého obrazu za vteřinu (ve hře méně - snímá ho procesor). */
  private pipFps = 30;
  setPipFps(fps: number): void {
    if (this.pipFps === fps) return;
    this.pipFps = fps;
    if (this._state === 'on' && this.pipSourceId) this.sendSafe({ type: 'pip', sourceId: this.pipSourceId, fps });
  }
  pipInfo(): string {
    return this.pipSourceId ? `${this.pipFps} fps` : 'ne';
  }

  /** Hlasové povely: má snímací stránka posílat mikrofon k rozpoznávání? */
  private voiceWant = false;
  setVoice(on: boolean): void {
    if (this.voiceWant === on) return;
    this.voiceWant = on;
    this.sendSafe({ type: 'voice', on });
  }

  /** Snímek náhledu ze snímací stránky - jen když ho někdo chce (a jen z běžící stránky). */
  handlePreview(data: ArrayBuffer | Uint8Array, info: PreviewFrameInfo): void {
    if (!this.previewWant || this._state !== 'on') return;
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength === 0 || bytes.byteLength > 2_000_000) return;
    this.deps.onPreviewFrame?.(bytes, info);
  }

  /** Přepínání zdroje jde po jednom (rychlé přepínání scén). */
  private switching: Promise<void> = Promise.resolve();

  /**
   * Jiný zdroj obrazu (monitor / okno aplikace) bez nového startu: zásobník
   * pokračuje novou generací (staré kousky zůstávají - klip si z konce vezme
   * jen kus se stejnými rozměry), zvuk ani vysílání se nepřeruší.
   */
  switchSource(sourceId: string, kind: 'screen' | 'window'): Promise<void> {
    const run = this.switching.then(() => this.doSwitchSource(sourceId, kind));
    this.switching = run.catch(() => undefined);
    return run;
  }

  private async doSwitchSource(sourceId: string, kind: 'screen' | 'window'): Promise<void> {
    if (this._state !== 'on') return;
    // Přímé nahrávání bere hlavní monitor; jiný zdroj = hlavní proces snímání rozjede znovu přes Chromium.
    if (this.nativeInput) return;
    // Recorder mohl skončit sám (zavřené okno bez zvuku hry = stopa obrazu skončila) - pak není na co čekat,
    // nová generace se rozjede tak jako tak (jinak by snímání viselo "zapnuté" bez nahrávání).
    const live = this.live;
    const last = this.generations[this.generations.length - 1];
    const next = this.newGeneration(live?.mimeType ?? last?.mimeType ?? '');
    const stopped = live ? this.waitFor(`stopped:${live.id}`, 8000) : Promise.resolve();
    const started = this.waitFor(`started:${next.id}`, 15000);
    log(`snímání: jiný zdroj obrazu (${kind}, gen ${next.id})`);
    this.send({ type: 'source', generation: next.id, sourceId, sourceKind: kind });
    await stopped.catch((e) => log(`přepnutí zdroje: stará generace nedoběhla: ${e.message}`));
    try {
      await started;
    } catch (e) {
      log(`přepnutí zdroje: nová generace nenaběhla: ${(e as Error).message}`);
      this.setState('error', (e as Error).message, true);
      throw e;
    }
  }

  /** Plynulé měřáky zvuku (10x za sekundu) jen když se na ně někdo dívá - jinak jednou za sekundu. */
  /** Strop snímků za sekundu za běhu (mimo hru úsporně). Pamatuje se a po novém startu snímání se pošle znovu. */
  setFps(fps: number | null): void {
    if (this.fpsCap === fps) return;
    this.fpsCap = fps;
    if (fps !== null) this.sendSafe({ type: 'fps', fps });
  }
  private fpsCap: number | null = null;

  setMetersFast(fast: boolean): void {
    if (this.metersFast === fast) return;
    this.metersFast = fast;
    this.sendSafe({ type: 'meters', fast });
  }

  private waitFor(key: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(key);
        reject(new Error(`čekání na ${key} vypršelo`));
      }, timeoutMs);
      this.waiters.set(key, {
        resolve: () => {
          clearTimeout(timer);
          this.waiters.delete(key);
          resolve();
        },
        reject: (e) => {
          clearTimeout(timer);
          this.waiters.delete(key);
          reject(e);
        },
      });
    });
  }

  // ---- generace a ffmpeg -----------------------------------------------------

  private newGeneration(mimeType: string): Generation {
    const id = this.nextGeneration++;
    const dir = join(this.bufferDir, `gen-${id}`);
    mkdirSync(dir, { recursive: true });
    const gen: Generation = {
      id,
      dir,
      csv: join(dir, 'list.csv'),
      startWall: null,
      ffmpeg: null,
      ffmpegClosed: null,
      pendingChunks: [],
      segments: [],
      seen: new Set(),
      ended: false,
      mimeType,
      camCsv: join(dir, 'cam.csv'),
      camFfmpeg: null,
      camFfmpegClosed: null,
      camPending: [],
      camSegments: [],
      camSeen: new Set(),
      camStartWall: null,
      camH264: false,
      hasCam: false,
      pipCsv: join(dir, 'pip.csv'),
      pipFfmpeg: null,
      pipFfmpegClosed: null,
      pipPending: [],
      pipSegments: [],
      pipSeen: new Set(),
      pipStartWall: null,
      hasPip: false,
      micCsv: join(dir, 'mic.csv'),
      micFfmpeg: null,
      micFfmpegClosed: null,
      micPending: [],
      micSegments: [],
      micSeen: new Set(),
      hasMic: false,
      chatCsv: join(dir, 'chat.csv'),
      chatFfmpeg: null,
      chatFfmpegClosed: null,
      chatPending: [],
      chatSegments: [],
      chatSeen: new Set(),
      hasChat: false,
      chatLatencyMs: 0,
      chatSpans: [],
      hasAudio: false,
      micLatencyMs: 0,
      systemLatencyMs: 0,
      size: null,
      resizes: [],
      native: null,
      videoStart: null,
      endAt: null,
      sysCsv: join(dir, 'sys.csv'),
      sysFfmpeg: null,
      sysFfmpegClosed: null,
      sysPending: [],
      sysSegments: [],
      sysSeen: new Set(),
    };
    const input = this.nativeInput;
    if (input) {
      // Nové nahrávání se rozjede dřív, než staré skončí (endGeneration na něj počká) - mezi klipy nevznikne díra.
      const before = this.live;
      if (before) before.endAt = Date.now();
      gen.mimeType = NATIVE_MIME;
      gen.size = `${input.size.width}x${input.size.height}`;
      gen.native = new NativeRecorder(input, segmentArgs(gen.csv, join(dir, '%05d.mkv'), SEGMENT_SECONDS), (message) => this.nativeDied(gen, message));
      void gen.native.firstFrame.then((at) => {
        gen.videoStart = at;
        this.writeGenerationInfo(gen);
      }, () => undefined);
    }
    this.generations.push(gen);
    return gen;
  }

  /** Segmenter: WebM proud z roury krájí bez překódování na 2 s kousky a píše CSV seznam. */
  private spawnSegmenter(gen: Generation, kind: 'av' | 'mic' | 'cam' | 'pip' | 'chat' | 'sys' = 'av'): void {
    const mic = kind === 'mic';
    const sys = kind === 'sys';
    const cam = kind === 'cam';
    const pip = kind === 'pip';
    const chat = kind === 'chat';
    const csv = mic ? gen.micCsv : cam ? gen.camCsv : pip ? gen.pipCsv : chat ? gen.chatCsv : sys ? gen.sysCsv : gen.csv;
    const pattern = mic ? 'm%05d.mka' : cam ? 'c%05d.mkv' : pip ? 'p%05d.mkv' : chat ? 'h%05d.mka' : sys ? 's%05d.mka' : '%05d.mkv';
    // Jen kopíruje a krájí - nižší priorita: hra dostane procesor první (roura mezitím počká).
    const child = spawnFfmpeg([
      '-loglevel', 'error',
      '-fflags', '+genpts',
      '-i', 'pipe:0',
      '-c', 'copy',
      '-f', 'segment',
      '-segment_time', String(SEGMENT_SECONDS),
      '-segment_format', 'matroska',
      '-reset_timestamps', '1',
      '-segment_list', csv,
      '-segment_list_type', 'csv',
      '-segment_list_flags', 'live',
      join(gen.dir, pattern),
    ], { low: true });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-2000);
    });
    const name = mic ? `mikrofon gen ${gen.id}` : cam ? `kamera gen ${gen.id}` : pip ? `obraz v obraze gen ${gen.id}` : chat ? `hlasový chat gen ${gen.id}` : sys ? `zvuk hry gen ${gen.id}` : `gen ${gen.id}`;
    child.stdin.on('error', (e) => log(`ffmpeg stdin (${name}): ${e.message}`));
    const closed = new Promise<void>((resolve) => {
      child.on('close', (code) => {
        if (code !== 0 && code !== null) log(`segmenter ${name} skončil s kódem ${code}: ${stderr.slice(-600)}`);
        resolve();
      });
      child.on('error', (e) => {
        log(`segmenter ${name}: ${e.message}`);
        resolve();
      });
    });
    if (mic) {
      gen.micFfmpeg = child;
      gen.micFfmpegClosed = closed;
      for (const chunk of gen.micPending) child.stdin.write(chunk);
      gen.micPending = [];
    } else if (sys) {
      gen.sysFfmpeg = child;
      gen.sysFfmpegClosed = closed;
      for (const chunk of gen.sysPending) child.stdin.write(chunk);
      gen.sysPending = [];
    } else if (chat) {
      gen.chatFfmpeg = child;
      gen.chatFfmpegClosed = closed;
      for (const chunk of gen.chatPending) child.stdin.write(chunk);
      gen.chatPending = [];
    } else if (cam) {
      gen.camFfmpeg = child;
      gen.camFfmpegClosed = closed;
      for (const chunk of gen.camPending) child.stdin.write(chunk);
      gen.camPending = [];
    } else if (pip) {
      gen.pipFfmpeg = child;
      gen.pipFfmpegClosed = closed;
      for (const chunk of gen.pipPending) child.stdin.write(chunk);
      gen.pipPending = [];
    } else {
      gen.ffmpeg = child;
      gen.ffmpegClosed = closed;
      for (const chunk of gen.pendingChunks) child.stdin.write(chunk);
      gen.pendingChunks = [];
    }
  }

  /** Kousek proudu ze snímací stránky ('av' = obraz + zvuk hry, 'mic' = mikrofon, 'cam' = kamera zvlášť). */
  handleChunk(generationId: number, data: ArrayBuffer | Uint8Array, kind: 'av' | 'mic' | 'cam' | 'pip' | 'chat' = 'av'): void {
    const gen = this.generations.find((g) => g.id === generationId);
    if (!gen || gen.ended) return;
    const buffer = Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data));
    if (kind === 'mic') {
      if (gen.micFfmpeg && !gen.micFfmpeg.stdin.destroyed) gen.micFfmpeg.stdin.write(buffer);
      else gen.micPending.push(buffer);
      return;
    }
    if (kind === 'chat') {
      if (gen.chatFfmpeg && !gen.chatFfmpeg.stdin.destroyed) gen.chatFfmpeg.stdin.write(buffer);
      else {
        gen.chatPending.push(buffer);
        // Kráječ chatu se pouští až s prvními daty: když chat hraje do výchozího výstupu, nic nepřijde
        // a ffmpeg s prázdným vstupem končil chybou "Invalid data" při každém klipu (zbytečný proces).
        if (!gen.chatFfmpeg && gen.hasChat && gen.started) this.spawnSegmenter(gen, 'chat');
      }
      return;
    }
    if (kind === 'pip') {
      if (gen.ended) return;
      if (!gen.hasPip) {
        gen.hasPip = true;
        this.spawnSegmenter(gen, 'pip');
      }
      if (gen.pipFfmpeg && !gen.pipFfmpeg.stdin.destroyed) gen.pipFfmpeg.stdin.write(buffer);
      else gen.pipPending.push(buffer);
      return;
    }
    if (kind === 'cam') {
      // Kamera může naběhnout až po startu generace (obsazená, otevírá se) - segmenter se pustí s prvním kouskem.
      if (!gen.hasCam) {
        gen.hasCam = true;
        this.spawnSegmenter(gen, 'cam');
      }
      if (gen.camFfmpeg && !gen.camFfmpeg.stdin.destroyed) gen.camFfmpeg.stdin.write(buffer);
      else gen.camPending.push(buffer);
      return;
    }
    if (gen.native) {
      // Obraz píše kousky sám; tohle je jen zvuk hry.
      if (gen.sysFfmpeg && !gen.sysFfmpeg.stdin.destroyed) gen.sysFfmpeg.stdin.write(buffer);
      else if (!gen.started) gen.sysPending.push(buffer);
      return;
    }
    if (gen.ffmpeg && !gen.ffmpeg.stdin.destroyed) gen.ffmpeg.stdin.write(buffer);
    else gen.pendingChunks.push(buffer);
  }

  handleEvent(event: CaptureEvent): void {
    // Vysílání má vlastní číslování generací - do zásobníku nepatří.
    if (event.type === 'live-started' || event.type === 'live-stopped' || event.type === 'live-error' || event.type === 'live-warning') {
      this.deps.onLiveEvent?.(event);
      return;
    }
    const gen = this.generations.find((g) => g.id === event.generation);
    if (event.type === 'resized') {
      // Hra přepnula rozlišení: klip přes tuhle chvíli se vezme jen od ní dál (viz consistentSegments).
      const size = `${event.width}x${event.height}`;
      if (gen && !gen.ended) {
        gen.resizes.push({ at: event.at, size });
        log(`snímání gen ${gen.id}: obrazovka změnila rozměry na ${size}`);
      }
      return;
    }
    if (event.type === 'pip-started') {
      if (!gen || gen.ended) return;
      gen.pipStartWall = event.at;
      if (!gen.hasPip) {
        gen.hasPip = true;
        this.spawnSegmenter(gen, 'pip');
      }
      return;
    }
    if (event.type === 'chat-state') {
      if (!gen || gen.ended) return;
      // Kdy chat hrál - podle toho klip dostane (nebo nedostane) stopu chatu.
      const open = gen.chatSpans.find((s) => s.to === null);
      if (event.state === 'on' && !open) gen.chatSpans.push({ from: Date.now(), to: null });
      if (event.state === 'idle' && open) open.to = Date.now();
      this.deps.onChatState?.(event.state);
      return;
    }
    if (event.type === 'pip-state') {
      log(`obraz v obraze: ${event.state}${event.message ? ` (${event.message})` : ''}${event.width ? ` ${event.width}x${event.height}` : ''}`);
      this.deps.onPipState?.(event.state, event.message ?? null);
      return;
    }
    if (event.type === 'camera-started') {
      if (!gen || gen.ended) return;
      gen.camStartWall = event.at;
      gen.camH264 = /h264|avc1/i.test(event.mimeType ?? '');
      if (!gen.hasCam) {
        gen.hasCam = true;
        this.spawnSegmenter(gen, 'cam');
      }
      return;
    }
    if (event.type === 'started') {
      if (!gen) return;
      gen.startWall = event.at;
      if (!gen.native) gen.mimeType = event.mimeType;
      gen.hasMic = !!event.mic;
      gen.hasAudio = !!event.audio;
      gen.micLatencyMs = event.micLatencyMs ?? 0;
      gen.systemLatencyMs = Math.max(0, Math.min(1000, Number(event.systemLatencyMs) || 0));
      gen.hasChat = !!event.chat;
      gen.chatLatencyMs = Math.max(0, Math.min(1000, Number(event.chatLatencyMs) || 0));
      if (!gen.native) gen.size = event.width && event.height ? `${event.width}x${event.height}` : null;
      if (gen.native) {
        this.hwEncoder = true;
        this.effectiveFps = this.nativeInput?.fps ?? this.effectiveFps;
      } else {
        if (typeof event.hwEncoder === 'boolean') this.hwEncoder = event.hwEncoder;
        if (typeof event.fps === 'number') this.effectiveFps = event.fps;
      }
      // Nová snímací stránka / generace neví, jestli se někdo dívá na měřáky.
      if (this.metersFast) this.sendSafe({ type: 'meters', fast: true });
      if (this.fpsCap !== null) this.sendSafe({ type: 'fps', fps: this.fpsCap });
      this.lastStarted = { mimeType: event.mimeType, audio: !!event.audio, mic: !!event.mic, micLatencyMs: gen.micLatencyMs, systemLatencyMs: gen.systemLatencyMs };
      log(`snímání gen ${gen.id}: ${gen.native ? `obraz přímo grafikou ${gen.size}` : event.mimeType}, zvuk hry ${event.audio ? (gen.systemLatencyMs ? `ano (${process.platform === 'linux' ? 'z monitoru výstupu' : 'přímo z Windows'}, zpoždění ${gen.systemLatencyMs} ms)` : 'ano') : 'ne'}, mikrofon ${event.mic ? `ano (zpoždění ${gen.micLatencyMs} ms)` : 'ne'}${gen.hasChat ? ', hlasový chat zvlášť' : ''}, HW kodér ${event.hwEncoder === null || event.hwEncoder === undefined ? '?' : event.hwEncoder ? 'ano' : 'ne'}`);
      // Bez hardwarového kodéru kóduje procesor (víc zátěže): do protokolu, co o kódování videa
      // říká grafika - jednou za spuštění appky, ať je z diagnostiky vidět proč.
      if (!gen.native && event.hwEncoder === false && !this.softwareEncoderLogged) {
        this.softwareEncoderLogged = true;
        try {
          const gpu = app.getGPUFeatureStatus() as unknown as Record<string, string>;
          log(`snímání: hardwarový kodér není - kóduje procesor (grafika: video_encode ${gpu.video_encode ?? '?'}, gpu_compositing ${gpu.gpu_compositing ?? '?'})`);
        } catch {
          log('snímání: hardwarový kodér není - kóduje procesor');
        }
      }
      this.writeGenerationInfo(gen);
      if (!gen.native) this.spawnSegmenter(gen);
      else if (gen.hasAudio) this.spawnSegmenter(gen, 'sys');
      if (gen.hasMic) this.spawnSegmenter(gen, 'mic');
      gen.started = true;
      if (gen.hasChat && gen.chatPending.length > 0) this.spawnSegmenter(gen, 'chat');
      if (event.camera && !gen.hasCam) {
        gen.hasCam = true;
        this.spawnSegmenter(gen, 'cam');
      }
      const ready = this.waiters.get(`started:${gen.id}`);
      // Přímé nahrávání: hotovo, až když přišel i první snímek.
      if (gen.native) void gen.native.firstFrame.then(() => ready?.resolve(), (e) => ready?.reject(e as Error));
      else ready?.resolve();
      return;
    }
    if (event.type === 'stopped') {
      if (gen) void this.endGeneration(gen).then(() => this.waiters.get(`stopped:${gen.id}`)?.resolve());
      return;
    }
    if (event.type === 'warning') {
      log(`snímací stránka upozorňuje (gen ${event.generation}): ${event.kind}: ${event.message}`);
      this.deps.onWarning?.(event.kind, event.message);
      return;
    }
    if (event.type === 'levels') {
      this.levels = event.levels;
      this.deps.onLevels?.(event.levels);
      return;
    }
    if (event.type === 'clip-camera') {
      // Snímání mezitím skončilo - stav kamery z dobíhající stránky už neplatí.
      if (this._state !== 'on' && this._state !== 'starting') return;
      const next: ClipCameraStatus = { state: event.state, message: event.message ?? null, width: event.width ?? null, height: event.height ?? null };
      log(`kamera v klipech: ${event.state}${event.message ? ` (${event.message})` : ''}${event.width ? ` ${event.width}x${event.height}` : ''}`);
      this.clipCamera = next;
      this.deps.onClipCamera?.(next);
      return;
    }
    if (event.type === 'voice-tap') {
      if (event.state === 'error') log(`hlasové povely: mikrofon nejde napojit (${event.message ?? '?'})`);
      this.deps.onVoiceTap?.(event.state, event.message ?? null);
      return;
    }
    if (event.type === 'defaultOutputChanged') {
      log(`výchozí výstup zvuku se změnil: ${event.device}`);
      this.deps.onDefaultOutputChanged?.(event.device);
      return;
    }
    if (event.type === 'error') {
      log(`snímací stránka hlásí chybu (gen ${event.generation}): ${event.message}`);
      const w = gen ? this.waiters.get(`started:${gen.id}`) : null;
      if (w) w.reject(new Error(event.message));
      else this.setState('error', event.message, true);
    }
  }

  /** Uzavře proudy do ffmpeg a počká, až dopíšou poslední segmenty. */
  private async endGeneration(gen: Generation): Promise<void> {
    if (gen.ended) return;
    gen.ended = true;
    const finish = async (child: ChildProcessWithoutNullStreams | null, closed: Promise<void> | null) => {
      if (!child) return;
      child.stdin.end();
      const timeout = new Promise<void>((r) => setTimeout(r, 4000));
      await Promise.race([closed ?? Promise.resolve(), timeout]);
      if (child.exitCode === null) child.kill();
    };
    await Promise.all([finish(gen.ffmpeg, gen.ffmpegClosed), finish(gen.micFfmpeg, gen.micFfmpegClosed), finish(gen.chatFfmpeg, gen.chatFfmpegClosed), finish(gen.camFfmpeg, gen.camFfmpegClosed), finish(gen.pipFfmpeg, gen.pipFfmpegClosed), finish(gen.sysFfmpeg, gen.sysFfmpegClosed)]);
    if (gen.native) {
      // Další nahrávání už běží? Počkat na jeho první snímek (nejdéle 1,2 s), teprve pak staré zastavit.
      const next = this.generations.find((g) => g.id > gen.id && !g.ended && g.native)?.native;
      if (next) await Promise.race([next.firstFrame.then(() => undefined, () => undefined), new Promise<void>((r) => setTimeout(r, 1200))]);
      await gen.native.stop();
    }
    this.readCsv(gen);
    if (gen.native && gen.endAt !== null) {
      // Co se nahrálo po stisku, do klipu nepatří (a další generace to má taky).
      const end = gen.endAt;
      gen.segments = gen.segments.filter((s) => s.startWall < end - 50).map((s) => (s.endWall > end ? { ...s, endWall: end, cut: true } : s));
    }
  }

  private startCsvPolling(): void {
    if (this.csvTimer) return;
    // Jednou za sekundu stačí (kousek má 2 s); při klipu se seznam dočte hned (endGeneration).
    this.csvTimer = setInterval(() => {
      for (const g of this.generations) if (!g.ended) this.readCsv(g);
      if (this.building === 0) this.prune();
    }, 1000);
  }

  /** Čtení seznamů kousků po přírůstcích: u nahrávky zápasu má seznam tisíce řádků a číst ho celý pořád dokola je zbytečné. */
  private csvOffsets = new Map<string, { offset: number; partial: string }>();

  private readNewCsvText(file: string): string {
    const state = this.csvOffsets.get(file) ?? { offset: 0, partial: '' };
    let fd: number | null = null;
    try {
      fd = openSync(file, 'r');
      const size = fstatSync(fd).size;
      if (size < state.offset) {
        // Soubor je kratší (nový) - číst od začátku.
        state.offset = 0;
        state.partial = '';
      }
      if (size === state.offset) return '';
      const buffer = Buffer.alloc(size - state.offset);
      const read = readSync(fd, buffer, 0, buffer.length, state.offset);
      state.offset += read;
      const text = state.partial + buffer.subarray(0, read).toString('utf8');
      // Poslední řádek bez konce se dočte příště (ffmpeg ho ještě píše).
      const cut = text.lastIndexOf('\n');
      state.partial = cut >= 0 ? text.slice(cut + 1) : text;
      this.csvOffsets.set(file, state);
      return cut >= 0 ? text.slice(0, cut + 1) : '';
    } catch {
      return '';
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // nic
        }
      }
    }
  }

  private readCsv(gen: Generation): void {
    if (gen.startWall === null) return;
    const videoStart = gen.native ? gen.videoStart : gen.startWall;
    const text = videoStart === null ? '' : this.readNewCsvText(gen.csv);
    if (text && videoStart !== null) {
      for (const row of parseSegmentCsv(text)) {
        if (gen.seen.has(row.file)) continue;
        gen.seen.add(row.file);
        gen.segments.push(toSegment(row, gen.id, videoStart, gen.dir, join));
      }
    }
    if (gen.native && gen.hasAudio) {
      for (const row of parseSegmentCsv(this.readNewCsvText(gen.sysCsv))) {
        if (gen.sysSeen.has(row.file)) continue;
        gen.sysSeen.add(row.file);
        gen.sysSegments.push(toSegment(row, gen.id, gen.startWall, gen.dir, join));
      }
    }
    if (gen.hasMic) {
      const micText = this.readNewCsvText(gen.micCsv);
      if (micText) {
        for (const row of parseSegmentCsv(micText)) {
          if (gen.micSeen.has(row.file)) continue;
          gen.micSeen.add(row.file);
          gen.micSegments.push(toSegment(row, gen.id, gen.startWall, gen.dir, join));
        }
      }
    }
    if (gen.hasChat) {
      const chatText = this.readNewCsvText(gen.chatCsv);
      if (chatText) {
        for (const row of parseSegmentCsv(chatText)) {
          if (gen.chatSeen.has(row.file)) continue;
          gen.chatSeen.add(row.file);
          gen.chatSegments.push(toSegment(row, gen.id, gen.startWall, gen.dir, join));
        }
      }
    }
    if (gen.hasCam) {
      const camText = this.readNewCsvText(gen.camCsv);
      if (camText) {
        for (const row of parseSegmentCsv(camText)) {
          if (gen.camSeen.has(row.file)) continue;
          gen.camSeen.add(row.file);
          gen.camSegments.push(toSegment(row, gen.id, gen.camStartWall ?? gen.startWall, gen.dir, join));
        }
      }
    }
    if (gen.hasPip) {
      const pipText = this.readNewCsvText(gen.pipCsv);
      if (pipText) {
        for (const row of parseSegmentCsv(pipText)) {
          if (gen.pipSeen.has(row.file)) continue;
          gen.pipSeen.add(row.file);
          gen.pipSegments.push(toSegment(row, gen.id, gen.pipStartWall ?? gen.startWall, gen.dir, join));
        }
      }
    }
  }

  private allPipSegments(): Segment[] {
    return this.generations.flatMap((g) => g.pipSegments);
  }

  private allCamSegments(): Segment[] {
    return this.generations.flatMap((g) => g.camSegments);
  }

  private allSegments(): Segment[] {
    return this.generations.flatMap((g) => g.segments);
  }

  private allMicSegments(): Segment[] {
    return this.generations.flatMap((g) => g.micSegments);
  }

  private allChatSegments(): Segment[] {
    return this.generations.flatMap((g) => g.chatSegments);
  }

  /** Smaže segmenty, které už žádný klip nemůže chtít, a prázdné staré generace. */
  private prune(): void {
    const keep = this.deps.settings().clipSeconds + KEEP_MARGIN_SECONDS;
    const now = Date.now();
    let old = [...expired(this.allSegments(), now, keep), ...expired(this.allMicSegments(), now, keep), ...expired(this.allChatSegments(), now, keep), ...expired(this.allCamSegments(), now, keep), ...expired(this.allPipSegments(), now, keep), ...expired(this.generations.flatMap((g) => g.sysSegments), now, keep)];
    const protectedSince = this.recording?.since ?? this.finishing?.since ?? null;
    if (protectedSince !== null) {
      // Co patří do nahrávaného (nebo právě ukládaného) zápasu, zůstává (s rezervou jednoho kousku před startem).
      const since = protectedSince - SEGMENT_SECONDS * 1000;
      old = old.filter((s) => s.endWall < since);
      if (this.recording) this.watchRecordingLimits();
    }
    if (old.length === 0) return;
    const dead = new Set(old.map((s) => s.file));
    for (const file of dead) this.probeCache.delete(file);
    for (const g of this.generations) {
      g.segments = g.segments.filter((s) => !dead.has(s.file));
      g.micSegments = g.micSegments.filter((s) => !dead.has(s.file));
      g.chatSegments = g.chatSegments.filter((s) => !dead.has(s.file));
      g.camSegments = g.camSegments.filter((s) => !dead.has(s.file));
      g.pipSegments = g.pipSegments.filter((s) => !dead.has(s.file));
      g.sysSegments = g.sysSegments.filter((s) => !dead.has(s.file));
    }
    for (const s of old) {
      try {
        unlinkSync(s.file);
      } catch {
        // Už není.
      }
    }
    // Ukončené generace bez segmentů můžou pryč i se složkou.
    const live = this.live;
    this.generations = this.generations.filter((g) => {
      if (g === live || g.segments.length > 0 || g.micSegments.length > 0 || g.chatSegments.length > 0 || g.camSegments.length > 0 || g.pipSegments.length > 0 || g.sysSegments.length > 0 || !g.ended) return true;
      rmSync(g.dir, { recursive: true, force: true });
      this.csvOffsets.delete(g.csv);
      this.csvOffsets.delete(g.micCsv);
      this.csvOffsets.delete(g.chatCsv);
      this.csvOffsets.delete(g.camCsv);
      this.csvOffsets.delete(g.pipCsv);
      this.csvOffsets.delete(g.sysCsv);
      return false;
    });
  }

  // ---- nahrávání celého zápasu ----------------------------------------------------

  /**
   * Začne nahrávat celý zápas: od teď se kousky nemažou. Zásobník musí
   * běžet. Generace se přepne, ať nahrávka začíná přesně teď.
   */
  async startRecording(game: string | null): Promise<void> {
    if (this._state !== 'on' || !this.live) throw new Error('not-capturing');
    if (this.recording) return;
    // Předchozí nahrávka se ještě slepuje - nová by jí mohla sebrat kousky.
    if (this.finishing) throw new Error('busy');
    const live = this.live;
    const next = this.newGeneration(live.mimeType);
    const stopped = this.waitFor(`stopped:${live.id}`, 8000);
    this.waitFor(`started:${next.id}`, 15000).catch((e) => {
      log(`nová generace při startu nahrávání nenaběhla: ${e.message}`);
      this.setState('error', e.message, true);
    });
    this.send({ type: 'restart', generation: next.id });
    await stopped;
    this.recording = { since: Date.now(), game };
    this.writeRecordingMarker();
    this.lastDiskCheck = Date.now();
    log(`nahrávání zápasu začalo${game ? ` (${game})` : ''}`);
  }

  /** Když nahrávání trvá moc dlouho nebo dochází místo, samo se uloží (přes handler v hlavním procesu). */
  private watchRecordingLimits(): void {
    if (!this.recording || this.building > 0) return;
    const now = Date.now();
    const seconds = (now - this.recording.since) / 1000;
    let reason: 'max' | 'disk' | null = null;
    if (seconds >= RECORDING_MAX_SECONDS) reason = 'max';
    else if (now - this.lastDiskCheck >= 30000) {
      this.lastDiskCheck = now;
      if (freeBytes(this.bufferDir) < RECORDING_MIN_FREE_BYTES) reason = 'disk';
    }
    if (reason && this.recordingStopHandler) {
      log(`nahrávání zápasu se zastaví samo (${reason})`);
      const handler = this.recordingStopHandler;
      this.recordingStopHandler = null;
      handler(reason);
    }
  }

  /**
   * Zastaví nahrávání a slepí všechno od startu do jednoho souboru (jako
   * klip, jen dlouhý). Vrací výsledek, nebo hodí 'too-early', když ještě
   * nic není. Zásobník jede dál.
   */
  async stopRecording(outDir: string, thumbDir = outDir): Promise<(ClipResult & { since: number })[]> {
    const rec = this.recording;
    if (!rec) throw new Error(this.finishing ? 'busy' : 'not-recording');
    if (this._state !== 'on' || !this.live) {
      // Snímání spadlo pod nahrávkou (třeba s hrou, která spadla): nic se nezahazuje -
      // úklid kousky odloží a hlavní proces je slepí jako "obnoveno po pádu".
      if (this.tearingDown || (this._state === 'error' && this.generations.length > 0)) {
        if (!this.tearingDown) void this.teardown();
        throw new Error('interrupted');
      }
      this.recording = null;
      this.writeRecordingMarker();
      throw new Error('not-capturing');
    }
    const seconds = (Date.now() - rec.since) / 1000;
    // Nahrávání končí hned (tlačítko přestane ukazovat "nahrávám"); slepení
    // běží jako "ukládá se" - kousky se do konce nemažou (prune, teardown)
    // a značka pro obnovu po pádu zůstává, dokud soubor není hotový.
    this.recording = null;
    this.recordingStopHandler = null;
    const finishing = { since: rec.since, game: rec.game, percent: null as number | null, dir: this.bufferDir };
    this.finishing = finishing;
    this.writeRecordingMarker();
    this.deps.onSavingProgress?.();
    try {
      const results = await this.saveFromBuffer(seconds, outDir, rec.game, thumbDir, {
        kind: 'recording',
        onProgress: (percent) => {
          if (this.finishing !== finishing || finishing.percent === percent) return;
          finishing.percent = percent;
          this.deps.onSavingProgress?.();
        },
      });
      // Celá nahrávka v jednom = od startu nahrávání; po částech = každá od svého začátku.
      return results.map((r) => ({ ...r, since: results.length === 1 ? rec.since : r.createdAt.getTime() }));
    } finally {
      // Ať se kousky zase mažou, i kdyby slepení selhalo.
      if (this.finishing === finishing) this.finishing = null;
      // Značka patří složce, ze které se slepovalo (snímání mezitím mohlo jet jinde).
      if (finishing.dir === this.bufferDir) this.writeRecordingMarker();
      else {
        try {
          rmSync(join(finishing.dir, 'recording.json'), { force: true });
        } catch {
          // nevadí
        }
      }
      this.deps.onSavingProgress?.();
    }
  }

  // ---- klip -------------------------------------------------------------------

  /** Kolik sekund je právě v zásobníku (pro hlášku "teprve se plní"). */
  bufferedSeconds(): number {
    const live = this.live;
    const oldest = this.allSegments().reduce((min, s) => Math.min(min, s.startWall), Infinity);
    const start = Number.isFinite(oldest) ? oldest : live?.startWall ?? Date.now();
    return (Date.now() - start) / 1000;
  }

  /**
   * Uloží posledních `seconds` sekund do složky `outDir`. Zastaví běžící
   * generaci (přesný konec), rozjede novou a slepí segmenty. Náhled (první
   * snímek videa) jde do `thumbDir` - ve složce s klipy tak leží jen videa.
   */
  /**
   * `micMute` = kdy (hodiny počítače) hráč vyslovil hlasový povel - mikrofon
   * se v klipu na tu chvilku ztlumí (hra a obraz zůstávají).
   */
  async makeClip(seconds: number, outDir: string, game: string | null, thumbDir = outDir, extra: { micMute?: { startWall: number; endWall: number } } = {}): Promise<ClipResult> {
    const results = await this.saveFromBuffer(seconds, outDir, game, thumbDir, { kind: 'clip', micMute: extra.micMute });
    return results[results.length - 1];
  }

  /** Rozměry kousku ("1920x1080") - z paměti, nebo změřit (a zapamatovat; kousek se po zapsání nemění). */
  private async sizeOf(file: string): Promise<string | null> {
    if (this.probeCache.has(file)) return this.probeCache.get(file) ?? null;
    const info = await probe(file).catch(() => null);
    const size = info && info.width && info.height ? `${info.width}x${info.height}` : null;
    this.probeCache.set(file, size);
    return size;
  }

  /**
   * Klip / nahrávka ze zásobníku. Vrací uložené soubory v pořadí - klip je
   * vždycky jeden; nahrávka zápasu, během které hra měnila rozlišení
   * (alt-tab z celé obrazovky 4:3), se uloží po částech se stejnými
   * rozměry (dřív z ní zbyl jen konec po poslední změně).
   *
   * Rychlost: rozměry se neměří, když je snímací stránka hlásí stejné
   * (skoro vždy) - kraje se pro jistotu změří souběžně se slepováním, a jen
   * kdyby nesouhlasily, slepí se znovu. Náhled vzniká taky souběžně
   * (z prvního kousku = první snímek klipu) a délka se bere z plánu, ne
   * dalším spuštěním ffmpeg. Klip je tak hotový skoro hned po stisku.
   */
  private async saveFromBuffer(
    seconds: number,
    outDir: string,
    game: string | null,
    thumbDir: string,
    options: { kind: 'clip' | 'recording'; onProgress?: (percent: number) => void; micMute?: { startWall: number; endWall: number } }
  ): Promise<ClipResult[]> {
    if (this._state !== 'on') throw new Error('not-capturing');
    const live = this.live;
    if (!live) throw new Error('not-capturing');
    const endWall = Date.now();
    const recording = options.kind === 'recording';
    this.building += 1;
    try {
      // Přepnout na novou generaci: stará se uzavře přesně teď.
      const next = this.newGeneration(live.mimeType);
      // Čekání se přihlásí DŘÍV, než se pošle povel - "started" nové generace
      // může přijít dřív, než doběhne ffmpeg té staré.
      const stopped = this.waitFor(`stopped:${live.id}`, 8000);
      this.waitFor(`started:${next.id}`, 15000).catch((e) => {
        log(`nová generace po klipu nenaběhla: ${e.message}`);
        this.setState('error', e.message, true);
      });
      this.send({ type: 'restart', generation: next.id });
      await stopped;

      // Stav zásobníku si ukládání vezme hned teď. Kdyby se během dlouhého
      // ukládání nahrávky snímání rozjelo znovu (změna nastavení, zvukového
      // zařízení), seznam generací se vynuluje - a další části nahrávky by
      // se slepily bez zvuku.
      const generations = [...this.generations];
      const micSegments = this.allMicSegments();
      const chatSegments = this.allChatSegments();
      const camSegments = this.allCamSegments();
      const pipSegments = this.allPipSegments();
      const chosen = selectForClip(this.allSegments(), endWall, seconds);
      if (chosen.length === 0 || totalSeconds(chosen) < 1) throw new Error('too-early');

      mkdirSync(outDir, { recursive: true });
      const createdAt = new Date(endWall);
      const isH264 = /h264|avc1/i.test(live.mimeType);
      const base = recording ? `${clipFileBase(createdAt, game)} recording` : clipFileBase(createdAt, game);
      const settings = this.deps.settings();
      const genSizes = generations.map((g) => ({ id: g.id, size: g.size, resizes: g.resizes }));

      // Když hra přepnula rozlišení (celá obrazovka 4:3, načítání), kousky
      // mají různé rozměry a slepený soubor prohlížeč nepřehraje (černo,
      // 0:00). Klip = jen souvislý konec se stejnými rozměry, nahrávka = části.
      const measure = async (): Promise<{ part: Segment[]; size: string | null }[]> => {
        const reports = generations.flatMap((g) => [...(g.startWall !== null && g.size ? [{ at: g.startWall, size: g.size }] : []), ...g.resizes]);
        const { runs, sizes } = await sizeRuns(chosen, reports, (f) => this.sizeOf(f), { maxProbes: recording ? 240 : 48 });
        const sizeOfSeg = new Map(chosen.map((s, i) => [s.file, sizes[i]]));
        const parts = recording ? recordingParts(runs) : runs.slice(-1);
        if (runs.length > 1) log(`kousky s různými rozměry (${[...new Set(sizes.filter(Boolean))].join(' -> ')}): ${recording ? `${parts.length} částí` : 'bere se jen konec'}`);
        return parts.filter((p) => p.length > 0 && totalSeconds(p) >= 1).map((part) => ({ part, size: sizeOfSeg.get(part[part.length - 1].file) ?? null }));
      };
      const hinted = reportedSize(chosen, genSizes);
      let plan = hinted ? [{ part: chosen, size: hinted }] : await measure();
      if (plan.length === 0) throw new Error('too-early');
      // Pojistka, kdyby snímací stránka změnu rozměrů nepoznala: kraje se změří souběžně se slepováním.
      const edges = hinted && chosen.length > 1 ? Promise.all([this.sizeOf(chosen[0].file), this.sizeOf(chosen[chosen.length - 1].file)]) : null;

      const save = async (list: { part: Segment[]; size: string | null }[]): Promise<ClipResult[]> => {
        const out: ClipResult[] = [];
        const total = list.reduce((sum, p) => sum + totalSeconds(p.part), 0) || 1;
        let done = 0;
        for (let i = 0; i < list.length; i++) {
          const { part, size } = list[i];
          const partBase = list.length > 1 ? `${base} ${i + 1}` : base;
          const file = clipPath(outDir, partBase, isH264 ? '.mp4' : '.webm', settings.clipFolders);
          // Náhled = první snímek = první snímek prvního kousku - souběžně se slepováním.
          const thumbJob = makeThumb(part[0].file, thumbDir, partBase);
          const gens = new Set(part.map((s) => s.generation));
          const partSeconds = totalSeconds(part);
          // Hlasový povel: kde v klipu je (sekundy od začátku) - mikrofon se tam ztlumí.
          const micMute = options.micMute ? voiceMuteWindow(options.micMute, part[0].startWall, partSeconds) : null;
          if (options.micMute) log(`hlasový povel v klipu: ${micMute ? `mikrofon ztlumen ${micMute.from.toFixed(2)}-${micMute.to.toFixed(2)} s` : 'mimo klip'}`);
          const result = await this.muxClip(
            part,
            settings.microphone ? micSegments : [],
            generations.filter((g) => gens.has(g.id)),
            file,
            isH264,
            settings,
            recording ? 30 * 60 * 1000 : 120000,
            live.dir,
            {
              // Dlouhá nahrávka s nižší prioritou - hra při ukládání netrhá. Klip (vteřina práce) hned.
              low: recording,
              micMute,
              chat: settings.chatAudio ? chatSegments : [],
              progress: options.onProgress ? (percent) => options.onProgress!(Math.min(99, Math.round(((done + (partSeconds * percent) / 100) / total) * 100))) : undefined,
            }
          );
          done += partSeconds;
          // Kamera zvlášť: její kousky ze stejné doby do vlastního souboru vedle klipu (bez zvuku, jen kopie).
          const camera = settings.clipCamera && settings.clipCameraSeparate ? await this.muxCamera(part, camSegments, file, live.dir, 'camera', new Set(generations.filter((g) => g.camH264).map((g) => g.id))).catch((e) => {
            log(`kamera zvlášť se k ${recording ? 'nahrávce' : 'klipu'} neuložila: ${(e as Error).message}`);
            return null;
          }) : null;
          // Obraz v obraze (druhý monitor / okno) stejně jako kamera zvlášť.
          const pip = pipSegments.length > 0 ? await this.muxCamera(part, pipSegments, file, live.dir, 'pip').catch((e) => {
            log(`obraz v obraze se k ${recording ? 'nahrávce' : 'klipu'} neuložil: ${(e as Error).message}`);
            return null;
          }) : null;
          const thumb = await thumbJob;
          const [w, h] = (size ?? '').split('x').map(Number);
          out.push({
            file,
            durationSeconds: result.videoSeconds,
            width: w > 0 ? w : null,
            height: h > 0 ? h : null,
            sizeBytes: statSync(file).size,
            thumb,
            // Nahrávka (i každá její část): kdy začala; klip: chvíle stisku.
            createdAt: recording ? new Date(part[0].startWall) : createdAt,
            audioTracks: result.audioTracks,
            camera,
            pip,
          });
          log(`${recording ? 'nahrávka' : 'klip'}: ${file} (${result.videoSeconds.toFixed(1)} s, ${part.length} segmentů, ${size ?? '?'}, zvuk: ${result.audioTracks.join(' + ') || 'žádný'})`);
        }
        return out;
      };

      let results = await save(plan);
      const [first, last] = edges ? await edges : [null, null];
      if (first && last && first !== last) {
        // Snímací stránka změnu nenahlásila - změřit a slepit znovu jen to, co k sobě patří.
        log(`kraje mají různé rozměry (${first} -> ${last}), ačkoli snímání nic nehlásilo - slepuji znovu`);
        for (const r of results) {
          for (const f of [r.file, r.thumb]) {
            if (!f) continue;
            try {
              unlinkSync(f);
            } catch {
              // nevadí
            }
          }
          // Vlastní složka klipu po zahozeném pokusu nezůstane ležet prázdná.
          if (settings.clipFolders) {
            try {
              if (dirname(r.file) !== outDir && readdirSync(dirname(r.file)).length === 0) rmSync(dirname(r.file), { recursive: true });
            } catch {
              // nevadí
            }
          }
        }
        plan = await measure();
        if (plan.length === 0) throw new Error('too-early');
        results = await save(plan);
      } else if (results.length === 1 && results[0].width === null && last) {
        const [w, h] = last.split('x').map(Number);
        results[0] = { ...results[0], width: w || null, height: h || null };
      }
      return results;
    } finally {
      this.building -= 1;
    }
  }

  /**
   * Slepí vybrané kousky obrazu (se zvukem hry) a k nim zvlášť nahraný
   * mikrofon do jednoho souboru - obraz se jen kopíruje, zvuk se smíchá
   * (planClip + clipMuxArgs v editPlan). Hlasitosti, posun a samostatné
   * stopy podle nastavení.
   */
  private async muxClip(
    video: Segment[],
    micAll: Segment[],
    genInfo: GenerationAudio[],
    file: string,
    isH264: boolean,
    settings: Settings,
    timeoutMs: number,
    workDir: string,
    run: { low?: boolean; progress?: (percent: number) => void; micMute?: { from: number; to: number } | null; chat?: Segment[] } = {}
  ): Promise<{ videoSeconds: number; audioTracks: AudioTrackKind[] }> {
    const gens = new Set(video.map((s) => s.generation));
    // Zvuk hry jen když ho mají všechny generace (concat potřebuje ve všech souborech stejné stopy).
    let hasSystemAudio = genInfo.length > 0 && genInfo.every((g) => g.hasAudio);
    const latency = Math.max(0, ...genInfo.map((g) => g.micLatencyMs));
    // Zvuk hry přímo z Windows (pomocník) je v proudu obrazu o kousek pozadu - v klipu se posune dopředu.
    const systemLatency = Math.max(0, ...genInfo.map((g) => g.systemLatencyMs ?? 0));
    const plan = planClip(video, micAll.filter((m) => gens.has(m.generation)), latency);
    const videoList = join(workDir, `concat-${Date.now().toString(36)}.ffconcat`);
    writeFileSync(videoList, concatScript(plan.video));
    let micList: string | null = null;
    if (plan.mic) {
      micList = join(workDir, `mic-${Date.now().toString(36)}.ffconcat`);
      writeFileSync(micList, concatScript(plan.mic));
    }
    // Přímé nahrávání: zvuk hry má vlastní kousky (jako mikrofon) - na obraz se posadí podle hodin.
    let gameList: string | null = null;
    let gameOffsetMs = 0;
    if (genInfo.some((g) => g.native)) {
      const own = genInfo.flatMap((g) => g.sysSegments ?? []).filter((m) => gens.has(m.generation));
      const game = hasSystemAudio && own.length > 0 ? planClip(video, own, systemLatency) : null;
      if (game?.mic) {
        gameList = join(workDir, `game-${Date.now().toString(36)}.ffconcat`);
        writeFileSync(gameList, concatScript(game.mic));
        gameOffsetMs = game.micOffsetMs;
      } else hasSystemAudio = false;
    }
    // Hlasový chat zvlášť: jen když v době klipu opravdu hrál (jinak by klip měl tichou stopu navíc).
    let chatList: string | null = null;
    let chatOffsetMs = 0;
    const chatSegs = (run.chat ?? []).filter((m) => gens.has(m.generation));
    if (chatSegs.length > 0 && chatPlayed(video, genInfo)) {
      const chatLatency = Math.max(0, ...genInfo.map((g) => g.chatLatencyMs ?? 0));
      const chatPlan = planClip(video, chatSegs, chatLatency);
      if (chatPlan.mic) {
        chatList = join(workDir, `chat-${Date.now().toString(36)}.ffconcat`);
        writeFileSync(chatList, concatScript(chatPlan.mic));
        chatOffsetMs = chatPlan.micOffsetMs;
      }
    }
    const input = {
      videoList,
      hasSystemAudio,
      micList,
      micOffsetMs: plan.micOffsetMs,
      systemGain: settings.systemGain,
      micGain: settings.micGain,
      audioOffsetMs: settings.audioOffsetMs,
      systemLatencyMs: systemLatency,
      separateTracks: settings.separateMicTrack,
      container: (isH264 ? 'mp4' : 'webm') as 'mp4' | 'webm',
      output: file,
      durationSeconds: plan.videoSeconds,
      micMute: run.micMute ?? null,
      chatList,
      chatOffsetMs,
      gameList,
      gameOffsetMs,
      createdAt: video.length > 0 ? new Date(Math.min(...video.map((s) => s.startWall))).toISOString() : null,
    };
    const ffOptions = { low: run.low, totalSeconds: plan.videoSeconds, progress: run.progress };
    try {
      await runFfmpeg(clipMuxArgs(input), timeoutMs, ffOptions);
    } catch (e) {
      // Mikrofon / chat to pokazil (poškozený kousek apod.)? Klip se uloží aspoň bez nich - hlavně obraz a hra.
      if (!micList && !chatList) throw e;
      log(`slepení s mikrofonem / chatem selhalo (${(e as Error).message}) - zkouším bez nich`);
      await runFfmpeg(clipMuxArgs({ ...input, micList: null, chatList: null }), timeoutMs, ffOptions);
      return { videoSeconds: plan.videoSeconds, audioTracks: clipAudioTracks(hasSystemAudio, false, false) };
    } finally {
      for (const f of [videoList, micList, chatList, gameList]) {
        if (!f) continue;
        try {
          unlinkSync(f);
        } catch {
          // nevadí
        }
      }
    }
    return { videoSeconds: plan.videoSeconds, audioTracks: clipAudioTracks(hasSystemAudio, !!micList, settings.separateMicTrack, !!chatList) };
  }

  /**
   * Kamera zvlášť: kousky kamery ze stejných generací a stejné doby jako obraz
   * se slepí (bez překódování) do souboru "<klip>.camera.webm" (H.264: .camera.mp4) vedle klipu.
   * Kde v klipu kamera začíná, říká offsetMs (jako u mikrofonu - planClip);
   * zbytek (poloha, velikost) je v knihovně a skládá se až v přehrávači /
   * při zapečení (editPlan.cameraBakeFilter).
   */
  private async muxCamera(video: Segment[], camAll: Segment[], clipFile: string, workDir: string, kind: 'camera' | 'pip' = 'camera', h264Gens: ReadonlySet<number> = new Set()): Promise<ClipResult['camera']> {
    const gens = new Set(video.map((s) => s.generation));
    const own = camAll.filter((c) => gens.has(c.generation));
    // Jeden soubor = jeden formát: kdyby se mezi generacemi změnil kodér, bere se ten poslední.
    const h264 = own.length > 0 && h264Gens.has(own[own.length - 1].generation);
    const plan = planClip(video, own.filter((c) => h264Gens.has(c.generation) === h264), 0);
    if (!plan.mic || plan.mic.length === 0) return null;
    const list = join(workDir, `cam-${Date.now().toString(36)}.ffconcat`);
    writeFileSync(list, concatScript(plan.mic));
    const file = clipFile.replace(/\.(mp4|webm)$/i, '') + (kind === 'pip' ? '.pip.webm' : h264 ? '.camera.mp4' : '.camera.webm');
    try {
      // Jen kopie (VP9 / VP8 do WebM, H.264 do MP4); délka nejvýš jako obraz (+ kousek rezervy před uříznutím offsetem).
      await runFfmpeg(
        ['-loglevel', 'error', '-fflags', '+genpts', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0:v:0', '-c:v', 'copy', '-an', '-t', (plan.videoSeconds + Math.max(0, -plan.micOffsetMs) / 1000 + 0.5).toFixed(3), file],
        60000,
        { low: true }
      );
    } finally {
      try {
        unlinkSync(list);
      } catch {
        // nevadí
      }
    }
    const size = await this.sizeOf(file).catch(() => null);
    const [w, h] = (size ?? '').split('x').map(Number);
    return { file, offsetMs: plan.micOffsetMs, width: w > 0 ? w : null, height: h > 0 ? h : null };
  }

  // ---- obnova nahrávky zápasu po pádu ---------------------------------------------

  /**
   * Popis generace na disk (gen.json): kdy začala, formát, zvuk. Podle něj
   * jde po pádu appky nebo Windows slepit rozjetou nahrávku zápasu.
   */
  private writeGenerationInfo(gen: Generation): void {
    try {
      writeFileSync(
        join(gen.dir, 'gen.json'),
        JSON.stringify({ id: gen.id, startWall: gen.startWall, mimeType: gen.mimeType, hasAudio: gen.hasAudio, hasMic: gen.hasMic, micLatencyMs: gen.micLatencyMs, systemLatencyMs: gen.systemLatencyMs, ...(gen.native ? { native: true, videoStart: gen.videoStart } : {}) })
      );
    } catch {
      // Nevadí - obnova po pádu by jen tuhle generaci vynechala.
    }
  }

  /** Značka "tady se nahrává zápas" (recording.json) ve složce zásobníku - po pádu podle ní appka ví, že má co zachraňovat. */
  private writeRecordingMarker(): void {
    const file = join(this.bufferDir, 'recording.json');
    // Rozjetá nahrávka, nebo ta, která se z téhle složky právě slepuje (po pádu uprostřed slepování se obnoví).
    const rec = this.recording ?? (this.finishing && this.finishing.dir === this.bufferDir ? this.finishing : null);
    try {
      if (rec) writeFileSync(file, JSON.stringify({ since: rec.since, game: rec.game }));
      else rmSync(file, { force: true });
    } catch {
      // Nevadí - jen by se po pádu nedalo obnovit.
    }
  }

  /** Přejmenuje složku zásobníku na <název>.recover-* (mimo úklid starých složek). */
  private setAside(dir: string): boolean {
    const target = join(app.getPath('temp'), `${this.bufferName}.recover-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    try {
      renameSync(dir, target);
      log(`rozjetá nahrávka zápasu (${dir}) odložena k obnově`);
      return true;
    } catch (e) {
      log(`rozjetou nahrávku zápasu (${dir}) nejde odložit: ${(e as Error).message.split('\n')[0]}`);
      return false;
    }
  }

  /**
   * Složky zásobníku, ve kterých zůstala rozjetá nahrávka zápasu (appka nebo
   * Windows spadly uprostřed), se místo smazání odloží. Volá se při startu
   * appky a před každým startem zásobníku. Vrací, kolik se jich teď odložilo
   * a kolik celkem čeká na obnovu.
   */
  salvageLeftovers(): { moved: number; waiting: number } {
    const temp = app.getPath('temp');
    let names: string[];
    try {
      names = readdirSync(temp);
    } catch {
      return { moved: 0, waiting: 0 };
    }
    let moved = 0;
    let waiting = 0;
    for (const name of names) {
      if (name.startsWith(`${this.bufferName}.recover-`)) {
        waiting += 1;
        continue;
      }
      if (name !== this.bufferName && !name.startsWith(`${this.bufferName}-`)) continue;
      const dir = join(temp, name);
      // Složka, do které se právě nahrává, patří běžícímu zásobníku; ze které se slepuje nahrávka, té taky.
      if (dir === this.bufferDir && this.generations.length > 0) continue;
      if (this.finishing && dir === this.finishing.dir) continue;
      if (!existsSync(join(dir, 'recording.json'))) continue;
      if (this.setAside(dir)) {
        moved += 1;
        waiting += 1;
      }
    }
    return { moved, waiting };
  }

  private recoveryRun: Promise<RecoveredRecording[]> = Promise.resolve([]);

  /**
   * Slepí odložené nahrávky zápasu (salvageLeftovers) do složky s klipy -
   * jako běžnou nahrávku, jen z toho, co stihlo zůstat na disku. Složky se
   * pak smažou (i když slepení nevyjde - jinak by se o to appka pokoušela
   * při každém startu). Běží po jednom.
   */
  recoverLeftovers(outDir: string, thumbDir: string): Promise<RecoveredRecording[]> {
    const run = this.recoveryRun.catch(() => []).then(() => this.recoverAll(outDir, thumbDir));
    this.recoveryRun = run;
    return run;
  }

  private async recoverAll(outDir: string, thumbDir: string): Promise<RecoveredRecording[]> {
    const temp = app.getPath('temp');
    let names: string[];
    try {
      names = readdirSync(temp).filter((n) => n.startsWith(`${this.bufferName}.recover-`)).sort();
    } catch {
      return [];
    }
    const out: RecoveredRecording[] = [];
    for (const name of names) {
      const dir = join(temp, name);
      try {
        out.push(...(await this.recoverDir(dir, outDir, thumbDir)));
      } catch (e) {
        log(`obnova nahrávky zápasu (${name}) selhala: ${(e as Error).message}`);
      }
      try {
        // Nejdřív značka - i kdyby složka nešla smazat celá, podruhé se už neslepí (žádné dvojí klipy).
        rmSync(join(dir, 'recording.json'), { force: true });
        rmSync(dir, { recursive: true, force: true });
      } catch (e) {
        log(`úklid po obnově (${name}): ${(e as Error).message.split('\n')[0]}`);
      }
    }
    return out;
  }

  private async recoverDir(dir: string, outDir: string, thumbDir: string): Promise<RecoveredRecording[]> {
    const marker = readJson(join(dir, 'recording.json'));
    if (!marker || typeof marker.since !== 'number') return [];
    const since = marker.since;
    const game = typeof marker.game === 'string' ? marker.game : null;
    const saved: SavedGeneration[] = [];
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return [];
    }
    for (const name of entries) {
      const m = /^gen-(\d+)$/.exec(name);
      if (!m) continue;
      const gdir = join(dir, name);
      const info = readJson(join(gdir, 'gen.json'));
      if (!info || typeof info.startWall !== 'number' || typeof info.mimeType !== 'string' || !info.mimeType) continue;
      const id = Number(m[1]);
      const startWall = info.startWall;
      const direct = info.native === true;
      if (direct && typeof info.videoStart !== 'number') continue;
      const rows = (csv: string, base = startWall): Segment[] => {
        let text = '';
        try {
          text = readFileSync(join(gdir, csv), 'utf8');
        } catch {
          return [];
        }
        return parseSegmentCsv(text)
          .map((row) => toSegment(row, id, base, gdir, join))
          .filter((seg) => existsSync(seg.file));
      };
      saved.push({
        id,
        startWall,
        mimeType: info.mimeType,
        hasAudio: !!info.hasAudio,
        hasMic: !!info.hasMic,
        micLatencyMs: Number(info.micLatencyMs) || 0,
        systemLatencyMs: Number(info.systemLatencyMs) || 0,
        video: rows('list.csv', direct ? Number(info.videoStart) : startWall),
        ...(direct ? { native: true, sysSegments: info.hasAudio ? rows('sys.csv') : [] } : {}),
        mic: info.hasMic ? rows('mic.csv') : [],
      });
    }
    const pick = recoverySegments(saved, since);
    const chosen = pick.video;
    if (chosen.length === 0 || totalSeconds(chosen) < 1) {
      log(`obnova nahrávky zápasu: v ${basename(dir)} nic k slepení`);
      return [];
    }
    // Rozměry se měří (hlášení snímací stránky po pádu nejsou) - po částech jako běžná nahrávka.
    const { runs, sizes } = await sizeRuns(chosen, [], probeSize, { maxProbes: 240 });
    const sizeOfSeg = new Map(chosen.map((s, i) => [s.file, sizes[i]]));
    const parts = recordingParts(runs).filter((p) => totalSeconds(p) >= 1);
    if (parts.length === 0) return [];
    const isH264 = /h264|avc1/i.test(pick.gens[pick.gens.length - 1].mimeType);
    mkdirSync(outDir, { recursive: true });
    const base = `${clipFileBase(new Date(since), game)} recording`;
    const out: RecoveredRecording[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const partBase = parts.length > 1 ? `${base} ${i + 1}` : base;
      const file = clipPath(outDir, partBase, isH264 ? '.mp4' : '.webm', this.deps.settings().clipFolders);
      const gens = new Set(part.map((s) => s.generation));
      const thumbJob = makeThumb(part[0].file, thumbDir, partBase);
      const result = await this.muxClip(part, pick.mic, pick.gens.filter((g) => gens.has(g.id)), file, isH264, this.deps.settings(), 30 * 60 * 1000, dir, { low: true });
      const thumb = await thumbJob;
      const [w, h] = (sizeOfSeg.get(part[part.length - 1].file) ?? '').split('x').map(Number);
      const recovered: RecoveredRecording = {
        file,
        durationSeconds: result.videoSeconds,
        width: w > 0 ? w : null,
        height: h > 0 ? h : null,
        sizeBytes: statSync(file).size,
        thumb,
        createdAt: new Date(part[part.length - 1].endWall),
        audioTracks: result.audioTracks,
        camera: null,
        since: parts.length === 1 ? since : part[0].startWall,
        game,
      };
      log(`nahrávka zápasu obnovena po pádu: ${file} (${recovered.durationSeconds.toFixed(1)} s, ${part.length} segmentů, zvuk: ${result.audioTracks.join(' + ') || 'žádný'})`);
      out.push(recovered);
    }
    return out;
  }
}

/**
 * Náhled = první snímek videa (to samé, co ukáže přehrávač), mimo složku
 * s klipy. Bere se z prvního kousku (souběžně se slepováním), s nižší prioritou.
 */
async function makeThumb(file: string, thumbDir: string, base: string): Promise<string | null> {
  try {
    mkdirSync(thumbDir, { recursive: true });
    const thumb = uniquePath(thumbDir, base, '.jpg');
    await runFfmpeg(['-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', thumb], 30000, { low: true });
    return thumb;
  } catch {
    return null;
  }
}

/** Rozměry souboru ("1920x1080") změřené ffmpeg; null = nejde zjistit. */
async function probeSize(file: string): Promise<string | null> {
  const info = await probe(file).catch(() => null);
  return info && info.width && info.height ? `${info.width}x${info.height}` : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readJson(file: string): Record<string, any> | null {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/** Volné místo na disku, kde leží složka (Node statfs); když to nejde zjistit, "dost". */
function freeBytes(dir: string): number {
  try {
    const st = statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Kam klip uložit. Se složkami (základ): každý klip má vlastní složku pojmenovanou jako on -
 * klip, kamera zvlášť i druhá obrazovka leží pohromadě. Bez nich všechno vedle sebe jako dřív.
 */
export function clipPath(outDir: string, base: string, ext: string, folders: boolean): string {
  if (!folders) return uniquePath(outDir, base, ext);
  // Windows nesnese složku končící tečkou nebo mezerou.
  const name = base.replace(/[. ]+$/, '') || 'clip';
  let dir = join(outDir, name);
  for (let n = 2; existsSyncSafe(dir); n++) dir = join(outDir, `${name} (${n})`);
  mkdirSync(dir, { recursive: true });
  return join(dir, base + ext);
}

function uniquePath(dir: string, base: string, ext: string): string {
  let candidate = join(dir, base + ext);
  let n = 2;
  while (existsSyncSafe(candidate)) {
    candidate = join(dir, `${base} (${n})${ext}`);
    n += 1;
  }
  return candidate;
}

function existsSyncSafe(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}
