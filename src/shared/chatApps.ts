/**
 * Hlasové chaty, jejichž zvuk Kine nahraje i z jiného výstupu než výchozího
 * (Discord na sluchátkách, hra na reproduktorech; Discord spuštěný dřív, než
 * hráč přepnul výstup ve Windows - Discord pak hraje dál do starého zařízení).
 *
 * Stejný seznam má pomocník (src/helper/KineLoopback.cs, ChatApps.Names) -
 * tady jen podle něj appka pozná, jestli má pomocníka vůbec pouštět.
 */
export const CHAT_APP_NAMES: readonly string[] = [
  'discord',
  'discordptb',
  'discordcanary',
  'discorddevelopment',
  'teamspeak',
  'ts3client_win64',
  'ts3client_win32',
  'mumble',
  'skype',
  'ms-teams',
  'teams',
  'guilded',
  'zoom',
  'whatsapp',
  'telegram',
  'signal',
  'element',
  'revolt',
];

/** "Discord.exe" / "discord" -> je to hlasový chat? */
export function isChatApp(exe: string): boolean {
  const name = String(exe ?? '').trim().toLowerCase().replace(/\.exe$/, '');
  return CHAT_APP_NAMES.includes(name);
}

/** Běží (podle seznamu procesů) nějaký hlasový chat? */
export function chatAppRunning(processes: Iterable<string>): boolean {
  for (const p of processes) if (isChatApp(p)) return true;
  return false;
}

/**
 * Pouštět pomocníka pro chat? Jen když hráč nahrává zvuk hry přes výchozí
 * výstup (s vlastním vstupním zařízením - Voicemeeter, VB-Cable - si zvuk
 * skládá sám) a chat běží nebo se to zatím neví (null = seznam procesů ještě
 * nepřišel; pomocník pak sám hlásí "nic").
 */
export function wantChatAudio(settings: { chatAudio: boolean; systemAudio: boolean; systemAudioDevice: string }, running: boolean | null): boolean {
  return !!settings.chatAudio && !!settings.systemAudio && !settings.systemAudioDevice && running !== false;
}
