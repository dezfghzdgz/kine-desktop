import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ffmpegPath } from './ffmpeg';
import { parseProbe } from './editPlan';
import { correlate, creationTimeFrom, envelope, hintOffset, pickOffset, SYNC_RATE, type AngleInput } from '../shared/angles';
import { kineVideoIdFrom, type KineApi } from './kineApi';
import { isPathInside } from './safePath';
import { log } from './log';

/** Úhel pro okno: vstup + kdy začal (creation_time; odhad posunu, když zvuk nic neřekne). */
export type AngleInfo = AngleInput & { startedAt: number | null };

/** Nejdelší úsek zvuku, ze kterého se slaďuje (s) - delší záznam (nahrávka zápasu) by trval dlouho. */
const SYNC_MAX_SECONDS = 600;
/** Nejdelší čekání, až Cloudflare připraví MP4 ke stažení. */
const PREPARE_MAX_MS = 3 * 60 * 1000;

/**
 * Víc úhlů v hlavním procesu: co smí okno použít jako úhel (klipy z
 * knihovny, soubory vybrané v dialogu, stažené klipy z Kine), rozbor
 * souboru, sladění podle zvuku a stažení klipu kamaráda z Kine.
 */
export class AngleEditor {
  /** Soubory, které hráč sám vybral v dialogu (jen ty - okno nesmí poslat cestu kamkoli na disk). */
  private picked = new Set<string>();

  constructor(
    private deps: {
      cacheDir: () => string;
      api: () => KineApi;
      /** Patří soubor ke klipu v knihovně (složka s klipy)? */
      isLibraryFile: (file: string) => boolean;
      onProgress?: (p: { phase: 'prepare' | 'download'; percent: number }) => void;
    }
  ) {}

  allowPicked(file: string): void {
    this.picked.add(file);
  }

  /** Smí se soubor použít jako úhel / vstup exportu? */
  allowed(file: string): boolean {
    if (typeof file !== 'string' || !file || !existsSync(file)) return false;
    return this.picked.has(file) || this.deps.isLibraryFile(file) || isPathInside(file, [this.deps.cacheDir()]);
  }

  /** Rozbor souboru (délka, rozměr, snímky, zvuk, kdy začal). */
  async info(file: string, extra: { title: string; own: boolean; owner?: { id: string; username: string } | null }): Promise<AngleInfo> {
    if (!this.allowed(file)) throw new Error('not-allowed');
    const stderr = await ffmpegHeader(file);
    const p = parseProbe(stderr);
    if (!p.durationSeconds || p.durationSeconds < 1 || !p.width) throw new Error('not-video');
    return {
      file,
      title: extra.title,
      offset: 0,
      durationSeconds: p.durationSeconds,
      width: p.width,
      height: p.height,
      fps: p.fps,
      hasAudio: p.hasAudio,
      own: extra.own,
      owner: extra.owner ?? null,
      startedAt: creationTimeFrom(stderr),
    };
  }

  /**
   * O kolik je `other` posunutý proti `base`: podle zvuku (nástupy), a když
   * zvuk nic jasného neřekne, podle časových značek souborů.
   */
  async sync(base: AngleInfo, other: AngleInfo): Promise<{ offset: number; source: 'audio' | 'time' | 'none'; confidence: number }> {
    if (!this.allowed(base.file) || !this.allowed(other.file)) throw new Error('not-allowed');
    const hint = hintOffset(base.startedAt, other.startedAt);
    if (!base.hasAudio || !other.hasAudio) return pickOffset(null, hint);
    const [a, b] = await Promise.all([pcm(base.file), pcm(other.file)]);
    const result = correlate(envelope(a), envelope(b));
    const picked = pickOffset(result, hint);
    log(`víc úhlů: sladění ${picked.source} posun ${picked.offset.toFixed(3)} s (zvuk ${result ? `${result.offset.toFixed(3)} s, shoda ${result.score}, jistota ${result.confidence}` : 'nic'}, značky ${hint ?? '-'})`);
    return picked;
  }

  /**
   * Klip kamaráda z Kine (odkaz na video): ověří přístup, nechá Cloudflare
   * připravit MP4 a stáhne ho do mezipaměti appky. Stejné video podruhé
   * se nestahuje znovu.
   */
  async fromKine(link: string): Promise<AngleInfo> {
    const videoId = kineVideoIdFrom(link);
    if (!videoId) throw new Error('bad-link');
    const api = this.deps.api();
    if (!api.angleSource || !api.downloadUrl) throw new Error('unsupported');
    const source = await api.angleSource(videoId);
    const dir = this.deps.cacheDir();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${videoId}.mp4`);
    if (!existsSync(file) || statSync(file).size < 1024) {
      const started = Date.now();
      let url: string | null = null;
      for (let i = 0; !url; i++) {
        const r = await api.downloadUrl(source.cloudflareVideoId);
        if (r.status === 'ready' && r.url) url = r.url;
        else {
          if (Date.now() - started > PREPARE_MAX_MS) throw new Error('prepare-timeout');
          this.deps.onProgress?.({ phase: 'prepare', percent: Math.min(95, i * 5) });
          await new Promise((res) => setTimeout(res, 3000));
        }
      }
      await download(url, file, (percent) => this.deps.onProgress?.({ phase: 'download', percent }));
    }
    this.picked.add(file);
    const info = await this.info(file, { title: source.title || 'Kine', own: false, owner: source.owner });
    // Stažený soubor nemá původní časovou značku - vezme se čas nahrání na Kine (jen hrubý odhad).
    if (info.startedAt === null && source.createdAt) {
      const t = Date.parse(source.createdAt);
      if (Number.isFinite(t)) info.startedAt = t - info.durationSeconds * 1000;
    }
    return info;
  }
}

/** Výpis `ffmpeg -i` (končí chybou "no output" - to je tu v pořádku). */
function ffmpegHeader(file: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file], { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => {
      if (stderr.length < 40000) stderr += d.toString();
    });
    child.stdout.resume();
    const timer = setTimeout(() => child.kill(), 20000);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(stderr);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(stderr);
    });
  });
}

/** Zvuk souboru jako mono float32 8 kHz (nejvýš SYNC_MAX_SECONDS) - na sladění. */
function pcm(file: string): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', '-loglevel', 'error', '-t', String(SYNC_MAX_SECONDS), '-i', file, '-vn', '-ac', '1', '-ar', String(SYNC_RATE), '-f', 'f32le', 'pipe:1'], { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.stderr.on('data', (d) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    const timer = setTimeout(() => child.kill(), 120000);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`ffmpeg ${code}: ${stderr.slice(-300)}`));
      const buf = Buffer.concat(chunks);
      const aligned = new Uint8Array(buf.byteLength - (buf.byteLength % 4));
      aligned.set(buf.subarray(0, aligned.byteLength));
      resolve(new Float32Array(aligned.buffer));
    });
  });
}

/** Stažení souboru s průběhem (nejdřív do .part - napůl stažený soubor se nepoužije). */
async function download(url: string, file: string, onPercent: (percent: number) => void): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!res.ok || !res.body) throw new Error(`download ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let done = 0;
  let last = -1;
  const part = `${file}.part`;
  const body = Readable.fromWeb(res.body as never);
  body.on('data', (chunk: Buffer) => {
    done += chunk.length;
    const percent = total > 0 ? Math.min(99, Math.round((done / total) * 100)) : -1;
    if (percent !== last) {
      last = percent;
      onPercent(percent);
    }
  });
  try {
    await pipeline(body, createWriteStream(part));
    renameSync(part, file);
  } catch (e) {
    try {
      unlinkSync(part);
    } catch {
      // nic
    }
    throw e;
  }
}
