// Záložní hlídání jednoduchých zkratek pomocníkem (hry, které systémové zkratky blokují):
// které modifikátory nesmí být navíc, jeden stisk = jedna akce, zkratky do prostředí pomocníka.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupBlockedVks, HotkeyDeduper, parseHotkey } from '../dist/esm/hotkeys.js';
import { hotkeyEnv } from '../dist/esm/winHelperScript.js';

const CTRL = 0x11;
const ALT = 0x12;
const SHIFT = 0x10;
const WIN = 0x5b;

test('záloha: F-klávesa snese držený Shift/Ctrl (běh, plížení), Alt a Win ne', () => {
  assert.deepEqual(backupBlockedVks(parseHotkey('F9')), [ALT, WIN]);
  assert.deepEqual(backupBlockedVks(parseHotkey('Ctrl+F9')), [ALT, WIN]);
  assert.deepEqual(backupBlockedVks(parseHotkey('Alt+F10')), [WIN]);
});

test('záloha: písmena a ostatní klávesy jen s přesnými modifikátory', () => {
  assert.deepEqual(backupBlockedVks(parseHotkey('K')), [CTRL, ALT, SHIFT, WIN]);
  assert.deepEqual(backupBlockedVks(parseHotkey('Ctrl+Shift+S')), [ALT, WIN]);
  assert.deepEqual(backupBlockedVks(parseHotkey('Insert')), [CTRL, ALT, SHIFT, WIN]);
});

test('jeden stisk ohlášený oběma motory = jedna akce (v obou pořadích)', () => {
  const d = new HotkeyDeduper(500);
  assert.equal(d.accept('clip', 'system', 1000), true);
  assert.equal(d.accept('clip', 'helper', 1030), false);
  assert.equal(d.accept('clip', 'helper', 3000), true);
  assert.equal(d.accept('clip', 'system', 3002), false);
});

test('rychlé dva stisky po sobě platí oba', () => {
  const d = new HotkeyDeduper(500);
  assert.equal(d.accept('clip', 'system', 1000), true);
  assert.equal(d.accept('clip', 'helper', 1020), false);
  assert.equal(d.accept('clip', 'system', 1250), true);
  assert.equal(d.accept('clip', 'helper', 1270), false);
});

test('hra blokuje systémové zkratky: platí každý stisk ze zálohy a pozná se to', () => {
  const d = new HotkeyDeduper(500);
  assert.equal(d.accept('clip', 'helper', 1000), true);
  assert.equal(d.alone('clip', 1000), true);
  assert.equal(d.accept('clip', 'helper', 1200), true);
  // Ozvala se i systémová zkratka -> tenhle stisk už "sám" nebyl.
  assert.equal(d.accept('clip', 'system', 1210), false);
  assert.equal(d.alone('clip', 1200), false);
});

test('různé zkratky se navzájem neruší', () => {
  const d = new HotkeyDeduper(500);
  assert.equal(d.accept('clip', 'system', 1000), true);
  assert.equal(d.accept('toggle', 'helper', 1010), true);
});

test('zkratky do prostředí pomocníka: blokované na stejných místech', () => {
  assert.deepEqual(hotkeyEnv([[0x78], [0x77, 0x78]], [[ALT, WIN], []]), { KINE_HOTKEYS: '120;119,120', KINE_HOTKEY_BLOCK: '18,91;' });
  assert.deepEqual(hotkeyEnv([[0x78], [0x05]], [[], [ALT]]), { KINE_HOTKEYS: '120;5', KINE_HOTKEY_BLOCK: ';18' });
  assert.deepEqual(hotkeyEnv([[0x78]]), { KINE_HOTKEYS: '120', KINE_HOTKEY_BLOCK: '' });
  assert.deepEqual(hotkeyEnv([]), { KINE_HOTKEYS: '', KINE_HOTKEY_BLOCK: '' });
});
