/**
 * Přímé nahrávání obrazu (0.42.0): obraz nesnímá Chromium, ale samostatný ffmpeg - Windows Graphics
 * Capture, zmenšení a kodér grafiky, obraz celou dobu zůstává v grafice.
 *
 * Proč: změřeno na notebooku se dvěma grafikami (obrazovku kreslí Intel, hru NVIDIA, 1440p,
 * Cyberpunk 2077): bez nahrávání ~178 FPS, tahle cesta ~176, Chromium ~139 a nejhorší 1 % snímků
 * spadlo ze 150 na 45. Na stolním Radeonu to vyšlo opačně (ffmpeg ~63, Chromium ~112), proto se
 * cesta vybírá podle počítače a nikdy naslepo - nejdřív musí projít zkouška.
 *
 * Čistá logika (rozhodnutí a argumenty) - test tests/nativeVideo.test.mjs. Procesy: main/nativeVideo.ts.
 */
import type { Settings } from './types';

export const VIDEO_ENGINES = ['auto', 'classic', 'direct'] as const;
export type VideoEngine = (typeof VIDEO_ENGINES)[number];

export type GpuVendor = 'intel' | 'nvidia' | 'amd';
export const PCI_VENDOR: Record<GpuVendor, number> = { intel: 0x8086, nvidia: 0x10de, amd: 0x1002 };

/** Výrobci grafik z app.getGPUInfo (pořadí jako od Chromia, každý jednou). */
export function gpuVendors(info: unknown): GpuVendor[] {
  const devices = (info as { gpuDevice?: { vendorId?: number }[] } | null)?.gpuDevice;
  if (!Array.isArray(devices)) return [];
  const out: GpuVendor[] = [];
  for (const d of devices) {
    const found = (Object.keys(PCI_VENDOR) as GpuVendor[]).find((v) => PCI_VENDOR[v] === d?.vendorId);
    if (found && !out.includes(found)) out.push(found);
  }
  return out;
}

/** Kterou grafikou zkusit nahrávat: na notebooku Intel (kreslí obrazovku), jinak tou, která tam je. */
export function engineVendor(vendors: readonly GpuVendor[]): GpuVendor | null {
  return vendors.includes('intel') ? 'intel' : vendors[0] ?? null;
}

/**
 * Má se přímé nahrávání vůbec zkoušet? Automaticky jen na počítači s Intelem A další grafikou - tam je
 * změřené, že pomáhá. Že obrazovku opravdu kreslí Intel, ověří až zkouška (`displayProbe`).
 */
export function wantsNative(engine: VideoEngine, vendors: readonly GpuVendor[]): boolean {
  if (engine === 'classic' || vendors.length === 0) return false;
  if (engine === 'direct') return true;
  return vendors.includes('intel') && vendors.length > 1;
}

/** Proč se teď přímo nahrávat nedá (null = dá). Tyhle věci umí jen snímání přes Chromium. */
export type NativeBlock = 'camera' | 'window' | 'display' | 'live' | 'codec';
export function nativeBlock(s: Pick<Settings, 'clipCamera' | 'clipCameraSeparate' | 'captureWindow' | 'codec'>, now: { primaryDisplay: boolean; live: boolean }): NativeBlock | null {
  if (now.live) return 'live';
  if (s.captureWindow) return 'window';
  if (!now.primaryDisplay) return 'display';
  if (s.clipCamera && !s.clipCameraSeparate) return 'camera';
  if (s.codec === 'vp8' || s.codec === 'vp9') return 'codec';
  return null;
}

/** Rozměr nahrávky: výška podle nastavení (nikdy nezvětšovat), poměr stran obrazovky, sudá čísla. */
export function nativeSize(screen: { width: number; height: number }, maxHeight: number): { width: number; height: number } {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const h = maxHeight > 0 ? Math.min(maxHeight, screen.height) : screen.height;
  return { width: even((screen.width * h) / Math.max(1, screen.height)), height: even(h) };
}

export type NativeInput = {
  vendor: GpuVendor;
  size: { width: number; height: number };
  fps: number;
  mbps: number;
  /** Kolikátý monitor v pořadí Windows (KineHelper PrimaryMonitor). Bez něj gfxcapture nenahraje nic. */
  monitor: number;
  /** Kdo obraz zmenšuje: snímání samo, nebo až videoprocesor Intelu (když to první nejde). */
  scaler?: NativeScaler;
  /** Intel: kódovat pevným obvodem (VDENC) místo výpočetních jednotek grafiky - méně práce pro grafiku. Jen když projde zkouška. */
  lowPower?: boolean;
};
export const NATIVE_SCALERS = ['capture', 'vpp'] as const;
export type NativeScaler = (typeof NATIVE_SCALERS)[number];
export type NativeMode = { scaler: NativeScaler; lowPower: boolean };
/** V jakém pořadí se zkouší, co na počítači jde (od nejúspornějšího). */
export function nativeModes(vendor: GpuVendor): NativeMode[] {
  if (vendor !== 'intel') return [{ scaler: 'capture', lowPower: false }];
  return [true, false].flatMap((lowPower) => NATIVE_SCALERS.map((scaler) => ({ scaler, lowPower })));
}

/**
 * U prvního snímku ffmpeg vypíše hodiny počítače (µs od epochy, na chybový výstup - parseFirstFrame):
 * zvuk ze snímací stránky pak na obraz sedne bez odhadování, jak dlouho se ffmpeg rozbíhal.
 */
const CLOCK = "setpts='if(eq(N,0),print(RTCTIME,16),0)*0+PTS-STARTPTS'";

/** Kdy vznikl první snímek (ms od epochy), z řádku chybového výstupu; null = tenhle řádek to není. */
export function parseFirstFrame(line: string): number | null {
  const m = /(?:^|\s)(\d{16})\.\d+\s*$/.exec(line);
  return m ? Number(m[1]) / 1000 : null;
}

/** Klíčový snímek co 2 s (od předchozího - při stojícím obraze snímky nechodí pravidelně). */
const keyframes = (fps: number) => ['-g', String(fps * 4), '-force_key_frames', 'expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+2))'];

/** Zdroj obrazu a příprava pro kodér dané grafiky. */
function graph(i: NativeInput): string {
  const vpp = i.scaler === 'vpp' && i.vendor === 'intel';
  const size = vpp ? '' : `:width=${i.size.width}:height=${i.size.height}:resize_mode=scale_aspect`;
  const grab = `gfxcapture=monitor_idx=${i.monitor}:max_framerate=${i.fps}${size}:capture_cursor=1:display_border=0`;
  const toEncoder: Record<GpuVendor, string> = { intel: `,hwmap=derive_device=qsv,format=qsv${vpp ? `,vpp_qsv=w=${i.size.width}:h=${i.size.height}:format=nv12` : ''}`, nvidia: '', amd: ',vpp_amf=format=nv12' };
  return `${grab},${CLOCK}${toEncoder[i.vendor]}`;
}

function encoder(i: NativeInput): string[] {
  const rate = ['-b:v', `${i.mbps}M`, '-maxrate', `${Math.round(i.mbps * 1.5)}M`, '-bufsize', `${i.mbps * 2}M`, '-bf', '0'];
  if (i.vendor === 'intel') return ['-c:v', 'h264_qsv', '-preset', 'veryfast', ...(i.lowPower ? ['-low_power', '1'] : []), '-forced_idr', '1', '-async_depth', '4', ...rate, ...keyframes(i.fps)];
  if (i.vendor === 'nvidia') return ['-c:v', 'h264_nvenc', '-preset', 'p1', '-forced-idr', '1', ...rate, ...keyframes(i.fps)];
  return ['-c:v', 'h264_amf', '-quality', 'speed', '-forced_idr', '1', ...rate, ...keyframes(i.fps)];
}

const device = (vendor: GpuVendor) => ['-init_hw_device', `d3d11va=dx:,vendor_id=0x${PCI_VENDOR[vendor].toString(16)}`, '-filter_hw_device', 'dx'];

/** Kreslí tahle grafika nějakou obrazovku? Snímání plochy (ddagrab) jde jen na grafice, ke které obrazovka patří. */
export function displayProbe(vendor: GpuVendor): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', ...device(vendor), '-filter_complex', 'ddagrab=framerate=30[v]', '-map', '[v]', '-frames:v', '5', '-f', 'null', '-'];
}

/** Zkouška celé cesty: jeden snímek do souboru (na stojící ploše další snímky nechodí). */
export function encodeProbe(i: NativeInput, output: string): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...device(i.vendor), '-filter_complex', `${graph(i)}[v]`, '-map', '[v]', '-frames:v', '1', '-fps_mode', 'passthrough', ...encoder(i), '-f', 'matroska', output];
}

/** Kousky zásobníku: stejné jako od Chromia (2 s, matroska, seznam CSV). */
export function segmentArgs(csv: string, pattern: string, seconds: number): string[] {
  return [
    '-f', 'segment', '-segment_time', String(seconds), '-segment_format', 'matroska', '-reset_timestamps', '1',
    '-segment_list', csv, '-segment_list_type', 'csv', '-segment_list_flags', 'live', pattern,
  ];
}

/** Ostré nahrávání. Vstup zůstává otevřený - 'q' ho ukončí a dopíše poslední kousek. */
export function recordArgs(i: NativeInput, segments: string[]): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-stats_period', '0.1', ...device(i.vendor), '-filter_complex', `${graph(i)}[v]`, '-map', '[v]', '-fps_mode', 'passthrough', ...encoder(i), ...segments];
}

/** Zkušební obraz místo grafiky (testy na Linuxu): stejné časy, stejné kousky, kóduje procesor. */
export function testRecordArgs(i: NativeInput, segments: string[]): string[] {
  const picture = `testsrc2=size=${i.size.width}x${i.size.height}:rate=${Math.min(30, i.fps)},realtime,${CLOCK},format=yuv420p[v]`;
  return ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-stats_period', '0.1', '-filter_complex', picture, '-map', '[v]', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-b:v', '4M', '-bf', '0', ...keyframes(i.fps), ...segments];
}
