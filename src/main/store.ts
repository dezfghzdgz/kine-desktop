/**
 * Verze z Microsoft Store (balíček MSIX/AppX).
 *
 * Electron nastaví process.windowsStore, když appka běží jako balíček ze
 * Store. Pak platí jiná pravidla: aktualizace dělá Store (vlastní
 * aktualizace i vynucená instalace nové verze se vypnou), zástupce v nabídce
 * Start vytváří Windows a odkazy kine:// zaregistruje balíček sám
 * (protocols v electron-builderu -> AppxManifest). Spouštění se systémem
 * přes setLoginItemSettings v balíčku nefunguje, proto se v nastavení skryje.
 */
export const IS_STORE = process.platform === 'win32' && Boolean((process as NodeJS.Process & { windowsStore?: boolean }).windowsStore);

/** Application Id v balíčku (scripts/publish-config.mjs -> appx.applicationId). */
const STORE_APP_IDS: Record<string, string> = { clipper: 'KineClipper', full: 'Kine' };

/**
 * "shell:AppsFolder\<PackageFamilyName>!<AppId>" pro zástupce na ploše, z cesty k .exe
 * v balíčku: ...\WindowsApps\<Name>_<Version>_<Arch>_<ResourceId>_<PublisherId>\app.exe
 * -> PFN = <Name>_<PublisherId>. Null, když cesta takhle nevypadá.
 */
export function storeAppsFolderTarget(execPath: string, variant: string): string | null {
  const appId = STORE_APP_IDS[variant];
  if (!appId) return null;
  const parts = execPath.split(/[\\/]/);
  const i = parts.findIndex((p) => p.toLowerCase() === 'windowsapps');
  const folder = i >= 0 ? parts[i + 1] : undefined;
  const m = folder?.match(/^([^_]+)_[^_]+_[^_]*_[^_]*_([a-z0-9]+)$/i);
  return m ? `shell:AppsFolder\\${m[1]}_${m[2]}!${appId}` : null;
}
