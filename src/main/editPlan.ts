/**
 * Čistá část úprav (bez ffmpeg, bez electronu - testuje se): skládání
 * argumentů pro sestřih několika klipů do jednoho a pro export GIFu.
 */

import { cameraRect, pipRect, type CameraRect } from '../shared/liveLayout';
import { SOCIAL_OUTRO_SECONDS, socialFrameSize, socialWatermarkLayout, type SocialCorner, type SocialTarget } from '../shared/social';
import type { LiveCameraShape } from '../shared/types';
import { fxAudioFilters, fxFilters, type AiLook, type AiSegment } from '../shared/aiEffects';

/** Co o vstupním klipu víme (z knihovny a z hlavičky souboru). */
/**
 * Datový tok zvuku při ukládání a střihu (nastavení "Kvalita zvuku"; hlavní proces ho nastaví při
 * startu a při změně). Základ odpovídá dřívějším pevným hodnotám.
 */
let AAC_KBPS = 192;
let OPUS_KBPS = 128;
export function setAudioRates(rates: { aac: number; opus: number }): void {
  AAC_KBPS = Math.max(96, Math.min(320, Math.round(rates.aac)));
  OPUS_KBPS = Math.max(64, Math.min(256, Math.round(rates.opus)));
}
/** AAC pro tenhle krok; kroky, které dřív braly 160 kb/s (spojování, zastavený snímek), je berou dál, dokud si hráč nezvolí víc. */
const aac = (was = 192) => `${was === 160 && AAC_KBPS <= 192 ? 160 : AAC_KBPS}k`;
const opus = () => `${OPUS_KBPS}k`;

export type MergeInput = {
  file: string;
  width: number | null;
  height: number | null;
  /** Má klip zvukovou stopu? Bez ní se doplní ticho, ať jde vše spojit. */
  hasAudio: boolean;
  fps: number | null;
  durationSeconds: number;
  /** Prolnutí s koncem předchozího vstupu (ffmpeg xfade: druh a vteřiny); bez něj obyčejný střih. */
  xfade?: { kind: string; seconds: number } | null;
};

export type MergePlan = {
  args: string[];
  width: number;
  height: number;
  fps: number;
  totalSeconds: number;
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Sestřih: všechny klipy se převedou na společný rozměr (největší z nich;
 * menší dostanou černé pruhy, ne roztažení), společné fps a zvuk 48 kHz
 * stereo, a spojí filtrem concat. Překóduje se libx264 (veryfast) - klipy
 * z různých hraní mívají různé rozlišení, přímé spojení bez překódování by
 * u nich nešlo.
 */
/** Pár tisícin vteřiny náběhu a doznění na krajích střihu - bez toho zvuk ve střihu lupne. */
const softEdges = (seconds: number) => `afade=t=in:d=0.012${seconds > 0.1 ? `,afade=t=out:st=${(seconds - 0.02).toFixed(3)}:d=0.02` : ''}`;

export function mergePlan(inputs: MergeInput[], output: string): MergePlan {
  if (inputs.length < 2) throw new Error('too-few');
  const width = even(Math.max(...inputs.map((i) => i.width ?? 0), 320));
  const height = even(Math.max(...inputs.map((i) => i.height ?? 0), 180));
  const fps = Math.max(...inputs.map((i) => i.fps ?? 0)) >= 50 ? 60 : 30;
  let totalSeconds = inputs.reduce((sum, i) => sum + Math.max(0, i.durationSeconds), 0);

  const args: string[] = ['-y'];
  for (const input of inputs) args.push('-i', input.file);
  const parts: string[] = [];
  const chain: string[] = [];
  const blend = inputs.some((input, i) => i > 0 && !!input.xfade && /^[a-z]{2,16}$/.test(input.xfade.kind) && input.xfade.seconds >= 0.1);
  if (blend) {
    // Prolínání (xfade) potřebuje přesně znát, kde který vstup končí: každý se proto dorovná na celé
    // snímky (poslední snímek se podrží, zvuk doplní tichem) a spojuje se po dvojicích - prolnutím,
    // nebo obyčejným střihem. (setpts ruší údaj o snímkové frekvenci, kterou xfade vyžaduje - proto je
    // před fps, ne za ním.)
    const lengths = inputs.map((input) => Math.max(2, Math.floor(Math.max(0, input.durationSeconds) * fps)) / fps);
    inputs.forEach((input, i) => {
      const d = lengths[i].toFixed(4);
      parts.push(
        `[${i}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=${fps},trim=duration=${d}[v${i}]`
      );
      if (input.hasAudio) parts.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS,${softEdges(lengths[i])}[a${i}]`);
      else parts.push(`aevalsrc=0:s=48000:c=stereo:d=${d}[a${i}]`);
    });
    let v = '[v0]';
    let a = '[a0]';
    let at = lengths[0];
    for (let i = 1; i < inputs.length; i++) {
      const x = inputs[i].xfade;
      const last = i === inputs.length - 1;
      const vOut = last ? '[v]' : `[xv${i}]`;
      const aOut = last ? '[a]' : `[xa${i}]`;
      const wanted = x && /^[a-z]{2,16}$/.test(x.kind) ? Math.min(x.seconds, lengths[i - 1] / 3, lengths[i] / 3) : 0;
      const d = Math.round(wanted * fps) / fps;
      if (x && d >= 0.1) {
        parts.push(`${v}[v${i}]xfade=transition=${x.kind}:duration=${d.toFixed(4)}:offset=${(at - d).toFixed(4)}${vOut}`);
        parts.push(`${a}[a${i}]acrossfade=d=${d.toFixed(4)}:c1=tri:c2=tri${aOut}`);
        at += lengths[i] - d;
      } else {
        // concat nedává stálou snímkovou frekvenci, kterou další xfade vyžaduje - proto fps za ním.
        parts.push(`${v}${a}[v${i}][a${i}]concat=n=2:v=1:a=1[cv${i}]${aOut}`, `[cv${i}]fps=${fps}${vOut}`);
        at += lengths[i];
      }
      v = vOut;
      a = aOut;
    }
    totalSeconds = at;
  } else {
    inputs.forEach((input, i) => {
      parts.push(
        `[${i}:v:0]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`
      );
      if (input.hasAudio) parts.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${softEdges(input.durationSeconds)}[a${i}]`);
      else parts.push(`aevalsrc=0:s=48000:c=stereo:d=${Math.max(0.1, input.durationSeconds).toFixed(3)}[a${i}]`);
      chain.push(`[v${i}][a${i}]`);
    });
    parts.push(`${chain.join('')}concat=n=${inputs.length}:v=1:a=1[v][a]`);
  }
  args.push(
    '-filter_complex',
    parts.join(';'),
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    aac(160),
    '-progress',
    'pipe:1',
    '-nostats',
    '-loglevel',
    'error',
    output
  );
  return { args, width, height, fps, totalSeconds };
}

export type GifOptions = {
  start: number;
  end: number;
  /** Šířka výsledku v px (výška podle poměru). */
  width: number;
  fps: number;
};

/** Nejdelší GIF - delší by měl desítky MB a Discord ho nevezme. */
export const GIF_MAX_SECONDS = 15;
export const GIF_WIDTH = 480;
export const GIF_FPS = 15;

/**
 * GIF ze zvoleného úseku: dvě fáze v jednom filtru (paleta z celého úseku,
 * pak dithering), bez zvuku, smyčka. Šířka pevná, výška podle poměru.
 */
export function gifArgs(input: string, output: string, options: GifOptions): { args: string[]; lengthSeconds: number } {
  const start = Math.max(0, options.start);
  const lengthSeconds = Math.min(GIF_MAX_SECONDS, Math.max(0.2, options.end - start));
  const width = Math.max(64, Math.round(options.width));
  const fps = Math.min(30, Math.max(5, Math.round(options.fps)));
  const filter = `fps=${fps},scale=${width}:-2:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=160:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  const args = ['-y', '-ss', start.toFixed(3), '-t', lengthSeconds.toFixed(3), '-i', input, '-an', '-vf', filter, '-loop', '0', '-progress', 'pipe:1', '-nostats', '-loglevel', 'error', output];
  return { args, lengthSeconds };
}

export type ProbeResult = {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  /** Má soubor zvukovou stopu? (sestřih klipů bez zvuku doplní ticho) */
  hasAudio: boolean;
  fps: number | null;
  /** Kodek obrazu a první zvukové stopy ("h264", "hevc", "aac"...) - pro přidání cizího videa. */
  videoCodec: string | null;
  audioCodec: string | null;
  /** Obraz je otočený značkou v souboru (video z telefonu) - rozměry v hlavičce pak nesedí s tím, co je vidět. */
  rotated: boolean;
};

/** Rozbor hlavičky, kterou ffmpeg vypíše při `-i soubor` (ffmpeg-static nemá ffprobe). */
export function parseProbe(stderr: string): ProbeResult {
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const durationSeconds = dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : null;
  const videoLine = /Stream #\d+:\d+.*?Video:.*/.exec(stderr)?.[0] ?? '';
  const size = /\b(\d{2,5})x(\d{2,5})\b/.exec(videoLine);
  const fps = /\b(\d+(?:\.\d+)?) fps\b/.exec(videoLine);
  return {
    durationSeconds: durationSeconds !== null && Number.isFinite(durationSeconds) ? durationSeconds : null,
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
    hasAudio: /Stream #\d+:\d+.*?Audio:/.test(stderr),
    fps: fps ? Number(fps[1]) : null,
    videoCodec: /Stream #\d+:\d+.*?Video:\s*([a-z0-9_]+)/i.exec(stderr)?.[1]?.toLowerCase() ?? null,
    audioCodec: /Stream #\d+:\d+.*?Audio:\s*([a-z0-9_]+)/i.exec(stderr)?.[1]?.toLowerCase() ?? null,
    rotated: (() => {
      const rot = /rotation of (-?\d+(?:\.\d+)?) degrees/i.exec(stderr) ?? /\brotate\s*:\s*(-?\d+)/i.exec(stderr);
      return !!rot && Math.round(Math.abs(Number(rot[1]))) % 360 !== 0;
    })(),
  };
}

/**
 * Jak dostat cizí video do knihovny, aby šlo v appce přehrát i upravit:
 * 'copy' = soubor tak, jak je; 'remux' = jen přebalit do MP4 (rychlé, beze ztráty);
 * 'audio' = obraz nechat, zvuk převést do AAC; 'transcode' = převést celé do H.264 + AAC.
 * Přehrávač (Chromium) umí H.264, VP8, VP9 a AV1 se zvukem AAC, MP3, Opus, Vorbis a FLAC -
 * HEVC z telefonu, ProRes z kamery nebo zvuk AC-3 by v něm nehrály. Otočené video se převádí
 * vždycky (po převodu je obraz doopravdy na výšku a rozměry sedí).
 */
export function importPlan(ext: string, info: Pick<ProbeResult, 'videoCodec' | 'audioCodec' | 'rotated'>): 'copy' | 'remux' | 'audio' | 'transcode' {
  const e = ext.toLowerCase();
  const video = info.videoCodec ?? '';
  const audio = info.audioCodec;
  if (info.rotated || !['h264', 'vp8', 'vp9', 'av1'].includes(video)) return 'transcode';
  const audioPlays = audio === null || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(audio);
  if (e === '.webm') return audioPlays && video !== 'h264' ? 'copy' : 'transcode';
  // Do MP4 patří H.264 (a AV1 / VP9); VP8 v něm být nemůže.
  if (video === 'vp8') return 'transcode';
  const audioInMp4 = audio === null || ['aac', 'mp3', 'opus', 'flac'].includes(audio);
  if (!audioInMp4) return 'audio';
  return e === '.mp4' ? 'copy' : 'remux';
}

/** Řádek "out_time_us=1234567" (starší ffmpeg "out_time_ms" - obojí mikrosekundy) -> procenta hotovo. */
export function progressPercent(line: string, totalSeconds: number): number | null {
  const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
  if (!m || totalSeconds <= 0) return null;
  return Math.min(99, Math.round((Number(m[1]) / 1e6 / totalSeconds) * 100));
}

// ---- na výšku 9:16 --------------------------------------------------------------------

export type VerticalMode = 'left' | 'center' | 'right' | 'blur';

/** Filtr ffmpeg pro výřez na výšku; null = bez výřezu. */
export function verticalCropFilter(anchor: VerticalMode | undefined | null, pos?: number | null): string | null {
  if (!anchor) return null;
  // Šířka 9:16 sudá (yuv420p chce sudé rozměry); když je obraz už užší, nechá se celý.
  const w = "'trunc(min(iw,ih*9/16)/2)*2'";
  if (anchor === 'blur') {
    return [
      'split[bg][fg]',
      `[bg]crop=w=${w}:h=ih:x='(iw-ow)/2':y=0,boxblur=luma_radius=24:luma_power=2:chroma_radius=12:chroma_power=1[bgb]`,
      `[fg]scale=w=${w}:h=-2[fgs]`,
      "[bgb][fgs]overlay=x='(W-w)/2':y='(H-h)/2'",
    ].join(';');
  }
  // Vlastní poloha výřezu (hráč ho v náhledu posunul): 0 = úplně vlevo, 1 = vpravo.
  const custom = typeof pos === 'number' && Number.isFinite(pos) ? Math.min(1, Math.max(0, pos)) : null;
  const k = custom !== null ? custom.toFixed(4) : anchor === 'left' ? '0' : anchor === 'right' ? '1' : '0.5';
  // ow = šířka výstupu.
  return `crop=w=${w}:h=ih:x='(iw-ow)*${k}':y=0`;
}

// ---- slepení klipu: obraz + zvuk hry + mikrofon ---------------------------------------

export type ClipMuxInput = {
  /** Seznam kousků obrazu (a zvuku hry) pro concat demuxer (ffconcat s délkami). */
  videoList: string;
  /** Má proud obrazu i zvukovou stopu (zvuk hry)? */
  hasSystemAudio: boolean;
  /** Seznam kousků mikrofonu (zvlášť nahrávaný), nebo null. */
  micList?: string | null;
  /** Kde v klipu začíná mikrofon (ms; záporné = začátek se uřízne) - z planClip. */
  micOffsetMs?: number;
  /** Hlasitost hry a mikrofonu v klipu (1 = beze změny). */
  systemGain?: number;
  micGain?: number;
  /** Posun celého zvuku vůči obrazu v ms (kladné = zvuk později) - kalibrace hráčem. */
  audioOffsetMs?: number;
  /**
   * O kolik je zvuk hry v proudu obrazu pozadu (ms) - když jde přímo z
   * Windows přes pomocníka (Web Audio s náskokem). V klipu se o tolik
   * posune dopředu; mikrofon má vlastní proud a tohle se ho netýká.
   */
  systemLatencyMs?: number;
  /** Kromě smíchané stopy i samostatné stopy: jen hra, jen mikrofon (pro střih). */
  separateTracks?: boolean;
  container: 'mp4' | 'webm';
  output: string;
  /** Délka obrazu v sekundách - zvuk se na ni ořízne. */
  durationSeconds: number;
  /** Hlasový povel: úsek klipu (s), kde se mikrofon ztlumí; null = nic. */
  micMute?: { from: number; to: number } | null;
  /** Hlasový chat zvlášť (z jiného výstupu, vlastní proud), nebo null. */
  chatList?: string | null;
  /** Kde v klipu začíná chat (ms) - z planClip jako u mikrofonu. */
  chatOffsetMs?: number;
  /** Zvuk hry z vlastních kousků (přímé nahrávání obrazu zvuk nemá), nebo null = je v proudu obrazu. */
  gameList?: string | null;
  /** Kde v klipu začíná (ms) - z planClip jako u mikrofonu. */
  gameOffsetMs?: number;
  /** Kdy klip začíná (ISO) - creation_time v souboru; podle něj Víc úhlů odhadne posun klipu kamaráda. */
  createdAt?: string | null;
};

/** Stopy zvuku v hotovém klipu, v pořadí (první hraje přehrávač i Kine). */
export type AudioTrackKind = 'mix' | 'game' | 'mic' | 'chat';

/** Zdroje zvuku, ze kterých se skládá smíchaná stopa (pořadí samostatných stop v souboru). */
export const AUDIO_SOURCES = ['game', 'mic', 'chat'] as const;
export type AudioSource = (typeof AUDIO_SOURCES)[number];
const SOURCE_TITLES: Record<AudioSource, string> = { game: 'Game', mic: 'Mic', chat: 'Voice chat' };

/** Posun zvukové stopy: kladný = zpozdit (ticho na začátek), záporný = uříznout začátek. */
function shiftFilter(ms: number): string | null {
  const rounded = Math.round(ms);
  if (rounded === 0) return null;
  if (rounded > 0) return `adelay=delays=${rounded}:all=1`;
  return `atrim=start=${(-rounded / 1000).toFixed(3)},asetpts=PTS-STARTPTS`;
}

/**
 * Ztlumení mikrofonu v úseku klipu (vyslovený hlasový povel) s krátkými
 * náběhy (60 ms), ať to necvakne. Za posunem mikrofonu - čas t je čas klipu.
 */
export function micMuteFilter(win: { from: number; to: number } | null | undefined): string | null {
  if (!win || !Number.isFinite(win.from) || !Number.isFinite(win.to) || !(win.to > win.from)) return null;
  const a = Math.max(0, win.from).toFixed(3);
  const b = Math.max(0, win.to).toFixed(3);
  return `volume='min(1,max(0,max(${a}-t,t-${b})/0.06))':eval=frame`;
}

function volumeFilter(gain: number | undefined): string | null {
  const g = Number.isFinite(gain) ? Math.max(0, Math.min(2, Number(gain))) : 1;
  return Math.abs(g - 1) < 0.005 ? null : `volume=${g.toFixed(2)}`;
}

/**
 * Srovnání zvuku podle časových značek: skutečné mezery (mezi generacemi,
 * výpadky) se doplní tichem a překryvy uříznou - ale až od 100 ms.
 *
 * Do 0.13.5 to bylo od 10 ms. Časové značky zvuku z Chromia ale kolísají
 * o milisekundy až desítky ms (zvuk Windows chodí po kouscích, při zátěži
 * později), takže ffmpeg vkládal ticho a ořezával zvuk mnohokrát za
 * sekundu - klip „sekal“. Týkalo se to klipů, kde se zvuk znovu kóduje:
 * vždy H.264 (mp4 + AAC), u VP8/VP9 jen s mikrofonem nebo hlasitostí;
 * VP8 bez mikrofonu zvuk jen kopíruje, proto tam sekání nebylo. Kousky se
 * od 0.13.6 skládají přesně podle času nahrání (segments.planClip), takže
 * se zvuk na spojích neposouvá a jemné srovnávání není potřeba.
 */
const RESAMPLE = 'aresample=async=1:min_hard_comp=0.100:first_pts=0';
const STEREO = 'aformat=sample_fmts=fltp:channel_layouts=stereo';

/**
 * Které stopy klip bude mít (podle toho, co se nahrálo a jak je nastaveno):
 * jeden zdroj = jedna stopa; víc zdrojů = smíchaná stopa (hraje všude) a se
 * `separate` za ní každý zdroj zvlášť (hra, mikrofon, chat - pro střih).
 */
export function clipAudioTracks(hasSystemAudio: boolean, hasMic: boolean, separate: boolean, hasChat = false): AudioTrackKind[] {
  const sources: AudioSource[] = [...(hasSystemAudio ? (['game'] as const) : []), ...(hasMic ? (['mic'] as const) : []), ...(hasChat ? (['chat'] as const) : [])];
  if (sources.length <= 1) return sources;
  return separate ? ['mix', ...sources] : ['mix'];
}

/**
 * Argumenty ffmpeg pro klip: obraz se jen kopíruje (žádné překódování), zvuk
 * se smíchá až tady - hra z proudu obrazu, mikrofon ze svého proudu, každý
 * se svou hlasitostí, mikrofon na místě podle planClip. Součet hlídá
 * limiter, ať hlasitá hra s hlasem nepřebudí. Se `separateTracks` má soubor
 * tři stopy: 1) hra + mikrofon (hraje každý přehrávač i Kine), 2) jen hra,
 * 3) jen mikrofon - v úpravách pak jde klip uložit třeba bez hlasu.
 */
export function clipMuxArgs(input: ClipMuxInput): string[] {
  const mp4 = input.container === 'mp4';
  const args = ['-loglevel', 'error', '-fflags', '+genpts', '-f', 'concat', '-safe', '0', '-i', input.videoList];
  const mic = !!input.micList;
  const chat = !!input.chatList;
  // Vstupy: 0 obraz + hra, pak mikrofon, pak chat (když jsou), nakonec hra z vlastních kousků (přímé nahrávání obrazu).
  let next = 1;
  const micIndex = mic ? next++ : -1;
  const chatIndex = chat ? next++ : -1;
  if (mic) args.push('-f', 'concat', '-safe', '0', '-i', input.micList!);
  if (chat) args.push('-f', 'concat', '-safe', '0', '-i', input.chatList!);
  const gameIndex = input.gameList ? next++ : 0;
  if (input.gameList) args.push('-f', 'concat', '-safe', '0', '-i', input.gameList);

  const audioOffset = input.audioOffsetMs ?? 0;
  const tracks = clipAudioTracks(input.hasSystemAudio, mic, !!input.separateTracks, chat);
  const chains: string[] = [];
  const maps: string[] = ['-map', '0:v:0'];
  const titles: string[] = [];

  // Vlastní kousky hry mají zpoždění už v gameOffsetMs (planClip).
  const gameShift = input.gameList ? (input.gameOffsetMs ?? 0) + audioOffset : audioOffset - Math.max(0, input.systemLatencyMs ?? 0);
  const filters: Record<AudioSource, string[]> = {
    game: [RESAMPLE, volumeFilter(input.systemGain), shiftFilter(gameShift), STEREO].filter((f): f is string => !!f),
    mic: [RESAMPLE, volumeFilter(input.micGain), shiftFilter((input.micOffsetMs ?? 0) + audioOffset), micMuteFilter(input.micMute), STEREO].filter((f): f is string => !!f),
    // Chat se nahrával místo ve stopě hry - stejná hlasitost jako hra.
    chat: [RESAMPLE, volumeFilter(input.systemGain), shiftFilter((input.chatOffsetMs ?? 0) + audioOffset), STEREO].filter((f): f is string => !!f),
  };
  const inputOf: Record<AudioSource, number> = { game: gameIndex, mic: micIndex, chat: chatIndex };
  const sources = AUDIO_SOURCES.filter((src) => (src === 'game' ? input.hasSystemAudio : src === 'mic' ? mic : chat));

  // WebM (VP8/VP9) se zvukem hry beze změn: zvuk se jen zkopíruje (Opus zůstane Opusem).
  const copyGame = !mp4 && tracks.length === 1 && tracks[0] === 'game' && Math.abs((input.systemGain ?? 1) - 1) < 0.005 && Math.round(gameShift) === 0;

  const tag: Record<AudioSource, string> = { game: 'g', mic: 'm', chat: 'c' };
  if (tracks.length > 1 || tracks[0] === 'mix') {
    // Víc zdrojů: smíchaná stopa (s omezovačem, ať součet nepřebudí), za ní samostatné stopy.
    const separate = tracks.length > 1;
    for (const src of sources) chains.push(`[${inputOf[src]}:a]${filters[src].join(',')}${separate ? `,asplit=2[${tag[src]}1][${tag[src]}2]` : `[${tag[src]}1]`}`);
    chains.push(`${sources.map((src) => `[${tag[src]}1]`).join('')}amix=inputs=${sources.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:attack=5:release=50:level=false:latency=1[mix]`);
    maps.push('-map', '[mix]');
    titles.push(sources.map((src) => (src === 'chat' ? 'chat' : SOURCE_TITLES[src].toLowerCase())).join(' + ').replace(/^./, (c) => c.toUpperCase()));
    if (separate) {
      for (const src of sources) {
        maps.push('-map', `[${tag[src]}2]`);
        titles.push(SOURCE_TITLES[src]);
      }
    }
  } else if (tracks[0] === 'game') {
    if (copyGame) maps.push('-map', `${gameIndex}:a:0`);
    else {
      chains.push(`[${gameIndex}:a]${filters.game.join(',')}[g1]`);
      maps.push('-map', '[g1]');
    }
    titles.push('Game');
  } else if (tracks[0] === 'mic' || tracks[0] === 'chat') {
    const src = tracks[0];
    chains.push(`[${inputOf[src]}:a]${filters[src].join(',')}[${tag[src]}1]`);
    maps.push('-map', `[${tag[src]}1]`);
    titles.push(SOURCE_TITLES[src]);
  }

  if (chains.length > 0) args.push('-filter_complex', chains.join(';'));
  args.push(...maps, '-c:v', 'copy');
  if (tracks.length > 0) {
    if (copyGame) args.push('-c:a', 'copy');
    // AAC 192k: zvuk už jednou prošel Opusem v nahrávání - vyšší datový tok, ať druhé kódování není slyšet.
    else args.push('-c:a', mp4 ? 'aac' : 'libopus', '-b:a', mp4 ? aac() : opus());
    // Název stopy: title (VLC a spol.) i handler_name - podle něj ji jmenuje Chromium (přehrávač v appce, nabídka ⋮ Audio Tracks).
    titles.forEach((title, i) => args.push(`-metadata:s:a:${i}`, `title=${title}`, `-metadata:s:a:${i}`, `handler_name=${title}`));
    // Jen první stopa je výchozí - přehrávače bez výběru stop hrají ji.
    if (titles.length > 1) titles.forEach((_, i) => args.push(`-disposition:a:${i}`, i === 0 ? 'default' : '0'));
  }
  if (input.createdAt) args.push('-metadata', `creation_time=${input.createdAt}`);
  // Zvuk může být delší než obraz - uříznout na délku obrazu.
  args.push('-t', (input.durationSeconds + 0.05).toFixed(3));
  if (mp4) args.push('-movflags', '+faststart');
  args.push(input.output);
  return args;
}

/**
 * Zvuk při úpravě klipu: všechno jako v originále ('mix'), nic, nebo vybrané
 * zdroje ('game', 'mic', 'chat' i dvojice jako 'game+mic' = bez chatu).
 */
export type AudioChoice = 'mix' | 'none' | AudioSource | 'game+mic' | 'game+chat' | 'mic+chat';

/** Výběr zdrojů z volby ('game+mic' -> ['game', 'mic']); 'mix' / 'none' -> null. */
export function choiceSources(choice: AudioChoice | undefined): AudioSource[] | null {
  if (!choice || choice === 'mix' || choice === 'none') return null;
  const list = String(choice).split('+').filter((x): x is AudioSource => (AUDIO_SOURCES as readonly string[]).includes(x));
  return list.length > 0 ? AUDIO_SOURCES.filter((src) => list.includes(src)) : null;
}

/** Volba ze zapnutých zdrojů (tlačítka v přehrávači): všechny = 'mix', žádný = 'none'. */
export function choiceFrom(on: AudioSource[], available: AudioSource[]): AudioChoice {
  const picked = available.filter((src) => on.includes(src));
  if (picked.length === 0) return 'none';
  if (picked.length === available.length) return 'mix';
  return picked.join('+') as AudioChoice;
}

/**
 * Které zvukové stopy vzít při úpravě klipu a jaké stopy bude mít výsledek.
 * `layout` = stopy zdroje (u starších klipů neznámé -> jedna stopa).
 * 'mix' nechá všechny stopy (i samostatné), jeden zdroj vezme jen tu stopu,
 * dva zdroje se smíchají do jedné stopy (`mix` = filtr pro -filter_complex,
 * výstup [amix]). Když zdroj ve zdroji není, použije se první stopa.
 */
/** Hlasitosti jednotlivých stop z editoru: jen známé zdroje, 0-2; samé 100 % = null (nic neměnit). */
export function sanitizeTrackGains(value: unknown): Partial<Record<AudioSource, number>> | null {
  if (!value || typeof value !== 'object') return null;
  const out: Partial<Record<AudioSource, number>> = {};
  for (const src of AUDIO_SOURCES) {
    const raw = (value as Record<string, unknown>)[src];
    if (raw === undefined || raw === null) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && Math.abs(n - 1) > 0.005) out[src] = Math.round(Math.max(0, Math.min(2, n)) * 100) / 100;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function trimAudioPlan(layout: AudioTrackKind[] | undefined, choice: AudioChoice | undefined, gains: Partial<Record<AudioSource, number>> | null = null): { maps: string[]; tracks: AudioTrackKind[] | null; mix?: string } {
  if (choice === 'none') return { maps: [], tracks: [] };
  const known = layout && layout.length > 0 ? layout : null;
  // S vlastními hlasitostmi se i "všechno" míchá znovu ze samostatných stop (hotový mix už rozdělit nejde).
  const wanted = choiceSources(choice) ?? (gains && known ? AUDIO_SOURCES.filter((src) => known.includes(src)) : null);
  if (!wanted || !known || wanted.length === 0) return { maps: ['-map', '0:a?'], tracks: known };
  const idx = wanted.map((src) => known.indexOf(src)).filter((i) => i >= 0);
  if (idx.length === 0) return { maps: ['-map', '0:a:0?'], tracks: known.slice(0, 1) };
  const gainOf = (i: number) => gains?.[known[i] as AudioSource] ?? 1;
  if (idx.length === 1) {
    const g = gainOf(idx[0]);
    if (Math.abs(g - 1) <= 0.005) return { maps: ['-map', `0:a:${idx[0]}`], tracks: [known[idx[0]]] };
    return { maps: ['-map', '[amix]'], tracks: [known[idx[0]]], mix: `[0:a:${idx[0]}]volume=${g},alimiter=limit=0.97:attack=5:release=50:level=false:latency=1[amix]` };
  }
  if (idx.some((i) => Math.abs(gainOf(i) - 1) > 0.005)) {
    const pre = idx.map((i, k) => `[0:a:${i}]volume=${gainOf(i)}[g${k}]`).join(';');
    return { maps: ['-map', '[amix]'], tracks: ['mix'], mix: `${pre};${idx.map((_, k) => `[g${k}]`).join('')}amix=inputs=${idx.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:attack=5:release=50:level=false:latency=1[amix]` };
  }
  const mix = `${idx.map((i) => `[0:a:${i}]`).join('')}amix=inputs=${idx.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.97:attack=5:release=50:level=false:latency=1[amix]`;
  return { maps: ['-map', '[amix]'], tracks: ['mix'], mix };
}

// ---- zkrácení klipu: rychlost, text, výřez, zvuk -----------------------------------------

/** Rychlosti v úpravách (zpomalení i zrychlení); 1 = beze změny. */
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

/** Rychlost z okna na jednu z povolených (nesmysl = 1). */
export function normalizeSpeed(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 1;
  let best: number = 1;
  for (const s of SPEEDS) if (Math.abs(s - n) < Math.abs(best - n)) best = s;
  return best;
}

/** atempo zvládne 0,5-100; pomalejší by se muselo řetězit - tady stačí jeden článek. */
export function atempoChain(speed: number): string | null {
  if (Math.abs(speed - 1) < 0.001) return null;
  const parts: string[] = [];
  let rest = speed;
  while (rest < 0.5) {
    parts.push('atempo=0.5');
    rest /= 0.5;
  }
  parts.push(`atempo=${Number(rest.toFixed(4))}`);
  return parts.join(',');
}

export type TextPosition = 'top' | 'center' | 'bottom';

/** Kde leží obrázek s textem (PNG ze stránky) ve výsledném snímku: vodorovně uprostřed, svisle podle volby. */
export function textOverlayPosition(position: TextPosition): string {
  const y = position === 'top' ? 'H*0.07' : position === 'center' ? '(H-h)/2' : 'H-h-H*0.08';
  return `x='(W-w)/2':y='${y}'`;
}

// ---- překryvy: text, obrázek, GIF kdekoli v obraze ---------------------------------------

/**
 * Jeden překryv přes video. Poloha a velikost jsou zlomky výsledného obrazu
 * (0-1), ať sedí stejně v náhledu v okně i ve výsledku: `cx`, `cy` = střed,
 * `w` = šířka (výška podle poměru stran souboru). `from` / `to` = od kdy do
 * kdy je vidět (sekundy výsledku; chybí = celou dobu). Text přijde z okna už
 * nakreslený jako PNG (soubor), takže pro ffmpeg je to obrázek.
 */
/** Jak skrýt místo v obraze: rozmazat, kostičky, černě. */
export const HIDE_STYLES = ['blur', 'pixel', 'black'] as const;
export type HideStyle = (typeof HIDE_STYLES)[number];

export type OverlayItem = {
  /** 'gif' i pro video ve smyčce. */
  kind: 'image' | 'gif' | 'video' | 'hide';
  /** Skrytí místa v obraze (přezdívka, chat): jak a výška jako podíl výšky obrazu. Bez souboru. */
  hide?: HideStyle;
  h?: number;
  /** Přes celý obraz (ořízne se, ať vyplní) - vložky v AI sestřihu. */
  cover?: boolean;
  file: string;
  cx: number;
  cy: number;
  w: number;
  from?: number | null;
  to?: number | null;
  /** Naskočit a zmizet plynule (efekty ve scéně z AI sestřihu). */
  fade?: boolean;
};

/** Nejvíc překryvů na jeden klip - každý je další vstup ffmpeg a filtr navíc. */
export const OVERLAY_MAX = 8;

const clamp01 = (n: unknown, fallback: number) => (Number.isFinite(Number(n)) ? Math.max(0, Math.min(1, Number(n))) : fallback);

/** Očistí překryvy z okna: zlomky do 0-1, šířka aspoň 2 %, časy jen rozumné, nejvýš OVERLAY_MAX. */
export function normalizeOverlays(items: unknown): OverlayItem[] {
  if (!Array.isArray(items)) return [];
  const out: OverlayItem[] = [];
  for (const raw of items) {
    const o = raw as Partial<OverlayItem> | null;
    const hide = o?.kind === 'hide';
    if (!o || (!hide && (typeof o.file !== 'string' || !o.file))) continue;
    const kind = hide ? 'hide' : o.kind === 'gif' || o.kind === 'video' ? o.kind : 'image';
    const from = Number.isFinite(Number(o.from)) && Number(o.from) > 0 ? Number(o.from) : null;
    const to = Number.isFinite(Number(o.to)) && Number(o.to) > 0 ? Number(o.to) : null;
    out.push({ ...(hide ? { hide: (HIDE_STYLES as readonly string[]).includes(String(o.hide)) ? o.hide : 'blur', h: Math.max(0.02, clamp01(o.h, 0.1)) } : {}), kind, file: hide ? '' : o.file!, cx: clamp01(o.cx, 0.5), cy: clamp01(o.cy, 0.5), w: Math.max(0.02, clamp01(o.w, 0.3)), from, to: to !== null && from !== null && to <= from ? null : to, ...(o.fade === true ? { fade: true } : {}), ...(o.cover === true ? { cover: true } : {}) });
    if (out.length >= OVERLAY_MAX) break;
  }
  return out;
}

/** Vstupní volby ffmpeg pro soubor překryvu: obrázek se opakuje donekonečna, GIF ve smyčce. */
export function overlayInputArgs(item: OverlayItem): string[] {
  if (item.kind === 'hide') return [];
  // Video začne hrát od začátku ve chvíli, kdy se má ukázat (ne uprostřed).
  if (item.kind === 'video') return ['-itsoffset', (item.from ?? 0).toFixed(3), '-stream_loop', '-1', '-i', item.file];
  return item.kind === 'gif' ? ['-stream_loop', '-1', '-i', item.file] : ['-loop', '1', '-i', item.file];
}

/** Šířka překryvu v pixelech výsledku (sudá kvůli yuv420p, aspoň 2). */
export function overlayPixelWidth(item: OverlayItem, frameWidth: number): number {
  return Math.max(2, Math.round((frameWidth * item.w) / 2) * 2);
}

/**
 * Filtr pro jeden překryv: zmenšit na šířku `w` výsledku (výška podle poměru,
 * sudá kvůli yuv420p) a položit středem na (cx, cy); `enable` ho ukáže jen
 * v daném čase. `shortest=1`: překryvy jsou nekonečné (smyčka), výsledek
 * končí s videem. `frameWidth` = šířka výsledného obrazu (po výřezu na výšku).
 */
export function overlayFilter(item: OverlayItem, inputIndex: number, inLabel: string, outLabel: string, tag: string, frameWidth: number, frameHeight = 0): string {
  if (item.kind === 'hide') {
    // Místo se vyřízne, zakryje a položí zpátky. Rozměry sudé a celé uvnitř obrazu.
    const fw = even(frameWidth);
    const fh = even(frameHeight || Math.round((frameWidth * 9) / 16));
    const bw = Math.min(fw, Math.max(8, Math.round((fw * item.w) / 2) * 2));
    const bh = Math.min(fh, Math.max(8, Math.round((fh * (item.h ?? 0.1)) / 2) * 2));
    const x = Math.max(0, Math.min(fw - bw, Math.round((fw * item.cx - bw / 2) / 2) * 2));
    const y = Math.max(0, Math.min(fh - bh, Math.round((fh * item.cy - bh / 2) / 2) * 2));
    const small = Math.max(2, Math.round(bw / Math.max(12, fw / 60) / 2) * 2);
    const smallH = Math.max(2, Math.round(bh / Math.max(12, fw / 60) / 2) * 2);
    const how = item.hide === 'black' ? 'drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill' : `scale=${small}:${smallH}:flags=area,scale=${bw}:${bh}:flags=${item.hide === 'pixel' ? 'neighbor' : 'bicubic'}`;
    const a = item.from ?? null;
    const b = item.to ?? null;
    const when = a !== null ? (b !== null ? `:enable='between(t,${a.toFixed(3)},${b.toFixed(3)})'` : `:enable='gte(t,${a.toFixed(3)})'`) : b !== null ? `:enable='lte(t,${b.toFixed(3)})'` : '';
    return `${inLabel}split=2[${tag}a][${tag}b];[${tag}b]crop=${bw}:${bh}:${x}:${y},${how}[${tag}c];[${tag}a][${tag}c]overlay=x=${x}:y=${y}${when}${outLabel}`;
  }
  const px = overlayPixelWidth(item, frameWidth);
  const size = item.cover && frameHeight > 0 ? `scale=${even(frameWidth)}:${even(frameHeight)}:force_original_aspect_ratio=increase,crop=${even(frameWidth)}:${even(frameHeight)}` : `scale=w=${px}:h=-2`;
  const from = item.from ?? null;
  const to = item.to ?? null;
  // Plynulé naskočení / zmizení (průhlednost) - časy obrázku ve smyčce běží stejně jako výsledek.
  const fades = item.fade ? [`fade=t=in:st=${(from ?? 0).toFixed(3)}:d=0.15:alpha=1`, ...(to !== null ? [`fade=t=out:st=${Math.max(0, to - 0.2).toFixed(3)}:d=0.2:alpha=1`] : [])] : [];
  const parts = [`[${inputIndex}:v]format=rgba,${size}${fades.map((f) => `,${f}`).join('')}[${tag}s]`];
  const enable = from !== null ? (to !== null ? `:enable='between(t,${from.toFixed(3)},${to.toFixed(3)})'` : `:enable='gte(t,${from.toFixed(3)})'`) : to !== null ? `:enable='lte(t,${to.toFixed(3)})'` : '';
  parts.push(`${inLabel}[${tag}s]overlay=x='W*${item.cx.toFixed(4)}-w/2':y='H*${item.cy.toFixed(4)}-h/2':shortest=1:format=auto${enable}${outLabel}`);
  return parts.join(';');
}

export type TrimPlanOptions = {
  /**
   * Titulky k vypálení: jméno souboru ASS bez cesty (ffmpeg se pustí ve složce, kde leží).
   * Časy v souboru jsou v čase výsledku (po zkrácení a změně rychlosti).
   */
  subtitles?: string | null;
  /** Sekundy od začátku původního klipu. */
  start: number;
  end: number;
  mute: boolean;
  /** Datový tok obrazu (Mb/s) pro WebM - stejný jako při nahrávání. */
  videoMbps: number;
  vertical?: VerticalMode;
  /** Vlastní vodorovná poloha výřezu na výšku (0-1); null = podle `vertical`. */
  cropPos?: number | null;
  audio?: AudioChoice;
  audioTracks?: AudioTrackKind[];
  /** Hlasitost jednotlivých stop (editor); null = beze změny. */
  trackGains?: Partial<Record<AudioSource, number>> | null;
  /** Rychlost (0,5 = zpomalení na polovinu, 2 = dvakrát rychleji). */
  speed?: number;
  /** Snímková frekvence zdroje - po změně rychlosti se na ni výsledek srovná (neznámá = 60). */
  sourceFps?: number | null;
  /** Text přes video (starší okno): PNG s průhledností (nakreslený ve stránce) a kde má ležet. */
  overlay?: { file: string; position: TextPosition } | null;
  /** Překryvy kdekoli v obraze: text jako PNG, obrázky, GIFy (normalizeOverlays). */
  overlays?: OverlayItem[] | null;
  /** Šířka zdrojového obrazu (px) - pro velikost překryvů; bez ní se bere 1920. */
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  /** Kamera nahraná zvlášť (Clip.camera) - zapeče se do obrazu podle polohy a velikosti. */
  camera?: CameraBake | null;
  /** Obraz v obraze nahraný zvlášť (Clip.pip) - pod kamerou; prohozený = velký je on a hra v okénku. */
  pip?: PipBake | null;
  /** Jen první (smíchaná) zvuková stopa - kopie k nahrání na Kine z klipu se samostatnými stopami. */
  firstAudioOnly?: boolean;
  /** Hlasitost výsledku: 1 = beze změny, 0-2 (dvakrát hlasitěji). */
  volume?: number;
  /** Vyčistit zvuk: ubrat šum a hučení / srovnat tichá a hlasitá místa. */
  denoise?: boolean;
  leveling?: boolean;
  /** Roztmívačka na začátku / zatmívačka na konci (obraz i zvuk, FADE_SECONDS). */
  fadeIn?: boolean;
  fadeOut?: boolean;
  /** Efekty AI sestřihu (přiblížení, otřes, filtr, přechod) - shared/aiEffects. Rychlost je `speed`. */
  look?: AiLook | null;
  /** Rychlostní rampa: úseky (vteřiny od začátku výběru) s vlastní rychlostí - místo `speed`. */
  segments?: AiSegment[] | null;
  /** Má klip zvuk? (rampa ho musí rozstříhat ve filtru; neznámé = ano) */
  hasAudio?: boolean;
  webm: boolean;
};

/** Výraz setpts pro rampu: čas klipu -> čas výsledku po úsecích. */
function rampPts(segments: readonly AiSegment[]): string {
  let out = 0;
  const rows = segments.map((x) => {
    const row = { to: x.to, expr: `${out.toFixed(4)}+(T-STARTT-${x.from.toFixed(3)})/${x.speed}` };
    out += (x.to - x.from) / x.speed;
    return row;
  });
  let e = rows[rows.length - 1].expr;
  for (let i = rows.length - 2; i >= 0; i--) e = `if(lt(T-STARTT,${rows[i].to.toFixed(3)}),${rows[i].expr},${e})`;
  return `(${e})/TB`;
}

/** Délka roztmívačky a zatmívačky (s); u krátkého klipu nejvýš čtvrtina délky. */
export const FADE_SECONDS = 0.5;

/** Filtry roztmívačky / zatmívačky pro obraz a zvuk (časy ve výsledném klipu - po změně rychlosti). */
export function fadeFilters(outputSeconds: number, fadeIn: boolean | undefined, fadeOut: boolean | undefined): { video: string[]; audio: string[] } {
  const d = Math.max(0.05, Math.min(FADE_SECONDS, outputSeconds / 4));
  const st = Math.max(0, outputSeconds - d);
  const video: string[] = [];
  const audio: string[] = [];
  if (fadeIn) {
    video.push(`fade=t=in:st=0:d=${d.toFixed(3)}`);
    audio.push(`afade=t=in:st=0:d=${d.toFixed(3)}`);
  }
  if (fadeOut) {
    video.push(`fade=t=out:st=${st.toFixed(3)}:d=${d.toFixed(3)}`);
    audio.push(`afade=t=out:st=${st.toFixed(3)}:d=${d.toFixed(3)}`);
  }
  return { video, audio };
}

/**
 * Kamera zvlášť ke klipu (Clip.camera): soubor s obrazem kamery, kde v klipu
 * začíná (offsetMs, jako u mikrofonu) a jak leží v obraze - levý horní roh
 * (x, y) a šířka (w) jako podíly výsledného obrazu, tvar a zrcadlení.
 */
export type CameraBake = {
  file: string;
  offsetMs: number;
  x: number;
  y: number;
  w: number;
  shape: LiveCameraShape;
  mirror: boolean;
  /** Rozměr obrazu kamery (px), když je známý - jinak se počítá 16:9. */
  width?: number | null;
  height?: number | null;
  /** Rámeček (šířka px při výšce 1080, barva, vlastní obrázek); null = bez. */
  frame?: FrameBake | null;
  /** Největší šířka (podíl obrazu) - export na výšku dovolí celou šířku. */
  maxW?: number | null;
};

/** Rámeček k zapečení: čára v barvě, nebo vlastní obrázek (PNG přes celý obdélník). */
export type FrameBake = { width: number; color: string; image: string | null };

/** Obraz v obraze k zapečení (Clip.pip). */
export type PipBake = {
  file: string;
  offsetMs: number;
  x: number;
  y: number;
  w: number;
  width?: number | null;
  height?: number | null;
  /** Prohozený s hlavním obrazem: velký je obraz v obraze a hra je v jeho okénku. */
  swapped?: boolean;
  frame?: FrameBake | null;
  /** Největší šířka (podíl obrazu) - export na výšku dovolí celou šířku. */
  maxW?: number | null;
};

/** Barva pro ffmpeg (0xRRGGBB) z #rrggbb; nesmysl = bílá. */
export function ffColor(color: string | null | undefined): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color ?? '').trim());
  return m ? `0x${m[1].toLowerCase()}` : '0xffffff';
}

/** Šířka čáry rámečku v px výsledku (nastavení je px při výšce 1080). */
export function frameLineWidth(frame: FrameBake | null | undefined, frameH: number): number {
  if (!frame || !(frame.width > 0)) return 0;
  return Math.max(1, Math.round((frame.width * frameH) / 1080));
}

/**
 * Filtry rámečku kolem obdélníku (kamera / obraz v obraze), řetězené za `inLabel`:
 * vlastní obrázek (vstup `imageIndex`) se natáhne přes obdélník, jinak čára
 * uvnitř obdélníku (drawbox), u kruhu a zaoblených rohů prstenec kolem (barevný
 * tvar o kousek větší pod kamerou - to řeší `ringFilter`). Vrací nové řetězy a výstupní štítek.
 */
export function frameFilters(inLabel: string, outLabel: string, rect: { x: number; y: number; w: number; h: number; radius: number }, frame: FrameBake | null | undefined, frameH: number, imageIndex: number | null, tag: string): { chains: string[]; label: string } {
  if (!frame) return { chains: [], label: inLabel };
  if (frame.image && imageIndex !== null) {
    return {
      chains: [
        `[${imageIndex}:v]format=rgba,scale=${Math.max(2, Math.round(rect.w))}:${Math.max(2, Math.round(rect.h))}[${tag}img]`,
        `${inLabel}[${tag}img]overlay=x=${Math.round(rect.x)}:y=${Math.round(rect.y)}:eof_action=repeat:format=auto${outLabel}`,
      ],
      label: outLabel,
    };
  }
  const t = frameLineWidth(frame, frameH);
  if (t <= 0 || rect.radius > 0) return { chains: [], label: inLabel };
  return { chains: [`${inLabel}drawbox=x=${Math.round(rect.x)}:y=${Math.round(rect.y)}:w=${Math.round(rect.w)}:h=${Math.round(rect.h)}:color=${ffColor(frame.color)}:t=${t}${outLabel}`], label: outLabel };
}

/**
 * Prstenec kolem kulaté / zaoblené kamery: barevný tvar o šířku čáry větší
 * (maska jako u kamery), položí se POD kameru. null = není potřeba (obdélník
 * má čáru přes drawbox, vlastní obrázek jde navrch).
 */
export function ringFilter(rect: { x: number; y: number; w: number; h: number; radius: number }, frame: FrameBake | null | undefined, frameH: number, tag: string): { filter: string; x: number; y: number } | null {
  if (!frame || frame.image || rect.radius <= 0) return null;
  const t = frameLineWidth(frame, frameH);
  if (t <= 0) return null;
  const w = Math.max(2, Math.round(rect.w) + 2 * t);
  const h = Math.max(2, Math.round(rect.h) + 2 * t);
  const alpha = roundedAlphaExpr(w, h, rect.radius + t);
  return {
    filter: [
      `color=c=${ffColor(frame.color)}:s=${w}x${h}:r=1:d=1,format=rgba[${tag}col]`,
      `color=c=black:s=${w}x${h}:r=1:d=1,format=gray,geq=lum='${alpha}'[${tag}mask]`,
      `[${tag}col][${tag}mask]alphamerge,loop=loop=-1:size=1:start=0[${tag}ring]`,
    ].join(';'),
    x: Math.round(rect.x) - t,
    y: Math.round(rect.y) - t,
  };
}

/**
 * Filtry obrazu v obraze: čas (kde v klipu začíná, posun o začátek výběru,
 * rychlost) a velikost - `[N:v]` -> `[outLabel]`. `fill` = přes celý obraz
 * (prohozený: velký je on) - pak se doplní černou před začátkem a podrží po konci.
 */
export function pipChain(pip: PipBake, inputIndex: number, outLabel: string, size: { w: number; h: number }, startSeconds = 0, speed = 1, fill = false, totalSeconds = 0): string {
  const k = normalizeSpeed(speed);
  const shift = (Number.isFinite(pip.offsetMs) ? pip.offsetMs : 0) / 1000 - Math.max(0, startSeconds);
  const steps: string[] = [];
  if (shift < 0) steps.push(`trim=start=${(-shift).toFixed(3)}`, `setpts=(PTS-STARTPTS)/${k}`);
  else steps.push(`setpts=(PTS-STARTPTS)/${k}`);
  if (fill) {
    steps.push(`scale=${size.w}:${size.h}:force_original_aspect_ratio=decrease`, `pad=${size.w}:${size.h}:(ow-iw)/2:(oh-ih)/2:color=black`, 'setsar=1', 'fps=30');
    if (shift > 0) steps.push(`tpad=start_duration=${(shift / k).toFixed(3)}:color=black`);
    steps.push(`tpad=stop_mode=clone:stop_duration=${Math.max(1, Math.ceil(totalSeconds + 1))}`, 'format=yuv420p');
  } else {
    if (shift > 0) steps.push(`setpts=PTS+${(shift / k).toFixed(3)}/TB`);
    steps.push(`scale=${size.w}:${size.h}`, 'format=rgba');
  }
  return `[${inputIndex}:v]${steps.join(',')}${outLabel}`;
}

/** Kde a jak velká je kamera ve výsledném obrazu (px) - stejná funkce jako pro živé vysílání a pro přehrávač. */
export function cameraBakeRect(cam: CameraBake, frameW: number, frameH: number): CameraRect {
  return cameraRect(frameW, frameH, cam.width ?? 1280, cam.height ?? 720, { position: 'bottom-right', size: 'medium', shape: cam.shape, width: cam.w, x: cam.x, y: cam.y, maxWidth: cam.maxW ?? null });
}

/**
 * Průhlednost pro kruh / zaoblené rohy: vzdálenost od "vnitřního obdélníku"
 * (obdélník zmenšený o poloměr) - uvnitř 255, za poloměrem 0, na hraně
 * měkký přechod 1 px. Kruh je zaoblení s poloměrem = polovina šířky.
 */
export function roundedAlphaExpr(width: number, height: number, radius: number): string {
  const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
  const cx = ((width - 1) / 2).toFixed(2);
  const cy = ((height - 1) / 2).toFixed(2);
  const ix = (width / 2 - r).toFixed(2);
  const iy = (height / 2 - r).toFixed(2);
  // Čárky jsou uvnitř uvozovek (geq=lum='...'), takže je parser filtrů nebere jako oddělovač.
  return `255*clip(${(r + 0.5).toFixed(2)}-hypot(max(abs(X-${cx})-${ix},0),max(abs(Y-${cy})-${iy},0)),0,1)`;
}

/**
 * Filtry kamery: čas (kde v klipu začíná, posun o začátek výběru, rychlost),
 * zrcadlo, výřez (kruh bere čtverec ze středu), velikost a tvar. Vrací řetězec
 * do filter_complex, který z `[N:v]` udělá `[outLabel]` připravený pro overlay.
 * Tvar se dělá maskou z jednoho snímku (color + geq) opakovanou do nekonečna
 * (loop), ať se výraz počítá jen jednou a ne pro každý snímek kamery.
 */
export function cameraChain(cam: CameraBake, inputIndex: number, outLabel: string, frameW: number, frameH: number, startSeconds = 0, speed = 1): { filter: string; rect: CameraRect } {
  const rect = cameraBakeRect(cam, frameW, frameH);
  const k = normalizeSpeed(speed);
  const shift = (Number.isFinite(cam.offsetMs) ? cam.offsetMs : 0) / 1000 - Math.max(0, startSeconds);
  const time: string[] = [];
  if (shift < 0) time.push(`trim=start=${(-shift).toFixed(3)}`, `setpts=(PTS-STARTPTS)/${k}`);
  else time.push(`setpts=(PTS-STARTPTS+${shift.toFixed(3)}/TB)/${k}`);
  const steps = [...time];
  if (cam.mirror) steps.push('hflip');
  if (rect.sx > 0 || rect.sy > 0) steps.push(`crop=${Math.round(rect.sw)}:${Math.round(rect.sh)}:${Math.round(rect.sx)}:${Math.round(rect.sy)}`);
  const w = Math.max(2, Math.round(rect.w));
  const hgt = Math.max(2, Math.round(rect.h));
  steps.push(`scale=${w}:${hgt}`, 'format=rgba');
  const tag = outLabel.replace(/[\[\]]/g, '');
  if (rect.radius > 0) {
    const alpha = roundedAlphaExpr(w, hgt, rect.radius);
    const filter = [
      `[${inputIndex}:v]${steps.join(',')}[${tag}raw]`,
      `color=c=black:s=${w}x${hgt}:r=1:d=1,format=gray,geq=lum='${alpha}',loop=loop=-1:size=1:start=0[${tag}mask]`,
      `[${tag}raw][${tag}mask]alphamerge${outLabel}`,
    ].join(';');
    return { filter, rect };
  }
  return { filter: `[${inputIndex}:v]${steps.join(',')}${outLabel}`, rect };
}

/** Položení kamery na obraz: před jejím začátkem a po konci jde obraz dál beze změny. */
export function cameraOverlayFilter(inLabel: string, camLabel: string, outLabel: string, rect: CameraRect): string {
  return `${inLabel}${camLabel}overlay=x=${Math.round(rect.x)}:y=${Math.round(rect.y)}:eof_action=pass:format=auto${outLabel}`;
}

export type TrimPlan = {
  args: string[];
  /** Délka výsledku (s) - po změně rychlosti jiná než výběr. */
  outputSeconds: number;
  tracks: AudioTrackKind[] | null;
};

/**
 * Argumenty ffmpeg pro zkrácení klipu. Řez je přesný na snímek (obraz se
 * překóduje). Výřez na výšku, text a rychlost jdou jedním filtrem; délka
 * se omezuje už při čtení (-t před -i), takže sedí i po zpomalení.
 */
export function trimArgs(input: string, output: string, o: TrimPlanOptions): TrimPlan {
  const start = Math.max(0, o.start);
  const length = Math.max(0.2, o.end - start);
  const speed = normalizeSpeed(o.speed ?? 1);
  const segments = o.segments && o.segments.length > 1 && !o.camera && !o.pip ? o.segments : null;
  const outputSeconds = segments ? segments.reduce((sum, x) => sum + (x.to - x.from) / x.speed, 0) : length / speed;
  const args = ['-y', '-ss', start.toFixed(3), '-t', length.toFixed(3), '-i', input];
  const overlays = o.overlays ?? [];
  const camera = o.camera ?? null;
  const pip = o.pip ?? null;
  // Vstupy: 0 klip, text, překryvy, kamera, obraz v obraze, obrázky rámečků (smyčka).
  let nextInput = 1;
  if (o.overlay) args.push('-i', o.overlay.file);
  const textIndex = o.overlay ? nextInput++ : -1;
  for (const item of overlays) args.push(...overlayInputArgs(item));
  const overlayInput = overlays.map((item) => (item.kind === 'hide' ? -1 : nextInput++));
  if (camera) args.push('-i', camera.file);
  const cameraIndex = camera ? nextInput++ : -1;
  if (pip) args.push('-i', pip.file);
  const pipIndex = pip ? nextInput++ : -1;
  if (camera?.frame?.image) args.push('-loop', '1', '-i', camera.frame.image);
  const cameraFrameIndex = camera?.frame?.image ? nextInput++ : null;
  if (pip?.frame?.image) args.push('-loop', '1', '-i', pip.frame.image);
  const pipFrameIndex = pip?.frame?.image ? nextInput++ : null;
  args.push('-progress', 'pipe:1', '-nostats', '-loglevel', 'error');

  // Obraz: [výřez] -> [rychlost] -> [text] -> [překryvy] -> [obraz v obraze] -> [kamera]. Bez nich stačí jednoduchý filtr.
  const crop = verticalCropFilter(o.vertical, o.cropPos);
  const speedFilters: string[] = [];
  const fpsOut = Math.min(120, Math.max(1, Math.round(o.sourceFps ?? 60)));
  // Rozmazání pohybem: sousední snímky se smíchají dřív, než se zrychlený obraz proředí.
  const blur = o.look?.blur ? ['tmix=frames=3:weights=1 2 1'] : [];
  if (segments) speedFilters.push(`setpts='${rampPts(segments)}'`, ...blur, `fps=${fpsOut}`);
  else if (speed === 1) speedFilters.push(...blur);
  if (speed !== 1 && !segments) {
    // Po setpts neví kodér snímkovou frekvenci (a vzal by 25 fps, zpomalení by ztrácelo snímky) - srovná se na frekvenci zdroje.
    speedFilters.push(`setpts=(PTS-STARTPTS)/${speed}`, ...blur, `fps=${fpsOut}`);
  }
  // Zvuk podle volby (všechny stopy / jeden zdroj / dvojice smíchaná / nic); rychlost přes atempo (výška hlasu zůstane).
  const audio: { maps: string[]; tracks: AudioTrackKind[] | null; mix?: string } = o.firstAudioOnly && !o.mute ? { maps: ['-map', '0:a:0?'], tracks: (o.audioTracks ?? []).slice(0, 1) } : trimAudioPlan(o.audioTracks, o.mute ? 'none' : o.audio, o.trackGains ?? null);
  // Rampa: zvuk se rozstříhá na stejné úseky, každý se zrychlí / zpomalí a slepí zpátky.
  if (segments && audio.maps.length > 0) {
    const src = '[0:a:0]';
    if (o.hasAudio === false) audio.maps = [];
    else {
      const n = segments.length;
      audio.mix = `${src}asplit=${n}${segments.map((_, i) => `[ra${i}]`).join('')};${segments.map((x, i) => `[ra${i}]${[`atrim=${x.from.toFixed(3)}:${x.to.toFixed(3)}`, 'asetpts=PTS-STARTPTS', atempoChain(x.speed)].filter(Boolean).join(',')}[rb${i}]`).join(';')};${segments.map((_, i) => `[rb${i}]`).join('')}concat=n=${n}:v=0:a=1[amix]`;
      audio.maps = ['-map', '[amix]'];
    }
    audio.tracks = audio.maps.length > 0 ? ['mix'] : [];
  }
  const tempo = segments ? null : atempoChain(speed);
  const fades = fadeFilters(outputSeconds, o.fadeIn, o.fadeOut);
  // Efekty AI sestřihu: na obraz hry (rozměr po výřezu na výšku), přechod až na hotový obraz.
  const lookSrcW = o.sourceWidth && o.sourceWidth > 0 ? o.sourceWidth : 1920;
  const lookSrcH = o.sourceHeight && o.sourceHeight > 0 ? o.sourceHeight : 1080;
  const lookW = o.vertical ? Math.max(2, Math.floor(Math.min(lookSrcW, (lookSrcH * 9) / 16) / 2) * 2) : lookSrcW;
  const look = o.look ? fxFilters(o.look, { w: lookW, h: lookSrcH }, o.sourceFps ?? 60, outputSeconds) : { base: [], end: [] };
  const endVideo = [...look.end, ...fades.video];
  // Zvuk: rychlost -> hlasitost -> roztmívačka / zatmívačka (v tomhle pořadí, časy už ve výsledku).
  const cleanup = [...(o.denoise ? ['highpass=f=70', 'afftdn=nr=14:nf=-32:tn=1'] : []), ...(o.leveling ? ['dynaudnorm=f=300:g=13:p=0.9:m=6'] : [])];
  const audioFilters = [tempo, ...cleanup, volumeFilter(o.volume), ...(o.look ? fxAudioFilters(o.look, outputSeconds) : []), ...fades.audio].filter((f): f is string => !!f);
  const audioMix = audio.mix ? (audioFilters.length ? audio.mix.replace(/\[amix\]$/, `,${audioFilters.join(',')}[amix]`) : audio.mix) : null;
  const layered = !!(o.overlay || overlays.length > 0 || camera || pip);
  // Jen bezpečné jméno souboru - do zápisu filtru se nesmí dostat nic, co má ve filtrech význam.
  const subsFilter = typeof o.subtitles === 'string' && /^[a-z0-9_-]{1,80}\.ass$/i.test(o.subtitles) ? `ass=${o.subtitles}` : null;
  if (layered) {
    const chains: string[] = [];
    let label = '[0:v:0]';
    if (crop) {
      chains.push(`${label}${crop}[vc]`);
      label = '[vc]';
    }
    if (speedFilters.length) {
      chains.push(`${label}${speedFilters.join(',')}[vs]`);
      label = '[vs]';
    }
    if (look.base.length) {
      chains.push(`${label}${look.base.join(',')}[vlk]`);
      label = '[vlk]';
    }
    // Šířka výsledného obrazu (po výřezu na výšku) - podle ní se překryvy zmenší.
    const srcW = o.sourceWidth && o.sourceWidth > 0 ? o.sourceWidth : 1920;
    const srcH = o.sourceHeight && o.sourceHeight > 0 ? o.sourceHeight : 1080;
    const frameWidth = o.vertical ? Math.max(2, Math.floor(Math.min(srcW, (srcH * 9) / 16) / 2) * 2) : srcW;
    // Prohozený obraz v obraze: velký je on, hra jde do jeho okénka (poměr stran hry).
    if (pip && pip.swapped) {
      const rect = pipRect(frameWidth, srcH, frameWidth / srcH, pip);
      chains.push(pipChain(pip, pipIndex, '[pipbase]', { w: frameWidth - (frameWidth % 2), h: srcH - (srcH % 2) }, start, speed, true, outputSeconds));
      chains.push(`${label}scale=${rect.w}:${rect.h},format=yuv420p[gamesmall]`);
      chains.push(`[pipbase][gamesmall]overlay=x=${rect.x}:y=${rect.y}:eof_action=pass[vsw]`);
      const framed = frameFilters('[vsw]', '[vswf]', { ...rect, radius: 0 }, pip.frame, srcH, pipFrameIndex, 'pf');
      chains.push(...framed.chains);
      label = framed.label;
    }
    if (o.overlay) {
      chains.push(`${label}[${textIndex}:v]overlay=${textOverlayPosition(o.overlay.position)}[vt]`);
      label = '[vt]';
    }
    overlays.forEach((item, i) => {
      const next = `[vo${i}]`;
      chains.push(overlayFilter(item, overlayInput[i], label, next, `o${i}`, frameWidth, srcH));
      label = next;
    });
    if (pip && !pip.swapped) {
      const aspect = pip.width && pip.height ? pip.width / pip.height : 16 / 9;
      const rect = pipRect(frameWidth, srcH, aspect, pip);
      chains.push(pipChain(pip, pipIndex, '[pipv]', { w: rect.w, h: rect.h }, start, speed));
      chains.push(`${label}[pipv]overlay=x=${rect.x}:y=${rect.y}:eof_action=pass:format=auto[vp]`);
      const framed = frameFilters('[vp]', '[vpf]', { ...rect, radius: 0 }, pip.frame, srcH, pipFrameIndex, 'pf');
      chains.push(...framed.chains);
      label = framed.label;
    }
    if (camera) {
      // Kamera zvlášť až navrch (nad překryvy), podle polohy v hotovém obraze; čas se posune o začátek výběru a rychlost.
      const cam = cameraChain(camera, cameraIndex, '[cam]', frameWidth, srcH, start, speed);
      chains.push(cam.filter);
      const ring = ringFilter(cam.rect, camera.frame, srcH, 'cr');
      if (ring) {
        chains.push(ring.filter, `${label}[crring]overlay=x=${ring.x}:y=${ring.y}:eof_action=repeat[vring]`);
        label = '[vring]';
      }
      chains.push(cameraOverlayFilter(label, '[cam]', '[vcam]', cam.rect));
      const framed = frameFilters('[vcam]', '[vcamf]', cam.rect, camera.frame, srcH, cameraFrameIndex, 'cf');
      chains.push(...framed.chains);
      label = framed.label;
    }
    // Titulky přes hotový obraz (i přes kameru a překryvy), pod roztmívačkou.
    if (subsFilter) {
      chains.push(`${label}${subsFilter}[vsub]`);
      label = '[vsub]';
    }
    // Poslední řetěz končí štítkem výsledku [vout]; roztmívačka / zatmívačka až úplně nakonec (i přes překryvy).
    const last = chains[chains.length - 1];
    if (endVideo.length) chains.push(`${label}${endVideo.join(',')}[vout]`);
    else if (last && last.endsWith(label)) chains[chains.length - 1] = last.slice(0, -label.length) + '[vout]';
    else chains.push(`${label}null[vout]`);
    if (audioMix) chains.push(audioMix);
    args.push('-filter_complex', chains.join(';'), '-map', '[vout]');
  } else {
    const vf = [crop, ...speedFilters, ...look.base, subsFilter, ...endVideo].filter((f): f is string => !!f);
    if (vf.length) args.push('-vf', vf.join(','));
    // Dva zdroje zvuku smíchané do jedné stopy (třeba bez chatu) - zvuk má vlastní složitý filtr.
    if (audioMix) args.push('-filter_complex', audioMix);
    args.push('-map', '0:v:0');
  }
  if (o.webm) {
    args.push('-c:v', 'libvpx', '-b:v', `${Math.max(1, Math.round(o.videoMbps))}M`, '-deadline', 'realtime', '-cpu-used', '8');
  } else {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
  }
  args.push(...audio.maps);
  if (audio.maps.length === 0) args.push('-an');
  else {
    // Smíchaná dvojice má rychlost, hlasitost i zatmívačky už ve svém filtru (-af na výstup složitého filtru nejde).
    if (audioFilters.length && !audioMix) args.push('-af', audioFilters.join(','));
    args.push('-c:a', o.webm ? 'libopus' : 'aac', '-b:a', o.webm ? opus() : aac());
  }
  // Překryvy (a maska kamery, rámečky, podržený obraz v obraze) jsou nekonečné vstupy - výsledek se usekne na délku videa.
  if (overlays.length > 0 || camera || pip) args.push('-t', (outputSeconds + 0.05).toFixed(3));
  args.push(output);
  return { args, outputSeconds, tracks: audio.tracks };
}

/** Značky nahrávky po zkrácení: jen ty uvnitř výběru, posunuté na nový začátek (a přepočtené rychlostí). */
export function shiftMarkers(markers: { time: number; label: string }[] | undefined, start: number, end: number, speed = 1): { time: number; label: string }[] | undefined {
  if (!markers || markers.length === 0) return undefined;
  const s = normalizeSpeed(speed);
  const out = markers
    .filter((m) => m.time >= start && m.time <= end)
    .map((m) => ({ time: Math.round(((m.time - start) / s) * 10) / 10, label: m.label }));
  return out.length > 0 ? out : undefined;
}

// ---- export na sítě (YouTube, TikTok, Shorts, Reels) s vodoznakem a závěrečnou kartou -------------

export { SOCIAL_CORNERS, SOCIAL_OUTRO_SECONDS, SOCIAL_VERTICAL_MAX_SECONDS, defaultSocialCorner, socialFrameSize, type SocialCorner, type SocialTarget } from '../shared/social';

export type SocialExportOptions = {
  start: number;
  end: number;
  target: SocialTarget;
  /** Výřez na výšku (jen target 'vertical'): rozmazané pozadí / část obrazu. */
  crop?: VerticalMode;
  sourceWidth: number | null;
  sourceHeight: number | null;
  sourceFps: number | null;
  hasAudio: boolean;
  /** Vodoznak: PNG (průhledné pozadí) a roh. */
  watermark?: { file: string; corner: SocialCorner } | null;
  /** Závěrečná karta: PNG přes celý obraz (průhledné, pod ní poslední snímek rozmazaný a ztmavený). */
  outro?: { file: string } | null;
  /** Vlastní poloha výřezu na výšku (0 = vlevo, 1 = vpravo); null = podle `crop`. */
  cropPos?: number | null;
  /**
   * Vrstvy položené zvlášť do hotového obrazu (na výšku si je hráč rozmístí
   * sám): kamera a obraz v obraze, poloha jako podíl výsledného obrazu.
   * Bez nich se bere vstup tak, jak je (zapečený).
   */
  camera?: CameraBake | null;
  pip?: PipBake | null;
};

/** Vodoznak pro ffmpeg: výška a poloha jako výrazy overlay (podle shared/social.ts - stejně jako náhled v okně). */
export function socialWatermarkBox(frame: { w: number; h: number }, target: SocialTarget, corner: SocialCorner): { height: number; x: string; y: string } {
  const l = socialWatermarkLayout(frame, target, corner);
  return { height: l.height, x: l.left ? String(l.mx) : `main_w-overlay_w-${l.mx}`, y: l.upper ? String(l.top) : `main_h-overlay_h-${l.bottom}` };
}

/**
 * ffmpeg pro export na sítě: výřez (na výšku), vodoznak Kine v rohu a na
 * konci závěrečná karta jako u TikToku - poslední snímek se podrží
 * (tpad), rozmaže a ztmaví a přes něj se rozsvítí karta (logo, @jméno,
 * playkine.com). Zvuk na konci klipu krátce dozní a pod kartou je ticho.
 * Vodoznak během karty zmizí (karta je značka sama). H.264 + AAC, mp4
 * s faststart - bere to YouTube, TikTok, Instagram i Discord.
 */
export function socialExportArgs(input: string, output: string, o: SocialExportOptions): { args: string[]; outputSeconds: number; frame: { w: number; h: number } } {
  const start = Math.max(0, o.start);
  const length = Math.max(0.5, o.end - start);
  const outroSeconds = o.outro ? SOCIAL_OUTRO_SECONDS : 0;
  const outputSeconds = length + outroSeconds;
  const frame = socialFrameSize(o.sourceWidth, o.sourceHeight, o.target);
  const fps = Math.min(60, Math.max(24, Math.round(o.sourceFps && o.sourceFps > 0 ? o.sourceFps : 60)));
  const D = length.toFixed(3);
  const args = ['-y', '-ss', start.toFixed(3), '-t', length.toFixed(3), '-i', input];
  let next = 1;
  const wmIndex = o.watermark ? next++ : -1;
  const outroIndex = o.outro ? next++ : -1;
  if (o.watermark) args.push('-loop', '1', '-i', o.watermark.file);
  if (o.outro) args.push('-loop', '1', '-i', o.outro.file);
  const camera = o.camera ?? null;
  const pip = o.pip ?? null;
  const cameraIndex = camera ? next++ : -1;
  if (camera) args.push('-i', camera.file);
  const pipIndex = pip ? next++ : -1;
  if (pip) args.push('-i', pip.file);
  const cameraFrameIndex = camera?.frame?.image ? next++ : null;
  if (camera?.frame?.image) args.push('-loop', '1', '-i', camera.frame.image);
  const pipFrameIndex = pip?.frame?.image ? next++ : null;
  if (pip?.frame?.image) args.push('-loop', '1', '-i', pip.frame.image);
  args.push('-progress', 'pipe:1', '-nostats', '-loglevel', 'error');

  const chains: string[] = [];
  let label = '[0:v:0]';
  const crop = o.target === 'vertical' ? verticalCropFilter(o.crop ?? 'blur', o.cropPos) : null;
  // Pevný rozměr a snímky (záznam z MediaRecorderu má proměnlivou frekvenci) - sítě to mají rády.
  chains.push(`${label}${crop ? `${crop},` : ''}scale=${frame.w}:${frame.h},setsar=1,fps=${fps}[vb]`);
  label = '[vb]';
  // Vrstvy do hotového obrazu (před podržením posledního snímku, ať jsou vidět i pod kartou).
  if (pip) {
    const aspect = pip.width && pip.height ? pip.width / pip.height : 16 / 9;
    const rect = pipRect(frame.w, frame.h, aspect, pip);
    chains.push(pipChain(pip, pipIndex, '[pipv]', { w: rect.w, h: rect.h }, start));
    chains.push(`${label}[pipv]overlay=x=${rect.x}:y=${rect.y}:eof_action=pass:format=auto[vlp]`);
    label = '[vlp]';
    const framed = frameFilters(label, '[vlpf]', { ...rect, radius: 0 }, pip.frame, frame.h, pipFrameIndex, 'pf');
    chains.push(...framed.chains);
    label = framed.label;
  }
  if (camera) {
    const cam = cameraChain(camera, cameraIndex, '[cam]', frame.w, frame.h, start);
    chains.push(cam.filter);
    const ring = ringFilter(cam.rect, camera.frame, frame.h, 'cr');
    if (ring) {
      chains.push(ring.filter, `${label}[crring]overlay=x=${ring.x}:y=${ring.y}:eof_action=repeat[vlr]`);
      label = '[vlr]';
    }
    chains.push(cameraOverlayFilter(label, '[cam]', '[vlc]', cam.rect));
    label = '[vlc]';
    const framed = frameFilters(label, '[vlcf]', cam.rect, camera.frame, frame.h, cameraFrameIndex, 'cf');
    chains.push(...framed.chains);
    label = framed.label;
  }
  if (camera || pip) {
    // Smyčky (maska, rámečky) jsou nekonečné - obraz se zastaví s klipem.
    chains.push(`${label}trim=duration=${D}[vlt]`);
    label = '[vlt]';
  }
  if (o.outro) {
    // Poslední snímek se podrží na délku karty.
    chains.push(`${label}tpad=stop_mode=clone:stop_duration=${outroSeconds.toFixed(2)}[vp]`);
    label = '[vp]';
  }
  if (o.watermark) {
    const box = socialWatermarkBox(frame, o.target, o.watermark.corner);
    chains.push(`[${wmIndex}:v]format=rgba,scale=-2:${box.height}[wm]`);
    const enable = o.outro ? `:enable='lt(t,${D})'` : '';
    chains.push(`${label}[wm]overlay=x=${box.x}:y=${box.y}:eof_action=repeat${enable}[vw]`);
    label = '[vw]';
  }
  if (o.outro) {
    const on = `enable='gte(t,${D})'`;
    chains.push(`${label}boxblur=luma_radius=18:luma_power=2:chroma_radius=10:chroma_power=1:${on},drawbox=x=0:y=0:w=iw:h=ih:color=black@0.38:t=fill:${on}[vx]`);
    chains.push(`[${outroIndex}:v]format=rgba,scale=${frame.w}:${frame.h},fade=t=in:st=${D}:d=0.35:alpha=1[card]`);
    chains.push(`[vx][card]overlay=x=0:y=0:eof_action=repeat:${on}[vout]`);
    label = '[vout]';
  } else if (label !== '[vout]') {
    chains[chains.length - 1] = chains[chains.length - 1].replace(/\[(vb|vw|vlt)\]$/, '[vout]');
    label = '[vout]';
  }
  // Zvuk ve stejném grafu (ffmpeg bere jen jeden -filter_complex): klip krátce dozní, pod kartou ticho.
  const maps = ['-map', label];
  if (o.hasAudio && o.outro) {
    const fadeAt = Math.max(0, length - 0.3).toFixed(3);
    chains.push(`[0:a:0]afade=t=out:st=${fadeAt}:d=0.3,apad=pad_dur=${outroSeconds.toFixed(2)}[aout]`);
    maps.push('-map', '[aout]');
  } else if (o.hasAudio) {
    maps.push('-map', '0:a:0');
  }
  args.push('-filter_complex', chains.join(';'), ...maps);
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', o.target === 'vertical' ? '20' : '19', '-profile:v', 'high', '-pix_fmt', 'yuv420p');
  if (o.hasAudio) args.push('-c:a', 'aac', '-b:a', aac(), '-ar', '48000', '-ac', '2');
  else args.push('-an');
  args.push('-movflags', '+faststart', '-t', (outputSeconds + 0.02).toFixed(3), output);
  return { args, outputSeconds, frame };
}


// ---- AI sestřih: zastavený snímek, hudba a zvukové efekty (0.26.0) ----------------------------------

/**
 * Zastavený snímek jako kousek videa: obrázek (snímek z klipu, případně s dokreslením od AI) na
 * `seconds` vteřin, s pomalým najetím, tichým zvukem a překryvy (vodoznak). Rozměr a fps jako střih,
 * ať se dá slepit se sousedy.
 */
export function freezeArgs(image: string, output: string, o: { width: number; height: number; fps: number; seconds: number; overlays?: OverlayItem[] | null }): { args: string[]; outputSeconds: number } {
  const w = even(Math.max(16, o.width));
  const h = even(Math.max(16, o.height));
  const fps = Math.max(1, Math.min(120, Math.round(o.fps || 30)));
  const seconds = Math.max(0.3, o.seconds);
  const overlays = o.overlays ?? [];
  const look = fxFilters({ zoom: 1.06, push: true }, { w, h }, fps, seconds).base;
  const chains = [`[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,${look.join(',')},format=yuv420p[f0]`];
  let label = '[f0]';
  overlays.forEach((item, i) => {
    const next = i === overlays.length - 1 ? '[vout]' : `[f${i + 1}]`;
    chains.push(overlayFilter(item, i + 2, label, next, `fo${i}`, w));
    label = next;
  });
  if (overlays.length === 0) chains[0] = chains[0].replace('[f0]', '[vout]');
  const args = [
    '-y',
    '-loop', '1', '-framerate', String(fps), '-i', image,
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    ...overlays.flatMap(overlayInputArgs),
    '-filter_complex', chains.join(';'),
    '-map', '[vout]', '-map', '1:a',
    '-t', seconds.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', aac(160),
    '-progress', 'pipe:1', '-nostats', '-loglevel', 'error',
    output,
  ];
  return { args, outputSeconds: seconds };
}

/**
 * Černá obrazovka s nápisem jako kousek videa (efekt AI sestřihu "card"): černý podklad, ticho,
 * nápis z titulků ASS (`subtitles`; bez něj jen černá pauza). Kódování stejné jako ostatní kousky.
 */
export function cardArgs(output: string, o: { width: number; height: number; fps: number; seconds: number; subtitles?: { dir: string; file: string } | null }): { args: string[]; outputSeconds: number; cwd?: string } {
  const w = even(Math.max(16, o.width));
  const h = even(Math.max(16, o.height));
  const fps = Math.max(1, Math.min(120, Math.round(o.fps || 30)));
  const seconds = Math.max(0.4, Math.min(4, o.seconds));
  const sub = o.subtitles && /^[a-z0-9_-]{1,80}\.ass$/i.test(o.subtitles.file) ? o.subtitles : null;
  const args = [
    '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}:r=${fps}`,
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
    '-vf', `${sub ? `ass=${sub.file},` : ''}format=yuv420p`,
    '-map', '0:v', '-map', '1:a',
    '-t', seconds.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', aac(160),
    '-progress', 'pipe:1', '-nostats', '-loglevel', 'error',
    output,
  ];
  return sub ? { args, outputSeconds: seconds, cwd: sub.dir } : { args, outputSeconds: seconds };
}

export type FinalMixOptions = {
  durationSeconds: number;
  /** Má video zvuk (hra / hlasy)? Bez něj se pod hudbu dá ticho. */
  hasAudio: boolean;
  /** Hudba: soubor, od kdy hrát (s), hlasitost 0-1. */
  music?: { file: string; offset: number; volume: number } | null;
  /** Hlasitost zvuku videa (hra, hlasy) 0-1 - pod hudbou ztišená. */
  gameVolume: number;
  /** Zvukové efekty: vstup lavfi (sfxSource) a kdy v čase výsledku (záporné = začal dřív, začátek se usekne). */
  sfx: { source: string; at: number }[];
  /** Kdy zní hláška: hudba se ztiší a hlas je naplno. */
  voice?: { from: number; to: number }[];
};

/**
 * Hudba a zvukové efekty do hotového sestřihu jedním průchodem: obraz se jen zkopíruje, zvuk videa
 * se ztiší pod hudbu, hudba naběhne a na konci dozní, efekty se položí na své časy, limiter hlídá
 * přebuzení. Výsledek má přesně délku videa.
 */
export function finalMixArgs(input: string, output: string, o: FinalMixOptions): string[] {
  const d = Math.max(0.1, o.durationSeconds);
  const args = ['-y', '-i', input];
  const graph: string[] = [];
  const labels: string[] = [];
  let index = 1;
  const g = Math.max(0, Math.min(1, o.gameVolume));
  // Hláška: 0 = hraje hudba, 1 = zní hlas; čtvrt vteřiny plynulý přechod, blízké hlášky jako jedna.
  const voice: { from: number; to: number }[] = [];
  for (const v of o.music ? [...(o.voice ?? [])].sort((a, b) => a.from - b.from) : []) {
    const prev = voice[voice.length - 1];
    if (prev && v.from - prev.to < 0.6) prev.to = Math.max(prev.to, v.to);
    else voice.push({ ...v });
  }
  const spoken = voice.length > 0 ? `min(1,${voice.slice(0, 40).map((v) => `clip(min((t-${(v.from - 0.25).toFixed(2)})/0.25,(${(v.to + 0.25).toFixed(2)}-t)/0.25),0,1)`).join('+')})` : '';
  const level = (base: number, spokenLevel: number) => (spoken ? `volume='${base.toFixed(3)}+${(spokenLevel - base).toFixed(3)}*${spoken}':eval=frame` : `volume=${base.toFixed(3)}`);
  graph.push(o.hasAudio ? `[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${level(g, Math.max(g, 1))}[g]` : `anullsrc=r=48000:cl=stereo,atrim=0:${d.toFixed(3)}[g]`);
  labels.push('[g]');
  if (o.music) {
    args.push('-ss', Math.max(0, o.music.offset).toFixed(3), '-i', o.music.file);
    const fadeOut = Math.min(1.5, d / 3);
    graph.push(
      `[${index}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${d.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.25,afade=t=out:st=${Math.max(0, d - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)},${level(Math.max(0, Math.min(1, o.music.volume)), Math.max(0, Math.min(1, o.music.volume)) * 0.35)}[m]`
    );
    labels.push('[m]');
    index++;
  }
  o.sfx
    .filter((x) => x.at < d - 0.05)
    .slice(0, 60)
    .forEach((x, i) => {
      args.push('-f', 'lavfi', '-i', x.source);
      const cut = x.at < 0 ? `atrim=start=${(-x.at).toFixed(3)},asetpts=PTS-STARTPTS,` : '';
      const ms = Math.round(Math.max(0, x.at) * 1000);
      graph.push(`[${index}:a]${cut}adelay=${ms}|${ms}[s${i}]`);
      labels.push(`[s${i}]`);
      index++;
    });
  graph.push(labels.length > 1 ? `${labels.join('')}amix=inputs=${labels.length}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=0[a]` : '[g]anull[a]');
  args.push(
    '-filter_complex', graph.join(';'),
    '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', aac(),
    '-t', d.toFixed(3),
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', '-loglevel', 'error',
    output
  );
  return args;
}
