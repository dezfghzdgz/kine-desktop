import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProcessInfo, Settings } from '../shared/types';
import {
  IGNORED_FOREGROUND,
  chooseGame,
  isMinecraftCommandLine,
  needsConfirmation,
  parseAcfName,
  parseLibraryFolders,
  parsePsLinux,
  parsePsList,
  parseSteamPath,
  parseSteamRunningAppId,
  parseTasklistCsv,
  prettyNameFromExe,
  type DetectedGame,
} from './gamesParse';
import { gameNameFromPath, type GamePathDisk } from './gamePaths';
import type { WinHelper } from './winHelper';
import { log } from './log';

export type { DetectedGame } from './gamesParse';

/** Výchozí, když se nedá odvodit z nastavení výkonu (shared/performance.ts). */
const POLL_MS = 5000;

function run(cmd: string, args: string[], timeout = 8000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      resolve(err && !stdout ? '' : String(stdout));
    });
  });
}

/**
 * Hlídá, jestli běží hra. Ptá se každých 5 sekund - rychlejší reakce
 * není potřeba: zásobník se rozjede pár sekund po startu hry, hra sama
 * nabíhá delší dobu. Když se změní okno v popředí (pomocník na Windows),
 * podívá se hned.
 *
 * Na Windows s běžícím pomocníkem se seznam procesů i hra podle Steamu
 * berou od něj (čte je levně přes API) - appka nespouští každé kolo
 * tasklist a reg, což při hraní šetří procesor. Bez pomocníka (Linux,
 * macOS, nebo když spadl) se spouští jako dřív.
 *
 * Běží vždycky, i když je zásobník na "pořád" nebo "ručně": podle něj se
 * pozastavuje nahrávání na Kine a pojmenovávají klipy.
 */
export class GameWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private currentGame: DetectedGame | null = null;
  private steamPath: string | null | undefined;
  private steamNames = new Map<number, string>();
  private minecraftCheck: { at: number; result: boolean } | null = null;
  /** Příkazová řádka běžícího Minecraftu (kvůli --gameDir pro sledování logu). */
  private minecraftCmdline = '';
  /** Cesta programu -> název hry (null = není hra). Disk se u každého programu čte jen jednou. */
  private pathNames = new Map<string, string | null>();
  private busy = false;
  private lastForegroundExe = '';

  constructor(
    private deps: {
      settings: () => Settings;
      helper: WinHelper | null;
      onChange: (game: DetectedGame | null, previous: DetectedGame | null) => void;
      /** Každé kolo: seznam běžících programů (pro hlídání druhé appky Kine). */
      onProcesses?: (names: Set<string>) => void;
      /** Jak často se ptát (ms) - podle nastavení výkonu; bez toho 5 s. */
      pollMs?: () => number;
    }
  ) {
    deps.helper?.on({
      foreground: (info) => {
        // Přepnutí na jiný program = hned nová úvaha (jinak až za 4 s).
        if (info.exe && info.exe !== this.lastForegroundExe) {
          this.lastForegroundExe = info.exe;
          void this.poll();
        }
      },
    });
  }

  start(): void {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.deps.pollMs?.() ?? POLL_MS);
  }

  /** Změna nastavení výkonu: nový interval (běží-li hlídání). */
  restart(): void {
    if (!this.timer) return;
    this.stop();
    this.start();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  current(): DetectedGame | null {
    return this.currentGame;
  }

  /** Hned se podívat (po přidání hry v nastavení). */
  refresh(): Promise<void> {
    return this.poll();
  }

  private async poll(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const detected = await this.detect();
      const prev = this.currentGame;
      const changed = (prev?.exe ?? null) !== (detected?.exe ?? null) || (prev?.name ?? null) !== (detected?.name ?? null);
      this.currentGame = detected;
      if (changed) {
        log(detected ? `hra: ${detected.name} (${detected.exe}, ${detected.source})` : `hra skončila: ${prev?.name ?? '?'}`);
        this.deps.onChange(detected, prev);
      }
    } catch (e) {
      log(`hlídání her selhalo: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private async detect(): Promise<DetectedGame | null> {
    const processes = await this.processNames();
    try {
      this.deps.onProcesses?.(processes);
    } catch (e) {
      log(`onProcesses: ${(e as Error).message}`);
    }
    const settings = this.deps.settings();
    const steam = await this.steamGame();

    // Minecraft Java: javaw.exe je Minecraft jen když to říká příkazová řádka.
    let minecraft: DetectedGame | null = null;
    const weak = needsConfirmation(processes);
    if (weak.length > 0 && (await this.isMinecraftRunning())) {
      minecraft = { name: 'Minecraft', exe: weak[0], source: 'known' };
    }

    const helper = this.deps.helper;
    const foreground = helper?.foreground() ?? null;
    return chooseGame({
      processes,
      custom: settings.customGames,
      steam,
      foreground,
      installed: foreground?.path ? this.gameByPath(foreground.path, foreground.exe, foreground.title) : null,
      windowed: helper?.windowedProcesses() ?? new Set(),
      current: this.currentGame,
      fullscreenDetection: settings.detectFullscreen,
      minecraft,
    });
  }

  /** Hra podle složky, ze které program v popředí běží (Steam, Epic, GOG, Xbox…, Unity, Unreal). */
  private gameByPath(path: string, exe: string, title: string): string | null {
    const known = this.pathNames.get(path);
    if (known !== undefined) return known;
    const disk: GamePathDisk = {
      read: (file) => {
        try {
          return readFileSync(file, 'utf8');
        } catch {
          return null;
        }
      },
      list: (dir) => {
        try {
          return readdirSync(dir);
        } catch {
          return [];
        }
      },
      epicManifests: `${process.env.ProgramData || 'C:\\ProgramData'}\\Epic\\EpicGamesLauncher\\Data\\Manifests`,
    };
    let name: string | null = null;
    if (!IGNORED_FOREGROUND.has(exe) && !exe.startsWith('kine')) {
      try {
        name = gameNameFromPath(path, disk, prettyNameFromExe(exe, title));
      } catch (e) {
        log(`hra podle složky: ${(e as Error).message}`);
      }
    }
    if (this.pathNames.size > 300) this.pathNames.clear();
    this.pathNames.set(path, name);
    return name;
  }

  async processNames(): Promise<Set<string>> {
    if (process.platform === 'win32') {
      const fromHelper = this.deps.helper?.processes();
      if (fromHelper) return fromHelper;
      return parseTasklistCsv(await run('tasklist', ['/FO', 'CSV', '/NH']));
    }
    // Linux: comm je zkrácený na 15 znaků - dlouhé názvy se dohledají v příkazové řádce (i hry přes Wine / Proton).
    if (process.platform === 'linux') {
      const [comm, args] = await Promise.all([run('ps', ['-eo', 'pid=,comm=']), run('ps', ['-eo', 'pid=,args='])]);
      return parsePsLinux(comm, args);
    }
    return parsePsList(await run('ps', ['-eo', 'comm=']));
  }

  /** Pro nastavení: běžící programy (bez systémových), ty s oknem první, pak abecedně. */
  async listProcesses(): Promise<ProcessInfo[]> {
    const windowed = this.deps.helper?.windowedProcesses() ?? new Set<string>();
    const names = [...(await this.processNames())].filter((n) => !IGNORED_FOREGROUND.has(n) && !n.startsWith('kine'));
    return names
      .map((exe) => ({ exe, name: exe.replace(/\.exe$/i, ''), hasWindow: windowed.has(exe) }))
      .sort((a, b) => Number(b.hasWindow) - Number(a.hasWindow) || a.exe.localeCompare(b.exe));
  }

  private async steamGame(): Promise<DetectedGame | null> {
    const appId = await this.steamRunningAppId();
    if (!appId) return null;
    const name = (await this.steamName(appId)) ?? `Steam ${appId}`;
    return { name, exe: `steam:${appId}`, source: 'steam' };
  }

  private async steamRunningAppId(): Promise<number> {
    if (process.platform === 'win32') {
      const fromHelper = this.deps.helper?.steamAppId();
      if (fromHelper !== null && fromHelper !== undefined) return fromHelper;
      return parseSteamRunningAppId(await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'RunningAppID']));
    }
    // Linux/macOS: registry.vdf u uživatele.
    const candidates = [join(homedir(), '.steam', 'registry.vdf'), join(homedir(), 'Library', 'Application Support', 'Steam', 'registry.vdf')];
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      try {
        const m = /"RunningAppID"\s+"(\d+)"/.exec(readFileSync(file, 'utf8'));
        if (m) return Number(m[1]);
      } catch {
        // Nejde přečíst - jako by Steam nebyl.
      }
    }
    return 0;
  }

  /** Kde je Steam (registr / obvyklé složky), nebo null. */
  private async resolveSteamPath(): Promise<string | null> {
    if (this.steamPath === undefined) {
      if (process.platform === 'win32') {
        this.steamPath = parseSteamPath(await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']));
      } else {
        const linux = join(homedir(), '.steam', 'steam');
        const mac = join(homedir(), 'Library', 'Application Support', 'Steam');
        this.steamPath = existsSync(linux) ? linux : existsSync(mac) ? mac : null;
      }
    }
    return this.steamPath;
  }

  /** Všechny knihovny Steamu (hlavní složka + libraryfolders.vdf); prázdné bez Steamu. */
  async steamLibraries(): Promise<string[]> {
    const steamPath = await this.resolveSteamPath();
    if (!steamPath) return [];
    const libraries = [steamPath];
    try {
      libraries.push(...parseLibraryFolders(readFileSync(join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8')));
    } catch {
      // Bez seznamu knihoven se zkusí aspoň hlavní složka Steamu.
    }
    return [...new Set(libraries)];
  }

  private async steamName(appId: number): Promise<string | null> {
    const cached = this.steamNames.get(appId);
    if (cached) return cached;

    const libraries = await this.steamLibraries();
    if (libraries.length === 0) return null;
    for (const lib of libraries) {
      const acf = join(lib, 'steamapps', `appmanifest_${appId}.acf`);
      if (!existsSync(acf)) continue;
      try {
        const name = parseAcfName(readFileSync(acf, 'utf8'));
        if (name) {
          this.steamNames.set(appId, name);
          return name;
        }
      } catch {
        // Poškozený manifest - zkusí se další knihovna.
      }
    }
    return null;
  }

  private async isMinecraftRunning(): Promise<boolean> {
    if (this.minecraftCheck && Date.now() - this.minecraftCheck.at < 60000) return this.minecraftCheck.result;
    let result = false;
    if (process.platform === 'win32') {
      const out = await run('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='javaw.exe' or Name='java.exe'\" | Select-Object -ExpandProperty CommandLine",
      ], 15000);
      result = isMinecraftCommandLine(out);
      this.minecraftCmdline = result ? out : '';
    } else {
      const out = await run('ps', ['-eo', 'args=']);
      result = isMinecraftCommandLine(out);
      this.minecraftCmdline = result ? out : '';
    }
    this.minecraftCheck = { at: Date.now(), result };
    return result;
  }

  /** Příkazová řádka Minecraftu, když běží (jinak prázdné). */
  minecraftCommandLine(): string {
    return this.minecraftCmdline;
  }
}
