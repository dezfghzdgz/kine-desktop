import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { engineVendor, gpuVendors, nativeBlock, nativeSize, wantsNative, type GpuVendor, type NativeInput, type NativeMode } from '../shared/nativeVideo';
import { NATIVE_TEST, nativeWorks } from './nativeVideo';
import { constants as osConstants, cpus, homedir, release, setPriority, totalmem } from 'node:os';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { basename, dirname, extname, join } from 'node:path';
import {
  BrowserWindow,
  ClipboardItem,
  Menu,
  Tray,
  WebContentsView,
  app,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  net,
  powerMonitor,
  screen,
  session,
  shell,
  safeStorage,
  systemPreferences,
  utilityProcess,
} from 'electron';
import {
  CATEGORY_KEYS,
  TRASH_DAYS,
  VISIBILITIES,
  type AppNotice,
  type AudioLevels,
  type CaptureEvent,
  type CaptureSourceInfo,
  type CaptureSourceOption,
  type LiveSceneDef,
  type PreviewKind,
  type Clip,
  type ClipCamera,
  type ClipCameraStatus,
  type ClipPip,
  type FrameStyle,
  type SceneFrame,
  type DisplayInfo,
  type LiveAfterStream,
  type LiveQuality,
  type LiveScene,
  type LiveStatus,
  type ResourceUsage,
  type SceneCamera,
  type Settings,
  type SmartAppControlState,
  type Status,
  type UpdateIssue,
  type UploadRequest,
  type Visibility,
} from '../shared/types';
import { GB, storageCleanupPlan } from '../shared/storage';
import { pickScreenSource } from '../shared/displayPick';
import { composeScene, effectiveSource, findScene, mainSource, nextSceneId, pickWindowSource, sourceKey, type CaptureSourceRef } from '../shared/scenes';
import { CAMERA_WIDTH_MAX, CAMERA_WIDTH_MIN, PIP_WIDTH_MAX, PIP_WIDTH_MIN, cameraRect } from '../shared/liveLayout';
import { chaptersText, markerChapters, parseHashtags } from '../shared/upload';
import { hexToRgbTriplet } from '../shared/plan';
import { makeT, type Key } from '../shared/i18n';
import { hotkeyLabel } from '../shared/hotkeys';
import { clipFileBase, defaultClipTitle, formatBytes, safeFilePart } from '../shared/clipNaming';
import { DISCORD_FILE_MAX_BYTES, LIVE_PANEL_IDS, audioRates, isDiskLow, musicLibraryAdd } from '../shared/settingsSchema';
import { setAudioRates, sanitizeTrackGains } from './editPlan';
import { clipsPlusActive, maxClipSecondsFor } from '../shared/plan';
import { kineAppHeader, withKineHeader } from '../shared/kineClient';
import { redactStreamKeys } from '../shared/redact';
import { maskEmail } from '../shared/username';
import { isKineSite, isKineUrl as kineUrlMatches, isWebFrameUrl, kineWebPermission, isAppPageUrl, isWebPageUrl } from '../shared/webGuard';
import { isPathInside } from './safePath';
import { performanceProfile } from '../shared/performance';
import { initLog, log, logDir, tailLog } from './log';
import { IS_STORE, storeAppsFolderTarget } from './store';
import { SettingsStore } from './settings';
import { ClipLibrary } from './clips';
import { CaptureManager } from './capture';
import { VoiceCommands, type VoicePhrase } from './voice';
import type { VoiceCommandId } from '../shared/voice';
import { GameWatcher, type DetectedGame } from './games';
import { GameEvents } from './gameEvents';
import { KNOWN_GAMES } from './gamesParse';
import { Auth } from './auth';
import { checkSiteMove } from './siteMove';
import { createKineApi, KineApiError, type CloudSound, type KineApi, type GifHit } from './kineApi';
import { UPLOAD_ERROR_LINK, UPLOAD_ERROR_LOGIN, Uploader } from './uploader';
import { Toast, type ToastHandle, type ToastOptions } from './toast';
import {
  checkForUpdates,
  downloadUpdateNow,
  initUpdater,
  installUpdateNow,
  installerResultFile,
  onGameEnded as updaterGameEnded,
  onUpdateProgress,
  requireUpdateSoon,
  smartAppControlState,
  takeUpdateOutcome,
  updateProgress,
} from './updater';
import { runTestDriver } from './testDriver';
import { WinHelper } from './winHelper';
import { ElevatedHotkeys } from './elevatedHotkeys';
import { closeUpdateSplash, showUpdateSplash, takeSplashLog } from './updateSplash';
import { MOMENTS_SAMPLE_RATE, peakBuckets, MOTION_FPS, MOTION_H, MOTION_W, audioMoments, momentsLine, snapFxToMoments, stillRanges, motionLevels, type AudioMoments } from '../shared/aiMoments';
import { NativeLoopback, type AudioOutputDevice } from './audioLoopback';
import { chatAppRunning, wantChatAudio } from '../shared/chatApps';
import { AngleEditor, type AngleInfo } from './angleEditor';
import { ANGLES_MAX, angleExportArgs, defaultRange, normalizeCuts, type AngleInput, type AngleProject } from '../shared/angles';
import { ClipCompressor } from './compress';
import { compressSummary, COMPRESS_LEVELS, type CompressLevel } from '../shared/compress';
import { decodeAudioMono, decodeGrayFrames, exportSocial, extractFrame, finalMix, renderSfx, makeGif, makeThumbnail, mergeClips, renderCard, renderFreeze, trimClip } from './edit';
import { dressMontage, hitsOnBeats, montageCuts } from '../shared/aiMontage';
import { AI_CRAFT_PROMPT, directCuts } from '../shared/aiDirector';
import { dressStory, dressWords, keepWords, rebeatWords, storyCuts } from '../shared/aiWords';
import { AI_MUSIC_EXTENSIONS, CLOUD_SOUND_TYPES, MUSIC_SAMPLE_RATE, accentDrop, analyzeMusic, fitToBeats, musicSummary, sanitizeAiMusic, type AiMusic, type MusicInfo } from '../shared/aiMusic';
import { ffmpegHasFilter, ffmpegPath, probe, runFfmpeg, spawnFfmpeg } from './ffmpeg';
import { SpeechEngine } from './speech';
import { keysFrom } from '../shared/grade';
import { learnTaste, applyTaste, tasteText } from '../shared/aiTaste';
import { localShorts, shortsBrief, shortsCount, tidyShorts } from '../shared/aiShorts';
import { isHook, tidyYoutube, youtubeBrief, youtubeChapters } from '../shared/aiYoutube';
import { bannersText, goodEvent, readScreen, screenRanges, type ScreenFrame, type ScreenRead } from '../shared/screenText';
import { EVENTS_KEEP_MS, bigEvent, clipEvents, eventLabel, eventsText, shiftEvents, withEvents, type ClipEvent, type GameMoment } from '../shared/aiEvents';
import { AiDraftStore } from './aiDrafts';
import { calmEffects, keepSpeech, speechCost, spokenLines } from '../shared/aiSpeech';
import { SubtitleStore } from './subtitleStore';
import { AI_FRAME_SHARP_SIDE, AI_SHARP_BUDGET, AI_SHARP_MAX_CHARS, mergeFrames, sharpFrameTimes, dedupeCuts, overlapNotes, snapFxToEvents, type ClipSpan, AI_MAX_CLIPS, aiInstructionsOf, AI_MAX_INSTRUCTIONS, AI_TARGET_MAX, aiReviseBrief, aiLinesFromDoc, aiOwnPrompt, aiTargetOf, aiPrompt, localPlan, parseAiAnswer, sanitizeAiPlan, planFromAi, applySubFixes, type AiNeed, type AiClipInfo, type AiPlan, aiWatermarkBox, AI_FEEDBACK_REASONS, AI_FRAME_BUDGET, AI_FRAME_LONG_SIDE, AI_SAMPLE_MAX_VIDEO_BYTES, AI_SAMPLE_MAX_VIDEO_SECONDS, fitFrames, framePlan, splitJpegStream, type KineAiState } from '../shared/aiEdit';
import { buildSubtitleDoc, speechLanguageOf, speechTracksFor, type SpeechOutMessage } from '../shared/speech';
import { AI_PROVIDERS, AI_PROVIDER_IDS, aiEndpoints, aiJudgePrompt, aiModelsFrom, aiModelsHeaders, aiProviderAnswer, aiProviderOf, aiProviderRequest, aiWatchPrompt, sanitizeAiRef, type AiModelInfo, type AiPart, type AiProviderId, type AiRef, type AiThinking } from '../shared/aiProviders';
import { moveTransition, styleBrief, wordTitles, AI_XFADE, cutSegments, cutTimeOut, lookForRange, shiftCutStart, aiStyleOf, cutOutputSeconds, fxTitle, sanitizeCutFx, soloTransition, xfadeSeconds, sceneArtKey, sceneOverlayBox, sfxSource, sfxStart, SFX_SOURCES, AI_SFX, AI_INSERT_EXTENSIONS, type AiSfx, type AiSceneFx, type AiLook } from '../shared/aiEffects';
import { PRO_MAX_CHUNK_BYTES, PRO_PROXY, PRO_PROXY_SMALL, buildProSubtitleDoc, mergeProWatch, proChunks, proWatchFrom, type ProSpeaker, type ProWatch } from '../shared/kinePro';
import { DEFAULT_SUB_STYLE, SUB_ENGINE, SUB_ENGINE_ACCURATE, SUB_ENGINE_GEMINI, buildAss, sanitizeSubStyle, sanitizeSubtitleDoc, shiftSubtitleDoc, subtitlesOutdated, unifyVoiceColors, type SubtitleDoc } from '../shared/subtitles';
import { LiveController } from './live';
import { LIVE_QUALITIES, cleanLiveError, liveElapsed, liveErrorTextKey, looksLikeLiveThumbnail } from '../shared/live';
import { GIF_MAX_SECONDS, OVERLAY_MAX, SOCIAL_CORNERS, choiceSources, defaultSocialCorner, normalizeOverlays, normalizeSpeed, shiftMarkers, type AudioChoice, type CameraBake, type FrameBake, type OverlayItem, type PipBake, type SocialCorner, type SocialTarget, type TextPosition, importPlan } from './editPlan';
import { APP_USER_MODEL_IDS, PRODUCT_NAMES, detectVariant, modeForVariant, siblingExe } from './variant';
import { brandIcon, trayIcon, brandIcoFile } from './icon';
import { HotkeyManager, type HotkeyId, type HotkeyReason } from './hotkeys';

/**
 * Kine do PC - hlavní proces.
 *
 * Appka žije v liště u hodin. Hlídá, jestli běží hra (games.ts, na
 * Windows s pomocníkem winHelper.ts, který ví, které okno je v popředí);
 * když ano, drží posledních N sekund obrazu (capture.ts). Zkratka
 * (hotkeys.ts) uloží klip (clips.ts), po hře se klipy nabídnou k nahrání
 * nebo nahrají samy (uploader.ts) - ale nikdy během hraní.
 *
 * Dvě appky ze stejného kódu (variant.ts): "Kine" (Kine do PC - v okně
 * je první záložka "Kine", web Kine vložený jako WebContentsView, klipy
 * a nastavení hned vedle) a "Kine Clipper" (jen klipovač: okno s klipy
 * a nastavením, Kine se otvírá v prohlížeči).
 */

const PRELOAD = join(__dirname, '..', 'preload', 'preload.js');
const RENDERER_DIR = join(__dirname, '..', 'renderer');

/** Mimo archiv asar (asarUnpack): soubory, které čte proces hlasových povelů přímo z disku. */
function unpacked(path: string): string {
  return path.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

/** Model hlasových povelů (build/voice). */
function voiceModelDir(): string {
  return unpacked(join(app.getAppPath(), 'build', 'voice'));
}

/** Balíček sherpa-onnx (WebAssembly) pro hlasové povely. */
function voiceWasmDir(): string {
  try {
    return unpacked(dirname(require.resolve('sherpa-onnx/package.json')));
  } catch {
    return unpacked(join(app.getAppPath(), 'node_modules', 'sherpa-onnx'));
  }
}
/** Balíček sherpa-onnx-node (nativní knihovna pro titulky) - musí ležet mimo archiv asar. */
function speechNativeDir(): string {
  try {
    return unpacked(dirname(require.resolve('sherpa-onnx-node/package.json')));
  } catch {
    return unpacked(join(app.getAppPath(), 'node_modules', 'sherpa-onnx-node'));
  }
}

/** Písmo titulků vypálených do klipu (když v systému není, vykreslení vezme nejbližší). */
function subtitleFont(): string {
  return process.platform === 'win32' ? 'Segoe UI' : process.platform === 'darwin' ? 'Helvetica Neue' : 'DejaVu Sans';
}
/** Která ze dvou appek běží (Kine do PC / Kine Clipper) - viz variant.ts. */
const VARIANT = detectVariant();
const PRODUCT = PRODUCT_NAMES[VARIANT];
/**
 * Samočinná zkouška (KINE_TEST, tests/e2e.sh) - jen při vývoji. Zabalená appka
 * zkušební proměnné nebere (pojistky Electronu zavírají spouštění cizího kódu
 * přes prostředí - proměnná by to zase otevřela).
 */
const TEST_MODE = !app.isPackaged && !!process.env.KINE_TEST;
/** Relace webu Kine v appce (záložka Kine, chat vysílání): trvalé přihlášení a vlastní pravidla oprávnění. */
const KINE_WEB_PARTITION = 'persist:kine-web';
/** Co appka pustí do přehrávače systému (clips:open) - jen video ze složky s klipy. */
const CLIP_VIDEO_EXT = /\.(?:mp4|webm|mkv|mov|m4v)$/i;

/**
 * Cesta do pole Exec v souboru .desktop (Linux): v uvozovkách, se zpětným
 * lomítkem před ", `, $ a \ - a protože se napřed uplatní obecné escapování
 * řetězce, je literální zpětné lomítko čtyřnásobné (Desktop Entry Specification).
 */
function desktopExecQuote(path: string): string {
  return '"' + path.replace(/\\/g, '\\\\\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`') + '"';
}

/** Úprava klipu z okna (přehrávač): výběr, zvuk, formát, rychlost, text. */
type TrimIpcRequest = {
  start: number;
  end: number;
  mute: boolean;
  mode: 'new' | 'replace';
  vertical?: 'left' | 'center' | 'right' | 'blur';
  /** Vlastní poloha výřezu na výšku (0-1). */
  cropPos?: number | null;
  audio?: string;
  /** Hlasitost jednotlivých stop z editoru (hra, mikrofon, chat). */
  trackGains?: unknown;
  speed?: number;
  /** Hlasitost výsledku (1 = beze změny, 0-2) a roztmívačka / zatmívačka. */
  volume?: number;
  fadeIn?: boolean;
  fadeOut?: boolean;
  /** Vyčistit zvuk: ubrat šum / srovnat hlasitost. */
  denoise?: boolean;
  leveling?: boolean;
  /** Efekty z karty Efekty (vzhled, najetí, údery v čase klipu). */
  look?: unknown;
  /** Titulky k vypálení (dokument z editoru titulků); null / nic = bez titulků. */
  subtitles?: unknown;
  /** Text přes video jako PNG (nakreslené oknem) a kde leží (starší okno). */
  text?: { png: Uint8Array | ArrayBuffer; position: TextPosition } | null;
  /**
   * Překryvy kdekoli v obraze: text jako PNG (okno ho nakreslí), obrázek nebo GIF
   * jako soubor vybraný dialogem (clips:pickOverlayImage). Poloha a šířka jsou
   * zlomky výsledného obrazu, časy v sekundách výsledku (editPlan.OverlayItem).
   */
  overlays?: { kind: 'text' | 'image' | 'gif' | 'hide'; /** Skrytí místa: jak a výška (podíl obrazu). */ hide?: 'blur' | 'pixel' | 'black'; h?: number; png?: Uint8Array | ArrayBuffer; file?: string; cx: number; cy: number; w: number; from?: number | null; to?: number | null }[] | null;
};
/** Export na sítě z okna (přehrávač): kam, výřez, úsek, vodoznak a závěrečná karta jako PNG (nakreslí okno). */
type SocialExportIpcRequest = {
  target: SocialTarget;
  crop?: 'left' | 'center' | 'right' | 'blur';
  start?: number;
  end?: number;
  watermark?: { png: Uint8Array | ArrayBuffer; corner?: SocialCorner } | null;
  outro?: { png: Uint8Array | ArrayBuffer } | null;
  /** Vlastní poloha výřezu na výšku (0-1). */
  cropPos?: number | null;
  /** Na výšku: kamera a obraz v obraze rozmístěné hráčem (podíl výsledného obrazu); null = vrstva v exportu nebude. */
  layout?: { camera?: SocialLayerPos | null; pip?: SocialLayerPos | null } | null;
};
type SocialLayerPos = { x: number; y: number; w: number };
/** Zkušební klip z průvodce: kolik vteřin se čeká (hráč mluví) a jak dlouhý klip z toho je. */
const TEST_CLIP_WAIT = 6;
const TEST_CLIP_SECONDS = 8;
const ICON_PNG = join(app.getAppPath(), 'build', VARIANT === 'clipper' ? 'icon-clipper.png' : 'icon.png');
/** Volné místo na disku, kde leží složka; když to nejde zjistit, -1. */
/** Linux: běží plocha na Waylandu? (snímání obrazovky i zkratky tam jdou přes portál systému) */
function isWayland(): boolean {
  return process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || (!!process.env.WAYLAND_DISPLAY && process.env.XDG_SESSION_TYPE !== 'x11'));
}

/** Linux: relace, plocha a způsob spuštění - do protokolu a diagnostiky (žádné osobní údaje). */
function linuxSessionInfo(): string {
  const env = process.env;
  return `session ${env.XDG_SESSION_TYPE || '?'}${isWayland() ? ' (wayland)' : ''} · desktop ${env.XDG_CURRENT_DESKTOP || '?'} · ${env.APPIMAGE ? 'AppImage' : 'deb/other'} · sandbox ${process.argv.includes('--no-sandbox') ? 'off' : 'on'}`;
}

/** Obsah zástupce (.desktop) pro AppImage: spouští soubor AppImage a hlásí se k odkazům kine://. */
export function appImageDesktopEntry(name: string, appImage: string, wmClass: string, icon: string | null): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${name}`,
    `Exec=${desktopExecQuote(appImage)} %U`,
    ...(icon ? [`Icon=${icon}`] : []),
    'Terminal=false',
    'Categories=AudioVideo;',
    `StartupWMClass=${wmClass}`,
    'MimeType=x-scheme-handler/kine;',
    '',
  ].join('\n');
}

/**
 * Linux + AppImage: zástupce v ~/.local/share/applications a přihlášení k odkazům kine://
 * (xdg-mime). Píše se jen když se změnil (jiná cesta k AppImage po stažení nové verze).
 * Nic z toho není nutné k běhu - chyba se jen zapíše do deníku.
 */
function registerLinuxAppImage(): void {
  const appImage = process.env.APPIMAGE;
  if (process.platform !== 'linux' || !appImage || !app.isPackaged) return;
  try {
    const id = VARIANT === 'clipper' ? 'kine-clipper' : 'kine';
    const dir = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'applications');
    const file = join(dir, `${id}-appimage.desktop`);
    // Ikona: kopie do složky s daty appky (uvnitř AppImage je jen po dobu běhu).
    let icon: string | null = null;
    try {
      const src = join(process.resourcesPath, 'app.asar', 'build', VARIANT === 'clipper' ? 'icon-clipper.png' : 'icon.png');
      const target = join(app.getPath('userData'), 'icon.png');
      writeFileSync(target, readFileSync(src));
      icon = target;
    } catch {
      // bez ikony - zástupce funguje i tak
    }
    const entry = appImageDesktopEntry(PRODUCT, appImage, id, icon);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file) || readFileSync(file, 'utf8') !== entry) writeFileSync(file, entry);
    const run = (cmd: string, args: string[]) => {
      try {
        const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
        child.on('error', () => undefined);
        child.unref();
      } catch {
        // nástroj v systému není
      }
    };
    run('xdg-mime', ['default', `${id}-appimage.desktop`, 'x-scheme-handler/kine']);
    run('update-desktop-database', [dir]);
  } catch (e) {
    log(`linux: zástupce pro AppImage se nepodařilo založit (${String((e as Error).message).slice(0, 160)})`);
  }
}

function freeDiskBytes(dir: string): number {
  try {
    const st = statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return -1;
  }
}

/**
 * Požadavky na nahrání z oken: nevěří se ničemu, každé pole se očistí
 * (viditelnost jen známá, hashtagy přes parseHashtags, texty ořezané).
 */
function sanitizeUploadRequests(raw: unknown, settings: Settings): UploadRequest[] {
  if (!Array.isArray(raw)) return [];
  const out: UploadRequest[] = [];
  for (const item of raw) {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r.clipId !== 'string') continue;
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const flag = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
    const category = typeof r.category === 'string' && (CATEGORY_KEYS as readonly string[]).includes(r.category) ? r.category : undefined;
    const language = typeof r.language === 'string' && /^[a-z]{2}(-[a-z]{2})?$/i.test(r.language) ? r.language.toLowerCase() : undefined;
    out.push({
      clipId: r.clipId,
      visibility: (VISIBILITIES as readonly string[]).includes(r.visibility as string) ? (r.visibility as Visibility) : settings.visibility,
      title: str(r.title, 150),
      description: str(r.description, 5000),
      hashtags: Array.isArray(r.hashtags) ? parseHashtags(r.hashtags.filter((x) => typeof x === 'string').join(' ')) : undefined,
      category,
      language,
      madeForKids: flag(r.madeForKids),
      hasPaidPromotion: flag(r.hasPaidPromotion),
      isAiGenerated: flag(r.isAiGenerated),
      thumbnail: flag(r.thumbnail),
      copyLink: r.copyLink === true ? true : undefined,
      collaborators: sanitizeCollaborators(r.collaborators),
    });
  }
  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Spolutvůrci z okna: jen platné id + přezdívka, bez dvojic, nejvýš 3 (na videu jsou nejvýš 4 lidi). */
function sanitizeCollaborators(raw: unknown): { id: string; username: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { id: string; username: string }[] = [];
  for (const item of raw) {
    const c = item as { id?: unknown; username?: unknown } | null;
    if (!c || typeof c.id !== 'string' || !UUID_RE.test(c.id) || typeof c.username !== 'string') continue;
    if (out.some((x) => x.id === c.id)) continue;
    out.push({ id: c.id.toLowerCase(), username: c.username.trim().slice(0, 40) });
    if (out.length >= 3) break;
  }
  return out.length > 0 ? out : undefined;
}

/** Dialog "vybrat klip kamaráda" - jen videa. */
function angleDialog(title: string): Electron.OpenDialogOptions {
  return { title, properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'webm', 'mkv', 'mov', 'm4v', 'avi'] }] };
}

function mimeFor(file: string): string {
  const ext = extname(file).toLowerCase();
  return ext === '.gif' ? 'image/gif' : ext === '.webm' ? 'video/webm' : ext === '.mp4' ? 'video/mp4' : 'application/octet-stream';
}

// Neošetřená chyba v hlavním procesu: Electron by jinak ukázal okno s chybou - uprostřed hry
// by hráče vyhodil na plochu. Zapíše se do protokolu a appka jede dál (stejná chyba dokola
// nejvýš jednou za minutu, ať protokol nezahltí).
const crashSeen = new Map<string, number>();
function logCrash(kind: string, error: unknown): void {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
  const key = `${kind}:${text.slice(0, 200)}`;
  const now = Date.now();
  if (now - (crashSeen.get(key) ?? 0) < 60000) return;
  if (crashSeen.size > 200) crashSeen.clear();
  crashSeen.set(key, now);
  log(`${kind}: ${text.slice(0, 2000)}`);
}
process.on('uncaughtException', (e) => logCrash('neošetřená chyba', e));
process.on('unhandledRejection', (reason) => logCrash('neošetřený slib', reason));

// Okna appky (stránky ze souboru, mají přístup k IPC) nikdy nikam nepřecházejí: odkaz nebo
// soubor přetažený do okna by jinak načetl cizí stránku do okna s plným přístupem k appce.
// Nová okna si povolí jen ta okna, která si to sama nastaví (odkazy do prohlížeče).
// Web Kine v appce má vlastní relaci a vlastní pravidla (guardNavigation).
app.on('web-contents-created', (_e, wc) => {
  if (wc.session !== session.defaultSession) return;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => {
    e.preventDefault();
    log(`okno appky: přechod jinam zastaven (${e.url.slice(0, 80)})`);
  });
});

// Pro zkoušky: vlastní složka s daty, ať se nesahá na skutečné nastavení (jen při vývoji).
if (!app.isPackaged && process.env.KINE_USER_DATA) app.setPath('userData', process.env.KINE_USER_DATA);

// Jedna instance: druhé spuštění jen předá argumenty (kine:// odkaz) té první a skončí.
// PRIMARY hlídá, že se v něm appka vůbec nerozjede: dřív druhé spuštění (dvojklik na ikonu,
// když appka běží u hodin; dva záznamy "po spuštění" ve Windows) stihlo před koncem kus
// startu - zkusilo si vzít zkratky, přepsat skript pomocníka a sáhnout na uložené přihlášení
// i dočasné soubory běžící appky.
const PRIMARY = app.requestSingleInstanceLock();
if (!PRIMARY) app.quit();

// Verze ze Store: kine:// registruje balíček (AppxManifest), zápis do registru by nefungoval.
if (!IS_STORE && !app.isDefaultProtocolClient('kine')) {
  app.setAsDefaultProtocolClient('kine');
}
// Linux, AppImage: soubor AppImage se do systému neinstaluje, takže odkazy kine://… (návrat
// z přihlášení v prohlížeči) nemá kdo otevřít - plocha hlásí "Could not read file kine://link…"
// nebo "launching executables is not allowed". Appka si proto sama založí zástupce v nabídce
// aplikací uživatele, který na kine:// odpovídá (viz registerLinuxAppImage).
if (PRIMARY) registerLinuxAppImage();

/** Kdo "zhlédne" kousek videa (Kine AI Pro na serveru, nebo vlastní AI hráče): vrací poznámky jako cizí data. */
type ProWatcher = (body: { language: string | null; title: string; game: string | null; offset: number; seconds: number; index: number; total: number; speakers: { id: string; kind: string; description: string }[]; video: string }, signal: AbortSignal) => Promise<unknown>;


/**
 * Kód chyby od serveru Kine AI pro okno: kód ze serveru, a když ho odpověď nemá - Vercel funkci
 * ukončil po čase (504) nebo appka nedočkala - "ai-timeout"; jinak HTTP stav.
 */
function kineErrorCode(e: KineApiError): string {
  if (e.code) return e.code;
  if (e.status === 504 || e.status === 408) return 'ai-timeout';
  if (e.status === 429 || e.status === 503) return 'ai-busy';
  return String(e.status);
}

/** Čtení nápisů z obrazu: verze výsledku uloženého u klipu a nejdelší čas na jeden klip. */
const SCREEN_VERSION = 1;
const SCREEN_BUDGET_MS = 90_000;

class KineApp {
  settings!: SettingsStore;
  library!: ClipLibrary;
  /** Zmenšování klipů na pozadí (Klipy -> úložiště). */
  compressor!: ClipCompressor;
  /** Klip otevřený v přehrávači (okno drží soubor) - zmenšování ho přeskočí. */
  private playerClipId: string | null = null;
  capture!: CaptureManager;
  /** Hlasové povely ("Kine, clip that") - rozpoznávání v počítači z mikrofonu hráče. */
  voice!: VoiceCommands;
  speech!: SpeechEngine;
  subs!: SubtitleStore;
  private aiDrafts!: AiDraftStore;
  /** Živé vysílání z appky na Kine (tlačítko Vysílat). */
  live!: LiveController;
  private kineApi!: KineApi;
  /** fetch na Kine s hlavičkou appky (X-Kine-App - src/shared/kineClient.ts). */
  private kineFetch: typeof fetch = fetch;
  /** Kdy naposledy Kine řekla "appka je moc stará" (hlášení a kontrola aktualizace jednou za hodinu). */
  private updateRequiredAt = 0;
  /** Obrázky / GIFy vybrané dialogem pro překryvy v úpravách klipu (jen ty smí do ffmpeg). */
  private overlayFiles = new Set<string>();
  /** Okno s chatem vlastního vysílání (Twitch "popout chat"). */
  private chatWindow: BrowserWindow | null = null;
  /** Zásobník rozjelo až vysílání (nebyla hra / ruční režim) - po konci vysílání se zase vypne. */
  private liveStartedCapture = false;
  games!: GameWatcher;
  gameEvents!: GameEvents;
  /** Události ze hry za posledních pár minut (uloží se ke klipu, do kterého padnou). */
  private gameMoments: GameMoment[] = [];
  /** Má ikona u hodin právě červenou tečku (nahrávání)? Ať se obrázek nemění při každém rebuildTray. */
  private trayDotShown = false;
  /** Výchozí výstup zvuku se změnil během nahrávání zápasu - po uložení nahrávky se snímání rozjede znovu. */
  private restartAfterRecording = false;
  /** Klipy, jejichž odkaz se po nahrání zkopíruje do schránky (tlačítko „Odkaz“ během nahrávání). */
  private copyLinkOnDone = new Set<string>();
  /** Víc úhlů: co smí okno použít jako úhel, sladění, stažení klipu kamaráda z Kine. */
  angles!: AngleEditor;
  /** Kdy se naposledy hlásilo ticho zvuku hry (jednou za start zásobníku stačí). */
  private silenceWarnedFor: number | null = null;
  private lastAudioRestart = 0;
  auth!: Auth;
  uploader!: Uploader;
  toast!: Toast;
  helper: WinHelper | null = null;
  /** Hlídač zkratek pro hry spuštěné jako správce (elevatedHotkeys.ts). */
  elevated: ElevatedHotkeys | null = null;
  /** Zvuk hry přímo z Windows (WASAPI loopback přes pomocníka) - jen když ho Chromium otevřít nejde. */
  loopback: NativeLoopback | null = null;
  /** Hlasový chat (Discord…) z jiného výstupu než výchozího - druhý pomocník v režimu "chat". */
  chatLoopback: NativeLoopback | null = null;
  /** Výstupy Windows pro výběr zvuku hry (pomocník v režimu "list") - chvíli se pamatují. */
  private audioOutputs: { at: number; list: AudioOutputDevice[]; job: Promise<AudioOutputDevice[]> | null } = { at: 0, list: [], job: null };
  /** Běží hlasový chat? null = seznam procesů ještě nepřišel (nebo nejde zjistit). */
  private chatRunning: boolean | null = null;
  private chatAudioState: 'on' | 'idle' | null = null;
  private audioRestartTimer: NodeJS.Timeout | null = null;
  hotkeys!: HotkeyManager;
  tray: Tray | null = null;
  settingsWindow: BrowserWindow | null = null;
  reviewWindow: BrowserWindow | null = null;
  /** Web Kine vložený do hlavního okna (režim "Kine + klipy"). */
  kineView: WebContentsView | null = null;
  kineViewShown = false;
  /** Stránka chce web vidět (záložka Kine) - i když se zrovna nenačetl. */
  kineViewWanted = false;
  /** Web se nenačetl (bez internetu) - pod ním zůstane náš text s tlačítkem Obnovit. */
  kineViewFailed = false;
  pendingKinePath: string | null = null;
  /** Srovnávání přihlášení appka <-> web v okně (jen jedno naráz, s odstupem po neúspěchu). */
  loginSyncBusy = false;
  loginSyncNextAt = 0;
  /** Kdo byl naposledy přihlášený ve webu v okně (id uživatele) - podle toho se pozná odhlášení nebo změna účtu. */
  lastWebUser: string | null | undefined = undefined;
  /** Aktuální "hraní": všechny klipy z něj se po hře nabídnou naráz. */
  sessionId = randomUUID();
  paused = false;
  browserLoginWaiting = false;
  clipChain: Promise<unknown> = Promise.resolve();
  warnedOnce = new Set<string>();
  /** Kdy appka naběhla - prvních pár desítek sekund se nic nehlásí okénkem (jen v okně). */
  private readonly startedAt = Date.now();
  /** Tichá upozornění v okně (postranní panel) místo okének a systémových oznámení. */
  private notices: AppNotice[] = [];
  /** Poslední aktualizace neprošla (O appce řekne proč) - do zavření hráčem. */
  private updateIssue: UpdateIssue | null = null;
  /** Smart App Control ve Windows 11 (zjišťuje se po startu a před aktualizací). */
  private smartAppControl: SmartAppControlState | null = null;
  /** Nahrávka zápasu se ukládá - další stisk / konec hry počká na totéž uložení (žádné dvojí soubory). */
  private finishingRecording: Promise<Clip | null> | null = null;
  private storageLimitTimer: NodeJS.Timeout | null = null;
  private hotkeyCheckTimer: NodeJS.Timeout | null = null;
  /** Kolik klipů se právě ukládá (stisk -> soubor). */
  private clipsSaving = 0;
  /** Režim "pořád" s volbou "počkat na první hru": snímání se rozjede až s první hrou. */
  private waitingForFirstGame = false;
  /** Obrazovka "Hned jsem zpět" a ztlumený mikrofon ve vysílání (jen za běhu, neukládá se). */
  private liveBrb = false;
  private liveMicMuted = false;
  /**
   * Na čem snímání právě běží: co se chtělo (klíč zdroje), skutečný zdroj
   * z desktopCapturer a popis pro okno. null = snímání neběží.
   */
  private sourceState: { wantedKey: string; ref: CaptureSourceRef; actualId: string; info: CaptureSourceInfo } | null = null;
  private sourceApplying: Promise<void> = Promise.resolve();
  /** Chtěná aplikace není otevřená: každých 5 s se zkusí znovu (nahrává se zatím monitor). */
  private sourceRetryTimer: ReturnType<typeof setInterval> | null = null;
  /** Snímací stránka nový zdroj otevřít nemohla (nahrává dál starý). */
  private sourceSwitchFailed = false;
  /** Náhled v okně appky: co okno chce vidět. */
  private previewWant: PreviewKind | null = null;
  /** Na baterii se snímá úsporně - zjišťuje se při startu snímání. */
  private batterySaving = false;

  /** Kine do PC ('full') nebo Kine Clipper ('clipper'). */
  readonly variant = VARIANT;

  t(key: Key, vars?: Record<string, string | number>): string {
    return makeT(this.settings.get().lang)(key, vars);
  }

  /** Má hráč Klipy Plus (automatické nahrávání, dlouhé klipy)? Bez přihlášení ne, po konci předplatného ne. */
  hasClipsPlus(): boolean {
    return clipsPlusActive(this.auth.current());
  }

  /** Co se má stát po hře - "auto" je jen v Klipy Plus, jinak se chová jako "review". */
  effectiveAfterGame(): Settings['afterGame'] {
    const wanted = this.settings.get().afterGame;
    return wanted === 'auto' && !this.hasClipsPlus() ? 'review' : wanted;
  }

  /** Kolik výkonu smí appka brát - intervaly hlídání apod. (shared/performance.ts). */
  profile() {
    return performanceProfile(this.settings.get().performance);
  }

  /** Pomocník pro Windows dostane časování podle nastavení výkonu (změna = restart skriptu). */
  private applyHelperTiming(): void {
    const p = this.profile();
    this.helper?.setTiming({ fastMs: p.helperFastMs, foregroundMs: p.helperForegroundMs, processesS: p.helperProcessesS });
  }

  /** Délka klipu podle nastavení, oříznutá stropem plánu (zdarma 60 s). */
  effectiveClipSeconds(): number {
    return Math.min(this.settings.get().clipSeconds, maxClipSecondsFor(this.auth.current()));
  }

  async start(): Promise<void> {
    // Windows: bez tohohle nejdou systémová oznámení a ikona v liště se
    // po aktualizaci "rozdvojí".
    if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_IDS[VARIANT]);
    initLog(join(app.getPath('userData'), 'logs'));
    log(`start ${PRODUCT} ${app.getVersion()} (${process.platform}, electron ${process.versions.electron})`);
    if (process.platform === 'linux') log(`linux: ${linuxSessionInfo()}`);

    this.settings = new SettingsStore();
    // Režim appky je dán tím, která appka to je - Kine do PC má Kine v okně,
    // Kine Clipper jen klipuje. Starší nastavení (kde se režim volil) se srovná.
    const mode = modeForVariant(VARIANT);
    if (this.settings.get().appMode !== mode || !this.settings.get().appModeChosen) this.settings.update({ appMode: mode, appModeChosen: true });
    this.library = new ClipLibrary(this.settings.clipsDir(), log, { thumbDirs: this.thumbDirs() });
    this.library.load();
    this.compressor = new ClipCompressor({
      list: () => this.library.list(),
      get: (id) => this.library.get(id),
      update: (id, patch) => void this.library.update(id, patch),
      // Při hře, nahrávání zápasu a vysílání se nezmenšuje (bralo by výkon).
      gameRunning: () => !!this.games?.current() || !!this.capture?.recordingInfo() || !!this.live?.active(),
      inUse: (id) => id === this.playerClipId,
      onChange: () => this.pushStatusSoon(),
    });

    // Každý dotaz na Kine nese verzi appky (X-Kine-App) - zastaralou appku Kine nepustí nahrávat ani vysílat.
    this.kineFetch = withKineHeader(fetch, kineAppHeader(VARIANT, app.getVersion()));
    this.auth = new Auth(() => this.settings.get().siteUrl, this.kineFetch);
    this.auth.onUpdateRequired = () => this.markUpdateRequired();
    const api = createKineApi({
      siteUrl: () => this.settings.get().siteUrl,
      getToken: () => this.auth.getToken(),
      fetchImpl: this.kineFetch,
      onUpdateRequired: () => this.markUpdateRequired(),
    });
    this.kineApi = api;
    this.angles = new AngleEditor({
      cacheDir: () => join(app.getPath('userData'), 'angles'),
      api: () => this.kineApi,
      isLibraryFile: (file) => this.inClipsDir(file) && this.library.list().some((c) => c.file === file),
      onProgress: (p) => this.broadcast('angles:progress', p),
    });

    this.toast = new Toast({
      preload: PRELOAD,
      rendererDir: RENDERER_DIR,
      enabled: () => this.settings.get().toast,
      sound: () => this.settings.get().clipSound,
      displayId: () => this.settings.get().displayId,
    });

    this.capture = new CaptureManager({
      // Na baterii úsporně (720p30) - jen nastavení pro snímání, uložené nastavení se nemění.
      settings: () => this.captureSettings(),
      preload: PRELOAD,
      rendererDir: RENDERER_DIR,
      onState: (state, error, runtime) => {
        if (state === 'off' || state === 'error') {
          this.sourceState = null;
          this.updateSourceRetry();
        }
        // Zdroj se mohl změnit, zatímco se snímání rozjíždělo - srovnat (stejný = nic se neděje).
        if (state === 'on') void this.applyCaptureSource();
        if (state === 'error') this.waylandScreens = null;
        if (state === 'error' && error) {
          void this.toast.show(this.t('toastCaptureError', { message: error }), 'error', { notification: true });
          // Wayland: bez potvrzení okna systému "Co chceš sdílet?" se nahrávat nedá - říct to srozumitelně.
          if (isWayland()) this.addNotice({ id: 'wayland-capture', text: this.t('waylandCaptureNotice'), kind: 'warn', tab: 'settings:quality' });
          if (runtime) this.restartAfterCrash();
        }
        // Na baterii úsporně - rozhodne se při každém startu snímání (dřív, než si snímání vezme nastavení).
        if (state === 'starting') this.checkBattery();
        // Okénko "Klip uložen" připravené dopředu, dokud se snímá; potom zase pryč (paměť).
        if (state === 'on') this.toast.warm();
        else if (state === 'off') this.toast.releaseSoon();
        // Hlasové povely poslouchají jen za běhu snímání (mikrofon je otevřený jen tehdy).
        if (state === 'on' || state === 'off' || state === 'error') this.voice?.sync();
        // Obraz v obraze: po startu najít zdroj, po konci zapomenout.
        if (state === 'on' || state === 'off' || state === 'error') void this.applyPip();
        this.pushStatus();
      },
      onSavingProgress: () => this.pushStatusSoon(),
      onVoiceTap: (state, message) => this.voice?.onTap(state, message),
      onPipState: (state, message) => this.onPipState(state, message),
      // Nahrávka zápasu přerušená pádem (snímání, appka, Windows) je odložená - slepit ji hned.
      onRecoverable: () => {
        this.pushStatus();
        void this.recoverRecordings();
      },
      onLiveEvent: (event) => this.live?.handleEvent(event),
      sourceKind: () => this.wantedSource().kind,
      nativeVideo: () => this.nativeVideoInput(),
      onNativeFailed: (message) => {
        this.nativeFails += 1;
        log(`přímé nahrávání: neúspěch ${this.nativeFails} (${message.slice(0, 200)})${this.nativeFails >= 2 ? ' - do vypnutí appky se už nezkouší' : ''}`);
        this.pushStatusSoon();
      },
      onPreviewFrame: (data, info) => {
        const win = this.settingsWindow;
        if (win && !win.isDestroyed() && win.isVisible()) win.webContents.send('preview:frame', { data, info });
      },
      onWarning: (kind, message) => {
        // Zdroj obrazu: zavřená aplikace / nový obraz nejde otevřít - pokaždé, ne jednou za běh.
        if (kind === 'source') {
          if (message === 'window-closed') void this.applyCaptureSource(true);
          else this.sourceSwitchFailed = true;
          return;
        }
        // Jednou za běh appky - ne při každém startu zásobníku. Okénkem jen
        // mimo start appky (po startu by "jen tak chodila oznámení"), vždycky v okně.
        if (this.warnedOnce.has(kind)) return;
        this.warnedOnce.add(kind);
        const clean = message.replace(/^\w*Error:\s*/, '');
        if (kind === 'systemOutputMissing') {
          // Vybraný výstup (sluchátka) není připojený - nahrává se výchozí, a jakmile se vrátí, zase on.
          this.quietNotice(`capture:${kind}`, this.t('toastOutputMissing', { name: clean || this.settings.get().systemAudioOutputName || '?' }), 'warn', 'settings:audio');
          return;
        }
        if (kind === 'bluetoothMic') {
          // Výchozí mikrofon jsou sluchátka Bluetooth: appka vzala jiný (message = jeho název), nebo žádný.
          const text = clean ? this.t('toastBluetoothMicSwitched', { mic: clean }) : this.t('toastBluetoothMicOff');
          this.quietNotice(`capture:${kind}`, text, 'warn', 'settings:audio');
          return;
        }
        if (kind === 'systemAudio') {
          this.quietNotice(`capture:${kind}`, this.t('toastSystemAudioDevice', { message: clean }), 'warn', 'settings:audio');
          return;
        }
        if (kind === 'systemLoopback') {
          // Zvuk hry (výchozí výstup Windows) nejde otevřít - rada je v Nastavení -> Záznam.
          const device = message.split(' | ')[1]?.trim() || this.t('audioDefaultDevice');
          this.quietNotice(`capture:${kind}`, this.t('toastAudioLoopbackFailed', { device }), 'warn', 'settings:audio');
          return;
        }
        if (kind === 'systemAudioFallback') {
          this.quietNotice(`capture:${kind}`, this.t('toastAudioFallback', { device: clean }), 'info', 'settings:audio');
          return;
        }
        if (kind === 'systemAudioRetry') return; // povedlo se na druhý pokus - jen do logu
        // Zvuk hry jde přímo z Windows (jako v OBS) - funguje, hráč nemusí nic dělat; jen do logu a do Nastavení -> Záznam.
        if (kind === 'systemAudioNative') return;
        this.quietNotice(`capture:${kind}`, this.t('toastMicUnavailable', { message: clean }), 'warn', 'settings:audio');
      },
      onLevels: (levels) => this.onAudioLevels(levels),
      onClipCamera: (camera) => this.onClipCamera(camera),
      // Loopback zůstal na starém zařízení - rozjet znovu (ne pod nahrávkou zápasu, viz restartForAudio).
      onDefaultOutputChanged: (device) => this.restartForAudio(`výchozí výstup zvuku se změnil na "${device}"`),
      chatAudio: () => NativeLoopback.supported() && (process.platform !== 'linux' || !!process.env.KINE_TEST_FAKE_LOOPBACK) && wantChatAudio(this.settings.get(), this.chatRunning),
      onChatState: (state) => {
        if (state !== this.chatAudioState && state) log(state === 'on' ? 'hlasový chat z jiného výstupu se nahrává' : 'hlasový chat: nic navíc (hraje do výchozího výstupu nebo neběží)');
        this.chatAudioState = state;
        this.pushStatusSoon();
      },
      // Každá appka svou složku zásobníku - Kine a Kine Clipper si nesmí mazat kousky.
      bufferName: VARIANT === 'clipper' ? 'kine-clipper-buffer' : 'kine-buffer',
      nativeLoopbackKnown: () => !!this.loopback?.workedBefore(),
      preferNativeLoopback: () => this.silentTryNative,
    });

    if (WinHelper.supported() && !process.env.KINE_NO_HELPER) {
      this.helper = new WinHelper(app.getPath('userData'));
      this.helper.on({ state: () => this.pushStatus(), monitors: () => void this.prepareNativeVideo(), blocked: () => this.onHelperBlocked() });
    }

    this.games = new GameWatcher({
      settings: () => this.settings.get(),
      helper: this.helper,
      onChange: (game, prev) => void this.onGameChange(game, prev),
      onProcesses: (names) => this.onProcesses(names),
      pollMs: () => this.profile().gamePollMs,
    });

    // Klipy samy z herních událostí (CS2 GSI, LoL Live Client API).
    this.gameEvents = new GameEvents({
      settings: () => this.settings.get(),
      updateSettings: (patch) => this.settings.update(patch),
      steamLibraries: () => this.games.steamLibraries(),
      // Název klipu: "Triple kill · Mirage 7:5" (CS2), "Double kill · Crystal Maiden" (Dota 2).
      onClip: (_count, labelKey, _game, context) => void this.onClipHotkey({ auto: true, label: context ? `${this.t(labelKey)} · ${context}` : this.t(labelKey) }),
      onStateChange: () => this.pushStatus(),
      onMoment: (kind, count) => {
        const now = Date.now();
        this.gameMoments = [...this.gameMoments.filter((m) => now - m.at < EVENTS_KEEP_MS || m.at >= (this.capture.recordingInfo()?.since ?? now)), { at: now, label: eventLabel(kind, count), ...(bigEvent(kind, count) ? { big: true } : {}) }];
      },
      lolPollMs: () => this.profile().lolPollMs,
      minecraftCommandLine: () => this.games.minecraftCommandLine(),
      onRlConfigBlocked: (file) => {
        if (file) this.addNotice({ id: 'rl-config', text: this.t('autoClipsRlNoAccess', { file }), kind: 'warn', tab: 'games' });
        else this.dismissNotice('rl-config');
      },
    });

    if (ElevatedHotkeys.supported() && !process.env.KINE_NO_HELPER && !TEST_MODE) {
      this.elevated = new ElevatedHotkeys({
        userDataDir: app.getPath('userData'),
        variant: VARIANT,
        onHit: (index) => this.hotkeys.fireElevated(index),
        onState: () => {
          if (this.elevated?.current() === 'on') this.dismissNotice('hotkey-admin');
          this.pushStatus();
        },
      });
    }

    this.hotkeys = new HotkeyManager({
      helper: this.helper,
      elevated: (chords, blocked) => this.elevated?.setHotkeys(chords, blocked, this.profile().helperFastMs),
      onFire: (id) => this.onHotkey(id),
      onProblemsChanged: () => {
        this.syncHotkeyNotices();
        this.pushStatus();
      },
      appFocused: () => BrowserWindow.getFocusedWindow() !== null,
      foregroundExe: () => this.helper?.foreground()?.exe ?? '',
    });
    // Hra (nebo Steam, anti-cheat) běží jako správce a appka ne: Windows z jejího okna appce nepředá
    // žádné stisky kláves - systémová zkratka ani záložní hlídání se neozvou (deník 17. 12.: F9 šlo
    // v okně jiné appky, v CS ne; se spuštěním jako správce šlo). Říct to hráči, jednou za běh okénkem.
    this.helper?.on({
      foreground: (info) => {
        // Zpátky ve hře po delší době jinde: snímat hned naplno, ne až s dalším kolem hlídání.
        if (this.awaySince !== null && info.exe === this.games.current()?.exe) this.syncCaptureFps();
        if (!info.admin || !this.games.current()) return;
        // Hlídač jako správce běží - klávesy z téhle hry appka dostane přes něj.
        if (this.elevated?.current() === 'on') return;
        const text = this.t('hotkeyAdminNotice', { exe: info.exe || '?' });
        if (!this.notices.some((n) => n.id === 'hotkey-admin')) {
          log(`zkratky: okno v popředí (${info.exe}) běží jako správce - stisky kláves z něj appka nedostane`);
          this.addNotice({ id: 'hotkey-admin', text, kind: 'warn', tab: 'settings:hotkeys' });
        }
        if (!this.hotkeyAdminToasted) {
          this.hotkeyAdminToasted = true;
          void this.toast.show(text, 'warn', { notification: true });
        }
      },
    });

    this.voice = new VoiceCommands({
      settings: () => this.settings.get(),
      captureOn: () => this.capture.state === 'on',
      setCaptureVoice: (on) => this.capture.setVoice(on),
      onCommand: (id, phrase) => this.onVoiceCommand(id, phrase),
      onChange: () => this.pushStatusSoon(),
      workerPath: join(__dirname, 'voiceWorker.js'),
      modelDir: voiceModelDir(),
      wasmDir: voiceWasmDir(),
    });

    this.aiDrafts = new AiDraftStore(join(app.getPath('userData'), 'ai-drafts'), log);
    // Do 0.38 byl rozpracovaný střih jen jeden, v nastavení - převést mezi ostatní.
    const oldDraft = this.settings.get().aiDraft;
    if (oldDraft) {
      try {
        this.aiDrafts.save({ id: randomUUID(), ids: oldDraft.ids, plan: oldDraft.plan, planAi: oldDraft.planAi, project: null });
      } catch (e) {
        log(`rozpracovaný střih z nastavení se nepřevedl: ${(e as Error).message}`);
      }
      this.settings.update({ aiDraft: null });
    }
    this.subs = new SubtitleStore(join(app.getPath('userData'), 'subtitles'), join(app.getPath('userData'), 'voices.json'), log);
    // Titulky klipů, které už v knihovně nejsou ani v koši, uklidit (malé soubory, ale ať se nehromadí).
    try {
      const pruned = this.subs.prune(new Set(this.library.listAll().map((c) => c.id)));
      if (pruned > 0) log(`titulky: uklizeno ${pruned} souborů po smazaných klipech`);
    } catch {
      // úklid není nutný
    }
    this.speech = new SpeechEngine({
      // Zkouška se skutečným modelem (jen ve vývoji): složka s už staženými modely.
      modelsDir: (TEST_MODE && process.env.KINE_TEST_SPEECH_MODELS) || join(app.getPath('userData'), 'speech-models'),
      tempDir: join(app.getPath('temp'), 'kine-speech'),
      nativeDir: speechNativeDir(),
      fork: () => {
        const child = utilityProcess.fork(join(__dirname, 'speechWorker.js'), [], { serviceName: 'Kine speech', stdio: 'pipe' });
        child.stderr?.on('data', (d: Buffer) => {
          // Knihovna u každého úseku vypisuje poznámky (meze délky...) - do logu jen to, co vypadá jako chyba.
          for (const line of String(d).split(/\r?\n/)) {
            const text = line.trim();
            if (text && /error|fail|cannot|unable|exception|abort/i.test(text) && !/token limit|truncated/i.test(text)) log(`řeč (stderr): ${text.slice(0, 300)}`);
          }
        });
        child.once('spawn', () => {
          try {
            // Přepis nesmí brát výkon hře ani přehrávání.
            if (child.pid) setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
          } catch {
            // priorita je jen ohleduplnost - bez ní to běží taky
          }
        });
        return {
          postMessage: (m: unknown) => child.postMessage(m),
          on: (ev: 'message' | 'exit', cb: ((m: SpeechOutMessage) => void) | ((code: number | null) => void)) => {
            child.on(ev as 'message', cb as (m: unknown) => void);
          },
          kill: () => {
            child.kill();
          },
          get pid() {
            return child.pid;
          },
        };
      },
      fetch: (url, signal) => net.fetch(url, { signal, redirect: 'follow' }) as unknown as Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null }>,
      extractAudio: (input, index, start, seconds, output) =>
        runFfmpeg(['-loglevel', 'error', '-ss', String(start), '-t', String(seconds), '-i', input, '-map', `0:a:${index}`, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', output], 180000, { low: true })
          .then(() => undefined)
          // Stopa v klipu není (klip bez zvuku, starší klip s jednou stopou) - přepíše se, co je.
          .catch((e: Error) => log(`řeč: zvuková stopa ${index} nejde vytáhnout (${String(e.message).split('\n').pop()?.slice(0, 160)})`)),
      // Přesnější (větší) model potřebuje víc vláken, ať se na něj nečeká věčnost; hře pořád zůstávají dvě jádra.
      threads: () => Math.max(1, Math.min(this.settings.get().speechAccurate ? 12 : 6, cpus().length - 2)),
      accurate: () => this.settings.get().speechAccurate,
      log,
    });

    this.live = new LiveController({
      capture: this.capture,
      api: () => api,
      settings: () => this.settings.get(),
      siteUrl: () => this.settings.get().siteUrl,
      spawn: (args) => spawnFfmpeg(args),
      log,
      onChange: () => this.pushStatus(),
      notify: (kind, info) => this.onLiveNotice(kind, info),
      onEnded: () => this.afterLive(),
      // Samočinná zkouška vysílá na místní RTMP server místo Kine.
      testUrl: TEST_MODE ? process.env.KINE_TEST_LIVE_URL ?? null : null,
      saveRecording: (info) => this.saveStreamRecording(info),
      // Playlist vysílání u Cloudflare (jako divák) - vidí diváci obraz? (live.ts, liveHealth.ts)
      fetchText: async (url, timeoutMs) => {
        const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
        const text = res.ok ? await res.text() : '';
        return { status: res.status, text: text.slice(0, 200_000) };
      },
      rememberCompat: () => {
        if (!this.settings.get().liveCompat) this.settings.update({ liveCompat: true });
      },
    });

    this.uploader = new Uploader({
      library: this.library,
      api,
      blocked: () => (this.games.current() ? 'game' : net.isOnline() ? null : 'offline'),
      settings: () => this.settings.get(),
      log,
      // Popis pod videem: odkud klip je a kde se appka bere - diváci klipu se tak dostanou k appce.
      describe: (clip) => {
        const download = `${this.settings.get().siteUrl}/download`;
        if (clip.kind === 'recording') {
          const base = clip.game ? this.t('uploadDescriptionRecordingGame', { game: clip.game, url: download }) : this.t('uploadDescriptionRecording', { url: download });
          // Značky z nahrávky jako kapitoly (Kine je ukáže na časové ose videa).
          const chapters = markerChapters(clip.markers, this.t('markerStart'), clip.durationSeconds);
          return chapters.length > 0 ? `${base}\n\n${chaptersText(chapters)}` : base;
        }
        return clip.game ? this.t('uploadDescriptionGame', { game: clip.game, url: download }) : this.t('uploadDescription', { url: download });
      },
      uploadThumbnail: (videoId, file) => this.auth.uploadThumbnail(videoId, file),
      chapters: (clip) => markerChapters(clip.markers, this.t('markerStart'), clip.durationSeconds),
      prepareFile: (clip) => this.uploadFileFor(clip),
      releaseFile: (clip) => this.releaseUploadFile(clip.id),
      collabMessage: (title) => this.t('collabInviteMessage', { title }),
    });
    this.uploader.on((e) => {
      if (e.type === 'done') {
        const id = e.clip.id;
        if (this.copyLinkOnDone.delete(id) || e.clip.uploadOptions?.copyLink) {
          // Tlačítko „Odkaz“ u nenahraného klipu: odkaz rovnou do schránky (Discord: Ctrl+V).
          clipboard.writeText(e.url);
          log(`odkaz na klip zkopírován po nahrání: ${e.clip.title}`);
          void this.toast.show(this.t('toastLinkCopied', { title: e.clip.title }), 'ok', { notification: true, onClick: () => this.openClipOnKine(id) });
        } else {
          // Nahrané, ale Kine ho ještě zpracovává - jen okénko v rohu; systémové oznámení až když je vidět.
          void this.toast.show(this.t('toastUploadedProcessing', { title: e.clip.title }), 'ok', { onClick: () => this.openClipOnKine(id) });
        }
      }
      if (e.type === 'collab' && e.failed.length > 0) {
        void this.toast.show(this.t('toastCollabFailed', { names: e.failed.map((f) => f.username).join(', ') }), 'warn', { notification: true });
      }
      if (e.type === 'ready') {
        const id = e.clip.id;
        void this.toast.show(this.t('toastOnKine', { title: e.clip.title }), 'ok', { notification: true, onClick: () => this.openClipOnKine(id) });
      }
      if (e.type === 'error') {
        const reason = e.message === UPLOAD_ERROR_LOGIN ? this.t('uploadErrorLogin') : e.message === UPLOAD_ERROR_LINK ? this.t('uploadErrorLink') : e.message;
        void this.toast.show(this.t('toastUploadFailed', { title: e.clip.title }) + ` (${reason})`, 'error', { notification: true, onClick: e.message === UPLOAD_ERROR_LOGIN ? () => this.openSettings('account') : undefined });
      }
      this.pushStatus();
      this.pushClips();
    });
    this.library.onChange(() => this.pushClips());
    this.auth.onChange((account) => {
      // Barva Kine z účtu -> appka se přebarví stejně jako web hráče. Bez
      // účtu (nebo bez barvy na účtu) zůstává barva zvolená v appce.
      const color = account?.brandColor && hexToRgbTriplet(account.brandColor) ? account.brandColor : null;
      if (color && color !== this.settings.get().brandColor) this.settings.update({ brandColor: color });
      this.pushStatus();
      this.rebuildTray();
      // Přihlásil se v appce -> ať je přihlášený i web v okně.
      if (account && this.kineView && !this.kineView.webContents.isDestroyed()) void this.syncLogin(this.kineView);
    });

    this.installDisplayMediaHandler();
    // Pravidla pro web Kine v appce dřív, než ho otevře jakékoli okno (záložka Kine, chat vysílání).
    this.installKineWebSession();
    closeUpdateSplash(app.getPath('userData'));
    // Jak dopadlo okénko při poslední aktualizaci (do deníku - jinak to nejde zpětně zjistit).
    setTimeout(() => {
      const note = takeSplashLog(app.getPath('userData'));
      if (note) log(`okénko aktualizace (minule): ${note}`);
      // Od teď hlídat, jestli se má snímat úsporně (mimo hru) nebo naplno.
      this.syncCaptureFps();
      void this.prepareNativeVideo();
      // Připojený / odpojený monitor může změnit, která grafika obrazovku kreslí.
      const again = () => {
        if (this.displayTimer) clearTimeout(this.displayTimer);
        this.displayTimer = setTimeout(() => void this.prepareNativeVideo(), 5000);
      };
      screen.on('display-added', again);
      screen.on('display-removed', again);
    }, 4000);
    this.registerIpc();
    // Nejdřív zkratky (pomocník si je vezme při startu), pak pomocník - ať se nespouští dvakrát.
    this.registerHotkeys();
    this.applyHelperTiming();
    setAudioRates(audioRates(this.settings.get().audioQuality));
    this.helper?.start();
    void this.startElevatedHotkeys();
    this.createTray();
    this.applyLoginItem();
    initUpdater({
      variant: VARIANT,
      siteUrl: () => this.settings.get().siteUrl,
      gameRunning: () => !!this.games.current(),
      checkHours: () => this.profile().updateCheckHours,
      fetchImpl: this.kineFetch,
      // Stažená verze se nainstaluje sama (po lhůtě, nebo když Kine tuhle verzi odmítá) -
      // jen v klidu a stejnou cestou jako tlačítko Aktualizovat (updater.ts).
      autoUpdate: () => this.settings.get().autoUpdate !== false,
      canAutoInstall: () => this.canAutoInstall(),
      autoInstall: () => this.installUpdate(),
    });
    // Průběh stahování aktualizace do okna (O appce, postranní panel) a "Aktualizovat" do lišty.
    onUpdateProgress(() => {
      // Stažená aktualizace: zjistit Smart App Control (O appce u tlačítka upozorní, že ji může zablokovat).
      if (updateProgress().phase === 'ready') void this.refreshSmartAppControl();
      this.pushStatusSoon();
    });
    // Jak dopadla poslední aktualizace (neprošla -> O appce řekne proč; okno se otevře tam).
    this.checkUpdateOutcome();

    this.settings.onChange((s, prev) => this.onSettingsChanged(s, prev));
    this.announceVersion();
    // Zástupci v barvě hráče (instalátor je po aktualizaci vrací na ikonu z .exe).
    this.applyShortcutIcons();
    // Kine na nové adrese (vlastní doména)? Appka přejde sama - po startu a pak jednou denně.
    setTimeout(() => void this.followSiteMove(), 15_000);
    setInterval(() => void this.followSiteMove(), 24 * 60 * 60 * 1000);

    await this.auth.init();
    this.games.start();
    void this.gameEvents.start();
    this.uploader.restoreFromLibrary();
    this.purgeUploadCache();

    // Nahrávka zápasu, kterou minule přerušil pád appky nebo Windows: kousky
    // zůstaly v dočasné složce - odložit je (dřív, než je start zásobníku smaže) a slepit.
    if (this.capture.salvageLeftovers().waiting > 0) setTimeout(() => void this.recoverRecordings(), 4000);

    // macOS: bez povolení „Záznam obrazovky“ by snímání dávalo černý obraz - říct to hned a otevřít nastavení systému.
    this.checkMacPermissions();
    // Po spuštění: nahrávat hned (podle režimu), počkat na první hru, nebo nic, dokud to hráč nezapne.
    const launch = this.settings.get().launchCapture;
    if (launch === 'paused' && this.settings.get().detection !== 'manual') {
      this.paused = true;
      log('po spuštění se nenahrává, dokud to hráč nezapne');
    } else if (this.settings.get().detection === 'always') {
      if (launch === 'game') this.waitingForFirstGame = true;
      else void this.capture.start().catch(() => undefined);
    }
    // Na baterii / ze sítě: projeví se při dalším startu snímání (rozjeté snímání se nepřerušuje - zásobník by se ztratil).
    powerMonitor.on('on-battery', () => this.pushStatus());
    powerMonitor.on('on-ac', () => this.pushStatus());

    // Nahrávání čeká i na připojení - když se vrátí, nikdo jiný to nepošťouchne.
    setInterval(() => {
      if (this.uploader.pending() > 0) this.uploader.kick();
    }, 30000);
    // Zkratku držel jiný program (třeba druhá appka Kine, než se vypnula) - zkoušet znovu.
    setInterval(() => {
      if (this.hotkeys.currentProblems().some((p) => p.reason === 'in-use')) this.hotkeys.retry();
    }, 15000);
    // Pojistka pro sdílené přihlášení: web v okně se občas zkontroluje, i když
    // žádný přechod stránky nepřišel (přihlášení přes okno třetí strany apod.).
    setInterval(() => {
      if (this.kineViewShown && this.kineView && !this.kineView.webContents.isDestroyed()) void this.syncLogin(this.kineView);
    }, 15000);
    // Plán (předplatné) a barva se každou hodinu srovnají podle Kine - když Klipy
    // Plus vyprší nebo se zruší, automatické nahrávání se samo vrátí na ruční
    // (a do té doby hlídá i datum konce předplatného - src/shared/plan.ts).
    setInterval(() => void this.auth.refresh(), 60 * 60 * 1000);
    // Málo místa na disku s klipy: říct to dřív, než se klip neuloží (kontrola hned a pak každých 5 minut).
    if (!TEST_MODE) setTimeout(() => this.checkDiskSpace(), 15_000);
    setInterval(() => this.checkDiskSpace(), 5 * 60 * 1000);
    // Koš: co v něm leží déle než týden, zmizí samo. Strop místa na klipy se hlídá taky.
    setInterval(() => {
      const n = this.library.purgeExpired();
      if (n > 0) log(`koš: ${n} klipů smazáno po ${TRASH_DAYS} dnech`);
      this.enforceStorageLimit();
    }, 60 * 60 * 1000);
    setTimeout(() => this.enforceStorageLimit(), 60 * 1000).unref?.();

    const hidden = process.argv.includes('--hidden');
    const s = this.settings.get();
    if (!s.onboarded) this.openSettings('wizard');
    else if (!hidden) this.openSettings(this.updateIssue ? 'about' : s.appMode === 'full' ? 'kine' : 'clips');

    // Odkaz kine://…, kterým appku někdo spustil (Windows předává v argv).
    for (const arg of process.argv) if (arg.startsWith('kine://')) void this.handleDeepLink(arg);

    if (TEST_MODE) void runTestDriver(this as any);
    this.pushStatus();
  }

  /**
   * Obě appky naráz nedávají smysl (dvakrát by se nahrávalo, dvakrát
   * zkratky - ta druhá by je nedostala). Klipovač je součástí Kine do PC:
   * jakmile Kine běží (i když se spustí až později), klipovač to řekne a
   * vypne se; Kine do PC při běžícím klipovači jen upozorní (nejdřív za
   * 10 minut znovu). Volá se z hlídání her při každém kole (5 s).
   */
  private siblingQuitting = false;
  private siblingWarnedAt = 0;

  private onProcesses(names: Set<string>): void {
    if (process.platform !== 'win32' || TEST_MODE) return;
    this.onChatApps(chatAppRunning(names));
    if (!names.has(siblingExe(VARIANT))) return;
    if (VARIANT === 'clipper') {
      if (this.siblingQuitting) return;
      this.siblingQuitting = true;
      log('běží Kine do PC - klipovač je jeho součástí, vypíná se');
      // Spuštěný se systémem (obě appky naráz) = potichu pryč. Jen když ho hráč pustil sám, řekne proč.
      if (!process.argv.includes('--hidden')) void this.toast.show(this.t('siblingFullRunning'), 'warn');
      setTimeout(() => this.quit(), 4000);
    } else if (Date.now() - this.startedAt > 60 * 1000 && Date.now() - this.siblingWarnedAt > 10 * 60 * 1000) {
      // Klipovač se při běžícím Kine do PC sám vypne do pár sekund - hlásí se jen starší, který to neumí (po minutě).
      this.siblingWarnedAt = Date.now();
      log('běží i Kine Clipper - stačí jedna appka');
      this.quietNotice('sibling', this.t('siblingClipperRunning'), 'warn');
    }
  }

  /**
   * Spustil se Discord (TeamSpeak…): snímání bez pomocníka pro chat se rozjede
   * znovu, aby se chat nahrával i z jiného výstupu. Když chat skončí, pomocník
   * sám hlásí "nic" - restart netřeba.
   */
  private onChatApps(running: boolean): void {
    const prev = this.chatRunning;
    this.chatRunning = running;
    if (prev === running) return;
    log(running ? 'běží hlasový chat (Discord…)' : 'hlasový chat skončil');
    this.pushStatusSoon();
    // První pohled (null): snímání se pustilo s "neví se" = pomocník už běží.
    if (prev !== false || !running) return;
    if (!wantChatAudio(this.settings.get(), true) || !NativeLoopback.supported() || (process.platform === 'linux' && !process.env.KINE_TEST_FAKE_LOOPBACK)) return;
    if (this.live.active()) {
      log('hlasový chat se přidá k záznamu až po vysílání (snímání se teď nerozjíždí znovu)');
      return;
    }
    this.restartForAudio('spustil se hlasový chat', true);
  }

  /**
   * Snímání znovu kvůli zvuku - ne pod rozjetou (nebo právě ukládanou) nahrávkou
   * zápasu (pak až po ní). Windows hlásí změnu zařízení i několikrát za sebou -
   * jeden restart za 5 s stačí; `trailing` = restart se nezahodí, jen počká.
   */
  /** Hlasový chat se nepodařilo nahrávat zvlášť - do konce běhu appky zůstává součástí zvuku hry. */
  private chatSplitBroken = false;
  private dropChatSplit(why: string): void {
    this.chatSplitBroken = true;
    log(`hlasový chat zvlášť nejde (${why}) - zůstane ve zvuku hry`);
    this.restartForAudio('hlasový chat zvlášť nejde', true);
  }

  private restartForAudio(why: string, trailing = false): void {
    if (this.capture.recordingInfo() || this.finishingRecording) {
      log(`${why} během nahrávání zápasu - snímání se rozjede znovu až po něm`);
      this.restartAfterRecording = true;
      return;
    }
    const wait = 5000 - (Date.now() - this.lastAudioRestart);
    if (wait > 0) {
      if (trailing && !this.audioRestartTimer) {
        this.audioRestartTimer = setTimeout(() => {
          this.audioRestartTimer = null;
          this.restartForAudio(why);
        }, wait + 100);
      }
      return;
    }
    this.lastAudioRestart = Date.now();
    log(`${why} - snímání se rozjede znovu`);
    void this.capture.restartIfOn();
  }

  /** Ikona appky v barvě Kine hráče (okna, lišta u hodin). */
  appIcon(): Electron.NativeImage {
    return brandIcon(ICON_PNG, this.settings.get().brandColor || null);
  }

  /** Po změně barvy: okna i ikona u hodin dostanou přebarvenou ikonu. */
  private applyBrandIcons(): void {
    const icon = this.appIcon();
    if (icon.isEmpty()) return;
    for (const win of [this.settingsWindow, this.reviewWindow]) {
      if (win && !win.isDestroyed()) win.setIcon(icon);
    }
    this.tray?.setImage(trayIcon(icon, this.trayDotShown));
    this.applyShortcutIcons();
  }

  /** Soubor .ico v barvě hráče (userData/icons), nebo null = ikona z .exe (výchozí barva). */
  private brandIco(): string | null {
    return brandIcoFile(ICON_PNG, this.settings.get().brandColor || null, join(app.getPath('userData'), 'icons'));
  }

  /**
   * Zástupci appky v barvě hráče (Windows): plocha, nabídka Start a připnutí na hlavním
   * panelu - jen ti, kteří opravdu vedou na tuhle appku. Podle zástupce v nabídce Start bere
   * Windows i ikonu na hlavním panelu u běžícího okna, proto dřív zůstávala tyrkysová, i když
   * okno samo mělo ikonu v barvě hráče. Okna dostanou stejný soubor (setAppDetails).
   */
  private applyShortcutIcons(): void {
    if (process.platform !== 'win32' || !app.isPackaged || TEST_MODE || IS_STORE) return;
    try {
      const target = process.execPath;
      const ico = this.brandIco();
      const name = `${PRODUCT}.lnk`;
      const files = [
        join(app.getPath('desktop'), name),
        join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', name),
        join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', name),
      ];
      const wanted = (ico ?? target).toLowerCase();
      let changed = 0;
      for (const file of files) {
        if (!existsSync(file)) continue;
        const link = shell.readShortcutLink(file);
        if (link.target.toLowerCase() !== target.toLowerCase() || (link.icon ?? '').toLowerCase() === wanted) continue;
        if (shell.writeShortcutLink(file, 'update', { target, icon: ico ?? target, iconIndex: 0 })) changed++;
      }
      if (changed > 0) log(`zástupci: ikona ${ico ? 'v barvě hráče' : 'výchozí'} (${changed})`);
      for (const win of [this.settingsWindow, this.reviewWindow]) {
        if (win && !win.isDestroyed()) win.setAppDetails({ appId: APP_USER_MODEL_IDS[VARIANT], appIconPath: ico ?? target, appIconIndex: 0 });
      }
    } catch (e) {
      log(`zástupci: ikona v barvě nejde nastavit: ${(e as Error).message}`);
    }
  }

  /** Po aktualizaci jednou řekne, že běží nová verze (poprvé po instalaci nic). */
  private announceVersion(): void {
    const s = this.settings.get();
    const version = app.getVersion();
    if (s.lastVersion === version) return;
    // První start po instalaci nebo aktualizaci: zástupce na ploše a v Startu, když chybí
    // (po rozbité aktualizaci z 0.9.8 ikona na ploše chyběla). Instalátor ikonu na ploše
    // vytváří vždycky - kdo ji v nastavení vypnul, tomu ji appka hned zase uklidí.
    this.ensureShortcuts(false, true);
    if (s.lastVersion && s.onboarded) {
      log(`aktualizováno z ${s.lastVersion} na ${version}`);
      // Jen v okně (O aplikaci / panel) - žádné oznámení hned po startu.
      this.addNotice({ id: 'updated', text: this.t('toastUpdated', { version }), kind: 'info', tab: 'about' });
    }
    this.settings.update({ lastVersion: version });
  }

  /**
   * Aktualizace, která neprošla: instalátor nechal starou verzi a appka se
   * spustila znovu. Jednou upozornění a v O appce vysvětlení (Smart App
   * Control, antivir, soubory držené jiným programem) - dokud ho hráč nezavře.
   */
  private checkUpdateOutcome(): void {
    let outcome: ReturnType<typeof takeUpdateOutcome>;
    try {
      outcome = takeUpdateOutcome(VARIANT);
    } catch (e) {
      log(`výsledek aktualizace nejde přečíst: ${(e as Error).message}`);
      return;
    }
    if (outcome.kind === 'updated') log(`aktualizace ${outcome.from} -> ${outcome.to} prošla`);
    if (outcome.kind !== 'failed') {
      void this.refreshSmartAppControl();
      return;
    }
    log(`aktualizace na ${outcome.version} neprošla (${outcome.reason}) - běží dál ${app.getVersion()}`);
    this.updateIssue = { version: outcome.version, reason: outcome.reason };
    this.addNotice({ id: 'update-failed', text: this.updateIssueText(), kind: 'warn', tab: 'about' });
    // Stažená verze leží v mezipaměti - "Aktualizovat teď" ať je zpátky hned (ne až po půl minutě).
    setTimeout(() => void checkForUpdates(), 5000).unref?.();
    // Text závisí na Smart App Control - po zjištění se upřesní.
    void this.refreshSmartAppControl().then(() => {
      if (!this.updateIssue) return;
      const notice = this.notices.find((n) => n.id === 'update-failed');
      if (notice) notice.text = this.updateIssueText();
      log(`Smart App Control: ${this.smartAppControl ?? 'nezjištěno'}`);
      this.pushStatusSoon();
    });
  }

  private async refreshSmartAppControl(): Promise<void> {
    const state = await smartAppControlState().catch(() => null);
    if (state === this.smartAppControl) return;
    this.smartAppControl = state;
    this.pushStatusSoon();
  }

  /** Jen samočinná zkouška (KINE_TEST): aktualizace, která neprošla, a stav Smart App Control. */
  simulateUpdateIssue(issue: UpdateIssue | null, sac: SmartAppControlState | null): void {
    if (!TEST_MODE) return;
    this.smartAppControl = sac;
    this.updateIssue = issue;
    if (issue) this.addNotice({ id: 'update-failed', text: this.updateIssueText(), kind: 'warn', tab: 'about' });
    else this.dismissNotice('update-failed');
    this.pushStatus();
  }

  /** Krátké upozornění (postranní panel) k aktualizaci, která neprošla. */
  private updateIssueText(): string {
    const issue = this.updateIssue;
    if (!issue) return '';
    const version = issue.version;
    switch (issue.reason) {
      case 'in-use':
        return this.t('updateFailedInUse', { version });
      case 'not-started':
        return this.t('updateFailedNotStarted', { version });
      default:
        return this.smartAppControl === 'on' ? this.t('updateFailedSac', { version }) : this.t('updateFailedBlocked', { version });
    }
  }

  /**
   * Windows nepustí pomocníka (Smart App Control / App Control): zkratky z
   * více kláves, tlačítka myši a ovladače nejdou a hra se pozná hůř.
   * Řekne to jednou v okně (ne okénkem) - zkratky ukážou vlastní důvod.
   */
  private onHelperBlocked(): void {
    void this.refreshSmartAppControl().then(() => {
      this.addNotice({
        id: 'helper-blocked',
        text: this.smartAppControl === 'on' ? this.t('helperBlockedSac') : this.t('helperBlocked'),
        kind: 'warn',
        tab: 'settings:hotkeys',
      });
      this.syncHotkeyNotices();
      this.pushStatusSoon();
    });
  }

  // ---- hry ---------------------------------------------------------------------

  private async onGameChange(game: DetectedGame | null, prev: DetectedGame | null): Promise<void> {
    const s = this.settings.get();
    this.pushStatus();
    this.uploader.kick();
    this.gameEvents.onGame(game?.exe ?? null, game?.name ?? null);
    this.syncCaptureFps();
    this.syncVideoEngine();
    const announce = (g: DetectedGame) => void this.toast.show(this.t('toastGameDetected', { game: g.name, hotkey: hotkeyLabel(s.clipHotkey) }), 'ok');

    if (game && !prev) {
      this.sessionId = randomUUID();
      // Web Kine v okně během hry spí (nehraje video, nežere procesor ani síť).
      this.sleepKineView(true);
      if (this.settingsWindow && !this.settingsWindow.isDestroyed() && !this.settingsWindow.isFocused()) this.capture.setPreview(null);
      if (s.detection === 'games' && !this.paused) {
        await this.capture.start().catch(() => undefined);
        announce(game);
        this.warnIfClipHotkeyBroken();
      } else if (s.detection === 'always' && this.waitingForFirstGame && !this.paused) {
        // "Pořád, ale až s první hrou": od teď se nahrává pořád.
        this.waitingForFirstGame = false;
        await this.capture.start().catch(() => undefined);
        announce(game);
        this.warnIfClipHotkeyBroken();
      } else if (s.remindBufferOff && this.capture.state !== 'on' && this.capture.state !== 'starting' && !this.live.active()) {
        // Hra běží a zásobník je vypnutý (pauza, ruční režim): připomenout - klip by teď nešel
        // uložit. Klik na okénko zásobník zapne; systémové oznámení ne (stačí okénko ve hře).
        void this.toast.show(this.t('toastGameBufferOff', { game: game.name, hotkey: hotkeyLabel(s.toggleHotkey) }), 'warn', {
          sound: false,
          onClick: () => {
            if (this.capture.state !== 'on' && this.capture.state !== 'starting') void this.onToggleHotkey();
          },
        });
      }
    } else if (game && prev && game.exe !== prev.exe) {
      // Přepnutí z jedné hry do druhé (obě běží): stejné "hraní", zásobník
      // jede dál, jen se přejmenuje, co se klipuje.
      if (s.detection === 'games' && !this.paused) announce(game);
    }

    if (!game && prev) {
      // Nahrávaný zápas skončil s hrou - uložit, ať je v okýnku po hře (a počkat na ukládání, které už běží).
      if (this.capture.recordingInfo() || this.finishingRecording) await this.finishRecording('game-ended');
      // Během vysílání zásobník běží dál (vysílání ho potřebuje) - vypne se po konci vysílání.
      if (s.detection === 'games' && !this.live.active()) await this.capture.stop().catch(() => undefined);
      this.sleepKineView(false);
      // Aktualizace, která vyšla během hry, se stáhne teď.
      updaterGameEnded();
      await this.afterGame();
    }
    this.rebuildTray();
  }

  /** Po hře: klipy z tohohle hraní, které ještě nejsou na Kine. */
  private async afterGame(): Promise<void> {
    const s = this.settings.get();
    const clips = this.library.bySession(this.sessionId).filter((c) => !c.upload || c.upload.state === 'error');
    if (clips.length === 0) return;
    const mode = this.effectiveAfterGame();
    if (mode === 'auto') {
      // Samo se nahrávají jen klipy; nahrávka celého zápasu (hodiny, gigabajty) čeká na hráče v knihovně.
      this.uploader.enqueue(clips.filter((c) => c.kind !== 'recording').map((c) => ({ clipId: c.id, visibility: s.visibility })));
    } else if (mode === 'review') {
      this.openReview(this.sessionId);
    }
  }

  // ---- klipy -------------------------------------------------------------------

  private onHotkey(id: HotkeyId): void {
    if (id === 'clip') {
      if (this.capture.state !== 'on') log(`zkratka klip: snímání neběží (stav ${this.capture.state}) - není co uložit`);
      void this.onClipHotkey();
    } else if (id === 'record') void this.toggleRecording();
    else if (id === 'brb') this.toggleLiveBrb();
    else if (id === 'scene') this.nextLiveScene();
    else void this.onToggleHotkey();
  }

  /**
   * Hlasový povel (src/main/voice.ts). Vrací, jestli se něco stalo - povel,
   * který teď nedává smysl (scéna bez vysílání), jen řekne proč v okénku.
   */
  private onVoiceCommand(id: VoiceCommandId, phrase: VoicePhrase): boolean {
    log(`hlasový povel: ${id}`);
    if (id === 'clip') {
      if (this.capture.state !== 'on') return false;
      void this.onClipHotkey({ voice: phrase });
      return true;
    }
    if (id === 'rec_start' || id === 'rec_stop') {
      const recording = !!this.capture.recordingInfo();
      if ((id === 'rec_start') === recording) {
        void this.toast.show(this.t(recording ? 'toastVoiceAlreadyRecording' : 'toastVoiceNotRecording'), 'warn');
        return false;
      }
      void this.toggleRecording();
      return true;
    }
    if (id === 'scene') {
      if (!this.live.active()) {
        void this.toast.show(this.t('toastSceneNotLive'), 'warn');
        return false;
      }
      this.nextLiveScene();
      return true;
    }
    // "Hned jsem zpět" / "Jsem zpět" - jen během vysílání, a jen když to něco změní.
    const want = id === 'brb';
    if (this.liveBrb === want && this.live.active()) return false;
    return this.toggleLiveBrb(want) === want && this.live.active();
  }

  /** Značky do rozjeté nahrávky zápasu (klip, zabití) - čas podle hodin, na sekundy se přepočítá při uložení. */
  private recordingMarkers: { at: number; label: string }[] = [];

  // ---- nahrávání celého zápasu ----------------------------------------------------

  /**
   * Start / stop nahrávání celého zápasu (zkratka, karta stavu, lišta).
   * Zásobník musí běžet - nahrávka jsou jeho kousky, které se nemažou.
   */
  async toggleRecording(): Promise<void> {
    // Nahrávka se ještě ukládá: další stisk nic nespustí (dřív se tak uložila víckrát).
    if (this.finishingRecording && !this.capture.recordingInfo()) {
      void this.toast.show(this.t('toastRecordingStillSaving'), 'ok');
      return;
    }
    if (this.capture.recordingInfo()) {
      await this.finishRecording('user');
      return;
    }
    const s = this.settings.get();
    if (this.capture.state !== 'on') {
      if (this.capture.state === 'error') void this.toast.show(this.t('toastCaptureError', { message: this.capture.error ?? '?' }), 'error');
      else if (this.capture.state === 'starting') void this.toast.show(this.t('toastCaptureStarting'), 'warn');
      else {
        const key: Key = s.detection === 'manual' ? 'toastNotCapturingManual' : 'toastNotCapturing';
        void this.toast.show(this.t(key, { hotkey: hotkeyLabel(s.toggleHotkey) }), 'warn');
      }
      return;
    }
    try {
      await this.capture.startRecording(this.games.current()?.name ?? null);
      this.recordingMarkers = [];
      this.capture.onRecordingAutoStop((reason) => void this.finishRecording(reason));
      void this.toast.show(s.recordHotkey ? this.t('toastRecordingStarted', { hotkey: hotkeyLabel(s.recordHotkey) }) : this.t('toastRecordingStartedNoKey'), 'ok', { sound: true });
    } catch (e) {
      const message = (e as Error).message;
      if (message === 'busy') void this.toast.show(this.t('toastRecordingStillSaving'), 'ok');
      else void this.toast.show(this.t('toastClipFailed', { message }), 'error');
    }
    this.pushStatus();
  }

  /**
   * Uloží běžící nahrávku jako dlouhý klip. Volá se ze zkratky, při konci
   * hry, před zastavením zásobníku (změna nastavení, pauza, konec appky)
   * a když se nahrávání zastaví samo (délka, místo na disku).
   *
   * Nahrávání končí HNED (tlačítko i lišta hned ukážou "Ukládám…" a okénko
   * to řekne); slepení dlouhé nahrávky pak chvíli běží na pozadí. Další
   * volání během ukládání dostanou totéž ukládání - nikdy dva soubory.
   */
  finishRecording(reason: 'user' | 'game-ended' | 'buffer-off' | 'quit' | 'max' | 'disk'): Promise<Clip | null> {
    if (this.finishingRecording) return this.finishingRecording;
    const info = this.capture.recordingInfo();
    if (!info) return Promise.resolve(null);
    const run = this.doFinishRecording(reason, info).finally(() => {
      if (this.finishingRecording === run) this.finishingRecording = null;
      this.pushStatus();
    });
    this.finishingRecording = run;
    return run;
  }

  private async doFinishRecording(reason: 'user' | 'game-ended' | 'buffer-off' | 'quit' | 'max' | 'disk', info: { since: number; game: string | null }): Promise<Clip | null> {
    const s = this.settings.get();
    const game = info.game ?? this.games.current()?.name ?? null;
    // Okénko hned: nahrávání skončilo, ukládá se (s procenty v okně). Výsledek pak přepíše totéž okénko.
    const pending = reason === 'quit' ? null : this.toast.pending(this.t('toastRecordingSaving'));
    // Kopie: zásobník událostí se po konci nahrávání zase zkracuje na poslední minuty.
    const happened = [...this.gameMoments];
    const saving = this.capture.stopRecording(this.settings.clipsDir(), join(app.getPath('userData'), 'thumbs'));
    this.pushStatus();
    try {
      const results = await saving;
      const clips: Clip[] = [];
      results.forEach((result, i) => {
        const partTitle = defaultClipTitle(new Date(result.since), game, this.t('recordingWord'));
        const title = results.length > 1 ? `${partTitle} · ${this.t('recordingPart', { n: i + 1, count: results.length })}` : partTitle;
        // Značky (klipy a zabití během zápasu) jako sekundy od začátku nahrávky (části).
        const markers = this.recordingMarkers
          .map((m) => ({ time: Math.round(((m.at - result.since) / 1000) * 10) / 10, label: m.label }))
          .filter((m) => m.time >= 0 && m.time <= result.durationSeconds);
        const clip: Clip = {
          id: randomUUID(),
          file: result.file,
          thumb: result.thumb,
          title: title.slice(0, 150),
          game,
          createdAt: new Date(result.since).toISOString(),
          durationSeconds: result.durationSeconds,
          sizeBytes: result.sizeBytes,
          width: result.width,
          height: result.height,
          sessionId: game ? this.sessionId : 'no-game-' + this.sessionId,
          upload: null,
          audioTracks: result.audioTracks,
          kind: 'recording',
          markers: markers.length > 0 ? markers : undefined,
          events: shiftEvents(clipEvents(happened, result.since + result.durationSeconds * 1000, result.durationSeconds, 400), 0, result.durationSeconds),
          camera: this.clipCameraFor(result.camera),
          pip: this.clipPipFor(result.pip),
        };
        this.library.add(clip);
        clips.push(clip);
        log(`nahrávka zápasu uložena (${reason}): ${result.file}`);
      });
      this.recordingMarkers = [];
      const total = results.reduce((sum, r) => sum + r.durationSeconds, 0);
      const minutes = Math.max(1, Math.round(total / 60));
      const key: Key = reason === 'disk' ? 'toastRecordingSavedDisk' : reason === 'max' ? 'toastRecordingSavedMax' : results.length > 1 ? 'toastRecordingSavedParts' : 'toastRecordingSaved';
      const text = this.t(key, { minutes, count: results.length });
      const openIt = () => this.openSettings('clips');
      if (pending) pending.done(text, 'ok', { notification: !s.toast || reason !== 'user', onClick: openIt });
      else void this.toast.show(text, 'ok', { notification: true, onClick: openIt });
      this.enforceStorageLimit();
      if (this.restartAfterRecording && reason !== 'quit' && reason !== 'buffer-off') {
        this.restartAfterRecording = false;
        void this.capture.restartIfOn();
      }
      return clips[clips.length - 1] ?? null;
    } catch (e) {
      const message = (e as Error).message;
      if (message === 'interrupted') {
        // Snímání spadlo pod nahrávkou - kousky se odkládají a slepí se samy (toast "zachráněno").
        log(`nahrávka zápasu (${reason}): snímání spadlo, nahrávka se obnoví z kousků`);
        pending?.done(this.t('toastRecordingRecovering'), 'warn');
        return null;
      }
      if (message === 'busy') {
        pending?.done(this.t('toastRecordingStillSaving'), 'ok');
        return null;
      }
      if (message !== 'too-early' && message !== 'not-capturing') {
        if (pending) pending.done(this.t('toastClipFailed', { message }), 'error', { notification: true });
        else void this.toast.show(this.t('toastClipFailed', { message }), 'error', { notification: true });
      } else if (reason === 'user') {
        pending?.done(this.t('toastTooEarly'), 'warn');
      } else {
        pending?.done(this.t('toastRecordingNothing'), 'warn');
      }
      log(`nahrávka zápasu se nepovedla (${reason}): ${message}`);
      return null;
    }
  }

  /**
   * Nahrávky zápasu, které přerušil pád (appky, snímací stránky, Windows):
   * capture je odložil stranou, tady se slepí a přidají do knihovny jako
   * nahrávka s poznámkou "obnoveno po pádu".
   */
  async recoverRecordings(): Promise<Clip[]> {
    const results = await this.capture.recoverLeftovers(this.settings.clipsDir(), join(app.getPath('userData'), 'thumbs')).catch((e) => {
      log(`obnova nahrávek zápasu: ${(e as Error).message}`);
      return [];
    });
    const clips: Clip[] = [];
    for (const r of results) {
      const clip: Clip = {
        id: randomUUID(),
        file: r.file,
        thumb: r.thumb,
        title: `${defaultClipTitle(new Date(r.since), r.game, this.t('recordingWord'))} · ${this.t('recordingRecovered')}`,
        game: r.game,
        createdAt: new Date(r.since).toISOString(),
        durationSeconds: r.durationSeconds,
        sizeBytes: r.sizeBytes,
        width: r.width,
        height: r.height,
        sessionId: 'recovered-' + randomUUID(),
        upload: null,
        audioTracks: r.audioTracks,
        kind: 'recording',
      };
      this.library.add(clip);
      clips.push(clip);
      const minutes = Math.max(1, Math.round(r.durationSeconds / 60));
      void this.toast.show(this.t('toastRecordingRecovered', { minutes }), 'ok', { notification: true, onClick: () => this.openSettings('clips') });
    }
    if (clips.length > 0) this.pushStatus();
    return clips;
  }

  /**
   * Diagnostika pro podporu (O aplikaci -> Zkopírovat diagnostiku): verze,
   * systém, grafika, kodér, nastavení snímání a zvuku, hladiny a konec
   * protokolu. Domovská složka (jméno uživatele) a e-maily se vynechají.
   */
  async diagnostics(): Promise<string> {
    const s = this.settings.get();
    const c = this.capture;
    const yesNo = (v: boolean | null | undefined) => (v === null || v === undefined ? '?' : v ? 'yes' : 'no');
    const lines: string[] = [];
    lines.push(`${PRODUCT} ${app.getVersion()} (${VARIANT}) · Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · ${process.platform} ${release()} ${process.arch}`);
    if (process.platform === 'linux') lines.push(`Linux: ${linuxSessionInfo()}`);
    const cpu = cpus();
    lines.push(`CPU: ${cpu[0]?.model?.trim() ?? '?'} x${cpu.length} · RAM ${Math.round(totalmem() / 1024 ** 3)} GB`);
    try {
      const gpu = (await app.getGPUInfo('basic')) as { gpuDevice?: { vendorId?: number; deviceId?: number; active?: boolean; driverVersion?: string }[] };
      const vendor = (id?: number) => (id === 0x10de ? 'NVIDIA' : id === 0x1002 ? 'AMD' : id === 0x8086 ? 'Intel' : id ? `0x${id.toString(16)}` : '?');
      const devices = (gpu.gpuDevice ?? []).map((d) => `${vendor(d.vendorId)} 0x${(d.deviceId ?? 0).toString(16)}${d.active ? ' (active)' : ''}${d.driverVersion ? ` driver ${d.driverVersion}` : ''}`);
      lines.push(`GPU: ${devices.join(', ') || '?'} · video encode: ${app.getGPUFeatureStatus().video_encode ?? '?'}`);
    } catch {
      lines.push('GPU: ?');
    }
    lines.push(`Capture: ${c.state}${c.error ? ` (${c.error})` : ''} · ${s.maxHeight}p ${s.fps} fps (real ${c.effectiveFps ?? '?'}) · ${s.codec} · ${s.videoMbps} Mb/s · HW encoder ${yesNo(c.hwEncoder)} · ${c.lastStarted?.mimeType ?? '?'}`);
    lines.push(`Video engine: ${s.videoEngine} -> ${c.engine} · probe ${yesNo(this.nativeOk)} (${this.nativeMode.scaler}${this.nativeMode.lowPower ? '+lp' : ''}, monitor ${this.helper?.primaryMonitor ?? '?'}) · fails ${this.nativeFails} · GPUs ${this.nativeVendors.join('+') || '?'}`);
    lines.push(
      `Audio: game ${yesNo(s.systemAudio)} (${s.systemAudioDevice ? 'input device' : s.systemAudioOutput ? `output "${s.systemAudioOutputName || '?'}"${c.levels?.systemOutputMissing ? ' MISSING -> default' : ''}` : 'loopback'}) · mic ${yesNo(s.microphone)} (${s.microphoneDevice ? 'chosen' : 'default'}) · gain ${Math.round(s.systemGain * 100)}/${Math.round(s.micGain * 100)} % · separate tracks ${yesNo(s.separateMicTrack)} · voice chat ${s.chatAudio ? `on (${this.chatRunning === null ? 'app ?' : this.chatRunning ? 'app running' : 'no app'}, ${this.chatAudioState ?? '-'})` : 'off'} · offset ${s.audioOffsetMs} ms · latency ${c.lastStarted?.micLatencyMs ?? '?'} ms${c.lastStarted?.systemLatencyMs ? ` · game sound via helper (WASAPI, ${c.lastStarted.systemLatencyMs} ms)` : ''}`
    );
    if (s.clipCamera) {
      const cam = c.clipCamera;
      lines.push(
        `Camera in clips: on · ${s.clipCameraDevice ? 'chosen' : 'default'} camera · ${s.clipCameraPosition} ${s.clipCameraSize} ${s.clipCameraShape}${s.clipCameraMirror ? ' mirrored' : ''} · ${cam ? `${cam.state}${cam.message ? ` (${cam.message})` : ''}${cam.width ? ` ${cam.width}x${cam.height}` : ''}` : 'not running'}`
      );
    }
    const l = c.levels;
    const level = (v: number | null) => (v === null ? 'off' : v > 0 ? `${Math.round(20 * Math.log10(v))} dB` : 'silent');
    if (l) {
      lines.push(`Levels: game ${level(l.system)} from "${l.systemDevice || 'default'}" (silent ${l.systemSilentSeconds} s) · mic ${level(l.mic)}${l.micDevice ? ` "${l.micDevice}"` : ''}${l.bluetoothMicAvoided ? ' · Bluetooth mic avoided' : ''}`);
      // Zvuk hry nejde: důvod od Windows a výchozí výstup - podle toho se dá poradit.
      if (l.systemError || l.systemFallback || l.defaultOutput || l.systemNative) {
        lines.push(
          `Game audio: default output "${l.defaultOutput || '?'}"${l.systemError ? ` · FAILED: ${l.systemError}` : ''}${l.systemFallback ? ` · fallback input "${l.systemFallback}"` : ''}${l.systemNative ? (s.systemAudioOutput && !s.systemAudioDevice ? ' · via helper (chosen output)' : ' · via helper (WASAPI loopback, Chromium failed)') : ''}`
        );
      }
    }
    lines.push(`Game: ${this.games.current()?.name ?? '-'} · detection ${s.detection} · performance ${s.performance} · clip ${s.clipSeconds} s · paused ${yesNo(this.paused)} · recording ${yesNo(!!c.recordingInfo())}`);
    lines.push(`Library: ${this.library.list().length} clips · free ${Math.round(freeDiskBytes(this.settings.clipsDir()) / 1024 ** 3)} GB`);
    lines.push('--- log ---');
    lines.push(...tailLog(80));
    let text = lines.join('\n');
    const home = homedir();
    if (home) {
      text = text.split(home).join('~');
      text = text.split(home.replace(/\\/g, '/')).join('~');
    }
    // Klíč vysílání (i ze starších řádků protokolu) do schránky nesmí - diagnostika se posílá podpoře.
    return redactStreamKeys(text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<e-mail>'));
  }

  // ---- soubor k nahrání -----------------------------------------------------------

  private uploadCacheDir(): string {
    return join(app.getPath('userData'), 'upload-cache');
  }

  /**
   * Složky s náhledy klipů, kde smí ležet náhled z index.json: tahle appka a
   * sourozenecká (Kine i Kine Clipper mají výchozí složku s klipy Videa/Kine
   * a každá náhledy ve svých datech - podle názvu appky i balíčku).
   */
  private thumbDirs(): string[] {
    const own = join(app.getPath('userData'), 'thumbs');
    const appData = dirname(app.getPath('userData'));
    const names = [...Object.values(PRODUCT_NAMES), 'kine-desktop', 'kine-clipper'];
    return [own, ...names.map((name) => join(appData, name, 'thumbs'))];
  }

  /** Leží soubor ve složce s klipy (přes path.relative a skutečnou cestu)? Jen takové okno smí otevřít, ukázat nebo poslat. */
  private inClipsDir(file: unknown): boolean {
    return isPathInside(file, [this.settings.clipsDir()]);
  }

  /**
   * Klip se samostatnými stopami (hra + mikrofon, hra, mikrofon) jde na Kine
   * jen s první, smíchanou stopou: Kine (Cloudflare Stream) hraje jednu a
   * nikde není psáno, kterou by si z víc vybral. Kopie bez překódování
   * (vteřiny) leží v userData, ať jde přerušené nahrávání navázat i po
   * restartu; po nahrání zmizí.
   */
  private async uploadFileFor(clip: Clip): Promise<{ file: string; fresh: boolean }> {
    return this.bakedFileFor(clip);
  }

  /**
   * Soubor klipu tak, jak má jít ven (na Kine, na Discord, do sestřihu, do GIFu):
   * klip se samostatnými stopami jen se smíchanou stopou a klip s kamerou zvlášť
   * s kamerou zapečenou do obrazu (překódování - u dlouhé nahrávky chvíli trvá).
   * Kopie leží v userData/upload-cache a platí, dokud se klip nebo poloha kamery
   * nezmění (setClipCameraLayout ji zahodí - releaseUploadFile).
   */
  private async bakedFileFor(clip: Clip, progress?: (percent: number) => void): Promise<{ file: string; fresh: boolean }> {
    const camera = this.cameraBakeFor(clip);
    const pip = this.pipBakeFor(clip);
    const mixOnly = (clip.audioTracks?.length ?? 0) > 1;
    if (!camera && !pip && !mixOnly) return { file: clip.file, fresh: false };
    const webm = extname(clip.file).toLowerCase() === '.webm';
    const target = join(this.uploadCacheDir(), `${clip.id}${webm ? '.webm' : '.mp4'}`);
    // Jak kamera v kopii leží (poloha, velikost, tvar…) - jiná poloha = kopie znovu, i když soubory nezměnily čas.
    const signature = camera || pip ? JSON.stringify({ c: camera ? { f: basename(camera.file), o: camera.offsetMs, x: camera.x, y: camera.y, w: camera.w, s: camera.shape, m: camera.mirror, fr: camera.frame } : null, p: pip ? { f: basename(pip.file), o: pip.offsetMs, x: pip.x, y: pip.y, w: pip.w, sw: pip.swapped, fr: pip.frame } : null }) : '';
    const sidecar = `${target}.cam.json`;
    try {
      const cached = statSync(target);
      const sources = [statSync(clip.file).mtimeMs, camera ? statSync(camera.file).mtimeMs : 0, pip ? statSync(pip.file).mtimeMs : 0];
      const sameLayout = (!camera && !pip) || (existsSync(sidecar) && readFileSync(sidecar, 'utf8') === signature);
      if (cached.size > 0 && cached.mtimeMs >= Math.max(...sources) && sameLayout) return { file: target, fresh: false };
    } catch {
      // Kopie ještě není.
    }
    mkdirSync(this.uploadCacheDir(), { recursive: true });
    const part = `${target}.part`;
    if (camera || pip) {
      const total = clip.durationSeconds > 0 ? clip.durationSeconds : (await probe(clip.file).catch(() => null))?.durationSeconds ?? 0;
      if (!(total > 0)) throw new Error('unknown length');
      // Zapečení kamery = překódování celého klipu (edit.ts), zvuk jen smíchaná stopa.
      const tmp = `${part}${webm ? '.webm' : '.mp4'}`;
      await trimClip(clip.file, tmp, { start: 0, end: total, mute: false, videoMbps: this.settings.get().videoMbps, audio: 'mix', audioTracks: clip.audioTracks, firstAudioOnly: true, camera, pip, low: true }, progress);
      renameSync(tmp, target);
      writeFileSync(sidecar, signature);
      log(`${basename(clip.file)}: zapečeno do kopie k nahrání -${camera ? ` kamera (${Math.round(camera.w * 100)} % šířky, ${camera.shape})` : ''}${pip ? ` obraz v obraze${pip.swapped ? ' (prohozený)' : ''}` : ''}`);
      return { file: target, fresh: true };
    }
    rmSync(sidecar, { force: true });
    await runFfmpeg(
      ['-loglevel', 'error', '-y', '-i', clip.file, '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', ...(webm ? ['-f', 'webm'] : ['-movflags', '+faststart', '-f', 'mp4']), part],
      10 * 60 * 1000
    );
    renameSync(part, target);
    log(`nahrání: ${basename(clip.file)} jde na Kine jen se smíchaným zvukem (${clip.audioTracks?.join(' + ')} -> mix)`);
    return { file: target, fresh: true };
  }

  private releaseUploadFile(clipId: string): void {
    for (const ext of ['.mp4', '.webm', '.mp4.cam.json', '.webm.cam.json']) rmSync(join(this.uploadCacheDir(), `${clipId}${ext}`), { force: true });
  }

  /** Po startu: kopie k nahrání, které už nic nenahrává (klip nahraný, smazaný, zrušený). */
  private purgeUploadCache(): void {
    let names: string[];
    try {
      names = readdirSync(this.uploadCacheDir());
    } catch {
      return;
    }
    for (const name of names) {
      const id = name.replace(/\.cam\.json$/, '').replace(/\.(mp4|webm)(\.part)?$/, '');
      const clip = this.library.get(id);
      const pending = !!clip && !clip.deletedAt && !!clip.upload && ['queued', 'paused', 'uploading'].includes(clip.upload.state);
      if (!pending || name.endsWith('.part')) rmSync(join(this.uploadCacheDir(), name), { force: true });
    }
  }

  /** Kdy naposledy spadla snímací stránka (restart nejvýš 3x za 10 minut, ať se appka necyklí). */
  private captureCrashes: number[] = [];

  /**
   * Snímání spadlo za běhu (snímací stránka, ovladač grafiky, pád hry,
   * obrazovka přestala posílat obraz): zásobník se za pár sekund sám rozjede
   * znovu, pokud má běžet - jinak by hráč do konce hry přišel o všechny
   * klipy, aniž by to věděl. Rozjetá nahrávka zápasu se při tom odloží a slepí.
   */
  private restartAfterCrash(): void {
    const now = Date.now();
    this.captureCrashes = this.captureCrashes.filter((at) => now - at < 10 * 60 * 1000);
    if (this.captureCrashes.length >= 3) {
      log('snímací stránka padá opakovaně - sama se už znovu nerozjede');
      return;
    }
    this.captureCrashes.push(now);
    setTimeout(() => {
      const s = this.settings.get();
      const wanted = !this.paused && (s.detection !== 'games' || !!this.games.current());
      if (!wanted || this.capture.state !== 'error') return;
      log('snímání se po chybě rozjíždí znovu');
      void (async () => {
        // Nejdřív úklid (po chybě bez pádu stránky běží staré generace dál), pak čistý start.
        await this.capture.stop().catch(() => undefined);
        await this.capture.start();
      })().then(
        () => void this.toast.show(this.t('toastCaptureRecovered'), 'ok'),
        () => undefined
      );
    }, 3000);
  }

  /** Zastaví zásobník, ale nejdřív uloží rozjetou nahrávku - jinak by kousky zmizely s ním. */
  private async stopCapture(reason: 'game-ended' | 'buffer-off' | 'quit'): Promise<void> {
    // Vysílání běží na stejném snímání - vypnout zásobník by ukončilo i vysílání.
    if (reason !== 'quit' && this.live?.active()) {
      void this.toast.show(this.t('toastLiveKeepsCapture'), 'warn');
      return;
    }
    if (this.capture.recordingInfo() || this.finishingRecording) await this.finishRecording(reason);
    await this.capture.stop();
  }

  // ---- živé vysílání -------------------------------------------------------------

  /** Tlačítko Vysílat (okno) / lišta: začne vysílat na kanál přihlášeného hráče. */
  async startLive(opts: { title?: unknown; quality?: unknown }): Promise<LiveStatus> {
    const s = this.settings.get();
    const quality = (LIVE_QUALITIES as readonly string[]).includes(String(opts?.quality)) ? (opts.quality as LiveQuality) : s.liveQuality;
    const title = String(opts?.title ?? '').trim().slice(0, 100) || s.liveTitle || this.games.current()?.name || this.t('liveDefaultTitle');
    if (!this.auth.current() && !(TEST_MODE && process.env.KINE_TEST_LIVE_URL)) throw new Error('not-logged-in');
    this.settings.update({ liveTitle: title, liveQuality: quality });
    if (!this.live.active()) {
      this.liveStartedCapture = this.capture.state !== 'on';
      // Každé vysílání začíná se hrou na obrazovce, mikrofonem zapnutým a obrazem v obraze vidět.
      this.liveBrb = false;
      this.liveMicMuted = false;
      this.livePipHidden = false;
    }
    // Pozastavené nahrávání (po spuštění / ručně) vysílání zapne - snímání potřebuje.
    if (this.paused) this.paused = false;
    const status = await this.live.start({
      title,
      quality,
      description: s.liveDescription,
      category: s.liveCategory,
      bitrateKbps: s.liveBitrateKbps,
      game: s.liveGameAudio,
      mic: s.liveMic,
      scene: this.liveScene(),
    });
    // Scéna s vlastním zdrojem (jiný monitor / aplikace) přepne snímání hned na začátku vysílání.
    void this.applyCaptureSource();
    if (s.liveOpenPage) this.openLivePage();
    return status;
  }

  async stopLive(): Promise<void> {
    await this.live.stop('user');
    this.liveBrb = false;
    this.liveMicMuted = false;
    this.livePipHidden = false;
  }

  /** Co je ve vysílání vidět a slyšet (scéna: hra s kamerou / jen kamera / text; "Hned jsem zpět", ztlumený mikrofon). */
  private liveScene(): LiveScene {
    const s = this.settings.get();
    const scene = this.activeScene();
    const composed = composeScene(scene, s, {
      brb: this.liveBrb,
      brbText: s.liveBrbText.trim() || this.t('liveBrbDefault'),
      micMuted: this.liveMicMuted || (this.liveBrb && s.liveBrbMuteMic),
      defaultText: this.t('sceneStartingText'),
    });
    // Rámeček kamery podle nastavení; obraz v obraze ve scénách s hrou (když ho hráč nevypnul z panelu).
    if (composed.camera) composed.camera = { ...composed.camera, frame: this.sceneFrame(s.cameraFrame) };
    const pipOn = s.clipPip && !!s.clipPipSource && s.livePip && !composed.brb && scene.kind === 'source' && !this.livePipHidden;
    composed.pip = pipOn ? { x: s.clipPipX, y: s.clipPipY, w: s.clipPipW, frame: this.sceneFrame(s.pipFrame) } : null;
    return composed;
  }

  /** Obraz v obraze schovaný jen pro tohle vysílání (tlačítko v ovládání vysílání). */
  private livePipHidden = false;

  // ---- obraz v obraze (druhý monitor / okno) -----------------------------------------

  private pipState: Status['pip'] = null;
  private pipRetryTimer: ReturnType<typeof setInterval> | null = null;
  private pipApplying: Promise<void> = Promise.resolve();

  /**
   * Srovná obraz v obraze se snímáním: zapnutý a vybraný zdroj + běžící
   * snímání = najít zdroj (okno podle názvu, jako u hlavního zdroje) a poslat
   * snímací stránce. Zavřená aplikace = "chybí", zkouší se každých 5 s.
   */
  applyPip(): Promise<void> {
    this.pipApplying = this.pipApplying.then(() => this.doApplyPip()).catch((e) => log(`obraz v obraze: ${(e as Error).message}`));
    return this.pipApplying;
  }

  private async doApplyPip(): Promise<void> {
    const s = this.settings.get();
    const ref = s.clipPip ? s.clipPipSource : null;
    if (!ref || this.capture.state !== 'on') {
      this.capture.setPip(null);
      this.setPipState(null);
      return;
    }
    let source: Electron.DesktopCapturerSource | null = null;
    let label: string | null = null;
    if (ref.kind === 'window') {
      const own = this.ownMediaSourceIds();
      const windows = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).filter((w) => !own.has(w.id));
      source = pickWindowSource(windows, ref);
      label = source?.name || ref.name;
    } else {
      const screens = await this.screenSources();
      source = pickScreenSource(screens, this.displayRefs(), ref.displayId);
      label = source ? this.screenSourceLabel(source, screens) : null;
    }
    if (this.capture.state !== 'on') return;
    if (!source) {
      this.capture.setPip(null);
      this.setPipState({ state: 'missing', label: ref.kind === 'window' ? ref.name : label });
      return;
    }
    this.capture.setPip(source.id);
    if (!this.pipState || this.pipState.state !== 'on' || this.pipState.label !== label) this.setPipState({ state: this.pipState?.state === 'on' ? 'on' : 'starting', label });
  }

  private setPipState(state: Status['pip']): void {
    this.pipState = state;
    const missing = state?.state === 'missing' || state?.state === 'error';
    if (missing && !this.pipRetryTimer) {
      this.pipRetryTimer = setInterval(() => void this.applyPip(), 5000);
      this.pipRetryTimer.unref?.();
    } else if (!missing && this.pipRetryTimer) {
      clearInterval(this.pipRetryTimer);
      this.pipRetryTimer = null;
    }
    this.pushStatusSoon();
  }

  /** Snímací stránka hlásí stav obrazu v obraze. */
  private onPipState(state: 'on' | 'ended' | 'error', message: string | null): void {
    if (state === 'on') this.setPipState({ state: 'on', label: this.pipState?.label ?? null });
    else {
      // Zavřené okno / nejde otevřít: zdroj se zahodí a za chvíli se hledá znovu.
      this.capture.setPip(null);
      this.setPipState({ state: state === 'ended' ? 'missing' : 'error', label: this.pipState?.label ?? null });
      if (message) log(`obraz v obraze: ${message}`);
    }
    if (this.live.active()) this.live.setScene(this.liveScene());
  }

  // ---- co se nahrává (monitor / aplikace) a scény vysílání ----------------------------------

  private activeScene(): LiveSceneDef {
    const s = this.settings.get();
    return findScene(s.liveScenes, s.liveSceneId);
  }

  private sceneName(scene: LiveSceneDef): string {
    if (scene.name) return scene.name;
    return this.t(scene.kind === 'camera' ? 'sceneDefaultCamera' : scene.kind === 'text' ? 'sceneDefaultText' : 'sceneDefaultGame');
  }

  /** Co má snímání nahrávat: hlavní zdroj (Záznam), během vysílání zdroj scény, která ho má. */
  private wantedSource(): CaptureSourceRef {
    const s = this.settings.get();
    return effectiveSource(mainSource(s), this.activeScene(), this.live?.active() ?? false, this.sourceState?.ref ?? null);
  }

  /** Okna appky samotné - do výběru aplikací nepatří (nahrávat sám sebe nedává smysl). */
  private ownMediaSourceIds(): Set<string> {
    const ids = new Set<string>();
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) ids.add(win.getMediaSourceId());
      } catch {
        // okno bez zdroje
      }
    }
    return ids;
  }

  /** Popis monitoru jako ve výběru ("Monitor 2 (2560×1440)"). */
  private displayLabel(d: Electron.Display, index: number): string {
    return `${d.label || this.t('displayN', { n: index + 1 })} (${d.size.width}×${d.size.height})`;
  }

  /** Popis zdroje obrazovky z desktopCapturer (podle display_id, jinak podle pořadí). */
  private screenSourceLabel(source: Electron.DesktopCapturerSource, all: Electron.DesktopCapturerSource[]): string {
    const displays = screen.getAllDisplays();
    let index = displays.findIndex((d) => String(d.id) === source.display_id);
    if (index < 0 && all.every((x) => !x.display_id)) index = all.findIndex((x) => x.id === source.id);
    return index >= 0 && displays[index] ? this.displayLabel(displays[index], index) : source.name;
  }

  /**
   * Monitor / okno -> zdroj z desktopCapturer. Aplikace, která není otevřená,
   * se nahradí hlavním monitorem (info.missing = její název).
   */
  private async resolveSource(ref: CaptureSourceRef): Promise<{ source: Electron.DesktopCapturerSource; kind: 'screen' | 'window'; info: CaptureSourceInfo } | null> {
    if (ref.kind === 'window') {
      const own = this.ownMediaSourceIds();
      const windows = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).filter((w) => !own.has(w.id));
      const win = pickWindowSource(windows, ref);
      if (win) return { source: win, kind: 'window', info: { kind: 'window', label: win.name || ref.name, key: sourceKey(ref) } };
      const fallback = await this.resolveSource({ kind: 'screen', displayId: this.settings.get().displayId });
      return fallback ? { ...fallback, info: { ...fallback.info, key: sourceKey(ref), missing: ref.name || '?' } } : null;
    }
    const screens = await this.screenSources();
    const source = pickScreenSource(screens, this.displayRefs(), ref.displayId);
    if (!source) return null;
    if (ref.displayId && source.display_id !== ref.displayId) log(`monitor ${ref.displayId}: zdroj podle pořadí (${source.name})`);
    return { source, kind: 'screen', info: { kind: 'screen', label: this.screenSourceLabel(source, screens), key: sourceKey(ref) } };
  }

  /** Zdroj, na kterém se snímání rozjíždí (výběr obrazovky pro getDisplayMedia / starší cestu). */
  private async startingSource(): Promise<{ source: Electron.DesktopCapturerSource; kind: 'screen' | 'window'; info: CaptureSourceInfo } | null> {
    const ref = this.wantedSource();
    const resolved = await this.resolveSource(ref);
    if (!resolved) return null;
    const wasMissing = this.sourceState?.info.missing;
    this.sourceState = { wantedKey: sourceKey(ref), ref, actualId: resolved.source.id, info: resolved.info };
    if (resolved.info.missing && wasMissing !== resolved.info.missing) this.warnSourceMissing(resolved.info);
    setTimeout(() => {
      this.updateSourceRetry();
      this.pushStatus();
    }, 0);
    return resolved;
  }

  private warnSourceMissing(info: CaptureSourceInfo): void {
    log(`aplikace "${info.missing}" není otevřená - nahrává se ${info.label}`);
    void this.toast.show(this.t('toastSourceMissing', { app: info.missing ?? '', display: info.label }), 'warn', { onClick: () => this.openSettings('settings') });
  }

  /** Srovná snímání se zdrojem, který se chce (změna v Záznamu, scéna, začátek / konec vysílání, zavřená aplikace). */
  private applyCaptureSource(force = false): Promise<void> {
    const run = this.sourceApplying.then(() => this.doApplyCaptureSource(force));
    this.sourceApplying = run.catch((e) => log(`zdroj obrazu: ${(e as Error).message}`));
    return this.sourceApplying;
  }

  private async doApplyCaptureSource(force: boolean): Promise<void> {
    if (this.capture.state !== 'on') return;
    const ref = this.wantedSource();
    const key = sourceKey(ref);
    if (!force && this.sourceState?.wantedKey === key) return;
    const resolved = await this.resolveSource(ref);
    if (!resolved || this.capture.state !== 'on') return;
    const prev = this.sourceState;
    if (prev && prev.actualId === resolved.source.id) {
      // Pořád to samé (aplikace pořád není, nahrává se dál monitor) - jen si to poznamenat.
      this.sourceState = { wantedKey: key, ref, actualId: resolved.source.id, info: resolved.info };
      this.updateSourceRetry();
      this.pushStatus();
      return;
    }
    this.sourceSwitchFailed = false;
    await this.capture.switchSource(resolved.source.id, resolved.kind);
    if (this.sourceSwitchFailed) {
      this.sourceSwitchFailed = false;
      void this.toast.show(this.t('toastSourceFailed', { source: resolved.info.label }), 'warn');
      return;
    }
    this.sourceState = { wantedKey: key, ref, actualId: resolved.source.id, info: resolved.info };
    log(`snímání nahrává: ${resolved.info.label}${resolved.info.missing ? ` (místo "${resolved.info.missing}")` : ''}`);
    if (resolved.info.missing && prev?.info.missing !== resolved.info.missing) this.warnSourceMissing(resolved.info);
    this.updateSourceRetry();
    this.pushStatus();
  }

  /** Dokud chtěná aplikace není otevřená, zkouší se každých 5 s (pak se na ni snímání přepne samo). */
  private updateSourceRetry(): void {
    const missing = !!this.sourceState?.info.missing && this.capture.state === 'on';
    if (missing && !this.sourceRetryTimer) {
      this.sourceRetryTimer = setInterval(() => void this.applyCaptureSource(true), 5000);
      this.sourceRetryTimer.unref?.();
    } else if (!missing && this.sourceRetryTimer) {
      clearInterval(this.sourceRetryTimer);
      this.sourceRetryTimer = null;
    }
  }

  /** Monitory a okna s náhledy pro okno "Co nahrávat" (jako sdílení obrazovky na Discordu). */
  private async listCaptureSources(): Promise<{ screens: CaptureSourceOption[]; windows: CaptureSourceOption[] }> {
    const own = this.ownMediaSourceIds();
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true });
    const screensRaw = sources.filter((x) => x.id.startsWith('screen:'));
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay().id;
    const noIds = screensRaw.every((x) => !x.display_id);
    const thumb = (img: Electron.NativeImage | null | undefined) => (img && !img.isEmpty() ? `data:image/jpeg;base64,${img.toJPEG(72).toString('base64')}` : '');
    const screens: CaptureSourceOption[] = displays.map((d, i) => {
      const src = screensRaw.find((x) => x.display_id === String(d.id)) ?? (noIds ? screensRaw[i] : undefined);
      return { kind: 'screen', displayId: String(d.id), label: this.displayLabel(d, i), primary: d.id === primary, width: d.size.width, height: d.size.height, thumb: thumb(src?.thumbnail) };
    });
    const windows: CaptureSourceOption[] = sources
      .filter((x) => x.id.startsWith('window:') && !own.has(x.id) && x.name.trim())
      .slice(0, 60)
      .map((x) => ({ kind: 'window', id: x.id, name: x.name.trim().slice(0, 200), thumb: thumb(x.thumbnail), icon: x.appIcon && !x.appIcon.isEmpty() ? x.appIcon.resize({ width: 32 }).toDataURL() : null }));
    return { screens, windows };
  }

  /** Scéna vysílání: tlačítko v záložce Živě, lišta, zkratka. Bez vysílání = scéna, kterou vysílání začne. */
  setLiveScene(id: unknown): boolean {
    const s = this.settings.get();
    const scene = s.liveScenes.find((x) => x.id === id);
    if (!scene) return false;
    if (s.liveSceneId !== scene.id) this.settings.update({ liveSceneId: scene.id });
    if (this.live.active()) void this.toast.show(this.t('toastScene', { scene: this.sceneName(scene) }), 'ok', { sound: true });
    return true;
  }

  /** Zkratka "Další scéna" - jen během vysílání. */
  nextLiveScene(): void {
    if (!this.live.active()) {
      void this.toast.show(this.t('toastSceneNotLive'), 'warn');
      return;
    }
    const s = this.settings.get();
    this.setLiveScene(nextSceneId(s.liveScenes, s.liveSceneId));
  }

  /** Náhled v okně appky (co se nahrává / co vidí diváci) - jen když ho okno ukazuje. */
  setPreviewWant(want: unknown): void {
    const kind = want === 'screen' || want === 'record' || want === 'live' ? (want as PreviewKind) : null;
    this.previewWant = kind;
    this.capture.setPreview(kind);
  }

  /** Obrazovka "Hned jsem zpět": schová hru i kameru (soukromí, pauza) - zkratka, lišta, záložka Živě. */
  toggleLiveBrb(force?: boolean): boolean {
    const state = this.live.current().state;
    if (state !== 'live' && state !== 'reconnecting' && state !== 'starting') {
      void this.toast.show(this.t('toastBrbNotLive'), 'warn');
      return false;
    }
    this.liveBrb = force ?? !this.liveBrb;
    this.live.setScene(this.liveScene());
    void this.toast.show(this.t(this.liveBrb ? 'toastBrbOn' : 'toastBrbOff'), 'ok', { sound: true });
    this.pushStatus();
    return this.liveBrb;
  }

  /** Schová / ukáže obraz v obraze jen ve vysílání (klipy ho nahrávají dál). */
  setLivePipHidden(hidden: boolean): boolean {
    if (!this.live.active()) return false;
    this.livePipHidden = !!hidden;
    this.live.setScene(this.liveScene());
    this.pushStatus();
    return this.livePipHidden;
  }

  /**
   * Rychlý ovladač vysílání v malém okně navrchu (scény, "Hned jsem zpět",
   * mikrofon, kamera, obraz v obraze, klip) - pro hraní na jednom monitoru.
   * Stejná stránka jako hlavní okno, jen s ?view=quick.
   */
  /**
   * Panel ze záložky Živě ve vlastním okně (0.30.0): stejná stránka appky, jen s jedním panelem
   * (?view=panel&panel=…). Okno je vždy navrchu, ať jde mít vedle hry; jeden panel = jedno okno.
   */
  private panelWindows = new Map<string, BrowserWindow>();
  openPanelWindow(idRaw: unknown): boolean {
    const id = String(idRaw ?? '');
    if (!LIVE_PANEL_IDS.includes(id)) return false;
    const open = this.panelWindows.get(id);
    if (open && !open.isDestroyed()) {
      open.show();
      open.focus();
      return true;
    }
    const win = new BrowserWindow({
      width: 420,
      height: 520,
      minWidth: 300,
      minHeight: 220,
      title: this.t('tabLive'),
      backgroundColor: '#050506',
      autoHideMenuBar: true,
      icon: this.appIcon(),
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, spellcheck: false },
    });
    win.setMenuBarVisibility(false);
    win.setAlwaysOnTop(true, 'floating');
    this.panelWindows.set(id, win);
    win.on('closed', () => {
      if (this.panelWindows.get(id) === win) this.panelWindows.delete(id);
    });
    win.on('page-title-updated', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    void win.loadFile(join(RENDERER_DIR, 'settings.html'), { query: { view: 'panel', panel: id } });
    return true;
  }

  /**
   * Seznam obrazovek ke snímání. Na Waylandu každý dotaz otevře okno systému "Co chceš sdílet?" -
   * proto se tam výsledek pamatuje po dobu běhu appky (jedno potvrzení místo okna při každém startu
   * nahrávání). Když snímání selže, zapomene se a příště se systém zeptá znovu. Jinde (X11, Windows,
   * macOS) se ptá pokaždé jako dřív.
   */
  private waylandScreens: Electron.DesktopCapturerSource[] | null = null;
  private async screenSources(): Promise<Electron.DesktopCapturerSource[]> {
    if (!isWayland()) return desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    if (this.waylandScreens && this.waylandScreens.length > 0) return this.waylandScreens;
    const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    this.waylandScreens = screens.length > 0 ? screens : null;
    return screens;
  }

  private quickWindow: BrowserWindow | null = null;
  openQuickWindow(): void {
    if (this.quickWindow && !this.quickWindow.isDestroyed()) {
      this.quickWindow.show();
      this.quickWindow.focus();
      return;
    }
    const win = new BrowserWindow({
      width: 340,
      height: 460,
      minWidth: 260,
      minHeight: 240,
      title: this.t('quickWindowTitle'),
      backgroundColor: '#050506',
      autoHideMenuBar: true,
      icon: this.appIcon(),
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, spellcheck: false },
    });
    win.setMenuBarVisibility(false);
    win.setAlwaysOnTop(true, 'floating');
    this.quickWindow = win;
    win.on('closed', () => {
      if (this.quickWindow === win) this.quickWindow = null;
    });
    win.on('page-title-updated', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    void win.loadFile(join(RENDERER_DIR, 'settings.html'), { query: { view: 'quick' } });
  }

  /** Ztlumí / zapne mikrofon jen ve vysílání (klipy se nemění). */
  setLiveMicMuted(muted: boolean): boolean {
    if (!this.live.active()) return false;
    this.liveMicMuted = !!muted;
    this.live.setScene(this.liveScene());
    void this.toast.show(this.t(this.liveMicMuted ? 'toastLiveMicMuted' : 'toastLiveMicOn'), 'ok', { sound: true });
    this.pushStatus();
    return this.liveMicMuted;
  }

  /**
   * Kine se přestěhovalo na vlastní doménu: web hlásí novou hlavní adresu
   * (/api/desktop/config) a appka na ni přejde, když tam běží stejné Kine
   * (src/main/siteMove.ts). Přihlášení zůstává; okno Kine se načte znovu.
   */
  private async followSiteMove(): Promise<void> {
    // Testy (e2e) mluví s napodobeným webem - adresa se jim nemění.
    if (TEST_MODE) return;
    const current = this.settings.get().siteUrl;
    const next = await checkSiteMove(current, this.kineFetch as unknown as Parameters<typeof checkSiteMove>[1]).catch(() => null);
    if (!next || next === this.settings.get().siteUrl) return;
    log(`Kine má novou adresu: ${current} -> ${next}`);
    this.settings.update({ siteUrl: next });
  }

  /** Stránka vysílání na Kine (diváci, chat) - v Kine do PC v okně, v Klipovači v prohlížeči. */
  openLivePage(): void {
    const url = this.live.current().watchUrl;
    const site = this.settings.get().siteUrl;
    this.openKine(url && url.startsWith(site) ? url.slice(site.length) : '/live');
  }

  /** Okno s dialogem Vysílat (z lišty u hodin). */
  openLiveDialog(): void {
    this.openSettings('live');
  }

  /** Záznam posledního vysílání na Kine (karta v záložce Živě, okénko). */
  openLiveRecording(): void {
    const video = this.live.current().ended?.video;
    this.openKine(video ? `/watch/${video.id}` : '/live');
  }

  /** Zveřejnit záznam posledního vysílání (karta v záložce Živě). */
  async publishLiveRecording(opts: { title?: unknown; visibility?: unknown }): Promise<void> {
    const s = this.settings.get();
    const visibility = (VISIBILITIES as readonly string[]).includes(String(opts?.visibility)) ? (opts.visibility as Visibility) : 'public';
    await this.live.publishRecording({ title: typeof opts?.title === 'string' ? opts.title : undefined, visibility, language: s.videoLanguage });
  }

  /**
   * Záznam vysílání do PC (karta skončeného vysílání -> Stáhnout do PC): MP4
   * od Cloudflare do složky s klipy, náhled a do knihovny jako nahrávka.
   * Stahuje se do ".part" a přejmenuje až celé - napůl stažený soubor se
   * v knihovně nikdy neobjeví.
   */
  async saveStreamRecording(info: { url: string; title: string; endedAt: number; onProgress: (percent: number | null) => void }): Promise<string> {
    const dir = this.settings.clipsDir();
    mkdirSync(dir, { recursive: true });
    const ended = new Date(info.endedAt);
    const base = `${clipFileBase(ended, null)} ${safeFilePart(info.title || 'Kine', 40)} (${safeFilePart(this.t('liveRecordingFileWord'), 20)})`;
    let file = join(dir, `${base}.mp4`);
    for (let n = 2; existsSync(file); n++) file = join(dir, `${base} ${n}.mp4`);
    const part = `${file}.part`;
    const res = await fetch(info.url, { signal: AbortSignal.timeout(6 * 3600 * 1000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    let received = 0;
    let reportedAt = 0;
    // Počítadlo pro procenta; pipeline hlídá chyby na obou stranách (plný disk, zamčený soubor,
    // přerušené spojení) - bez ní by zápis po chybě čekal donekonečna a karta visela.
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        received += chunk.length;
        const now = Date.now();
        if (now - reportedAt > 400) {
          reportedAt = now;
          info.onProgress(total > 0 ? Math.min(99, Math.round((received / total) * 100)) : null);
        }
        done(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), counter, createWriteStream(part));
      if (total > 0 && received < total) throw new Error('download incomplete');
      renameSync(part, file);
    } catch (e) {
      // Napůl stažený soubor pryč - v knihovně se nikdy neobjeví a nezabírá místo.
      try {
        rmSync(part, { force: true });
      } catch {
        // nic
      }
      throw e;
    }
    const probed = await probe(file);
    const duration = probed.durationSeconds ?? 0;
    const thumbsDir = join(app.getPath('userData'), 'thumbs');
    mkdirSync(thumbsDir, { recursive: true });
    const thumb = join(thumbsDir, `${basename(file, '.mp4')}-${Date.now().toString(36)}.jpg`);
    const thumbOk = await makeThumbnail(file, thumb, Math.min(5, duration / 2));
    const clip: Clip = {
      id: randomUUID(),
      file,
      thumb: thumbOk ? thumb : null,
      title: `${info.title || 'Kine'} · ${this.t('liveRecordingFileWord')}`.slice(0, 150),
      game: null,
      createdAt: new Date(Math.max(0, info.endedAt - duration * 1000)).toISOString(),
      addedAt: new Date().toISOString(),
      durationSeconds: duration,
      sizeBytes: statSync(file).size,
      width: probed.width,
      height: probed.height,
      sessionId: 'live-' + randomUUID(),
      upload: null,
      kind: 'recording',
    };
    this.library.add(clip);
    this.pushStatus();
    log(`záznam vysílání stažený: ${file} (${Math.round(duration)} s)`);
    return file;
  }

  async downloadLiveRecording(): Promise<void> {
    await this.live.downloadRecording();
  }

  async discardLiveRecording(): Promise<void> {
    await this.live.discardRecording();
  }

  /** Co se záznamem po skončení vysílání - nastavení žije na Kine (stejné jako ve studiu na webu). */
  async liveAfterStream(): Promise<LiveAfterStream | null> {
    if (!this.auth.current()) return null;
    try {
      const setup = await this.kineApi.liveSetup();
      return {
        value: setup.recordingVisibility,
        supported: setup.recordingAutoSupported,
        ...(setup.stream && setup.stream.thumbnailUrl !== undefined ? { thumbnailUrl: setup.stream.thumbnailUrl } : {}),
      };
    } catch (e) {
      log(`vysílání: nastavení záznamu nejde načíst: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Vlastní náhled přenosu (záložka Živě): obrázek už zmenšený na 1280×720
   * (JPEG, zmenšuje ho okno appky stejně jako studio na webu) -> Kine.
   */
  async setLiveThumbnail(bytes: unknown): Promise<{ thumbnailUrl: string | null }> {
    if (!this.auth.current()) throw new Error('login');
    const jpeg =
      bytes instanceof Uint8Array
        ? bytes
        : bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : ArrayBuffer.isView(bytes)
            ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : new Uint8Array(0);
    if (!looksLikeLiveThumbnail(jpeg)) throw new Error('not-jpeg');
    try {
      const result = await this.kineApi.liveSetThumbnail(jpeg);
      log(`vysílání: vlastní náhled uložený (${Math.round(jpeg.length / 1024)} kB)`);
      return result;
    } catch (e) {
      log(`vysílání: náhled nejde uložit: ${(e as Error).message}`);
      throw e;
    }
  }

  async removeLiveThumbnail(): Promise<void> {
    if (!this.auth.current()) throw new Error('login');
    try {
      await this.kineApi.liveRemoveThumbnail();
      log('vysílání: náhled zase snímek z vysílání');
    } catch (e) {
      log(`vysílání: náhled nejde odebrat: ${(e as Error).message}`);
      throw e;
    }
  }

  async setLiveAfterStream(value: unknown): Promise<LiveAfterStream | null> {
    if (!this.auth.current()) return null;
    const visibility = (VISIBILITIES as readonly string[]).includes(String(value)) ? (value as Visibility) : null;
    try {
      const result = await this.kineApi.liveSetRecordingVisibility(visibility);
      this.live.setAutoPublish(result.supported && result.value !== null);
      log(`vysílání: po skončení ${result.value ?? 'nechat ve studiu'}${result.supported ? '' : ' (Kine to zatím neumí)'}`);
      return result;
    } catch (e) {
      log(`vysílání: nastavení záznamu nejde uložit: ${(e as Error).message}`);
      throw e;
    }
  }

  /**
   * Chat vlastního vysílání v malém okně (jako "popout chat" na Twitchi):
   * jde dát na druhý monitor, nebo nechat nahoře nad hrou v okně bez
   * rámečku. Relace je stejná jako u Kine v okně; přihlášení appky se do
   * něj předá jednorázovým tokenem (/connect/app), ať jde i psát.
   */
  async openLiveChat(): Promise<void> {
    const account = this.auth.current();
    const watchUrl = this.live.current().watchUrl;
    const ownerId = watchUrl?.split('/live/')[1]?.split(/[/?#]/)[0] || account?.userId || null;
    if (!ownerId) {
      this.openSettings('account');
      return;
    }
    const onTop = this.settings.get().liveChatOnTop;
    if (this.chatWindow && !this.chatWindow.isDestroyed()) {
      this.chatWindow.setAlwaysOnTop(onTop, 'floating');
      this.chatWindow.show();
      this.chatWindow.focus();
      return;
    }
    const site = this.settings.get().siteUrl;
    const chatPath = `/live/${encodeURIComponent(ownerId)}/chat`;
    const win = new BrowserWindow({
      width: 380,
      height: 640,
      minWidth: 280,
      minHeight: 320,
      title: this.t('liveChatWindowTitle'),
      backgroundColor: '#0b0b0d',
      autoHideMenuBar: true,
      icon: this.appIcon(),
      webPreferences: { partition: KINE_WEB_PARTITION, contextIsolation: true, sandbox: true, spellcheck: true },
    });
    win.setMenuBarVisibility(false);
    win.setAlwaysOnTop(onTop, 'floating');
    this.chatWindow = win;
    win.on('closed', () => {
      if (this.chatWindow === win) this.chatWindow = null;
    });
    win.on('page-title-updated', (e) => e.preventDefault());
    win.webContents.setUserAgent(`${win.webContents.getUserAgent()} KineDesktop/${app.getVersion()}`);
    // Odkazy z chatu do prohlížeče; okno zůstává u chatu.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    // Okno zůstává na Kine: cizí web (odkaz i přesměrování serverem) jde do prohlížeče, nic jiného nikam.
    this.guardNavigation(win.webContents, (target) => {
      if (this.isKineSite(target)) return false;
      if (/^https?:/i.test(target)) void shell.openExternal(target);
      return true;
    });
    let url = site + chatPath;
    if (account) {
      try {
        const th = await this.auth.webLinkToken();
        if (th) url = `${site}/connect/app?th=${encodeURIComponent(th)}&next=${encodeURIComponent(chatPath)}`;
      } catch (e) {
        log(`chat v okně: přihlášení se nepředalo (${(e as Error).message}) - jen ke čtení`);
      }
    }
    if (!win.isDestroyed()) void win.loadURL(url);
  }

  /** Po konci vysílání: zásobník, který rozjelo jen vysílání, se zase vypne. */
  private afterLive(): void {
    this.livePipHidden = false;
    // Konec vysílání: snímání se vrátí ke zdroji ze Záznamu (scéna mohla nahrávat jiný monitor / aplikaci).
    void this.applyCaptureSource();
    const s = this.settings.get();
    const keep = !this.paused && (s.detection === 'always' || (s.detection === 'games' && !!this.games.current()));
    // I ze stavu "chyba": snímací stránka by jinak zůstala viset (vysílání ji rozjelo, nikdo jiný ji nechce).
    if (this.liveStartedCapture && !keep && (this.capture.state === 'on' || this.capture.state === 'error')) void this.stopCapture('buffer-off');
    this.liveStartedCapture = false;
    this.pushStatus();
  }

  private liveErrorText(message: string | undefined): string {
    const clean = redactStreamKeys(cleanLiveError(message ?? ''));
    const key = liveErrorTextKey(clean);
    return this.t(key, key === 'liveErrOther' ? { message: clean.slice(0, 160) } : {});
  }

  private onLiveNotice(kind: 'live' | 'reconnecting' | 'ended' | 'failed' | 'slow' | 'recording' | 'compat', info: { error?: string; duration?: string; url?: string }): void {
    if (kind === 'live') void this.toast.show(this.t('toastLiveStarted'), 'ok', { notification: true, onClick: () => this.openLivePage() });
    else if (kind === 'compat') void this.toast.show(this.t('toastLiveCompat'), 'warn', { onClick: () => this.openSettings('live') });
    else if (kind === 'reconnecting') void this.toast.show(this.t('toastLiveReconnecting'), 'warn');
    else if (kind === 'ended') {
      // Klik vede na kartu záznamu v záložce Živě (zveřejnit na Kine / otevřít).
      const auto = !!this.live.current().ended?.autoPending;
      void this.toast.show(this.t(auto ? 'toastLiveEndedAuto' : 'toastLiveEndedPublish', { duration: info.duration ?? '' }), 'ok', { onClick: () => this.openSettings('live') });
    } else if (kind === 'recording') void this.toast.show(this.t('toastLiveRecordingOnKine'), 'ok', { notification: true, onClick: () => this.openLiveRecording() });
    else if (kind === 'slow') void this.toast.show(this.t('toastLiveSlow'), 'warn', { notification: true });
    else void this.toast.show(this.t('toastLiveFailed', { message: this.liveErrorText(info.error) }), 'error', { notification: true });
  }

  /**
   * Stisk zkratky (nebo automatický klip z herní události - `auto` s popiskem
   * série, třeba "Triple kill"). Klipy se řadí za sebe - dva rychlé stisky
   * = dva klipy. Automatický klip bez běžícího zásobníku se tiše vynechá.
   */
  /** Kdy naposledy vznikl klip (pauza mezi klipy - viz onClipHotkey). */
  private lastClipPress = 0;
  private hotkeyAdminToasted = false;

  /**
   * Hlídač zkratek pro hry spuštěné jako správce: když ho hráč už zapnul (i v dřívější instalaci),
   * rozjede se sám. Jinak se to stávajícím hráčům jednou nabídne (noví to mají v průvodci).
   */
  /**
   * Rychlá kontrola pro průvodce (a Nastavení): co by hráči zkazilo první klip. Mikrofon a kameru
   * si okno zjistí samo (zařízení vidí jen stránka).
   */
  healthCheck(): { id: string; state: 'ok' | 'warn' | 'bad' | 'info'; detail: string }[] {
    const s = this.settings.get();
    const out: { id: string; state: 'ok' | 'warn' | 'bad' | 'info'; detail: string }[] = [];
    const hk = s.clipHotkey ? this.hotkeys.available(s.clipHotkey) : 'invalid';
    out.push({ id: 'hotkey', state: hk === 'ok' ? 'ok' : 'bad', detail: hk === 'ok' ? hotkeyLabel(s.clipHotkey) : `${hotkeyLabel(s.clipHotkey)}: ${this.hotkeyReasonText(hk)}` });
    const cap = this.capture.state;
    out.push(
      cap === 'on'
        ? { id: 'capture', state: 'ok', detail: this.t('checkCaptureOn') }
        : cap === 'error'
          ? { id: 'capture', state: 'bad', detail: this.capture.error ?? '?' }
          : cap === 'starting'
            ? { id: 'capture', state: 'info', detail: this.t('toastCaptureStarting') }
            : { id: 'capture', state: 'info', detail: this.t(s.detection === 'games' ? 'checkCaptureWaitsGame' : 'checkCaptureOff') }
    );
    if (process.platform === 'win32') {
      out.push(
        !s.systemAudio
          ? { id: 'sound', state: 'warn', detail: this.t('checkSoundOff') }
          : this.loopback?.running() || this.loopback?.workedBefore()
            ? { id: 'sound', state: 'ok', detail: this.t('checkSoundOn') }
            : { id: 'sound', state: 'info', detail: this.t('checkSoundLater') }
      );
    }
    const free = freeDiskBytes(this.settings.clipsDir());
    out.push({ id: 'disk', state: isDiskLow(free) ? 'bad' : 'ok', detail: this.t('checkDiskFree', { free: formatBytes(free) }) });
    return out;
  }

  /**
   * Průběh hlasitosti stop klipu pro časovou osu editoru: pro každou stopu `buckets` špiček 0-1.
   * Klip se samostatnými stopami = hra / mikrofon / chat zvlášť, jinak jedna křivka ('mix').
   * Dlouhé nahrávky (nad 15 min) se nekreslí - dekódování by zbytečně trvalo.
   */
  private peaksCache = new Map<string, { size: number; tracks: { kind: string; peaks: number[] }[] }>();
  async clipPeaks(id: string, buckets = 700): Promise<{ kind: string; peaks: number[] }[]> {
    const clip = this.library.get(id);
    if (!clip || !(clip.durationSeconds > 0) || clip.durationSeconds > 900) return [];
    const cached = this.peaksCache.get(id);
    if (cached && cached.size === clip.sizeBytes) return cached.tracks;
    const layout = clip.audioTracks ?? [];
    const separate = layout.map((kind, i) => ({ kind: kind as string, i })).filter((x) => x.kind !== 'mix');
    const wanted: { kind: string; i: number | null }[] = separate.length >= 2 ? separate : [{ kind: 'mix', i: null }];
    const tracks: { kind: string; peaks: number[] }[] = [];
    for (const w of wanted) {
      const samples = await decodeAudioMono(clip.file, 0, clip.durationSeconds, 4000, w.i).catch(() => null);
      if (samples && samples.length > 0) tracks.push({ kind: w.kind, peaks: peakBuckets(samples, buckets) });
    }
    this.peaksCache.set(id, { size: clip.sizeBytes, tracks });
    if (this.peaksCache.size > 40) this.peaksCache.delete(this.peaksCache.keys().next().value as string);
    return tracks;
  }

  /** Údery a tichá místa ze zvuku klipu (jednou za klip a běh appky; soubor se pozná podle velikosti). */
  private momentsCache = new Map<string, { size: number; moments: AudioMoments; events: ClipEvent[] }>();
  private async aiMoments(clip: Clip): Promise<AudioMoments | null> {
    const cached = this.momentsCache.get(clip.id);
    if (cached && cached.size === clip.sizeBytes) return cached.moments;
    // Co nahlásila sama hra, má přednost před tím, co se dá jen uhodnout ze zvuku.
    // Hra, která nic nehlásí: přečte se, co sama napsala do obrazu (ELIMINATED, Victory Royale, Hole in one...).
    const measured = await this.measureMoments(clip);
    const seen = clip.events?.length ? null : await this.readClipScreen(clip, measured);
    const { moments, events } = withEvents(measured, clip.events?.length ? clip.events : seen?.events, clip.durationSeconds);
    if (moments) {
      this.momentsCache.set(clip.id, { size: clip.sizeBytes, moments, events });
      if (this.momentsCache.size > 200) this.momentsCache.delete(this.momentsCache.keys().next().value as string);
    }
    if (events.length > 0) log(`AI sestřih: ${basename(clip.file)} - hra nahlásila ${events.length} událostí`);
    return moments;
  }
  /**
   * Nápisy z obrazu klipu (screenWorker.ts, ve vlastním procesu s nízkou prioritou). Výsledek se uloží ke
   * klipu, takže se každý čte jen jednou. Když to nejde (starý procesor, chyba), sestřih jede dál bez nich.
   */
  private async readClipScreen(clip: Clip, measured: AudioMoments | null): Promise<ScreenRead | null> {
    if (clip.screen?.v === SCREEN_VERSION) return clip.screen;
    if (this.screenBroken || !(clip.durationSeconds > 0) || !clip.width || !clip.height) return null;
    const started = Date.now();
    this.broadcast('ai:progress', { stage: 'screen', index: 1, total: 1 });
    try {
      const child = utilityProcess.fork(join(__dirname, 'screenWorker.js'), [], { serviceName: 'Kine screen text', stdio: 'ignore' });
      const frames = await new Promise<ScreenFrame[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), SCREEN_BUDGET_MS + 30_000);
        child.on('message', (m: { frames?: ScreenFrame[]; error?: string }) => {
          clearTimeout(timer);
          if (m.frames) resolve(m.frames);
          else reject(new Error(m.error ?? '?'));
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`konec ${code}`));
        });
        child.postMessage({ ffmpeg: ffmpegPath(), file: clip.file, ocrDir: join(__dirname, '..', 'ocr'), width: clip.width, height: clip.height, ranges: screenRanges(clip.durationSeconds, measured?.peaks ?? []), budgetMs: SCREEN_BUDGET_MS });
      }).finally(() => child.kill());
      const read = { v: SCREEN_VERSION, ...readScreen(frames) };
      this.library.update(clip.id, { screen: read });
      log(`AI sestřih: nápisy v obraze ${basename(clip.file)} - ${read.events.length} událostí, ${read.banners.length} velkých nápisů (${frames.length} snímků za ${((Date.now() - started) / 1000).toFixed(1)} s)`);
      return read;
    } catch (e) {
      // Bez toho sestřih jede dál; po druhé chybě se to do restartu appky nezkouší (ať nezdržuje).
      this.screenFailures += 1;
      if (this.screenFailures >= 2) this.screenBroken = true;
      log(`AI sestřih: nápisy v obraze se nepřečetly (${(e as Error).message})`);
      return null;
    }
  }
  private screenFailures = 0;
  private screenBroken = false;

  private async measureMoments(clip: Clip): Promise<AudioMoments | null> {
    try {
      // Údery se hledají ve zvuku HRY, když ho klip má zvlášť - ve smíchané stopě je za úder každá slabika hovoru.
      const gameTrack = (clip.audioTracks ?? []).indexOf('game');
      const samples = await decodeAudioMono(clip.file, 0, Math.min(900, Math.max(1, clip.durationSeconds)), MOMENTS_SAMPLE_RATE, gameTrack > 0 ? gameTrack : null);
      const moments = audioMoments(samples, MOMENTS_SAMPLE_RATE);
      // Kde se v obraze nic nehýbe (tabulka, čekání) - zvuk to nepozná, když se u toho mluví.
      const gray = await decodeGrayFrames(clip.file, clip.durationSeconds, MOTION_W, MOTION_H, MOTION_FPS).catch(() => null);
      moments.still = gray ? stillRanges(gray) : [];
      if (gray) moments.motion = motionLevels(gray);
      log(`AI sestřih: zvuk ${basename(clip.file)} (${gameTrack > 0 ? 'stopa hry' : 'smíchaná stopa'}) - ${moments.peaks.length} úderů, ${moments.quiet.length} tichých míst, obraz stojí ${moments.still.reduce((n, r) => n + r.t1 - r.t0, 0).toFixed(0)} s z ${clip.durationSeconds.toFixed(0)}`);
      return moments;
    } catch (e) {
      log(`AI sestřih: rozbor zvuku ${basename(clip.file)} se nepovedl (${(e as Error).message})`);
      return null;
    }
  }

  private async startElevatedHotkeys(): Promise<void> {
    if (!this.elevated) return;
    try {
      await this.elevated.start();
    } catch (e) {
      log(`zkratky jako správce: ${(e as Error).message}`);
    }
    const s = this.settings.get();
    if (this.elevated.current() === 'off' && s.onboarded && !s.elevatedHotkeysOffered) {
      this.settings.update({ elevatedHotkeysOffered: true });
      this.addNotice({ id: 'hotkey-elevated-offer', text: this.t('elevatedOffer'), kind: 'info', tab: 'settings:hotkeys' });
    }
  }
  onClipHotkey(opts: { auto?: boolean; label?: string; voice?: VoicePhrase; test?: boolean } = {}): Promise<Clip | null> {
    // Čas stisku (klipy se řadí za sebe - značka v nahrávce patří ke stisku, ne k chvíli, kdy na klip přijde řada).
    const pressedAt = Date.now();
    // Pauza mezi klipy: druhý stisk hned po prvním (dvojitý stisk, klávesa + ovladač, automatický klip
    // ve stejnou chvíli) by uložil skoro stejný klip znovu - nepočítá se.
    const cooldown = this.settings.get().clipCooldownSeconds;
    if (!opts.test && cooldown > 0 && this.capture.state === 'on' && pressedAt - this.lastClipPress < cooldown * 1000) {
      log(`klip: další stisk ${pressedAt - this.lastClipPress} ms po předchozím - vynechán (pauza mezi klipy ${cooldown} s)`);
      if (!opts.auto) void this.toast.show(this.t('toastClipCooldown', { seconds: cooldown }), 'warn', { sound: false });
      return Promise.resolve(null);
    }
    if (this.capture.state === 'on' && !opts.test) this.lastClipPress = pressedAt;
    // Okénko a zvuk HNED při stisku ("Ukládám klip…") - dřív přišly až s hotovým souborem, i za 10 s.
    // Výsledek (uloženo / chyba) pak jen přepíše totéž okénko.
    let pending: ToastHandle | null = null;
    if (this.capture.state === 'on') {
      const saving = this.t('toastClipSaving', { seconds: this.effectiveClipSeconds() });
      const suffix = opts.label ?? (opts.voice ? this.t('toastVoiceSuffix') : null);
      pending = this.toast.pending(suffix ? `${saving} · ${suffix}` : saving);
      this.clipsSaving += 1;
      this.pushStatusSoon();
    }
    const run = async (): Promise<Clip | null> => {
      try {
        return await this.saveClip(opts, pressedAt, pending);
      } finally {
        if (pending) {
          this.clipsSaving = Math.max(0, this.clipsSaving - 1);
          this.pushStatusSoon();
        }
      }
    };
    const next = this.clipChain.then(run, run);
    this.clipChain = next.catch(() => undefined);
    return next;
  }

  /** Jeden klip ze zásobníku (fronta klipů - viz onClipHotkey). `pending` = okénko, které už visí od stisku. */
  private async saveClip(opts: { auto?: boolean; label?: string; voice?: VoicePhrase; test?: boolean }, pressedAt: number, pending: ToastHandle | null): Promise<Clip | null> {
    {
      const s = this.settings.get();
      const toggleLabel = hotkeyLabel(s.toggleHotkey);
      // Výsledek do okénka od stisku, nebo (když žádné není) nové okénko.
      const finish = (text: string, kind: 'ok' | 'warn' | 'error', options: ToastOptions = {}) => {
        if (pending) pending.done(text, kind, options);
        else void this.toast.show(text, kind, { ...options, sound: options.sound ?? true });
      };
      if (this.capture.state !== 'on') {
        if (opts.auto && !pending) return null;
        // Proč se nenahrává, říct pravdivě: chyba snímání a rozjíždění nejsou "žádná hra neběží".
        if (this.capture.state === 'error') finish(this.t('toastCaptureError', { message: this.capture.error ?? '?' }), 'error', { sound: false });
        else if (this.capture.state === 'starting') finish(this.t('toastCaptureStarting'), 'warn', { sound: false });
        else {
          const key: Key = s.detection === 'manual' ? 'toastNotCapturingManual' : 'toastNotCapturing';
          finish(this.t(key, { hotkey: toggleLabel }), 'warn', { sound: false });
        }
        return null;
      }
      const game = this.games.current();
      // Během nahrávání zápasu je každý klip zároveň značka v nahrávce (kapitola na Kine).
      if (this.capture.recordingInfo() && !opts.test) {
        this.recordingMarkers.push({ at: pressedAt, label: opts.label ?? this.t('markerClip', { n: this.recordingMarkers.length + 1 }) });
      }
      try {
        // Hlasem: vyslovený povel v klipu ztlumit (mikrofon na tu chvilku), když to hráč nevypnul.
        const micMute = opts.voice && s.voiceMuteCommand ? opts.voice : undefined;
        // Zkušební klip z průvodce je krátký - jen těch pár vteřin, co hráč zrovna zkoušel.
        const length = opts.test ? Math.min(TEST_CLIP_SECONDS, this.effectiveClipSeconds()) : this.effectiveClipSeconds();
        const result = await this.capture.makeClip(length, this.settings.clipsDir(), game?.name ?? null, join(app.getPath('userData'), 'thumbs'), { micMute });
        const baseTitle = defaultClipTitle(result.createdAt, game?.name ?? null, this.t('clipWord'));
        const clip: Clip = {
          id: randomUUID(),
          file: result.file,
          thumb: result.thumb,
          title: opts.label ? `${baseTitle} · ${opts.label}`.slice(0, 150) : baseTitle,
          game: game?.name ?? null,
          createdAt: result.createdAt.toISOString(),
          durationSeconds: result.durationSeconds,
          sizeBytes: result.sizeBytes,
          width: result.width,
          height: result.height,
          sessionId: game ? this.sessionId : 'no-game-' + this.sessionId,
          upload: null,
          audioTracks: result.audioTracks,
          camera: this.clipCameraFor(result.camera),
          pip: this.clipPipFor(result.pip),
        };
        const events = clipEvents(this.gameMoments, result.createdAt.getTime(), result.durationSeconds);
        if (events.length > 0) clip.events = events;
        this.library.add(clip);
        const seconds = Math.round(result.durationSeconds);
        const text = game ? this.t('toastClipSavedGame', { seconds, game: game.name }) : this.t('toastClipSaved', { seconds });
        // Zkušební klip: klik na okénko nikam nevede (průvodce zůstane otevřený) a na Kine se sám nenahraje.
        finish(opts.label ? `${text} · ${opts.label}` : text, 'ok', { notification: !s.toast, onClick: opts.test ? undefined : () => this.openSettings('clips') });
        if (opts.label) log(`${opts.test ? 'zkušební' : 'automatický'} klip: ${opts.label}`);
        // Bez hry (režim "pořád"/"ručně") se po ničem nečeká - nabídnout hned podle nastavení.
        if (!opts.test && !game && this.effectiveAfterGame() === 'auto') this.uploader.enqueue([{ clipId: clip.id, visibility: s.visibility }]);
        this.enforceStorageLimit();
        return clip;
      } catch (e) {
        const message = (e as Error).message;
        if (opts.auto && !pending && (message === 'too-early' || message === 'not-capturing')) return null;
        if (message === 'too-early') finish(this.t('toastTooEarly'), 'warn', { sound: false });
        else if (message === 'not-capturing') finish(this.t('toastNotCapturing', { hotkey: toggleLabel }), 'warn', { sound: false });
        else finish(this.t('toastClipFailed', { message }), 'error', { notification: true });
        return null;
      }
    }
  }

  async onToggleHotkey(): Promise<void> {
    const s = this.settings.get();
    if (this.live.active()) {
      void this.toast.show(this.t('toastLiveKeepsCapture'), 'warn');
      return;
    }
    if (this.capture.state === 'on' || this.capture.state === 'starting') {
      await this.stopCapture('buffer-off');
      void this.toast.show(this.t('toastBufferOff'), 'warn', { sound: true });
    } else {
      // Ručně zapnuto = žádná pauza ani čekání na první hru (po spuštění appky).
      this.paused = false;
      this.waitingForFirstGame = false;
      await this.capture.start().catch(() => undefined);
      if ((this.capture.state as string) === 'on') {
        void this.toast.show(this.t('toastBufferOn', { hotkey: hotkeyLabel(s.clipHotkey), seconds: Math.min(s.clipSeconds, this.effectiveClipSeconds()) }), 'ok', { sound: true });
      }
    }
    this.rebuildTray();
    this.pushStatus();
  }

  /**
   * Zkušební klip z průvodce: zapne zásobník (když neběží), nechá ho pár vteřin nahrávat (hráč
   * mezitím něco řekne a pustí zvuk), uloží krátký klip a zásobník zase vypne. Hráč si ho hned
   * přehraje - uvidí a uslyší, co se doopravdy ukládá.
   */
  private testing = false;
  private testClipId: string | null = null;
  async testClip(): Promise<Clip | null> {
    if (this.testing) return null;
    if (this.live.active()) throw new Error('test-live');
    this.testing = true;
    const startedAt = Date.now();
    const wasOn = this.capture.state === 'on' || this.capture.state === 'starting';
    try {
      // Předchozí pokus pryč - v knihovně má být nejvýš jeden zkušební klip.
      if (this.testClipId) this.discardTestClip(this.testClipId);
      if (!wasOn) {
        this.paused = false;
        this.waitingForFirstGame = false;
        await this.capture.start().catch(() => undefined);
        this.pushStatus();
      }
      const until = Date.now() + 25000;
      const ready = () => (this.capture.state as string) === 'on' && this.capture.bufferedSeconds() >= TEST_CLIP_WAIT && Date.now() - startedAt >= TEST_CLIP_WAIT * 1000;
      while (Date.now() < until && !ready()) await new Promise((r) => setTimeout(r, 200));
      if ((this.capture.state as string) !== 'on') throw new Error(this.capture.error || 'test-no-capture');
      const clip = await this.onClipHotkey({ label: this.t('wizardTestLabel'), test: true });
      this.testClipId = clip?.id ?? null;
      return clip;
    } finally {
      this.testing = false;
      if (!wasOn) await this.stopCapture('buffer-off').catch(() => undefined);
      this.rebuildTray();
      this.pushStatus();
    }
  }

  /** Zkušební klip pryč nadobro (není to klip ze hry - v knihovně ani v koši nemá co dělat). */
  discardTestClip(id: string): void {
    // Jen klip, který průvodce sám natočil - nic jiného tudy smazat nejde.
    if (id !== this.testClipId) return;
    this.testClipId = null;
    if (!this.library.get(id)) return;
    this.library.remove(id);
    this.library.purge(id);
  }

  // ---- nastavení ----------------------------------------------------------------

  private onSettingsChanged(s: Settings, prev: Settings): void {
    // Vzhled: průhledné okno (Windows 11) zapnout / vypnout hned.
    if (s.look !== prev.look || s.glassWindow !== prev.glassWindow) this.applyWindowGlass(this.settingsWindow);
    // Okno s chatem: "drž nahoře" platí hned.
    if (s.liveChatOnTop !== prev.liveChatOnTop && this.chatWindow && !this.chatWindow.isDestroyed()) this.chatWindow.setAlwaysOnTop(s.liveChatOnTop, 'floating');
    if (
      s.clipHotkey !== prev.clipHotkey ||
      s.toggleHotkey !== prev.toggleHotkey ||
      s.recordHotkey !== prev.recordHotkey ||
      s.liveBrbHotkey !== prev.liveBrbHotkey ||
      s.liveSceneHotkey !== prev.liveSceneHotkey
    )
      this.registerHotkeys();
    if (s.storageLimitGb !== prev.storageLimitGb) {
      // Ne hned: šipkami v seznamu se dá projet "Bez omezení -> 20 GB -> 50 GB" a každá
      // zastávka by mazala nadobro. Strop se uplatní, až se volba ustálí.
      if (this.storageLimitTimer) clearTimeout(this.storageLimitTimer);
      this.storageLimitTimer = setTimeout(() => {
        this.storageLimitTimer = null;
        this.enforceStorageLimit();
      }, 15_000);
      this.storageLimitTimer.unref?.();
    }
    // Kamera a text "Hned jsem zpět" se dají měnit i za běhu vysílání - projeví se hned.
    const sceneKeys: (keyof Settings)[] = ['liveCamera', 'liveCameraDevice', 'liveCameraPosition', 'liveCameraSize', 'liveCameraShape', 'liveCameraMirror', 'liveBrbText', 'liveBrbMuteMic', 'lang', 'liveScenes', 'liveSceneId', 'clipPip', 'clipPipSource', 'clipPipX', 'clipPipY', 'clipPipW', 'livePip', 'pipFrame', 'cameraFrame'];
    if (this.live.active() && sceneKeys.some((k) => s[k] !== prev[k])) this.live.setScene(this.liveScene());
    // Jiný monitor / aplikace (Záznam) nebo scéna s jiným zdrojem: snímání se přepne bez nového startu (zásobník zůstává).
    const sourceKeys: (keyof Settings)[] = ['displayId', 'captureWindow', 'liveScenes', 'liveSceneId'];
    if (sourceKeys.some((k) => s[k] !== prev[k])) void this.applyCaptureSource();
    if (s.voiceCommands !== prev.voiceCommands || s.voiceSensitivity !== prev.voiceSensitivity || JSON.stringify(s.voiceCustom) !== JSON.stringify(prev.voiceCustom)) this.voice.sync();
    // Jiný model řeči: proces s tím starým pryč (drží přes 1 GB paměti), další přepis si načte nový.
    if (s.speechAccurate !== prev.speechAccurate) this.speech.stop();
    if (s.clipPip !== prev.clipPip || JSON.stringify(s.clipPipSource) !== JSON.stringify(prev.clipPipSource)) void this.applyPip();
    if (s.startWithSystem !== prev.startWithSystem) this.applyLoginItem();
    if (s.desktopShortcut !== prev.desktopShortcut) this.ensureShortcuts(true);
    if (s.clipsDir !== prev.clipsDir) {
      // Zmenšování patří ke staré složce - zastavit (rozdělaný klip zůstane, jak byl).
      this.compressor.cancel();
      this.library.load(this.settings.clipsDir());
    }
    // Kamera v klipech: jiná kamera / poloha / velikost / tvar / zrcadlo se projeví hned (bez restartu
    // zásobníku); zapnutí a vypnutí znamená jiný obraz pro recorder = nový start (jako změna kvality).
    const clipCameraKeys: (keyof Settings)[] = ['clipCameraDevice', 'clipCameraPosition', 'clipCameraSize', 'clipCameraShape', 'clipCameraMirror', 'clipCameraScale', 'clipCameraX', 'clipCameraY', 'cameraFrame'];
    if (s.clipCamera && prev.clipCamera && !s.clipCameraSeparate && clipCameraKeys.some((k) => s[k] !== prev[k])) this.capture.setClipCamera(this.clipCameraScene(s));
    if (!s.clipCamera && prev.clipCamera) this.dismissNotice('capture:camera');
    // Kamera zvlášť (vlastní stopa) místo kamery v obraze = jiné recordery - nový start zásobníku.
    // Monitor / aplikace (displayId, captureWindow) sem nepatří: přepne se za běhu (applyCaptureSource).
    const captureKeys: (keyof Settings)[] = ['maxHeight', 'fps', 'codec', 'videoMbps', 'audioQuality', 'systemAudio', 'systemAudioDevice', 'systemAudioOutput', 'chatAudio', 'microphone', 'microphoneDevice', 'systemGain', 'micGain', 'clipCamera', 'clipCameraSeparate'];
    // Kamera zvlášť nemá povel za běhu - jiná kamera (zařízení) = taky nový start.
    const separateDeviceChanged = s.clipCamera && s.clipCameraSeparate && s.clipCameraDevice !== prev.clipCameraDevice;
    if (s.videoEngine !== prev.videoEngine) void this.prepareNativeVideo();
    if (captureKeys.some((k) => s[k] !== prev[k]) || separateDeviceChanged) {
      // Změna kvality = nový start zásobníku; rozjetá nahrávka se nejdřív uloží.
      void (async () => {
        // Rozjetá nahrávka se uloží; ta, co se právě ukládá, se nejdřív doukládá (jinak by přišla o zvuk).
        if (this.capture.recordingInfo() || this.finishingRecording) await this.finishRecording('buffer-off');
        await this.capture.restartIfOn();
      })();
    }
    if (s.detection !== prev.detection) {
      this.waitingForFirstGame = false;
      if (s.detection === 'always') {
        if (!this.paused) void this.capture.start().catch(() => undefined);
      } else if (s.detection === 'games' && !this.games.current()) void this.stopCapture('buffer-off');
      else if (s.detection === 'manual') void this.stopCapture('buffer-off');
    }
    if (s.detectFullscreen !== prev.detectFullscreen) void this.games.refresh();
    if (s.appMode !== prev.appMode && s.appMode === 'clipper') this.destroyKineView();
    if (s.siteUrl !== prev.siteUrl) this.destroyKineView();
    if (s.brandColor !== prev.brandColor) this.applyBrandIcons();
    if (s.audioQuality !== prev.audioQuality) {
      setAudioRates(audioRates(s.audioQuality));
      log(`kvalita zvuku: ${s.audioQuality}`);
    }
    if (s.performance !== prev.performance) {
      log(`výkon appky: ${s.performance}`);
      this.applyHelperTiming();
      this.games.restart();
    }
    void this.gameEvents.onSettingsChanged(prev, s);
    this.rebuildTray();
    this.pushStatus();
    this.broadcast('settings', s);
  }

  /**
   * Zaregistruje zkratky. Co nejde, se NEHLÁSÍ okénkem (po startu appky
   * chodila oznámení "F9 nebude fungovat" - většinou jen proto, že ji na
   * chvíli držela druhá appka Kine, která se hned vypnula). Zkratka se
   * zkouší znovu každých 15 s; trvalý problém je vidět v okně a v liště
   * u hodin, a okénkem se řekne jen jednou, když začne hra a klipovací
   * zkratka pořád nejde (warnIfClipHotkeyBroken).
   */
  private registerHotkeys(): void {
    const s = this.settings.get();
    this.hotkeys.apply({ clip: s.clipHotkey, toggle: s.toggleHotkey, record: s.recordHotkey, brb: s.liveBrbHotkey, scene: s.liveSceneHotkey });
    this.syncHotkeyNotices();
  }

  /** Problémy se zkratkami jako tichá upozornění v okně (zmizí, jakmile zkratka jde). */
  private syncHotkeyNotices(): void {
    const problems = this.hotkeys.currentProblems().filter((p) => p.reason !== 'helper-down' || Date.now() - this.startedAt > 30000);
    const ids = new Set(problems.map((p) => `hotkey:${p.id}`));
    this.notices = this.notices.filter((n) => !n.id.startsWith('hotkey:') || ids.has(n.id));
    for (const p of problems) {
      const text = this.t('hotkeyProblem', { hotkey: hotkeyLabel(p.hotkey), reason: this.hotkeyReasonText(p.reason) });
      const existing = this.notices.find((n) => n.id === `hotkey:${p.id}`);
      if (existing) existing.text = text;
      else this.notices.push({ id: `hotkey:${p.id}`, text, kind: 'warn', at: Date.now(), tab: 'settings:hotkeys' });
    }
  }

  /**
   * Začala hra a klipovací zkratka pořád nejde (drží ji jiný program):
   * jedno okénko za běh appky - teď to hráče zajímá, chce klipovat.
   */
  private warnIfClipHotkeyBroken(): void {
    // Hned po spuštění appky (hra už běží) zkratku často ještě chvíli drží druhá
    // appka Kine, která se právě vypíná - zkontrolovat až po klidné chvíli.
    const sinceStart = Date.now() - this.startedAt;
    if (sinceStart < 45000) {
      if (!this.hotkeyCheckTimer) {
        this.hotkeyCheckTimer = setTimeout(() => {
          this.hotkeyCheckTimer = null;
          if (this.games.current()) this.warnIfClipHotkeyBroken();
        }, 45000 - sinceStart + 1000);
        this.hotkeyCheckTimer.unref?.();
      }
      return;
    }
    this.hotkeys.retry();
    const problem = this.hotkeys.currentProblems().find((p) => p.id === 'clip' && p.reason !== 'helper-down');
    if (!problem || this.warnedOnce.has('clip-hotkey')) return;
    this.warnedOnce.add('clip-hotkey');
    void this.toast.show(this.t('hotkeyProblem', { hotkey: hotkeyLabel(problem.hotkey), reason: this.hotkeyReasonText(problem.reason) }), 'warn', {
      sound: true,
      onClick: () => this.openSettings('settings:hotkeys'),
    });
  }

  // ---- tichá upozornění (v okně místo okének) ------------------------------------------

  /**
   * Kine řekla, že je appka moc stará (/api/desktop/config, 426 z nahrávání nebo
   * vysílání): nahrávat a vysílat nepůjde, dokud se neaktualizuje. Upozornění
   * v okně (O appce) a hned hledání aktualizace - stáhne se sama, "Aktualizovat"
   * ji nainstaluje. Jednou za hodinu, ať se to při každém dotazu neopakuje.
   */
  markUpdateRequired(): void {
    if (Date.now() - this.updateRequiredAt < 60 * 60 * 1000) return;
    this.updateRequiredAt = Date.now();
    this.addNotice({ id: 'update-required', text: this.t('updateRequiredNotice'), kind: 'error', tab: 'about' });
    // Kine tuhle verzi odmítá: aktualizace se stáhne a nainstaluje sama, hned jak je klid (updater.ts).
    requireUpdateSoon();
    // Za chvíli: při startu se tohle dozví dřív, než je kontrola aktualizací připravená.
    if (!TEST_MODE) setTimeout(() => void checkForUpdates().catch(() => undefined), 20_000);
  }

  /** Upozornění "dochází místo" podle volného místa na disku s klipy; zmizí samo, když se místo uvolní. */
  checkDiskSpace(freeOverride?: number): void {
    const free = freeOverride ?? freeDiskBytes(this.settings.clipsDir());
    const has = this.notices.some((n) => n.id === 'disk-low');
    if (isDiskLow(free)) {
      const text = this.t('diskLowNotice', { free: formatBytes(free) });
      if (!this.notices.some((n) => n.id === 'disk-low' && n.text === text)) this.addNotice({ id: 'disk-low', text, kind: 'warn', tab: 'settings:storage' });
    } else if (has) {
      this.notices = this.notices.filter((n) => n.id !== 'disk-low');
      this.pushStatusSoon();
    }
  }

  private addNotice(notice: Omit<AppNotice, 'at'>): void {
    this.notices = [...this.notices.filter((n) => n.id !== notice.id), { ...notice, at: Date.now() }].slice(-8);
    this.pushStatusSoon();
  }

  dismissNotice(id: string): void {
    const before = this.notices.length;
    this.notices = this.notices.filter((n) => n.id !== id);
    // Zavřené upozornění na neprošlou aktualizaci zavře i vysvětlení v O appce (a naopak).
    if (id === 'update-failed' && this.updateIssue) {
      this.updateIssue = null;
      this.pushStatus();
      return;
    }
    if (this.notices.length !== before) this.pushStatus();
  }

  /**
   * Upozornění, které nemá rušit: vždycky v okně (postranní panel), okénkem
   * jen když appka neběží teprve chvilku (po startu se nic "jen tak"
   * neukazuje). Systémové oznámení nikdy.
   */
  /**
   * macOS: záznam obrazovky povoluje systém po aplikacích (Nastavení systému ->
   * Soukromí a zabezpečení -> Záznam obrazovky) a bere se až po novém spuštění
   * appky. Bez něj Chromium vrátí černý obraz bez chyby - proto upozornění
   * s odkazem rovnou do nastavení systému. Kamera a mikrofon se ptají samy.
   */
  private checkMacPermissions(): void {
    if (process.platform !== 'darwin' || TEST_MODE) return;
    try {
      const status = systemPreferences.getMediaAccessStatus('screen');
      if (status === 'granted') {
        this.dismissNotice('mac-screen');
        return;
      }
      log(`macOS: záznam obrazovky ${status}`);
      this.addNotice({ id: 'mac-screen', text: this.t('macScreenPermission'), kind: 'warn', tab: 'settings:capture' });
      if (status === 'not-determined' || status === 'denied') void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    } catch (e) {
      log(`macOS oprávnění: ${(e as Error).message}`);
    }
  }

  private quietNotice(id: string, text: string, kind: 'warn' | 'info', tab?: string): void {
    log(`upozornění: ${text}`);
    this.addNotice({ id, text, kind, tab });
    if (Date.now() - this.startedAt < 45000) return;
    void this.toast.show(text, kind === 'info' ? 'ok' : 'warn', tab ? { onClick: () => this.openSettings(tab) } : {});
  }

  /** Stav do oken nejvýš ~4x za sekundu (průběh ukládání, počty) - celé překreslení stojí. */
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private pushStatusSoon(): void {
    if (this.statusTimer) return;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.pushStatus();
    }, 250);
  }

  // ---- úsporné snímání mimo hru ------------------------------------------------------------

  private idleFpsTimer: ReturnType<typeof setInterval> | null = null;
  private idleFpsNow: number | null = null;
  /** Od kdy je hráč pryč ze hry v jiném okně (null = je ve hře). */
  private awaySince: number | null = null;
  /**
   * Mimo hru nahrávat nejvýš 30 fps, ve hře naplno (nastavení "Mimo hru úsporně"). Měření s hráčem:
   * každý nahraný snímek stojí grafiku práci, 60 fps bere asi třikrát víc než 30 - na ploše to nemá
   * smysl platit. Naplno i při vysílání a při nahrávání celého zápasu. Volá se po změně hry a
   * každé 3 s (vysílání, nahrávání a nastavení se tak projeví bez dalších háčků).
   */
  private syncCaptureFps(): void {
    const s = this.captureSettings();
    // Hra běží, ale hráč je déle než 20 s v jiném okně (prohlížeč, Discord): to se počítá jako mimo hru.
    const game = this.games.current();
    const front = this.helper?.foreground();
    const away = !!game && !!front?.exe && !game.exe.startsWith('steam:') && front.exe !== game.exe;
    if (!away) this.awaySince = null;
    else this.awaySince ??= Date.now();
    const playing = !!game && (this.awaySince === null || Date.now() - this.awaySince < 20_000);
    const full = !s.idleSaver || playing || this.live.active() || !!this.capture.recordingInfo();
    // Úsporný režim (Výkon): nejvýš 30 fps i ve hře - jediná páka, která hře prokazatelně vrací snímky.
    const fps = s.performance === 'low' && !this.live.active() ? Math.min(s.fps, 30) : full ? s.fps : Math.min(s.fps, 30);
    if (fps !== this.idleFpsNow && this.capture.state === 'on') log(fps < s.fps ? `mimo hru - snímá se úsporně (${fps} fps)` : `hra / vysílání - snímá se naplno (${fps} fps)`);
    this.idleFpsNow = fps;
    this.capture.setFps(fps);
    // Druhý monitor ve hře úsporně: jeho snímání běží přes procesor a bere hře víc než celá hra nahrávaná grafikou.
    this.capture.setPipFps(game && !this.live.active() ? performanceProfile(s.performance).pipGameFps : 30);
    if (!this.idleFpsTimer) this.idleFpsTimer = setInterval(() => {
      this.syncCaptureFps();
      this.syncVideoEngine();
      void this.autoRecordMatch();
      this.logLoad();
    }, 3000);
  }

  private loadAt = 0;
  private loadCount = 0;
  private loadBefore = new Map<number, number>();
  /**
   * Kolik procesoru appka bere ve hře (procenta jednoho jádra od minulého zápisu) - do deníku po 15 s,
   * minutě a pak každých 10 minut. Bez toho se u hlášení "bere mi to FPS" jen hádá, která část to je.
   */
  private logLoad(): void {
    if (!this.games.current() || this.capture.state !== 'on') {
      this.loadAt = 0;
      this.loadCount = 0;
      return;
    }
    const now = Date.now();
    if (this.loadAt > 0 && now - this.loadAt < ([15_000, 45_000][this.loadCount] ?? 600_000)) return;
    const seconds = (now - this.loadAt) / 1000;
    const first = this.loadAt === 0;
    const before = this.loadBefore;
    const metrics = app.getAppMetrics();
    this.loadBefore = new Map(metrics.map((m) => [m.pid, m.cpu.cumulativeCPUUsage ?? 0]));
    this.loadAt = now;
    if (first) return;
    this.loadCount += 1;
    const parts = metrics
      .map((m) => ({ name: m.name || m.serviceName || m.type, cpu: (((m.cpu.cumulativeCPUUsage ?? 0) - (before.get(m.pid) ?? 0)) / seconds) * 100 }))
      .filter((m) => m.cpu >= 0.5)
      .sort((a, b) => b.cpu - a.cpu);
    log(`zátěž ve hře (${Math.round(seconds)} s, 100 % = jedno jádro z ${cpus().length}): ${parts.reduce((n, m) => n + m.cpu, 0).toFixed(0)} % (${parts.slice(0, 6).map((m) => `${m.name} ${m.cpu.toFixed(1)}`).join(', ') || 'skoro nic'}) - obraz ${this.capture.engine}, druhý obraz ${this.capture.pipInfo()}`);
  }

  /** Pro kterou hru se zápas už začal nahrávat sám (zastavený hráčem se znovu nespustí). */
  private autoRecordedSession: string | null = null;
  /** Nahrávat celou hru (průvodce / nastavení): začne samo, jakmile hra běží a snímání je usazené; konec hry ho uloží. */
  private async autoRecordMatch(): Promise<void> {
    if (this.settings.get().recordMode !== 'match' || !this.games.current() || !this.sessionId || this.autoRecordedSession === this.sessionId) return;
    if (this.capture.state !== 'on' || this.capture.recordingInfo() || this.finishingRecording || this.paused) return;
    // Nejdřív ať se rozhodne, čím se nahrává - přepnutí by nahrávku přerušilo.
    if (!!this.nativeVideoInput() !== (this.capture.engine === 'direct')) return;
    this.autoRecordedSession = this.sessionId;
    await this.toggleRecording();
  }

  // ---- čím se nahrává obraz (nativeVideo.ts) ------------------------------------------------

  private displayTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeOk = false;
  private nativeMode: NativeMode = { scaler: 'capture', lowPower: false };
  private nativePreparing: Promise<void> = Promise.resolve();
  private nativeVendors: GpuVendor[] = [];
  private nativeFails = 0;
  private nativeIdleSince: number | null = null;

  /** Jednou po startu (a po změně volby): jde na tomhle počítači nahrávat obraz přímo grafikou? */
  private prepareNativeVideo(): Promise<void> {
    // Zkoušky jdou po sobě (start, změna monitorů a volby se můžou sejít).
    this.nativePreparing = this.nativePreparing.then(() => this.probeNativeVideo());
    return this.nativePreparing;
  }

  private async probeNativeVideo(): Promise<void> {
    const engine = this.settings.get().videoEngine;
    // Dokud zkouška běží, platí minulý výsledek - rozjeté nahrávání se kvůli ní nepřepíná.
    let ok = false;
    this.nativeFails = 0;
    try {
      this.nativeVendors = NATIVE_TEST ? ['intel', 'nvidia'] : gpuVendors(await app.getGPUInfo('basic'));
      if (!wantsNative(engine, this.nativeVendors)) return void (this.nativeOk = false);
      // Notebook s vnějším monitorem jako hlavním: ten obvykle visí na druhé grafice a obraz by se mezi nimi kopíroval.
      const displays = screen.getAllDisplays();
      if (engine === 'auto' && displays.length > 1 && !screen.getPrimaryDisplay().internal) {
        log('přímé nahrávání: hlavní je vnější monitor - zůstává snímání přes Chromium');
        this.nativeOk = false;
        return;
      }
      const input = this.nativeInputFor(this.settings.get());
      if (!input) {
        log('přímé nahrávání: čeká se, který monitor je hlavní');
        this.nativeOk = false;
        return;
      }
      const mode = await nativeWorks(input, this.nativeVendors, engine === 'auto');
      if (mode) this.nativeMode = mode;
      ok = !!mode;
    } catch (e) {
      log(`přímé nahrávání: zkouška se nepovedla (${(e as Error).message})`);
    }
    this.nativeOk = ok;
    this.pushStatusSoon();
    this.syncVideoEngine();
  }

  private nativeInputFor(s: Settings): NativeInput | null {
    const vendor = engineVendor(this.nativeVendors);
    // Pořadí monitorů zná pomocník; s jediným není co plést.
    const monitor = this.helper?.primaryMonitor ?? (screen.getAllDisplays().length === 1 ? 0 : null);
    if (!vendor || monitor === null) return null;
    const d = screen.getPrimaryDisplay();
    const size = nativeSize({ width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) }, s.maxHeight);
    return { vendor, size, monitor, ...this.nativeMode, fps: s.performance === 'low' ? Math.min(s.fps, 30) : s.fps, mbps: s.videoMbps };
  }

  /** Přímé nahrávání jen ve hře: na stojící ploše Windows nové snímky neposílají a klip by měl díry. */
  private nativeVideoInput(): NativeInput | null {
    if (this.nativeOff || !this.nativeOk || this.nativeFails >= 2) return null;
    if (!this.games.current() && this.capture.engine !== 'direct') return null;
    const s = this.captureSettings();
    const ref = this.wantedSource();
    const primaryDisplay = ref.kind === 'screen' && (!ref.displayId || ref.displayId === String(screen.getPrimaryDisplay().id));
    if (nativeBlock(s, { primaryDisplay, live: this.live?.active() ?? false })) return null;
    return this.nativeInputFor(s);
  }

  /** Srovná způsob nahrávání s tím, co se děje (hra začala, skončila, vysílá se, jiný monitor). Volá se každé 3 s. */
  private syncVideoEngine(): void {
    if (this.capture.state !== 'on' || this.capture.recordingInfo() || this.finishingRecording || this.live?.active()) return;
    const direct = this.capture.engine === 'direct';
    // Hra je vepředu, a přesto 6 s nepřišel snímek: přímé nahrávání ji nevidí - hned zpátky na Chromium.
    if (direct && this.games.current() && this.awaySince === null && this.capture.nativeStalledMs > 6000) return this.capture.nativeStalled();
    let want = !!this.nativeVideoInput();
    if (direct && want && !this.games.current()) {
      // Hra skončila: ještě minutu nechat (klip z konce), pak zpátky na snímání, které umí i stojící plochu.
      this.nativeIdleSince ??= Date.now();
      if (Date.now() - this.nativeIdleSince > 60_000) want = false;
    } else this.nativeIdleSince = null;
    if (want === direct) return;
    this.nativeIdleSince = null;
    log(want ? 'nahrávání obrazu: přepíná se na přímé (grafika)' : 'nahrávání obrazu: přepíná se na snímání přes Chromium');
    // Nový start zásobníku; po hře nativeVideoInput vrátí null až s vypnutým enginem, proto se tu drží výslovně.
    this.nativeOff = !want;
    void this.capture
      .restartIfOn()
      .catch((e) => log(`přepnutí způsobu nahrávání: ${(e as Error).message}`))
      .finally(() => (this.nativeOff = false));
  }
  private nativeOff = false;

  // ---- úsporné snímání na baterii ---------------------------------------------------------

  /**
   * Nastavení pro snímání: na notebooku na baterii (a se zapnutou volbou)
   * nejvýš 720p, 30 fps a 5 Mb/s - šetří baterii i výkon, který hra na
   * baterii stejně nemá. Platí od startu snímání (rozjeté se nepřerušuje).
   */
  private captureSettings(): Settings {
    const s = this.settings.get();
    if (!this.batterySaving) return s;
    return { ...s, maxHeight: s.maxHeight === 0 || s.maxHeight > 720 ? 720 : s.maxHeight, fps: 30, videoMbps: Math.min(s.videoMbps, 5) };
  }

  /** Při startu snímání: běží notebook na baterii (a hráč úsporu chce)? */
  private checkBattery(): void {
    let onBattery = false;
    try {
      onBattery = this.settings.get().batterySaver && powerMonitor.isOnBatteryPower();
    } catch {
      onBattery = false;
    }
    if (onBattery !== this.batterySaving) log(onBattery ? 'na baterii - snímá se úsporně (720p, 30 fps)' : 'ze sítě - snímá se v plné kvalitě');
    this.batterySaving = onBattery;
  }

  // ---- strop místa na klipy ---------------------------------------------------------------

  /** Když klipy přerostou strop z nastavení, uvolní se místo (koš, pak nejstarší - viz shared/storage.ts). */
  private enforceStorageLimit(): void {
    const limitGb = this.settings.get().storageLimitGb;
    if (!limitGb) return;
    const plan = storageCleanupPlan(this.library.listAll(), limitGb * GB);
    if (plan.ids.length === 0) {
      if (plan.stillOver) this.addNotice({ id: 'storage', text: this.t('storageLimitStillOver', { gb: limitGb }), kind: 'warn', tab: 'settings:storage' });
      return;
    }
    for (const id of plan.ids) this.library.purge(id);
    log(`místo na klipy: strop ${limitGb} GB - smazáno ${plan.ids.length} (z toho ${plan.clipCount} klipů), uvolněno ${Math.round(plan.freedBytes / 1024 ** 2)} MB`);
    if (plan.clipCount > 0) this.addNotice({ id: 'storage', text: this.t('storageLimitCleaned', { count: plan.clipCount, gb: limitGb }), kind: 'info', tab: 'clips' });
    this.pushClips();
  }

  hotkeyReasonText(reason: HotkeyReason): string {
    switch (reason) {
      case 'in-use':
        return this.t('hotkeyInUse');
      case 'unsupported':
        return this.t('hotkeyChordUnsupported');
      case 'helper-down':
        return this.helper?.isBlocked() ? this.t('hotkeyHelperBlocked') : this.t('hotkeyHelperDown');
      default:
        return reason;
    }
  }

  /**
   * Zástupci appky: na ploše (když ho hráč nevypnul - spouští se dvojklikem
   * jako hra) a v nabídce Start (hledání, oznámení Windows). Chybějící se
   * vytvoří (po instalaci a aktualizaci), vypnutý zástupce na ploše se smaže
   * - jen ten, který opravdu vede na tuhle appku.
   */
  private ensureShortcuts(settingChanged = false, afterInstall = false): void {
    if (process.platform !== 'win32' || !app.isPackaged || TEST_MODE) return;
    if (IS_STORE) return this.ensureStoreDesktopShortcut(settingChanged);
    const target = process.execPath;
    const name = `${PRODUCT}.lnk`;
    const options = { target, cwd: dirname(target), icon: this.brandIco() ?? target, iconIndex: 0, appUserModelId: APP_USER_MODEL_IDS[VARIANT], description: PRODUCT };
    const desktop = join(app.getPath('desktop'), name);
    const startMenu = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', name);
    const pointsHere = (file: string): boolean => {
      try {
        return shell.readShortcutLink(file).target.toLowerCase() === target.toLowerCase();
      } catch {
        return false;
      }
    };
    const wantDesktop = this.settings.get().desktopShortcut;
    try {
      if (wantDesktop && !existsSync(desktop)) {
        log(shell.writeShortcutLink(desktop, 'create', options) ? `zástupce na ploše vytvořen (${desktop})` : 'zástupce na ploše nejde vytvořit');
      } else if (!wantDesktop && (settingChanged || afterInstall) && existsSync(desktop) && pointsHere(desktop)) {
        rmSync(desktop, { force: true });
        log('zástupce na ploše smazán (vypnutý v nastavení)');
      }
      if (!settingChanged && !existsSync(startMenu)) {
        log(shell.writeShortcutLink(startMenu, 'create', options) ? 'zástupce v nabídce Start vytvořen' : 'zástupce v nabídce Start nejde vytvořit');
      }
    } catch (e) {
      log(`zástupci: ${(e as Error).message}`);
    }
  }

  /**
   * Verze ze Store: zástupce na .exe uvnitř balíčku (WindowsApps) nefunguje, proto
   * zástupce na ploše otevírá appku přes shell:AppsFolder\<PFN>!<AppId> - stejně, jako ji
   * spouští nabídka Start (tu dělá Windows sám). Ikona je z .exe v balíčku.
   */
  private ensureStoreDesktopShortcut(settingChanged: boolean): void {
    const appsFolder = storeAppsFolderTarget(process.execPath, VARIANT);
    if (!appsFolder) {
      log(`zástupce na ploše (Store): nejde zjistit identitu balíčku z ${process.execPath}`);
      return;
    }
    const desktop = join(app.getPath('desktop'), `${PRODUCT}.lnk`);
    const explorer = join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe');
    const pointsHere = (file: string): boolean => {
      try {
        return (shell.readShortcutLink(file).args ?? "").toLowerCase().includes(appsFolder.toLowerCase());
      } catch {
        return false;
      }
    };
    try {
      if (this.settings.get().desktopShortcut) {
        // Po aktualizaci ze Store se mění cesta k .exe (ikona) - zástupce se proto obnoví.
        if (!existsSync(desktop) || !pointsHere(desktop) || shell.readShortcutLink(desktop).icon !== process.execPath) {
          const ok = shell.writeShortcutLink(desktop, existsSync(desktop) && pointsHere(desktop) ? 'replace' : 'create', {
            target: explorer,
            args: appsFolder,
            icon: process.execPath,
            iconIndex: 0,
            appUserModelId: APP_USER_MODEL_IDS[VARIANT],
            description: PRODUCT,
          });
          log(ok ? `zástupce na ploše (Store) vytvořen (${desktop})` : 'zástupce na ploše (Store) nejde vytvořit');
        }
      } else if (settingChanged && existsSync(desktop) && pointsHere(desktop)) {
        rmSync(desktop, { force: true });
        log('zástupce na ploše (Store) smazán (vypnutý v nastavení)');
      }
    } catch (e) {
      log(`zástupce na ploše (Store): ${(e as Error).message}`);
    }
  }

  private applyLoginItem(): void {
    if (!app.isPackaged || IS_STORE) return;
    const on = this.settings.get().startWithSystem;
    // Linux: Electron spouštění po přihlášení neumí - soubor .desktop v ~/.config/autostart
    // (AppImage spouští sám sebe přes $APPIMAGE, deb přes nainstalovaný program).
    if (process.platform === 'linux') {
      const dir = join(homedir(), '.config', 'autostart');
      const file = join(dir, `kine-${VARIANT}.desktop`);
      try {
        if (on) {
          const exec = process.env.APPIMAGE ?? process.execPath;
          mkdirSync(dir, { recursive: true });
          writeFileSync(file, `[Desktop Entry]\nType=Application\nName=${PRODUCT}\nExec=${desktopExecQuote(exec)} --hidden\nX-GNOME-Autostart-enabled=true\nTerminal=false\n`);
        } else rmSync(file, { force: true });
      } catch (e) {
        log(`spouštění se systémem: ${(e as Error).message}`);
      }
      return;
    }
    try {
      app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
    } catch (e) {
      log(`spouštění se systémem: ${(e as Error).message}`);
    }
  }

  /** Monitory v pořadí, v jakém je hlásí systém (k výběru zdroje obrazovky). */
  private displayRefs(): { id: string; primary: boolean }[] {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d) => ({ id: String(d.id), primary: d.id === primary }));
  }

  private installDisplayMediaHandler(): void {
    session.defaultSession.setDisplayMediaRequestHandler(
      async (request, callback) => {
        try {
          const s = this.settings.get();
          // Vybraný monitor nebo aplikace (klipy i vysílání; během vysílání zdroj scény) - i tam,
          // kde Electron nevyplní display_id (src/shared/displayPick.ts, src/shared/scenes.ts).
          const picked = await this.startingSource();
          if (!picked) throw new Error('no display');
          const audio = request.audioRequested && process.platform === 'win32' && s.systemAudio ? 'loopback' : undefined;
          callback(audio ? { video: picked.source, audio } : { video: picked.source });
        } catch (e) {
          log(`výběr obrazovky selhal: ${(e as Error).message}`);
          callback({});
        }
      },
      { useSystemPicker: false }
    );
    // Mikrofon pro skrytou snímací stránku, celá obrazovka pro přehrávač klipů
    // (tlačítko ⛶ v přehrávači jinak nic neudělá), oznámení.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
      cb(['media', 'display-capture', 'notifications', 'fullscreen', 'pointerLock'].includes(permission));
    });
  }

  /**
   * Relace webu Kine v appce (záložka Kine, chat vysílání) - nastaví se při startu,
   * dřív než ji použije jakékoli okno. Dřív se pravidla nastavovala až se záložkou
   * Kine, takže v Kine Clipperu (záložku nemá) dostal chat od Electronu cokoli.
   * Co smí kdo, rozhoduje src/shared/webGuard.ts: kamera a mikrofon jen hlavní
   * stránce Kine, zbytek seznamu jen Kine, všechno ostatní (i openExternal) nikdo.
   */
  private installKineWebSession(): void {
    const ses = session.fromPartition(KINE_WEB_PARTITION);
    const topUrl = (wc: Electron.WebContents | null): string | null => {
      try {
        return wc && !wc.isDestroyed() ? wc.getURL() : null;
      } catch {
        return null;
      }
    };
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      const ok = kineWebPermission(permission, { requestingUrl: details.requestingUrl, isMainFrame: details.isMainFrame, topUrl: topUrl(wc) }, this.settings.get().siteUrl);
      if (!ok) {
        let origin = '?';
        try {
          origin = new URL(details.requestingUrl).origin;
        } catch {
          // adresa bez původu
        }
        log(`web Kine v okně: oprávnění ${permission} zamítnuto (${origin})`);
      }
      callback(ok);
    });
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) =>
      kineWebPermission(permission, { requestingUrl: details.requestingUrl ?? requestingOrigin, isMainFrame: details.isMainFrame, topUrl: topUrl(wc) }, this.settings.get().siteUrl)
    );
    // USB / HID / sériová zařízení web Kine nepotřebuje.
    ses.setDevicePermissionHandler(() => false);
  }

  // ---- tray -------------------------------------------------------------------

  private createTray(): void {
    this.tray = new Tray(trayIcon(this.appIcon()));
    const open = () => this.openSettings(this.settings.get().appMode === 'full' && this.settings.get().onboarded ? 'kine' : undefined);
    this.tray.on('click', open);
    this.tray.on('double-click', open);
    this.rebuildTray();
  }

  /**
   * Hladiny zvuku ze snímací stránky: okna dostanou měřáky (kanál
   * "audio:levels", ne přes status - ten přestavuje i nabídku u hodin).
   * Když hra běží a zvuk hry je 20 s úplně tichý, hráč dostane jednou
   * upozornění, odkud appka zvuk bere (výchozí výstup Windows) - typicky
   * hra hraje do jiného zařízení, než je ve Windows výchozí.
   */
  /** Zvuk z Chromia při hře mlčel - od teď (do konce běhu appky) se bere přímo z Windows. */
  private silentTryNative = false;
  private onAudioLevels(levels: AudioLevels): void {
    // Měřáky jen do okna nastavení (jinam nepatří a 10x za sekundu je zbytečné všem).
    const win = this.settingsWindow;
    if (win && !win.isDestroyed()) win.webContents.send('audio:levels', levels);
    const game = this.games.current();
    // Zvuk hry z Chromia při hře 20 s mlčí: než se hráči cokoli píše, zkusit ho jednou vzít přímo
    // z Windows (jako OBS). U headsetů s vlastním ovladačem (Logitech G HUB, Razer…) se zařízení
    // přes Chromium otevře bez chyby, ale nedává nic - a pomocník se sám nespustil, protože chyba nepřišla.
    const sa = this.settings.get();
    if (process.platform === 'win32' && levels.system !== null && game && levels.systemSilentSeconds >= 20 && !levels.systemNative && !this.silentTryNative && !sa.systemAudioDevice && !sa.systemAudioOutput && !this.live.active()) {
      this.silentTryNative = true;
      log('zvuk hry mlčí 20 s - zkouší se přímo z Windows (pomocník)');
      this.restartForAudio('zvuk hry mlčí', true);
      return;
    }
    if (levels.system !== null && game && levels.systemSilentSeconds >= 20 && this.silenceWarnedFor !== this.capture.captureSession()) {
      this.silenceWarnedFor = this.capture.captureSession();
      const device = levels.systemDevice || this.t('audioDefaultDevice');
      const text = this.t('toastSystemAudioSilent', { game: game.name, device });
      // Okénko ve hře (klipy by byly bez zvuku hry - teď to hráče zajímá) + v okně; systémové oznámení ne.
      this.addNotice({ id: 'audio-silent', text, kind: 'warn', tab: 'settings:audio' });
      void this.toast.show(text, 'warn', { onClick: () => this.openSettings('settings:audio') });
    } else if (levels.system !== null && levels.systemSilentSeconds === 0 && this.notices.some((n) => n.id === 'audio-silent')) {
      this.dismissNotice('audio-silent');
    }
  }

  /**
   * Kamera v klipech hlásí stav: nejde (obsazená, odpojená…) = tiché upozornění
   * (okno, odkaz do Záznam -> Kamera) - nahrává se dál bez ní; zase jde = upozornění pryč.
   */
  private onClipCamera(camera: ClipCameraStatus): void {
    if (!this.settings.get().clipCamera) return;
    if (camera.state === 'error' && camera.message) {
      // Stejná chyba při dalším pokusu (každých 15 s) už se nehlásí znovu.
      const id = 'capture:camera';
      const text = this.t('toastClipCameraFailed', { reason: this.cameraReason(camera.message) });
      if (!this.notices.some((n) => n.id === id && n.text === text)) this.quietNotice(id, text, 'warn', 'settings:camera');
    } else if (camera.state === 'on') {
      this.dismissNotice('capture:camera');
    }
    this.pushStatusSoon();
  }

  /** Proč kamera v klipech nejde - texty jako u kamery ve vysílání (klíče z liveCompositor.cameraErrorText). */
  private cameraReason(code: string): string {
    if (code.startsWith('camera-busy')) return this.t('liveCameraBusy');
    if (code.startsWith('camera-missing')) return this.t('liveCameraMissing');
    if (code.startsWith('camera-denied')) return this.t('liveCameraDenied');
    if (code.startsWith('camera-unsupported')) return this.t('clipCameraUnsupported');
    if (code.startsWith('camera disconnected')) return this.t('liveCameraDisconnected');
    return this.t('liveCameraFailed', { message: code.replace(/^camera:\s*/, '').slice(0, 120) });
  }

  /** Kamera v klipech podle nastavení (pro snímací stránku). */
  private clipCameraScene(s: Settings): SceneCamera | null {
    return s.clipCamera ? { deviceId: s.clipCameraDevice, position: s.clipCameraPosition, size: s.clipCameraSize, shape: s.clipCameraShape, mirror: s.clipCameraMirror, width: s.clipCameraScale, x: s.clipCameraX, y: s.clipCameraY, frame: this.sceneFrame(s.cameraFrame) } : null;
  }

  statusLine(): string {
    const s = this.settings.get();
    const game = this.games.current();
    const rec = this.capture.recordingInfo();
    if (rec) return this.t('trayRecording', { game: game?.name ?? rec.game ?? '' }).replace(/\s*·\s*$/, '');
    const saving = this.capture.savingInfo();
    if (saving) return this.t('trayRecordingSaving', { percent: saving.percent ?? 0 });
    if (this.paused) return this.t('trayPaused');
    if (this.capture.state === 'on' || this.capture.state === 'starting') {
      return game ? this.t('trayCapturing', { game: game.name }) : this.t('trayCapturingNoGame');
    }
    if (s.detection === 'manual') return this.t('trayIdleManual', { hotkey: hotkeyLabel(s.toggleHotkey) });
    if (s.detection === 'always') return this.t('trayIdleAlways');
    return this.t('trayIdle');
  }

  rebuildTray(): void {
    if (!this.tray) return;
    const s = this.settings.get();
    const pending = this.uploader.pending();
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: `${PRODUCT} · ${this.statusLine()}`, enabled: false },
    ];
    if (pending > 0) {
      items.push({ label: this.uploader.isPausedByGame() ? this.t('trayUploadsPaused', { count: pending }) : this.t('trayUploads', { count: pending }), enabled: false });
    }
    if (!this.auth.current()) items.push({ label: this.t('trayNotLoggedIn'), click: () => this.openSettings('account') });
    // Zkratka, která nejde (drží ji jiný program) - vidět i bez otevření okna, klik vede do nastavení.
    for (const p of this.hotkeys.currentProblems().filter((x) => x.reason !== 'helper-down')) {
      items.push({ label: `⚠ ${this.t('hotkeyProblem', { hotkey: hotkeyLabel(p.hotkey), reason: this.hotkeyReasonText(p.reason) })}`, click: () => this.openSettings('settings:hotkeys') });
    }
    const saving = this.capture.savingInfo();
    const liveState = this.live.current().state;
    const onAir = liveState === 'live' || liveState === 'reconnecting';
    items.push(
      { type: 'separator' },
      { label: this.t('trayClipNow', { hotkey: hotkeyLabel(s.clipHotkey) }), click: () => void this.onClipHotkey(), enabled: this.capture.state === 'on' },
      saving
        ? { label: this.t('trayRecordingSaving', { percent: saving.percent ?? 0 }), enabled: false }
        : {
            label: this.capture.recordingInfo() ? this.t('trayRecordStop') : this.t('trayRecordStart', { hotkey: s.recordHotkey ? hotkeyLabel(s.recordHotkey) : '' }).replace(/\s*\(\)$/, ''),
            click: () => void this.toggleRecording(),
            enabled: this.capture.state === 'on',
          },
      liveState === 'idle'
        ? { label: this.t('trayLiveStart'), click: () => this.openLiveDialog() }
        : liveState === 'stopping'
          ? { label: this.t('trayLiveStopping'), enabled: false }
          : { label: this.t('trayLiveStop', { time: liveElapsed(this.live.current().since) }), click: () => void this.stopLive() }
    );
    if (onAir) {
      // Během vysílání: "Hned jsem zpět" (schová hru i kameru) a ztlumení mikrofonu - bez přepínání do okna.
      const sceneSettings = this.settings.get();
      items.push(
        // Scény vysílání (hra, jen kamera, text...) - přepnout bez okna.
        {
          label: this.t('trayLiveScene', { scene: this.sceneName(this.activeScene()) }),
          submenu: sceneSettings.liveScenes.map((scene) => ({
            label: this.sceneName(scene),
            type: 'radio' as const,
            checked: scene.id === sceneSettings.liveSceneId,
            click: () => this.setLiveScene(scene.id),
          })),
        },
        { label: this.t('trayLiveBrb'), type: 'checkbox', checked: this.liveBrb, click: () => this.toggleLiveBrb() },
        { label: this.t('trayLiveMuteMic'), type: 'checkbox', checked: this.liveMicMuted, click: () => this.setLiveMicMuted(!this.liveMicMuted) }
      );
    }
    items.push(
      { label: this.t('trayLibrary'), click: () => this.openSettings('clips') },
      { label: this.t('traySettings'), click: () => this.openSettings('settings') },
      { label: this.paused ? this.t('trayResume') : this.t('trayPause'), click: () => void this.togglePause() },
      { label: this.t('trayOpenKine'), click: () => this.openKine() },
      { type: 'separator' }
    );
    // Stažená aktualizace: jedním klikem restart do nové verze (během vysílání / nahrávání vede do okna, kde se řekne proč ne).
    const update = updateProgress();
    if (update.phase === 'ready') {
      items.push({
        label: this.t('trayUpdateNow', { version: update.version ?? '' }),
        click: () =>
          void this.installUpdate().then((r) => {
            if (r !== 'ok') this.openSettings('about');
          }),
      });
    }
    items.push({ label: this.t('trayQuit'), click: () => this.quit() });
    this.tray.setContextMenu(Menu.buildFromTemplate(items));
    this.tray.setToolTip(`${PRODUCT} · ${this.statusLine()}`);
    // Červená tečka na ikoně, dokud běží nahrávání zápasu nebo vysílání.
    const recording = !!this.capture.recordingInfo() || onAir;
    if (recording !== this.trayDotShown) {
      this.trayDotShown = recording;
      this.tray.setImage(trayIcon(this.appIcon(), recording));
    }
  }

  private async togglePause(): Promise<void> {
    if (!this.paused && this.live.active()) {
      void this.toast.show(this.t('toastLiveKeepsCapture'), 'warn');
      return;
    }
    this.paused = !this.paused;
    if (this.paused) await this.stopCapture('buffer-off');
    else if (this.settings.get().detection === 'always' || (this.settings.get().detection === 'games' && this.games.current())) {
      await this.capture.start().catch(() => undefined);
    }
    this.rebuildTray();
    this.pushStatus();
  }

  // ---- okna -------------------------------------------------------------------

  openSettings(tab?: string): void {
    void this.auth.refresh();
    if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
      if (tab) this.settingsWindow.webContents.send('navigate', tab);
      this.settingsWindow.show();
      this.settingsWindow.focus();
      return;
    }
    // V režimu "Kine + klipy" je v okně i web - potřebuje víc místa, ať se
    // nepřepne do rozložení pro telefon.
    const full = this.settings.get().appMode === 'full';
    const win = new BrowserWindow({
      width: full ? 1320 : 960,
      height: full ? 840 : 680,
      minWidth: full ? 1000 : 760,
      minHeight: full ? 620 : 540,
      title: PRODUCT,
      backgroundColor: '#050506',
      autoHideMenuBar: true,
      icon: this.appIcon(),
      // AudioVideoTracks: přehrávač klipů přepíná stopy zvuku (hra / mikrofon) - renderer/player.ts.
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, spellcheck: false, enableBlinkFeatures: 'AudioVideoTracks' },
    });
    win.setMenuBarVisibility(false);
    this.settingsWindow = win;
    this.applyShortcutIcons();
    this.applyWindowGlass(win);
    void win.loadFile(join(RENDERER_DIR, 'settings.html'), { query: tab ? { tab } : {} });
    win.on('closed', () => {
      this.settingsWindow = null;
      this.destroyKineView();
      // Náhled toho, co se nahrává, už nikdo nevidí.
      this.setPreviewWant(null);
    });
    // Zmenšené okno = web Kine v něm nikdo nevidí - uspat (video, zvuk, běh na pozadí); po obnovení probrat.
    // Totéž náhled nahrávání: snímací stránka ho přestane posílat.
    win.on('minimize', () => {
      this.sleepKineView(true);
      this.capture.setPreview(null);
    });
    // Hraje se a hráč je v jiném okně: náhled nikdo nesleduje a jen bere výkon. Klik do okna ho zase pustí.
    win.on('blur', () => {
      if (this.games.current()) this.capture.setPreview(null);
    });
    win.on('focus', () => this.capture.setPreview(this.previewWant));
    win.on('hide', () => {
      this.sleepKineView(true);
      this.capture.setPreview(null);
    });
    win.on('restore', () => {
      this.sleepKineView(false);
      this.capture.setPreview(this.previewWant);
    });
    win.on('show', () => {
      this.sleepKineView(false);
      this.capture.setPreview(this.previewWant);
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
  }

  openReview(sessionId: string): void {
    if (this.reviewWindow && !this.reviewWindow.isDestroyed()) {
      this.reviewWindow.webContents.send('navigate', sessionId);
      this.reviewWindow.show();
      this.reviewWindow.focus();
      return;
    }
    const win = new BrowserWindow({
      width: 720,
      height: 620,
      minWidth: 540,
      minHeight: 440,
      title: PRODUCT,
      backgroundColor: '#050506',
      autoHideMenuBar: true,
      alwaysOnTop: true,
      icon: this.appIcon(),
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, spellcheck: false, enableBlinkFeatures: 'AudioVideoTracks' },
    });
    win.setMenuBarVisibility(false);
    this.reviewWindow = win;
    this.applyShortcutIcons();
    void win.loadFile(join(RENDERER_DIR, 'review.html'), { query: { session: sessionId } });
    win.once('ready-to-show', () => win.setAlwaysOnTop(false));
    win.on('closed', () => {
      this.reviewWindow = null;
    });
  }

  /** Adresa patří ke Kine z nastavení (stejný web; playkine.com a www.playkine.com jsou totéž). */
  private isKineUrl(url: string): boolean {
    return kineUrlMatches(url, this.settings.get().siteUrl);
  }

  /** Kine pro přechody stránek: web z nastavení nebo oficiální adresa Kine (src/shared/webGuard.ts). */
  private isKineSite(url: string): boolean {
    return isKineSite(url, this.settings.get().siteUrl);
  }

  /**
   * Hlídání přechodů webu Kine v appce (záložka Kine, chat vysílání). O hlavní
   * stránce rozhodne `mainFrame` (true = zastavit) - stejně pro odkaz (will-navigate)
   * i pro přesměrování serverem (will-redirect), ať se cizí web nedostane do okna
   * oklikou přes přesměrování z Kine. Vložené rámce (přehrávač, ochrana proti botům)
   * smí jen na web - na kine:// ani jiné protokoly systému ne (a nic se kvůli nim
   * neotvírá v prohlížeči).
   */
  private guardNavigation(wc: Electron.WebContents, mainFrame: (url: string) => boolean): void {
    wc.on('will-navigate', (e) => {
      if (mainFrame(e.url)) e.preventDefault();
    });
    wc.on('will-redirect', (e) => {
      if (e.isMainFrame ? mainFrame(e.url) : !isWebFrameUrl(e.url)) e.preventDefault();
    });
    wc.on('will-frame-navigate', (e) => {
      if (!e.isMainFrame && !isWebFrameUrl(e.url)) e.preventDefault();
    });
  }

  /**
   * Otevře Kine. V režimu "Kine + klipy" jako záložku hlavního okna (web
   * Kine vložený do okna, s trvalým přihlášením), jinak v prohlížeči.
   */
  openKine(path = ''): void {
    const s = this.settings.get();
    const cleanPath = path ? (path.startsWith('/') ? path : `/${path}`) : '';
    const url = s.siteUrl + cleanPath;
    if (s.appMode !== 'full') {
      void this.openKineInBrowser(url, cleanPath || '/');
      return;
    }
    if (this.kineView && !this.kineView.webContents.isDestroyed()) {
      if (path) void this.kineView.webContents.loadURL(url);
    } else if (path) {
      this.pendingKinePath = path;
    }
    this.openSettings('kine');
  }

  /**
   * Kine Clipper otvírá Kine v prohlížeči. Když je appka přihlášená, vezme
   * si jednorázový token a pošle prohlížeč přes /connect/app - ten se
   * přihlásí stejným účtem a teprve pak skočí na cíl. Bez toho by čerstvě
   * nahraný (soukromý) klip v prohlížeči s jiným nebo žádným účtem hlásil
   * „nemáš přístup“. Bez přihlášení (nebo když token nevyjde) jde odkaz rovnou.
   */
  private async openKineInBrowser(url: string, nextPath: string): Promise<void> {
    if (this.auth.current()) {
      try {
        const th = await this.auth.webLinkToken();
        if (th) {
          await shell.openExternal(`${this.settings.get().siteUrl}/connect/app?th=${encodeURIComponent(th)}&next=${encodeURIComponent(nextPath)}`);
          return;
        }
      } catch (e) {
        log(`otevření Kine s přihlášením: ${(e as Error).message}`);
      }
    }
    await shell.openExternal(url);
  }

  /** Web Kine vložený do hlavního okna; vznikne, až ho stránka poprvé ukáže. */
  private ensureKineView(win: BrowserWindow): WebContentsView {
    if (this.kineView && !this.kineView.webContents.isDestroyed()) return this.kineView;
    // Žádný preload (web mluví s appkou jen přes odkazy kine://); oprávnění relace
    // nastavuje už start appky (installKineWebSession).
    const view = new WebContentsView({ webPreferences: { partition: KINE_WEB_PARTITION, contextIsolation: true, sandbox: true } });
    // Web pozná, že běží v appce (Sidebar ukáže "Klipy v PC", /download řekne, že appku už máš).
    view.webContents.setUserAgent(`${view.webContents.getUserAgent()} KineDesktop/${app.getVersion()}`);
    const external = (target: string) => {
      if (target.startsWith('kine://')) {
        void this.handleDeepLink(target);
        return true;
      }
      // Soubor z disku (přetažený do okna) ani jiný protokol do hlavní stránky nepatří.
      if (!isWebPageUrl(target)) return true;
      if (/^https?:/i.test(target) && !this.isKineSite(target)) {
        void shell.openExternal(target);
        return true;
      }
      return false;
    };
    view.webContents.setWindowOpenHandler(({ url: target }) => {
      if (!external(target) && this.isKineSite(target)) void view.webContents.loadURL(target);
      return { action: 'deny' };
    });
    // Odkazy, přesměrování serverem i vložené rámce (guardNavigation).
    this.guardNavigation(view.webContents, external);
    view.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      log(`Kine v okně: ${description} (${code}) ${url}`);
      // Místo chybové stránky Chromia zůstane náš text s tlačítkem Obnovit.
      this.kineViewFailed = true;
      view.setVisible(false);
      this.kineViewShown = false;
      this.broadcast('kineView:failed', description);
    });
    view.webContents.on('did-finish-load', () => {
      this.kineViewFailed = false;
      if (this.kineViewWanted && !this.kineViewShown) {
        view.setVisible(true);
        this.kineViewShown = true;
      }
      void this.syncLogin(view);
    });
    // Přihlášení/odhlášení na webu je přechod uvnitř stránky (Next.js), ne nové načtení.
    view.webContents.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
      if (isMainFrame) void this.syncLogin(view);
    });
    win.contentView.addChildView(view);
    view.setVisible(false);
    const path = this.pendingKinePath ?? '';
    this.pendingKinePath = null;
    const s = this.settings.get();
    void view.webContents.loadURL(s.siteUrl + (path ? (path.startsWith('/') ? path : `/${path}`) : ''));
    this.kineView = view;
    return view;
  }

  /**
   * Jedno přihlášení pro appku i web v okně. Appka přihlášená, web ne ->
   * web dostane jednorázový token a přihlásí se (/connect/app). Web
   * přihlášený, appka ne -> appka si z jeho tokenu udělá vlastní relaci.
   * Každá strana má svou relaci; nic se nesdílí, nic se navzájem neodhlašuje.
   */
  private async syncLogin(view: WebContentsView): Promise<void> {
    if (this.loginSyncBusy || Date.now() < this.loginSyncNextAt) return;
    if (view.webContents.isDestroyed() || view.webContents.isLoading() || !this.isKineUrl(view.webContents.getURL())) return;
    // Stránka /connect/app se právě přihlašuje - nechat ji dokončit.
    if (new URL(view.webContents.getURL()).pathname.startsWith('/connect/app')) return;
    this.loginSyncBusy = true;
    try {
      const web = (await view.webContents.executeJavaScript(
        `(() => { try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v && v.access_token ? { token: v.access_token, user: (v.user && v.user.id) || null } : null; } } } catch (e) {} return null; })()`,
        true
      )) as { token: string; user: string | null } | null;
      const account = this.auth.current();
      const webUser = web?.user ?? null;
      const webBefore = this.lastWebUser;
      this.lastWebUser = webUser;

      if (account && !web) {
        if (webBefore) {
          // Web v okně se odhlásil (dřív tam relace byla) - odhlásí se i appka.
          log('přihlášení: web v okně se odhlásil -> odhlašuje se i appka');
          await this.auth.logout();
        } else {
          // Web relaci nikdy neměl - dostane ji od appky (jednorázový token, vlastní relace).
          const th = await this.auth.webLinkToken();
          if (!th) throw new Error('no web token');
          const current = new URL(view.webContents.getURL());
          const next = current.pathname.startsWith('/connect') || current.pathname.startsWith('/login') ? '/' : current.pathname + current.search;
          log('přihlášení: appka -> web v okně');
          // Kdyby se to z jakéhokoli důvodu nepovedlo, nezkoušet to dokola.
          this.loginSyncNextAt = Date.now() + 120000;
          await view.webContents.loadURL(`${this.settings.get().siteUrl}/connect/app?th=${encodeURIComponent(th)}&next=${encodeURIComponent(next)}`);
        }
      } else if (!account && web?.token) {
        log('přihlášení: web v okně -> appka');
        await this.auth.loginFromWebToken(web.token);
      } else if (account && web?.token && webUser && webUser !== account.userId && webBefore === account.userId) {
        // Hráč se ve webu přepnul na jiný účet - appka jde s ním.
        log('přihlášení: web v okně změnil účet -> appka ho následuje');
        await this.auth.logout();
        await this.auth.loginFromWebToken(web.token);
      }
    } catch (e) {
      log(`srovnání přihlášení: ${(e as Error).message}`);
      this.loginSyncNextAt = Date.now() + 60000;
    } finally {
      this.loginSyncBusy = false;
    }
  }

  /** Odhlášení v appce odhlásí i web v okně (jeho relace se smaže). */
  private async clearWebLogin(): Promise<void> {
    this.lastWebUser = null;
    try {
      await session.fromPartition(KINE_WEB_PARTITION).clearStorageData({ storages: ['localstorage', 'cookies', 'indexdb'] });
      if (this.kineView && !this.kineView.webContents.isDestroyed()) void this.kineView.webContents.loadURL(this.settings.get().siteUrl);
    } catch (e) {
      log(`odhlášení webu: ${(e as Error).message}`);
    }
  }

  /** Stránka řekne, kde má web ležet (obdélník obsahu v okně, v DIP). */
  showKineView(bounds: { x: number; y: number; width: number; height: number }): void {
    const win = this.settingsWindow;
    if (!win || win.isDestroyed()) return;
    if (this.settings.get().appMode !== 'full') return;
    const view = this.ensureKineView(win);
    const clean = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(1, Math.round(bounds.width)),
      height: Math.max(1, Math.round(bounds.height)),
    };
    view.setBounds(clean);
    this.kineViewWanted = true;
    if (!this.kineViewShown && !this.kineViewFailed) {
      view.setVisible(true);
      this.kineViewShown = true;
      this.sleepKineView(false);
    }
  }

  hideKineView(): void {
    this.kineViewWanted = false;
    if (this.kineView && !this.kineView.webContents.isDestroyed() && this.kineViewShown) this.kineView.setVisible(false);
    this.kineViewShown = false;
    this.sleepKineView(true);
  }

  /** Nahraný klip na Kine: v Kine do PC v záložce Kine, v Kine Clipperu v prohlížeči. */
  openClipOnKine(id: string): void {
    const clip = this.library.get(id);
    if (clip?.upload?.state === 'done') this.openKine(clip.upload.url.replace(this.settings.get().siteUrl, '') || '/');
  }

  /**
   * Web Kine v okně, když ho nikdo nevidí (jiná záložka) nebo když běží
   * hra: zastaví přehrávání a ztlumí se, ať nežere procesor, grafiku ani
   * síť, které patří hře. Při návratu na záložku (a bez hry) se zas
   * probere - video si hráč pustí sám.
   */
  private kineViewDropTimer: ReturnType<typeof setTimeout> | null = null;
  private kineViewDropped = false;
  /**
   * Paměť: web Kine v okně (celá stránka s videi, stovky MB) se zahodí, když ho nikdo nevidí -
   * minutu po startu hry, nebo po pěti minutách na jiné záložce. Vznikne znovu sám, až se na
   * záložku Kine hráč vrátí (showKineView -> ensureKineView); přihlášení drží cookies. Když hra
   * skončí a záložka Kine je zrovna otevřená, stránka si o web řekne znovu (kineView:retry).
   */
  private planKineViewDrop(): void {
    if (this.kineViewDropTimer) clearTimeout(this.kineViewDropTimer);
    this.kineViewDropTimer = null;
    const view = this.kineView;
    if (!view || view.webContents.isDestroyed()) return;
    const unseen = () => !!this.games.current() || !this.kineViewShown;
    if (!unseen()) return;
    this.kineViewDropTimer = setTimeout(() => {
      this.kineViewDropTimer = null;
      if (!this.kineView || !unseen()) return;
      log(`web Kine v okně se uvolnil z paměti (${this.games.current() ? 'běží hra' : 'jiná záložka'})`);
      this.destroyKineView();
      this.kineViewDropped = true;
    }, this.games.current() ? 60_000 : 300_000);
    this.kineViewDropTimer.unref?.();
  }

  private sleepKineView(sleep: boolean): void {
    this.planKineViewDrop();
    // Uvolněný web: po hře / po návratu do okna si o něj stránka řekne znovu (je-li záložka Kine otevřená).
    if (!sleep && this.kineViewDropped && !this.kineView && !this.games.current()) {
      this.kineViewDropped = false;
      const win = this.settingsWindow;
      if (win && !win.isDestroyed()) win.webContents.send('kineView:retry', null);
    }
    const view = this.kineView;
    if (!view || view.webContents.isDestroyed()) return;
    const wc = view.webContents;
    // Během hry spí i viditelný web; bez hry se řídí tím, jestli je záložka Kine vidět.
    const shouldSleep = sleep || !!this.games.current() || !this.kineViewShown;
    try {
      wc.setBackgroundThrottling(shouldSleep);
      wc.setAudioMuted(shouldSleep);
      if (shouldSleep && !wc.isLoading()) {
        void wc.executeJavaScript(`document.querySelectorAll('video, audio').forEach((m) => { try { m.pause(); } catch (e) {} })`, true).catch(() => undefined);
      }
    } catch (e) {
      log(`uspání webu v okně: ${(e as Error).message}`);
    }
  }

  reloadKineView(): void {
    const view = this.kineView;
    if (!view || view.webContents.isDestroyed()) {
      // Ještě nevznikl (nebo padl) - vznikne, až se stránka znovu ohlásí.
      if (this.settingsWindow) this.settingsWindow.webContents.send('kineView:retry', null);
      return;
    }
    this.kineViewFailed = false;
    view.webContents.reload();
  }

  private destroyKineView(): void {
    const view = this.kineView;
    this.kineView = null;
    this.kineViewShown = false;
    this.kineViewFailed = false;
    if (!view) return;
    try {
      if (this.settingsWindow && !this.settingsWindow.isDestroyed()) this.settingsWindow.contentView.removeChildView(view);
    } catch {
      // okno už je pryč
    }
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    } catch {
      // už zavřené
    }
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  }

  status(): Status {
    const account = this.auth.current();
    const game = this.games.current();
    return {
      capture: this.capture.state,
      videoEngine: this.capture.engine,
      captureError: this.capture.error,
      captureSource: this.capture.state === 'on' ? this.sourceState?.info ?? null : null,
      game: game?.name ?? null,
      gameSource: game?.source ?? null,
      gameExe: game?.exe ?? null,
      uploadsPending: this.uploader.pending(),
      uploadsPaused: this.uploader.isPausedByGame(),
      account: account
        ? {
            username: account.username,
            usernameChosen: account.usernameChosen ?? true,
            // E-mail do okna jen napůl - okno appky bývá vidět ve vysílání.
            email: maskEmail(account.email),
            plan: account.plan,
            planUntil: account.planUntil,
            clipsPlus: account.clipsPlus,
            kinePlus: account.kinePlus,
            maxClipSeconds: maxClipSecondsFor(account),
            plusAvailable: account.plusAvailable,
            prices: account.prices,
          }
        : null,
      paused: this.paused,
      // Zkoušky mimo Windows: KINE_TEST_ELEVATED_UI ukáže řádek se zapnutím, ať je vidět na snímku.
      elevatedHotkeys: this.elevated?.current() ?? (TEST_MODE && process.env.KINE_TEST_ELEVATED_UI ? 'off' : 'unsupported'),
      hotkeyProblems: this.hotkeys.currentProblems().map((p) => this.t('hotkeyProblem', { hotkey: hotkeyLabel(p.hotkey), reason: this.hotkeyReasonText(p.reason) })),
      chordsSupported: this.hotkeys.chordsSupported() && (this.helper?.isRunning() ?? false),
      version: app.getVersion(),
      variant: VARIANT,
      store: IS_STORE,
      autoClipsLive: this.gameEvents.live(),
      recordingSince: this.capture.recordingInfo()?.since ?? null,
      recordingSaving: this.capture.savingInfo() ?? (this.finishingRecording ? { since: Date.now(), percent: null } : null),
      clipsSaving: this.clipsSaving,
      batterySaverActive: this.batterySaving && (this.capture.state === 'on' || this.capture.state === 'starting'),
      notices: [...this.notices],
      hwEncoder: this.capture.hwEncoder,
      clipCamera: this.settings.get().clipCamera ? this.capture.clipCamera : null,
      live: this.live.current(),
      update: updateProgress(),
      updateIssue: this.updateIssue,
      smartAppControl: this.smartAppControl,
      helperBlocked: this.helper?.isBlocked() ?? false,
      compress: this.compressor.current(),
      windowGlass: this.windowGlassOn(),
      windowGlassSupported: this.windowGlassSupported(),
      voice: this.voice?.status() ?? { state: 'off', heard: null, error: null },
      livePipHidden: this.livePipHidden,
      chatAudio: this.capture.state === 'on' ? this.chatAudioState : null,
      chatRunning: this.chatRunning,
      pip: this.settings.get().clipPip && this.capture.state === 'on' ? this.pipState : null,
    };
  }

  // ---- vzhled: průhledné okno ------------------------------------------------------------

  /** Acrylic za oknem umí Windows 11 22H2+ (sestavení 22621); jinde zůstane barevné pozadí ve stránce. */
  private windowGlassSupported(): boolean {
    if (process.platform !== 'win32') return false;
    const build = Number(release().split('.')[2] ?? 0);
    return Number.isFinite(build) && build >= 22621;
  }

  private windowGlassOn(): boolean {
    const s = this.settings.get();
    return s.look === 'glass' && s.glassWindow && this.windowGlassSupported();
  }

  /** Průhledné okno: Acrylic (rozmazaná plocha za oknem) + průhledné pozadí okna; vypnuto = plná barva. */
  private applyWindowGlass(win: BrowserWindow | null | undefined): void {
    if (!win || win.isDestroyed() || process.platform !== 'win32') return;
    const on = this.windowGlassOn();
    try {
      win.setBackgroundMaterial(on ? 'acrylic' : 'none');
      win.setBackgroundColor(on ? '#00000000' : '#050506');
    } catch (e) {
      log(`průhledné okno: ${(e as Error).message}`);
    }
  }

  pushStatus(): void {
    this.broadcast('status', this.status());
    this.rebuildTray();
  }

  pushClips(): void {
    this.broadcast('clips', this.library.listAll());
  }

  /**
   * Kolik appka právě bere (jako Správce úloh): procesor a paměť všech
   * jejích procesů Electronu - hlavní, snímání (obrazovka + kódování přes
   * grafiku), okna, grafika. ffmpeg (jen kopíruje kousky) a pomocník pro
   * Windows se změřit nedají a v součtu nejsou. Procesor je za dobu od
   * minulého dotazu - první dotaz ukáže 0 (okno se ptá každé 2 s).
   */
  resourceUsage(): ResourceUsage {
    const cores = Math.max(1, cpus().length);
    const pidOf = (wc: Electron.WebContents | null | undefined) => {
      try {
        return wc && !wc.isDestroyed() ? wc.getOSProcessId() : -1;
      } catch {
        return -1;
      }
    };
    const capturePid = this.capture.capturePid() ?? -1;
    const kinePid = pidOf(this.kineView?.webContents);
    const windowPids = new Set([pidOf(this.settingsWindow?.webContents), pidOf(this.reviewWindow?.webContents)]);
    const groups = new Map<Key, { cpu: number; mem: number }>();
    let cpu = 0;
    let mem = 0;
    for (const m of app.getAppMetrics()) {
      const c = Math.max(0, m.cpu?.percentCPUUsage ?? 0);
      const mb = Math.max(0, (m.memory?.workingSetSize ?? 0) / 1024);
      cpu += c;
      mem += mb;
      const key: Key =
        m.type === 'Browser'
          ? 'usageMain'
          : m.pid === capturePid
            ? 'usageCapture'
            : m.type === 'GPU'
              ? 'usageGpu'
              : m.pid === kinePid
                ? 'usageKine'
                : windowPids.has(m.pid)
                  ? 'usageWindow'
                  : 'usageOther';
      const g = groups.get(key) ?? { cpu: 0, mem: 0 };
      g.cpu += c;
      g.mem += mb;
      groups.set(key, g);
    }
    const round1 = (n: number) => Math.round(n * 10) / 10;
    return {
      cpuPercent: round1(cpu),
      cpuPercentOfTotal: round1(cpu / cores),
      memoryMb: Math.round(mem),
      parts: [...groups.entries()]
        .sort((a, b) => b[1].mem - a[1].mem)
        .map(([key, g]) => ({ label: this.t(key), cpuPercent: round1(g.cpu / cores), memoryMb: Math.round(g.mem) })),
    };
  }

  /** Kolik místa berou klipy, koš a zásobník a kolik je na disku volno (panel Úložiště). */
  storageInfo(): { clipsBytes: number; clipsCount: number; trashBytes: number; trashCount: number; bufferBytes: number; freeBytes: number; clipsDir: string } {
    const usage = this.library.usage();
    return { ...usage, bufferBytes: this.capture.bufferBytes(), freeBytes: freeDiskBytes(this.settings.clipsDir()), clipsDir: this.settings.clipsDir() };
  }

  /**
   * Zkrácení / ztlumení klipu (edit.ts). Buď nový klip vedle původního,
   * nebo přepsání původního (ten se nejdřív zapíše bokem a pak přejmenuje,
   * ať při chybě nezůstane rozbitý soubor). Průběh chodí oknům jako
   * "clips:trimProgress".
   */
  // ---- AI sestřih -------------------------------------------------------------------------------

  /** Starý soubor s jedním klíčem (do 0.23.0) - převezme se jako klíč pro "vlastní adresu". */
  private aiKeyFile(): string {
    return join(app.getPath('userData'), 'ai-key.bin');
  }

  /** Klíče k vlastní AI, jeden na poskytovatele - zašifrované systémem (safeStorage). */
  private aiKeysFile(): string {
    return join(app.getPath('userData'), 'ai-keys.bin');
  }

  /** Zkouška appky na systému bez bezpečného úložiště: klíče jen v paměti (nikdy na disk). */
  private aiTestKeys: Record<string, string> = {};

  private aiCanStore(): boolean {
    try {
      return safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
    } catch {
      return false;
    }
  }

  /** Všechny klíče (okno je zpátky nikdy nedostane - jen jestli jsou). */
  private aiKeys(): Partial<Record<AiProviderId, string>> {
    if (!this.aiCanStore()) return TEST_MODE ? { ...this.aiTestKeys } : {};
    const out: Partial<Record<AiProviderId, string>> = {};
    try {
      const raw = JSON.parse(safeStorage.decryptString(readFileSync(this.aiKeysFile()))) as Record<string, unknown>;
      for (const id of AI_PROVIDER_IDS) if (typeof raw[id] === 'string' && raw[id]) out[id] = String(raw[id]);
    } catch {
      // ještě žádné nejsou
    }
    if (!out.custom) {
      try {
        const old = safeStorage.decryptString(readFileSync(this.aiKeyFile()));
        if (old) out.custom = old;
      } catch {
        // starý klíč není
      }
    }
    return out;
  }

  private aiKeyFor(provider: AiProviderId): string | null {
    return this.aiKeys()[provider] ?? null;
  }

  aiKeyStatus(): { hasKey: boolean; canStore: boolean; watermark: boolean; keys: Record<AiProviderId, boolean> } {
    const keys = this.aiKeys();
    const has = Object.fromEntries(AI_PROVIDER_IDS.map((id) => [id, !!keys[id]])) as Record<AiProviderId, boolean>;
    const main = aiProviderOf(this.settings.get().aiOwnProvider);
    // watermark: ve verzi zdarma dostane AI sestřih malý vodoznak Kine (okno to řekne předem).
    return { hasKey: has[main], canStore: this.aiCanStore() || TEST_MODE, watermark: !this.hasClipsPlus(), keys: has };
  }

  /** Uloží (nebo s prázdným smaže) klíč poskytovatele; bez poskytovatele platí ten hlavní. */
  setAiKey(key: string | null, providerRaw?: unknown): ReturnType<KineApp['aiKeyStatus']> {
    const provider = providerRaw === undefined || providerRaw === null ? aiProviderOf(this.settings.get().aiOwnProvider) : aiProviderOf(providerRaw);
    const clean = (key ?? '').trim();
    if (clean.length > 400) return this.aiKeyStatus();
    if (!this.aiCanStore()) {
      if (TEST_MODE) {
        if (clean) this.aiTestKeys[provider] = clean;
        else delete this.aiTestKeys[provider];
      }
      return this.aiKeyStatus();
    }
    const keys = this.aiKeys();
    if (clean) keys[provider] = clean;
    else delete keys[provider];
    writeFileSync(this.aiKeysFile(), safeStorage.encryptString(JSON.stringify(keys)));
    // Starý soubor už není potřeba (klíč je v novém).
    rmSync(this.aiKeyFile(), { force: true });
    return this.aiKeyStatus();
  }

  /** Napodobenina rozhraní poskytovatelů při zkoušce appky (jen z testů). */
  private aiTestBase(): string | undefined {
    return TEST_MODE ? process.env.KINE_TEST_AI_BASE || undefined : undefined;
  }

  /** Seznam modelů poskytovatele (s uloženým klíčem). Chyba = okno nabídne napsat název ručně. */
  async aiModels(providerRaw: unknown, urlRaw: unknown): Promise<{ ok: true; models: AiModelInfo[] } | { ok: false; error: string }> {
    const provider = aiProviderOf(providerRaw);
    const url = typeof urlRaw === 'string' && urlRaw.trim() ? urlRaw.trim() : undefined;
    const ends = aiEndpoints({ provider, model: 'x', url }, this.aiTestBase());
    if (!ends) return { ok: false, error: 'ai-not-set' };
    const key = this.aiKeyFor(provider) ?? '';
    if (AI_PROVIDERS[provider].needsKey && !key && provider !== 'openrouter') return { ok: false, error: 'ai-no-key' };
    try {
      const res = await net.fetch(ends.models, { headers: aiModelsHeaders(provider, key, url), signal: AbortSignal.timeout(15000) });
      if (!res.ok) return { ok: false, error: `ai-http-${res.status}` };
      const models = aiModelsFrom(provider, await res.json().catch(() => null));
      return models.length > 0 ? { ok: true, models } : { ok: false, error: 'ai-bad-answer' };
    } catch {
      return { ok: false, error: 'ai-unreachable' };
    }
  }

  /**
   * Jedno volání vlastní AI (s klíčem poskytovatele). Když model odmítne nastavení přemýšlení
   * (HTTP 400 se zmínkou o thinking / reasoning), zkusí to znovu bez něj. Chyby: ai-no-key:<kdo>,
   * ai-http-<stav>, ai-unreachable, cancelled.
   */
  private async aiOwnCall(ref: AiRef, prompt: { system: string; parts: AiPart[] }, opts: { maxTokens?: number; thinking?: AiThinking; timeoutMs: number; signal?: AbortSignal }): Promise<string> {
    const key = this.aiKeyFor(ref.provider) ?? '';
    if (AI_PROVIDERS[ref.provider].needsKey && !key) throw new Error(`ai-no-key:${ref.provider}`);
    let thinking = opts.thinking ?? null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const req = aiProviderRequest(ref, key, prompt, { maxTokens: opts.maxTokens, thinking, testBase: this.aiTestBase() });
      let res: Response;
      try {
        const signals = [AbortSignal.timeout(opts.timeoutMs), ...(opts.signal ? [opts.signal] : [])];
        res = await net.fetch(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0] });
      } catch (e) {
        if (opts.signal?.aborted) throw new Error('cancelled');
        throw new Error(`ai-unreachable: ${(e as Error).message.slice(0, 120)}`);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        log(`AI sestřih: ${ref.provider} ${ref.model} odpověděl HTTP ${res.status}`);
        if (res.status === 400 && thinking && /thinking|reasoning/i.test(detail)) {
          thinking = null;
          continue;
        }
        throw new Error(`ai-http-${res.status}`);
      }
      return aiProviderAnswer(ref, await res.json().catch(() => null));
    }
    throw new Error('ai-http-400');
  }

  /** AI pro roli vlastní AI z nastavení (hlavní = poskytovatel, model, adresa). null = nevyplněné. */
  private aiOwnRef(role: 'main' | 'watch' | 'second' | 'fallback'): AiRef | null {
    const s = this.settings.get();
    if (role === 'main') return sanitizeAiRef({ provider: s.aiOwnProvider, model: s.aiOwnModel, url: s.aiOwnUrl });
    const raw = role === 'watch' ? s.aiOwnWatch : role === 'second' ? s.aiOwnSecond : s.aiOwnFallback;
    const ref = sanitizeAiRef(raw, role === 'watch');
    // Lokální / vlastní adresu má role svou, jinak tu z hlavní AI.
    if (ref && (ref.provider === 'local' || ref.provider === 'custom') && !ref.url && s.aiOwnUrl) ref.url = s.aiOwnUrl.replace(/\/+$/, '');
    return ref && aiEndpoints(ref, this.aiTestBase()) ? ref : null;
  }

  /** Klipy pro AI sestřih (nejvýš AI_MAX_CLIPS, popořadě) a jejich přepis; chybějící titulky se nejdřív rozpoznají. */
  /** Klipy, které Kine AI Pro v tomhle sestřihu nezhlédla (poskytovatel přetížený) - jdou do plánu se snímky. */
  private aiProSkipped = new Set<string>();
  private async aiClipInfos(ids: string[], transcribe: boolean, pro: ProWatcher | null = null): Promise<AiClipInfo[]> {
    const clips = ids
      .map((id) => this.library.get(id))
      .filter((c): c is Clip => !!c && c.durationSeconds > 0)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, AI_MAX_CLIPS);
    if (clips.length === 0) throw new Error('too-few');
    const infos: AiClipInfo[] = [];
    this.aiProSkipped = new Set();
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      let doc = this.subs.get(c.id);
      // Kine AI Pro (nebo vlastní AI se sledováním videa): klip se zhlédne jednou; co už AI zhlédla
      // (nebo hráč ručně upravil a popis dění má), se znovu neposílá.
      const needsWatch = !!pro && (!doc || !(doc.engine === SUB_ENGINE_GEMINI || (doc.edited === true && (doc.scenes?.length ?? 0) > 0)));
      let watched = !!pro && !needsWatch;
      if (pro && needsWatch && this.aiProSkipped.size < 2) {
        try {
          doc = await this.aiProWatch(c, i + 1, clips.length, pro);
          watched = true;
        } catch (e) {
          // Poskytovatel AI je přetížený / došel mu limit / nestíhá (deník 18. 12.: ai-busy a pak
          // ai-timeout, celý sestřih kvůli tomu spadl). Místo konce: tenhle klip pojede bez
          // zhlédnutí - z přepisu, zvuku a snímků jako u obyčejné Kine AI. Jiné chyby (limit minut,
          // přihlášení, zrušení) dál sestřih ukončí, ty musí hráč vidět.
          const message = (e as Error).message;
          if (!/ai-kine-pro-(ai-timeout|ai-busy|ai-failed)|ai-unreachable/.test(message)) throw e;
          log(`Kine AI Pro: ${basename(c.file)} se nepodařilo zhlédnout (${message.slice(0, 60)}) - pokračuji bez zhlédnutí`);
        }
      }
      if (pro && !watched) this.aiProSkipped.add(c.id);
      if (pro && watched) {
        // zhlédnuto - nic dalšího
      } else if ((!doc || subtitlesOutdated(doc, this.settings.get().speechAccurate ? SUB_ENGINE_ACCURATE : SUB_ENGINE)) && transcribe) {
        // Titulky ze starší verze měly věty i o několik vteřin vedle - vytvoří se znovu (ručně upravené nikdy).
        this.broadcast('ai:progress', { stage: 'speech', index: i + 1, total: clips.length });
        const made = await this.generateSubtitles(c.id, {}).catch((e: Error) => {
          // Bez modelů nebo po zrušení nemá smysl pokračovat; jiná chyba = tenhle klip bez (nového) přepisu.
          // (Náhrada za nezhlédnutý klip u Kine AI Pro kvůli chybějícím modelům sestřih neukončí - pojede jen ze zvuku a snímků.)
          if (/cancelled/.test(e.message) || (/models-missing/.test(e.message) && !pro)) throw e;
          log(`AI sestřih: přepis ${basename(c.file)} se nepovedl (${e.message})`);
          return null;
        });
        if (made) doc = made;
      }
      // Řeč se jmény mluvčích a zvuky (smích, křik, střelba) věcně popsané - vtipná hláška z titulků by AI mátla.
      // Přesné okamžiky ze zvuku (údery, ticho) - AI čas jen odhaduje, počítač ho změří.
      const audio = momentsLine(await this.aiMoments(c), c.durationSeconds)?.text;
      const own = (c.events?.length ?? 0) > 0;
      const screen = own ? null : this.library.get(c.id)?.screen ?? null;
      const placed = this.momentsCache.get(c.id)?.events ?? c.events ?? [];
      const events = eventsText(placed, !own);
      const banners = bannersText(screen?.banners ?? []);
      infos.push({ id: c.id, title: c.title, game: c.game ?? null, durationSeconds: c.durationSeconds, lines: aiLinesFromDoc(doc), ...(doc?.summary ? { summary: doc.summary } : {}), ...(audio ? { audio } : {}), ...(events ? { events } : {}), ...(banners ? { screen: banners } : {}), ...(placed.some(goodEvent) ? { happened: placed.filter(goodEvent) } : {}) });
    }
    // Klipy, které se časově překrývají (dva stisky krátce po sobě): AI se to řekne, ať chvíli nepoužije dvakrát.
    const notes = overlapNotes(this.aiSpans(infos.map((c) => c.id)));
    for (const info of infos) {
      const note = notes.get(info.id);
      if (note) info.summary = `${note}${info.summary ? ` ${info.summary}` : ''}`.slice(0, 800);
    }
    return infos;
  }

  /** Klipy na společné časové ose (jen klipy ze zásobníku - sestřihy a úpravy mají čas vzniku, ne čas děje). */
  private aiSpans(ids: string[]): ClipSpan[] {
    return ids
      .map((id) => this.library.get(id))
      .filter((c): c is Clip => !!c && !c.aiProject && c.kind !== 'recording' && !c.subsBurned)
      .map((c) => ({ id: c.id, createdAt: c.createdAt, durationSeconds: c.durationSeconds }));
  }

  /** Malá kopie kousku klipu pro Kine AI Pro: 1 snímek za vteřinu, malý obraz, celý zvuk (smíchaná stopa). */
  private async aiProProxy(c: Clip, start: number, seconds: number, small: boolean): Promise<Buffer> {
    const p = small ? PRO_PROXY_SMALL : PRO_PROXY;
    const out = join(app.getPath('temp'), `kine-pro-${randomUUID()}.mp4`);
    const mix = Math.max(0, (c.audioTracks ?? []).indexOf('mix'));
    try {
      await runFfmpeg(
        ['-loglevel', 'error', '-y', '-ss', start.toFixed(2), '-t', seconds.toFixed(2), '-i', c.file, '-map', '0:v:0', '-map', `0:a:${mix}?`, '-vf', `fps=${p.fps},scale=-2:${p.height}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(p.crf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${p.audioKbps}k`, '-ac', '1', '-ar', String(p.audioRate), '-movflags', '+faststart', '-f', 'mp4', out],
        180000,
        { low: true }
      );
      return readFileSync(out);
    } finally {
      rmSync(out, { force: true });
    }
  }

  /** Kine AI Pro: kousek videa zhlédne server Kine (minuty hlídá a počítá server). */
  private kineWatcher(): ProWatcher {
    return async (body, signal) => {
      try {
        return (await this.kineApi.aiWatch(body, signal)).watch;
      } catch (e) {
        if (signal.aborted) throw new Error('cancelled');
        if (e instanceof KineApiError) {
          log(`Kine AI Pro: server odpověděl ${e.status} ${e.code ?? ''} (${e.message.slice(0, 120)})`);
          throw new Error(`ai-kine-pro-${kineErrorCode(e)}`);
        }
        throw new Error(`ai-unreachable: ${(e as Error).message.slice(0, 120)}`);
      }
    };
  }

  /** Vlastní AI se sledováním videa: kousek zhlédne přímo poskytovatel hráče (Gemini / OpenRouter) s jeho klíčem. */
  private ownWatcher(ref: AiRef): ProWatcher {
    return async (body, signal) => {
      const text = await this.aiOwnCall(ref, aiWatchPrompt({ ...body, mp4: body.video }), { maxTokens: 16000, thinking: 'low', timeoutMs: 150000, signal });
      return parseAiAnswer(text);
    };
  }

  /** Běžící Kine AI Pro - zavřením okna AI sestřihu se zastaví (další kousky se neposílají). */
  private aiProAbort: AbortController | null = null;

  /**
   * Kine AI Pro pro jeden klip: malá kopie po kouscích (nejvýš 2 minuty) jde přes server Kine
   * Gemini, ta vrátí, co se říká (doslova, s mluvčími), zvuky a co se děje v obraze. Počítač
   * dodá přesné časy řeči a pozná hráče podle mikrofonu. Výsledek se uloží jako titulky klipu;
   * ručně upravené titulky zůstanou, přibude jen popis dění.
   */
  private async aiProWatch(c: Clip, index: number, total: number, watcher: ProWatcher, opts: { force?: boolean; onPart?: (done: number, total: number) => void } = {}): Promise<SubtitleDoc> {
    const s = this.settings.get();
    // Jazyk řeči jen když ho hráč zadal; jinak ho Gemini pozná sama (jazyk appky by ji mohl svést k překladu).
    const wanted = speechLanguageOf(s.speechLanguage);
    const expected = wanted === 'auto' ? null : wanted;
    const language = expected ?? s.lang;
    const queue = proChunks(c.durationSeconds);
    const parts: { offset: number; watch: ProWatch }[] = [];
    const abort = this.aiProAbort ?? new AbortController();
    let speakers: ProSpeaker[] = [];
    let done = 0;
    /** Kousky, které už se jednou zkoušely znovu (podle začátku a délky). */
    const retried = new Map<string, number>();
    while (queue.length > 0) {
      if (abort.signal.aborted) throw new Error('cancelled');
      const chunk = queue.shift()!;
      const count = done + 1 + queue.length;
      this.broadcast('ai:progress', { stage: 'watch', index, total, part: done + 1, parts: count });
      opts.onPart?.(done, count);
      let mp4 = await this.aiProProxy(c, chunk.start, chunk.seconds, false);
      if (mp4.length > PRO_MAX_CHUNK_BYTES) mp4 = await this.aiProProxy(c, chunk.start, chunk.seconds, true);
      if (mp4.length > PRO_MAX_CHUNK_BYTES) {
        // Ani menší kopie se nevejde (hodně pohybu v obraze): kousek napůl.
        if (chunk.seconds < 20) throw new Error('ai-kine-pro-too-large');
        const half = Math.round((chunk.seconds / 2) * 100) / 100;
        queue.unshift({ start: chunk.start, seconds: half }, { start: Math.round((chunk.start + half) * 100) / 100, seconds: Math.round((chunk.seconds - half) * 100) / 100 });
        continue;
      }
      if (abort.signal.aborted) throw new Error('cancelled');
      let answer: unknown;
      try {
        answer = await watcher({ language: expected, title: c.title, game: c.game ?? null, offset: chunk.start, seconds: chunk.seconds, index: done + 1, total: count, speakers, video: mp4.toString('base64') }, abort.signal);
      } catch (e) {
        // AI nestihla / je přetížená / neodpověděla: dlouhý kousek napůl (kratší stihne), krátký jednou znovu.
        const message = (e as Error).message;
        const transient = /ai-kine-pro-(ai-timeout|ai-busy|ai-failed)|ai-unreachable/.test(message);
        const key = `${chunk.start}|${chunk.seconds}`;
        if (!transient || abort.signal.aborted || (retried.get(key) ?? 0) >= 1) throw e;
        retried.set(key, (retried.get(key) ?? 0) + 1);
        if (chunk.seconds >= 40 && !/ai-busy/.test(message)) {
          const half = Math.round((chunk.seconds / 2) * 100) / 100;
          log(`Kine AI Pro: kousek ${Math.round(chunk.seconds)} s neprošel (${message.slice(0, 60)}) - zkouším ho napůl`);
          queue.unshift({ start: chunk.start, seconds: half }, { start: Math.round((chunk.start + half) * 100) / 100, seconds: Math.round((chunk.seconds - half) * 100) / 100 });
        } else {
          log(`Kine AI Pro: kousek neprošel (${message.slice(0, 60)}) - zkouším znovu`);
          await new Promise((r) => setTimeout(r, /ai-busy/.test(message) ? 5000 : 2000));
          queue.unshift(chunk);
        }
        continue;
      }
      const watch = proWatchFrom(answer, chunk.seconds);
      if (watch) {
        parts.push({ offset: chunk.start, watch });
        for (const sp of watch.speakers) if (!speakers.some((x) => x.id === sp.id)) speakers.push(sp);
        speakers = speakers.slice(0, 12);
      }
      done++;
    }
    const merged = mergeProWatch(parts);
    // Přesné časy řeči a kdy mluví hráč do mikrofonu - z počítače (malý model hlídání řeči, 0,6 MB).
    let mic: { t0: number; t1: number }[] | null = null;
    let others: { t0: number; t1: number }[] | null = null;
    if (merged.lines.length > 0 && !(TEST_MODE && !this.speech.installed('vad'))) {
      try {
        this.broadcast('ai:progress', { stage: 'timing', index, total });
        const ranges = await this.speech.speechRanges({ input: c.file, durationSeconds: c.durationSeconds, tracks: speechTracksFor(c.audioTracks) });
        mic = ranges.find((t) => t.kind === 'mic')?.ranges ?? null;
        others = ranges.find((t) => t.kind !== 'mic')?.ranges ?? null;
      } catch (e) {
        log(`Kine AI Pro: úseky řeči ${basename(c.file)} se nepovedly (${(e as Error).message.slice(0, 160)}) - časy zůstanou od AI`);
      }
    }
    const prev = this.subs.get(c.id);
    const built = buildProSubtitleDoc(merged, { mic, others }, {
      language,
      style: prev?.style ?? sanitizeSubStyle(s.subsStyle),
      funny: s.subsFunny,
      voiceCommands: s.voiceCommands,
      names: { me: this.auth.current()?.username || this.t('subsMe'), voice: (n) => this.t('subsVoiceN', { n }), others: this.t('subsOthers') },
    });
    log(`Kine AI Pro: ${basename(c.file)} - ${parts.length} kousků, ${built.lines.length} řádků, ${built.scenes?.length ?? 0} popisů dění, mluvčí ${built.speakers.length}${mic ? ', hráč podle mikrofonu' : ''}`);
    if (prev?.edited && !opts.force) {
      const kept: SubtitleDoc = { ...prev, ...(built.scenes ? { scenes: built.scenes } : {}), ...(built.events ? { events: built.events } : {}) };
      return this.subs.save(c.id, kept) ?? kept;
    }
    return this.subs.put(c.id, built) ?? built;
  }

  private aiLanguageName(): string {
    const names: Record<string, string> = { cs: 'Czech', sk: 'Slovak', en: 'English', de: 'German', pl: 'Polish', es: 'Spanish', fr: 'French', uk: 'Ukrainian' };
    return names[this.settings.get().lang] ?? 'English';
  }

  private aiDefaultTitle(infos: AiClipInfo[]): string {
    const games = [...new Set(infos.map((c) => c.game).filter((g): g is string => !!g))];
    return defaultClipTitle(new Date(), games.length === 1 ? games[0] : null, this.t('aiEditWord'));
  }

  /** Přesně to, co by se poslalo vlastní AI (jen text) - okno to ukáže na požádání. */
  async aiPreview(ids: string[]): Promise<string> {
    const infos = await this.aiClipInfos(ids, false);
    const s = this.settings.get();
    const prompt = aiPrompt(infos, aiTargetOf(s.aiTargetSeconds), this.aiLanguageName(), aiInstructionsOf(s.aiInstructions), aiStyleOf(s.aiStyle));
    const main = this.aiOwnRef('main');
    const extras = [
      main && s.aiOwnFrames && AI_PROVIDERS[main.provider].images && !this.aiOwnRef('watch') ? '[+ downscaled still frames from the clips, each labelled with its time]' : '',
      this.aiOwnRef('watch') ? `[+ ${this.aiOwnRef('watch')!.provider} ${this.aiOwnRef('watch')!.model} first watches a small copy of each clip with sound (360p, 1 frame per second)]` : '',
      this.aiOwnRef('second') ? `[+ second opinion: ${this.aiOwnRef('second')!.provider} ${this.aiOwnRef('second')!.model} writes its own plan, the main AI picks the better one]` : '',
    ].filter(Boolean);
    return `${prompt.system}\n\n${prompt.user}${extras.length > 0 ? `\n\n${extras.join('\n')}` : ''}`;
  }

  /**
   * Plán střihů podle toho, kdo stříhá: 'kinePro' = Kine AI Pro (Gemini klipy zhlédne i se zvukem,
   * plán pak napíše z přepisu a popisu dění), 'kine' = Kine AI (přepis z počítače + zmenšené snímky),
   * 'own' = vlastní AI hráče (aiOwnPlan - poskytovatel a model podle nastavení, volitelně víc AI
   * najednou), jinak plán bez AI podle řeči. Přání hráče ("Popiš, jaké video chceš") dostane každá AI.
   */
  async aiPlan(ids: string[], opts: unknown): Promise<{ plan: AiPlan; clips: { id: string; title: string; durationSeconds: number }[] }> {
    const o = (opts && typeof opts === 'object' ? opts : {}) as { skipSpeech?: unknown; music?: unknown; revise?: unknown };
    const s = this.settings.get();
    // Hudba (vlastní soubor hráče): rozbor rytmu v počítači dřív, než se cokoli pošle - ať chyba se souborem přijde hned.
    const music = sanitizeAiMusic(o.music);
    // Několik krátkých videí místo jednoho: hudba (když je) hraje v každém od začátku, na doby se nestříhá.
    const shorts = s.aiOutput === 'shorts';
    const musicInfo = music && !shorts ? await this.aiMusicInfo(music, aiTargetOf(s.aiTargetSeconds)) : null;
    const pro = s.aiProvider === 'kinePro';
    const own = s.aiProvider === 'own';
    if ((pro || s.aiProvider === 'kine') && !this.auth.current()) throw new Error('ai-kine-login');
    const ownMain = own ? this.aiOwnRef('main') : null;
    if (own && !ownMain) throw new Error('ai-not-set');
    const ownWatch = own ? this.aiOwnRef('watch') : null;
    const watcher: ProWatcher | null = pro ? this.kineWatcher() : ownWatch ? this.ownWatcher(ownWatch) : null;
    if (watcher) this.aiProAbort = new AbortController();
    let infos: AiClipInfo[];
    try {
      infos = await this.aiClipInfos(ids, !watcher && o.skipSpeech !== true, watcher);
    } finally {
      if (watcher) this.aiProAbort = null;
    }
    // S hudbou je video dlouhé jako úsek písničky (nejvýš zvolená délka).
    const count = shortsCount(infos.reduce((n, c) => n + c.durationSeconds, 0), infos.length);
    const target = shorts ? Math.min(AI_TARGET_MAX, count * 30) : musicInfo ? Math.max(5, Math.round(musicInfo.durationSeconds)) : aiTargetOf(s.aiTargetSeconds);
    const musicText = musicInfo ? musicSummary(musicInfo, musicInfo.durationSeconds) : '';
    // "Upravit s AI": současný plán + co změnit jde AI jako přání (viz aiReviseBrief) - jinak beze změny.
    const rev = o.revise && typeof o.revise === 'object' ? (o.revise as { note?: unknown; cuts?: unknown }) : null;
    const revCuts = rev && Array.isArray(rev.cuts) ? (rev.cuts as { clip: string; start: number; end: number }[]).filter((c) => c && typeof c.clip === 'string' && Number.isFinite(c.start) && Number.isFinite(c.end) && ids.includes(c.clip)).slice(0, 80) : [];
    const revising = !!rev && typeof rev.note === 'string' && rev.note.trim() !== '' && revCuts.length > 0;
    const wish = revising ? aiReviseBrief(s.aiInstructions, revCuts, infos.map((c) => c.id), String(rev!.note)) : aiInstructionsOf(s.aiInstructions);
    // Pro YouTube: stavba videa podle toho, co drží diváky (montáž na hudbu má vlastní pravidla, úprava slovy se nepřebíjí).
    const style = aiStyleOf(s.aiStyle);
    const youtube = s.aiOutput === 'youtube' && style !== 'montage' && style !== 'words' && !revising;
    const instructions = shorts ? shortsBrief(count, wish) : youtube ? youtubeBrief(wish) : wish;
    // Jak hráč stříhá (naučeno z hotových videí) - AI to dostane za přáním, přání má přednost.
    const taste = s.aiLearn && !revising ? s.aiTaste : null;
    const habits = tasteText(taste);
    if (habits) log(`AI sestřih: podle zvyklostí hráče z ${taste!.n} videí`);
    if (revising) log(`AI sestřih: úprava hotového plánu (${revCuts.length} střihů) podle přání hráče`);
    const title = this.aiDefaultTitle(infos);
    const clips = infos.map((c) => ({ id: c.id, title: c.title, durationSeconds: c.durationSeconds }));
    // Po plánu (od kohokoli): střihy přesně na doby, drop zvýraznit, hudbu uložit k plánu.
    const montage = style === 'montage' && !shorts;
    // Řídí hudba, ne řeč: do řeči se stříhat smí.
    const musicLed = montage || (style === 'words' && !shorts);
    const duration = (id: string) => infos.find((c) => c.id === id)?.durationSeconds ?? 0;
    const peaksOf = new Map(infos.map((c) => [c.id, this.momentsCache.get(c.id)?.moments.peaks ?? []]));
    // Co do videa chybí: řekla AI, nebo to pozná appka sama (montáž bez hudby není montáž).
    const withNeeds = (plan: AiPlan, before: AiPlan): AiPlan => {
      const asked = (before.needs ?? []).flatMap((n): AiNeed[] => {
        const src = before.cuts[n.cut];
        const cut = n.kind === 'music' ? 0 : plan.cuts.findIndex((c) => src && c.clip === src.clip && Math.min(c.end, src.end) - Math.max(c.start, src.start) > Math.min(c.end - c.start, src.end - src.start) / 2);
        return cut < 0 || (n.kind === 'music' && music) ? [] : [{ ...n, cut }];
      });
      if ((musicLed || style === 'story') && !shorts && !music && !asked.some((n) => n.kind === 'music')) asked.unshift({ kind: 'music', what: '', why: '', cut: 0, at: 0, dur: 1 });
      const { needs: _old, ...rest } = plan;
      return asked.length > 0 ? { ...rest, needs: asked } : rest;
    };
    // Vložky hráče AI nevidí (posílá se jen plán): po úpravě slovy se vrátí ke stejným střihům.
    const keepInserts = (plan: AiPlan): AiPlan =>
      !revising ? plan : { ...plan, cuts: plan.cuts.map((c) => { const old = (revCuts as AiPlan['cuts']).find((r) => r.insert && r.clip === c.clip && r.start < c.end && r.end > c.start); return keepWords(old && !c.insert ? { ...c, insert: old.insert } : c, (revCuts as AiPlan['cuts']).find((r) => r.clip === c.clip && r.start < c.end && r.end > c.start)); }) };
    // Zvuky jen na skutečné rány, tempo a pohyb místo emoji. Úpravu slovy a ruční plán nepřebíjí.
    const direct = (cuts: AiPlan['cuts']): AiPlan['cuts'] => {
      if (revising) return cuts;
      const next = directCuts(cuts, style, { linesOf, peaksOf: (id) => peaksOf.get(id) ?? [], eventsOf: (id) => infos.find((c) => c.id === id)?.happened ?? [] }, { wish, music: !!musicInfo });
      const count = (list: AiPlan['cuts'], has: (c: AiPlan['cuts'][number]) => unknown) => list.filter((c) => !!has(c)).length;
      log(`AI sestřih: zvuky ${count(cuts, (c) => c.sfx)} -> ${count(next, (c) => c.sfx)}, zpomalení ${count(next, (c) => c.ramp || (c.speed ?? 1) < 1)}, zrychlení ${count(next, (c) => (c.speed ?? 1) > 1)}, přiblížení na ránu ${count(next, (c) => c.hits)}`);
      return next;
    };
    // Slova přes obraz a vzhled stylů Filmové hlášky / Velká slova - úplně nakonec, na hotové časy střihů.
    const dress = (plan: AiPlan): AiPlan => {
      if (revising || (style !== 'story' && style !== 'words')) return plan;
      const said = (id: string) => linesOf(id).map((l) => ({ ...l, text: plan.subs?.find((f) => f.clip === id && Math.abs(f.t - l.t0) < 0.05)?.text ?? l.text }));
      const cuts = style === 'story' ? dressStory(plan.cuts, said, (id) => peaksOf.get(id) ?? []) : dressWords(plan.cuts, { text: s.aiWords, beats: musicInfo?.beats ?? null, linesOf: said, each: shorts });
      log(`AI sestřih: styl ${style} - slova u ${cuts.filter((c) => c.words).length} z ${cuts.length} střihů`);
      return { ...plan, cuts };
    };
    const finish = (raw: AiPlan): AiPlan => {
      if (shorts) {
        const tidy = tidyShorts(keepInserts({ ...raw, cuts: dedupeCuts(raw.cuts, this.aiSpans(infos.map((c) => c.id))) }), infos, s.aiShortsFrame);
        return dress({ ...tidy, ...(music ? { music } : {}), cuts: direct(tidy.cuts.map(({ loose: _l, ...cut }) => snapFxToMoments(snapFxToEvents(cut, this.subs.get(cut.clip)?.events ?? []), peaksOf.get(cut.clip) ?? []))) });
      }
      const plan = keepInserts(withNeeds(shape(raw), raw));
      // Montáž jen na přání: v jiném stylu (a bez zadání hráče) z ní do videa nic neprosákne.
      const calm = musicLed || style === 'story' || revising || wish ? plan.cuts : calmEffects(plan.cuts, aiStyleOf(s.aiStyle));
      const done = { ...plan, cuts: direct(calm.map(({ loose: _loose, ...cut }) => cut)) };
      if (!youtube) return dress(done);
      const tidy = tidyYoutube(done, infos, (id) => peaksOf.get(id) ?? []);
      const chapters = youtubeChapters(tidy.cuts);
      log(`AI sestřih pro YouTube: ukázka na začátku ${isHook(tidy.cuts) ? 'ano' : 'ne'}, kapitoly ${chapters ? 'ano' : 'ne'}`);
      return dress(chapters && !/^0:00/m.test(tidy.description) ? { ...tidy, description: [tidy.description, chapters].filter(Boolean).join('\n\n') } : tidy);
    };
    const linesOf = (id: string) => infos.find((c) => c.id === id)?.lines ?? [];
    const shape = (raw: AiPlan): AiPlan => {
      // Stejná chvíle ze dvou klipů jen jednou; časy efektů přichycené na skutečný zvuk (smích, výstřel...).
      const deduped = dedupeCuts(raw.cuts, this.aiSpans(infos.map((c) => c.id)));
      if (deduped.length < raw.cuts.length) log(`AI sestřih: ${raw.cuts.length - deduped.length} střihů se stejnou chvílí z jiného klipu vynecháno`);
      // Nestříhat do řeči (montáž řídí hudba). Kraj zkrácený kvůli stejné chvíli se ven neposune a co hráč
      // v hotovém plánu nechal být, zůstane.
      const near = (a: number, b: number) => Math.abs(a - b) < 0.06;
      const spoken = musicLed ? deduped : keepSpeech(deduped, linesOf, duration, (cut, side) => {
        if (revising && revCuts.some((c) => c.clip === cut.clip && near(c[side], cut[side]))) return 'fixed';
        return raw.cuts.some((c) => c.clip === cut.clip && near(c[side], cut[side])) ? 'free' : 'inward';
      });
      const waited = spoken.filter((c, k) => c.start !== deduped[k].start || c.end !== deduped[k].end).length;
      if (waited > 0) log(`AI sestřih: ${waited} střihů posunuto, ať se nestříhá do řeči`);
      const plan: AiPlan = { ...raw, cuts: spoken.map((cut) => snapFxToMoments(snapFxToEvents(cut, this.subs.get(cut.clip)?.events ?? []), this.momentsCache.get(cut.clip)?.moments.peaks ?? [])) };
      const moved = plan.cuts.filter((cut, k) => JSON.stringify(cut) !== JSON.stringify(spoken[k])).length;
      if (moved > 0) log(`AI sestřih: časy efektů u ${moved} střihů přichycené na skutečný zvuk`);
      if (!music || !musicInfo) return montage && !revising ? { ...plan, cuts: dressMontage(plan.cuts, peaksOf, null, duration) } : plan;
      const length = musicInfo.durationSeconds;
      const fitted = accentDrop(fitToBeats(plan.cuts, musicInfo.beats, length, duration, musicLed ? undefined : (id, at) => speechCost(spokenLines(linesOf(id)), at) / 4), musicInfo.drops[0]);
      let cuts = fitted.length > 0 ? fitted : plan.cuts;
      // Montáž: zásahy na doby a zbytek řemesla (rampy, přechody, vzhled) dodá počítač. Úprava slovy se nepřebíjí.
      if (montage && !revising) cuts = dressMontage(hitsOnBeats(cuts, musicInfo.beats, duration), peaksOf, musicInfo, duration);
      else if (style === 'story' && !revising) cuts = hitsOnBeats(cuts, musicInfo.beats, duration);
      return { ...plan, cuts, music: { ...music, bpm: musicInfo.bpm, drop: musicInfo.drops[0] ?? null } };
    };
    if (pro || s.aiProvider === 'kine') {
      // Kine AI: přepis (a bez Pro zmenšené snímky) jde na server Kine a ten ho předá poskytovateli AI.
      // Stříhá se tady z původního videa. Kdo smí a kolikrát, hlídá server.
      let frames: { id: string; frames: { t: number; jpeg: string }[] }[] = [];
      if (!pro) {
        this.broadcast('ai:progress', { stage: 'frames', index: 1, total: 1 });
        frames = await this.aiFrames(infos, AI_FRAME_BUDGET);
        this.lastAiFrames = frames;
      } else if (this.aiProSkipped.size > 0) {
        // Klipy, které Pro nezhlédla, dostanou aspoň snímky (jako u obyčejné Kine AI) - a hráč se to dozví.
        const skipped = infos.filter((c) => this.aiProSkipped.has(c.id));
        log(`AI sestřih: ${skipped.length} z ${infos.length} klipů bez zhlédnutí Kine AI Pro - posílám k nim snímky`);
        this.broadcast('ai:progress', { stage: 'frames', index: 1, total: 1 });
        frames = await this.aiFrames(skipped, AI_FRAME_BUDGET);
        void this.toast.show(this.t('aiProFallback', { count: skipped.length, total: infos.length }), 'warn', { sound: false });
      }
      this.broadcast('ai:progress', { stage: 'ai', index: 1, total: 1 });
      let answer: { plan: unknown } | null = null;
      const ask = (useFrames: typeof frames, fast = false) => this.kineApi.aiEdit({ ...(fast ? { fast: true } : {}), language: s.lang, targetSeconds: target, instructions: [revising ? '' : styleBrief(style).brief, instructions, habits, revising || musicLed || style === 'story' || style === 'calm' ? '' : AI_CRAFT_PROMPT].filter(Boolean).join('\n\n').slice(0, AI_MAX_INSTRUCTIONS), style: styleBrief(style).style, ...(musicText ? { music: musicText } : {}), clips: infos.map((c) => ({ ...c, lines: [...[c.events, c.screen, c.audio].filter((x): x is string => !!x).map((text) => ({ t0: 0, t1: c.durationSeconds, who: 'audio', text })), ...c.lines], frames: useFrames.find((f) => f.id === c.id)?.frames ?? [] })) });
      for (let attempt = 0; attempt < 2 && !answer; attempt++) {
        try {
          // Druhý pokus (AI nestihla / neodpověděla): s polovinou snímků - kratší zadání stihne dřív.
          // (a s pokynem serveru odpovědět rychleji - méně přemýšlení, web 0171).
          answer = await ask(attempt === 0 ? frames : frames.map((f) => ({ id: f.id, frames: f.frames.filter((_, i) => i % 2 === 0) })), attempt > 0);
        } catch (e) {
          if (e instanceof KineApiError) {
            const code = kineErrorCode(e);
            log(`AI sestřih: Kine AI odpověděla ${e.status} ${code} (${e.message.slice(0, 120)})`);
            if (attempt === 0 && (code === 'ai-timeout' || code === 'ai-failed' || code === 'ai-busy')) {
              log('AI sestřih: zkouším Kine AI znovu');
              await new Promise((r) => setTimeout(r, code === 'ai-busy' ? 5000 : 1500));
              continue;
            }
            throw new Error(`ai-kine-${code}`);
          }
          throw new Error(`ai-unreachable: ${(e as Error).message.slice(0, 120)}`);
        }
      }
      if (!answer) throw new Error('ai-kine-ai-failed');
      const plan = planFromAi(answer.plan, infos, pro ? 'kinePro' : 'kine', this.aiSubLines);
      if (!plan) throw new Error('ai-bad-answer');
      if (!plan.title) plan.title = title;
      log(`AI sestřih: plán od Kine AI${pro ? ' Pro' : ''} - ${plan.cuts.length} střihů, ${frames.reduce((n, c) => n + c.frames.length, 0)} snímků${instructions ? ', s přáním hráče' : ''}${musicInfo ? `, hudba ${musicInfo.bpm ?? '?'} BPM` : ''}`);
      return { plan: finish(plan), clips };
    }
    if (!own || !ownMain) {
      // Montáž na hudbu umí i appka sama: zásahy ze zvuku klipů na doby písničky.
      if (montage && music && musicInfo) {
        const cuts = montageCuts(infos.map((c) => ({ id: c.id, durationSeconds: c.durationSeconds, moments: this.momentsCache.get(c.id)?.moments ?? null })), musicInfo);
        if (cuts.length > 1) {
          log(`AI sestřih: montáž bez AI - ${cuts.length} střihů na ${musicInfo.bpm ?? '?'} BPM, drop ${musicInfo.drops[0] ?? 'nenalezen'}`);
          return { plan: { title, description: '', hashtags: [], cuts, source: 'local', music: { ...music, bpm: musicInfo.bpm, drop: musicInfo.drops[0] ?? null } }, clips };
        }
      }
      if (shorts) return { plan: finish(localShorts(infos, count, title, (id) => peaksOf.get(id) ?? [])), clips };
      if (style === 'story') {
        const cuts = storyCuts(infos, (id) => this.momentsCache.get(id)?.moments ?? null, target);
        if (cuts.length > 0) return { plan: finish({ title, description: '', hashtags: [], cuts, source: 'local' }), clips };
      }
      if (style === 'words' && music && musicInfo) {
        const cuts = montageCuts(infos.map((c) => ({ id: c.id, durationSeconds: c.durationSeconds, moments: this.momentsCache.get(c.id)?.moments ?? null })), { ...musicInfo, drops: [], sections: musicInfo.sections.map((x) => ({ ...x, level: 'mid' as const })) });
        if (cuts.length > 1) return { plan: dress({ title, description: '', hashtags: [], cuts: cuts.map((c) => ({ clip: c.clip, start: c.start, end: Math.round((c.start + cutOutputSeconds(c)) * 100) / 100, note: c.note })), source: 'local', music: { ...music, bpm: musicInfo.bpm, drop: musicInfo.drops[0] ?? null } }), clips };
      }
      const plain = localPlan(infos, target, title);
      return { plan: finish({ ...plain, cuts: applyTaste(plain.cuts, taste, duration) }), clips };
    }
    const plan = await this.aiOwnPlan(infos, ownMain, { target, instructions, watched: !!ownWatch, music: musicText, habits });
    if (!plan.title) plan.title = title;
    return { plan: finish(plan), clips };
  }

  /** Řádky titulků klipu pro opravy od AI (matchSubFixes). */
  private aiSubLines = (clip: string): SubtitleDoc['lines'] => this.subs.get(clip)?.lines ?? [];

  /** Rozbory hudby (soubor + úsek) - stejná písnička se nerozebírá znovu (Do rytmu, nový návrh). */
  private musicCache = new Map<string, MusicInfo>();
  /** Rozbor úseku písničky: od `offset` nejvýš `target` vteřin (a jen do konce písničky). */
  async aiMusicInfo(music: AiMusic, target: number): Promise<MusicInfo> {
    if (!existsSync(music.file)) throw new Error('ai-music-missing');
    const ext = (music.file.split('.').pop() ?? '').toLowerCase();
    if (!(AI_MUSIC_EXTENSIONS as readonly string[]).includes(ext)) throw new Error('ai-music-missing');
    const st = statSync(music.file);
    const key = `${music.file}|${st.size}|${st.mtimeMs}|${music.offset}|${target}`;
    const cached = this.musicCache.get(key);
    if (cached) return cached;
    this.broadcast('ai:progress', { stage: 'music', index: 1, total: 1 });
    const samples = await decodeAudioMono(music.file, music.offset, target, MUSIC_SAMPLE_RATE).catch(() => {
      throw new Error('ai-music-missing');
    });
    if (samples.length < MUSIC_SAMPLE_RATE * 2) throw new Error('ai-music-short');
    const info = analyzeMusic(samples, MUSIC_SAMPLE_RATE);
    if (this.musicCache.size > 20) this.musicCache.clear();
    this.musicCache.set(key, info);
    log(`AI sestřih: hudba ${basename(music.file)} od ${music.offset} s - ${info.durationSeconds} s, ${info.bpm ?? '?'} BPM, drop ${info.drops[0] ?? '-'} s`);
    return info;
  }

  /**
   * Obrázek zastaveného snímku: snímek z klipu v čase `at`; s přáním `draw` ho Kine AI Pro dokreslí
   * (server hlídá, kolik dokreslení hráč smí). Hotové dokreslení se pamatuje - nové vyrobení
   * stejného sestřihu ho nezaplatí znovu. Když dokreslení nejde, zůstane obyčejný snímek.
   */
  private async aiFreezeImage(clip: Clip, at: number, draw: string, tmp: string, n: number): Promise<{ file: string; drawFailed: boolean } | null> {
    const png = join(tmp, `zastaveni-${n}.png`);
    if (!(await extractFrame(clip.file, at, png))) return null;
    if (!draw) return { file: png, drawFailed: false };
    const cacheDir = join(app.getPath('userData'), 'ai-draw');
    const key = createHash('sha1').update(`${clip.id}|${at.toFixed(2)}|${draw}`).digest('hex').slice(0, 24);
    const cached = ['png', 'jpg', 'webp'].map((ext) => join(cacheDir, `${key}.${ext}`)).find((f) => existsSync(f));
    if (cached) return { file: cached, drawFailed: false };
    if (!this.auth.current()) return { file: png, drawFailed: true };
    const jpg = join(tmp, `zastaveni-${n}.jpg`);
    if (!(await extractFrame(clip.file, at, jpg, 1280))) return { file: png, drawFailed: true };
    try {
      this.broadcast('ai:progress', { stage: 'draw', index: n + 1, total: n + 1 });
      const answer = await this.kineApi.aiDraw({ jpeg: readFileSync(jpg).toString('base64'), prompt: draw, language: this.settings.get().lang });
      mkdirSync(cacheDir, { recursive: true });
      const ext = answer.mime === 'image/jpeg' ? 'jpg' : answer.mime === 'image/webp' ? 'webp' : 'png';
      const file = join(cacheDir, `${key}.${ext}`);
      writeFileSync(file, Buffer.from(answer.image, 'base64'));
      // Paměť dokreslení nejvýš 200 obrázků - nejstarší pryč.
      const files = readdirSync(cacheDir).map((f) => ({ f: join(cacheDir, f), t: statSync(join(cacheDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
      for (const old of files.slice(200)) rmSync(old.f, { force: true });
      log(`AI sestřih: dokreslený zastavený snímek (${draw.length} znaků přání)`);
      return { file, drawFailed: false };
    } catch (e) {
      log(`AI sestřih: dokreslení se nepovedlo (${e instanceof KineApiError ? `${e.status} ${e.code ?? ''}` : (e as Error).message.slice(0, 80)})`);
      return { file: png, drawFailed: true };
    }
  }

  /** Jen pro zkoušku celé appky: soubor s hudbou místo dialogu. */
  testMusicPath: string | null = null;
  /** Výběr hudby do sestřihu: dialog na zvukové soubory; vrátí soubor, jméno a délku. */
  async aiPickMusic(): Promise<{ file: string; name: string; durationSeconds: number | null } | null> {
    const forced = TEST_MODE ? this.testMusicPath ?? process.env.KINE_TEST_MUSIC_FILE ?? null : null;
    const result = forced
      ? { canceled: false, filePaths: [forced] }
      : await dialog.showOpenDialog(this.settingsWindow ?? undefined!, { properties: ['openFile'], filters: [{ name: this.t('aiMusicFilter'), extensions: [...AI_MUSIC_EXTENSIONS] }] });
    if (result.canceled || result.filePaths.length === 0) return null;
    const file = result.filePaths[0];
    const info = await probe(file).catch(() => null);
    if (!info || !info.hasAudio) throw new Error('ai-music-missing');
    const picked = { file, name: basename(file), durationSeconds: info.durationSeconds ?? null };
    // Knihovna hudby: appka si písničku jen zapamatuje (cestu a název), soubor nikam nekopíruje.
    this.settings.update({ aiMusicLibrary: musicLibraryAdd(this.settings.get().aiMusicLibrary, picked) });
    return picked;
  }

  /** Doby a drop hudby pro časovou osu a náhled (stejný rozbor jako při návrhu). */
  async aiMusicBeats(raw: unknown): Promise<{ beats: number[]; drop: number | null; bpm: number | null } | null> {
    const music = sanitizeAiMusic(raw);
    if (!music) return null;
    const info = await this.aiMusicInfo(music, aiTargetOf(this.settings.get().aiTargetSeconds)).catch(() => null);
    return info ? { beats: info.beats, drop: info.drops[0] ?? null, bpm: info.bpm } : null;
  }

  /** Zvukový efekt jako soubor - ať je v náhledu slyšet přesně to, co bude ve videu. Vyrobí se jednou. */
  async aiSfxFile(kind: unknown): Promise<string | null> {
    if (!(AI_SFX as readonly unknown[]).includes(kind)) return null;
    const source = sfxSource(kind as AiSfx);
    const dir = join(app.getPath('userData'), 'ai-sfx');
    const file = join(dir, `${String(kind)}-${createHash('sha1').update(source).digest('hex').slice(0, 10)}.wav`);
    if (existsSync(file)) return file;
    mkdirSync(dir, { recursive: true });
    return (await renderSfx(source, file).then(() => true, (e) => { log(`AI sestřih: zvuk ${String(kind)} pro náhled - ${(e as Error).message}`); return false; })) ? file : null;
  }

  /** Jen pro zkoušku celé appky: vložka místo dialogu. */
  testInsertPath: string | null = null;
  /** Vlastní obrázek / GIF / video do střihu. Soubor zůstává, kde je - plán si pamatuje cestu. */
  async aiPickInsert(kind: unknown): Promise<{ file: string; name: string } | null> {
    const forced = TEST_MODE ? this.testInsertPath : null;
    const videos = AI_INSERT_EXTENSIONS.filter((x) => ['mp4', 'webm', 'mov'].includes(x));
    const images = AI_INSERT_EXTENSIONS.filter((x) => !(videos as string[]).includes(x));
    const extensions = kind === 'video' ? [...videos, ...images] : [...images, ...videos];
    const result = forced ? { canceled: false, filePaths: [forced] } : await dialog.showOpenDialog(this.settingsWindow ?? undefined!, { properties: ['openFile'], filters: [{ name: this.t('aiInsertFilter'), extensions }] });
    if (result.canceled || result.filePaths.length === 0) return null;
    const file = result.filePaths[0];
    const info = await probe(file).catch(() => null);
    if (!info?.width) throw new Error('ai-insert-bad');
    return { file, name: basename(file) };
  }

  /** Obrázek do střihu od Kine AI (stejná služba a počítadlo jako dokreslení): vychází ze snímku té chvíle. */
  async aiMakeInsert(raw: unknown): Promise<{ file: string; name: string }> {
    const r = (raw && typeof raw === 'object' ? raw : {}) as { clip?: unknown; at?: unknown; prompt?: unknown };
    const clip = this.library.get(String(r.clip ?? ''));
    const prompt = String(r.prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!clip || !prompt) throw new Error('clip not found');
    if (!this.auth.current()) throw new Error('ai-kine-login');
    const tmp = join(app.getPath('temp'), `kine-insert-${randomUUID()}`);
    mkdirSync(tmp, { recursive: true });
    try {
      const image = await this.aiFreezeImage(clip, Math.max(0, Math.min(clip.durationSeconds, Number(r.at) || 0)), prompt, tmp, 0);
      if (!image || image.drawFailed) throw new Error('ai-insert-failed');
      // Vlastní složka: mezipaměť dokreslení se promazává, vložka musí vydržet, dokud je v plánu.
      const dir = join(app.getPath('userData'), 'ai-inserts');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${randomUUID()}${extname(image.file)}`);
      copyFileSync(image.file, file);
      return { file, name: prompt.slice(0, 60) };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ---- hudba v cloudu (Klipy Plus, 0.30.0) ------------------------------------------------

  /** Složka se staženými písničkami z cloudu (userData/cloud-music/<id>.<přípona>). */
  private cloudMusicDir(): string {
    return join(app.getPath('userData'), 'cloud-music');
  }

  /** Seznam písniček v cloudu; nepřihlášený = prázdný seznam bez Plus. */
  async aiCloudMusicList(): Promise<{ sounds: CloudSound[]; plus: boolean; loggedIn: boolean }> {
    if (!this.auth.current()) return { sounds: [], plus: false, loggedIn: false };
    const data = await this.kineApi.sounds();
    return { sounds: data.sounds, plus: data.plus, loggedIn: true };
  }

  /** Nahraje písničku (soubor z počítače, který hráč vybral do sestřihu) do cloudu. */
  async aiCloudMusicUpload(fileRaw: unknown): Promise<CloudSound> {
    const file = String(fileRaw ?? '');
    const ext = extname(file).slice(1).toLowerCase();
    if (!file || !existsSync(file) || !(AI_MUSIC_EXTENSIONS as readonly string[]).includes(ext)) throw new Error('ai-music-missing');
    const size = statSync(file).size;
    const info = await probe(file).catch(() => null);
    if (!info || !info.hasAudio) throw new Error('ai-music-missing');
    const { maxBytes } = await this.kineApi.sounds();
    if (size > maxBytes) throw new Error('sound-too-large');
    const started = await this.kineApi.soundUploadStart({ name: basename(file), sizeBytes: size, durationSeconds: info.durationSeconds ?? null });
    const res = await net.fetch(started.url, { method: 'PUT', headers: { 'content-type': CLOUD_SOUND_TYPES[ext] ?? 'audio/mpeg', 'x-upsert': 'true' }, body: readFileSync(file) as unknown as BodyInit, signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new Error(`sound-upload-failed:${res.status}`);
    await this.kineApi.soundUploadDone(started.id);
    // Soubor už v počítači je - rovnou do mezipaměti, ať se při použití z cloudu nestahuje zpátky.
    try {
      mkdirSync(this.cloudMusicDir(), { recursive: true });
      copyFileSync(file, join(this.cloudMusicDir(), `${started.id}.${ext}`));
    } catch {
      // nevadí - stáhne se, až bude potřeba
    }
    log(`hudba v cloudu: nahráno (${Math.round(size / 1024)} kB)`);
    return { id: started.id, name: basename(file), sizeBytes: size, durationSeconds: info.durationSeconds ?? null };
  }

  /** Písnička z cloudu do sestřihu: stáhne se jednou do mezipaměti a vrátí se jako obyčejný soubor. */
  async aiCloudMusicUse(idRaw: unknown): Promise<{ file: string; name: string; durationSeconds: number | null }> {
    const id = String(idRaw ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('ai-music-missing');
    const meta = await this.kineApi.soundUrl(id);
    const target = join(this.cloudMusicDir(), `${id}.${meta.ext}`);
    if (!existsSync(target)) {
      const res = await net.fetch(meta.url, { signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new Error(`sound-download-failed:${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 25 * 1024 * 1024) throw new Error('sound-download-failed:size');
      mkdirSync(this.cloudMusicDir(), { recursive: true });
      writeFileSync(`${target}.part`, bytes);
      renameSync(`${target}.part`, target);
    }
    const info = await probe(target).catch(() => null);
    if (!info || !info.hasAudio) {
      rmSync(target, { force: true });
      throw new Error('ai-music-missing');
    }
    return { file: target, name: meta.name, durationSeconds: info.durationSeconds ?? meta.durationSeconds };
  }

  async aiCloudMusicDelete(idRaw: unknown): Promise<void> {
    const id = String(idRaw ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return;
    await this.kineApi.soundDelete(id);
    try {
      for (const f of readdirSync(this.cloudMusicDir())) if (f.startsWith(`${id}.`)) rmSync(join(this.cloudMusicDir(), f), { force: true });
    } catch {
      // složka ještě není
    }
  }

  /** "Do rytmu": střihy upraveného plánu znovu přesně na doby hudby (stejný rozbor jako při návrhu). */
  async aiBeatSnap(planRaw: unknown): Promise<AiPlan> {
    const known = this.library.list().map((c) => ({ id: c.id, durationSeconds: c.durationSeconds }));
    const sourceRaw = (planRaw as { source?: unknown } | null)?.source;
    const source = sourceRaw === 'kine' || sourceRaw === 'kinePro' || sourceRaw === 'own' ? sourceRaw : 'local';
    const plan = sanitizeAiPlan(planRaw, known, source);
    if (!plan) throw new Error('ai-empty-plan');
    if (!plan.music) return plan;
    const info = await this.aiMusicInfo(plan.music, aiTargetOf(this.settings.get().aiTargetSeconds));
    const duration = (id: string) => known.find((c) => c.id === id)?.durationSeconds ?? 0;
    const cuts = fitToBeats(plan.cuts, info.beats, info.durationSeconds, duration);
    return { ...plan, cuts: rebeatWords(cuts.length > 0 ? cuts : plan.cuts, info.beats), music: { ...plan.music, bpm: info.bpm, drop: info.drops[0] ?? null } };
  }

  /**
   * Plán od vlastní AI: hlavní AI (s uloženými snímky, když je hráč zapnul a model obrázky umí);
   * když neodpoví nebo nesmyslně, záloha. S druhým názorem napíšou plán dvě AI naráz a hlavní
   * z obou vybere / složí lepší (když rozhodnutí nevyjde, platí plán hlavní AI).
   */
  private async aiOwnPlan(infos: AiClipInfo[], main: AiRef, o: { target: number; instructions: string; watched: boolean; music?: string; habits?: string }): Promise<AiPlan> {
    const s = this.settings.get();
    const fallback = this.aiOwnRef('fallback');
    const second = this.aiOwnRef('second');
    const language = this.aiLanguageName();
    // Snímky jen tam, kde je model umí - a ne po sledování videa (popis dění už plán má).
    const wantFrames = s.aiOwnFrames && !o.watched && [main, fallback, second].some((r) => r && AI_PROVIDERS[r.provider].images);
    let frames: { id: string; frames: { t: number; jpeg: string }[] }[] = [];
    if (wantFrames) {
      this.broadcast('ai:progress', { stage: 'frames', index: 1, total: 1 });
      frames = await this.aiFrames(infos, AI_FRAME_BUDGET);
    }
    const style = aiStyleOf(s.aiStyle);
    const withFrames = aiOwnPrompt(infos, o.target, language, o.instructions, frames, style, o.music ?? '', o.habits ?? '');
    const textOnly = aiOwnPrompt(infos, o.target, language, o.instructions, [], style, o.music ?? '', o.habits ?? '');
    const promptFor = (ref: AiRef) => (AI_PROVIDERS[ref.provider].images && withFrames.frames > 0 ? withFrames : textOnly);
    const ask = async (ref: AiRef): Promise<AiPlan> => {
      const prompt = promptFor(ref);
      const text = await this.aiOwnCall(ref, { system: prompt.system, parts: prompt.parts }, { maxTokens: 8000, thinking: 'medium', timeoutMs: 180000 });
      const plan = planFromAi(parseAiAnswer(text), infos, 'own', this.aiSubLines);
      if (!plan) throw new Error('ai-bad-answer');
      return plan;
    };
    const askWithFallback = async (): Promise<AiPlan> => {
      try {
        return await ask(main);
      } catch (e) {
        if (!fallback || /cancelled/.test((e as Error).message)) throw e;
        log(`AI sestřih: hlavní AI (${main.provider} ${main.model}) selhala (${(e as Error).message.slice(0, 80)}) - zkouším zálohu ${fallback.provider} ${fallback.model}`);
        return ask(fallback);
      }
    };
    this.broadcast('ai:progress', { stage: 'ai', index: 1, total: 1 });
    if (!second) {
      const plan = await askWithFallback();
      log(`AI sestřih: plán od vlastní AI - ${plan.cuts.length} střihů, ${withFrames.frames} snímků`);
      return plan;
    }
    const [a, b] = await Promise.allSettled([askWithFallback(), ask(second)]);
    const planA = a.status === 'fulfilled' ? a.value : null;
    const planB = b.status === 'fulfilled' ? b.value : null;
    if (!planA && !planB) throw (a as PromiseRejectedResult).reason;
    if (!planA || !planB) {
      log(`AI sestřih: druhý názor - odpověděla jen jedna AI`);
      return (planA ?? planB)!;
    }
    // Rozhodčí (hlavní AI, jinak záloha): přepis bez snímků + oba plány s čísly klipů.
    const number = new Map(infos.map((c, i) => [c.id, i + 1]));
    const numbered = (p: AiPlan) => ({ title: p.title, cuts: p.cuts.map((c) => ({ ...c, clip: number.get(c.clip) ?? 0 })) });
    const judgePrompt = aiJudgePrompt(textOnly.user, [numbered(planA), numbered(planB)], o.target, language);
    for (const judge of [main, fallback].filter((r): r is AiRef => !!r)) {
      try {
        const text = await this.aiOwnCall(judge, judgePrompt, { maxTokens: 8000, thinking: 'low', timeoutMs: 120000 });
        const plan = planFromAi(parseAiAnswer(text), infos, 'own', this.aiSubLines);
        if (plan) {
          log(`AI sestřih: druhý názor - rozhodl ${judge.provider} ${judge.model}, ${plan.cuts.length} střihů`);
          return plan;
        }
      } catch (e) {
        log(`AI sestřih: rozhodnutí (${judge.provider}) se nepovedlo (${(e as Error).message.slice(0, 80)})`);
      }
    }
    return planA;
  }

  // ---- Kine AI a sdílení dat pro zlepšování AI ------------------------------------------------------

  /** Snímky z posledního požadavku na Kine AI - sdílený vzorek je pak nemusí tahat z videa znovu. */
  private lastAiFrames: { id: string; frames: { t: number; jpeg: string }[] }[] | null = null;

  private kineAiAvailable: { at: number; site: string; value: boolean; pro: boolean } | null = null;

  /**
   * Co o Kine AI ví okno: je hráč přihlášený, běží Kine AI vůbec (i pro nepřihlášeného - z veřejné
   * konfigurace Kine, ať appka nenabízí něco, co ještě není) a stav souhlasu.
   */
  async aiKineInfo(): Promise<{ loggedIn: boolean; available: boolean; proAvailable: boolean; state: KineAiState | null }> {
    const loggedIn = !!this.auth.current();
    const state = loggedIn ? await this.aiKineState() : null;
    if (state) return { loggedIn, available: state.kineAi.configured, proAvailable: state.pro?.configured === true, state };
    const site = this.settings.get().siteUrl;
    const cached = this.kineAiAvailable;
    if (cached && cached.site === site && Date.now() - cached.at < 10 * 60 * 1000) return { loggedIn, available: cached.value, proAvailable: cached.pro, state: null };
    let value = false;
    let pro = false;
    try {
      const res = await this.kineFetch(`${site}/api/desktop/config`, { signal: AbortSignal.timeout(8000) });
      const config = res.ok ? ((await res.json().catch(() => null)) as { kineAi?: unknown; kineAiPro?: unknown } | null) : null;
      value = config?.kineAi === true;
      pro = value && config?.kineAiPro === true;
    } catch {
      value = false;
    }
    this.kineAiAvailable = { at: Date.now(), site, value, pro };
    return { loggedIn, available: value, proAvailable: pro, state: null };
  }

  /** Stav Kine AI a souhlasu; null = hráč není přihlášený nebo Kine neodpovídá. */
  async aiKineState(): Promise<KineAiState | null> {
    if (!this.auth.current()) return null;
    try {
      return await this.kineApi.aiState();
    } catch (e) {
      log(`Kine AI: stav se nepodařilo zjistit (${(e as Error).message})`);
      return null;
    }
  }

  /** Potvrzení věku a zapnutí / vypnutí sdílení dat. Chyba se vrací oknu (ať neukáže, že je uloženo, když není). */
  async aiKineConsent(raw: unknown): Promise<KineAiState> {
    const o = (raw && typeof raw === 'object' ? raw : {}) as { adult?: unknown; share?: unknown };
    const state = await this.kineApi.aiConsent({ ...(typeof o.adult === 'boolean' ? { adult: o.adult } : {}), ...(typeof o.share === 'boolean' ? { share: o.share } : {}) });
    log(`Kine AI: souhlas uložen (věk ${state.adult ? 'ano' : 'ne'}, sdílení ${state.share ? 'ano' : 'ne'})`);
    return state;
  }

  /** Vypne sdílení a smaže ze serveru všechno, co hráč sdílel. */
  async aiKineDelete(): Promise<KineAiState & { deleted: number }> {
    const state = await this.kineApi.aiDeleteData();
    this.lastAiFrames = null;
    log(`Kine AI: sdílená data smazána (${state.deleted} vzorků)`);
    return state;
  }

  /**
   * Zmenšené snímky z jednoho klipu (JPEG, delší strana 384 px), jeden za `step` vteřin.
   * Nejdřív jen z klíčových snímků (ffmpeg nemusí dekódovat celé video - u 30s klipu vteřina
   * místo pěti, u hodinového záznamu minuty místo desítek minut). Video s řídkými klíčovými
   * snímky by tak dalo pořád ten samý obrázek - pak se vezme pomalejší, přesná cesta.
   */
  private async aiClipFrames(file: string, step: number, count: number): Promise<{ t: number; jpeg: string }[]> {
    const run = (keyframesOnly: boolean) =>
      new Promise<string[]>((resolve) => {
        const scale = `scale='if(gt(iw,ih),${AI_FRAME_LONG_SIDE},-2)':'if(gt(iw,ih),-2,${AI_FRAME_LONG_SIDE})'`;
        const child = spawnFfmpeg(
          ['-loglevel', 'error', ...(keyframesOnly ? ['-skip_frame', 'nokey'] : []), '-ss', (step / 2).toFixed(3), '-i', file, '-an', '-vf', `fps=1/${step},${scale}`, '-frames:v', String(count), '-q:v', '7', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'],
          { low: true }
        );
        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout?.on('data', (d: Buffer) => {
          size += d.length;
          if (size <= 24 * 1024 * 1024) chunks.push(d);
        });
        const timer = setTimeout(() => child.kill(), keyframesOnly ? 60000 : 300000);
        child.on('close', () => {
          clearTimeout(timer);
          resolve(splitJpegStream(Buffer.concat(chunks)).slice(0, count).map((p) => Buffer.from(p).toString('base64')));
        });
        child.on('error', () => {
          clearTimeout(timer);
          resolve([]);
        });
      });
    let frames = await run(true);
    if (new Set(frames).size < Math.max(1, Math.ceil(count / 2))) frames = await run(false);
    const out: { t: number; jpeg: string }[] = [];
    frames.forEach((jpeg, i) => {
      // Stejný obrázek dvakrát po sobě (statická scéna, řídké klíčové snímky) AI nic neřekne - jen by stál peníze.
      if (i > 0 && jpeg === frames[i - 1]) return;
      out.push({ t: Math.round((step / 2 + i * step) * 100) / 100, jpeg });
    });
    return out;
  }

  /** Větší snímky přesně v daných časech (okamžiky ze zvuku). Moc velký snímek se zkusí víc zmáčknout, jinak se vynechá. */
  private async aiSharpFrames(file: string, times: number[]): Promise<{ t: number; jpeg: string }[]> {
    const scale = `scale='if(gt(iw,ih),min(iw,${AI_FRAME_SHARP_SIDE}),-2)':'if(gt(iw,ih),-2,min(ih,${AI_FRAME_SHARP_SIDE}))'`;
    const grab = (t: number, q: number) =>
      new Promise<string>((resolve) => {
        const child = spawnFfmpeg(['-loglevel', 'error', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-an', '-vf', scale, '-frames:v', '1', '-q:v', String(q), '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], { low: true });
        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout?.on('data', (d: Buffer) => {
          size += d.length;
          if (size <= 2 * 1024 * 1024) chunks.push(d);
        });
        const timer = setTimeout(() => child.kill(), 20000);
        child.on('close', () => {
          clearTimeout(timer);
          resolve(Buffer.concat(chunks).toString('base64'));
        });
        child.on('error', () => {
          clearTimeout(timer);
          resolve('');
        });
      });
    const out: { t: number; jpeg: string }[] = [];
    for (const t of times.slice(0, 8)) {
      let jpeg = await grab(t, 6);
      if (jpeg.length > AI_SHARP_MAX_CHARS) jpeg = await grab(t, 13);
      if (jpeg.length >= 200 && jpeg.length <= AI_SHARP_MAX_CHARS && jpeg.startsWith('/9j/')) out.push({ t, jpeg });
    }
    return out;
  }

  /** Snímky ze všech vybraných klipů, rozdělené podle délky; dohromady se musí vejít do požadavku. */
  private async aiFrames(infos: AiClipInfo[], budget: number): Promise<{ id: string; frames: { t: number; jpeg: string }[] }[]> {
    const out: { id: string; frames: { t: number; jpeg: string }[] }[] = [];
    // Část rozpočtu na ostré snímky z okamžiků, které se našly ve zvuku (tam se něco stalo).
    const sharpPlan = sharpFrameTimes(infos.map((c) => ({ id: c.id, durationSeconds: c.durationSeconds, peaks: this.momentsCache.get(c.id)?.moments.peaks ?? [] })), Math.min(AI_SHARP_BUDGET, Math.floor(budget / 4)));
    const sharpCount = sharpPlan.reduce((n, c) => n + c.times.length, 0);
    let sharpMade = 0;
    for (const p of framePlan(infos, Math.max(1, budget - sharpCount))) {
      const clip = this.library.get(p.id);
      const ok = !!clip && existsSync(clip.file);
      const uniform = ok ? await this.aiClipFrames(clip.file, p.step, p.count) : [];
      const sharp = ok ? await this.aiSharpFrames(clip.file, sharpPlan.find((c) => c.id === p.id)?.times ?? []) : [];
      sharpMade += sharp.length;
      out.push({ id: p.id, frames: mergeFrames(uniform, sharp) });
    }
    if (sharpCount > 0) log(`AI sestřih: ${sharpMade} ostrých snímků z okamžiků ve zvuku (z ${sharpCount} plánovaných)`);
    return fitFrames(out);
  }

  /**
   * Po AI sestřihu: hodnocení a vzorek pro zlepšování AI - JEN když má hráč sdílení dat zapnuté
   * (ptá se serveru, ne okna). Posílá plán od AI, plán po úpravách, hodnocení, přepis, zmenšené
   * snímky zdrojových klipů a zmenšenou kopii výsledného videa. Běží na pozadí; když se to
   * nepovede, hráče to neobtěžuje.
   */
  async aiFeedback(raw: unknown): Promise<void> {
    const o = (raw && typeof raw === 'object' ? raw : {}) as { rating?: unknown; reasons?: unknown; planAi?: unknown; planFinal?: unknown; clipId?: unknown };
    const state = await this.aiKineState();
    if (!state || !state.adult || !state.share) return;
    const known = this.library.list().map((c) => ({ id: c.id, durationSeconds: c.durationSeconds }));
    const planFinal = sanitizeAiPlan(o.planFinal, known, 'local');
    if (!planFinal) return;
    const sourceRaw = (o.planFinal as { source?: unknown } | null)?.source;
    const provider = sourceRaw === 'kine' || sourceRaw === 'kinePro' || sourceRaw === 'own' ? sourceRaw : 'local';
    const planAi = sanitizeAiPlan(o.planAi, known, 'local');
    const ids = [...new Set([...planFinal.cuts, ...(planAi?.cuts ?? [])].map((c) => c.clip))];
    const tmp = join(app.getPath('temp'), `kine-sample-${randomUUID()}.mp4`);
    try {
      const infos = await this.aiClipInfos(ids, false);
      const cached = this.lastAiFrames;
      const frames = cached && ids.every((id) => cached.some((c) => c.id === id)) ? cached.filter((c) => ids.includes(c.id)) : await this.aiFrames(infos, 48);
      const framesJson = Buffer.from(JSON.stringify({ clips: frames }));
      const hasFrames = frames.some((c) => c.frames.length > 0) && framesJson.length <= 4 * 1024 * 1024;
      // Zmenšená kopie výsledku (delší strana nejvýš 854 px, 24 snímků, mono zvuk) - pár MB na minutu.
      const result = typeof o.clipId === 'string' ? this.library.get(o.clipId) : null;
      let video: { bytes: number; seconds: number } | null = null;
      if (result && existsSync(result.file)) {
        const seconds = Math.min(result.durationSeconds, AI_SAMPLE_MAX_VIDEO_SECONDS);
        const ok = await runFfmpeg(
          ['-loglevel', 'error', '-y', '-i', result.file, '-t', seconds.toFixed(2), '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='if(gt(iw,ih),min(854,iw),-2)':'if(gt(iw,ih),-2,min(854,ih))',fps=24", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '31', '-maxrate', '900k', '-bufsize', '1800k', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-movflags', '+faststart', tmp],
          600000,
          { low: true }
        ).then(() => true, () => false);
        const bytes = ok && existsSync(tmp) ? statSync(tmp).size : 0;
        if (bytes > 0 && bytes <= AI_SAMPLE_MAX_VIDEO_BYTES) video = { bytes, seconds };
      }
      const rating = o.rating === 1 || o.rating === -1 ? o.rating : 0;
      const reasons = (Array.isArray(o.reasons) ? o.reasons : []).filter((r): r is string => typeof r === 'string' && (AI_FEEDBACK_REASONS as readonly string[]).includes(r));
      const slim = (plan: AiPlan) => ({ title: plan.title, cuts: plan.cuts });
      const sample = await this.kineApi.aiSample({
        appVersion: app.getVersion(),
        language: this.settings.get().lang,
        provider,
        rating,
        reasons,
        planAi: planAi ? slim(planAi) : null,
        planFinal: slim(planFinal),
        clips: infos,
        video,
        frames: hasFrames ? { bytes: framesJson.length } : null,
      });
      const put = async (url: string, body: Buffer, type: string) => {
        const res = await net.fetch(url, { method: 'PUT', headers: { 'content-type': type, 'x-upsert': 'true' }, body: body as unknown as BodyInit, signal: AbortSignal.timeout(300000) });
        if (!res.ok) throw new Error(`nahrání ${res.status}`);
      };
      if (sample.uploads.frames && hasFrames) await put(sample.uploads.frames, framesJson, 'application/json');
      if (sample.uploads.video && video) await put(sample.uploads.video, readFileSync(tmp), 'video/mp4');
      log(`AI vzorek odeslán (${sample.id.slice(0, 8)}, hodnocení ${rating}, snímky ${hasFrames ? 'ano' : 'ne'}, video ${video ? `${Math.round(video.bytes / 1024)} kB` : 'ne'})`);
    } catch (e) {
      log(`AI vzorek se nepodařilo odeslat (${String((e as Error).message).slice(0, 160)})`);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  /** Krátká videa na výšku: každý střih plánu = samostatný klip. */
  async aiRenderShorts(planRaw: unknown, opts: unknown): Promise<Clip[]> {
    const known = this.library.list().map((c) => ({ id: c.id, durationSeconds: c.durationSeconds }));
    const plan = sanitizeAiPlan(planRaw, known, 'local');
    if (!plan || !plan.shorts) throw new Error('ai-empty-plan');
    const source = (planRaw as AiPlan).source;
    const made: Clip[] = [];
    const n = plan.cuts.length;
    for (let i = 0; i < n; i++) {
      const { cuts, needs: _needs, ...rest } = plan;
      const title = cuts[i].note.trim().slice(0, 100) || `${plan.title.trim() || (this.library.get(cuts[i].clip)?.title ?? '')} ${i + 1}`.trim();
      try {
        made.push(await this.aiRender({ ...rest, source, title, cuts: [cuts[i]] }, { ...(opts && typeof opts === 'object' ? opts : {}), planAi: null, span: { from: (i / n) * 100, to: ((i + 1) / n) * 100 } }));
      } catch (e) {
        // Jedno nepovedené video nezahodí ta hotová.
        if (made.length === 0 && i === n - 1) throw e;
        log(`AI sestřih: krátké video ${i + 1} z ${n} se nepovedlo (${(e as Error).message})`);
      }
    }
    if (made.length === 0) throw new Error('ai-empty-plan');
    this.learnAiTaste(opts, planRaw);
    return made;
  }

  /** Zapamatovat si, jak hráč návrh upravil (shared/aiTaste.ts). Úprava téhož videa podruhé se nepočítá. */
  private learnAiTaste(opts: unknown, planRaw: unknown): void {
    const s = this.settings.get();
    const o = (opts && typeof opts === 'object' ? opts : {}) as { planAi?: unknown; subtitles?: unknown; again?: unknown };
    if (!s.aiLearn || o.again === true) return;
    const known = this.library.list().map((c) => ({ id: c.id, durationSeconds: c.durationSeconds }));
    const plan = sanitizeAiPlan(planRaw, known, 'local');
    if (!plan) return;
    this.settings.update({ aiTaste: learnTaste(s.aiTaste, o.planAi ? sanitizeAiPlan(o.planAi, known, 'local') : null, plan, { subtitles: o.subtitles !== false }) });
  }

  /** Plán (od AI nebo upravený hráčem) vystříhá a spojí do nového klipu. Všechno v počítači. */
  async aiRender(planRaw: unknown, opts: unknown): Promise<Clip> {
    const o = (opts && typeof opts === 'object' ? opts : {}) as { subtitles?: unknown; watermark?: unknown; planAi?: unknown; sceneArt?: unknown; span?: { from: number; to: number } };
    const known = this.library.list().map((c) => ({ id: c.id, durationSeconds: c.durationSeconds }));
    const sourceRaw = (planRaw as { source?: unknown } | null)?.source;
    const source = sourceRaw === 'kine' || sourceRaw === 'kinePro' || sourceRaw === 'own' ? sourceRaw : 'local';
    const plan = sanitizeAiPlan(planRaw, known, source);
    if (!plan) throw new Error('ai-empty-plan');
    // Původní návrh AI (před úpravami hráčem) - uloží se k sestřihu kvůli pozdějším úpravám a zlepšování AI.
    const planAi = o.planAi ? sanitizeAiPlan(o.planAi, known, source) : null;
    const s = this.settings.get();
    const dir = this.settings.clipsDir();
    mkdirSync(dir, { recursive: true });
    const sources = plan.cuts.map((cut) => this.library.get(cut.clip)).filter((c): c is Clip => !!c);
    if (sources.length !== plan.cuts.length) throw new Error('clip not found');
    const games = [...new Set(sources.map((c) => c.game).filter((g): g is string => !!g))];
    const game = games.length === 1 ? games[0] : null;
    const now = new Date();
    const word = this.t('aiEditWord');
    const stem = `${clipFileBase(now, game)} ${safeFilePart(word)}`;
    let out = join(dir, `${stem}.mp4`);
    for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} ${n}.mp4`);
    const tmp = join(app.getPath('temp'), `kine-ai-${randomUUID()}`);
    mkdirSync(tmp, { recursive: true });
    // Víc krátkých videí za sebou: každé má svůj kus ukazatele průběhu.
    const span = o.span ?? { from: 0, to: 100 };
    const progress = (percent: number) => this.broadcast('clips:trimProgress', { id: 'ai', percent: Math.round(span.from + (Math.max(0, Math.min(100, percent)) / 100) * (span.to - span.from)) });
    /** Krátké video na výšku: rozměr obrazu po oříznutí (jako editPlan.trimArgs). */
    const frameOf = (clip: Clip) => {
      const w = clip.width || 1920;
      const h = clip.height || 1080;
      return plan.shorts ? { w: Math.max(2, Math.floor(Math.min(w, (h * 9) / 16) / 2) * 2), h } : { w, h };
    };
    // Verze zdarma: malý vodoznak Kine v rohu (obrázek nakreslí okno; kdyby ho neposlalo, vezme se ikona appky).
    let watermark: { file: string; width: number; height: number } | null = null;
    if (!this.hasClipsPlus()) {
      const raw = o.watermark instanceof Uint8Array ? o.watermark : o.watermark instanceof ArrayBuffer ? new Uint8Array(o.watermark) : null;
      const isPng = !!raw && raw.length > 24 && raw.length < 2 * 1024 * 1024 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47;
      if (raw && isPng) {
        const file = join(tmp, 'vodoznak.png');
        writeFileSync(file, raw);
        const view = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
        watermark = { file, width: Math.max(1, view.readUInt32BE(16)), height: Math.max(1, view.readUInt32BE(20)) };
      } else if (existsSync(ICON_PNG)) watermark = { file: ICON_PNG, width: 1, height: 1 };
    }
    const watermarkFor = (clip: Clip): OverlayItem[] => {
      if (!watermark) return [];
      const box = aiWatermarkBox({ width: clip.width ? frameOf(clip).w : 0, height: clip.height ?? 0 }, watermark);
      return normalizeOverlays([{ kind: 'image', file: watermark.file, cx: box.cx, cy: box.cy, w: box.w, from: null, to: null }]);
    };
    // Obrázky efektů ve scéně (kroužek, šipka, emoji...) nakreslí okno - tady se jen zkontrolují a uloží.
    const art = new Map<string, string>();
    if (o.sceneArt && typeof o.sceneArt === 'object') {
      for (const [key, value] of Object.entries(o.sceneArt as Record<string, unknown>).slice(0, 40)) {
        const raw = value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
        const isPng = !!raw && raw.length > 24 && raw.length < 4 * 1024 * 1024 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47;
        if (!raw || !isPng || typeof key !== 'string' || key.length > 40) continue;
        const file = join(tmp, `efekt-${art.size}.png`);
        writeFileSync(file, raw);
        art.set(key, file);
      }
    }
    // Hudba pod sestřihem: soubor musí pořád existovat (hráč ho mohl přesunout).
    const music = plan.music ?? null;
    if (music && !existsSync(music.file)) throw new Error('ai-music-missing');
    let drawFailed = 0;
    try {
      const parts: { file: string; durationSeconds: number; xfade?: { kind: string; seconds: number } | null }[] = [];
      let burnedAny = sources.some((c) => c.subsBurned === true);
      // Titulky klipů se stejnou barvou pro stejného člověka přes celý sestřih (hlasy se párují podle otisků).
      const subDocs = new Map<string, SubtitleDoc>();
      if (o.subtitles !== false) {
        const withDocs = sources.filter((c) => !c.subsBurned).map((c) => ({ id: c.id, doc: this.subs.get(c.id), prints: this.subs.prints(c.id) })).filter((e): e is { id: string; doc: SubtitleDoc; prints: Record<string, number[]> } => !!e.doc);
        unifyVoiceColors(withDocs).forEach((doc, k) => subDocs.set(withDocs[k].id, doc));
      }
      let result: Awaited<ReturnType<typeof trimClip>> | null = null;
      const sfxEvents: { source: string; at: number }[] = [];
      const voice: { from: number; to: number }[] = [];
      // Co se má stát po střizích: zvuky / hudba = ještě jeden průchod (obraz se jen kopíruje).
      // Doby hudby pro cukání obrazu (`pulse`) - stejný rozbor jako při návrhu.
      const beats = music && plan.cuts.some((c) => c.pulse) ? ((await this.aiMusicInfo(music, aiTargetOf(s.aiTargetSeconds)).catch(() => null))?.beats ?? []) : [];
      const needsMix = !!music || plan.cuts.some((c) => !!sanitizeCutFx(c).sfx);
      const needsSplit = plan.cuts.some((c) => !!sanitizeCutFx(c).freeze || !!sanitizeCutFx(c).card);
      const directOut = plan.cuts.length === 1 && !needsMix && !needsSplit;
      // Čas ve výsledku: plánovaný (podle plánu) a skutečný (podle hotových kousků) - rozdíl se
      // dorovná v dalším střihu, ať střihy s hudbou zůstanou na dobách.
      let planned = 0;
      let actual = 0;
      let partNo = 0;
      for (let i = 0; i < plan.cuts.length; i++) {
        let cut = plan.cuts[i];
        const clip = sources[i];
        // Efekty střihu (shared/aiEffects): rychlost a vzhled pro ffmpeg, nápis do titulků.
        const fx = sanitizeCutFx(cut);
        // Rampa jde jen tam, kde je v klipu jediný obraz - kamera a obraz v obraze nahrané zvlášť by se rozjely.
        const layers = !!this.cameraBakeFor(clip) || !!this.pipBakeFor(clip);
        if (fx.ramp && layers) {
          log(`AI sestřih: střih ${i + 1} bez rampy (klip má kameru nebo druhý obraz zvlášť)`);
          delete fx.ramp;
          delete cut.ramp;
        }
        const speed = fx.speed ?? 1;
        const frame = frameOf(clip);
        // Černá obrazovka s nápisem před střihem (kapitola, "o 3 hodiny později").
        if (fx.card) {
          const target = join(tmp, `cut-${partNo}.mp4`);
          let cardSubs: { dir: string; file: string } | null = null;
          if (fx.card.text && (await ffmpegHasFilter('ass'))) {
            const cardDoc: SubtitleDoc = { version: 1, language: s.lang, lines: [], speakers: [], style: { ...DEFAULT_SUB_STYLE }, burn: true };
            writeFileSync(join(tmp, `card-${partNo}.ass`), buildAss(cardDoc, { width: frame.w, height: frame.h, font: subtitleFont(), cards: [{ t0: 0.05, t1: Math.max(0.3, fx.card.dur - 0.05), text: fx.card.text }] }));
            cardSubs = { dir: tmp, file: `card-${partNo}.ass` };
          }
          const card = await renderCard(target, { width: frame.w, height: frame.h, fps: 30, seconds: fx.card.dur, subtitles: cardSubs }).catch((e) => {
            log(`AI sestřih: černá obrazovka - ${(e as Error).message}`);
            return null;
          });
          if (card) {
            log(`AI sestřih: před střihem ${i + 1} černá obrazovka ${card.durationSeconds.toFixed(1)} s${cardSubs ? ' s nápisem' : ''}`);
            parts.push({ file: target, durationSeconds: card.durationSeconds });
            actual += card.durationSeconds;
            result = card;
            partNo++;
          }
        }
        // Přechod, který se prolíná s koncem předchozího kousku (xfade): výsledek je o prolnutí kratší.
        const prevPart = parts[parts.length - 1];
        const blend = prevPart ? xfadeSeconds(fx.transition, prevPart.durationSeconds, cutOutputSeconds({ ...cut, card: undefined })) : 0;
        const xfade = blend > 0 && fx.transition ? { kind: AI_XFADE[fx.transition]!.kind, seconds: blend } : null;
        if (xfade) {
          actual = Math.max(0, actual - blend);
          log(`AI sestřih: střih ${i + 1} začíná prolnutím ${xfade.kind} (${blend} s)`);
        }
        else fx.transition = soloTransition(fx.transition);
        // S hudbou prolnutí nesmí nic posunout: střih začne v klipu o prolnutí dřív, takže zásah zůstane na době.
        if (xfade && music) {
          const lead = Math.min(cut.start, blend * cutSegments(cut)[0].speed);
          if (lead > 0.02) {
            cut = shiftCutStart(cut, -lead);
            Object.assign(fx, sanitizeCutFx({ ...cut, transition: fx.transition }));
          }
        }
        const cutStartOut = actual;
        let end = cut.end;
        if (music && i > 0) end = Math.max(cut.start + 0.3, Math.min(clip.durationSeconds || cut.end, cut.end - (actual - planned) * (fx.ramp ? cutSegments(cut).at(-1)!.speed : speed)));
        planned += cutOutputSeconds(plan.cuts[i]);
        const freeze = fx.freeze && cut.start + fx.freeze.at < end - 0.05 ? fx.freeze : null;
        // Klip, který už titulky v obraze má, je podruhé nedostane.
        const doc = o.subtitles !== false && !clip.subsBurned ? (subDocs.get(clip.id) ?? null) : null;
        const ranges: { start: number; end: number }[] = freeze
          ? [{ start: cut.start, end: cut.start + freeze.at }, { start: cut.start + freeze.at, end }]
          : [{ start: cut.start, end }];
        let first = true;
        for (let r = 0; r < ranges.length; r++) {
          const range = ranges[r];
          if (range.end - range.start >= 0.15) {
            const target = directOut ? out : join(tmp, `cut-${partNo}.mp4`);
            let subtitles: { dir: string; file: string } | null = null;
            const segments = fx.ramp ? cutSegments({ ...cut, end: range.end }) : null;
            const rangeSeconds = segments ? segments.reduce((sum, x) => sum + (x.to - x.from) / x.speed, 0) : (range.end - range.start) / speed;
            const look = lookForRange({ ...cut, end }, range, beats.map((b) => b - cutStartOut));
            if (xfade || !first) look.transition = undefined;
            else if (fx.transition !== look.transition) look.transition = fx.transition;
            if (!first) look.shake = undefined;
            if (r === ranges.length - 1 && plan.cuts[i + 1] && !plan.cuts[i + 1].card) look.outro = moveTransition(sanitizeCutFx(plan.cuts[i + 1]).transition);
            const title = first ? fxTitle(fx, rangeSeconds) : null;
            const flat = doc ? shiftSubtitleDoc(applySubFixes(doc, clip.id, plan.subs), range.start, range.end, segments ? 1 : speed) : null;
            const timed = flat && segments ? { ...flat, lines: flat.lines.map((l) => ({ ...l, t0: cutTimeOut({ ...cut, end: range.end }, l.t0), t1: cutTimeOut({ ...cut, end: range.end }, l.t1) })) } : flat;
            const shifted = timed ? { ...timed, style: { ...timed.style, anim: s.aiSubsAnim } } : null;
            // Slova přes obraz; v takovém střihu obyčejné titulky nejsou (byly by tam dvakrát).
            const inCut = { ...cut, end: range.end, freeze: undefined };
            const zero = cutTimeOut(inCut, range.start - cut.start);
            const words = wordTitles(fx.words, (at) => cutTimeOut(inCut, at) - zero, rangeSeconds);
            if (fx.words?.style === 'quote') {
              for (const w of words) voice.push({ from: actual + w.t0, to: actual + w.t1 });
              if (words.length > 0) burnedAny = true;
            }
            // Ve všech stylech, kde na řeči záleží, se hudba pod mluvením ztiší.
            if (music && fx.words?.style !== 'quote' && !['montage', 'words'].includes(aiStyleOf(s.aiStyle))) for (const l of shifted?.lines ?? []) if (!l.fx && l.text.trim() && l.t1 > 0 && l.t0 < rangeSeconds) voice.push({ from: actual + Math.max(0, l.t0), to: actual + Math.min(rangeSeconds, l.t1) });
            const hasLines = !fx.words && !!shifted && shifted.lines.some((l) => l.text.trim() !== '');
            if ((hasLines || title || words.length > 0) && (await ffmpegHasFilter('ass'))) {
              const assDoc: SubtitleDoc = hasLines && shifted ? shifted : { version: 1, language: s.lang, lines: [], speakers: [], style: { ...DEFAULT_SUB_STYLE }, burn: true };
              writeFileSync(join(tmp, `cut-${partNo}.ass`), buildAss(assDoc, { width: frame.w, height: frame.h, font: subtitleFont(), titles: title ? [title] : [], words }));
              subtitles = { dir: tmp, file: `cut-${partNo}.ass` };
              if (hasLines) burnedAny = true;
            }
            // Efekty ve scéně, které do téhle části patří (obrázek z okna, čas od začátku části).
            const scene = (fx.scene ?? [])
              .filter((sc: AiSceneFx) => cut.start + sc.at >= range.start - 0.01 && cut.start + sc.at < range.end)
              .map((sc: AiSceneFx) => {
                const file = art.get(sceneArtKey(sc, frame));
                if (!file) return null;
                const box = sceneOverlayBox(sc, frame, speed, range.start - cut.start);
                const from = segments ? cutTimeOut({ ...cut, end: range.end }, sc.at) : box.from;
                return { kind: 'image' as const, file, cx: box.cx, cy: box.cy, w: box.w, from: from > 0 ? from : 0.001, to: segments ? from + sc.dur : box.to, fade: true };
              })
              .filter((x): x is NonNullable<typeof x> => !!x);
            // Vložka hráče (obrázek, GIF, video) - soubor mohl mezitím zmizet, pak se vynechá.
            const ins = fx.insert && cut.start + fx.insert.at >= range.start - 0.01 && cut.start + fx.insert.at < range.end && existsSync(fx.insert.file) ? fx.insert : null;
            const insFrom = ins ? Math.max(0.001, segments ? cutTimeOut({ ...cut, end: range.end }, ins.at) : (cut.start + ins.at - range.start) / speed) : 0;
            const insert = ins ? [{ kind: (/\.gif$/i.test(ins.file) ? 'gif' : /\.(mp4|webm|mov)$/i.test(ins.file) ? 'video' : 'image') as 'gif' | 'video' | 'image', file: ins.file, cx: 0.5, cy: ins.fit === 'pop' ? 0.44 : 0.5, w: ins.fit === 'pop' ? 0.46 : 1, from: insFrom, to: insFrom + ins.dur, fade: ins.fit === 'pop', cover: ins.fit === 'full' }] : [];
            result = await trimClip(
              clip.file,
              target,
              {
                start: range.start,
                end: range.end,
                mute: false,
                videoMbps: s.videoMbps,
                audio: 'mix',
                audioTracks: clip.audioTracks,
                vertical: plan.shorts,
                speed,
                segments,
                look: Object.values(look).some((v) => v !== undefined) ? look : null,
                overlay: null,
                overlays: normalizeOverlays([...insert, ...watermarkFor(clip), ...scene]),
                camera: this.cameraBakeFor(clip),
                pip: this.pipBakeFor(clip),
                firstAudioOnly: true,
                subtitles,
              },
              (p) => progress(((i + p / 100) / plan.cuts.length) * (directOut ? 100 : 80))
            );
            parts.push({ file: target, durationSeconds: result.durationSeconds, xfade: first ? xfade : null });
            actual += result.durationSeconds;
            partNo++;
            first = false;
          }
          // Zastavený snímek mezi oběma částmi (nebo na začátku střihu).
          if (freeze && r === 0) {
            const image = await this.aiFreezeImage(clip, cut.start + freeze.at, freeze.draw ?? '', tmp, partNo).catch((e) => {
              log(`AI sestřih: zastavený snímek - ${(e as Error).message}`);
              return null;
            });
            if (image) {
              if (image.drawFailed) drawFailed++;
              const target = join(tmp, `cut-${partNo}.mp4`);
              const frozen = await renderFreeze(image.file, target, { width: frame.w, height: frame.h, fps: 30, seconds: freeze.dur, overlays: watermarkFor(clip) });
              parts.push({ file: target, durationSeconds: frozen.durationSeconds });
              actual += frozen.durationSeconds;
              result = frozen;
              partNo++;
            }
          }
        }
        if (fx.sfx) sfxEvents.push({ source: sfxSource(fx.sfx), at: cutStartOut + (fx.ramp ? cutTimeOut({ ...cut, end }, fx.sfxAt ?? 0) - (fx.sfx === 'riser' ? SFX_SOURCES.riser.dur : 0) : sfxStart({ ...fx, speed })) });
      }
      const merged = needsMix ? join(tmp, 'spojeno.mp4') : out;
      if (parts.length > 1) result = await mergeClips(parts, merged, (p) => progress(80 + p * (needsMix ? 0.1 : 0.2)));
      else if (parts.length === 1 && !directOut) {
        if (needsMix) result = { ...result!, file: parts[0].file };
        else {
          copyFileSync(parts[0].file, out);
          result = { ...result!, file: out };
        }
      }
      if (!result) throw new Error('ai-empty-plan');
      if (needsMix) {
        const input = parts.length > 1 ? merged : parts[0].file;
        const info = await probe(input).catch(() => null);
        const duration = info?.durationSeconds ?? result.durationSeconds;
        result = await finalMix(
          input,
          out,
          {
            durationSeconds: duration,
            hasAudio: info?.hasAudio !== false,
            music: music ? { file: music.file, offset: music.offset, volume: music.volume } : null,
            gameVolume: music ? music.gameVolume : 1,
            sfx: sfxEvents,
            voice,
          },
          (p) => progress(90 + p * 0.1)
        );
      }
      const thumbsDir = join(app.getPath('userData'), 'thumbs');
      mkdirSync(thumbsDir, { recursive: true });
      const thumb = join(thumbsDir, `${basename(out, '.mp4')}.jpg`);
      const thumbOk = await makeThumbnail(out, thumb);
      const clip: Clip = {
        id: randomUUID(),
        file: out,
        thumb: thumbOk ? thumb : null,
        title: (plan.title || defaultClipTitle(now, game, word)).slice(0, 150),
        game,
        createdAt: now.toISOString(),
        durationSeconds: result.durationSeconds,
        sizeBytes: result.sizeBytes,
        width: result.width,
        height: result.height,
        sessionId: sources[sources.length - 1].sessionId,
        subsBurned: burnedAny || undefined,
        upload: null,
        aiProject: { plan, planAi, createdAt: now.toISOString(), ...(drawFailed > 0 ? { drawFailed } : {}) },
      };
      this.library.add(clip);
      progress(100);
      log(`AI sestřih (${plan.source}): ${out} - ${plan.cuts.length} střihů, ${result.durationSeconds.toFixed(1)} s`);
      return clip;
    } catch (e) {
      rmSync(out, { force: true });
      throw e;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /**
   * Titulky klipu z řeči: mikrofon = hráč, ostatní hlasy z chatu / herního zvuku rozdělené
   * podle otisku hlasu. Text se neupravuje. Výsledek se uloží ke klipu (subtitleStore).
   */
  /**
   * Přesné titulky přes Kine AI Pro: Gemini klip zhlédne i se zvukem (doslovný přepis, kdo mluví,
   * hlasy hry pryč), počítač doladí časy. Stojí minuty Pro; ručně upravené titulky přepíše (hráč
   * o to řekl tlačítkem). Průběh jde oknu jako u přepisu z počítače (subs:progress).
   */
  async generateSubtitlesPro(id: string): Promise<SubtitleDoc> {
    const clip = this.library.get(id);
    if (!clip) throw new Error('clip not found');
    if (!this.auth.current()) throw new Error('ai-kine-pro-login');
    this.aiProAbort = new AbortController();
    try {
      return await this.aiProWatch(clip, 1, 1, this.kineWatcher(), {
        force: true,
        onPart: (done, total) => this.broadcast('subs:progress', { id, percent: Math.round((done / Math.max(1, total)) * 90) }),
      });
    } finally {
      this.aiProAbort = null;
      this.broadcast('subs:progress', { id, percent: 100 });
    }
  }

  async generateSubtitles(id: string, opts: unknown): Promise<SubtitleDoc> {
    const clip = this.library.get(id);
    if (!clip) throw new Error('clip not found');
    const s = this.settings.get();
    const o = (opts && typeof opts === 'object' ? opts : {}) as { people?: unknown };
    // 0 = mluvím jen já (řeč z ostatních stop se zahodí - bývá to hra), null = odhadnout.
    const people = typeof o.people === 'number' && Number.isFinite(o.people) && o.people >= 0 ? Math.min(10, Math.floor(o.people)) : null;
    const wanted = speechLanguageOf(s.speechLanguage);
    let duration = clip.durationSeconds;
    if (!(duration > 0)) duration = (await probe(clip.file).catch(() => null))?.durationSeconds ?? 0;
    if (!(duration > 0)) throw new Error('unknown length');
    const { tracks, language } = await this.speech.transcribe({ input: clip.file, durationSeconds: duration, tracks: speechTracksFor(clip.audioTracks), language: wanted, hint: s.lang }, (percent) =>
      this.broadcast('subs:progress', { id, percent: Math.round(percent) })
    );
    const prev = this.subs.get(id);
    const built = buildSubtitleDoc(tracks, {
      language,
      people,
      profiles: this.subs.voices(),
      style: prev?.style ?? sanitizeSubStyle(s.subsStyle),
      funny: s.subsFunny,
      voiceCommands: s.voiceCommands,
      engine: s.speechAccurate ? SUB_ENGINE_ACCURATE : SUB_ENGINE,
      names: { me: this.auth.current()?.username || this.t('subsMe'), voice: (n) => this.t('subsVoiceN', { n }), others: this.t('subsOthers') },
    });
    log(`titulky: ${basename(clip.file)} - ${built.doc.lines.length} řádků, mluvčí ${built.doc.speakers.length} (${language})`);
    return this.subs.put(id, built.doc, built.voiceprints) ?? built.doc;
  }

  async trimClip(id: string, opts: TrimIpcRequest): Promise<Clip> {
    const clip = this.library.get(id);
    if (!clip) throw new Error('clip not found');
    const s = this.settings.get();
    const ext = extname(clip.file) || '.mp4';
    const dir = dirname(clip.file);
    const stem = basename(clip.file, ext);
    const progress = (percent: number) => this.broadcast('clips:trimProgress', { id, percent });
    // Konec nejdál na konci klipu (když délku neznáme, věří se stránce).
    const total = clip.durationSeconds > 0 ? clip.durationSeconds : Infinity;
    const vertical = opts.vertical === 'left' || opts.vertical === 'center' || opts.vertical === 'right' || opts.vertical === 'blur' ? opts.vertical : undefined;
    // Volba zvuku z okna: všechno / nic / zdroje (hra, mikrofon, chat i dvojice) - nic jiného.
    const audio: AudioChoice = opts.audio === 'none' ? 'none' : choiceSources(opts.audio as AudioChoice) ? (choiceSources(opts.audio as AudioChoice)!.join('+') as AudioChoice) : 'mix';
    const speed = normalizeSpeed(opts.speed ?? 1);
    const options = {
      start: Math.max(0, Number(opts.start) || 0),
      end: Math.min(total, Number(opts.end) || total),
      mute: Boolean(opts.mute),
      videoMbps: s.videoMbps,
      vertical,
      cropPos: vertical && vertical !== 'blur' && Number.isFinite(Number(opts.cropPos)) && opts.cropPos !== null ? Math.min(1, Math.max(0, Number(opts.cropPos))) : null,
      audio: audio as 'mix' | 'game' | 'mic' | 'none',
      audioTracks: clip.audioTracks,
      trackGains: sanitizeTrackGains(opts.trackGains),
      speed,
      volume: Number.isFinite(Number(opts.volume)) ? Math.max(0, Math.min(2, Number(opts.volume))) : 1,
      fadeIn: opts.fadeIn === true,
      fadeOut: opts.fadeOut === true,
      denoise: opts.denoise === true,
      leveling: opts.leveling === true,
      overlay: null as { file: string; position: TextPosition } | null,
      overlays: [] as OverlayItem[],
      // Kamera zvlášť a obraz v obraze se do upraveného klipu zapečou (tak, jak leží v přehrávači).
      camera: this.cameraBakeFor(clip),
      pip: this.pipBakeFor(clip),
      subtitles: null as { dir: string; file: string } | null,
      look: null as AiLook | null,
    };
    if (!Number.isFinite(options.end)) throw new Error('unknown length');
    // Výřez na výšku je jiný formát - vždycky jako nový klip vedle původního.
    if (vertical && opts.mode === 'replace') opts = { ...opts, mode: 'new' };
    if (options.end - options.start < 0.2) throw new Error('too-short');
    // Efekty: stejný motor jako AI sestřih. Údery přijdou v čase klipu - zůstanou jen ty ve výběru.
    const { hits, zoom, push, filter, bars, blur, grade, keys } = sanitizeCutFx(opts.look);
    const look = lookForRange({ start: options.start, end: options.end, speed, zoom, push, filter, bars, blur, grade, keys: keysFrom(keys, options.start), hits: hits?.filter((x) => x.at >= options.start && x.at < options.end).map((x) => ({ ...x, at: x.at - options.start })) }, options);
    if (Object.values(look).some((v) => v !== undefined)) options.look = look;
    const thumbsDir = join(app.getPath('userData'), 'thumbs');
    // Momenty nahrávky se posunou na nový začátek (a přepočtou rychlostí); ty mimo výběr zmizí.
    const markers = shiftMarkers(clip.markers, options.start, options.end, speed);
    const events = shiftEvents(clip.events, options.start, options.end, speed);

    // Text přes video: PNG nakreslené oknem (písmo Inter, obrys...) - ffmpeg ho jen položí na obraz.
    const text = opts.text;
    if (text && text.png) {
      const png = text.png instanceof Uint8Array ? text.png : new Uint8Array(text.png as ArrayBuffer);
      const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
      if (!isPng || png.length > 10 * 1024 * 1024) throw new Error('bad text image');
      const position: TextPosition = text.position === 'top' || text.position === 'center' ? text.position : 'bottom';
      const file = join(app.getPath('temp'), `kine-text-${randomUUID()}.png`);
      writeFileSync(file, png);
      options.overlay = { file, position };
    }
    // Překryvy (text / obrázek / GIF kdekoli v obraze): text jako PNG z okna do dočasného
    // souboru, obrázky a GIFy jen ty, které okno vybralo dialogem (žádná cizí cesta).
    const tempFiles: string[] = options.overlay ? [options.overlay.file] : [];
    const rawOverlays = Array.isArray(opts.overlays) ? opts.overlays.slice(0, OVERLAY_MAX) : [];
    const prepared: OverlayItem[] = [];
    for (const item of rawOverlays) {
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'text') {
        if (!item.png) continue;
        const png = item.png instanceof Uint8Array ? item.png : new Uint8Array(item.png as ArrayBuffer);
        const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
        if (!isPng || png.length > 10 * 1024 * 1024) continue;
        const file = join(app.getPath('temp'), `kine-text-${randomUUID()}.png`);
        writeFileSync(file, png);
        tempFiles.push(file);
        prepared.push({ kind: 'image', file, cx: item.cx, cy: item.cy, w: item.w, from: item.from ?? null, to: item.to ?? null });
      } else if (item.kind === 'hide') {
        prepared.push({ kind: 'hide', file: '', hide: item.hide, h: item.h, cx: item.cx, cy: item.cy, w: item.w, from: item.from ?? null, to: item.to ?? null });
      } else if (typeof item.file === 'string' && this.overlayFiles.has(item.file) && existsSync(item.file)) {
        prepared.push({ kind: item.kind === 'gif' ? 'gif' : 'image', file: item.file, cx: item.cx, cy: item.cy, w: item.w, from: item.from ?? null, to: item.to ?? null });
      }
    }
    options.overlays = normalizeOverlays(prepared);
    // Titulky k vypálení: dokument z okna -> soubor ASS v dočasné složce (ffmpeg poběží v ní).
    let subsDir: string | null = null;
    const subsDoc = opts.subtitles ? sanitizeSubtitleDoc(opts.subtitles) : null;
    const burned = subsDoc ? shiftSubtitleDoc(subsDoc, options.start, options.end, speed) : null;
    if (burned && burned.lines.some((l) => l.text.trim() !== '')) {
      if (!(await ffmpegHasFilter('ass'))) throw new Error('this ffmpeg build cannot draw subtitles (libass is missing)');
      subsDir = join(app.getPath('temp'), `kine-subs-${randomUUID()}`);
      mkdirSync(subsDir, { recursive: true });
      const width = vertical ? 1080 : clip.width || 1920;
      const height = vertical ? 1920 : clip.height || 1080;
      writeFileSync(join(subsDir, 'titulky.ass'), buildAss(burned, { width, height, font: subtitleFont() }));
      options.subtitles = { dir: subsDir, file: 'titulky.ass' };
    }
    const cleanupTemp = () => {
      if (subsDir) rmSync(subsDir, { recursive: true, force: true });
      for (const f of tempFiles) {
        try {
          unlinkSync(f);
        } catch {
          // dočasný soubor už není
        }
      }
    };
    try {
      if (opts.mode === 'replace') {
        const tmp = join(dir, `${stem}.upravuje-se${ext}`);
        const result = await trimClip(clip.file, tmp, options, progress);
        // Původní soubor může chvíli držet přehrávač - zkusit víckrát.
        let lastError: Error | null = null;
        for (let i = 0; i < 10; i++) {
          try {
            renameSync(tmp, clip.file);
            lastError = null;
            break;
          } catch (e) {
            lastError = e as Error;
            await new Promise((r) => setTimeout(r, 300));
          }
        }
        if (lastError) {
          try {
            unlinkSync(tmp);
          } catch {
            // nechat být
          }
          throw new Error(`replace failed: ${lastError.message}`);
        }
        // Nový název náhledu - stejný by okno drželo v mezipaměti a ukazovalo starý snímek.
        mkdirSync(thumbsDir, { recursive: true });
        const thumb = join(thumbsDir, `${stem}-${Date.now().toString(36)}.jpg`);
        const thumbOk = await makeThumbnail(clip.file, thumb);
        if (thumbOk && clip.thumb && clip.thumb !== thumb) {
          try {
            unlinkSync(clip.thumb);
          } catch {
            // starý náhled už není
          }
        }
        // Kamera a obraz v obraze jsou teď v obraze - soubory vedle klipu už nejsou potřeba.
        if (options.camera) this.dropCameraFile(clip);
        if (options.pip && clip.pip) rmSync(clip.pip.file, { force: true });
        const updated = this.library.update(id, {
          thumb: thumbOk ? thumb : clip.thumb,
          durationSeconds: result.durationSeconds,
          sizeBytes: result.sizeBytes,
          width: result.width,
          height: result.height,
          audioTracks: result.audioTracks ?? undefined,
          markers,
          events,
          camera: options.camera ? null : clip.camera,
          pip: options.pip ? null : clip.pip,
          subsBurned: options.subtitles ? true : clip.subsBurned,
          // Obsah je jiný než ten na Kine - nahrání začíná znovu.
          upload: null,
        });
        this.releaseUploadFile(id);
        // Titulky: vypálené jsou teď v obraze (dokument by je ukazoval podruhé), nevypálené se posunou.
        if (options.subtitles) this.subs.remove(id);
        else this.subs.transfer(id, id, options.start, options.end, speed);
        log(`klip zkrácen (přepsán): ${clip.file} (${result.durationSeconds.toFixed(1)} s)`);
        return updated!;
      }

      const suffix = vertical ? this.t('clipVerticalSuffix') : this.t('clipEditedSuffix');
      let out = join(dir, `${stem} (${suffix})${ext}`);
      for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} (${suffix} ${n})${ext}`);
      const result = await trimClip(clip.file, out, options, progress);
      mkdirSync(thumbsDir, { recursive: true });
      const thumb = join(thumbsDir, `${basename(out, ext)}.jpg`);
      const thumbOk = await makeThumbnail(out, thumb);
      const created = new Date(new Date(clip.createdAt).getTime() + 1000);
      const newClip: Clip = {
        ...clip,
        id: randomUUID(),
        file: out,
        thumb: thumbOk ? thumb : null,
        title: `${clip.title} (${suffix})`.slice(0, 150),
        createdAt: created.toISOString(),
        durationSeconds: result.durationSeconds,
        sizeBytes: result.sizeBytes,
        width: result.width,
        height: result.height,
        audioTracks: result.audioTracks ?? undefined,
        markers,
        events,
        // Kamera zvlášť je v novém klipu zapečená (původní klip ji má dál zvlášť).
        camera: undefined,
        subsBurned: options.subtitles ? true : clip.subsBurned,
        upload: null,
        uploadOptions: undefined,
      };
      this.library.add(newClip);
      if (!options.subtitles) this.subs.transfer(id, newClip.id, options.start, options.end, speed);
      log(`klip zkrácen (nový): ${out} (${result.durationSeconds.toFixed(1)} s)`);
      return newClip;
    } finally {
      cleanupTemp();
    }
  }

  /** Kamera zvlášť k zapečení (editPlan.CameraBake), když ji klip má a soubor existuje. */
  private cameraBakeFor(clip: Clip): CameraBake | null {
    const cam = clip.camera;
    if (!cam || cam.hidden || !existsSync(cam.file)) return null;
    return { file: cam.file, offsetMs: cam.offsetMs, x: cam.x, y: cam.y, w: cam.w, shape: cam.shape, mirror: cam.mirror, width: cam.width, height: cam.height, frame: this.frameBake(this.settings.get().cameraFrame) };
  }

  /**
   * Vrstvy pro export na výšku podle rozložení z okna: poloha a šířka jako
   * podíl výsledného obrazu 9:16 (kamera i obraz v obraze můžou mít celou
   * šířku). Vrstva, kterou hráč v exportu vypnul (null), nebude. Schovaná
   * vrstva v klipu jde do exportu vrátit - soubor je pořád vedle klipu.
   */
  private socialLayers(clip: Clip, layout: { camera?: SocialLayerPos | null; pip?: SocialLayerPos | null }): { camera: CameraBake | null; pip: PipBake | null } {
    const pos = (raw: SocialLayerPos | null | undefined): SocialLayerPos | null => {
      if (!raw || typeof raw !== 'object') return null;
      const n = (v: unknown, lo: number, hi: number) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : null);
      const x = n(raw.x, 0, 1);
      const y = n(raw.y, 0, 1);
      const w = n(raw.w, 0.05, 1);
      return x === null || y === null || w === null ? null : { x, y, w };
    };
    const camPos = pos(layout.camera);
    const pipPos = pos(layout.pip);
    const cam = clip.camera && existsSync(clip.camera.file) ? clip.camera : null;
    const pip = clip.pip && existsSync(clip.pip.file) ? clip.pip : null;
    return {
      camera: cam && camPos ? { file: cam.file, offsetMs: cam.offsetMs, ...camPos, maxW: 1, shape: cam.shape, mirror: cam.mirror, width: cam.width, height: cam.height, frame: this.frameBake(this.settings.get().cameraFrame) } : null,
      pip: pip && pipPos ? { file: pip.file, offsetMs: pip.offsetMs, ...pipPos, maxW: 1, width: pip.width, height: pip.height, swapped: false, frame: this.frameBake(this.settings.get().pipFrame) } : null,
    };
  }

  /** Obraz v obraze k zapečení (editPlan.PipBake), když ho klip má, není schovaný a soubor existuje. */
  private pipBakeFor(clip: Clip): PipBake | null {
    const pip = clip.pip;
    if (!pip || pip.hidden || !existsSync(pip.file)) return null;
    return { file: pip.file, offsetMs: pip.offsetMs, x: pip.x, y: pip.y, w: pip.w, width: pip.width, height: pip.height, swapped: !!pip.swapped, frame: this.frameBake(this.settings.get().pipFrame) };
  }

  /** Rámeček z nastavení pro ffmpeg: vlastní obrázek (když soubor je), jinak čára; nic = null. */
  private frameBake(style: FrameStyle): FrameBake | null {
    if (style.image && existsSync(style.image)) return { width: style.width, color: style.color, image: style.image };
    return style.width > 0 ? { width: style.width, color: style.color, image: null } : null;
  }

  /** Rámeček pro skládání ve snímací stránce: vlastní obrázek jako data (načtený jednou podle souboru a času změny). */
  private frameImageCache = new Map<string, { key: string; data: Uint8Array | null }>();
  private sceneFrame(style: FrameStyle): SceneFrame | null {
    let image: Uint8Array | null = null;
    let key = '';
    if (style.image) {
      try {
        const st = statSync(style.image);
        key = `${style.image}:${st.mtimeMs}:${st.size}`;
        const cached = this.frameImageCache.get(style.image);
        if (cached && cached.key === key) image = cached.data;
        else if (st.size > 0 && st.size < 8 * 1024 * 1024) {
          image = new Uint8Array(readFileSync(style.image));
          this.frameImageCache.set(style.image, { key, data: image });
        }
      } catch {
        image = null;
      }
    }
    if (!image && !(style.width > 0)) return null;
    return { width: style.width, color: style.color, image, key: image ? key : '' };
  }

  /** Soubor kamery vedle klipu smazat (kamera je už zapečená v obraze). */
  private dropCameraFile(clip: Clip): void {
    if (!clip.camera) return;
    try {
      unlinkSync(clip.camera.file);
    } catch {
      // soubor už není
    }
  }

  /**
   * Kamera nahraná zvlášť ke klipu: soubor od snímání + poloha / velikost / tvar
   * podle nastavení v tu chvíli (dál si ji hráč posouvá v přehrávači).
   */
  private clipCameraFor(camera: { file: string; offsetMs: number; width: number | null; height: number | null } | null | undefined): ClipCamera | undefined {
    if (!camera) return undefined;
    const s = this.settings.get();
    const r = cameraRect(1000, 1000 * 9 / 16, camera.width ?? 1280, camera.height ?? 720, { position: s.clipCameraPosition, size: s.clipCameraSize, shape: s.clipCameraShape, width: s.clipCameraScale, x: s.clipCameraX, y: s.clipCameraY });
    return { file: camera.file, offsetMs: camera.offsetMs, x: r.x / 1000, y: r.y / (1000 * 9 / 16), w: r.w / 1000, shape: s.clipCameraShape, mirror: s.clipCameraMirror, width: camera.width, height: camera.height };
  }

  /** Obraz v obraze nahraný zvlášť ke klipu: soubor + poloha a velikost podle nastavení v tu chvíli. */
  private clipPipFor(pip: { file: string; offsetMs: number; width: number | null; height: number | null } | null | undefined): ClipPip | undefined {
    if (!pip) return undefined;
    const s = this.settings.get();
    return { file: pip.file, offsetMs: pip.offsetMs, x: s.clipPipX, y: s.clipPipY, w: s.clipPipW, width: pip.width, height: pip.height };
  }

  /**
   * Přehrávač: obraz v obraze posunutý / zvětšený, schovaný (vyhozený z klipu)
   * nebo prohozený s hlavním obrazem; kamera schovaná. Uloží se ke klipu,
   * kopie k nahrání se udělá znovu.
   */
  setClipLayers(id: string, patch: { pip?: { x?: unknown; y?: unknown; w?: unknown; hidden?: unknown; swapped?: unknown }; camera?: { hidden?: unknown } }): Clip | null {
    const clip = this.library.get(id);
    if (!clip) return null;
    const f = (v: unknown, fallback: number, min = 0, max = 1) => (v !== undefined && Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Number(v))) : fallback);
    const update: Partial<Clip> = {};
    if (patch?.pip && clip.pip) {
      const p = patch.pip;
      update.pip = {
        ...clip.pip,
        x: f(p.x, clip.pip.x),
        y: f(p.y, clip.pip.y),
        w: f(p.w, clip.pip.w, PIP_WIDTH_MIN, PIP_WIDTH_MAX),
        hidden: typeof p.hidden === 'boolean' ? p.hidden : clip.pip.hidden,
        swapped: typeof p.swapped === 'boolean' ? p.swapped : clip.pip.swapped,
      };
    }
    if (patch?.camera && clip.camera && typeof patch.camera.hidden === 'boolean') update.camera = { ...clip.camera, hidden: patch.camera.hidden };
    if (!update.pip && !update.camera) return clip;
    const state = clip.upload?.state;
    if (state !== 'uploading' && state !== 'queued' && state !== 'paused') this.releaseUploadFile(id);
    return this.library.update(id, update) ?? null;
  }

  /** Přehrávač: kamera zvlášť posunutá / zvětšená (i po uložení klipu) - uloží se ke klipu. */
  setClipCameraLayout(id: string, layout: { x: number; y: number; w: number }): Clip | null {
    const clip = this.library.get(id);
    if (!clip?.camera) return clip ?? null;
    const f = (v: unknown, fallback: number, min = 0, max = 1) => (Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Number(v))) : fallback);
    const camera: ClipCamera = { ...clip.camera, x: f(layout?.x, clip.camera.x), y: f(layout?.y, clip.camera.y), w: f(layout?.w, clip.camera.w, CAMERA_WIDTH_MIN, CAMERA_WIDTH_MAX) };
    // Jiné složení = jiná kopie k nahrání (bakedFileFor ji podle polohy udělá znovu). Rozjeté nahrávání
    // svůj soubor dojede s původní polohou - nemazat mu ho pod rukama.
    const state = clip.upload?.state;
    if (state !== 'uploading' && state !== 'queued' && state !== 'paused') this.releaseUploadFile(id);
    return this.library.update(id, { camera }) ?? null;
  }

  /** Vlastní rámeček kamery / obrazu v obraze: PNG z dialogu do userData/frames (cesta zůstane platná). */
  async pickFrameImage(): Promise<string | null> {
    const result = await dialog.showOpenDialog(this.settingsWindow ?? undefined!, { properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (result.canceled || result.filePaths.length === 0) return null;
    const src = result.filePaths[0];
    const st = statSync(src);
    if (st.size <= 0 || st.size > 8 * 1024 * 1024) throw new Error('too-large');
    const head = readFileSync(src).subarray(0, 8);
    if (head[0] !== 0x89 || head[1] !== 0x50 || head[2] !== 0x4e || head[3] !== 0x47) throw new Error('not-png');
    const dir = join(app.getPath('userData'), 'frames');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `${Date.now().toString(36)}-${safeFilePart(basename(src, extname(src))).slice(0, 40) || 'frame'}.png`);
    writeFileSync(target, readFileSync(src));
    log(`vlastní rámeček: ${basename(target)}`);
    return target;
  }

  /**
   * Obrázek nebo GIF do klipu (překryv v úpravách): dialog, jen obrázky. Cesta se
   * zapamatuje - trimClip pak pustí jen soubory vybrané tudy, ne libovolnou cestu z okna.
   */
  /**
   * Videa z počítače do knihovny (záznam od kamaráda, starší nahrávka, cokoli k sestřihu nebo
   * otitulkování). Soubor se zkopíruje do složky s klipy - originál zůstane, kde byl. MP4 a WebM
   * jdou tak, jak jsou; ostatní (MOV, MKV, AVI) se přebalí do MP4, a když to nejde, převedou.
   */
  private importing = false;
  /** Jen pro zkoušku celé appky (KINE_TEST): soubory místo dialogu, ať jde vyzkoušet i tlačítko v okně. */
  testImportPaths: string[] | null = null;
  async importVideos(): Promise<{ added: Clip[]; failed: string[]; noSpace: string[] }> {
    if (this.importing) return { added: [], failed: [], noSpace: [] };
    const forced = TEST_MODE ? this.testImportPaths : null;
    const result = forced
      ? { canceled: false, filePaths: forced }
      : await dialog.showOpenDialog(this.settingsWindow ?? undefined!, {
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: this.t('importFilter'), extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi'] }],
        });
    if (result.canceled || result.filePaths.length === 0) return { added: [], failed: [], noSpace: [] };
    this.importing = true;
    const dir = this.settings.clipsDir();
    mkdirSync(dir, { recursive: true });
    const thumbsDir = join(app.getPath('userData'), 'thumbs');
    mkdirSync(thumbsDir, { recursive: true });
    const files = result.filePaths.slice(0, 50);
    const sessionId = randomUUID();
    const added: Clip[] = [];
    const failed: string[] = [];
    // Strop místa na klipy: video, které by se nevešlo, se nepřidá - jinak by kvůli němu úklid
    // smazal starší klipy ze hry, a to by hráč nečekal.
    const noSpace: string[] = [];
    const limitGb = this.settings.get().storageLimitGb;
    let used = limitGb ? this.library.listAll().reduce((sum, c) => sum + (c.sizeBytes > 0 ? c.sizeBytes : 0), 0) : 0;
    try {
      for (let i = 0; i < files.length; i++) {
        const src = files[i];
        const name = basename(src);
        this.broadcast('clips:importProgress', { index: i + 1, total: files.length, name });
        let out = '';
        try {
          if (limitGb && used + statSync(src).size > limitGb * GB) {
            noSpace.push(name);
            log(`import: ${name} se nevejde do stropu ${limitGb} GB`);
            continue;
          }
          const info = await probe(src);
          if (!info.durationSeconds || !info.width || !info.height) throw new Error('not a video');
          const ext = extname(src).toLowerCase();
          // Co appka přehraje, jde tak, jak je; ostatní se přebalí nebo převede (HEVC z telefonu, zvuk AC-3, otočený obraz).
          const how = importPlan(ext, info);
          const now = new Date(Date.now() + i);
          const stem = `${clipFileBase(now, null)} ${safeFilePart(basename(src, extname(src)), 60) || 'video'}`;
          const outExt = how === 'copy' ? ext : '.mp4';
          out = join(dir, `${stem}${outExt}`);
          for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} ${n}${outExt}`);
          if (how === 'copy') await copyFile(src, out);
          else {
            const base = ['-loglevel', 'error', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a?'];
            const tail = ['-movflags', '+faststart', out];
            const full = [...base, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', ...tail];
            // Převod trvá zhruba tak dlouho jako video samo; hodinu na soubor, víc ne.
            const convert = () => runFfmpeg(full, 3600000, { low: true });
            if (how === 'transcode') await convert();
            // Nejdřív jen přebalit (rychlé, beze ztráty); když obsah do MP4 nejde, převést.
            else await runFfmpeg([...base, '-c:v', 'copy', ...(how === 'audio' ? ['-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'copy']), ...tail], 600000, { low: true }).catch(convert);
          }
          const done = await probe(out).catch(() => info);
          const thumb = join(thumbsDir, `${basename(out, outExt)}.jpg`);
          const thumbOk = await makeThumbnail(out, thumb, Math.min(1, (done.durationSeconds ?? 1) / 2));
          const clip: Clip = {
            id: randomUUID(),
            file: out,
            thumb: thumbOk ? thumb : null,
            title: basename(src, extname(src)).replace(/\s+/g, ' ').trim().slice(0, 150) || name,
            game: null,
            createdAt: now.toISOString(),
            durationSeconds: done.durationSeconds ?? info.durationSeconds,
            sizeBytes: statSync(out).size,
            width: done.width ?? info.width,
            height: done.height ?? info.height,
            sessionId,
            upload: null,
          };
          this.library.add(clip);
          added.push(clip);
          used += clip.sizeBytes;
          log(`import: ${name} -> ${basename(out)} (${clip.durationSeconds.toFixed(1)} s, ${how})`);
        } catch (e) {
          failed.push(name);
          // Nedodělaný soubor po nepovedeném převodu ve složce s klipy nezůstane.
          if (out) rmSync(out, { force: true });
          log(`import: ${name} se nepovedl (${String((e as Error).message).split('\n').pop()?.slice(0, 200)})`);
        }
      }
    } finally {
      this.importing = false;
    }
    // Co se nepovedlo, jde s výsledkem (ne zprávou o průběhu - ta může do okna dorazit až po něm).
    return { added, failed, noSpace };
  }

  async pickOverlayImage(): Promise<{ file: string; kind: 'image' | 'gif'; name: string; url: string } | null> {
    const result = await dialog.showOpenDialog(this.settingsWindow ?? undefined!, {
      properties: ['openFile'],
      filters: [{ name: this.t('overlayPickFilter'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const file = result.filePaths[0];
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      return null;
    }
    // Překryv jde do ffmpeg jako další vstup - obří soubor by úpravu zbytečně protáhl.
    if (size <= 0 || size > 60 * 1024 * 1024) throw new Error('too-large');
    const kind = /\.gif$/i.test(file) ? 'gif' : 'image';
    this.overlayFiles.add(file);
    return { file, kind, name: basename(file), url: pathToFileURL(file).href };
  }

  /** GIFy z Kine (Giphy přes server Kine) pro překryvy; prázdný dotaz = trendy. */
  searchGifs(query: unknown, offset: unknown): Promise<GifHit[]> {
    return this.kineApi.searchGifs(typeof query === 'string' ? query : '', Number(offset) || 0);
  }

  /**
   * Vybraný GIF z hledání: stáhne se do userData/overlays (jen z giphy.com,
   * do 15 MB) a pustí se do překryvů stejně jako soubor z dialogu (overlayFiles).
   * Soubory se nepamatují navždy - při startu zůstane posledních 40.
   */
  async pickGif(gif: unknown): Promise<{ file: string; kind: 'gif'; name: string; url: string } | null> {
    const g = gif as Partial<GifHit> | null;
    const src = typeof g?.full?.url === 'string' ? g.full.url : '';
    const id = typeof g?.id === 'string' ? g.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : '';
    if (!id || !/^https:\/\/([a-z0-9-]+\.)*giphy\.com\//i.test(src)) throw new Error('bad gif');
    const dir = join(app.getPath('userData'), 'overlays');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `giphy-${id}.gif`);
    if (!existsSync(file)) {
      const res = await net.fetch(src, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok || !res.body) throw new Error(`gif ${res.status}`);
      const length = Number(res.headers.get('content-length') || 0);
      if (length > 15 * 1024 * 1024) throw new Error('too-large');
      // Čte se po kusech se stropem - server bez Content-Length by jinak mohl poslat cokoli.
      const parts: Buffer[] = [];
      let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 15 * 1024 * 1024) {
          await reader.cancel().catch(() => undefined);
          throw new Error('too-large');
        }
        parts.push(Buffer.from(value));
      }
      const buffer = Buffer.concat(parts);
      // GIF začíná "GIF8" - cokoli jiného (HTML s chybou) do klipu nepatří.
      if (buffer.length < 6 || buffer.toString('latin1', 0, 4) !== 'GIF8') throw new Error('bad gif');
      writeFileSync(file, buffer);
      this.pruneOverlayDir(dir, 40);
    }
    this.overlayFiles.add(file);
    const title = typeof g?.title === 'string' && g.title.trim() ? g.title.trim().slice(0, 60) : `GIF ${id}`;
    return { file, kind: 'gif', name: title, url: pathToFileURL(file).href };
  }

  /** Stažené GIFy: nechat jen posledních `keep` (podle času změny). */
  private pruneOverlayDir(dir: string, keep: number): void {
    try {
      const files = readdirSync(dir)
        .filter((n) => n.endsWith('.gif'))
        .map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      for (const f of files.slice(keep)) rmSync(join(dir, f.n), { force: true });
    } catch {
      // úklid není důležitý
    }
  }

  /**
   * Nahraný klip na Discord přes webhook z nastavení: jedna zpráva s názvem
   * a odkazem (Discord si z odkazu na Kine udělá náhled sám).
   */
  /**
   * Klip na Discord (webhook z nastavení): nahraný klip jako odkaz na Kine,
   * nenahraný rovnou jako soubor - když se vejde do limitu Discordu
   * (DISCORD_FILE_MAX_BYTES). Větší se musí nejdřív nahrát na Kine.
   */
  async shareToDiscord(id: string): Promise<void> {
    const clip = this.library.get(id);
    const webhook = this.settings.get().discordWebhook;
    if (!clip) throw new Error('not found');
    if (!webhook) throw new Error('no webhook');
    if (clip.upload?.state === 'done') {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `**${clip.title}**\n${clip.upload.url}` }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      log(`klip poslán na Discord: ${clip.title}`);
      return;
    }
    // Kamera zvlášť / víc stop: na Discord jde kopie tak, jak by šla na Kine (kamera v obraze, smíchaný zvuk).
    const baked = await this.bakedFileFor(clip);
    await this.shareFileToDiscord(baked.file, clip.title, baked.file !== clip.file);
  }

  /** Soubor (klip do limitu, GIF) přímo do kanálu na Discordu přes webhook. */
  async shareFileToDiscord(file: string, title: string, fromCache = false): Promise<void> {
    const webhook = this.settings.get().discordWebhook;
    if (!webhook) throw new Error('no webhook');
    // Jen soubory ze složky s klipy (okno nesmí poslat cokoli z disku) - nebo kopie z upload-cache (bakedFileFor).
    // Přes path.relative a skutečnou cestu, ne podle začátku textu ("…\Kine\..\Dokumenty" začíná stejně).
    const allowed = this.inClipsDir(file) || (fromCache && isPathInside(file, [this.uploadCacheDir()]));
    if (!allowed || !existsSync(file)) throw new Error('not found');
    const size = statSync(file).size;
    if (size > DISCORD_FILE_MAX_BYTES) throw new Error('too-large');
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ content: title ? `**${title}**` : '' }));
    form.append('files[0]', new Blob([readFileSync(file)], { type: mimeFor(file) }), basename(file));
    const res = await fetch(webhook, { method: 'POST', body: form, signal: AbortSignal.timeout(120000) });
    if (res.status === 413) throw new Error('too-large');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    log(`soubor poslán na Discord: ${basename(file)} (${Math.round(size / 1024)} kB)`);
  }

  /**
   * Sestřih: vybrané klipy (od nejstaršího) za sebou do jednoho nového
   * klipu vedle nich (mp4). Průběh chodí oknům jako "clips:trimProgress"
   * s id "merge". Původní klipy zůstávají.
   */
  async mergeSelected(ids: string[]): Promise<Clip> {
    const clips = ids
      .map((id) => this.library.get(id))
      .filter((c): c is Clip => !!c)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (clips.length < 2) throw new Error('too-few');
    if (clips.length > 30) throw new Error('too-many');
    const dir = this.settings.clipsDir();
    mkdirSync(dir, { recursive: true });
    const games = [...new Set(clips.map((c) => c.game).filter((g): g is string => !!g))];
    const game = games.length === 1 ? games[0] : null;
    const now = new Date();
    const word = this.t('montageWord');
    const baseTitle = defaultClipTitle(now, game, word);
    const stem = `${clipFileBase(now, game)} ${safeFilePart(word)}`;
    let out = join(dir, `${stem}.mp4`);
    for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} ${n}.mp4`);
    const progress = (percent: number) => this.broadcast('clips:trimProgress', { id: 'merge', percent });
    // Klipy s kamerou zvlášť jdou do sestřihu s kamerou v obraze.
    const inputs: { file: string; durationSeconds: number }[] = [];
    for (const c of clips) inputs.push({ file: (await this.bakedFileFor(c).catch(() => ({ file: c.file }))).file, durationSeconds: c.durationSeconds });
    const result = await mergeClips(inputs, out, progress);
    const thumbsDir = join(app.getPath('userData'), 'thumbs');
    mkdirSync(thumbsDir, { recursive: true });
    const thumb = join(thumbsDir, `${basename(out, '.mp4')}.jpg`);
    const thumbOk = await makeThumbnail(out, thumb);
    const clip: Clip = {
      id: randomUUID(),
      file: out,
      thumb: thumbOk ? thumb : null,
      title: `${baseTitle} · ${this.t('montageCount', { count: clips.length })}`.slice(0, 150),
      game,
      createdAt: now.toISOString(),
      durationSeconds: result.durationSeconds,
      sizeBytes: result.sizeBytes,
      width: result.width,
      height: result.height,
      sessionId: clips[clips.length - 1].sessionId,
      upload: null,
    };
    this.library.add(clip);
    log(`sestřih ${clips.length} klipů: ${out} (${result.durationSeconds.toFixed(1)} s)`);
    return clip;
  }

  /** Vybraný výstup pro zvuk hry (id WASAPI), jen když se zvuk hry nebere ze vstupu; jinak null = výchozí. */
  private chosenOutput(): string | null {
    const s = this.settings.get();
    return s.systemAudio && !s.systemAudioDevice && s.systemAudioOutput ? s.systemAudioOutput : null;
  }

  /**
   * Výstupy Windows (sluchátka, reproduktory…) pro výběr zvuku hry. Pomocník
   * (PowerShell) se ptá nejvýš jednou za 20 s; souběžné dotazy čekají na jeden.
   */
  private async listAudioOutputs(force: boolean): Promise<AudioOutputDevice[]> {
    if (!NativeLoopback.supported()) return [];
    const fresh = Date.now() - this.audioOutputs.at < 20000;
    if (fresh && !force) return this.audioOutputs.list;
    if (!this.audioOutputs.job) {
      this.audioOutputs.job = NativeLoopback.listOutputs(app.getPath('userData'))
        .then((list) => {
          if (list) {
            this.audioOutputs.list = list;
            this.audioOutputs.at = Date.now();
            log(`výstupy zvuku: ${list.map((d) => `${d.name}${d.isDefault ? ' (výchozí)' : ''}`).join(', ') || 'žádné'}`);
          }
          return this.audioOutputs.list;
        })
        .finally(() => {
          this.audioOutputs.job = null;
        });
    }
    return this.audioOutputs.job;
  }

  /** Klipy z knihovny z podobné doby (±20 min) - nabídka dalšího úhlu z vlastních klipů. */
  private nearbyClips(id: string): { id: string; title: string; createdAt: string; durationSeconds: number; thumb: string | null }[] {
    const base = this.library.get(id);
    if (!base) return [];
    const at = Date.parse(base.createdAt);
    return this.library
      .list()
      .filter((c) => c.id !== id && !c.deletedAt && Math.abs(Date.parse(c.createdAt) - at) <= 20 * 60 * 1000)
      .sort((a, b) => Math.abs(Date.parse(a.createdAt) - at) - Math.abs(Date.parse(b.createdAt) - at))
      .slice(0, 20)
      .map((c) => ({ id: c.id, title: c.title, createdAt: c.createdAt, durationSeconds: c.durationSeconds, thumb: c.thumb }));
  }

  /**
   * Víc úhlů -> nový klip vedle původního: úseky podle střihů, zvuk z jednoho
   * úhlu. Soubory jen ty, které appka pustila (knihovna, dialog, Kine).
   * Průběh jako ostatní úpravy ("clips:trimProgress", id "angles").
   */
  async exportAngles(id: string, raw: AngleProject): Promise<Clip> {
    const base = this.library.get(id);
    if (!base) throw new Error('not found');
    const list = Array.isArray(raw?.angles) ? raw.angles.slice(0, ANGLES_MAX) : [];
    if (list.length < 2) throw new Error('too-few');
    if (list[0].file !== base.file) throw new Error('first-angle');
    const angles: AngleInput[] = list.map((a, i) => {
      if (!this.angles.allowed(a.file)) throw new Error('not-allowed');
      const num = (v: unknown, d: number | null) => (Number.isFinite(Number(v)) ? Number(v) : d);
      return {
        file: a.file,
        title: String(a.title ?? '').slice(0, 150),
        offset: i === 0 ? 0 : Math.max(-3600, Math.min(3600, num(a.offset, 0)!)),
        durationSeconds: Math.max(0, num(a.durationSeconds, 0)!),
        width: num(a.width, null),
        height: num(a.height, null),
        fps: num(a.fps, null),
        hasAudio: a.hasAudio === true,
        own: a.own === true,
        owner: a.owner && typeof a.owner.id === 'string' && typeof a.owner.username === 'string' ? { id: a.owner.id, username: a.owner.username.slice(0, 40) } : null,
      };
    });
    const range = defaultRange(angles);
    const start = Math.max(0, Math.min(angles[0].durationSeconds, Number.isFinite(Number(raw.start)) ? Number(raw.start) : range.start));
    const end = Math.max(start, Math.min(angles[0].durationSeconds, Number.isFinite(Number(raw.end)) ? Number(raw.end) : range.end));
    if (end - start < 1) throw new Error('too-short');
    const project: AngleProject = { angles, start, end, cuts: [], audioAngle: Number.isInteger(raw.audioAngle) && raw.audioAngle >= 0 && raw.audioAngle < angles.length ? raw.audioAngle : 0 };
    project.cuts = normalizeCuts(Array.isArray(raw.cuts) ? raw.cuts : [], project);
    const dir = dirname(base.file);
    const stem = `${basename(base.file, extname(base.file))} ${safeFilePart(this.t('anglesWord'))}`;
    let out = join(dir, `${stem}.mp4`);
    for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} ${n}.mp4`);
    const plan = angleExportArgs(project, out);
    const progress = (percent: number) => this.broadcast('clips:trimProgress', { id: 'angles', percent });
    await runFfmpeg(plan.args.slice(1), Math.max(120000, plan.outputSeconds * 20000), { totalSeconds: plan.outputSeconds, progress });
    const info = await probe(out);
    const thumbsDir = join(app.getPath('userData'), 'thumbs');
    mkdirSync(thumbsDir, { recursive: true });
    const thumb = join(thumbsDir, `${basename(out, '.mp4')}.jpg`);
    const thumbOk = await makeThumbnail(out, thumb);
    const clip: Clip = {
      id: randomUUID(),
      file: out,
      thumb: thumbOk ? thumb : null,
      title: `${base.title} · ${this.t('anglesCount', { count: angles.length })}`.slice(0, 150),
      game: base.game,
      createdAt: new Date().toISOString(),
      durationSeconds: info.durationSeconds ?? plan.outputSeconds,
      sizeBytes: statSync(out).size,
      width: info.width,
      height: info.height,
      sessionId: base.sessionId,
      upload: null,
      angles: angles.map((a) => ({ title: a.title, own: a.own, owner: a.owner ?? null })),
    };
    this.library.add(clip);
    log(`víc úhlů: ${out} (${angles.length} úhly, ${plan.segments.length} úseků, ${plan.outputSeconds.toFixed(1)} s)`);
    return clip;
  }

  /**
   * GIF z úseku klipu (nejvýš GIF_MAX_SECONDS s) - soubor vedle klipu,
   * do knihovny nepatří (jsou v ní jen videa). Vrací cestu k souboru.
   */
  async gifFromClip(id: string, range: { start: number; end: number }): Promise<{ file: string; sizeBytes: number; lengthSeconds: number }> {
    const clip = this.library.get(id);
    if (!clip) throw new Error('clip not found');
    const start = Math.max(0, Number(range.start) || 0);
    const total = clip.durationSeconds > 0 ? clip.durationSeconds : Infinity;
    const end = Math.min(total, Number(range.end) || total);
    if (!Number.isFinite(end)) throw new Error('unknown length');
    if (end - start < 0.2) throw new Error('too-short');
    if (end - start > GIF_MAX_SECONDS + 0.05) throw new Error('gif-too-long');
    const dir = dirname(clip.file);
    const stem = basename(clip.file, extname(clip.file));
    let out = join(dir, `${stem}.gif`);
    for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} ${n}.gif`);
    const progress = (percent: number) => this.broadcast('clips:trimProgress', { id, percent });
    const source = clip.camera || clip.pip ? (await this.bakedFileFor(clip).catch(() => ({ file: clip.file }))).file : clip.file;
    const result = await makeGif(source, out, { start, end }, progress);
    log(`GIF z klipu: ${out} (${result.lengthSeconds.toFixed(1)} s, ${Math.round(result.sizeBytes / 1024)} kB)`);
    return result;
  }

  /**
   * Export na sítě (YouTube, TikTok, Shorts, Reels): nové video do složky
   * Export vedle klipů (do knihovny nepatří - jako GIF), s vodoznakem Kine
   * a závěrečnou kartou, když je hráč nevypne. Obrázky vodoznaku a karty
   * kreslí okno (písmo appky, @jméno, barva) - sem chodí jako PNG.
   * Průběh chodí oknům jako "clips:trimProgress" s id "social:<klip>".
   */
  async exportSocialClip(id: string, req: SocialExportIpcRequest): Promise<{ file: string; sizeBytes: number; seconds: number; width: number; height: number }> {
    const clip = this.library.get(id);
    if (!clip) throw new Error('clip not found');
    if (!req || typeof req !== 'object') throw new Error('bad request');
    const target: SocialTarget = req.target === 'vertical' ? 'vertical' : 'youtube';
    const crop = req.crop === 'left' || req.crop === 'center' || req.crop === 'right' ? req.crop : 'blur';
    const total = clip.durationSeconds > 0 ? clip.durationSeconds : Infinity;
    const start = Math.max(0, Number(req.start) || 0);
    const end = Math.min(total, Number(req.end) || total);
    if (!Number.isFinite(end)) throw new Error('unknown length');
    if (end - start < 0.5) throw new Error('too-short');
    const temp: string[] = [];
    const pngFile = (data: Uint8Array | ArrayBuffer | undefined): string | null => {
      if (!data) return null;
      const png = data instanceof Uint8Array ? data : new Uint8Array(data);
      const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
      if (!isPng || png.length > 20 * 1024 * 1024) throw new Error('bad image');
      const file = join(app.getPath('temp'), `kine-social-${randomUUID()}.png`);
      writeFileSync(file, png);
      temp.push(file);
      return file;
    };
    try {
      const wmFile = req.watermark ? pngFile(req.watermark.png) : null;
      const corner: SocialCorner = req.watermark && SOCIAL_CORNERS.includes(req.watermark.corner as SocialCorner) ? (req.watermark.corner as SocialCorner) : defaultSocialCorner(target);
      const outroFile = req.outro ? pngFile(req.outro.png) : null;
      const dir = join(this.settings.clipsDir(), 'Export');
      mkdirSync(dir, { recursive: true });
      const stem = basename(clip.file, extname(clip.file));
      const label = target === 'vertical' ? 'TikTok' : 'YouTube';
      let out = join(dir, `${stem} (${label}).mp4`);
      for (let n = 2; existsSync(out); n++) out = join(dir, `${stem} (${label} ${n}).mp4`);
      const progress = (percent: number) => this.broadcast('clips:trimProgress', { id: `social:${id}`, percent });
      const cropPos = target === 'vertical' && crop !== 'blur' && req.cropPos !== null && req.cropPos !== undefined && Number.isFinite(Number(req.cropPos)) ? Math.min(1, Math.max(0, Number(req.cropPos))) : null;
      // Na výšku s vlastním rozložením: čistý záznam hry a kamera / obraz v obraze položené tam, kam je hráč dal.
      // Jinak se kamera nahraná zvlášť zapeče do obrazu klipu (jako u GIFu a nahrání na Kine).
      const layers = target === 'vertical' && req.layout && typeof req.layout === 'object' ? this.socialLayers(clip, req.layout) : null;
      const source = layers ? clip.file : clip.camera || clip.pip ? (await this.bakedFileFor(clip).catch(() => ({ file: clip.file }))).file : clip.file;
      const result = await exportSocial(source, out, { start, end, target, crop, cropPos, camera: layers?.camera ?? null, pip: layers?.pip ?? null, watermark: wmFile ? { file: wmFile, corner } : null, outro: outroFile ? { file: outroFile } : null }, progress);
      log(`export na sítě (${label}${wmFile ? ', vodoznak' : ''}${outroFile ? ', závěrečná karta' : ''}): ${out} (${result.seconds.toFixed(1)} s, ${result.width}x${result.height}, ${Math.round(result.sizeBytes / 1024 / 1024)} MB)`);
      return result;
    } finally {
      for (const f of temp) {
        try {
          unlinkSync(f);
        } catch {
          // dočasný soubor už není
        }
      }
    }
  }

  /**
   * Náhled klipu ze snímku v čase `atSeconds` (tlačítko v přehrávači). Nový
   * soubor s jiným názvem, ať okno neukazuje starý z mezipaměti; starý se smaže.
   */
  async setThumbnailFrame(id: string, atSeconds: number): Promise<Clip | null> {
    const clip = this.library.get(id);
    if (!clip) throw new Error('clip not found');
    const at = Math.max(0, Math.min(Number(atSeconds) || 0, Math.max(0, clip.durationSeconds - 0.1)));
    const thumbsDir = join(app.getPath('userData'), 'thumbs');
    mkdirSync(thumbsDir, { recursive: true });
    const stem = basename(clip.file, extname(clip.file));
    const thumb = join(thumbsDir, `${safeFilePart(stem)}-${Date.now().toString(36)}.jpg`);
    const ok = await makeThumbnail(clip.file, thumb, at);
    if (!ok) throw new Error('thumbnail failed');
    if (clip.thumb && clip.thumb !== thumb) {
      try {
        unlinkSync(clip.thumb);
      } catch {
        // starý náhled už není
      }
    }
    log(`náhled klipu ze snímku ${at.toFixed(1)} s: ${thumb}`);
    return this.library.update(id, { thumb });
  }

  /** Ukázat soubor ve složce - jen soubory ve složce s klipy (nic jiného okno nesmí otvírat). */
  revealFile(file: string): void {
    const target = String(file ?? '');
    if (!this.inClipsDir(target) || !existsSync(target)) return;
    shell.showItemInFolder(target);
  }

  // ---- IPC ---------------------------------------------------------------------

  private registerIpc(): void {
    // Zprávy bere hlavní proces jen od stránek appky (hlavní rámec, načtený ze souboru,
    // relace appky). Web Kine v okně nemá preload a zprávy posílat neumí - tohle je
    // druhá pojistka, kdyby se do okna appky dostalo něco cizího.
    const trusted = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => {
      try {
        if (e.sender.session !== session.defaultSession || !isAppPageUrl(e.sender.getURL())) return false;
      } catch {
        return false;
      }
      try {
        const frame = e.senderFrame;
        // Vložený rámec ne (stránky appky žádné nemají); hlavní rámec musí být stránka appky.
        return !frame || (frame.parent === null && isAppPageUrl(frame.url));
      } catch {
        // Rámec mezitím zanikl (okno se zavírá) - stránka okna je ověřená výš.
        return true;
      }
    };
    const deniedLogged = new Set<string>();
    const denied = (channel: string): void => {
      if (deniedLogged.has(channel)) return;
      deniedLogged.add(channel);
      log(`IPC ${channel}: zpráva odjinud než ze stránky appky - zahozena`);
    };
    const ipc = {
      handle: (channel: string, listener: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void =>
        ipcMain.handle(channel, (e, ...args) => {
          if (!trusted(e)) {
            denied(channel);
            throw new Error('forbidden');
          }
          return listener(e, ...args);
        }),
      on: (channel: string, listener: (e: Electron.IpcMainEvent, ...args: any[]) => void): void => {
        ipcMain.on(channel, (e, ...args) => {
          if (!trusted(e)) return denied(channel);
          listener(e, ...args);
        });
      },
    };
    const isCaptureSender = (e: Electron.IpcMainEvent) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      return !!win && win.webContents.getURL().endsWith('capture.html');
    };
    ipc.on('capture:chunk', (e, generation: number, data: ArrayBuffer, kind: 'av' | 'mic' | 'cam' | 'pip' | 'chat' = 'av') => {
      if (isCaptureSender(e)) this.capture.handleChunk(generation, data, kind === 'mic' ? 'mic' : kind === 'cam' ? 'cam' : kind === 'pip' ? 'pip' : kind === 'chat' ? 'chat' : 'av');
    });
    ipc.on('capture:liveChunk', (e, generation: number, data: ArrayBuffer) => {
      if (isCaptureSender(e)) this.live.handleChunk(generation, data);
    });
    ipc.handle('live:start', (_e, opts: { title?: unknown; quality?: unknown }) => this.startLive(opts ?? {}));
    ipc.handle('live:stop', () => this.stopLive());
    ipc.handle('live:openPage', () => this.openLivePage());
    ipc.handle('live:openChat', () => this.openLiveChat());
    ipc.handle('live:publishRecording', (_e, opts: { title?: unknown; visibility?: unknown }) => this.publishLiveRecording(opts ?? {}));
    ipc.handle('live:dismissEnded', () => this.live.dismissEnded());
    ipc.handle('live:downloadRecording', () => this.downloadLiveRecording());
    ipc.handle('live:discardRecording', () => this.discardLiveRecording());
    ipc.handle('live:openRecording', () => this.openLiveRecording());
    ipc.handle('live:afterStream', () => this.liveAfterStream());
    ipc.handle('live:setAfterStream', (_e, value: unknown) => this.setLiveAfterStream(value));
    ipc.handle('live:setThumbnail', (_e, bytes: unknown) => this.setLiveThumbnail(bytes));
    ipc.handle('live:removeThumbnail', () => this.removeLiveThumbnail());
    ipc.handle('live:brb', (_e, on?: unknown) => this.toggleLiveBrb(typeof on === 'boolean' ? on : undefined));
    ipc.handle('live:muteMic', (_e, muted: unknown) => this.setLiveMicMuted(Boolean(muted)));
    ipc.handle('live:hidePip', (_e, hidden: unknown) => this.setLivePipHidden(Boolean(hidden)));
    ipc.handle('live:quickWindow', () => this.openQuickWindow());
    ipc.handle('live:panelWindow', (_e, id: unknown) => this.openPanelWindow(id));
    ipc.handle('app:usage', () => this.resourceUsage());
    ipc.handle('notice:dismiss', (_e, id: unknown) => this.dismissNotice(String(id ?? '')));
    ipc.on('capture:event', (e, event: CaptureEvent) => {
      if (isCaptureSender(e)) this.capture.handleEvent(event);
    });
    // Hlasové povely: mikrofon (16 kHz) ze snímací stránky do procesu s modelem.
    ipc.on('voice:audio', (e, data: ArrayBuffer | Uint8Array, wall: number) => {
      if (isCaptureSender(e)) this.voice.feed(data, wall);
    });
    // Vlastní hlasové povely: kontrola fráze a učení ze tří nahrávek (16 kHz z okna Nastavení).
    ipc.handle('voice:check', (_e, text: unknown) => {
      const r = this.voice.candidates(String(text ?? '').slice(0, 80));
      return { ok: r.candidates.length > 0 && !r.tooShort, tooShort: r.tooShort, empty: r.candidates.length === 0 };
    });
    ipc.handle('voice:enroll', (_e, text: unknown, takes: unknown) => {
      const list = Array.isArray(takes) ? takes : [];
      const audio = list
        .slice(0, 5)
        .map((t) => (t instanceof Float32Array ? t : t instanceof ArrayBuffer ? new Float32Array(t) : ArrayBuffer.isView(t) && t.byteLength % 4 === 0 ? new Float32Array(t.buffer.slice(t.byteOffset, t.byteOffset + t.byteLength)) : null))
        .filter((t): t is Float32Array => !!t && t.length <= 16000 * 6);
      return this.voice.enroll(String(text ?? '').slice(0, 80), audio);
    });
    // Zvuk hry přímo z Windows (pomocník s WASAPI loopbackem, jako OBS) - jen pro snímací stránku.
    const fromCapture = (sender: Electron.WebContents) => {
      const win = BrowserWindow.fromWebContents(sender);
      return !!win && win.webContents.getURL().endsWith('capture.html');
    };
    ipc.handle('loopback:start', (e) => {
      if (!fromCapture(e.sender)) return { ok: false, error: 'sender' };
      this.loopback ??= new NativeLoopback(app.getPath('userData'));
      // Vybraný výstup (Nastavení -> Zvuk); bez něj výchozí výstup.
      // S hlasovým chatem zvlášť se zvuk hry bere bez procesu chatu (pomocník ho vynechá).
      return this.loopback.start(e.sender, { device: this.chosenOutput(), split: !this.chatSplitBroken && wantChatAudio(this.settings.get(), this.chatRunning) });
    });
    // Výstupy Windows pro výběr "odkud brát zvuk hry" (okno Nastavení).
    ipc.handle('audio:outputs', (_e, force: unknown) => this.listAudioOutputs(force === true));
    ipc.handle('loopback-chat:start', (e) => {
      if (!fromCapture(e.sender)) return { ok: false, error: 'sender' };
      this.chatLoopback ??= new NativeLoopback(app.getPath('userData'), 'chat');
      this.chatLoopback.onGaveUp = (why) => {
        if (!this.chatSplitBroken) this.dropChatSplit(why);
      };
      // Výstup, který nahrává zvuk hry, chat přeskočí (jinak by tam byl dvakrát).
      return this.chatLoopback.start(e.sender, { exclude: this.chosenOutput(), split: !this.chatSplitBroken }).then((r) => {
        // Chat zvlášť nejde: zvuk hry ho nesmí vynechávat, jinak by nebyl v klipu vůbec. Znovu a postaru.
        if (!r.ok && r.error !== 'stopped' && !this.chatSplitBroken) this.dropChatSplit(r.error);
        return r;
      });
    });
    ipc.on('loopback-chat:stop', (e) => {
      if (fromCapture(e.sender)) this.chatLoopback?.stop();
    });
    ipc.on('loopback:stop', (e) => {
      if (fromCapture(e.sender)) this.loopback?.stop();
    });
    ipc.handle('capture:sources', async (e) => {
      if (!fromCapture(e.sender)) return [];
      const sources = await this.screenSources();
      const picked = await this.startingSource();
      const list = sources.map((x) => ({ id: x.id, name: x.name, display_id: x.display_id, preferred: x.id === picked?.source.id }));
      // Aplikace (okno) se snímá starší cestou taky - přidá se do seznamu jako ta vybraná.
      if (picked && picked.kind === 'window') list.unshift({ id: picked.source.id, name: picked.source.name, display_id: '', preferred: true });
      return list;
    });
    ipc.on('capture:preview', (e, data: ArrayBuffer | Uint8Array, info: { kind?: unknown; width?: unknown; height?: unknown }) => {
      if (!fromCapture(e.sender) || !info || typeof info !== 'object') return;
      const kind = info.kind === 'live' || info.kind === 'record' ? info.kind : 'screen';
      this.capture.handlePreview(data, { kind, width: Number(info.width) || 0, height: Number(info.height) || 0 });
    });
    ipc.handle('capture:listSources', () => this.listCaptureSources());
    ipc.handle('preview:want', (_e, want: unknown) => this.setPreviewWant(want));
    ipc.handle('live:scene', (_e, id: unknown) => this.setLiveScene(id));

    ipc.handle('settings:get', () => this.settings.get());
    ipc.handle('settings:update', (_e, patch: Partial<Settings>) => {
      // Složku s klipy mění jen dialog (clips:pickDir) - z okna se nebere: kontroly cest
      // (otevřít, ukázat, poslat na Discord) stojí právě na ní.
      const clean: Partial<Settings> = patch && typeof patch === 'object' ? { ...patch } : {};
      delete clean.clipsDir;
      return this.settings.update(clean);
    });
    ipc.handle('status:get', () => this.status());
    ipc.handle('platform', () => process.platform);

    ipc.handle('clips:list', () => this.library.listAll());
    ipc.handle('clips:restore', (_e, id: string) => {
      const clip = this.library.restore(String(id));
      // Nahraný klip, který Kine ještě zpracovává: zase čekat na "hotovo" (jinak karta visí na procentech).
      if (clip?.upload?.state === 'done' && clip.upload.ready === false) this.uploader.watchReady(clip.id, clip.upload.videoId, clip.upload.url);
      return clip;
    });
    // Jen do koše. Klip, který už v koši je, tu zůstane - dvojklik na ikonku koše ho nesmí smazat nadobro.
    ipc.handle('clips:trash', (_e, id: string) => {
      const clip = this.library.get(String(id));
      if (clip && !clip.deletedAt) this.library.remove(clip.id);
    });
    ipc.handle('clips:emptyTrash', () => this.library.emptyTrash());
    ipc.handle('storage:info', () => this.storageInfo());
    ipc.handle('clips:delete', (_e, id: string) => this.library.remove(id));
    ipc.handle('clips:rename', (_e, id: string, title: string) => this.library.update(id, { title: String(title).trim().slice(0, 150) || this.t('clipDefaultName') }));
    ipc.handle('clips:setGame', (_e, id: string, game: string | null) => {
      const name = typeof game === 'string' ? game.trim().slice(0, 80) : '';
      return this.library.update(id, { game: name || null });
    });
    ipc.handle('clips:open', (_e, id: string) => {
      const clip = this.library.get(String(id));
      if (!clip) return '';
      // Systém soubor "spustí" podle přípony - jen video ze složky s klipy, nic jiného.
      if (!CLIP_VIDEO_EXT.test(clip.file) || !this.inClipsDir(clip.file)) {
        log(`otevření klipu odmítnuto (není video ve složce s klipy): ${clip.file}`);
        return 'not-allowed';
      }
      return shell.openPath(clip.file);
    });
    ipc.handle('clips:reveal', (_e, id: string) => {
      const clip = this.library.get(String(id));
      if (clip && this.inClipsDir(clip.file)) shell.showItemInFolder(clip.file);
    });
    // „Odkaz“ u klipu, který se právě nahrává: zkopírovat, až bude nahraný.
    ipc.handle('clips:copyLinkWhenDone', (_e, id: unknown) => {
      const clip = this.library.get(String(id));
      if (!clip) return false;
      if (clip.upload?.state === 'done') {
        clipboard.writeText(clip.upload.url);
        return true;
      }
      this.copyLinkOnDone.add(clip.id);
      return false;
    });
    // Lidi pro spolupráci (vzájemný odběr) - okno nahrání si je načte, když je přihlášený.
    ipc.handle('kine:collabCandidates', async () => {
      if (!this.auth.current()) return [];
      try {
        return (await this.kineApi.collabCandidates?.()) ?? [];
      } catch (e) {
        log(`spolupráce: seznam lidí nejde načíst: ${(e as Error).message}`);
        return [];
      }
    });
    ipc.handle('clips:upload', (_e, requests: unknown) => {
      // Hráč klikl Nahrát (knihovna, přehrávač, "Nahrát hned"): jede hned, i když se zrovna hraje.
      this.uploader.enqueue(sanitizeUploadRequests(requests, this.settings.get()), { now: true });
      this.pushStatus();
    });
    // Zrušit nahrávání / zkusit znovu od začátku (karta klipu, přehrávač).
    ipc.handle('clips:cancelUpload', (_e, id: unknown) => {
      if (typeof id !== 'string') return false;
      const ok = this.uploader.cancel(id);
      this.pushStatus();
      return ok;
    });
    ipc.handle('clips:restartUpload', (_e, id: unknown) => {
      if (typeof id !== 'string') return false;
      const ok = this.uploader.restart(id);
      this.pushStatus();
      return ok;
    });
    ipc.handle('clips:openOnKine', (_e, id: string) => this.openClipOnKine(id));
    ipc.handle('clips:openDir', () => shell.openPath(this.settings.clipsDir()));
    ipc.handle('clips:pickDir', async () => {
      const result = await dialog.showOpenDialog(this.settingsWindow ?? undefined!, {
        properties: ['openDirectory', 'createDirectory'],
        defaultPath: this.settings.clipsDir(),
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      this.settings.update({ clipsDir: result.filePaths[0] });
      return result.filePaths[0];
    });
    ipc.handle('clips:clipNow', () => this.onClipHotkey());
    ipc.handle('clips:trim', (_e, id: string, opts: TrimIpcRequest) => this.trimClip(id, opts));
    ipc.handle('clips:pickOverlayImage', () => this.pickOverlayImage());
    ipc.handle('clips:import', () => this.importVideos());
    ipc.handle('wizard:testClip', () => this.testClip());
    ipc.handle('wizard:discardTest', (_e, id: unknown) => {
      if (typeof id === 'string') this.discardTestClip(id);
    });
    // Titulky: rozpoznávání řeči běží v počítači (src/main/speech.ts), nic se nikam neposílá.
    ipc.handle('speech:status', () => this.speech.status());
    ipc.handle('speech:download', async () => {
      try {
        await this.speech.ensureModels((percent) => this.broadcast('speech:progress', { percent }));
      } catch {
        // důvod je ve stavu (status().error) a v logu
      }
      this.broadcast('speech:progress', { percent: 100 });
      return this.speech.status();
    });
    ipc.handle('speech:cancelDownload', () => this.speech.cancelDownload());
    ipc.handle('subs:get', (_e, id: unknown) => (typeof id === 'string' ? this.subs.get(id) : null));
    ipc.handle('subs:save', (_e, id: unknown, doc: unknown) => (typeof id === 'string' && this.library.get(id) ? this.subs.save(id, doc) : null));
    ipc.handle('subs:remove', (_e, id: unknown) => {
      if (typeof id === 'string') this.subs.remove(id);
    });
    ipc.handle('subs:generate', (_e, id: unknown, opts: unknown) => this.generateSubtitles(String(id ?? ''), opts));
    ipc.handle('subs:generatePro', (_e, id: unknown) => this.generateSubtitlesPro(String(id ?? '')));
    ipc.handle('subs:cancel', () => {
      // Zavřené okno AI sestřihu: zastavit i Kine AI Pro (další kousky už se neposílají - stojí minuty).
      this.aiProAbort?.abort();
      this.speech.cancel();
    });
    // AI sestřih: plán střihů z přepisu (bez AI / vlastní AI), render v počítači.
    ipc.handle('ai:plan', (_e, ids: unknown, opts: unknown) => this.aiPlan(Array.isArray(ids) ? ids.map(String) : [], opts));
    ipc.handle('ai:preview', (_e, ids: unknown) => this.aiPreview(Array.isArray(ids) ? ids.map(String) : []));
    ipc.handle('ai:render', async (_e, plan: unknown, opts: unknown) => {
      const clip = await this.aiRender(plan, opts);
      this.learnAiTaste(opts, plan);
      return clip;
    });
    ipc.handle('ai:renderShorts', (_e, plan: unknown, opts: unknown) => this.aiRenderShorts(plan, opts));
    ipc.handle('ai:pickMusic', () => this.aiPickMusic());
    ipc.handle('ai:cloudMusicList', () => this.aiCloudMusicList());
    ipc.handle('ai:cloudMusicUpload', (_e, file: unknown) => this.aiCloudMusicUpload(file));
    ipc.handle('ai:cloudMusicUse', (_e, id: unknown) => this.aiCloudMusicUse(id));
    ipc.handle('ai:cloudMusicDelete', (_e, id: unknown) => this.aiCloudMusicDelete(id));
    ipc.handle('ai:drafts', () => this.aiDrafts.list());
    ipc.handle('ai:draftGet', (_e, id: unknown) => this.aiDrafts.get(id));
    ipc.handle('ai:draftSave', (_e, draft: unknown) => {
      const ok = this.aiDrafts.save(draft);
      this.broadcast('ai:draftsChanged', this.aiDrafts.list());
      return ok;
    });
    ipc.handle('ai:draftRemove', (_e, id: unknown) => {
      this.aiDrafts.remove(id);
      this.broadcast('ai:draftsChanged', this.aiDrafts.list());
    });
    ipc.handle('ai:musicInfo', (_e, music: unknown) => this.aiMusicBeats(music));
    ipc.handle('ai:sfxFile', (_e, kind: unknown) => this.aiSfxFile(kind));
    ipc.handle('ai:pickInsert', (_e, kind: unknown) => this.aiPickInsert(kind));
    ipc.handle('ai:makeInsert', (_e, req: unknown) => this.aiMakeInsert(req));
    ipc.handle('ai:beatSnap', (_e, plan: unknown) => this.aiBeatSnap(plan));
    ipc.handle('ai:keyStatus', () => this.aiKeyStatus());
    ipc.handle('ai:kineState', () => this.aiKineInfo());
    ipc.handle('ai:kineConsent', (_e, patch: unknown) => this.aiKineConsent(patch));
    ipc.handle('ai:kineDelete', () => this.aiKineDelete());
    // Vzorek se chystá a nahrává na pozadí - okno na něj nečeká.
    ipc.handle('ai:feedback', (_e, feedback: unknown) => {
      void this.aiFeedback(feedback);
    });
    ipc.handle('ai:openPrivacy', () => {
      // Zásady jsou veřejná stránka webu Kine - v prohlížeči hráče (appka mluví jen s oficiálním Kine).
      void shell.openExternal(`${this.settings.get().siteUrl.replace(/\/+$/, '')}/privacy`);
    });
    ipc.handle('ai:setKey', (_e, key: unknown, provider: unknown) => this.setAiKey(typeof key === 'string' ? key : null, provider));
    ipc.handle('ai:models', (_e, provider: unknown, url: unknown) => this.aiModels(provider, url));
    ipc.handle('voices:list', () => this.subs.voiceList());
    ipc.handle('voices:delete', (_e, id: unknown) => {
      if (typeof id === 'string') this.subs.deleteVoice(id);
      else this.subs.deleteAllVoices();
      return this.subs.voiceList();
    });
    ipc.handle('gifs:search', (_e, query: unknown, offset: unknown) => this.searchGifs(query, offset));
    ipc.handle('gifs:pick', (_e, gif: unknown) => this.pickGif(gif));
    ipc.handle('clips:peaks', (_e, id: unknown) => (typeof id === 'string' ? this.clipPeaks(id) : []));
    ipc.handle('clips:setCamera', (_e, id: unknown, layout: unknown) => (typeof id === 'string' ? this.setClipCameraLayout(id, (layout ?? {}) as { x: number; y: number; w: number }) : null));
    // Obraz v obraze a kamera v přehrávači: poloha, schovat (vyhodit z klipu), prohodit s hlavním obrazem.
    ipc.handle('clips:setLayers', (_e, id: unknown, patch: unknown) => (typeof id === 'string' && patch && typeof patch === 'object' ? this.setClipLayers(id, patch as Parameters<KineApp['setClipLayers']>[1]) : null));
    // Vlastní rámeček (PNG s průhledností): zkopíruje se k appce, ať nezmizí s původním souborem.
    ipc.handle('frames:pick', () => this.pickFrameImage());
    ipc.handle('app:copy', (_e, text: string) => clipboard.writeText(String(text ?? '')));
    ipc.handle('clips:discord', (_e, id: string) => this.shareToDiscord(id));
    ipc.handle('clips:discordFile', (_e, file: string, title: string) => this.shareFileToDiscord(String(file ?? ''), String(title ?? '')));
    ipc.handle('clips:favorite', (_e, id: string, favorite: boolean) => this.library.update(id, { favorite: Boolean(favorite) }));
    ipc.handle('clips:merge', (_e, ids: string[]) => this.mergeSelected(Array.isArray(ids) ? ids.map(String) : []));
    // Víc úhlů (Úpravy -> Víc úhlů): úhly ze souboru / z knihovny / z Kine, sladění, export.
    ipc.handle('angles:fromClip', (_e, id: unknown) => {
      const clip = this.library.get(String(id));
      if (!clip) throw new Error('not found');
      return this.angles.info(clip.file, { title: clip.title, own: true });
    });
    ipc.handle('angles:pickFile', async () => {
      // Zkouška (bez dialogu): soubor z proměnné prostředí.
      const testFile = TEST_MODE ? process.env.KINE_TEST_ANGLE_FILE : undefined;
      let file = testFile ?? null;
      if (!file) {
        const win = this.settingsWindow && !this.settingsWindow.isDestroyed() ? this.settingsWindow : undefined;
        const res = await (win ? dialog.showOpenDialog(win, angleDialog(this.t('anglesPickTitle'))) : dialog.showOpenDialog(angleDialog(this.t('anglesPickTitle'))));
        if (res.canceled || !res.filePaths[0]) return null;
        file = res.filePaths[0];
      }
      this.angles.allowPicked(file);
      return this.angles.info(file, { title: basename(file, extname(file)), own: false });
    });
    ipc.handle('angles:fromKine', (_e, link: unknown) => this.angles.fromKine(String(link ?? '')));
    ipc.handle('angles:sync', (_e, base: AngleInfo, other: AngleInfo) => this.angles.sync(base, other));
    ipc.handle('angles:nearby', (_e, id: unknown) => this.nearbyClips(String(id)));
    ipc.handle('angles:export', (_e, id: unknown, project: AngleProject) => this.exportAngles(String(id), project));
    ipc.handle('clips:gif', (_e, id: string, range: { start: number; end: number }) => this.gifFromClip(id, range ?? { start: 0, end: 0 }));
    ipc.handle('clips:revealFile', (_e, file: string) => this.revealFile(file));
    ipc.handle('clips:exportSocial', (_e, id: string, req: SocialExportIpcRequest) => this.exportSocialClip(String(id), req));
    // Zmenšování klipů (Klipy -> úložiště): odhad, spuštění, zrušení, zavření hlášení.
    const level = (value: unknown): CompressLevel => (COMPRESS_LEVELS.includes(value as CompressLevel) ? (value as CompressLevel) : 'medium');
    ipc.handle('clips:compressSummary', (_e, value: unknown) => {
      const { count, bytes, estimatedBytes, savingBytes } = compressSummary(this.library.list(), level(value));
      return { count, bytes, estimatedBytes, savingBytes };
    });
    ipc.handle('clips:compress', (_e, value: unknown, ids: unknown) =>
      this.compressor.start(level(value), Array.isArray(ids) ? ids.map(String) : undefined)
    );
    ipc.handle('clips:compressCancel', () => this.compressor.cancel());
    ipc.handle('clips:compressDismiss', () => this.compressor.dismiss());
    ipc.handle('player:current', (_e, id: unknown) => {
      this.playerClipId = typeof id === 'string' && id ? id : null;
    });
    ipc.handle('clips:thumbFrame', (_e, id: string, atSeconds: number) => this.setThumbnailFrame(String(id), Number(atSeconds)));
    // Tažení karty klipu ven z okna: systémové drag & drop se souborem (Discord, prohlížeč, Průzkumník).
    ipc.on('clips:dragStart', (e, id: string) => {
      const clip = this.library.get(String(id));
      if (!clip || !existsSync(clip.file)) return;
      let icon = this.appIcon();
      try {
        if (clip.thumb && existsSync(clip.thumb)) {
          const img = nativeImage.createFromPath(clip.thumb);
          if (!img.isEmpty()) icon = img.resize({ width: 128 });
        }
      } catch {
        // zůstane ikona appky
      }
      try {
        e.sender.startDrag({ file: clip.file, icon });
      } catch (err) {
        log(`tažení klipu: ${(err as Error).message}`);
      }
    });
    ipc.handle('capture:pause', () => this.togglePause());
    ipc.handle('audio:levels', () => this.capture.levels);
    // Okno nastavení ukazuje měřáky - ať jsou plynulé (jinak se hladiny posílají jednou za sekundu).
    ipc.handle('audio:watch', (_e, fast: boolean) => this.capture.setMetersFast(Boolean(fast)));
    ipc.handle('capture:record', () => this.toggleRecording());

    ipc.handle('auth:loginBrowser', async (_e, opts?: { signup?: unknown }) => {
      this.browserLoginWaiting = true;
      this.broadcast('auth:waiting', true);
      try {
        await this.auth.loginViaBrowser({ signup: opts?.signup === true });
      } finally {
        this.browserLoginWaiting = false;
        this.broadcast('auth:waiting', false);
      }
    });
    ipc.handle('auth:cancelBrowser', () => this.auth.cancelBrowserLogin());
    // Vlastní přezdívka (@jméno) - vrací klíč chyby, nebo null.
    ipc.handle('auth:setUsername', async (_e, name: unknown) => {
      const error = await this.auth.setUsername(String(name ?? ''));
      this.pushStatus();
      return error;
    });
    ipc.handle('auth:logout', async () => {
      await this.auth.logout();
      await this.clearWebLogin();
    });
    ipc.handle('auth:refresh', () => this.auth.refresh());

    ipc.handle('games:listProcesses', () => this.games.listProcesses());
    ipc.handle('games:current', () => this.games.current());
    ipc.handle('games:names', () => {
      const names = new Set<string>();
      for (const c of this.library.list()) if (c.game) names.add(c.game);
      for (const name of Object.values(this.settings.get().customGames)) names.add(name);
      const current = this.games.current();
      if (current) names.add(current.name);
      for (const name of Object.values(KNOWN_GAMES)) names.add(name);
      return [...names].sort((a, b) => a.localeCompare(b));
    });
    ipc.handle('games:add', async (_e, exe: string, name: string) => {
      const key = String(exe).trim().toLowerCase();
      if (!key) return;
      this.settings.update({ customGames: { ...this.settings.get().customGames, [key]: String(name).trim() || key } });
      await this.games.refresh();
    });
    ipc.handle('games:remove', async (_e, exe: string) => {
      const games = { ...this.settings.get().customGames };
      delete games[String(exe).toLowerCase()];
      this.settings.update({ customGames: games });
      await this.games.refresh();
    });

    ipc.handle('displays:list', (): DisplayInfo[] => {
      const primary = screen.getPrimaryDisplay().id;
      return screen.getAllDisplays().map((d, i) => ({
        id: String(d.id),
        label: this.displayLabel(d, i),
        width: d.size.width,
        height: d.size.height,
        primary: d.id === primary,
      }));
    });
    ipc.handle('health:check', () => this.healthCheck());
    ipc.handle('hotkey:elevatedInstall', async () => {
      const result = (await this.elevated?.install()) ?? { ok: false as const, reason: 'unsupported' as const };
      if (result.ok) this.dismissNotice('hotkey-elevated-offer');
      return result;
    });
    ipc.handle('hotkey:elevatedRemove', async () => (await this.elevated?.remove()) ?? { ok: false as const, reason: 'unsupported' as const });
    ipc.handle('hotkey:available', (_e, hotkey: string) => this.hotkeys.available(String(hotkey)));

    ipc.handle('review:clips', (_e, sessionId: string) => this.library.bySession(sessionId));
    ipc.handle('review:done', (_e, requests: unknown) => {
      const list = sanitizeUploadRequests(requests, this.settings.get());
      if (list.length > 0) this.uploader.enqueue(list);
      this.reviewWindow?.close();
      this.pushStatus();
    });

    ipc.handle('app:checkUpdate', () => checkForUpdates());
    ipc.handle('app:installUpdate', () => this.installUpdate());
    ipc.handle('app:downloadUpdate', () => downloadUpdateNow());
    ipc.handle('app:openLogs', () => shell.openPath(logDir()));
    // Zvuk hry nejde: "Zkusit znovu" (snímání se rozjede znovu) a Zvuk ve Windows (zařízení, Stereo Mix, výhradní režim).
    ipc.handle('capture:restart', async () => {
      if (this.capture.recordingInfo() || this.finishingRecording || this.live.active()) return 'busy';
      await this.capture.restartIfOn();
      return 'ok';
    });
    ipc.handle('app:openSoundSettings', () => {
      if (process.platform !== 'win32') return;
      try {
        spawn('control', ['mmsys.cpl', 'sounds'], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
      } catch {
        void shell.openExternal('ms-settings:sound');
      }
    });
    // Náhradní celá obrazovka přehrávače: okno, ze kterého přišla žádost, přes celou obrazovku.
    ipc.handle('window:fullscreen', (e, on: unknown) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) win.setFullScreen(on === true);
    });
    // Ikona celé obrazovky ve videu (vpravo dole) dá přes celou obrazovku holé video a prohlížeč
    // si to kliknutí "spotřebuje" - scénu se šipkami (player.ts) proto zapne tohle, jako by
    // kliknul uživatel (executeJavaScript s gestem). Pevný kód, žádná data z okna.
    ipc.handle('player:stageFullscreen', async (e) => {
      if (e.sender.isDestroyed()) return;
      await e.sender
        .executeJavaScript('window.__kinePlayerStageFullscreen ? window.__kinePlayerStageFullscreen() : false', true)
        .catch(() => undefined);
    });
    // Zabezpečení Windows: Smart App Control / Historie ochrany (jen tyhle dvě stránky -
    // windowsdefender:// umí i věci jako restart počítače, nic jiného se odsud neotevře).
    ipc.handle('app:openWindowsSecurity', (_e, page: unknown) => {
      if (process.platform !== 'win32') return;
      const url = page === 'smartapp' ? 'windowsdefender://smartapp/' : page === 'history' ? 'windowsdefender://history' : null;
      if (url) void shell.openExternal(url).catch((e) => log(`Zabezpečení Windows nejde otevřít: ${(e as Error).message}`));
    });
    ipc.handle('app:copyDiagnostics', async () => {
      await clipboard.writeText(await this.diagnostics());
      return true;
    });
    ipc.handle('app:openExternal', (_e, url: string) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    });
    ipc.handle('app:openKine', (_e, path: string) => this.openKine(typeof path === 'string' ? path : ''));
    ipc.handle('kineView:show', (_e, bounds: { x: number; y: number; width: number; height: number }) => {
      if (bounds && typeof bounds.width === 'number') this.showKineView(bounds);
    });
    ipc.handle('kineView:hide', () => this.hideKineView());
    ipc.handle('kineView:reload', () => this.reloadKineView());
    // Barva Kine (5x klik na logo): uloží se v appce a - když je hráč
    // přihlášený - i na jeho účet, ať ji má stejnou na webu.
    ipc.handle('brand:set', async (_e, color: string | null) => {
      const clean = typeof color === 'string' && hexToRgbTriplet(color) ? color.trim() : '';
      this.settings.update({ brandColor: clean });
      await this.auth.setBrandColor(clean || null);
    });
    // Stránky nemají přístup k protokolu - chyby přehrávače a podobně sem.
    ipc.handle('app:log', (_e, message: string) => log(`[okno] ${String(message).slice(0, 500)}`));
    ipc.handle('app:quit', () => this.quit());
    ipc.handle('capture:toggle', () => this.onToggleHotkey());
  }

  /**
   * Odkazy kine://…: "link" dokončí přihlášení přes prohlížeč,
   * "open?tab=clips" / "clips" otevře klipy, "settings" nastavení -
   * i z webu Kine běžícího v okně appky.
   */
  async handleDeepLink(url: string): Promise<void> {
    try {
      const handled = await this.auth.handleDeepLink(url);
      if (handled) {
        this.openSettings('account');
        return;
      }
      const parsed = new URL(url);
      const target = (parsed.hostname || parsed.pathname.replace(/^\/+/, '')).toLowerCase();
      const tab = parsed.searchParams.get('tab') ?? (target === 'open' ? 'clips' : target);
      // "about" (O appce) je od 0.10.8 oddíl záložky Appka - okno ho tam přesměruje samo.
      if (['clips', 'live', 'settings', 'games', 'upload', 'account', 'app', 'about'].includes(tab)) this.openSettings(tab);
      else if (target === 'kine') this.openKine(parsed.searchParams.get('path') ?? '');
    } catch (e) {
      const message = (e as Error).message;
      log(`kine:// odkaz: ${message}`);
      // Odkaz na přihlášení, o které appka nežádala (starý odkaz, cizí stránka) nebo rozbitý
      // odkaz: jen do protokolu - okno s chybou by si jinak mohla vyvolat jakákoli stránka.
      if (message === 'bad-state' || e instanceof TypeError) return;
      dialog.showErrorBox(PRODUCT, message);
    }
  }

  private quitting = false;

  /**
   * Je klid na samočinnou instalaci aktualizace? Ne během hry, vysílání,
   * nahrávání zápasu ani ukládání, a ne když má hráč zrovna okno appky
   * v ruce (instalace appku zavře a znovu spustí).
   */
  canAutoInstall(): boolean {
    if (this.quitting || TEST_MODE) return false;
    if (this.games.current() || this.live.active() || this.capture.recordingInfo() || this.finishingRecording) return false;
    // Hráč se právě přihlašuje přes prohlížeč (okno appky není vpředu, vypadalo by to jako klid):
    // restart by přihlášení zahodil - přesně tak zůstal po aktualizaci odhlášený.
    if (this.auth.loginPending()) return false;
    const win = this.settingsWindow;
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return false;
    return true;
  }

  /**
   * "Aktualizovat" (O appce, lišta): stažená verze se nainstaluje hned a
   * appka se sama znovu spustí. Během vysílání a nahrávání zápasu ne (o
   * vysílání by hráč přišel) - okno řekne, ať je nejdřív ukončí.
   */
  async installUpdate(): Promise<'ok' | 'busy' | 'not-ready'> {
    if (this.live.active() || this.capture.recordingInfo() || this.finishingRecording) return 'busy';
    if (updateProgress().phase !== 'ready') return 'not-ready';
    if (this.quitting) return 'ok';
    this.quitting = true;
    log('konec kvůli aktualizaci');
    const started = await installUpdateNow(async () => {
      this.helper?.stop();
      this.elevated?.stop();
      this.loopback?.stop();
      this.chatLoopback?.stop();
      this.compressor.cancel();
      this.uploader.stopWaiting();
      await Promise.race([this.gameEvents.stop(), new Promise((r) => setTimeout(r, 2000))]).catch(() => undefined);
      await Promise.race([this.stopCapture('quit'), new Promise((r) => setTimeout(r, 6000))]).catch(() => undefined);
      this.toast.destroy();
    }, (version) => {
      // Vlastní okénko navíc přes okno instalátoru; v omezeném režimu PowerShellu (Smart App Control) se nezkouší.
      if (process.platform !== 'win32' || this.helper?.isBlocked()) return false;
      const st = this.settings.get();
      return showUpdateSplash(app.getPath('userData'), { title: this.t('updateSplashTitle', { app: PRODUCT_NAMES[VARIANT] }), text: this.t('updateSplashText', { version }), color: /^#[0-9a-f]{6}$/i.test(st.brandColor) ? st.brandColor : '#00c9a7', exe: process.execPath, resultFile: installerResultFile(VARIANT) });
    });
    // Instalace se nerozjela: okénko "Aktualizuje se" (jestli se ukázalo) zavřít hned.
    if (started !== 'started') closeUpdateSplash(app.getPath('userData'));
    if (started === 'not-ready') {
      this.quitting = false;
      return 'not-ready';
    }
    if (started === 'failed') {
      // Snímání a pomocník už stojí - čistý restart do stávající verze (aktualizace se zkusí znovu příště).
      app.relaunch();
      app.exit(0);
      return 'ok';
    }
    // Pojistka: instalátor už běží - kdyby se appka sama nezavřela, zavřít ji (jinak by instalátor čekal).
    setTimeout(() => app.exit(0), 8000);
    return 'ok';
  }

  quit(): void {
    // Druhé "Ukončit" (lišta, okno) během ukončování nic nespouští znovu.
    if (this.quitting) return;
    this.quitting = true;
    log('konec');
    this.helper?.stop();
    this.elevated?.stop();
    this.loopback?.stop();
    this.chatLoopback?.stop();
    this.compressor.cancel();
    this.uploader.stopWaiting();
    void this.gameEvents.stop();
    // Rozjetá (nebo právě ukládaná) nahrávka se před koncem uloží (dlouhá může chvíli trvat - proto delší strop).
    const recording = !!this.capture.recordingInfo() || !!this.finishingRecording;
    // Vysílání se ukončí pořádně (Cloudflare uzavře záznam hned, ne až po minutě ticha).
    void this.live
      .stop('quit')
      .catch(() => undefined)
      .then(() => this.stopCapture('quit'))
      .finally(() => {
        this.toast.destroy();
        app.exit(0);
      });
    setTimeout(() => app.exit(0), recording ? 5 * 60 * 1000 : 6000);
  }
}

const kine = new KineApp();

app.on('second-instance', (_e, argv) => {
  const link = argv.find((a) => a.startsWith('kine://'));
  if (link) void kine.handleDeepLink(link);
  // Druhé spuštění "po startu Windows" (--hidden): appka už běží, okno se kvůli tomu neotvírá.
  else if (argv.includes('--hidden')) return;
  else kine.openSettings(kine.settings?.get().appMode === 'full' && kine.settings.get().onboarded ? 'kine' : undefined);
});

app.on('open-url', (e, url) => {
  e.preventDefault();
  void kine.handleDeepLink(url);
});

app.on('window-all-closed', () => {
  // Appka žije v liště - zavření okna ji neukončí.
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  kine.voice?.stop();
  kine.speech?.stop();
  kine.helper?.stop();
  kine.loopback?.stop();
  kine.chatLoopback?.stop();
});

// Zkouška bez zvukové karty (Xvfb): Chromium podstrčí falešný mikrofon s tónem,
// ať se dá ověřit míchání zvuku, měřáky a že klip zvuk opravdu má.
if (!app.isPackaged && process.env.KINE_TEST_FAKE_AUDIO) app.commandLine.appendSwitch('use-fake-device-for-media-stream');
// Zkouška hlasových povelů: falešný mikrofon přehrává nahrávku s povely (dokola).
if (!app.isPackaged && process.env.KINE_TEST_VOICE) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.KINE_TEST_VOICE);
}
// Linux s Waylandem: snímání obrazovky jde přes PipeWire (portál) - bez téhle volby by Chromium nenašlo žádnou obrazovku.
// GlobalShortcutsPortal: na Waylandu fungují zkratky jen přes portál systému (KDE Plasma 6, GNOME 48+, Hyprland);
// jinde (X11) volba nic nemění.
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer,GlobalShortcutsPortal');

void app.whenReady().then(async () => {
  // Druhé spuštění: nic nerozjíždět, jen skončit (první instance dostala "second-instance").
  if (!PRIMARY) return app.quit();
  if (process.platform === 'darwin') app.dock?.hide();
  try {
    await kine.start();
  } catch (e) {
    log(`start selhal: ${(e as Error).stack ?? (e as Error).message}`);
    dialog.showErrorBox(PRODUCT, `The app could not start: ${(e as Error).message}`);
    app.exit(1);
  }
});

export type { KineApp };
