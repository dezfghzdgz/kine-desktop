/**
 * Dlouhé vysvětlivky na jednu větu: zbytek se ukáže po kliknutí na „Více“. Dělá to jedno místo pro celé okno -
 * hlídá, co se vykreslí, a zkrátí každý šedý text delší než dva řádky. Rozbalené zůstane rozbalené i po
 * překreslení. Krátké texty, chyby a texty, bez kterých by souhlas nedával smysl (`data-full`), nechá být.
 */
const LONG = 110;
const WHERE = '.hint, .faint, .sub, .kine-ai-what';
const open = new Set<string>();

/** Kde text říznout: konec první věty, když po ní ještě něco podstatného je; jinak null. */
export function firstSentence(text: string): { lead: string; rest: string } | null {
  const clean = text.trim();
  if (clean.length < LONG) return null;
  const re = /[.!?…:](?=\s+\p{Lu}|\s+[„"“(])|: | [–-] /gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const at = m.index + (m[0].startsWith(' ') ? 0 : 1);
    if (at < 18) continue;
    if (clean.length - at < 25) return null;
    if (at <= 150) return { lead: clean.slice(0, at).replace(/[:\s]+$/, ''), rest: clean.slice(at).trim() };
    break;
  }
  return null;
}

function shorten(el: HTMLElement, t: (key: 'moreText' | 'lessText') => string): void {
  if (el.dataset.more || el.closest('[data-full], .ai-error, [role="alert"], .toast, label, .help-text')) return;
  // Jen čistý text, před ním smí být ikona.
  const nodes = [...el.childNodes].filter((n) => n.nodeType !== Node.TEXT_NODE || n.textContent!.trim() !== '');
  const last = nodes.pop();
  if (!last || last.nodeType !== Node.TEXT_NODE || nodes.some((n) => !(n instanceof SVGElement))) return;
  const text = (last.textContent ?? '').trim();
  const cut = firstSentence(text);
  if (!cut) return;
  el.dataset.more = '1';
  const draw = () => {
    const on = open.has(text);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'more-text';
    button.textContent = t(on ? 'lessText' : 'moreText');
    button.setAttribute('aria-expanded', String(on));
    button.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (on) open.delete(text);
      else open.add(text);
      draw();
      el.querySelector<HTMLElement>('.more-text')?.focus({ preventScroll: true });
    };
    el.replaceChildren(...nodes, nodes.length > 0 ? ' ' : '', on ? `${text} ` : `${cut.lead} `, button);
  };
  draw();
}

export function watchLongTexts(root: HTMLElement, t: (key: 'moreText' | 'lessText') => string): void {
  const pass = (node: HTMLElement) => {
    if (node.matches?.(WHERE)) shorten(node, t);
    node.querySelectorAll?.<HTMLElement>(WHERE).forEach((el) => shorten(el, t));
  };
  pass(root);
  // Před vykreslením (stejný krok jako změna), ať dlouhý text ani neproblikne.
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) if (n instanceof HTMLElement && n.isConnected) pass(n);
  }).observe(root, { childList: true, subtree: true });
}
