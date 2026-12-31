/**
 * Titulky klipu: řádky s časem, textem a mluvčím, vzhled, převod do souboru ASS (ten ffmpeg
 * vypálí do obrazu) a rozdělení hlasů do skupin podle otisku hlasu.
 *
 * Text se NIKDY neupravuje - co rozpoznávání řeči slyšelo, to v titulcích je (včetně chyb
 * a nespisovných slov). Opravuje jen člověk v editoru.
 *
 * Čistá logika bez Electronu - má test (tests/subtitles.test.mjs).
 */

import { bigWordSize } from './aiEffects';

export type SubLine = {
  id: string;
  /** Sekundy od začátku klipu. */
  t0: number;
  t1: number;
  text: string;
  /** Id mluvčího ze `speakers` ("me", "s1", "s2"..., "others", "fx"). */
  speaker: string;
  /** Není to řeč, ale popis zvuku / vtipná hláška tam, kde nebylo rozumět (kurzívou, bez jména). */
  fx?: boolean;
};

export type SubSpeaker = {
  id: string;
  name: string;
  /** Barva titulků "#rrggbb". */
  color: string;
  /** Zapamatovaný hlas (userData/voices.json), ze kterého jméno a barva přišly. */
  voice?: string | null;
};

export const SUB_ANIMS = ['none', 'pop', 'words'] as const;
export type SubAnim = (typeof SUB_ANIMS)[number];
export const subAnimOf = (v: unknown): SubAnim => ((SUB_ANIMS as readonly string[]).includes(String(v)) ? (v as SubAnim) : 'pop');
/** Řádek po kouscích (1-3 slova) s časem podle délky textu - titulky po slovech jako v krátkých videích. */
export function wordChunks(text: string, t0: number, t1: number, maxChars = 14): { t0: number; t1: number; text: string }[] {
  const words = text.split(/\s+/).filter(Boolean);
  const groups: string[] = [];
  for (const w of words) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.length + w.length + 1 <= maxChars && last.split(' ').length < 3) groups[groups.length - 1] = `${last} ${w}`;
    else groups.push(w);
  }
  const total = groups.reduce((n, g) => n + g.length + 2, 0);
  let at = t0;
  return groups.map((g) => {
    const from = at;
    at += ((t1 - t0) * (g.length + 2)) / total;
    return { t0: from, t1: at, text: g };
  });
}

export type SubStyle = {
  /** Výška písma v procentech (3-10) - z čeho, viz subFontPx. */
  size: number;
  /**
   * Svislá poloha v procentech výšky obrazu (4 = nahoře, 96 = dole). Pod polovinou drží titulky
   * horní okraj (rostou dolů), od poloviny spodní okraj (rostou nahoru) - viz subAnchor.
   */
  y: number;
  /** Obrys písma (jinak jen stín). */
  outline: boolean;
  /** Tmavý podklad pod textem. */
  box: boolean;
  uppercase: boolean;
  /** Jak titulky naskakují: vůbec / poskočí / po slovech (jen vypálené do AI sestřihu). */
  anim?: SubAnim;
  /** Před text jméno mluvčího ("Honza: ..."). */
  names: boolean;
};

/**
 * Zvuk, který není řeč (pozná ho model na zvuky): smích, křik, střelba, výbuch. V titulcích se
 * neukazuje - slouží plánu sestřihu (kde byla reakce, kde se něco stalo).
 */
export const SUB_EVENT_KINDS = ['laugh', 'shout', 'gunfire', 'explosion'] as const;
export type SubEventKind = (typeof SUB_EVENT_KINDS)[number];
export type SubEvent = { t0: number; t1: number; kind: SubEventKind };
export const SUB_MAX_EVENTS = 600;
/** Co se děje v obraze (popis od Kine AI Pro) a jak moc je to zajímavé (0 nuda - 3 nejlepší moment) - jen pro plán sestřihu. */
export type SubScene = { t0: number; t1: number; text: string; interest: number };
export const SUB_MAX_SCENES = 600;

export type SubtitleDoc = {
  version: 1;
  /** Jazyk rozpoznávání ("cs", "en"...). */
  language: string;
  lines: SubLine[];
  speakers: SubSpeaker[];
  style: SubStyle;
  /** Vypálit do obrazu při uložení úprav. */
  burn: boolean;
  /** Zvuky mimo řeč (smích, křik, střelba) - jen pro plán sestřihu. */
  events?: SubEvent[];
  /** Co se děje v obraze (Kine AI Pro) - jen pro plán sestřihu. */
  scenes?: SubScene[];
  /** Co se v klipu děje, krátce (od AI, která ho zhlédla) - jen pro plán sestřihu. */
  summary?: string;
  /** Kterou verzí rozpoznávání titulky vznikly (SUB_ENGINE); starší nemají nic. */
  engine?: number;
  /** Hráč je ručně upravil (text, čas, mluvčí) - takové se samy nepřepisují znovu. */
  edited?: boolean;
};

/**
 * Verze rozpoznávání. 2 = věty umístěné podle času od modelu (0.22.0); starší titulky mívaly věty
 * i o několik vteřin vedle - AI sestřih si je proto vytvoří znovu, pokud je hráč ručně neupravil.
 */
export const SUB_ENGINE = 2;
/** Titulky z přesnějšího (většího) modelu řeči - volba "Přesnější přepis". */
export const SUB_ENGINE_ACCURATE = 3;
/** Titulky od Kine AI Pro: slova napsala Gemini (slyšela celé video), časy přichycené na řeč z počítače. */
export const SUB_ENGINE_GEMINI = 4;
/**
 * Jsou to titulky, které se vyplatí vytvořit znovu? Ze starší verze, nebo z rychlého modelu, když
 * si hráč mezitím zapnul přesnější přepis (`wanted`). Ručně upravené nikdy; lepší, než je potřeba, zůstávají.
 */
export function subtitlesOutdated(doc: Pick<SubtitleDoc, 'engine' | 'edited'> | null | undefined, wanted = SUB_ENGINE): boolean {
  return !!doc && doc.edited !== true && (doc.engine ?? 1) < wanted;
}

export const SUB_ME = 'me';
export const SUB_OTHERS = 'others';
/** "Mluvčí" pro popisy zvuků a vtipné hlášky. */
export const SUB_FX = 'fx';
export const SUB_MAX_LINES = 4000;
export const SUB_MAX_TEXT = 400;
export const SUB_MAX_SPEAKERS = 12;
/** Barvy mluvčích v pořadí, jak se rozdávají (první = já, poslední = ostatní bez rozlišení). */
export const SUB_COLORS = ['#ffffff', '#ffd84a', '#5ad1ff', '#7dff8a', '#ff8ab4', '#ffa24a', '#c9a0ff', '#ff6b5e', '#9fe8d5', '#e0e0e0'] as const;
export const DEFAULT_SUB_STYLE: SubStyle = { size: 5.5, y: 94, outline: true, box: false, uppercase: false, names: false };

/**
 * Výška písma v bodech obrazu. Bere se z menšího z rozměrů (výška, nebo 3/4 šířky): na obraze na
 * šířku to je výška jako dřív, na výšku (9:16) se písmo zmenší tak, aby se řádek vešel do šířky.
 * Stejný výpočet pro náhled v přehrávači i pro vypálení.
 */
export function subFontPx(width: number, height: number, size: number): number {
  return Math.max(8, Math.round((Math.min(height, width * 0.75) * size) / 100));
}

/** Ke kterému okraji titulky drží a jak daleko od něj (v procentech výšky obrazu). */
export function subAnchor(style: Pick<SubStyle, 'y'>): { top: boolean; margin: number } {
  return style.y < 50 ? { top: true, margin: style.y } : { top: false, margin: 100 - style.y };
}

const HEX = /^#[0-9a-f]{6}$/i;
const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

export function sanitizeSubStyle(value: unknown): SubStyle {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<SubStyle> & { position?: unknown };
  // Titulky z 0.19.0 měly jen "dole / uprostřed / nahoře".
  const legacy = v.position === 'top' ? 6 : v.position === 'middle' ? 50 : DEFAULT_SUB_STYLE.y;
  return {
    size: Math.round(clampNum(v.size, 3, 10, DEFAULT_SUB_STYLE.size) * 10) / 10,
    y: Math.round(clampNum(v.y, 4, 96, legacy)),
    outline: v.outline !== false,
    box: v.box === true,
    uppercase: v.uppercase === true,
    names: v.names === true,
  };
}

/** Barva mluvčího podle pořadí (já bílá, další žlutá, modrá...). */
export function speakerColor(index: number): string {
  return SUB_COLORS[Math.max(0, index) % SUB_COLORS.length];
}

/**
 * Dokument z disku / z okna: jen známá pole, rozumné meze, řádky seřazené podle času.
 * Vrátí null, když to dokument titulků není.
 */
export function sanitizeSubtitleDoc(value: unknown): SubtitleDoc | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SubtitleDoc>;
  if (!Array.isArray(v.lines) || !Array.isArray(v.speakers)) return null;
  const speakers: SubSpeaker[] = [];
  for (const s of v.speakers.slice(0, SUB_MAX_SPEAKERS)) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !/^[a-z0-9_-]{1,24}$/i.test(s.id) || speakers.some((x) => x.id === s.id)) continue;
    speakers.push({
      id: s.id,
      name: String(s.name ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40),
      color: typeof s.color === 'string' && HEX.test(s.color) ? s.color.toLowerCase() : speakerColor(speakers.length),
      voice: typeof s.voice === 'string' && /^[a-z0-9-]{1,40}$/i.test(s.voice) ? s.voice : null,
    });
  }
  if (speakers.length === 0) speakers.push({ id: SUB_OTHERS, name: '', color: speakerColor(SUB_COLORS.length - 1), voice: null });
  const known = new Set(speakers.map((s) => s.id));
  const lines: SubLine[] = [];
  for (const l of v.lines.slice(0, SUB_MAX_LINES)) {
    if (!l || typeof l !== 'object') continue;
    const t0 = Number(l.t0);
    const t1 = Number(l.t1);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 < 0 || t1 <= t0 || t1 > 24 * 3600) continue;
    const text = String(l.text ?? '').replace(/\r/g, '').replace(/\n{2,}/g, '\n').slice(0, SUB_MAX_TEXT);
    lines.push({
      id: typeof l.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(l.id) ? l.id : `l${lines.length}`,
      t0: Math.round(t0 * 100) / 100,
      t1: Math.round(t1 * 100) / 100,
      text,
      speaker: typeof l.speaker === 'string' && known.has(l.speaker) ? l.speaker : speakers[speakers.length - 1].id,
      ...(l.fx === true ? { fx: true } : {}),
    });
  }
  lines.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    if (seen.has(l.id)) l.id = `l${i}_${Math.round(l.t0 * 100)}`;
    seen.add(l.id);
  });
  const events: SubEvent[] = [];
  for (const e of (Array.isArray(v.events) ? v.events : []).slice(0, SUB_MAX_EVENTS)) {
    if (!e || typeof e !== 'object') continue;
    const t0 = Number(e.t0);
    const t1 = Number(e.t1);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 < 0 || t1 <= t0 || t1 > 24 * 3600) continue;
    if (!(SUB_EVENT_KINDS as readonly string[]).includes(String(e.kind))) continue;
    events.push({ t0: Math.round(t0 * 100) / 100, t1: Math.round(t1 * 100) / 100, kind: e.kind });
  }
  events.sort((a, b) => a.t0 - b.t0);
  const scenes: SubScene[] = [];
  for (const sc of (Array.isArray(v.scenes) ? v.scenes : []).slice(0, SUB_MAX_SCENES)) {
    if (!sc || typeof sc !== 'object') continue;
    const t0 = Number(sc.t0);
    const t1 = Number(sc.t1);
    const text = String(sc.text ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t0 < 0 || t1 <= t0 || t1 > 24 * 3600 || !text) continue;
    const interest = Math.max(0, Math.min(3, Math.round(Number(sc.interest) || 0)));
    scenes.push({ t0: Math.round(t0 * 100) / 100, t1: Math.round(t1 * 100) / 100, text, interest });
  }
  scenes.sort((a, b) => a.t0 - b.t0);
  return {
    version: 1,
    language: typeof v.language === 'string' && /^[a-z]{2,3}$/i.test(v.language) ? v.language.toLowerCase() : 'cs',
    lines,
    speakers,
    style: sanitizeSubStyle(v.style),
    burn: v.burn !== false,
    ...(events.length > 0 ? { events } : {}),
    ...(scenes.length > 0 ? { scenes } : {}),
    ...(typeof v.summary === 'string' && v.summary.trim() ? { summary: v.summary.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200) } : {}),
    ...(Number.isInteger(v.engine) && (v.engine as number) >= 1 && (v.engine as number) <= 99 ? { engine: v.engine } : {}),
    ...(v.edited === true ? { edited: true } : {}),
  };
}

/** Řádky, které se mají ukázat v čase `t` (náhled v přehrávači). */
export function activeLines(doc: SubtitleDoc | null, t: number): SubLine[] {
  if (!doc) return [];
  return doc.lines.filter((l) => l.text.trim() !== '' && t >= l.t0 && t < l.t1);
}

/**
 * Titulky po zkrácení / změně rychlosti klipu: jen řádky uvnitř výběru, posunuté na nový
 * začátek a přepočtené rychlostí (stejně jako značky - editPlan.shiftMarkers).
 */
export function shiftSubtitleDoc(doc: SubtitleDoc, start: number, end: number, speed = 1): SubtitleDoc {
  const s = Number.isFinite(speed) && speed > 0 ? speed : 1;
  const lines: SubLine[] = [];
  for (const l of doc.lines) {
    const t0 = Math.max(l.t0, start);
    const t1 = Math.min(l.t1, end);
    if (t1 - t0 < 0.15) continue;
    lines.push({ ...l, t0: Math.round(((t0 - start) / s) * 100) / 100, t1: Math.round(((t1 - start) / s) * 100) / 100 });
  }
  const events: SubEvent[] = [];
  for (const e of doc.events ?? []) {
    const t0 = Math.max(e.t0, start);
    const t1 = Math.min(e.t1, end);
    if (t1 - t0 < 0.15) continue;
    events.push({ ...e, t0: Math.round(((t0 - start) / s) * 100) / 100, t1: Math.round(((t1 - start) / s) * 100) / 100 });
  }
  const scenes: SubScene[] = [];
  for (const sc of doc.scenes ?? []) {
    const t0 = Math.max(sc.t0, start);
    const t1 = Math.min(sc.t1, end);
    if (t1 - t0 < 0.15) continue;
    scenes.push({ ...sc, t0: Math.round(((t0 - start) / s) * 100) / 100, t1: Math.round(((t1 - start) / s) * 100) / 100 });
  }
  const { events: _old, scenes: _oldScenes, ...rest } = doc;
  return { ...rest, lines, ...(events.length > 0 ? { events } : {}), ...(scenes.length > 0 ? { scenes } : {}) };
}

/** Text řádku tak, jak se ukáže (jméno mluvčího, velká písmena) - náhled i vypálení stejně. */
export function displayText(doc: SubtitleDoc, line: SubLine): string {
  let text = line.text.trim();
  if (doc.style.uppercase) text = text.toLocaleUpperCase();
  if (doc.style.names && !line.fx) {
    const name = doc.speakers.find((s) => s.id === line.speaker)?.name.trim();
    if (name) text = `${name}: ${text}`;
  }
  return text;
}

// ---- ASS (soubor titulků pro ffmpeg) -----------------------------------------------------------

/** "#rrggbb" -> "&H00BBGGRR" (ASS má barvy obráceně a s průhledností vpředu). */
export function assColor(hex: string, alpha = 0): string {
  const m = HEX.test(hex) ? hex.slice(1) : 'ffffff';
  const a = Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0');
  return `&H${a}${m.slice(4, 6)}${m.slice(2, 4)}${m.slice(0, 2)}`.toUpperCase();
}

/** Sekundy -> "H:MM:SS.cc". */
export function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

/** Text do řádku ASS: žádné vlastní značky ({...}), konce řádků jako \N. */
export function assText(text: string): string {
  return text
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\s*\n\s*/g, '\\N')
    .trim();
}

export type AssOptions = {
  /** Rozměr výsledného obrazu (kvůli velikosti písma a okrajům). */
  width: number;
  height: number;
  /** Jméno písma v systému (Segoe UI, DejaVu Sans...); když chybí, vezme se nejbližší. */
  font: string;
  /** Velké nápisy přes obraz (efekt AI sestřihu "text") - nahoře, tučně, s krátkým naskočením. */
  titles?: { t0: number; t1: number; text: string; style?: 'title' | 'impact' }[];
  /** Slova přes obraz (shared/aiWords.ts) - hláška po slovech, nebo velké slovo přes celý obraz. */
  words?: import('./aiEffects').AiWordTitle[];
  /** Nápis na černé obrazovce (efekt AI sestřihu "card") - uprostřed, bíle, s plynulým objevením. */
  cards?: { t0: number; t1: number; text: string }[];
};

/**
 * Soubor ASS s jedním stylem na mluvčího (barva). Časy jsou v čase výsledného videa -
 * dokument se předtím posune (shiftSubtitleDoc). Řádky, které se překrývají (dva lidi
 * naráz), poskládá vykreslení pod sebe samo.
 */
export function buildAss(doc: SubtitleDoc, o: AssOptions): string {
  const W = Math.max(16, Math.round(o.width));
  const H = Math.max(16, Math.round(o.height));
  const st = doc.style;
  const fontSize = subFontPx(W, H, st.size);
  const outline = st.box ? Math.max(2, Math.round(fontSize * 0.18)) : st.outline ? Math.max(1, Math.round(fontSize * 0.09)) : 0;
  const shadow = st.box ? 0 : Math.max(1, Math.round(fontSize * 0.04));
  const anchor = subAnchor(st);
  const align = anchor.top ? 8 : 2;
  const marginV = Math.round((H * anchor.margin) / 100);
  const marginH = Math.round(W * 0.05);
  const font = (o.font || 'Arial').replace(/[,\r\n]/g, ' ');
  const styles = doc.speakers.map((s) => {
    // BorderStyle 3 = podklad pod textem (barva OutlineColour), 1 = obrys + stín.
    const border = st.box ? 3 : 1;
    const outlineColour = st.box ? assColor('#000000', 0x70) : assColor('#000000', 0);
    return `Style: s_${s.id},${font},${fontSize},${assColor(s.color)},&H000000FF,${outlineColour},${assColor('#000000', 0x60)},-1,0,0,0,100,100,0,0,${border},${outline},${shadow},${align},${marginH},${marginH},${marginV},1`;
  });
  const known = new Set(doc.speakers.map((s) => s.id));
  const events: string[] = [];
  for (const l of doc.lines) {
    const plain = assText(displayText(doc, l));
    if (!plain || l.t1 <= l.t0) continue;
    // Popis zvuku / hláška kurzívou (značka se přidává až po vyčištění textu - z textu samotného se žádná nedostane).
    const text = l.fx ? `{\\i1}${plain}` : plain;
    const style = known.has(l.speaker) ? l.speaker : doc.speakers[0]?.id ?? SUB_OTHERS;
    const anim = st.anim ?? 'none';
    const pop = '{\\fscx82\\fscy82\\t(0,70,\\fscx108\\fscy108)\\t(70,140,\\fscx100\\fscy100)}';
    if (anim === 'words' && !l.fx) for (const c of wordChunks(plain, l.t0, l.t1)) events.push(`Dialogue: 0,${assTime(c.t0)},${assTime(c.t1)},s_${style},,0,0,0,,${pop}${c.text}`);
    else events.push(`Dialogue: 0,${assTime(l.t0)},${assTime(l.t1)},s_${style},,0,0,0,,${anim === 'none' ? '' : pop}${text}`);
  }
  // Nápisy AI sestřihu: vlastní styl (velké, tučné, žluté s tlustým obrysem) nahoře, s naskočením.
  const titleSize = Math.round(fontSize * 1.9);
  if (o.titles && o.titles.length > 0) {
    styles.push(`Style: t_title,${font},${titleSize},${assColor('#ffe14a')},&H000000FF,${assColor('#000000', 0)},${assColor('#000000', 0x50)},-1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(titleSize * 0.1))},${Math.max(1, Math.round(titleSize * 0.05))},8,${marginH},${marginH},${Math.round(H * 0.1)},1`);
    // "Úderný" nápis: velký, červený, nakloněný, dole - přiletí a dopadne.
    const impact = Math.round(fontSize * 2.3);
    styles.push(`Style: t_impact,${font},${impact},${assColor('#ff2b2b')},&H000000FF,${assColor('#000000', 0)},${assColor('#000000', 0x40)},-1,-1,0,0,100,100,0,0,1,${Math.max(3, Math.round(impact * 0.11))},${Math.max(2, Math.round(impact * 0.05))},2,${marginH},${marginH},${Math.round(H * 0.16)},1`);
    for (const ti of o.titles) {
      const plain = assText(ti.style === 'impact' ? ti.text.toUpperCase() : ti.text);
      if (!plain || ti.t1 <= ti.t0) continue;
      if (ti.style === 'impact') {
        events.push(`Dialogue: 1,${assTime(ti.t0)},${assTime(ti.t1)},t_impact,,0,0,0,,{\\fad(40,120)\\frz3\\fscx190\\fscy190\\t(0,110,\\fscx94\\fscy94)\\t(110,190,\\fscx100\\fscy100)}${plain}`);
        continue;
      }
      events.push(`Dialogue: 1,${assTime(ti.t0)},${assTime(ti.t1)},t_title,,0,0,0,,{\\fad(120,180)\\fscx130\\fscy130\\t(0,160,\\fscx100\\fscy100)}${plain}`);
    }
  }
  if (o.words && o.words.length > 0) {
    const quote = Math.round(fontSize * 1.35);
    styles.push(`Style: t_quote,${font},${quote},${assColor('#ffffff')},&H000000FF,${assColor('#000000', 0x30)},${assColor('#000000', 0x50)},-1,-1,0,0,100,100,0,0,1,${Math.max(1, Math.round(quote * 0.05))},${Math.max(1, Math.round(quote * 0.06))},2,${Math.round(W * 0.1)},${Math.round(W * 0.1)},${Math.round(H * 0.17)},1`);
    styles.push(`Style: t_big,${font},100,${assColor('#ffffff', 0x08)},&H000000FF,${assColor('#000000', 0x60)},${assColor('#000000', 0x70)},-1,0,0,0,100,100,0,0,1,0,${Math.max(2, Math.round(H * 0.006))},5,0,0,0,1`);
    for (const ti of o.words) {
      if (ti.t1 <= ti.t0) continue;
      if (ti.style === 'big') {
        const plain = assText(ti.text.toUpperCase());
        if (plain) events.push(`Dialogue: 1,${assTime(ti.t0)},${assTime(ti.t1)},t_big,,0,0,0,,{\\q2\\fs${bigWordSize(ti.text, W, H)}\\fscx112\\fscy112\\t(0,120,0.5,\\fscx100\\fscy100)}${plain}`);
        continue;
      }
      // Celá věta je na obraze od začátku, ale neviditelná: slova jen naskakují a nic se neposouvá.
      const text = ti.words.map((w) => {
        const ms = Math.round((w.t - ti.t0) * 1000);
        return `{\\alpha&HFF&\\t(${ms},${ms + 90},\\alpha&H00&)}${assText(w.text)}`;
      }).join(' ');
      events.push(`Dialogue: 1,${assTime(ti.t0)},${assTime(ti.t1)},t_quote,,0,0,0,,{\\fad(0,120)}${text}`);
    }
  }
  if (o.cards && o.cards.length > 0) {
    const cardSize = Math.round(fontSize * 1.7);
    // Alignment 5 = střed obrazu; široké okraje, ať se dlouhý nápis zalomí.
    styles.push(`Style: t_card,${font},${cardSize},${assColor('#ffffff')},&H000000FF,${assColor('#000000', 0)},${assColor('#000000', 0xff)},-1,0,0,0,100,100,1,0,1,0,0,5,${Math.round(W * 0.1)},${Math.round(W * 0.1)},0,1`);
    for (const c of o.cards) {
      const plain = assText(c.text);
      if (!plain || c.t1 <= c.t0) continue;
      const fade = Math.round(Math.min(300, ((c.t1 - c.t0) * 1000) / 4));
      events.push(`Dialogue: 2,${assTime(c.t0)},${assTime(c.t1)},t_card,,0,0,0,,{\\fad(${fade},${fade})}${plain}`);
    }
  }
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}

// ---- hlasy: otisky a skupiny -------------------------------------------------------------------

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

/** Průměrný otisk skupiny (znormovaný na délku 1). */
export function centroid(vectors: readonly (readonly number[])[]): number[] {
  if (vectors.length === 0) return [];
  const out = new Array<number>(vectors[0].length).fill(0);
  for (const v of vectors) {
    let n = 0;
    for (const x of v) n += x * x;
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < out.length; i++) out[i] += (v[i] ?? 0) / n;
  }
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  return out.map((x) => Math.round((x / n) * 1e5) / 1e5);
}

export type ClusterOptions = {
  /** Dvě skupiny se spojí, dokud je jejich průměrná podobnost aspoň tolik. */
  threshold: number;
  /** Kolik lidí nejvýš (hráč ví, kolik jich v hovoru je); null = podle prahu. */
  maxClusters?: number | null;
  /** Skupiny menší než tolik úseků se rozpustí (šum, smích, zvuky hry). */
  minSize?: number;
  /** Rozpuštěný úsek se přidá k nejbližší skupině, když je jí podobný aspoň tolik; jinak -1. */
  attach?: number;
};

/**
 * Úseky řeči do skupin podle otisku hlasu (aglomerativně, průměrná vazba). Vrátí pro každý
 * úsek číslo skupiny (0 = největší), -1 = nikam nepatří. S `maxClusters` se spojuje dál,
 * i pod prahem, dokud skupin není nejvýš tolik.
 */
export function clusterVoices(vectors: readonly (readonly number[])[], o: ClusterOptions): number[] {
  const n = vectors.length;
  if (n === 0) return [];
  const sim: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) sim[i][j] = sim[j][i] = cosine(vectors[i], vectors[j]);
  let groups: number[][] = vectors.map((_, i) => [i]);
  // Podobnost skupin (průměr přes všechny dvojice) - při spojení vážený průměr, nic se nepočítá znovu.
  const gs: number[][] = sim.map((row) => [...row]);
  const max = o.maxClusters && o.maxClusters > 0 ? Math.floor(o.maxClusters) : null;
  for (;;) {
    if (groups.length <= 1) break;
    let best = -Infinity;
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (gs[i][j] > best) {
          best = gs[i][j];
          bi = i;
          bj = j;
        }
      }
    }
    const forced = max !== null && groups.length > max;
    if (best < o.threshold && !forced) break;
    const a = groups[bi].length;
    const b = groups[bj].length;
    for (let k = 0; k < groups.length; k++) {
      if (k === bi || k === bj) continue;
      const v = (gs[bi][k] * a + gs[bj][k] * b) / (a + b);
      gs[bi][k] = gs[k][bi] = v;
    }
    groups[bi] = groups[bi].concat(groups[bj]);
    groups.splice(bj, 1);
    gs.splice(bj, 1);
    for (const row of gs) row.splice(bj, 1);
  }
  const minSize = Math.max(1, o.minSize ?? 1);
  let kept = groups.filter((g) => g.length >= minSize);
  // Když by po rozpuštění nezbylo nic (samé jednotlivé úseky), nechá se aspoň největší skupina.
  if (kept.length === 0) kept = [[...groups].sort((x, y) => y.length - x.length)[0]];
  kept.sort((x, y) => y.length - x.length);
  const out = new Array<number>(n).fill(-1);
  kept.forEach((g, gi) => g.forEach((i) => (out[i] = gi)));
  const attach = o.attach ?? null;
  if (attach !== null) {
    const cents = kept.map((g) => centroid(g.map((i) => vectors[i])));
    for (let i = 0; i < n; i++) {
      if (out[i] !== -1) continue;
      let bestSim = -Infinity;
      let bestGroup = -1;
      cents.forEach((c, gi) => {
        const s = cosine(vectors[i], c);
        if (s > bestSim) {
          bestSim = s;
          bestGroup = gi;
        }
      });
      if (bestGroup !== -1 && bestSim >= attach) out[i] = bestGroup;
    }
  }
  return out;
}

export type VoiceProfile = { id: string; name: string; color: string; centroid: number[]; count: number };

/**
 * Skupiny hlasů proti zapamatovaným hlasům: každé skupině nejpodobnější profil nad prahem,
 * jeden profil nejvýš jedné skupině (bere ta podobnější). Vrátí profil (nebo null) pro každou skupinu.
 */
export function matchVoices(centroids: readonly (readonly number[])[], profiles: readonly VoiceProfile[], threshold: number): (VoiceProfile | null)[] {
  const pairs: { g: number; p: number; s: number }[] = [];
  centroids.forEach((c, g) => profiles.forEach((p, pi) => pairs.push({ g, p: pi, s: cosine(c, p.centroid) })));
  pairs.sort((a, b) => b.s - a.s);
  const out: (VoiceProfile | null)[] = centroids.map(() => null);
  const used = new Set<number>();
  for (const pair of pairs) {
    if (pair.s < threshold) break;
    if (out[pair.g] || used.has(pair.p)) continue;
    out[pair.g] = profiles[pair.p];
    used.add(pair.p);
  }
  return out;
}

/**
 * Stejný člověk = stejná barva přes víc klipů (AI sestřih). Hlasy se rozpoznávají u každého klipu
 * zvlášť, takže "Hlas 1" v jednom klipu bývá někdo jiný než "Hlas 1" v dalším a barvy titulků pak
 * v sestřihu skáčou. Tady se hlasy klipů spárují podle otisků (kosinová podobnost aspoň `threshold`)
 * a každý dostane jednu barvu na celý sestřih. Mluvčí s uloženým profilem (pojmenovaný hlas) si
 * barvu nechává, "já" a hlášky taky; hlas bez otisku zůstane, jak byl. Dokumenty se nemění - vrací kopie.
 */
export function unifyVoiceColors(entries: readonly { doc: SubtitleDoc; prints: Record<string, readonly number[]> }[], threshold = 0.42): SubtitleDoc[] {
  const voices: { sum: number[]; color: string }[] = [];
  // Barvy 0 (já), 8 (hlášky) a 9 (ostatní) jsou obsazené.
  const nextColor = () => speakerColor(1 + (voices.length % 7));
  return entries.map(({ doc, prints }) => {
    const taken = new Set<number>();
    const speakers = doc.speakers.map((sp) => {
      const print = prints[sp.id];
      if (sp.id === SUB_ME || sp.id === SUB_FX || sp.id === SUB_OTHERS || !Array.isArray(print) || print.length === 0) return sp;
      let best = -1;
      let bestSim = threshold;
      voices.forEach((v, i) => {
        if (taken.has(i) || v.sum.length !== print.length) return;
        const sim = cosine(v.sum, print);
        if (sim >= bestSim) {
          best = i;
          bestSim = sim;
        }
      });
      if (best < 0) {
        voices.push({ sum: [...print], color: sp.voice ? sp.color : nextColor() });
        best = voices.length - 1;
      } else {
        const v = voices[best];
        for (let k = 0; k < v.sum.length; k++) v.sum[k] += print[k];
        // Pojmenovaný hlas určuje barvu i klipům, kde ho appka nepoznala.
        if (sp.voice) v.color = sp.color;
      }
      taken.add(best);
      return sp.voice ? sp : { ...sp, color: voices[best].color };
    });
    return { ...doc, speakers };
  });
}
