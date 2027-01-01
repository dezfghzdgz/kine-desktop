import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directCuts, fitSounds } from '../dist/esm/aiDirector.js';
import { sanitizeCutFx } from '../dist/esm/aiEffects.js';

const cut = (start, end, x = {}) => ({ clip: 'a', start, end, note: '', ...x });
const facts = (x = {}) => ({ linesOf: () => x.lines ?? [], peaksOf: () => x.peaks ?? [], eventsOf: () => x.events ?? [] });
const talk = (t0, t1) => ({ t0, t1, who: 'Já', text: 'něco říkám' });

test('zvuk zůstane jen na skutečné ráně, u efektu nebo u přechodu', () => {
  const f = facts({ peaks: [{ t: 5, strength: 3 }, { t: 30, strength: 1 }] });
  const s = (c) => fitSounds([c], f)[0].sfx;
  assert.equal(s(cut(2, 8, { sfx: 'boom', sfxAt: 3.1 })), 'boom');
  assert.equal(s(cut(2, 8, { sfx: 'boom', sfxAt: 0.8 })), undefined, 'nic se tam nestalo');
  assert.equal(s(cut(28, 34, { sfx: 'hit', sfxAt: 2 })), undefined, 'slabá rána nestačí');
  assert.equal(s(cut(10, 14, { sfx: 'whoosh' })), undefined);
  assert.equal(s(cut(10, 14, { sfx: 'whoosh', transition: 'zoom' })), 'whoosh');
  assert.equal(s(cut(10, 14, { sfx: 'scratch', sfxAt: 2, freeze: { at: 2, dur: 1 } })), 'scratch');
});

test('zvuk nejde přes řeč a není pořád dokola', () => {
  assert.equal(fitSounds([cut(0, 6, { sfx: 'ding', sfxAt: 2, freeze: { at: 2, dur: 1 } })], facts({ lines: [talk(1, 4)] }))[0].sfx, undefined);
  const f = facts({ peaks: [1, 4, 9, 14, 30].map((t) => ({ t, strength: 3 })) });
  const out = fitSounds([cut(0, 3, { sfx: 'boom', sfxAt: 1 }), cut(3, 6, { sfx: 'hit', sfxAt: 1 }), cut(8, 12, { sfx: 'boom', sfxAt: 1 }), cut(12, 17, { sfx: 'hit', sfxAt: 2 }), cut(28, 33, { sfx: 'boom', sfxAt: 2 })], f);
  assert.deepEqual(out.map((c) => c.sfx ?? '-'), ['boom', '-', '-', 'hit', '-']);
  assert.ok(!('sfxAt' in out[1]));
});

test('emoji jen v Meme, TikToku nebo na přání; kroužek zůstane všude', () => {
  const c = [cut(0, 3, { scene: [{ kind: 'emoji', emoji: '😂', x: 0.5, y: 0.5, size: 0.2, at: 1, dur: 1 }, { kind: 'ring', x: 0.5, y: 0.5, size: 0.2, at: 1, dur: 1 }] })];
  assert.deepEqual(directCuts(c, 'pro', facts())[0].scene.map((s) => s.kind), ['ring']);
  assert.equal(directCuts(c, 'meme', facts())[0].scene.length, 2);
  assert.equal(directCuts(c, 'auto', facts(), { wish: 'dej tam emoji' })[0].scene.length, 2);
});

test('nejlepší chvíle se zpomalí na ráně, s řečí jen přiblížení', () => {
  const f = facts({ peaks: [{ t: 5.3, strength: 3 }], events: [{ t: 5, big: true }] });
  assert.deepEqual(directCuts([cut(2, 8)], 'auto', f)[0].ramp, { at: 3.3, slow: 0.5 });
  const spoken = directCuts([cut(2, 8)], 'auto', { ...f, linesOf: () => [talk(3, 6)] })[0];
  assert.ok(!spoken.ramp);
  assert.deepEqual(spoken.hits, [{ at: 3.3, kind: 'punch' }]);
  assert.ok(!directCuts([cut(2, 8)], 'auto', f, { music: true })[0].ramp, 's hudbou se délka nemění');
});

test('hluché místo se zrychlí, řeč a akce nikdy', () => {
  assert.equal(directCuts([cut(0, 8)], 'pro', facts())[0].speed, 2);
  assert.equal(directCuts([cut(0, 5)], 'pro', facts())[0].speed, 1.5);
  assert.equal(directCuts([cut(0, 8)], 'pro', facts({ lines: [talk(2, 4)] }))[0].speed, undefined);
  assert.equal(directCuts([cut(0, 8)], 'pro', facts({ peaks: [{ t: 4, strength: 2 }] }))[0].speed, undefined);
  assert.equal(directCuts([cut(0, 8)], 'cinematic', facts())[0].speed, undefined);
});

test('klidný styl, přání bez efektů a vlastní styly: nic navíc', () => {
  const f = facts({ peaks: [{ t: 4, strength: 3 }] });
  assert.deepEqual(directCuts([cut(0, 8)], 'calm', f), [cut(0, 8)]);
  assert.deepEqual(directCuts([cut(0, 8)], 'auto', f, { wish: 'prosím bez efektů' }), [cut(0, 8)]);
  assert.deepEqual(directCuts([cut(0, 8, { sfx: 'boom' })], 'montage', f), [cut(0, 8, { sfx: 'boom' })]);
  const many = directCuts(Array.from({ length: 10 }, (_, i) => cut(i * 6, i * 6 + 5)), 'pro', { ...facts(), peaksOf: () => Array.from({ length: 10 }, (_, i) => ({ t: i * 6 + 2, strength: 3 })) });
  assert.ok(many.filter((c) => c.ramp).length <= 3);
  assert.deepEqual(sanitizeCutFx(many[0]).ramp, many[0].ramp);
});

test('přechody: skok na jiné místo u živých střihů, ne do řeči a ne pořád', () => {
  const f = { ...facts(), peaksOf: () => [2, 22, 42, 62].map((t) => ({ t, strength: 3 })) };
  const cuts = [cut(0, 5), cut(20, 25), cut(40, 45), cut(60, 65)];
  const out = directCuts(cuts, 'pro', f);
  assert.deepEqual(out.map((c) => c.transition ?? '-'), ['-', 'whip', '-', 'punch']);
  assert.equal(out[1].sfx, 'whoosh');
  assert.ok(directCuts(cuts, 'pro', { ...f, linesOf: () => [talk(4, 6), talk(19, 22), talk(39, 46), talk(59, 70)] }).every((c) => !c.transition));
  assert.deepEqual(directCuts(cuts, 'cinematic', f).map((c) => c.transition ?? '-'), ['-', 'dissolve', '-', 'light']);
  assert.ok(directCuts([cut(0, 5), cut(5, 10)], 'pro', f).every((c) => !c.transition), 'navazující střih');
});
