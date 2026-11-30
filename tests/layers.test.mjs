import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { socialExportArgs, trimArgs, verticalCropFilter, frameFilters, ringFilter, pipChain } from '../dist/esm/editPlan.js';
import { cameraRect, pipRect, PIP_WIDTH_MAX, CAMERA_WIDTH_MAX } from '../dist/esm/liveLayout.js';
import { SOCIAL_LAYER_DEFAULTS, socialLayerPos } from '../dist/esm/social.js';
import { generatedUsername, isGeneratedUsername, maskEmail, validateUsername } from '../dist/esm/username.js';

test('výřez na výšku: vlastní poloha 0-1 přebije levý / střed / pravý, rozmazané pozadí ji nebere', () => {
  assert.match(verticalCropFilter('center'), /x='\(iw-ow\)\*0\.5'/);
  assert.match(verticalCropFilter('center', 0.25), /x='\(iw-ow\)\*0\.2500'/);
  assert.match(verticalCropFilter('left', 2), /\*1\.0000'/);
  assert.match(verticalCropFilter('right', -1), /\*0\.0000'/);
  assert.match(verticalCropFilter('right', null), /\*1'/);
  assert.match(verticalCropFilter('right', Number.NaN), /\*1'/);
  assert.ok(!verticalCropFilter('blur', 0.3).includes('0.3'));
  const plan = trimArgs('in.mp4', 'out.mp4', { start: 0, end: 4, mute: false, vertical: 'center', cropPos: 0.8, sourceWidth: 1920, sourceHeight: 1080 });
  assert.match(plan.args.join(' '), /\*0\.8000'/);
});

test('rozložení: kamera i obraz v obraze můžou na výšku přes celou šířku, jinde jako dřív', () => {
  const pip = pipRect(1080, 1920, 16 / 9, { x: 0, y: 0.5, w: 1 });
  assert.equal(pip.w, Math.round(1080 * PIP_WIDTH_MAX) - (Math.round(1080 * PIP_WIDTH_MAX) % 2));
  const pipFull = pipRect(1080, 1920, 16 / 9, { x: 0, y: 0.5, w: 1, maxW: 1 });
  assert.deepEqual([pipFull.w, pipFull.h, pipFull.x], [1080, 608, 0]);
  const cam = cameraRect(1080, 1920, 1280, 720, { position: 'top-left', size: 'medium', shape: 'rect', width: 1, x: 0, y: 0 });
  assert.equal(cam.w, Math.round(1080 * CAMERA_WIDTH_MAX));
  const camFull = cameraRect(1080, 1920, 1280, 720, { position: 'top-left', size: 'medium', shape: 'rect', width: 1, x: 0, y: 0, maxWidth: 1 });
  assert.equal(camFull.w, 1080);
  // Uložené rozložení: rozbité hodnoty -> výchozí, mimo rozsah -> ořez.
  assert.deepEqual(socialLayerPos({ x: 2, y: -1, w: 0.01 }, SOCIAL_LAYER_DEFAULTS.camera), { x: 1, y: 0, w: 0.1 });
  assert.deepEqual(socialLayerPos('x', SOCIAL_LAYER_DEFAULTS.pip), SOCIAL_LAYER_DEFAULTS.pip);
});

test('rámečky: čára (drawbox), prstenec pod kulatou kamerou, vlastní obrázek přes obdélník', () => {
  const rect = { x: 100, y: 50, w: 320, h: 180, radius: 0 };
  const line = frameFilters('[a]', '[b]', rect, { width: 4, color: '#ff0000', image: null }, 1080, null, 'f');
  assert.equal(line.label, '[b]');
  assert.match(line.chains[0], /drawbox=x=100:y=50:w=320:h=180:color=0xff0000:t=4\[b\]/);
  const img = frameFilters('[a]', '[b]', rect, { width: 4, color: '#ffffff', image: 'frame.png' }, 1080, 5, 'f');
  assert.match(img.chains.join(';'), /\[5:v\]format=rgba,scale=320:180\[fimg\]/);
  assert.deepEqual(frameFilters('[a]', '[b]', rect, null, 1080, null, 'f'), { chains: [], label: '[a]' });
  const ring = ringFilter({ ...rect, radius: 90 }, { width: 6, color: '#00ff00', image: null }, 1080, 'r');
  assert.ok(ring && ring.x === 94 && ring.y === 44);
  assert.equal(ringFilter(rect, { width: 6, color: '#00ff00', image: null }, 1080, 'r'), null, 'obdélník prstenec nepotřebuje');
  // Obraz v obraze: posun o začátek výběru, přes celý obraz (prohozený) doplní černou a podrží konec.
  assert.match(pipChain({ file: 'p.webm', offsetMs: 500, x: 0, y: 0, w: 0.3 }, 2, '[pv]', { w: 320, h: 180 }, 2), /^\[2:v\]trim=start=1\.500,setpts=\(PTS-STARTPTS\)\/1,scale=320:180,format=rgba\[pv\]$/);
  assert.match(pipChain({ file: 'p.webm', offsetMs: 1000, x: 0, y: 0, w: 0.3 }, 2, '[pb]', { w: 1920, h: 1080 }, 0, 1, true, 5), /tpad=start_duration=1\.000:color=black.*tpad=stop_mode=clone/);
});

test('export na sítě s vrstvami: obraz v obraze a kamera do hotového 9:16, vstupy a délka', () => {
  const plan = socialExportArgs('in.mp4', 'out.mp4', {
    start: 1,
    end: 6,
    target: 'vertical',
    crop: 'center',
    cropPos: 0.1,
    sourceWidth: 1920,
    sourceHeight: 1080,
    sourceFps: 60,
    hasAudio: true,
    watermark: { file: 'wm.png', corner: 'top-left' },
    outro: null,
    camera: { file: 'cam.webm', offsetMs: 0, x: 0.1, y: 0.05, w: 0.5, maxW: 1, shape: 'circle', mirror: true, width: 1280, height: 720, frame: { width: 4, color: '#ffffff', image: null } },
    pip: { file: 'pip.webm', offsetMs: 200, x: 0, y: 0.66, w: 1, maxW: 1, width: 1280, height: 720, frame: null },
  });
  const a = plan.args;
  assert.deepEqual([a[a.indexOf('wm.png') - 1], a.includes('cam.webm'), a.includes('pip.webm')], ['-i', true, true]);
  const graph = a[a.indexOf('-filter_complex') + 1];
  assert.match(graph, /\*0\.1000'/, 'vlastní výřez');
  assert.match(graph, /\[3:v\]trim=start=0\.800,setpts=\(PTS-STARTPTS\)\/1,scale=1080:608,format=rgba\[pipv\]/, 'obraz v obraze přes celou šířku, posun o začátek výběru');
  assert.match(graph, /\[vb\]\[pipv\]overlay=x=0:y=1267/);
  assert.match(graph, /\[2:v\]trim=start=1\.000.*hflip/, 'kamera: posun a zrcadlo');
  assert.match(graph, /crring/, 'prstenec pod kulatou kamerou');
  assert.match(graph, /trim=duration=5\.000\[vlt\]/);
  assert.match(graph, /\[vlt\]\[wm\]overlay/);
  assert.deepEqual(a.slice(a.indexOf('-filter_complex') + 2, a.indexOf('-filter_complex') + 4), ['-map', '[vout]']);
  // Bez vrstev beze změny (vrstvy jsou zapečené ve vstupu).
  const plain = socialExportArgs('in.mp4', 'out.mp4', { start: 0, end: 5, target: 'vertical', crop: 'left', sourceWidth: 1920, sourceHeight: 1080, sourceFps: 30, hasAudio: false });
  assert.ok(!plain.args.join(' ').includes('trim=duration'));
  assert.match(plain.args.join(' '), /\*0'.*\[vout\]/);
});

const FFMPEG = join(process.cwd(), 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
test('export s vrstvami doopravdy: červený obraz v obraze dole přes celou šířku, výřez vlevo', { skip: !existsSync(FFMPEG) && 'ffmpeg-static chybí', timeout: 180000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-layers-'));
  try {
    const run = (args) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', timeout: 120000 });
      assert.equal(r.status, 0, r.stderr);
    };
    // Hra: vlevo modrá, vpravo zelená (výřez vlevo = modrá); obraz v obraze červený.
    run(['-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'color=c=lime:s=640x360:r=30:d=3', '-filter_complex', '[0:v][1:v]hstack', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(dir, 'clip.mp4')]);
    run(['-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=3', '-c:v', 'libvpx', '-b:v', '1M', join(dir, 'pip.webm')]);
    const plan = socialExportArgs(join(dir, 'clip.mp4'), join(dir, 'v.mp4'), {
      start: 0.5,
      end: 2.5,
      target: 'vertical',
      crop: 'left',
      cropPos: 0,
      sourceWidth: 1280,
      sourceHeight: 360,
      sourceFps: 30,
      hasAudio: false,
      pip: { file: join(dir, 'pip.webm'), offsetMs: 0, x: 0, y: 0.7, w: 1, maxW: 1, width: 640, height: 360, frame: null },
    });
    run(plan.args.filter((x, i, arr) => !(x === '-progress' || arr[i - 1] === '-progress' || x === '-nostats' || x === '-y')));
    const pixel = (x, y) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-ss', '1', '-i', join(dir, 'v.mp4'), '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { timeout: 60000 });
      return [...r.stdout].slice(0, 3);
    };
    // 720×1280 (zdroj < 900 px na výšku); obraz v obraze 720×404 od y = 1280 - 404 (0,7 × 1280 by přetekl).
    const game = pixel(360, 300);
    assert.ok(game[2] > 150 && game[1] < 120, `hra vlevo modrá: ${game}`);
    const pip = pixel(360, 1100);
    assert.ok(pip[0] > 150 && pip[1] < 90 && pip[2] < 90, `obraz v obraze červený: ${pip}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('přezdívka: pravidla jako web, náhradní jméno nikdy z e-mailu, e-mail napůl', () => {
  assert.equal(validateUsername('ab'), 'usernameTooShort');
  assert.equal(validateUsername('a'.repeat(21)), 'usernameTooLong');
  assert.equal(validateUsername('dan..x'), 'usernameBadCharacters');
  assert.equal(validateUsername('_dan'), 'usernameBadCharacters');
  assert.equal(validateUsername('dan kine'), 'usernameBadCharacters');
  assert.equal(validateUsername('Admin'), 'usernameReserved');
  assert.equal(validateUsername('dan_123'), null);
  assert.equal(generatedUsername('9F3A-77c2-0000-1111'), 'user_9f3a77c2');
  assert.equal(generatedUsername(''), 'user_kine');
  assert.equal(isGeneratedUsername('user_9f3a77c2'), true);
  assert.equal(isGeneratedUsername('user_dan'), false);
  assert.equal(isGeneratedUsername(null), false);
  assert.equal(maskEmail('someone@example.com'), 's•••@example.com');
  assert.equal(maskEmail('bad'), null);
});
