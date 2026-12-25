/**
 * Co přesně se ve hře stalo (0.40.0): zabití, góly, zákroky... Hry, které appce samy hlásí události (CS2,
 * Dota 2, LoL, Rocket League, Minecraft), daly dřív jen název automatického klipu - teď se čas
 * každé události uloží ke klipu a AI sestřih je dostane jako jistotu místo hádání z obrazu a zvuku.
 *
 * Čistá logika - má test (tests/aiEvents.test.mjs).
 */
import type { AudioMoments, AudioPeak } from './aiMoments';

/** Událost ze hry: kdy (ms od 1970) a co; `label` anglicky, jde do zadání pro AI. */
export type GameMoment = { at: number; label: string; big?: boolean };
/** Totéž u klipu: vteřina klipu. */
export type ClipEvent = { t: number; label: string; big?: boolean };
/** Jak dlouho se události pamatují (nejdelší klip ze zásobníku i s rezervou). */
export const EVENTS_KEEP_MS = 15 * 60_000;

const r2 = (n: number) => Math.round(n * 100) / 100;

const PLAIN: Record<string, string> = { death: 'player death', advancement: 'advancement', goal: 'goal', hatTrick: 'hat trick goal', epicSave: 'epic save', save: 'save', demo: 'demolition' };
export function eventLabel(kind: string, count = 1): string {
  if (kind === 'ace') return 'kill (ace)';
  if (kind === 'kill' || kind === 'multikill') return count > 1 ? `kill (number ${count} in a row)` : 'kill';
  return PLAIN[kind] ?? kind;
}
export const bigEvent = (kind: string, count = 1): boolean => kind === 'ace' || count >= 3 || kind === 'hatTrick' || kind === 'epicSave' || kind === 'goal';

/** Události, které padly do klipu končícího v `endMs`. */
export function clipEvents(recent: readonly GameMoment[], endMs: number, durationSeconds: number, max = 40): ClipEvent[] {
  const start = endMs - durationSeconds * 1000;
  return recent.filter((e) => e.at >= start && e.at <= endMs).slice(-max).map((e) => ({ t: r2((e.at - start) / 1000), label: e.label, ...(e.big ? { big: true } : {}) }));
}

/** Po zkrácení / zrychlení klipu (stejně jako značky nahrávky). */
export function shiftEvents(events: readonly ClipEvent[] | undefined, start: number, end: number, speed = 1): ClipEvent[] | undefined {
  const out = (events ?? []).filter((e) => e.t >= start && e.t <= end).map((e) => ({ ...e, t: r2((e.t - start) / (speed || 1)) }));
  return out.length > 0 ? out : undefined;
}

/**
 * Události spojené se změřenými údery: hra událost hlásí o chvilku později, než je slyšet, proto
 * se přichytí na úder těsně před ní. Skutečná událost je vždycky víc než rána, o které nic nevíme.
 */
export function withEvents(moments: AudioMoments | null, events: readonly ClipEvent[] | undefined, durationSeconds: number): { moments: AudioMoments | null; events: ClipEvent[] } {
  const list = (events ?? []).filter((e) => e.t >= 0 && e.t <= durationSeconds);
  if (list.length === 0) return { moments, events: [] };
  const peaks = moments?.peaks ?? [];
  const placed = list.map((e) => {
    const near = peaks.filter((p) => p.t <= e.t + 0.15 && p.t >= e.t - 0.9).sort((a, b) => b.strength - a.strength || b.t - a.t)[0];
    return { ...e, t: near ? near.t : r2(Math.max(0, e.t - 0.15)) };
  });
  const sure: AudioPeak[] = placed.map((e) => ({ t: e.t, strength: 3 as const }));
  const rest = peaks.filter((p) => !sure.some((s) => Math.abs(s.t - p.t) < 0.3)).map((p) => ({ ...p, strength: Math.min(2, p.strength) as 1 | 2 }));
  const unique = sure.filter((s, i) => sure.findIndex((x) => Math.abs(x.t - s.t) < 0.05) === i);
  return { moments: { ...(moments ?? { quiet: [] }), peaks: [...unique, ...rest].sort((a, b) => a.t - b.t) }, events: placed };
}

/** Řádek pro AI; prázdné = hra nic nehlásila. */
export function eventsText(events: readonly ClipEvent[], read = false): string {
  if (events.length === 0) return '';
  // Server bere z řádku nejvýš 300 znaků: když je událostí moc, zůstanou ty velké a poslední.
  const head = read ? '(read from the messages the game showed on screen: ' : '(reported by the game itself, certain: ';
  const tail = '; build the cuts around these moments)';
  const list = [...events].sort((a, b) => Number(!!b.big) - Number(!!a.big) || b.t - a.t);
  const used: ClipEvent[] = [];
  const line = (x: readonly ClipEvent[]) => [...x].sort((a, b) => a.t - b.t).map((e) => `${e.label} at ${e.t} s`).join(', ');
  for (const e of list) if (head.length + tail.length + line([...used, e]).length <= 295) used.push(e);
  return head + line(used) + tail;
}
