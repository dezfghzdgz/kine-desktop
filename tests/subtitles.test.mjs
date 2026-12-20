// Titulky (src/shared/subtitles.ts, src/shared/speech.ts): dokument, posun po zkrácení, soubor ASS,
// rozdělení hlasů do skupin, složení dokumentu z rozpoznané řeči. Text se nikdy neupravuje.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeLines, assColor, assText, assTime, buildAss, clusterVoices, cosine, centroid, displayText, matchVoices, sanitizeSubStyle, sanitizeSubtitleDoc, shiftSubtitleDoc, subAnchor, subFontPx, subtitlesOutdated, DEFAULT_SUB_STYLE, SUB_ENGINE, SUB_ENGINE_ACCURATE } from '../dist/esm/subtitles.js';
import { bleedFlags, bleedFrames, buildSubtitleDoc, classifyVoiceRange, cleanTimedSegments, distributeText, envelopeMatch, funnySound, FUNNY_SOUNDS, groupRanges, isNotSpeech, looksGarbled, loudnessEnvelope, ownVoiceLevel, placeTimedSegments, soundEventsFrom, soundScores, speechLanguageOf, speechTracksFor, splitLongSegment, stripVoiceCommand, voiceNoiseRanges, SPEECH_LANGUAGES, SPEECH_MODELS, SPEECH_MODEL_ORDER, SPEECH_REQUIRED } from '../dist/esm/speech.js';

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
    { id: 'p2', name: 'Kuba', color: '#00ff00', centroid: [0, 1, 0, 0, 0, 0, 0, 0], count: 1 },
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
  const { doc: made, voiceprints } = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [{ id: 'p2', name: 'Kuba', color: '#00ff00', centroid: v(1), count: 1 }], names });
  assert.deepEqual(made.speakers.map((s) => [s.id, s.name]), [['me', 'Hráč'], ['s1', 'Hlas 1'], ['s2', 'Kuba'], ['others', 'Ostatní']]);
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
  assert.deepEqual(distributeText('Hoď to sem, hoď to sem. Ano, přesně. No, vidíš. Říká člověk, co se nikdy nedívá na mapu?', [3.2, 0.6, 0.7, 1.8]), ['Hoď to sem, hoď to sem.', 'Ano, přesně.', 'No, vidíš.', 'Říká člověk, co se nikdy nedívá na mapu?']);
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

test('vtipné hlášky: co je nesrozumitelné a co je normální řeč', () => {
  for (const t of ['', '...', '-', 'a', 'aaaaaaaaaaaa', 'la la la la la la la', 'nanananananananana']) assert.equal(looksGarbled(t, 3), true, t);
  // Protažená slova, smích a opakování, jaké lidi opravdu říkají, zůstávají přesně tak, jak zazněly.
  for (const t of ['Neeeee!', 'Góóóól', 'hahaha', 'go go go go', 'No.', 'Ne ne ne, počkej', 'Jo']) assert.equal(looksGarbled(t, 5), false, t);
  // Každý jazyk rozpoznávání má svoje hlášky, stejný počet, bez prázdných.
  // Podle druhu zvuku: smích, křik, řeč beze slov.
  for (const lang of SPEECH_LANGUAGES) {
    for (const kind of ['laugh', 'shout', 'voices']) {
      assert.equal(FUNNY_SOUNDS[lang]?.[kind]?.length, FUNNY_SOUNDS.en[kind].length, `${lang} ${kind}`);
      assert.ok(FUNNY_SOUNDS[lang][kind].every((s) => s.trim().length >= 3 && !/[*{}\\]/.test(s)), `${lang} ${kind}`);
    }
  }
  assert.equal(funnySound('cs', 'shout', 0), FUNNY_SOUNDS.cs.shout[0]);
  assert.equal(funnySound('cs', 'laugh', FUNNY_SOUNDS.cs.laugh.length + 1), 'smích');
  assert.equal(funnySound('cs', 'voices', -1), FUNNY_SOUNDS.cs.voices.at(-1));
  assert.equal(funnySound('xx', 'laugh', 2), 'laughter', 'neznámý jazyk -> anglicky');
  // Smích není řev: hlášky se mezi druhy nepletou.
  assert.ok(!FUNNY_SOUNDS.cs.laugh.some((s) => FUNNY_SOUNDS.cs.shout.includes(s) || FUNNY_SOUNDS.cs.voices.includes(s)));
});

test('vtipné hlášky v titulcích: jen kde není nic, jen když jsou zapnuté', () => {
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const tracks = () => [
    {
      kind: 'mic',
      segments: [
        { t0: 0, t1: 2, text: 'Počkej, ještě ne' },
        { t0: 20, t1: 22, text: 'Neeeee!' },
      ],
    },
    {
      kind: 'game',
      segments: [
        { t0: 0.2, t1: 1.8, text: '' }, // přes to mluví hráč -> hláška by jen překážela
        { t0: 5, t1: 8, text: '' }, // nikdo jiný nemluví -> hláška
        { t0: 8.5, t1: 9.5, text: '...' }, // hned po předchozí -> nic (ne hlášku za hláškou)
        { t0: 12, t1: 12.4, text: '' }, // moc krátké
        { t0: 14, t1: 20, text: '*smích*' }, // popis od modelu se nechá, nejvýš 4 s
        { t0: 30, t1: 33, text: 'la la la la la la la' }, // model si vymýšlí
      ],
    },
  ];
  const off = buildSubtitleDoc(tracks(), { language: 'cs', people: null, profiles: [], names });
  assert.deepEqual(off.doc.lines.map((l) => l.text), ['Počkej, ještě ne', 'Neeeee!', 'la la la la la la la'], 'vypnuté: přesně to, co model napsal');
  assert.ok(!off.doc.speakers.some((s) => s.id === 'fx'));

  const on = buildSubtitleDoc(tracks(), { language: 'cs', people: null, profiles: [], names, funny: true });
  const fx = on.doc.lines.filter((l) => l.fx);
  assert.deepEqual(fx.map((l) => [l.t0, l.t1, l.speaker]), [[5, 8, 'fx'], [14, 18, 'fx'], [30, 33, 'fx']]);
  assert.equal(fx[1].text, '*smích*');
  // Úsek řeči, ze kterého nevyšlo ani slovo = "všichni naráz" (ne smích, ne řev).
  for (const l of [fx[0], fx[2]]) assert.ok(FUNNY_SOUNDS.cs.voices.includes(l.text.replace(/^\*|\*$/g, '')), l.text);
  assert.deepEqual(on.doc.lines.filter((l) => !l.fx).map((l) => l.text), ['Počkej, ještě ne', 'Neeeee!'], 'srozumitelná řeč zůstává');
  assert.ok(on.doc.speakers.some((s) => s.id === 'fx'));
  const clean = sanitizeSubtitleDoc(on.doc);
  assert.ok(clean && clean.lines.filter((l) => l.fx).length === 3, 'hlášky přežijí uložení');
  // V obraze: kurzívou a bez jména.
  const ass = buildAss(clean, { width: 1920, height: 1080, font: 'Arial' });
  assert.match(ass, /\{\\i1\}\*smích\*/);
  assert.equal(displayText(clean, clean.lines.find((l) => l.fx)).includes(':'), false);
});

test('hlas, který není řeč: hlasitá místa mimo řeč ano, tichý přeslech a krátké kousky ne', () => {
  const sr = 16000;
  const sec = (a, b) => ({ start: a * sr, end: b * sr });
  // Hlasitost podle času: řeč 0,05; smích v 6-8,5 s 0,09; tichý přeslech v 12-15 s 0,01; výkřik ve 20-20,5 s 0,2.
  const level = (t) => (t >= 6 && t < 8.5 ? 0.09 : t >= 12 && t < 15 ? 0.01 : t >= 20 && t < 20.5 ? 0.2 : 0.05);
  const rms = (start, end) => {
    let sum = 0;
    let n = 0;
    for (let i = start; i < end; i += 800) {
      sum += level(i / sr) ** 2;
      n++;
    }
    return Math.sqrt(sum / Math.max(1, n));
  };
  const speech = [sec(1, 5), sec(16, 19)];
  const loose = [sec(0.8, 8.5), sec(12, 15), sec(15.9, 20.5)];
  const noise = voiceNoiseRanges(loose, speech, sr, rms).map((r) => [r.start / sr, r.end / sr]);
  // Zůstane jen smích hned za řečí (od konce řeči + okraj); přeslech je tichý, výkřik kratší než 0,8 s... s okrajem 1,35 s a hlasitý.
  assert.equal(noise.length, 2);
  assert.ok(Math.abs(noise[0][0] - 5.15) < 0.01 && Math.abs(noise[0][1] - 8.5) < 0.01, JSON.stringify(noise));
  assert.ok(Math.abs(noise[1][0] - 19.15) < 0.01 && Math.abs(noise[1][1] - 20.5) < 0.01, JSON.stringify(noise));
  // Bez řeči ve stopě platí pevná mez hlasitosti; dlouhé místo se zkrátí na 6 s.
  assert.deepEqual(voiceNoiseRanges([sec(0, 20)], [], sr, () => 0.01), []);
  assert.deepEqual(voiceNoiseRanges([sec(0, 20)], [], sr, () => 0.05).map((r) => (r.end - r.start) / sr), [6]);
  assert.deepEqual(voiceNoiseRanges([], speech, sr, rms), []);
});

test('hláška za smích i přes cizí titulek, bez hlášek se smích nikam nepíše, bez modelu na zvuky se nevymýšlí', () => {
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const tracks = [
    { kind: 'mic', segments: [{ t0: 1, t1: 2, text: 'Tak jo' }, { t0: 5, t1: 7.5, text: '', noise: true }] },
    { kind: 'game', segments: [{ t0: 4, t1: 9, text: 'Tak to zkusíme ještě jednou, tentokrát pomalu.' }] },
  ];
  const off = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names });
  assert.equal(off.doc.lines.some((l) => l.fx), false);
  assert.equal(off.doc.lines.length, 2);
  // Hlas mimo řeč bez modelu na zvuky: nevíme, jestli je to smích, nebo řev - hláška se nevymýšlí (0.25.0).
  const unknown = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names, funny: true });
  assert.equal(unknown.doc.lines.some((l) => l.fx), false);
  assert.equal(unknown.doc.lines.length, 2);
  // Model na zvuky řekl "smích": hláška za smích i přes cizí titulek (ten ho nesmí zakrýt skoro celý).
  const laughing = [{ ...tracks[0], segments: [tracks[0].segments[0], { ...tracks[0].segments[1], sound: 'laugh' }] }, { kind: 'game', segments: [{ t0: 4, t1: 5.5, text: 'Tak to zkusíme ještě jednou.' }] }];
  const on = buildSubtitleDoc(laughing, { language: 'cs', people: null, profiles: [], names, funny: true });
  const fx = on.doc.lines.filter((l) => l.fx);
  assert.deepEqual(fx.map((l) => [l.t0, l.t1]), [[5, 7.5]]);
  assert.equal(on.doc.lines.filter((l) => !l.fx).length, 2);
});

// ---- časy od modelu, zvuky mimo řeč, přeslech (0.22.0) ------------------------------------------

test('věty s časem od modelu: značky mluvčích pryč, zacyklení pryč, jinak beze změny', () => {
  const clean = cleanTimedSegments([
    { start: 0, end: 2, text: ' - Hoď to sem. - Jasně.' },
    { start: 2, end: 3, text: 'Ne.' },
    { start: 3, end: 4, text: 'Ne.' },
    { start: 4, end: 5, text: 'Ne.' },
    { start: 5, end: 7, text: 'Tak jdeme dál.' },
    { start: 7, end: 8, text: '   ' },
    { start: 8, end: 9, text: 'Jo' },
    { start: 9, end: 10, text: 'jo.' },
    { start: 10, end: 12, text: 'Tohle je docela dlouhá věta o ničem' },
    { start: 12, end: 14, text: 'Tohle je docela dlouhá věta o ničem.' },
    { start: 14, end: 15, text: 'Počkej chvilku' },
    { start: 15, end: 16, text: 'počkej chvilku' },
    { start: 16, end: NaN, text: 'bez času' },
  ]);
  // Smyčka ("Ne." třikrát, "Jo jo", dlouhá věta dvakrát) zmizí celá; středně dlouhá věc dvakrát za sebou zůstane (lidi to říkají).
  assert.deepEqual(clean.map((s) => s.text), ['Hoď to sem. Jasně.', 'Tak jdeme dál.', 'Počkej chvilku', 'počkej chvilku']);
  assert.deepEqual(cleanTimedSegments([{ start: 1, end: 2, text: 'Ne.' }]).map((s) => s.text), ['Ne.'], 'jedno "Ne." je normální řeč');
  // Po zacyklení bývá konec useknutý: půlka věty na konci se zahodí (přepíše se znovu), celá věta zůstane.
  const cutOff = [{ start: 0, end: 1, text: 'Aha.' }, { start: 1, end: 2, text: 'Ne.' }, { start: 2, end: 3, text: 'Ne.' }, { start: 3, end: 4, text: 'Ne.' }];
  assert.deepEqual(cleanTimedSegments([...cutOff, { start: 4, end: 5, text: 'Počkej, já ti to uk' }]).map((s) => s.text), ['Aha.']);
  assert.deepEqual(cleanTimedSegments([...cutOff, { start: 4, end: 5, text: 'Počkej, já ti to ukážu.' }]).map((s) => s.text), ['Aha.', 'Počkej, já ti to ukážu.']);
  assert.deepEqual(cleanTimedSegments([{ start: 0, end: 1, text: 'Aha.' }, { start: 4, end: 5, text: 'Bez tečky na konci' }]).map((s) => s.text), ['Aha.', 'Bez tečky na konci'], 'bez smyčky se nic nezahazuje');
  // Pomlčka uvnitř slova a věty zůstává.
  assert.equal(cleanTimedSegments([{ start: 0, end: 1, text: 'To je tak-nějak divné - fakt.' }])[0].text, 'To je tak-nějak divné - fakt.');
});

test('věty s časem od modelu -> čas klipu: každá věta ve svém úseku řeči, ne o úsek vedle', () => {
  // Tři úseky řeči v klipu (2-4 s, 10-10,5 s, 20-26 s); ve spojeném zvuku leží hned za sebou (okraj 0,15 + 0,2 s, mezera 0,35 s).
  const pieces = [
    { at: 0, length: 2.35, from: 1.85, t0: 2, t1: 4 },
    { at: 2.7, length: 0.85, from: 9.85, t0: 10, t1: 10.5 },
    { at: 3.9, length: 6.35, from: 19.85, t0: 20, t1: 26 },
  ];
  const placed = placeTimedSegments(
    [
      { start: 0, end: 2, text: 'Hoď to sem.' },
      { start: 4, end: 6.5, text: 'Tohle nechám být.' },
      { start: 6.5, end: 9.6, text: 'Jdu radši domů.' },
    ],
    pieces
  );
  // Krátký úsek uprostřed (zvuk hry) nedostane nic - dřív dostal větu, která zazněla o deset vteřin později.
  assert.deepEqual(placed.empty, [1]);
  assert.deepEqual(placed.lines.map((l) => [l.piece, l.text]), [[0, 'Hoď to sem.'], [2, 'Tohle nechám být.'], [2, 'Jdu radši domů.']]);
  // První řádek se chytí začátku úseku, poslední jeho konce (čas od modelu bývá zaokrouhlený).
  assert.equal(placed.lines[0].t0, 2);
  assert.equal(placed.lines[0].t1, 4);
  assert.equal(placed.lines[1].t0, 20);
  assert.ok(Math.abs(placed.lines[1].t1 - 22.45) < 0.02, String(placed.lines[1].t1));
  assert.equal(placed.lines[2].t0, placed.lines[1].t1);
  assert.equal(placed.lines[2].t1, 26);
  // Řádky v jedné stopě se nepřekrývají a žádný není mimo svůj úsek.
  for (const l of placed.lines) assert.ok(l.t0 >= pieces[l.piece].t0 - 0.11 && l.t1 <= pieces[l.piece].t1 + 0.26 && l.t1 > l.t0, JSON.stringify(l));
});

test('věty s časem od modelu: věta přes dva úseky se rozdělí, čas na konci úseku se srovná', () => {
  const pieces = [
    { at: 0, length: 2.35, from: 0.85, t0: 1, t1: 3 },
    { at: 2.7, length: 3.35, from: 7.85, t0: 8, t1: 11 },
  ];
  const across = placeTimedSegments([{ start: 0.2, end: 5.8, text: 'Tak to zkusíme znovu, a tentokrát pořádně a pomalu.' }], pieces);
  assert.deepEqual(across.empty, []);
  assert.deepEqual(across.lines.map((l) => l.piece), [0, 1]);
  assert.equal(across.lines.map((l) => l.text).join(' '), 'Tak to zkusíme znovu, a tentokrát pořádně a pomalu.');
  assert.match(across.lines[0].text, /,$/, 'dělí se za čárkou');
  // Model dal větě čas až na samém konci úseku: řádek se vrátí tak, aby se dal stihnout přečíst.
  const late = placeTimedSegments([{ start: 3.1, end: 3.3, text: 'Dlouhá věta, která se za dvě desetiny říct nedá.' }], [{ at: 0, length: 3.35, from: 19.85, t0: 20, t1: 23 }]);
  assert.equal(late.lines.length, 1);
  assert.ok(late.lines[0].t1 - late.lines[0].t0 >= 2.3 && late.lines[0].t0 >= 20 && late.lines[0].t1 <= 23.26, JSON.stringify(late.lines[0]));
  // Věta, která celá padla do ticha mezi úseky, patří tomu bližšímu.
  const gap = placeTimedSegments([{ start: 2.4, end: 2.6, text: 'Jo.' }], pieces);
  assert.deepEqual(gap.lines.map((l) => l.piece), [0]);
  assert.deepEqual(placeTimedSegments([], pieces).empty, [0, 1]);
  assert.deepEqual(placeTimedSegments([{ start: 0, end: 1, text: 'x' }], []), { lines: [], empty: [] });
});

test('model na zvuky: řeč se přepisuje, smích a křik jsou zvuk, střelba se zahodí - mikrofon nikdy', () => {
  const s = (o) => ({ speech: 0, laugh: 0, shout: 0, gunfire: 0, explosion: 0, ...o });
  assert.deepEqual(soundScores([{ name: 'Speech', prob: 0.8 }, { name: 'Male speech, man speaking', prob: 0.3 }, { name: 'Snicker', prob: 0.4 }, { name: 'Laughter', prob: 0.2 }, { name: 'Machine gun', prob: 0.7 }, { name: 'Music', prob: 0.9 }, { name: 'Shout', prob: 'x' }]), s({ speech: 0.8, laugh: 0.4, gunfire: 0.7 }));
  assert.equal(classifyVoiceRange(s({ speech: 0.6, laugh: 0.5 })), 'speech', 'slova se smíchem se přepisují');
  assert.equal(classifyVoiceRange(s({ speech: 0.1, laugh: 0.35 })), 'laugh');
  assert.equal(classifyVoiceRange(s({ shout: 0.5, laugh: 0.3 })), 'shout');
  assert.equal(classifyVoiceRange(s({ gunfire: 0.8 })), 'drop', 'střelba není hlas');
  assert.equal(classifyVoiceRange(s({ explosion: 0.4, speech: 0.2 })), 'drop');
  assert.equal(classifyVoiceRange(s({})), 'drop', 'hudba, zvuky hry');
  assert.equal(classifyVoiceRange(s({ speech: 0.12 })), 'speech', 'nejistý úsek se radši přepíše');
  // V mikrofonu se nezahazuje nic: krátké slovo model na zvuky často nepozná a zahozenou řeč nic nevrátí.
  assert.equal(classifyVoiceRange(s({}), true), 'speech');
  assert.equal(classifyVoiceRange(s({ gunfire: 0.9 }), true), 'speech');
  assert.equal(classifyVoiceRange(s({ laugh: 0.6 }), true), 'laugh');
  // Model na zvuky je malý a navíc: bez něj přepis jede, stahuje se s ostatními.
  assert.ok(SPEECH_MODEL_ORDER.includes('tag') && !SPEECH_REQUIRED.includes('tag'));
  assert.ok(SPEECH_MODELS.tag.bytes < 40e6 && SPEECH_MODELS.tag.files.length === 2);
});

test('zvukové události z klouzavého okna: sousední okna splynou, smích a křik se nepletou', () => {
  const s = (o) => ({ speech: 0, laugh: 0, shout: 0, gunfire: 0, explosion: 0, ...o });
  const windows = [
    { t0: 0, t1: 1.5, scores: s({ speech: 0.9 }) },
    { t0: 5, t1: 6.5, scores: s({ laugh: 0.5 }) },
    { t0: 5.5, t1: 7, scores: s({ laugh: 0.4, shout: 0.1 }) },
    { t0: 6, t1: 7.5, scores: s({ laugh: 0.2 }) },
    { t0: 10, t1: 11.5, scores: s({ shout: 0.6, laugh: 0.35 }) },
    { t0: 20, t1: 21.5, scores: s({ gunfire: 0.7 }) },
    { t0: 20.5, t1: 22, scores: s({ gunfire: 0.5, explosion: 0.4 }) },
  ];
  assert.deepEqual(soundEventsFrom(windows, ['laugh', 'shout']), [{ t0: 5.25, t1: 6.75, kind: 'laugh' }, { t0: 10.25, t1: 11.25, kind: 'shout' }]);
  const all = soundEventsFrom(windows, ['laugh', 'shout', 'gunfire', 'explosion']);
  assert.deepEqual(all.filter((e) => e.kind === 'gunfire'), [{ t0: 20.25, t1: 21.75, kind: 'gunfire' }]);
  assert.deepEqual(all.filter((e) => e.kind === 'explosion'), [{ t0: 20.75, t1: 21.75, kind: 'explosion' }]);
  assert.deepEqual(soundEventsFrom([], ['laugh']), []);
});

test('přeslech v mikrofonu: tichý úsek, který kopíruje druhou stopu, není hráčova řeč', () => {
  // Obálky po 10 ms: druhá stopa "mluví" v 1-3 s a 6-8 s; mikrofon v 1-3 s jen potichu opakuje (přeslech, o 20 ms později), ve 4-5 s a 6-8 s mluví hráč sám.
  const n = 1000;
  const other = new Float32Array(n);
  const mic = new Float32Array(n);
  const wave = (i) => 0.06 + 0.05 * Math.sin(i / 7) + 0.03 * Math.sin(i / 2.3);
  for (let i = 100; i < 300; i++) other[i] = wave(i);
  for (let i = 600; i < 800; i++) other[i] = wave(i * 1.7);
  for (let i = 102; i < 302; i++) mic[i] = other[i - 2] * 0.05;
  for (let i = 400; i < 500; i++) mic[i] = 0.05 + 0.03 * Math.sin(i / 3.1);
  for (let i = 600; i < 800; i++) mic[i] = 0.05 + 0.03 * Math.cos(i / 4.7);
  const ranges = [[100, 300], [400, 500], [600, 800]];
  const stats = ranges.map(([a, b]) => {
    let sum = 0;
    for (let i = a; i < b; i++) sum += mic[i] * mic[i];
    return { rms: Math.sqrt(sum / (b - a)), match: envelopeMatch(mic, other, a, b) };
  });
  assert.ok(stats[0].match > 0.95 && stats[1].match < 0.5 && stats[2].match < 0.5, JSON.stringify(stats));
  assert.deepEqual(bleedFlags(stats), [true, false, false]);
  assert.ok(ownVoiceLevel(stats) > 0.04);
  // Hlasitý úsek, který druhou stopu kopíruje (hráč mluví zároveň s někým), přeslech není.
  assert.deepEqual(bleedFlags([{ rms: 0.05, match: 0.1 }, { rms: 0.045, match: 0.9 }]), [false, false]);
  // Klip, kde hráč sám nemluví: rozhodne pevná mez hlasitosti.
  assert.deepEqual(bleedFlags([{ rms: 0.004, match: 0.95 }, { rms: 0.05, match: 0.95 }]), [true, false]);
  // Uvnitř úseku: ztlumí se jen tichá kopie druhé stopy, hráčova řeč zůstane celá.
  const mask = bleedFrames(mic, other, ownVoiceLevel(stats));
  const count = (a, b) => { let c = 0; for (let i = a; i < b; i++) c += mask[i]; return c; };
  assert.ok(count(110, 290) >= 170, `přeslech ztlumen: ${count(110, 290)}`);
  assert.equal(count(400, 500), 0);
  assert.equal(count(600, 800), 0);
  // Obálka: efektivní hodnota po 10 ms.
  const env = loudnessEnvelope(new Float32Array(480).fill(0.5), 160);
  assert.equal(env.length, 3);
  assert.ok(Math.abs(env[1] - 0.5) < 1e-6);
});

test('hlasový povel na konci věty z mikrofonu do titulků nepatří', () => {
  assert.equal(stripVoiceCommand('Kine clip that.'), '');
  assert.equal(stripVoiceCommand('Pane klip det.'), '');
  assert.equal(stripVoiceCommand('No nic, kino Clipnet.'), 'No nic');
  assert.equal(stripVoiceCommand('Dobře, tak kineclip, dead'), 'Dobře, tak');
  assert.equal(stripVoiceCommand('Paráda, tohle klip dát!'), 'Paráda');
  // Slovo "klip" jinde ve větě zůstává.
  assert.equal(stripVoiceCommand('Ten klip dám na Kine.'), 'Ten klip dám na Kine.');
  assert.equal(stripVoiceCommand('Udělej z toho klip.'), 'Udělej z toho klip.');
  assert.equal(stripVoiceCommand('Počkej, ještě ne'), 'Počkej, ještě ne');
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const tracks = [
    { kind: 'mic', segments: [{ t0: 1, t1: 2, text: 'Tak jo.' }, { t0: 28, t1: 30, text: 'Kine clip that.' }, { t0: 20, t1: 22, text: 'Pěkný, kine klip det' }] },
    { kind: 'game', segments: [{ t0: 5, t1: 7, text: 'Dej mi ten klip dát.' }] },
  ];
  const on = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names, voiceCommands: true, funny: true });
  // Z mikrofonu povel zmizí (a nevznikne za něj hláška), cizí věta ze zvuku hry zůstává, jak je.
  assert.deepEqual(on.doc.lines.map((l) => l.text), ['Tak jo.', 'Dej mi ten klip dát.', 'Pěkný']);
  const off = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names });
  assert.equal(off.doc.lines.length, 4, 'bez hlasových povelů se nic nevynechává');
});

test('zvuky v titulcích: smích má svoji hlášku, střelba žádnou, události jdou do dokumentu', () => {
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const tracks = [
    { kind: 'mic', segments: [{ t0: 1, t1: 3, text: 'Hoď to tam.' }, { t0: 6.2, t1: 8, text: '', noise: true, sound: 'laugh' }] },
    {
      kind: 'game',
      segments: [
        { t0: 6, t1: 9, text: '', noise: true, sound: 'laugh' },
        { t0: 12, t1: 15, text: '', noise: true, sound: 'gunfire' },
        { t0: 14, t1: 15, text: '', noise: true, sound: 'explosion' },
        { t0: 20, t1: 22, text: '', noise: true, sound: 'shout' },
        { t0: 30, t1: 33, text: '' },
      ],
    },
  ];
  const on = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names, funny: true });
  const fx = on.doc.lines.filter((l) => l.fx);
  assert.deepEqual(fx.map((l) => l.t0), [6, 20, 30], 'smích jednou (ne za každou stopu), křik, řeč beze slov; střelba nic');
  const bare = (l) => l.text.replace(/^\*|\*$/g, '');
  assert.ok(FUNNY_SOUNDS.cs.laugh.includes(bare(fx[0])), fx[0].text);
  assert.ok(FUNNY_SOUNDS.cs.shout.includes(bare(fx[1])), fx[1].text);
  assert.ok(FUNNY_SOUNDS.cs.voices.includes(bare(fx[2])), fx[2].text);
  // Události: stejný smích z obou stop je jeden; střelba a výbuch jsou tam taky (pro plán sestřihu).
  assert.deepEqual(on.doc.events, [{ t0: 6, t1: 9, kind: 'laugh' }, { t0: 12, t1: 15, kind: 'gunfire' }, { t0: 14, t1: 15, kind: 'explosion' }, { t0: 20, t1: 22, kind: 'shout' }]);
  // Bez hlášek: žádný řádek navíc, události zůstávají.
  const off = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names });
  assert.deepEqual(off.doc.lines.map((l) => l.text), ['Hoď to tam.']);
  assert.equal(off.doc.events.length, 4);
  // Události přežijí uložení a posunou se se zkrácením klipu; nesmysl se zahodí.
  const saved = sanitizeSubtitleDoc({ ...on.doc, events: [...on.doc.events, { t0: 5, t1: 4, kind: 'laugh' }, { t0: 1, t1: 2, kind: 'neco' }] });
  assert.equal(saved.events.length, 4);
  const cut = shiftSubtitleDoc(saved, 5, 16, 1);
  assert.deepEqual(cut.events, [{ t0: 1, t1: 4, kind: 'laugh' }, { t0: 7, t1: 10, kind: 'gunfire' }, { t0: 9, t1: 10, kind: 'explosion' }]);
  assert.equal(shiftSubtitleDoc(saved, 40, 50, 1).events, undefined);
  // Smích, který celý leží pod větou, hlášku nedostane.
  const under = buildSubtitleDoc([{ kind: 'game', segments: [{ t0: 1, t1: 6, text: 'Tohle je dlouhá věta, u které se někdo směje.' }, { t0: 2, t1: 3.5, text: '', noise: true, sound: 'laugh' }] }], { language: 'cs', people: null, profiles: [], names, funny: true });
  assert.equal(under.doc.lines.filter((l) => l.fx).length, 0);
  assert.equal(under.doc.events.length, 1);
});

test('verze rozpoznávání: staré automatické titulky se vytvoří znovu, ručně upravené nikdy', () => {
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const tracks = [{ kind: 'mic', segments: [{ t0: 1, t1: 2, text: 'Tak jo.' }] }];
  const fresh = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names }).doc;
  assert.equal(fresh.engine, SUB_ENGINE);
  assert.equal(buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names, engine: SUB_ENGINE_ACCURATE }).doc.engine, SUB_ENGINE_ACCURATE);
  const old = { ...fresh };
  delete old.engine;
  assert.equal(subtitlesOutdated(old), true, 'titulky z 0.19-0.21 (věty i o několik vteřin vedle)');
  assert.equal(subtitlesOutdated(fresh), false);
  assert.equal(subtitlesOutdated({ ...old, edited: true }), false, 'co hráč opravil, se nepřepisuje');
  assert.equal(subtitlesOutdated(null), false);
  // Hráč zapnul přesnější přepis: titulky z rychlého modelu se vytvoří znovu; ty z přesnějšího zůstanou i po vypnutí.
  assert.equal(subtitlesOutdated(fresh, SUB_ENGINE_ACCURATE), true);
  assert.equal(subtitlesOutdated({ ...fresh, engine: SUB_ENGINE_ACCURATE }, SUB_ENGINE), false);
  // Verze i značka "upraveno" přežijí uložení; nesmysl ne.
  const saved = sanitizeSubtitleDoc({ ...fresh, edited: true });
  assert.equal(saved.engine, SUB_ENGINE);
  assert.equal(saved.edited, true);
  assert.equal(sanitizeSubtitleDoc({ ...fresh, engine: 'x', edited: 'ano' }).engine, undefined);
  assert.equal(sanitizeSubtitleDoc({ ...fresh, engine: 'x', edited: 'ano' }).edited, undefined);
});

// ---- 0.25.0: nápisy AI sestřihu, co se v klipu děje, "jen já", smích vs. křik -------------------

test('ASS: nápisy AI sestřihu vlastním stylem nahoře, s naskočením; jen nápisy bez řádků titulků', () => {
  const d = sanitizeSubtitleDoc(doc());
  const ass = buildAss(d, { width: 1920, height: 1080, font: 'Arial', titles: [{ t0: 0.1, t1: 1.9, text: 'CO {\\b1} TO BYLO' }, { t0: 2, t1: 1, text: 'špatný čas' }] });
  assert.match(ass, /\nStyle: t_title,Arial,\d+,&H004AE1FF,/);
  assert.match(ass, /,8,\d+,\d+,108,1\n/);
  assert.match(ass, /Dialogue: 1,0:00:00\.10,0:00:01\.90,t_title,,0,0,0,,\{\\fad\(120,180\)\\fscx130\\fscy130\\t\(0,160,\\fscx100\\fscy100\)\}CO \(\/b1\) TO BYLO\n/);
  assert.equal(ass.includes('špatný čas'), false);
  const empty = buildAss({ ...d, lines: [] }, { width: 1280, height: 720, font: 'Arial', titles: [{ t0: 0.1, t1: 1.5, text: 'GG' }] });
  assert.match(empty, /t_title,,0,0,0,,\{[^}]+\}GG/);
  assert.equal(buildAss(d, { width: 1920, height: 1080, font: 'Arial' }).includes('t_title'), false);
});

test('co se v klipu děje (od AI, která video zhlédla): uloží se očištěné, nejvýš 1200 znaků', () => {
  assert.equal(sanitizeSubtitleDoc({ ...doc(), summary: '  Kamarád\nspadne z mostu.  ' }).summary, 'Kamarád spadne z mostu.');
  assert.equal(sanitizeSubtitleDoc({ ...doc(), summary: 'x'.repeat(5000) }).summary.length, 1200);
  assert.equal('summary' in sanitizeSubtitleDoc({ ...doc(), summary: 42 }), false);
  assert.equal('summary' in sanitizeSubtitleDoc({ ...doc(), summary: '   ' }), false);
});

test('"jen já": řeč ze hry se s mikrofonem nepřepisuje, bez mikrofonu je všechno hráčovo', () => {
  const names = { me: 'Hráč', voice: (n) => `Hlas ${n}`, others: 'Ostatní' };
  const tracks = [
    { kind: 'mic', segments: [{ t0: 1, t1: 2, text: 'Jdeme na to' }] },
    { kind: 'game', segments: [{ t0: 3, t1: 5, text: 'Mise splněna, vojáku.' }, { t0: 6, t1: 7.5, text: '', noise: true, sound: 'laugh' }] },
  ];
  const all = buildSubtitleDoc(tracks, { language: 'cs', people: null, profiles: [], names });
  assert.ok(all.doc.lines.some((l) => l.text.includes('Mise splněna')));
  const me = buildSubtitleDoc(tracks, { language: 'cs', people: 0, profiles: [], names, funny: true });
  assert.deepEqual(me.doc.lines.filter((l) => !l.fx).map((l) => l.text), ['Jdeme na to']);
  assert.equal(me.doc.lines.filter((l) => l.fx).length, 1, 'smích (model na zvuky) zůstane jako hláška');
  assert.deepEqual(me.doc.speakers.map((s) => s.id).filter((id) => id !== 'fx'), ['me']);
  const solo = buildSubtitleDoc([{ kind: 'game', segments: [{ t0: 1, t1: 3, text: 'Tohle je jediná stopa' }] }], { language: 'cs', people: 0, profiles: [], names });
  assert.deepEqual(solo.doc.lines.map((l) => [l.speaker, l.text]), [['me', 'Tohle je jediná stopa']]);
});

test('smích vs. křik: nejistý smích není "řev", jasný křik ano', () => {
  const s = (o) => ({ speech: 0, laugh: 0, shout: 0, gunfire: 0, explosion: 0, ...o });
  assert.equal(classifyVoiceRange(s({ laugh: 0.32, shout: 0.4 })), 'laugh', 'smích se často plete s křikem');
  assert.notEqual(classifyVoiceRange(s({ laugh: 0.3, shout: 0.42 })), 'shout', 'nejisté = žádný řev');
  assert.equal(classifyVoiceRange(s({ shout: 0.7, laugh: 0.1 })), 'shout');
  assert.equal(classifyVoiceRange(s({ laugh: 0.15, shout: 0.2 })), 'speech', 'slabé = radši přepsat');
  const windows = [{ t0: 0, t1: 1.5, scores: s({ laugh: 0.3, shout: 0.38 }) }];
  assert.deepEqual(soundEventsFrom(windows, ['laugh', 'shout']).map((e) => e.kind), ['laugh']);
});

test('stejný hlas má v sestřihu z více klipů stejnou barvu', async () => {
  const { unifyVoiceColors, speakerColor } = await import('../dist/esm/subtitles.js');
  const sp = (id, color, voice = null) => ({ id, name: id, color, voice });
  const doc = (speakers) => ({ version: 1, language: 'cs', lines: [], speakers, style: {}, burn: true });
  const A = [1, 0, 0], B = [0, 1, 0], C = [0, 0, 1];
  const out = unifyVoiceColors([
    { doc: doc([sp('me', '#ffffff'), sp('s1', '#ffd84a'), sp('s2', '#5ad1ff')]), prints: { s1: A, s2: B } },
    // V druhém klipu jsou hlasy v opačném pořadí a přibyl třetí.
    { doc: doc([sp('s1', '#ffd84a'), sp('s2', '#5ad1ff'), sp('s3', '#7dff8a')]), prints: { s1: [0.1, 0.9, 0], s2: [0.95, 0.05, 0], s3: C } },
    // Hlas bez otisku zůstává, jak byl.
    { doc: doc([sp('s1', '#123456')]), prints: {} },
  ]);
  const color = (d, id) => out[d].speakers.find((s) => s.id === id).color;
  assert.equal(color(0, 'me'), '#ffffff');
  assert.equal(color(1, 's2'), color(0, 's1'), 'hlas A');
  assert.equal(color(1, 's1'), color(0, 's2'), 'hlas B');
  assert.notEqual(color(0, 's1'), color(0, 's2'));
  assert.ok(![color(0, 's1'), color(0, 's2')].includes(color(1, 's3')), 'třetí hlas má vlastní barvu');
  assert.notEqual(color(1, 's3'), speakerColor(0));
  assert.equal(color(2, 's1'), '#123456');
});
