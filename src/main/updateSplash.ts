import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log';

/**
 * Okénko "Aktualizuje se…" v barvách appky místo šedého okna instalátoru (Windows).
 *
 * Instalátor se při aktualizaci pustí potichu (bez svého okna "Installing, please wait…")
 * a appka se kvůli výměně souborů musí zavřít - proto okénko kreslí samostatný malý
 * PowerShell (WinForms), který appku přežije. Zavře se, jakmile se appka znovu spustí
 * (ta při startu zapíše soubor-značku), nejpozději za 150 s. Nic neinstaluje ani nemění.
 *
 * Když okénko nejde ukázat (PowerShell v omezeném režimu - Smart App Control), appka to ví
 * předem a nechá instalátor běžet s jeho vlastním oknem jako dřív (main.ts).
 */

/** Skript okénka: jen ASCII, texty a barvu dostane v proměnných prostředí (jména s diakritikou projdou). */
export const SPLASH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $brand = [System.Drawing.Color]::FromArgb(0, 201, 167)
  try { if ($env:KINE_SPLASH_COLOR -match '^#[0-9a-fA-F]{6}$') { $brand = [System.Drawing.ColorTranslator]::FromHtml($env:KINE_SPLASH_COLOR) } } catch {}
  $form = New-Object System.Windows.Forms.Form
  $form.Text = [string]$env:KINE_SPLASH_TITLE
  $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
  $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
  $form.ClientSize = New-Object System.Drawing.Size(440, 148)
  $form.BackColor = [System.Drawing.Color]::FromArgb(13, 13, 17)
  $form.TopMost = $true
  $form.ShowInTaskbar = $true

  $stripe = New-Object System.Windows.Forms.Panel
  $stripe.SetBounds(0, 0, 440, 3)
  $stripe.BackColor = $brand
  $form.Controls.Add($stripe)

  $left = 26
  try {
    if ($env:KINE_SPLASH_EXE -and (Test-Path -LiteralPath $env:KINE_SPLASH_EXE)) {
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($env:KINE_SPLASH_EXE)
      $pic = New-Object System.Windows.Forms.PictureBox
      $pic.SetBounds(26, 30, 44, 44)
      $pic.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::Zoom
      $pic.Image = $icon.ToBitmap()
      $form.Controls.Add($pic)
      $left = 86
    }
  } catch {}

  $title = New-Object System.Windows.Forms.Label
  $title.Text = [string]$env:KINE_SPLASH_TITLE
  $title.ForeColor = [System.Drawing.Color]::FromArgb(242, 242, 240)
  $title.Font = New-Object System.Drawing.Font('Segoe UI', 13, [System.Drawing.FontStyle]::Bold)
  $title.SetBounds($left, 26, 440 - $left - 20, 28)
  $form.Controls.Add($title)

  $text = New-Object System.Windows.Forms.Label
  $text.Text = [string]$env:KINE_SPLASH_TEXT
  $text.ForeColor = [System.Drawing.Color]::FromArgb(156, 156, 165)
  $text.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)
  $text.SetBounds($left, 56, 440 - $left - 20, 44)
  $form.Controls.Add($text)

  $track = New-Object System.Windows.Forms.Panel
  $track.SetBounds(26, 116, 388, 5)
  $track.BackColor = [System.Drawing.Color]::FromArgb(38, 38, 46)
  $form.Controls.Add($track)
  $bar = New-Object System.Windows.Forms.Panel
  $bar.SetBounds(-120, 0, 120, 5)
  $bar.BackColor = $brand
  $track.Controls.Add($bar)

  $flag = [string]$env:KINE_SPLASH_FLAG
  $started = Get-Date
  $ticks = 0
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 30
  $timer.Add_Tick({
    $bar.Left = $bar.Left + 7
    if ($bar.Left -gt $track.Width) { $bar.Left = -$bar.Width }
    $script:ticks = $script:ticks + 1
    if ($script:ticks % 15 -eq 0) {
      $done = $false
      try { if ($flag -and (Test-Path -LiteralPath $flag)) { $done = $true } } catch {}
      if ($done -or ((Get-Date) - $started).TotalSeconds -gt 150) { $timer.Stop(); $form.Close() }
    }
  })
  $timer.Start()
  [System.Windows.Forms.Application]::Run($form)
} catch {
  exit 1
}
`;

const files = (userDataDir: string) => {
  const dir = join(userDataDir, 'update-splash');
  return { dir, script: join(dir, 'splash.ps1'), flag: join(dir, 'done.flag') };
};

/**
 * Ukáže okénko (samostatný proces, appku přežije). True = spuštěno; false = nešlo spustit
 * (pak má instalátor běžet se svým oknem).
 */
export function showUpdateSplash(userDataDir: string, o: { title: string; text: string; color: string; exe: string }): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const f = files(userDataDir);
    mkdirSync(f.dir, { recursive: true });
    rmSync(f.flag, { force: true });
    writeFileSync(f.script, SPLASH_SCRIPT.replace(/\r?\n/g, '\r\n'), 'utf8');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', f.script], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, KINE_SPLASH_TITLE: o.title.slice(0, 80), KINE_SPLASH_TEXT: o.text.slice(0, 200), KINE_SPLASH_COLOR: o.color, KINE_SPLASH_EXE: o.exe, KINE_SPLASH_FLAG: f.flag },
    });
    child.on('error', (e) => log(`okénko aktualizace: ${e.message}`));
    child.unref();
    return true;
  } catch (e) {
    log(`okénko aktualizace se nespustilo: ${(e as Error).message}`);
    return false;
  }
}

/** Při startu appky: okénko z předchozího běhu (jestli nějaké je) se má zavřít. */
export function closeUpdateSplash(userDataDir: string): void {
  if (process.platform !== 'win32') return;
  try {
    const f = files(userDataDir);
    if (existsSync(f.dir)) writeFileSync(f.flag, String(Date.now()), 'utf8');
  } catch {
    // okénko se zavře samo po čase
  }
}
