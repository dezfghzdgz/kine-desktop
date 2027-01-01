/**
 * Efekty AI sestřihu - co AI (nebo hráč v plánu) může u střihu nastavit a jak to appka vyrobí
 * v ffmpeg: rychlost (zpomalení / zrychlení), přiblížení (i pomalé najetí), barevný filtr,
 * přechod na začátku střihu, otřes obrazu a krátký nápis přes obraz. Plus styly sestřihu
 * (předvolby jako u Higgsfieldu - jedno kliknutí a AI ví, jak má video vypadat).
 *
 * Všechno je čistá logika (tvar dat, kontrola cizích dat, texty pro AI, filtry ffmpeg, náhled
 * v CSS) - test: tests/aiEffects.test.mjs. Vyrábí se v src/main/editPlan.ts (trimArgs `look`).
 */

import { cameraExpr, gradeFilters, sanitizeCameraKeys, sanitizeGrade, type CameraKey, type Grade } from './grade';

export const AI_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const AI_FILTERS = ['vivid', 'warm', 'cold', 'bw', 'vintage', 'dramatic', 'cinematic', 'teal', 'neon'] as const;
export type AiFilter = (typeof AI_FILTERS)[number];
export const AI_TRANSITIONS = ['fade', 'flash', 'dissolve', 'dip', 'wipe', 'slide', 'circle', 'zoom', 'blur', 'pixel', 'glitch', 'whip', 'punch', 'light'] as const;
export type AiTransition = (typeof AI_TRANSITIONS)[number];
/**
 * Přechody, které se prolínají s koncem předchozího střihu (ffmpeg xfade - oba obrazy jsou chvíli
 * vidět naráz, jako ve střižně): druh v ffmpeg a délka. Ostatní (fade, flash, glitch) se dělají jen
 * na začátku střihu samotného. U úplně prvního střihu není s čím prolínat - viz soloTransition.
 */
/** Přechody, které schová pohyb: konec předchozího střihu se rozjede a začátek dalšího dojede (jako švih kamery ve střižně). */
export const AI_MOVE_TRANSITIONS = ['whip', 'punch'] as const;
export type AiMoveTransition = (typeof AI_MOVE_TRANSITIONS)[number];
export const moveTransition = (t: AiTransition | undefined): AiMoveTransition | undefined => ((AI_MOVE_TRANSITIONS as readonly string[]).includes(String(t)) ? (t as AiMoveTransition) : undefined);
const MOVE_SECONDS = 0.18;
export const AI_XFADE: Partial<Record<AiTransition, { kind: string; seconds: number }>> = {
  dissolve: { kind: 'fade', seconds: 0.5 },
  dip: { kind: 'fadeblack', seconds: 0.8 },
  wipe: { kind: 'wipeleft', seconds: 0.4 },
  slide: { kind: 'slideleft', seconds: 0.4 },
  circle: { kind: 'circleopen', seconds: 0.6 },
  zoom: { kind: 'zoomin', seconds: 0.4 },
  blur: { kind: 'hblur', seconds: 0.45 },
  pixel: { kind: 'pixelize', seconds: 0.5 },
};
/**
 * Jak dlouho se dva střihy prolínají: nejvýš třetina kratšího z nich (ať z krátkého střihu něco
 * zbyde); pod desetinu vteřiny nemá prolínání smysl -> 0 = obyčejný střih.
 */
export function xfadeSeconds(transition: AiTransition | undefined, prevSeconds: number, nextSeconds: number): number {
  const x = transition ? AI_XFADE[transition] : undefined;
  if (!x || !(prevSeconds > 0) || !(nextSeconds > 0)) return 0;
  const d = Math.min(x.seconds, prevSeconds / 3, nextSeconds / 3);
  return d >= 0.1 ? Math.round(d * 100) / 100 : 0;
}
/** Přechod, který zbyde, když není s čím prolínat (první střih, moc krátký soused): ze tmy, nebo nic. */
export function soloTransition(transition: AiTransition | undefined): AiTransition | undefined {
  if (!transition || !AI_XFADE[transition]) return transition;
  return transition === 'dip' || transition === 'dissolve' ? 'fade' : undefined;
}
export const AI_CARD_TEXT_MAX = 60;
/** Černá obrazovka s nápisem před střihem ("O 3 hodiny později", "Kolo 2"); `dur` vteřiny. */
export type AiCard = { text: string; dur: number };
export const AI_FOCUS = ['center', 'top', 'bottom', 'left', 'right'] as const;
export type AiFocus = (typeof AI_FOCUS)[number];
export const AI_ZOOM_MAX = 1.8;
export const AI_TEXT_MAX = 40;
/** Zvukové efekty - vyrábí je ffmpeg z rovnic (sfxSource), žádné cizí nahrávky. */
export const AI_SFX = ['whoosh', 'boom', 'hit', 'ding', 'riser', 'glitch', 'shutter', 'pop', 'bass', 'buzzer', 'scratch'] as const;
export type AiSfx = (typeof AI_SFX)[number];
/** Efekty ve scéně (obrázek přes obraz na daném místě): kroužek, šipka, emoji, komiksový výbuch s textem, rychlostní čáry. */
export const AI_SCENE_KINDS = ['ring', 'arrow', 'emoji', 'burst', 'lines'] as const;
export type AiSceneKind = (typeof AI_SCENE_KINDS)[number];
export const AI_EMOJI = ['😂', '💀', '🔥', '😱', '👀', '😎', '🤯', '💯', '❤️', '👑', '🤡', '😭'] as const;
export const AI_SCENE_MAX = 3;
export const AI_BURST_TEXT_MAX = 12;
export const AI_DRAW_MAX = 160;
/** Jeden efekt ve scéně. `x`, `y` = kam (0-1 od levého horního rohu), `size` = šířka (zlomek obrazu), `at` = vteřiny od začátku střihu (v klipu), `dur` = jak dlouho (s ve výsledku). */
export type AiSceneFx = { kind: AiSceneKind; x: number; y: number; size: number; at: number; dur: number; emoji?: string; text?: string };
/** Zastavený snímek: v čase `at` (od začátku střihu, v klipu) se obraz na `dur` s zastaví; `draw` = co do něj má AI dokreslit (Kine AI Pro). */
export type AiFreeze = { at: number; dur: number; draw?: string };

/**
 * Montážní efekty (0.38.0) - podle toho, co dělají lidé v herních editech na hudbu:
 *  - `hits` = okamžik zásahu (kill, výbuch): úder přiblížením, záblesk, otřes, rozjeté barvy, nebo všechno;
 *  - `ramp` = rychlostní rampa: rychle k okamžiku, na něm zpomalit, zase rozjet;
 *  - `blur` = rozmazání pohybem, `bars` = filmové pruhy, `pulse` = jemné cuknutí na každou dobu hudby;
 *  - `detail` = zvětšený výřez (jméno v killfeedu, kdo mluví) přes rozmazaný obraz;
 *  - `insert` = vlastní obrázek / GIF / video hráče přes obraz (nikdy od AI - ta si o něj jen řekne, viz needs).
 */
export const AI_HIT_KINDS = ['punch', 'flash', 'shake', 'rgb', 'slam'] as const;
export type AiHitKind = (typeof AI_HIT_KINDS)[number];
export type AiHit = { at: number; kind: AiHitKind };
export const AI_HITS_MAX = 8;
export type AiRamp = { at: number; slow: number };
export type AiDetail = { x: number; y: number; w: number; at: number; dur: number };
export const AI_INSERT_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm', 'mov'] as const;
/** `full` = přes celý obraz, `pop` = okénko uprostřed. */
export type AiInsert = { file: string; name: string; at: number; dur: number; fit: 'full' | 'pop' };
export const AI_TEXT_STYLES = ['title', 'impact'] as const;
export type AiTextStyle = (typeof AI_TEXT_STYLES)[number];

/** Slova přes obraz (shared/aiWords.ts): 'quote' = hláška, slova naskakují za sebou; 'big' = jedno slovo přes celý obraz. */
export const AI_WORDS_MAX = 40;
export const AI_WORD_MAX = 24;
export type AiWord = { at: number; text: string };
export type AiWords = { style: 'quote' | 'big'; list: AiWord[] };

/** Efekty jednoho střihu - všechno volitelné; bez nich je střih obyčejný. */
export type AiCutFx = {
  /** 0,5 = zpomalení na polovinu, 2 = dvakrát rychleji (zvuk se přizpůsobí). */
  speed?: number;
  /** Přiblížení 1,1-1,8 (výřez), `focus` kam, `push` = pomalé najetí z celku během střihu. */
  zoom?: number;
  focus?: AiFocus;
  push?: boolean;
  filter?: AiFilter;
  /** Přechod na začátku střihu: ze tmy, nebo bílý záblesk. */
  transition?: AiTransition;
  /** Otřes obrazu (výbuch, kill, náraz) - doznívá během první vteřiny. */
  shake?: boolean;
  /** Krátký nápis přes obraz na začátku střihu (1,8 s). */
  text?: string;
  /** Zvukový efekt a kdy (vteřiny od začátku střihu v klipu; "riser" doznívá právě v ten okamžik). */
  sfx?: AiSfx;
  sfxAt?: number;
  /** Černá obrazovka s nápisem před tímhle střihem (prázdný text = jen černá pauza). */
  card?: AiCard;
  /** Efekty ve scéně (nejvýš AI_SCENE_MAX). */
  scene?: AiSceneFx[];
  freeze?: AiFreeze;
  hits?: AiHit[];
  ramp?: AiRamp;
  blur?: boolean;
  bars?: boolean;
  pulse?: boolean;
  detail?: AiDetail;
  insert?: AiInsert;
  /** 'impact' = velký červený nakloněný nápis dole (jako v meme editech), jinak žlutý nahoře. */
  textStyle?: AiTextStyle;
  /** Ladění barev (posuvníky) a kamera s klíčovými snímky - shared/grade.ts. Nastavuje je hráč. */
  grade?: Grade;
  keys?: CameraKey[];
  words?: AiWords;
};
/** Všechna pole efektů - okno i úprava plánu je podle něj mažou a kopírují (ať se na žádné nezapomene). */
export const AI_FX_KEYS = ['speed', 'zoom', 'focus', 'push', 'filter', 'transition', 'shake', 'text', 'textStyle', 'sfx', 'sfxAt', 'card', 'scene', 'freeze', 'hits', 'ramp', 'blur', 'bars', 'pulse', 'detail', 'insert', 'grade', 'keys', 'words'] as const satisfies readonly (keyof AiCutFx)[];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Efekty z cizích dat (odpověď AI, okno): jen známé hodnoty v mezích; co nesedí, vypadne. */
export function sanitizeCutFx(raw: unknown): AiCutFx {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: AiCutFx = {};
  const speed = Number(r.speed);
  if (Number.isFinite(speed) && speed > 0) {
    // Na nejbližší nabízenou rychlost (ffmpeg atempo i náhled s nimi umí bez potíží).
    const snapped = AI_SPEEDS.reduce((best, s) => (Math.abs(s - speed) < Math.abs(best - speed) ? s : best), 1 as number);
    if (snapped !== 1) out.speed = snapped;
  }
  const zoom = Number(r.zoom);
  if (Number.isFinite(zoom) && zoom >= 1.05) out.zoom = Math.min(AI_ZOOM_MAX, Math.round(zoom * 20) / 20);
  if (out.zoom && (AI_FOCUS as readonly string[]).includes(String(r.focus)) && r.focus !== 'center') out.focus = r.focus as AiFocus;
  if (out.zoom && r.push === true) out.push = true;
  if ((AI_FILTERS as readonly string[]).includes(String(r.filter))) out.filter = r.filter as AiFilter;
  if ((AI_TRANSITIONS as readonly string[]).includes(String(r.transition))) out.transition = r.transition as AiTransition;
  if (r.shake === true) out.shake = true;
  const text = typeof r.text === 'string' ? r.text.replace(/[\u0000-\u001f{}\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, AI_TEXT_MAX) : '';
  if (text) out.text = text;
  if (text && r.textStyle === 'impact') out.textStyle = 'impact';
  const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && v !== null && v !== '' && typeof v !== 'boolean' ? Number(v) : fallback);
  if ((AI_SFX as readonly string[]).includes(String(r.sfx))) {
    out.sfx = r.sfx as AiSfx;
    const at = num(r.sfxAt, 0);
    if (at > 0) out.sfxAt = round2(Math.min(600, at));
  }
  if (Array.isArray(r.scene)) {
    const scene: AiSceneFx[] = [];
    for (const item of r.scene.slice(0, 10)) {
      const fx = sanitizeSceneFx(item);
      if (fx) scene.push(fx);
      if (scene.length >= AI_SCENE_MAX) break;
    }
    if (scene.length > 0) out.scene = scene;
  }
  if (r.card && typeof r.card === 'object') {
    const c = r.card as Record<string, unknown>;
    const cardText = typeof c.text === 'string' ? c.text.replace(/[\u0000-\u001f{}\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, AI_CARD_TEXT_MAX) : '';
    const dur = num(c.dur, cardText ? 1.6 : 0);
    if (dur > 0) out.card = { text: cardText, dur: round2(Math.max(0.4, Math.min(4, dur))) };
  }
  if (r.freeze && typeof r.freeze === 'object') {
    const f = r.freeze as Record<string, unknown>;
    const at = num(f.at, -1);
    if (at >= 0 && at <= 600) {
      const freeze: AiFreeze = { at: round2(at), dur: round2(Math.max(0.5, Math.min(3, num(f.dur, 1.2)))) };
      const draw = typeof f.draw === 'string' ? f.draw.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, AI_DRAW_MAX) : '';
      if (draw) freeze.draw = draw;
      out.freeze = freeze;
    }
  }
  if (Array.isArray(r.hits)) {
    const hits: AiHit[] = [];
    for (const item of r.hits.slice(0, 24)) {
      const h = (item && typeof item === 'object' ? item : { at: item, kind: 'punch' }) as Record<string, unknown>;
      const at = num(h.at, -1);
      if (at < 0 || at > 600) continue;
      const kind = (AI_HIT_KINDS as readonly string[]).includes(String(h.kind)) ? (h.kind as AiHitKind) : 'punch';
      if (hits.some((x) => x.kind === kind && Math.abs(x.at - at) < 0.12)) continue;
      hits.push({ at: round2(at), kind });
      if (hits.length >= AI_HITS_MAX) break;
    }
    if (hits.length > 0) out.hits = hits.sort((a, b) => a.at - b.at);
  }
  // Rampa mění čas uvnitř střihu - se zastaveným snímkem ani s pevnou rychlostí se neskládá.
  if (r.ramp && typeof r.ramp === 'object' && !out.freeze) {
    const x = r.ramp as Record<string, unknown>;
    const at = num(x.at, -1);
    if (at >= 0 && at <= 600) {
      out.ramp = { at: round2(at), slow: round2(Math.max(0.3, Math.min(0.8, num(x.slow, 0.45)))) };
      delete out.speed;
    }
  }
  const grade = sanitizeGrade(r.grade);
  if (grade) out.grade = grade;
  const keys = sanitizeCameraKeys(r.keys);
  if (keys) out.keys = keys;
  if (r.words && typeof r.words === 'object') {
    const w = r.words as { style?: unknown; list?: unknown };
    const list = (Array.isArray(w.list) ? w.list : []).slice(0, AI_WORDS_MAX).flatMap((x): AiWord[] => {
      const at = num((x as AiWord | null)?.at, -1);
      const text = String((x as AiWord | null)?.text ?? '').replace(/[\u0000-\u001f{}\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, AI_WORD_MAX);
      return at >= 0 && at <= 600 && text ? [{ at: round2(at), text }] : [];
    });
    if (list.length > 0) out.words = { style: w.style === 'quote' ? 'quote' : 'big', list: list.sort((a, b) => a.at - b.at) };
  }
  if (r.blur === true) out.blur = true;
  if (r.bars === true) out.bars = true;
  if (r.pulse === true) out.pulse = true;
  if (r.detail && typeof r.detail === 'object') {
    const d = r.detail as Record<string, unknown>;
    const at = num(d.at, -1);
    const lim = (v: unknown, f: number, lo: number, hi: number) => round2(Math.max(lo, Math.min(hi, num(v, f))));
    if (at >= 0 && at <= 600) out.detail = { x: lim(d.x, 0.85, 0, 1), y: lim(d.y, 0.12, 0, 1), w: lim(d.w, 0.25, 0.1, 0.6), at: round2(at), dur: lim(d.dur, 1.2, 0.4, 4) };
  }
  if (r.insert && typeof r.insert === 'object') {
    const x = r.insert as Record<string, unknown>;
    const file = typeof x.file === 'string' ? x.file.trim() : '';
    const ext = (file.split('.').pop() ?? '').toLowerCase();
    const at = num(x.at, 0);
    if (file && file.length <= 1000 && !/[\u0000-\u001f]/.test(file) && (AI_INSERT_EXTENSIONS as readonly string[]).includes(ext) && at >= 0 && at <= 600)
      out.insert = { file, name: String(x.name ?? file.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120), at: round2(at), dur: round2(Math.max(0.3, Math.min(6, num(x.dur, 1.2)))), fit: x.fit === 'pop' ? 'pop' : 'full' };
  }
  return out;
}

// ---- čas uvnitř střihu -----------------------------------------------------------------------------

export type AiSegment = { from: number; to: number; speed: number };
const RAMP_IN = 2;
const RAMP_OUT = 1.4;
/** Úseky střihu a jejich rychlost (vteřiny klipu od začátku střihu). Bez rampy jeden úsek. */
export function cutSegments(cut: { start: number; end: number } & AiCutFx): AiSegment[] {
  const length = Math.max(0, cut.end - cut.start);
  const ramp = cut.ramp;
  if (!ramp || ramp.at >= length - 0.05 || length < 0.8) return [{ from: 0, to: length, speed: cut.speed && cut.speed > 0 ? cut.speed : 1 }];
  const s = Math.max(0, ramp.at - 0.12);
  const e = Math.min(length, ramp.at + 0.4);
  const marks: AiSegment[] = [
    { from: 0, to: s - 0.24, speed: RAMP_IN },
    { from: s - 0.24, to: s, speed: 1.2 },
    { from: s, to: e, speed: ramp.slow },
    { from: e, to: e + 0.2, speed: 0.9 },
    { from: e + 0.2, to: length, speed: RAMP_OUT },
  ];
  const out: AiSegment[] = [];
  for (const m of marks) {
    const from = Math.max(0, m.from);
    const to = Math.min(length, m.to);
    if (to - from < 0.02) continue;
    out.push({ from: out.length === 0 ? 0 : out[out.length - 1].to, to, speed: m.speed });
  }
  if (out.length > 0) out[out.length - 1].to = length;
  return out.length > 0 ? out : [{ from: 0, to: length, speed: 1 }];
}
/** Posune začátek střihu v klipu o `by` vteřin; časy efektů se přepočítají, ať zůstanou na stejném okamžiku klipu. */
export function shiftCutStart<C extends { start: number; end: number } & AiCutFx>(cut: C, by: number): C {
  const at = (v: number) => round2(Math.max(0, v - by));
  return {
    ...cut,
    start: round2(cut.start + by),
    ...(cut.hits ? { hits: cut.hits.map((h) => ({ ...h, at: at(h.at) })) } : {}),
    ...(cut.ramp ? { ramp: { ...cut.ramp, at: at(cut.ramp.at) } } : {}),
    ...(cut.scene ? { scene: cut.scene.map((s) => ({ ...s, at: at(s.at) })) } : {}),
    ...(cut.detail ? { detail: { ...cut.detail, at: at(cut.detail.at) } } : {}),
    ...(cut.freeze ? { freeze: { ...cut.freeze, at: at(cut.freeze.at) } } : {}),
    ...(cut.insert ? { insert: { ...cut.insert, at: at(cut.insert.at) } } : {}),
    ...(cut.sfx ? { sfxAt: at(cut.sfxAt ?? 0) } : {}),
    ...(cut.words ? { words: { ...cut.words, list: cut.words.list.filter((w) => w.at - by > -0.2).map((w) => ({ ...w, at: at(w.at) })) } } : {}),
  };
}
/** Vteřina klipu (od začátku střihu) -> vteřina výsledku (od začátku obrazu střihu, bez černé obrazovky). */
export function cutTimeOut(cut: { start: number; end: number } & AiCutFx, at: number): number {
  let out = 0;
  for (const seg of cutSegments(cut)) {
    if (at <= seg.from) break;
    out += (Math.min(at, seg.to) - seg.from) / seg.speed;
  }
  return out + (cut.freeze && at > cut.freeze.at ? cut.freeze.dur : 0);
}
/** Opačně: vteřina výsledku -> vteřina klipu od začátku střihu. */
export function cutTimeIn(cut: { start: number; end: number } & AiCutFx, out: number): number {
  let t = Math.max(0, out);
  if (cut.freeze) {
    const hold = cutTimeOut({ ...cut, freeze: undefined }, cut.freeze.at);
    if (t > hold) t = Math.max(hold, t - cut.freeze.dur);
  }
  const segs = cutSegments(cut);
  for (const seg of segs) {
    const d = (seg.to - seg.from) / seg.speed;
    if (t <= d) return seg.from + t * seg.speed;
    t -= d;
  }
  return segs[segs.length - 1].to;
}

/** Jeden efekt ve scéně z cizích dat; nesmysl = null. Emoji jen ze seznamu, text výbuchu krátký. */
export function sanitizeSceneFx(raw: unknown): AiSceneFx | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!(AI_SCENE_KINDS as readonly string[]).includes(String(r.kind))) return null;
  const kind = r.kind as AiSceneKind;
  const n = (v: unknown, fallback: number, lo: number, hi: number) => {
    const x = Number(v);
    return round2(Math.max(lo, Math.min(hi, Number.isFinite(x) && v !== null && v !== '' && typeof v !== 'boolean' ? x : fallback)));
  };
  const fx: AiSceneFx = { kind, x: n(r.x, 0.5, 0, 1), y: n(r.y, 0.5, 0, 1), size: n(r.size, kind === 'lines' ? 1 : 0.18, 0.05, 1), at: n(r.at, 0, 0, 600), dur: n(r.dur, 1.2, 0.3, 4) };
  if (kind === 'emoji') {
    const emoji = typeof r.emoji === 'string' ? r.emoji.trim() : '';
    fx.emoji = (AI_EMOJI as readonly string[]).includes(emoji) ? emoji : AI_EMOJI[0];
  }
  if (kind === 'burst') {
    const text = typeof r.text === 'string' ? r.text.replace(/[\u0000-\u001f{}\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, AI_BURST_TEXT_MAX) : '';
    fx.text = text || 'BOOM!';
  }
  if (kind === 'lines') {
    fx.x = 0.5;
    fx.y = 0.5;
    fx.size = 1;
  }
  return fx;
}

export function hasFx(fx: AiCutFx): boolean {
  return Object.keys(sanitizeCutFx(fx)).length > 0;
}

/** Délka střihu ve výsledku (se zrychlením / zpomalením a zastaveným snímkem). */
export function cutOutputSeconds(cut: { start: number; end: number } & AiCutFx): number {
  return cutSegments(cut).reduce((sum, x) => sum + (x.to - x.from) / x.speed, 0) + (cut.freeze?.dur ?? 0) + (cut.card?.dur ?? 0);
}

/** Konec střihu, aby ve výsledku trval `seconds` (rampa a zastavení se počítají); nejdál na konec klipu. */
export function endForOutput(cut: { start: number; end: number } & AiCutFx, seconds: number, clipSeconds: number): number {
  let lo = cut.start + 0.1;
  let hi = clipSeconds;
  if (cutOutputSeconds({ ...cut, card: undefined, end: hi }) <= seconds) return round2(hi);
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (cutOutputSeconds({ ...cut, card: undefined, end: mid }) < seconds) lo = mid;
    else hi = mid;
  }
  return round2(hi);
}

// ---- texty pro AI ---------------------------------------------------------------------------------

/** Co AI smí u střihu nastavit (anglicky - AI tomu rozumí nejlíp). Stejný text je na serveru Kine. */
export const AI_FX_PROMPT = [
  'Optional effects per cut - use them like a professional editor, only where they make the moment better (most cuts need none):',
  '"speed": 0.5 or 0.75 slow motion for the single best moment or an epic play, 1.25-2 to speed up boring walking or waiting;',
  '"zoom": 1.1-1.6 punch-in on a reaction, a face cam or a detail, with "focus": "center" | "top" | "bottom" | "left" | "right" (where the thing is) and "push": true for a slow push-in during the cut;',
  '"filter": "vivid" | "warm" | "cold" | "bw" | "vintage" | "dramatic" | "cinematic" - keep one filter for the whole video unless there is a reason (black-and-white flashback, dramatic fail);',
  '"transition": how this cut begins - "dissolve" (cross-dissolve with the previous cut: time passing, calm, emotional), "dip" (dip to black between two cuts: end of a scene, a new chapter), "fade" (from black), "flash" (white flash, hype), "wipe" or "slide" (the new picture pushes the old one away: change of place or topic), "zoom" (zoom transition, energetic), "blur" (whip blur, fast), "circle" (iris opening, playful), "pixel" (pixelate, gaming / retro), "glitch" (digital glitch, a fail or something breaking), "whip" (whip pan - both shots swish sideways with motion blur: energetic jump to another place), "punch" (zoom-through: the camera flies into the first shot and out into the next: hype, momentum), "light" (warm light leak: memory, travel, a happy moment). A plain cut (no transition) is the default and is right for most cuts; pick one or two kinds per video and stay consistent;',
  '"card": {"text": short text (max 60 characters, same language as the title; may be empty for a silent black pause), "dur": 0.8-3 seconds} - a black screen with centered text shown BEFORE this cut, like a chapter card in a film ("3 hours later", "Round 2", a name of the part); use it only between real parts of the story, usually 0-2 per video;',
  '"shake": true for an impact (explosion, kill, crash, jump scare);',
  '"text": a short on-screen title for the start of the cut (max 40 characters, in the same language as the title) - only for key moments, not on every cut;',
  '"sfx": a sound effect - "whoosh" (fast transition), "boom" (big impact, kill, explosion, drop), "hit" (punch, hit, headshot), "ding" (success, achievement), "riser" (tension that ends exactly at "sfxAt", e.g. right before the best moment), "glitch", "shutter" (photo moment, freeze), "pop" (something appears), "bass" (deep drop), "buzzer" (fail, mistake), "scratch" (record scratch - sudden stop, freeze, awkward moment) - with "sfxAt": seconds from the start of the cut (default 0);',
  '"scene": up to 3 visual effects drawn over the picture: [{"kind": "ring" (circle around something) | "arrow" (arrow pointing at something; x,y = its tip) | "emoji" (with "emoji": one of 😂 💀 🔥 😱 👀 😎 🤯 💯 ❤️ 👑 🤡 😭) | "burst" (comic explosion with a short "text", max 12 characters, e.g. "BOOM!") | "lines" (speed lines around the whole picture), "x": 0-1, "y": 0-1 (where the thing is on screen, from the left and from the top - only if you saw it in the frames or the video; otherwise use "emoji", "burst" or "lines" near the middle), "size": 0.08-0.4 (width as a part of the picture), "at": seconds from the start of the cut, "dur": seconds}];',
  '"freeze": {"at": seconds from the start of the cut, "dur": 0.8-2, "draw": what to draw on the frozen picture in a few words (optional, e.g. "a huge crown on the player")} - the picture stops for a moment, great for the funniest or most epic instant (at most 1-2 per video);',
  '"hits": [{"at": seconds from the start of the cut, "kind": "punch" (quick zoom bump) | "flash" (white flash) | "shake" | "rgb" (colour split) | "slam" (all of it - only for the biggest moments)}] - an accent exactly on a kill, shot, explosion or punchline;',
  '"ramp": {"at": seconds from the start of the cut, "slow": 0.3-0.8} - a speed ramp: the picture rushes to that instant, slows down on it and speeds up again (do not combine with "speed" or "freeze"); "blur": true adds motion blur to fast pictures; "bars": true adds cinema bars; "pulse": true makes the picture bump softly on every music beat (only with music);',
  '"detail": {"x": 0-1, "y": 0-1, "w": 0.1-0.6, "at": seconds, "dur": 0.6-2} - an enlarged crop of a small thing on screen (a name in the kill feed, who is talking, a score) over the blurred picture; x,y = its centre - only if you saw it in the frames;',
  '"textStyle": "impact" - big red slanted caption at the bottom instead of the title at the top, for a funny spoken line.',
  '"hits", "ramp", "pulse", "bars", "blur", "impact" and the "teal" / "neon" filters are tools of the MONTAGE style. In every other style leave them out unless the brief asks for them; at most one or two "punch" hits and one "ramp" in the whole video.',
].join(' ');

/** O co si AI může říct (chybí jí to ke zadání) a oprava špatně slyšených titulků. Stejný text je na serveru. */
export const AI_EXTRAS_PROMPT =
  'You may add "needs" to the JSON: things you are missing that the creator could give you, at most 3, only when they would clearly improve THIS video or the brief asks for them: [{"kind": "music" | "image" | "video", "what": short description in the language of the title of what exactly to look for (e.g. a reaction picture of a shocked face), "why": max 12 words, "cut": number of the cut it belongs to (1-based), "at": seconds from the start of that cut, "dur": 0.5-3, "draw": for an image, an English prompt an image generator could use}]. The plan must work without them. You may also add "subs": corrections of subtitle lines inside your cuts that speech recognition clearly got wrong: [{"clip": number, "t": start time of the line in the clip, "text": the corrected line in the spoken language, or "" to hide a line that is nonsense}]. Correct a line only when the context makes the right words clear; hide it when they cannot be understood; leave good lines alone.';

/** Kdy smí AI stříhat do řeči. Stejný text je na serveru (KINE_AI_SPEECH_PROMPT). */
export const AI_SPEECH_PROMPT =
  'Speech: the transcript lines are what people say, with exact times. Decide for every cut whether the talking in it matters. If it does (a joke, a call-out, a reaction, an explanation, an argument, an answer to a question), let the person FINISH: start before the first word of the thought and end after its last word plus the short reply or reaction to it - a thought often runs over several lines in a row, a line without a full stop usually continues in the next one. If a talk is long, shorten it by leaving out whole sentences or by ending at the end of a sentence, never in the middle of one. If the talking does not matter (background chatter, someone mumbling while the action is the point, a voice from the game), you may cut through it; mark such a cut with "loose": true. When several people talk at once, follow the one the moment is about. The app moves cut edges out of sentences unless the cut is "loose".';

/** Styl "montáž": herní edit na hudbu. Stejný text je na serveru Kine (lib/kineAi.ts). */
export const AI_MONTAGE_PROMPT =
  'Style: gaming MONTAGE - a hype edit cut to music, like the best human-made frag movies. This style overrides the general advice to use few effects. Structure: a short calm intro (one or two longer cuts, "bars": true, slow "push" zoom), a build-up where the cuts get shorter, the best kill exactly on the drop, then fast action, and one last strong moment as the ending. Cut only to moments where something happens: 0.5-3 seconds per cut, no walking, no menus, no scoreboard. Every cut with a kill or impact gets "hits" at that exact time - "punch" for a normal kill, "slam" for the best ones and the drop, "flash" for sniper shots; use "ramp" on the best 3-5 kills; "blur": true on fast cuts; "pulse": true in the intense part of the music; transitions "blur", "zoom" or "flash" between places, plain cuts inside one fight. Keep one look for the whole video: "teal" (default) or "neon". Almost no text: at most one short title with "textStyle": "impact". No emoji, no bursts, no arrows. Sounds only where the music leaves room: "whoosh" on a fast transition, "bass" on the drop.';

/** Styl "Filmové hlášky" (0.43.0). Server ho nezná - Kine AI ho dostane v zadání (styleBrief). */
export const AI_STORY_PROMPT =
  'Style: FILM EDIT driven by spoken lines - like a movie trailer made of gameplay. Build it from the best spoken quotes in the transcript: each quote is its own cut that contains the WHOLE sentence (start 0.2-0.3 s before the first word, end right after the last), 2-12 words long, a line that is funny, confident, desperate or sums the moment up. Between quotes put one to three short action cuts (0.8-2 s) with a shot, hit, crash or kill in them. Open with a quote that raises a question, let the tension grow, put the strongest action near the end and close with a short last line or the reaction. No emoji, no bursts, no arrows, no "text" titles - the app itself writes the spoken words on the screen word by word. Keep effects away from the quote cuts.';

/** Styl "Velká slova" (0.43.0). */
export const AI_WORDS_PROMPT =
  'Style: BIG WORDS over beautiful footage - calm, wide, good-looking shots with movement (riding, flying, driving, landscapes, one clean action), each 1.5-4 seconds, cut to the music; big words run across the whole picture, so prefer shots without menus and small details. No emoji, no bursts, no hits, no sound effects. Unless the brief gives the words itself, put a short part (1-4 words) of ONE sentence or thought that runs through the whole video into "text" of the cuts, in the language of the title, so that read together they make sense.';

export const AI_STYLES = ['auto', 'pro', 'montage', 'story', 'words', 'tiktok', 'cinematic', 'meme', 'calm'] as const;
export type AiStyle = (typeof AI_STYLES)[number];

/** Styly sestřihu (předvolby) - co přesně se AI řekne. Stejné texty jsou na serveru Kine (lib/kineAi.ts). */
export const AI_STYLE_PROMPTS: Record<AiStyle, string> = {
  auto: '',
  pro: 'Style: make it look like a professional edit - a strong hook, tight cuts without dead air, punch-in zooms on reactions, slow motion on the best moment, flash transitions with "whoosh" or "boom" sounds on big moments, one consistent vivid or cinematic filter, short titles for key moments and a ring or arrow on the important thing.',
  montage: AI_MONTAGE_PROMPT,
  story: AI_STORY_PROMPT,
  words: AI_WORDS_PROMPT,
  tiktok: 'Style: fast vertical-video pace - very short cuts (2-6 s), start with the most surprising moment, speed up anything slow, flash transitions, punch-in zooms, "whoosh" and "pop" sounds, emoji reactions and short punchy titles.',
  cinematic: 'Style: cinematic - longer calm cuts, "dissolve" transitions between scenes and a "dip" to black before the final part, fade transitions, the cinematic filter, slow push-in zooms and slow motion on the highlight, a "riser" before it and a deep "bass" on it; no meme titles, no emoji.',
  meme: 'Style: meme edit - build up to the funny moment, then punch-in zoom with shake on the reaction, a freeze with a drawing and a "scratch" sound, "buzzer" on fails, emoji (💀 😂 🤡) and bursts, funny short titles; exaggerate the comedy.',
  calm: 'Style: calm and natural - few effects, no shakes, flashes or sound effects, gentle fades only, keep conversations whole.',
};

/** Co z nastavení jde na server Kine: nové styly server nezná, dostane je v zadání. */
export function styleBrief(style: AiStyle): { style: AiStyle; brief: string } {
  return style === 'story' || style === 'words' ? { style: 'auto', brief: AI_STYLE_PROMPTS[style] } : { style, brief: '' };
}

export function aiStyleOf(value: unknown): AiStyle {
  return (AI_STYLES as readonly string[]).includes(String(value)) ? (value as AiStyle) : 'auto';
}

// ---- výroba v ffmpeg -------------------------------------------------------------------------------

/** Kam se přibližuje: podíl volného místa vlevo / nahoře (0 = kraj, 0,5 = střed). */
export function focusPoint(focus: AiFocus | undefined): { x: number; y: number } {
  switch (focus) {
    case 'top':
      return { x: 0.5, y: 0.12 };
    case 'bottom':
      return { x: 0.5, y: 0.88 };
    case 'left':
      return { x: 0.12, y: 0.5 };
    case 'right':
      return { x: 0.88, y: 0.5 };
    default:
      return { x: 0.5, y: 0.5 };
  }
}

const FILTERS: Record<AiFilter, string> = {
  vivid: 'eq=saturation=1.35:contrast=1.06',
  warm: 'colorbalance=rs=0.08:gs=0.02:bs=-0.08:rm=0.05:bm=-0.05',
  cold: 'colorbalance=rs=-0.06:bs=0.08:bm=0.05',
  bw: 'hue=s=0,eq=contrast=1.12',
  vintage: 'curves=preset=vintage',
  dramatic: 'eq=contrast=1.22:saturation=0.85:brightness=-0.02,vignette=PI/5',
  cinematic: 'eq=contrast=1.08:saturation=0.92,colorbalance=rs=-0.03:bs=0.04:rh=0.04:bh=-0.03',
  // Montážní vzhled: tyrkysové stíny a světla, tvrdší kontrast (oranžová a červená zůstanou vidět).
  teal: "eq=contrast=1.2:saturation=1.12:gamma=0.95,lutyuv=u='clip(val+7,0,255)':v='clip(val-12,0,255)'",
  neon: 'eq=contrast=1.12:saturation=1.55:gamma=0.95',
};
/** Filtry se září: světlá místa se rozpijí (zmenšená rozmazaná kopie přes obraz). */
const GLOW: Partial<Record<AiFilter, number>> = { teal: 0.35, neon: 0.6 };

/**
 * Filtry ffmpeg pro efekty střihu. `base` jde na obraz hry (po výřezu a rychlosti, před překryvy,
 * kamerou a titulky - ty se nepřibližují), `end` úplně nakonec (přechod přes celý obraz).
 * `frame` = rozměr obrazu v tu chvíli (sudá čísla), `fps` snímková frekvence, `seconds` délka výsledku.
 */
export type AiLook = AiCutFx & {
  /** Další střih začíná pohybem - tenhle se na konci rozjede. */
  outro?: AiMoveTransition;
  /** Doby hudby uvnitř střihu (vteřiny výsledku) pro `pulse`. */
  beats?: readonly number[];
};
const n3 = (v: number) => String(Math.round(v * 1000) / 1000);
/** Součet výrazů pro ffmpeg; prázdný = 0. */
const sum = (parts: string[]) => (parts.length > 0 ? parts.join('+') : '0');
/**
 * Pohyb kamery na údery: přiblížení, které vyletí a dozní, otřes a cuknutí na doby. Časy ve výsledku
 * střihu, `v` = jméno proměnné času. Vrací výrazy pro zoom (navíc k 1), posun x a y (podíl obrazu).
 */
export function hitMotion(fx: Pick<AiLook, 'hits' | 'pulse' | 'beats'>, v = 't'): { zoom: string; x: string; y: string } | null {
  const zoom: string[] = [];
  const x: string[] = [];
  const y: string[] = [];
  for (const h of fx.hits ?? []) {
    const d = `(${v}-${n3(h.at)})`;
    const on = `between(${v},${n3(h.at)},${n3(h.at + 0.9)})`;
    const big = h.kind === 'slam' ? 0.26 : h.kind === 'punch' ? 0.18 : h.kind === 'shake' ? 0.06 : 0;
    if (big > 0) zoom.push(`${big}*exp(-6*${d})*${on}`);
    if (h.kind === 'shake' || h.kind === 'slam') {
      x.push(`0.014*sin(61*${d})*exp(-7*${d})*${on}`);
      y.push(`0.018*cos(47*${d})*exp(-7*${d})*${on}`);
    }
  }
  if (fx.pulse) for (const b of (fx.beats ?? []).slice(0, 40)) zoom.push(`0.045*exp(-9*(${v}-${n3(b)}))*between(${v},${n3(b)},${n3(b + 0.5)})`);
  return zoom.length + x.length > 0 ? { zoom: sum(zoom), x: sum(x), y: sum(y) } : null;
}

/** Totéž číslem pro náhled v okně: přiblížení, posun a síla záblesku v čase `t` (vteřiny výsledku střihu). */
export function hitMotionAt(fx: Pick<AiLook, 'hits' | 'pulse' | 'beats'>, t: number): { zoom: number; x: number; y: number; flash: number } {
  const out = { zoom: 1, x: 0, y: 0, flash: 0 };
  for (const h of fx.hits ?? []) {
    const d = t - h.at;
    if (d < 0 || d > 0.9) continue;
    out.zoom += (h.kind === 'slam' ? 0.26 : h.kind === 'punch' ? 0.18 : h.kind === 'shake' ? 0.06 : 0) * Math.exp(-6 * d);
    if (h.kind === 'shake' || h.kind === 'slam') {
      out.x += 0.014 * Math.sin(61 * d) * Math.exp(-7 * d);
      out.y += 0.018 * Math.cos(47 * d) * Math.exp(-7 * d);
    }
    if (h.kind === 'flash' || h.kind === 'slam') out.flash += (h.kind === 'flash' ? 0.8 : 0.5) * Math.exp(-11 * d);
  }
  if (fx.pulse) for (const b of fx.beats ?? []) if (t >= b && t - b < 0.5) out.zoom += 0.045 * Math.exp(-9 * (t - b));
  return out;
}

export function fxFilters(fx: AiLook, frame: { w: number; h: number }, fps: number, seconds: number): { base: string[]; end: string[] } {
  const base: string[] = [];
  const end: string[] = [];
  const w = Math.max(2, Math.floor(frame.w / 2) * 2);
  const h = Math.max(2, Math.floor(frame.h / 2) * 2);
  const zoom = fx.zoom && fx.zoom >= 1.05 ? Math.min(AI_ZOOM_MAX, fx.zoom) : 0;
  const p = focusPoint(fx.focus);
  const motion = hitMotion(fx, 'it');
  if (fx.keys) {
    // Kamera podle klíčových snímků (hráč) - údery a doby se k ní přičtou. Střed (x, y) = střed výřezu, uvnitř obrazu.
    const k = cameraExpr(fx.keys, 'it');
    const m = motion ?? { zoom: '0', x: '0', y: '0' };
    base.push(
      `zoompan=z='min(10,${k.zoom}+${m.zoom})':x='max(0,min(iw-iw/zoom,iw*(${k.x})-iw/zoom/2+iw*(${m.x})))':y='max(0,min(ih-ih/zoom,ih*(${k.y})-ih/zoom/2+ih*(${m.y})))':d=1:s=${w}x${h}:fps=${Math.max(1, Math.min(120, Math.round(fps)))}`
    );
  } else if (motion) {
    // Údery a doby: jedna kamera pro všechno (i s pevným přiblížením / najetím), ať se obraz neškáluje víckrát.
    const d = Math.max(0.5, seconds).toFixed(2);
    const still = zoom ? (fx.push ? `${n3(zoom - 1)}*min(it/${d},1)` : n3(zoom - 1)) : '0';
    base.push(
      `zoompan=z='1+${still}+${motion.zoom}':x='(iw-iw/zoom)*${p.x}+iw*(${motion.x})':y='(ih-ih/zoom)*${p.y}+ih*(${motion.y})':d=1:s=${w}x${h}:fps=${Math.max(1, Math.min(120, Math.round(fps)))}`
    );
  } else if (zoom && fx.push) {
    // Pomalé najetí z celku na `zoom` během celého střihu (zoompan - výřez se drží středu / bodu).
    const d = Math.max(0.5, seconds).toFixed(2);
    base.push(`zoompan=z='1+${(zoom - 1).toFixed(3)}*min(it/${d}\\,1)':x='(iw-iw/zoom)*${p.x}':y='(ih-ih/zoom)*${p.y}':d=1:s=${w}x${h}:fps=${Math.max(1, Math.min(120, Math.round(fps)))}`);
  } else if (zoom) {
    base.push(`crop=w=trunc(iw/${zoom}/2)*2:h=trunc(ih/${zoom}/2)*2:x=(iw-ow)*${p.x}:y=(ih-oh)*${p.y}`, `scale=${w}:${h}`);
  }
  if (fx.shake) {
    // Otřes: výřez o kousek menší, který se třese a během ~1 s utichne; pak zpátky na rozměr.
    const ax = Math.max(4, Math.round(w * 0.012));
    const ay = Math.max(4, Math.round(h * 0.012));
    base.push(`crop=w=iw-${2 * ax}:h=ih-${2 * ay}:x='${ax}+${ax}*sin(37*t)*exp(-3*t)':y='${ay}+${ay}*cos(29*t)*exp(-3*t)'`, `scale=${w}:${h}`);
  }
  if (fx.grade) base.push(...gradeFilters(fx.grade));
  if (fx.filter) base.push(FILTERS[fx.filter]);
  const glow = fx.filter ? GLOW[fx.filter] : undefined;
  if (glow) {
    const gw = Math.max(16, Math.round(w / 8) * 2);
    const gh = Math.max(16, Math.round(h / 8) * 2);
    // Jen jas (barvy zůstanou z obrazu) a v malém rozměru - v RGB to na starším počítači bralo třikrát tolik času.
    base.push(
      `format=yuv420p,split[gla][glb];[glb]scale=${gw}:${gh},lutyuv=y='if(lt(val,140),16,(val-140)*2.1+16)':u=128:v=128,gblur=sigma=${n3(Math.max(2, gh / 32))},scale=${w}:${h}:flags=fast_bilinear[glc];[gla][glc]blend=c0_mode=screen:c0_opacity=${glow}:c1_mode=normal:c1_opacity=1:c2_mode=normal:c2_opacity=1`
    );
  }
  const hits = fx.hits ?? [];
  const flashes = hits.filter((h) => h.kind === 'flash' || h.kind === 'slam');
  if (flashes.length > 0) base.push(`eq=brightness='min(0.75,${sum(flashes.map((h) => `${h.kind === 'flash' ? 0.7 : 0.45}*exp(-11*(t-${n3(h.at)}))*between(t,${n3(h.at)},${n3(h.at + 0.6)})`))})':eval=frame`);
  const splits = hits.filter((h) => h.kind === 'rgb' || h.kind === 'slam');
  if (splits.length > 0) {
    const shift = Math.max(4, Math.round(w * 0.007));
    base.push(`rgbashift=rh=-${shift}:bh=${shift}:enable='${splits.map((h) => `between(t,${n3(h.at)},${n3(h.at + 0.16)})`).join('+')}'`);
  }
  if (fx.detail && fx.detail.at < seconds - 0.2) {
    // Detail: obraz ztmavne a rozmaže se, výřez vyjede zvětšený doprostřed.
    const dt = fx.detail;
    const cw = Math.max(32, Math.floor((w * dt.w) / 2) * 2);
    const ch = Math.max(18, Math.floor((cw * 0.34) / 2) * 2);
    const cx = Math.round(Math.max(0, Math.min(w - cw, dt.x * w - cw / 2)));
    const cy = Math.round(Math.max(0, Math.min(h - ch, dt.y * h - ch / 2)));
    const ow = Math.floor((w * 0.66) / 2) * 2;
    const oh = Math.floor((ow * ch) / cw / 2) * 2;
    const on = `between(t,${n3(dt.at)},${n3(Math.min(seconds, dt.at + dt.dur))})`;
    base.push(
      `split=3[dta][dtb][dtc];[dtb]scale=${Math.round(w / 8) * 2}:${Math.round(h / 8) * 2},gblur=sigma=5,scale=${w}:${h},eq=brightness=-0.22[dtd];[dtc]crop=${cw}:${ch}:${cx}:${cy},scale=${ow}:${oh}:flags=lanczos[dte];[dta][dtd]overlay=enable='${on}'[dtf];[dtf][dte]overlay=x=(W-w)/2:y='(H-h)/2+H*0.06*exp(-14*(t-${n3(dt.at)}))':enable='${on}'`
    );
  }
  if (fx.bars) {
    const bar = Math.max(2, Math.round(h * 0.115));
    base.push(`drawbox=x=0:y=0:w=iw:h=${bar}:color=black:t=fill,drawbox=x=0:y=ih-${bar}:w=iw:h=${bar}:color=black:t=fill`);
  }
  const move = moveTransition(fx.transition);
  const d = Math.min(MOVE_SECONDS, seconds / 3);
  if (d >= 0.08) {
    const from = Math.max(0, seconds - d);
    for (const [kind, on, near] of [[move, `lt(t,${n3(d)})`, `(1-t/${n3(d)})`], [fx.outro, `gte(t,${n3(from)})`, `((t-${n3(from)})/${n3(d)})`]] as const) {
      if (kind === 'whip') {
        // Obraz se jednou protočí do strany a je rozmazaný ve směru pohybu; konec sedí na začátek, takže se nic neškubne.
        const frames = Math.max(3, Math.round(d * Math.max(1, Math.min(120, fps))));
        end.push(`scroll=horizontal=${(1 / frames).toFixed(4)}:enable='${on}'`, `avgblur=sizeX=${Math.max(4, Math.round(w * 0.045))}:sizeY=1:enable='${on}'`);
      } else if (kind === 'punch') {
        const grow = `(1+0.55*if(${on},pow(clip(${near},0,1),2),0))`;
        end.push(`scale=w='2*trunc(${w}*${grow}/2)':h='2*trunc(${h}*${grow}/2)':eval=frame:flags=bilinear`, `crop=${w}:${h}`, `gblur=sigma=${n3(Math.max(2, w * 0.006))}:enable='${on}'`);
      }
    }
  }
  if (fx.transition === 'light') end.push(`fade=t=in:st=0:d=${Math.min(0.45, seconds / 3).toFixed(2)}:color=0xffb765`);
  else if (fx.transition === 'fade') end.push(`fade=t=in:st=0:d=${Math.min(0.4, seconds / 3).toFixed(2)}`);
  else if (fx.transition === 'flash') end.push(`fade=t=in:st=0:d=${Math.min(0.2, seconds / 4).toFixed(2)}:color=white`);
  else if (fx.transition === 'glitch') {
    // Digitální porucha: barvy se na okamžik rozjedou a obraz zazrní.
    const d = Math.min(0.25, seconds / 4).toFixed(2);
    const shift = Math.max(6, Math.round(w * 0.012));
    end.push(`rgbashift=rh=-${shift}:bh=${shift}:gv=${Math.round(shift / 2)}:enable='lt(t,${d})'`, `noise=alls=45:allf=t:enable='lt(t,${d})'`);
  }
  return { base, end };
}

/** Roztmívačka zvuku k přechodu ze tmy (záblesk zvuk nemění). */
export function fxAudioFilters(fx: AiCutFx, seconds: number): string[] {
  return fx.transition === 'fade' ? [`afade=t=in:st=0:d=${Math.min(0.4, seconds / 3).toFixed(2)}`] : [];
}

/**
 * Efekty střihu pro jeden vyráběný kousek: časy z vteřin klipu do vteřin výsledku toho kousku (se
 * zpomalením, rampou i částí za zastaveným snímkem), jen to, co do kousku patří. `beats` = doby hudby
 * v čase výsledku od začátku střihu.
 */
export function lookForRange(cut: { start: number; end: number } & AiCutFx, range: { start: number; end: number }, beats: readonly number[] = []): AiLook {
  const { speed: _s, text: _t, textStyle: _ts, sfx: _x, sfxAt: _xa, scene: _sc, freeze: _f, card: _c, insert: _i, ramp: _r, words: _w, hits, detail, keys, ...look } = sanitizeCutFx(cut);
  const from = range.start - cut.start;
  const to = range.end - cut.start;
  const plain = { ...cut, freeze: undefined };
  const zero = cutTimeOut(plain, from);
  const length = cutTimeOut(plain, to) - zero;
  const at = (v: number) => round2(cutTimeOut(plain, v) - zero);
  const out: AiLook = { ...look };
  const mine = (hits ?? []).filter((h) => h.at >= from - 0.01 && h.at < to).map((h) => ({ ...h, at: Math.max(0, at(h.at)) }));
  if (mine.length > 0) out.hits = mine;
  if (keys) out.keys = keys.map((k) => ({ ...k, at: at(k.at) }));
  if (detail && detail.at >= from - 0.01 && detail.at < to) out.detail = { ...detail, at: Math.max(0, at(detail.at)) };
  if (out.pulse) {
    const skip = zero + (cut.freeze && from >= cut.freeze.at - 0.001 && from > 0 ? cut.freeze.dur : 0);
    out.beats = beats.map((b) => round2(b - skip)).filter((b) => b >= 0 && b < length);
  }
  return out;
}

/** Nápis střihu do titulků ASS (od začátku výsledku střihu, 1,8 s, nebo kratší střih). */
export function fxTitle(fx: AiCutFx, seconds: number): { t0: number; t1: number; text: string; style?: AiTextStyle } | null {
  if (!fx.text) return null;
  return { t0: 0.1, t1: round2(Math.max(0.6, Math.min(1.9, seconds - 0.1))), text: fx.text, ...(fx.textStyle ? { style: fx.textStyle } : {}) };
}

export type AiWordTitle = { t0: number; t1: number; text: string; style: 'quote' | 'big'; words: { t: number; text: string }[] };
/** Slova střihu jako nápisy v čase výsledku: hláška po větách (slova v ní naskakují), velké slovo zvlášť. */
export function wordTitles(words: AiWords | undefined, toOut: (at: number) => number, seconds: number): AiWordTitle[] {
  const list = (words?.list ?? []).map((w) => ({ t: round2(toOut(w.at)), text: w.text })).filter((w) => w.t >= -0.01 && w.t < seconds - 0.08).map((w) => ({ ...w, t: Math.max(0, w.t) }));
  if (!words || list.length === 0) return [];
  const groups: (typeof list)[] = [];
  for (const w of list) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    // Nová hláška: po konci věty, po pauze, nebo když už by se na obraz nevešla.
    const fresh = !prev || words.style === 'big' || w.t - prev.t > 1.3 || /[.!?…]$/.test(prev.text) || g.length >= 9;
    if (fresh) groups.push([w]);
    else g.push(w);
  }
  return groups.map((g, i) => {
    const next = groups[i + 1]?.[0].t ?? seconds;
    return { t0: g[0].t, t1: round2(Math.min(next, seconds, g[g.length - 1].t + (words.style === 'big' ? 1.1 : 1))), text: g.map((w) => w.text).join(' '), style: words.style, words: g };
  });
}
/** Výška velkého slova v poměru k výšce obrazu: krátké přes půl obrazu, dlouhé tak, aby se vešlo na šířku. */
export const bigWordSize = (text: string, w: number, h: number): number => Math.round(Math.min(h * 0.46, (w * 1.2) / Math.max(3, [...text].length)));

// ---- náhled v okně (přibližně, přes CSS) ---------------------------------------------------------------

const CSS_FILTERS: Record<AiFilter, string> = {
  vivid: 'saturate(1.35) contrast(1.06)',
  warm: 'sepia(0.18) saturate(1.15)',
  cold: 'hue-rotate(-12deg) saturate(1.05) brightness(1.02)',
  bw: 'grayscale(1) contrast(1.12)',
  vintage: 'sepia(0.45) contrast(0.95) saturate(0.85)',
  dramatic: 'contrast(1.22) saturate(0.85) brightness(0.96)',
  cinematic: 'contrast(1.08) saturate(0.92) hue-rotate(-4deg)',
  teal: 'contrast(1.2) saturate(1.08) hue-rotate(7deg)',
  neon: 'contrast(1.12) saturate(1.6) brightness(1.04)',
};

/** Náhled efektů v přehrávači plánu: CSS filtr, přiblížení a rychlost přehrávání. */
export function fxPreview(fx: AiCutFx): { filter: string; transform: string; origin: string; rate: number } {
  const p = focusPoint(fx.focus);
  return {
    filter: fx.filter ? CSS_FILTERS[fx.filter] : '',
    transform: fx.zoom ? `scale(${fx.zoom})` : '',
    origin: `${Math.round(p.x * 100)}% ${Math.round(p.y * 100)}%`,
    rate: fx.speed ?? 1,
  };
}

// ---- zvukové efekty: vyrobí je ffmpeg (aevalsrc), žádné cizí nahrávky ------------------------------------

/** Rovnice zvuku pro ffmpeg aevalsrc (mono, 48 kHz), délka a dofiltrování. Hlasitosti zhruba srovnané. */
/** Krátký dozvuk místnosti - suchý vyrobený tón zní lacině. */
const ROOM = 'aecho=0.85:0.6:37|71|113:0.32|0.2|0.12';
export const SFX_SOURCES: Record<AiSfx, { expr: string; dur: number; filter?: string; volume: number }> = {
  // Svist projede zleva doprava (levý kanál dřív než pravý).
  whoosh: { expr: '(random(0)*2-1)*pow(sin(PI*min(1,t/0.5)),2)|(random(1)*2-1)*pow(sin(PI*clip((t-0.1)/0.5,0,1)),2)', dur: 0.62, filter: 'highpass=f=350,lowpass=f=5200', volume: 0.95 },
  boom: { expr: '0.95*sin(2*PI*(42*t+12*(1-exp(-6*t))))*exp(-3*t)+0.5*(random(0)*2-1)*exp(-25*t)', dur: 1.3, filter: `lowpass=f=2500,${ROOM}`, volume: 1.6 },
  hit: { expr: '0.9*sin(2*PI*110*t)*exp(-14*t)+0.6*(random(0)*2-1)*exp(-35*t)', dur: 0.4, filter: ROOM, volume: 1.5 },
  ding: { expr: '0.5*sin(2*PI*1568*t)*exp(-4*t)+0.25*sin(2*PI*3136*t)*exp(-7*t)', dur: 1.2, filter: ROOM, volume: 1.9 },
  riser: { expr: '(0.5*sin(2*PI*153.9*(pow(2,1.875*t)-1))+0.35*(random(0)*2-1))*pow(t/1.6,2)', dur: 1.6, filter: 'highpass=f=250', volume: 1.1 },
  glitch: { expr: 'lt(mod(t*18,1),0.5)*(0.5*trunc((random(0)*2-1)*4)/4+0.4*sin(2*PI*(1200+400*floor(mod(t*40,4)))*t))', dur: 0.45, filter: 'lowpass=f=6000', volume: 0.9 },
  shutter: { expr: '(random(0)*2-1)*(exp(-70*t)+0.7*exp(-70*abs(t-0.09))*gte(t,0.09))', dur: 0.3, filter: 'highpass=f=1500', volume: 0.8 },
  pop: { expr: '0.8*sin(2*PI*(500*t+12*(1-exp(-40*t))))*exp(-22*t)', dur: 0.25, volume: 0.8 },
  bass: { expr: '0.95*sin(2*PI*(45*t+20*(1-exp(-6*t))))*exp(-1.8*t)+0.4*(random(0)*2-1)*exp(-400*t)', dur: 1.6, filter: ROOM, volume: 1.4 },
  buzzer: { expr: '0.3*(2*lt(mod(t*165,1),0.5)-1+0.6*(2*lt(mod(t*110,1),0.5)-1))*lt(t,0.22)+0.3*(2*lt(mod(t*155,1),0.5)-1+0.6*(2*lt(mod(t*104,1),0.5)-1))*between(t,0.3,0.6)', dur: 0.7, filter: 'lowpass=f=2200', volume: 0.9 },
  scratch: { expr: '(0.6*sin(2*PI*1600*(t+0.6*pow(t-0.08,2)))+0.45*(random(0)*2-1))*exp(-pow((t-0.08)/0.05,2))+0.8*(0.6*sin(2*PI*1200*(t+0.6*pow(t-0.26,2)))+0.45*(random(1)*2-1))*exp(-pow((t-0.26)/0.06,2))', dur: 0.5, filter: 'highpass=f=300,lowpass=f=5000', volume: 1 },
};

/** Vstup ffmpeg pro zvukový efekt: `-f lavfi -i <tohle>` (stereo, 48 kHz). */
export function sfxSource(kind: AiSfx): string {
  const s = SFX_SOURCES[kind];
  return `aevalsrc='${s.expr}':s=48000:d=${s.dur}${s.filter ? `,${s.filter}` : ''},volume=${s.volume},aformat=sample_fmts=fltp:channel_layouts=stereo`;
}

/** Kdy zvuk začne v čase výsledku střihu (riser končí v okamžiku `sfxAt`, ostatní v něm začínají). */
export function sfxStart(fx: Pick<AiCutFx, 'sfx' | 'sfxAt' | 'speed' | 'freeze'>): number {
  if (!fx.sfx) return 0;
  const speed = fx.speed && fx.speed > 0 ? fx.speed : 1;
  const at = fx.sfxAt ?? 0;
  const out = at / speed + (fx.freeze && at > fx.freeze.at ? fx.freeze.dur : 0);
  // Svist je nejhlasitější uprostřed: aby to bylo přesně ve střihu, musí začít dřív.
  if (fx.sfx === 'whoosh') return round2(out - 0.28);
  return round2(fx.sfx === 'riser' ? out - SFX_SOURCES.riser.dur : out);
}

// ---- efekty ve scéně: kde a kdy (obrázek nakreslí okno, položí ho ffmpeg jako překryv) -------------------

/** Klíč obrázku efektu (okno ho nakreslí jednou pro všechny stejné efekty); čáry podle poměru stran obrazu. */
export function sceneArtKey(fx: Pick<AiSceneFx, 'kind' | 'emoji' | 'text'>, frame: { w: number; h: number } = { w: 16, h: 9 }): string {
  return fx.kind === 'emoji' ? `emoji:${fx.emoji ?? ''}` : fx.kind === 'burst' ? `burst:${fx.text ?? ''}` : fx.kind === 'lines' ? `lines:${sceneArtAspect('lines', frame).toFixed(2)}` : fx.kind;
}

/** Poměr stran obrázku efektu (šířka / výška); "lines" má poměr obrazu. */
export function sceneArtAspect(kind: AiSceneKind, frame: { w: number; h: number }): number {
  return kind === 'lines' ? Math.max(0.2, frame.w / Math.max(1, frame.h)) : kind === 'burst' ? 1.25 : 1;
}

/**
 * Kam položit obrázek efektu: střed (cx, cy) a šířka (w) jako zlomky obrazu, od / do v čase výsledku
 * střihu. Šipka míří špičkou (dole uprostřed obrázku) na x, y. `shift` = o kolik vteřin klipu se
 * střih posunul (část za zastaveným snímkem).
 */
export function sceneOverlayBox(fx: AiSceneFx, frame: { w: number; h: number }, speed = 1, shift = 0): { cx: number; cy: number; w: number; from: number; to: number } {
  const sp = speed > 0 ? speed : 1;
  const from = round2(Math.max(0, (fx.at - shift) / sp));
  const to = round2(from + fx.dur);
  if (fx.kind === 'lines') return { cx: 0.5, cy: 0.5, w: 1, from, to };
  const w = fx.kind === 'arrow' ? fx.size * 0.8 : fx.kind === 'burst' ? fx.size * 1.2 : fx.size;
  const hFrac = (w * frame.w) / sceneArtAspect(fx.kind, frame) / Math.max(1, frame.h);
  const cy = fx.kind === 'arrow' ? fx.y - hFrac / 2 : fx.y;
  return { cx: round2(Math.max(0, Math.min(1, fx.x))), cy: round2(Math.max(0, Math.min(1, cy))), w: round2(Math.min(1, w)), from, to };
}
