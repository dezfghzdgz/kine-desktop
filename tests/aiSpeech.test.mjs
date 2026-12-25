import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calmEffects, keepSpeech, speechCost, spokenLines } from '../dist/esm/aiSpeech.js';
import { fitToBeats } from '../dist/esm/aiMusic.js';

const L = (t0, t1, text, who = 'A', kind) => ({ t0, t1, text, who, ...(kind ? { kind } : {}) });
const run = (cut, lines, fixed) => keepSpeech([{ clip: 'k', note: '', ...cut }], () => lines, () => 60, fixed)[0];

test('konec uprostřed věty počká, až člověk domluví', () => {
  const c = run({ start: 2, end: 10 }, [L(3, 5, 'První věta.'), L(8.5, 12, 'Druhá věta, která pokračuje.')]);
  assert.equal(c.end, 12.25);
  assert.equal(c.start, 2);
});
test('sotva začatá dlouhá věta se do střihu nebere, když by se muselo čekat dlouho', () => {
  const c = run({ start: 2, end: 10 }, [L(3, 5, 'Celá věta.'), L(9.6, 19, 'Úplně jiné a hodně dlouhé vyprávění.')]);
  assert.ok(c.end <= 9.62 && c.end >= 9.4, String(c.end));
});
test('začátek uprostřed věty se vrátí na její začátek a časy efektů zůstanou na místě', () => {
  const c = run({ start: 5, end: 12, hits: [{ at: 3, kind: 'punch' }] }, [L(3.5, 6.5, 'Tohle je pointa.')]);
  assert.equal(c.start, 3.35);
  assert.equal(c.start + c.hits[0].at, 8);
});
test('věta rozdělená na víc řádků drží pohromadě', () => {
  const lines = [L(4, 7, 'takže já jsem šel dovnitř'), L(7.05, 9, 'a tam nikdo nebyl.')];
  assert.ok(speechCost(lines, 7.03) > 0);
  assert.equal(run({ start: 3, end: 7.03 }, lines).end, 9.25);
});
test('překřikování: vybere se místo, kde nemluví nikdo; nepřesahuje do další věty', () => {
  const c = run({ start: 1, end: 6 }, [L(2, 6.4, 'Jeden mluví.'), L(5, 7.5, 'Druhý taky.', 'B'), L(7.6, 9, 'Další.')]);
  assert.ok(c.end >= 7.5 && c.end <= 7.6);
});
test('loose, zvuky a pevné kraje se nechají být', () => {
  assert.equal(run({ start: 1, end: 6, loose: true }, [L(5, 8, 'Mumlání.')]).end, 6);
  assert.equal(run({ start: 1, end: 6 }, [L(5, 8, '(gunfire)', 'sound', 'gunfire')]).end, 6);
  assert.equal(run({ start: 1, end: 6 }, [L(5, 8, 'Věta.')], () => 'fixed').end, 6);
  assert.ok(run({ start: 1, end: 6 }, [L(5, 8, 'Věta.')], () => 'inward').end <= 6);
  assert.equal(spokenLines([L(1, 2, '(voices)', 'sound', 'voices'), L(3, 4, 'x', 'scene', 'scene')]).length, 1);
});
test('dva střihy z klipu se nepřekryjí a navazující se nerozjedou', () => {
  const lines = () => [L(5, 9, 'Dlouhá věta.')];
  const [a, b] = keepSpeech([{ clip: 'k', start: 1, end: 6 }, { clip: 'k', start: 8, end: 14 }], lines, () => 60);
  assert.ok(a.end <= b.start);
  const joined = keepSpeech([{ clip: 'k', start: 1, end: 7 }, { clip: 'k', start: 7.1, end: 14 }], lines, () => 60);
  assert.deepEqual(joined.map((c) => [c.start, c.end]), [[1, 7], [7.1, 14]]);
});
test('do rytmu: ze sousedních dob se vybere ta, která nikoho neutne', () => {
  const cut = [{ clip: 'k', start: 0, end: 4 }, { clip: 'k', start: 20, end: 40 }];
  const beats = [1, 2, 3, 4, 5, 6, 7];
  assert.equal(fitToBeats(cut, beats, 10, () => 60)[0].end, 4);
  const lines = [L(3, 4.8, 'Věta.')];
  assert.equal(fitToBeats(cut, beats, 10, () => 60, (_id, at) => speechCost(lines, at) / 4)[0].end, 5);
});
test('mimo styl Montáž z plánu zmizí montážní efekty, přiblížení zůstanou', () => {
  const cut = { clip: 'k', start: 0, end: 5, zoom: 1.3, push: true, pulse: true, bars: true, blur: true, filter: 'teal', hits: [{ at: 1, kind: 'slam' }, { at: 2, kind: 'rgb' }, { at: 3, kind: 'punch' }], ramp: { at: 2, slow: 0.4 } };
  const [a, b] = calmEffects([cut, cut], 'auto');
  assert.deepEqual(a, { clip: 'k', start: 0, end: 5, zoom: 1.3, push: true, blur: true, hits: [{ at: 1, kind: 'punch' }, { at: 2, kind: 'punch' }], ramp: { at: 2, slow: 0.4 } });
  assert.deepEqual(b, { clip: 'k', start: 0, end: 5, zoom: 1.3, push: true });
  assert.equal(calmEffects([cut], 'cinematic')[0].bars, true);
});
