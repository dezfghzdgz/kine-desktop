import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHAT_APP_NAMES, chatAppRunning, isChatApp, wantChatAudio } from '../dist/esm/chatApps.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../dist/esm/settingsSchema.js';

test('hlasové chaty: názvy procesů jako ze seznamu (malá písmena, .exe), stejné jako v pomocníkovi', () => {
  assert.equal(isChatApp('Discord.exe'), true);
  assert.equal(isChatApp('discordptb.exe'), true);
  assert.equal(isChatApp('ts3client_win64.exe'), true);
  assert.equal(isChatApp('cs2.exe'), false);
  assert.equal(isChatApp(''), false);
  assert.equal(chatAppRunning(new Set(['explorer.exe', 'discord.exe'])), true);
  assert.equal(chatAppRunning(['explorer.exe', 'cs2.exe']), false);
  // Seznam v C# pomocníkovi (ChatApps.Names) musí být stejný - jinak appka pustí pomocníka zbytečně nebo vůbec.
  const cs = readFileSync(new URL('../src/helper/KineLoopback.cs', import.meta.url), 'utf8');
  const block = /static readonly string\[\] Names = new string\[\]\s*\{([^}]*)\}/.exec(cs);
  assert.ok(block, 'ChatApps.Names v KineLoopback.cs');
  const names = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...names].sort(), [...CHAT_APP_NAMES].sort());
});

test('chat se nahrává jen s loopbackem výchozího výstupu, zapnutou volbou a (možná) běžícím chatem', () => {
  assert.equal(DEFAULT_SETTINGS.chatAudio, true);
  assert.equal(sanitizeSettings({ chatAudio: false }).chatAudio, false);
  assert.equal(sanitizeSettings({ chatAudio: 'x' }).chatAudio, true);
  const s = { chatAudio: true, systemAudio: true, systemAudioDevice: '' };
  assert.equal(wantChatAudio(s, true), true);
  assert.equal(wantChatAudio(s, null), true, 'seznam procesů ještě nepřišel');
  assert.equal(wantChatAudio(s, false), false);
  assert.equal(wantChatAudio({ ...s, chatAudio: false }, true), false);
  assert.equal(wantChatAudio({ ...s, systemAudio: false }, true), false);
  assert.equal(wantChatAudio({ ...s, systemAudioDevice: 'vb-cable' }, true), false, 'vlastní vstup (Voicemeeter, VB-Cable) si hráč skládá sám');
});
