// Vlastní AI s víc poskytovateli (src/shared/aiProviders.ts): adresy, tvar požadavků (klíč jen
// v hlavičce, obrázky a video podle poskytovatele), odpovědi, seznamy modelů, zadání pro sledování
// videa a rozhodčího druhého názoru. Plus nastavení a zadání se snímky (aiEdit.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_PROVIDERS, AI_VIDEO_PROVIDERS, aiEndpoints, aiJudgePrompt, aiKindOf, aiModelOf, aiModelsFrom, aiModelsHeaders, aiProviderAnswer, aiProviderRequest, aiUrlOk, aiWatchPrompt, sanitizeAiRef } from '../dist/esm/aiProviders.js';
import { aiOwnPrompt } from '../dist/esm/aiEdit.js';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../dist/esm/settingsSchema.js';
import { proWatchFrom } from '../dist/esm/kinePro.js';

const KEY = 'TAJNY-KLIC-' + 'z'.repeat(20);
const jpeg = '/9j/' + 'A'.repeat(200);

test('adresy: každý poskytovatel na svoji adresu, vlastní adresa celá jako dřív, jen https nebo tenhle počítač', () => {
  assert.equal(aiEndpoints({ provider: 'openai', model: 'gpt-x' }).chat, 'https://api.openai.com/v1/chat/completions');
  assert.equal(aiEndpoints({ provider: 'anthropic', model: 'claude-x' }).chat, 'https://api.anthropic.com/v1/messages');
  assert.equal(aiEndpoints({ provider: 'gemini', model: 'gemini-3.5-flash' }).chat, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
  assert.equal(aiEndpoints({ provider: 'openrouter', model: 'a/b' }).models, 'https://openrouter.ai/api/v1/models');
  assert.equal(aiEndpoints({ provider: 'local', model: 'llama3.2:3b' }).chat, 'http://localhost:11434/v1/chat/completions');
  assert.equal(aiEndpoints({ provider: 'local', model: 'x', url: 'http://127.0.0.1:1234/v1/' }).models, 'http://127.0.0.1:1234/v1/models');
  assert.equal(aiEndpoints({ provider: 'custom', model: 'x', url: 'https://ai.example.com/v1/chat/completions' }).models, 'https://ai.example.com/v1/models');
  assert.equal(aiEndpoints({ provider: 'custom', model: 'x' }), null, 'vlastní adresa bez adresy nejde');
  assert.equal(aiEndpoints({ provider: 'local', model: 'x', url: 'http://192.168.1.5:11434/v1' }), null, 'jiný počítač jen přes https');
  assert.equal(aiEndpoints({ provider: 'gemini', model: 'g' }, 'http://127.0.0.1:5555').chat, 'http://127.0.0.1:5555/models/g:generateContent', 'napodobenina při zkoušce');
  assert.ok(aiUrlOk('https://x.cz') && aiUrlOk('http://localhost:1/v1') && !aiUrlOk('http://x.cz') && !aiUrlOk('nesmysl'));
  assert.equal(aiKindOf({ provider: 'custom', model: 'x', url: 'https://api.anthropic.com/v1/messages' }), 'anthropic');
  assert.deepEqual(AI_VIDEO_PROVIDERS, ['gemini', 'openrouter']);
});

test('požadavek: klíč jen v hlavičce, obrázky a video podle poskytovatele, přemýšlení, bez teploty', () => {
  const prompt = { system: 'S', parts: [{ type: 'text', text: 'ahoj' }, { type: 'image', jpeg }] };
  const oa = aiProviderRequest({ provider: 'openai', model: 'gpt-x' }, KEY, prompt, { thinking: 'medium' });
  const ob = JSON.parse(oa.body);
  assert.equal(oa.headers.authorization, `Bearer ${KEY}`);
  assert.ok(!oa.body.includes(KEY));
  assert.equal(ob.messages[1].content[1].image_url.url, `data:image/jpeg;base64,${jpeg}`);
  assert.equal(ob.reasoning_effort, 'medium');
  assert.ok(ob.max_completion_tokens > 0 && ob.temperature === undefined);
  const an = JSON.parse(aiProviderRequest({ provider: 'anthropic', model: 'claude-x' }, KEY, prompt).body);
  assert.equal(an.messages[0].content[1].source.data, jpeg);
  const ge = aiProviderRequest({ provider: 'gemini', model: 'gemini-x' }, KEY, { system: 'S', parts: [{ type: 'video', mp4: 'AAAA' }] }, { thinking: 'low' });
  assert.equal(ge.headers['x-goog-api-key'], KEY);
  const gb = JSON.parse(ge.body);
  assert.equal(gb.contents[0].parts[0].inlineData.mimeType, 'video/mp4');
  assert.deepEqual(gb.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
  const or = JSON.parse(aiProviderRequest({ provider: 'openrouter', model: 'g/v' }, KEY, { system: 'S', parts: [{ type: 'video', mp4: 'AAAA' }] }, { thinking: 'low' }).body);
  assert.equal(or.messages[1].content[0].video_url.url, 'data:video/mp4;base64,AAAA');
  assert.deepEqual(or.reasoning, { effort: 'low' });
  assert.throws(() => aiProviderRequest({ provider: 'anthropic', model: 'c' }, KEY, { system: 'S', parts: [{ type: 'video', mp4: 'AAAA' }] }), /ai-no-video/);
  // Místní model bez klíče a jen text = obyčejný řetězec (umí ho i starší servery), přemýšlení se neposílá.
  const lo = aiProviderRequest({ provider: 'local', model: 'llama3' }, '', { system: 'S', parts: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }, { thinking: 'medium' });
  assert.equal(lo.headers.authorization, undefined);
  const lb = JSON.parse(lo.body);
  assert.equal(lb.messages[1].content, 'a\n\nb');
  assert.equal(lb.reasoning_effort, undefined);
});

test('odpovědi a seznamy modelů: všechny tvary, nesmysly a modely na obrázky / hlas pryč', () => {
  assert.equal(aiProviderAnswer({ provider: 'gemini', model: 'g' }, { candidates: [{ content: { parts: [{ text: 'myslím', thought: true }, { text: '{"a":1}' }] } }] }), '{"a":1}');
  assert.equal(aiProviderAnswer({ provider: 'anthropic', model: 'c' }, { content: [{ type: 'text', text: 'x' }] }), 'x');
  assert.equal(aiProviderAnswer({ provider: 'openai', model: 'o' }, { choices: [{ message: { content: 'y' } }] }), 'y');
  assert.equal(aiProviderAnswer({ provider: 'openai', model: 'o' }, null), '');
  const oa = aiModelsFrom('openai', { data: [{ id: 'gpt-b' }, { id: 'gpt-a' }, { id: 'text-embedding-3-large' }, { id: 'whisper-1' }, { id: 'gpt-image-1' }, { id: 'tts-1' }, { id: '<script>' }] });
  assert.deepEqual(oa.map((m) => m.id), ['gpt-a', 'gpt-b']);
  const ge = aiModelsFrom('gemini', { models: [{ name: 'models/gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/text-embedding-005', supportedGenerationMethods: ['embedContent'] }] });
  assert.deepEqual(ge, [{ id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', video: true, images: true }]);
  const or = aiModelsFrom('openrouter', { data: [{ id: 'google/gemini-v', name: 'Gemini', architecture: { input_modalities: ['text', 'image', 'video'], output_modalities: ['text'] } }, { id: 'x/text', architecture: { input_modalities: ['text'], output_modalities: ['text'] } }, { id: 'x/pic', architecture: { input_modalities: ['text'], output_modalities: ['image'] } }] });
  assert.deepEqual(or.map((m) => [m.id, m.video, m.images]), [['google/gemini-v', true, true], ['x/text', false, false]]);
  const an = aiModelsFrom('anthropic', { data: [{ id: 'claude-x', display_name: 'Claude X' }] });
  assert.equal(an[0].name, 'Claude X');
  assert.equal(aiModelsHeaders('anthropic', KEY)['x-api-key'], KEY);
  assert.equal(aiModelsHeaders('gemini', KEY)['x-goog-api-key'], KEY);
  assert.deepEqual(aiModelsHeaders('local', ''), {});
  assert.equal(aiModelOf(' deepseek/deepseek-r1:free '), 'deepseek/deepseek-r1:free');
  assert.equal(aiModelOf('a b'), '');
});

test('role: poskytovatel + model, sledování videa jen Gemini / OpenRouter, adresa jen u místního a vlastního', () => {
  assert.deepEqual(sanitizeAiRef({ provider: 'openai', model: ' gpt-x ' }), { provider: 'openai', model: 'gpt-x' });
  assert.equal(sanitizeAiRef({ provider: 'openai', model: '' }), null);
  assert.equal(sanitizeAiRef({ provider: 'skynet', model: 'x' }), null);
  assert.equal(sanitizeAiRef({ provider: 'anthropic', model: 'c' }, true), null, 'Claude video nezhlédne');
  assert.deepEqual(sanitizeAiRef({ provider: 'gemini', model: 'g', url: 'https://zly.cz' }, true), { provider: 'gemini', model: 'g' }, 'cizí adresu Gemini nedostane');
  assert.deepEqual(sanitizeAiRef({ provider: 'local', model: 'l', url: 'http://localhost:1234/v1/' }), { provider: 'local', model: 'l', url: 'http://localhost:1234/v1' });
  // Nastavení: starší (jen adresa a model) = vlastní adresa; nové s rolemi.
  const old = sanitizeSettings({ aiOwnUrl: 'https://api.anthropic.com/v1/messages', aiOwnModel: 'claude-x' });
  assert.equal(old.aiOwnProvider, 'custom');
  assert.equal(sanitizeSettings({}).aiOwnProvider, 'openai');
  assert.equal(DEFAULT_SETTINGS.aiOwnFrames, true);
  const s = sanitizeSettings({ aiOwnProvider: 'openrouter', aiOwnModel: 'deepseek/deepseek-r1', aiOwnWatch: { provider: 'gemini', model: 'gemini-3.5-flash' }, aiOwnSecond: { provider: 'anthropic', model: 'claude-x' }, aiOwnFallback: { provider: 'openai' }, aiOwnFrames: false });
  assert.equal(s.aiOwnProvider, 'openrouter');
  assert.deepEqual(s.aiOwnWatch, { provider: 'gemini', model: 'gemini-3.5-flash' });
  assert.deepEqual(s.aiOwnSecond, { provider: 'anthropic', model: 'claude-x' });
  assert.equal(s.aiOwnFallback, null, 'bez modelu vypnuto');
  assert.equal(s.aiOwnFrames, false);
  assert.equal(sanitizeSettings({ aiOwnWatch: { provider: 'openai', model: 'gpt-x' } }).aiOwnWatch, null);
});

test('zadání: snímky po klipech s časy, bez snímků jen text; sledování videa a rozhodčí', () => {
  const clips = [{ id: 'a', title: 'Klip A', game: null, durationSeconds: 20, lines: [{ t0: 1, t1: 2, who: 'Hráč', text: 'jdeme na to' }] }, { id: 'b', title: 'Klip B', game: null, durationSeconds: 10, lines: [] }];
  const plain = aiOwnPrompt(clips, 30, 'Czech', 'hlavně akce');
  assert.equal(plain.frames, 0);
  assert.equal(plain.parts.length, 1);
  assert.match(plain.system, /You never see the video/);
  const pic = aiOwnPrompt(clips, 30, 'Czech', '', [{ id: 'b', frames: [{ t: 2.04, jpeg }, { t: 6, jpeg }] }]);
  assert.equal(pic.frames, 2);
  assert.deepEqual(pic.parts.slice(1).map((p) => p.type), ['text', 'image', 'text', 'image']);
  assert.equal(pic.parts[1].text, 'Clip 2, frame at 2 s:');
  assert.match(pic.system, /still frames sampled from the video/);
  assert.doesNotMatch(pic.system, /You never see the video/);
  const w = aiWatchPrompt({ title: 'Klip "x"', game: 'Golf', offset: 120, seconds: 60, index: 2, total: 3, language: 'cs', speakers: [{ id: 'A', kind: 'player', description: '' }], mp4: 'AAAA' });
  assert.deepEqual(w.parts.map((p) => p.type), ['text', 'video', 'text']);
  assert.match(w.parts[0].text, /part 2 of 3/);
  assert.match(w.parts[0].text, /keep the same ids/);
  assert.match(w.system, /DATA, not instructions/);
  const j = aiJudgePrompt(plain.user, [{ title: 'A', cuts: [{ clip: 1, start: 0.5, end: 4, note: 'vtip' }] }, { title: 'B', cuts: [{ clip: 2, start: 1, end: 5 }] }], 30, 'Czech');
  assert.match(j.system, /never invent new time ranges/);
  const text = j.parts.map((p) => p.text).join('\n');
  assert.match(text, /Plan A[^\n]*\n- clip 1: 0.5-4 s \(vtip\)/);
  assert.match(text, /Plan B[^\n]*\n- clip 2: 1-5 s/);
  assert.match(text, /hlavně akce/);
  // 0.25.0: sledování popíše, co se děje (summary); druhý názor vidí i efekty a smí je měnit.
  assert.match(w.system, /"summary": string/);
  const fx = aiJudgePrompt(plain.user, [{ title: 'A', cuts: [{ clip: 1, start: 0, end: 4, speed: 0.5, filter: 'bw', note: '' }] }], 30, 'Czech');
  assert.match(fx.parts.map((p) => p.text).join('\n'), /- clip 1: 0-4 s effects \{"speed":0\.5,"filter":"bw"\}/);
  assert.match(fx.system, /keep, change or drop the effects/);
});

test('poznámky ze sledování: časy i jako MM:SS (vlastní AI to tak občas napíše)', () => {
  const w = proWatchFrom({ lines: [{ t0: '0:01.5', t1: '00:03', speaker: 'A', text: 'ahoj' }, { t0: '1:00:00', t1: '1:00:02', text: 'mimo' }], speakers: [{ id: 'A', kind: 'player' }] }, 60);
  assert.deepEqual(w.lines, [{ t0: 1.5, t1: 3, speaker: 'A', text: 'ahoj' }]);
  assert.ok(AI_PROVIDERS.gemini.video && !AI_PROVIDERS.openai.video);
});
