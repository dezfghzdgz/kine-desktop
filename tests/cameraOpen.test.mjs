import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraFallbackWorthIt, fallbackOrder, openCamera, setCameraFallback } from '../dist/esm/cameraOpen.js';

const err = (name) => Object.assign(new Error(name), { name });
const devices = [
  { deviceId: 'default', kind: 'videoinput' },
  { deviceId: 'web', kind: 'videoinput' },
  { deviceId: 'mic', kind: 'audioinput' },
  { deviceId: 'virt', kind: 'videoinput' },
  { deviceId: 'virt', kind: 'videoinput' },
];

test('náhradní kamera má smysl jen u obsazené / chybějící, ne u zakázané', () => {
  assert.equal(cameraFallbackWorthIt(err('NotReadableError')), true);
  assert.equal(cameraFallbackWorthIt(err('NotFoundError')), true);
  assert.equal(cameraFallbackWorthIt(err('NotAllowedError')), false);
});

test('pořadí náhradních kamer: jen kamery, bez té, co selhala, bez opakování', () => {
  assert.deepEqual(fallbackOrder(devices, 'web'), ['virt']);
  assert.deepEqual(fallbackOrder(devices, ''), ['web', 'virt']);
});

function fakeMedia(busy) {
  const tried = [];
  // Node má vlastní navigator jen ke čtení - podstrčit jde jen přes defineProperty.
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {
    mediaDevices: {
      enumerateDevices: async () => devices,
      getUserMedia: async (c) => {
        const id = c.video.deviceId?.exact ?? '';
        tried.push(id);
        if (busy.includes(id)) throw err('NotReadableError');
        return { id };
      },
    },
  } });
  return tried;
}

test('obsazená kamera: vezme se další (virtuální); s vypnutou pojistkou zůstane chyba', async () => {
  setCameraFallback(true);
  let tried = fakeMedia(['web']);
  assert.deepEqual(await openCamera('web'), { id: 'virt' });
  assert.deepEqual(tried, ['web', 'virt']);
  setCameraFallback(false);
  tried = fakeMedia(['web']);
  await assert.rejects(() => openCamera('web'), { name: 'NotReadableError' });
  assert.deepEqual(tried, ['web']);
  setCameraFallback(true);
  tried = fakeMedia(['web', 'virt']);
  await assert.rejects(() => openCamera('web'), { name: 'NotReadableError' });
});

test('volná kamera se otevře rovnou, nic dalšího se nezkouší', async () => {
  setCameraFallback(true);
  const tried = fakeMedia([]);
  assert.deepEqual(await openCamera('web'), { id: 'web' });
  assert.deepEqual(tried, ['web']);
});
