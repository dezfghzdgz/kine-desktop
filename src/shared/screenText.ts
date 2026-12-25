/**
 * Přesné momenty z her, které nic nehlásí: přečte se, co hra SAMA napíše do obrazu ("ELIMINATED",
 * "Victory Royale", "Hole in one", "PROHRA KOLA"…). Funguje v jakékoli hře, nic se nečte za hraní -
 * až při AI sestřihu z hotového klipu (main/screenReader.ts). Tady je čistá část s testem: ze slov
 * z rozpoznávání textu (TSV Tesseractu) události a velké nápisy.
 */
import type { ClipEvent } from './aiEvents';

export const SCREEN_FPS = 1.5;
/** Výřez obrazu, který se čte (podíly): bez krajů, kde bývá seznam zabití ostatních, mapa a chat. */
export const SCREEN_CROP = { x: 0.14, y: 0.02, w: 0.72, h: 0.8 } as const;
export const SCREEN_W = 960;
/** Nejdelší klip, ze kterého se čte (delší nahrávky jen kolem hlasitých míst - vybírá volající). */
export const SCREEN_MAX_FRAMES = 240;

export type ScreenLine = { text: string; /** Výška písma jako podíl výšky celého obrazu. */ h: number };
export type ScreenFrame = { t: number; lines: ScreenLine[] };
export type ScreenRead = { events: ClipEvent[]; banners: { t: number; text: string }[] };

export const normalizeScreen = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[łŁ]/g, 'L')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Řádky textu z TSV výstupu Tesseractu (úroveň 5 = slovo). `frameH` = výška CELÉHO obrazu v bodech čteného obrázku. */
export function parseTsv(tsv: string, frameH: number): ScreenLine[] {
  const rows = new Map<string, { words: string[]; heights: number[] }>();
  for (const line of tsv.split('\n')) {
    const c = line.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const word = c.slice(11).join(' ').trim();
    if (Number(c[10]) < 60 || !/[\p{L}\d]/u.test(word)) continue;
    const key = `${c[2]}.${c[3]}.${c[4]}`;
    const row = rows.get(key) ?? { words: [], heights: [] };
    row.words.push(word);
    if (/\p{L}{2}/u.test(word)) row.heights.push(Number(c[9]));
    rows.set(key, row);
  }
  const out: ScreenLine[] = [];
  for (const r of rows.values()) {
    if (r.heights.length === 0) continue;
    const h = [...r.heights].sort((a, b) => a - b)[Math.floor(r.heights.length / 2)];
    out.push({ text: r.words.join(' '), h: h / frameH });
  }
  return out;
}

type Kind = 'kill' | 'multi' | 'win' | 'great' | 'loss' | 'death';
type Rule = { label: string; kind: Kind; /** Začátky řádku (po normalizaci). */ words: string[]; /** Řádek musí být skoro jen tohle (jinak smí následovat jméno). */ alone?: boolean };

/** Co hry píšou hráči přes obraz. Pořadí = přednost (konkrétnější dřív). */
const RULES: Rule[] = [
  { label: 'you died', kind: 'death', words: ['ELIMINATED BY', 'KILLED BY', 'KNOCKED OUT BY', 'KNOCKED DOWN BY', 'YOU WERE ELIMINATED', 'YOU WERE KILLED', 'YOU WERE KNOCKED', 'YOU DIED', 'YOU ARE DEAD', 'YOU HAVE DIED', 'WASTED', 'ZEMREL JSI', 'DU BIST TOT', 'VOUS ETES MORT', 'HAS MUERTO'] },
  { label: 'multi kill', kind: 'multi', words: ['DOUBLE KILL', 'TRIPLE KILL', 'QUAD KILL', 'QUADRA KILL', 'PENTA KILL', 'DOUBLEKILL', 'TRIPLEKILL', 'QUADRAKILL', 'PENTAKILL', 'HEXAKILL', 'MULTI KILL', 'MULTIKILL', 'MEGA KILL', 'ULTRA KILL', 'MONSTER KILL', 'OVERKILL', 'KILLTACULAR', 'KILLING SPREE', 'TEAM KILL', 'SQUAD WIPE', 'TEAM WIPE', 'DOUBLE KO', 'TRIPLE KO', 'QUADRA KO', 'RAMPAGE', 'UNSTOPPABLE'] },
  { label: 'ace', kind: 'multi', alone: true, words: ['ACE', 'TEAM ACE', 'CLUTCH', 'FLAWLESS'] },
  { label: 'victory', kind: 'win', words: ['VICTORY ROYALE', '1 VICTORY ROYALE', 'WINNER WINNER CHICKEN DINNER', 'YOU ARE THE CHAMPION', 'YOU ARE THE CHAMPIONS', 'MISSION PASSED', 'MISSION COMPLETE', 'MISSION ACCOMPLISHED', 'LEVEL COMPLETE', 'STAGE CLEAR', 'YOU WIN', 'YOU WON', 'YOU ESCAPED', 'ROUND WON', 'MATCH WON', 'VYHRA KOLA', 'VYHRALI JSTE', 'VYHRAL JSI'] },
  { label: 'victory', kind: 'win', alone: true, words: ['VICTORY', 'WINNER', 'CHAMPION', 'CHAMPIONS', 'ESCAPED', 'SIEG', 'VICTOIRE', 'VICTORIA', 'ZWYCIESTWO', 'VITEZSTVI'] },
  { label: 'boss defeated', kind: 'great', words: ['GREAT ENEMY FELLED', 'LEGEND FELLED', 'DEMIGOD FELLED', 'ENEMY FELLED', 'GOD SLAIN', 'BOSS DEFEATED', 'VICTORY ACHIEVED', 'PREY SLAUGHTERED', 'SHINOBI EXECUTION'] },
  { label: 'hole in one', kind: 'great', words: ['HOLE IN ONE'] },
  { label: 'great shot', kind: 'great', alone: true, words: ['ALBATROSS', 'EAGLE', 'BIRDIE'] },
  { label: 'goal', kind: 'great', alone: true, words: ['GOAL', 'GOLAZO', 'TOUCHDOWN', 'HOME RUN'] },
  { label: 'new record', kind: 'great', words: ['NEW RECORD', 'NEW HIGH SCORE', 'NEW HIGHSCORE', 'NEW PERSONAL BEST', 'ACHIEVEMENT UNLOCKED'] },
  { label: 'kill', kind: 'kill', words: ['YOU ELIMINATED', 'YOU KILLED', 'YOU KNOCKED', 'ELIMINATED', 'KNOCKED DOWN', 'KNOCKED OUT', 'KNOCKED', 'ENEMY KILLED', 'ENEMY DOWN', 'ENEMY ELIMINATED', 'HEADSHOT', 'ELIMINIERT', 'ELIMINADO', 'WYELIMINOWANO', 'ZABIL JSI', 'ELIMINOVAL JSI'] },
  { label: 'defeat', kind: 'loss', words: ['ROUND LOST', 'MATCH LOST', 'YOU LOSE', 'YOU LOST', 'GAME OVER', 'MISSION FAILED', 'PROHRA KOLA', 'PROHRALI JSTE'] },
  { label: 'defeat', kind: 'loss', alone: true, words: ['DEFEAT', 'DEFEATED', 'BUSTED', 'NIEDERLAGE', 'DEFAITE', 'DERROTA', 'PORAZKA', 'PROHRA'] },
];

/** Stejné slovo i s jednou chybou čtení (jen u delších slov). */
function close(a: string, b: string): boolean {
  if (a === b) return true;
  if (b.length < 6 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}

const SPLIT = RULES.map((r) => ({ ...r, tokens: r.words.map((w) => w.split(' ')) }));

/** Co řádek znamená, nebo null; `rest` = zbytek řádku (jméno soupeře). */
export function matchLine(line: ScreenLine): { label: string; kind: Kind; rest: string } | null {
  const got = normalizeScreen(line.text).split(' ').filter(Boolean);
  // Smetí z čtení na začátku řádku (jedno písmeno, ikonka) nevadí.
  const starts = got.length > 1 && got[0].length < 2 && got[0] !== '1' ? [0, 1] : [0];
  for (const r of SPLIT) {
    if (line.h < (r.alone ? 0.024 : 0.014)) continue;
    for (const words of r.tokens) {
      for (const s of starts) {
        if (got.length - s < words.length || !words.every((w, i) => close(got[s + i], w))) continue;
        const rest = got.slice(s + words.length);
        if (r.alone && rest.join('').length > 3) continue;
        if (r.kind === 'kill' && rest[0] === 'BY') return { label: 'you died', kind: 'death', rest: '' };
        return { label: r.label, kind: r.kind, rest: rest.join(' ') };
      }
    }
  }
  return null;
}

const similar = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a) || close(a, b)));

/** Události a velké nápisy ze snímků. Co svítí většinu klipu, je obyčejný ukazatel hry, ne chvíle. */
export function readScreen(frames: readonly ScreenFrame[]): ScreenRead {
  const step = frames.length > 1 ? (frames[frames.length - 1].t - frames[0].t) / (frames.length - 1) : 1;
  const events: (ClipEvent & { kind: Kind; rest: string; last: number; seen: number })[] = [];
  const banners: { t: number; text: string; key: string; last: number; seen: number }[] = [];
  for (const f of frames) {
    for (const line of f.lines) {
      const hit = matchLine(line);
      if (hit) {
        const same = [...events].reverse().find((e) => e.label === hit.label && f.t - e.last <= (e.kind === 'kill' ? step * 2.6 : 8) && (e.kind !== 'kill' || hit.rest === '' || e.rest === '' || similar(e.rest, hit.rest)));
        if (same) {
          if (f.t > same.last) same.seen++;
          same.last = f.t;
          continue;
        }
        // Nápis se objevil někdy mezi minulým a tímhle snímkem.
        events.push({ t: Math.max(0, Math.round((f.t - step / 2) * 100) / 100), label: hit.label, kind: hit.kind, rest: hit.rest, last: f.t, seen: 1, ...(hit.kind === 'kill' || hit.kind === 'death' || hit.kind === 'loss' ? {} : { big: true }) });
        continue;
      }
      const key = normalizeScreen(line.text);
      if (line.h < 0.034 || key.replace(/[^A-Z]/g, '').length < 4 || /^(SPECTAT|KINE|MENU|PAUSE|LOADING|SETTINGS|RESUME)/.test(key)) continue;
      // Jedno slovo smíšeným písmem bývá přezdívka hráče - nápisy her jsou velkými písmeny.
      if (!key.includes(' ') && line.text !== line.text.toUpperCase()) continue;
      const known = banners.find((b) => similar(b.key, key));
      if (known) {
        if (f.t > known.last) known.seen++;
        known.last = f.t;
        if (line.text.length > known.text.length) known.text = line.text;
      } else banners.push({ t: Math.max(0, Math.round((f.t - step / 2) * 10) / 10), text: line.text.slice(0, 60), key, last: f.t, seen: 1 });
    }
  }
  const often = Math.max(4, frames.length * 0.4);
  return {
    events: events.filter((e) => e.seen < often).map(({ t, label, big }) => ({ t, label, ...(big ? { big } : {}) })),
    banners: banners.filter((b) => b.seen < often).slice(0, 12).map(({ t, text }) => ({ t, text })),
  };
}

/**
 * Které úseky klipu přečíst: krátký celý, z dlouhé nahrávky okolí nejsilnějších úderů ve zvuku (nejvýš
 * SCREEN_MAX_FRAMES snímků dohromady) - číst hodinu obrazu by trvalo déle než ji odehrát.
 */
export function screenRanges(duration: number, peaks: readonly { t: number; strength: number }[]): { from: number; to: number }[] {
  const budget = SCREEN_MAX_FRAMES / SCREEN_FPS;
  if (duration <= budget) return [{ from: 0, to: duration }];
  let out: { from: number; to: number }[] = [];
  for (const p of [...peaks].sort((a, b) => b.strength - a.strength || a.t - b.t)) {
    const next: { from: number; to: number }[] = [];
    for (const r of [...out, { from: Math.max(0, p.t - 1), to: Math.min(duration, p.t + 5) }].sort((a, b) => a.from - b.from)) {
      const last = next[next.length - 1];
      if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
      else next.push({ ...r });
    }
    if (next.reduce((n, r) => n + r.to - r.from, 0) > budget) break;
    out = next;
  }
  return out;
}

/** Dobrá chvíle (zabití, výhra, rána) - prohry a smrti plán bez AI nevyhledává. */
export const goodEvent = (e: Pick<ClipEvent, 'label'>) => !/^(you died|defeat)$/.test(e.label);

/** Řádek pro AI o velkých nápisech; prázdný = žádné. Server bere nejvýš 300 znaků. */
export function bannersText(banners: readonly { t: number; text: string }[]): string {
  if (banners.length === 0) return '';
  let out = '(big text the game showed: ';
  let n = 0;
  for (const b of banners) {
    const part = `${n ? ', ' : ''}"${b.text.replace(/["\n]/g, ' ')}" at ${b.t} s`;
    if (out.length + part.length > 290) break;
    out += part;
    n++;
  }
  return n > 0 ? `${out})` : '';
}
