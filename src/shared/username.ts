/**
 * Přezdívka na Kine (veřejné @jméno) - stejná pravidla jako web
 * (Kine: lib/username.ts a databáze supabase-migration-username-rules.sql).
 * Skutečnou stráží je databáze; tady jen srozumitelná hláška hned v okně.
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._]*[a-zA-Z0-9]$/;
const DOUBLE_SEPARATOR = /[._]{2}/;
const RESERVED = new Set([
  'admin', 'administrator', 'root', 'system', 'sysadmin',
  'kine', 'kineapp', 'kineofficial', 'official', 'staff', 'team',
  'support', 'help', 'helpdesk', 'moderator', 'moderators', 'mod', 'mods',
  'security', 'billing', 'payments', 'legal', 'privacy', 'terms',
  'api', 'www', 'app', 'cdn', 'static', 'assets',
  'me', 'you', 'null', 'undefined', 'anonymous', 'deleted',
  'everyone', 'here', 'all',
]);

export type UsernameProblem = 'usernameTooShort' | 'usernameTooLong' | 'usernameBadCharacters' | 'usernameReserved';

/** Problém s přezdívkou (klíč překladu), nebo null. */
export function validateUsername(raw: string): UsernameProblem | null {
  const name = String(raw ?? '').trim();
  if (name.length < USERNAME_MIN) return 'usernameTooShort';
  if (name.length > USERNAME_MAX) return 'usernameTooLong';
  if (!USERNAME_PATTERN.test(name) || DOUBLE_SEPARATOR.test(name)) return 'usernameBadCharacters';
  if (RESERVED.has(name.toLowerCase())) return 'usernameReserved';
  return null;
}

/** Náhradní jméno z id účtu, když si hráč žádné nevybral (stejně jako web - nikdy kus e-mailu). */
export function generatedUsername(userId: string): string {
  return `user_${String(userId ?? '').replace(/[^a-f0-9]/gi, '').slice(0, 8).toLowerCase() || 'kine'}`;
}

/** Je to náhradní jméno (user_xxxxxxxx), ne vybraná přezdívka? */
export function isGeneratedUsername(name: string | null | undefined): boolean {
  return /^user_(?:[a-f0-9]{1,8}|kine)$/i.test(String(name ?? ''));
}

/** E-mail jen napůl (okno appky bývá vidět ve vysílání): "j•••@example.com". */
export function maskEmail(email: string | null | undefined): string | null {
  const value = String(email ?? '').trim();
  const at = value.indexOf('@');
  if (at < 1) return null;
  return `${value[0]}•••${value.slice(at)}`;
}
