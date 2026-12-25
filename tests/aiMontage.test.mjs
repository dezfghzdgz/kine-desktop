import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_FX_KEYS, cutOutputSeconds, cutSegments, cutTimeIn, cutTimeOut, endForOutput, fxFilters, lookForRange, sanitizeCutFx } from '../dist/esm/aiEffects.js';
import { dressMontage, hitsOnBeats, montageCuts } from '../dist/esm/aiMontage.js';
import { applySubFixes, matchSubFixes, planFromAi, sanitizeAiPlan, sanitizeNeeds } from '../dist/esm/aiEdit.js';
import { fitToBeats } from '../dist/esm/aiMusic.js';
import { trimArgs } from '../dist/esm/editPlan.js';
import { buildAss, wordChunks } from '../dist/esm/subtitles.js';

const near = (a, b, e = 0.03) => assert.ok(Math.abs(a - b) <= e, `${a} ~ ${b}`);
const beats = Array.from({ length: 60 }, (_, i) => Math.round(i * 50) / 100);
const info = { durationSeconds: 30, bpm: 120, beats, drops: [10], sections: [{ t0: 0, t1: 8, level: 'calm' }, { t0: 8, t1: 10, level: 'mid' }, { t0: 10, t1: 30, level: 'intense' }] };
const clip = (id, d, ts) => ({ id, durationSeconds: d, moments: { peaks: ts.map(([t, strength]) => ({ t, strength })), quiet: [] } });

test('rampa: úseky na sebe navazují, čas tam a zpátky sedí, zásah je zpomalený', () => {
  const cut = { start: 10, end: 14, ramp: { at: 2, slow: 0.4 } };
  const segs = cutSegments(cut);
  assert.equal(segs[0].from, 0);
  assert.equal(segs.at(-1).to, 4);
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i].from, segs[i - 1].to);
  assert.equal(segs.find((s) => s.from <= 2 && s.to > 2).speed, 0.4);
  for (const t of [0, 0.7, 1.9, 2.1, 3.5, 4]) near(cutTimeIn(cut, cutTimeOut(cut, t)), t, 0.001);
  near(cutTimeOut(cut, 4), cutOutputSeconds(cut), 0.001);
  near(cutOutputSeconds({ ...cut, end: endForOutput(cut, 2.5, 60) }), 2.5);
  assert.equal(cutSegments({ start: 0, end: 4, speed: 2 }).length, 1);
});

test('nové efekty: cizí data se očistí, rampa se nesnese s rychlostí ani zastavením', () => {
  const fx = sanitizeCutFx({ hits: [{ at: 1, kind: 'slam' }, { at: 1.05, kind: 'slam' }, { at: -1 }, { at: 0.5, kind: 'nesmysl' }], ramp: { at: 1, slow: 0.01 }, speed: 2, blur: true, bars: 'ano', detail: { x: 9, y: -1, w: 5, at: 0 }, insert: { file: '/x/a.exe' }, text: 'AHOJ', textStyle: 'impact' });
  assert.deepEqual(fx.hits, [{ at: 0.5, kind: 'punch' }, { at: 1, kind: 'slam' }]);
  assert.deepEqual(fx.ramp, { at: 1, slow: 0.3 });
  assert.equal(fx.speed, undefined);
  assert.equal(fx.bars, undefined);
  assert.equal(fx.insert, undefined);
  assert.deepEqual([fx.detail.x, fx.detail.y, fx.detail.w], [1, 0, 0.6]);
  assert.equal(fx.textStyle, 'impact');
  assert.equal(sanitizeCutFx({ freeze: { at: 1 }, ramp: { at: 1 } }).ramp, undefined);
  const all = { speed: 2, zoom: 1.3, focus: 'top', push: true, filter: 'teal', transition: 'blur', shake: true, text: 'a', textStyle: 'impact', sfx: 'boom', sfxAt: 1, card: { text: 'x', dur: 1 }, scene: [{ kind: 'ring' }], freeze: { at: 1, dur: 1 }, hits: [{ at: 1, kind: 'punch' }], blur: true, bars: true, pulse: true, detail: { at: 1 }, insert: { file: 'a.png', at: 0 } };
  for (const k of Object.keys(sanitizeCutFx(all))) assert.ok(AI_FX_KEYS.includes(k), k);
});

test('kousek střihu: údery za zastavením se posunou, doby jen ty uvnitř', () => {
  const cut = { start: 5, end: 9, speed: 2, pulse: true, freeze: { at: 2, dur: 1 }, hits: [{ at: 1, kind: 'punch' }, { at: 3, kind: 'slam' }] };
  const a = lookForRange(cut, { start: 5, end: 7 }, [0, 0.5, 1, 1.5, 2, 2.5]);
  const b = lookForRange(cut, { start: 7, end: 9 }, [0, 0.5, 1, 1.5, 2, 2.5]);
  assert.deepEqual(a.hits, [{ at: 0.5, kind: 'punch' }]);
  assert.deepEqual(b.hits, [{ at: 0.5, kind: 'slam' }]);
  assert.deepEqual(a.beats, [0, 0.5]);
  assert.deepEqual(b.beats, [0, 0.5]);
});

test('ffmpeg: rampa stříhá zvuk na stejné úseky a délka sedí; údery jdou jednou kamerou', () => {
  const cut = { start: 0, end: 4, ramp: { at: 2, slow: 0.4 } };
  const segments = cutSegments(cut);
  const plan = trimArgs('a.mp4', 'b.mp4', { start: 0, end: 4, mute: false, videoMbps: 10, webm: false, firstAudioOnly: true, segments, sourceFps: 60, look: { blur: true, hits: [{ at: 1, kind: 'slam' }] } });
  near(plan.outputSeconds, cutOutputSeconds(cut), 0.001);
  const line = plan.args.join(' ');
  assert.match(line, new RegExp(`asplit=${segments.length}`));
  assert.match(line, /tmix=.*fps=60/);
  assert.equal(line.match(/zoompan/g).length, 1);
  assert.ok(!trimArgs('a.mp4', 'b.mp4', { start: 0, end: 4, mute: false, videoMbps: 10, webm: false, firstAudioOnly: true, segments, hasAudio: false }).args.includes('[amix]'));
  assert.equal(fxFilters({ pulse: true, beats: [] }, { w: 1920, h: 1080 }, 60, 2).base.length, 0);
});

test('montáž bez AI: střihy na dobách, nejlepší zásah na dropu, v divoké části kratší', () => {
  const clips = [clip('a', 30, [[5, 2], [12, 3], [20, 1]]), clip('b', 25, [[4, 2], [9, 2], [18, 2]]), clip('c', 40, [[7, 1], [22, 2], [33, 2]])];
  const cuts = montageCuts(clips, info);
  let t = 0;
  const edges = [];
  for (const c of cuts) { edges.push(t); t += cutOutputSeconds(c); }
  near(t, 30, 0.6);
  for (const e of edges) assert.ok(beats.some((b) => Math.abs(b - e) < 0.12), `střih v ${e} není na době`);
  const drop = cuts[edges.findIndex((e) => Math.abs(e - 10) < 0.12)];
  assert.equal(drop.clip, 'a');
  assert.equal(drop.hits[0].kind, 'slam');
  assert.equal(drop.transition, 'flash');
  const avg = (f) => { const l = cuts.filter((_, i) => f(edges[i])).map(cutOutputSeconds); return l.reduce((a, b) => a + b, 0) / l.length; };
  assert.ok(avg((e) => e < 8) > 1.5 * avg((e) => e >= 10));
  assert.ok(cuts.some((c) => c.ramp) && cuts.every((c) => c.filter === 'teal'));
  assert.deepEqual(montageCuts([], info), []);
});

test('doladění nepřepíše, co je vybrané, a nemění délky; zásah se posune na dobu', () => {
  const cuts = [{ clip: 'a', start: 3, end: 5, note: '', filter: 'neon', transition: 'dip', hits: [{ at: 0.4, kind: 'flash' }] }, { clip: 'b', start: 3, end: 5, note: '' }];
  const out = dressMontage(cuts, new Map([['b', [{ t: 4, strength: 3 }]]]), info, () => 60);
  assert.deepEqual([out[0].filter, out[0].transition, out[0].hits], ['neon', 'dip', cuts[0].hits]);
  assert.equal(out[1].filter, 'neon');
  assert.equal(out[1].hits[0].kind, 'punch');
  out.forEach((c, i) => near(cutOutputSeconds(c), cutOutputSeconds(cuts[i]), 0.07));
  const [h] = hitsOnBeats([{ clip: 'a', start: 3, end: 5, note: '', hits: [{ at: 0.9, kind: 'punch' }] }], beats, () => 60);
  near(h.start, 2.9);
  near(h.hits[0].at, 1);
  near(h.start + h.hits[0].at, 3.9);
  const fitted = fitToBeats([{ clip: 'a', start: 0, end: 4, ramp: { at: 2, slow: 0.4 } }], beats, 30, () => 60);
  assert.ok(beats.some((b) => Math.abs(b - cutOutputSeconds(fitted[0])) < 0.03));
});

test('co AI chybí a opravy titulků: jen platné, vložky z odpovědi AI nikdy', () => {
  const clips = [{ id: 'x', durationSeconds: 30 }];
  const lines = () => [{ t0: 2, text: 'jo ten ten dale' }, { t0: 5, text: 'dobry' }];
  const plan = planFromAi({ cuts: [{ clip: 1, start: 1, end: 6, insert: { file: 'C:/tajne.png' } }], needs: [{ kind: 'image', what: 'šok', cut: 1, at: 1 }, { kind: 'image', what: 'x', cut: 9 }, { kind: 'virus' }], subs: [{ clip: 1, t: 2.1, text: '' }, { clip: 1, t: 5, text: 'dobrý' }, { clip: 1, t: 20, text: 'nic' }] }, clips, 'own', lines);
  assert.equal(plan.cuts[0].insert, undefined);
  assert.deepEqual(plan.needs.map((n) => [n.kind, n.cut]), [['image', 0]]);
  assert.equal(plan.subs.length, 2);
  const doc = applySubFixes({ lines: lines() }, 'x', plan.subs);
  assert.deepEqual(doc.lines.map((l) => l.text), ['dobrý']);
  assert.deepEqual(applySubFixes({ lines: [{ t0: 2, text: 'opravil jsem si sám' }] }, 'x', plan.subs).lines.length, 1);
  assert.deepEqual(sanitizeAiPlan(plan, clips, 'own').subs, plan.subs);
  assert.equal(sanitizeNeeds([{ kind: 'music' }, { kind: 'music' }], 2).length, 1);
  assert.equal(matchSubFixes(null, ['x'], lines).length, 0);
});

test('titulky po slovech pokryjí celý řádek a úderný nápis má vlastní styl', () => {
  const c = wordChunks('tohle je docela dlouhá věta na zkoušku', 1, 4);
  assert.equal(c.map((x) => x.text).join(' '), 'tohle je docela dlouhá věta na zkoušku');
  near(c[0].t0, 1, 0.001);
  near(c.at(-1).t1, 4, 0.001);
  const ass = buildAss({ version: 1, language: 'cs', lines: [{ id: '1', t0: 0, t1: 2, speaker: 'me', text: 'ahoj lidi co děláte' }], speakers: [{ id: 'me', name: '', color: '#ffffff' }], style: { size: 5, y: 94, outline: true, box: false, uppercase: false, names: false, anim: 'words' }, burn: true }, { width: 1920, height: 1080, font: 'Arial', titles: [{ t0: 0, t1: 1, text: 'bomba', style: 'impact' }] });
  assert.match(ass, /t_impact.*BOMBA/);
  assert.ok(ass.split('\n').filter((l) => l.startsWith('Dialogue: 0')).length > 1);
});
