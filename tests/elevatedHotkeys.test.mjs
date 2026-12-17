// Zkratky ve hrách spuštěných jako správce: řeč mezi appkou a hlídačem (src/helper/KineHotkeys.cs),
// co hlídač smí hlídat, a že skript pro PowerShell jde aspoň přečíst. Samotné spuštění jako
// správce (potvrzení Windows, naplánovaná úloha) jde vyzkoušet jen na Windows ručně.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALL_SCRIPT, LAUNCH_COMMAND, parseWatcherLine, pipeName, setLine } from '../dist/esm/elevatedHotkeys.js';
import { HotkeyDeduper } from '../dist/esm/hotkeys.js';

const SRC = 'src/helper/KineHotkeys.cs';
const WIN = process.platform === 'win32';

function compiler() {
  if (WIN) {
    const root = process.env.WINDIR || 'C:\\Windows';
    for (const fw of ['Framework64', 'Framework']) {
      const csc = join(root, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe');
      if (existsSync(csc)) return { kind: 'csc', path: csc };
    }
    return null;
  }
  const mcs = spawnSync('mcs', ['--version'], { encoding: 'utf8' });
  const mono = spawnSync('mono', ['--version'], { encoding: 'utf8' });
  return mcs.status === 0 && mono.status === 0 ? { kind: 'mcs', path: 'mcs' } : null;
}
const cc = compiler();
const skip = !cc ? 'chybí csc / mono' : process.env.GITHUB_ACTIONS ? 'na GitHubu se C# nepřekládá' : false;

function build() {
  const dir = mkdtempSync(join(tmpdir(), 'kine-hotkeys-'));
  const exe = join(dir, 'kine-hotkeys.exe');
  // Jako Add-Type v PowerShellu: C# 5, jen mscorlib + System.dll, varování = chyba.
  const args = cc.kind === 'csc' ? ['/nologo', '/codepage:65001', '/target:winexe', '/noconfig', '/r:System.dll', '/warnaserror', `/out:${exe}`, SRC] : ['-target:winexe', '-langversion:5', '-noconfig', '-r:System.dll', '-warnaserror', `-out:${exe}`, SRC];
  const r = spawnSync(cc.path, args, { encoding: 'utf8' });
  assert.equal(r.status, 0, `překlad selhal:\n${r.stdout}\n${r.stderr}`);
  return exe;
}

/** Pustí hlídače ve zkušebním režimu, pošle mu řádky s rozestupy a vrátí, co odpověděl. */
async function talk(exe, steps) {
  const proc = WIN ? spawn(exe, ['--test']) : spawn('mono', [exe, '--test']);
  let out = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (c) => (out += c));
  for (const step of steps) {
    proc.stdin.write(`${step}\n`);
    await new Promise((r) => setTimeout(r, 150));
  }
  proc.stdin.write('quit\n');
  const code = await new Promise((r) => proc.on('exit', r));
  return { code, lines: out.trim().split(/\r?\n/) };
}

test('jméno roury a řádek set: stejně jako v KineHotkeys.cs', () => {
  assert.equal(pipeName('clipper', 'ab'), 'kine-hotkeys-clipper-00610062');
  assert.equal(pipeName('full', 'Žá'), 'kine-hotkeys-full-017d00e1');
  assert.equal(setLine([[120], [17, 120]], [[18, 91], []], 12), 'set 12|120;17,120|18,91;');
  // Tlačítka ovladače (kódy nad 254) hlídač nezná: zkratka zůstane na místě prázdná, indexy sedí.
  assert.equal(setLine([[4096, 120], [121]], [[], []], 8), 'set 8|;121|;');
  assert.equal(setLine([], [], 30), 'set 30||');
});

test('odpovědi hlídače: hello / ok / hit, nesmysly se zahodí', () => {
  assert.deepEqual(parseWatcherLine('hello 1 1'), { t: 'hello', version: 1, admin: true });
  assert.deepEqual(parseWatcherLine('hello 1 0\r'), { t: 'hello', version: 1, admin: false });
  assert.deepEqual(parseWatcherLine('hit 3'), { t: 'hit', index: 3 });
  assert.deepEqual(parseWatcherLine('ok 2'), { t: 'ok', count: 2 });
  assert.equal(parseWatcherLine('hit -1'), null);
  assert.equal(parseWatcherLine('run calc.exe'), null);
  assert.equal(parseWatcherLine('hit 123456'), null);
});

test('jeden stisk, tři motory (systémová, pomocník, hlídač jako správce) = jedna akce', () => {
  const d = new HotkeyDeduper(500);
  assert.equal(d.accept('clip', 'system', 1000), true);
  assert.equal(d.accept('clip', 'helper', 1010), false);
  assert.equal(d.accept('clip', 'elevated', 1020), false);
  // Další stisk (stejný motor se ozval znovu) zase platí - a zase jen jednou.
  assert.equal(d.accept('clip', 'elevated', 1300), true);
  assert.equal(d.accept('clip', 'system', 1310), false);
  assert.equal(d.accept('clip', 'helper', 1320), false);
  // Hra jako správce: ozve se jen hlídač.
  assert.equal(d.accept('clip', 'elevated', 5000), true);
  assert.equal(d.alone('clip', 5000), true);
  assert.equal(d.accept('clip', 'elevated', 5200), true);
});

test('hlídač: přeloží se jako v Add-Type a hlásí jen povolené zkratky', { skip }, async () => {
  const exe = build();
  // 0: F9 (ne s Alt/Win), 1: samotné A (odmítne - šlo by odposlouchávat psaní), 2: Ctrl+A, 3: nesmysl (300)
  const r = await talk(exe, ['set 12|120;65;17,65;300|18,91;;;', 'down 120', 'up 120', 'down 65', 'down 17', 'up 65', 'up 17', 'down 18', 'down 120', 'up 120', 'up 18', 'down 120']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['hello 1 1', 'ok 2', 'hit 0', 'hit 2', 'hit 0']);
});

test('hlídač: samotná písmena, čísla a mezera nikdy; moc zkratek nebo nesmysl se nepřijme', { skip }, async () => {
  const exe = build();
  const many = Array.from({ length: 13 }, () => '120').join(';');
  const r = await talk(exe, ['set 12|65;49;32;13;16,65|;;;;', 'down 65', 'down 49', 'down 32', 'down 13', 'down 16', `set 12|${many}|`, 'rm -rf', 'down 120']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['hello 1 1', 'ok 0']);
});

test('hlídač: co je stisknuté při nastavení, se nepočítá; bez jména appky se nespustí', { skip }, async () => {
  const exe = build();
  const r = await talk(exe, ['down 120', 'set 12|120|', 'up 120', 'down 120']);
  assert.deepEqual(r.lines, ['hello 1 1', 'ok 1', 'hit 0']);
  const bad = WIN ? spawnSync(exe, ['Bad Name!']) : spawnSync('mono', [exe, 'Bad Name!']);
  assert.equal(bad.status, 2);
});

test('skripty pro PowerShell: jen ASCII, jdou přečíst, nic se neskládá z cesty', () => {
  assert.match(INSTALL_SCRIPT, /^[\x09\x0a\x0d\x20-\x7e]*$/);
  assert.match(LAUNCH_COMMAND, /-Verb RunAs/);
  assert.match(LAUNCH_COMMAND, /\$env:KINE_HOTKEYS_SCRIPT/);
  assert.match(INSTALL_SCRIPT, /-RunLevel Highest/);
  assert.doesNotMatch(INSTALL_SCRIPT, /New-ScheduledTaskTrigger/); // bez spouštěče: po odinstalování appky nic samo neběží
  const ps = spawnSync(WIN ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
  if (ps.status !== 0) return;
  const dir = mkdtempSync(join(tmpdir(), 'kine-hotkeys-ps-'));
  for (const [name, text] of [['install.ps1', INSTALL_SCRIPT], ['launch.ps1', LAUNCH_COMMAND]]) {
    const file = join(dir, name);
    writeFileSync(file, text, 'utf8');
    const check = spawnSync(WIN ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-Command', `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }`], { encoding: 'utf8' });
    assert.equal(check.status, 0, `${name}: ${check.stdout}${check.stderr}`);
  }
  assert.ok(readFileSync(SRC, 'utf8').includes('PipeName'));
});
