import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiWordsTextOf, dressStory, dressWords, keepWords, placeWords, quotesOf, rebeatWords, retextWords, spokenWords, storyCuts, wordLines, wordsIntoCuts } from '../dist/esm/aiWords.js';
import { cutOutputSeconds, sanitizeCutFx, shiftCutStart, styleBrief, wordTitles } from '../dist/esm/aiEffects.js';
import { buildAss, DEFAULT_SUB_STYLE } from '../dist/esm/subtitles.js';
import { finalMixArgs } from '../dist/esm/editPlan.js';

const line = (t0, t1, text, who = 'A') => ({ t0, t1, who, text });
const cut = (start, end, x = {}) => ({ clip: 'a', start, end, note: '', ...x });

test('text slov: řádky zůstanou, řídicí znaky a značky ASS ne', () => {
  assert.equal(aiWordsTextOf('jede  to\r\n\n\n{\\b1}dál\u0007'), 'jede to\nb1 dál ');
  assert.deepEqual(wordLines('jede to\n\ndál'), [['jede', 'to'], ['dál']]);
  assert.equal(aiWordsTextOf(null), '');
});

test('slova řeči: časy podle délky, věta mimo střih vypadne, dva naráz ne', () => {
  const w = spokenWords(cut(10, 14), [line(10.3, 12.3, 'tak pojď sem hned'), line(13.5, 17, 'tahle už se nevejde'), line(11, 12, 'přes sebe', 'B')]);
  assert.deepEqual(w.map((x) => x.text), ['tak', 'pojď', 'sem', 'hned']);
  assert.ok(Math.abs(w[0].at - 0.3) < 0.02);
  assert.ok(w.every((x, i) => i === 0 || x.at > w[i - 1].at) && w[3].at < 2.3);
});

test('slova na doby: každé přesně na době, ve správném pořadí, nic po konci', () => {
  const beats = Array.from({ length: 24 }, (_, i) => 0.5 + i * 0.5);
  const w = placeWords([['jedna', 'dva'], ['tři', 'čtyři', 'pět']], 12, beats);
  assert.deepEqual(w.map((x) => x.text), ['jedna', 'dva', 'tři', 'čtyři', 'pět']);
  assert.ok(w.every((x) => beats.includes(x.at)));
  // Příliš mnoho slov: radši méně než mimo doby; rychlá hudba nejde pod 0,3 s na slovo.
  const many = placeWords([Array.from({ length: 80 }, (_, i) => `s${i}`)], 10, Array.from({ length: 60 }, (_, i) => i * 0.17));
  assert.ok(many.length < 40 && many.every((x, i) => i === 0 || x.at - many[i - 1].at >= 0.29));
  assert.deepEqual(placeWords([], 10, beats), []);
  assert.ok(placeWords([['a', 'b']], 6, null).length === 2);
});

test('slova do střihů: žádné se neztratí ani nezdvojí a ve výsledku padnou na svůj čas', () => {
  const cuts = [cut(0, 2), cut(5, 9, { speed: 2 }), cut(10, 13, { card: { text: '', dur: 1 } })];
  const words = [0.5, 1.9, 2.5, 3.6, 4.2, 6].map((at, i) => ({ at, text: `w${i}` }));
  const out = wordsIntoCuts(cuts, words);
  assert.deepEqual(out.flatMap((c) => c.words?.list.map((w) => w.text) ?? []), words.map((w) => w.text));
  assert.deepEqual(out[1].words.list.map((w) => w.at), [0, 1, 3.2]);
  assert.equal(out[2].words.list.at(-1).at, 1);
});

test('velká slova: klidný obraz, slova hráče; bez nich nápisy od AI, jinak řeč', () => {
  const cuts = [cut(0, 4, { text: 'jen ty', hits: [{ at: 1, kind: 'slam' }], shake: true }), cut(6, 10, { text: 'a rychlost' })];
  const own = dressWords(cuts, { text: 'letím\nvýš', beats: null, linesOf: () => [] });
  assert.deepEqual(own.flatMap((c) => c.words?.list.map((w) => w.text) ?? []), ['letím', 'výš']);
  assert.ok(own.every((c) => !c.hits && !c.shake && !c.text && c.push && c.filter));
  assert.deepEqual(dressWords(cuts, { text: '', beats: null, linesOf: () => [] }).flatMap((c) => c.words?.list.map((w) => w.text) ?? []), ['jen', 'ty', 'a', 'rychlost']);
  assert.deepEqual(dressWords([cut(0, 4)], { text: '', beats: null, linesOf: () => [line(1, 2, 'to dáš')] })[0].words.list.map((w) => w.text), ['to', 'dáš']);
  const each = dressWords([cut(0, 9), cut(10, 19)], { text: 'letím výš', beats: null, linesOf: () => [], each: true });
  assert.ok(each.every((c) => c.words.list.length === 2));
});

test('filmové hlášky: hláška bez efektů a zrychlení, akce s údery na rány', () => {
  const out = dressStory([cut(0, 3, { ramp: { at: 1, slow: 0.4 }, hits: [{ at: 1, kind: 'slam' }] }), cut(5, 6.5), cut(8, 10)], () => [line(0.3, 2.5, 'tohle nikdy nevzdám')], () => [{ t: 5.7, strength: 3 }, { t: 9, strength: 2 }]);
  assert.equal(out[0].words.style, 'quote');
  assert.ok(!out[0].hits && !out[0].ramp && out[0].transition === 'fade');
  assert.deepEqual(out[1].hits, [{ at: 0.7, kind: 'punch' }]);
  assert.equal(out[2].hits[0].kind, 'slam');
  assert.ok(out.every((c) => c.bars && c.filter === 'cinematic'));
});

test('filmový edit bez AI: střídá hlášky a akci, nic dvakrát, drží délku', () => {
  const clips = ['a', 'b'].map((id) => ({ id, title: id, game: null, durationSeconds: 60, lines: [line(5, 7, 'tak jdeme na to!'), line(30, 33, 'on tam pořád někde je'), line(50, 51.5, 'mám ho konečně')] }));
  const moments = () => ({ peaks: [{ t: 10, strength: 3 }, { t: 20, strength: 2 }, { t: 40, strength: 3 }, { t: 55, strength: 2 }], quiet: [] });
  assert.equal(quotesOf(clips).length, 6);
  const cuts = storyCuts(clips, moments, 24);
  const seconds = cuts.reduce((n, c) => n + cutOutputSeconds(c), 0);
  assert.ok(seconds > 15 && seconds < 28, String(seconds));
  assert.ok(cuts.length >= 6);
  for (const [i, x] of cuts.entries()) for (const y of cuts.slice(i + 1)) assert.ok(x.clip !== y.clip || x.end <= y.start || y.end <= x.start);
  assert.deepEqual(storyCuts([{ ...clips[0], lines: [] }], moments, 24), []);
});

test('úpravy: posun začátku, změna textu, úprava slovy a nové doby slova drží', () => {
  const w = cut(10, 14, { words: { style: 'big', list: [{ at: 0.5, text: 'jedna' }, { at: 2, text: 'dva' }] } });
  assert.deepEqual(shiftCutStart(w, 1).words.list, [{ at: 1, text: 'dva' }]);
  assert.deepEqual(retextWords(w.words, 'raz dva', 4).list.map((x) => x.at), [0.5, 2]);
  assert.equal(retextWords(w.words, 'raz dva tři', 4).list.length, 3);
  assert.equal(retextWords(w.words, '  ', 4), undefined);
  assert.deepEqual(keepWords(cut(10.5, 14), w).words.list, [{ at: 0, text: 'jedna' }, { at: 1.5, text: 'dva' }]);
  const beats = [0.4, 0.9, 1.4, 1.9, 2.4, 2.9, 3.4];
  assert.ok(rebeatWords([w], beats)[0].words.list.every((x) => beats.includes(x.at)));
});

test('cizí data: nesmysly vypadnou', () => {
  assert.deepEqual(sanitizeCutFx({ words: { style: 'x', list: [{ at: 2, text: '{\\b1}ano' }, { at: -1, text: 'ne' }, null, { at: 1, text: '' }] } }).words, { style: 'big', list: [{ at: 2, text: 'b1 ano' }] });
  assert.equal(sanitizeCutFx({ words: { list: 'nic' } }).words, undefined);
});

test('nápisy: hláška je jedna věta, velká slova po jednom; ASS je nese', () => {
  const list = [{ at: 0, text: 'mám' }, { at: 0.4, text: 'ho.' }, { at: 1, text: 'konečně' }];
  const quote = wordTitles({ style: 'quote', list }, (x) => x, 4);
  assert.deepEqual(quote.map((x) => x.text), ['mám ho.', 'konečně']);
  const big = wordTitles({ style: 'big', list }, (x) => x, 4);
  assert.equal(big.length, 3);
  assert.equal(big[0].t1, 0.4);
  const ass = buildAss({ version: 1, language: 'cs', lines: [], speakers: [], style: DEFAULT_SUB_STYLE, burn: true }, { width: 1920, height: 1080, font: 'Arial', words: [...quote, ...big] });
  assert.match(ass, /t_quote.*\\alpha&HFF&\\t\(400,490,\\alpha&H00&\)\}ho\./);
  assert.match(ass, /t_big.*KONEČNĚ/);
});

test('hudba se pod hláškou ztiší, bez hudby se nic nemění', () => {
  const o = { durationSeconds: 10, hasAudio: true, gameVolume: 0.3, sfx: [], music: { file: 'm.mp3', offset: 0, volume: 0.8 } };
  const graph = (x) => { const a = finalMixArgs('i.mp4', 'o.mp4', x); return a[a.indexOf('-filter_complex') + 1]; };
  assert.ok(!graph(o).includes('eval=frame'));
  assert.match(graph({ ...o, voice: [{ from: 2, to: 4 }] }), /volume='0\.300\+0\.700\*min\(1,clip\(min\(\(t-1\.75\)/);
  assert.ok(!graph({ ...o, music: null, voice: [{ from: 2, to: 4 }] }).includes('eval=frame'));
});

test('server nový styl nezná: dostane auto a pravidla v zadání', () => {
  assert.equal(styleBrief('story').style, 'auto');
  assert.match(styleBrief('words').brief, /BIG WORDS/);
  assert.deepEqual(styleBrief('meme'), { style: 'meme', brief: '' });
});
