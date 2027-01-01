/**
 * Přímé nahrávání obrazu: proces kine-recorder (ffmpeg 9.1, přibalený jen ve Windows - scripts/recorder.mjs),
 * zkouška, jestli na tomhle počítači jde, a jedno běžící nahrávání. Rozhodování a argumenty:
 * shared/nativeVideo.ts. Kousky si pak bere CaptureManager úplně stejně jako ty od Chromia.
 */
import { app } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nativeModes, type NativeMode, displayProbe, encodeProbe, parseFirstFrame, recordArgs, testRecordArgs, type GpuVendor, type NativeInput } from '../shared/nativeVideo';
import { ffmpegPath, lowerPriority } from './ffmpeg';
import { log } from './log';

/** Zkouška bez Windows: obraz z testovacího zdroje, kóduje procesor (e2e). */
export const NATIVE_TEST = !app.isPackaged && !!process.env.KINE_TEST_NATIVE_VIDEO;

export function recorderPath(): string | null {
  if (NATIVE_TEST) return ffmpegPath();
  if (process.platform !== 'win32') return null;
  const p = join(__dirname, '..', 'recorder', 'kine-recorder.exe').replace('app.asar', 'app.asar.unpacked');
  return existsSync(p) ? p : null;
}

function run(args: string[], timeoutMs: number): Promise<{ ok: boolean; error: string }> {
  const exe = recorderPath();
  if (!exe) return Promise.resolve({ ok: false, error: 'chybí kine-recorder.exe' });
  return new Promise((resolve) => {
    const child = spawn(exe, args, { windowsHide: true });
    let error = '';
    const timer = setTimeout(() => {
      error += ' (nestihlo se)';
      child.kill();
    }, timeoutMs);
    child.stdout.resume();
    child.stderr.on('data', (d) => (error = (error + d.toString()).slice(-1500)));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, error: error.trim() });
    });
  });
}

type Saved = { key: string; mode: NativeMode };

/**
 * Jde na tomhle počítači nahrávat přímo? Výsledek platí do změny grafik nebo verze appky (uloží se).
 * `needDisplay` = ověřit i to, že obrazovku kreslí právě tahle grafika (automatická volba).
 */
export async function nativeWorks(input: NativeInput, vendors: readonly GpuVendor[], needDisplay: boolean): Promise<NativeMode | null> {
  if (NATIVE_TEST) return { scaler: 'capture', lowPower: false };
  if (!recorderPath()) return null;
  const file = join(app.getPath('userData'), 'native-video.json');
  const key = [app.getVersion(), vendors.join('+'), input.vendor, needDisplay ? 'auto' : 'direct'].join(' | ');
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
    const known = nativeModes(input.vendor).find((m) => m.scaler === saved.mode?.scaler && m.lowPower === saved.mode?.lowPower);
    if (saved.key === key && known) return known;
  } catch {
    // Ještě se nezkoušelo.
  }
  const out = join(app.getPath('temp'), `kine-zkouska-${process.pid}.mkv`);
  let ok = true;
  let found: NativeMode | null = null;
  if (needDisplay) {
    const shown = await run(displayProbe(input.vendor), 8000);
    ok = shown.ok;
    if (!ok) log(`přímé nahrávání: obrazovku nekreslí ${input.vendor} - zůstává dnešní způsob (${shown.error.slice(0, 200)})`);
  }
  for (const mode of ok ? nativeModes(input.vendor) : []) {
    const made = await run(encodeProbe({ ...input, ...mode }, out), 12000);
    let size = 0;
    try {
      size = statSync(out).size;
    } catch {
      // Nic nevzniklo.
    }
    rmSync(out, { force: true });
    const what = `${input.vendor}, monitor ${input.monitor}, ${input.size.width}x${input.size.height}, zmenšuje ${mode.scaler}${mode.lowPower ? ', úsporný kodér' : ''}`;
    if (made.ok && size > 1000) {
      log(`přímé nahrávání: zkouška prošla (${what})`);
      found = mode;
      break;
    }
    log(`přímé nahrávání: zkouška neprošla (${what}): ${made.error.slice(0, 600)}`);
  }
  // Neúspěch se neukládá: mohl být jen chvilkový (počítač se zrovna rozbíhal) a zkusí se zase po startu.
  if (!found) return null;
  try {
    writeFileSync(file, JSON.stringify({ key, mode: found } satisfies Saved));
  } catch {
    // Příště se zkusí znovu.
  }
  return found;
}

/** Jedno běžící nahrávání obrazu do kousků. */
export class NativeRecorder {
  private child: ChildProcessWithoutNullStreams;
  private closed: Promise<void>;
  private stopping = false;
  private frames = -1;
  private movedAt = Date.now();
  /** Kdy vznikl první snímek (ms od epochy). */
  readonly firstFrame: Promise<number>;

  constructor(input: NativeInput, segments: string[], onDied: (message: string) => void) {
    const exe = recorderPath();
    if (!exe) throw new Error('chybí kine-recorder.exe');
    this.child = spawn(exe, NATIVE_TEST ? testRecordArgs(input, segments) : recordArgs(input, segments), { windowsHide: true });
    lowerPriority(this.child);
    // Průběh (10x za vteřinu): kolik snímků už je - podle toho se pozná, že obraz přestal chodit.
    let progress = '';
    this.child.stdout.on('data', (d) => {
      progress = (progress + d.toString()).slice(-400);
      const all = [...progress.matchAll(/frame=\s*(\d+)/g)];
      const n = all.length > 0 ? Number(all[all.length - 1][1]) : this.frames;
      if (n !== this.frames) {
        this.frames = n;
        this.movedAt = Date.now();
      }
    });
    this.child.stdin.on('error', () => undefined);
    let errors = '';
    let rest = '';
    let started = false;
    let resolveFirst!: (at: number) => void;
    let rejectFirst!: (e: Error) => void;
    this.firstFrame = new Promise<number>((resolve, reject) => {
      resolveFirst = resolve;
      rejectFirst = reject;
    });
    this.firstFrame.catch(() => undefined);
    const timer = setTimeout(() => rejectFirst(new Error('obraz nepřišel')), 8000);
    this.child.stderr.on('data', (d) => {
      const lines = (rest + d.toString()).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) {
        const at = started ? null : parseFirstFrame(line);
        if (at !== null) {
          started = true;
          clearTimeout(timer);
          resolveFirst(at);
        } else if (line.trim()) errors = `${errors}${line}\n`.slice(-1500);
      }
    });
    const died = (message: string) => {
      clearTimeout(timer);
      rejectFirst(new Error(message));
      if (!this.stopping) onDied(message);
    };
    this.closed = new Promise<void>((resolve) => {
      this.child.on('close', (code) => {
        died(`nahrávání obrazu skončilo (kód ${code}): ${(errors + rest).trim().slice(-600) || 'bez chyby'}`);
        resolve();
      });
      this.child.on('error', (e) => {
        died(e.message);
        resolve();
      });
    });
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  /** Jak dlouho už nepřišel nový snímek (ms). */
  get stalledMs(): number {
    return Date.now() - this.movedAt;
  }

  /** Dopsat poslední kousek a skončit (nejdéle 4 s). */
  async stop(): Promise<void> {
    this.stopping = true;
    try {
      this.child.stdin.write('q');
    } catch {
      // Proces už neběží.
    }
    await Promise.race([this.closed, new Promise<void>((r) => setTimeout(r, 4000))]);
    if (this.child.exitCode === null) this.child.kill();
  }
}
