import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bigEvent, clipEvents, eventLabel, eventsText, shiftEvents, withEvents } from '../dist/esm/aiEvents.js';
import { localPlan } from '../dist/esm/aiEdit.js';

test('událost ze hry dostane vteřinu klipu; co je mimo klip, vypadne', () => {
  const end = 1_000_000;
  const got = clipEvents([{ at: end - 40_000, label: 'kill' }, { at: end - 20_000, label: 'kill' }, { at: end - 3_500, label: 'ace', big: true }, { at: end + 10, label: 'x' }], end, 30);
  assert.deepEqual(got, [{ t: 10, label: 'kill' }, { t: 26.5, label: 'ace', big: true }]);
});
test('zkrácení a zrychlení posune i události', () => {
  assert.deepEqual(shiftEvents([{ t: 2, label: 'a' }, { t: 10, label: 'b' }], 5, 15, 2), [{ t: 2.5, label: 'b' }]);
  assert.equal(shiftEvents([{ t: 2, label: 'a' }], 5, 15), undefined);
  assert.equal(shiftEvents(undefined, 0, 5), undefined);
});
test('zabití se přichytí na výstřel před ním a je důležitější než neznámá rána', () => {
  const m = { peaks: [{ t: 4, strength: 3 }, { t: 9.8, strength: 2 }], quiet: [], motion: [1] };
  const r = withEvents(m, [{ t: 10.2, label: 'kill' }, { t: 20, label: 'kill' }], 30);
  assert.deepEqual(r.moments.peaks, [{ t: 4, strength: 2 }, { t: 9.8, strength: 3 }, { t: 19.85, strength: 3 }]);
  assert.deepEqual(r.events.map((e) => e.t), [9.8, 19.85]);
  assert.deepEqual(r.moments.motion, [1]);
  assert.equal(withEvents(m, undefined, 30).moments, m);
  assert.equal(withEvents(null, [{ t: 3, label: 'kill' }], 30).moments.peaks.length, 1);
});
test('plán bez AI z nahrávky zápasu vezme zabití, série mají přednost', () => {
  const clip = { id: 'r', title: 'x', game: 'CS2', durationSeconds: 1200, lines: [{ t0: 600, t1: 620, who: 'A', text: 'dlouhé povídání o ničem '.repeat(8) }], happened: [{ t: 100 }, { t: 300 }, { t: 303, big: true }, { t: 306, big: true }, { t: 900 }] };
  const plan = localPlan([clip], 30, 't');
  assert.ok(plan.cuts.some((c) => c.start < 300 && c.end > 306));
  assert.ok(plan.cuts.every((c) => clip.happened.some((e) => e.t > c.start && e.t < c.end)), JSON.stringify(plan.cuts));
});
test('popis pro AI', () => {
  assert.equal(eventLabel('multikill', 3), 'kill (number 3 in a row)');
  assert.equal(eventLabel('epicSave'), 'epic save');
  assert.equal(bigEvent('kill', 1), false);
  assert.equal(bigEvent('multikill', 4), true);
  assert.equal(eventsText([]), '');
  assert.match(eventsText([{ t: 9.8, label: 'kill' }]), /certain.*kill at 9\.8 s/);
  const many = eventsText([{ t: 1, label: 'goal', big: true }, ...Array.from({ length: 30 }, (_, i) => ({ t: 10 + i, label: 'kill (number 2 in a row)' }))]);
  assert.ok(many.length <= 300 && /goal at 1 s/.test(many) && /at 39 s/.test(many));
});
