import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTaste, learnTaste, sanitizeTaste, tasteText } from '../dist/esm/aiTaste.js';

const cut = (start, end, more = {}) => ({ clip: 'a', start, end, note: '', ...more });
const plan = (...cuts) => ({ title: '', description: '', hashtags: [], source: 'kine', cuts });

test('naučí se délky, posuny krajů, mazané a oblíbené efekty', () => {
  const ai = plan(cut(10, 15, { text: 'WOW', sfx: 'boom' }), cut(30, 35, { text: 'HA' }), cut(50, 55, { zoom: 1.2 }));
  const mine = plan(cut(9, 17, { filter: 'teal' }), cut(29, 37, { filter: 'teal' }), cut(49, 57, { filter: 'teal', zoom: 1.2 }));
  let t = null;
  for (let i = 0; i < 3; i++) t = learnTaste(t, ai, mine, { subtitles: false });
  assert.equal(t.n, 3);
  assert.ok(Math.abs(t.cut - 8) < 0.01 && Math.abs(t.lead + 1) < 0.01 && Math.abs(t.tail - 2) < 0.01, JSON.stringify(t));
  const text = tasteText(t);
  assert.match(text, /8 s long/);
  assert.match(text, /starts cuts about 1 s earlier/);
  assert.match(text, /usually deletes: .*captions on screen/);
  assert.match(text, /teal/);
  assert.ok(!/deletes:[^;]*zoom/.test(text));
  assert.deepEqual(applyTaste([cut(20, 25)], t, () => 60).map((c) => [c.start, c.end]), [[19, 27]]);
  assert.deepEqual(applyTaste([cut(0.5, 59)], t, () => 60).map((c) => [c.start, c.end]), [[0, 60]], 'uvnitř klipu');
  assert.deepEqual(sanitizeTaste(JSON.parse(JSON.stringify(t))), t);
});
test('po jednom videu ještě nic neradí; nový styl přebije starý', () => {
  let t = learnTaste(null, null, plan(cut(0, 4)), { subtitles: true });
  assert.equal(tasteText(t), '');
  assert.deepEqual(applyTaste([cut(5, 9)], t, () => 60), [cut(5, 9)]);
  for (let i = 0; i < 12; i++) t = learnTaste(t, null, plan(cut(0, 20)), { subtitles: true });
  assert.ok(t.cut > 18);
  assert.equal(sanitizeTaste({ n: 0 }), null);
  assert.equal(sanitizeTaste('x'), null);
});
