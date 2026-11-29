import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  VOICE_COMMANDS,
  VOICE_MODEL_FILES,
  VOICE_PHRASE_TEXT,
  voiceCommandOf,
  voiceKeywords,
  voiceMuteWindow,
  voiceTuning,
  voiceWallTime,
  isVoiceSensitivity,
} from '../dist/esm/voice.js';
import { clipMuxArgs, micMuteFilter } from '../dist/esm/editPlan.js';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../dist/esm/settingsSchema.js';

const MODEL_DIR = join(process.cwd(), 'build', 'voice');
const WASM_DIR = join(process.cwd(), 'node_modules', 'sherpa-onnx');
const FIXTURE = join(process.cwd(), 'tests', 'fixtures', 'voice-commands.wav');

test('klíčová slova: každý povel má výslovnosti a všechny hlásky zná model', () => {
  const text = voiceKeywords();
  const lines = text.trim().split('\n');
  assert.ok(lines.length >= VOICE_COMMANDS.length * 3);
  for (const id of VOICE_COMMANDS) assert.ok(lines.some((l) => l.endsWith(`@${id}`)), `chybí ${id}`);
  assert.ok(lines.includes('K AY1 N K L IH1 P DH AE1 T @clip'), 'anglické "Kine, clip that"');
  assert.ok(lines.includes('K IH1 N EH1 K L IH1 P DH AE1 T @clip'), 'české "Kine"');
  // Hlásky, které model nezná, by tiše nefungovaly - musí být v tokens.txt.
  const tokens = new Set(readFileSync(join(MODEL_DIR, 'tokens.txt'), 'utf8').split('\n').map((l) => l.split(' ')[0]).filter(Boolean));
  for (const line of lines) {
    const phones = line.split(' @')[0].split(' ');
    for (const p of phones) assert.ok(tokens.has(p), `hláska ${p} (${line}) není v modelu`);
  }
  assert.equal(voiceKeywords(['scene']).trim().split('\n').every((l) => l.endsWith('@scene')), true);
  for (const id of VOICE_COMMANDS) assert.match(VOICE_PHRASE_TEXT[id], /^Kine, /);
});

test('citlivost, výsledek modelu, nastavení', () => {
  assert.ok(voiceTuning('low').maxActivePaths < voiceTuning('normal').maxActivePaths);
  assert.ok(voiceTuning('normal').maxActivePaths < voiceTuning('high').maxActivePaths);
  assert.equal(voiceCommandOf('clip'), 'clip');
  assert.equal(voiceCommandOf(' brb '), 'brb');
  assert.equal(voiceCommandOf('LIGHT_UP'), null);
  assert.equal(voiceCommandOf(undefined), null);
  assert.equal(isVoiceSensitivity('high'), true);
  assert.equal(isVoiceSensitivity('max'), false);
  // Výchozí: vypnuto, normální citlivost, povel se v klipu ztlumí.
  assert.equal(DEFAULT_SETTINGS.voiceCommands, false);
  assert.equal(DEFAULT_SETTINGS.voiceSensitivity, 'normal');
  assert.equal(DEFAULT_SETTINGS.voiceMuteCommand, true);
  const s = sanitizeSettings({ voiceCommands: true, voiceSensitivity: 'loud', voiceMuteCommand: 'yes' });
  assert.equal(s.voiceCommands, true);
  assert.equal(s.voiceSensitivity, 'normal');
  assert.equal(s.voiceMuteCommand, true);
});

test('čas fráze: vzorek -> hodiny počítače; úsek ke ztlumení v klipu', () => {
  const anchors = [
    { sample: 0, wall: 10_000 },
    { sample: 1600, wall: 10_100 },
    { sample: 3200, wall: 10_210 },
  ];
  assert.equal(voiceWallTime(800, anchors), 10_050);
  assert.equal(voiceWallTime(3200 + 1600, anchors), 10_310);
  assert.equal(voiceWallTime(5, []), null);
  // Klip začíná v 100 000 a má 30 s; fráze 128,0-129,2 s -> ztlumit 27,75-29,55 s.
  assert.deepEqual(voiceMuteWindow({ startWall: 128_000, endWall: 129_200 }, 100_000, 30), { from: 27.75, to: 29.55 });
  // Konec za klipem se ořízne, fráze úplně mimo = nic, nesmysl = nic.
  assert.deepEqual(voiceMuteWindow({ startWall: 129_000, endWall: 130_400 }, 100_000, 30), { from: 28.75, to: 30 });
  assert.equal(voiceMuteWindow({ startWall: 140_000, endWall: 141_000 }, 100_000, 30), null);
  assert.equal(voiceMuteWindow({ startWall: 100_000, endWall: 120_000 }, 100_000, 30), null);
  assert.equal(voiceMuteWindow({ startWall: NaN, endWall: 1 }, 100_000, 30), null);
});

test('ztlumení povelu: filtr mikrofonu jen se zadaným úsekem, za posunem', () => {
  assert.equal(micMuteFilter(null), null);
  assert.equal(micMuteFilter({ from: 2, to: 1 }), null);
  assert.equal(micMuteFilter({ from: 1.5, to: 2.75 }), "volume='min(1,max(0,max(1.500-t,t-2.750)/0.06))':eval=frame");
  const base = { videoList: 'v.txt', hasSystemAudio: true, micList: 'm.txt', micOffsetMs: 120, container: 'mp4', output: 'o.mp4', durationSeconds: 30, separateTracks: true };
  const plain = clipMuxArgs(base);
  assert.doesNotMatch(plain.join(' '), /eval=frame/);
  const muted = clipMuxArgs({ ...base, micMute: { from: 27.5, to: 29 } });
  const graph = muted[muted.indexOf('-filter_complex') + 1];
  // Mikrofon: posun (adelay) a pak ztlumení - hra se nemění.
  assert.match(graph, /\[1:a\][^;]*adelay=delays=120:all=1,volume='min\(1,max\(0,max\(27\.500-t,t-29\.000\)\/0\.06\)\)':eval=frame/);
  assert.doesNotMatch(graph.split(';')[0], /eval=frame/);
});

const FFMPEG = join(process.cwd(), 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
test('ztlumení povelu doopravdy: ffmpeg mikrofon v úseku utiší, zbytek nechá', { skip: !existsSync(FFMPEG) && 'ffmpeg-static chybí' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-voice-'));
  try {
    const run = (args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'pipe', timeout: 120000 });
    run(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=4', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', join(dir, 'v.mp4')]);
    run(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4', '-c:a', 'libopus', join(dir, 'm.webm')]);
    // Lomítka dopředu - ffmpeg je bere i na Windows a v ffconcat se nic neescapuje.
    const slash = (p) => p.replace(/\\/g, '/');
    writeFileSync(join(dir, 'v.ffconcat'), `ffconcat version 1.0\nfile '${slash(join(dir, 'v.mp4'))}'\n`);
    writeFileSync(join(dir, 'm.ffconcat'), `ffconcat version 1.0\nfile '${slash(join(dir, 'm.webm'))}'\n`);
    const out = join(dir, 'o.mp4');
    const args = clipMuxArgs({ videoList: join(dir, 'v.ffconcat'), hasSystemAudio: true, micList: join(dir, 'm.ffconcat'), container: 'mp4', output: out, durationSeconds: 4, separateTracks: true, micMute: { from: 1.5, to: 2.5 } });
    execFileSync(FFMPEG, ['-hide_banner', '-y', ...args], { stdio: 'pipe', timeout: 120000 });
    // volumedetect píše do stderr.
    const meanOf = (from, dur, track) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-ss', String(from), '-t', String(dur), '-i', out, '-map', `0:a:${track}`, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000 });
      const m = /mean_volume: (-?[\d.]+|-inf) dB/.exec(r.stderr ?? '');
      return m ? (m[1] === '-inf' ? -Infinity : Number(m[1])) : NaN;
    };
    // Stopa 3 = jen mikrofon: před povelem hraje, v úseku ticho, po něm zase hraje.
    const before = meanOf(0.3, 0.8, 2);
    const during = meanOf(1.75, 0.5, 2);
    const after = meanOf(2.9, 0.8, 2);
    assert.ok(before > -30, `před: ${before} dB`);
    assert.ok(after > -30, `po: ${after} dB`);
    assert.ok(Number.isNaN(during) === false && during < -60, `v úseku má být ticho, je ${during} dB`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Spustí skutečný proces rozpoznávání (dist/main/voiceWorker.js) bez Electronu - parentPort se podstrčí. */
function runWorker(sensitivity = 'normal') {
  const require = createRequire(import.meta.url);
  const listeners = [];
  const out = [];
  process.parentPort = { on: (_ev, cb) => listeners.push(cb), postMessage: (m) => out.push(m) };
  delete require.cache[require.resolve('../dist/main/voiceWorker.js')];
  require('../dist/main/voiceWorker.js');
  const send = (data) => listeners.forEach((cb) => cb({ data }));
  send({ type: 'init', modelDir: MODEL_DIR, wasmDir: WASM_DIR, keywords: voiceKeywords(), tuning: voiceTuning(sensitivity) });
  return { send, out };
}

function readWav16(file) {
  const b = readFileSync(file);
  let o = 12;
  let data = null;
  while (o < b.length) {
    const id = b.toString('ascii', o, o + 4);
    const size = b.readUInt32LE(o + 4);
    if (id === 'data') data = b.subarray(o + 8, o + 8 + size);
    o += 8 + size + (size % 2);
  }
  const s = new Float32Array(data.length / 2);
  for (let i = 0; i < s.length; i++) s[i] = data.readInt16LE(i * 2) / 32768;
  return s;
}

const haveModel = existsSync(join(WASM_DIR, 'sherpa-onnx-wasm-nodejs.wasm')) && Object.values(VOICE_MODEL_FILES).every((f) => existsSync(join(MODEL_DIR, f)));
test('rozpoznávání doopravdy: "Kine, clip that / next scene / be right back" ano, hovor bez povelu ne', { skip: !haveModel && 'model nebo sherpa-onnx chybí', timeout: 120000 }, () => {
  const { send, out } = runWorker('normal');
  assert.equal(out[0]?.type, 'ready', JSON.stringify(out[0]));
  // Nahrávka: "Behind you…" 0,8 s, "Kine, clip that" 2,61-3,74 s, "Can you clip that for me?" 5,04 s,
  // "Kine, next scene" 6,89-7,81 s, "Kine, be right back" 9,11-10,05 s (syntetické hlasy).
  const samples = readWav16(FIXTURE);
  const t0 = 5_000_000;
  for (let off = 0; off < samples.length; off += 1600) send({ type: 'audio', samples: samples.slice(off, off + 1600), wall: t0 + (off / 16000) * 1000 });
  const hits = out.filter((m) => m.type === 'hit');
  assert.deepEqual(hits.map((h) => h.id), ['clip', 'scene', 'brb'], JSON.stringify(out));
  const expected = { clip: [2610, 3740], scene: [6890, 7810], brb: [9110, 10050] };
  for (const h of hits) {
    const [from, to] = expected[h.id];
    assert.ok(Math.abs(h.startWall - t0 - from) < 450, `${h.id}: začátek ${h.startWall - t0} ms (má být ~${from})`);
    assert.ok(Math.abs(h.endWall - t0 - to) < 450, `${h.id}: konec ${h.endWall - t0} ms (má být ~${to})`);
  }
  // Ticho: nic.
  for (let i = 0; i < 30; i++) send({ type: 'audio', samples: new Float32Array(1600), wall: t0 + 20_000 + i * 100 });
  assert.equal(out.filter((m) => m.type === 'hit').length, 3);
});
