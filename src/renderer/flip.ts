/**
 * Plynulé přeskládání (FLIP): co na obrazovce zůstává, přejede ze starého místa na nové, co přibylo,
 * vyjede, co zmizelo, vybledne na svém místě. Nic se kvůli tomu nestaví znovu a hýbe se jen
 * transform / opacity - to dělá grafika, takže i stovky klipů jedou bez trhání.
 *
 *   const before = flipSnapshot(app);
 *   ...změna (třída, atribut, překreslení)...
 *   flipPlay(app, before);
 */
import { calmMotion } from './ui';

export const FLIP_MS = 380;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** Co se hýbe samostatně. Nesmí být vnořené v sobě (posun by se sečetl). */
const ITEMS: [string, (el: HTMLElement, i: number) => string][] = [
  ['.side-nav > *', (el, i) => (el.dataset.tab ? `tab:${el.dataset.tab}` : `nav:${el.className.split(' ')[0] || i}`)],
  ['.side-status > :not(.side-actions)', (el) => `status:${el.className}`],
  ['.side-actions > *', (el, i) => `action:${el.className || i}`],
  ['.section-chip', (el) => `chip:${el.dataset.section ?? el.textContent}`],
  ['.filters > *', (el, i) => `filter:${i}`],
  ['.page .clips', () => 'clips'],
  ['.settings-page > .panel, .settings-page > .simple-more', (el, i) => `panel:${el.dataset.fold ?? el.className}:${i}`],
];

type Item = { el: HTMLElement; rect: DOMRect; parent: HTMLElement | null };
export type FlipSnapshot = Map<string, Item>;

function collect(root: ParentNode): FlipSnapshot {
  const out: FlipSnapshot = new Map();
  for (const [selector, key] of ITEMS)
    [...root.querySelectorAll<HTMLElement>(selector)].forEach((el, i) => {
      if (el.classList.contains('flip-ghost') || el.offsetParent === null) return;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight && rect.bottom > 0) out.set(key(el, i), { el, rect, parent: el.parentElement });
    });
  return out;
}

export function flipSnapshot(root: ParentNode): FlipSnapshot | null {
  return calmMotion() ? null : collect(root);
}

/** Rozjede pohyb; vrací, jak dlouho poběží (ms) - 0, když není co hýbat nebo jsou animace vypnuté. */
export function flipPlay(root: ParentNode, before: FlipSnapshot | null): number {
  if (!before) return 0;
  root.querySelectorAll('.flip-ghost').forEach((g) => g.remove());
  const after = collect(root);
  let moved = 0;
  for (const [key, now] of after) {
    const was = before.get(key);
    if (!was) {
      // Přibylé položky naběhnou, až se jim ostatní začnou uhýbat - jinak by se texty na okamžik překrývaly.
      const side = key.startsWith('tab:') || key.startsWith('action:');
      now.el.animate([{ opacity: 0, transform: side ? 'translateX(-14px)' : 'translateY(-10px)' }, { opacity: 1, transform: 'none' }], { duration: FLIP_MS * 0.7, delay: FLIP_MS * 0.3, easing: EASE, fill: 'backwards' });
      moved++;
      continue;
    }
    const dx = was.rect.left - now.rect.left;
    const dy = was.rect.top - now.rect.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    now.el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: FLIP_MS, easing: EASE });
    moved++;
  }
  for (const [key, was] of before) {
    if (after.has(key)) continue;
    // Rodič mohl zmizet s překreslením - pak není kam kopii dát.
    const parent = was.parent?.isConnected ? was.parent : null;
    if (!parent) continue;
    const ghost = was.el.cloneNode(true) as HTMLElement;
    ghost.classList.add('flip-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.cssText += `;display:flex !important;position:absolute;left:0;top:0;margin:0;width:${was.rect.width}px;height:${was.rect.height}px;pointer-events:none;`;
    parent.append(ghost);
    const at = ghost.getBoundingClientRect();
    ghost.style.left = `${was.rect.left - at.left}px`;
    ghost.style.top = `${was.rect.top - at.top}px`;
    const run = ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-14px)' }], { duration: FLIP_MS * 0.55, easing: 'ease-out', fill: 'forwards' });
    run.onfinish = run.oncancel = () => ghost.remove();
    moved++;
  }
  return moved > 0 ? FLIP_MS : 0;
}
