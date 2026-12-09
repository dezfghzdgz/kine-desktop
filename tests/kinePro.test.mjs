// Kine AI Pro v appce (src/shared/kinePro.ts): kousky klipu, odpověď serveru jako cizí data,
// spojení kousků, přichycení časů na řeč z počítače, kdo je hráč a dokument titulků.
// Věty v testu jsou vymyšlené.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRO_CHUNK_SECONDS, PRO_MAX_CHUNK_BYTES, buildProSubtitleDoc, mergeProWatch, proChunks, proPlayerSpeaker, proWatchFrom, snapToSpeech } from '../dist/esm/kinePro.js';
import { SUB_ENGINE_GEMINI, SUB_FX, SUB_ME, SUB_OTHERS, sanitizeSubtitleDoc, subtitlesOutdated } from '../dist/esm/subtitles.js';
import { aiLinesFromDoc } from '../dist/esm/aiEdit.js';

const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };

test('kousky: nejvýš 2 minuty, stejně dlouhé, navazují a pokrývají celý klip', () => {
  assert.deepEqual(proChunks(0), []);
  assert.deepEqual(proChunks(31.6), [{ start: 0, seconds: 31.6 }]);
  assert.deepEqual(proChunks(PRO_CHUNK_SECONDS), [{ start: 0, seconds: 120 }]);
  const parts = proChunks(301);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((p) => p.seconds <= PRO_CHUNK_SECONDS + 0.01));
  assert.equal(parts[0].start, 0);
  for (let i = 1; i < parts.length; i++) assert.ok(Math.abs(parts[i].start - (parts[i - 1].start + parts[i - 1].seconds)) < 0.02);
  const last = parts.at(-1);
  assert.ok(Math.abs(last.start + last.seconds - 301) < 0.02);
  // Base64 kousku se vejde do toho, co server pustí (3,9 milionu znaků).
  assert.ok(Math.ceil(PRO_MAX_CHUNK_BYTES / 3) * 4 < 3_900_000);
});

test('odpověď serveru: co nesedí, vypadne; prázdná odpověď = nic', () => {
  assert.equal(proWatchFrom(null, 30), null);
  assert.equal(proWatchFrom({ lines: [], sounds: [], scenes: [] }, 30), null);
  const w = proWatchFrom(
    {
      language: 'cs',
      speakers: [{ id: 'A', kind: 'player', description: 'blízký hlas' }, { id: 'A', kind: 'friend' }, { id: 'B<script>', kind: 'friend' }, { id: 'C', kind: 'nevim' }],
      lines: [
        { t0: 1, t1: 2.5, speaker: 'A', text: 'Tak  jdeme\u0007 na to' },
        { t0: 3, t1: 2, speaker: 'A', text: 'obrácený čas' },
        { t0: 40, t1: 41, speaker: 'A', text: 'za koncem kousku' },
        { t0: 4, t1: 5, speaker: 'Z', text: 'neznámý mluvčí' },
        { t0: 6, t1: 7, speaker: 'C', text: '' },
      ],
      sounds: [{ t0: 2, t1: 3, kind: 'laugh' }, { t0: 2, t1: 3, kind: 'bomba' }],
      scenes: [{ t0: 0, t1: 5, text: 'menu', interest: 9 }, { t0: 5, t1: 10, text: 'výhra kola', interest: 2.6 }],
    },
    30
  );
  assert.equal(w.language, 'cs');
  assert.deepEqual(w.speakers.map((s) => [s.id, s.kind]), [['A', 'player'], ['C', 'friend']]);
  assert.deepEqual(w.lines, [
    { t0: 1, t1: 2.5, speaker: 'A', text: 'Tak jdeme na to' },
    { t0: 4, t1: 5, speaker: '?', text: 'neznámý mluvčí' },
  ]);
  assert.deepEqual(w.sounds, [{ t0: 2, t1: 3, kind: 'laugh' }]);
  assert.deepEqual(w.scenes.map((s) => s.interest), [3, 3]);
  assert.equal(proWatchFrom({ language: 'čeština', scenes: [{ t0: 0, t1: 1, text: 'x' }] }, 5).language, null);
});

test('spojení kousků: časy od začátku klipu, mluvčí bez opakování, jazyk podle většiny', () => {
  const a = { language: 'cs', speakers: [{ id: 'A', kind: 'player', description: '' }], lines: [{ t0: 1, t1: 2, speaker: 'A', text: 'první' }, { t0: 3, t1: 4, speaker: 'A', text: 'druhá' }], sounds: [], scenes: [{ t0: 0, t1: 10, text: 'start', interest: 1 }] };
  const b = { language: 'en', speakers: [{ id: 'A', kind: 'player', description: 'hráč' }, { id: 'B', kind: 'friend', description: '' }], lines: [{ t0: 0.5, t1: 1.5, speaker: 'B', text: 'třetí' }], sounds: [{ t0: 2, t1: 3, kind: 'shout' }], scenes: [] };
  const m = mergeProWatch([{ offset: 0, watch: a }, { offset: 100, watch: b }]);
  assert.deepEqual(m.speakers.map((s) => [s.id, s.description]), [['A', 'hráč'], ['B', '']]);
  assert.deepEqual(m.lines.map((l) => [l.t0, l.text]), [[1, 'první'], [3, 'druhá'], [100.5, 'třetí']]);
  assert.deepEqual(m.sounds, [{ t0: 102, t1: 103, kind: 'shout' }]);
  assert.equal(m.language, 'cs');
  assert.deepEqual(mergeProWatch([]), { language: null, speakers: [], lines: [], sounds: [], scenes: [] });
});

test('přichycení na řeč: začátek a konec na nejbližší úsek z počítače, bez úseků čas od AI', () => {
  const ranges = [{ t0: 2.3, t1: 4.1 }, { t0: 6, t1: 9.4 }];
  assert.deepEqual(snapToSpeech(2, 4.5, ranges), [2.3, 4.1]);
  // AI se spletla o vteřinu dopředu i dozadu.
  assert.deepEqual(snapToSpeech(6.8, 8.6, ranges), [6, 9.4]);
  // Věta uprostřed dlouhého úseku (víc vět jedním dechem) si nechá svůj začátek.
  assert.deepEqual(snapToSpeech(8, 9.2, [{ t0: 5, t1: 9.3 }]), [8, 9.3]);
  // Daleko od řeči (AI slyšela něco, co hlídání řeči nenašlo) - čas od AI.
  assert.deepEqual(snapToSpeech(20, 22, ranges), [20, 22]);
  assert.deepEqual(snapToSpeech(1, 2, null), [1, 2]);
  assert.deepEqual(snapToSpeech(1, 2, []), [1, 2]);
});

test('kdo je hráč: čí řeč zní z mikrofonu; bez mikrofonu jediný "player" od AI', () => {
  const watch = {
    language: 'cs',
    // AI si hráče splete s kamarádem - mikrofon rozhodne.
    speakers: [{ id: 'A', kind: 'player', description: '' }, { id: 'B', kind: 'friend', description: '' }, { id: 'G', kind: 'game', description: 'hlasatel' }],
    lines: [
      { t0: 1, t1: 3, speaker: 'A', text: 'kamarád mluví' },
      { t0: 4, t1: 6, speaker: 'B', text: 'hráč mluví' },
      { t0: 7.2, t1: 8.8, speaker: 'B', text: 'zase hráč' },
      { t0: 9, t1: 11, speaker: 'G', text: 'hlasatel hry' },
    ],
    sounds: [],
    scenes: [],
  };
  // Časy z mikrofonu jsou kousek vedle - i tak se pozná.
  const mic = [{ t0: 4.4, t1: 5.7 }, { t0: 7.6, t1: 9.0 }];
  assert.equal(proPlayerSpeaker(watch, mic), 'B');
  assert.equal(proPlayerSpeaker(watch, null), 'A');
  // Hráč mlčí (v mikrofonu nic) - nikdo není hráč.
  assert.equal(proPlayerSpeaker(watch, []), null);
  // Dva "player" od AI a žádný mikrofon - nerozhodne se.
  assert.equal(proPlayerSpeaker({ ...watch, speakers: [{ id: 'A', kind: 'player', description: '' }, { id: 'B', kind: 'player', description: '' }] }, null), null);
});

test('dokument titulků: hráč z mikrofonu, hlasy hry pryč, povel vynechaný, hlášky, popis dění', () => {
  const watch = {
    language: 'cs',
    speakers: [{ id: 'A', kind: 'player', description: '' }, { id: 'B', kind: 'friend', description: '' }, { id: 'G', kind: 'game', description: 'postava ve hře' }],
    lines: [
      { t0: 1.2, t1: 2.8, speaker: 'A', text: 'pozor vlevo za kamenem' },
      { t0: 3.1, t1: 4.2, speaker: 'B', text: 'vidím ho' },
      { t0: 5, t1: 7, speaker: 'G', text: 'mise splněna' },
      { t0: 8, t1: 9.5, speaker: 'A', text: 'to bylo těsný, Kine clip that' },
      { t0: 10, t1: 10.4, speaker: 'B', text: 'no jasně že jo' },
      { t0: 10.2, t1: 11, speaker: 'B', text: 'dobrý' },
      { t0: 30, t1: 31, speaker: '?', text: 'někdo z dálky' },
    ],
    sounds: [{ t0: 12, t1: 14, kind: 'laugh' }, { t0: 3.2, t1: 4, kind: 'shout' }, { t0: 20, t1: 21, kind: 'explosion' }],
    scenes: [{ t0: 0, t1: 8, text: 'boj u kamene', interest: 2 }, { t0: 8, t1: 20, text: 'běh přes mapu', interest: 1 }],
  };
  const mic = [{ t0: 1, t1: 3 }, { t0: 8.1, t1: 9.6 }];
  const others = [{ t0: 3.3, t1: 4.4 }, { t0: 10.1, t1: 11.2 }];
  const doc = buildProSubtitleDoc(watch, { mic, others }, { language: 'en', funny: true, voiceCommands: true, names });
  assert.equal(doc.engine, SUB_ENGINE_GEMINI);
  assert.equal(doc.language, 'cs');
  assert.deepEqual(doc.speakers.map((s) => [s.id, s.name]), [[SUB_ME, 'Hráč'], ['s1', 'Hlas 1'], [SUB_OTHERS, 'Ostatní'], [SUB_FX, '']]);
  const text = doc.lines.filter((l) => !l.fx).map((l) => [l.speaker, l.text]);
  assert.deepEqual(text, [
    [SUB_ME, 'pozor vlevo za kamenem'],
    ['s1', 'vidím ho'],
    [SUB_ME, 'to bylo těsný'],
    ['s1', 'no jasně že jo'],
    ['s1', 'dobrý'],
    [SUB_OTHERS, 'někdo z dálky'],
  ]);
  assert.ok(!doc.lines.some((l) => /mise splněna/.test(l.text)), 'hlas hry v titulcích není');
  // Časy přichycené na řeč z počítače.
  const first = doc.lines.find((l) => l.text === 'pozor vlevo za kamenem');
  assert.deepEqual([first.t0, first.t1], [1, 3]);
  const second = doc.lines.find((l) => l.text === 'vidím ho');
  assert.deepEqual([second.t0, second.t1], [3.3, 4.4]);
  // Řádky jednoho mluvčího se nepřekrývají.
  const mine = doc.lines.filter((l) => l.speaker === 's1').sort((a, b) => a.t0 - b.t0);
  for (let i = 1; i < mine.length; i++) assert.ok(mine[i].t0 >= mine[i - 1].t1 - 1e-9, `${mine[i - 1].text} / ${mine[i].text}`);
  // Hláška jen u smíchu, kde nikdo nemluví (křik pod řečí ne).
  const fx = doc.lines.filter((l) => l.fx);
  assert.equal(fx.length, 1);
  assert.equal(fx[0].t0, 12);
  assert.match(fx[0].text, /^\*.+\*$/);
  assert.deepEqual(doc.events.map((e) => e.kind), ['laugh', 'shout', 'explosion']);
  assert.equal(doc.scenes.length, 2);
  // Projde kontrolou dokumentu a starší titulky ho nepřepíšou.
  const clean = sanitizeSubtitleDoc(doc);
  assert.ok(clean);
  assert.equal(clean.scenes.length, 2);
  assert.equal(subtitlesOutdated(clean, 3), false);
  // Plán sestřihu dostane i popis dění.
  const lines = aiLinesFromDoc(clean);
  assert.ok(lines.some((l) => l.who === 'scene' && /boj u kamene/.test(l.text) && /interesting/.test(l.text)));
  assert.ok(lines.some((l) => l.who === 'Hráč' && l.text === 'pozor vlevo za kamenem'));
});

test('dokument titulků: bez mikrofonu hráč podle AI, bez hlášek a bez řeči jen popis dění', () => {
  const watch = {
    language: null,
    speakers: [{ id: 'A', kind: 'player', description: '' }],
    lines: [{ t0: 1, t1: 2, speaker: 'A', text: 'jedna věta, která je opravdu hodně dlouhá a musí se rozdělit na víc řádků, aby šla přečíst' }],
    sounds: [{ t0: 5, t1: 7, kind: 'laugh' }],
    scenes: [],
  };
  const doc = buildProSubtitleDoc(watch, { mic: null, others: null }, { language: 'cs', funny: false, names });
  assert.equal(doc.language, 'cs');
  assert.ok(doc.lines.length >= 2);
  assert.ok(doc.lines.every((l) => l.speaker === SUB_ME && !l.fx));
  assert.ok(doc.lines.every((l) => l.text.length <= 64));
  // Dlouhou větu nejde přečíst za vteřinu - řádky trvají déle, než říkala AI.
  assert.ok(doc.lines.at(-1).t1 > 2);
  const quiet = buildProSubtitleDoc({ language: 'cs', speakers: [], lines: [], sounds: [], scenes: [{ t0: 0, t1: 4, text: 'načítání', interest: 0 }] }, { mic: [], others: [] }, { language: 'cs', names });
  assert.deepEqual(quiet.lines, []);
  assert.deepEqual(quiet.speakers.map((s) => s.id), [SUB_OTHERS]);
  assert.equal(quiet.scenes.length, 1);
  assert.ok(sanitizeSubtitleDoc(quiet));
});

test('co se v klipu děje: shrnutí od AI se uloží, spojí po kouscích a dostane se do titulků', () => {
  const only = proWatchFrom({ summary: '  Hráč\u0007 vyhraje kolo   na poslední chvíli. ' }, 30);
  assert.ok(only, 'samotné shrnutí stačí');
  assert.equal(only.summary, 'Hráč vyhraje kolo na poslední chvíli.');
  assert.equal(proWatchFrom({ summary: 'x'.repeat(900), lines: [{ t0: 1, t1: 2, speaker: 'A', text: 'ahoj' }] }, 30).summary.length, 400);
  const w = (summary) => ({ language: 'cs', speakers: [], lines: [], sounds: [], scenes: [], summary });
  assert.equal(mergeProWatch([{ offset: 0, watch: w('Začátek kola.') }]).summary, 'Začátek kola.');
  assert.equal(mergeProWatch([{ offset: 0, watch: w('Začátek.') }, { offset: 60, watch: w('Konec.') }]).summary, '[from 0 s] Začátek. [from 60 s] Konec.');
  assert.equal(mergeProWatch([{ offset: 0, watch: { ...w(''), summary: undefined } }]).summary, undefined);
});
