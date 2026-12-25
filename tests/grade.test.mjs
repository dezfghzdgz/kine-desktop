import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cameraAt, cameraExpr, gradeFilters, gradePreview, sanitizeCameraKeys, sanitizeGrade } from '../dist/esm/grade.js';
import { trimArgs, normalizeOverlays } from '../dist/esm/editPlan.js';
import { lookForRange, sanitizeCutFx } from '../dist/esm/aiEffects.js';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
const run = (args, input) => execFileSync(ffmpeg, ['-v', 'error', ...args], { input, maxBuffer: 1e8 });

test('úklid hodnot', () => {
  assert.deepEqual(sanitizeGrade({ exposure: 500, contrast: '20', grain: -5, x: 1, tint: 0 }), { exposure: 100, contrast: 20 });
  assert.equal(sanitizeGrade({ exposure: 0 }), null);
  assert.deepEqual(sanitizeCameraKeys([{ at: 3, zoom: 9 }, { at: 1, zoom: 1.5, x: 2 }, { at: -1 }, null]), [{ at: 1, zoom: 1.5, x: 1, y: 0.5 }, { at: 3, zoom: 4, x: 0.5, y: 0.5 }]);
});

test('náhled počítá barvy stejně jako ffmpeg', () => {
  const colors = [[40, 90, 200], [220, 180, 60], [128, 128, 128], [15, 15, 20], [240, 235, 230]];
  for (const g of [{ temperature: 60 }, { contrast: 40, saturation: -30 }, { exposure: 30, tint: -40 }, { shadows: 70, highlights: -60 }, { exposure: -20, contrast: 25, saturation: 40, temperature: -30, shadows: -30, highlights: 40 }]) {
    const p = gradePreview(sanitizeGrade(g));
    const m = p.matrix.split(' ').map(Number);
    const table = p.table?.split(' ').map(Number);
    for (const c of colors) {
      const vf = gradeFilters(sanitizeGrade(g)).filter((f) => f !== 'format=yuv420p').join(',');
      const out = run(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '2x2', '-i', '-', '-vf', `${vf},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'], Buffer.from([...c, ...c, ...c, ...c]));
      for (let ch = 0; ch < 3; ch++) {
        let v = m[ch * 5] * c[0] / 255 + m[ch * 5 + 1] * c[1] / 255 + m[ch * 5 + 2] * c[2] / 255 + m[ch * 5 + 4];
        v = Math.max(0, Math.min(1, v));
        if (table) { const i = Math.min(3, Math.floor(v * 4)); v = table[i] + (table[i + 1] - table[i]) * (v * 4 - i); }
        assert.ok(Math.abs(v * 255 - out[ch]) < 7, `${JSON.stringify(g)} ${c} kanál ${ch}: náhled ${Math.round(v * 255)}, ffmpeg ${out[ch]}`);
      }
    }
  }
});

test('kamera: plynule mezi snímky, výraz pro ffmpeg dává totéž', () => {
  const keys = sanitizeCameraKeys([{ at: 1, zoom: 1, x: 0.5, y: 0.5 }, { at: 3, zoom: 2, x: 0.8, y: 0.2 }, { at: 4, zoom: 1.2, x: 0.5, y: 0.5 }]);
  assert.deepEqual(cameraAt(keys, 0), keys[0]);
  assert.equal(cameraAt(keys, 2).zoom, 1.5);
  const e = cameraExpr(keys, 'T');
  const calc = (expr, T) => Function('T', 'lt', 'iff', `return ${expr.replace(/\bif\(/g, 'iff(').replace(/\+-/g, '-')}`)(T, (a, b) => a < b, (c, a, b) => (c ? a : b));
  for (const t of [0, 1.3, 2, 2.9, 3.5, 9]) for (const k of ['zoom', 'x', 'y']) assert.ok(Math.abs(calc(e[k], t) - cameraAt(keys, t)[k]) < 0.002, `${k} ${t}`);
  assert.deepEqual(lookForRange({ start: 10, end: 20, ...sanitizeCutFx({ keys: [{ at: 2, zoom: 2 }] }) }, { start: 11, end: 20 }).keys[0].at, 1, 'čas od začátku kousku');
});

test('celé dohromady přes ffmpeg: barvy, kamera, skryté místo, čistý zvuk, na výšku', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grade-'));
  try {
    const src = join(dir, 'src.mp4');
    run(['-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src]);
    const base = { start: 0, end: 3, mute: false, videoMbps: 5, sourceWidth: 640, sourceHeight: 360, sourceFps: 30, webm: false };
    const look = lookForRange({ start: 0, end: 3, ...sanitizeCutFx({ grade: { contrast: 20, vignette: 40, sharpen: 30, grain: 20, shadows: 20 }, keys: [{ at: 0, zoom: 1 }, { at: 2, zoom: 2, x: 0.9, y: 0.1 }], hits: [{ at: 1, kind: 'punch' }] }) }, { start: 0, end: 3 });
    const overlays = normalizeOverlays([{ kind: 'hide', hide: 'black', cx: 0.25, cy: 0.5, w: 0.3, h: 0.4 }, { kind: 'hide', hide: 'pixel', cx: 0.8, cy: 0.8, w: 0.3, h: 0.3, from: 1, to: 2 }]);
    for (const [name, o] of [['sirka', { look, overlays, denoise: true, leveling: true }], ['vyska', { look, overlays, vertical: 'blur' }]]) {
      const out = join(dir, `${name}.mp4`);
      run(trimArgs(src, out, { ...base, ...o }).args.filter((a, i, all) => a !== '-loglevel' && all[i - 1] !== '-loglevel'));
      const w = name === 'vyska' ? 202 : 640;
      const px = run(['-i', out, '-ss', '0.5', '-frames:v', '1', '-vf', `crop=2:2:${Math.round(w * 0.25)}:180,format=rgb24`, '-f', 'rawvideo', '-']);
      assert.ok(px[0] < 24 && px[1] < 24 && px[2] < 24, `${name}: černé místo ${[...px.subarray(0, 3)]}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
