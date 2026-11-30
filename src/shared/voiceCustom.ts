/**
 * Vlastní hlasové povely - hráč si napíše vlastní frázi ("Kine, nahraj to",
 * "save that clip"…), vybere, co má udělat, a třikrát ji řekne.
 *
 * Model neumí přepisovat řeč, jen hledá fráze zapsané hláskami (ARPAbet).
 * Z textu se proto udělá pár možných výslovností: anglická slova ze
 * slovníku CMU (build/voice/en-lexicon.txt.gz), ostatní podle pravidel
 * české výslovnosti a hrubého anglického čtení, s různým přízvukem. Ze tří
 * nahrávek se pak nechají jen ty výslovnosti, které model v hlase hráče
 * opravdu slyší (aspoň ve 2 ze 3) - to je to "naučení". Nic se nikam
 * neposílá, nahrávky se po naučení zahodí.
 *
 * Čistá část bez Electronu (testy) - samotné hledání ve zvuku dělá
 * src/main/voiceWorker.ts.
 */
import { KINE_PRONUNCIATIONS, VOICE_COMMANDS, type VoiceCommandId } from './voice';

/** Kolik vlastních povelů jde mít. */
export const VOICE_CUSTOM_MAX = 6;
/** Nejdelší text fráze (znaky) a nejvíc slov. */
export const VOICE_CUSTOM_TEXT_MAX = 40;
export const VOICE_CUSTOM_WORDS_MAX = 5;
/** Kolikrát se fráze při učení řekne. */
export const VOICE_ENROLL_TAKES = 3;
/** Délka jedné nahrávky při učení (s). */
export const VOICE_ENROLL_SECONDS = 3;
/** Nejvíc výslovností, které se k frázi uloží. */
export const VOICE_CUSTOM_PRONS_MAX = 10;
/** Nejvíc kandidátů zkoušených při učení. */
export const VOICE_CANDIDATES_MAX = 64;
/** Nejméně hlásek - kratší fráze by se spouštěla omylem z běžné řeči. */
export const VOICE_CUSTOM_MIN_PHONES = 6;

export type VoiceCustomPhrase = {
  /** Krátké id (písmena, číslice) - v modelu jako "@u_<id>". */
  id: string;
  text: string;
  action: VoiceCommandId;
  /** Výslovnosti, které při učení model v hlase hráče slyšel. */
  prons: string[];
};

/** Hlásky, které model zná (ARPAbet s přízvukem 0/1/2). */
const VOWELS = ['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW'];
const CONSONANTS = ['B', 'CH', 'D', 'DH', 'F', 'G', 'HH', 'JH', 'K', 'L', 'M', 'N', 'NG', 'P', 'R', 'S', 'SH', 'T', 'TH', 'V', 'W', 'Y', 'Z', 'ZH'];
export const VOICE_PHONES: ReadonlySet<string> = new Set([...CONSONANTS, ...VOWELS.flatMap((v) => [`${v}0`, `${v}1`, `${v}2`])]);

function isVowel(p: string): boolean {
  return /[0-2]$/.test(p) || VOWELS.includes(p);
}

/** Text fráze: bez krajních mezer, jedna mezera mezi slovy, nejvýš 40 znaků. */
export function normalizePhraseText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, VOICE_CUSTOM_TEXT_MAX);
}

/** Slova fráze (malými písmeny, s diakritikou - čeština ji potřebuje). */
export function phraseWords(text: string): string[] {
  return normalizePhraseText(text)
    .toLowerCase()
    .split(/[^\p{L}']+/u)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean)
    .slice(0, VOICE_CUSTOM_WORDS_MAX);
}

/**
 * Česká výslovnost slova: souhlásky už hláskami ARPAbet, samohlásky jako
 * značky "v:a" (krátká), "v:a:" (dlouhá), "v:ou" (dvojhláska) - přízvuk a
 * podobu samohlásek doplní czechPhones() podle varianty. Přibližná - model
 * zná anglické hlásky, české se mapují na nejbližší (ř = R ZH, ň = N Y,
 * ch = HH); znělé souhlásky na konci slova se čtou nezněle (ulož = uloš).
 */
function czechSegments(word: string, devoiceEnd = true): string[] {
  const w = word.toLowerCase();
  const out: string[] = [];
  const soft: Record<string, string[]> = { d: ['D', 'Y'], t: ['T', 'Y'], n: ['N', 'Y'] };
  for (let i = 0; i < w.length; i++) {
    const c = w[i];
    const n = w[i + 1] ?? '';
    if (c === 'c' && n === 'h') {
      out.push('HH');
      i++;
      continue;
    }
    if (c === 'o' && n === 'u') {
      out.push('v:ou');
      i++;
      continue;
    }
    if (c === 'a' && n === 'u') {
      out.push('v:au');
      i++;
      continue;
    }
    // Samohláska + j před souhláskou / na konci = dvojhláska (nahraj, hej, ahoj).
    if ((c === 'a' || c === 'e' || c === 'o') && n === 'j' && !/[aeiouyáéíóúůýě]/.test(w[i + 2] ?? '')) {
      out.push(`v:${c}j`);
      i++;
      continue;
    }
    if (n === 'ě') {
      if (soft[c]) out.push(...soft[c]);
      else if (c === 'm') out.push('M', 'N', 'Y');
      else if ('bpvf'.includes(c)) out.push(...czechSegments(c), 'Y');
      else out.push(...czechSegments(c));
      out.push('v:e');
      i++;
      continue;
    }
    switch (c) {
      case 'a':
        out.push('v:a');
        break;
      case 'á':
        out.push('v:a:');
        break;
      case 'e':
      case 'ě':
        out.push('v:e');
        break;
      case 'é':
        out.push('v:e:');
        break;
      case 'i':
      case 'y':
        out.push('v:i');
        break;
      case 'í':
      case 'ý':
        out.push('v:i:');
        break;
      case 'o':
        out.push('v:o');
        break;
      case 'ó':
        out.push('v:o:');
        break;
      case 'u':
        out.push('v:u');
        break;
      case 'ú':
      case 'ů':
        out.push('v:u:');
        break;
      case 'b':
        out.push('B');
        break;
      case 'c':
        out.push('T', 'S');
        break;
      case 'č':
        out.push('CH');
        break;
      case 'd':
        out.push('D');
        break;
      case 'ď':
        out.push('D', 'Y');
        break;
      case 'f':
        out.push('F');
        break;
      case 'g':
        out.push('G');
        break;
      case 'h':
        out.push('HH');
        break;
      case 'j':
        out.push('Y');
        break;
      case 'k':
        out.push('K');
        break;
      case 'l':
        out.push('L');
        break;
      case 'm':
        out.push('M');
        break;
      case 'n':
        out.push(n === 'k' || n === 'g' ? 'NG' : 'N');
        break;
      case 'ň':
        out.push('N', 'Y');
        break;
      case 'p':
        out.push('P');
        break;
      case 'q':
        out.push('K');
        if (n === 'u') {
          out.push('W');
          i++;
        }
        break;
      case 'r':
        out.push('R');
        break;
      case 'ř':
        out.push('R', 'ZH');
        break;
      case 's':
        out.push('S');
        break;
      case 'š':
        out.push('SH');
        break;
      case 't':
        out.push('T');
        break;
      case 'ť':
        out.push('T', 'Y');
        break;
      case 'v':
      case 'w':
        out.push('V');
        break;
      case 'x':
        out.push('K', 'S');
        break;
      case 'z':
        out.push('Z');
        break;
      case 'ž':
        out.push('ZH');
        break;
      default:
        // Jiná písmena (ä, ö, ñ…) - bez hlásky; slovo bez ničeho se zahodí.
        break;
    }
  }
  // Zdvojená souhláska se čte jednou ("pp" ve slangu).
  const segs = out.filter((p, i) => i === 0 || p !== out[i - 1] || p.startsWith('v:'));
  // Znělá souhláska na konci slova se čte nezněle (ulož -> uloš, hrad -> hrat).
  const devoice: Record<string, string> = { B: 'P', D: 'T', G: 'K', V: 'F', Z: 'S', ZH: 'SH' };
  let last = segs.length - 1;
  if (segs[last] === 'Y' && segs[last - 1] === 'D') last--;
  if (devoiceEnd && last >= 0 && devoice[segs[last]]) segs[last] = devoice[segs[last]];
  return segs;
}

/**
 * Jak se české samohlásky přepíšou (model zná jen anglické):
 * - 'reduced' = přízvuk na první slabice, ostatní krátké oslabené jako
 *   v angličtině (a/o/u = AH0, e/i = IH0), dlouhé plné. Na hlasech to
 *   vycházelo nejlíp ("to bylo dobrý" = T AH0 B IH1 L AH0 D AA1 B R IY1).
 * - 'full' = všechny plné s přízvukem (o = OW).
 * - 'last' = přízvuk na poslední slabice (jak to čte Angličan).
 * - 'ao' = všechny plné, o = AO; 'last-ao' = přízvuk na konci, o = AO.
 */
export type CzechVariant = 'reduced' | 'full' | 'last' | 'ao' | 'last-ao';
export function czechPhones(word: string, variant: CzechVariant = 'reduced'): string[] {
  const segs = czechSegments(word);
  const vowelIdx = segs.map((p, i) => (p.startsWith('v:') ? i : -1)).filter((i) => i >= 0);
  const stressed = variant === 'last' || variant === 'last-ao' ? vowelIdx[vowelIdx.length - 1] : vowelIdx[0];
  const full: Record<string, string> = { a: 'AA', e: 'EH', i: 'IH', o: variant === 'ao' || variant === 'last-ao' ? 'AO' : 'OW', u: 'UH', 'a:': 'AA', 'e:': 'EH', 'i:': 'IY', 'o:': 'OW', 'u:': 'UW', ou: 'OW', au: 'AW', aj: 'AY', ej: 'EY', oj: 'OY' };
  const reduced: Record<string, string> = { a: 'AH', o: 'AH', u: 'AH', e: 'IH', i: 'IH' };
  return segs.map((p, i) => {
    if (!p.startsWith('v:')) return p;
    const v = p.slice(2);
    const longOrDiphthong = v.endsWith(':') || v.length === 2;
    if (variant === 'full' || variant === 'ao' || i === stressed || longOrDiphthong) return `${full[v]}1`;
    return `${reduced[v] ?? full[v]}0`;
  });
}



/**
 * Hrubé anglické čtení slova mimo slovník (slang, jména): skupiny písmen
 * jako v angličtině ("ee" = IY, "th" = TH, "y" na začátku = Y…), zbytek
 * jako česky. Jen jako další kandidát - co z toho platí, ukáže nahrávka.
 */
export function englishGuessPhones(word: string): string[] {
  const w = word.toLowerCase();
  // Jen slova bez diakritiky - "dobrý" anglicky číst nemá smysl.
  if (!/^[a-z']+$/.test(w)) return [];
  const rules: [RegExp, string[]][] = [
    [/^tch/, ['CH']],
    [/^ee/, ['IY']],
    [/^ea/, ['IY']],
    [/^oo/, ['UW']],
    [/^ou/, ['AW']],
    [/^ow/, ['OW']],
    [/^ai/, ['EY']],
    [/^ay/, ['EY']],
    [/^oy/, ['OY']],
    [/^oi/, ['OY']],
    [/^igh/, ['AY']],
    [/^th/, ['TH']],
    [/^sh/, ['SH']],
    [/^ch/, ['CH']],
    [/^ph/, ['F']],
    [/^wh/, ['W']],
    [/^ck/, ['K']],
    [/^ng/, ['NG']],
    [/^qu/, ['K', 'W']],
    [/^c(?=[eiy])/, ['S']],
    [/^g(?=[eiy])/, ['JH']],
    [/^a/, ['AE']],
    [/^e/, ['EH']],
    [/^i/, ['IH']],
    [/^o/, ['AA']],
    [/^u/, ['AH']],
    [/^c/, ['K']],
    [/^j/, ['JH']],
    [/^w/, ['W']],
    [/^x/, ['K', 'S']],
    [/^h/, ['HH']],
  ];
  const out: string[] = [];
  let rest = w;
  while (rest.length > 0) {
    if (rest[0] === "'") {
      rest = rest.slice(1);
      continue;
    }
    // "y" na začátku slova (nebo před samohláskou) je souhláska, jinde samohláska.
    if (rest[0] === 'y') {
      const consonant = out.length === 0 || /^y[aeiou]/.test(rest);
      out.push(consonant ? 'Y' : rest.length === 1 ? 'IY' : 'IH');
      rest = rest.slice(1);
      continue;
    }
    // Koncové němé "e" ("make", "hype").
    if (rest === 'e' && out.length > 1) break;
    const rule = rules.find(([re]) => re.test(rest));
    if (rule) {
      out.push(...rule[1]);
      rest = rest.replace(rule[0], '');
      continue;
    }
    out.push(...czechSegments(rest[0], false).filter((p) => !p.startsWith('v:')));
    rest = rest.slice(1);
  }
  return out.filter((p, i) => i === 0 || p !== out[i - 1] || isVowel(p));
}

/** Přízvuk: `first` = první samohláska 1, ostatní 0 (čeština); `all` = všechny 1. */
function stress(phones: string[], mode: 'first' | 'all'): string[] {
  let seen = false;
  return phones.map((p) => {
    if (!VOWELS.includes(p)) return p;
    const s = mode === 'all' || !seen ? '1' : '0';
    seen = true;
    return `${p}${s}`;
  });
}

/** Výslovnost je použitelná: jen hlásky, které model zná. */
export function isValidPron(pron: string): boolean {
  const phones = pron.trim().split(/\s+/);
  return phones.length > 0 && phones.length <= 40 && phones.every((p) => VOICE_PHONES.has(p));
}

/** Slovník: slovo -> výslovnosti (ze slovníku CMU); undefined = slovo nezná. */
export type VoiceLexicon = (word: string) => readonly string[] | undefined;

/** Řádky slovníku ("WORD  PH ON ES", alternativy "WORD(2)") -> mapa slov s nejvýš dvěma výslovnostmi. */
export function parseLexicon(text: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const line of text.split('\n')) {
    const m = /^([^\s(]+)(?:\(\d+\))?\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    const word = m[1].toLowerCase();
    const pron = m[2].trim().replace(/\s+/g, ' ');
    if (!isValidPron(pron)) continue;
    const list = map.get(word);
    if (!list) map.set(word, [pron]);
    else if (list.length < 2 && !list.includes(pron)) list.push(pron);
  }
  return map;
}

/**
 * Možné výslovnosti jednoho slova, od nejpravděpodobnější: ze slovníku,
 * česky (oba přízvuky), anglický odhad. "Kine" má svoje výslovnosti
 * (stejné jako u vestavěných povelů).
 */
export function wordOptions(word: string, lexicon: VoiceLexicon | null): string[] {
  if (word === 'kine' || word === 'kajn' || word === 'kajne') return [...KINE_PRONUNCIATIONS];
  const out: string[] = [];
  const add = (phones: string[]) => {
    const pron = phones.join(' ');
    if (phones.length > 0 && isValidPron(pron) && !out.includes(pron)) out.push(pron);
  };
  for (const p of lexicon?.(word) ?? []) add(p.split(' '));
  add(czechPhones(word, 'reduced'));
  add(czechPhones(word, 'full'));
  add(czechPhones(word, 'last'));
  add(czechPhones(word, 'ao'));
  add(czechPhones(word, 'last-ao'));
  const en = englishGuessPhones(word);
  if (en.length > 0) add(stress(en, 'first'));
  return out.slice(0, 7);
}

/**
 * Kandidáti na výslovnost celé fráze (nejvýš 64): všechna spojení
 * možností slov, seřazená od nejpravděpodobnějších (součet pořadí
 * možností), bez opakování.
 */
export function phraseCandidates(text: string, lexicon: VoiceLexicon | null, max = VOICE_CANDIDATES_MAX): string[] {
  const words = phraseWords(text);
  const options = words.map((w) => wordOptions(w, lexicon)).filter((o) => o.length > 0);
  if (options.length === 0) return [];
  let combos: { pron: string[]; rank: number }[] = [{ pron: [], rank: 0 }];
  for (const opts of options) {
    const next: { pron: string[]; rank: number }[] = [];
    for (const c of combos) opts.forEach((o, i) => next.push({ pron: [...c.pron, o], rank: c.rank + i }));
    // Průběžně ořezat (5 slov × 5 možností = 3125 spojení - stačí nejlepší).
    next.sort((a, b) => a.rank - b.rank);
    combos = next.slice(0, 512);
  }
  const out: string[] = [];
  for (const c of combos) {
    const pron = c.pron.join(' ');
    if (!out.includes(pron)) out.push(pron);
    if (out.length >= max) break;
  }
  return out;
}

/** Počet hlásek (nejkratší kandidát) - na kontrolu, jestli fráze není moc krátká. */
export function phonesCount(pron: string): number {
  return pron.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Výsledek učení: které kandidáty model v nahrávkách slyšel. `hits[i]` =
 * indexy kandidátů zachycené v i-té nahrávce. Nechají se ty, co zazněly
 * aspoň ve 2 ze 3 nahrávek (při 1-2 nahrávkách ve všech), nejčastější
 * první. 'weak' = slyšel jen jednou - uloží se, ale okno poradí zkusit znovu.
 */
export function pickEnrolled(candidates: readonly string[], hits: readonly (readonly number[])[]): { prons: string[]; quality: 'ok' | 'weak' | 'fail'; takesHeard: number } {
  const takes = hits.length;
  const count = new Map<number, number>();
  for (const take of hits) for (const i of new Set(take)) if (i >= 0 && i < candidates.length) count.set(i, (count.get(i) ?? 0) + 1);
  const takesHeard = hits.filter((t) => t.length > 0).length;
  const need = takes >= 3 ? 2 : Math.max(1, takes);
  const ranked = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const strong = ranked.filter(([, n]) => n >= need).map(([i]) => candidates[i]);
  if (strong.length > 0) return { prons: strong.slice(0, VOICE_CUSTOM_PRONS_MAX), quality: 'ok', takesHeard };
  const weak = ranked.map(([i]) => candidates[i]);
  if (weak.length > 0) return { prons: weak.slice(0, Math.min(4, VOICE_CUSTOM_PRONS_MAX)), quality: 'weak', takesHeard };
  return { prons: [], quality: 'fail', takesHeard };
}

/** Jméno klíčového slova v modelu pro vlastní povel. */
export function customKeywordName(id: string): string {
  return `u_${id}`;
}

/**
 * Řádky pro model z vlastních povelů a mapa jméno -> povel (model vrátí
 * jméno, appka podle něj ví, co udělat).
 */
export function customKeywordLines(phrases: readonly VoiceCustomPhrase[]): { lines: string[]; aliases: Record<string, VoiceCommandId> } {
  const lines: string[] = [];
  const aliases: Record<string, VoiceCommandId> = {};
  for (const p of phrases) {
    const name = customKeywordName(p.id);
    aliases[name] = p.action;
    for (const pron of p.prons) if (isValidPron(pron)) lines.push(`${pron} @${name}`);
  }
  return { lines, aliases };
}

/** Nové id vlastního povelu (krátké, neopakuje se v seznamu). */
export function newCustomId(existing: readonly { id: string }[]): string {
  for (let n = 1; n < 1000; n++) {
    const id = `p${n}`;
    if (!existing.some((e) => e.id === id)) return id;
  }
  return `p${Date.now().toString(36)}`;
}

/** Srovná seznam vlastních povelů z nastavení (rozbité položky pryč, nejvýš 6). */
export function sanitizeVoiceCustom(raw: unknown): VoiceCustomPhrase[] {
  if (!Array.isArray(raw)) return [];
  const out: VoiceCustomPhrase[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' && /^[a-z0-9]{1,12}$/i.test(r.id) ? r.id : null;
    const text = normalizePhraseText(r.text);
    const action = (VOICE_COMMANDS as readonly unknown[]).includes(r.action) ? (r.action as VoiceCommandId) : null;
    const prons = Array.isArray(r.prons) ? [...new Set(r.prons.filter((p): p is string => typeof p === 'string' && isValidPron(p)).map((p) => p.trim().replace(/\s+/g, ' ')))].slice(0, VOICE_CUSTOM_PRONS_MAX) : [];
    if (!id || !text || !action || prons.length === 0 || out.some((o) => o.id === id)) continue;
    out.push({ id, text, action, prons });
    if (out.length >= VOICE_CUSTOM_MAX) break;
  }
  return out;
}
