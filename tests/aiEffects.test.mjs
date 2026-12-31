import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_FX_PROMPT, AI_STYLES, AI_STYLE_PROMPTS, aiStyleOf, cutOutputSeconds, focusPoint, fxAudioFilters, fxFilters, fxPreview, fxTitle, hasFx, sanitizeCutFx } from '../dist/esm/aiEffects.js';

test('efekty z cizích dat: jen známé hodnoty v mezích, zbytek vypadne', () => {
  assert.deepEqual(sanitizeCutFx(null), {});
  assert.deepEqual(sanitizeCutFx('x'), {});
  // Rychlost na nejbližší nabízenou; 1 = žádný efekt.
  assert.equal(sanitizeCutFx({ speed: 0.6 }).speed, 0.5);
  assert.equal(sanitizeCutFx({ speed: 1.9 }).speed, 2);
  assert.equal(sanitizeCutFx({ speed: 5 }).speed, 2);
  assert.equal(sanitizeCutFx({ speed: 1.05 }).speed, undefined);
  assert.equal(sanitizeCutFx({ speed: -1 }).speed, undefined);
  assert.equal(sanitizeCutFx({ speed: 'fast' }).speed, undefined);
  // Přiblížení: od 1,05, po 0,05, nejvýš 1,8; kam a najetí jen s přiblížením.
  assert.deepEqual(sanitizeCutFx({ zoom: 1.33, focus: 'top', push: true }), { zoom: 1.35, focus: 'top', push: true });
  assert.deepEqual(sanitizeCutFx({ zoom: 4 }), { zoom: 1.8 });
  assert.deepEqual(sanitizeCutFx({ zoom: 1.01, focus: 'top', push: true }), {});
  assert.deepEqual(sanitizeCutFx({ zoom: 1.2, focus: 'center' }), { zoom: 1.2 });
  assert.deepEqual(sanitizeCutFx({ zoom: 1.2, focus: 'nowhere', push: 'yes' }), { zoom: 1.2 });
  // Filtr, přechod, otřes jen ze seznamu / přesně true.
  assert.deepEqual(sanitizeCutFx({ filter: 'bw', transition: 'flash', shake: true }), { filter: 'bw', transition: 'flash', shake: true });
  assert.deepEqual(sanitizeCutFx({ filter: 'sepia', transition: 'explode', shake: 1 }), {});
  // Nápis: bez řídicích znaků a znaků ASS ({ } \), mezery srovnané, nejvýš 40 znaků.
  assert.equal(sanitizeCutFx({ text: '  Co\n{\\b1}to   bylo?! ' }).text, 'Co b1 to bylo?!');
  assert.equal(sanitizeCutFx({ text: 'x'.repeat(80) }).text.length, 40);
  assert.equal(sanitizeCutFx({ text: '   ' }).text, undefined);
  assert.equal(hasFx({ speed: 1 }), false);
  assert.equal(hasFx({ filter: 'warm' }), true);
});

test('délka střihu ve výsledku se zrychlením i zpomalením', () => {
  assert.equal(cutOutputSeconds({ start: 2, end: 8 }), 6);
  assert.equal(cutOutputSeconds({ start: 2, end: 8, speed: 2 }), 3);
  assert.equal(cutOutputSeconds({ start: 2, end: 8, speed: 0.5 }), 12);
  assert.equal(cutOutputSeconds({ start: 8, end: 2 }), 0);
});

test('filtry ffmpeg: přiblížení, najetí, otřes, barvy a přechody', () => {
  assert.deepEqual(fxFilters({}, { w: 1280, h: 720 }, 30, 5), { base: [], end: [] });
  const zoom = fxFilters({ zoom: 1.5, focus: 'top' }, { w: 1280, h: 720 }, 30, 5);
  assert.deepEqual(zoom.base, ['crop=w=trunc(iw/1.5/2)*2:h=trunc(ih/1.5/2)*2:x=(iw-ow)*0.5:y=(ih-oh)*0.12', 'scale=1280:720']);
  const push = fxFilters({ zoom: 1.4, push: true }, { w: 1281, h: 721 }, 59.94, 4);
  assert.equal(push.base.length, 1);
  assert.match(push.base[0], /^zoompan=z='1\+0\.400\*min\(it\/4\.00\\,1\)':x='\(iw-iw\/zoom\)\*0\.5':y='\(ih-ih\/zoom\)\*0\.5':d=1:s=1280x720:fps=60$/);
  const shake = fxFilters({ shake: true }, { w: 1920, h: 1080 }, 30, 3).base;
  assert.equal(shake.length, 2);
  assert.match(shake[0], /^crop=w=iw-46:h=ih-26:x='23\+23\*sin\(37\*t\)\*exp\(-3\*t\)':y='13\+13\*cos\(29\*t\)\*exp\(-3\*t\)'$/);
  assert.equal(shake[1], 'scale=1920:1080');
  assert.deepEqual(fxFilters({ filter: 'bw' }, { w: 640, h: 360 }, 30, 3).base, ['hue=s=0,eq=contrast=1.12']);
  assert.deepEqual(fxFilters({ transition: 'fade' }, { w: 640, h: 360 }, 30, 3).end, ['fade=t=in:st=0:d=0.40']);
  assert.deepEqual(fxFilters({ transition: 'fade' }, { w: 640, h: 360 }, 30, 0.6).end, ['fade=t=in:st=0:d=0.20']);
  assert.deepEqual(fxFilters({ transition: 'flash' }, { w: 640, h: 360 }, 30, 3).end, ['fade=t=in:st=0:d=0.20:color=white']);
  // Pořadí: přiblížení, otřes, filtr.
  const all = fxFilters({ zoom: 1.2, shake: true, filter: 'warm' }, { w: 640, h: 360 }, 30, 3).base;
  assert.equal(all.length, 5);
  assert.match(all[0], /^crop=w=trunc\(iw\/1\.2/);
  assert.match(all[2], /^crop=w=iw-/);
  assert.match(all[4], /^colorbalance=/);
  assert.deepEqual(fxAudioFilters({ transition: 'fade' }, 3), ['afade=t=in:st=0:d=0.40']);
  assert.deepEqual(fxAudioFilters({ transition: 'flash' }, 3), []);
  assert.deepEqual(focusPoint('left'), { x: 0.12, y: 0.5 });
});

test('nápis střihu, náhled v okně a styly sestřihu', () => {
  assert.equal(fxTitle({}, 5), null);
  assert.deepEqual(fxTitle({ text: 'GG' }, 5), { t0: 0.1, t1: 1.9, text: 'GG' });
  assert.deepEqual(fxTitle({ text: 'GG' }, 1.2), { t0: 0.1, t1: 1.1, text: 'GG' });
  assert.deepEqual(fxTitle({ text: 'GG' }, 0.4), { t0: 0.1, t1: 0.6, text: 'GG' });
  assert.deepEqual(fxPreview({}), { filter: '', transform: '', origin: '50% 50%', rate: 1 });
  assert.deepEqual(fxPreview({ zoom: 1.3, focus: 'right', filter: 'bw', speed: 0.5 }), { filter: 'grayscale(1) contrast(1.12)', transform: 'scale(1.3)', origin: '88% 50%', rate: 0.5 });
  assert.deepEqual([...AI_STYLES], ['auto', 'pro', 'montage', 'story', 'words', 'tiktok', 'cinematic', 'meme', 'calm']);
  assert.equal(AI_STYLE_PROMPTS.auto, '');
  for (const s of AI_STYLES.slice(1)) assert.match(AI_STYLE_PROMPTS[s], /^Style: /);
  assert.equal(aiStyleOf('pro'), 'pro');
  assert.equal(aiStyleOf('hack'), 'auto');
  assert.equal(aiStyleOf(undefined), 'auto');
  for (const word of ['"speed"', '"zoom"', '"focus"', '"push"', '"filter"', '"transition"', '"shake"', '"text"']) assert.ok(AI_FX_PROMPT.includes(word), word);
});

// ---- 0.26.0: zvuky, efekty ve scéně, zastavený snímek ------------------------------------------
import { AI_SFX, SFX_SOURCES, sanitizeSceneFx, sceneArtAspect, sceneArtKey, sceneOverlayBox, sfxSource, sfxStart } from '../dist/esm/aiEffects.js';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

test('zvuk, efekty ve scéně a zastavení z odpovědi AI: jen známé věci v mezích', () => {
  const fx = sanitizeCutFx({ sfx: 'boom', sfxAt: '2.345', scene: [{ kind: 'ring', x: 1.4, y: -1, size: 0.2, at: 1, dur: 9 }, { kind: 'emoji', emoji: '🍆' }, { kind: 'burst', text: '  KABOOOOOOOOOM!!!  {x}' }, { kind: 'lines', x: 0.1 }, { kind: 'ring' }], freeze: { at: 1.5, dur: 9, draw: '  korunu\nna hráče  ' } });
  assert.equal(fx.sfx, 'boom');
  assert.equal(fx.sfxAt, 2.35);
  assert.equal(fx.scene.length, 3, 'nejvýš tři');
  assert.deepEqual(fx.scene[0], { kind: 'ring', x: 1, y: 0, size: 0.2, at: 1, dur: 4 });
  assert.equal(fx.scene[1].emoji, '😂', 'emoji jen ze seznamu');
  assert.equal(fx.scene[2].text, 'KABOOOOOOOOO');
  assert.deepEqual(fx.freeze, { at: 1.5, dur: 3, draw: 'korunu na hráče' });
  assert.deepEqual(sanitizeCutFx({ sfx: 'fart', scene: 'x', freeze: { at: -1 } }), {});
  assert.deepEqual(sanitizeSceneFx({ kind: 'lines', x: 0.1, y: 0.9, size: 0.2 }), { kind: 'lines', x: 0.5, y: 0.5, size: 1, at: 0, dur: 1.2 });
  assert.equal(sanitizeSceneFx({ kind: 'hologram' }), null);
  // Zastavení prodlouží střih ve výsledku.
  assert.equal(cutOutputSeconds({ start: 0, end: 4, speed: 2, freeze: { at: 1, dur: 1.5 } }), 3.5);
});

test('kdy zazní zvuk: od začátku střihu, se zrychlením, po zastavení později, riser končí v okamžiku', () => {
  assert.equal(sfxStart({ sfx: 'boom' }), 0);
  assert.equal(sfxStart({ sfx: 'boom', sfxAt: 3, speed: 2 }), 1.5);
  assert.equal(sfxStart({ sfx: 'hit', sfxAt: 3, freeze: { at: 1, dur: 1.2 } }), 4.2);
  assert.equal(sfxStart({ sfx: 'riser', sfxAt: 2 }), Math.round((2 - SFX_SOURCES.riser.dur) * 100) / 100);
  assert.equal(sfxStart({}), 0);
  for (const k of AI_SFX) assert.match(sfxSource(k), /^aevalsrc='[^']+':s=48000:d=[\d.]+.*aformat=sample_fmts=fltp:channel_layouts=stereo$/);
});

test('efekt ve scéně: kam položit obrázek (šipka špičkou na místo), čas po zrychlení a posunu', () => {
  const frame = { w: 1920, h: 1080 };
  assert.deepEqual(sceneOverlayBox({ kind: 'ring', x: 0.3, y: 0.6, size: 0.2, at: 2, dur: 1 }, frame, 2), { cx: 0.3, cy: 0.6, w: 0.2, from: 1, to: 2 });
  const arrow = sceneOverlayBox({ kind: 'arrow', x: 0.5, y: 0.5, size: 0.2, at: 0, dur: 1 }, frame);
  assert.equal(arrow.w, 0.16);
  assert.equal(arrow.cy, Math.round((0.5 - (0.16 * 1920) / 1080 / 2) * 100) / 100, 'špička dole uprostřed obrázku míří na bod');
  assert.deepEqual(sceneOverlayBox({ kind: 'lines', x: 0.1, y: 0.1, size: 1, at: 3, dur: 1 }, frame, 1, 1), { cx: 0.5, cy: 0.5, w: 1, from: 2, to: 3 });
  assert.equal(sceneArtKey({ kind: 'emoji', emoji: '🔥' }), 'emoji:🔥');
  assert.equal(sceneArtKey({ kind: 'burst', text: 'GG' }), 'burst:GG');
  assert.equal(sceneArtKey({ kind: 'lines' }, { w: 1280, h: 800 }), 'lines:1.60');
  assert.equal(sceneArtAspect('burst', frame), 1.25);
});

const FFMPEG = join(process.cwd(), 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
test('zvukové efekty doopravdy: ffmpeg každý vyrobí, je slyšet a nepřebudí', { skip: !existsSync(FFMPEG) && 'ffmpeg-static chybí' }, () => {
  for (const k of AI_SFX) {
    const r = spawnSync(FFMPEG, ['-hide_banner', '-f', 'lavfi', '-i', sfxSource(k), '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${k}: ${String(r.stderr).slice(-300)}`);
    const max = Number(/max_volume: ([-\d.]+) dB/.exec(r.stderr)?.[1]);
    assert.ok(max > -20 && max <= 0, `${k}: špička ${max} dB`);
  }
});

// ---- 0.33.0: přechody jako ve střižně (prolínání), černá obrazovka s nápisem ----
test('přechody: prolínací mají druh pro ffmpeg, délka se zkrátí u krátkých střihů a první střih se neprolíná', async () => {
  const { AI_TRANSITIONS, AI_XFADE, xfadeSeconds, soloTransition, sanitizeCutFx, fxFilters, AI_FX_PROMPT } = await import('../dist/esm/aiEffects.js');
  for (const t of AI_TRANSITIONS) {
    assert.equal(sanitizeCutFx({ transition: t }).transition, t);
    assert.ok(AI_FX_PROMPT.includes(`"${t}"`), `AI o přechodu ${t} neví`);
  }
  assert.equal(sanitizeCutFx({ transition: 'explode' }).transition, undefined);
  for (const x of Object.values(AI_XFADE)) assert.match(x.kind, /^[a-z]{2,16}$/);
  assert.equal(xfadeSeconds('dissolve', 5, 5), 0.5);
  assert.equal(xfadeSeconds('dissolve', 0.9, 5), 0.3);
  assert.equal(xfadeSeconds('dissolve', 0.2, 5), 0); // moc krátké = obyčejný střih
  assert.equal(xfadeSeconds('flash', 5, 5), 0); // záblesk se neprolíná
  assert.equal(xfadeSeconds(undefined, 5, 5), 0);
  assert.equal(soloTransition('dip'), 'fade');
  assert.equal(soloTransition('wipe'), undefined);
  assert.equal(soloTransition('flash'), 'flash');
  // Prolínací přechody nedělají nic na střihu samotném (řeší je spojování); glitch ano.
  assert.deepEqual(fxFilters({ transition: 'dissolve' }, { w: 1280, h: 720 }, 30, 4).end, []);
  assert.match(fxFilters({ transition: 'glitch' }, { w: 1280, h: 720 }, 30, 4).end.join(','), /rgbashift=.*noise=/);
});

test('černá obrazovka s nápisem: jen krátký čistý text a rozumná délka, počítá se do délky výsledku', async () => {
  const { sanitizeCutFx, cutOutputSeconds, AI_CARD_TEXT_MAX } = await import('../dist/esm/aiEffects.js');
  assert.deepEqual(sanitizeCutFx({ card: { text: '  O 3 hodiny\n později ', dur: 2 } }).card, { text: 'O 3 hodiny později', dur: 2 });
  assert.deepEqual(sanitizeCutFx({ card: { text: 'Kolo 2' } }).card, { text: 'Kolo 2', dur: 1.6 });
  assert.deepEqual(sanitizeCutFx({ card: { text: '', dur: 1 } }).card, { text: '', dur: 1 }); // jen černá pauza
  assert.equal(sanitizeCutFx({ card: { text: '' } }).card, undefined);
  assert.equal(sanitizeCutFx({ card: 'x' }).card, undefined);
  assert.equal(sanitizeCutFx({ card: { text: 'x', dur: 99 } }).card.dur, 4);
  assert.equal(sanitizeCutFx({ card: { text: 'a{\\b1}b'.repeat(30), dur: 1 } }).card.text.length <= AI_CARD_TEXT_MAX, true);
  assert.doesNotMatch(sanitizeCutFx({ card: { text: '{\\fs200}x', dur: 1 } }).card.text, /[{}\\]/);
  assert.equal(cutOutputSeconds({ start: 0, end: 4, speed: 2, card: { text: 'x', dur: 1.5 } }), 3.5);
});
