/**
 * Čekání na AI: devět teček v barvě appky, pohyb podle toho, co se zrovna děje - poslouchá (vlnění jako hlas),
 * vybírá (obíhají), vyrábí (přelévají se doprava). Jen CSS; když se hraje a okno není vepředu, stojí (data-away).
 */
import { h } from './ui';

export type WorkKind = 'listen' | 'think' | 'make';
export function workKind(stage: string): WorkKind {
  return stage === 'speech' || stage === 'music' || stage === 'watch' || stage === 'timing' ? 'listen' : stage === 'render' || stage === 'draw' ? 'make' : 'think';
}
export const workDots = (kind: WorkKind): HTMLElement => h('span', { class: 'work-dots', 'data-kind': kind, 'aria-hidden': 'true' }, ...Array.from({ length: 9 }, (_, i) => h('i', { style: `--i:${i}` })));
