/**
 * Efekty AI sestřihu - co AI (nebo hráč v plánu) může u střihu nastavit a jak to appka vyrobí
 * v ffmpeg: rychlost (zpomalení / zrychlení), přiblížení (i pomalé najetí), barevný filtr,
 * přechod na začátku střihu, otřes obrazu a krátký nápis přes obraz. Plus styly sestřihu
 * (předvolby jako u Higgsfieldu - jedno kliknutí a AI ví, jak má video vypadat).
 *
 * Všechno je čistá logika (tvar dat, kontrola cizích dat, texty pro AI, filtry ffmpeg, náhled
 * v CSS) - test: tests/aiEffects.test.mjs. Vyrábí se v src/main/editPlan.ts (trimArgs `look`).
 */

export const AI_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const AI_FILTERS = ['vivid', 'warm', 'cold', 'bw', 'vintage', 'dramatic', 'cinematic'] as const;
export type AiFilter = (typeof AI_FILTERS)[number];
export const AI_TRANSITIONS = ['fade', 'flash'] as const;
export type AiTransition = (typeof AI_TRANSITIONS)[number];
export const AI_FOCUS = ['center', 'top', 'bottom', 'left', 'right'] as const;
export type AiFocus = (typeof AI_FOCUS)[number];
export const AI_ZOOM_MAX = 1.8;
export const AI_TEXT_MAX = 40;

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
};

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
  return out;
}

export function hasFx(fx: AiCutFx): boolean {
  return Object.keys(sanitizeCutFx(fx)).length > 0;
}

/** Délka střihu ve výsledku (se zrychlením / zpomalením). */
export function cutOutputSeconds(cut: { start: number; end: number } & AiCutFx): number {
  return Math.max(0, cut.end - cut.start) / (cut.speed && cut.speed > 0 ? cut.speed : 1);
}

// ---- texty pro AI ---------------------------------------------------------------------------------

/** Co AI smí u střihu nastavit (anglicky - AI tomu rozumí nejlíp). Stejný text je na serveru Kine. */
export const AI_FX_PROMPT = [
  'Optional effects per cut - use them like a professional editor, only where they make the moment better (most cuts need none):',
  '"speed": 0.5 or 0.75 slow motion for the single best moment or an epic play, 1.25-2 to speed up boring walking or waiting;',
  '"zoom": 1.1-1.6 punch-in on a reaction, a face cam or a detail, with "focus": "center" | "top" | "bottom" | "left" | "right" (where the thing is) and "push": true for a slow push-in during the cut;',
  '"filter": "vivid" | "warm" | "cold" | "bw" | "vintage" | "dramatic" | "cinematic" - keep one filter for the whole video unless there is a reason (black-and-white flashback, dramatic fail);',
  '"transition": "fade" (from black, calm) or "flash" (white flash, hype) at the start of the cut;',
  '"shake": true for an impact (explosion, kill, crash, jump scare);',
  '"text": a short on-screen title for the start of the cut (max 40 characters, in the same language as the title) - only for key moments, not on every cut.',
].join(' ');

export const AI_STYLES = ['auto', 'pro', 'tiktok', 'cinematic', 'meme', 'calm'] as const;
export type AiStyle = (typeof AI_STYLES)[number];

/** Styly sestřihu (předvolby) - co přesně se AI řekne. Stejné texty jsou na serveru Kine (lib/kineAi.ts). */
export const AI_STYLE_PROMPTS: Record<AiStyle, string> = {
  auto: '',
  pro: 'Style: make it look like a professional edit - a strong hook, tight cuts without dead air, punch-in zooms on reactions, slow motion on the best moment, flash transitions on big moments, one consistent vivid or cinematic filter and short titles for key moments.',
  tiktok: 'Style: fast vertical-video pace - very short cuts (2-6 s), start with the most surprising moment, speed up anything slow, flash transitions, punch-in zooms and short punchy titles.',
  cinematic: 'Style: cinematic - longer calm cuts, fade transitions, the cinematic filter, slow push-in zooms and slow motion on the highlight; no meme titles.',
  meme: 'Style: meme edit - build up to the funny moment, then punch-in zoom with shake on the reaction, freeze-like slow motion, funny short titles; exaggerate the comedy.',
  calm: 'Style: calm and natural - few effects, no shakes or flashes, gentle fades only, keep conversations whole.',
};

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
};

/**
 * Filtry ffmpeg pro efekty střihu. `base` jde na obraz hry (po výřezu a rychlosti, před překryvy,
 * kamerou a titulky - ty se nepřibližují), `end` úplně nakonec (přechod přes celý obraz).
 * `frame` = rozměr obrazu v tu chvíli (sudá čísla), `fps` snímková frekvence, `seconds` délka výsledku.
 */
export function fxFilters(fx: AiCutFx, frame: { w: number; h: number }, fps: number, seconds: number): { base: string[]; end: string[] } {
  const base: string[] = [];
  const end: string[] = [];
  const w = Math.max(2, Math.floor(frame.w / 2) * 2);
  const h = Math.max(2, Math.floor(frame.h / 2) * 2);
  const zoom = fx.zoom && fx.zoom >= 1.05 ? Math.min(AI_ZOOM_MAX, fx.zoom) : 0;
  const p = focusPoint(fx.focus);
  if (zoom && fx.push) {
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
  if (fx.filter) base.push(FILTERS[fx.filter]);
  if (fx.transition === 'fade') end.push(`fade=t=in:st=0:d=${Math.min(0.4, seconds / 3).toFixed(2)}`);
  else if (fx.transition === 'flash') end.push(`fade=t=in:st=0:d=${Math.min(0.2, seconds / 4).toFixed(2)}:color=white`);
  return { base, end };
}

/** Roztmívačka zvuku k přechodu ze tmy (záblesk zvuk nemění). */
export function fxAudioFilters(fx: AiCutFx, seconds: number): string[] {
  return fx.transition === 'fade' ? [`afade=t=in:st=0:d=${Math.min(0.4, seconds / 3).toFixed(2)}`] : [];
}

/** Nápis střihu do titulků ASS (od začátku výsledku střihu, 1,8 s, nebo kratší střih). */
export function fxTitle(fx: AiCutFx, seconds: number): { t0: number; t1: number; text: string } | null {
  if (!fx.text) return null;
  return { t0: 0.1, t1: round2(Math.max(0.6, Math.min(1.9, seconds - 0.1))), text: fx.text };
}

// ---- náhled v okně (přibližně, přes CSS) ---------------------------------------------------------------

const CSS_FILTERS: Record<AiFilter, string> = {
  vivid: 'saturate(1.35) contrast(1.06)',
  warm: 'sepia(0.18) saturate(1.15)',
  cold: 'hue-rotate(-12deg) saturate(1.05) brightness(1.02)',
  bw: 'grayscale(1) contrast(1.12)',
  vintage: 'sepia(0.45) contrast(0.95) saturate(0.85)',
  dramatic: 'contrast(1.22) saturate(0.85) brightness(0.96)',
  cinematic: 'contrast(1.08) saturate(0.92) hue-rotate(-4deg)',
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
