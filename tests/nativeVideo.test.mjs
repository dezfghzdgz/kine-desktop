import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { displayProbe, encodeProbe, engineVendor, gpuVendors, nativeBlock, nativeModes, nativeSize, parseFirstFrame, recordArgs, segmentArgs, testRecordArgs, wantsNative } from '../dist/esm/nativeVideo.js';

const input = { vendor: 'intel', size: { width: 1920, height: 1080 }, fps: 60, mbps: 20, monitor: 1 };

test('kdy se přímé nahrávání zkouší: automaticky jen Intel + další grafika', () => {
  const laptop = gpuVendors({ gpuDevice: [{ vendorId: 0x8086 }, { vendorId: 0x10de }, { vendorId: 0x1414 }] });
  assert.deepEqual(laptop, ['intel', 'nvidia']);
  assert.equal(wantsNative('auto', laptop), true);
  assert.equal(wantsNative('auto', ['amd']), false);
  assert.equal(wantsNative('auto', ['nvidia']), false);
  assert.equal(wantsNative('direct', ['nvidia']), true);
  assert.equal(wantsNative('classic', laptop), false);
  assert.equal(wantsNative('direct', []), false);
  assert.equal(engineVendor(laptop), 'intel');
  assert.equal(engineVendor(['amd']), 'amd');
  assert.deepEqual(gpuVendors(null), []);
});
test('co umí jen Chromium: vysílání, okno, jiný monitor, kamera v obraze, VP9', () => {
  const s = { clipCamera: false, clipCameraSeparate: false, captureWindow: null, codec: 'auto' };
  const now = { primaryDisplay: true, live: false };
  assert.equal(nativeBlock(s, now), null);
  assert.equal(nativeBlock(s, { ...now, live: true }), 'live');
  assert.equal(nativeBlock(s, { ...now, primaryDisplay: false }), 'display');
  assert.equal(nativeBlock({ ...s, clipCamera: true }, now), 'camera');
  assert.equal(nativeBlock({ ...s, clipCamera: true, clipCameraSeparate: true }, now), null);
  assert.equal(nativeBlock({ ...s, codec: 'vp9' }, now), 'codec');
});
test('rozměr: nezvětšuje, drží poměr stran, sudá čísla', () => {
  assert.deepEqual(nativeSize({ width: 2560, height: 1440 }, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(nativeSize({ width: 1366, height: 768 }, 1080), { width: 1366, height: 768 });
  assert.deepEqual(nativeSize({ width: 2560, height: 1600 }, 1080), { width: 1728, height: 1080 });
  assert.deepEqual(nativeSize({ width: 3440, height: 1440 }, 0), { width: 3440, height: 1440 });
});
test('argumenty: správná grafika, kodér a žádné dotazy na vstup při zkoušce', () => {
  const args = recordArgs(input, ['out']).join(' ');
  assert.match(args, /vendor_id=0x8086/);
  assert.match(args, /gfxcapture=monitor_idx=1:max_framerate=60:width=1920:height=1080/);
  assert.match(args, /h264_qsv/);
  // Bez čísla monitoru gfxcapture skončí ("No capture source specified") a nenahraje se nic (0.43.0).
  for (const a of [args, encodeProbe(input, 'x').join(' '), recordArgs({ ...input, scaler: 'vpp' }, []).join(' ')]) assert.match(a, /gfxcapture=monitor_idx=1:/);
  const vpp = recordArgs({ ...input, scaler: 'vpp' }, []).join(' ');
  assert.ok(!/gfxcapture=[^,]*width/.test(vpp));
  assert.match(vpp, /format=qsv,vpp_qsv=w=1920:h=1080:format=nv12\[v\]/);
  assert.ok(!args.includes('-nostdin'), 'nahrávání se ukončuje písmenem q');
  assert.match(recordArgs({ ...input, vendor: 'nvidia' }, []).join(' '), /0x10de.*h264_nvenc/);
  assert.match(recordArgs({ ...input, vendor: 'amd' }, []).join(' '), /0x1002.*vpp_amf.*h264_amf/);
  assert.ok(encodeProbe(input, 'x').includes('-nostdin') && displayProbe('intel').includes('-nostdin'));
});
test('čas prvního snímku z výpisu ffmpeg', () => {
  assert.equal(parseFirstFrame('1798665269204428.000000'), 1798665269204.428);
  assert.equal(parseFirstFrame('[Parsed_setpts_1 @ 0x55] 1798665269204428.000000'), 1798665269204.428);
  assert.equal(parseFirstFrame('Error 1234'), null);
});
test('skutečný ffmpeg: kousky po 2 s, čas prvního snímku, q dopíše poslední', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-native-'));
  const before = Date.now();
  const child = spawn(ffmpeg, testRecordArgs({ ...input, size: { width: 320, height: 180 }, fps: 30 }, segmentArgs(join(dir, 'l.csv'), join(dir, '%05d.mkv'), 2)));
  let err = '';
  child.stdout.resume();
  child.stderr.on('data', (d) => (err += d));
  await new Promise((r) => setTimeout(r, 5000));
  child.stdin.write('q');
  const code = await new Promise((r) => child.on('close', r));
  const first = err.split('\n').map((l) => parseFirstFrame(l)).find((v) => v !== null);
  const rows = readFileSync(join(dir, 'l.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
  rmSync(dir, { recursive: true, force: true });
  assert.equal(code, 0, err);
  assert.ok(first >= before - 5 && first < before + 3000, `${first} ${before}`);
  assert.ok(rows.length >= 2 && Number(rows[0][1]) === 0 && Math.abs(Number(rows[0][2]) - 2) < 0.15, JSON.stringify(rows));
});
test('pořadí zkoušek: Intel nejdřív úsporný kodér, ostatní grafiky jediná cesta', () => {
  assert.deepEqual(nativeModes('intel').map((m) => `${m.scaler}${m.lowPower ? '+lp' : ''}`), ['capture+lp', 'vpp+lp', 'capture', 'vpp']);
  assert.equal(nativeModes('nvidia').length, 1);
  assert.match(recordArgs({ ...input, lowPower: true }, []).join(' '), /h264_qsv -preset veryfast -low_power 1 /);
  assert.ok(!recordArgs(input, []).includes('-low_power'));
});
