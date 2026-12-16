/**
 * Otevření kamery pro klipy a vysílání na jednom místě.
 *
 * Kameru na Windows většinou smí držet jen jeden program. Když ji má zrovna jiná appka (filtrová
 * kamera jako Veil, OBS, Discord…), vybraná kamera "nejde". S pojistkou (nastavení cameraFallback,
 * základně zapnutá) se pak zkusí ostatní kamery v systému - typicky virtuální kamera té appky,
 * která skutečnou kameru drží, takže obraz v klipu zůstane (i s jejím filtrem).
 * Která kamera se má brát jako první, určuje dál výběr v nastavení (Záznam -> Kamera).
 */
let fallbackEnabled = true;

export function setCameraFallback(on: boolean): void {
  fallbackEnabled = on;
}

const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } } as const;

/** Chyby, po kterých má smysl zkusit jinou kameru (obsazená / není); zakázaný přístup ne. */
export function cameraFallbackWorthIt(e: unknown): boolean {
  const name = (e as { name?: string })?.name ?? '';
  return name === 'NotReadableError' || name === 'AbortError' || name === 'NotFoundError' || name === 'OverconstrainedError';
}

/** Pořadí náhradních kamer: všechny ostatní, jak je hlásí systém (bez té, která právě selhala). */
export function fallbackOrder(devices: { deviceId: string; kind: string }[], failedId: string): string[] {
  const out: string[] = [];
  for (const d of devices) {
    if (d.kind !== 'videoinput' || !d.deviceId || d.deviceId === 'default' || d.deviceId === failedId) continue;
    if (!out.includes(d.deviceId)) out.push(d.deviceId);
  }
  return out;
}

/** Otevře vybranou kameru ('' = výchozí); když nejde a pojistka je zapnutá, zkusí ostatní. Jinak vyhodí původní chybu. */
export async function openCamera(deviceId: string): Promise<MediaStream> {
  const open = (id: string) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(id ? { deviceId: { exact: id } } : {}), ...VIDEO } });
  try {
    return await open(deviceId);
  } catch (first) {
    if (!fallbackEnabled || !cameraFallbackWorthIt(first)) throw first;
    let devices: MediaDeviceInfo[] = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      throw first;
    }
    for (const id of fallbackOrder(devices, deviceId)) {
      try {
        return await open(id);
      } catch {
        // další kamera
      }
    }
    throw first;
  }
}
