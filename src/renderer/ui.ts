import type { Clip, Lang } from '../shared/types';
import { LOCALES, type Key } from '../shared/i18n';
import { formatBytes, formatDuration } from '../shared/clipNaming';

/** Malý stavitel prvků - bez knihovny, stránky jsou jednoduché. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = String(value);
    else if (key === 'style' && typeof value === 'string') el.setAttribute('style', value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'value' || key === 'muted' || key === 'autoplay' || key === 'controls') (el as any)[key] = value;
    else el.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Cesta k souboru jako adresa pro <img> / <video>. */
export function fileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  // encodeURI nechává # a ? - v názvu hry být můžou a rozbily by adresu.
  return encodeURI(normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

/** Klip na výšku (9:16 export, telefon)? */
export function isPortrait(clip: Pick<Clip, 'width' | 'height'>): boolean {
  return !!clip.width && !!clip.height && clip.height > clip.width;
}

/**
 * Náhled do karty: rámeček je vždycky 16:9 (mřížka se nerozhodí). Klip na
 * výšku je uprostřed celý a kolem je jeho rozmazaná kopie - jako na
 * YouTube Shorts v počítači - plus štítek 9:16.
 */
export function thumbImages(clip: Pick<Clip, 'thumb' | 'width' | 'height'>, lazy = true): HTMLElement[] {
  if (!clip.thumb) return [];
  const src = fileUrl(clip.thumb);
  const attrs = lazy ? { loading: 'lazy', decoding: 'async' } : {};
  if (!isPortrait(clip)) return [h('img', { src, alt: '', ...attrs })];
  return [
    h('img', { src, alt: '', class: 'thumb-bg', 'aria-hidden': 'true', ...attrs }),
    h('img', { src, alt: '', class: 'thumb-fg', ...attrs }),
    h('span', { class: 'ratio-badge' }, '9:16'),
  ];
}

export function clipMeta(clip: Clip, lang: Lang): string {
  const date = new Date(clip.createdAt);
  const when = date.toLocaleString(LOCALES[lang] ?? 'en-GB', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  const parts = [when, formatDuration(clip.durationSeconds), formatBytes(clip.sizeBytes)];
  if (clip.width && clip.height) parts.push(`${clip.width}×${clip.height}`);
  return parts.join(' · ');
}

export function formatDate(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleDateString(LOCALES[lang] ?? 'en-GB');
}

/**
 * Chyby z hlavního procesu chodí jako kódy ("bad-credentials"); tady se
 * z nich stane text v jazyce hráče. Neznámý kód se ukáže tak, jak přišel.
 */
export function errorText(err: unknown, t: (key: Key, vars?: Record<string, string | number>) => string): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Electron obaluje chyby z hlavního procesu: "Error invoking remote method '...': Error: text"
  const message = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const codes: Record<string, Key> = {
    'bad-credentials': 'authErrBadCredentials',
    'email-not-confirmed': 'authErrEmailNotConfirmed',
    'rate-limit': 'authErrRateLimit',
    'link-expired': 'authErrLinkExpired',
    'browser-timeout': 'authErrBrowserTimeout',
    cancelled: 'authErrCancelled',
    'bad-state': 'authErrBadState',
  };
  if (codes[message]) return t(codes[message]);
  if (message.startsWith('no-config:')) return t('authErrNoConfig', { message: message.slice('no-config:'.length) });
  return message;
}

export { formatDuration, formatBytes };

// ---- drobné pohyby (0.36.2) ------------------------------------------------------------------------

/** Omezené animace v systému, nebo Klidný režim ve Vzhledu. */
export const calmMotion = () => document.documentElement.dataset.calm === '1' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Jak dlouho se drží tlačítko na mazání nadobro (ms). Stejně dlouho jako na webu (components/HoldButton.tsx). */
export const HOLD_MS = 900;
let holdingNow = 0;
let afterHold: (() => void) | null = null;
/** Drží se právě tlačítko? Překreslení okna by ho hráči vytrhlo z ruky - zavolá se až po puštění. */
export function whileHolding(later: () => void): boolean {
  if (holdingNow === 0) return false;
  afterHold = later;
  return true;
}

/**
 * Tlačítko, které se musí podržet: plní se a teprve plné udělá, co má. Myš, prst i klávesnice
 * (podržet Enter / mezerník); čtečky obrazovky posílají klik bez držení - ten platí hned.
 */
export function holdButton(props: Record<string, unknown>, onDone: () => void, ...children: (Node | string | null)[]): HTMLButtonElement {
  let timer = 0;
  let byPointer = false;
  const stop = (nudge: boolean) => {
    if (!timer) return;
    window.clearTimeout(timer);
    timer = 0;
    btn.classList.remove('holding');
    if (nudge) btn.classList.add('nudge');
    holdingNow = 0;
    const next = afterHold;
    afterHold = null;
    next?.();
  };
  const start = () => {
    if (btn.disabled || timer) return;
    btn.classList.remove('nudge');
    btn.classList.add('holding');
    holdingNow = 1;
    timer = window.setTimeout(() => {
      stop(false);
      onDone();
    }, HOLD_MS);
  };
  const isKey = (e: KeyboardEvent) => e.key === 'Enter' || e.key === ' ';
  const btn = h('button', {
    ...props,
    class: `hold-btn ${String(props.class ?? '')}`,
    onpointerdown: (e: PointerEvent) => { if (e.button === 0) { byPointer = true; start(); } },
    onpointerup: () => stop(true),
    onpointerleave: () => stop(true),
    onpointercancel: () => stop(false),
    onblur: () => stop(false),
    oncontextmenu: (e: Event) => e.preventDefault(),
    onanimationend: () => btn.classList.remove('nudge'),
    onkeydown: (e: KeyboardEvent) => { if (isKey(e)) { e.preventDefault(); if (!e.repeat) start(); } },
    onkeyup: (e: KeyboardEvent) => { if (isKey(e)) { e.preventDefault(); stop(true); } },
    onclick: (e: MouseEvent) => {
      const pointer = byPointer;
      byPointer = false;
      if (!pointer && e.detail === 0) onDone();
    },
  }, ...children) as HTMLButtonElement;
  btn.style.setProperty('--hold-ms', `${HOLD_MS}ms`);
  return btn;
}

type GlideRect = { x: number; y: number; w: number; h: number };
const GLIDE_MS = 220;
export const glideRect = (el: HTMLElement): GlideRect => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
/** Proužek / podbarvení vybrané položky přejede ze starého místa na nové. Jen po dobu pohybu - jinak platí běžný styl. */
export function glide(group: HTMLElement, from: GlideRect, to: HTMLElement, elapsed = 0): void {
  if (calmMotion() || from.w === 0 || to.offsetWidth === 0) return;
  group.querySelector(':scope > .glide-pill')?.remove();
  const pill = h('i', { class: 'glide-pill', 'aria-hidden': 'true' });
  group.append(pill);
  group.classList.add('gliding');
  const frame = (r: GlideRect) => ({ transform: `translate(${r.x}px, ${r.y}px)`, width: `${r.w}px`, height: `${r.h}px` });
  const run = pill.animate([frame(from), frame(glideRect(to))], { duration: GLIDE_MS, easing: 'cubic-bezier(0.3, 0.9, 0.3, 1)' });
  if (elapsed > 0) run.currentTime = elapsed;
  const done = () => {
    pill.remove();
    if (!group.querySelector(':scope > .glide-pill')) group.classList.remove('gliding');
  };
  run.onfinish = done;
  run.oncancel = done;
}
/**
 * Skupiny, které se při překreslení okna staví znovu ([data-glide="jméno"]): pamatuje se, kde byla
 * vybraná položka, a když je po překreslení jiná, přejede se na ni (i přes další překreslení v průběhu).
 */
const glideMemory = new Map<string, { index: number; rect: GlideRect; from: GlideRect; at: number }>();
export function glideRebuilt(root: ParentNode): void {
  for (const group of root.querySelectorAll<HTMLElement>('[data-glide]')) {
    const items = [...group.children].filter((c): c is HTMLElement => c instanceof HTMLElement && !c.classList.contains('glide-pill'));
    const index = items.findIndex((c) => c.classList.contains('active'));
    if (index < 0) continue;
    const key = group.dataset.glide as string;
    const rect = glideRect(items[index]);
    const prev = glideMemory.get(key);
    const now = performance.now();
    if (!prev) glideMemory.set(key, { index, rect, from: rect, at: -GLIDE_MS });
    else {
      if (prev.index !== index) Object.assign(prev, { index, from: prev.rect, at: now });
      prev.rect = rect;
      if (now - prev.at < GLIDE_MS) glide(group, prev.from, items[index], now - prev.at);
    }
  }
}
