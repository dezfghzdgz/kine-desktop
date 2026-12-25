/**
 * Hra podle toho, ODKUD běží program v popředí - čistá část (čtení disku dodá volající), s testem.
 *
 * Seznam názvů .exe nikdy nepokryje všechno. Obchody s hrami ale mají své složky a popisy
 * nainstalovaných her, takže se pozná každá hra ze Steamu, Epicu, GOG, Xboxu, EA, Ubisoftu, Riotu,
 * Battle.netu, Rockstaru, itch.io a Amazonu - i v okně a se správným názvem. Hra mimo obchody se
 * pozná podle enginu (Unity má vedle programu UnityPlayer.dll, Unreal název -Win64-Shipping.exe).
 *
 * Nic se neposílá na internet; cesta zůstává v počítači.
 */
export type GamePathDisk = {
  /** Obsah souboru, nebo null. */
  read: (file: string) => string | null;
  /** Názvy ve složce (prázdné, když nejde přečíst). */
  list: (dir: string) => string[];
  /** Složka s popisy her Epicu (Manifests). */
  epicManifests: string;
};

/** Nástroje, které se prodávají na Steamu nebo leží ve složkách her, ale hra to není. */
const TOOL_FOLDERS =
  /^(steamworks shared|steamvr|steam controller configs|steamlinuxruntime.*|proton( .*)?|wallpaper_engine|blender|obs[- ]?studio|aseprite|soundpad|borderless ?gaming|lossless scaling|3dmark.*|pcmark.*|vrmark.*|displayfusion|vtube studio|voicemod.*|fpsvr|ovr toolkit|xsoverlay|desktop ?\+|desktopplus|virtual desktop.*|crosshair ?x|krita|godot.*|rpg ?maker.*|gamemaker.*|rpg maker.*|unity( hub)?|ue_[\d.]+|unreal ?engine.*|directxredist|launcher|epic online services|ea desktop|riot client|sharex|bandicam|davinci.*|vegas pro.*|substance.*|marmoset.*|cpucores.*|process lasso|rivatuner.*|msi afterburner|fraps|streamlabs.*|playclaw.*|mirillis.*|action!)$/i;

/** Pomocné programy hry (spouštěč, hlášení pádů, anticheat) - samy hra nejsou. */
const HELPER_EXE = /launcher|crash-?_?(handler|reporter|report|pad|dump|sender)|setup|install|unins|redist|anti-?cheat|beservice|updater|patcher|bootstrap|webhelper|cefprocess|configtool|settingstool|dedicatedserver/i;

/** Kde mají obchody hry: část cesty -> hned za ní složka hry. */
const STORE_ROOTS: [marker: string, depth: number][] = [
  ['\\steamapps\\common\\', 1],
  ['\\epic games\\', 1],
  ['\\xboxgames\\', 1],
  ['\\gog galaxy\\games\\', 1],
  ['\\gog games\\', 1],
  ['\\riot games\\', 1],
  ['\\ea games\\', 1],
  ['\\origin games\\', 1],
  ['\\ubisoft game launcher\\games\\', 1],
  ['\\ubisoft\\ubisoft game launcher\\games\\', 1],
  ['\\rockstar games\\', 1],
  ['\\amazon games\\library\\', 1],
  ['\\itch\\apps\\', 1],
  ['\\games\\heroic\\', 1],
];

const clean = (name: string) => name.replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);

/** "RocketLeague" -> "Rocket League", "deep_rock-galactic" -> "deep rock galactic" (názvy složek). */
export function folderToName(folder: string): string {
  const spaced = /\s/.test(folder) ? folder : folder.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  return clean(spaced);
}

function parent(dir: string): string {
  const i = dir.lastIndexOf('\\');
  return i > 2 ? dir.slice(0, i) : '';
}

function acfField(acf: string, key: string): string {
  const m = new RegExp(`"${key}"\\s+"((?:[^"\\\\]|\\\\.)*)"`, 'i').exec(acf);
  return m ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim() : '';
}

/**
 * Název hry podle úplné cesty programu, nebo null (není to hra / nepoznáme).
 * `pretty` = název z titulku okna nebo .exe, když lepší není.
 */
export function gameNameFromPath(path: string, disk: GamePathDisk, pretty: string): string | null {
  const full = path.replace(/\//g, '\\');
  const lower = full.toLowerCase();
  const slash = full.lastIndexOf('\\');
  if (slash < 3) return null;
  const exe = lower.slice(slash + 1);
  const dir = full.slice(0, slash);
  if (HELPER_EXE.test(exe) || /^[a-z]:\\windows\\/.test(lower)) return null;

  // Epic: hra může být v jakékoli složce - ví to popisy nainstalovaných her.
  for (const file of disk.epicManifests ? disk.list(disk.epicManifests) : []) {
    if (!/\.item$/i.test(file)) continue;
    try {
      const item = JSON.parse(disk.read(`${disk.epicManifests}\\${file}`) ?? 'null') as { DisplayName?: unknown; InstallLocation?: unknown; AppCategories?: unknown } | null;
      const where = typeof item?.InstallLocation === 'string' ? item.InstallLocation.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() : '';
      if (!where || !lower.startsWith(`${where}\\`)) continue;
      if (Array.isArray(item?.AppCategories) && item.AppCategories.length > 0 && !item.AppCategories.includes('games')) return null;
      if (typeof item?.DisplayName === 'string' && item.DisplayName.trim()) return clean(item.DisplayName);
    } catch {
      // Poškozený popis - zkusí se další.
    }
  }

  for (const [marker, depth] of STORE_ROOTS) {
    const at = lower.indexOf(marker);
    if (at < 0) continue;
    const rest = full.slice(at + marker.length).split('\\');
    // Program přímo ve složce obchodu (spouštěč) není hra.
    if (rest.length <= depth) return null;
    const folder = rest[depth - 1];
    if (!folder || TOOL_FOLDERS.test(folder)) return null;
    if (marker === '\\steamapps\\common\\') {
      const apps = full.slice(0, at + '\\steamapps'.length);
      for (const file of disk.list(apps)) {
        if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
        const acf = disk.read(`${apps}\\${file}`) ?? '';
        if (acfField(acf, 'installdir').toLowerCase() !== folder.toLowerCase()) continue;
        const name = clean(acfField(acf, 'name'));
        if (name) return TOOL_FOLDERS.test(name) ? null : name;
      }
    }
    return folderToName(folder) || null;
  }

  // GOG dává do složky hry goggame-<id>.info - platí i pro vlastní složku.
  let up = dir;
  for (let i = 0; i < 4 && up; i++, up = parent(up)) {
    if (/\\(program files( \(x86\))?|programs|appdata|local|roaming|users)$/i.test(up)) break;
    const info = disk.list(up).find((f) => /^goggame-\d+\.info$/i.test(f));
    if (!info) continue;
    try {
      const name = (JSON.parse(disk.read(`${up}\\${info}`) ?? '{}') as { name?: unknown }).name;
      if (typeof name === 'string' && name.trim()) return clean(name);
    } catch {
      // Poškozený popis.
    }
  }

  // Hra mimo obchody: podle enginu.
  if (/-win(64|gdk)-shipping\.exe$/.test(exe)) return clean(pretty) || null;
  if (disk.list(dir).some((f) => f.toLowerCase() === 'unityplayer.dll') && !TOOL_FOLDERS.test(dir.slice(dir.lastIndexOf('\\') + 1))) return clean(pretty) || null;
  return null;
}
