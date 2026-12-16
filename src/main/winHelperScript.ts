/**
 * Skripty pomocníka pro Windows (PowerShell) - zvlášť bez Electronu, ať jdou
 * vyzkoušet i v testech (tests/helper.test.mjs, PowerShell 7).
 *
 *  HELPER_SCRIPT - přeloží src/helper/KineHelper.cs (Add-Type) a pustí jeho
 *    Program.Main: smyčka pak běží jako přeložený kód. Hlídání zkratek po
 *    30 ms tak skoro nic nestojí (dřív to byla smyčka v PowerShellu, který
 *    každý řádek vykládá znovu).
 *  LEGACY_HELPER_SCRIPT - původní smyčka v PowerShellu; jen záloha, kdyby
 *    se KineHelper.cs na nějakém počítači nepřeložil.
 *
 * Oba mluví stejně (řádky JSON na stdout, viz KineHelper.cs).
 */

export const HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
# Smart App Control / App Control ve Windows pousti nepodepsane skripty jen
# v omezenem rezimu (ConstrainedLanguage): Add-Type tam nejde. Rict to appce a skoncit.
$langMode = [string]$ExecutionContext.SessionState.LanguageMode
if ($langMode -ne 'FullLanguage') {
  Write-Output ('{"t":"fatal","why":"language","m":"' + $langMode + '"}')
  exit 3
}
# Cely pomocnik je v C# (KineHelper.cs): prelozi se jednou pri startu a dal bezi jako
# prelozeny kod. Na stdout pise sam (radky JSON); konci, kdyz appka zavre stdin.
try {
  $src = [System.IO.File]::ReadAllText($env:KINE_HELPER_CS, [System.Text.Encoding]::UTF8)
  Add-Type -TypeDefinition $src -Language CSharp -IgnoreWarnings -ErrorAction Stop
} catch {
  Write-Output ('{"t":"fatal","why":"addtype","m":' + (ConvertTo-Json ([string]$_)) + '}')
  exit 4
}
exit ([KineHelper.Program]::Main([string[]]@()))
`;

export const LEGACY_HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
# Smart App Control / App Control ve Windows pousti nepodepsane skripty jen
# v omezenem rezimu (ConstrainedLanguage): Add-Type tam nejde a nic nize by
# nefungovalo. Rict to appce a skoncit (jinak by kazde kolo jen hlasilo chybu).
$langMode = [string]$ExecutionContext.SessionState.LanguageMode
if ($langMode -ne 'FullLanguage') {
  Write-Output ('{"t":"fatal","why":"language","m":"' + $langMode + '"}')
  exit 3
}
# Vsechno, co se pta Windows, je v C# (zkompiluje se jednou pri startu):
# levne volani API misto Get-Process, ktery pro kazdy proces stavi objekty.
try {
Add-Type -Namespace KineWin -Name Native -ErrorAction Stop -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
[DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO info);
[DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, System.Text.StringBuilder text, int count);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageNameW(IntPtr handle, uint flags, System.Text.StringBuilder name, ref uint size);
[DllImport("psapi.dll")] public static extern bool EnumProcesses([Out] uint[] pids, uint size, out uint needed);
public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
[StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public uint cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

/* Ovladac (Xbox / XInput): xinput1_4.dll je na Windows 8+, xinput9_1_0.dll vsude jako zaloha. */
[DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] public static extern uint XInputGetState14(uint index, out XINPUT_STATE state);
[DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")] public static extern uint XInputGetState910(uint index, out XINPUT_STATE state);
[StructLayout(LayoutKind.Sequential)] public struct XINPUT_GAMEPAD { public ushort wButtons; public byte bLeftTrigger; public byte bRightTrigger; public short sThumbLX; public short sThumbLY; public short sThumbRX; public short sThumbRY; }
[StructLayout(LayoutKind.Sequential)] public struct XINPUT_STATE { public uint dwPacketNumber; public XINPUT_GAMEPAD Gamepad; }
/* -1 = jeste nevime, 1 = xinput1_4, 0 = xinput9_1_0, -2 = XInput tu neni (zadne dalsi pokusy). */
static int xinputDll = -1;
static bool[] padConnected = new bool[4];

static uint PadState(uint index, out XINPUT_STATE state) {
  if (xinputDll != 0) {
    try { uint rc = XInputGetState14(index, out state); xinputDll = 1; return rc; }
    catch (DllNotFoundException) { if (xinputDll == 1) throw; xinputDll = 0; }
    catch (EntryPointNotFoundException) { if (xinputDll == 1) throw; xinputDll = 0; }
  }
  return XInputGetState910(index, out state);
}

/* Stisknuta tlacitka na vsech pripojenych ovladacich dohromady (maska wButtons; spouste jako 0x10000 / 0x20000).
   Odpojene sloty se zkouseji jen obcas (XInput je u prazdneho slotu pomaly). -1 = XInput neni. */
public static int PadButtons(int tick) {
  if (xinputDll == -2) return -1;
  int result = 0;
  for (uint i = 0; i < 4; i++) {
    if (!padConnected[i] && (tick % 66) != 0) continue;
    XINPUT_STATE st;
    uint rc;
    try { rc = PadState(i, out st); }
    catch (Exception) { xinputDll = -2; return -1; }
    if (rc != 0) { padConnected[i] = false; continue; }
    padConnected[i] = true;
    result |= st.Gamepad.wButtons;
    if (st.Gamepad.bLeftTrigger > 100) result |= 0x10000;
    if (st.Gamepad.bRightTrigger > 100) result |= 0x20000;
  }
  return result;
}

/* Nazev programu (jen soubor, napr. "cs2.exe") - PROCESS_QUERY_LIMITED_INFORMATION staci i na procesy bezici jako spravce. */
public static string ExeName(uint pid) {
  if (pid == 0) return "";
  IntPtr h = OpenProcess(0x1000, false, pid);
  if (h == IntPtr.Zero) return "";
  try {
    System.Text.StringBuilder sb = new System.Text.StringBuilder(1024);
    uint size = 1024;
    if (!QueryFullProcessImageNameW(h, 0, sb, ref size)) return "";
    string path = sb.ToString();
    int i = path.LastIndexOfAny(new char[] { '\\', '/' });
    return i >= 0 ? path.Substring(i + 1) : path;
  } finally { CloseHandle(h); }
}
public static uint[] Pids() {
  uint[] buf = new uint[8192];
  uint needed = 0;
  if (!EnumProcesses(buf, (uint)(buf.Length * 4), out needed)) return new uint[0];
  int count = (int)(needed / 4);
  uint[] result = new uint[count];
  Array.Copy(buf, result, count);
  return result;
}
/* Procesy, ktere maji viditelne okno nahore (misto MainWindowHandle, ktery prochazi okna pro kazdy proces zvlast). */
public static uint[] WindowedPids() {
  /* Dictionary misto HashSet: HashSet je v System.Core, ktery Add-Type nemusi mit. */
  System.Collections.Generic.Dictionary<uint, bool> pids = new System.Collections.Generic.Dictionary<uint, bool>();
  EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
    if (IsWindowVisible(hWnd)) { uint p = 0; GetWindowThreadProcessId(hWnd, out p); if (p != 0) pids[p] = true; }
    return true;
  }, IntPtr.Zero);
  uint[] result = new uint[pids.Count];
  pids.Keys.CopyTo(result, 0);
  return result;
}
'@
} catch {
  # Treba Windows nepusti zkompilovanou knihovnu (Application Control) - bez ni to nejde.
  Write-Output ('{"t":"fatal","why":"addtype","m":' + (ConvertTo-Json ([string]$_)) + '}')
  exit 4
}

# Zkratky: "119;17,120" = F8 a Ctrl+F9 (virtual-key kody). Kody od 0x100000 vys
# jsou tlacitka ovladace (0x100000 + maska XInput) - viz shared/hotkeys.ts.
$chords = @()
$usePad = $false
if ($env:KINE_HOTKEYS) {
  foreach ($g in ($env:KINE_HOTKEYS -split ';')) {
    if ($g) {
      $chord = [int[]]($g -split ',')
      $chords += ,$chord
      foreach ($vk in $chord) { if ($vk -ge 0x100000) { $usePad = $true } }
    }
  }
}
$wasDown = New-Object bool[] ([Math]::Max(1, $chords.Count))
$pad = 0

# Rychla smycka jen kdyz je co hlidat - kombinace klaves, tlacitka mysi nebo
# ovladac (KINE_FAST_MS, zakladne 30 ms). Bez nich staci jedno kolo na
# hlaseni popredi (KINE_FG_MS, zakladne 1 s); seznam procesu se posila
# kazdych KINE_PROC_S sekund (zakladne 5). Casy dava nastaveni vykonu appky.
$fast = $chords.Count -gt 0
$fastMs = 30; if ($env:KINE_FAST_MS) { $fastMs = [Math]::Max(5, [int]$env:KINE_FAST_MS) }
$fgMs = 1000; if ($env:KINE_FG_MS) { $fgMs = [Math]::Max(100, [int]$env:KINE_FG_MS) }
$procS = 5; if ($env:KINE_PROC_S) { $procS = [Math]::Max(1, [int]$env:KINE_PROC_S) }
$sleepMs = $fgMs
if ($fast) { $sleepMs = $fastMs }
$fgEvery = [Math]::Max(1, [int][Math]::Round($fgMs / $sleepMs))
$procEvery = [Math]::Max(1, [int][Math]::Round(($procS * 1000) / $sleepMs))
$tick = 0
$lastPid = [uint32]0
$lastExe = ''
$names = @{}
# Posila se jen zmena (okno v popredi, seznam procesu) + obcas "pořád stejné",
# at appka vi, ze pomocnik zije - mene vystupu = mene prace pro obe strany.
$lastFgKey = ''
$lastFgAt = [DateTime]::MinValue
$lastProcKey = ''
$lastProcAt = [DateTime]::MinValue
Write-Output '{"t":"ready"}'

# Jedna klavesa se v jednom kole cte jen jednou ($hits) - prvni dotaz bit "tuknuto" smaze.
$hits = @{}
function KeyDown($vk) {
  if ($script:hits.ContainsKey($vk)) { return $script:hits[$vk] }
  $r = KeyDownRaw $vk
  $script:hits[$vk] = $r
  return $r
}
function KeyDownRaw($vk) {
  if ($vk -ge 0x100000) {
    # Tlacitko ovladace: stav se cte jednou za kolo do $pad (PadButtons); -1 = ovladac tu neni.
    $m = $vk - 0x100000
    return ($script:pad -ge 0) -and (($script:pad -band $m) -eq $m)
  }
  if ($vk -eq 0x5B) {
    return ((([KineWin.Native]::GetAsyncKeyState(0x5B)) -band 0x8001) -ne 0) -or ((([KineWin.Native]::GetAsyncKeyState(0x5C)) -band 0x8001) -ne 0)
  }
  # 0x8001: drzi se, nebo byla kratce tuknuta od minuleho dotazu (rychle tuknuti by jinak smycka minula).
  return (([KineWin.Native]::GetAsyncKeyState($vk)) -band 0x8001) -ne 0
}

while ($true) {
  try {
    if ($fast) {
      if ($usePad) { $script:pad = [KineWin.Native]::PadButtons($tick) }
      $script:hits = @{}
      $down = New-Object bool[] $chords.Count
      for ($i = 0; $i -lt $chords.Count; $i++) {
        $all = $true
        foreach ($vk in $chords[$i]) { if (-not (KeyDown $vk)) { $all = $false } }
        $down[$i] = $all
      }
      for ($i = 0; $i -lt $chords.Count; $i++) {
        if ($down[$i] -and -not $wasDown[$i]) {
          # Kdyz je stisknuta i delsi kombinace, ktera tuhle obsahuje (F8 vs Ctrl+F8), vyhrava ta delsi.
          $shadowed = $false
          for ($j = 0; $j -lt $chords.Count; $j++) {
            if ($j -ne $i -and $down[$j] -and $chords[$j].Count -gt $chords[$i].Count) {
              $subset = $true
              foreach ($vk in $chords[$i]) { if ($chords[$j] -notcontains $vk) { $subset = $false; break } }
              if ($subset) { $shadowed = $true; break }
            }
          }
          if (-not $shadowed) { Write-Output ('{"t":"hotkey","i":' + $i + '}') }
        }
        $wasDown[$i] = $down[$i]
      }
    }

    $tick++
    if ($tick % $fgEvery -eq 0) {
      $h = [KineWin.Native]::GetForegroundWindow()
      $fpid = [uint32]0
      [void][KineWin.Native]::GetWindowThreadProcessId($h, [ref]$fpid)
      # Nazev programu jen kdyz se zmenil proces v popredi - jinak z minula.
      if ($fpid -ne $lastPid) { $lastPid = $fpid; $lastExe = [KineWin.Native]::ExeName($fpid) }
      $rect = New-Object KineWin.Native+RECT
      [void][KineWin.Native]::GetWindowRect($h, [ref]$rect)
      $mi = New-Object KineWin.Native+MONITORINFO
      $mi.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($mi)
      $mon = [KineWin.Native]::MonitorFromWindow($h, 2)
      [void][KineWin.Native]::GetMonitorInfoW($mon, [ref]$mi)
      $style = [KineWin.Native]::GetWindowLong($h, -16)
      $caption = ($style -band 0x00C00000) -ne 0
      $w = $rect.Right - $rect.Left
      $hh = $rect.Bottom - $rect.Top
      $mw = $mi.rcMonitor.Right - $mi.rcMonitor.Left
      $mh = $mi.rcMonitor.Bottom - $mi.rcMonitor.Top
      $fs = ($mw -gt 0) -and ($w -ge $mw) -and ($hh -ge $mh) -and (-not $caption)
      $sb = New-Object System.Text.StringBuilder 256
      [void][KineWin.Native]::GetWindowTextW($h, $sb, 256)
      $title = $sb.ToString()
      $fgKey = "$fpid|$w|$hh|$fs|$title"
      $nowFg = [DateTime]::UtcNow
      if ($fgKey -ne $lastFgKey -or ($nowFg - $lastFgAt).TotalSeconds -ge 4) {
        $lastFgKey = $fgKey
        $lastFgAt = $nowFg
        $o = @{ t = 'fg'; pid = [int]$fpid; exe = [string]$lastExe; title = $title; w = [int]$w; h = [int]$hh; fs = [bool]$fs }
        Write-Output ($o | ConvertTo-Json -Compress)
      }
    }
    if ($tick % $procEvery -eq 1) {
      # Bezici programy + ty s oknem + hra podle Steamu - jednou za ~5 s, vsechno
      # z API (zadny tasklist ani Get-Process). Nazvy se pamatuji podle PID.
      $pids = [KineWin.Native]::Pids()
      $seen = @{}
      $exes = New-Object System.Collections.Generic.HashSet[string]
      foreach ($p in $pids) {
        $seen[$p] = $true
        if (-not $names.ContainsKey($p)) { $names[$p] = [KineWin.Native]::ExeName($p) }
        $n = $names[$p]
        if ($n) { [void]$exes.Add($n.ToLowerInvariant()) }
      }
      foreach ($k in @($names.Keys)) { if (-not $seen.ContainsKey($k)) { $names.Remove($k) } }
      $win = New-Object System.Collections.Generic.HashSet[string]
      foreach ($p in [KineWin.Native]::WindowedPids()) {
        $n = $names[$p]
        if (-not $n) { $n = [KineWin.Native]::ExeName($p) }
        if ($n) { [void]$win.Add($n.ToLowerInvariant()) }
      }
      $steam = 0
      try { $steam = [int](Get-ItemProperty -Path 'HKCU:\Software\Valve\Steam' -Name RunningAppID -ErrorAction Stop).RunningAppID } catch {}
      $exeArr = [string[]]@($exes)
      $winArr = [string[]]@($win)
      [Array]::Sort($exeArr)
      [Array]::Sort($winArr)
      $procKey = [string]::Join(',', $exeArr) + '|' + [string]::Join(',', $winArr) + '|' + $steam
      $nowProc = [DateTime]::UtcNow
      if ($procKey -ne $lastProcKey -or ($nowProc - $lastProcAt).TotalSeconds -ge 9) {
        $lastProcKey = $procKey
        $lastProcAt = $nowProc
        $o = @{ t = 'procs'; exes = $exeArr; win = $winArr; steam = $steam }
        Write-Output ($o | ConvertTo-Json -Compress)
      }
    }
  } catch {
    Write-Output ('{"t":"err","m":' + (ConvertTo-Json ([string]$_)) + '}')
  }
  Start-Sleep -Milliseconds $sleepMs
}
`;

/**
 * Zkratky pro pomocníka do prostředí: KINE_HOTKEYS ("119;17,120") a ke každé
 * klávesy, které při ní nesmí být stisknuté - KINE_HOTKEY_BLOCK (";18,91"),
 * skupiny na stejných místech. Čisté - má test.
 */
export function hotkeyEnv(chords: number[][], blocked: number[][] = []): { KINE_HOTKEYS: string; KINE_HOTKEY_BLOCK: string } {
  return {
    KINE_HOTKEYS: chords.map((c) => c.join(',')).join(';'),
    KINE_HOTKEY_BLOCK: chords.some((_, i) => (blocked[i]?.length ?? 0) > 0) ? chords.map((_, i) => (blocked[i] ?? []).join(',')).join(';') : '',
  };
}
