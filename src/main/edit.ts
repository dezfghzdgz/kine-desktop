import { statSync } from 'node:fs';
import { spawnFfmpeg, probe, runFfmpeg } from './ffmpeg';
import { GIF_FPS, GIF_WIDTH, gifArgs, mergePlan, normalizeSpeed, progressPercent, socialExportArgs, trimArgs, type AudioChoice, type AudioTrackKind, type CameraBake, type MergeInput, type OverlayItem, type PipBake, type SocialExportOptions, type TextPosition } from './editPlan';
import { log } from './log';

/**
 * Lehké úpravy klipu: zkrácení (začátek/konec), ztlumení zvuku, výřez na
 * výšku, rychlost (zpomalení / zrychlení), text přes video, sestřih
 * několika klipů do jednoho a GIF z úseku.
 *
 * Řez je přesný na snímek, takže se obraz překóduje (libx264, rychlý
 * preset) - u minutového klipu to na běžném procesoru trvá pár sekund.
 * Průběh se hlásí z `-progress pipe:1` (out_time), ať okno může ukázat
 * procenta. WebM klipy (VP9/VP8) se překódují libvpx v rychlém režimu.
 */
export type TrimOptions = {
  /** Sekundy od začátku původního klipu. */
  start: number;
  end: number;
  /** Bez zvuku. */
  mute: boolean;
  /** Datový tok obrazu (Mb/s) - stejný jako při nahrávání. */
  videoMbps: number;
  /**
   * Na výšku 9:16 (TikTok, Shorts, Reels): z obrazu se vezme pruh o šířce
   * výška·9/16 - vlevo, uprostřed, nebo vpravo. Výška zůstává. 'blur' =
   * celý obraz zmenšený doprostřed a nad ním i pod ním rozmazané pozadí
   * z téhož snímku (nic se neořízne).
   */
  vertical?: 'left' | 'center' | 'right' | 'blur';
  /** Vlastní poloha výřezu na výšku (0 = vlevo, 1 = vpravo); null = podle `vertical`. */
  cropPos?: number | null;
  /** Jaký zvuk nechat (klip se samostatnými stopami hra / mikrofon); bez tohohle všechno. */
  audio?: AudioChoice;
  /** Stopy zdroje (Clip.audioTracks) - podle nich se pozná, kde je hra a kde mikrofon. */
  audioTracks?: AudioTrackKind[];
  /** Rychlost: 0,5 zpomalí na polovinu, 2 zrychlí dvakrát (zvuk se přizpůsobí, výška hlasu zůstane). */
  speed?: number;
  /** Text přes video (PNG s průhledností, nakreslený oknem) a kde leží. */
  overlay?: { file: string; position: TextPosition } | null;
  /** Překryvy kdekoli v obraze (text jako PNG, obrázky, GIFy) - editPlan.OverlayItem. */
  overlays?: OverlayItem[] | null;
  /** Kamera nahraná zvlášť (Clip.camera) - zapeče se do výsledku. */
  camera?: CameraBake | null;
  /** Obraz v obraze nahraný zvlášť (Clip.pip) - zapeče se do výsledku (i prohozený s hlavním obrazem). */
  pip?: PipBake | null;
  /** Jen první (smíchaná) zvuková stopa (kopie k nahrání na Kine). */
  firstAudioOnly?: boolean;
  /** Hlasitost výsledku (1 = beze změny, 0-2) a roztmívačka / zatmívačka (editPlan.fadeFilters). */
  volume?: number;
  fadeIn?: boolean;
  fadeOut?: boolean;
  /** Práce na pozadí (kopie k nahrání): nižší priorita procesu, ať hra nebo přehrávání neseká. */
  low?: boolean;
  /** Titulky k vypálení: soubor ASS `file` ve složce `dir` (ffmpeg poběží v ní). */
  subtitles?: { dir: string; file: string } | null;
  /** Efekty AI sestřihu (přiblížení, otřes, filtr, přechod) - shared/aiEffects. */
  look?: import('../shared/aiEffects').AiCutFx | null;
};

export type TrimResult = { file: string; durationSeconds: number; sizeBytes: number; width: number | null; height: number | null; audioTracks?: AudioTrackKind[] | null };

/**
 * Spustí ffmpeg s `-progress pipe:1` a hlásí procenta podle out_time
 * vůči očekávané délce výstupu. Při chybě hodí poslední řádek stderr.
 */
function runWithProgress(args: string[], totalSeconds: number, what: string, onProgress?: (percent: number) => void, low = false, cwd?: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawnFfmpeg(args, { low, cwd });
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-10000);
    });
    child.stdout.on('data', (d) => {
      stdout += d.toString();
      let idx: number;
      while ((idx = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, idx);
        stdout = stdout.slice(idx + 1);
        const percent = progressPercent(line, totalSeconds);
        if (percent !== null && onProgress) onProgress(percent);
      }
    });
    // Strop: 10 minut, u dlouhého výsledku (zapečení kamery do hodinové nahrávky) dvojnásobek jeho délky.
    const limitMs = Math.max(10 * 60 * 1000, Math.min(6 * 3600 * 1000, (Number.isFinite(totalSeconds) ? totalSeconds : 0) * 2000 + 60000));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('ffmpeg se zasekl'));
    }, limitMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        log(`${what} skončil s kódem ${code}: ${stderr.slice(-800)}`);
        reject(new Error(stderr.trim().split('\n').pop() || `ffmpeg ${code}`));
      }
    });
  });
}

async function describe(output: string, fallbackSeconds: number): Promise<TrimResult> {
  const info = await probe(output);
  return {
    file: output,
    durationSeconds: info.durationSeconds ?? fallbackSeconds,
    sizeBytes: statSync(output).size,
    width: info.width,
    height: info.height,
  };
}

export async function trimClip(input: string, output: string, options: TrimOptions, onProgress?: (percent: number) => void): Promise<TrimResult> {
  const speed = normalizeSpeed(options.speed ?? 1);
  const overlays = options.overlays ?? [];
  // Po změně rychlosti se výsledek srovná na snímkovou frekvenci zdroje (zrychlení by ze 60 fps udělalo 120);
  // s překryvy je potřeba znát rozměr obrazu (velikost překryvů).
  const hasLook = !!options.look && Object.keys(options.look).length > 0;
  const info = speed !== 1 || overlays.length > 0 || options.camera || options.pip || hasLook ? await probe(input).catch(() => null) : null;
  const sourceFps = speed !== 1 || hasLook ? info?.fps ?? null : null;
  const plan = trimArgs(input, output, {
    start: options.start,
    end: options.end,
    mute: options.mute,
    videoMbps: options.videoMbps,
    vertical: options.vertical,
    cropPos: options.cropPos ?? null,
    audio: options.audio,
    audioTracks: options.audioTracks,
    speed,
    sourceFps,
    overlay: options.overlay ?? null,
    overlays,
    camera: options.camera ?? null,
    pip: options.pip ?? null,
    firstAudioOnly: options.firstAudioOnly,
    volume: options.volume,
    fadeIn: options.fadeIn,
    fadeOut: options.fadeOut,
    subtitles: options.subtitles?.file ?? null,
    look: hasLook ? options.look : null,
    sourceWidth: info?.width ?? null,
    sourceHeight: info?.height ?? null,
    webm: /\.webm$/i.test(output),
  });
  await runWithProgress(plan.args, plan.outputSeconds, 'zkrácení klipu', onProgress, options.low === true, options.subtitles?.dir);
  const result = await describe(output, plan.outputSeconds);
  onProgress?.(100);
  return { ...result, audioTracks: plan.tracks };
}

/**
 * Sestřih: několik klipů za sebou do jednoho souboru (mp4). Rozměry
 * a zvuk se srovnají podle editPlan.mergePlan, takže jde spojit i klipy
 * z různých her a rozlišení nebo klip bez zvuku s klipem se zvukem.
 */
export async function mergeClips(inputs: { file: string; durationSeconds: number }[], output: string, onProgress?: (percent: number) => void): Promise<TrimResult> {
  const described: MergeInput[] = [];
  for (const input of inputs) {
    const info = await probe(input.file);
    described.push({
      file: input.file,
      width: info.width,
      height: info.height,
      hasAudio: info.hasAudio,
      fps: info.fps,
      durationSeconds: info.durationSeconds ?? input.durationSeconds,
    });
  }
  const plan = mergePlan(described, output);
  await runWithProgress(plan.args, plan.totalSeconds, 'sestřih klipů', onProgress);
  const result = await describe(output, plan.totalSeconds);
  onProgress?.(100);
  return result;
}

/** GIF z úseku klipu (bez zvuku, 480 px, 15 fps, smyčka). Vrací velikost souboru. */
export async function makeGif(input: string, output: string, range: { start: number; end: number }, onProgress?: (percent: number) => void): Promise<{ file: string; sizeBytes: number; lengthSeconds: number }> {
  const { args, lengthSeconds } = gifArgs(input, output, { start: range.start, end: range.end, width: GIF_WIDTH, fps: GIF_FPS });
  await runWithProgress(args, lengthSeconds, 'GIF', onProgress);
  onProgress?.(100);
  return { file: output, sizeBytes: statSync(output).size, lengthSeconds };
}

/** Náhled k upravenému klipu: první snímek, nebo snímek v čase `atSeconds` (hráč si ho vybral v přehrávači). */
export async function makeThumbnail(video: string, thumb: string, atSeconds = 0): Promise<boolean> {
  try {
    const seek = atSeconds > 0 ? ['-ss', atSeconds.toFixed(3)] : [];
    await runFfmpeg(['-loglevel', 'error', ...seek, '-i', video, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', thumb], 30000);
    return true;
  } catch {
    return false;
  }
}


/**
 * Export na sítě (YouTube / TikTok / Shorts / Reels): výřez, vodoznak Kine
 * a závěrečná karta (editPlan.socialExportArgs). Rozměry, snímky a zvuk
 * zdroje se zjistí tady.
 */
export async function exportSocial(
  input: string,
  output: string,
  options: Omit<SocialExportOptions, 'sourceWidth' | 'sourceHeight' | 'sourceFps' | 'hasAudio'>,
  onProgress?: (percent: number) => void
): Promise<{ file: string; sizeBytes: number; seconds: number; width: number; height: number }> {
  const info = await probe(input);
  const plan = socialExportArgs(input, output, { ...options, sourceWidth: info.width, sourceHeight: info.height, sourceFps: info.fps, hasAudio: info.hasAudio });
  await runWithProgress(plan.args, plan.outputSeconds, 'export na sítě', onProgress);
  onProgress?.(100);
  return { file: output, sizeBytes: statSync(output).size, seconds: plan.outputSeconds, width: plan.frame.w, height: plan.frame.h };
}
