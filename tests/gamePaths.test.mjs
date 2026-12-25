import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameNameFromPath, folderToName } from '../dist/esm/gamePaths.js';
import { chooseGame } from '../dist/esm/gamesParse.js';

/** Falešný disk: cesta souboru -> obsah. */
const disk = (files = {}) => {
  const all = Object.entries(files).map(([k, v]) => [k.toLowerCase(), k, v]);
  return {
    epicManifests: 'C:\\ProgramData\\Epic\\Manifests',
    read: (f) => all.find(([k]) => k === f.toLowerCase())?.[2] ?? null,
    list: (d) => all.filter(([k]) => k.startsWith(`${d.toLowerCase()}\\`) && !k.slice(d.length + 1).includes('\\')).map(([, k]) => k.slice(d.length + 1)),
  };
};
const name = (path, files, pretty = 'Titulek') => gameNameFromPath(path, disk(files), pretty);

test('Steam: název z popisu hry, bez popisu ze složky', () => {
  const files = { 'D:\\SteamLibrary\\steamapps\\appmanifest_10.acf': '"AppState"\n{\n"name" "Moje Hra™ 2"\n"installdir" "MojeHra2"\n}' };
  assert.equal(name('D:\\SteamLibrary\\steamapps\\common\\MojeHra2\\bin\\x64\\hra.exe', files), 'Moje Hra 2');
  assert.equal(name('D:\\SteamLibrary\\steamapps\\common\\Jina_hra\\hra.exe', files), 'Jina hra');
});

test('nástroje ze Steamu, spouštěče a hlášení pádů nejsou hry', () => {
  for (const p of ['wallpaper_engine\\wallpaper64.exe', 'Blender\\blender.exe', 'SteamVR\\bin\\vrmonitor.exe', 'Hra\\HraLauncher.exe', 'Hra\\UnityCrashHandler64.exe', 'Hra\\EasyAntiCheat\\EasyAntiCheat_EOS_Setup.exe'])
    assert.equal(name(`C:\\Steam\\steamapps\\common\\${p}`), null, p);
  assert.equal(name('C:\\Program Files\\Epic Games\\neco.exe'), null);
  assert.equal(name('C:\\Program Files\\Epic Games\\UE_5.4\\Engine\\Binaries\\Win64\\UnrealEditor.exe'), null);
});

test('Epic: hra v libovolné složce, engine není hra', () => {
  const files = {
    'C:\\ProgramData\\Epic\\Manifests\\a.item': JSON.stringify({ DisplayName: 'Epická hra', InstallLocation: 'E:/Zabava/Epicka', AppCategories: ['public', 'games'] }),
    'C:\\ProgramData\\Epic\\Manifests\\b.item': '{rozbitý',
    'C:\\ProgramData\\Epic\\Manifests\\c.item': JSON.stringify({ DisplayName: 'Editor', InstallLocation: 'E:\\Editor', AppCategories: ['engines'] }),
  };
  assert.equal(name('E:\\Zabava\\Epicka\\Hra-Win64-Shipping.exe', files), 'Epická hra');
  assert.equal(name('E:\\Zabava\\Epicka2\\neco.exe', files), null, 'jiná složka se stejným začátkem');
  assert.equal(name('E:\\Editor\\Editor-Win64-Shipping.exe', files), null);
});

test('hry, které jen zní jako nástroj, zůstanou hrami', () => {
  assert.equal(name('C:\\Steam\\steamapps\\common\\Unity of Command\\uoc.exe'), 'Unity of Command');
  assert.equal(name('C:\\Steam\\steamapps\\common\\Crash Trilogy\\CrashTrilogy.exe'), 'Crash Trilogy');
});

test('ostatní obchody a GOG v libovolné složce', () => {
  assert.equal(name('C:\\XboxGames\\Sea Quest\\Content\\game.exe'), 'Sea Quest');
  assert.equal(name('C:\\Program Files\\EA Games\\Fotbal 26\\F26.exe'), 'Fotbal 26');
  assert.equal(name('C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games\\Stezka\\s.exe'), 'Stezka');
  assert.equal(name('F:\\Stare\\Rytir\\bin\\r.exe', { 'F:\\Stare\\Rytir\\goggame-123.info': '{"name":"Rytíř"}' }), 'Rytíř');
});

test('mimo obchody: podle enginu; obyčejný program ne', () => {
  assert.equal(name('D:\\stazene\\indie\\indie.exe', { 'D:\\stazene\\indie\\UnityPlayer.dll': '' }), 'Titulek');
  assert.equal(name('D:\\x\\Binaries\\Win64\\Neco-Win64-Shipping.exe'), 'Titulek');
  for (const p of ['C:\\Program Files\\Notion\\Notion.exe', 'C:\\Windows\\System32\\notepad.exe', 'C:\\a.exe', '']) assert.equal(name(p), null, p);
  assert.equal(folderToName('RocketLeague'), 'Rocket League');
});

test('výběr hry: hra z obchodu v okně vyhraje i nad jinou hrou ze Steamu, seznam má přednost', () => {
  const base = { processes: new Set(['a.exe', 'cs2.exe']), custom: {}, steam: null, windowed: new Set(), current: null, fullscreenDetection: false, minecraft: null };
  const fg = (exe) => ({ exe, title: 'x', fullscreen: false });
  assert.deepEqual(chooseGame({ ...base, foreground: fg('a.exe'), installed: 'Hra A' }), { name: 'Hra A', exe: 'a.exe', source: 'installed' });
  assert.equal(chooseGame({ ...base, foreground: fg('a.exe'), installed: 'Hra A', steam: { name: 'B', exe: 'steam:1', source: 'steam' } }).name, 'Hra A');
  assert.equal(chooseGame({ ...base, foreground: fg('cs2.exe'), installed: 'složka' }).name, 'Counter-Strike 2');
  assert.equal(chooseGame({ ...base, foreground: fg('discord.exe'), installed: 'x' }), null);
});
