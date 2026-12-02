import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tusUpload, tusOffset, tusChunkSize, TusAborted, TusError, TUS_MIN_CHUNK, TUS_MAX_CHUNK } from '../dist/esm/tus.js';

/** Napodobenina serveru Cloudflare: drží offset a umí "spadnout" na zavolání. */
function fakeServer({ failPatches = 0 } = {}) {
  const state = { offset: 0, received: [], patches: 0, heads: 0, fails: failPatches };
  const fetchImpl = async (url, init = {}) => {
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (init.method === 'HEAD') {
      state.heads += 1;
      return new Response(null, { status: 200, headers: { 'Upload-Offset': String(state.offset) } });
    }
    if (init.method === 'PATCH') {
      state.patches += 1;
      if (state.fails > 0) {
        state.fails -= 1;
        return new Response('nope', { status: 503 });
      }
      const declared = Number(init.headers['Upload-Offset']);
      if (declared !== state.offset) return new Response('conflict', { status: 409 });
      const body = init.body;
      state.received.push(body.length);
      state.offset += body.length;
      return new Response(null, { status: 204, headers: { 'Upload-Offset': String(state.offset) } });
    }
    throw new Error('unexpected ' + init.method);
  };
  return { state, fetchImpl };
}

const data = new Uint8Array(25).map((_, i) => i);
const read = async (offset, length) => data.subarray(offset, offset + length);

test('nahrání po kusech s hlášením průběhu', async () => {
  const { state, fetchImpl } = fakeServer();
  const progress = [];
  await tusUpload({ url: 'http://x/u', size: 25, read, chunkSize: 10, fetchImpl, onProgress: (n) => progress.push(n), sleep: async () => {} });
  assert.deepEqual(state.received, [10, 10, 5]);
  assert.deepEqual(progress, [0, 10, 20, 25]);
});

test('výpadek serveru: zopakuje kus, zeptá se HEADem, dokončí', async () => {
  const { state, fetchImpl } = fakeServer({ failPatches: 2 });
  await tusUpload({ url: 'http://x/u', size: 25, read, chunkSize: 10, fetchImpl, sleep: async () => {} });
  assert.equal(state.offset, 25);
  assert.ok(state.heads >= 1);
});

test('přerušení hodí TusAborted a navázání pokračuje od offsetu serveru', async () => {
  const { state, fetchImpl } = fakeServer();
  const controller = new AbortController();
  let sent = 0;
  const readAbort = async (offset, length) => {
    sent += 1;
    if (sent === 2) controller.abort();
    return data.subarray(offset, offset + length);
  };
  await assert.rejects(
    tusUpload({ url: 'http://x/u', size: 25, read: readAbort, chunkSize: 10, fetchImpl, signal: controller.signal, sleep: async () => {} }),
    (e) => e instanceof TusAborted
  );
  assert.equal(state.offset, 10);
  // Navázání: klient si myslí 5, server má 10 - věří se serveru.
  await tusUpload({ url: 'http://x/u', size: 25, read, offset: 5, chunkSize: 10, fetchImpl, sleep: async () => {} });
  assert.equal(state.offset, 25);
  assert.deepEqual(state.received, [10, 10, 5]);
  assert.equal(await tusOffset('http://x/u', fetchImpl), 25);
});

test('velikost kusu: jedna na celé nahrávání, podle velikosti souboru a pravidel Cloudflare', () => {
  const MiB = 1024 * 1024;
  assert.equal(tusChunkSize(5 * MiB), TUS_MIN_CHUNK);
  assert.equal(tusChunkSize(75 * MiB), TUS_MIN_CHUNK, 'klip 75 MB: kusy po 8 MiB');
  assert.equal(tusChunkSize(500 * MiB), Math.ceil((500 * MiB) / 24 / (256 * 1024)) * 256 * 1024);
  assert.equal(tusChunkSize(10 * 1024 * MiB), TUS_MAX_CHUNK);
  assert.equal(tusChunkSize(0), TUS_MIN_CHUNK);
  for (const size of [1, 9 * MiB, 123456789, 2 * 1024 * MiB]) {
    const n = tusChunkSize(size);
    assert.equal(n % (256 * 1024), 0);
    assert.ok(n >= 5 * MiB && n <= 200 * MiB);
  }
});

/**
 * Jako Cloudflare: kusy musí mít všechny stejnou velikost (kromě posledního), jinak 400
 * a nahrávání je rozbité (HEAD pak 400) - přesně to dřív končilo "HEAD 400".
 * loseFinalResponse: poslední kus Cloudflare uloží, ale odpověď se ztratí (síť);
 * dokončené nahrávání pak na HEAD odpovídá 400.
 */
function cloudflareLike({ loseFinalResponse = false } = {}) {
  const state = { offset: 0, size: 0, chunk: 0, broken: false, done: false, sizes: [] };
  const fetchImpl = async (url, init = {}) => {
    if (init.method === 'HEAD') {
      if (state.broken || state.done) return new Response(null, { status: 400 });
      return new Response(null, { status: 200, headers: { 'Upload-Offset': String(state.offset) } });
    }
    const len = init.body.length;
    const last = state.offset + len >= state.size;
    if (state.broken || state.done) return new Response('upload broken', { status: 400 });
    if (!last && state.chunk && len !== state.chunk) {
      state.broken = true;
      return new Response('Chunk sizes must be consistent', { status: 400 });
    }
    if (!state.chunk) state.chunk = len;
    state.sizes.push(len);
    state.offset += len;
    if (state.offset >= state.size) {
      state.done = true;
      if (loseFinalResponse) throw new TypeError('fetch failed');
    }
    return new Response(null, { status: 204, headers: { 'Upload-Offset': String(state.offset) } });
  };
  return { state, fetchImpl };
}

test('stejné kusy po celou dobu - i po výpadku sítě (Cloudflare jiné odmítne)', async () => {
  const MiB = 1024 * 1024;
  const size = 40 * MiB + 123;
  const big = new Uint8Array(size);
  const readBig = async (offset, length) => big.subarray(offset, offset + length);
  const { state, fetchImpl } = cloudflareLike();
  state.size = size;
  let failOnce = true;
  const flaky = async (url, init) => {
    // Jeden výpadek uprostřed: dřív se po něm kus zmenšil a Cloudflare zbytek odmítl.
    if (init.method === 'PATCH' && state.offset >= 16 * MiB && failOnce) {
      failOnce = false;
      throw new TypeError('fetch failed');
    }
    return fetchImpl(url, init);
  };
  await tusUpload({ url: 'http://x/u', size, read: readBig, fetchImpl: flaky, sleep: async () => {} });
  assert.equal(state.broken, false);
  assert.equal(state.offset, size);
  assert.ok(state.sizes.slice(0, -1).every((n) => n === state.sizes[0]), `velikosti ${state.sizes}`);
});

test('ztracená odpověď na poslední kus: HEAD 400 se hlásí jako "asi hotové" (ne rozbité)', async () => {
  const { state, fetchImpl } = cloudflareLike({ loseFinalResponse: true });
  state.size = 25;
  await assert.rejects(
    tusUpload({ url: 'http://x/u', size: 25, read, chunkSize: 10, fetchImpl, sleep: async () => {} }),
    (e) => e instanceof TusError && e.status === 400 && e.maybeComplete === true
  );
  assert.equal(state.done, true);
  // Navázání na už celé nahrání (pauza těsně po konci): taky "asi hotové".
  await assert.rejects(
    tusUpload({ url: 'http://x/u', size: 25, read, offset: 25, chunkSize: 10, fetchImpl, sleep: async () => {} }),
    (e) => e instanceof TusError && e.maybeComplete === true
  );
});

test('prošlý odkaz uprostřed: HEAD 400 bez "asi hotové"; stejný kus odmítnutý pořád = chyba, ne smyčka', async () => {
  const { state, fetchImpl } = cloudflareLike();
  state.size = 25;
  state.broken = true;
  await assert.rejects(
    tusUpload({ url: 'http://x/u', size: 25, read, offset: 10, chunkSize: 10, fetchImpl, sleep: async () => {} }),
    (e) => e instanceof TusError && e.status === 400 && e.maybeComplete === false
  );
  // Server bere HEAD, ale kus pořád odmítá (400) - po třech pokusech chyba s textem od Cloudflare.
  let patches = 0;
  const stubborn = async (url, init) => {
    if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Upload-Offset': '0' } });
    patches += 1;
    return new Response('Decoding Error', { status: 400 });
  };
  await assert.rejects(
    tusUpload({ url: 'http://x/u', size: 25, read, chunkSize: 10, fetchImpl: stubborn, sleep: async () => {} }),
    (e) => e instanceof TusError && e.status === 400 && /Decoding Error/.test(e.message)
  );
  assert.equal(patches, 3);
});
