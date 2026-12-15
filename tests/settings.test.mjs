import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSettings, DEFAULT_SETTINGS, isAccelerator, isDiscordWebhook, suggestedMbps } from '../dist/esm/settingsSchema.js';
import { parseHotkey, formatHotkey, isSimpleHotkey, toAccelerator, hotkeyVks, hotkeyLabel, partFromCode, partFromGamepadButton, HotkeyRecorder, PAD_VK_BASE } from '../dist/esm/hotkeys.js';
import { clipFileBase, defaultClipTitle, gameHashtag, safeFilePart, formatBytes, formatDuration } from '../dist/esm/clipNaming.js';
import { translate, langFromLocale, DICTS, LANG_NAMES } from '../dist/esm/i18n.js';
import { PERFORMANCE, performanceProfile } from '../dist/esm/performance.js';

test('rozbité nastavení se srovná na výchozí', () => {
  const s = sanitizeSettings({ clipSeconds: 'abc', fps: 45, codec: 'av1', clipHotkey: 'Ctrl+', detection: 'x', customGames: { ' CS2.EXE ': 'CS' }, siteUrl: 'ftp://x' });
  assert.equal(s.clipSeconds, DEFAULT_SETTINGS.clipSeconds);
  assert.equal(s.fps, DEFAULT_SETTINGS.fps);
  assert.equal(DEFAULT_SETTINGS.fps, 60);
  assert.equal(s.codec, 'auto');
  assert.equal(s.clipHotkey, 'F8');
  assert.equal(s.detection, 'games');
  assert.deepEqual(s.customGames, { 'cs2.exe': 'CS' });
  assert.equal(s.siteUrl, DEFAULT_SETTINGS.siteUrl);
});

test('platné hodnoty projdou, délka klipu se ořeže', () => {
  const s = sanitizeSettings({ clipSeconds: 900, clipHotkey: 'Ctrl+Shift+S', siteUrl: 'http://localhost:3000/' });
  assert.equal(s.clipSeconds, 300);
  assert.equal(s.clipHotkey, 'Ctrl+Shift+S');
  assert.equal(s.siteUrl, 'http://localhost:3000');
});

test('zkratky: klávesy, modifikátory, víc kláves najednou, myš', () => {
  assert.ok(isAccelerator('F8'));
  assert.ok(isAccelerator('Alt+Z'));
  assert.ok(isAccelerator('Ctrl+Shift+num5'));
  assert.ok(isAccelerator('F8+F9'));
  assert.ok(isAccelerator('Ctrl+Mouse5'));
  assert.ok(!isAccelerator('Ctrl'));
  assert.ok(!isAccelerator('Foo+F8'));
  assert.ok(!isAccelerator('Mouse1'));
  // jednoduché -> systémová zkratka Electronu
  const simple = parseHotkey('Shift+Ctrl+S');
  assert.equal(formatHotkey(simple), 'Ctrl+Shift+S');
  assert.ok(isSimpleHotkey(simple));
  assert.equal(toAccelerator(simple), 'Ctrl+Shift+S');
  assert.equal(toAccelerator(parseHotkey('ScrollLock')), 'Scrolllock');
  // složené -> pomocník (virtual-key kódy)
  const chord = parseHotkey('F8+F9');
  assert.ok(!isSimpleHotkey(chord));
  assert.equal(toAccelerator(chord), null);
  assert.deepEqual(hotkeyVks(chord), [0x77, 0x78]);
  assert.deepEqual(hotkeyVks(parseHotkey('Ctrl+Mouse5')), [0x11, 0x06]);
  assert.ok(!isSimpleHotkey(parseHotkey('Pause')), 'Pause umí jen pomocník');
  assert.equal(hotkeyLabel('Ctrl+Shift+S'), 'Ctrl + Shift + S');
  assert.equal(hotkeyLabel('Mouse4'), 'Mouse 4');
  assert.equal(hotkeyLabel('num5'), 'Num 5');
  assert.deepEqual(partFromCode('KeyS'), { kind: 'key', part: 'S' });
  assert.deepEqual(partFromCode('ControlLeft'), { kind: 'mod', part: 'Ctrl' });
  assert.equal(partFromCode('Escape'), null);
});

test('záznam zkratky: drží se víc kláves, hotovo po puštění všech', () => {
  const r = new HotkeyRecorder();
  assert.ok(r.keyDown('ControlLeft'));
  assert.ok(r.keyDown('F8'));
  assert.equal(r.keyUp('ControlLeft'), null, 'F8 se ještě drží');
  assert.deepEqual(r.keyUp('F8'), { mods: ['Ctrl'], keys: ['F8'], mouse: [], pad: [] });
  // samotný modifikátor zkratku nedělá
  r.keyDown('ShiftLeft');
  assert.equal(r.keyUp('ShiftLeft'), null);
  // dvě klávesy najednou
  r.keyDown('F8');
  r.keyDown('F9');
  r.keyUp('F9');
  assert.equal(formatHotkey(r.keyUp('F8')), 'F8+F9');
  // tlačítko myši
  assert.ok(r.mouseDown(4));
  assert.equal(formatHotkey(r.mouseUp(4)), 'Mouse5');
  assert.ok(!r.mouseDown(0), 'levé tlačítko se nenabízí');
});

test('názvy klipů a souborů', () => {
  const at = new Date(2026, 8, 21, 20, 14, 5);
  assert.equal(clipFileBase(at, 'Counter-Strike 2'), 'Kine 2026-09-21 20-14-05 Counter-Strike 2');
  assert.equal(clipFileBase(at, 'A:B/C*D?'), 'Kine 2026-09-21 20-14-05 ABCD');
  assert.equal(defaultClipTitle(at, 'CS2', 'klip'), 'CS2 · klip 21. 9. 20:14');
  assert.equal(defaultClipTitle(at, null), 'Clip 21. 9. 20:14');
  assert.equal(gameHashtag('Counter-Strike 2'), 'counterstrike2');
  assert.equal(gameHashtag("Baldur's Gate 3"), 'baldursgate3');
  assert.equal(safeFilePart('   '), 'clip');
  assert.equal(formatDuration(75), '1:15');
  assert.equal(formatDuration(3725), '1:02:05');
  assert.equal(formatBytes(512 * 1024), '512 kB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.5 GB');
});

test('překlady: dosazení proměnných a jazyk ze systému', () => {
  assert.equal(translate('cs', 'toastClipSaved', { seconds: 30 }), 'Klip uložen · 30 s');
  assert.equal(translate('en', 'toastClipSaved', { seconds: 30 }), 'Clip saved · 30 s');
  assert.equal(langFromLocale('cs-CZ'), 'cs');
  assert.equal(langFromLocale('sk'), 'sk');
  assert.equal(langFromLocale('uk-UA'), 'uk');
  assert.equal(langFromLocale('ja-JP'), null);
  assert.equal(suggestedMbps(1080, 60), 20);
  assert.equal(suggestedMbps(720, 30), 6);
  assert.equal(suggestedMbps(1440, 60), 33);
  assert.equal(DEFAULT_SETTINGS.lang, 'en', 'výchozí jazyk je angličtina');
});

test('všech osm jazyků má stejné klíče a stejné {proměnné}', () => {
  const langs = Object.keys(DICTS);
  assert.deepEqual(langs.sort(), ['cs', 'de', 'en', 'es', 'fr', 'pl', 'sk', 'uk']);
  const keys = Object.keys(DICTS.en);
  assert.ok(keys.length > 200);
  const vars = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const lang of langs) {
    const dict = DICTS[lang];
    assert.deepEqual(Object.keys(dict).sort(), [...keys].sort(), `klíče v ${lang}`);
    for (const key of keys) {
      assert.ok(typeof dict[key] === 'string' && dict[key].trim(), `${lang}.${key} prázdný`);
      assert.equal(vars(dict[key]), vars(DICTS.en[key]), `${lang}.${key} má jiné proměnné`);
    }
    assert.ok(LANG_NAMES[lang]);
  }
});

test('nové volby 0.6: automatické klipy, token pro CS2, webhook Discordu', () => {
  const d = sanitizeSettings({});
  assert.equal(d.autoClips, 'multi');
  assert.equal(d.gsiToken, '');
  assert.equal(d.discordWebhook, '');
  assert.equal(sanitizeSettings({ autoClips: 'every' }).autoClips, 'every');
  assert.equal(sanitizeSettings({ autoClips: 'nesmysl' }).autoClips, 'multi');
  assert.equal(sanitizeSettings({ gsiToken: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6' }).gsiToken, 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6');
  assert.equal(sanitizeSettings({ gsiToken: 'kr' }).gsiToken, '', 'moc krátký token se zahodí');
  const hook = 'https://discord.com/api/webhooks/123456789/AbC-def_GHI';
  assert.equal(sanitizeSettings({ discordWebhook: ` ${hook} ` }).discordWebhook, hook);
  assert.equal(sanitizeSettings({ discordWebhook: 'https://example.com/api/webhooks/1/x' }).discordWebhook, '', 'jen Discord');
  assert.equal(isDiscordWebhook('https://discordapp.com/api/webhooks/1/x_y'), true);
  assert.equal(isDiscordWebhook('http://discord.com/api/webhooks/1/x'), false, 'jen https');
});

test('zkratky na ovladači: části Pad*, kódy pro pomocníka, záznam z Gamepad API', () => {
  const combo = parseHotkey('PadRB+PadBack');
  assert.ok(combo, 'ovladač je platná zkratka');
  assert.deepEqual(combo.pad, ['PadRB', 'PadBack'], 'pevné pořadí tlačítek');
  assert.equal(formatHotkey(combo), 'PadRB+PadBack');
  assert.ok(!isSimpleHotkey(combo), 'ovladač jde jen přes pomocníka');
  assert.deepEqual(hotkeyVks(combo), [PAD_VK_BASE + 0x0200, PAD_VK_BASE + 0x0020]);
  assert.equal(hotkeyLabel('PadBack+PadRB'), '🎮 RB + View', 'pevné pořadí jako u kláves');
  assert.equal(parseHotkey('Ctrl+PadA'), null, 'modifikátory klávesnice se s ovladačem nekombinují');
  assert.equal(parseHotkey('PadFoo'), null);
  assert.deepEqual(hotkeyVks(parseHotkey('F8+PadA')), [0x77, PAD_VK_BASE + 0x1000], 'klávesa + ovladač dohromady jde');
  assert.equal(partFromGamepadButton(5), 'PadRB');
  assert.equal(partFromGamepadButton(40), null);
  // Záznam: tlačítka držená na ovladači, hotovo po puštění všech.
  const r = new HotkeyRecorder();
  assert.equal(r.padState([8, 5]), null, 'ještě drží');
  assert.equal(formatHotkey(r.current()), 'PadRB+PadBack');
  assert.equal(r.padState([5]), null, 'jedno pořád drží');
  assert.equal(formatHotkey(r.padState([])), 'PadRB+PadBack');
  // Ovladač zahodí modifikátory klávesnice, které hráč drží omylem.
  r.keyDown('ShiftLeft');
  r.padState([0]);
  r.keyUp('ShiftLeft');
  assert.equal(formatHotkey(r.padState([])), 'PadA');
});

test('výkon appky: tři profily, neplatná hodnota = vyvážený, řazení knihovny', () => {
  assert.equal(sanitizeSettings({}).performance, 'balanced');
  assert.equal(sanitizeSettings({ performance: 'low' }).performance, 'low');
  assert.equal(sanitizeSettings({ performance: 'turbo' }).performance, 'balanced');
  assert.equal(performanceProfile('nesmysl'), PERFORMANCE.balanced);
  assert.ok(PERFORMANCE.low.gamePollMs > PERFORMANCE.balanced.gamePollMs && PERFORMANCE.balanced.gamePollMs > PERFORMANCE.high.gamePollMs, 'úsporný se ptá nejméně často');
  assert.ok(PERFORMANCE.low.helperFastMs > PERFORMANCE.high.helperFastMs);
  assert.equal(PERFORMANCE.low.hoverPreview, false);
  assert.equal(PERFORMANCE.balanced.hoverPreview, true);
  assert.equal(sanitizeSettings({ clipsSort: 'longest' }).clipsSort, 'longest');
  assert.equal(sanitizeSettings({ clipsSort: 'x' }).clipsSort, 'newest');
  assert.equal(sanitizeSettings({ lastVersion: '0.7.0' }).lastVersion, '0.7.0');
  assert.equal(sanitizeSettings({ lastVersion: 'abc' }).lastVersion, '');
});

import { parseHashtags, formatHashtags, markerChapters, chaptersText, chapterTime, MARKER_LEAD_SECONDS } from '../dist/esm/upload.js';

test('snímek obrazovky už v appce není: stará zkratka z nastavení zmizí', () => {
  assert.equal('screenshotHotkey' in DEFAULT_SETTINGS, false);
  assert.equal('screenshotHotkey' in sanitizeSettings({ screenshotHotkey: 'Alt+F8' }), false);
});

test('momenty nahrávky -> kapitoly: začátek, kousek před uložením, aspoň 10 s od sebe, jen uvnitř nahrávky', () => {
  assert.equal(MARKER_LEAD_SECONDS, 10);
  assert.deepEqual(markerChapters(undefined, 'Začátek'), []);
  assert.deepEqual(markerChapters([], 'Začátek'), []);
  // Moment v prvních 20 s by byl před začátkem - nic, tedy méně než dvě kapitoly.
  assert.deepEqual(markerChapters([{ time: 12, label: 'Klip 1' }], 'Začátek'), []);
  const chapters = markerChapters(
    [
      { time: 305, label: 'Triple kill' },
      { time: 95.6, label: 'Klip 1' },
      { time: 99, label: 'Klip 2' }, // 3 s po předchozím - stejná kapitola
      { time: 4000, label: 'Mimo' }, // za koncem nahrávky
      { time: 200, label: '   ' }, // bez popisku
    ],
    'Začátek',
    3600
  );
  assert.deepEqual(chapters, [
    { time: 0, title: 'Začátek' },
    { time: 85, title: 'Klip 1' },
    { time: 190, title: 'Začátek' },
    { time: 295, title: 'Triple kill' },
  ]);
  assert.equal(chaptersText(chapters), '0:00 Začátek\n1:25 Klip 1\n3:10 Začátek\n4:55 Triple kill');
  assert.equal(chapterTime(3725), '1:02:05');
  assert.equal(chapterTime(65), '1:05');
});

test('hashtagy: bez #, malými písmeny, bez dvojic a mezer, s diakritikou, nejvýš 15', () => {
  assert.deepEqual(parseHashtags('#Klip, cs2 mirage #klip  hráč!'), ['klip', 'cs2', 'mirage', 'hráč']);
  assert.deepEqual(parseHashtags(''), []);
  assert.deepEqual(parseHashtags('a b c d e f g h i j k l m n o p q').length, 15);
  assert.equal(formatHashtags(['klip', 'cs2']), '#klip #cs2');
});

test('nastavení ze starší verze: nedotčená kvalita 1080p30 8 Mb/s se zvedne na 1080p60 20 Mb/s, ručně nastavená zůstane', () => {
  const untouched = sanitizeSettings({ version: 2, fps: 30, videoMbps: 8, maxHeight: 1080, microphone: false });
  assert.equal(untouched.version, 3);
  assert.equal(untouched.fps, 60);
  assert.equal(untouched.videoMbps, 20);
  // Přechod z 2 na 3 nesmí zapnout mikrofon jako přechod z 1 na 2.
  assert.equal(untouched.microphone, false);
  const custom = sanitizeSettings({ version: 2, fps: 30, videoMbps: 12, maxHeight: 1080 });
  assert.equal(custom.fps, 30);
  assert.equal(custom.videoMbps, 12);
  const lowLoad = sanitizeSettings({ version: 2, fps: 30, videoMbps: 5, maxHeight: 720 });
  assert.equal(lowLoad.fps, 30);
  assert.equal(lowLoad.maxHeight, 720);
  // Verze 3 se už nepřepisuje, i když má stará čísla schválně.
  const v3 = sanitizeSettings({ version: 3, fps: 30, videoMbps: 8, maxHeight: 1080 });
  assert.equal(v3.fps, 30);
  assert.equal(v3.videoMbps, 8);
  // Nové položky zvuku.
  const audio = sanitizeSettings({ version: 3, audioOffsetMs: 1234.6, separateMicTrack: false, systemGain: 5 });
  assert.equal(audio.audioOffsetMs, 500);
  assert.equal(audio.separateMicTrack, false);
  assert.equal(audio.systemGain, 2);
  assert.equal(sanitizeSettings({}).audioOffsetMs, 0);
  assert.equal(sanitizeSettings({}).separateMicTrack, true);
});

test('vzhled: velikost písma, rohy, karty klipů a klidný režim', () => {
  const d = sanitizeSettings({});
  assert.deepEqual([d.lookText, d.lookCorners, d.lookCards, d.lookCalm], ['m', 'normal', 'm', false]);
  const s = sanitizeSettings({ lookText: 'l', lookCorners: 'round', lookCards: 's', lookCalm: true });
  assert.deepEqual([s.lookText, s.lookCorners, s.lookCards, s.lookCalm], ['l', 'round', 's', true]);
  const bad = sanitizeSettings({ lookText: 'xl', lookCorners: 'oval', lookCards: 3, lookCalm: 'ano' });
  assert.deepEqual([bad.lookText, bad.lookCorners, bad.lookCards, bad.lookCalm], ['m', 'normal', 'm', false]);
  assert.equal(DEFAULT_SETTINGS.lookCalm, false);
});

test('kamera v klipech: výchozí vypnutá, nesmysly ze souboru se srovnají', () => {
  assert.equal(DEFAULT_SETTINGS.clipCamera, false);
  const d = sanitizeSettings({});
  assert.equal(d.clipCamera, false);
  assert.equal(d.clipCameraDevice, '');
  assert.equal(d.clipCameraPosition, 'bottom-right');
  assert.equal(d.clipCameraSize, 'small');
  assert.equal(d.clipCameraShape, 'rounded');
  assert.equal(d.clipCameraMirror, true);
  const s = sanitizeSettings({ clipCamera: 'yes', clipCameraDevice: 42, clipCameraPosition: 'middle', clipCameraSize: 'huge', clipCameraShape: 'star', clipCameraMirror: 'no' });
  assert.equal(s.clipCamera, false);
  assert.equal(s.clipCameraDevice, '');
  assert.equal(s.clipCameraPosition, 'bottom-right');
  assert.equal(s.clipCameraSize, 'small');
  assert.equal(s.clipCameraShape, 'rounded');
  assert.equal(s.clipCameraMirror, true);
  const ok = sanitizeSettings({ clipCamera: true, clipCameraDevice: 'abc', clipCameraPosition: 'top-left', clipCameraSize: 'large', clipCameraShape: 'circle', clipCameraMirror: false });
  assert.deepEqual(
    [ok.clipCamera, ok.clipCameraDevice, ok.clipCameraPosition, ok.clipCameraSize, ok.clipCameraShape, ok.clipCameraMirror],
    [true, 'abc', 'top-left', 'large', 'circle', false]
  );
});

test('kamera v klipech: vlastní velikost a poloha se ořežou, kamera zvlášť je vypínač', () => {
  assert.equal(DEFAULT_SETTINGS.clipCameraScale, null);
  assert.equal(DEFAULT_SETTINGS.clipCameraSeparate, false);
  const s = sanitizeSettings({ clipCameraScale: 0.9, clipCameraX: 1.7, clipCameraY: -2, clipCameraSeparate: true });
  assert.equal(s.clipCameraScale, 0.6);
  assert.equal(s.clipCameraX, 1);
  assert.equal(s.clipCameraY, 0);
  assert.equal(s.clipCameraSeparate, true);
  const ok = sanitizeSettings({ clipCameraScale: 0.25, clipCameraX: 0.1, clipCameraY: 0.2, clipCameraSeparate: false });
  assert.equal(ok.clipCameraScale, 0.25);
  assert.equal(ok.clipCameraX, 0.1);
  assert.equal(ok.clipCameraY, 0.2);
  assert.equal(ok.clipCameraSeparate, false);
  const bad = sanitizeSettings({ clipCameraScale: 'x', clipCameraX: 'y' });
  assert.equal(bad.clipCameraScale, null);
  assert.equal(bad.clipCameraX, null);
});

test('AI sestřih: kdo stříhá (i Kine AI Pro), přání hráče jako jeden řádek', () => {
  assert.equal(DEFAULT_SETTINGS.aiProvider, 'local');
  assert.equal(DEFAULT_SETTINGS.aiProviderChosen, false);
  assert.equal(DEFAULT_SETTINGS.aiInstructions, '');
  const s = sanitizeSettings({ aiProvider: 'kinePro', aiProviderChosen: true, aiInstructions: '  jen  vtipné\nmomenty  ' });
  assert.equal(s.aiProvider, 'kinePro');
  assert.equal(s.aiProviderChosen, true);
  assert.equal(s.aiInstructions, 'jen vtipné momenty');
  const bad = sanitizeSettings({ aiProvider: 'gemini', aiProviderChosen: 'ano', aiInstructions: 'x'.repeat(9000) });
  assert.equal(bad.aiProvider, 'local');
  assert.equal(bad.aiProviderChosen, false);
  assert.equal(bad.aiInstructions.length, 4000);
});

test('AI sestřih: styl (Profi, TikTok...) jen ze seznamu, jinak Auto', () => {
  assert.equal(DEFAULT_SETTINGS.aiStyle, 'auto');
  assert.equal(sanitizeSettings({ aiStyle: 'pro' }).aiStyle, 'pro');
  assert.equal(sanitizeSettings({ aiStyle: 'cinematic' }).aiStyle, 'cinematic');
  assert.equal(sanitizeSettings({ aiStyle: 'hollywood' }).aiStyle, 'auto');
  assert.equal(sanitizeSettings({}).aiStyle, 'auto');
});

test('pauza mezi klipy: výchozí 3 s, jen nabízené hodnoty, 0 = vypnuto', () => {
  assert.equal(DEFAULT_SETTINGS.clipCooldownSeconds, 3);
  assert.equal(sanitizeSettings({ clipCooldownSeconds: 0 }).clipCooldownSeconds, 0);
  assert.equal(sanitizeSettings({ clipCooldownSeconds: 10 }).clipCooldownSeconds, 10);
  assert.equal(sanitizeSettings({ clipCooldownSeconds: 7 }).clipCooldownSeconds, 3);
  assert.equal(sanitizeSettings({ clipCooldownSeconds: 'x' }).clipCooldownSeconds, 3);
});

test('režim appky: nová instalace Jednoduchý, kdo už appku používal, zůstává v Pro', () => {
  assert.equal(sanitizeSettings({}).uiMode, 'simple');
  assert.equal(sanitizeSettings({ onboarded: true }).uiMode, 'pro');
  assert.equal(sanitizeSettings({ onboarded: true, uiMode: 'simple' }).uiMode, 'simple');
  assert.equal(sanitizeSettings({ uiMode: 'pro' }).uiMode, 'pro');
  assert.equal(sanitizeSettings({ uiMode: 'cokoli' }).uiMode, 'simple');
});

test('knihovna hudby: bez opakování, nejnovější první, s limitem', async () => {
  const { musicLibraryOf, musicLibraryAdd, MUSIC_LIBRARY_MAX } = await import('../dist/esm/settingsSchema.js');
  assert.deepEqual(musicLibraryOf('nic'), []);
  const a = { file: 'C:\\hudba\\prvni.mp3', name: 'prvni.mp3', durationSeconds: 181.234 };
  const b = { file: 'C:\\hudba\\druha.mp3', name: '', durationSeconds: null };
  let list = musicLibraryAdd([], a);
  list = musicLibraryAdd(list, b);
  assert.equal(list[0].name, 'druha.mp3');
  assert.equal(list[1].durationSeconds, 181.23);
  list = musicLibraryAdd(list, a);
  assert.deepEqual(list.map((x) => x.name), ['prvni.mp3', 'druha.mp3']);
  for (let i = 0; i < 40; i++) list = musicLibraryAdd(list, { file: `C:\\hudba\\${i}.mp3`, name: `${i}.mp3`, durationSeconds: 10 });
  assert.equal(list.length, MUSIC_LIBRARY_MAX);
  assert.equal(list[0].name, '39.mp3');
  assert.equal(sanitizeSettings({ aiMusicLibrary: [a, a, { file: '' }, null] }).aiMusicLibrary.length, 1);
});

test('málo místa na disku: pod 3 GB ano, neznámé místo ne', async () => {
  const { isDiskLow, DISK_LOW_BYTES } = await import('../dist/esm/settingsSchema.js');
  assert.equal(isDiskLow(DISK_LOW_BYTES - 1), true);
  assert.equal(isDiskLow(0), true);
  assert.equal(isDiskLow(DISK_LOW_BYTES), false);
  assert.equal(isDiskLow(-1), false);
  assert.equal(isDiskLow(NaN), false);
});
