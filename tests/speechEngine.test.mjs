// Rozpoznávání řeči v hlavním procesu (src/main/speech.ts): stav modelů, stažení s ověřením
// otisku, práce za sebou a přepis po kusech. Bez Electronu a bez modelu - proces s modelem
// tu hraje obyčejný objekt. Skutečný model (1 GB) se zkouší jen na požádání:
//   KINE_TEST_SPEECH_DIR=<složka s turbo.tar.bz2, silero_vad.onnx, campplus.onnx>
//   KINE_TEST_SPEECH_CLIP=<klip s českou řečí>  node --test tests/speechEngine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdtempSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fork as forkProcess, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SpeechEngine } from '../dist/esm/speechEngine.js';
import { SPEECH_MODELS, SPEECH_DOWNLOAD_BYTES, buildSubtitleDoc, speechTracksFor } from '../dist/esm/speech.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** Falešný proces s modelem: na každou práci odpoví jedním úsekem s časem podle `offset`. */
function fakeWorker(log) {
  const listeners = { message: [], exit: [] };
  const emit = (ev, m) => setImmediate(() => listeners[ev].forEach((cb) => cb(m)));
  const worker = {
    killed: false,
    postMessage(m) {
      log.push(m);
      if (m.type === 'run') {
        emit('message', { type: 'progress', id: m.id, done: 1, total: 2 });
        // Jazyk 'auto' pozná proces s modelem sám a vrátí ho.
        emit('message', { type: 'result', id: m.id, language: m.language === 'auto' ? 'cs' : m.language, tracks: m.tracks.map((t) => ({ kind: t.kind, segments: [{ t0: m.offset + 1, t1: m.offset + 2, text: `${t.kind} ${m.offset}` }] })) });
      } else if (m.type === 'ranges') {
        emit('message', { type: 'ranges', id: m.id, tracks: m.tracks.map((t) => ({ kind: t.kind, ranges: [{ t0: m.offset + 0.5, t1: m.offset + 1.5 }] })) });
      } else if (m.type === 'extract') emit('message', { type: 'error', id: m.id, message: 'no archive in this test' });
    },
    on(ev, cb) {
      listeners[ev].push(cb);
    },
    kill() {
      worker.killed = true;
      emit('exit', 0);
    },
  };
  emit('message', { type: 'ready' });
  return worker;
}

function engineWith(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kine-speech-'));
  const sent = [];
  const workers = [];
  const engine = new SpeechEngine({
    modelsDir: join(dir, 'models'),
    tempDir: join(dir, 'tmp'),
    nativeDir: '/nowhere',
    fork: () => {
      const w = fakeWorker(sent);
      workers.push(w);
      return w;
    },
    fetch: async () => ({ ok: false, status: 404, body: null }),
    extractAudio: async (_input, _index, _start, _seconds, output) => writeFileSync(output, Buffer.alloc(4000)),
    threads: () => 2,
    log: () => undefined,
    idleMs: 50,
    ...overrides,
  });
  return { engine, dir, sent, workers };
}

/** Modely "nainstalované": soubory a značka s otiskem. */
function installAll(dir) {
  for (const spec of Object.values(SPEECH_MODELS)) {
    for (const f of spec.files) {
      const file = join(dir, 'models', ...f.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'x');
    }
    writeFileSync(join(dir, 'models', `${spec.id}.ok`), spec.sha256);
  }
}

test('stav: bez modelů chybí všechno, se soubory a značkou je připraveno', () => {
  const { engine, dir } = engineWith();
  assert.deepEqual(engine.status(), { state: 'missing', missingBytes: SPEECH_DOWNLOAD_BYTES });
  installAll(dir);
  assert.deepEqual(engine.status(), { state: 'ready', missingBytes: 0 });
  // Značka se starým otiskem (appka čeká jiný model) = stáhnout znovu.
  writeFileSync(join(dir, 'models', 'asr.ok'), 'stary-otisk');
  assert.equal(engine.status().state, 'missing');
  assert.equal(engine.status().missingBytes, SPEECH_MODELS.asr.bytes);
});

test('stažení: soubor s jiným otiskem se nepřijme a nic po něm nezůstane', async () => {
  const body = () => new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('to neni model')), c.close()) });
  const { engine, dir } = engineWith({ fetch: async () => ({ ok: true, status: 200, body: body() }) });
  await assert.rejects(engine.ensureModels(), /checksum/);
  assert.equal(engine.status().state, 'error');
  assert.ok(!existsSync(join(dir, 'models', 'vad.ok')));
  assert.ok(!existsSync(join(dir, 'models', 'vad.part')));
  assert.ok(!existsSync(join(dir, 'models', 'silero_vad.onnx')));
});

test('stažení: chyba serveru a příliš velký soubor', async () => {
  const a = engineWith();
  await assert.rejects(a.engine.ensureModels(), /HTTP 404/);
  const big = () => new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1024 * 1024)) });
  const b = engineWith({ fetch: async () => ({ ok: true, status: 200, body: big() }) });
  await assert.rejects(b.engine.ensureModels(), /larger than expected/);
});

test('přepis bez modelů se odmítne', async () => {
  const { engine } = engineWith();
  await assert.rejects(engine.transcribe({ input: 'x.mp4', durationSeconds: 10, tracks: speechTracksFor(['mix', 'game', 'mic']), language: 'cs' }), /models-missing/);
});

test('přepis: dlouhý záznam po kusech, časy od začátku klipu, průběh roste', async () => {
  const { engine, dir, sent, workers } = engineWith();
  installAll(dir);
  const seen = [];
  const { tracks, language } = await engine.transcribe({ input: 'x.mp4', durationSeconds: 620, tracks: speechTracksFor(['mix', 'game', 'mic']), language: 'auto', hint: 'en' }, (p) => seen.push(p));
  const runs = sent.filter((m) => m.type === 'run');
  assert.deepEqual(runs.map((m) => m.offset), [0, 300, 600]);
  // Jazyk poznaný v prvním kusu platí pro zbytek klipu (v půlce se nezmění) a vrátí se s výsledkem.
  assert.deepEqual(runs.map((m) => m.language), ['auto', 'cs', 'cs']);
  assert.equal(runs[0].hint, 'en');
  assert.equal(language, 'cs');
  assert.equal(runs[0].nativeDir, '/nowhere');
  assert.deepEqual(runs[0].tracks.map((t) => [t.kind, t.voices]), [['mic', false], ['game', true]]);
  const mic = tracks.find((t) => t.kind === 'mic');
  assert.deepEqual(mic.segments.map((s) => s.t0), [1, 301, 601]);
  assert.deepEqual([...seen].sort((x, y) => x - y), seen, 'průběh jen roste');
  assert.equal(seen.at(-1), 100);
  // Dočasný zvuk po sobě uklidí.
  assert.ok(runs.every((m) => m.tracks.every((t) => !existsSync(t.wav))));
  // Po chvíli nečinnosti se proces s modelem ukončí (paměť).
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(workers.length, 1);
  assert.equal(workers[0].killed, true);
});

test('jen úseky řeči (Kine AI Pro): stačí model hlídání řeči, po kusech, časy od začátku klipu', async () => {
  const { engine, dir, sent } = engineWith();
  // Jen malý model hlídání řeči - model přepisu chybí, a přesto to jde.
  const spec = SPEECH_MODELS.vad;
  mkdirSync(join(dir, 'models'), { recursive: true });
  writeFileSync(join(dir, 'models', spec.files[0]), 'x');
  writeFileSync(join(dir, 'models', 'vad.ok'), spec.sha256);
  const tracks = await engine.speechRanges({ input: 'x.mp4', durationSeconds: 620, tracks: speechTracksFor(['mix', 'game', 'mic']) });
  const runs = sent.filter((m) => m.type === 'ranges');
  assert.deepEqual(runs.map((m) => m.offset), [0, 300, 600]);
  assert.ok(runs.every((m) => m.vad.endsWith('silero_vad.onnx') && m.nativeDir === '/nowhere'));
  assert.equal(sent.filter((m) => m.type === 'run').length, 0);
  assert.deepEqual(tracks.find((t) => t.kind === 'mic').ranges.map((r) => r.t0), [0.5, 300.5, 600.5]);
  assert.ok(tracks.some((t) => t.kind === 'game'));
  assert.ok(runs.every((m) => m.tracks.every((t) => !existsSync(t.wav))));
  // Bez modelu hlídání řeči se zkusí stáhnout (jen ten, 0,6 MB) - a chyba stažení se vrátí.
  const fresh = engineWith();
  await assert.rejects(fresh.engine.speechRanges({ input: 'x.mp4', durationSeconds: 10, tracks: speechTracksFor(['mix']) }), /HTTP 404/);
});

test('zrušení: běžící přepis skončí chybou "cancelled"', async () => {
  const dirHolder = engineWith();
  installAll(dirHolder.dir);
  // Proces, který na práci neodpoví - přepis visí, dokud ho někdo nezruší.
  const silent = [];
  const { engine, dir } = engineWith({
    fork: () => {
      const listeners = { message: [], exit: [] };
      const w = { postMessage: (m) => silent.push(m), on: (ev, cb) => listeners[ev].push(cb), kill: () => setImmediate(() => listeners.exit.forEach((cb) => cb(null))) };
      setImmediate(() => listeners.message.forEach((cb) => cb({ type: 'ready' })));
      return w;
    },
  });
  installAll(dir);
  const run = engine.transcribe({ input: 'x.mp4', durationSeconds: 5, tracks: speechTracksFor([]), language: 'cs' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(silent.length, 1);
  engine.cancel();
  await assert.rejects(run, /cancelled/);
});

// ---- skutečný model (jen na požádání) ----------------------------------------------------------

const realDir = process.env.KINE_TEST_SPEECH_DIR;
const realClip = process.env.KINE_TEST_SPEECH_CLIP;
test('skutečný model: stažení, rozbalení a přepis klipu', { skip: !realDir || !realClip, timeout: 900000 }, async () => {
  const served = { asr: 'turbo.tar.bz2', vad: 'silero_vad.onnx', speaker: 'campplus.onnx' };
  const server = createServer((req, res) => {
    const file = join(realDir, (req.url ?? '').slice(1));
    if (!existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-length': statSync(file).size });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'kine-speech-real-'));
  const ffmpeg = require('ffmpeg-static');
  const lines = [];
  const engine = new SpeechEngine({
    // KINE_TEST_SPEECH_INSTALLED = složka, kam se modely nainstalují a kde příště už jsou (rychlejší opakování).
    modelsDir: process.env.KINE_TEST_SPEECH_INSTALLED || join(dir, 'models'),
    tempDir: join(dir, 'tmp'),
    nativeDir: dirname(require.resolve('sherpa-onnx-node/package.json')),
    fork: () => {
      const cp = forkProcess(join(here, '..', 'dist', 'main', 'speechWorker.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      return { postMessage: (m) => cp.send(m), on: (ev, cb) => cp.on(ev, cb), kill: () => cp.kill(), pid: cp.pid };
    },
    fetch: (url, signal) => fetch(url, { signal }),
    extractAudio: (input, index, start, seconds, output) =>
      new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, ['-loglevel', 'error', '-y', '-ss', String(start), '-t', String(seconds), '-i', input, '-map', `0:a:${index}`, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', output]);
        p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`))));
      }),
    threads: () => 2,
    log: (l) => lines.push(l),
    urls: { asr: `${base}/${served.asr}`, vad: `${base}/${served.vad}`, speaker: `${base}/${served.speaker}` },
  });
  const percents = [];
  const fresh = engine.status().state !== 'ready';
  await engine.ensureModels((p) => percents.push(p));
  assert.equal(engine.status().state, 'ready');
  if (fresh) assert.ok(percents.length > 5 && percents.at(-1) >= 90, `průběh stahování: ${percents.slice(-3)}`);
  const started = Date.now();
  // Jazyk se nezadává - appka je třeba anglicky, mluví se česky; musí to poznat sama.
  const { tracks, language } = await engine.transcribe({ input: realClip, durationSeconds: 31, tracks: speechTracksFor(['mix', 'game', 'mic']), language: 'auto', hint: 'en' });
  assert.equal(language, process.env.KINE_TEST_SPEECH_LANG || 'cs');
  const { doc, voiceprints } = buildSubtitleDoc(tracks, { language, people: null, profiles: [], names: { me: 'Já', voice: (n) => `Hlas ${n}`, others: 'Ostatní' } });
  console.log(`přepis za ${((Date.now() - started) / 1000).toFixed(1)} s, ${doc.lines.length} řádků, mluvčí: ${doc.speakers.map((s) => s.id).join(',')}, otisky: ${Object.keys(voiceprints).length}`);
  for (const l of doc.lines) console.log(`  ${l.t0.toFixed(1)}-${l.t1.toFixed(1)} ${l.speaker.padEnd(6)} ${l.text}`);
  assert.ok(doc.lines.length >= 4);
  assert.ok(doc.lines.some((l) => l.speaker === 'me'));
  assert.ok(doc.lines.every((l) => l.t1 > l.t0 && l.t1 <= 33));
  // Kine AI Pro: jen úseky řeči (skutečný proces s modelem, bez přepisu) - řeč z mikrofonu tam je.
  const ranges = await engine.speechRanges({ input: realClip, durationSeconds: 31, tracks: speechTracksFor(['mix', 'game', 'mic']) });
  const micRanges = ranges.find((t) => t.kind === 'mic')?.ranges ?? [];
  console.log(`úseky řeči: ${ranges.map((t) => `${t.kind} ${t.ranges.length}`).join(', ')}`);
  assert.ok(micRanges.length >= 1);
  assert.ok(micRanges.every((r) => r.t1 > r.t0 && r.t0 >= 0 && r.t1 <= 33));
  // Řádky hráče z přepisu leží v úsecích řeči z mikrofonu.
  const meLines = doc.lines.filter((l) => l.speaker === 'me');
  const inside = meLines.filter((l) => micRanges.some((r) => Math.min(r.t1, l.t1) - Math.max(r.t0, l.t0) > 0)).length;
  assert.ok(inside >= meLines.length * 0.7, `${inside} z ${meLines.length}`);
  engine.stop();
  server.close();
});

// ---- 0.22.0: model na zvuky je navíc, přesnější přepis je volba ---------------------------------

/** Jen vybrané modely "nainstalované". */
function install(dir, ids) {
  for (const id of ids) {
    const spec = SPEECH_MODELS[id];
    for (const f of spec.files) {
      const file = join(dir, 'models', ...f.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'x');
    }
    writeFileSync(join(dir, 'models', `${spec.id}.ok`), spec.sha256);
  }
}

test('model na zvuky je navíc: bez něj se přepisuje a dotahuje se sám, jednou', async () => {
  const fetched = [];
  const { engine, dir, sent } = engineWith({
    fetch: async (url) => {
      fetched.push(url);
      return { ok: false, status: 503, body: null };
    },
  });
  install(dir, ['vad', 'speaker', 'asr']);
  // Kdo má modely ze starší verze, nic stahovat nemusí - appka je "připravená".
  assert.deepEqual(engine.status(), { state: 'ready', missingBytes: 0 });
  await engine.ensureModels();
  assert.deepEqual(fetched, [], 'ruční stažení se kvůli malému modelu nespouští');
  const job = { input: 'x.mp4', durationSeconds: 10, tracks: speechTracksFor(['mix', 'game', 'mic']), language: 'cs' };
  await engine.transcribe(job);
  await engine.transcribe(job);
  await new Promise((r) => setTimeout(r, 30));
  const runs = sent.filter((m) => m.type === 'run');
  assert.equal(runs.length, 2);
  assert.equal(runs[0].models.tag, null);
  assert.equal(runs[0].models.tagLabels, null);
  // Na pozadí se zkusil stáhnout (a nepovedlo se to) - přepis tím nespadl a podruhé už se nezkouší.
  assert.deepEqual(fetched, [SPEECH_MODELS.tag.url]);
  assert.equal(engine.status().state, 'ready');
  // Se staženým modelem ho přepis dostane (model i seznam tříd).
  install(dir, ['tag']);
  await engine.transcribe(job);
  const last = sent.filter((m) => m.type === 'run').at(-1);
  assert.match(last.models.tag, /model\.int8\.onnx$/);
  assert.match(last.models.tagLabels, /class_labels_indices\.csv$/);
});

test('přesnější přepis: jiný model řeči - stav, stažení i přepis se řídí nastavením', async () => {
  let accurate = false;
  const { engine, dir, sent } = engineWith({ accurate: () => accurate });
  install(dir, ['vad', 'speaker', 'tag', 'asr']);
  assert.equal(engine.status().state, 'ready');
  const job = { input: 'x.mp4', durationSeconds: 10, tracks: speechTracksFor(['mix', 'game', 'mic']), language: 'cs' };
  await engine.transcribe(job);
  assert.match(sent.filter((m) => m.type === 'run').at(-1).models.encoder, /turbo-encoder/);
  // Zapnuto: chybí jen větší model (nic jiného se znovu nestahuje) a bez něj se nepřepisuje potichu tím rychlým.
  accurate = true;
  assert.deepEqual(engine.status(), { state: 'missing', missingBytes: SPEECH_MODELS.asrBig.bytes });
  await assert.rejects(engine.transcribe(job), /models-missing/);
  install(dir, ['asrBig']);
  assert.deepEqual(engine.status(), { state: 'ready', missingBytes: 0 });
  await engine.transcribe(job);
  const run = sent.filter((m) => m.type === 'run').at(-1);
  assert.match(run.models.encoder, /large-v3-encoder\.int8\.onnx$/);
  assert.match(run.models.decoder, /large-v3-decoder\.int8\.onnx$/);
  assert.match(run.models.tokens, /large-v3-tokens\.txt$/);
  // Vypnuto: zpátky rychlý model, větší zůstává na disku pro příště.
  accurate = false;
  await engine.transcribe(job);
  assert.match(sent.filter((m) => m.type === 'run').at(-1).models.encoder, /turbo-encoder/);
  assert.ok(SPEECH_MODELS.asrBig.bytes > SPEECH_MODELS.asr.bytes);
});
