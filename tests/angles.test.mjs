import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  angleAt,
  angleExportArgs,
  correlate,
  coverage,
  creationTimeFrom,
  defaultRange,
  envelope,
  hintOffset,
  normalizeCuts,
  outputFormat,
  pickOffset,
  segmentsOf,
  SYNC_RATE,
} from '../dist/esm/angles.js';

const angle = (over) => ({ file: 'a.mp4', title: 'A', offset: 0, durationSeconds: 20, width: 1920, height: 1080, fps: 60, hasAudio: true, own: true, ...over });

test('rozsah a záběry: společná část úhlů, jinak celý můj klip', () => {
  const a = angle({});
  const b = angle({ file: 'b.mp4', offset: 3, durationSeconds: 15, own: false });
  assert.deepEqual(coverage(b), { from: -3, to: 12 });
  assert.deepEqual(defaultRange([a, b]), { start: 0, end: 12 });
  const far = angle({ file: 'c.mp4', offset: -100, durationSeconds: 5 });
  assert.deepEqual(defaultRange([a, far]), { start: 0, end: 20 });
});

test('střihy: uvnitř rozsahu, aspoň 0,3 s od sebe, bez zbytečných, úhel v čase', () => {
  const p = { start: 0, end: 10, angles: [1, 2, 3] };
  const cuts = normalizeCuts([{ at: 5, angle: 1 }, { at: 0.1, angle: 2 }, { at: 5.1, angle: 2 }, { at: 7, angle: 2 }, { at: 8, angle: 9 }, { at: 9, angle: 0 }, { at: 9.9, angle: 1 }], p);
  // Střih těsně u začátku = video začne tím úhlem.
  assert.deepEqual(cuts, [{ at: 0, angle: 2 }, { at: 9, angle: 0 }]);
  assert.equal(angleAt(cuts, 3), 2);
  assert.equal(angleAt(cuts, 9.5), 0);
  const later = normalizeCuts([{ at: 5, angle: 1 }, { at: 5.1, angle: 2 }, { at: 7, angle: 2 }], p);
  assert.deepEqual(later, [{ at: 5.1, angle: 2 }]);
  assert.equal(angleAt(later, 3), 0);
  assert.equal(angleAt(later, 6), 2);
});

test('úseky: začátek jiným úhlem (střih na začátku)', () => {
  const segs = segmentsOf({ angles: [angle({}), angle({ file: 'b.mp4', own: false })], cuts: [{ at: 2, angle: 1 }, { at: 6, angle: 0 }], start: 2, end: 10, audioAngle: 0 });
  assert.deepEqual(segs, [{ from: 2, to: 6, angle: 1 }, { from: 6, to: 10, angle: 0 }]);
});

test('úseky: kde úhel nemá záběr, je můj klip; stejné sousední se slijí', () => {
  const a = angle({});
  const b = angle({ file: 'b.mp4', offset: 0, durationSeconds: 8, own: false });
  const segs = segmentsOf({ angles: [a, b], cuts: [{ at: 4, angle: 1 }, { at: 6, angle: 1 }], start: 0, end: 12, audioAngle: 0 });
  assert.deepEqual(segs, [{ from: 0, to: 4, angle: 0 }, { from: 4, to: 8, angle: 1 }, { from: 8, to: 12, angle: 0 }]);
});

test('export: úsek = vstup s -ss/-t, společný rozměr a snímky, concat; zvuk z úhlu s posunem', () => {
  const a = angle({ width: 2560, height: 1440, fps: 144 });
  const b = angle({ file: 'b.mp4', offset: 1.5, width: 1280, height: 720, fps: 30, own: false });
  assert.deepEqual(outputFormat([a, b]), { width: 1920, height: 1080, fps: 60 });
  const plan = angleExportArgs({ angles: [a, b], cuts: [{ at: 3, angle: 1 }], start: 1, end: 6, audioAngle: 1 }, 'out.mp4');
  assert.equal(plan.outputSeconds, 5);
  const args = plan.args;
  // Úsek 1: můj klip od 1 s, 2 s; úsek 2: kamarád od 3 + 1,5 s, 3 s; zvuk: kamarád od 1 + 1,5 s.
  assert.deepEqual(args.slice(1, 7), ['-ss', '1.000', '-t', '2.000', '-i', 'a.mp4']);
  assert.deepEqual(args.slice(7, 13), ['-ss', '4.500', '-t', '3.000', '-i', 'b.mp4']);
  assert.deepEqual(args.slice(13, 19), ['-ss', '2.500', '-t', '5.000', '-i', 'b.mp4']);
  const fc = args[args.indexOf('-filter_complex') + 1];
  assert.match(fc, /\[1:v:0\]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:.*fps=60/);
  assert.match(fc, /\[v0\]\[v1\]concat=n=2:v=1:a=0\[vout\]/);
  assert.match(fc, /\[2:a:0\]aresample=48000,.*apad=whole_dur=5\.000,atrim=duration=5\.000\[aout\]/);
  // Zvuk z úhlu, který začal později než osa: ticho na začátek.
  const late = angleExportArgs({ angles: [a, angle({ file: 'c.mp4', offset: -2, own: false })], cuts: [], start: 0, end: 4, audioAngle: 1 }, 'o.mp4');
  assert.match(late.args[late.args.indexOf('-filter_complex') + 1], /adelay=delays=2000:all=1/);
  // Úhel bez zvuku: video bez zvuku.
  assert.ok(angleExportArgs({ angles: [angle({ hasAudio: false })], cuts: [], start: 0, end: 2, audioAngle: 0 }, 'o.mp4').args.includes('-an'));
});

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

test('sladění podle zvuku: nástupy se stejným rytmem najdou posun, i když je druhý záznam jinak hlasitý a zašuměný', () => {
  const r = rng(7);
  const rate = SYNC_RATE;
  const seconds = 30;
  const n = rate * seconds;
  const events = Array.from({ length: 40 }, () => r() * seconds);
  const make = (shift, gain, noise, extra) => {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (r() - 0.5) * noise;
    for (const e of [...events.map((t) => t + shift), ...extra]) {
      const at = Math.round(e * rate);
      for (let k = 0; k < 600 && at + k < n; k++) if (at + k >= 0) x[at + k] += gain * Math.sin(k / 3) * Math.exp(-k / 200);
    }
    return x;
  };
  const a = make(0, 0.8, 0.02, []);
  const b = make(1.37, 0.3, 0.05, Array.from({ length: 15 }, () => r() * seconds));
  const sync = correlate(envelope(a), envelope(b));
  assert.ok(sync, 'výsledek');
  assert.ok(Math.abs(sync.offset - 1.37) <= 0.02, `posun ${sync.offset}`);
  assert.ok(sync.confidence > 0.2, `jistota ${sync.confidence}`);
  // Opačný směr: kamarád začal nahrávat dřív -> záporný posun.
  const c = make(-2.5, 0.5, 0.03, []);
  assert.ok(Math.abs(correlate(envelope(a), envelope(c)).offset + 2.5) <= 0.02);
  // Ticho: nic jistého - rozhodne časová značka.
  const quiet = correlate(envelope(new Float32Array(n)), envelope(new Float32Array(n)));
  assert.deepEqual(pickOffset(quiet, 4.2), { offset: 4.2, source: 'time', confidence: 0 });
  assert.equal(pickOffset(sync, 9).source, 'audio');
});

test('časové značky: creation_time z výpisu ffmpeg, posun z rozdílu začátků', () => {
  const t = creationTimeFrom('    creation_time   : 2026-12-02T12:00:01.500000Z\n');
  assert.equal(t, Date.parse('2026-12-02T12:00:01.500Z'));
  assert.equal(creationTimeFrom('creation_time   : 1970-01-01T00:00:00.000000Z'), null);
  assert.equal(creationTimeFrom('nic'), null);
  assert.equal(hintOffset(Date.parse('2026-12-02T12:00:05Z'), Date.parse('2026-12-02T12:00:02Z')), 3);
  assert.equal(hintOffset(0, 7200 * 1000), null);
  assert.equal(hintOffset(null, 5), null);
});

const FFMPEG = join(process.cwd(), 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
test('víc úhlů doopravdy: dva klipy se stejnými pípnutími posunutými o 1,37 s - sladění a export se střihem', { skip: !existsSync(FFMPEG) && 'ffmpeg-static chybí', timeout: 180000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-angles-'));
  try {
    const run = (args) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', timeout: 120000 });
      assert.equal(r.status, 0, r.stderr);
      return r;
    };
    // Pípnutí v nepravidelných chvílích (jako výstřely); klip B je stejná scéna o 1,37 s později + šum + jiná hlasitost.
    const beeps = [0.7, 1.9, 2.4, 4.1, 5.0, 5.6, 7.3, 8.8, 9.2, 10.9, 12.5, 13.1, 14.6];
    const expr = (shift) => beeps.map((b) => `between(t,${(b + shift).toFixed(3)},${(b + shift + 0.08).toFixed(3)})*sin(2*PI*900*t)`).join('+');
    run(['-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=30:d=16', '-f', 'lavfi', '-i', `aevalsrc='0.6*(${expr(0)})':s=48000:d=16`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'a.mp4')]);
    run(['-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=16', '-f', 'lavfi', '-i', `aevalsrc='0.25*(${expr(1.37)})+0.02*(random(0)-0.5)':s=48000:d=16`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'b.mp4')]);
    const pcm = (file) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SYNC_RATE), '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 });
      return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.byteLength));
    };
    const sync = correlate(envelope(pcm(join(dir, 'a.mp4'))), envelope(pcm(join(dir, 'b.mp4'))));
    assert.ok(sync && Math.abs(sync.offset - 1.37) <= 0.03, `posun ${sync?.offset}`);
    const angles = [
      angle({ file: join(dir, 'a.mp4'), durationSeconds: 16, width: 320, height: 180, fps: 30 }),
      angle({ file: join(dir, 'b.mp4'), offset: sync.offset, durationSeconds: 16, width: 640, height: 360, fps: 30, own: false }),
    ];
    const out = join(dir, 'out.mp4');
    const plan = angleExportArgs({ angles, cuts: [{ at: 4, angle: 1 }], start: 1, end: 7, audioAngle: 0 }, out);
    run(plan.args.slice(1));
    const info = spawnSync(FFMPEG, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
    const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
    const seconds = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]);
    assert.ok(Math.abs(seconds - 6) < 0.15, `délka ${seconds}`);
    assert.match(info, /320x180/);
    const pixel = (t) => [...spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'crop=2:2:160:90,format=rgb24', '-f', 'rawvideo', 'pipe:1']).stdout].slice(0, 3);
    const before = pixel(1.5);
    const after = pixel(4.5);
    assert.ok(before[0] > 150 && before[2] < 90, `před střihem můj (červený): ${before}`);
    assert.ok(after[2] > 150 && after[0] < 90, `po střihu kamarád (modrý): ${after}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
