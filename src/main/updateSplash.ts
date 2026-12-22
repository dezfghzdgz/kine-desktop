import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log';

/**
 * Okénko "Aktualizuje se…" v barvách appky při aktualizaci (Windows).
 *
 * Instalátor běží SE SVÝM oknem jako vždycky ("Installing, please wait…") - to je jistota, která
 * funguje. Tohle okénko je navíc: je větší, vždy navrchu a uprostřed obrazovky, takže šedé okno
 * instalátoru zakryje. Když se neukáže (0.34.1 se hráči neukázalo), je vidět okno instalátoru
 * a aktualizace proběhne stejně - nic se tím nemůže rozbít.
 *
 * Kreslí ho samostatný malý PowerShell (WinForms), protože appka se kvůli výměně souborů zavře.
 * Zavře se, jakmile instalátor zapíše výsledek (i neúspěch - jeho hláška pak nesmí zůstat schovaná),
 * jakmile se appka znovu spustí (soubor-značka), nejpozději za 150 s. Nic neinstaluje ani nemění.
 */

/** Skript okénka: jen ASCII, texty a barvu dostane v proměnných prostředí (jména s diakritikou projdou). */
export const SPLASH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
# Denik vedle skriptu: kdyz se okenko neukaze, je z nej videt, kam az skript dosel a proc skoncil.
$logFile = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'splash.log'
function Note([string]$text) { try { Add-Content -LiteralPath $logFile -Value ((Get-Date).ToString('s') + ' ' + $text) } catch {} }
try {
  Note 'start'
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $brand = [System.Drawing.Color]::FromArgb(0, 201, 167)
  try { if ($env:KINE_SPLASH_COLOR -match '^#[0-9a-fA-F]{6}$') { $brand = [System.Drawing.ColorTranslator]::FromHtml($env:KINE_SPLASH_COLOR) } } catch {}
  $form = New-Object System.Windows.Forms.Form
  $form.Text = [string]$env:KINE_SPLASH_TITLE
  $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
  $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
  $form.ClientSize = New-Object System.Drawing.Size(560, 230)
  $form.BackColor = [System.Drawing.Color]::FromArgb(13, 13, 17)
  $form.TopMost = $true
  $form.ShowInTaskbar = $true

  $stripe = New-Object System.Windows.Forms.Panel
  $stripe.SetBounds(0, 0, 560, 4)
  $stripe.BackColor = $brand
  $form.Controls.Add($stripe)

  $left = 40
  try {
    if ($env:KINE_SPLASH_EXE -and (Test-Path -LiteralPath $env:KINE_SPLASH_EXE)) {
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($env:KINE_SPLASH_EXE)
      $pic = New-Object System.Windows.Forms.PictureBox
      $pic.SetBounds(40, 52, 56, 56)
      $pic.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::Zoom
      $pic.Image = $icon.ToBitmap()
      $form.Controls.Add($pic)
      $left = 116
    }
  } catch {}

  $title = New-Object System.Windows.Forms.Label
  $title.Text = [string]$env:KINE_SPLASH_TITLE
  $title.ForeColor = [System.Drawing.Color]::FromArgb(242, 242, 240)
  $title.Font = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold)
  $title.SetBounds($left, 48, 560 - $left - 30, 32)
  $form.Controls.Add($title)

  $text = New-Object System.Windows.Forms.Label
  $text.Text = [string]$env:KINE_SPLASH_TEXT
  $text.ForeColor = [System.Drawing.Color]::FromArgb(156, 156, 165)
  $text.Font = New-Object System.Drawing.Font('Segoe UI', 10)
  $text.SetBounds($left, 84, 560 - $left - 30, 50)
  $form.Controls.Add($text)

  $track = New-Object System.Windows.Forms.Panel
  $track.SetBounds(40, 176, 480, 6)
  $track.BackColor = [System.Drawing.Color]::FromArgb(38, 38, 46)
  $form.Controls.Add($track)
  $bar = New-Object System.Windows.Forms.Panel
  $bar.SetBounds(-140, 0, 140, 6)
  $bar.BackColor = $brand
  $track.Controls.Add($bar)

  $flag = [string]$env:KINE_SPLASH_FLAG
  $result = [string]$env:KINE_SPLASH_RESULT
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
      # Jen NOVY vysledek instalatoru: soubor z minule aktualizace tam zustava a okenko kvuli nemu
      # driv zmizelo hned (hrac pak videl sede okno instalatoru).
      try { if ($result -and (Test-Path -LiteralPath $result) -and ((Get-Item -LiteralPath $result).LastWriteTime -gt $started)) { $done = $true } } catch {}
      if ($done -or ((Get-Date) - $started).TotalSeconds -gt 150) { $timer.Stop(); $form.Close() }
    }
  })
  $timer.Start()
  # Proces spusteny "skryte" muze prvni zobrazeni okna ignorovat (Windows pouzije stav ze spusteni) -
  # proto se okno ukaze, schova a ukaze znovu; druhe zobrazeni uz plati.
  $form.Add_Shown({ $form.Activate() })
  $form.Show()
  $form.Hide()
  $form.Show()
  Note ('shown visible=' + $form.Visible + ' at ' + $form.Left + ',' + $form.Top)
  [System.Windows.Forms.Application]::Run($form)
  Note 'closed'
} catch {
  Note ('error ' + $_.Exception.Message)
  exit 1
}
`;

const files = (userDataDir: string) => {
  const dir = join(userDataDir, 'update-splash');
  return { dir, script: join(dir, 'splash.ps1'), flag: join(dir, 'done.flag'), log: join(dir, 'splash.log') };
};

/** Co si okénko zapsalo při poslední aktualizaci (do deníku appky po startu); bez souboru null. */
export function takeSplashLog(userDataDir: string): string | null {
  try {
    const f = files(userDataDir);
    const text = readFileSync(f.log, 'utf8').trim().split(/\r?\n/).slice(-8).join(' | ').slice(0, 600);
    rmSync(f.log, { force: true });
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Ukáže okénko (samostatný proces, appku přežije). True = spuštěno; false = nešlo spustit.
 * Instalátor běží se svým oknem tak jako tak.
 */
export function showUpdateSplash(userDataDir: string, o: { title: string; text: string; color: string; exe: string; resultFile?: string | null }): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const f = files(userDataDir);
    mkdirSync(f.dir, { recursive: true });
    rmSync(f.flag, { force: true });
    rmSync(f.log, { force: true });
    writeFileSync(f.script, SPLASH_SCRIPT.replace(/\r?\n/g, '\r\n'), 'utf8');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', f.script], {
      // BEZ detached: na Windows to znamená proces úplně bez konzole a PowerShell se v něm nerozjede
      // (0.34.1 a 0.35.2 se okénko neukázalo; pomocník, který detached nemá, běží). Potomek na
      // Windows přežije konec appky i tak - nikdo ho neukončuje.
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, KINE_SPLASH_TITLE: o.title.slice(0, 80), KINE_SPLASH_TEXT: o.text.slice(0, 200), KINE_SPLASH_COLOR: o.color, KINE_SPLASH_EXE: o.exe, KINE_SPLASH_FLAG: f.flag, KINE_SPLASH_RESULT: o.resultFile ?? '' },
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
