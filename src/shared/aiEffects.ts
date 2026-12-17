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
export const AI_TRANSITIONS = ['fade', 'flash', 'dissolve', 'dip', 'wipe', 'slide', 'circle', 'zoom', 'blur', 'pixel', 'glitch'] as const;
export type AiTransition = (typeof AI_TRANSITIONS)[number];
/**
 * Přechody, které se prolínají s koncem předchozího střihu (ffmpeg xfade - oba obrazy jsou chvíli
 * vidět naráz, jako ve střižně): druh v ffmpeg a délka. Ostatní (fade, flash, glitch) se dělají jen
 * na začátku střihu samotného. U úplně prvního střihu není s čím prolínat - viz soloTransition.
 */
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
  return out;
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
  return Math.max(0, cut.end - cut.start) / (cut.speed && cut.speed > 0 ? cut.speed : 1) + (cut.freeze?.dur ?? 0) + (cut.card?.dur ?? 0);
}

// ---- texty pro AI ---------------------------------------------------------------------------------

/** Co AI smí u střihu nastavit (anglicky - AI tomu rozumí nejlíp). Stejný text je na serveru Kine. */
export const AI_FX_PROMPT = [
  'Optional effects per cut - use them like a professional editor, only where they make the moment better (most cuts need none):',
  '"speed": 0.5 or 0.75 slow motion for the single best moment or an epic play, 1.25-2 to speed up boring walking or waiting;',
  '"zoom": 1.1-1.6 punch-in on a reaction, a face cam or a detail, with "focus": "center" | "top" | "bottom" | "left" | "right" (where the thing is) and "push": true for a slow push-in during the cut;',
  '"filter": "vivid" | "warm" | "cold" | "bw" | "vintage" | "dramatic" | "cinematic" - keep one filter for the whole video unless there is a reason (black-and-white flashback, dramatic fail);',
  '"transition": how this cut begins - "dissolve" (cross-dissolve with the previous cut: time passing, calm, emotional), "dip" (dip to black between two cuts: end of a scene, a new chapter), "fade" (from black), "flash" (white flash, hype), "wipe" or "slide" (the new picture pushes the old one away: change of place or topic), "zoom" (zoom transition, energetic), "blur" (whip blur, fast), "circle" (iris opening, playful), "pixel" (pixelate, gaming / retro), "glitch" (digital glitch, a fail or something breaking). A plain cut (no transition) is the default and is right for most cuts; pick one or two kinds per video and stay consistent;',
  '"card": {"text": short text (max 60 characters, same language as the title; may be empty for a silent black pause), "dur": 0.8-3 seconds} - a black screen with centered text shown BEFORE this cut, like a chapter card in a film ("3 hours later", "Round 2", a name of the part); use it only between real parts of the story, usually 0-2 per video;',
  '"shake": true for an impact (explosion, kill, crash, jump scare);',
  '"text": a short on-screen title for the start of the cut (max 40 characters, in the same language as the title) - only for key moments, not on every cut;',
  '"sfx": a sound effect - "whoosh" (fast transition), "boom" (big impact, kill, explosion, drop), "hit" (punch, hit, headshot), "ding" (success, achievement), "riser" (tension that ends exactly at "sfxAt", e.g. right before the best moment), "glitch", "shutter" (photo moment, freeze), "pop" (something appears), "bass" (deep drop), "buzzer" (fail, mistake), "scratch" (record scratch - sudden stop, freeze, awkward moment) - with "sfxAt": seconds from the start of the cut (default 0);',
  '"scene": up to 3 visual effects drawn over the picture: [{"kind": "ring" (circle around something) | "arrow" (arrow pointing at something; x,y = its tip) | "emoji" (with "emoji": one of 😂 💀 🔥 😱 👀 😎 🤯 💯 ❤️ 👑 🤡 😭) | "burst" (comic explosion with a short "text", max 12 characters, e.g. "BOOM!") | "lines" (speed lines around the whole picture), "x": 0-1, "y": 0-1 (where the thing is on screen, from the left and from the top - only if you saw it in the frames or the video; otherwise use "emoji", "burst" or "lines" near the middle), "size": 0.08-0.4 (width as a part of the picture), "at": seconds from the start of the cut, "dur": seconds}];',
  '"freeze": {"at": seconds from the start of the cut, "dur": 0.8-2, "draw": what to draw on the frozen picture in a few words (optional, e.g. "a huge crown on the player")} - the picture stops for a moment, great for the funniest or most epic instant (at most 1-2 per video).',
].join(' ');

export const AI_STYLES = ['auto', 'pro', 'tiktok', 'cinematic', 'meme', 'calm'] as const;
export type AiStyle = (typeof AI_STYLES)[number];

/** Styly sestřihu (předvolby) - co přesně se AI řekne. Stejné texty jsou na serveru Kine (lib/kineAi.ts). */
export const AI_STYLE_PROMPTS: Record<AiStyle, string> = {
  auto: '',
  pro: 'Style: make it look like a professional edit - a strong hook, tight cuts without dead air, punch-in zooms on reactions, slow motion on the best moment, flash transitions with "whoosh" or "boom" sounds on big moments, one consistent vivid or cinematic filter, short titles for key moments and a ring or arrow on the important thing.',
  tiktok: 'Style: fast vertical-video pace - very short cuts (2-6 s), start with the most surprising moment, speed up anything slow, flash transitions, punch-in zooms, "whoosh" and "pop" sounds, emoji reactions and short punchy titles.',
  cinematic: 'Style: cinematic - longer calm cuts, "dissolve" transitions between scenes and a "dip" to black before the final part, fade transitions, the cinematic filter, slow push-in zooms and slow motion on the highlight, a "riser" before it and a deep "bass" on it; no meme titles, no emoji.',
  meme: 'Style: meme edit - build up to the funny moment, then punch-in zoom with shake on the reaction, a freeze with a drawing and a "scratch" sound, "buzzer" on fails, emoji (💀 😂 🤡) and bursts, funny short titles; exaggerate the comedy.',
  calm: 'Style: calm and natural - few effects, no shakes, flashes or sound effects, gentle fades only, keep conversations whole.',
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

// ---- zvukové efekty: vyrobí je ffmpeg (aevalsrc), žádné cizí nahrávky ------------------------------------

/** Rovnice zvuku pro ffmpeg aevalsrc (mono, 48 kHz), délka a dofiltrování. Hlasitosti zhruba srovnané. */
export const SFX_SOURCES: Record<AiSfx, { expr: string; dur: number; filter?: string; volume: number }> = {
  whoosh: { expr: '(random(0)*2-1)*pow(sin(PI*t/0.6),2)', dur: 0.6, filter: 'highpass=f=500,lowpass=f=6000', volume: 0.9 },
  boom: { expr: '0.95*sin(2*PI*(42*t+12*(1-exp(-6*t))))*exp(-3*t)+0.5*(random(0)*2-1)*exp(-25*t)', dur: 1.3, filter: 'lowpass=f=2500', volume: 1 },
  hit: { expr: '0.9*sin(2*PI*110*t)*exp(-14*t)+0.6*(random(0)*2-1)*exp(-35*t)', dur: 0.4, volume: 0.9 },
  ding: { expr: '0.5*sin(2*PI*1568*t)*exp(-4*t)+0.25*sin(2*PI*3136*t)*exp(-7*t)', dur: 1.2, volume: 1.3 },
  riser: { expr: '(0.35*sin(2*PI*(180*t+220*t*t))+0.3*(random(0)*2-1))*pow(t/1.6,2)', dur: 1.6, filter: 'highpass=f=250', volume: 1.2 },
  glitch: { expr: '0.45*(2*lt(mod(t*(220+660*floor(mod(t*25,3))),1),0.5)-1)*lt(mod(t,0.09),0.055)', dur: 0.5, filter: 'lowpass=f=4000', volume: 1.2 },
  shutter: { expr: '(random(0)*2-1)*(exp(-70*t)+0.7*exp(-70*abs(t-0.09))*gte(t,0.09))', dur: 0.3, filter: 'highpass=f=1500', volume: 0.8 },
  pop: { expr: '0.8*sin(2*PI*(500*t+12*(1-exp(-40*t))))*exp(-22*t)', dur: 0.25, volume: 0.8 },
  bass: { expr: '0.95*sin(2*PI*(55*t-8*t*t))*exp(-1.1*t)', dur: 1.8, filter: 'lowpass=f=220', volume: 1 },
  buzzer: { expr: '0.35*(2*lt(mod(t*150,1),0.5)-1)*lt(t,0.75)', dur: 0.8, filter: 'lowpass=f=1800', volume: 1.2 },
  scratch: { expr: '0.45*(random(0)*2-1)*abs(sin(2*PI*5*t))+0.35*sin(2*PI*(260*t+40*sin(2*PI*5*t)))*abs(sin(2*PI*5*t))', dur: 0.55, filter: 'bandpass=f=1200:width_type=o:w=2', volume: 1.5 },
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
