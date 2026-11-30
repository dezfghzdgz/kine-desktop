import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  VOICE_CUSTOM_MAX,
  VOICE_PHONES,
  czechPhones,
  customKeywordLines,
  englishGuessPhones,
  isValidPron,
  newCustomId,
  normalizePhraseText,
  parseLexicon,
  phraseCandidates,
  phraseWords,
  pickEnrolled,
  sanitizeVoiceCustom,
  wordOptions,
} from '../dist/esm/voiceCustom.js';
import { VOICE_MODEL_FILES, voiceKeywords, voiceTuning } from '../dist/esm/voice.js';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../dist/esm/settingsSchema.js';

const MODEL_DIR = join(process.cwd(), 'build', 'voice');
const WASM_DIR = join(process.cwd(), 'node_modules', 'sherpa-onnx');
const LEXICON = join(MODEL_DIR, 'en-lexicon.txt.gz');
const FIXTURE = join(process.cwd(), 'tests', 'fixtures', 'voice-custom.wav');

test('text fráze: mezery, délka, slova s diakritikou', () => {
  assert.equal(normalizePhraseText('  Kine,   ulož\tto  '), 'Kine, ulož to');
  assert.equal(normalizePhraseText('x'.repeat(80)).length, 40);
  assert.deepEqual(phraseWords('Kine, ulož TO!'), ['kine', 'ulož', 'to']);
  assert.deepEqual(phraseWords("that's sick"), ["that's", 'sick']);
  assert.deepEqual(phraseWords('a b c d e f g'), ['a', 'b', 'c', 'd', 'e']);
});

test('česká výslovnost: ch, ř, ň, dvojhlásky, znělost na konci, přízvuk a oslabení', () => {
  assert.deepEqual(czechPhones('chata', 'full'), ['HH', 'AA1', 'T', 'AA1']);
  assert.deepEqual(czechPhones('řeka', 'reduced'), ['R', 'ZH', 'EH1', 'K', 'AH0']);
  assert.deepEqual(czechPhones('koně', 'full'), ['K', 'OW1', 'N', 'Y', 'EH1']);
  assert.deepEqual(czechPhones('ulož', 'reduced'), ['UH1', 'L', 'AH0', 'SH'], 'ž na konci = š');
  assert.deepEqual(czechPhones('nahraj', 'reduced'), ['N', 'AA1', 'HH', 'R', 'AY1'], 'aj = dvojhláska');
  assert.deepEqual(czechPhones('dobrý', 'reduced'), ['D', 'OW1', 'B', 'R', 'IY1'], 'dlouhá samohláska zůstane plná');
  assert.deepEqual(czechPhones('bylo', 'last'), ['B', 'IH0', 'L', 'OW1']);
  assert.deepEqual(czechPhones('bylo', 'ao'), ['B', 'IH1', 'L', 'AO1']);
  assert.deepEqual(czechPhones('pouze', 'full'), ['P', 'OW1', 'Z', 'EH1']);
  for (const w of ['příšerně', 'žluťoučký', 'kůň', 'ďábel', 'quest', 'xbox']) {
    for (const v of ['reduced', 'full', 'last', 'ao', 'last-ao']) assert.ok(czechPhones(w, v).every((p) => VOICE_PHONES.has(p)), `${w}/${v}: ${czechPhones(w, v)}`);
  }
});

test('anglický odhad mimo slovník: jen slova bez diakritiky', () => {
  assert.deepEqual(englishGuessPhones('yeet'), ['Y', 'IY', 'T']);
  assert.deepEqual(englishGuessPhones('shoot'), ['SH', 'UW', 'T']);
  assert.deepEqual(englishGuessPhones('hype'), ['HH', 'IH', 'P']);
  assert.deepEqual(englishGuessPhones('dobrý'), []);
});

test('kandidáti: "Kine" jako u vestavěných povelů, slovník první, nejvýš 64, všechny hlásky zná model', () => {
  const lex = parseLexicon('save S EY1 V\nthat DH AE1 T\nclip K L IH1 P\nbroken X Y Z\n');
  assert.equal(lex.has('broken'), false, 'neznámé hlásky pryč');
  const lookup = (w) => lex.get(w);
  assert.deepEqual(wordOptions('kine', lookup), ['K AY1 N', 'K IH1 N EH1', 'K IY1 N EH1']);
  assert.equal(wordOptions('save', lookup)[0], 'S EY1 V');
  const cands = phraseCandidates('Save that clip', lookup);
  assert.equal(cands[0], 'S EY1 V DH AE1 T K L IH1 P');
  assert.ok(cands.length > 1 && cands.length <= 64);
  assert.equal(new Set(cands).size, cands.length);
  const long = phraseCandidates('Kine to bylo fakt dobrý', null);
  assert.equal(long.length, 64);
  for (const c of long) assert.ok(isValidPron(c), c);
  assert.ok(long[0].startsWith('K AY1 N '));
  assert.deepEqual(phraseCandidates('!!! ???', null), []);
});

test('výběr po učení: aspoň 2 ze 3 nahrávek, jinak slabé / nic', () => {
  const c = ['A0', 'A1', 'A2', 'A3'];
  assert.deepEqual(pickEnrolled(c, [[1, 2], [1], [2, 1]]), { prons: ['A1', 'A2'], quality: 'ok', takesHeard: 3 });
  assert.deepEqual(pickEnrolled(c, [[3], [], []]), { prons: ['A3'], quality: 'weak', takesHeard: 1 });
  assert.deepEqual(pickEnrolled(c, [[], [], []]), { prons: [], quality: 'fail', takesHeard: 0 });
  // Jen dvě nahrávky: musí být v obou.
  assert.equal(pickEnrolled(c, [[0], [0]]).quality, 'ok');
  assert.equal(pickEnrolled(c, [[0], [1]]).quality, 'weak');
});

test('nastavení a model: vlastní povely se srovnají, řádky pro model a jména', () => {
  assert.deepEqual(DEFAULT_SETTINGS.voiceCustom, []);
  assert.equal(DEFAULT_SETTINGS.liveQuickPanel, false);
  const raw = [
    { id: 'p1', text: '  Kine, ulož to ', action: 'clip', prons: ['K AY1 N UH1 L AH0 SH T OW1', 'BAD PHONE'] },
    { id: 'p1', text: 'duplicitní', action: 'clip', prons: ['S EY1 V'] },
    { id: 'p2', text: 'next', action: 'nuke', prons: ['N EH1 K S T'] },
    { id: 'p3', text: 'bez výslovnosti', action: 'brb', prons: [] },
    { id: 'p/4', text: 'zlé id', action: 'brb', prons: ['B IY1'] },
    ...Array.from({ length: 10 }, (_, i) => ({ id: `q${i}`, text: `fráze ${i}`, action: 'scene', prons: ['N EH1 K S T S IY1 N'] })),
  ];
  const clean = sanitizeVoiceCustom(raw);
  assert.equal(clean.length, VOICE_CUSTOM_MAX);
  assert.deepEqual(clean[0], { id: 'p1', text: 'Kine, ulož to', action: 'clip', prons: ['K AY1 N UH1 L AH0 SH T OW1'] });
  assert.equal(sanitizeSettings({ voiceCustom: raw }).voiceCustom.length, VOICE_CUSTOM_MAX);
  assert.deepEqual(sanitizeSettings({ voiceCustom: 'x' }).voiceCustom, []);
  const { lines, aliases } = customKeywordLines(clean.slice(0, 2));
  assert.deepEqual(aliases, { u_p1: 'clip', u_q0: 'scene' });
  assert.ok(lines.includes('K AY1 N UH1 L AH0 SH T OW1 @u_p1'));
  const kw = voiceKeywords(undefined, lines);
  assert.ok(kw.includes('@clip') && kw.trim().endsWith('@u_q0'));
  assert.equal(newCustomId([{ id: 'p1' }, { id: 'p3' }]), 'p2');
});

function readWav16(file) {
  const b = readFileSync(file);
  let o = 12;
  let data = null;
  while (o < b.length) {
    const id = b.toString('ascii', o, o + 4);
    const sz = b.readUInt32LE(o + 4);
    if (id === 'data') data = b.subarray(o + 8, o + 8 + sz);
    o += 8 + sz + (sz % 2);
  }
  const s = new Float32Array(data.length / 2);
  for (let i = 0; i < s.length; i++) s[i] = data.readInt16LE(i * 2) / 32768;
  return s;
}

function worker() {
  const require = createRequire(import.meta.url);
  const listeners = [];
  const out = [];
  process.parentPort = { on: (_ev, cb) => listeners.push(cb), postMessage: (m) => out.push(m) };
  const path = require.resolve(join(process.cwd(), 'dist', 'main', 'voiceWorker.js'));
  delete require.cache[path];
  require(path);
  return { send: (data) => listeners.forEach((cb) => cb({ data })), out };
}

const haveModel = existsSync(join(WASM_DIR, 'sherpa-onnx-wasm-nodejs.wasm')) && existsSync(LEXICON) && Object.values(VOICE_MODEL_FILES).every((f) => existsSync(join(MODEL_DIR, f)));
test('učení doopravdy: "Save that clip" ze 3 nahrávek, pak ho poslech pozná ve čtvrté', { skip: !haveModel && 'model nebo sherpa-onnx chybí', timeout: 180000 }, () => {
  const lex = parseLexicon(gunzipSync(readFileSync(LEXICON)).toString('utf8'));
  assert.ok(lex.size > 100000, 'slovník CMU');
  assert.equal(lex.get('clip')?.[0], 'K L IH1 P');
  const audio = readWav16(FIXTURE);
  // Nahrávka: 4× "Save that clip." (syntetické hlasy), úseky ve vzorcích.
  const marks = [[8000, 19517], [27517, 42006], [50006, 63194], [71194, 82339]];
  const takes = marks.slice(0, 3).map(([a, b]) => audio.slice(Math.max(0, a - 3200), b + 3200));
  const candidates = phraseCandidates('Save that clip', (w) => lex.get(w));
  const enrollWorker = worker();
  enrollWorker.send({ type: 'enroll', modelDir: MODEL_DIR, wasmDir: WASM_DIR, candidates, takes, tuning: voiceTuning('normal') });
  const res = enrollWorker.out.find((m) => m.type === 'enrolled');
  assert.ok(res, JSON.stringify(enrollWorker.out));
  const picked = pickEnrolled(candidates, res.hits);
  assert.equal(picked.quality, 'ok', JSON.stringify(res.hits));
  assert.ok(picked.prons.includes('S EY1 V DH AE1 T K L IH1 P'));
  // Poslech s vlastním povelem: čtvrtá nahrávka (k učení nepoužitá) -> uložit klip.
  const { lines, aliases } = customKeywordLines([{ id: 'p1', text: 'Save that clip', action: 'clip', prons: picked.prons }]);
  const listen = worker();
  listen.send({ type: 'init', modelDir: MODEL_DIR, wasmDir: WASM_DIR, keywords: voiceKeywords(undefined, lines), tuning: voiceTuning('normal'), aliases });
  assert.equal(listen.out[0]?.type, 'ready');
  const [a, b] = marks[3];
  const test = audio.slice(a - 8000, b + 8000);
  for (let off = 0; off < test.length; off += 1600) listen.send({ type: 'audio', samples: test.slice(off, off + 1600), wall: 1e6 + (off / 16000) * 1000 });
  for (let i = 0; i < 15; i++) listen.send({ type: 'audio', samples: new Float32Array(1600), wall: 2e6 + i * 100 });
  const hits = listen.out.filter((m) => m.type === 'hit');
  assert.deepEqual(hits.map((h) => [h.id, h.keyword]), [['clip', 'u_p1']], JSON.stringify(listen.out));
});
