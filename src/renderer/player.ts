import type { Clip, FrameStyle } from '../shared/types';
import type { Key } from '../shared/i18n';
import { CAMERA_WIDTH_MAX, CAMERA_WIDTH_MIN, PIP_WIDTH_MAX, PIP_WIDTH_MIN, cameraRect, pipRect } from '../shared/liveLayout';
import { chapterTime, MARKER_LEAD_SECONDS } from '../shared/upload';
import { clear, errorText, fileUrl, formatBytes, h, glide, glideRect } from './ui';
import { followImage, playerAmbient, type PlayerAmbient } from './ambient';
import { icon } from './icons';
import { Compare } from './compare';
import { GradePreview, cameraControls, cameraCss, gradeControls } from './gradePanel';
import { formatDuration } from '../shared/clipNaming';
import { AI_FILTERS, AI_HIT_KINDS, AI_HITS_MAX, fxPreview, hitMotionAt, sanitizeCutFx, type AiCutFx } from '../shared/aiEffects';
import { createSubsPane, type SubsApi } from './subtitlesPane';

/**
 * Přehrávač klipu jako vrstva přes celé okno (lightbox): mřížka klipů pod
 * ním zůstává, jak je - nic se neroztahuje ani nepřeskládává. Escape nebo
 * klik mimo zavře. Když Chromium soubor nepřehraje (kodek, rozbité časy),
 * ukáže se důvod a tlačítko na přehrávač systému.
 *
 * Úpravy (jako v Medalu): tlačítko "Upravit" rozbalí časovou osu se dvěma
 * úchyty (začátek/konec), klávesy I a O je nastaví v místě přehrávání,
 * mezerník přehrává, přehrávání se v úpravách točí uvnitř výběru.
 * Zvuk jde odstranit, klip zpomalit / zrychlit a přidat do něj text (kreslí
 * se tady na canvas písmem appky a hlavní proces ho jen položí na obraz -
 * přibalený ffmpeg neumí psát text). Uložit lze jako nový klip vedle, nebo
 * přepsat původní - řez dělá hlavní proces (ffmpeg), sem chodí jen průběh.
 *
 * Nahrávka zápasu má "momenty" - místa, kde hráč během hraní uložil klip;
 * pod videem jsou jako tlačítka a na časové ose úprav jako značky.
 *
 * Vrstva je vždy nejvýš jedna; otevření dalšího klipu tu první zavře.
 */
type T = (key: Key, vars?: Record<string, string | number>) => string;

export type TrimRequest = {
  start: number;
  end: number;
  mute: boolean;
  mode: 'new' | 'replace';
  vertical?: 'left' | 'center' | 'right' | 'blur';
  /** Vlastní poloha výřezu na výšku (0 = vlevo, 1 = vpravo); null = podle `vertical`. */
  cropPos?: number | null;
  audio?: AudioChoice;
  /** Hlasitost jednotlivých stop (jen ty změněné); null = beze změny. */
  trackGains?: Partial<Record<AudioSource, number>> | null;
  /** Rychlost (0,5 = zpomalení, 2 = dvakrát rychleji). */
  speed?: number;
  /** Hlasitost výsledku (1 = beze změny, 0-2) a roztmívačka / zatmívačka (půl vteřiny, obraz i zvuk). */
  volume?: number;
  fadeIn?: boolean;
  fadeOut?: boolean;
  denoise?: boolean;
  leveling?: boolean;
  /** Efekty (vzhled, najetí, údery v čase klipu); null = žádné. */
  look?: AiCutFx | null;
  /** Text přes video: PNG v rozměru výsledku (jen oblast textu) a kde leží. */
  text?: { png: Uint8Array; position: TextPosition } | null;
  /** Překryvy kdekoli v obraze (text jako PNG, obrázek / GIF jako soubor z dialogu). */
  overlays?: OverlayRequest[] | null;
  /** Titulky k vypálení do obrazu (dokument ze záložky Titulky); null = nevypalovat. */
  subtitles?: import('../shared/subtitles').SubtitleDoc | null;
};
export type OverlayRequest = { kind: 'text' | 'image' | 'gif' | 'hide'; hide?: HideStyle; h?: number; png?: Uint8Array; file?: string; cx: number; cy: number; w: number; from?: number | null; to?: number | null };
type TextPosition = 'top' | 'center' | 'bottom';
type EditTab = 'format' | 'effects' | 'sound' | 'overlays' | 'subs';

/**
 * Překryv v úpravách: text (nakreslený do canvasu), obrázek nebo GIF (soubor
 * vybraný dialogem). Poloha a šířka jsou zlomky výsledného obrazu (0-1) -
 * stejné v náhledu i ve výsledku; výška podle poměru stran. `from` / `to`
 * = od kdy do kdy je vidět (s výsledku), null = celou dobu.
 */
type HideStyle = 'blur' | 'pixel' | 'black';
type OverlayItemUi = {
  id: string;
  kind: 'text' | 'image' | 'gif' | 'hide';
  /** Skrytí místa v obraze (přezdívka, chat). */
  hide?: HideStyle;
  text: string;
  textStyle: TextStyle;
  textSize: TextSize;
  file: string | null;
  url: string | null;
  name: string;
  cx: number;
  cy: number;
  w: number;
  from: number | null;
  to: number | null;
  /** Poměr stran souboru (šířka / výška) - u textu z nakresleného canvasu. */
  ratio: number;
  /** Nakreslený text (pro náhled i uložení). */
  canvas: HTMLCanvasElement | null;
  /** Hráč velikost nastavil sám (posuvník, roh) - změna textu ji pak nepřepíše. */
  userSized: boolean;
  /** Hráč překryv posunul - nový text se jinak drží dole uprostřed (jako titulek). */
  userPlaced: boolean;
};
/** Nejvíc překryvů na klip (stejně jako v hlavním procesu - editPlan.OVERLAY_MAX). */
export const OVERLAY_MAX = 8;
type TextStyle = 'outline' | 'box' | 'yellow';
type TextSize = 's' | 'm' | 'l';
/** Rychlosti v úpravách - stejné jako v hlavním procesu (editPlan.SPEEDS). */
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
/** Rychlosti přehrávání při prohlížení (tlačítko vpravo dole, klávesy < >); výchozí 1×. */
export const PLAYER_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2] as const;
/** Výška písma vůči výšce výsledného videa. */
const TEXT_SIZES: Record<TextSize, number> = { s: 0.045, m: 0.065, l: 0.09 };
const TEXT_MAX = 80;
/** Zdroje zvuku klipu se samostatnými stopami (Clip.audioTracks za smíchanou stopou). */
type AudioSource = 'game' | 'mic' | 'chat';
const AUDIO_SOURCES: AudioSource[] = ['game', 'mic', 'chat'];
/** Zvuk ukládaného klipu: všechno, nic, nebo vybrané zdroje ('game+mic' = bez chatu) - jako editPlan.AudioChoice. */
type AudioChoice = 'mix' | 'none' | AudioSource | 'game+mic' | 'game+chat' | 'mic+chat';
type CropAnchor = 'left' | 'center' | 'right' | 'blur';
/** Formát výstupu v úpravách: původní video, výřez na výšku, nebo GIF (soubor vedle klipu). */
type ExportFormat = 'original' | 'vertical' | 'gif';

/** Nejdelší GIF (s) - stejná hranice jako v hlavním procesu (editPlan.GIF_MAX_SECONDS). */
export const GIF_MAX_SECONDS = 15;
const GIF_WIDTH = 480;

/** Sousedé otevřeného klipu v seznamu (pro šipky po stranách). */
export type Neighbors = { prev: Clip | null; next: Clip | null; index: number; total: number };

export type PlayerOptions = {
  clip: Clip;
  t: T;
  onOpenExternal: (clip: Clip) => void;
  onLog?: (message: string) => void;
  onClose?: () => void;
  /** Kdo je před a za tímhle klipem v seznamu - bez toho žádné šipky. */
  neighbors?: (clipId: string) => Neighbors;
  /** Odkaz na nahraný klip do schránky (tlačítko v hlavičce). */
  onCopyLink?: (clip: Clip) => void;
  /** Hvězdička v hlavičce: přidat / odebrat z oblíbených (bez tohohle tlačítko není). */
  onFavorite?: (clip: Clip, favorite: boolean) => void;
  /** Rychlé akce přímo na videu (i přes celou obrazovku): výběr do AI sestřihu a smazání do koše. */
  isSelected?: (id: string) => boolean;
  onSelect?: (clip: Clip, selected: boolean) => void;
  onTrash?: (clip: Clip) => void;
  /** Nahrát na Kine z hlavičky (jako tlačítko Nahrát na kartě); bez tohohle tlačítko není. */
  onUpload?: (clip: Clip) => void;
  /**
   * Export na sítě (YouTube / TikTok / Shorts / Reels s vodoznakem a závěrečnou kartou);
   * `range` = výběr z úprav (null = celý klip). Bez tohohle tlačítko není.
   */
  onSocialExport?: (clip: Clip, range: { start: number; end: number } | null) => void;
  /** Víc úhlů: klip kamaráda ze stejné chvíle na jedné časové ose (angles.ts). */
  onAngles?: (clip: Clip) => void;
  /** AI sestřih: znovu otevřít jeho plán (střihy, titulky, efekty) - tlačítko jen u videí od AI. */
  onAiProject?: (clip: Clip) => void;
  /** Zrušit rozjeté / čekající nahrávání klipu. */
  onCancelUpload?: (clip: Clip) => void;
  /** Rovnou otevřít úpravy (tlačítko Upravit na kartě). */
  startEditing?: boolean;
  /**
   * Celá obrazovka bez Fullscreen API (když ho okno odmítne): okno se přepne
   * přes celou obrazovku a scéna ho vyplní. Bez tohohle zůstane jen API.
   */
  setWindowFullscreen?: (on: boolean) => void;
  /**
   * Tlačítko celé obrazovky ve videu (vpravo dole) dá přes celou obrazovku
   * holé video a "spotřebuje" kliknutí - scénu se šipkami pak zapne hlavní
   * proces, jako by kliknul uživatel (window.__kinePlayerStageFullscreen).
   * Bez tohohle zůstane přes celou obrazovku jen video.
   */
  stageFullscreen?: () => void;
  /** Přepnuto na jiný klip (šipky) - okno ví, který soubor přehrávač drží. */
  onClipChange?: (clip: Clip) => void;
  /**
   * Kamera nahraná zvlášť (Clip.camera) posunutá / zvětšená tažením v přehrávači -
   * uloží se ke klipu (hlavní proces vrátí klip s novou polohou). Bez tohohle se kamera jen ukazuje.
   */
  onCameraLayout?: (clip: Clip, layout: { x: number; y: number; w: number }) => Promise<Clip | null>;
  /**
   * Obraz v obraze a kamera: poloha obrazu v obraze, schovat (vyhodit z klipu - soubor zůstává),
   * prohodit s hlavním obrazem. Hlavní proces vrátí uložený klip. Bez tohohle se jen ukazují.
   */
  /** Rámečky kamery a obrazu v obraze z nastavení - náhled v přehrávači jako výsledek. */
  frames?: () => { camera: FrameStyle; pip: FrameStyle };
  onLayers?: (clip: Clip, patch: { pip?: { x?: number; y?: number; w?: number; hidden?: boolean; swapped?: boolean }; camera?: { hidden?: boolean } }) => Promise<Clip | null>;
  /** Bez tohohle se klip jen přehrává (žádné tlačítko Upravit). */
  edit?: {
    run: (clip: Clip, request: TrimRequest) => Promise<Clip>;
    /** Průběh hlasitosti stop pro časovou osu; bez tohohle jsou řádky stop bez křivky. */
    peaks?: (clip: Clip) => Promise<{ kind: string; peaks: number[] }[]>;
    onProgress: (cb: (p: { id: string; percent: number }) => void) => () => void;
    /** GIF z úseku; bez tohohle formát GIF v nabídce není. */
    gif?: (clip: Clip, range: { start: number; end: number }) => Promise<{ file: string; sizeBytes: number; lengthSeconds: number }>;
    /** Ukázat hotový soubor ve složce. */
    reveal?: (file: string) => void;
    /** Poslat hotový soubor (GIF) na Discord; bez tohohle tlačítko není. */
    discord?: (file: string, title: string) => Promise<void>;
    /** Titulky z řeči (rozpoznání v počítači); bez tohohle záložka Titulky není. */
    subs?: SubsApi;
    /** Náhled klipu ze snímku v daném čase; bez tohohle tlačítko není. */
    thumbnail?: (clip: Clip, atSeconds: number) => Promise<unknown>;
    /** Obrázek / GIF do klipu (dialog v hlavním procesu); bez tohohle jsou v překryvech jen texty. */
    pickImage?: () => Promise<{ file: string; kind: 'image' | 'gif'; name: string; url: string } | null>;
    /** Hledání GIFů na Kine (Giphy přes server Kine) a výběr - stáhne GIF do appky; bez tohohle jen vlastní soubor. */
    gifSearch?: (query: string, offset?: number) => Promise<GifHit[]>;
    gifPick?: (gif: GifHit) => Promise<{ file: string; kind: 'gif'; name: string; url: string } | null>;
  };
};

export type GifHit = {
  id: string;
  title: string;
  preview: { url: string; width: number; height: number };
  full: { url: string; width: number; height: number; size: number };
};

export type PlayerHandle = {
  close: () => void;
  /** Klip zvenku změněn (název, hra) - jen se překreslí titulek; když zmizel, vrstva se zavře. */
  sync: (clips: Clip[]) => void;
  clipId: () => string;
  /** Přepnout na jiný klip ve stejné vrstvě (šipky po stranách). */
  show: (clip: Clip) => void;
};

/** Hlasitost a ztlumení přehrávače si okno pamatuje (jen pro tohle PC). */
const VOLUME_KEY = 'kine.player.volume';
function loadVolume(): { volume: number; muted: boolean } | null {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { volume?: unknown; muted?: unknown };
    const volume = typeof v.volume === 'number' && v.volume >= 0 && v.volume <= 1 ? v.volume : 1;
    return { volume, muted: v.muted === true };
  } catch {
    return null;
  }
}
function saveVolume(volume: number, muted: boolean): void {
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume, muted }));
  } catch {
    // bez úložiště se hlasitost jen nepamatuje
  }
}

/** Nejmenší délka výřezu (s) - stejná hranice jako v hlavním procesu. */
const MIN_LENGTH = 0.2;
const MEDIA_ERRORS: Record<number, string> = { 1: 'aborted', 2: 'network', 3: 'decode', 4: 'unsupported' };

let current: PlayerHandle | null = null;

export function closePlayer(): void {
  current?.close();
}

export function openPlayerId(): string | null {
  return current?.clipId() ?? null;
}

/** m:ss.d - desetiny, ať jde řez umístit přesně. */
export function formatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  const whole = Math.floor(rest);
  const tenth = Math.floor((rest - whole) * 10);
  const mm = h > 0 ? `${h}:${String(m).padStart(2, '0')}` : `${m}`;
  return `${mm}:${String(whole).padStart(2, '0')}.${tenth}`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Rozměr výsledného videa - jako ffmpeg: výřez 9:16 má šířku trunc(min(iw, ih*9/16)/2)*2, výška zůstává. */
export function outputSize(width: number, height: number, vertical: boolean): { w: number; h: number } {
  if (!vertical) return { w: width, h: height };
  return { w: Math.max(2, Math.floor(Math.min(width, (height * 9) / 16) / 2) * 2), h: height };
}

/** Rozdělí text do řádků podle šířky (slovo delší než řádek zůstane samo - písmo se pak zmenší). */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

let fontReady: Promise<unknown> | null = null;
/** Písmo Inter se načítá líně - před kreslením musí být připravené, jinak by canvas vzal náhradní. */
function ensureFont(): Promise<unknown> {
  fontReady ??= document.fonts.load("800 64px 'Inter'").catch(() => undefined);
  return fontReady;
}

/**
 * Text do videa jako obrázek s průhledností v pixelech výsledného videa:
 * nejvýš tři řádky na 90 % šířky (dlouhý text se zmenší), styl obrys /
 * tmavý pruh / žlutý pruh. null = žádný text.
 */
export function drawTextImage(text: string, style: TextStyle, size: TextSize, outW: number, outH: number): HTMLCanvasElement | null {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);
  if (!clean || outW <= 0 || outH <= 0) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const fontOf = (px: number) => `800 ${px}px 'Inter', 'Segoe UI', sans-serif`;
  const padFor = (px: number) => Math.round(px * (style === 'outline' ? 0.25 : 0.5));
  const maxWidth = outW * 0.9;
  let font = Math.max(10, Math.round(outH * TEXT_SIZES[size]));
  let lines: string[] = [clean];
  let widest = 0;
  for (let i = 0; i < 16; i++) {
    ctx.font = fontOf(font);
    lines = wrapLines(ctx, clean, maxWidth - padFor(font) * 2);
    widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if ((lines.length <= 3 && widest + padFor(font) * 2 <= maxWidth) || font <= 10) break;
    font = Math.max(10, Math.floor(font * 0.88));
  }
  const px = padFor(font);
  const py = Math.round(font * (style === 'outline' ? 0.2 : 0.3));
  const lineHeight = Math.round(font * 1.2);
  canvas.width = Math.max(1, Math.ceil(Math.min(outW, widest + px * 2)));
  canvas.height = Math.max(1, Math.ceil(lines.length * lineHeight + py * 2));
  ctx.font = fontOf(font);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (style !== 'outline') {
    ctx.fillStyle = style === 'yellow' ? '#ffd23f' : 'rgba(10, 10, 14, 0.72)';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, Math.round(font * 0.3));
    ctx.fill();
  }
  lines.forEach((line, i) => {
    const x = canvas.width / 2;
    const y = py + lineHeight * (i + 0.5);
    if (style === 'outline') {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2, font * 0.16);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      ctx.strokeText(line, x, y);
    }
    ctx.fillStyle = style === 'yellow' ? '#111' : '#fff';
    ctx.fillText(line, x, y);
  });
  return canvas;
}

export function openPlayer(options: PlayerOptions): PlayerHandle {
  current?.close();
  const { t, edit } = options;
  let clip = options.clip;
  let duration = clip.durationSeconds > 0 ? clip.durationSeconds : 0;
  let start = 0;
  let end = duration;
  let mute = false;
  /** Zvuk při ukládání: u klipů se stopami hra / mikrofon jde vybrat jen jedna z nich. */
  let audioChoice: AudioChoice = 'mix';
  /** Výřez na výšku 9:16 (TikTok, Shorts); null = původní formát. */
  let vertical: CropAnchor | null = null;
  /** Vlastní poloha výřezu (hráč ho v náhledu přetáhl): 0 = vlevo, 1 = vpravo; null = podle volby. */
  let cropPos: number | null = null;
  /** Formát GIF (bez zvuku, soubor vedle klipu, ne do knihovny). */
  let gif = false;
  /** Rychlost výsledku - náhled v úpravách hraje stejnou rychlostí. */
  let speed = 1;
  /** Hlasitost uloženého klipu (1 = beze změny, 0-2) a roztmívačka / zatmívačka. */
  let editVolume = 1;
  let fadeIn = false;
  let fadeOut = false;
  /** Čištění zvuku: ubrat šum / srovnat hlasitost (slyšet až ve výsledku). */
  let denoise = false;
  let leveling = false;
  /** Která karta úprav je vidět (formát a rychlost / zvuk / překryvy). */
  let editTab: EditTab = 'format';
  /** Efekty z karty Efekty; `hits.at` = vteřina klipu (při uložení se přepočte na výběr). */
  let clipFx: AiCutFx = {};
  /** Rychlost přehrávání při prohlížení (tlačítko vpravo dole u celé obrazovky); platí i pro další klipy. */
  let viewRate = 1;
  /** Překryvy (text, obrázky, GIFy) kdekoli v obraze a který je zrovna vybraný. */
  let overlays: OverlayItemUi[] = [];
  let selectedOverlay: string | null = null;
  let editing = false;
  let saving: { mode: 'new' | 'replace' | 'gif'; percent: number } | null = null;
  let confirmReplace = false;
  let confirmTimer: ReturnType<typeof setTimeout> | null = null;
  let noteTimer: ReturnType<typeof setTimeout> | null = null;
  let broken = false;
  let raf = 0;
  let closed = false;
  /** Světlo kolem přehrávače (Vzhled -> Barvy podle obrazu); null = vypnuté. */
  let ambient: PlayerAmbient | null = null;

  // ---- prvky ----------------------------------------------------------------------
  // Celou obrazovku nedělá samotné video (to by ukázalo jen obraz), ale celá scéna - se šipkami na další klip.
  // Ovládání videa je vlastní (lišta dole: posuvník a pod ním tlačítka) - vestavěné Chromia mělo u klipů
  // s víc stopami nabídku ⋮ se "zvukovou stopou" a vlastní tlačítka (zvuk hry, mikrofon, rychlost)
  // do něj dát nešla, takže visela zvlášť nad ním na obraze.
  const video = h('video', {
    class: 'player-video',
    autoplay: true,
    preload: 'auto',
    disablepictureinpicture: true,
    disableremoteplayback: true,
  }) as HTMLVideoElement;
  // Stínování mimo výřez 9:16 (jen v úpravách s formátem na výšku).
  const shadeLeft = h('div', { class: 'crop-shade hidden' });
  const shadeRight = h('div', { class: 'crop-shade hidden' });
  // Výřez na výšku jde chytit a posunout - hráč má plnou kontrolu nad tím, co v 9:16 bude.
  const cropWin = h('div', { class: 'crop-window hidden', title: t('trimCropDragHint') }, h('span', { class: 'crop-window-grip' }, icon('chevronLeft', 16), icon('chevronRight', 16)));
  // Překryvy v úpravách (text, obrázky, GIFy): každý jako rámeček přes video - přesně to,
  // co se pak položí do videa; tažením se posouvá, rohem zvětšuje.
  const overlayLayer = h('div', { class: 'overlay-layer hidden' });
  // Kamera nahraná zvlášť (Clip.camera): druhé video přes obraz, hraje v rytmu s klipem; tažením se
  // posouvá, rohem zvětšuje - kdykoli, i po uložení klipu (poloha se uloží ke klipu).
  const camVideo = h('video', { class: 'player-cam-video', preload: 'auto', muted: true, playsinline: true, disablepictureinpicture: true, disableremoteplayback: true }) as HTMLVideoElement;
  camVideo.muted = true;
  const camHandle = h('span', { class: 'player-cam-handle', title: t('trimOverlayResize') });
  const camWrap = h('div', { class: 'player-cam hidden', title: t('playerCameraDragHint') }, camVideo, camHandle) as HTMLElement;
  // Obraz v obraze nahraný zvlášť (Clip.pip): okénko se dá posunout a zvětšit; prohozený = velký je
  // obraz v obraze (pipBg přes celý obraz) a v okénku je hra (druhé, ztlumené video klipu).
  const pipVideo = h('video', { class: 'player-cam-video', preload: 'auto', muted: true, playsinline: true, disablepictureinpicture: true, disableremoteplayback: true }) as HTMLVideoElement;
  pipVideo.muted = true;
  const pipHandle = h('span', { class: 'player-cam-handle', title: t('trimOverlayResize') });
  const pipWrap = h('div', { class: 'player-cam player-pip hidden', title: t('playerPipDragHint') }, pipVideo, pipHandle) as HTMLElement;
  const pipBgVideo = h('video', { class: 'player-pip-bg-video', preload: 'auto', muted: true, playsinline: true, disablepictureinpicture: true, disableremoteplayback: true }) as HTMLVideoElement;
  pipBgVideo.muted = true;
  const pipBg = h('div', { class: 'player-pip-bg hidden' }, pipBgVideo) as HTMLElement;
  // Přes celou obrazovku: šipky po stranách (předchozí / další klip), nahoře název, pozice a zavření.
  const stagePrev = h('button', { class: 'stage-nav prev', title: `${t('playerPrev')} (←)`, 'aria-label': t('playerPrev'), onclick: () => go(-1) }, icon('chevronLeft', 34));
  const stageNext = h('button', { class: 'stage-nav next', title: `${t('playerNext')} (→)`, 'aria-label': t('playerNext'), onclick: () => go(1) }, icon('chevronRight', 34));
  const stageTitle = h('span', { class: 'stage-title' });
  const stagePos = h('span', { class: 'stage-pos' });
  // Jak z celé obrazovky ven, když se klip nedá přehrát (není video s vlastní ikonou vpravo dole).
  const fullscreenBtn = h('button', { class: 'stage-fullscreen', title: `${t('playerExitFullscreen')} (F)`, 'aria-label': t('playerExitFullscreen'), onclick: () => toggleFullscreen() }, icon('shrink', 18));
  const stageTop = h('div', { class: 'stage-top' }, stageTitle, stagePos);
  // Ovládání videa: dole přes obraz posuvník a pod ním jedna řada - přehrát, hlasitost, čas, vpravo
  // zvuk hry a mikrofon zvlášť (klipy se samostatnými stopami), rychlost a celá obrazovka. Stejné
  // i přes celou obrazovku; při přehrávání se po chvíli bez pohybu myši schová.
  const playBtn = h('button', { class: 'pc-btn pc-play', onclick: () => togglePlay() }) as HTMLButtonElement;
  const muteBtn = h('button', { class: 'pc-btn pc-mute', onclick: () => toggleMute() }) as HTMLButtonElement;
  const volumeRange = h('input', {
    type: 'range',
    class: 'pc-volume',
    min: '0',
    max: '1',
    step: '0.02',
    'aria-label': t('playerVolume'),
    title: t('playerVolume'),
    oninput: (e: Event) => setVolume(Number((e.target as HTMLInputElement).value)),
  }) as HTMLInputElement;
  const timeNow = h('span', { class: 'pc-time-now' }, '0:00');
  const timeAll = h('span', { class: 'pc-time-all' }, '0:00');
  const seekBuffered = h('div', { class: 'pc-seek-buffered' });
  const seekPlayed = h('div', { class: 'pc-seek-played' });
  /** Momenty nahrávky (uložené klipy během hraní) jako značky na posuvníku. */
  const seekTicks = h('div', { class: 'pc-seek-ticks' });
  const seekThumb = h('div', { class: 'pc-seek-thumb' });
  const seekTip = h('div', { class: 'pc-seek-tip hidden' });
  const seekBar = h(
    'div',
    { class: 'pc-seek', role: 'slider', 'aria-label': t('playerSeek'), 'aria-valuemin': '0' },
    h('div', { class: 'pc-seek-track' }, seekBuffered, seekPlayed, seekTicks, seekThumb),
    seekTip
  );
  const fullBtn = h('button', { class: 'pc-btn pc-full', onclick: () => toggleFullscreen() }) as HTMLButtonElement;
  const gameChip = h(
    'button',
    { class: 'tool-chip tool-game', 'aria-pressed': 'true', title: t('playerGameAudioHint'), onclick: () => toggleTrack('game') },
    icon('gamepad', 15),
    h('span', {}, t('playerGameAudio'))
  ) as HTMLButtonElement;
  const micChip = h(
    'button',
    { class: 'tool-chip tool-mic', 'aria-pressed': 'true', title: t('playerMicAudioHint'), onclick: () => toggleTrack('mic') },
    icon('mic', 15),
    h('span', {}, t('playerMicAudio'))
  ) as HTMLButtonElement;
  // Hlasový chat (Discord…) jako samostatná stopa - kamarády jde ztlumit a klip uložit bez nich.
  const chatChip = h(
    'button',
    { class: 'tool-chip tool-chat hidden', 'aria-pressed': 'true', title: t('playerChatAudioHint'), onclick: () => toggleTrack('chat') },
    icon('headphones', 15),
    h('span', {}, t('playerChatAudio'))
  ) as HTMLButtonElement;
  const sourceChips: Record<AudioSource, HTMLButtonElement> = { game: gameChip, mic: micChip, chat: chatChip };
  const rateFormat = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 2 });
  const rateValue = h('span', { class: 'tool-rate-value' }, '1×');
  const rateChip = h(
    'button',
    { class: 'tool-chip tool-rate', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: `${t('playerSpeed')} (< >)`, onclick: () => toggleRateMenu() },
    icon('gauge', 15),
    rateValue
  ) as HTMLButtonElement;
  const rateItems = PLAYER_RATES.map(
    (value) =>
      h('button', { class: `tool-rate-item ${value === 1 ? 'active' : ''}`, role: 'menuitemradio', 'aria-checked': value === 1 ? 'true' : 'false', onclick: () => setViewRate(value, true) }, `${rateFormat.format(value)}×`) as HTMLButtonElement
  );
  const rateMenu = h('div', { class: 'tool-rate-menu hidden', role: 'menu', 'aria-label': t('playerSpeed') }, ...rateItems);
  // Rychlé akce na videu (0.31.0): vybrat do AI sestřihu, kamera / druhý obraz / prohodit, smazat.
  // Jsou v liště ovládání, takže fungují stejně v okně i přes celou obrazovku.
  const quick = h('div', { class: 'player-quick' });
  const tools = h('div', { class: 'player-tools' }, quick, gameChip, micChip, chatChip, h('div', { class: 'tool-rate-wrap' }, rateMenu, rateChip));
  const controls = h(
    'div',
    { class: 'player-controls' },
    seekBar,
    h('div', { class: 'pc-row' }, playBtn, h('div', { class: 'pc-vol' }, muteBtn, volumeRange), h('span', { class: 'pc-time' }, timeNow, ' / ', timeAll), h('span', { class: 'pc-spacer' }), tools, fullBtn)
  );
  const stageChrome = [stagePrev, stageNext, stageTop, fullscreenBtn, controls];
  const stage = h('div', { class: 'player-stage' }, video, pipBg, pipWrap, camWrap, shadeLeft, shadeRight, cropWin, overlayLayer, ...stageChrome);
  // Titulky: záložka v úpravách + náhled přes video (jen při úpravách).
  /**
   * Obraz výsledku pro náhled titulků, když se klip ukládá na výšku: okno výřezu 9:16, u rozmazaného
   * pozadí pruh 9:16 přes celou výšku obrazu. Titulky se v něm zmenší a zalomí stejně jako ve výsledku.
   */
  const subsFrame = (): { left: number; top: number; width: number; height: number } | null => {
    if (!editing || !vertical) return null;
    if (vertical !== 'blur' && !cropWin.classList.contains('hidden')) {
      const r = cropWin.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    const vr = video.getBoundingClientRect();
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const scale = Math.min(vr.width / vw, vr.height / vh);
    const height = vh * scale;
    const width = (height * 9) / 16;
    return { left: vr.left + (vr.width - width) / 2, top: vr.top + (vr.height - height) / 2, width, height };
  };
  const subsPane = edit?.subs ? createSubsPane({ t, api: edit.subs, video, stage, onChange: () => refreshButtons(), frame: subsFrame }) : null;
  // Plocha se při přepnutí klipu skládá znovu z `stageChrome` - vrstva titulků musí být v něm
  // (před ovládáním, ať leží pod ním).
  if (subsPane) {
    stageChrome.unshift(subsPane.layer as HTMLDivElement);
    stage.insertBefore(subsPane.layer, stagePrev);
  }
  /** Momenty nahrávky (uložené klipy během hraní) - skok kousek před ně. */
  const markersRow = h('div', { class: 'player-markers hidden' });
  /** Vrstvy klipu (kamera zvlášť, obraz v obraze): ukázat / vyhodit, prohodit s hlavním obrazem. */
  const layersRow = h('div', { class: 'player-layers hidden' });
  const titleEl = h('div', { class: 'title' });
  /** "3 / 24" - kde v seznamu klip je (jen se sousedy). */
  const positionEl = h('span', { class: 'player-pos faint hidden' });
  const editBtn = h('button', { class: 'small quiet player-edit', onclick: () => toggleEdit() }, icon('scissors', 15), h('span', { class: 'lbl' }, t('libraryEdit')));
  // Odkaz: nahraný klip hned do schránky, jinak se nahraje (nebo dohraje) a odkaz se zkopíruje sám.
  const copyBtn = h('button', { class: 'small quiet player-copy hidden', onclick: () => { if (options.onCopyLink) { const done = clip.upload?.state === 'done'; options.onCopyLink(clip); if (done) showNote(t('linkCopied'), 'ok'); } } }, icon('link', 15), h('span', { class: 'lbl' }, t('libraryCopyLink')));
  /** Odkaz jde i u nenahraného klipu (nahraje se), ne u nahrávky zápasu bez účtu - to rozhodne okno. */
  const showCopy = () => copyBtn.classList.toggle('hidden', clip.kind === 'recording' && clip.upload?.state !== 'done');
  // Hlavička přímo u klipu: oblíbené (hvězdička) a nahrát na Kine - jako na kartě v knihovně.
  const favBtn = h('button', {
    class: 'small quiet player-fav',
    onclick: () => {
      if (!options.onFavorite) return;
      const next = !clip.favorite;
      clip = { ...clip, favorite: next };
      options.onFavorite(clip, next);
      refreshHeadButtons();
    },
  }) as HTMLButtonElement;
  const uploadBtn = h('button', { class: 'small quiet player-upload', onclick: () => options.onUpload?.(clip) }) as HTMLButtonElement;
  const anglesBtn = h('button', { class: 'small quiet player-angles', title: t('anglesButtonHint'), onclick: () => { video.pause(); options.onAngles?.(clip); } }, icon('camera', 15), h('span', { class: 'lbl' }, t('anglesButton')));
  const aiProjectBtn = h('button', { class: 'small quiet player-ai-project hidden', title: t('aiEditProjectHint'), onclick: () => { video.pause(); options.onAiProject?.(clip); } }, icon('sparkle', 15), h('span', { class: 'lbl' }, t('aiEditProject')));
  // Export na sítě: v úpravách s vybraným úsekem, jinak celý klip.
  const shareBtn = h(
    'button',
    {
      class: 'small quiet player-share',
      title: t('playerShareHint'),
      onclick: () => {
        if (!options.onSocialExport) return;
        video.pause();
        options.onSocialExport(clip, editing && duration > 0 && (start > 0.05 || end < duration - 0.05) ? { start, end } : null);
      },
    },
    icon('send', 15),
    h('span', { class: 'lbl' }, t('playerShare'))
  ) as HTMLButtonElement;
  const cancelUploadBtn = h(
    'button',
    { class: 'small quiet player-upload-cancel hidden', title: t('uploadCancelHint'), 'aria-label': t('uploadCancelHint'), onclick: () => options.onCancelUpload?.(clip) },
    icon('close', 14),
    h('span', { class: 'lbl' }, t('uploadCancelLong'))
  ) as HTMLButtonElement;
  /** Hvězdička a Nahrát podle klipu (oblíbený? nahrává se / nahraný?). */
  function refreshHeadButtons() {
    aiProjectBtn.classList.toggle('hidden', !clip.aiProject || !!clip.deletedAt);
    clear(favBtn);
    favBtn.append(icon(clip.favorite ? 'starFilled' : 'star', 15));
    favBtn.classList.toggle('on', !!clip.favorite);
    const favLabel = clip.favorite ? t('libraryUnfavorite') : t('libraryFavorite');
    favBtn.title = favLabel;
    favBtn.setAttribute('aria-label', favLabel);
    favBtn.setAttribute('aria-pressed', clip.favorite ? 'true' : 'false');
    const u = clip.upload;
    // Nahraný klip má v hlavičce "Kopírovat odkaz"; rozjetý jen stav (nahrává se / čeká).
    uploadBtn.classList.toggle('hidden', u?.state === 'done' || !!clip.deletedAt);
    // Rozjeté / čekající nahrávání jde zrušit přímo odsud.
    cancelUploadBtn.classList.toggle('hidden', !(u?.state === 'uploading' || u?.state === 'queued' || u?.state === 'paused') || !!clip.deletedAt);
    clear(uploadBtn);
    if (u?.state === 'uploading') {
      uploadBtn.disabled = true;
      uploadBtn.append(h('span', { class: 'spin' }), h('span', { class: 'lbl' }, t('uploadUploading', { percent: u.percent })));
    } else if (u?.state === 'queued') {
      uploadBtn.disabled = true;
      uploadBtn.append(icon('upload', 15), h('span', { class: 'lbl' }, t('uploadQueued')));
    } else if (u?.state === 'paused') {
      // Čeká (hra / připojení): klik ho pošle hned, i během hraní.
      uploadBtn.disabled = false;
      uploadBtn.append(icon('upload', 15), h('span', { class: 'lbl' }, t('uploadNow')));
      uploadBtn.title = t('uploadNowHint');
    } else {
      uploadBtn.disabled = false;
      uploadBtn.append(icon('upload', 15), h('span', { class: 'lbl' }, t('libraryUpload')));
      uploadBtn.title = '';
    }
  }
  const note = h('div', { class: 'player-note hidden' });
  const trim = h('div', { class: 'trim hidden' });
  const box = h(
    'div',
    { class: 'player-box', role: 'dialog', 'aria-modal': 'true' },
    h(
      'div',
      { class: 'player-head' },
      h('div', { class: 'row', style: 'flex-wrap:nowrap;min-width:0;gap:10px' }, titleEl, positionEl),
      h(
        'div',
        { class: 'row', style: 'flex-wrap:nowrap' },
        options.onFavorite ? favBtn : null,
        options.onUpload ? uploadBtn : null,
        options.onCancelUpload ? cancelUploadBtn : null,
        options.onCopyLink ? copyBtn : null,
        options.onSocialExport ? shareBtn : null,
        options.onAngles ? anglesBtn : null,
        options.onAiProject ? aiProjectBtn : null,
        edit ? editBtn : null,
        h('button', { class: 'small quiet player-open', title: t('playerOpenExternal'), 'aria-label': t('playerOpenExternal'), onclick: () => options.onOpenExternal(clip) }, icon('external', 15), h('span', { class: 'lbl' }, t('playerOpenExternal'))),
        h('button', { class: 'small quiet player-close', title: t('playerClose'), 'aria-label': t('playerClose'), onclick: () => close() }, icon('close', 16))
      )
    ),
    stage,
    markersRow,
    layersRow,
    trim,
    note
  );
  // Šipky po stranách: předchozí / další klip v seznamu (i klávesy ↑ ↓).
  const prevBtn = h('button', { class: 'player-nav prev hidden', title: `${t('playerPrev')} (←)`, 'aria-label': t('playerPrev'), onclick: () => go(-1) }, icon('chevronLeft', 28));
  const nextBtn = h('button', { class: 'player-nav next hidden', title: `${t('playerNext')} (→)`, 'aria-label': t('playerNext'), onclick: () => go(1) }, icon('chevronRight', 28));
  const overlay = h('div', { class: 'overlay' }, prevBtn, box, nextBtn);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  function refreshNav() {
    const n = options.neighbors?.(clip.id);
    const show = !!n && n.total > 1;
    prevBtn.classList.toggle('hidden', !show);
    nextBtn.classList.toggle('hidden', !show);
    positionEl.classList.toggle('hidden', !show);
    stagePrev.classList.toggle('hidden', !show);
    stageNext.classList.toggle('hidden', !show);
    stageTitle.textContent = clip.title;
    stagePos.textContent = show && n ? `${n.index + 1} / ${n.total}` : '';
    if (!n || !show) return;
    prevBtn.disabled = !n.prev;
    nextBtn.disabled = !n.next;
    stagePrev.disabled = !n.prev;
    stageNext.disabled = !n.next;
    positionEl.textContent = `${n.index + 1} / ${n.total}`;
  }

  // ---- celá obrazovka -------------------------------------------------------------------
  /**
   * Celá obrazovka = scéna (video + šipky), ne holé video - ať jde i tam
   * přeskakovat mezi klipy. Když okno Fullscreen API odmítne, přepne se
   * přes celou obrazovku samo okno a scéna ho vyplní ("náhradní" režim).
   */
  function isFull(): boolean {
    return document.fullscreenElement === stage || stage.classList.contains('pseudo-full');
  }
  function toggleFullscreen() {
    // I holé video přes celou obrazovku (když scéna nešla) se tímhle zavře.
    if (isFull() || document.fullscreenElement) {
      exitFullscreen();
      return;
    }
    stage.requestFullscreen().catch(() => enterPseudoFullscreen());
  }
  /**
   * Video vyjmuté z celé obrazovky: vyndá se a hned vrátí na stejné místo
   * (prohlížeč ho tím pustí z vrstvy celé obrazovky). Hraje dál, nic se
   * znovu nenačítá - scéna kolem něj zůstane přes celou obrazovku.
   */
  function releaseVideo() {
    if (!video.matches(':fullscreen')) return;
    const parent = video.parentNode;
    if (!parent) return;
    const next = video.nextSibling;
    parent.removeChild(video);
    parent.insertBefore(video, next);
  }
  /** Scéna přes celou obrazovku "jako kliknutím" - volá ji hlavní proces (options.stageFullscreen). */
  const stageFullscreenHook = (): Promise<boolean> =>
    stage
      .requestFullscreen()
      .then(() => {
        releaseVideo();
        return true;
      })
      .catch(() => false);
  (window as any).__kinePlayerStageFullscreen = stageFullscreenHook;
  function enterPseudoFullscreen() {
    if (closed || !options.setWindowFullscreen) return;
    stage.classList.add('pseudo-full');
    document.body.classList.add('player-pseudo-full');
    options.setWindowFullscreen(true);
    onFullscreenChange();
  }
  function exitFullscreen() {
    releaseVideo();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    if (stage.classList.contains('pseudo-full')) {
      stage.classList.remove('pseudo-full');
      document.body.classList.remove('player-pseudo-full');
      options.setWindowFullscreen?.(false);
      onFullscreenChange();
    }
  }
  // Ovládání se při přehrávání po chvíli bez pohybu myši schová (jako v přehrávačích); přes celou
  // obrazovku i šipky, název a kurzor. Při pauze, s myší na liště a s otevřenou nabídkou zůstává.
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let overControls = false;
  let seekDragging = false;
  const hideSoon = (ms = 2500) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (closed || video.paused || overControls || seekDragging || !rateMenu.classList.contains('hidden')) return;
      stage.classList.add('controls-idle');
      if (isFull()) stage.classList.add('idle');
    }, ms);
  };
  const wake = () => {
    stage.classList.remove('idle', 'controls-idle');
    hideSoon();
  };
  stage.addEventListener('mousemove', wake);
  // Myš pryč z videa (mimo celou obrazovku): při přehrávání se lišta schová hned.
  stage.addEventListener('mouseleave', () => {
    if (!video.paused && !isFull()) hideSoon(400);
  });
  controls.addEventListener('mouseenter', () => {
    overControls = true;
  });
  controls.addEventListener('mouseleave', () => {
    overControls = false;
  });
  // Po kliknutí myší tlačítko (nebo hlasitost) lišty fokus nedrží - mezerník a šipky pak dál
  // ovládají video, ne naposledy zmáčknuté tlačítko.
  controls.addEventListener('mouseup', () => {
    setTimeout(() => {
      const el = document.activeElement as HTMLElement | null;
      if (el && el !== document.body && controls.contains(el)) el.blur();
    }, 0);
  });
  const onFullscreenChange = () => {
    if (closed) return;
    // Ikona celé obrazovky ve videu (vpravo dole) dá přes celou obrazovku holé video.
    if (document.fullscreenElement === video) {
      if (stage.classList.contains('fullscreen')) {
        // ...zmáčknutá v celé obrazovce scény = ven (ikona tam ukazuje "zmenšit").
        exitFullscreen();
        return;
      }
      // ...mimo ni = celá obrazovka, ale scéna se šipkami na další klip, ne holé video.
      // Kliknutí už prohlížeč "spotřeboval", takže scénu zapne hlavní proces.
      stage
        .requestFullscreen()
        .then(releaseVideo)
        .catch(() => options.stageFullscreen?.());
      return;
    }
    const full = isFull();
    stage.classList.toggle('fullscreen', full);
    refreshFullButton();
    wake();
    onResize();
  };
  document.addEventListener('fullscreenchange', onFullscreenChange);
  video.addEventListener('dblclick', (e) => {
    e.preventDefault();
    // Chromium dvojklikem sám dá přes celou obrazovku holé video a "kliknutí" si tím vezme -
    // to pak převezme onFullscreenChange (scéna, nebo ven). Tady jen když to neudělal.
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (activation && !activation.isActive) return;
    toggleFullscreen();
  });
  function go(direction: -1 | 1) {
    const n = options.neighbors?.(clip.id);
    const target = direction < 0 ? n?.prev : n?.next;
    if (target && !saving) show(target);
  }
  /** Jiný klip ve stejné vrstvě: úpravy se zavřou, video se vymění, titulek a šipky se srovnají. */
  function show(next: Clip) {
    if (closed) return;
    clip = { ...next };
    options.onClipChange?.(clip);
    duration = clip.durationSeconds > 0 ? clip.durationSeconds : 0;
    start = 0;
    end = duration;
    confirmReplace = false;
    if (editing) toggleEdit(false);
    // Rychlost přehrávání patří ke klipu, na který se hráč dívá - další klip hraje zase normálně (1×).
    viewRate = 1;
    applyRate();
    toggleRateMenu(false);
    titleEl.textContent = clip.title;
    titleEl.title = clip.title;
    showCopy();
    refreshHeadButtons();
    note.classList.add('hidden');
    syncAudioChoice();
    loadVideo(false);
    renderMarkers();
    layout();
    refreshNav();
    // Pozadí skla podle klipu (Vzhled -> Barvy podle obrazu).
    if (clip.thumb) followImage(fileUrl(clip.thumb));
  }
  // Hlasitost jako minule; každá změna se uloží (ne ztlumení náhledu "bez zvuku" v úpravách).
  const remembered = loadVolume();
  if (remembered) {
    video.volume = remembered.volume;
    video.muted = remembered.muted;
  }
  /** Náhled ztlumený jen kvůli "bez zvuku" (prohlížeč bez přepínání stop) - a jak to měl hráč předtím. */
  let previewSilenced = false;
  let userMuted = video.muted;
  video.addEventListener('volumechange', () => {
    refreshVolume();
    if (previewSilenced) return;
    userMuted = video.muted;
    saveVolume(video.volume, video.muted);
  });

  // ---- ovládání videa (lišta dole) ------------------------------------------------------
  /** Čas na liště: m:ss (h:mm:ss u dlouhé nahrávky). */
  function clock(seconds: number): string {
    const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return hh > 0 ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  }
  function togglePlay() {
    if (broken) return;
    if (video.paused || video.ended) void video.play().catch(() => undefined);
    else video.pause();
  }
  function refreshPlay() {
    const paused = video.paused || video.ended;
    clear(playBtn);
    playBtn.append(icon(paused ? 'play' : 'pauseFilled', 20));
    const label = `${paused ? t('playerPlay') : t('playerPause')} (K)`;
    playBtn.title = label;
    playBtn.setAttribute('aria-label', label);
  }
  function setVolume(value: number) {
    const v = clamp(value, 0, 1);
    video.volume = v;
    video.muted = v === 0;
  }
  function toggleMute() {
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 0.5;
    } else video.muted = true;
  }
  function refreshVolume() {
    const silent = video.muted || video.volume === 0;
    clear(muteBtn);
    muteBtn.append(icon(silent ? 'volumeOff' : 'volume', 20));
    const label = `${silent ? t('playerUnmute') : t('playerMute')} (M)`;
    muteBtn.title = label;
    muteBtn.setAttribute('aria-label', label);
    const level = silent ? 0 : video.volume;
    volumeRange.value = String(level);
    volumeRange.style.setProperty('--level', `${Math.round(level * 100)}%`);
  }
  function refreshFullButton() {
    const full = isFull();
    clear(fullBtn);
    fullBtn.append(icon(full ? 'shrink' : 'expand', 19));
    const label = `${full ? t('playerExitFullscreen') : t('playerFullscreen')} (F)`;
    fullBtn.title = label;
    fullBtn.setAttribute('aria-label', label);
  }
  /** Délka videa pro lištu (dokud nejsou metadata, z knihovny). */
  const totalTime = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration);
  /** Posuvník a čas podle místa přehrávání (a kolik je načteno). */
  function refreshSeek() {
    const total = totalTime();
    const now = clamp(video.currentTime || 0, 0, total || 0);
    const share = total > 0 ? now / total : 0;
    seekPlayed.style.width = `${share * 100}%`;
    seekThumb.style.left = `${share * 100}%`;
    let loaded = 0;
    try {
      for (let i = 0; i < video.buffered.length; i++) {
        if (video.buffered.start(i) <= now + 0.5) loaded = Math.max(loaded, video.buffered.end(i));
      }
    } catch {
      loaded = 0;
    }
    seekBuffered.style.width = total > 0 ? `${clamp(loaded / total, 0, 1) * 100}%` : '0%';
    timeNow.textContent = clock(now);
    timeAll.textContent = clock(total);
    seekBar.setAttribute('aria-valuemax', String(Math.round(total)));
    seekBar.setAttribute('aria-valuenow', String(Math.round(now)));
    seekBar.setAttribute('aria-valuetext', `${clock(now)} / ${clock(total)}`);
  }
  /** Momenty nahrávky jako značky na posuvníku. */
  function layoutSeekTicks() {
    clear(seekTicks);
    const total = totalTime();
    if (total <= 0) return;
    for (const m of markerList()) seekTicks.append(h('span', { style: `left:${(clamp(m.time, 0, total) / total) * 100}%`, title: String(m.label ?? '') }));
  }
  const seekTime = (clientX: number) => {
    const r = seekBar.getBoundingClientRect();
    const total = totalTime();
    if (r.width <= 0 || total <= 0) return 0;
    return clamp(((clientX - r.left) / r.width) * total, 0, total);
  };
  // Tažení po posuvníku: přehrávání skáče, kam ukazuje myš; najetí ukáže čas.
  seekBar.addEventListener('pointerdown', (e) => {
    if (broken || e.button !== 0) return;
    e.preventDefault();
    seekBar.setPointerCapture(e.pointerId);
    seekDragging = true;
    seekBar.classList.add('dragging');
    const move = (ev: PointerEvent) => {
      video.currentTime = seekTime(ev.clientX);
      refreshSeek();
      layoutPlayhead();
    };
    const up = (ev: PointerEvent) => {
      try {
        seekBar.releasePointerCapture(ev.pointerId);
      } catch {
        // už puštěno
      }
      seekDragging = false;
      seekBar.classList.remove('dragging');
      seekBar.removeEventListener('pointermove', move);
      seekBar.removeEventListener('pointerup', up);
      seekBar.removeEventListener('pointercancel', up);
      wake();
    };
    seekBar.addEventListener('pointermove', move);
    seekBar.addEventListener('pointerup', up);
    seekBar.addEventListener('pointercancel', up);
    move(e);
  });
  seekBar.addEventListener('pointermove', (e) => {
    const total = totalTime();
    if (total <= 0) return;
    const r = seekBar.getBoundingClientRect();
    const x = clamp(e.clientX - r.left, 0, r.width);
    seekTip.textContent = clock(seekTime(e.clientX));
    seekTip.style.left = `${clamp(x, 22, Math.max(22, r.width - 22))}px`;
    seekTip.classList.remove('hidden');
  });
  seekBar.addEventListener('pointerleave', () => seekTip.classList.add('hidden'));
  // Klik do obrazu = přehrát / pozastavit (dvojklik = celá obrazovka - přehrávání se tím přepne dvakrát, zůstane).
  video.addEventListener('click', () => togglePlay());
  video.addEventListener('play', () => {
    refreshPlay();
    hideSoon();
  });
  video.addEventListener('pause', () => {
    refreshPlay();
    wake();
  });
  video.addEventListener('ended', refreshPlay);
  video.addEventListener('timeupdate', refreshSeek);
  video.addEventListener('progress', refreshSeek);
  video.addEventListener('durationchange', () => {
    refreshSeek();
    layoutSeekTicks();
  });
  refreshPlay();
  refreshVolume();
  refreshFullButton();

  // ---- rychlost přehrávání ----------------------------------------------------------------
  /** Rychlost, kterou video hraje: v úpravách ta, se kterou se klip uloží (náhled), jinak ta z tlačítka. */
  function applyRate() {
    const rate = editing ? speed : viewRate;
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
    rateValue.textContent = `${rateFormat.format(rate)}×`;
    rateChip.classList.toggle('changed', rate !== 1);
    rateItems.forEach((btn, i) => {
      const on = PLAYER_RATES[i] === rate;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  function setViewRate(value: number, fromMenu = false) {
    viewRate = value;
    applyRate();
    if (fromMenu) toggleRateMenu(false);
  }
  function toggleRateMenu(open = rateMenu.classList.contains('hidden')) {
    rateMenu.classList.toggle('hidden', !open);
    rateChip.setAttribute('aria-expanded', open ? 'true' : 'false');
    tools.classList.toggle('menu-open', open);
  }
  /** O stupeň pomaleji / rychleji (klávesy < a >); v úpravách rychlost, se kterou se klip uloží. */
  function stepRate(dir: -1 | 1) {
    const list: readonly number[] = editing ? SPEEDS : PLAYER_RATES;
    const current = editing ? speed : viewRate;
    let idx = list.findIndex((r) => r === current);
    if (idx < 0) idx = list.indexOf(1);
    const next = list[clamp(idx + dir, 0, list.length - 1)];
    if (editing) setSpeed(next);
    else setViewRate(next);
    showNote(`${editing ? t('trimSpeed') : t('playerSpeed')}: ${rateFormat.format(next)}×`, 'ok');
  }
  stage.addEventListener('mousedown', (e) => {
    if (!rateMenu.classList.contains('hidden') && !(e.target as HTMLElement).closest('.tool-rate-wrap')) toggleRateMenu(false);
  });

  // Časová osa se staví jednou - při tažení se jen posouvají styly.
  const track = h('div', { class: 'tl-track' });
  const range = h('div', { class: 'tl-range' });
  const handleStart = h('div', { class: 'tl-handle start', title: t('trimStart') });
  const handleEnd = h('div', { class: 'tl-handle end', title: t('trimEnd') });
  const playhead = h('div', { class: 'tl-playhead' });
  /** Značky momentů nahrávky na časové ose (kde hráč zmáčkl klip). */
  const ticks = h('div', { class: 'tl-ticks' });
  // Editor (0.36.0): osa přes celou šířku okna - nahoře políčka videa, pod nimi řádek pro každou stopu
  // zvuku (hra / mikrofon / Discord) s křivkou hlasitosti. Co je mimo výběr, je ztmavené.
  const film = h('div', { class: 'tl-film' });
  const lanesEl = h('div', { class: 'tl-lanes' });
  const shadeBefore = h('div', { class: 'tl-shade' });
  const shadeAfter = h('div', { class: 'tl-shade' });
  const timeline = h('div', { class: 'tl' }, film, lanesEl, track, ticks, shadeBefore, shadeAfter, range, handleStart, handleEnd, playhead);
  /** Popisky řádků vlevo od osy: vypnout stopu, nastavit její hlasitost. */
  const laneHeads = h('div', { class: 'tl-heads' });
  let trackGains: Partial<Record<AudioSource, number>> = {};
  const startVal = h('b', {});
  const endVal = h('b', {});
  const lenVal = h('b', {});
  const muteBox = h('input', { type: 'checkbox', onchange: (e: Event) => { mute = (e.target as HTMLInputElement).checked; refreshLanes(); refreshButtons(); applyPreviewAudio(); } }) as HTMLInputElement;
  const muteLabel = h('label', { class: 'check trim-mute', style: 'align-items:center' }, muteBox, t('trimMute'));
  // Klip se samostatnými stopami: místo "bez zvuku" výběr, co v uloženém klipu bude (třeba bez vlastního hlasu).
  const audioSelect = h('select', {
    class: 'trim-audio',
    style: 'width:auto;min-height:32px;padding:4px 10px',
    title: t('trimAudioHint'),
    onchange: (e: Event) => {
      audioChoice = (e.target as HTMLSelectElement).value as AudioChoice;
      mute = audioChoice === 'none';
      refreshTrackChips();
      refreshButtons();
      applyPreviewAudio();
    },
  }) as HTMLSelectElement;
  const audioLabel = h('label', { class: 'row trim-audio-row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('trimAudio')), audioSelect);
  // Hlasitost uloženého klipu (0-200 %) a roztmívačka / zatmívačka - platí pro uložený klip, náhled hraje původní.
  const volumeVal = h('b', { class: 'trim-volume-val' }, '100 %');
  const editVolumeRange = h('input', {
    type: 'range',
    class: 'trim-volume',
    min: '0',
    max: '200',
    step: '5',
    value: '100',
    'aria-label': t('trimVolume'),
    oninput: (e: Event) => {
      editVolume = clamp(Number((e.target as HTMLInputElement).value) / 100, 0, 2);
      volumeVal.textContent = `${Math.round(editVolume * 100)} %`;
      refreshButtons();
    },
  }) as HTMLInputElement;
  // Dvojklik na posuvník = zpátky na 100 %.
  editVolumeRange.addEventListener('dblclick', () => setEditVolume(1));
  function setEditVolume(value: number) {
    editVolume = clamp(value, 0, 2);
    editVolumeRange.value = String(Math.round(editVolume * 100));
    volumeVal.textContent = `${Math.round(editVolume * 100)} %`;
    refreshButtons();
  }
  const volumeRow = h('div', { class: 'row trim-volume-row', style: 'gap:10px;align-items:center' }, h('span', { class: 'faint' }, t('trimVolume')), editVolumeRange, volumeVal);
  const fadeInBox = h('input', { type: 'checkbox', class: 'trim-fade-in', onchange: (e: Event) => { fadeIn = (e.target as HTMLInputElement).checked; refreshButtons(); } }) as HTMLInputElement;
  const fadeOutBox = h('input', { type: 'checkbox', class: 'trim-fade-out', onchange: (e: Event) => { fadeOut = (e.target as HTMLInputElement).checked; refreshButtons(); } }) as HTMLInputElement;
  const fadeRow = h(
    'div',
    { class: 'row trim-fade-row', style: 'gap:16px;align-items:center' },
    h('label', { class: 'check', style: 'align-items:center' }, fadeInBox, t('trimFadeIn')),
    h('label', { class: 'check', style: 'align-items:center' }, fadeOutBox, t('trimFadeOut'))
  );
  /** Zdroje, které má klip jako samostatné stopy (hra, mikrofon, chat). */
  function availableSources(): AudioSource[] {
    const tracks = (clip.audioTracks ?? []) as string[];
    return AUDIO_SOURCES.filter((src) => tracks.includes(src));
  }
  /** Má klip samostatné stopy (aspoň dva zdroje)? */
  function separateTracks(): boolean {
    return availableSources().length >= 2;
  }
  /** Které zdroje teď hrají (podle volby). */
  function sourcesOn(): AudioSource[] {
    const available = availableSources();
    if (mute || audioChoice === 'none') return [];
    if (audioChoice === 'mix') return available;
    const picked = String(audioChoice).split('+');
    return available.filter((src) => picked.includes(src));
  }
  /** Volba ze zapnutých zdrojů: všechny = 'mix', žádný = 'none'. */
  function choiceOf(on: AudioSource[]): AudioChoice {
    const available = availableSources();
    const picked = available.filter((src) => on.includes(src));
    if (picked.length === 0) return 'none';
    if (picked.length === available.length) return 'mix';
    return picked.join('+') as AudioChoice;
  }
  /** Nabídka zvuku v úpravách podle stop klipu (se chatem i "bez chatu" / "bez mého hlasu"). */
  function fillAudioSelect() {
    const available = availableSources();
    const label: Record<AudioSource, string> = { game: t('trimAudioGame'), mic: t('trimAudioMic'), chat: t('trimAudioChat') };
    const items: [AudioChoice, string][] = [['mix', available.includes('chat') ? t('trimAudioAll') : t('trimAudioMix')]];
    if (available.length === 3) {
      items.push(['game+mic', t('trimAudioNoChat')], ['game+chat', t('trimAudioNoVoice')]);
    }
    for (const src of available) items.push([src, label[src]]);
    items.push(['none', t('trimAudioNone')]);
    clear(audioSelect);
    for (const [value, text] of items) audioSelect.append(h('option', { value }, text));
    // Výběr, který nabídka nemá (zapnutý mikrofon + chat tlačítky) - ukáže se taky.
    if (!items.some(([v]) => v === audioChoice)) audioSelect.append(h('option', { value: audioChoice }, sourcesOn().map((src) => label[src]).join(' + ')));
  }
  /**
   * Podle stop klipu výběr zvuku, nebo jen "bez zvuku". `reset` (jiný klip) začne se vším;
   * otevření úprav nechá, co hráč vypnul tlačítky ve videu (uloží se, co slyší).
   */
  function syncAudioChoice(reset = true) {
    const separate = separateTracks();
    audioLabel.classList.toggle('hidden', !separate);
    muteLabel.classList.toggle('hidden', separate);
    if (reset || !separate) {
      audioChoice = 'mix';
      mute = false;
    }
    fillAudioSelect();
    audioSelect.value = audioChoice;
    muteBox.checked = mute;
    if (reset) trackGains = {};
    const available = availableSources();
    for (const src of AUDIO_SOURCES) sourceChips[src].classList.toggle('hidden', !separate || !available.includes(src));
    refreshTrackChips();
    applyPreviewAudio();
  }
  /** Tlačítka zdrojů zvuku podle toho, co se zrovna hraje. */
  function refreshTrackChips() {
    const on = sourcesOn();
    for (const src of AUDIO_SOURCES) {
      const active = on.includes(src);
      sourceChips[src].classList.toggle('off', !active);
      sourceChips[src].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    refreshLanes();
  }
  /** Vypne / zapne zvuk hry, mikrofon nebo chat - v náhledu hned a stejně se pak uloží v úpravách. */
  function toggleTrack(kind: AudioSource) {
    const on = sourcesOn();
    const next = on.includes(kind) ? on.filter((src) => src !== kind) : [...on, kind];
    audioChoice = choiceOf(next);
    mute = audioChoice === 'none';
    if (![...audioSelect.options].some((o) => o.value === audioChoice)) fillAudioSelect();
    audioSelect.value = audioChoice;
    refreshTrackChips();
    refreshButtons();
    applyPreviewAudio();
  }

  // Dva zdroje naráz (třeba hra + mikrofon bez chatu): prohlížeč hraje jen jednu stopu - druhou
  // pustí tichý pomocník <audio> se stejným souborem, srovnaný s videem.
  let pairAudio: HTMLAudioElement | null = null;
  let pairTrack = -1;
  /** Pomocník má zapnutou správnou stopu (do té doby hraje výchozí smíchanou - byl by slyšet chat). */
  let pairReady = false;
  function pairEnableTrack() {
    const list = (pairAudio as (HTMLAudioElement & { audioTracks?: { length: number; [index: number]: { enabled: boolean } } }) | null)?.audioTracks;
    if (!list) return;
    for (let i = 0; i < list.length; i++) if (list[i].enabled !== (i === pairTrack)) list[i].enabled = i === pairTrack;
  }
  function syncPair(force = false) {
    if (!pairAudio || pairTrack < 0) return;
    pairAudio.volume = video.volume;
    pairAudio.muted = video.muted || !pairReady;
    if (Math.abs(pairAudio.playbackRate - video.playbackRate) > 0.001) pairAudio.playbackRate = video.playbackRate;
    if (pairAudio.readyState >= 1 && (force || Math.abs(pairAudio.currentTime - video.currentTime) > 0.06)) pairAudio.currentTime = video.currentTime;
    if (video.paused || video.ended) {
      if (!pairAudio.paused) pairAudio.pause();
    } else if (pairAudio.paused) void pairAudio.play().catch(() => undefined);
  }
  function startPair(track: number) {
    const src = video.currentSrc || video.src;
    if (!src) return;
    if (!pairAudio) {
      pairAudio = new Audio();
      pairAudio.preload = 'auto';
      // Zkouška (testDriver) změří, co pomocník hraje.
      (window as unknown as { __kinePairAudio?: HTMLAudioElement }).__kinePairAudio = pairAudio;
      pairAudio.addEventListener('loadedmetadata', () => {
        pairEnableTrack();
        pairReady = true;
        syncPair(true);
      });
    }
    pairTrack = track;
    if (pairAudio.src !== src) {
      pairReady = false;
      pairAudio.src = src;
      pairAudio.load();
    } else {
      pairEnableTrack();
      syncPair(true);
    }
  }
  function stopPair() {
    pairTrack = -1;
    if (pairAudio && !pairAudio.paused) pairAudio.pause();
  }
  /** Pomocník pustí soubor z ruky (přepsání klipu, zavření, jiný klip). */
  function releasePair() {
    stopPair();
    if (!pairAudio) return;
    pairAudio.removeAttribute('src');
    pairAudio.load();
  }
  for (const ev of ['play', 'pause', 'seeked', 'ratechange', 'volumechange', 'ended']) video.addEventListener(ev, () => syncPair(ev === 'seeked'));
  video.addEventListener('timeupdate', () => syncPair());

  /**
   * Co se v náhledu hraje: stopa podle výběru (0 = smíchaná, pak samostatné - Clip.audioTracks),
   * dvojice = jedna stopa ve videu a druhá v pomocníkovi. Stopy přepíná prohlížeč (okno má
   * zapnuté AudioVideoTracks - main.ts); bez toho aspoň "bez zvuku".
   */
  function applyPreviewAudio() {
    const silent = mute || audioChoice === 'none';
    const layoutTracks: string[] = clip.audioTracks ?? [];
    const on = sourcesOn();
    const pairIdx = !silent && audioChoice !== 'mix' && on.length === 2 ? on.map((src) => layoutTracks.indexOf(src)) : null;
    const want = silent ? -1 : audioChoice === 'mix' ? 0 : pairIdx ? pairIdx[0] : Math.max(0, layoutTracks.indexOf(on[0] ?? ''));
    const list = (video as HTMLVideoElement & { audioTracks?: { length: number; [index: number]: { enabled: boolean } } }).audioTracks;
    if (list && list.length > 0) {
      let wasSilent = true;
      for (let i = 0; i < list.length; i++) if (list[i].enabled) wasSilent = false;
      for (let i = 0; i < list.length; i++) {
        const enable = i === want;
        if (list[i].enabled !== enable) list[i].enabled = enable;
      }
      // Po vypnutí všech stop pustí Chromium tutéž stopu znovu až za 1-2 s (změřeno); skok na
      // stejné místo ji rozjede hned (do 0,1 s). Přepnutí mezi stopami je rychlé i bez toho.
      if (wasSilent && want >= 0 && video.readyState >= 1 && !video.seeking) video.currentTime = video.currentTime;
      if (previewSilenced) {
        previewSilenced = false;
        video.muted = userMuted;
      }
      if (pairIdx && pairIdx[1] >= 0) startPair(pairIdx[1]);
      else stopPair();
      return;
    }
    stopPair();
    if (silent && !previewSilenced) {
      previewSilenced = true;
      userMuted = video.muted;
      video.muted = true;
    } else if (!silent && previewSilenced) {
      previewSilenced = false;
      video.muted = userMuted;
    }
  }
  const saveNewBtn = h('button', { class: 'small primary', onclick: () => void (gif ? saveGif() : save('new')) }, t('trimSaveNew'));
  const replaceBtn = h('button', { class: 'small quiet trim-replace', onclick: () => onReplaceClick() }, t('trimReplace'));
  // Formát: původní / na výšku (a kde výřez leží) / GIF.
  const formatBtns: Record<ExportFormat, HTMLButtonElement> = {
    original: h('button', { class: 'small quiet seg active', onclick: () => setFormat('original') }, t('exportOriginal')),
    vertical: h('button', { class: 'small quiet seg', onclick: () => setFormat('vertical') }, icon('phone', 14), t('exportVertical')),
    gif: h('button', { class: 'small quiet seg', onclick: () => setFormat('gif') }, t('exportGif', { max: GIF_MAX_SECONDS })),
  };
  const anchorBtns: Record<CropAnchor, HTMLButtonElement> = {
    left: h('button', { class: 'small quiet seg', onclick: () => setVertical('left') }, t('exportCropLeft')),
    center: h('button', { class: 'small quiet seg active', onclick: () => setVertical('center') }, t('exportCropCenter')),
    right: h('button', { class: 'small quiet seg', onclick: () => setVertical('right') }, t('exportCropRight')),
    blur: h('button', { class: 'small quiet seg', onclick: () => setVertical('blur') }, t('exportCropBlur')),
  };
  const anchorHint = h('span', { class: 'faint' }, t('exportVerticalHint'));
  const anchorRow = h('div', { class: 'row hidden', style: 'gap:6px' }, anchorBtns.left, anchorBtns.center, anchorBtns.right, anchorBtns.blur, anchorHint);
  const gifHint = h('p', { class: 'hint gif-hint hidden' }, t('exportGifHint', { width: GIF_WIDTH, max: GIF_MAX_SECONDS }));
  const uploadedNote = h('p', { class: 'hint hidden' }, t('trimUploadedNote'));

  // Rychlost: zpomalení / zrychlení (náhled hraje stejně rychle).
  const numberFormat = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 2 });
  const speedBtns = SPEEDS.map(
    (value) => h('button', { class: `small quiet seg ${value === 1 ? 'active' : ''}`, onclick: () => setSpeed(value) }, `${numberFormat.format(value)}×`) as HTMLButtonElement
  );
  const speedRow = h('div', { class: 'row trim-speed', style: 'gap:6px', title: t('trimSpeedHint') }, h('span', { class: 'faint', style: 'margin-right:4px' }, t('trimSpeed')), ...speedBtns);
  // Překryvy: text, obrázek, GIF kdekoli v obraze. Seznam (čipy) + nastavení vybraného.
  const addTextBtn = h('button', { class: 'small quiet trim-add-text', onclick: () => addOverlay('text') }, icon('pencil', 13), t('trimAddText')) as HTMLButtonElement;
  const addImageBtn = h('button', { class: 'small quiet trim-add-image', onclick: () => void addImageOverlay('image') }, icon('image', 13), t('trimAddImage')) as HTMLButtonElement;
  const addGifBtn = h('button', { class: 'small quiet trim-add-gif', onclick: () => (edit?.gifSearch ? toggleGifPicker() : void addImageOverlay('gif')) }, icon('sparkle', 13), 'GIF') as HTMLButtonElement;
  const addHideBtn = h('button', { class: 'small quiet trim-add-hide', title: t('trimHideHint'), onclick: () => addHide() }, icon('shield', 13), t('trimHide')) as HTMLButtonElement;
  const overlayChips = h('div', { class: 'row trim-ov-chips', style: 'gap:6px' });
  const overlayEditor = h('div', { class: 'trim-ov-editor hidden' });
  const overlayHint = h('p', { class: 'hint trim-ov-hint' }, t('trimOverlayHint'));
  // Hledání GIFů (stejný zdroj jako GIFy na Kine - Giphy přes server Kine): pole, mřížka náhledů, vlastní soubor.
  const gifQuery = h('input', { type: 'search', class: 'gif-query', placeholder: t('gifSearchPlaceholder'), 'aria-label': t('gifSearchPlaceholder') }) as HTMLInputElement;
  const gifGrid = h('div', { class: 'gif-grid' });
  const gifStatus = h('p', { class: 'hint gif-status', style: 'margin:0' });
  const gifMore = h('button', { class: 'small quiet gif-more hidden', onclick: () => void searchGifs(gifLastQuery, gifOffset) }, t('gifMore')) as HTMLButtonElement;
  const gifPicker = h(
    'div',
    { class: 'gif-picker hidden' },
    h(
      'div',
      { class: 'row', style: 'gap:6px' },
      gifQuery,
      edit?.pickImage ? h('button', { class: 'small quiet', title: t('gifOwnFile'), onclick: () => void addImageOverlay('gif') }, icon('folder', 13), t('gifOwnFile')) : null,
      h('button', { class: 'small quiet', 'aria-label': t('playerClose'), onclick: () => toggleGifPicker(false) }, icon('close', 13))
    ),
    gifStatus,
    gifGrid,
    h('div', { class: 'row', style: 'gap:8px;align-items:center' }, gifMore, h('span', { class: 'faint gif-attribution' }, 'Powered by GIPHY'))
  );
  let gifLastQuery = '';
  let gifOffset = 0;
  let gifSearchSeq = 0;
  let gifTimer: ReturnType<typeof setTimeout> | null = null;
  gifQuery.addEventListener('input', () => {
    if (gifTimer) clearTimeout(gifTimer);
    gifTimer = setTimeout(() => void searchGifs(gifQuery.value.trim(), 0), 400);
  });
  gifQuery.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (gifTimer) clearTimeout(gifTimer);
      void searchGifs(gifQuery.value.trim(), 0);
    }
    e.stopPropagation();
  });
  function toggleGifPicker(open = gifPicker.classList.contains('hidden')) {
    gifPicker.classList.toggle('hidden', !open);
    addGifBtn.classList.toggle('active', open);
    if (open) {
      gifQuery.focus();
      if (gifGrid.childElementCount === 0) void searchGifs('', 0);
    }
  }
  async function searchGifs(query: string, offset: number) {
    if (!edit?.gifSearch) return;
    const seq = ++gifSearchSeq;
    gifStatus.textContent = t('loading');
    gifMore.classList.add('hidden');
    let hits: GifHit[] = [];
    try {
      hits = await edit.gifSearch(query, offset);
    } catch (e) {
      if (seq !== gifSearchSeq || closed) return;
      const msg = errorText(e, t);
      gifStatus.textContent = /401|přihlá|logged|sign in/i.test(msg) ? t('gifNeedsLogin') : msg;
      if (offset === 0) clear(gifGrid);
      return;
    }
    if (seq !== gifSearchSeq || closed) return;
    if (offset === 0) clear(gifGrid);
    gifLastQuery = query;
    gifOffset = offset + hits.length;
    for (const hit of hits) {
      const img = h('img', { src: hit.preview.url, alt: hit.title, loading: 'lazy', draggable: 'false' });
      gifGrid.append(h('button', { class: 'gif-hit', title: hit.title, onclick: () => void useGif(hit) }, img));
    }
    gifStatus.textContent = hits.length === 0 && offset === 0 ? t('gifNone') : '';
    gifMore.classList.toggle('hidden', hits.length < 24);
  }
  async function useGif(hit: GifHit) {
    if (!edit?.gifPick || overlays.length >= OVERLAY_MAX) return;
    gifStatus.textContent = t('gifDownloading');
    try {
      const picked = await edit.gifPick(hit);
      if (closed) return;
      gifStatus.textContent = '';
      if (picked) {
        await addImageOverlay('gif', picked);
        toggleGifPicker(false);
      }
    } catch (e) {
      if (closed) return;
      gifStatus.textContent = /too-large/.test(String((e as Error)?.message ?? e)) ? t('trimOverlayTooLarge') : errorText(e, t);
    }
  }
  const overlaysRow = h(
    'div',
    { class: 'trim-section trim-pane trim-overlays hidden' },
    h('div', { class: 'row', style: 'gap:6px' }, addTextBtn, edit?.pickImage ? addImageBtn : null, edit?.pickImage || edit?.gifSearch ? addGifBtn : null, addHideBtn, h('span', { class: 'faint trim-ov-count' })),
    gifPicker,
    overlayChips,
    overlayEditor,
    overlayHint
  );
  // Kamera zvlášť: v úpravách jen vysvětlení - posouvá se přímo v obraze a při uložení se zapeče.
  const cameraRow = h('div', { class: 'trim-camera hidden' }, h('div', { class: 'row', style: 'gap:6px' }, icon('camera', 14), h('span', { class: 'faint' }, t('playerCameraTitle'))), h('p', { class: 'hint', style: 'margin:0' }, t('playerCameraEditHint')));
  // Výstup: formát, výřez, rychlost.
  const outputPane = h(
    'div',
    { class: 'trim-section trim-pane trim-output' },
    h('div', { class: 'row', style: 'gap:6px' }, h('span', { class: 'faint trim-label' }, t('exportFormat')), formatBtns.original, formatBtns.vertical, edit?.gif ? formatBtns.gif : null),
    anchorRow,
    gifHint,
    speedRow,
    cameraRow
  );
  const denoiseBox = h('input', { type: 'checkbox', class: 'trim-denoise', onchange: (e: Event) => { denoise = (e.target as HTMLInputElement).checked; refreshButtons(); } }) as HTMLInputElement;
  const levelingBox = h('input', { type: 'checkbox', class: 'trim-leveling', onchange: (e: Event) => { leveling = (e.target as HTMLInputElement).checked; refreshButtons(); } }) as HTMLInputElement;
  const cleanRow = h('div', { class: 'row trim-clean', style: 'gap:14px;flex-wrap:wrap', title: t('trimCleanHint') }, h('label', { class: 'check', style: 'align-items:center' }, denoiseBox, t('trimDenoise')), h('label', { class: 'check', style: 'align-items:center' }, levelingBox, t('trimLeveling')));
  // Zvuk: co v klipu zůstane, hlasitost, roztmívačka a zatmívačka.
  const soundPane = h('div', { class: 'trim-section trim-pane trim-sound hidden' }, h('div', { class: 'row', style: 'gap:16px;align-items:center' }, audioLabel, muteLabel), volumeRow, fadeRow, cleanRow, h('p', { class: 'hint trim-sound-hint' }, t('trimSoundHint')));
  // Efekty: vzhled barev, najetí, filmové pruhy a údery přesně v místě, kde stojí ukazatel.
  const fxPane = h('div', { class: 'trim-section trim-pane trim-effects hidden' });
  const fxFlash = h('div', { class: 'player-fx-flash', 'aria-hidden': 'true' });
  const fxBars = h('div', { class: 'player-fx-bars hidden', 'aria-hidden': 'true' }, h('i'), h('i'));
  const gradeView = new GradePreview();
  const compare = new Compare(
    video,
    () => {
      // Jen barvy: bez filtru a ladění není co porovnávat.
      if (!editing || editTab !== 'effects' || gif || !(clipFx.filter || clipFx.grade)) return null;
      const box = videoBox();
      const st = stage.getBoundingClientRect();
      const fit = Math.min(box.width / (video.videoWidth || 16), box.height / (video.videoHeight || 9));
      const w = (video.videoWidth || 16) * fit;
      const hh = (video.videoHeight || 9) * fit;
      return { left: box.left - st.left + (box.width - w) / 2, top: box.top - st.top + (box.height - hh) / 2, width: w, height: hh };
    },
    { before: t('compareBefore'), after: t('compareAfter'), slide: t('compareSlide') }
  );
  video.after(gradeView.vignette, fxBars, compare.el, fxFlash);
  /** Posuvníky kamery (karta Efekty) - sledují ukazatel. */
  let camera: ReturnType<typeof cameraControls> | null = null;
  let colorsOpen = false;
  let cameraOpen = false;
  const hasFx = () => Object.keys(sanitizeCutFx(clipFx)).length > 0;
  function setClipFx(patch: Partial<AiCutFx>, redraw = true) {
    clipFx = sanitizeCutFx({ ...clipFx, ...patch });
    if (redraw) drawFxPane();
    previewFx();
    refreshButtons();
  }
  function drawFxPane() {
    clear(fxPane);
    const seg = (active: boolean, label: string, onclick: () => void, cls = '') => h('button', { class: `small quiet seg ${active ? 'active' : ''} ${cls}`, onclick }, label);
    const check = (key: 'bars' | 'blur' | 'push', label: string) => {
      const input = h('input', { type: 'checkbox', class: `trim-fx-${key}` }) as HTMLInputElement;
      input.checked = key === 'push' ? !!clipFx.push : clipFx[key] === true;
      input.addEventListener('change', () => setClipFx(key === 'push' ? { zoom: input.checked ? 1.15 : undefined, push: input.checked } : { [key]: input.checked }));
      return h('label', { class: 'check', style: 'align-items:center' }, input, label);
    };
    const hits = clipFx.hits ?? [];
    const section = (label: string, ic: 'palette' | 'expand', on: boolean, open: boolean, toggle: (open: boolean) => void, ...body: HTMLElement[]) => {
      const el = h('details', { class: `trim-more trim-more-${ic}`, open: open || undefined }, h('summary', {}, icon(ic, 13), label, on ? h('i', { class: 'trim-more-dot' }) : null), ...body) as HTMLDetailsElement;
      el.addEventListener('toggle', () => toggle(el.open));
      return el;
    };
    fxPane.append(
      h('div', { class: 'row', style: 'gap:8px;align-items:center' }, h('span', { class: 'faint trim-label grow' }, t('aiFxFilter')), compare.button(t('compareButton'))),
      h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, seg(!clipFx.filter, t('aiFxOff'), () => setClipFx({ filter: undefined })), ...AI_FILTERS.map((f) => seg(clipFx.filter === f, t(`aiFilter_${f}` as Key), () => setClipFx({ filter: f }), `trim-filter-${f}`))),
      h('div', { class: 'row', style: 'gap:14px;flex-wrap:wrap' }, check('push', t('aiFxPush')), check('bars', t('aiFxBars')), check('blur', t('aiFxBlur'))),
      section(t('gradeTitle'), 'palette', !!clipFx.grade, colorsOpen, (o) => (colorsOpen = o), gradeControls(t, clipFx.grade, (g) => setClipFx({ grade: g ?? undefined }, false))),
      section(t('cameraTitle'), 'expand', !!clipFx.keys, cameraOpen, (o) => (cameraOpen = o), h('p', { class: 'hint', style: 'margin:0' }, t('cameraHint')), (camera = cameraControls(t, clipFx.keys, () => video.currentTime || 0, (at) => { video.pause(); video.currentTime = at; }, (keys) => { video.pause(); setClipFx({ keys: keys ?? undefined }, false); }, formatTime)).el),
      h('span', { class: 'faint trim-label' }, t('trimHitsHere')),
      h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, ...AI_HIT_KINDS.map((kind) => h('button', { class: `small quiet trim-hit-${kind}`, disabled: hits.length >= AI_HITS_MAX, onclick: () => setClipFx({ hits: [...hits, { at: Math.round(clamp(video.currentTime || 0, start, end) * 100) / 100, kind }] }) }, `+ ${t(`aiHit_${kind}` as Key)}`))),
      ...(hits.length > 0
        ? [h('div', { class: 'row trim-hits', style: 'gap:6px;flex-wrap:wrap' }, ...hits.map((hit, i) => h('span', { class: 'chip' }, h('button', { class: 'link-btn', title: t('aiPlayCut'), onclick: () => { video.currentTime = Math.max(0, hit.at - 0.8); void video.play().catch(() => undefined); } }, `${formatDuration(hit.at)} ${t(`aiHit_${hit.kind}` as Key)}`), h('button', { class: 'small quiet', 'aria-label': t('aiSceneRemove'), onclick: () => setClipFx({ hits: hits.filter((_, j) => j !== i) }) }, icon('close', 11)))))]
        : [])
    );
  }
  /** Náhled efektů: barvy a najetí přibližně (CSS), údery ve stejný okamžik a stejně silné jako ve výsledku. */
  function previewFx() {
    const on = editing && editTab !== 'subs' && !gif && hasFx();
    fxBars.classList.toggle('hidden', !on || !clipFx.bars);
    if (!on) {
      video.style.filter = '';
      video.style.transform = '';
      video.style.clipPath = '';
      gradeView.css(null);
      fxFlash.style.opacity = '0';
      return;
    }
    const at = video.currentTime || 0;
    const m = hitMotionAt({ hits: clipFx.hits }, at);
    const push = clipFx.push && clipFx.zoom && end > start ? 1 + (clipFx.zoom - 1) * clamp((at - start) / (end - start), 0, 1) : 1;
    // Stejné pořadí jako ve výsledku: nejdřív ladění barev, pak filtr.
    video.style.filter = [gradeView.css(clipFx.grade), fxPreview({ filter: clipFx.filter }).filter].filter(Boolean).join(' ');
    camera?.refresh();
    const box = videoBox();
    const fit = Math.min(box.width / (video.videoWidth || 16), box.height / (video.videoHeight || 9));
    const pic = { w: (video.videoWidth || 16) * fit, h: (video.videoHeight || 9) * fit };
    const cam = cameraCss(clipFx.keys, at, pic);
    const hit = video.paused ? '' : `translate(${(-m.x * pic.w).toFixed(2)}px, ${(-m.y * pic.h).toFixed(2)}px) scale(${(m.zoom * push).toFixed(4)})`;
    video.style.transform = `${cam} ${hit}`.trim();
    // Přiblížený obraz nesmí přetéct přes ovládání a karty: ořízne se přesně na původní plochu obrazu.
    if (video.style.transform) {
      const k = new DOMMatrix(video.style.transform);
      const inset = (full: number, size: number, shift: number, side: 1 | -1) => (full / 2 - (size / 2 - side * shift) / k.a).toFixed(1);
      video.style.clipPath = `inset(${inset(box.height, pic.h, k.f, -1)}px ${inset(box.width, pic.w, k.e, 1)}px ${inset(box.height, pic.h, k.f, 1)}px ${inset(box.width, pic.w, k.e, -1)}px)`;
    } else video.style.clipPath = '';
    // Tmavé okraje leží na obrazu, ne na celé scéně.
    const st = stage.getBoundingClientRect();
    Object.assign(gradeView.vignette.style, { left: `${box.left - st.left + (box.width - pic.w) / 2}px`, top: `${box.top - st.top + (box.height - pic.h) / 2}px`, width: `${pic.w}px`, height: `${pic.h}px`, right: 'auto', bottom: 'auto' });
    fxFlash.style.opacity = video.paused ? '0' : Math.min(0.9, m.flash).toFixed(3);
  }
  // Karty úprav: jedna věc na očích místo tří rámečků pod sebou; tečka = na kartě je něco změněno.
  const panes: Record<EditTab, HTMLElement> = { format: outputPane, effects: fxPane, sound: soundPane, overlays: overlaysRow, subs: subsPane?.el ?? h('div', { class: 'hidden' }) };
  const tabDots: Record<EditTab, HTMLElement> = { format: h('i', { class: 'trim-tab-dot hidden' }), effects: h('i', { class: 'trim-tab-dot hidden' }), sound: h('i', { class: 'trim-tab-dot hidden' }), overlays: h('i', { class: 'trim-tab-dot hidden' }), subs: h('i', { class: 'trim-tab-dot hidden' }) };
  const tabBtns: Record<EditTab, HTMLButtonElement> = {
    format: h('button', { class: 'trim-tab active', role: 'tab', 'data-tab': 'format', onclick: () => setEditTab('format') }, icon('film', 14), t('trimTabFormat'), tabDots.format) as HTMLButtonElement,
    effects: h('button', { class: 'trim-tab', role: 'tab', 'data-tab': 'effects', onclick: () => setEditTab('effects') }, icon('sparkle', 14), t('trimTabEffects'), tabDots.effects) as HTMLButtonElement,
    sound: h('button', { class: 'trim-tab', role: 'tab', 'data-tab': 'sound', onclick: () => setEditTab('sound') }, icon('volume', 14), t('trimAudio'), tabDots.sound) as HTMLButtonElement,
    overlays: h('button', { class: 'trim-tab', role: 'tab', 'data-tab': 'overlays', onclick: () => setEditTab('overlays') }, icon('pencil', 14), t('trimOverlays'), tabDots.overlays) as HTMLButtonElement,
    subs: h('button', { class: `trim-tab${subsPane ? '' : ' hidden'}`, role: 'tab', 'data-tab': 'subs', onclick: () => setEditTab('subs') }, icon('chat', 14), t('subsTab'), tabDots.subs) as HTMLButtonElement,
  };
  function setEditTab(tab: EditTab) {
    const before = editTab !== tab && editing ? glideRect(tabBtns[editTab]) : null;
    editTab = tab;
    for (const key of Object.keys(panes) as EditTab[]) {
      panes[key].classList.toggle('hidden', key !== tab || (key === 'overlays' && gif));
      tabBtns[key].classList.toggle('active', key === tab);
      tabBtns[key].setAttribute('aria-selected', key === tab ? 'true' : 'false');
    }
    if (tab !== 'overlays') toggleGifPicker(false);
    // Podtržení přejede ze staré karty na novou.
    const bar = tabBtns[tab].parentElement;
    if (before && bar) glide(bar, before, tabBtns[tab]);
  }
  /** Tečka u karty, na které je něco jinak než ve výchozím stavu. */
  function refreshTabDots() {
    tabDots.format.classList.toggle('hidden', !vertical && !gif && speed === 1);
    tabDots.effects.classList.toggle('hidden', !hasFx());
    tabDots.sound.classList.toggle('hidden', !mute && audioChoice === 'mix' && Math.abs(editVolume - 1) < 0.005 && !fadeIn && !fadeOut && !denoise && !leveling);
    tabDots.overlays.classList.toggle('hidden', !hasOverlays());
    tabDots.subs.classList.toggle('hidden', !subsPane?.hasLines());
  }
  const undoBtn = h('button', { class: 'small quiet trim-undo', title: t('aiTlUndo'), 'aria-label': t('aiTlUndo'), disabled: true, onclick: () => travelHistory(true) }, icon('undo', 13)) as HTMLButtonElement;
  const redoBtn = h('button', { class: 'small quiet trim-redo', title: t('aiTlRedo'), 'aria-label': t('aiTlRedo'), disabled: true, onclick: () => travelHistory(false) }, icon('undo', 13)) as HTMLButtonElement;
  const stepBtn = (dir: -1 | 1) =>
    h(
      'button',
      {
        class: 'small quiet trim-step',
        title: t('trimStepHint'),
        'aria-label': t('trimStepHint'),
        onclick: () => {
          video.pause();
          video.currentTime = clamp((video.currentTime || 0) + dir * 0.1, 0, duration || 0);
        },
      },
      dir < 0 ? '−0,1 s' : '+0,1 s'
    );
  // Editor (0.36.0): vpravo nástroje (karty) a uložení, dole přes celou šířku časová osa. Na úzkém okně
  // se obojí skládá pod video jako dřív (style.css .player-box.editing).
  const tools2 = h(
    'div',
    { class: 'trim-side' },
    h('div', { class: 'trim-tabs', role: 'tablist' }, tabBtns.format, tabBtns.effects, tabBtns.sound, tabBtns.overlays, tabBtns.subs),
    h('div', { class: 'trim-side-body' }, outputPane, fxPane, soundPane, overlaysRow, panes.subs),
    h('div', { class: 'trim-actions' }, uploadedNote, saveNewBtn, replaceBtn)
  );
  const bottom = h(
    'div',
    { class: 'trim-bottom' },
    h(
      'div',
      { class: 'trim-vals' },
      h('button', { class: 'small trim-play', title: t('trimPlaySelection'), onclick: () => playSelection() }, icon('play', 13), t('trimPlaySelection')),
      h('button', { class: 'small quiet trim-set-start', title: t('trimHint'), onclick: () => setStart(video.currentTime) }, t('trimSetStart')),
      h('button', { class: 'small quiet trim-set-end', title: t('trimHint'), onclick: () => setEnd(video.currentTime) }, t('trimSetEnd')),
      h('span', { class: 'trim-steps' }, stepBtn(-1), stepBtn(1)),
      h('span', { class: 'trim-steps trim-history' }, undoBtn, redoBtn),
      edit?.thumbnail ? h('button', { class: 'small quiet thumb-frame', title: t('thumbFrameHint'), onclick: () => void useFrameAsThumb() }, icon('image', 14), t('thumbFrame')) : null,
      h('span', { class: 'grow' }),
      h('span', { class: 'faint trim-keys' }, t('trimKeysHint')),
      h('span', { class: 'trim-times faint' }, startVal, ' – ', endVal, ' · ', lenVal)
    ),
    h('div', { class: 'tl-wrap' }, laneHeads, timeline)
  );
  trim.append(tools2, bottom);

  // ---- řádky stop a políčka videa ------------------------------------------------------------
  type Lane = { kind: AudioSource | 'mix'; head: HTMLElement; row: HTMLElement; canvas: HTMLCanvasElement; button: HTMLButtonElement; gain: HTMLInputElement | null; peaks: number[] | null };
  let lanes: Lane[] = [];
  let laneRun = 0;
  const laneIcon = { game: 'volume', mic: 'mic', chat: 'chat', mix: 'volume' } as const;
  /** Řádky podle stop klipu; křivky a políčka se dopočítají na pozadí. */
  function buildLanes() {
    const run = ++laneRun;
    clear(laneHeads);
    clear(lanesEl);
    clear(film);
    laneHeads.append(h('div', { class: 'tl-head film' }, icon('film', 14), h('span', {}, t('editLaneVideo'))));
    const kinds: (AudioSource | 'mix')[] = separateTracks() ? availableSources() : ['mix'];
    const names = { game: t('editLaneGame'), mic: t('editLaneMic'), chat: t('editLaneChat'), mix: t('trimAudio') };
    lanes = kinds.map((kind) => {
      const button = h('button', { class: 'tl-mute', title: names[kind], onclick: () => {
        if (kind === 'mix') { mute = !mute; muteBox.checked = mute; refreshLanes(); refreshButtons(); applyPreviewAudio(); } else toggleTrack(kind);
      } }, icon(laneIcon[kind], 14), h('span', {}, names[kind])) as HTMLButtonElement;
      const gain = kind === 'mix' ? null : (h('input', {
        type: 'range', class: 'tl-gain', min: '0', max: '200', step: '5', value: '100', 'aria-label': `${t('trimVolume')}: ${names[kind]}`, title: '100 %',
        oninput: (e: Event) => {
          const v = Number((e.target as HTMLInputElement).value) / 100;
          if (Math.abs(v - 1) < 0.005) delete trackGains[kind];
          else trackGains[kind] = v;
          refreshLanes();
          refreshButtons();
        },
        ondblclick: () => { delete trackGains[kind]; refreshLanes(); refreshButtons(); },
      }) as HTMLInputElement);
      const canvas = h('canvas', { class: 'tl-wave' }) as HTMLCanvasElement;
      const row = h('div', { class: `tl-lane ${kind}` }, canvas);
      const head = h('div', { class: `tl-head ${kind}` }, button, gain);
      laneHeads.append(head);
      lanesEl.append(row);
      return { kind, head, row, canvas, button, gain, peaks: null };
    });
    timeline.style.setProperty('--lanes', String(lanes.length));
    refreshLanes();
    const forClip = clip;
    void edit?.peaks?.(forClip).then((list) => {
      if (closed || run !== laneRun) return;
      for (const lane of lanes) lane.peaks = list.find((x) => x.kind === lane.kind)?.peaks ?? null;
      drawWaves();
    }, () => undefined);
    void buildFilm(run, forClip);
  }
  /** Zapnuté / vypnuté stopy a jejich hlasitost na řádcích. */
  function refreshLanes() {
    if (!lanes?.length) return;
    const on = sourcesOn();
    for (const lane of lanes) {
      const active = lane.kind === 'mix' ? !mute : on.includes(lane.kind);
      lane.head.classList.toggle('off', !active);
      lane.row.classList.toggle('off', !active);
      lane.button.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (lane.gain && lane.kind !== 'mix') {
        const v = Math.round((trackGains[lane.kind] ?? 1) * 100);
        lane.gain.value = String(v);
        lane.gain.title = `${v} %`;
        lane.gain.disabled = !active;
      }
    }
    drawWaves();
  }
  function drawWaves() {
    for (const lane of lanes) {
      const w = Math.round(lane.row.clientWidth);
      const hgt = Math.round(lane.row.clientHeight);
      if (w < 10 || hgt < 6) continue;
      const k = Math.min(2, window.devicePixelRatio || 1);
      lane.canvas.width = Math.round(w * k);
      lane.canvas.height = Math.round(hgt * k);
      const ctx = lane.canvas.getContext('2d');
      if (!ctx || !lane.peaks) continue;
      ctx.fillStyle = getComputedStyle(lane.row).color;
      const gain = lane.kind === 'mix' ? 1 : trackGains[lane.kind] ?? 1;
      const bar = 3 * k;
      const count = Math.floor(lane.canvas.width / bar);
      const mid = lane.canvas.height / 2;
      for (let i = 0; i < count; i++) {
        const from = Math.floor((i * lane.peaks.length) / count);
        const to = Math.max(from + 1, Math.floor(((i + 1) * lane.peaks.length) / count));
        let peak = 0;
        for (let j = from; j < to && j < lane.peaks.length; j++) peak = Math.max(peak, lane.peaks[j]);
        // Odmocnina: tichá řeč je na ose vidět, i když hra křičí.
        const half = Math.max(k * 0.75, Math.sqrt(Math.min(1, peak * gain)) * (mid - k));
        ctx.fillRect(i * bar, mid - half, 2 * k, half * 2);
      }
    }
  }
  /** Políčka videa: vlastní skryté video přeskáče klip a každý snímek nakreslí do plátna. */
  let filmVideo: HTMLVideoElement | null = null;
  function stopFilm() {
    const v = filmVideo;
    filmVideo = null;
    if (!v) return;
    v.removeAttribute('src');
    v.load();
  }
  async function buildFilm(run: number, forClip: Clip) {
    stopFilm();
    const total = forClip.durationSeconds;
    if (!(total > 0)) return;
    const count = 14;
    const cells = Array.from({ length: count }, () => h('canvas', { class: 'tl-cell', width: '160', height: '90' }) as HTMLCanvasElement);
    film.append(...cells);
    const v = h('video', { muted: true, preload: 'auto', playsinline: true }) as HTMLVideoElement;
    v.muted = true;
    filmVideo = v;
    const wait = (event: string) => new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => { window.clearTimeout(timer); v.removeEventListener(event, good); v.removeEventListener('error', bad); resolve(ok); };
      const good = () => done(true);
      const bad = () => done(false);
      const timer = window.setTimeout(() => done(false), 4000);
      v.addEventListener(event, good);
      v.addEventListener('error', bad);
    });
    v.src = fileUrl(forClip.file);
    if (!(await wait('loadeddata'))) return stopFilm();
    for (let i = 0; i < count; i++) {
      if (closed || !editing || run !== laneRun || filmVideo !== v) return;
      const seeked = wait('seeked');
      v.currentTime = Math.min(total - 0.05, ((i + 0.5) * total) / count);
      if (!(await seeked)) break;
      const ctx = cells[i].getContext('2d');
      if (!ctx || !v.videoWidth) continue;
      const k = Math.max(160 / v.videoWidth, 90 / v.videoHeight);
      ctx.drawImage(v, (160 - v.videoWidth * k) / 2, (90 - v.videoHeight * k) / 2, v.videoWidth * k, v.videoHeight * k);
    }
    if (filmVideo === v) stopFilm();
  }
  const laneWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => drawWaves()) : null;
  laneWatch?.observe(lanesEl);

  syncAudioChoice();

  // ---- video ----------------------------------------------------------------------
  const fail = (why: string) => {
    broken = true;
    options.onLog?.(`přehrávač: ${why} - ${clip.file}`);
    releaseVideo();
    stage.classList.add('broken');
    clear(stage);
    stage.append(
      h(
        'div',
        { class: 'player-error' },
        h('p', {}, t('playerError', { message: why })),
        h('button', { class: 'small', onclick: () => options.onOpenExternal(clip) }, t('playerOpenExternal'))
      ),
      // I u rozbitého klipu jde přejít na další (i přes celou obrazovku).
      ...stageChrome
    );
    if (editing) toggleEdit(false);
    editBtn.disabled = true;
    ambient?.draw();
  };
  let guard: ReturnType<typeof setTimeout> | null = null;
  const loadVideo = (bust: boolean) => {
    broken = false;
    editBtn.disabled = false;
    stage.classList.remove('broken');
    clear(stage);
    stage.append(video, gradeView.vignette, fxBars, compare.el, fxFlash, pipBg, pipWrap, camWrap, shadeLeft, shadeRight, cropWin, overlayLayer, ...stageChrome);
    if (guard) clearTimeout(guard);
    releasePair();
    video.src = fileUrl(clip.file) + (bust ? `?v=${Date.now()}` : '');
    video.load();
    loadCamera(bust);
    loadPip(bust);
    renderLayers();
    // Soubor se otevřel, ale nic se nerozjelo (žádná metadata do 8 s) - taky chyba.
    guard = setTimeout(() => {
      if (video.readyState === 0 && video.isConnected && !saving) fail('no-metadata');
    }, 8000);
  };
  video.addEventListener('error', () => {
    if (saving || !video.getAttribute('src')) return;
    const err = video.error;
    fail(err ? `${MEDIA_ERRORS[err.code] ?? err.code}${err.message ? ': ' + err.message : ''}` : 'error');
  });
  video.addEventListener('loadedmetadata', () => {
    if (guard) clearTimeout(guard);
    if (Number.isFinite(video.duration) && video.duration > 0) {
      const fresh = end >= duration - 0.01 || end === 0;
      duration = video.duration;
      if (fresh) end = duration;
      end = clamp(end, Math.min(duration, start + MIN_LENGTH), duration);
    }
    layout();
    layoutTicks();
    if (overlays.length > 0) void redrawTextOverlays();
    // Nový zdroj začíná vším zvukem a rychlostí 1 - vrátit, co je vybrané.
    applyPreviewAudio();
    applyRate();
    refreshSeek();
    layoutSeekTicks();
  });
  const tick = () => {
    raf = 0;
    if (video.paused || closed) return;
    if (editing && video.currentTime >= end && video.currentTime - end < 0.35) video.currentTime = start;
    layoutPlayhead();
    if (editing) previewFx();
    if (!seekDragging) refreshSeek();
    raf = requestAnimationFrame(tick);
  };
  video.addEventListener('play', () => {
    if (!raf) raf = requestAnimationFrame(tick);
  });
  video.addEventListener('pause', layoutPlayhead);
  video.addEventListener('pause', () => previewFx());
  video.addEventListener('seeked', layoutPlayhead);
  video.addEventListener('timeupdate', () => {
    if (video.paused) layoutPlayhead();
  });

  // ---- časová osa ------------------------------------------------------------------
  const timeAt = (clientX: number) => {
    const r = track.getBoundingClientRect();
    if (r.width <= 0 || duration <= 0) return 0;
    return clamp(((clientX - r.left) / r.width) * duration, 0, duration);
  };
  const pct = (time: number) => (duration > 0 ? `${(clamp(time, 0, duration) / duration) * 100}%` : '0%');
  function layoutPlayhead() {
    playhead.style.left = pct(video.currentTime || 0);
  }
  /** Stínování mimo výřez 9:16 - podle toho, kde ve stránce video opravdu leží (může být s pruhy). */
  function layoutCrop() {
    const on = editing && !!vertical && video.videoWidth > 0 && video.videoHeight > 0;
    shadeLeft.classList.toggle('hidden', !on);
    shadeRight.classList.toggle('hidden', !on);
    cropWin.classList.toggle('hidden', !on || vertical === 'blur');
    if (!on) return;
    const box = videoBox();
    const stageBox = stage.getBoundingClientRect();
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const dw = video.videoWidth * scale;
    const dh = video.videoHeight * scale;
    const offX = box.left - stageBox.left + (box.width - dw) / 2;
    const offY = box.top - stageBox.top + (box.height - dh) / 2;
    const cropW = Math.min(video.videoWidth, (video.videoHeight * 9) / 16) * scale;
    const k = cropK();
    const cropX = (dw - cropW) * k;
    cropWin.style.left = `${offX + cropX}px`;
    cropWin.style.top = `${offY}px`;
    cropWin.style.width = `${cropW}px`;
    cropWin.style.height = `${dh}px`;
    for (const el of [shadeLeft, shadeRight]) {
      el.style.top = `${offY}px`;
      el.style.height = `${dh}px`;
      // Rozmazané pozadí: kraje se neoříznou, jen zmenší a rozmažou - stín to naznačí rozmazáním místo ztmavení.
      el.classList.toggle('blur', vertical === 'blur');
    }
    shadeLeft.style.left = `${offX}px`;
    shadeLeft.style.width = `${Math.max(0, cropX)}px`;
    shadeRight.style.left = `${offX + cropX + cropW}px`;
    shadeRight.style.width = `${Math.max(0, dw - cropX - cropW)}px`;
  }
  // ---- kamera zvlášť --------------------------------------------------------------------
  let camDuration = 0;
  let camLastSync = 0;
  let camDragging = false;
  /** Druhé video s kamerou podle klipu (nebo nic). */
  function loadCamera(bust: boolean) {
    const cam = clip.camera && !clip.camera.hidden ? clip.camera : null;
    camDuration = 0;
    if (!cam) {
      camWrap.classList.add('hidden');
      if (camVideo.getAttribute('src')) {
        camVideo.removeAttribute('src');
        camVideo.load();
      }
      return;
    }
    camWrap.classList.remove('hidden');
    camWrap.classList.toggle('mirror', cam.mirror);
    camVideo.src = fileUrl(cam.file) + (bust ? `?v=${Date.now()}` : '');
    camVideo.load();
    layoutCamera();
  }
  camVideo.addEventListener('loadedmetadata', () => {
    camDuration = Number.isFinite(camVideo.duration) ? camVideo.duration : 0;
    layoutCamera();
    syncCamera(true);
  });
  camVideo.addEventListener('error', () => {
    // Soubor kamery chybí / nejde přehrát - klip hraje dál bez ní.
    if (!camVideo.getAttribute('src')) return;
    camWrap.classList.add('hidden');
    options.onLog?.(`přehrávač: kamera zvlášť nejde přehrát - ${clip.camera?.file ?? ''}`);
  });
  /** Kamera na místě podle klipu (shared/liveLayout - stejné číslo jako při zapečení). */
  function layoutCamera() {
    const cam = clip.camera;
    if (!cam || camWrap.classList.contains('hidden')) return;
    const g = frameGeometry();
    if (!g) return;
    const cw = camVideo.videoWidth || cam.width || 1280;
    const ch = camVideo.videoHeight || cam.height || 720;
    const r = cameraRect(g.out.w, g.out.h, cw, ch, { position: 'bottom-right', size: 'medium', shape: cam.shape, width: cam.w, x: cam.x, y: cam.y });
    camWrap.style.left = `${g.left + r.x * g.scale}px`;
    camWrap.style.top = `${g.top + r.y * g.scale}px`;
    camWrap.style.width = `${r.w * g.scale}px`;
    camWrap.style.height = `${r.h * g.scale}px`;
    camWrap.style.borderRadius = cam.shape === 'circle' ? '50%' : cam.shape === 'rounded' ? `${(r.radius / r.w) * 100}% / ${(r.radius / r.h) * 100}%` : '0';
    showFrame(camWrap, options.frames?.().camera ?? null, g.scale * (g.out.h / 1080));
  }
  /** Rámeček v náhledu (jako ve výsledku): vlastní obrázek přes okénko, nebo čára uvnitř. */
  function showFrame(wrap: HTMLElement, style: FrameStyle | null, pxPerUnit: number) {
    let img = wrap.querySelector('img.layer-frame') as HTMLImageElement | null;
    if (style?.image) {
      if (!img) {
        img = h('img', { class: 'layer-frame', alt: '', draggable: 'false' }) as HTMLImageElement;
        wrap.append(img);
      }
      const src = fileUrl(style.image);
      if (img.getAttribute('src') !== src) img.src = src;
      wrap.style.removeProperty('--frame');
      return;
    }
    img?.remove();
    const w = style && style.width > 0 ? Math.max(1, style.width * pxPerUnit) : 0;
    if (w > 0) wrap.style.setProperty('--frame', `inset 0 0 0 ${w.toFixed(1)}px ${style!.color}`);
    else wrap.style.removeProperty('--frame');
  }
  /** Kamera hraje v rytmu s klipem: stejný čas (posunutý o offset), stejná rychlost, hraje / stojí spolu. */
  function syncCamera(force = false) {
    const cam = clip.camera;
    if (!cam || camWrap.classList.contains('hidden') || camVideo.readyState === 0) return;
    const target = video.currentTime - cam.offsetMs / 1000;
    const inRange = target >= 0 && (camDuration <= 0 || target <= camDuration + 0.05);
    // Před začátkem / po konci kamery je rámeček jen naznačený (ať jde pořád chytit a posunout).
    camWrap.classList.toggle('off-time', !inRange);
    if (!inRange) {
      if (!camVideo.paused) camVideo.pause();
      return;
    }
    const now = performance.now();
    if (force || Math.abs(camVideo.currentTime - target) > 0.25) {
      if (force || now - camLastSync > 500) {
        camVideo.currentTime = Math.max(0, target);
        camLastSync = now;
      }
    }
    if (camVideo.playbackRate !== video.playbackRate) camVideo.playbackRate = video.playbackRate;
    if (video.paused || video.ended) {
      if (!camVideo.paused) camVideo.pause();
    } else if (camVideo.paused) void camVideo.play().catch(() => undefined);
  }
  video.addEventListener('play', () => syncCamera(true));
  video.addEventListener('pause', () => syncCamera(true));
  video.addEventListener('seeked', () => syncCamera(true));
  video.addEventListener('ratechange', () => syncCamera());
  video.addEventListener('timeupdate', () => syncCamera());
  video.addEventListener('loadedmetadata', layoutCamera);
  /** Tažení kamery = jiná poloha (levý horní roh ve zlomcích obrazu), roh = jiná šířka. Uloží se ke klipu. */
  {
    let drag: { mode: 'move' | 'size'; x: number; y: number; cx: number; cy: number; w: number; moved: boolean } | null = null;
    let layoutDraft: { x: number; y: number; w: number } | null = null;
    const onMove = (e: PointerEvent) => {
      const cam = clip.camera;
      if (!drag || !cam) return;
      const g = frameGeometry();
      if (!g) return;
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
      if (!drag.moved) return;
      const dx = (e.clientX - drag.x) / g.scale / g.out.w;
      const dy = (e.clientY - drag.y) / g.scale / g.out.h;
      if (drag.mode === 'move') layoutDraft = { x: clamp(drag.cx + dx, 0, 1), y: clamp(drag.cy + dy, 0, 1), w: cam.w };
      else layoutDraft = { x: cam.x, y: cam.y, w: clamp(drag.w + dx, CAMERA_WIDTH_MIN, CAMERA_WIDTH_MAX) };
      clip = { ...clip, camera: { ...cam, ...layoutDraft } };
      layoutCamera();
    };
    const onUp = () => {
      const d = drag;
      drag = null;
      camDragging = false;
      camWrap.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!d) return;
      if (!d.moved) {
        // Obyčejný klik do kamery = jako klik do videa.
        togglePlay();
        return;
      }
      const draft = layoutDraft;
      layoutDraft = null;
      if (!draft || !options.onCameraLayout) return;
      void options.onCameraLayout(clip, draft)
        .then((saved) => {
          if (saved && saved.id === clip.id && !closed) {
            clip = { ...saved };
            layoutCamera();
            showNote(t('playerCameraSaved'), 'ok');
          }
        })
        .catch((e: unknown) => showNote(errorText(e, t), 'error'));
    };
    const begin = (e: PointerEvent, mode: 'move' | 'size') => {
      const cam = clip.camera;
      if (!cam || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { mode, x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, w: cam.w, moved: false };
      camDragging = true;
      camWrap.classList.add('dragging');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };
    camWrap.addEventListener('pointerdown', (e) => begin(e, 'move'));
    camHandle.addEventListener('pointerdown', (e) => begin(e, 'size'));
    camWrap.addEventListener('dblclick', (e) => e.stopPropagation());
  }

  // ---- obraz v obraze (Clip.pip) ------------------------------------------------------
  let pipDuration = 0;
  let pipDragging = false;
  const pipSync = { last: 0, bgLast: 0 };
  /** Co se u obrazu v obraze změnilo tak, že se musí načíst znovu (soubor, schovaný, prohozený). */
  function pipKey(p: Clip['pip']): string {
    return p ? `${p.file}|${p.hidden ? 1 : 0}|${p.swapped ? 1 : 0}` : '';
  }
  function loadPip(bust: boolean) {
    const p = clip.pip && !clip.pip.hidden ? clip.pip : null;
    pipDuration = 0;
    const unload = (el: HTMLVideoElement) => {
      if (el.getAttribute('src')) {
        el.removeAttribute('src');
        el.load();
      }
    };
    if (!p) {
      pipWrap.classList.add('hidden');
      pipBg.classList.add('hidden');
      unload(pipVideo);
      unload(pipBgVideo);
      return;
    }
    const v = bust ? `?v=${Date.now()}` : '';
    pipWrap.classList.remove('hidden');
    pipWrap.classList.toggle('swapped', !!p.swapped);
    if (p.swapped) {
      // Velký je obraz v obraze, v okénku je hra (druhé video klipu, bez zvuku).
      pipBg.classList.remove('hidden');
      pipBgVideo.src = fileUrl(p.file) + v;
      pipBgVideo.load();
      pipVideo.src = fileUrl(clip.file) + v;
    } else {
      pipBg.classList.add('hidden');
      unload(pipBgVideo);
      pipVideo.src = fileUrl(p.file) + v;
    }
    pipVideo.load();
    layoutPip();
  }
  pipBgVideo.addEventListener('loadedmetadata', () => {
    pipDuration = Number.isFinite(pipBgVideo.duration) ? pipBgVideo.duration : 0;
    syncPip(true);
  });
  pipVideo.addEventListener('loadedmetadata', () => {
    if (!clip.pip?.swapped) pipDuration = Number.isFinite(pipVideo.duration) ? pipVideo.duration : 0;
    layoutPip();
    syncPip(true);
  });
  for (const el of [pipVideo, pipBgVideo]) {
    el.addEventListener('error', () => {
      if (!el.getAttribute('src')) return;
      pipWrap.classList.add('hidden');
      pipBg.classList.add('hidden');
      options.onLog?.(`přehrávač: obraz v obraze nejde přehrát - ${clip.pip?.file ?? ''}`);
    });
  }
  /** Okénko na místě podle klipu (shared/liveLayout.pipRect - stejné jako při zapečení); prohozený = poměr stran hry. */
  function layoutPip() {
    const p = clip.pip;
    if (!p || p.hidden || pipWrap.classList.contains('hidden')) return;
    const g = frameGeometry();
    if (!g) return;
    const aspect = p.swapped ? g.out.w / g.out.h : (pipVideo.videoWidth || p.width || 1280) / (pipVideo.videoHeight || p.height || 720);
    const r = pipRect(g.out.w, g.out.h, aspect, p);
    pipWrap.style.left = `${g.left + r.x * g.scale}px`;
    pipWrap.style.top = `${g.top + r.y * g.scale}px`;
    pipWrap.style.width = `${r.w * g.scale}px`;
    pipWrap.style.height = `${r.h * g.scale}px`;
    showFrame(pipWrap, options.frames?.().pip ?? null, g.scale * (g.out.h / 1080));
    if (p.swapped) {
      pipBg.style.left = `${g.left}px`;
      pipBg.style.top = `${g.top}px`;
      pipBg.style.width = `${g.out.w * g.scale}px`;
      pipBg.style.height = `${g.out.h * g.scale}px`;
    }
  }
  /** Jedno video v rytmu s klipem: čas posunutý o `offset` (s), stejná rychlost, hraje / stojí spolu. */
  function follow(el: HTMLVideoElement, offset: number, duration: number, force: boolean, key: 'last' | 'bgLast'): boolean {
    if (el.readyState === 0) return true;
    const target = video.currentTime - offset;
    const inRange = target >= 0 && (duration <= 0 || target <= duration + 0.05);
    if (!inRange) {
      if (!el.paused) el.pause();
      return false;
    }
    const now = performance.now();
    if ((force || Math.abs(el.currentTime - target) > 0.25) && (force || now - pipSync[key] > 500)) {
      el.currentTime = Math.max(0, target);
      pipSync[key] = now;
    }
    if (el.playbackRate !== video.playbackRate) el.playbackRate = video.playbackRate;
    if (video.paused || video.ended) {
      if (!el.paused) el.pause();
    } else if (el.paused) void el.play().catch(() => undefined);
    return true;
  }
  function syncPip(force = false) {
    const p = clip.pip;
    if (!p || p.hidden || pipWrap.classList.contains('hidden')) return;
    const offset = p.offsetMs / 1000;
    if (p.swapped) {
      follow(pipVideo, 0, 0, force, 'last');
      follow(pipBgVideo, offset, pipDuration, force, 'bgLast');
    } else {
      const inRange = follow(pipVideo, offset, pipDuration, force, 'last');
      pipWrap.classList.toggle('off-time', !inRange);
    }
  }
  video.addEventListener('play', () => syncPip(true));
  video.addEventListener('pause', () => syncPip(true));
  video.addEventListener('seeked', () => syncPip(true));
  video.addEventListener('ratechange', () => syncPip());
  video.addEventListener('timeupdate', () => syncPip());
  video.addEventListener('loadedmetadata', layoutPip);
  /** Tažení okénka = jiná poloha, roh = jiná šířka (podíl obrazu). Uloží se ke klipu. */
  {
    let drag: { mode: 'move' | 'size'; x: number; y: number; cx: number; cy: number; w: number; moved: boolean } | null = null;
    let draft: { x: number; y: number; w: number } | null = null;
    const onMove = (e: PointerEvent) => {
      const p = clip.pip;
      if (!drag || !p) return;
      const g = frameGeometry();
      if (!g) return;
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
      if (!drag.moved) return;
      const dx = (e.clientX - drag.x) / g.scale / g.out.w;
      const dy = (e.clientY - drag.y) / g.scale / g.out.h;
      draft = drag.mode === 'move' ? { x: clamp(drag.cx + dx, 0, 1), y: clamp(drag.cy + dy, 0, 1), w: p.w } : { x: p.x, y: p.y, w: clamp(drag.w + dx, PIP_WIDTH_MIN, PIP_WIDTH_MAX) };
      clip = { ...clip, pip: { ...p, ...draft } };
      layoutPip();
    };
    const onUp = () => {
      const d = drag;
      drag = null;
      pipDragging = false;
      pipWrap.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!d) return;
      if (!d.moved) {
        togglePlay();
        return;
      }
      const saved = draft;
      draft = null;
      if (saved) saveLayers({ pip: saved }, t('playerPipSaved'));
    };
    const begin = (e: PointerEvent, mode: 'move' | 'size') => {
      const p = clip.pip;
      if (!p || e.button !== 0 || !options.onLayers) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { mode, x: e.clientX, y: e.clientY, cx: p.x, cy: p.y, w: p.w, moved: false };
      pipDragging = true;
      pipWrap.classList.add('dragging');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };
    pipWrap.addEventListener('pointerdown', (e) => begin(e, 'move'));
    pipHandle.addEventListener('pointerdown', (e) => begin(e, 'size'));
    pipWrap.addEventListener('dblclick', (e) => e.stopPropagation());
  }
  /** Vrstvy uložit v hlavním procesu (poloha, schovat, prohodit) a převzít uložený klip. */
  function saveLayers(patch: Parameters<NonNullable<PlayerOptions['onLayers']>>[1], okText?: string) {
    if (!options.onLayers) return;
    void options.onLayers(clip, patch)
      .then((saved) => {
        if (!saved || saved.id !== clip.id || closed) return;
        const before = clip;
        clip = { ...saved };
        if (pipKey(before.pip) !== pipKey(clip.pip)) loadPip(false);
        else layoutPip();
        if (!!before.camera?.hidden !== !!clip.camera?.hidden) loadCamera(false);
        renderLayers();
        if (okText) showNote(okText, 'ok');
      })
      .catch((e: unknown) => showNote(errorText(e, t), 'error'));
  }
  /** Ikony rychlých akcí v liště videa podle klipu (vrstvy jen když je klip má). */
  function renderQuick() {
    clear(quick);
    if (clip.deletedAt) return;
    const btn = (cls: string, on: boolean, iconName: Parameters<typeof icon>[0], title: string, onClick: () => void, disabled = false) =>
      h('button', { class: `pc-btn quick-btn ${cls} ${on ? 'on' : ''}`, title, 'aria-label': title, 'aria-pressed': on ? 'true' : 'false', disabled, onclick: (e: Event) => { e.stopPropagation(); onClick(); } }, icon(iconName, 17));
    if (options.onSelect && options.isSelected) {
      const sel = options.isSelected(clip.id);
      quick.append(btn('quick-select', sel, 'sparkle', t(sel ? 'playerQuickSelected' : 'playerQuickSelect'), () => { options.onSelect?.(clip, !sel); renderQuick(); showNote(t(!sel ? 'playerQuickSelectedNote' : 'playerQuickUnselectedNote'), 'ok'); }));
    }
    const can = !!options.onLayers;
    const cam = clip.camera;
    const pip = clip.pip;
    if (cam) quick.append(btn('quick-camera', !cam.hidden, 'camera', `${t('playerLayerCamera')} · ${t(cam.hidden ? 'playerLayerShow' : 'playerLayerHide')}`, () => saveLayers({ camera: { hidden: !cam.hidden } }), !can));
    if (pip) {
      quick.append(btn('quick-pip', !pip.hidden, 'monitor', `${t('playerLayerPip')} · ${t(pip.hidden ? 'playerLayerShow' : 'playerLayerHide')}`, () => saveLayers({ pip: { hidden: !pip.hidden } }), !can));
      if (!pip.hidden) quick.append(btn('quick-swap', !!pip.swapped, 'refresh', t(pip.swapped ? 'playerLayerUnswap' : 'playerLayerSwap'), () => saveLayers({ pip: { swapped: !pip.swapped } }), !can));
    }
    if (options.onTrash) {
      quick.append(btn('quick-trash', false, 'trash', t('playerQuickTrash'), () => {
        const gone = clip;
        // Další klip se otevře dřív, než tenhle zmizí - přehrávač (ani celá obrazovka) se nezavře.
        const n = options.neighbors?.(gone.id);
        if (n && n.total > 1) go(n.next ? 1 : -1);
        options.onTrash?.(gone);
      }));
    }
  }
  /** Lišta pod videem: kamera a obraz v obraze - ukázat / vyhodit z klipu, prohodit. */
  function renderLayers() {
    renderQuick();
    clear(layersRow);
    const cam = clip.camera;
    const pip = clip.pip;
    layersRow.classList.toggle('hidden', !cam && !pip);
    if (!cam && !pip) return;
    const can = !!options.onLayers;
    const chip = (on: boolean, iconName: Parameters<typeof icon>[0], label: string, onClick: () => void, title: string) =>
      h('button', { class: `layer-chip ${on ? 'on' : 'off'}`, 'aria-pressed': on ? 'true' : 'false', title, disabled: !can, onclick: onClick }, icon(iconName, 14), h('span', {}, label));
    layersRow.append(h('span', { class: 'faint' }, icon('sliders', 13), ' ', t('playerLayers')));
    if (cam) layersRow.append(chip(!cam.hidden, 'camera', t(cam.hidden ? 'playerLayerCameraOff' : 'playerLayerCamera'), () => saveLayers({ camera: { hidden: !cam.hidden } }), t(cam.hidden ? 'playerLayerShow' : 'playerLayerHide')));
    if (pip) {
      layersRow.append(chip(!pip.hidden, 'monitor', t(pip.hidden ? 'playerLayerPipOff' : 'playerLayerPip'), () => saveLayers({ pip: { hidden: !pip.hidden } }), t(pip.hidden ? 'playerLayerShow' : 'playerLayerHide')));
      if (!pip.hidden) layersRow.append(h('button', { class: `layer-chip swap ${pip.swapped ? 'on' : ''}`, disabled: !can, title: t('playerLayerSwapHint'), onclick: () => saveLayers({ pip: { swapped: !pip.swapped } }) }, icon('refresh', 14), h('span', {}, t(pip.swapped ? 'playerLayerUnswap' : 'playerLayerSwap'))));
    }
  }

  // ---- překryvy -----------------------------------------------------------------------
  /** Kde ve scéně leží výsledný obraz (po výřezu na výšku): levý horní roh a měřítko px výsledku -> px okna. */
  /** Rozměr obrazu na scéně bez transformace (náhled kamery video zvětšuje, geometrie ale platí pro celý obraz). */
  function videoBox(): { left: number; top: number; width: number; height: number } {
    if (video.offsetParent !== stage) return video.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    return { left: s.left + stage.clientLeft + video.offsetLeft, top: s.top + stage.clientTop + video.offsetTop, width: video.offsetWidth, height: video.offsetHeight };
  }
  function frameGeometry(): { left: number; top: number; scale: number; out: { w: number; h: number } } | null {
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return null;
    const box = videoBox();
    const stageBox = stage.getBoundingClientRect();
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const dw = video.videoWidth * scale;
    const dh = video.videoHeight * scale;
    const offX = box.left - stageBox.left + (box.width - dw) / 2;
    const offY = box.top - stageBox.top + (box.height - dh) / 2;
    const out = outputSize(video.videoWidth, video.videoHeight, !!vertical);
    const k = cropK();
    return { left: offX + (dw - out.w * scale) * k, top: offY, scale, out };
  }
  /** Kde je výřez na výšku vodorovně (0 = vlevo, 1 = vpravo): vlastní poloha, nebo podle volby. */
  function cropK(): number {
    if (vertical === 'blur' || !vertical) return 0.5;
    if (cropPos !== null) return cropPos;
    return vertical === 'left' ? 0 : vertical === 'right' ? 1 : 0.5;
  }
  // Tažení výřezu: vodorovně, převede se na polohu 0-1 (výřez se drží uvnitř obrazu).
  cropWin.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !vertical || vertical === 'blur') return;
    e.preventDefault();
    e.stopPropagation();
    const box = videoBox();
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
    const free = (video.videoWidth - Math.min(video.videoWidth, (video.videoHeight * 9) / 16)) * scale;
    if (free <= 1) return;
    const startX = e.clientX;
    const k0 = cropK();
    cropWin.classList.add('dragging');
    const move = (ev: PointerEvent) => {
      cropPos = clamp(k0 + (ev.clientX - startX) / free, 0, 1);
      layoutCrop();
      layoutOverlays();
      layoutCamera();
      layoutPip();
    };
    const up = () => {
      cropWin.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      refreshButtons();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  function overlayById(id: string | null): OverlayItemUi | null {
    return overlays.find((o) => o.id === id) ?? null;
  }
  /** Šířka a výška překryvu v px výsledku. */
  function overlaySize(o: OverlayItemUi, out: { w: number; h: number }): { w: number; h: number } {
    const w = Math.max(2, out.w * o.w);
    return { w, h: w / (o.ratio > 0 ? o.ratio : 1) };
  }
  /** Rámečky překryvů ve scéně podle polohy ve výsledku (jen v úpravách, ne u GIFu). */
  function layoutOverlays() {
    const on = editing && !gif && overlays.length > 0;
    overlayLayer.classList.toggle('hidden', !on);
    if (!on) return;
    const g = frameGeometry();
    if (!g) return;
    for (const el of overlayLayer.querySelectorAll<HTMLElement>('.ov-item')) {
      const o = overlayById(el.dataset.id ?? null);
      if (!o) continue;
      const size = overlaySize(o, g.out);
      el.style.left = `${g.left + (g.out.w * o.cx - size.w / 2) * g.scale}px`;
      el.style.top = `${g.top + (g.out.h * o.cy - size.h / 2) * g.scale}px`;
      el.style.width = `${size.w * g.scale}px`;
      el.style.height = `${size.h * g.scale}px`;
      el.classList.toggle('selected', o.id === selectedOverlay);
      // Mimo svůj čas je překryv v náhledu průsvitný (ať je vidět, že tam je, ale teď se neukazuje).
      const now = (video.currentTime - start) / (speed || 1);
      const visible = (o.from === null || now >= o.from - 0.01) && (o.to === null || now <= o.to + 0.01);
      el.classList.toggle('off-time', !visible);
    }
  }
  /** Text překryvu znovu nakreslit (změna textu / stylu / velikosti, jiný formát - na výšku je užší). */
  async function redrawTextOverlays(only?: OverlayItemUi) {
    await ensureFont();
    if (closed) return;
    const vw = video.videoWidth || clip.width || 0;
    const vh = video.videoHeight || clip.height || 0;
    const out = outputSize(vw, vh, !!vertical);
    for (const o of overlays) {
      if (o.kind !== 'text' || (only && o !== only)) continue;
      o.canvas = o.text.trim() && vw > 0 && vh > 0 ? drawTextImage(o.text, o.textStyle, o.textSize, out.w, out.h) : null;
      if (o.canvas) {
        // Text má přirozenou velikost podle písma (jako dřív) - šířka ve zlomcích podle ní; výška z poměru.
        o.ratio = o.canvas.width / o.canvas.height;
        if (!o.userSized) o.w = Math.min(1, o.canvas.width / out.w);
        // Dokud ho hráč neposune, drží se dole uprostřed jako titulek (8 % od spodního okraje).
        if (!o.userPlaced) {
          o.cx = 0.5;
          o.cy = clamp(1 - 0.08 - (o.w * out.w) / o.ratio / out.h / 2, 0.02, 0.98);
        }
      }
      const el = overlayLayer.querySelector<HTMLElement>(`.ov-item[data-id="${o.id}"] .ov-body`);
      if (el) {
        clear(el);
        if (o.canvas) el.append(o.canvas);
      }
    }
    layoutOverlays();
    refreshButtons();
  }
  function renderOverlayLayer() {
    clear(overlayLayer);
    for (const o of overlays) {
      const body = h('div', { class: 'ov-body' });
      if (o.kind === 'text') {
        if (o.canvas) body.append(o.canvas);
      } else if (o.kind === 'hide') {
        body.classList.add('ov-hide', o.hide ?? 'blur');
      } else if (o.url) {
        body.append(h('img', { src: o.url, alt: '', draggable: 'false' }));
      }
      const handle = h('span', { class: 'ov-handle', title: t('trimOverlayResize') });
      const el = h('div', { class: 'ov-item', 'data-id': o.id }, body, handle) as HTMLElement;
      attachOverlayDrag(el, handle, o);
      overlayLayer.append(el);
    }
    layoutOverlays();
  }
  /** Tažení = posun (střed ve zlomcích výsledku), roh = změna šířky. Drží se uvnitř obrazu. */
  function attachOverlayDrag(el: HTMLElement, handle: HTMLElement, o: OverlayItemUi) {
    let drag: { mode: 'move' | 'size'; x: number; y: number; cx: number; cy: number; w: number; ratio: number } | null = null;
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const g = frameGeometry();
      if (!g) return;
      const dx = (e.clientX - drag.x) / g.scale / g.out.w;
      const dy = (e.clientY - drag.y) / g.scale / g.out.h;
      if (drag.mode === 'move') {
        o.cx = clamp(drag.cx + dx, 0.02, 0.98);
        o.cy = clamp(drag.cy + dy, 0.02, 0.98);
        o.userPlaced = true;
      } else {
        o.w = clamp(drag.w + dx * 2, 0.04, 1);
        // Skryté místo se roztahuje i na výšku zvlášť.
        if (o.kind === 'hide') {
          const height = clamp((drag.w * g.out.w) / drag.ratio / g.out.h + dy * 2, 0.03, 1);
          o.ratio = (o.w * g.out.w) / (height * g.out.h);
        }
        o.userSized = true;
        syncOverlayEditor();
      }
      layoutOverlays();
    };
    const onUp = () => {
      drag = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    const begin = (e: PointerEvent, mode: 'move' | 'size') => {
      if (!editing) return;
      e.preventDefault();
      e.stopPropagation();
      selectOverlay(o.id);
      drag = { mode, x: e.clientX, y: e.clientY, cx: o.cx, cy: o.cy, w: o.w, ratio: o.ratio };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };
    el.addEventListener('pointerdown', (e) => begin(e, 'move'));
    handle.addEventListener('pointerdown', (e) => begin(e, 'size'));
  }
  function overlayLabel(o: OverlayItemUi): string {
    if (o.kind === 'hide') return t('trimHide');
    if (o.kind === 'text') return o.text.trim() ? o.text.trim().slice(0, 18) : t('trimAddText');
    return o.name.length > 18 ? `${o.name.slice(0, 16)}…` : o.name;
  }
  function renderOverlayChips() {
    clear(overlayChips);
    const count = overlayChips.parentElement?.querySelector('.trim-ov-count');
    if (count) count.textContent = overlays.length > 0 ? `${overlays.length}/${OVERLAY_MAX}` : '';
    const full = overlays.length >= OVERLAY_MAX;
    addTextBtn.disabled = full;
    addImageBtn.disabled = full;
    addGifBtn.disabled = full;
    addHideBtn.disabled = full;
    for (const o of overlays) {
      overlayChips.append(
        h(
          'button',
          { class: `small quiet seg ov-chip ${o.id === selectedOverlay ? 'active' : ''}`, onclick: () => selectOverlay(o.id === selectedOverlay ? null : o.id) },
          icon(o.kind === 'text' ? 'pencil' : o.kind === 'hide' ? 'shield' : o.kind === 'gif' ? 'sparkle' : 'image', 12),
          overlayLabel(o),
          h('span', { class: 'ov-chip-x', title: t('trimOverlayRemove'), onclick: (e: Event) => { e.stopPropagation(); removeOverlay(o.id); } }, icon('close', 11))
        )
      );
    }
  }
  function selectOverlay(id: string | null) {
    selectedOverlay = id;
    renderOverlayChips();
    syncOverlayEditor(true);
    layoutOverlays();
  }
  function removeOverlay(id: string) {
    overlays = overlays.filter((o) => o.id !== id);
    if (selectedOverlay === id) selectedOverlay = null;
    renderOverlayLayer();
    renderOverlayChips();
    syncOverlayEditor(true);
    refreshButtons();
  }
  function newOverlayId(): string {
    return `ov${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  }
  /** Nový text: dole uprostřed (jako dřív), hned se dá psát. */
  function addOverlay(kind: 'text') {
    if (overlays.length >= OVERLAY_MAX) return;
    const o: OverlayItemUi = { id: newOverlayId(), kind, text: '', textStyle: 'outline', textSize: 'm', file: null, url: null, name: '', cx: 0.5, cy: 0.5, w: 0.3, from: null, to: null, ratio: 4, canvas: null, userSized: false, userPlaced: false };
    overlays.push(o);
    selectedOverlay = o.id;
    renderOverlayLayer();
    renderOverlayChips();
    syncOverlayEditor(true);
    refreshButtons();
    const input = overlayEditor.querySelector<HTMLInputElement>('input.trim-text');
    input?.focus();
  }
  /** Skrýt místo v obraze (přezdívka, chat, adresa): rozmazané, kostičkované nebo černé. */
  function addHide() {
    if (overlays.length >= OVERLAY_MAX) return;
    const o: OverlayItemUi = { id: newOverlayId(), kind: 'hide', hide: 'blur', text: '', textStyle: 'outline', textSize: 'm', file: null, url: null, name: '', cx: 0.5, cy: 0.5, w: 0.25, from: null, to: null, ratio: 3, canvas: null, userSized: true, userPlaced: true };
    overlays.push(o);
    selectedOverlay = o.id;
    renderOverlayLayer();
    renderOverlayChips();
    syncOverlayEditor(true);
    refreshButtons();
  }
  /** Obrázek / GIF ze souboru (dialog hlavního procesu); poměr stran se zjistí načtením. */
  async function addImageOverlay(kind: 'image' | 'gif', prepicked?: { file: string; kind: 'image' | 'gif'; name: string; url: string } | null) {
    if ((!edit?.pickImage && !prepicked) || overlays.length >= OVERLAY_MAX) return;
    let picked: { file: string; kind: 'image' | 'gif'; name: string; url: string } | null = prepicked ?? null;
    if (!picked) {
      try {
        picked = await edit!.pickImage!();
      } catch (e) {
        showNote(/too-large/.test(String((e as Error)?.message ?? e)) ? t('trimOverlayTooLarge') : t('trimFailed', { message: errorText(e, t) }), 'error');
        return;
      }
    }
    if (!picked || closed) return;
    const ratio = await new Promise<number>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1);
      img.onerror = () => resolve(1);
      img.src = picked!.url;
    });
    if (closed) return;
    // Druh podle souboru (GIF se pozná podle přípony) - tlačítko jen napovídá, co vybrat.
    void kind;
    const o: OverlayItemUi = { id: newOverlayId(), kind: picked.kind, text: '', textStyle: 'outline', textSize: 'm', file: picked.file, url: picked.url, name: picked.name, cx: 0.8, cy: 0.22, w: 0.25, from: null, to: null, ratio, canvas: null, userSized: true, userPlaced: true };
    overlays.push(o);
    selectedOverlay = o.id;
    renderOverlayLayer();
    renderOverlayChips();
    syncOverlayEditor(true);
    refreshButtons();
  }
  /** Nastavení vybraného překryvu: text (pole, styl, velikost), velikost, od kdy do kdy. */
  function syncOverlayEditor(rebuild = false) {
    const o = overlayById(selectedOverlay);
    overlayEditor.classList.toggle('hidden', !o);
    if (!o) {
      clear(overlayEditor);
      return;
    }
    if (!rebuild) {
      const size = overlayEditor.querySelector<HTMLInputElement>('input.trim-ov-size');
      if (size) size.value = String(Math.round(o.w * 100));
      const sizeVal = overlayEditor.querySelector<HTMLElement>('.trim-ov-size-val');
      if (sizeVal) sizeVal.textContent = `${Math.round(o.w * 100)} %`;
      return;
    }
    clear(overlayEditor);
    const rows: HTMLElement[] = [];
    if (o.kind === 'hide')
      rows.push(
        h('div', { class: 'row trim-hide-style', style: 'gap:6px' }, ...(['blur', 'pixel', 'black'] as const).map((v) => h('button', { class: `small quiet seg ${(o.hide ?? 'blur') === v ? 'active' : ''}`, onclick: () => { o.hide = v; renderOverlayLayer(); syncOverlayEditor(true); } }, t(`trimHide_${v}` as Key))))
      );
    if (o.kind === 'text') {
      const textInput = h('input', {
        type: 'text',
        class: 'trim-text',
        maxlength: String(TEXT_MAX),
        placeholder: t('trimTextPlaceholder'),
        value: o.text,
        oninput: (e: Event) => {
          o.text = (e.target as HTMLInputElement).value;
          renderOverlayChips();
          void redrawTextOverlays(o);
        },
      }) as HTMLInputElement;
      const selectStyle = 'width:auto;min-height:32px;padding:4px 10px';
      const styleSelect = h(
        'select',
        { class: 'trim-text-style', style: selectStyle, onchange: (e: Event) => { o.textStyle = (e.target as HTMLSelectElement).value as TextStyle; void redrawTextOverlays(o); } },
        h('option', { value: 'outline' }, t('trimTextStyleOutline')),
        h('option', { value: 'box' }, t('trimTextStyleBox')),
        h('option', { value: 'yellow' }, t('trimTextStyleYellow'))
      ) as HTMLSelectElement;
      styleSelect.value = o.textStyle;
      const sizeSelect = h(
        'select',
        { class: 'trim-text-size', style: selectStyle, onchange: (e: Event) => { o.textSize = (e.target as HTMLSelectElement).value as TextSize; o.userSized = false; void redrawTextOverlays(o); } },
        h('option', { value: 's' }, t('trimTextSizeS')),
        h('option', { value: 'm' }, t('trimTextSizeM')),
        h('option', { value: 'l' }, t('trimTextSizeL'))
      ) as HTMLSelectElement;
      sizeSelect.value = o.textSize;
      rows.push(h('div', { class: 'row trim-text-row', style: 'gap:6px' }, h('span', { class: 'faint', style: 'margin-right:4px' }, t('trimText')), textInput, styleSelect, sizeSelect));
    }
    // Velikost (šířka v % obrazu) - posuvník; u textu přepíše velikost písma.
    const sizeVal = h('span', { class: 'faint trim-ov-size-val' }, `${Math.round(o.w * 100)} %`);
    const sizeInput = h('input', {
      type: 'range',
      class: 'trim-ov-size',
      min: '4',
      max: '100',
      value: String(Math.round(o.w * 100)),
      oninput: (e: Event) => {
        o.w = clamp(Number((e.target as HTMLInputElement).value) / 100, 0.04, 1);
        o.userSized = true;
        sizeVal.textContent = `${Math.round(o.w * 100)} %`;
        layoutOverlays();
      },
    }) as HTMLInputElement;
    // Od kdy do kdy (s výsledku): "celou dobu", nebo od / do podle polohy přehrávání.
    const outNow = () => Math.max(0, Math.round(((video.currentTime - start) / (speed || 1)) * 10) / 10);
    const wholeBox = h('input', { type: 'checkbox', checked: o.from === null && o.to === null, onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) { o.from = null; o.to = null; } else { o.from = outNow(); o.to = null; } syncOverlayEditor(true); layoutOverlays(); } }) as HTMLInputElement;
    const timeRow = h('div', { class: 'row trim-ov-time', style: 'gap:6px' }, h('label', { class: 'check' }, wholeBox, ' ', t('trimOverlayWhole')));
    if (!(o.from === null && o.to === null)) {
      const fromVal = h('b', {}, formatTime(o.from ?? 0));
      const toVal = h('b', {}, o.to === null ? t('trimOverlayToEnd') : formatTime(o.to));
      timeRow.append(
        h('span', { class: 'faint' }, t('trimOverlayFrom'), ' ', fromVal),
        h('button', { class: 'small quiet', onclick: () => { o.from = outNow(); if (o.to !== null && o.to <= o.from) o.to = null; syncOverlayEditor(true); layoutOverlays(); } }, t('trimOverlayFromNow')),
        h('span', { class: 'faint' }, t('trimOverlayTo'), ' ', toVal),
        h('button', { class: 'small quiet', onclick: () => { const v = outNow(); o.to = o.from !== null && v <= o.from ? null : v; syncOverlayEditor(true); layoutOverlays(); } }, t('trimOverlayToNow'))
      );
    }
    rows.push(
      h('div', { class: 'row trim-ov-size-row', style: 'gap:8px' }, h('span', { class: 'faint' }, t('trimOverlaySize')), sizeInput, sizeVal),
      timeRow,
      h('div', { class: 'row', style: 'gap:6px' }, h('button', { class: 'small quiet danger trim-ov-remove', onclick: () => removeOverlay(o.id) }, icon('trash', 13), t('trimOverlayRemove')))
    );
    overlayEditor.append(...rows);
  }
  /** Překryvy pro uložení: text jako PNG z náhledu, obrázky a GIFy jako soubor. */
  async function overlayRequests(): Promise<OverlayRequest[]> {
    const out: OverlayRequest[] = [];
    for (const o of overlays) {
      if (o.kind === 'text') {
        if (!o.canvas) continue;
        const image = o.canvas;
        const blob = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, 'image/png'));
        if (!blob) continue;
        out.push({ kind: 'text', png: new Uint8Array(await blob.arrayBuffer()), cx: o.cx, cy: o.cy, w: o.w, from: o.from, to: o.to });
      } else if (o.kind === 'hide') {
        const g = outputSize(video.videoWidth || clip.width || 1920, video.videoHeight || clip.height || 1080, !!vertical);
        out.push({ kind: 'hide', hide: o.hide ?? 'blur', h: Math.min(1, (o.w * g.w) / o.ratio / g.h), cx: o.cx, cy: o.cy, w: o.w, from: o.from, to: o.to });
      } else if (o.file) {
        out.push({ kind: o.kind, file: o.file, cx: o.cx, cy: o.cy, w: o.w, from: o.from, to: o.to });
      }
    }
    return out;
  }
  function hasOverlays(): boolean {
    return overlays.some((o) => (o.kind === 'text' ? !!o.canvas : !!o.file));
  }
  function setSpeed(value: number) {
    speed = value;
    speedBtns.forEach((btn, i) => btn.classList.toggle('active', SPEEDS[i] === value));
    applyRate();
    layout();
  }
  function markerList() {
    return (clip.markers ?? []).filter((m) => m && Number.isFinite(m.time) && m.time >= 0).sort((a, b) => a.time - b.time);
  }
  function renderMarkers() {
    const list = markerList();
    clear(markersRow);
    markersRow.classList.toggle('hidden', list.length === 0);
    if (list.length > 0) markersRow.append(h('span', { class: 'faint', title: t('playerMarkersHint') }, icon('flag', 13), ' ', t('playerMarkers')));
    for (const m of list) {
      const at = Math.max(0, m.time - MARKER_LEAD_SECONDS);
      markersRow.append(
        h(
          'button',
          {
            class: 'small quiet marker-chip',
            title: t('playerMarkersHint'),
            onclick: () => {
              if (broken) return;
              video.currentTime = at;
              void video.play().catch(() => undefined);
            },
          },
          h('b', {}, chapterTime(at)),
          ' ' + String(m.label ?? '')
        )
      );
    }
    layoutTicks();
    layoutSeekTicks();
  }
  function layoutTicks() {
    clear(ticks);
    if (duration <= 0) return;
    for (const m of markerList()) ticks.append(h('span', { class: 'tl-tick', style: `left:${pct(m.time)}`, title: String(m.label ?? '') }));
  }
  function setVertical(anchor: CropAnchor | null) {
    vertical = anchor;
    // Tlačítko (vlevo / střed / vpravo) přebije ručně posunutý výřez.
    cropPos = null;
    if (anchor) gif = false;
    formatBtns.original.classList.toggle('active', !anchor && !gif);
    formatBtns.vertical.classList.toggle('active', !!anchor);
    formatBtns.gif.classList.toggle('active', gif);
    anchorRow.classList.toggle('hidden', !anchor);
    gifHint.classList.toggle('hidden', !gif);
    for (const [key, btn] of Object.entries(anchorBtns)) btn.classList.toggle('active', key === anchor);
    anchorHint.textContent = anchor === 'blur' ? t('exportBlurHint') : t('exportVerticalHint');
    layoutCrop();
    // Na výšku je výsledek užší - texty se musí zalomit znovu a rámečky přepočítat.
    if (overlays.some((o) => o.kind === 'text')) void redrawTextOverlays();
    else layoutOverlays();
    refreshButtons();
  }
  function setFormat(format: ExportFormat) {
    if (format === 'vertical') {
      setVertical(vertical ?? 'center');
      return;
    }
    gif = format === 'gif';
    setVertical(null);
  }
  const onResize = () => {
    layoutCrop();
    layoutOverlays();
    // Kamera a obraz v obraze leží nad videem v pixelech - po zvětšení okna / celé obrazovce se musí
    // přepočítat taky (dřív zůstaly na staré velikosti: druhý obraz "ujel" a prohozený nevyplnil plochu).
    layoutCamera();
    layoutPip();
  };
  window.addEventListener('resize', onResize);
  // Velikost videa se mění i bez změny okna (celá obrazovka, panel úprav, lišta) - hlídat přímo ji.
  const sizeWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => onResize()) : null;
  sizeWatch?.observe(video);
  sizeWatch?.observe(stage);
  // Okno přehrávače se při otevření krátce zvětšuje (animace): rozměry změřené během ní jsou o pár
  // procent menší a prohozený obraz pak nedosáhl k pravému a dolnímu okraji. Po animaci přeměřit.
  box.addEventListener('animationend', (e) => { if (e.target === box) onResize(); });
  const settleTimers = [250, 700].map((ms) => window.setTimeout(() => { if (!closed) onResize(); }, ms));

  function layout() {
    range.style.left = pct(start);
    range.style.width = duration > 0 ? `${((end - start) / duration) * 100}%` : '0%';
    shadeBefore.style.left = '0';
    shadeBefore.style.width = pct(start);
    shadeAfter.style.left = pct(end);
    shadeAfter.style.right = '0';
    handleStart.style.left = pct(start);
    handleEnd.style.left = pct(end);
    startVal.textContent = formatTime(start);
    endVal.textContent = formatTime(end);
    // Po změně rychlosti má výsledek jinou délku než výběr.
    lenVal.textContent = speed !== 1 ? `${(end - start).toFixed(1)} s → ${((end - start) / speed).toFixed(1)} s` : `${(end - start).toFixed(1)} s`;
    layoutPlayhead();
    layoutCrop();
    layoutOverlays();
    layoutCamera();
    layoutPip();
    refreshButtons();
  }
  function setStart(time: number) {
    if (!editing) return;
    start = clamp(time, 0, Math.max(0, end - MIN_LENGTH));
    layout();
  }
  function setEnd(time: number) {
    if (!editing) return;
    end = clamp(time, Math.min(duration, start + MIN_LENGTH), duration);
    layout();
  }
  function bindHandle(el: HTMLElement, which: 'start' | 'end') {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      video.pause();
      const move = (ev: PointerEvent) => {
        const tm = timeAt(ev.clientX);
        if (which === 'start') setStart(tm);
        else setEnd(tm);
        // Ukázat snímek, na kterém úchyt stojí.
        video.currentTime = which === 'start' ? start : Math.max(0, end - 0.05);
      };
      const up = (ev: PointerEvent) => {
        try {
          el.releasePointerCapture(ev.pointerId);
        } catch {
          // už puštěno
        }
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      move(e);
    });
  }
  bindHandle(handleStart, 'start');
  bindHandle(handleEnd, 'end');
  // Klik / tažení po ose mimo úchyty = posun přehrávání.
  timeline.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).classList.contains('tl-handle')) return;
    e.preventDefault();
    timeline.setPointerCapture(e.pointerId);
    const seek = (ev: PointerEvent) => {
      video.currentTime = timeAt(ev.clientX);
      layoutPlayhead();
    };
    const up = (ev: PointerEvent) => {
      try {
        timeline.releasePointerCapture(ev.pointerId);
      } catch {
        // už puštěno
      }
      timeline.removeEventListener('pointermove', seek);
      timeline.removeEventListener('pointerup', up);
      timeline.removeEventListener('pointercancel', up);
    };
    timeline.addEventListener('pointermove', seek);
    timeline.addEventListener('pointerup', up);
    timeline.addEventListener('pointercancel', up);
    seek(e);
  });

  function playSelection() {
    video.currentTime = start;
    void video.play().catch(() => undefined);
  }

  // ---- úpravy -----------------------------------------------------------------------
  function toggleEdit(on = !editing) {
    if (!edit || broken) return;
    editing = on;
    box.classList.toggle('editing', editing);
    trim.classList.toggle('hidden', !editing);
    editBtn.classList.toggle('active', editing);
    uploadedNote.classList.toggle('hidden', clip.upload?.state !== 'done');
    if (editing) {
      start = 0;
      end = duration;
      syncAudioChoice(false);
      confirmReplace = false;
      gif = false;
      overlays = [];
      selectedOverlay = null;
      renderOverlayLayer();
      renderOverlayChips();
      syncOverlayEditor(true);
      setSpeed(1);
      setVertical(null);
      setEditVolume(1);
      fadeIn = false;
      fadeOut = false;
      fadeInBox.checked = false;
      fadeOutBox.checked = false;
      denoise = leveling = denoiseBox.checked = levelingBox.checked = false;
      startHistory();
      clipFx = {};
      drawFxPane();
      setEditTab('format');
      subsPane?.setClip(clip);
      buildLanes();
    } else {
      stopHistory();
      clipFx = {};
      laneRun++;
      stopFilm();
      trackGains = {};
      subsPane?.setClip(null);
      speed = 1;
      applyRate();
      // "Bez zvuku" z úprav platí pro ukládaný klip - mimo úpravy ho nic neukazuje, tak náhled
      // zase hraje se zvukem. Klipy se stopami hra / mikrofon mají svá tlačítka ve videu - ta zůstávají.
      if (mute && !separateTracks()) {
        mute = false;
        muteBox.checked = false;
        applyPreviewAudio();
      }
      layoutOverlays();
    }
    layout();
  }
  // ---- zpět / znovu (Ctrl+Z, Ctrl+Y) ----------------------------------------------------
  // Stav úprav se hlídá po čtvrt vteřině; tažení posuvníku je jeden krok (uloží se, až se hodnota ustálí).
  type EditState = { start: number; end: number; mute: boolean; audioChoice: AudioChoice; vertical: CropAnchor | null; cropPos: number | null; speed: number; editVolume: number; fadeIn: boolean; fadeOut: boolean; denoise: boolean; leveling: boolean; clipFx: AiCutFx; trackGains: typeof trackGains; overlays: OverlayItemUi[] };
  let past: string[] = [];
  let future: string[] = [];
  let present = '';
  let pending = '';
  let historyTimer: ReturnType<typeof setInterval> | null = null;
  const editState = () => JSON.stringify({ start, end, mute, audioChoice, vertical, cropPos, speed, editVolume, fadeIn, fadeOut, denoise, leveling, clipFx, trackGains, overlays: overlays.map((o) => ({ ...o, canvas: null })) } satisfies EditState);
  function drawHistory() {
    undoBtn.disabled = past.length === 0;
    redoBtn.disabled = future.length === 0;
  }
  function commitHistory() {
    const now = editState();
    if (now === present) return;
    past.push(present);
    if (past.length > 100) past.shift();
    future = [];
    present = now;
    drawHistory();
  }
  function startHistory() {
    stopHistory();
    past = [];
    future = [];
    // Výchozí stav až po dokončení otevření úprav.
    setTimeout(() => {
      present = pending = editState();
      drawHistory();
    }, 0);
    historyTimer = setInterval(() => {
      if (saving || gif || !present) return;
      const now = editState();
      if (now !== present && now === pending) commitHistory();
      pending = now;
    }, 250);
  }
  function stopHistory() {
    if (historyTimer) clearInterval(historyTimer);
    historyTimer = null;
    present = '';
  }
  function travelHistory(back: boolean) {
    if (!editing || saving || gif || !present) return;
    commitHistory();
    const next = (back ? past : future).pop();
    if (next === undefined) return;
    (back ? future : past).push(present);
    present = pending = next;
    const s = JSON.parse(next) as EditState;
    setVertical(s.vertical);
    cropPos = s.cropPos;
    start = s.start;
    end = s.end;
    setSpeed(s.speed);
    setEditVolume(s.editVolume);
    mute = muteBox.checked = s.mute;
    audioChoice = s.audioChoice;
    audioSelect.value = s.audioChoice;
    fadeIn = fadeInBox.checked = s.fadeIn;
    fadeOut = fadeOutBox.checked = s.fadeOut;
    denoise = denoiseBox.checked = s.denoise;
    leveling = levelingBox.checked = s.leveling;
    trackGains = s.trackGains;
    clipFx = s.clipFx;
    overlays = s.overlays;
    if (!overlays.some((o) => o.id === selectedOverlay)) selectedOverlay = null;
    renderOverlayLayer();
    renderOverlayChips();
    syncOverlayEditor(true);
    void redrawTextOverlays();
    drawFxPane();
    refreshLanes();
    applyPreviewAudio();
    layout();
    refreshButtons();
    drawHistory();
  }
  function nothingToDo(): boolean {
    // S kamerou zvlášť je i "nic nezměněno" práce: uložení ji zapeče do obrazu.
    const soundSame = mute || (Math.abs(editVolume - 1) < 0.005);
    if (subsPane?.burnDoc()) return false;
    return start <= 0.05 && end >= duration - 0.05 && !mute && audioChoice === 'mix' && soundSame && !fadeIn && !fadeOut && !denoise && !leveling && Object.keys(trackGains).length === 0 && !vertical && !gif && speed === 1 && !hasFx() && !hasOverlays() && !clip.camera && !clip.pip;
  }
  /** GIF: úsek musí být nejvýš GIF_MAX_SECONDS. */
  function gifTooLong(): boolean {
    return gif && end - start > GIF_MAX_SECONDS + 0.05;
  }
  function refreshButtons() {
    const idle = !saving && !broken && duration > 0;
    saveNewBtn.disabled = !idle || nothingToDo() || gifTooLong();
    saveNewBtn.textContent = gif ? t('gifSave') : t('trimSaveNew');
    // Jiný formát nejde "nahradit" - vždy nový klip (nebo soubor) vedle.
    replaceBtn.disabled = !idle || nothingToDo() || !!vertical || gif;
    replaceBtn.classList.toggle('hidden', gif);
    muteBox.disabled = gif;
    audioSelect.disabled = gif;
    editVolumeRange.disabled = gif || mute;
    fadeInBox.disabled = gif;
    fadeOutBox.disabled = gif;
    // GIF je bez rychlosti, zvuku a překryvů (krátká smyčka) - volby se schovají.
    speedRow.classList.toggle('hidden', gif);
    tabBtns.effects.disabled = gif;
    tabBtns.sound.disabled = gif;
    tabBtns.overlays.disabled = gif;
    tabBtns.subs.disabled = gif;
    // Náhled titulků sleduje formát (na výšku jsou ve výřezu a menší).
    subsPane?.refresh();
    if (gif && editTab !== 'format') setEditTab('format');
    overlaysRow.classList.toggle('hidden', gif || editTab !== 'overlays');
    cameraRow.classList.toggle('hidden', gif || !clip.camera);
    refreshTabDots();
    previewFx();
    saveNewBtn.title = nothingToDo() ? t('trimNothingToDo') : gifTooLong() ? t('gifTooLong', { max: GIF_MAX_SECONDS }) : '';
    replaceBtn.title = nothingToDo() ? t('trimNothingToDo') : '';
    replaceBtn.textContent = confirmReplace ? t('trimReplaceConfirm') : t('trimReplace');
    replaceBtn.classList.toggle('danger', confirmReplace);
    replaceBtn.classList.toggle('quiet', !confirmReplace);
    gifHint.classList.toggle('warn', gifTooLong());
    // Tlačítko, na které hráč klikl, se samo změní v průběh.
    const running = saving ? (saving.mode === 'replace' ? replaceBtn : saveNewBtn) : null;
    for (const btn of [saveNewBtn, replaceBtn]) btn.classList.toggle('btn-progress', btn === running);
    if (running && saving) {
      running.style.setProperty('--p', `${saving.percent}%`);
      running.textContent = t('trimWorking', { percent: saving.percent });
    }
  }
  function onReplaceClick() {
    if (!confirmReplace) {
      confirmReplace = true;
      refreshButtons();
      if (confirmTimer) clearTimeout(confirmTimer);
      confirmTimer = setTimeout(() => {
        confirmReplace = false;
        refreshButtons();
      }, 5000);
      return;
    }
    if (confirmTimer) clearTimeout(confirmTimer);
    confirmReplace = false;
    void save('replace');
  }
  function showNote(message: string, kind: 'ok' | 'error', ...actions: ({ label: string; onClick: () => void } | undefined)[]) {
    clear(note);
    note.append(h('span', {}, message));
    const shown = actions.filter((a): a is { label: string; onClick: () => void } => !!a);
    for (const action of shown) note.append(h('button', { class: 'small quiet', style: 'margin-left:10px', onclick: action.onClick }, action.label));
    note.className = `player-note ${kind}`;
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = setTimeout(() => note.classList.add('hidden'), kind === 'error' ? 8000 : shown.length ? 12000 : 4000);
  }
  /** Snímek, na kterém přehrávač stojí, jako náhled klipu (karta v knihovně i na Kine). */
  async function useFrameAsThumb() {
    if (!edit?.thumbnail) return;
    const at = video.currentTime || 0;
    try {
      await edit.thumbnail(clip, at);
      showNote(t('thumbFrameDone', { time: formatTime(at) }), 'ok');
    } catch (e) {
      options.onLog?.(`náhled ze snímku: ${(e as Error).message}`);
      showNote(t('thumbFrameFailed', { message: errorText(e, t) }), 'error');
    }
  }
  /** GIF z výběru: soubor vedle klipu, klip sám se nemění; okno zůstane v úpravách. */
  async function saveGif() {
    if (!edit?.gif || saving || nothingToDo() || gifTooLong()) return;
    saving = { mode: 'gif', percent: 0 };
    refreshButtons();
    const unsubscribe = edit.onProgress((p) => {
      if (saving && p.id === clip.id) {
        saving.percent = p.percent;
        refreshButtons();
      }
    });
    try {
      const result = await edit.gif(clip, { start, end });
      saving = null;
      const name = result.file.split(/[\\/]/).pop() ?? result.file;
      const reveal = edit.reveal;
      const discord = edit.discord;
      showNote(
        t('gifDone', { name, size: formatBytes(result.sizeBytes) }),
        'ok',
        reveal ? { label: t('gifReveal'), onClick: () => reveal(result.file) } : undefined,
        discord
          ? {
              label: t('libraryDiscord'),
              onClick: () => {
                showNote(t('discordSending'), 'ok');
                discord(result.file, clip.title)
                  .then(() => showNote(t('discordSent'), 'ok'))
                  .catch((e: unknown) => showNote(t('discordFailed', { message: errorText(e, t) }), 'error'));
              },
            }
          : undefined
      );
    } catch (e) {
      saving = null;
      options.onLog?.(`GIF: ${(e as Error).message}`);
      const message = (e as Error).message ?? String(e);
      showNote(/gif-too-long/.test(message) ? t('gifTooLong', { max: GIF_MAX_SECONDS }) : t('gifFailed', { message: errorText(e, t) }), 'error');
    } finally {
      unsubscribe();
      refreshButtons();
    }
  }
  async function save(mode: 'new' | 'replace') {
    if (!edit || saving || nothingToDo()) return;
    saving = { mode, percent: 0 };
    refreshButtons();
    const unsubscribe = edit.onProgress((p) => {
      if (saving && p.id === clip.id) {
        saving.percent = p.percent;
        refreshButtons();
      }
    });
    const original = clip;
    // Přepsání: soubor pustit z ruky, ať ho na Windows jde přejmenovat.
    if (mode === 'replace') {
      video.pause();
      video.removeAttribute('src');
      video.load();
      releasePair();
    }
    try {
      // Překryvy: text jako PNG (stejný obrázek jako v náhledu), obrázky a GIFy jako soubor; ffmpeg je položí na obraz.
      const overlayList = await overlayRequests();
      await subsPane?.flush();
      const result = await edit.run(original, { subtitles: gif ? null : subsPane?.burnDoc() ?? null, start, end, mute, mode, vertical: vertical ?? undefined, cropPos: vertical && vertical !== 'blur' ? cropPos : null, audio: audioChoice, trackGains: Object.keys(trackGains).length > 0 ? { ...trackGains } : null, speed, volume: editVolume, fadeIn, fadeOut, denoise, leveling, look: hasFx() ? { ...sanitizeCutFx(clipFx) } : null, overlays: overlayList });
      clip = result;
      renderMarkers();
      titleEl.textContent = clip.title;
      titleEl.title = clip.title;
      showNote(t('trimDone', { title: clip.title }), 'ok');
      saving = null;
      // Výsledek se rovnou ukáže: přepsaný soubor znovu (bez mezipaměti), nový klip místo původního.
      duration = clip.durationSeconds > 0 ? clip.durationSeconds : 0;
      start = 0;
      end = duration;
      toggleEdit(false);
      loadVideo(mode === 'replace');
    } catch (e) {
      saving = null;
      options.onLog?.(`úprava klipu: ${(e as Error).message}`);
      showNote(t('trimFailed', { message: errorText(e, t) }), 'error');
      if (mode === 'replace') loadVideo(true);
    } finally {
      unsubscribe();
      refreshButtons();
    }
  }

  // ---- klávesy ----------------------------------------------------------------------
  const onKey = (e: KeyboardEvent) => {
    // Nad přehrávačem je otevřený dialog nahrání (Nahrát z hlavičky) nebo Víc úhlů - klávesy patří jemu.
    if (document.querySelector('.upload-overlay, .angles-overlay')) return;
    if (e.key === 'Escape') {
      // Opravdovou celou obrazovku zavře Escape sám prohlížeč; náhradní (okno) tady.
      if (document.fullscreenElement) return;
      e.stopPropagation();
      e.preventDefault();
      if (stage.classList.contains('pseudo-full')) exitFullscreen();
      else close();
      return;
    }
    const target = e.target as HTMLElement | null;
    // Psaní do polí (název, text přes video) má své klávesy; tlačítko mezerníkem/Enterem zmáčkne samo sebe.
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (target && target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
    if (broken) return;
    if ((e.ctrlKey || e.metaKey) && editing && /^[zy]$/i.test(e.key)) {
      e.preventDefault();
      travelHistory(e.key.toLowerCase() === 'z' && !e.shiftKey);
      return;
    }
    // Klávesy obsluhuje přehrávač vždycky sám - i když má fokus video (to by šipkami měnilo hlasitost).
    const hasNeighbors = (options.neighbors?.(clip.id)?.total ?? 0) > 1;
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      if (video.paused) void video.play().catch(() => undefined);
      else video.pause();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      // Při prohlížení (i přes celou obrazovku) šipky přepínají klipy - jako šipky po stranách.
      // S Shiftem, v úpravách a u jediného klipu se posouvá čas.
      if (!editing && !e.shiftKey && hasNeighbors) go(dir);
      else video.currentTime = clamp(video.currentTime + (e.shiftKey ? 5 : 1) * dir, 0, duration || video.duration || 0);
    } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
      e.preventDefault();
      go(-1);
    } else if (e.key === 'ArrowDown' || e.key === 'PageDown') {
      e.preventDefault();
      go(1);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      video.muted = !video.muted;
    } else if (e.key === '<' || e.key === '>') {
      e.preventDefault();
      stepRate(e.key === '<' ? -1 : 1);
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFullscreen();
    } else if (editing && (e.key === 'i' || e.key === 'I')) {
      e.preventDefault();
      setStart(video.currentTime);
    } else if (editing && (e.key === 'o' || e.key === 'O')) {
      e.preventDefault();
      setEnd(video.currentTime);
    }
  };
  document.addEventListener('keydown', onKey, true);

  // ---- otevření / zavření --------------------------------------------------------------
  function close() {
    subsPane?.destroy();
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    stopHistory();
    gradeView.destroy();
    compare.destroy();
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    if ((window as any).__kinePlayerStageFullscreen === stageFullscreenHook) delete (window as any).__kinePlayerStageFullscreen;
    if (idleTimer) clearTimeout(idleTimer);
    releaseVideo();
    if (document.fullscreenElement === stage || document.fullscreenElement === video) void document.exitFullscreen().catch(() => undefined);
    if (stage.classList.contains('pseudo-full')) {
      stage.classList.remove('pseudo-full');
      document.body.classList.remove('player-pseudo-full');
      options.setWindowFullscreen?.(false);
    }
    window.removeEventListener('resize', onResize);
    sizeWatch?.disconnect();
    laneWatch?.disconnect();
    laneRun++;
    stopFilm();
    for (const id of settleTimers) window.clearTimeout(id);
    if (raf) cancelAnimationFrame(raf);
    if (guard) clearTimeout(guard);
    if (confirmTimer) clearTimeout(confirmTimer);
    if (noteTimer) clearTimeout(noteTimer);
    ambient?.stop();
    ambient = null;
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
      releasePair();
    } catch {
      // video už je pryč
    }
    overlay.remove();
    if (current === handle) current = null;
    options.onClose?.();
  }

  const handle: PlayerHandle = {
    close,
    clipId: () => clip.id,
    show,
    sync: (clips) => {
      const fresh = clips.find((c) => c.id === clip.id);
      if (!fresh) {
        // Klip smazaný nebo přejmenovaný soubor - vrstva nemá co ukazovat.
        if (!saving) close();
        return;
      }
      const cameraBefore = clip.camera;
      const pipBefore = clip.pip;
      clip = { ...fresh };
      titleEl.textContent = clip.title;
      titleEl.title = clip.title;
      renderMarkers();
      // Kamera zvlášť přibyla / zmizela (zapečená) / má jiný soubor - načíst znovu; jen jiná poloha - přeskládat.
      if ((cameraBefore?.file ?? null) !== (clip.camera?.file ?? null) || !!cameraBefore?.hidden !== !!clip.camera?.hidden) loadCamera(false);
      else if (!camDragging) layoutCamera();
      if (pipKey(pipBefore) !== pipKey(clip.pip)) loadPip(false);
      else if (!pipDragging) layoutPip();
      renderLayers();
      uploadedNote.classList.toggle('hidden', clip.upload?.state !== 'done');
      showCopy();
      refreshHeadButtons();
      refreshNav();
    },
  };
  current = handle;

  titleEl.textContent = clip.title;
  titleEl.title = clip.title;
  showCopy();
  refreshHeadButtons();
  document.body.append(overlay);
  loadVideo(false);
  renderMarkers();
  if (options.startEditing && edit) toggleEdit(true);
  layout();
  refreshNav();
  ambient = playerAmbient(video, stage, overlay, () => (clip.pip && !clip.pip.hidden && clip.pip.swapped && !pipBg.classList.contains('hidden') && pipBgVideo.readyState >= 2 ? pipBgVideo : null));
  if (clip.thumb) followImage(fileUrl(clip.thumb));
  return handle;
}
