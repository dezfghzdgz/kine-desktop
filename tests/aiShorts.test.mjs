import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localShorts, shortsBrief, shortsCount, tidyShorts } from '../dist/esm/aiShorts.js';
import { sanitizeAiPlan } from '../dist/esm/aiEdit.js';

const clip = (o = {}) => ({ id: 'r', title: 'x', game: null, durationSeconds: 600, lines: [], ...o });
test('kolik videí', () => {
  assert.deepEqual([shortsCount(30, 1), shortsCount(120, 1), shortsCount(600, 1), shortsCount(7200, 1), shortsCount(90, 3)], [1, 2, 8, 10, 3]);
  assert.match(shortsBrief(4, 'hodně vtipů'), /up to 4[\s\S]*hodně vtipů/);
});
test('bez AI: silné chvíle, nepřekrývají se, rozumně dlouhé, celé uvnitř', () => {
  const c = clip({ happened: [{ t: 100, big: true }, { t: 104 }, { t: 400 }], lines: [{ t0: 250, t1: 253, who: 'sound', kind: 'laugh', text: '(laughter)' }] });
  const p = localShorts([c], 3, 't', () => []);
  assert.equal(p.cuts.length, 3);
  assert.ok(p.cuts[0].start < 100 && p.cuts[0].end > 104, 'nejsilnější první');
  for (const t of [100, 250, 400]) assert.ok(p.cuts.some((x) => x.start < t && x.end > t), String(t));
  for (const x of p.cuts) assert.ok(x.end - x.start >= 8 && x.end - x.start <= 60 && x.start >= 0 && x.end <= 600);
  assert.equal(localShorts([clip({ durationSeconds: 12 })], 1, 't', () => []).cuts.length, 1, 'krátký klip bez ničeho');
});
test('úklid návrhu od AI', () => {
  const raw = { title: '', description: '', hashtags: [], source: 'kine', cuts: [
    { clip: 'r', start: 100, end: 102, note: 'krátké', transition: 'fade' },
    { clip: 'r', start: 101, end: 130, note: 'překrývá se' },
    { clip: 'r', start: 200, end: 400, note: 'dlouhé', card: { text: 'x', dur: 1 } },
  ] };
  const p = tidyShorts(raw, [clip()], 'blur');
  assert.equal(p.shorts, 'blur');
  assert.deepEqual(p.cuts.map((c) => c.note), ['krátké', 'dlouhé']);
  assert.ok(p.cuts.every((c) => !c.transition && !c.card && c.end - c.start >= 8 && c.end - c.start <= 60));
  assert.equal(sanitizeAiPlan(p, [clip()], 'kine').shorts, 'blur');
  assert.equal(sanitizeAiPlan({ ...p, shorts: 'x' }, [clip()], 'kine').shorts, undefined);
});
