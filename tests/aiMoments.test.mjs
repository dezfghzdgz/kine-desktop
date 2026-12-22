// Přesné okamžiky ze zvuku pro AI sestřih: údery a tichá místa, řádek pro AI, přichycení efektů.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioMoments, momentsLine, nearestPeak, snapFxToMoments, MOMENTS_MAX_PEAKS, MOMENTS_PROMPT, MOMENTS_SAMPLE_RATE } from '../dist/esm/aiMoments.js';
import { aiPrompt } from '../dist/esm/aiEdit.js';

const SR = MOMENTS_SAMPLE_RATE;
/** Zkušební zvuk: stálý šum (hra), tiché místo a údery (krátké hlasité rány) v daných časech. */
function sound(seconds, { hits = [], quiet = [], bed = 0.03, seed = 7 } = {}) {
  const out = new Float32Array(Math.round(seconds * SR));
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const q = quiet.some(([a, b]) => t >= a && t < b);
    out[i] = rnd() * (q ? 0.0004 : bed);
  }
  for (const [t, amp = 0.8] of hits) {
    const from = Math.round(t * SR);
    for (let k = 0; k < SR * 0.12 && from + k < out.length; k++) out[from + k] += rnd() * amp * Math.exp(-k / (SR * 0.03));
  }
  return out;
}

test('údery se najdou na setiny a tiché místo taky; stálý šum bez úderů nedá nic', () => {
  const m = audioMoments(sound(22, { hits: [[3.42], [7.9, 0.5], [12.1, 0.9]], quiet: [[14, 18.5]] }), SR);
  assert.equal(m.peaks.length, 3, JSON.stringify(m.peaks));
  for (const [i, t] of [3.42, 7.9, 12.1].entries()) assert.ok(Math.abs(m.peaks[i].t - t) <= 0.03, `${m.peaks[i].t} vs ${t}`);
  assert.equal(m.quiet.length, 1);
  assert.ok(Math.abs(m.quiet[0].t0 - 14) < 0.1 && Math.abs(m.quiet[0].t1 - 18.5) < 0.1, JSON.stringify(m.quiet));
  const flat = audioMoments(sound(12), SR);
  assert.deepEqual(flat, { peaks: [], quiet: [] });
  // Moc krátký zvuk se nehodnotí.
  assert.deepEqual(audioMoments(new Float32Array(100), SR), { peaks: [], quiet: [] });
});

test('dávka ran těsně po sobě je jeden okamžik; síla rozliší výrazné údery', () => {
  const burst = audioMoments(sound(8, { hits: [[2.0], [2.1], [2.2], [5.0]] }), SR);
  assert.equal(burst.peaks.length, 2, JSON.stringify(burst.peaks));
  const mixed = audioMoments(sound(30, { hits: [[2, 0.15], [5, 0.15], [8, 0.2], [11, 0.2], [14, 0.95], [17, 0.15], [20, 0.2]] }), SR);
  const strongest = mixed.peaks.filter((p) => p.strength === 3);
  assert.equal(strongest.length, 1);
  assert.ok(Math.abs(strongest[0].t - 14) < 0.05);
});

test('řádek pro AI: přesné časy, nejvýš pár nejsilnějších, a zadání vysvětlí, co znamená', () => {
  const line = momentsLine({ peaks: [{ t: 3.42, strength: 3 }, { t: 7.9, strength: 1 }], quiet: [{ t0: 14, t1: 18.5 }] }, 22);
  assert.deepEqual(line, { t0: 0, t1: 22, who: 'audio', text: '(measured from the sound and picture, exact seconds: loud hits at 3.42 (strong), 7.9; quiet 14-18.5)' });
  assert.equal(momentsLine({ peaks: [], quiet: [] }, 22), null);
  assert.equal(momentsLine(null, 22), null);
  const many = momentsLine({ peaks: Array.from({ length: 40 }, (_, i) => ({ t: i, strength: i % 5 === 0 ? 3 : 1 })), quiet: [] }, 60);
  // Když je úderů hodně, slabé (síla 1) se AI neříkají - jen by ji mátly.
  assert.equal(many.text.split('hits at ')[1].split(',').length, 8);
  const strong = momentsLine({ peaks: Array.from({ length: 40 }, (_, i) => ({ t: i, strength: 3 })), quiet: [] }, 60);
  assert.equal(strong.text.split('hits at ')[1].split(',').length, MOMENTS_MAX_PEAKS);
  assert.ok(many.text.includes('0 (strong)') && many.text.includes('35 (strong)'));
  const p = aiPrompt([{ id: 'a', title: 'Klip', game: null, durationSeconds: 22, lines: [], audio: line.text }], 30, 'čeština');
  assert.ok(p.system.includes(MOMENTS_PROMPT));
  assert.match(p.user, /\[0-22\] audio: \(measured from the sound and picture, exact seconds: loud hits at 3\.42 \(strong\)/);
});

test('efekty se přichytí na skutečný úder: blízký vždy, vzdálenější jen výrazný, jinak nic', () => {
  const peaks = [{ t: 4.42, strength: 1 }, { t: 7.0, strength: 3 }, { t: 12, strength: 1 }];
  assert.equal(nearestPeak(4.1, peaks), 4.42); // do 0,6 s i slabý
  assert.equal(nearestPeak(5.8, peaks), 7.0); // dál jen výrazný
  assert.equal(nearestPeak(10.5, peaks), null); // slabý úder 1,5 s daleko nic nepřitáhne
  const cut = { clip: 'a', start: 2, end: 10, note: '', sfx: 'boom', sfxAt: 2.0, freeze: { at: 4.6, dur: 1 }, scene: [{ kind: 'ring', x: 0.5, y: 0.5, size: 0.2, at: 2.6, dur: 1 }, { kind: 'lines', at: 0.1, dur: 1 }] };
  const out = snapFxToMoments(cut, peaks);
  assert.equal(out.sfxAt, 2.42); // 4,42 s v klipu = 2,42 s od začátku střihu
  assert.equal(out.freeze.at, 4.85); // 0,15 s před úderem v 7,0
  assert.equal(out.scene[0].at, 2.42);
  assert.equal(out.scene[1].at, 0.1); // rychlostní čáry se nehýbou
  assert.deepEqual(cut.freeze, { at: 4.6, dur: 1 }); // původní střih se nemění
  // Bez úderů ve střihu beze změny (stejný objekt).
  const far = { clip: 'a', start: 20, end: 25, note: '', sfx: 'boom', sfxAt: 1 };
  assert.equal(snapFxToMoments(far, peaks), far);
});

// ---- 0.35.0: ostré snímky z okamžiků ve zvuku ----
test('ostré snímky: nejsilnější údery napříč klipy, kousek za úderem, s rozestupem a v rozpočtu', async () => {
  const { sharpFrameTimes, mergeFrames, AI_SHARP_BUDGET } = await import('../dist/esm/aiEdit.js');
  const clips = [
    { id: 'a', durationSeconds: 30, peaks: [{ t: 5, strength: 3 }, { t: 5.4, strength: 3 }, { t: 12, strength: 2 }, { t: 20, strength: 1 }, { t: 29.99, strength: 3 }] },
    { id: 'b', durationSeconds: 20, peaks: [{ t: 3, strength: 2 }] },
    { id: 'c', durationSeconds: 20, peaks: [{ t: 3, strength: 1 }] },
  ];
  const plan = sharpFrameTimes(clips);
  // 5,4 je moc blízko 5 (stejný okamžik); slabý úder (síla 1) ostrý snímek nedostane; konec klipu se nepřeleze.
  assert.deepEqual(plan, [{ id: 'a', times: [5.12, 12.12, 29.95] }, { id: 'b', times: [3.12] }]);
  // Malý rozpočet: napřed nejsilnější, a ne všechno z jednoho klipu.
  assert.deepEqual(sharpFrameTimes(clips, 2), [{ id: 'a', times: [5.12, 29.95] }]);
  const loud = Array.from({ length: 10 }, (_, i) => ({ id: 'k' + i, durationSeconds: 60, peaks: Array.from({ length: 10 }, (_, k) => ({ t: 2 + k * 5, strength: 3 })) }));
  const big = sharpFrameTimes(loud);
  assert.equal(big.reduce((n, c) => n + c.times.length, 0), AI_SHARP_BUDGET);
  assert.ok(big.length >= 8, 'ostré snímky se mají rozdělit mezi klipy');
  assert.deepEqual(sharpFrameTimes([{ id: 'x', durationSeconds: 10, peaks: [] }]), []);
  // Sloučení: malý snímek těsně u ostrého vypadne, pořadí podle času.
  assert.deepEqual(mergeFrames([{ t: 1 }, { t: 5 }, { t: 9 }], [{ t: 5.12, s: 1 }]), [{ t: 1 }, { t: 5.12, s: 1 }, { t: 9 }]);
});

// ---- 0.35.3: úklid úderů podle skutečného klipu (30 s klipu s hovorem dávalo 30 "úderů") ----
test('kraj klipu není úder a hustý sled úderů (řeč) se zredukuje na výrazné', async () => {
  const { calmPeaks } = await import('../dist/esm/aiMoments.js');
  // Kraje pryč.
  assert.deepEqual(calmPeaks([{ t: 0.1, strength: 3 }, { t: 5, strength: 1 }, { t: 29.9, strength: 3 }], 30), [{ t: 5, strength: 1 }]);
  // Řídké údery zůstanou i slabé.
  const sparse = [{ t: 3, strength: 1 }, { t: 9, strength: 2 }, { t: 20, strength: 1 }];
  assert.deepEqual(calmPeaks(sparse, 30), sparse);
  // Víc než jeden za dvě vteřiny = řeč / rušno: jen síla 2-3.
  const dense = Array.from({ length: 28 }, (_, i) => ({ t: 1 + i, strength: i % 7 === 0 ? 3 : 1 }));
  assert.deepEqual(calmPeaks(dense, 30).map((p) => p.t), [1, 8, 15, 22]);
  // Hovor přes celý klip (slabiky jako samé "údery" podobné síly) nesmí dát úder za vteřinu.
  const sr = SR;
  const out = new Float32Array(20 * sr);
  let s = 3;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const syll = (t * 3.3) % 1 < 0.45 ? 0.25 + 0.1 * Math.sin(t * 1.7) : 0.01; // slabiky ~3 za vteřinu
    out[i] = rnd() * syll;
  }
  const m = audioMoments(out, sr);
  assert.ok(m.peaks.length <= 6, `z řeči ${m.peaks.length} úderů`);
});

// ---- 0.35.3: kde se v obraze nic nehýbe ----
test('stojící obraz: úseky bez pohybu aspoň 2,5 s; krátké zastavení a pohyb ne; AI se to řekne', async () => {
  const { stillRanges, momentsLine, MOTION_W, MOTION_H, MOTION_FPS, MOMENTS_PROMPT } = await import('../dist/esm/aiMoments.js');
  const size = MOTION_W * MOTION_H;
  // 0-5 s stojí, 5-12 s se hýbe, 12-13 s stojí (krátké - nepočítá se), 13-15 hýbe, 15-20 stojí.
  const moving = (t) => (t >= 5 && t < 12) || (t >= 13 && t < 15);
  const n = 20 * MOTION_FPS;
  const frames = new Uint8Array(n * size);
  let v = 100;
  for (let i = 0; i < n; i++) {
    if (moving(i / MOTION_FPS)) v = (v + 37) % 200;
    frames.fill(v, i * size, (i + 1) * size);
  }
  const still = stillRanges(frames);
  assert.equal(still.length, 2, JSON.stringify(still));
  assert.ok(Math.abs(still[0].t0 - 0) < 0.3 && Math.abs(still[0].t1 - 4.75) < 0.5, JSON.stringify(still));
  assert.ok(Math.abs(still[1].t0 - 14.75) < 0.5 && still[1].t1 >= 19.5, JSON.stringify(still));
  assert.deepEqual(stillRanges(new Uint8Array(size)), []);
  const line = momentsLine({ peaks: [], quiet: [], still }, 20);
  assert.match(line.text, /picture still \d/);
  assert.match(MOMENTS_PROMPT, /"picture still" means nothing moves on screen/);
});

test('křivka zvuku: špičky po kouscích, 0-1, konec se neztratí', async () => {
  const { peakBuckets } = await import('../dist/esm/aiMoments.js');
  const s = new Float32Array(1000);
  s[10] = -0.5; s[999] = 2;
  const p = peakBuckets(s, 10);
  assert.equal(p.length, 10);
  assert.equal(p[0], 0.5);
  assert.equal(p[9], 1);
  assert.equal(p[5], 0);
  assert.deepEqual(peakBuckets(new Float32Array(0), 3), [0, 0, 0]);
});
