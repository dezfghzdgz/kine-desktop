// Přihlášení přežije výpadek sítě (src/main/auth.ts): po startu bez sítě je hráč přihlášený
// hned (relace z disku + poslední odpověď Kine), po návratu sítě se účet sám ověří, a odhlásí
// se jen tehdy, když relaci odmítne server. Bez Electronu - tests/stubs/electron.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const USER = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'hrac@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };

/** Falešná Kine + Supabase na jednom portu. online=false: spojení se hned zavře (jako bez sítě). */
function fakeBackend() {
  const state = { online: false, refreshOk: true, refreshes: 0, meCalls: 0 };
  const server = createServer((req, res) => {
    if (!state.online) return req.socket.destroy();
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = req.url ?? '';
    req.resume();
    req.on('end', () => {
      if (url.startsWith('/api/desktop/config')) return send(200, { supabaseUrl: state.base, supabaseAnonKey: 'anon' });
      if (url.startsWith('/api/desktop/me')) {
        state.meCalls++;
        return send(200, { id: USER.id, username: 'hrac_z_kine', plan: 'clips', planUntil: null, clipsPlus: true, kinePlus: false, maxClipSeconds: 300, plusAvailable: true, prices: {}, brandColor: '#ff5500' });
      }
      if (url.startsWith('/auth/v1/token')) {
        state.refreshes++;
        if (!state.refreshOk) return send(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' });
        return send(200, { access_token: `access-${state.refreshes}`, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: `refresh-${state.refreshes}`, user: USER });
      }
      if (url.startsWith('/auth/v1/user')) return send(200, USER);
      if (url.startsWith('/auth/v1/logout')) return send(204, {});
      return send(404, { error: 'not found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      state.base = `http://127.0.0.1:${server.address().port}`;
      resolve({ state, close: () => new Promise((r) => server.close(() => r())) });
      server.unref();
    });
  });
}

const readStore = (dir) => JSON.parse(readFileSync(join(dir, 'auth.bin'), 'utf8').slice(4));
const writeStore = (dir, session) => writeFileSync(join(dir, 'auth.bin'), `enc:${JSON.stringify({ 'kine-desktop-auth': JSON.stringify(session) })}`);
const expiredSession = () => ({ access_token: 'stary', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) - 600, refresh_token: 'refresh-0', user: USER });
const until = async (ok, ms = 8000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return ok();
};

test('přihlášení: start bez sítě = přihlášený hned, po návratu sítě ověřeno; odhlásí až server', { timeout: 60000 }, async () => {
  const backend = await fakeBackend();
  const dir = mkdtempSync(join(tmpdir(), 'kine-auth-'));
  process.env.KINE_TEST_AUTH_DIR = dir;
  const site = backend.state.base;
  // Co na disku nechala minulá spuštění: konfigurace, relace s prošlým tokenem, poslední účet.
  writeFileSync(join(dir, 'kine-config.json'), JSON.stringify({ supabaseUrl: site, supabaseAnonKey: 'anon', siteUrl: site }));
  writeStore(dir, expiredSession());
  writeFileSync(join(dir, 'account.json'), JSON.stringify({ userId: USER.id, username: 'hrac', usernameChosen: true, plan: 'clips', planUntil: null, clipsPlus: true, kinePlus: false, maxClipSeconds: 300, plusAvailable: true, brandColor: null }));

  const { Auth } = await import('../dist/esm/authForTest.js');
  const auth = new Auth(() => site);
  const seen = [];
  auth.onChange((a) => seen.push(a ? a.username : null));

  // 1) Bez sítě: init se vrátí hned a hráč je přihlášený s tím, co o něm appka věděla.
  const started = Date.now();
  await auth.init();
  assert.ok(Date.now() - started < 1000, 'start na přihlášení nečeká');
  assert.equal(auth.current()?.userId, USER.id);
  assert.equal(auth.current()?.username, 'hrac');
  assert.equal(auth.current()?.clipsPlus, true, 'Klipy Plus z poslední odpovědi Kine');
  assert.equal(auth.current()?.maxClipSeconds, 300);
  assert.equal(auth.current()?.email, USER.email, 'e-mail z uložené relace (v account.json není)');

  // 2) Síť je zpátky: relace se obnoví a účet se ověří u Kine (bez zásahu hráče).
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(auth.current()?.userId, USER.id, 'bez sítě pořád přihlášený');
  backend.state.online = true;
  await auth.verified();
  assert.ok(await until(() => auth.current()?.username === 'hrac_z_kine'), `účet se po návratu sítě neověřil (${JSON.stringify(seen)})`);
  assert.equal(auth.current()?.brandColor, '#ff5500');
  assert.ok(backend.state.refreshes >= 1, 'token se obnovil');
  assert.ok(!seen.includes(null), `mezitím nikdy "odhlášeno": ${JSON.stringify(seen)}`);
  assert.match(JSON.parse(readStore(dir)['kine-desktop-auth']).refresh_token, /^refresh-\d+$/, 'nový obnovovací token je na disku');
  assert.equal(JSON.parse(readFileSync(join(dir, 'account.json'), 'utf8')).username, 'hrac_z_kine', 'poslední účet uložený pro příští start');
  assert.ok(!readFileSync(join(dir, 'account.json'), 'utf8').includes('example.com'), 'e-mail se do account.json nepíše');

  // 3) Server relaci odmítne (odhlášení jinde, změna hesla): teprve teď je hráč odhlášený.
  const stored = JSON.parse(readStore(dir)['kine-desktop-auth']);
  writeStore(dir, { ...stored, expires_at: Math.floor(Date.now() / 1000) - 600 });
  backend.state.refreshOk = false;
  await auth.refresh();
  assert.ok(await until(() => auth.current() === null), 'po odmítnutí serverem odhlášeno');
  assert.equal(readStore(dir)['kine-desktop-auth'], undefined, 'neplatná relace na disku nezůstala');

  // 4) Start bez uložené relace: nikdo přihlášený, nic se nezkouší dokola.
  const fresh = new Auth(() => site);
  await fresh.init();
  await fresh.verified();
  assert.equal(fresh.current(), null);
  assert.ok(existsSync(join(dir, 'account.json')), 'poslední účet zůstává (hodí se jen se stejným uživatelem)');
  await backend.close();
});
