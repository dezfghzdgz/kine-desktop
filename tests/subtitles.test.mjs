// Titulky (src/shared/subtitles.ts, src/shared/speech.ts): dokument, posun po zkrácení, soubor ASS,
// rozdělení hlasů do skupin, složení dokumentu z rozpoznané řeči. Text se nikdy neupravuje.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeLines, assColor, assText, assTime, buildAss, clusterVoices, cosine, centroid, displayText, matchVoices, sanitizeSubStyle, sanitizeSubtitleDoc, shiftSubtitleDoc, subAnchor, subFontPx, DEFAULT_SUB_STYLE } from '../dist/esm/subtitles.js';
import { buildSubtitleDoc, distributeText, groupRanges, isNotSpeech, speechLanguageOf, speechTracksFor, splitLongSegment, SPEECH_MODELS } from '../dist/esm/speech.js';

const doc = () => ({
  version: 1,
  language: 'cs',
  burn: true,
  style: { ...DEFAULT_SUB_STYLE },
  speakers: [
    { id: 'me', name: 'Hráč', color: '#ffffff' },
    { id: 's1', name: 'Hlas 1', color: '#ffd84a' },
  ],
  lines: [
    { id: 'a', t0: 1, t1: 3, text: 'Počkej, ještě ne', speaker: 'me' },
    { id: 'b', t0: 2.5, t1: 4, text: 'jakože gól {fakt}', speaker: 's1' },
    { id: 'c', t0: 10, t1: 12, text: 'Ano, přesně', speaker: 'me' },
  ],
});

test('dokument: neznámá pole pryč, řádky podle času, cizí mluvčí na posledního', () => {
  const clean = sanitizeSubtitleDoc({
    lines: [
      { id: 'x', t0: 5, t1: 6, text: 'druhý', speaker: 'nikdo', hack: 1 },
      { id: 'y', t0: 1, t1: 2, text: 'první', speaker: 'me' },
      { id: 'z', t0: 3, t1: 3, text: 'nulová délka', speaker: 'me' },
      { id: 'w', t0: -1, t1: 2, text: 'záporný čas', speaker: 'me' },
    ],
    speakers: [{ id: 'me', name: ' Hráč\n', color: 'red' }, { id: 'others', name: '', color: '#AABBCC' }, { id: '../x', name: 'zlo', color: '#000000' }],
    style: { size: 99, position: 'vedle', box: 1 },
    burn: false,
  });
  assert.deepEqual(clean.lines.map((l) => [l.text, l.speaker]), [['první', 'me'], ['druhý', 'others']]);
  assert.deepEqual(clean.speakers.map((s) => [s.id, s.name, s.color]), [['me', 'Hráč', '#ffffff'], ['others', '', '#aabbcc']]);
  assert.deepEqual(clean.style, { size: 10, y: 94, outline: true, box: false, uppercase: false, names: false });
  assert.equal(clean.burn, false);
  assert.equal(sanitizeSubtitleDoc({ lines: 'ne' }), null);
  assert.equal(sanitizeSubtitleDoc(null), null);
});

test('text se nemění: překlepy, nespisovná slova i závorky zůstávají v dokumentu', () => {
  const clean = sanitizeSubtitleDoc(doc());
  assert.equal(clean.lines[1].text, 'jakože gól {fakt}');
  assert.equal(clean.lines[0].text, 'Počkej, ještě ne');
});

test('náhled: které řádky jsou vidět v daném čase (i dva naráz)', () => {
  const d = sanitizeSubtitleDoc(doc());
  assert.deepEqual(activeLines(d, 0.5).map((l) => l.id), []);
  assert.deepEqual(activeLines(d, 2.7).map((l) => l.id), ['a', 'b']);
  assert.deepEqual(activeLines(d, 3.5).map((l) => l.id), ['b']);
  assert.deepEqual(activeLines(null, 1), []);
});

test('posun po zkrácení a zrychlení: jen řádky ve výběru, časy od nového začátku', () => {
  const d = sanitizeSubtitleDoc(doc());
  const cut = shiftSubtitleDoc(d, 2, 11, 1);
  assert.deepEqual(cut.lines.map((l) => [l.id, l.t0, l.t1]), [['a', 0, 1], ['b', 0.5, 2], ['c', 8, 9]]);
  const fast = shiftSubtitleDoc(d, 0, 12, 2);
  assert.deepEqual(fast.lines.map((l) => [l.t0, l.t1]), [[0.5, 1.5], [1.25, 2], [5, 6]]);
  assert.equal(shiftSubtitleDoc(d, 4.5, 9, 1).lines.length, 0);
});

test('ASS: barva na mluvčího, časy, žádné vlastní značky z textu', () => {
  assert.equal(assColor('#ffd84a'), '&H004AD8FF');
  assert.equal(assTime(3725.129), '1:02:05.13');
  assert.equal(assText('a {\\b1}tučně\\N\nb'), 'a (/b1)tučně/N\\Nb');
  const d = sanitizeSubtitleDoc(doc());
  d.style.names = true;
  const ass = buildAss(d, { width: 1920, height: 1080, font: 'DejaVu Sans' });
  assert.match(ass, /PlayResX: 1920\nPlayResY: 1080/);
  assert.match(ass, /Style: s_me,DejaVu Sans,59,&H00FFFFFF,/);
  assert.match(ass, /Style: s_s1,DejaVu Sans,59,&H004AD8FF,/);
  assert.match(ass, /Dialogue: 0,0:00:01\.00,0:00:03\.00,s_me,,0,0,0,,Hráč: Počkej, ještě ne/);
  assert.match(ass, /Dialogue: 0,0:00:02\.50,0:00:04\.00,s_s1,,0,0,0,,Hlas 1: jakože gól \(fakt\)/);
  assert.equal(displayText({ ...d, style: { ...d.style, names: false, uppercase: true } }, d.lines[0]), 'POČKEJ, JEŠTĚ NE');
  // Podklad pod textem a poloha nahoře.
  d.style.box = true;
  d.style.y = 6;
  assert.match(buildAss(d, { width: 1080, height: 1920, font: 'Arial' }), /,3,\d+,0,8,54,54,115,1\n/);
});

test('poloha a velikost: posuvník 4-96 %, starší "nahoře / uprostřed / dole", na výšku menší písmo', () => {
  // Starší titulky (0.19.0) měly jen tři polohy.
  assert.equal(sanitizeSubStyle({ position: 'top' }).y, 6);
  assert.equal(sanitizeSubStyle({ position: 'middle' }).y, 50);
  assert.equal(sanitizeSubStyle({ position: 'bottom' }).y, 94);
  assert.equal(sanitizeSubStyle({ y: 30, position: 'bottom' }).y, 30, 'nová poloha má přednost');
  assert.equal(sanitizeSubStyle({ y: 500 }).y, 96);
  assert.equal(sanitizeSubStyle({ y: -3 }).y, 4);
  // Nad polovinou drží horní okraj, od poloviny spodní.
  assert.deepEqual(subAnchor({ y: 10 }), { top: true, margin: 10 });
  assert.deepEqual(subAnchor({ y: 80 }), { top: false, margin: 20 });
  // Na šířku jako dřív (z výšky), na výšku z šířky - řádek se musí vejít.
  assert.equal(subFontPx(1920, 1080, 5.5), 59);
  assert.equal(subFontPx(1080, 1920, 5.5), 45);
  assert.equal(subFontPx(450, 800, 5.5), 19);
  const d = sanitizeSubtitleDoc(doc());
  d.style.y = 70;
  const wide = buildAss(d, { width: 1920, height: 1080, font: 'Arial' });
  const tall = buildAss(d, { width: 1080, height: 1920, font: 'Arial' });
  assert.match(wide, /Style: s_me,Arial,59,.*,2,96,96,324,1\n/);
  assert.match(tall, /Style: s_me,Arial,45,.*,2,54,54,576,1\n/);
});

test('hlasy: dva lidi se rozdělí, šum zůstane stranou, počet lidí jde vynutit', () => {
  const a = [1, 0, 0, 0, 0, 0, 0, 0];
  const b = [0, 1, 0, 0, 0, 0, 0, 0];
  const near = (v, e) => v.map((x, i) => x + (i === 7 ? e : 0));
  const vectors = [near(a, 0.1), near(b, 0.05), near(a, 0.2), near(b, 0.15), near(a, 0.05), [0, 0, 1, 0, 0, 0, 0, 0]];
  assert.deepEqual(clusterVoices(vectors, { threshold: 0.5, minSize: 2 }), [0, 1, 0, 1, 0, -1]);
  // Šum se přidá k nejbližší skupině jen když je jí dost podobný.
  assert.deepEqual(clusterVoices(vectors, { threshold: 0.5, minSize: 2, attach: 0.9 }), [0, 1, 0, 1, 0, -1]);
  // Vynucený počet: všechno do jedné skupiny.
  assert.deepEqual(clusterVoices(vectors, { threshold: 0.5, maxClusters: 1 }), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(clusterVoices([], { threshold: 0.5 }), []);
  assert.ok(Math.abs(cosine(a, near(a, 0.1)) - 0.995) < 0.01);
  const c = centroid([a, near(a, 0.2)]);
  assert.ok(cosine(c, a) > 0.99);
});

test('zapamatované hlasy: skupina dostane jméno nejpodobnějšího profilu, každý profil jen jednou', () => {
  const profiles = [
    { id: 'p1', name: 'Honza', color: '#ff0000', centroid: [1, 0, 0, 0, 0, 0, 0, 0], count: 3 },
    { id: 'p2', name: 'Vojta', color: '#00ff00', centroid: [0, 1, 0, 0, 0, 0, 0, 0], count: 1 },
  ];
  const got = matchVoices([[0.9, 0.1, 0, 0, 0, 0, 0, 0], [0.8, 0.2, 0, 0, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0, 0, 0]], profiles, 0.42);
  assert.deepEqual(got.map((p) => p?.name ?? null), ['Honza', null, null]);
});

test('rozpoznaná řeč -> titulky: mikrofon jsem já, ostatní podle hlasu, výmysly modelu pryč', () => {
  const v = (i) => Array.from({ length: 8 }, (_, k) => (k === i ? 1 : 0));
  const tracks = [
    { kind: 'mic', segments: [{ t0: 1, t1: 2, text: 'Počkej, ještě ne' }, { t0: 20, t1: 21, text: 'Titulky vytvořil JohnyX' }] },
    {
      kind: 'game',
      segments: [
        { t0: 3, t1: 5, text: 'Jsem první!', emb: v(0) },
        { t0: 6, t1: 8, text: 'Stačí se dívat na mapu', emb: v(1) },
        { t0: 9, t1: 11, text: 'Výborně', emb: v(0) },
        { t0: 12, t1: 14, text: 'No jo', emb: v(1) },
        { t0: 14.2, t1: 14.8, text: 'jasně' },
        { t0: 30, t1: 30.6, text: 'cože' },
        { t0: 40, t1: 42, text: '*smích*', emb: v(2) },
      ],
    },
  ];
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const { doc: made, voiceprints } = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [{ id: 'p2', name: 'Vojta', color: '#00ff00', centroid: v(1), count: 1 }], names });
  assert.deepEqual(made.speakers.map((s) => [s.id, s.name]), [['me', 'Hráč'], ['s1', 'Hlas 1'], ['s2', 'Vojta'], ['others', 'Ostatní']]);
  assert.equal(made.speakers[2].voice, 'p2');
  assert.equal(made.speakers[2].color, '#00ff00');
  assert.deepEqual(made.lines.map((l) => [l.speaker, l.text]), [
    ['me', 'Počkej, ještě ne'],
    ['s1', 'Jsem první!'],
    ['s2', 'Stačí se dívat na mapu'],
    ['s1', 'Výborně'],
    ['s2', 'No jo'],
    ['s2', 'jasně'],
    ['others', 'cože'],
  ]);
  assert.deepEqual(Object.keys(voiceprints), ['s1', 's2']);
  assert.ok(sanitizeSubtitleDoc(made), 'výsledek projde kontrolou dokumentu');
  // Jedna smíchaná stopa (starší klip): nikdo není "já".
  const mix = buildSubtitleDoc([{ kind: 'mix', segments: [{ t0: 0, t1: 2, text: 'ahoj', emb: v(0) }] }], { language: 'en', people: 1, profiles: [], names });
  assert.deepEqual(mix.doc.speakers.map((s) => s.id), ['s1']);
});

test('co není řeč a dělení dlouhých úseků', () => {
  for (const t of ['', '...', '*smích*', '(hudba)', '[zvuk]', 'Titulky vytvořil JohnyX', 'www.titulky.com', 'Thanks for watching!']) assert.equal(isNotSpeech(t), true, t);
  for (const t of ['kurva', 'no', 'Počkej', 'title screen']) assert.equal(isNotSpeech(t), false, t);
  const parts = splitLongSegment({ t0: 10, t1: 20, text: 'Ty jsi mi sebral poslední život, ale já jsem tam byl první, takže to fakt nechápu, proč to děláš pořád dokola.' });
  assert.ok(parts.length >= 2);
  assert.equal(parts.map((p) => p.text).join(' '), 'Ty jsi mi sebral poslední život, ale já jsem tam byl první, takže to fakt nechápu, proč to děláš pořád dokola.');
  assert.equal(parts[0].t0, 10);
  assert.equal(parts.at(-1).t1, 20);
  assert.ok(parts.every((p) => p.text.length <= 64 && p.t1 > p.t0));
});

test('přepis víc úseků naráz: skupiny do 26 s a text zpátky po větách', () => {
  const sr = 16000;
  const ranges = Array.from({ length: 10 }, (_, i) => ({ start: i * 10 * sr, end: (i * 10 + 6) * sr }));
  assert.deepEqual(groupRanges(ranges, sr).map((g) => g.length), [4, 4, 2]);
  assert.deepEqual(distributeText('Jeď doleva, jeď doleva. Ano, přesně. No, vidíš. Říká člověk, co se nikdy nedívá na mapu?', [3.2, 0.6, 0.7, 1.8]), ['Jeď doleva, jeď doleva.', 'Ano, přesně.', 'No, vidíš.', 'Říká člověk, co se nikdy nedívá na mapu?']);
  assert.deepEqual(distributeText('jedna dvě tři čtyři pět šest', [1, 1, 1]).join(' '), 'jedna dvě tři čtyři pět šest');
  assert.deepEqual(distributeText('Ahoj.', [1, 1, 1]), ['Ahoj.', '', '']);
  assert.deepEqual(distributeText('', [1, 2]), ['', '']);
  assert.deepEqual(distributeText('celé jednomu', [4]), ['celé jednomu']);
});

test('stopy klipu a jazyk řeči', () => {
  assert.deepEqual(speechTracksFor(['mix', 'game', 'mic']), [{ kind: 'mic', index: 2, voices: false }, { kind: 'game', index: 1, voices: true }]);
  assert.deepEqual(speechTracksFor(['mix', 'game', 'mic', 'chat']).map((t) => [t.kind, t.index]), [['mic', 2], ['game', 3]]);
  assert.deepEqual(speechTracksFor(undefined), [{ kind: 'mix', index: 0, voices: true }]);
  // Jazyk se pozná z řeči; ručně jde vybrat jen známý. Starší "podle appky" = poznat z řeči.
  assert.equal(speechLanguageOf('auto'), 'auto');
  assert.equal(speechLanguageOf('app'), 'auto');
  assert.equal(speechLanguageOf('de'), 'de');
  assert.equal(speechLanguageOf('xx'), 'auto');
  assert.equal(speechLanguageOf(undefined), 'auto');
  // Adresy modelů jen z vydání projektu na GitHubu a s otiskem.
  for (const spec of Object.values(SPEECH_MODELS)) {
    assert.match(spec.url, /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\//);
    assert.match(spec.sha256, /^[0-9a-f]{64}$/);
    assert.ok(spec.bytes > 100000 && spec.files.length >= 1);
  }
});
