// Okénko "Aktualizuje se" (PowerShell + WinForms): skript je jen ASCII, jde přečíst, nic nespouští ani
// nezapisuje a vždycky se zavře (značka od appky nebo čas). Jak vypadá, jde vyzkoušet jen na Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SPLASH_SCRIPT, showUpdateSplash, closeUpdateSplash } from '../dist/esm/updateSplash.js';

test('skript okénka: ASCII, zavře se značkou i časem, nic nespouští', () => {
  assert.match(SPLASH_SCRIPT, /^[\x09\x0a\x0d\x20-\x7e]*$/);
  assert.match(SPLASH_SCRIPT, /Test-Path -LiteralPath \$flag/);
  assert.match(SPLASH_SCRIPT, /TotalSeconds -gt 150/);
  // Zavře se i ve chvíli, kdy instalátor zapíše výsledek (jeho případná hláška nesmí zůstat schovaná pod okénkem).
  assert.match(SPLASH_SCRIPT, /Test-Path -LiteralPath \$result/);
  // Je větší než okno instalátoru a ukáže se dvakrát (první zobrazení může Windows u skrytě spuštěného procesu ignorovat).
  assert.match(SPLASH_SCRIPT, /Size\(560, 230\)/);
  assert.match(SPLASH_SCRIPT, /\$form\.Show\(\)\s+\$form\.Hide\(\)\s+\$form\.Show\(\)/);
  assert.doesNotMatch(SPLASH_SCRIPT, /Start-Process|Invoke-Expression|Remove-Item|Set-Content|DownloadString|-Verb/i);
  // Zapisuje si jen vlastní deník vedle sebe (start / shown / error), ať jde zjistit, proč se neukázalo.
  assert.match(SPLASH_SCRIPT, /Note 'start'/);
  // Starý výsledek instalátoru (z minulé aktualizace) okénko nezavře - jen novější než jeho start.
  assert.match(SPLASH_SCRIPT, /LastWriteTime -gt \$started/);
  assert.match(SPLASH_SCRIPT, /Note \('error ' \+ \$_\.Exception\.Message\)/);
  const WIN = process.platform === 'win32';
  const ps = spawnSync(WIN ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' });
  if (ps.status !== 0) return;
  const file = join(mkdtempSync(join(tmpdir(), 'kine-splash-')), 'splash.ps1');
  writeFileSync(file, SPLASH_SCRIPT, 'utf8');
  const check = spawnSync(WIN ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-Command', `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }`], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test('mimo Windows se okénko nespouští (instalátor pak běží se svým oknem)', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'kine-splash-'));
  assert.equal(showUpdateSplash(dir, { title: 'x', text: 'y', color: '#00c9a7', exe: '/x' }), false);
  closeUpdateSplash(dir); // nesmí spadnout ani nic vytvořit
});
