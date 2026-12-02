import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Uploader, uploadLane, UPLOAD_ERROR_LINK } from '../dist/esm/uploader.js';
import { ClipLibrary } from '../dist/esm/clips.js';
import { createKineApi } from '../dist/esm/kineApi.js';

/**
 * Napodobenina Kine + Cloudflare tus na jednom lokálním serveru:
 *   POST /api/videos/create-upload-url -> { mode: 'tus', uploadURL, videoId }
 *   PATCH/HEAD /tus/<id>               -> ukládá bajty
 *   POST /api/videos/confirm           -> { video: { id } }
 */
function startMockServer() {
  const uploads = new Map();
  const confirmed = [];
  const statusCalls = [];
  const canceled = [];
  let slowPatch = false;
  let processingLeft = 0;
  // Zaseknuté nahrávání: PATCH souboru téhle velikosti visí, dokud ho appka nepřeruší.
  let hangIfSize = null;
  // Cloudflare kus odmítne (403) - nahrávání skončí chybou.
  let failPatch = false;
  // Odkazy, které u Cloudflare vypršely (platí 30 min): HEAD i PATCH vrací 400.
  const expired = new Set();
  // Odpověď na poslední kus se ztratí (spojení spadne) a odkaz pak hlásí 400 - soubor ale Cloudflare má celý.
  let loseFinal = false;
  const stateCalls = [];
  const invites = [];
  async function handle(req, res) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/videos/create-upload-url') {
      if (req.headers.authorization !== 'Bearer token-123') { res.writeHead(401); return res.end('{"error":"nope"}'); }
      const id = 'cf' + (uploads.size + 1);
      uploads.set(id, { size: JSON.parse(body.toString()).fileSize, data: Buffer.alloc(0) });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ mode: 'tus', uploadURL: `http://127.0.0.1:${server.address().port}/tus/${id}`, videoId: id }));
    }
    if (url.pathname.startsWith('/tus/')) {
      if (expired.has(url.pathname.slice(5))) { res.writeHead(400); return res.end(); }
      const up = uploads.get(url.pathname.slice(5));
      if (!up) { res.writeHead(404); return res.end(); }
      if (req.method === 'HEAD') { res.writeHead(200, { 'Upload-Offset': String(up.data.length) }); return res.end(); }
      if (req.method === 'PATCH') {
        if (failPatch) { res.writeHead(403); return res.end(); }
        if (hangIfSize !== null && up.size === hangIfSize) {
          await new Promise((r) => { req.on('close', r); res.on('close', r); });
          return;
        }
        if (slowPatch) await new Promise((r) => setTimeout(r, 300));
        if (Number(req.headers['upload-offset']) !== up.data.length) { res.writeHead(409); return res.end(); }
        up.data = Buffer.concat([up.data, body]);
        if (loseFinal && up.data.length >= up.size) {
          expired.add(url.pathname.slice(5));
          req.socket.destroy();
          return;
        }
        res.writeHead(204, { 'Upload-Offset': String(up.data.length) });
        return res.end();
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/videos/confirm') {
      const meta = JSON.parse(body.toString());
      confirmed.push(meta);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ video: { id: 'video-' + confirmed.length } }));
    }
    if (req.method === 'POST' && url.pathname === '/api/videos/collab-invite') {
      const b = JSON.parse(body.toString());
      invites.push(b);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ invited: ['kamos'], failed: b.collaboratorIds.length > 1 ? [{ username: 'cizi', reason: 'neodebíráte se vzájemně' }] : [] }));
    }
    if (req.method === 'POST' && url.pathname === '/api/videos/upload-state') {
      const id = JSON.parse(body.toString()).cloudflareVideoId;
      stateCalls.push(id);
      const up = uploads.get(id);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ state: !up ? 'missing' : up.data.length >= up.size ? 'uploaded' : 'pending' }));
    }
    if (req.method === 'POST' && url.pathname === '/api/videos/cancel-upload') {
      canceled.push(JSON.parse(body.toString()).cloudflareVideoId);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    }
    // Stav zpracování: napodobenina Kine odpoví "processing" tolikrát, kolik je v processingLeft, pak "ready".
    if (req.method === 'POST' && url.pathname === '/api/videos/status') {
      statusCalls.push(JSON.parse(body.toString()).videoId);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (processingLeft > 0) {
        processingLeft -= 1;
        // Novější Kine posílá i průběh zpracování u Cloudflare.
        return res.end(JSON.stringify({ status: 'processing', percent: 40 + processingLeft }));
      }
      return res.end(JSON.stringify({ status: 'ready' }));
    }
    res.writeHead(404);
    res.end();
  }
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      // Appka nahrávání přerušila (hra se rozjela - pozastavení): spojení je pryč, napodobenina to tiše přejde.
      // Dřív to v testu vyhodilo "aborted" (ECONNRESET) a test občas spadl podle toho, kdy přerušení přišlo.
      try {
        if (!res.headersSent) res.writeHead(499);
        res.end();
      } catch {
        // spojení už není
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        server, uploads, confirmed, statusCalls, canceled, stateCalls, invites,
        loseFinal: (v) => (loseFinal = v),
        setSlow: (v) => (slowPatch = v), setProcessing: (n) => (processingLeft = n),
        hangIfSize: (n) => (hangIfSize = n), failPatch: (v) => (failPatch = v), expire: (id) => expired.add(id),
        port: server.address().port,
      })
    )
  );
}

function makeLibrary(withClip) {
  const dir = mkdtempSync(join(tmpdir(), 'kine-lib-'));
  const library = new ClipLibrary(dir);
  library.load();
  const file = join(dir, 'clip.mp4');
  writeFileSync(file, Buffer.alloc(withClip, 7));
  const clip = {
    id: 'c1', file, thumb: null, title: 'Můj klip', game: 'Counter-Strike 2', createdAt: new Date().toISOString(),
    durationSeconds: 30, sizeBytes: withClip, width: 1920, height: 1080, sessionId: 's1', upload: null,
  };
  library.add(clip);
  return { library, clip };
}

const settings = { visibility: 'private', videoLanguage: 'cs', uploadCategory: 'catGaming', uploadHashtags: '', uploadThumbnail: false };
/** Čekání na zpracování v testech: hned a jen dvakrát (ostrý rozvrh by držel proces desítky minut). */
const fast = () => [20, 20, 20, 20];

test('klip se nahraje po kusech, potvrdí u Kine a dostane odkaz', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(3 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const events = [];
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: fast });
  uploader.on((e) => events.push(e));
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));

  uploader.enqueue([{ clipId: 'c1', visibility: 'public', title: 'Ace na Mirage' }]);
  const result = await done;

  assert.equal(result.url, `http://127.0.0.1:${mock.port}/watch/video-1`);
  assert.equal(mock.uploads.get('cf1').data.length, 3 * 1024 * 1024);
  assert.equal(mock.confirmed.length, 1);
  assert.equal(mock.confirmed[0].title, 'Ace na Mirage');
  assert.equal(mock.confirmed[0].visibility, 'public');
  assert.equal(mock.confirmed[0].category, 'catGaming');
  assert.deepEqual(mock.confirmed[0].hashtags, ['klip', 'counterstrike2']);
  assert.equal(library.get('c1').upload.state, 'done');
  // Hned po nahrání Kine video teprve zpracovává - klip to ví; jak se Kine ozve "ready", přijde událost.
  assert.equal(library.get('c1').upload.ready, false);
  const ready = await new Promise((resolve) => uploader.on((e) => e.type === 'ready' && resolve(e)));
  assert.equal(ready.clip.id, 'c1');
  assert.equal(library.get('c1').upload.ready, true);
  assert.ok(mock.statusCalls.includes('video-1'));
  uploader.stopWaiting();
  mock.server.close();
});

test('když se rozjede hra, nahrávání se pozastaví a po hře naváže od offsetu', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(6 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  let gameRunning = false;
  const uploader = new Uploader({ library, api, blocked: () => (gameRunning ? 'game' : null), settings: () => settings, log: () => {}, readySchedule: fast });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));

  mock.setSlow(true);
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  // Nechat odejít první kus (8 MiB kusy > soubor, takže se pošle celý najednou -
  // proto zmenšíme: přerušíme hned, jak nahrávání začne).
  await new Promise((r) => setTimeout(r, 100));
  gameRunning = true;
  uploader.kick();
  await new Promise((r) => setTimeout(r, 500));
  const paused = library.get('c1').upload;
  assert.equal(paused.state, 'paused');
  assert.equal(paused.reason, 'game');
  assert.equal(mock.confirmed.length, 0);

  mock.setSlow(false);
  gameRunning = false;
  uploader.kick();
  const result = await done;
  assert.equal(mock.uploads.size >= 1, true);
  assert.equal(mock.confirmed.length, 1);
  assert.ok(result.url.includes('/watch/'));
  uploader.stopWaiting();
  mock.server.close();
});

test('během hraní: samo se nenahrává, ale "nahrát hned" (hráč klikl Nahrát) jede hned a hra ho nepřeruší', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(2 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  let blocked = 'game';
  const uploader = new Uploader({ library, api, blocked: () => blocked, settings: () => settings, log: () => {}, readySchedule: fast });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));

  // Automaticky (po klipu): čeká, až hráč dohraje.
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(library.get('c1').upload.state, 'paused');
  assert.equal(library.get('c1').upload.reason, 'game');
  assert.equal(uploader.isPausedByGame(), true);
  assert.equal(mock.uploads.size, 0);

  // Hráč klikne "Nahrát hned": jede, i když hra pořád běží; kick() kvůli hře ho nepřeruší.
  mock.setSlow(true);
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }], { now: true });
  assert.equal(uploader.isForced('c1'), true);
  assert.equal(uploader.isPausedByGame(), false);
  await new Promise((r) => setTimeout(r, 150));
  uploader.kick();
  mock.setSlow(false);
  const result = await done;
  assert.ok(result.url.includes('/watch/'));
  assert.equal(mock.confirmed.length, 1);
  assert.equal(library.get('c1').upload.state, 'done');
  assert.equal(uploader.isForced('c1'), false);
  uploader.stopWaiting();
  mock.server.close();
});

test('"nahrát hned" bez připojení: počká na připojení (výjimka je jen pro hru)', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  let blocked = 'offline';
  const uploader = new Uploader({ library, api, blocked: () => blocked, settings: () => settings, log: () => {}, readySchedule: fast });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }], { now: true });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(library.get('c1').upload.state, 'paused');
  assert.equal(library.get('c1').upload.reason, 'offline');
  assert.equal(mock.uploads.size, 0);
  blocked = null;
  uploader.kick();
  await done;
  assert.equal(mock.confirmed.length, 1);
  uploader.stopWaiting();
  mock.server.close();
});

test('bez přihlášení skončí klip s chybou, ne zaseknutý', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => null });
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {} });
  const failed = new Promise((resolve) => uploader.on((e) => e.type === 'error' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  const e = await failed;
  // Kód místo české hlášky serveru - okno i okénko ho ukážou přeložený (uploadErrorLogin).
  assert.equal(e.message, 'login-required');
  assert.equal(library.get('c1').upload.state, 'error');
  assert.equal(library.get('c1').upload.message, 'login-required');
  assert.equal(uploader.pending(), 0);
  mock.server.close();
});

test('nastavení nahrání se pošle na Kine (popis, hashtagy, kategorie, viditelnost pro odběratele) a náhled jde do Kine', async () => {
  const mock = await startMockServer();
  const { library, clip } = makeLibrary(1024);
  const thumbFile = clip.file + '.jpg';
  writeFileSync(thumbFile, Buffer.alloc(10, 1));
  library.update('c1', { thumb: thumbFile });
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const thumbs = [];
  const uploader = new Uploader({
    library,
    api,
    blocked: () => null,
    settings: () => ({ ...settings, uploadHashtags: 'kine cz', uploadCategory: 'catMusic', uploadThumbnail: true }),
    log: () => {},
    readySchedule: fast,
    uploadThumbnail: async (videoId, file) => void thumbs.push({ videoId, file }),
  });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([
    {
      clipId: 'c1',
      visibility: 'subscribers',
      title: 'Clutch',
      description: 'Můj popis',
      hashtags: ['clutch', 'cs2'],
      category: 'catEntertainment',
      language: 'en',
      madeForKids: false,
      hasPaidPromotion: true,
      isAiGenerated: false,
    },
  ]);
  await done;
  const meta = mock.confirmed[0];
  assert.equal(meta.title, 'Clutch');
  assert.equal(meta.description, 'Můj popis');
  assert.deepEqual(meta.hashtags, ['clutch', 'cs2']);
  assert.equal(meta.category, 'catEntertainment');
  assert.equal(meta.language, 'en');
  assert.equal(meta.visibility, 'subscribers');
  assert.equal(meta.hasPaidPromotion, true);
  assert.equal(meta.madeForKids, false);
  // Náhled z appky šel na Kine k právě vytvořenému videu.
  assert.deepEqual(thumbs, [{ videoId: 'video-1', file: thumbFile }]);
  // Nastavení se uložilo ke klipu (přežije restart) a název se přepsal.
  assert.equal(library.get('c1').uploadOptions.category, 'catEntertainment');
  assert.equal(library.get('c1').title, 'Clutch');
  uploader.stopWaiting();
  mock.server.close();
});

test('bez vlastního nastavení jdou výchozí hodnoty: hashtagy z nastavení, kategorie z nastavení, popis z appky', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const uploader = new Uploader({
    library,
    api,
    blocked: () => null,
    settings: () => ({ ...settings, uploadHashtags: '#Kine, cz klip', uploadCategory: 'catMusic' }),
    log: () => {},
    readySchedule: fast,
    describe: (c) => `Popis pro ${c.game}`,
  });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'public' }]);
  await done;
  const meta = mock.confirmed[0];
  assert.deepEqual(meta.hashtags, ['klip', 'counterstrike2', 'kine', 'cz']);
  assert.equal(meta.category, 'catMusic');
  assert.equal(meta.description, 'Popis pro Counter-Strike 2');
  assert.equal(meta.visibility, 'public');
  // Bez značek žádné kapitoly.
  assert.deepEqual(meta.chapters, []);
  uploader.stopWaiting();
  mock.server.close();
});

test('momenty nahrávky jdou na Kine jako kapitoly videa', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const chapters = [
    { time: 0, title: 'Začátek' },
    { time: 95, title: 'Triple kill' },
  ];
  const uploader = new Uploader({
    library,
    api,
    blocked: () => null,
    settings: () => settings,
    log: () => {},
    readySchedule: fast,
    chapters: () => chapters,
  });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'public' }]);
  await done;
  assert.deepEqual(mock.confirmed[0].chapters, chapters);
  uploader.stopWaiting();
  mock.server.close();
});

test('čekání na zpracování: "processing" se zkouší dál, po restartu appky se naváže z knihovny', async () => {
  const mock = await startMockServer();
  mock.setProcessing(2);
  const { library } = makeLibrary(1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: () => [20, 20, 20, 20, 20, 20] });
  const ready = new Promise((resolve) => uploader.on((e) => e.type === 'ready' && resolve(e)));
  // Průběh zpracování z Kine se zapíše ke klipu (karta ukáže "… 41 %").
  const seenPercent = [];
  library.onChange(() => {
    const u = library.get('c1')?.upload;
    if (u?.state === 'done' && u.ready === false && typeof u.processing === 'number') seenPercent.push(u.processing);
  });
  uploader.enqueue([{ clipId: 'c1', visibility: 'public' }]);
  await ready;
  // Dvakrát "processing", potřetí "ready".
  assert.equal(mock.statusCalls.length, 3);
  assert.equal(library.get('c1').upload.ready, true);
  assert.deepEqual([...new Set(seenPercent)], [41, 40]);
  assert.equal(library.get('c1').upload.processing, undefined, 'po zpracování se průběh nedrží');
  uploader.stopWaiting();

  // Restart: klip nahraný, ale Kine ho ještě nezpracovala - nový uploader se ptá dál.
  library.setUpload('c1', { state: 'done', videoId: 'video-1', url: 'http://x/watch/video-1', ready: false });
  const again = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: () => [20, 20] });
  const ready2 = new Promise((resolve) => again.on((e) => e.type === 'ready' && resolve(e)));
  again.restoreFromLibrary();
  await ready2;
  assert.equal(library.get('c1').upload.ready, true);
  again.stopWaiting();
  mock.server.close();
});

test('klip s víc zvukovými stopami: nahraje se připravená kopie (jen smíchaný zvuk) a po nahrání se uklidí', async () => {
  const mock = await startMockServer();
  const { library, clip } = makeLibrary(2048);
  library.update('c1', { audioTracks: ['mix', 'game', 'mic'] });
  const copy = clip.file + '.upload.mp4';
  writeFileSync(copy, Buffer.alloc(1500, 3));
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const prepared = [];
  const released = [];
  const uploader = new Uploader({
    library,
    api,
    blocked: () => null,
    settings: () => settings,
    log: () => {},
    readySchedule: fast,
    prepareFile: async (c) => {
      prepared.push(c.audioTracks);
      return { file: copy, fresh: true };
    },
    releaseFile: (c) => released.push(c.id),
  });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  await done;
  assert.deepEqual(prepared, [['mix', 'game', 'mic']]);
  // Na Kine odešla kopie (1500 B), ne původní soubor se třemi stopami (2048 B).
  assert.equal(mock.uploads.get('cf1').data.length, 1500);
  assert.equal(mock.uploads.get('cf1').data[0], 3);
  assert.deepEqual(released, ['c1']);
  uploader.stopWaiting();
  mock.server.close();
});

test('nová kopie k nahrání = rozjeté nahrávání jiné kopie se nenaváže, začne se znovu', async () => {
  const mock = await startMockServer();
  const { library, clip } = makeLibrary(4096);
  const copy = clip.file + '.upload.mp4';
  writeFileSync(copy, Buffer.alloc(3000, 5));
  // Z minula: pozastavené nahrávání na 50 % s adresou, která už neplatí.
  library.setUpload('c1', { state: 'paused', percent: 50, reason: 'game', tusUrl: `http://127.0.0.1:${mock.port}/tus/stare`, videoId: 'stare' });
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const uploader = new Uploader({
    library,
    api,
    blocked: () => null,
    settings: () => settings,
    log: () => {},
    readySchedule: fast,
    prepareFile: async () => ({ file: copy, fresh: true }),
  });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.restoreFromLibrary();
  await done;
  assert.equal(mock.uploads.get('cf1').data.length, 3000);
  assert.equal(library.get('c1').upload.state, 'done');
  uploader.stopWaiting();
  mock.server.close();
});

test('náhled přenosu: JPEG jde na Kine jako tělo s přihlášením; nastavení vrací adresu náhledu', async () => {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    seen.push({ method: req.method, path: req.url, type: req.headers['content-type'], auth: req.headers.authorization, size: body.length, head: [...body.subarray(0, 3)] });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/live/thumbnail' && req.method === 'POST') {
      // druhé nahrání: rozbitá / podvržená odpověď s adresou mimo https
      const url = seen.filter((x) => x.method === 'POST').length > 1 ? 'file://evil/share/x.jpg' : 'https://x.supabase.co/storage/v1/object/public/thumbnails/live/u/0f8fad5b-d9cb-469f-a165-70867728950e.jpg';
      return res.end(JSON.stringify({ thumbnailUrl: url }));
    }
    if (req.url === '/api/live/thumbnail' && req.method === 'DELETE') return res.end(JSON.stringify({ thumbnailUrl: null }));
    if (req.url === '/api/live/me') {
      return res.end(JSON.stringify({ configured: true, migrated: true, input: null, stream: { ownerId: 'u', title: 'T', description: '', category: null, thumbnailUrl: 'javascript:alert(1)' } }));
    }
    res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${server.address().port}`, getToken: async () => 'token-123' });
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const saved = await api.liveSetThumbnail(jpeg);
  assert.equal(saved.thumbnailUrl, 'https://x.supabase.co/storage/v1/object/public/thumbnails/live/u/0f8fad5b-d9cb-469f-a165-70867728950e.jpg');
  assert.deepEqual(seen[0], { method: 'POST', path: '/api/live/thumbnail', type: 'image/jpeg', auth: 'Bearer token-123', size: 8, head: [0xff, 0xd8, 0xff] });
  await api.liveRemoveThumbnail();
  assert.equal(seen[1].method, 'DELETE');
  // adresa mimo https se do okna appky nedostane ani z odpovědi na nahrání
  assert.equal((await api.liveSetThumbnail(jpeg)).thumbnailUrl, null);
  // Jen https adresa - nic jiného se do okna appky nedostane.
  const setup = await api.liveSetup();
  assert.equal(setup.stream.thumbnailUrl, null);
  server.close();
});

test('Zahodit záznam: podle id, nebo okno vysílání + hodiny appky (server si okno posune na svůj čas)', async () => {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    seen.push({ path: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (body.videoUid) return res.end(JSON.stringify({ uid: body.videoUid, uids: [body.videoUid], discarded: true }));
    res.end(JSON.stringify({ uid: 'a1', uids: ['a1', 'b2'], discarded: true }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${server.address().port}`, getToken: async () => 'token-123' });
  assert.deepEqual(await api.liveRecordingDiscard('rec123'), { uid: 'rec123', uids: ['rec123'] });
  assert.deepEqual(seen[0], { path: '/api/live/recordings/discard', body: { videoUid: 'rec123' } });
  const before = Date.now();
  assert.deepEqual(await api.liveRecordingDiscard({ since: 1000.4, until: 5000.6 }), { uid: 'a1', uids: ['a1', 'b2'] });
  const sent = seen[1].body;
  assert.equal(sent.since, 1000);
  assert.equal(sent.until, 5001);
  assert.ok(typeof sent.clientNow === 'number' && sent.clientNow >= before && sent.clientNow <= Date.now(), JSON.stringify(sent));
  assert.equal(sent.videoUid, undefined);
  server.close();
});

test('hlášení vysílání: Kine řekne, jestli je přenos živě, co viděl Cloudflare a jestli ho skryla kontrola obsahu', async () => {
  let reply = { ok: true, confirmed: true, viewers: 2, recordingUid: 'abc123', live: true, cloudflare: { lifecycle: true, listed: false, hls: null }, hidden: 'moderation' };
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      // tělo nepotřebujeme
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${server.address().port}`, getToken: async () => 'token-123' });
  const a = await api.liveSignal('ping');
  assert.equal(a.live, true);
  assert.equal(a.hidden, true);
  assert.deepEqual(a.cloudflare, { lifecycle: true, listed: false, hls: null });
  reply = { ok: true, confirmed: true, viewers: 2, live: true, hidden: null };
  const b = await api.liveSignal('ping');
  assert.equal(b.hidden, false);
  // starší Kine bez "hidden" a "live"
  reply = { ok: true, confirmed: false };
  const c = await api.liveSignal('ping');
  assert.equal(c.hidden, false);
  assert.equal(c.live, null);
  server.close();
});

// ---- Zrušit / Zkusit znovu / dva pruhy (kolo 0115) -------------------------------------------

/** Počká, až platí podmínka (nejvýš ms). */
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return fn();
}

function addClip(library, id, sizeBytes, extra = {}) {
  const file = join(mkdtempSync(join(tmpdir(), 'kine-clip-')), `${id}.mp4`);
  writeFileSync(file, Buffer.alloc(sizeBytes, 3));
  library.add({ id, file, thumb: null, title: id, game: null, createdAt: new Date().toISOString(), durationSeconds: 30, sizeBytes, width: 1920, height: 1080, sessionId: 's1', upload: null, ...extra });
}

test('pruhy: nahrávka zápasu jede zvlášť, klipy na ni nečekají', () => {
  assert.equal(uploadLane({ kind: 'recording', durationSeconds: 40 }), 'long');
  assert.equal(uploadLane({ durationSeconds: 3600 }), 'long');
  assert.equal(uploadLane({ durationSeconds: 300 }), 'clip');
  assert.equal(uploadLane({ durationSeconds: 45 }), 'clip');
  assert.equal(uploadLane({ durationSeconds: NaN }), 'clip');
});

test('klip se nahraje, i když se zrovna nahrává dlouhá nahrávka zápasu', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(1024);
  addClip(library, 'rec', 2 * 1024 * 1024, { kind: 'recording', durationSeconds: 3600 });
  mock.hangIfSize(2 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: fast });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'rec', visibility: 'private' }]);
  assert.ok(await until(() => library.get('rec').upload?.state === 'uploading'), 'nahrávka se nahrává');
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  const result = await done;
  assert.equal(result.clip.id, 'c1', 'klip hotový dřív než nahrávka');
  assert.equal(library.get('rec').upload.state, 'uploading', 'nahrávka pořád běží');
  assert.equal(uploader.pending(), 1);
  // Zrušit nahrávku: přestane, je nenahraná a Kine nahrávání uvolní.
  assert.equal(uploader.cancel('rec'), true);
  assert.ok(await until(() => library.get('rec').upload === null && uploader.pending() === 0));
  const recUid = [...mock.uploads.entries()].find(([, u]) => u.size === 2 * 1024 * 1024)[0];
  assert.ok(await until(() => mock.canceled.includes(recUid)), 'Kine dostala zrušení');
  uploader.stopWaiting();
  mock.server.close();
});

test('Zrušit: rozjeté nahrávání se přeruší, klip je zase nenahraný a Kine ho uvolní (žádná chyba)', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(3 * 1024 * 1024);
  mock.hangIfSize(3 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const events = [];
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: fast });
  uploader.on((e) => events.push(e.type));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }], { now: true });
  assert.ok(await until(() => library.get('c1').upload?.state === 'uploading'));
  assert.equal(uploader.cancel('c1'), true);
  assert.ok(await until(() => library.get('c1').upload === null && uploader.pending() === 0));
  assert.ok(await until(() => mock.canceled.includes('cf1')));
  assert.equal(events.includes('error'), false, 'zrušení není chyba');
  assert.equal(uploader.isForced('c1'), false);
  assert.equal(mock.confirmed.length, 0);
  // Jde nahrát znovu (nové nahrávání od začátku).
  mock.hangIfSize(null);
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }], { now: true });
  await done;
  assert.equal(mock.confirmed.at(-1).cloudflareVideoId, 'cf2');
  uploader.stopWaiting();
  mock.server.close();
});

test('Zkusit znovu: zaseknuté nahrávání začne od začátku (staré se na Kine uvolní)', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(3 * 1024 * 1024);
  mock.hangIfSize(3 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: fast });
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'public', title: 'Ace' }]);
  assert.ok(await until(() => library.get('c1').upload?.state === 'uploading'));
  mock.hangIfSize(null);
  assert.equal(uploader.restart('c1'), true);
  await done;
  assert.ok(mock.canceled.includes('cf1'), 'první pokus uvolněný');
  assert.equal(mock.confirmed.length, 1);
  assert.equal(mock.confirmed[0].cloudflareVideoId, 'cf2', 'uložené je nové nahrávání');
  assert.equal(mock.confirmed[0].title, 'Ace', 'nastavení nahrání zůstalo');
  assert.equal(library.get('c1').upload.state, 'done');
  uploader.stopWaiting();
  mock.server.close();
});

test('nepovedené nahrávání se na Kine uvolní; Zkusit znovu ho nahraje', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(1024);
  mock.failPatch(true);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: fast });
  const failed = new Promise((resolve) => uploader.on((e) => e.type === 'error' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  await failed;
  assert.equal(library.get('c1').upload.state, 'error');
  assert.ok(await until(() => mock.canceled.includes('cf1')), 'lístek nepovedeného pokusu uvolněný');
  mock.failPatch(false);
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  assert.equal(uploader.restart('c1'), true);
  await done;
  assert.equal(mock.confirmed[0].cloudflareVideoId, 'cf2');
  uploader.stopWaiting();
  mock.server.close();
});

test('odkaz u Cloudflare vypršel (HEAD 400 po dlouhé hře): nový odkaz a znovu od začátku, staré místo se uvolní', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(4096);
  mock.expire('stare');
  // Z minula: pozastavené nahrávání na 50 % - hra trvala přes hodinu, odkaz mezitím vypršel.
  library.setUpload('c1', { state: 'paused', percent: 50, reason: 'game', tusUrl: `http://127.0.0.1:${mock.port}/tus/stare`, videoId: 'stare' });
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const logs = [];
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: (m) => logs.push(m), readySchedule: fast });
  const errors = [];
  uploader.on((e) => e.type === 'error' && errors.push(e));
  const done = new Promise((resolve) => uploader.on((e) => e.type === 'done' && resolve(e)));
  uploader.restoreFromLibrary();
  await done;
  assert.deepEqual(errors, [], 'žádná chyba "HEAD 400"');
  assert.equal(mock.uploads.get('cf1').data.length, 4096, 'celý soubor novým odkazem');
  assert.equal(mock.confirmed.length, 1);
  assert.equal(mock.confirmed[0].cloudflareVideoId, 'cf1');
  assert.ok(await until(() => mock.canceled.includes('stare')), 'staré místo na Kine uvolněné');
  assert.ok(logs.some((m) => m.includes('HEAD 400')));
  uploader.stopWaiting();
  mock.server.close();
});

test('vypršelý odkaz i během nahrávání (PATCH 400 + HEAD 400): jen jeden nový pokus, pak chyba', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(2048);
  mock.expire('cf1');
  mock.expire('cf2');
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const logs = [];
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: (m) => logs.push(m), readySchedule: fast });
  const failed = new Promise((resolve) => uploader.on((e) => e.type === 'error' && resolve(e)));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  const e = await failed;
  // Okno ukáže srozumitelnou hlášku (kód -> překlad), technický důvod jde jen do logu.
  assert.equal(e.message, UPLOAD_ERROR_LINK);
  assert.ok(logs.some((m) => m.includes('HEAD 400')), 'technický důvod v logu');
  assert.equal(mock.uploads.size, 2, 'jeden nový odkaz, ne donekonečna');
  assert.equal(library.get('c1').upload.state, 'error');
  uploader.stopWaiting();
  mock.server.close();
});

test('ztracená odpověď na poslední kus (HEAD 400 po konci): Kine potvrdí, že soubor došel - žádné nahrávání znovu', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(2048);
  mock.loseFinal(true);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const logs = [];
  const errors = [];
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: (m) => logs.push(m), readySchedule: fast });
  const done = new Promise((resolve) => uploader.on((e) => (e.type === 'error' ? (errors.push(e.message), resolve()) : e.type === 'done' && resolve())));
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  await done;
  assert.deepEqual(errors, []);
  assert.deepEqual(mock.stateCalls, ['cf1'], 'zeptala se Kine');
  assert.equal(mock.uploads.size, 1, 'žádný nový odkaz');
  assert.equal(mock.confirmed.length, 1);
  assert.equal(mock.confirmed[0].cloudflareVideoId, 'cf1');
  assert.ok(logs.some((m) => m.includes('odpověď na poslední kus se ztratila')));
  uploader.stopWaiting();
  mock.server.close();
});

test('spolupráce: po uložení na Kine jdou pozvánky spolutvůrcům (text v jazyce appky), nepovedené se ohlásí', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(2048);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  const events = [];
  const uploader = new Uploader({ library, api, blocked: () => null, settings: () => settings, log: () => {}, readySchedule: fast, collabMessage: (title) => `Pojď do videa ${title}` });
  const done = new Promise((resolve) => uploader.on((e) => { events.push(e.type); if (e.type === 'collab') resolve(e); }));
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  uploader.enqueue([{ clipId: 'c1', visibility: 'public', title: 'Ace', collaborators: [{ id: a, username: 'kamos' }, { id: b, username: 'cizi' }] }]);
  const e = await done;
  assert.equal(mock.invites.length, 1);
  assert.equal(mock.invites[0].videoId, 'video-1');
  assert.deepEqual(mock.invites[0].collaboratorIds, [a, b]);
  assert.equal(mock.invites[0].message, 'Pojď do videa Ace');
  assert.deepEqual(e.invited, ['kamos']);
  assert.deepEqual(e.failed.map((f) => f.username), ['cizi']);
  assert.ok(events.indexOf('collab') < events.indexOf('done') || events.includes('collab'));
  uploader.stopWaiting();
  mock.server.close();
});

test('Zrušit čekající (během hraní) a pozastavené nahrávání', async () => {
  const mock = await startMockServer();
  const { library } = makeLibrary(3 * 1024 * 1024);
  const api = createKineApi({ siteUrl: () => `http://127.0.0.1:${mock.port}`, getToken: async () => 'token-123' });
  let blocked = 'game';
  const uploader = new Uploader({ library, api, blocked: () => blocked, settings: () => settings, log: () => {}, readySchedule: fast });
  // Čeká, až hráč dohraje (ještě nic na Kine): zrušení ho jen vyřadí z fronty.
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  assert.ok(await until(() => library.get('c1').upload?.state === 'paused'));
  assert.equal(uploader.cancel('c1'), true);
  assert.equal(library.get('c1').upload, null);
  assert.equal(uploader.pending(), 0);
  assert.equal(mock.canceled.length, 0, 'na Kine nic nebylo');
  // Rozjeté a pozastavené hrou (u Cloudflare už je kus): zrušení ho uvolní i na Kine.
  blocked = null;
  mock.hangIfSize(3 * 1024 * 1024);
  uploader.enqueue([{ clipId: 'c1', visibility: 'private' }]);
  assert.ok(await until(() => library.get('c1').upload?.state === 'uploading'));
  blocked = 'game';
  uploader.kick();
  assert.ok(await until(() => library.get('c1').upload?.state === 'paused' && library.get('c1').upload.videoId === 'cf1'));
  assert.equal(uploader.cancel('c1'), true);
  assert.equal(library.get('c1').upload, null);
  assert.ok(await until(() => mock.canceled.includes('cf1')));
  assert.equal(uploader.pending(), 0);
  assert.equal(uploader.cancel('c1'), false, 'podruhé není co rušit');
  uploader.stopWaiting();
  mock.server.close();
});
