/**
 * Čtení nápisů z obrazu ve vlastním procesu (utilityProcess): ffmpeg dává zmenšené černobílé snímky,
 * Tesseract (WebAssembly, dist/ocr) v nich přečte text. Všechno v počítači, nic se neposílá ven.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants as osConstants, setPriority } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { SCREEN_CROP, SCREEN_FPS, SCREEN_W, parseTsv, type ScreenFrame } from '../shared/screenText';

type Tess = {
  FS: { writeFile: (name: string, data: Uint8Array) => void };
  TessBaseAPI: new () => { Init: (dir: string, lang: string, oem: number) => number; SetVariable: (k: string, v: string) => void; SetImageFile: (exif: number, angle: number) => number; Recognize: (m: null) => number; GetTSVText: (page: number) => string };
};
type Job = { ffmpeg: string; file: string; ocrDir: string; width: number; height: number; ranges: { from: number; to: number }[]; budgetMs: number };

const port = (process as unknown as { parentPort: { on: (e: 'message', cb: (m: { data: Job }) => void) => void; postMessage: (m: unknown) => void } }).parentPort;

async function read(job: Job): Promise<ScreenFrame[]> {
  const factory = require(join(job.ocrDir, 'tesseract-core-simd-lstm.wasm.js')) as (o: object) => Promise<Tess>;
  const tess = await factory({ print: () => undefined, printErr: () => undefined });
  tess.FS.writeFile('/eng.traineddata', gunzipSync(readFileSync(join(job.ocrDir, 'eng.traineddata.gz'))));
  const api = new tess.TessBaseAPI();
  if (api.Init('/', 'eng', 1) !== 0) throw new Error('ocr-init');
  api.SetVariable('tessedit_pageseg_mode', '11');
  api.SetVariable('user_defined_dpi', '150');
  const c = SCREEN_CROP;
  const w = SCREEN_W;
  const h = Math.max(2, Math.round((w * (job.height * c.h)) / (job.width * c.w) / 2) * 2);
  const size = w * h;
  const head = Buffer.from(`P5\n${w} ${h}\n255\n`);
  const until = Date.now() + job.budgetMs;
  const frames: ScreenFrame[] = [];
  for (const range of job.ranges) {
    if (Date.now() > until) break;
    const child = spawn(
      job.ffmpeg,
      ['-loglevel', 'error', '-ss', range.from.toFixed(2), '-t', (range.to - range.from).toFixed(2), '-i', job.file, '-map', '0:v:0', '-vf', `fps=${SCREEN_FPS},crop=iw*${c.w}:ih*${c.h}:iw*${c.x}:ih*${c.y},scale=${w}:${h},format=gray`, '-f', 'rawvideo', '-'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    child.on('error', () => undefined);
    let rest: Buffer = Buffer.alloc(0);
    let k = 0;
    // Čte se po kouscích a po každém snímku se rozpozná - ffmpeg mezitím čeká (víc snímků v paměti neleží).
    for await (const data of child.stdout) {
      rest = rest.length > 0 ? Buffer.concat([rest, data as Buffer]) : (data as Buffer);
      while (rest.length >= size && Date.now() <= until) {
        tess.FS.writeFile('/input', Buffer.concat([head, rest.subarray(0, size)]));
        rest = rest.subarray(size);
        if (api.SetImageFile(1, 0) !== 1) {
          api.Recognize(null);
          frames.push({ t: Math.round((range.from + (k + 0.5) / SCREEN_FPS) * 100) / 100, lines: parseTsv(api.GetTSVText(0), h / c.h) });
        }
        k++;
      }
      if (Date.now() > until) break;
    }
    child.kill();
  }
  return frames;
}

port.on('message', ({ data }) => {
  try {
    setPriority(osConstants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // nevadí
  }
  read(data).then(
    (frames) => port.postMessage({ frames }),
    (e: Error) => port.postMessage({ error: String(e?.message ?? e).slice(0, 300) })
  );
});
