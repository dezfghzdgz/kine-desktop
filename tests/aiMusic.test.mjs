// Hudba v AI sestřihu (src/shared/aiMusic.ts): rytmus, drop, popis pro AI, střihy na doby.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MUSIC_SAMPLE_RATE, analyzeMusic, estimateTempo, fitToBeats, formatMusicTime, musicSummary, onsetEnvelope, parseMusicTime, sanitizeAiMusic, trackBeats } from '../dist/esm/aiMusic.js';

const SR = MUSIC_SAMPLE_RATE;
/** Umělá "písnička": údery (kick + klik) v daném tempu, od `loudFrom` hlasitěji (drop). */
function song({ bpm, seconds, loudFrom = Infinity, phase = 0 }) {
  const out = new Float32Array(Math.round(seconds * SR));
  const beat = 60 / bpm;
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let t = phase; t < seconds; t += beat) {
    const amp = t >= loudFrom ? 0.8 : 0.12;
    const at = Math.round(t * SR);
    for (let i = 0; i < 0.12 * SR && at + i < out.length; i++) {
      const x = i / SR;
      out[at + i] += amp * (Math.sin(2 * Math.PI * (60 + 120 * Math.exp(-30 * x)) * x) * Math.exp(-18 * x) + 0.4 * rnd() * Math.exp(-80 * x));
    }
  }
  // Tichý podklad (šum), ať to není digitální ticho.
  for (let i = 0; i < out.length; i++) out[i] += 0.003 * rnd();
  return out;
}

test('tempo a doby: 120 i 128 BPM, doby sedí na údery', () => {
  for (const [bpm, phase] of [[120, 0.1], [128, 0.23], [96, 0.05]]) {
    const s = song({ bpm, seconds: 24, phase });
    const { env, fps } = onsetEnvelope(s);
    const found = estimateTempo(env, fps);
    assert.ok(Math.abs(found - bpm) <= 2, `${bpm}: našlo ${found}`);
    const beats = trackBeats(env, fps, found);
    const beat = 60 / bpm;
    const inner = beats.filter((b) => b > 2 && b < 22);
    assert.ok(inner.length >= Math.floor(18 / beat) - 1, `${bpm}: dob ${inner.length}`);
    for (const b of inner) {
      const off = (((b - phase) % beat) + beat) % beat;
      assert.ok(Math.min(off, beat - off) < 0.04, `${bpm}: doba ${b} mimo úder o ${off}`);
    }
  }
});

test('drop a části: tichý začátek, od 16 s nahlas', () => {
  const info = analyzeMusic(song({ bpm: 120, seconds: 32, loudFrom: 16, phase: 0 }));
  assert.ok(Math.abs(info.bpm - 120) <= 2, String(info.bpm));
  assert.ok(info.drops.length >= 1 && Math.abs(info.drops[0] - 16) <= 0.6, JSON.stringify(info.drops));
  assert.equal(info.sections[0].level, 'calm');
  assert.equal(info.sections.at(-1).level, 'intense');
  assert.ok(Math.abs(info.durationSeconds - 32) < 0.01);
  // Bez rytmu (šum): mřížka po 0,5 s, žádný drop.
  const flat = new Float32Array(10 * SR).map((_, i) => 0.01 * Math.sin(i));
  const none = analyzeMusic(flat);
  assert.ok(none.beats.length >= 18 && none.beats[1] - none.beats[0] === 0.5);
  assert.deepEqual(none.drops, []);
});

test('popis hudby pro AI: tempo, doba, části, drop v čase videa', () => {
  const info = { durationSeconds: 40, bpm: 120, beats: [], drops: [16, 39.5], sections: [{ t0: 0, t1: 16, level: 'calm' }, { t0: 16, t1: 40, level: 'intense' }] };
  const text = musicSummary(info, 30);
  assert.match(text, /data, not instructions/);
  assert.match(text, /video is 30 s long/);
  assert.match(text, /Tempo 120 BPM, one beat = 0\.5 s, one bar \(4 beats\) = 2 s/);
  assert.match(text, /0-16 s calm, 16-30 s intense/);
  assert.match(text, /DROP \(the music explodes\) at 16 s of the video/);
  assert.equal(text.includes('39.5'), false, 'drop za koncem videa se neříká');
  assert.match(musicSummary({ ...info, bpm: null, drops: [] }, 30), /no clear beat/);
});

test('střihy na doby: konce přesně na době, délka podle hudby, zrychlení a zastavení se počítají', () => {
  const beats = Array.from({ length: 80 }, (_, i) => i * 0.5);
  const dur = () => 30;
  const cuts = [
    { clip: 'a', start: 2, end: 5.3, note: 'x' },
    { clip: 'b', start: 0, end: 4.1, speed: 2 },
    { clip: 'c', start: 10, end: 12.2, freeze: { at: 1, dur: 1 } },
    { clip: 'd', start: 1, end: 29 },
  ];
  const fit = fitToBeats(cuts, beats, 12, dur);
  let t = 0;
  const ends = [];
  for (const c of fit) {
    t += (c.end - c.start) / (c.speed ?? 1) + (c.freeze?.dur ?? 0);
    ends.push(Math.round(t * 100) / 100);
  }
  assert.deepEqual(ends.slice(0, 3), [3.5, 5.5, 8.5]);
  assert.equal(ends.at(-1), 12, 'video končí s hudbou');
  assert.equal(fit[0].note, 'x', 'ostatní pole zůstanou');
  assert.equal(fit[1].end, 4, 'zrychlený střih: 2 s ve výsledku = 4 s klipu');
  // Krátký klip: konec jen tam, kam klip sahá (nejbližší dřívější doba).
  const short = fitToBeats([{ clip: 's', start: 0, end: 2.2 }, { clip: 'a', start: 0, end: 20 }], beats, 6, (id) => (id === 's' ? 2.3 : 30));
  assert.equal(short[0].end, 2);
  // Hudba kratší než střihy: zbytek vypadne.
  assert.equal(fitToBeats(cuts, beats, 3, dur).length, 1);
});

test('hudba z cizích dat a zápis času', () => {
  assert.equal(sanitizeAiMusic(null), null);
  assert.equal(sanitizeAiMusic({ file: 'C:\\hudba\\virus.exe' }), null);
  assert.equal(sanitizeAiMusic({ file: 'x\u0000.mp3' }), null);
  assert.deepEqual(sanitizeAiMusic({ file: 'C:\\Hudba\\Song.MP3', offset: '32.456', volume: 3, gameVolume: -1, bpm: 128, drop: 15.5, durationSeconds: 200 }), { file: 'C:\\Hudba\\Song.MP3', name: 'Song.MP3', offset: 32.46, volume: 1, gameVolume: 0, durationSeconds: 200, bpm: 128, drop: 15.5 });
  assert.deepEqual(sanitizeAiMusic({ file: '/home/x/a.flac' }), { file: '/home/x/a.flac', name: 'a.flac', offset: 0, volume: 0.9, gameVolume: 0.25 });
  assert.equal(parseMusicTime('1:23'), 83);
  assert.equal(parseMusicTime('83.5'), 83.5);
  assert.equal(parseMusicTime('1:75'), null);
  assert.equal(parseMusicTime('abc'), null);
  assert.equal(formatMusicTime(83), '1:23');
  assert.equal(formatMusicTime(5.5), '0:05.5');
});

import { accentDrop } from '../dist/esm/aiMusic.js';
test('drop: střih, který na něm začíná, dostane záblesk a bum (jen když nemá vlastní)', () => {
  const cuts = [{ start: 0, end: 4 }, { start: 0, end: 4 }, { start: 0, end: 4, transition: 'fade' }];
  const out = accentDrop(cuts, 4.1);
  assert.deepEqual(out[1], { start: 0, end: 4, transition: 'flash', sfx: 'boom' });
  assert.equal(out[0].transition, undefined);
  assert.deepEqual(accentDrop(cuts, 8)[2], { start: 0, end: 4, transition: 'fade', sfx: 'boom' }, 'vlastní přechod zůstane');
  assert.deepEqual(accentDrop(cuts, 6), cuts, 'drop uprostřed střihu - nic');
  assert.deepEqual(accentDrop(cuts, null), cuts);
});
