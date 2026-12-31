import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_MAX, HOOK_MIN, isHook, tidyYoutube, youtubeBrief, youtubeChapters } from '../dist/esm/aiYoutube.js';

const clip = (id, durationSeconds, extra = {}) => ({ id, title: id, game: null, durationSeconds, lines: [], ...extra });
const plan = (cuts, extra = {}) => ({ title: 'T', description: '', hashtags: [], source: 'local', cuts: cuts.map((c) => ({ note: '', ...c })), ...extra });
const none = () => [];

test('ukázka na začátku: nejsilnější chvíle, utnutá před ní, a celá chvíle ve videu zůstane', () => {
  const clips = [clip('a', 30, { happened: [{ t: 10 }] }), clip('b', 40, { happened: [{ t: 25, big: true }] })];
  const out = tidyYoutube(plan([{ clip: 'a', start: 2, end: 20 }, { clip: 'b', start: 8, end: 32 }]), clips, none);
  const hook = out.cuts[0];
  assert.equal(out.cuts.length, 3);
  assert.equal(hook.clip, 'b');
  assert.ok(hook.end < 25 && hook.end > 24.5 && hook.end - hook.start >= HOOK_MIN && hook.end - hook.start <= HOOK_MAX);
  assert.ok(isHook(out.cuts));
  assert.equal(hook.transition, undefined);
  assert.ok(out.cuts[2].start <= 8 && out.cuts[2].end >= 25);
});
test('ukázku od AI nechá být; krátké video a video, které silně začíná, ji nedostane', () => {
  const clips = [clip('a', 60, { happened: [{ t: 40, big: true }] })];
  const own = tidyYoutube(plan([{ clip: 'a', start: 36, end: 39.8 }, { clip: 'a', start: 5, end: 45 }]), clips, none);
  assert.equal(own.cuts.length, 2);
  assert.equal(tidyYoutube(plan([{ clip: 'a', start: 32, end: 45 }]), clips, none).cuts.length, 1);
  const early = [clip('a', 60, { happened: [{ t: 6, big: true }] })];
  assert.equal(tidyYoutube(plan([{ clip: 'a', start: 2, end: 40 }]), early, none).cuts.length, 1);
});
test('konec hned po poslední silné chvíli, dlouhý střih dostane jemný pohyb', () => {
  const clips = [clip('a', 100, { happened: [{ t: 50 }, { t: 60, big: true }] })];
  const out = tidyYoutube(plan([{ clip: 'a', start: 30, end: 90 }]), clips, none);
  const last = out.cuts[out.cuts.length - 1];
  assert.ok(last.end > 61 && last.end < 64, String(last.end));
  assert.equal(last.push, true);
  // Bez jediné známé chvíle se konec nemění.
  assert.equal(tidyYoutube(plan([{ clip: 'a', start: 0, end: 10 }]), [clip('a', 100)], none).cuts[0].end, 10);
});
test('dlouhý název se zkrátí na celá slova, zadání obsahuje i přání hráče', () => {
  const long = 'Tohle je opravdu strašně dlouhý název videa který by YouTube v seznamu stejně uříznul';
  const t = tidyYoutube(plan([{ clip: 'a', start: 0, end: 10 }], { title: long }), [clip('a', 20)], none).title;
  assert.ok(t.length <= 70 && t.endsWith('…'));
  assert.match(youtubeBrief('jen výhry'), /COLD OPEN[\s\S]*jen výhry$/);
  assert.ok(youtubeBrief('').length < 2000);
});
test('kapitoly: od 0:00, aspoň tři a každá aspoň 10 s', () => {
  const cuts = [{ note: '', start: 0, end: 4 }, { note: 'První kolo', start: 0, end: 30 }, { note: 'krátké', start: 0, end: 5 }, { note: 'Souboj', start: 0, end: 40 }, { note: 'Konec', start: 0, end: 12 }].map((c) => ({ clip: 'a', ...c }));
  assert.equal(youtubeChapters(cuts), '0:00 První kolo\n0:39 Souboj\n1:19 Konec');
  assert.equal(youtubeChapters(cuts.slice(0, 2)), null);
});
