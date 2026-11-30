/**
 * Export na sítě (YouTube, TikTok, Shorts, Reels) - sdílená čistá část:
 * rozměry, kde leží vodoznak, popis k videu, kam nahrát. Používá ji hlavní
 * proces (ffmpeg, src/main/editPlan.ts) i okno (náhled, src/renderer/socialExport.ts),
 * takže náhled sedí s výsledkem.
 */
import { gameHashtag } from './clipNaming';
import { OFFICIAL_SITE, isOfficialSite } from './kineClient';

/** Kam se exportuje: YouTube = původní formát (16:9), na výšku = 9:16 (Shorts, TikTok, Reels). */
export type SocialTarget = 'youtube' | 'vertical';
export type SocialCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export const SOCIAL_CORNERS: readonly SocialCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
/** Poloha vrstvy ve videu na výšku: levý horní roh a šířka jako podíl obrazu 9:16. */
export type SocialLayerPos = { x: number; y: number; w: number };
/**
 * Výchozí rozložení na výšku: kamera nahoře uprostřed (nad hrou, pod
 * vodoznakem), obraz v obraze dole nad popisem TikToku. Hráč si je pak
 * v náhledu přetáhne, kam chce (pamatuje se).
 */
export const SOCIAL_LAYER_DEFAULTS: Readonly<Record<'camera' | 'pip', SocialLayerPos>> = {
  camera: { x: 0.275, y: 0.17, w: 0.45 },
  pip: { x: 0.2, y: 0.66, w: 0.6 },
};
/** Šířka vrstvy na výšku: od 10 % do celé šířky. */
export const SOCIAL_LAYER_MIN_W = 0.1;
/** Srovná polohu vrstvy z uložených voleb (rozbitá čísla = výchozí). */
export function socialLayerPos(raw: unknown, fallback: SocialLayerPos): SocialLayerPos {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const n = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return { x: n(r.x, 0, 1, fallback.x), y: n(r.y, 0, 1, fallback.y), w: n(r.w, SOCIAL_LAYER_MIN_W, 1, fallback.w) };
}
/** Délka závěrečné karty (s). */
export const SOCIAL_OUTRO_SECONDS = 2.5;
/** Nejdelší video na výšku, které vezmou Shorts a Reels (TikTok víc) - jen upozornění v okně. */
export const SOCIAL_VERTICAL_MAX_SECONDS = 180;

/**
 * Rozměr výsledku. Na výšku rovnou 1080×1920 (z 1080p a víc; jinak 720×1280) -
 * TikTok a Shorts menší video zmenší a zkomprimují hůř, s plným rozměrem
 * vypadá klip ostřeji. Na šířku zůstává rozměr klipu (sudý kvůli yuv420p).
 */
export function socialFrameSize(width: number | null | undefined, height: number | null | undefined, target: SocialTarget): { w: number; h: number } {
  const srcW = width && width > 0 ? width : 1920;
  const srcH = height && height > 0 ? height : 1080;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  if (target === 'vertical') return srcH >= 900 ? { w: 1080, h: 1920 } : { w: 720, h: 1280 };
  return { w: even(srcW), h: even(srcH) };
}

/**
 * Kde leží vodoznak a jak je vysoký (px výsledku): na šířku v rohu s malým
 * okrajem, na výšku dál od horního a dolního okraje - tam má TikTok / Shorts
 * záložky, popis, jméno a tlačítka, které by ho zakryly.
 */
export function socialWatermarkLayout(frame: { w: number; h: number }, target: SocialTarget, corner: SocialCorner): { height: number; mx: number; top: number; bottom: number; left: boolean; upper: boolean } {
  const vertical = target === 'vertical';
  return {
    height: Math.max(16, Math.round(frame.h * (vertical ? 0.034 : 0.058))),
    mx: Math.round(frame.w * (vertical ? 0.05 : 0.022)),
    top: Math.round(frame.h * (vertical ? 0.085 : 0.04)),
    bottom: Math.round(frame.h * (vertical ? 0.22 : 0.04)),
    left: corner === 'top-left' || corner === 'bottom-left',
    upper: corner === 'top-left' || corner === 'top-right',
  };
}

/** Obdélník vodoznaku v pixelech výsledku (náhled v okně) - obrázek o poměru stran `ratio` (šířka / výška). */
export function socialWatermarkRect(frame: { w: number; h: number }, target: SocialTarget, corner: SocialCorner, ratio: number): { x: number; y: number; w: number; h: number } {
  const l = socialWatermarkLayout(frame, target, corner);
  const h = l.height;
  const w = Math.round(h * (ratio > 0 ? ratio : 3));
  return { x: l.left ? l.mx : frame.w - w - l.mx, y: l.upper ? l.top : frame.h - h - l.bottom, w, h };
}

/** Výchozí roh vodoznaku: na šířku vpravo dole (jako u televize), na výšku vlevo nahoře (mimo tlačítka TikToku). */
export function defaultSocialCorner(target: SocialTarget): SocialCorner {
  return target === 'vertical' ? 'top-left' : 'bottom-right';
}

/** Veřejná adresa Kine do videa a popisu: oficiální web vždy jako www.playkine.com (i ze staré adresy na vercel.app). */
export function publicSite(siteUrl: string | null | undefined): string {
  const url = String(siteUrl || OFFICIAL_SITE).replace(/\/+$/, '');
  return isOfficialSite(url) ? OFFICIAL_SITE : url;
}

/** Adresa na vodoznak a kartu bez https:// a www ("playkine.com"). */
export function socialSiteHost(siteUrl: string | null | undefined): string {
  try {
    return new URL(publicSite(siteUrl)).host.replace(/^www\./, '') || 'playkine.com';
  } catch {
    return 'playkine.com';
  }
}

/** Adresa profilu na Kine (web má /u/<jméno>), bez jména stažení appky. */
export function kineProfileUrl(siteUrl: string, username: string | null | undefined): string {
  const base = publicSite(siteUrl);
  const name = String(username ?? '').trim().replace(/^@/, '');
  return name && /^[A-Za-z0-9._-]{1,40}$/.test(name) ? `${base}/u/${encodeURIComponent(name)}` : `${base}/download`;
}

/**
 * Popis k videu na síť: název, řádek "klipnuto v Kine" s odkazem (profil
 * na Kine, jinak stažení appky) a hashtagy (#kine, hra, na výšku #shorts).
 * `line` = přeložená věta s {url}.
 */
export function socialDescription(o: { title: string; game: string | null; target: SocialTarget; siteUrl: string; username: string | null; line: string }): string {
  const url = kineProfileUrl(o.siteUrl, o.username);
  const game = o.game ? gameHashtag(o.game) : '';
  const tags = ['#kine', ...(game.length >= 2 ? [`#${game}`] : []), '#gaming', ...(o.target === 'vertical' ? ['#shorts'] : [])];
  return [o.title.trim(), '', o.line.replace('{url}', url), '', tags.join(' ')].join('\n').trim();
}

/** Kde se video nahrává (otevře se v prohlížeči). */
export const SOCIAL_UPLOAD_URLS = {
  youtube: 'https://www.youtube.com/upload',
  tiktok: 'https://www.tiktok.com/upload',
  instagram: 'https://www.instagram.com/',
} as const;
export type SocialSite = keyof typeof SOCIAL_UPLOAD_URLS;
