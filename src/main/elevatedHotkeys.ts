import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { log } from './log';
import HOTKEYS_CS from '../helper/KineHotkeys.cs';

/**
 * Zkratky ve hrách spuštěných jako správce (Windows).
 *
 * Windows nepředá stisky kláves z okna, které běží jako správce, programu,
 * který jako správce neběží - systémová zkratka ani záložní hlídání
 * pomocníkem se pak ve hře neozvou (deník 17. 12.: F9 šlo všude, jen ne
 * v CS2 spuštěném přes Steam jako správce). Spustit jako správce celou appku
 * nejde (snímání obrazovky pak nenaběhne) a hráč nemá nic nastavovat jinde.
 *
 * Řešení: malý hlídač (src/helper/KineHotkeys.cs), který jako správce běží.
 * Hráč to jednou potvrdí (okno Windows "Povolit této aplikaci…"):
 *  1. PowerShell jako správce hlídače přeloží do "Program Files\Kine Hotkeys"
 *     (tam ho bez práv správce nikdo nepřepíše) a založí naplánovanou úlohu
 *     Windows "KineHotkeys-<appka>" - bez spouštěče, s nejvyššími právy.
 *  2. Appka (bez práv správce) pak úlohu jen spouští (schtasks /run) - bez
 *     dalšího potvrzování - a hlídač se jí ozve přes pojmenovanou rouru.
 * Hlídač hlásí jen "zkratka číslo N" a skončí, jakmile appka rouru zavře.
 * Po odinstalování appky zůstane úloha ležet, ale nic nespouští (nemá
 * spouštěč); po nové instalaci ji appka najde a jede dál bez potvrzování.
 */

export type ElevatedState =
  /** Není Windows. */
  | 'unsupported'
  /** Hráč to ještě nezapnul (úloha neexistuje). */
  | 'off'
  /** Úloha je, hlídač se rozjíždí. */
  | 'starting'
  /** Hlídač běží jako správce a poslouchá. */
  | 'on'
  /** Úloha je, ale hlídač se neozval / neběží jako správce. */
  | 'failed';

export type ElevatedInstallResult = { ok: true } | { ok: false; reason: 'declined' | 'failed' | 'unsupported'; detail?: string };

/** Verze řeči s hlídačem (KineHotkeys.cs Logic.Version). Starší hlídač = nabídnout zapnutí znovu. */
export const ELEVATED_PROTOCOL = 1;

/** Jméno roury - stejně ho počítá hlídač (KineHotkeys.cs Logic.PipeName). */
export function pipeName(variant: string, user: string): string {
  let hex = '';
  for (let i = 0; i < user.length; i++) hex += user.charCodeAt(i).toString(16).padStart(4, '0');
  return `kine-hotkeys-${variant}-${hex}`;
}

/** Řádek "set" pro hlídače: časování, zkratky a ke každé klávesy, které při ní nesmí být stisknuté. */
export function setLine(chords: number[][], blocked: number[][], ms: number): string {
  // Tlačítka ovladače (kódy nad 254) hlídač nezná - a nejsou potřeba, ovladač Windows neblokuje.
  const usable = (c: number[]) => c.length > 0 && c.length <= 6 && c.every((vk) => Number.isInteger(vk) && vk >= 1 && vk <= 0xfe);
  const list = chords.slice(0, 12);
  return `set ${Math.round(ms)}|${list.map((c) => (usable(c) ? c.join(',') : '')).join(';')}|${list.map((_, i) => (blocked[i] ?? []).join(',')).join(';')}`;
}

/** Co hlídač poslal: hello / ok / hit; null = nesmysl. */
export function parseWatcherLine(line: string): { t: 'hello'; version: number; admin: boolean } | { t: 'ok'; count: number } | { t: 'hit'; index: number } | null {
  const m = /^(hello|ok|hit) (\d{1,4})(?: ([01]))?$/.exec(line.trim());
  if (!m) return null;
  const n = Number(m[2]);
  if (m[1] === 'hello') return { t: 'hello', version: n, admin: m[3] === '1' };
  return m[1] === 'ok' ? { t: 'ok', count: n } : { t: 'hit', index: n };
}

/**
 * Skript, který běží jako správce (jedno potvrzení Windows). Co má udělat,
 * čte ze souboru params.json vedle sebe - nic se nepředává na příkazové řádce
 * (jména s mezerami a apostrofy). Jen ASCII, ať ho PowerShell 5.1 přečte vždy.
 */
export const INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$resultFile = Join-Path $here 'result.json'
function Done([bool]$ok, [string]$note) {
  try { [IO.File]::WriteAllText($resultFile, (@{ ok = $ok; note = $note } | ConvertTo-Json -Compress)) } catch {}
  if ($ok) { exit 0 } else { exit 1 }
}
try {
  $p = [IO.File]::ReadAllText((Join-Path $here 'params.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
  $variant = [string]$p.variant
  if ($variant -notmatch '^[a-z]{1,12}$') { Done $false 'variant' }
  $task = 'KineHotkeys-' + $variant
  $dir = Join-Path $env:ProgramFiles 'Kine Hotkeys'
  $exe = Join-Path $dir 'kine-hotkeys.exe'
  if ([string]$p.mode -eq 'remove') {
    Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
    Get-Process -Name 'kine-hotkeys' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    if (-not (Get-ScheduledTask -TaskName 'KineHotkeys-*' -ErrorAction SilentlyContinue)) {
      Start-Sleep -Milliseconds 400
      Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Done $true 'removed'
  }
  if ([string]$ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { Done $false 'language-mode' }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Get-Process -Name 'kine-hotkeys' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  $tmp = Join-Path $dir 'kine-hotkeys.new.exe'
  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  $code = [IO.File]::ReadAllText((Join-Path $here 'KineHotkeys.cs'), [Text.Encoding]::UTF8)
  Add-Type -TypeDefinition $code -Language CSharp -IgnoreWarnings -OutputAssembly $tmp -OutputType WindowsApplication
  $moved = $false
  for ($i = 0; $i -lt 10 -and -not $moved; $i++) {
    try { Move-Item -LiteralPath $tmp -Destination $exe -Force; $moved = $true } catch { Start-Sleep -Milliseconds 300 }
  }
  if (-not $moved) { Done $false 'exe-in-use' }
  $action = New-ScheduledTaskAction -Execute $exe -Argument $variant
  $principal = New-ScheduledTaskPrincipal -UserId ([string]$p.user) -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $task -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  Done $true 'installed'
} catch {
  Done $false ([string]$_.Exception.Message)
}
`;

/**
 * Spouštěč bez práv správce: vyvolá potvrzení Windows a počká na skript.
 * Cestu ke skriptu bere z proměnné prostředí (žádné skládání příkazu z cesty) a příkaz sám
 * neobsahuje žádné uvozovky " (ať je na cestě z Node do PowerShellu nic nepoplete).
 * 1223 = hráč potvrzení odmítl.
 */
export const LAUNCH_COMMAND =
  "try { $p = Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',([char]34 + $env:KINE_HOTKEYS_SCRIPT + [char]34)); exit $p.ExitCode } catch { exit 1223 }";

const run = (file: string, args: string[], timeoutMs: number): Promise<number> =>
  new Promise((resolve) => {
    try {
      execFile(file, args, { windowsHide: true, timeout: timeoutMs }, (err) => {
        const code = (err as (Error & { code?: unknown }) | null)?.code;
        resolve(!err ? 0 : typeof code === 'number' ? code : 1);
      });
    } catch {
      resolve(1);
    }
  });

export class ElevatedHotkeys {
  private state: ElevatedState = ElevatedHotkeys.supported() ? 'off' : 'unsupported';
  private server: Server | null = null;
  private socket: Socket | null = null;
  private buffer = '';
  private line = '';
  private stopped = true;
  private starts = 0;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;

  constructor(
    private deps: {
      userDataDir: string;
      /** "full" | "clipper" - každá appka má svou úlohu a rouru. */
      variant: string;
      onHit: (index: number) => void;
      onState: () => void;
    }
  ) {}

  static supported(): boolean {
    return process.platform === 'win32';
  }

  current(): ElevatedState {
    return this.state;
  }

  private get taskName(): string {
    return `KineHotkeys-${this.deps.variant}`;
  }

  private setState(next: ElevatedState): void {
    if (this.state === next) return;
    this.state = next;
    log(`zkratky jako správce: ${next}`);
    this.deps.onState();
  }

  /** Je úloha založená? (schtasks vrací 0, když existuje - nezávisle na jazyku Windows) */
  async installed(): Promise<boolean> {
    if (!ElevatedHotkeys.supported()) return false;
    return (await run('schtasks.exe', ['/query', '/tn', this.taskName], 15000)) === 0;
  }

  /** Při startu appky: když už je úloha založená (i z dřívější instalace), rozjet hlídače. */
  async start(): Promise<void> {
    if (!ElevatedHotkeys.supported()) return;
    this.stopped = false;
    if (await this.installed()) this.launch();
    else this.setState('off');
  }

  /** Co hlídat (stejné zkratky jako pomocník). */
  setHotkeys(chords: number[][], blocked: number[][], ms: number): void {
    this.line = setLine(chords, blocked, ms);
    this.sendLine();
  }

  private sendLine(): void {
    if (this.socket && this.line) this.socket.write(`${this.line}\n`);
  }

  private launch(): void {
    if (this.stopped) return;
    this.setState('starting');
    const listen = (): void => {
      if (this.server) return void this.runTask();
      const server = createServer((socket) => this.onSocket(socket));
      server.on('error', (e) => {
        log(`zkratky jako správce: roura: ${e.message}`);
        if (this.server === server) this.server = null;
        this.setState('failed');
      });
      server.listen(`\\\\.\\pipe\\${pipeName(this.deps.variant, userInfo().username)}`, () => {
        this.server = server;
        this.runTask();
      });
    };
    try {
      listen();
    } catch (e) {
      log(`zkratky jako správce: ${(e as Error).message}`);
      this.setState('failed');
    }
  }

  private runTask(): void {
    this.starts++;
    void run('schtasks.exe', ['/run', '/tn', this.taskName], 15000).then((code) => {
      if (code !== 0) {
        log(`zkratky jako správce: úlohu nejde spustit (schtasks ${code})`);
        this.setState('failed');
      }
    });
    if (this.helloTimer) clearTimeout(this.helloTimer);
    this.helloTimer = setTimeout(() => {
      if (this.state === 'starting') {
        log('zkratky jako správce: hlídač se neozval');
        this.setState('failed');
      }
    }, 25000);
  }

  private onSocket(socket: Socket): void {
    if (this.socket) return void socket.destroy();
    this.socket = socket;
    this.buffer = '';
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => {
      this.buffer = (this.buffer + chunk).slice(-4096);
      let nl: number;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const msg = parseWatcherLine(this.buffer.slice(0, nl));
        this.buffer = this.buffer.slice(nl + 1);
        if (!msg) continue;
        if (msg.t === 'hello') {
          if (!msg.admin || msg.version < ELEVATED_PROTOCOL) {
            log(`zkratky jako správce: hlídač ${msg.admin ? `je starý (verze ${msg.version})` : 'neběží jako správce'}`);
            this.setState('failed');
          } else {
            this.setState('on');
            this.starts = 0;
          }
          this.sendLine();
        } else if (msg.t === 'hit' && this.state === 'on') this.deps.onHit(msg.index);
      }
    });
    const gone = (): void => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped || this.busy) return;
      // Hlídač skončil sám (ukončený ve Správci úloh, pád): párkrát ho zkusit znovu.
      if (this.state === 'on' && this.starts < 3) {
        this.setState('starting');
        this.retryTimer = setTimeout(() => this.runTask(), 3000);
      } else if (this.state === 'on') this.setState('failed');
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  private closeLink(): void {
    if (this.helloTimer) clearTimeout(this.helloTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    try {
      this.socket?.end('quit\n');
    } catch {
      // už je pryč
    }
    this.socket?.destroy();
    this.socket = null;
  }

  stop(): void {
    this.stopped = true;
    this.closeLink();
    this.server?.close();
    this.server = null;
  }

  /** Jedno potvrzení Windows: přeložit hlídače a založit (mode install) nebo zrušit (remove) úlohu. */
  private async elevate(mode: 'install' | 'remove'): Promise<ElevatedInstallResult> {
    if (!ElevatedHotkeys.supported()) return { ok: false, reason: 'unsupported' };
    if (this.busy) return { ok: false, reason: 'failed', detail: 'busy' };
    this.busy = true;
    try {
      this.closeLink();
      const dir = join(this.deps.userDataDir, 'hotkeys-admin');
      mkdirSync(dir, { recursive: true });
      const script = join(dir, 'install.ps1');
      const result = join(dir, 'result.json');
      rmSync(result, { force: true });
      writeFileSync(script, INSTALL_SCRIPT.replace(/\r?\n/g, '\r\n'), 'utf8');
      writeFileSync(join(dir, 'KineHotkeys.cs'), HOTKEYS_CS, 'utf8');
      const user = `${process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\` : ''}${userInfo().username}`;
      writeFileSync(join(dir, 'params.json'), JSON.stringify({ mode, variant: this.deps.variant, user }), 'utf8');
      const code = await new Promise<number>((resolve) => {
        try {
          const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', LAUNCH_COMMAND], {
            windowsHide: true,
            stdio: 'ignore',
            env: { ...process.env, KINE_HOTKEYS_SCRIPT: script },
          });
          proc.on('error', () => resolve(1));
          proc.on('exit', (c) => resolve(c ?? 1));
        } catch {
          resolve(1);
        }
      });
      let note = '';
      try {
        const parsed = JSON.parse(readFileSync(result, 'utf8').replace(/^\uFEFF/, '')) as { ok?: unknown; note?: unknown };
        note = typeof parsed.note === 'string' ? parsed.note.slice(0, 300) : '';
        if (parsed.ok === true) {
          log(`zkratky jako správce: ${mode === 'install' ? 'zapnuto' : 'zrušeno'}`);
          return { ok: true };
        }
      } catch {
        // skript nedoběhl (odmítnuté potvrzení, zablokovaný PowerShell)
      }
      log(`zkratky jako správce: ${mode} se nepovedlo (kód ${code}${note ? `, ${note}` : ''})`);
      return code === 1223 ? { ok: false, reason: 'declined' } : { ok: false, reason: 'failed', detail: note || `code ${code}` };
    } catch (e) {
      return { ok: false, reason: 'failed', detail: (e as Error).message };
    } finally {
      this.busy = false;
    }
  }

  async install(): Promise<ElevatedInstallResult> {
    const result = await this.elevate('install');
    if (result.ok) {
      this.stopped = false;
      this.starts = 0;
      this.launch();
    } else if (!this.stopped && (await this.installed())) this.launch();
    else if (ElevatedHotkeys.supported()) this.setState('off');
    return result;
  }

  async remove(): Promise<ElevatedInstallResult> {
    const result = await this.elevate('remove');
    if (result.ok) {
      this.server?.close();
      this.server = null;
      this.setState('off');
    } else if (!this.stopped && (await this.installed())) this.launch();
    return result;
  }
}
