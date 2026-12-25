import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bannersText, matchLine, parseTsv, readScreen, screenRanges } from '../dist/esm/screenText.js';

const line = (text, h = 0.04) => ({ text, h });
const label = (text, h) => matchLine(line(text, h))?.label ?? null;

test('co hry píšou přes obraz', () => {
  assert.equal(label('ELIMINATED xXhracXx'), 'kill');
  assert.equal(label('Eliminated by xXhracXx'), 'you died');
  assert.equal(label('You killed Nekdo with M416', 0.02), 'kill');
  assert.equal(label('#1 VICTORY ROYALE'), 'victory');
  assert.equal(label('Hole in one!'), 'hole in one');
  assert.equal(label('PROHRA KOLA'), 'defeat');
  assert.equal(label('VÍTĚZSTVÍ'), 'victory');
  assert.equal(label('ELIMINATEO nekdo'), 'kill', 'jedna chyba čtení nevadí');
  assert.equal(label('Double Kill'), 'multi kill');
});
test('co se za událost nepočítá', () => {
  assert.equal(label('Hrac1 eliminated Hrac2'), null, 'seznam zabití ostatních');
  assert.equal(label('ACE of spades collection'), null);
  assert.equal(label('VICTORY', 0.012), null, 'drobné písmo');
  assert.equal(label('Victory points to go'), null);
  assert.equal(label('Goal: find 3 keys'), null);
});
test('ze snímků události: totéž jen jednou, jiný soupeř znovu, trvalý nápis ne', () => {
  const frames = Array.from({ length: 30 }, (_, i) => ({ t: i, lines: [line('KNOCKED sit')] }));
  assert.equal(readScreen(frames).events.length, 0, 'svítí pořád');
  const f = Array.from({ length: 30 }, (_, i) => ({ t: i, lines: i === 5 || i === 6 ? [line('ELIMINATED Adam')] : i === 7 ? [line('ELIMINATED Bedrich')] : i === 20 ? [line('ELIMINATED Adam')] : i === 25 ? [line('MONSTER RUSH')] : [] }));
  const r = readScreen(f);
  assert.deepEqual(r.events.map((e) => [e.t, e.label]), [[4.5, 'kill'], [6.5, 'kill'], [19.5, 'kill']]);
  assert.deepEqual(r.banners, [{ t: 24.5, text: 'MONSTER RUSH' }]);
  assert.match(bannersText(r.banners), /"MONSTER RUSH" at 24\.5 s/);
  assert.equal(bannersText([]), '');
  assert.ok(bannersText(Array.from({ length: 50 }, (_, i) => ({ t: i, text: 'NEJAKY DLOUHY NAPIS' }))).length <= 300);
});
test('TSV z rozpoznávání: slova do řádků, nejistá pryč', () => {
  const row = (l, w, conf, text, h = 40) => ['5', '1', '1', '1', l, w, '10', '10', '100', h, conf, text].join('\t');
  const lines = parseTsv(['level\tpage', row(1, 1, 95, 'HOLE'), row(1, 2, 93, 'IN'), row(1, 3, 91, 'ONE'), row(2, 1, 20, 'smetí'), row(3, 1, 90, '|')].join('\n'), 1000);
  assert.deepEqual(lines, [{ text: 'HOLE IN ONE', h: 0.04 }]);
});
test('dlouhá nahrávka: jen okolí silných úderů', () => {
  assert.deepEqual(screenRanges(60, []), [{ from: 0, to: 60 }]);
  const r = screenRanges(1800, Array.from({ length: 90 }, (_, i) => ({ t: i * 20, strength: i % 3 ? 1 : 3 })));
  assert.ok(r.reduce((n, x) => n + x.to - x.from, 0) <= 160 && r.length > 10);
  assert.ok(r.every((x) => (Math.round((x.from + 1) / 20) * 20) % 60 === 0 || x.from === 0), 'nejdřív ty nejsilnější');
});

test('nápisy psané dohromady (PENTAKILL) jsou taky událost', () => {
  for (const text of ['PENTAKILL', 'DOUBLEKILL', 'QUADRAKILL']) assert.equal(matchLine({ text, h: 0.05 })?.label, 'multi kill', text);
});
