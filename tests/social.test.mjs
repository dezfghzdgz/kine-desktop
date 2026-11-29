import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SOCIAL_OUTRO_SECONDS,
  defaultSocialCorner,
  kineProfileUrl,
  publicSite,
  socialDescription,
  socialFrameSize,
  socialSiteHost,
  socialWatermarkLayout,
  socialWatermarkRect,
} from '../dist/esm/social.js';
import { socialExportArgs, socialWatermarkBox } from '../dist/esm/editPlan.js';

test('rozměr exportu: na výšku 1080×1920 (z menšího 720×1280), na šířku jako klip', () => {
  assert.deepEqual(socialFrameSize(1920, 1080, 'vertical'), { w: 1080, h: 1920 });
  assert.deepEqual(socialFrameSize(2560, 1440, 'vertical'), { w: 1080, h: 1920 });
  assert.deepEqual(socialFrameSize(1280, 720, 'vertical'), { w: 720, h: 1280 });
  assert.deepEqual(socialFrameSize(1919, 1081, 'youtube'), { w: 1918, h: 1080 });
  assert.deepEqual(socialFrameSize(null, null, 'youtube'), { w: 1920, h: 1080 });
  assert.equal(defaultSocialCorner('vertical'), 'top-left');
  assert.equal(defaultSocialCorner('youtube'), 'bottom-right');
});

test('vodoznak: náhled v okně a ffmpeg mají stejnou polohu', () => {
  const frame = { w: 1080, h: 1920 };
  for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
    const l = socialWatermarkLayout(frame, 'vertical', corner);
    const box = socialWatermarkBox(frame, 'vertical', corner);
    const rect = socialWatermarkRect(frame, 'vertical', corner, 3.2);
    assert.equal(box.height, l.height);
    assert.equal(rect.h, l.height);
    // ffmpeg výrazy dosazené za šířku vodoznaku = obdélník v okně.
    const ow = rect.w;
    const evalExpr = (expr) => {
      const [first, ...rest] = expr.split('-').map(Number);
      return rest.reduce((acc, n) => acc - n, first);
    };
    const x = evalExpr(box.x.replace('main_w', String(frame.w)).replace('overlay_w', String(ow)));
    const y = evalExpr(box.y.replace('main_h', String(frame.h)).replace('overlay_h', String(l.height)));
    assert.equal(x, rect.x, `${corner}: x`);
    assert.equal(y, rect.y, `${corner}: y`);
  }
  // Na výšku dál od spodního okraje (popis a tlačítka TikToku) než od horního.
  const v = socialWatermarkLayout(frame, 'vertical', 'bottom-right');
  assert.ok(v.bottom > v.top * 2);
});

test('popis a odkazy: profil na Kine, hashtagy, stará adresa vercel.app -> playkine.com', () => {
  assert.equal(publicSite('https://kine-lac.vercel.app'), 'https://www.playkine.com');
  assert.equal(publicSite('http://localhost:3000/'), 'http://localhost:3000');
  assert.equal(socialSiteHost('https://kine-lac.vercel.app'), 'playkine.com');
  assert.equal(kineProfileUrl('https://www.playkine.com', 'dan_123'), 'https://www.playkine.com/u/dan_123');
  assert.equal(kineProfileUrl('https://www.playkine.com', null), 'https://www.playkine.com/download');
  assert.equal(kineProfileUrl('https://www.playkine.com', 'zlé jméno/..'), 'https://www.playkine.com/download');
  const desc = socialDescription({ title: 'Ace na Mirage', game: 'Counter-Strike 2', target: 'vertical', siteUrl: 'https://kine-lac.vercel.app', username: 'dan', line: 'Klipnuto v Kine: {url}' });
  assert.equal(desc, 'Ace na Mirage\n\nKlipnuto v Kine: https://www.playkine.com/u/dan\n\n#kine #counterstrike2 #gaming #shorts');
  const yt = socialDescription({ title: 'Clip', game: null, target: 'youtube', siteUrl: 'https://www.playkine.com', username: null, line: 'Clipped with Kine: {url}' });
  assert.equal(yt, 'Clip\n\nClipped with Kine: https://www.playkine.com/download\n\n#kine #gaming');
});

test('ffmpeg plán: vodoznak jen do začátku karty, karta s rozmazáním a dozněním zvuku', () => {
  const plan = socialExportArgs('in.mp4', 'out.mp4', { start: 2, end: 12, target: 'vertical', crop: 'blur', sourceWidth: 1920, sourceHeight: 1080, sourceFps: 60, hasAudio: true, watermark: { file: 'wm.png', corner: 'top-left' }, outro: { file: 'card.png' } });
  assert.equal(plan.outputSeconds, 10 + SOCIAL_OUTRO_SECONDS);
  assert.deepEqual(plan.frame, { w: 1080, h: 1920 });
  const graph = plan.args[plan.args.indexOf('-filter_complex') + 1];
  assert.match(graph, /tpad=stop_mode=clone:stop_duration=2\.50/);
  assert.match(graph, /overlay=x=54:y=163:eof_action=repeat:enable='lt\(t,10\.000\)'/);
  assert.match(graph, /boxblur=[^;]*enable='gte\(t,10\.000\)'/);
  assert.match(graph, /fade=t=in:st=10\.000:d=0\.35:alpha=1/);
  assert.match(graph, /afade=t=out:st=9\.700:d=0\.3,apad=pad_dur=2\.50\[aout\]/);
  assert.deepEqual(plan.args.slice(plan.args.indexOf('-filter_complex') + 2, plan.args.indexOf('-filter_complex') + 6), ['-map', '[vout]', '-map', '[aout]']);
  // Bez vodoznaku a karty: jen výřez a rozměr, zvuk se zkopíruje do AAC.
  const plain = socialExportArgs('in.mp4', 'out.mp4', { start: 0, end: 5, target: 'youtube', sourceWidth: 1920, sourceHeight: 1080, sourceFps: 30, hasAudio: false });
  assert.match(plain.args.join(' '), /\[0:v:0\]scale=1920:1080,setsar=1,fps=30\[vout\]/);
  assert.ok(plain.args.includes('-an'));
});

const FFMPEG = join(process.cwd(), 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
test('export doopravdy: na výšku s vodoznakem a kartou, YouTube bez ní', { skip: !existsSync(FFMPEG) && 'ffmpeg-static chybí', timeout: 180000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-social-'));
  try {
    const run = (args) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', timeout: 120000 });
      assert.equal(r.status, 0, r.stderr);
    };
    run(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000:duration=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', join(dir, 'clip.mp4')]);
    run(['-f', 'lavfi', '-i', 'color=c=white@0.8:s=360x120,format=rgba', '-frames:v', '1', join(dir, 'wm.png')]);
    run(['-f', 'lavfi', '-i', 'color=c=red@0.5:s=720x1280,format=rgba', '-frames:v', '1', join(dir, 'card.png')]);
    const info = (file) => {
      const text = spawnSync(FFMPEG, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
      const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
      const size = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(text);
      return { seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null, w: size ? Number(size[1]) : null, h: size ? Number(size[2]) : null, audio: /Audio:/.test(text) };
    };
    const vertical = socialExportArgs(join(dir, 'clip.mp4'), join(dir, 'v.mp4'), { start: 0.5, end: 2.5, target: 'vertical', crop: 'blur', sourceWidth: 1280, sourceHeight: 720, sourceFps: 30, hasAudio: true, watermark: { file: join(dir, 'wm.png'), corner: 'top-left' }, outro: { file: join(dir, 'card.png') } });
    run(vertical.args.filter((x, i, a) => !(x === '-progress' || a[i - 1] === '-progress' || x === '-nostats' || x === '-y')));
    const v = info(join(dir, 'v.mp4'));
    assert.deepEqual([v.w, v.h, v.audio], [720, 1280, true]);
    assert.ok(Math.abs(v.seconds - 4.5) < 0.15, `délka ${v.seconds}`);
    // Ve vodoznaku (vlevo nahoře) je bílá, na kartě (konec) je vidět červená.
    const pixel = (file, at, x, y) => {
      // 2×2 (yuv420p neumí lichý výřez), první pixel.
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { timeout: 60000 });
      const px = [...r.stdout].slice(0, 3);
      assert.equal(px.length, 3, `žádný snímek v ${at} s: ${r.stderr}`);
      return px;
    };
    const wmPx = pixel(join(dir, 'v.mp4'), 1, 40, 115);
    assert.ok(wmPx.every((c) => c > 180), `vodoznak: ${wmPx}`);
    const cardPx = pixel(join(dir, 'v.mp4'), 4.2, 360, 640);
    assert.ok(cardPx[0] > cardPx[1] + 40 && cardPx[0] > cardPx[2] + 40, `karta: ${cardPx}`);
    const yt = socialExportArgs(join(dir, 'clip.mp4'), join(dir, 'y.mp4'), { start: 0, end: 3, target: 'youtube', sourceWidth: 1280, sourceHeight: 720, sourceFps: 30, hasAudio: true });
    run(yt.args.filter((x, i, a) => !(x === '-progress' || a[i - 1] === '-progress' || x === '-nostats' || x === '-y')));
    const y = info(join(dir, 'y.mp4'));
    assert.deepEqual([y.w, y.h, y.audio], [1280, 720, true]);
    assert.ok(Math.abs(y.seconds - 3) < 0.15, `délka ${y.seconds}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
