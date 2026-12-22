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
