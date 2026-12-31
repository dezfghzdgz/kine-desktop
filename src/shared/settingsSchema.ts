import { VIDEO_ENGINES } from './nativeVideo';
import { sanitizeTaste } from './aiTaste';
import { DEFAULT_SUB_STYLE, sanitizeSubStyle, subAnimOf } from './subtitles';
import { SPEECH_LANGUAGES } from './speech';
import { aiInstructionsOf, aiTargetOf } from './aiEdit';
import { aiProviderOf, sanitizeAiRef } from './aiProviders';
import { aiStyleOf } from './aiEffects';
import { aiWordsTextOf } from './aiWords';
import { type FrameStyle, AUDIO_QUALITIES, CATEGORY_KEYS, GLASS_BACKDROPS, LANGS, LAUNCH_CAPTURE, LIVE_CAMERA_POSITIONS, LIVE_CAMERA_SHAPES, LIVE_CAMERA_SIZES, LOOKS, LOOK_CORNERS, LOOK_SIZES, STORAGE_LIMITS_GB, VISIBILITIES, type Settings } from './types';
import { isHotkey } from './hotkeys';
import { LIVE_QUALITIES, liveBitrate } from './live';
import { defaultScenes, sanitizeScenes, sanitizeSourceRef, sceneIdOrFirst } from './scenes';
import { VOICE_SENSITIVITIES } from './voice';
import { sanitizeVoiceCustom } from './voiceCustom';

/**
 * Výchozí nastavení a jeho očištění po načtení ze souboru.
 *
 * Soubor nastavení edituje i člověk (a starší verze appky), takže se
 * nevěří ničemu: každá hodnota se zkontroluje a co nesedí, nahradí
 * výchozí. Díky tomu appka po chybě v souboru nespadne, jen se vrátí
 * k rozumným hodnotám.
 */
export const DEFAULT_SETTINGS: Settings = {
  version: 3,
  lang: 'en',
  appMode: 'clipper',
  appModeChosen: false,
  clipHotkey: 'F8',
  toggleHotkey: 'Ctrl+F9',
  recordHotkey: 'Ctrl+F8',
  liveQuality: '720p30',
  liveTitle: '',
  liveDescription: '',
  liveCategory: 'catGaming',
  liveBitrateKbps: 0,
  liveGameAudio: true,
  liveMic: true,
  liveOpenPage: false,
  liveChatOnTop: false,
  look: 'classic',
  glassBackdrop: 'brand',
  glassStrength: 55,
  glassWindow: false,
  lookFollow: false,
  lookMotion: false,
  lookText: 'm',
  lookCorners: 'normal',
  lookCards: 'm',
  lookCalm: false,
  liveCamera: false,
  liveCameraDevice: '',
  liveCameraPosition: 'bottom-right',
  liveCameraSize: 'medium',
  liveCameraShape: 'rounded',
  liveCameraMirror: true,
  liveBrbText: '',
  liveBrbHotkey: '',
  liveBrbMuteMic: true,
  liveScenes: defaultScenes(),
  liveSceneId: 'game',
  liveSceneHotkey: '',
  liveCompat: false,
  launchCapture: 'auto',
  clipSound: true,
  storageLimitGb: 0,
  batterySaver: true,
  idleSaver: true,
  clipSeconds: 30,
  clipCooldownSeconds: 3,
  maxHeight: 1080,
  fps: 60,
  codec: 'auto',
  videoMbps: 20,
  audioQuality: 'high',
  systemAudio: true,
  systemAudioDevice: '',
  systemAudioOutput: '',
  systemAudioOutputName: '',
  microphoneDevice: '',
  systemGain: 1,
  micGain: 1,
  separateMicTrack: true,
  audioOffsetMs: 0,
  // Kamera v klipech jen na přání - jinak se kamera vůbec nezapíná (soukromí, kontrolka kamery).
  clipCamera: false,
  clipCameraDevice: '',
  clipCameraPosition: 'bottom-right',
  clipCameraSize: 'small',
  clipCameraShape: 'rounded',
  clipCameraMirror: true,
  cameraFallback: true,
  elevatedHotkeysOffered: false,
  clipFolders: true,
  clipCameraScale: null,
  clipCameraX: null,
  clipCameraY: null,
  clipCameraSeparate: false,
  // Mikrofon od začátku - hráč nemá co nastavovat, klip má i jeho hlas.
  microphone: true,
  displayId: '',
  captureWindow: null,
  detection: 'games',
  recordMode: 'clips',
  detectFullscreen: true,
  customGames: {},
  afterGame: 'review',
  visibility: 'private',
  videoLanguage: 'en',
  startWithSystem: true,
  remindBufferOff: true,
  speechLanguage: 'auto',
  subsFunny: true,
  speechAccurate: false,
  subsStyle: { ...DEFAULT_SUB_STYLE },
  aiProvider: 'local',
  aiProviderChosen: false,
  aiInstructions: '',
  aiWords: '',
  aiOwnProvider: 'openai',
  aiOwnUrl: '',
  aiOwnModel: '',
  aiOwnFrames: true,
  aiOwnWatch: null,
  aiOwnSecond: null,
  aiOwnFallback: null,
  aiTargetSeconds: 60,
  aiSubtitles: true,
  aiSubsAnim: 'pop',
  aiStyle: 'auto',
  aiOutput: 'one',
  aiShortsFrame: 'blur',
  aiLearn: true,
  aiTaste: null,
  aiMusicLibrary: [],
  aiDraft: null,
  uiMode: 'simple',
  desktopShortcut: true,
  toast: true,
  autoUpdate: true,
  clipsDir: '',
  siteUrl: 'https://kine-lac.vercel.app',
  onboarded: false,
  brandColor: '',
  autoClips: 'multi',
  gsiToken: '',
  discordWebhook: '',
  performance: 'balanced',
  videoEngine: 'auto',
  lastVersion: '',
  clipsSort: 'newest',
  uploadAsk: true,
  uploadHashtags: '',
  uploadCategory: 'catGaming',
  uploadThumbnail: true,
  voiceCommands: false,
  voiceSensitivity: 'normal',
  voiceCustom: [],
  liveQuickPanel: false,
  chatAudio: true,
  voiceMuteCommand: true,
  cameraFrame: { width: 2, color: '#ffffff', image: '' },
  clipPip: false,
  clipPipSource: null,
  clipPipX: 0.02,
  clipPipY: 0.03,
  clipPipW: 0.3,
  livePip: true,
  pipFrame: { width: 2, color: '#ffffff', image: '' },
};

export const CLIP_SECONDS_OPTIONS = [15, 30, 60, 90, 120] as const;
export const CLIP_SECONDS_MIN = 5;
export const CLIP_SECONDS_MAX = 300;
/** Nabízené pauzy mezi klipy (s); 0 = vypnuto (každý stisk = klip). */
export const CLIP_COOLDOWNS = [0, 2, 3, 5, 10, 15] as const;

/**
 * Málo místa na disku s klipy: pod 3 GB appka upozorní (plný disk je nejčastější důvod,
 * proč klipovací programy potichu přestanou ukládat). -1 = nejde zjistit = neupozorňovat.
 */
export const DISK_LOW_BYTES = 3 * 1024 * 1024 * 1024;
export function isDiskLow(freeBytes: number): boolean {
  return Number.isFinite(freeBytes) && freeBytes >= 0 && freeBytes < DISK_LOW_BYTES;
}

/** Panely záložky Živě, které jdou sbalit, přesunout a odpojit do vlastního okna. */
export const LIVE_PANEL_IDS: readonly string[] = ['liveInfo', 'liveChat', 'liveBrb', 'liveHow'];

/** Nejvíc tolik písniček si knihovna hudby pamatuje (nejnovější první). */
export const MUSIC_LIBRARY_MAX = 24;

/** Knihovna hudby: jen platné záznamy, bez opakování cesty, nejvíc MUSIC_LIBRARY_MAX. */
/** Rozdělaný AI sestřih ze settings.json - hrubá kontrola tvaru; plán se znovu očistí až v okně (podle klipů, co ještě jsou). */
function aiDraftOf(raw: unknown): Settings['aiDraft'] {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.ids)) return null;
  const ids = r.ids.filter((x): x is string => typeof x === 'string').slice(0, 50);
  if (ids.length === 0) return null;
  const plan = (r.plan && typeof r.plan === 'object' ? r.plan : null) as NonNullable<Settings['aiDraft']>['plan'];
  const planAi = (r.planAi && typeof r.planAi === 'object' ? r.planAi : null) as NonNullable<Settings['aiDraft']>['planAi'];
  const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : Date.now();
  return { ids, plan, planAi, at };
}

export function musicLibraryOf(value: unknown): { file: string; name: string; durationSeconds: number | null }[] {
  if (!Array.isArray(value)) return [];
  const out: { file: string; name: string; durationSeconds: number | null }[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const file = typeof r.file === 'string' ? r.file.trim() : '';
    if (!file || file.length > 1000 || seen.has(file)) continue;
    seen.add(file);
    const name = (typeof r.name === 'string' ? r.name.trim() : '').slice(0, 200) || file.split(/[\\/]/).pop() || file;
    const d = Number(r.durationSeconds);
    out.push({ file, name, durationSeconds: Number.isFinite(d) && d > 0 ? Math.round(d * 100) / 100 : null });
    if (out.length >= MUSIC_LIBRARY_MAX) break;
  }
  return out;
}

/** Přidá písničku na začátek knihovny (stejná cesta se jen posune nahoru). */
export function musicLibraryAdd(list: unknown, item: { file: string; name: string; durationSeconds: number | null }) {
  return musicLibraryOf([item, ...musicLibraryOf(list).filter((x) => x.file !== item.file)]);
}

function oneOf<T extends string | number>(value: unknown, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly unknown[]).includes(value) ? (value as T) : fallback;
}

/** Posun zvuku -500..500 ms, celé ms. */
function offsetMs(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(-500, Math.min(500, n)));
}

/** Hlasitost 0-2 (1 = beze změny), zaokrouhlená na setiny. */
function gain(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(0, Math.min(2, n)) * 100) / 100;
}

/** Číslo v rozmezí, nebo null (= výchozí chování); nesmysl = null. */
function fractionOrNull(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function text(value: unknown, fallback: string, max = 500): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

/** Ořeže neplatné hodnoty na výchozí; neznámé klíče zahodí. */
export function sanitizeSettings(input: unknown): Settings {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;

  const clipSeconds = Number(raw.clipSeconds);
  const videoMbps = Number(raw.videoMbps);

  const customGames: Record<string, string> = {};
  if (raw.customGames && typeof raw.customGames === 'object') {
    for (const [exe, name] of Object.entries(raw.customGames as Record<string, unknown>)) {
      const key = exe.trim().toLowerCase();
      if (key && typeof name === 'string' && name.trim()) customGames[key] = name.trim().slice(0, 80);
    }
  }

  let siteUrl = text(raw.siteUrl, d.siteUrl).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+$/i.test(siteUrl)) siteUrl = d.siteUrl;

  // Nastavení ze starší verze (před 0.3): mikrofon se jednou zapne (dřív
  // byl vypnutý a hráč to musel hledat) a režim se znovu odvodí z instalátoru.
  const upgrade = raw.version !== 2 && raw.version !== 3;
  // Před 0.9.3 byl základ 1080p / 30 fps / 8 Mb/s - na hry málo (trhaný a
  // kostičkovaný obraz). Kdo si kvalitu nikdy nesáhl, dostane nový základ
  // 1080p60 20 Mb/s; kdo si ji nastavil, tomu zůstane.
  const oldDefaults = raw.version !== 3 && (raw.fps === 30 || raw.fps === undefined) && (raw.videoMbps === 8 || raw.videoMbps === undefined) && (raw.maxHeight === 1080 || raw.maxHeight === undefined);

  // Scény vysílání a nahrávaná aplikace (0.14.0): co nesedí, je výchozí (src/shared/scenes.ts).
  const liveScenes = sanitizeScenes(raw.liveScenes);
  const captureWindow = sanitizeSourceRef(raw.captureWindow);

  return {
    version: 3,
    lang: oneOf(raw.lang, LANGS, d.lang),
    appMode: oneOf(raw.appMode, ['clipper', 'full'] as const, d.appMode),
    appModeChosen: upgrade ? false : bool(raw.appModeChosen, d.appModeChosen),
    clipHotkey: isHotkey(raw.clipHotkey) ? (raw.clipHotkey as string) : d.clipHotkey,
    toggleHotkey: isHotkey(raw.toggleHotkey) ? (raw.toggleHotkey as string) : d.toggleHotkey,
    // Prázdné = nahrávání zápasu bez zkratky (jen tlačítkem); chybějící klíč ze starší verze = výchozí.
    recordHotkey: raw.recordHotkey === '' ? '' : isHotkey(raw.recordHotkey) ? (raw.recordHotkey as string) : d.recordHotkey,
    liveQuality: oneOf(raw.liveQuality, LIVE_QUALITIES, d.liveQuality),
    liveTitle: text(raw.liveTitle, d.liveTitle, 100),
    liveDescription: text(raw.liveDescription, d.liveDescription, 2000),
    liveCategory: oneOf(raw.liveCategory, CATEGORY_KEYS, d.liveCategory),
    liveBitrateKbps: liveBitrate(raw.liveBitrateKbps),
    liveGameAudio: bool(raw.liveGameAudio, d.liveGameAudio),
    liveMic: bool(raw.liveMic, d.liveMic),
    liveOpenPage: bool(raw.liveOpenPage, d.liveOpenPage),
    liveChatOnTop: bool(raw.liveChatOnTop, d.liveChatOnTop),
    look: oneOf(raw.look, LOOKS, d.look),
    glassBackdrop: oneOf(raw.glassBackdrop, GLASS_BACKDROPS, d.glassBackdrop),
    glassStrength: Number.isFinite(Number(raw.glassStrength)) && raw.glassStrength !== null && raw.glassStrength !== '' ? Math.round(Math.max(0, Math.min(100, Number(raw.glassStrength)))) : d.glassStrength,
    glassWindow: bool(raw.glassWindow, d.glassWindow),
    lookFollow: bool(raw.lookFollow, d.lookFollow),
    lookMotion: bool(raw.lookMotion, d.lookMotion),
    lookText: oneOf(raw.lookText, LOOK_SIZES, d.lookText),
    lookCorners: oneOf(raw.lookCorners, LOOK_CORNERS, d.lookCorners),
    lookCards: oneOf(raw.lookCards, LOOK_SIZES, d.lookCards),
    lookCalm: bool(raw.lookCalm, d.lookCalm),
    liveCamera: bool(raw.liveCamera, d.liveCamera),
    liveCameraDevice: text(raw.liveCameraDevice, d.liveCameraDevice, 300),
    liveCameraPosition: oneOf(raw.liveCameraPosition, LIVE_CAMERA_POSITIONS, d.liveCameraPosition),
    liveCameraSize: oneOf(raw.liveCameraSize, LIVE_CAMERA_SIZES, d.liveCameraSize),
    liveCameraShape: oneOf(raw.liveCameraShape, LIVE_CAMERA_SHAPES, d.liveCameraShape),
    liveCameraMirror: bool(raw.liveCameraMirror, d.liveCameraMirror),
    liveBrbText: text(raw.liveBrbText, d.liveBrbText, 80).replace(/[\r\n]+/g, ' '),
    liveBrbHotkey: raw.liveBrbHotkey === '' ? '' : isHotkey(raw.liveBrbHotkey) ? (raw.liveBrbHotkey as string) : d.liveBrbHotkey,
    liveBrbMuteMic: bool(raw.liveBrbMuteMic, d.liveBrbMuteMic),
    liveScenes,
    liveSceneId: sceneIdOrFirst(liveScenes, raw.liveSceneId),
    liveSceneHotkey: raw.liveSceneHotkey === '' ? '' : isHotkey(raw.liveSceneHotkey) ? (raw.liveSceneHotkey as string) : d.liveSceneHotkey,
    liveCompat: bool(raw.liveCompat, d.liveCompat),
    launchCapture: oneOf(raw.launchCapture, LAUNCH_CAPTURE, d.launchCapture),
    clipSound: bool(raw.clipSound, d.clipSound),
    storageLimitGb: oneOf(Number(raw.storageLimitGb), STORAGE_LIMITS_GB, 0),
    batterySaver: bool(raw.batterySaver, d.batterySaver),
    idleSaver: bool(raw.idleSaver, d.idleSaver),
    clipCooldownSeconds: CLIP_COOLDOWNS.includes(Number(raw.clipCooldownSeconds) as (typeof CLIP_COOLDOWNS)[number]) ? Number(raw.clipCooldownSeconds) : d.clipCooldownSeconds,
    clipSeconds: Number.isFinite(clipSeconds)
      ? Math.min(CLIP_SECONDS_MAX, Math.max(CLIP_SECONDS_MIN, Math.round(clipSeconds)))
      : d.clipSeconds,
    maxHeight: oneOf(raw.maxHeight, [0, 720, 1080, 1440] as const, d.maxHeight),
    fps: oldDefaults ? d.fps : oneOf(raw.fps, [30, 45, 60] as const, d.fps),
    codec: oneOf(raw.codec, ['auto', 'h264', 'vp9', 'vp8'] as const, d.codec),
    videoMbps: oldDefaults ? d.videoMbps : Number.isFinite(videoMbps) ? Math.min(50, Math.max(1, videoMbps)) : d.videoMbps,
    systemAudio: bool(raw.systemAudio, d.systemAudio),
    systemAudioDevice: text(raw.systemAudioDevice, d.systemAudioDevice, 200),
    systemAudioOutput: text(raw.systemAudioOutput, d.systemAudioOutput, 300),
    systemAudioOutputName: text(raw.systemAudioOutputName, d.systemAudioOutputName, 120),
    microphoneDevice: text(raw.microphoneDevice, d.microphoneDevice, 200),
    systemGain: gain(raw.systemGain, d.systemGain),
    micGain: gain(raw.micGain, d.micGain),
    separateMicTrack: bool(raw.separateMicTrack, d.separateMicTrack),
    audioOffsetMs: offsetMs(raw.audioOffsetMs, d.audioOffsetMs),
    clipCamera: bool(raw.clipCamera, d.clipCamera),
    clipCameraDevice: text(raw.clipCameraDevice, d.clipCameraDevice, 300),
    clipCameraPosition: oneOf(raw.clipCameraPosition, LIVE_CAMERA_POSITIONS, d.clipCameraPosition),
    clipCameraSize: oneOf(raw.clipCameraSize, LIVE_CAMERA_SIZES, d.clipCameraSize),
    clipCameraShape: oneOf(raw.clipCameraShape, LIVE_CAMERA_SHAPES, d.clipCameraShape),
    clipCameraMirror: bool(raw.clipCameraMirror, d.clipCameraMirror),
    cameraFallback: bool(raw.cameraFallback, d.cameraFallback),
    elevatedHotkeysOffered: bool(raw.elevatedHotkeysOffered, d.elevatedHotkeysOffered),
    clipFolders: bool(raw.clipFolders, d.clipFolders),
    clipCameraScale: fractionOrNull(raw.clipCameraScale, 0.08, 0.6),
    clipCameraX: fractionOrNull(raw.clipCameraX, 0, 1),
    clipCameraY: fractionOrNull(raw.clipCameraY, 0, 1),
    clipCameraSeparate: bool(raw.clipCameraSeparate, d.clipCameraSeparate),
    microphone: upgrade ? true : bool(raw.microphone, d.microphone),
    displayId: text(raw.displayId, d.displayId, 100),
    captureWindow: captureWindow?.kind === 'window' ? captureWindow : null,
    recordMode: oneOf(raw.recordMode, ['clips', 'match'] as const, d.recordMode),
    detection: oneOf(raw.detection, ['games', 'always', 'manual'] as const, d.detection),
    detectFullscreen: bool(raw.detectFullscreen, d.detectFullscreen),
    customGames,
    afterGame: oneOf(raw.afterGame, ['review', 'auto', 'none'] as const, d.afterGame),
    visibility: oneOf(raw.visibility, VISIBILITIES, d.visibility),
    videoLanguage: text(raw.videoLanguage, d.videoLanguage, 10) || d.videoLanguage,
    startWithSystem: bool(raw.startWithSystem, d.startWithSystem),
    remindBufferOff: bool(raw.remindBufferOff, d.remindBufferOff),
    // 'app' (jazyk appky) z 0.19.0 se bere jako 'auto' - jazyk se pozná z řeči.
    speechLanguage: oneOf(raw.speechLanguage, ['auto', ...SPEECH_LANGUAGES] as const, 'auto'),
    subsFunny: bool(raw.subsFunny, d.subsFunny),
    speechAccurate: bool(raw.speechAccurate, d.speechAccurate),
    subsStyle: sanitizeSubStyle(raw.subsStyle ?? d.subsStyle),
    aiProvider: oneOf(raw.aiProvider, ['local', 'kine', 'kinePro', 'own'] as const, d.aiProvider),
    aiProviderChosen: raw.aiProviderChosen === true,
    aiInstructions: aiInstructionsOf(raw.aiInstructions),
    aiWords: aiWordsTextOf(raw.aiWords),
    // Starší nastavení mělo jen adresu a model: s adresou to je "vlastní adresa", jinak OpenAI.
    aiOwnProvider: raw.aiOwnProvider === undefined ? (/^https?:\/\//i.test(String(raw.aiOwnUrl ?? '')) ? 'custom' : d.aiOwnProvider) : aiProviderOf(raw.aiOwnProvider, d.aiOwnProvider),
    aiOwnUrl: /^https?:\/\/[^\s]{4,300}$/i.test(String(raw.aiOwnUrl ?? '')) ? String(raw.aiOwnUrl) : '',
    aiOwnModel: text(raw.aiOwnModel, d.aiOwnModel, 120),
    aiOwnFrames: raw.aiOwnFrames !== false,
    aiOwnWatch: sanitizeAiRef(raw.aiOwnWatch, true),
    aiOwnSecond: sanitizeAiRef(raw.aiOwnSecond),
    aiOwnFallback: sanitizeAiRef(raw.aiOwnFallback),
    aiTargetSeconds: aiTargetOf(raw.aiTargetSeconds ?? d.aiTargetSeconds),
    aiSubtitles: bool(raw.aiSubtitles, d.aiSubtitles),
    aiStyle: aiStyleOf(raw.aiStyle),
    aiOutput: oneOf(raw.aiOutput, ['one', 'youtube', 'shorts'] as const, d.aiOutput),
    aiShortsFrame: raw.aiShortsFrame === 'center' ? 'center' : 'blur',
    aiLearn: bool(raw.aiLearn, d.aiLearn),
    aiTaste: sanitizeTaste(raw.aiTaste),
    aiSubsAnim: subAnimOf(raw.aiSubsAnim),
    aiMusicLibrary: musicLibraryOf(raw.aiMusicLibrary),
    aiDraft: aiDraftOf(raw.aiDraft),
    // Kdo appku používal už před režimy (prošel průvodcem), zůstává v Pro - nic mu nezmizí.
    uiMode: raw.uiMode === 'simple' || raw.uiMode === 'pro' ? raw.uiMode : raw.onboarded === true ? 'pro' : 'simple',
    desktopShortcut: bool(raw.desktopShortcut, d.desktopShortcut),
    toast: bool(raw.toast, d.toast),
    autoUpdate: bool(raw.autoUpdate, d.autoUpdate),
    clipsDir: text(raw.clipsDir, d.clipsDir, 1000),
    siteUrl,
    onboarded: bool(raw.onboarded, d.onboarded),
    brandColor: typeof raw.brandColor === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.brandColor.trim()) ? raw.brandColor.trim() : '',
    autoClips: oneOf(raw.autoClips, ['off', 'multi', 'every'] as const, d.autoClips),
    gsiToken: /^[a-z0-9]{16,64}$/i.test(String(raw.gsiToken ?? '')) ? String(raw.gsiToken) : '',
    discordWebhook: isDiscordWebhook(raw.discordWebhook) ? (raw.discordWebhook as string).trim() : '',
    videoEngine: oneOf(raw.videoEngine, VIDEO_ENGINES, d.videoEngine),
    performance: oneOf(raw.performance, ['low', 'balanced', 'high'] as const, d.performance),
    audioQuality: oneOf(raw.audioQuality, AUDIO_QUALITIES, d.audioQuality),
    lastVersion: /^\d+\.\d+\.\d+$/.test(String(raw.lastVersion ?? '')) ? String(raw.lastVersion) : '',
    clipsSort: oneOf(raw.clipsSort, ['newest', 'oldest', 'longest', 'largest'] as const, d.clipsSort),
    uploadAsk: bool(raw.uploadAsk, d.uploadAsk),
    uploadHashtags: typeof raw.uploadHashtags === 'string' ? raw.uploadHashtags.slice(0, 300) : d.uploadHashtags,
    uploadCategory: oneOf(raw.uploadCategory, CATEGORY_KEYS, d.uploadCategory),
    uploadThumbnail: bool(raw.uploadThumbnail, d.uploadThumbnail),
    voiceCommands: bool(raw.voiceCommands, d.voiceCommands),
    voiceSensitivity: oneOf(raw.voiceSensitivity, VOICE_SENSITIVITIES, d.voiceSensitivity),
    voiceCustom: sanitizeVoiceCustom(raw.voiceCustom),
    liveQuickPanel: bool(raw.liveQuickPanel, d.liveQuickPanel),
    chatAudio: bool(raw.chatAudio, d.chatAudio),
    voiceMuteCommand: bool(raw.voiceMuteCommand, d.voiceMuteCommand),
    cameraFrame: sanitizeFrame(raw.cameraFrame, d.cameraFrame),
    clipPip: bool(raw.clipPip, d.clipPip),
    clipPipSource: raw.clipPipSource ? sanitizeSourceRef(raw.clipPipSource) : null,
    clipPipX: fraction(raw.clipPipX, d.clipPipX),
    clipPipY: fraction(raw.clipPipY, d.clipPipY),
    clipPipW: Math.min(0.8, Math.max(0.1, fraction(raw.clipPipW, d.clipPipW))),
    livePip: bool(raw.livePip, d.livePip),
    pipFrame: sanitizeFrame(raw.pipFrame, d.pipFrame),
  };
}

/** Podíl 0-1 (poloha, šířka); nesmysl = výchozí. */
function fraction(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

/** Nejširší rámeček (px při výšce obrazu 1080). */
export const FRAME_WIDTH_MAX = 24;

/** Rámeček kamery / obrazu v obraze: šířka 0-24 px, barva #rrggbb, vlastní obrázek (cesta k PNG). */
export function sanitizeFrame(value: unknown, fallback: FrameStyle): FrameStyle {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const width = Number(raw.width);
  const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color.trim()) ? raw.color.trim().toLowerCase() : fallback.color;
  const image = typeof raw.image === 'string' && raw.image.length < 1000 && /\.png$/i.test(raw.image) ? raw.image : '';
  return { width: Number.isFinite(width) ? Math.round(Math.min(FRAME_WIDTH_MAX, Math.max(0, width))) : fallback.width, color, image };
}

/** Největší soubor, který Discord vezme přes webhook bez vylepšeného serveru (10 MB). */
export const DISCORD_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** Webhook Discordu: jen adresy discord.com/discordapp.com /api/webhooks/<id>/<token>. */
export function isDiscordWebhook(value: unknown): boolean {
  return typeof value === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(value.trim());
}

/** Kvůli starším částem kódu a testům: platná zkratka (viz hotkeys.ts). */
export const isAccelerator = isHotkey;

/**
 * Doporučený datový tok podle rozlišení a snímků. Řídí se tím, co dnes
 * dává Twitch/YouTube za "dobrou kvalitu"; víc nemá u klipu smysl.
 */
export function suggestedMbps(maxHeight: Settings['maxHeight'], fps: Settings['fps']): number {
  // Hry mají rychlý pohyb - na kostičky je potřeba víc než u filmu: 1080p60 ~20 Mb/s (ShadowPlay dává 50).
  const h = maxHeight === 0 ? 1080 : maxHeight;
  const base = h >= 1440 ? 20 : h >= 1080 ? 12 : 6;
  return fps === 60 ? Math.round(base * 1.65) : fps === 45 ? Math.round(base * 1.3) : base;
}

/** Kvalita zvuku (hudba v klipech): datový tok nahrávání (Opus) a ukládání / střihu (AAC), kb/s. */
export function audioRates(quality: Settings['audioQuality'] | undefined): { capture: number; aac: number; opus: number } {
  if (quality === 'max') return { capture: 320, aac: 320, opus: 256 };
  if (quality === 'standard') return { capture: 160, aac: 192, opus: 128 };
  return { capture: 256, aac: 256, opus: 192 };
}
