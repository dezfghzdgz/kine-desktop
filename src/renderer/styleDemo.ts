/**
 * Co styl AI sestřihu s klipem udělá: krátká věta a malá pohyblivá ukázka (jen CSS). Ukazuje se pod řadou
 * stylů - pro styl, na který se najede, jinak pro vybraný.
 */
import type { AiStyle } from '../shared/aiEffects';
import { h } from './ui';

export function styleDemo(style: AiStyle, text: string): HTMLElement {
  const words = style === 'words' ? ['GO', 'BIG'] : style === 'story' ? ['“now', 'or', 'never”'] : style === 'meme' ? ['?!'] : [];
  return h(
    'div',
    { class: 'style-info', 'aria-live': 'polite' },
    h('div', { class: `style-demo sd-${style}`, 'aria-hidden': 'true' },
      h('div', { class: 'sd-cam' }, h('i', { class: 'sd-a' }), h('i', { class: 'sd-b' }), h('i', { class: 'sd-c' })),
      h('i', { class: 'sd-flash' }),
      h('i', { class: 'sd-bar top' }),
      h('i', { class: 'sd-bar' }),
      h('span', { class: 'sd-words' }, ...words.map((w) => h('b', {}, w)))
    ),
    h('p', {}, text)
  );
}
