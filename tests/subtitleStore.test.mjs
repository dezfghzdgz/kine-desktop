// Uložené titulky a zapamatované hlasy (src/main/subtitleStore.ts) - jen soubory v počítači.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SubtitleStore } from '../dist/esm/subtitleStore.js';

const ID = '11111111-2222-4333-8444-555555555555';
const ID2 = '99999999-2222-4333-8444-555555555555';
const print = (i) => Array.from({ length: 16 }, (_, k) => (k === i ? 1 : 0));
const doc = () => ({
  version: 1, language: 'cs', burn: true, style: { size: 5.5, position: 'bottom', outline: true, box: false, uppercase: false, names: false },
  speakers: [{ id: 'me', name: 'Hráč', color: '#ffffff' }, { id: 's1', name: 'Hlas 1', color: '#ffd84a' }],
  lines: [{ id: 'a', t0: 1, t1: 3, text: 'ahoj', speaker: 'me' }, { id: 'b', t0: 4, t1: 6, text: 'nazdar', speaker: 's1' }],
});
const store = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-subs-'));
  return { dir, s: new SubtitleStore(join(dir, 'subtitles'), join(dir, 'voices.json')) };
};

test('uložit, načíst, smazat; cizí id se nikam nezapíše', () => {
  const { dir, s } = store();
  assert.equal(s.get(ID), null);
  assert.ok(s.put(ID, doc(), { s1: print(0) }));
  assert.equal(s.get(ID).lines.length, 2);
  assert.equal(s.has(ID), true);
  assert.equal(s.put('../../zlo', doc()), null);
  assert.equal(s.save('..\\zlo', doc()), null);
  assert.ok(!existsSync(join(dir, 'zlo.json')));
  s.remove(ID);
  assert.equal(s.get(ID), null);
});

test('přejmenovaný mluvčí s otiskem = zapamatovaný hlas; bez otisku nic', () => {
  const { dir, s } = store();
  s.put(ID, doc(), { s1: print(0) });
  const edited = doc();
  edited.speakers[1].name = 'Honza';
  edited.speakers[1].color = '#ff0000';
  edited.speakers[0].name = 'Hráč 1';
  const saved = s.save(ID, edited);
  const voices = s.voiceList();
  assert.deepEqual(voices.map((v) => [v.name, v.color, v.count]), [['Honza', '#ff0000', 1]]);
  assert.equal(saved.speakers[1].voice, voices[0].id);
  assert.equal(saved.speakers[0].voice, null, 'já otisk nemám - nic se nepamatuje');
  // Otisky v souboru hlasů jsou, okno je ale nedostane.
  assert.ok(!('centroid' in voices[0]));
  assert.equal(JSON.parse(readFileSync(join(dir, 'voices.json'), 'utf8'))[0].centroid.length, 16);
  // Další úprava barvy se propíše, hlas se nezdvojí.
  const again = s.get(ID);
  again.speakers[1].color = '#00ff00';
  s.save(ID, again);
  assert.deepEqual(s.voiceList().map((v) => [v.name, v.color]), [['Honza', '#00ff00']]);
  s.deleteVoice(voices[0].id);
  assert.deepEqual(s.voiceList(), []);
});

test('zkrácení klipu: nevypálené titulky se posunou k výsledku i s otisky', () => {
  const { s } = store();
  s.put(ID, doc(), { s1: print(0) });
  s.transfer(ID, ID2, 2, 5, 1);
  assert.deepEqual(s.get(ID2).lines.map((l) => [l.id, l.t0, l.t1]), [['a', 0, 1], ['b', 2, 3]]);
  // U nového klipu jde hlas pojmenovat taky (otisk šel s titulky).
  const d = s.get(ID2);
  d.speakers[1].name = 'Kuba';
  assert.ok(s.save(ID2, d).speakers[1].voice);
  // Výběr mimo všechny řádky: u téhož klipu titulky zmizí.
  s.transfer(ID, ID, 20, 30, 1);
  assert.equal(s.get(ID), null);
});

test('úklid titulků smazaných klipů a poškozený soubor', () => {
  const { dir, s } = store();
  s.put(ID, doc());
  s.put(ID2, doc());
  assert.equal(s.prune(new Set([ID])), 1);
  assert.ok(s.get(ID));
  assert.equal(s.get(ID2), null);
  mkdirSync(join(dir, 'subtitles'), { recursive: true });
  writeFileSync(join(dir, 'subtitles', `${ID2}.json`), '{ rozbité');
  assert.equal(s.get(ID2), null);
  writeFileSync(join(dir, 'voices.json'), 'nesmysl');
  assert.deepEqual(s.voices(), []);
});

test('uložení z okna: zvuky pro plán sestřihu a verze zůstanou, sáhnutí na řádky = ručně upraveno', () => {
  const { s } = store();
  const made = { ...doc(), engine: 2, events: [{ t0: 6, t1: 8, kind: 'laugh' }], scenes: [{ t0: 0, t1: 4, text: 'clutch round', interest: 3 }] };
  s.put(ID, made, { s1: print(0) });
  assert.equal(s.get(ID).edited, undefined);
  // Okno pošle dokument bez událostí a verze (starší okno je nezná) a změní jen vzhled.
  const styled = doc();
  styled.style.size = 7;
  const afterStyle = s.save(ID, styled);
  assert.deepEqual(afterStyle.events, [{ t0: 6, t1: 8, kind: 'laugh' }]);
  assert.equal(afterStyle.engine, 2);
  assert.deepEqual(afterStyle.scenes, [{ t0: 0, t1: 4, text: 'clutch round', interest: 3 }], 'popis dění od Kine AI Pro zůstane');
  assert.equal(afterStyle.edited, undefined, 'změna vzhledu není úprava textu');
  // Oprava textu: od teď jsou titulky "ručně upravené" a samy se už nepřepíšou; značka drží i po dalším uložení.
  const fixed = doc();
  fixed.lines[0].text = 'ahoj všem';
  assert.equal(s.save(ID, fixed).edited, true);
  assert.equal(s.save(ID, fixed).edited, true);
  assert.equal(s.get(ID).lines[0].text, 'ahoj všem');
  assert.equal(s.get(ID).events.length, 1);
  assert.equal(s.get(ID).scenes.length, 1);
});
