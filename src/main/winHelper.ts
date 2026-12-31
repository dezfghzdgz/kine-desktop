import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log';
import { lowerPriority } from './ffmpeg';
import { isWindowsPolicyBlock } from './updateOutcome';
import { HELPER_SCRIPT, LEGACY_HELPER_SCRIPT, hotkeyEnv } from './winHelperScript';
import HELPER_CS from '../helper/KineHelper.cs';

/**
 * Pomocník pro Windows: jeden dlouho běžící PowerShell, který se ptá
 * Windows na věci, ke kterým se Electron nedostane:
 *
 *  - které okno je v popředí (proces, titulek, jestli je přes celou
 *    obrazovku bez rámečku) - podle toho appka pozná, kterou hru hráč
 *    opravdu hraje, když běží víc programů (CS2 vs. Roblox na pozadí);
 *  - které procesy mají vlastní okno;
 *  - stav kláves a tlačítek myši (GetAsyncKeyState) - zkratky z více
 *    kláves ("F8+F9") a boční tlačítka myši, které systémová zkratka
 *    Electronu neumí, a záložní hlídání jednoduchých zkratek (F9) pro hry,
 *    které systémové zkratky blokují.
 *
 * Kód pomocníka je src/helper/KineHelper.cs: podepsaný kine-helper.exe, nebo
 * ho přeloží PowerShell (winHelperScript.ts) - v obou případech běží jako
 * přeložený kód. Mluví po řádcích JSON na stdout. Když spadne, po chvíli se
 * rozjede znovu; když padá pořád, appka se bez něj obejde (hry podle
 * seznamu a Steamu, jednoduché zkratky).
 */

export type ForegroundInfo = {
  pid: number;
  /** Název programu malými písmeny s .exe, např. "cs2.exe"; prázdné, když ho nejde zjistit. */
  exe: string;
  /** Celá cesta programu (podle ní se pozná hra z obchodů s hrami); prázdné u starší náhradní smyčky. */
  path: string;
  title: string;
  width: number;
  height: number;
  /** Okno kryje celý monitor a nemá rámeček (borderless / exclusive fullscreen). */
  fullscreen: boolean;
  /** Okno v popředí běží jako správce a appka ne - Windows z něj appce nepředá stisky kláves (zkratky tam nejdou). */
  admin?: boolean;
  at: number;
};

type Listener = {
  hotkey?: (index: number) => void;
  foreground?: (info: ForegroundInfo) => void;
  windows?: (exes: Set<string>) => void;
  state?: (running: boolean) => void;
  /** Změnilo se pořadí monitorů (primaryMonitor). */
  monitors?: () => void;
  /** Windows pomocníka nepustí (Smart App Control / App Control) - do restartu appky se nezkouší. */
  blocked?: (reason: string) => void;
};


/**
 * Podepsaný pomocník z instalátoru (resources/helper/kine-helper.exe,
 * src/helper/KineHelper.cs) - přibalí se jen v podepsaném sestavení
 * (scripts/podpis.mjs). Projde i přes Inteligentní řízení aplikací (Smart
 * App Control), kde PowerShell běží v omezeném režimu a skript nejde. Umí
 * totéž a mluví stejně (řádky JSON). Bez něj (nepodepsané sestavení, vývoj)
 * jede PowerShell jako dřív.
 */
export function signedHelperPath(resourcesPath: string | undefined = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath): string | null {
  if (!resourcesPath) return null;
  const file = join(resourcesPath, 'helper', 'kine-helper.exe');
  return existsSync(file) ? file : null;
}

export class WinHelper {
  private proc: ChildProcess | null = null;
  /** Podepsaný kine-helper.exe; null = PowerShell (není přibalený, nebo se dvakrát nerozjel). */
  private exe: string | null = WinHelper.supported() ? signedHelperPath() : null;
  /**
   * Co právě běží: exe = podepsaný kine-helper.exe, ps = KineHelper.cs přeložený
   * PowerShellem, legacy = původní smyčka v PowerShellu (záloha, když se .cs nepřeloží).
   */
  private kind: 'exe' | 'ps' | 'legacy' = 'ps';
  /** Přeložený KineHelper.cs v PowerShellu jde (false = dvakrát se nerozjel / nepřeložil -> legacy). */
  private compiled = true;
  /** Kolikrát se přeložený pomocník po sobě nerozjel. */
  private psFailures = 0;
  /** Pomocník už poslal "ready" (rozjel se). */
  private sawReady = false;
  /** Kolikrát se exe po sobě nerozjelo (bez "ready"); po dvou se přejde na PowerShell. */
  private exeFailures = 0;
  private running = false;
  private chords: number[][] = [];
  /** Ke každé zkratce klávesy, které při ní nesmí být stisknuté (záložní hlídání jednoduchých zkratek). */
  private blocked: number[][] = [];
  /** Časování smyčky (ms / s) podle nastavení výkonu; null = základ ve skriptu. */
  private timing: { fastMs: number; foregroundMs: number; processesS: number } | null = null;
  private listeners = new Set<Listener>();
  private lastForeground: ForegroundInfo | null = null;
  private windowed = new Set<string>();
  /** Kolikátý je hlavní monitor v pořadí Windows; null = pomocník to (ještě) neřekl. */
  primaryMonitor: number | null = null;
  /** Běžící programy a hra podle Steamu z pomocníka (jednou za ~5 s) - appka pak nemusí spouštět tasklist ani reg. */
  private procs: Set<string> | null = null;
  private procsAt = 0;
  private steam = 0;
  private failures: number[] = [];
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private buffer = '';
  /** Windows pomocníka nepustí (omezený režim PowerShellu / zablokovaná knihovna): důvod, jinak null. */
  private blockedReason: string | null = null;
  /** Poslední chyba ze skriptu - stejná se do logu píše nejvýš jednou za minutu. */
  private lastErr: { text: string; at: number; skipped: number } | null = null;

  constructor(private userDataDir: string) {}

  static supported(): boolean {
    return process.platform === 'win32';
  }

  /** Běží pomocník teď? */
  isRunning(): boolean {
    return this.running;
  }

  /** Nepustí ho Windows (Smart App Control / App Control)? Pak se do restartu appky nezkouší. */
  isBlocked(): boolean {
    return this.blockedReason !== null;
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  foreground(): ForegroundInfo | null {
    // Stará informace je horší než žádná (pomocník spadl, hráč mezitím přepnul).
    if (this.lastForeground && Date.now() - this.lastForeground.at > 8000) return null;
    return this.lastForeground;
  }

  /** Programy, které mají vlastní okno (malými písmeny s .exe). */
  windowedProcesses(): Set<string> {
    return this.windowed;
  }

  /** Všechny běžící programy podle pomocníka, nebo null, když je seznam starý či podezřele krátký (pak se ptá tasklist). */
  processes(): Set<string> | null {
    if (!this.procs || Date.now() - this.procsAt > 15000 || this.procs.size < 5) return null;
    return this.procs;
  }

  /** RunningAppID Steamu z pomocníka (0 = žádná hra), nebo null, když pomocník nic čerstvého nemá. */
  steamAppId(): number | null {
    if (!this.procs || Date.now() - this.procsAt > 15000) return null;
    return this.steam;
  }

  start(): void {
    if (!WinHelper.supported()) return;
    this.stopped = false;
    if (!this.proc) this.spawn();
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.kill();
  }

  /** Jak často se pomocník ptá (nastavení výkonu); změna = restart skriptu. */
  setTiming(timing: { fastMs: number; foregroundMs: number; processesS: number }): void {
    const same = JSON.stringify(timing) === JSON.stringify(this.timing);
    this.timing = timing;
    if (!WinHelper.supported() || this.stopped || same) return;
    this.failures = [];
    this.kill();
    this.spawn();
  }

  /**
   * Zkratky pro pomocníka (virtual-key kódy) a ke každé klávesy, které při ní nesmí
   * být stisknuté; změna = restart pomocníka (trvá ~1-2 s).
   */
  setHotkeys(chords: number[][], blocked: number[][] = []): void {
    const same = JSON.stringify([chords, blocked]) === JSON.stringify([this.chords, this.blocked]);
    this.chords = chords;
    this.blocked = blocked;
    if (!WinHelper.supported() || this.stopped) return;
    if (!same || !this.proc) {
      this.failures = [];
      this.kill();
      this.spawn();
    }
  }

  /** Skript (a pro přeložený pomocník i KineHelper.cs) do userData. */
  private scriptFiles(kind: 'ps' | 'legacy'): { script: string; source: string | null } {
    const dir = join(this.userDataDir, 'helper');
    mkdirSync(dir, { recursive: true });
    const script = join(dir, kind === 'ps' ? 'kine-helper-cs.ps1' : 'kine-helper.ps1');
    writeFileSync(script, (kind === 'ps' ? HELPER_SCRIPT : LEGACY_HELPER_SCRIPT).replace(/\r?\n/g, '\r\n'), 'utf8');
    if (kind === 'legacy') return { script, source: null };
    const source = join(dir, 'KineHelper.cs');
    writeFileSync(source, HELPER_CS, 'utf8');
    return { script, source };
  }

  private spawn(): void {
    if (this.proc || this.blockedReason !== null) return;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...hotkeyEnv(this.chords, this.blocked),
      ...(this.timing
        ? { KINE_FAST_MS: String(this.timing.fastMs), KINE_FG_MS: String(this.timing.foregroundMs), KINE_PROC_S: String(this.timing.processesS) }
        : {}),
    };
    const kind: 'exe' | 'ps' | 'legacy' = this.exe ? 'exe' : this.compiled ? 'ps' : 'legacy';
    let file = '';
    if (kind !== 'exe') {
      try {
        const files = this.scriptFiles(kind);
        file = files.script;
        if (files.source) env.KINE_HELPER_CS = files.source;
      } catch (e) {
        log(`pomocník: skript se nepodařilo zapsat: ${(e as Error).message}`);
        return;
      }
    }
    this.kind = kind;
    this.sawReady = false;
    let proc: ChildProcess;
    try {
      proc =
        kind === 'exe'
          ? // Podepsaný kine-helper.exe. Stdin zůstane otevřený: když appka skončí
            // (nebo spadne), zavře se a pomocník skončí sám.
            spawn(this.exe as string, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env })
          : // Přeložený pomocník (ps) hlídá stdin stejně jako exe - skončí i po pádu appky.
            spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file], {
              windowsHide: true,
              stdio: [kind === 'ps' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
              env,
            });
    } catch (e) {
      // Node hází rovnou (ne přes "error"), když Windows spuštění odmítne jinak
      // než "nenalezeno" - typicky zablokování (Smart App Control, antivir):
      // spawn EPERM / UNKNOWN. Zablokovaný exe hned pryč, zkusí se PowerShell.
      log(`pomocník${kind === 'exe' ? ' (kine-helper.exe)' : ''} se nespustil: ${(e as Error).message}`);
      if (kind === 'exe') {
        log('pomocník kine-helper.exe nejde spustit - dál PowerShell');
        this.exe = null;
        this.failures = [];
      }
      this.onExit();
      return;
    }
    this.proc = proc;
    if (kind !== 'legacy') {
      proc.stdin?.on('error', () => {
        // pomocník už neběží
      });
      // Spustil se, ale neozval se (visí): pryč - počítá se jako nerozjetý. PowerShell
      // napřed C# překládá (na pomalém PC i pár sekund), proto má víc času.
      const limit = kind === 'exe' ? 15000 : 45000;
      const watchdog = setTimeout(() => {
        if (this.proc !== proc || this.sawReady) return;
        log(`pomocník${kind === 'exe' ? ' kine-helper.exe' : ''} se za ${limit / 1000} s neozval - ukončuji ho`);
        try {
          proc.kill();
        } catch {
          // už neběží
        }
      }, limit);
      proc.once('exit', () => clearTimeout(watchdog));
      proc.once('error', () => clearTimeout(watchdog));
    }
    // Bez složených zkratek pomocník jen jednou za sekundu kouká, co je v popředí - nižší priorita, hra má přednost.
    // Se zkratkami (kombinace, myš, ovladač) zůstává normální, ať stisk nečeká.
    if (this.chords.length === 0) lowerPriority(proc);
    this.buffer = '';
    proc.stdout?.setEncoding('utf8');
    // Jen výstup právě běžícího pomocníka (zbytek z ukončeného by se nalepil na nový).
    proc.stdout?.on('data', (chunk: string) => {
      if (this.proc === proc) this.onData(chunk);
    });
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', (chunk: string) => log(`pomocník stderr: ${chunk.trim().slice(0, 300)}`));
    // "error" i "exit" můžou přijít obě - konec se počítá jednou.
    let ended = false;
    const end = () => {
      if (ended || this.proc !== proc) return;
      ended = true;
      this.onExit();
    };
    const what = this.kind === 'exe' ? 'pomocník (kine-helper.exe)' : this.kind === 'legacy' ? 'pomocník (starý skript)' : 'pomocník';
    proc.on('error', (e) => {
      log(`${what} se nespustil: ${e.message}`);
      end();
    });
    proc.on('exit', (code) => {
      log(`${what} skončil (${code})`);
      end();
    });
  }

  private kill(): void {
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      proc.removeAllListeners('exit');
      proc.removeAllListeners('error');
      try {
        proc.kill();
      } catch {
        // už neběží
      }
    }
    this.setRunning(false);
  }

  private onExit(): void {
    this.proc = null;
    this.setRunning(false);
    // Podepsaný pomocník, který se dvakrát po sobě nerozjel (chybí .NET, zablokoval
    // ho antivirus…): dál PowerShell, ten skončí nejhůř jako dřív.
    if (this.kind === 'exe' && !this.sawReady && this.exe) {
      this.exeFailures++;
      if (this.exeFailures >= 2) {
        log('pomocník kine-helper.exe se nerozjel ani napodruhé - dál PowerShell');
        this.exe = null;
        this.failures = [];
      }
    }
    // Přeložený pomocník, který se dvakrát po sobě nerozjel: dál původní skript.
    if (this.kind === 'ps' && !this.sawReady && this.compiled) {
      this.psFailures++;
      if (this.psFailures >= 2) this.useLegacy('nerozjel se ani napodruhé');
    }
    if (this.stopped || this.blockedReason !== null) return;
    const now = Date.now();
    this.failures = this.failures.filter((t) => now - t < 120000);
    this.failures.push(now);
    if (this.failures.length > 5) {
      log('pomocník padá pořád - appka pojede bez něj (zkusí to znovu za 10 minut)');
      this.restartTimer = setTimeout(() => {
        this.failures = [];
        this.spawn();
      }, 10 * 60 * 1000);
      return;
    }
    this.restartTimer = setTimeout(() => this.spawn(), 2000 * this.failures.length);
  }

  /** KineHelper.cs v PowerShellu nejde - dál původní smyčka v PowerShellu (pomalejší, ale umí totéž). */
  private useLegacy(why: string): void {
    if (!this.compiled) return;
    this.compiled = false;
    this.failures = [];
    log(`pomocník: přeložený KineHelper.cs nejde (${why}) - dál původní skript`);
  }

  private setRunning(value: boolean): void {
    if (this.running === value) return;
    this.running = value;
    if (!value) {
      // Bez pomocníka se seznam procesů zase bere z tasklist.
      this.procs = null;
      this.lastForeground = null;
    }
    for (const l of this.listeners) l.state?.(value);
  }

  /** Chyba ze skriptu do logu - stejná nejvýš jednou za minutu (smyčka běží i po 30 ms). */
  private logScriptError(text: string): void {
    const now = Date.now();
    if (this.lastErr && this.lastErr.text === text && now - this.lastErr.at < 60000) {
      this.lastErr.skipped++;
      return;
    }
    const skipped = this.lastErr?.skipped ?? 0;
    this.lastErr = { text, at: now, skipped: 0 };
    log(`pomocník: ${text}${skipped ? ` (předchozí chyba ještě ${skipped}x)` : ''}`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    switch (msg?.t) {
      case 'ready':
        this.sawReady = true;
        if (this.kind === 'exe') {
          if (this.exeFailures > 0 || !this.running) log('pomocník běží (podepsaný kine-helper.exe)');
          this.exeFailures = 0;
        } else if (this.kind === 'ps') {
          if (this.psFailures > 0 || !this.running) log('pomocník běží (přeložený KineHelper.cs)');
          this.psFailures = 0;
        } else if (!this.running) {
          log('pomocník běží (starý skript)');
        }
        this.setRunning(true);
        break;
      case 'hotkey': {
        const index = Number(msg.i);
        if (Number.isInteger(index)) for (const l of this.listeners) l.hotkey?.(index);
        break;
      }
      case 'fg': {
        const info: ForegroundInfo = {
          pid: Number(msg.pid) || 0,
          exe: normalizeExe(msg.exe),
          path: typeof msg.path === 'string' ? msg.path : '',
          title: typeof msg.title === 'string' ? msg.title : '',
          width: Number(msg.w) || 0,
          height: Number(msg.h) || 0,
          fullscreen: Boolean(msg.fs),
          admin: msg.admin === true,
          at: Date.now(),
        };
        this.lastForeground = info;
        for (const l of this.listeners) l.foreground?.(info);
        break;
      }
      case 'mon': {
        const i = Number(msg.i);
        const next = Number.isInteger(i) && i >= 0 ? i : null;
        if (next === this.primaryMonitor) break;
        this.primaryMonitor = next;
        for (const l of this.listeners) l.monitors?.();
        break;
      }
      case 'win': {
        const list = Array.isArray(msg.exes) ? msg.exes : typeof msg.exes === 'string' ? [msg.exes] : [];
        this.windowed = new Set(list.map((x: unknown) => normalizeExe(x)).filter(Boolean));
        for (const l of this.listeners) l.windows?.(this.windowed);
        break;
      }
      case 'procs': {
        // ConvertTo-Json dělá z jednoprvkového pole holý řetězec - proto obojí.
        const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []);
        this.procs = new Set(arr(msg.exes).map((x) => normalizeExe(x)).filter(Boolean));
        this.procsAt = Date.now();
        this.steam = Number.isInteger(msg.steam) ? Number(msg.steam) : 0;
        this.windowed = new Set(arr(msg.win).map((x) => normalizeExe(x)).filter(Boolean));
        for (const l of this.listeners) l.windows?.(this.windowed);
        break;
      }
      case 'err':
        this.logScriptError(String(msg.m).slice(0, 300));
        break;
      case 'fatal': {
        const detail = `${String(msg.why ?? '')}: ${String(msg.m ?? '').slice(0, 300)}`;
        // Omezený režim PowerShellu = politika Windows, ne náhoda - zkoušet znovu nemá smysl
        // (a u zablokované knihovny by Windows pokaždé ukázal "část aplikace byla zablokována").
        if (msg.why === 'language' || isWindowsPolicyBlock(String(msg.m ?? ''))) {
          this.blockedReason = detail;
          log(`pomocník: Windows ho nepustí (${detail}) - appka pojede bez něj (zkratky z více kláves, tlačítka myši a ovladače, přesné poznání hry)`);
          for (const l of this.listeners) l.blocked?.(detail);
        } else if (msg.why === 'addtype' && this.kind === 'ps') {
          // Přeložit KineHelper.cs nejde (jiný překladač, chybí knihovna…): zkusí se původní skript.
          this.useLegacy(detail);
        } else {
          log(`pomocník se nerozjel: ${detail}`);
        }
        break;
      }
    }
  }
}

/** "Cs2" / "cs2.exe" -> "cs2.exe" (jako tasklist). */
export function normalizeExe(name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) return '';
  const lower = name.trim().toLowerCase();
  return lower.endsWith('.exe') ? lower : `${lower}.exe`;
}
