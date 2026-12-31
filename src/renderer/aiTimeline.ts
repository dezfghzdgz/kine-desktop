/**
 * Časová osa AI sestřihu (0.38.0) - malá střižna nad plánem: stopa střihů (přetažením pořadí, za
 * kraje délka), stopa efektů (bločky na svém čase, jdou posouvat a mazat) a stopa hudby s dobami a
 * dropem. Osa sama nic nepřehrává - jen mění plán a hlásí, co se stalo (aiEditDialog.ts).
 */
import type { AiCut, AiPlan } from '../shared/aiEdit';
import { cutOutputSeconds, cutTimeIn, cutTimeOut, sanitizeCutFx, shiftCutStart, type AiCutFx } from '../shared/aiEffects';
import { icon, type IconName } from './icons';
import { clear, formatDuration, h } from './ui';

export const MIN_CUT = 0.4;
/** Jeden bloček na stopě efektů: co to je, kde začíná a jak dlouho trvá (vteřiny klipu od začátku střihu). */
export type FxChip = { key: string; type: 'hit' | 'ramp' | 'sfx' | 'scene' | 'freeze' | 'detail' | 'insert' | 'text' | 'word'; index: number; at: number; dur: number; movable: boolean };

export function fxChips(cut: AiCut): FxChip[] {
  const fx = sanitizeCutFx(cut);
  const out: FxChip[] = [];
  if (fx.text) out.push({ key: 'text', type: 'text', index: 0, at: 0, dur: 1.8, movable: false });
  fx.words?.list.forEach((x, index) => out.push({ key: `word${index}`, type: 'word', index, at: x.at, dur: 0.25, movable: true }));
  fx.hits?.forEach((x, index) => out.push({ key: `hit${index}`, type: 'hit', index, at: x.at, dur: 0.3, movable: true }));
  if (fx.ramp) out.push({ key: 'ramp', type: 'ramp', index: 0, at: fx.ramp.at, dur: 0.4, movable: true });
  if (fx.freeze) out.push({ key: 'freeze', type: 'freeze', index: 0, at: fx.freeze.at, dur: 0, movable: true });
  if (fx.detail) out.push({ key: 'detail', type: 'detail', index: 0, at: fx.detail.at, dur: fx.detail.dur, movable: true });
  if (fx.insert) out.push({ key: 'insert', type: 'insert', index: 0, at: fx.insert.at, dur: fx.insert.dur, movable: true });
  fx.scene?.forEach((x, index) => out.push({ key: `scene${index}`, type: 'scene', index, at: x.at, dur: x.dur, movable: true }));
  if (fx.sfx) out.push({ key: 'sfx', type: 'sfx', index: 0, at: fx.sfxAt ?? 0, dur: 0.4, movable: true });
  return out;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** Efekty střihu po posunutí / smazání jednoho bločku (`at` null = smazat). */
export function patchChip(cut: AiCut, chip: Pick<FxChip, 'type' | 'index'>, at: number | null): Partial<AiCutFx> {
  const fx = sanitizeCutFx(cut);
  const t = at === null ? 0 : r2(Math.max(0, Math.min(cut.end - cut.start - 0.05, at)));
  const list = <X extends { at: number }>(items: X[] | undefined) => {
    const next = (items ?? []).flatMap((x, i) => (i !== chip.index ? [x] : at === null ? [] : [{ ...x, at: t }]));
    return next.length > 0 ? next : undefined;
  };
  switch (chip.type) {
    case 'hit':
      return { hits: list(fx.hits) };
    case 'scene':
      return { scene: list(fx.scene) };
    case 'sfx':
      return at === null ? { sfx: undefined, sfxAt: undefined } : { sfxAt: t };
    case 'word': {
      const words = list(fx.words?.list);
      return { words: words && fx.words ? { ...fx.words, list: words } : undefined };
    }
    case 'text':
      return at === null ? { text: undefined, textStyle: undefined } : {};
    default: {
      const value = fx[chip.type];
      return { [chip.type]: at === null || !value ? undefined : { ...value, at: t } };
    }
  }
}

/** Rozdělí střih v čase klipu `at` (od začátku střihu); efekty připadnou té půlce, do které patří. */
export function splitCut(cut: AiCut, at: number): [AiCut, AiCut] | null {
  const length = cut.end - cut.start;
  if (at < MIN_CUT || length - at < MIN_CUT) return null;
  const mine = (keep: (t: number) => boolean, c: AiCut): AiCut => {
    const out = { ...c };
    for (const chip of [...fxChips(c)].reverse()) if (chip.movable && !keep(chip.at)) Object.assign(out, patchChip(out, chip, null));
    return JSON.parse(JSON.stringify(out)) as AiCut;
  };
  const left = mine((t) => t < at, { ...cut, end: r2(cut.start + at) });
  const right = shiftCutStart(mine((t) => t >= at, cut), at);
  delete right.transition;
  delete right.card;
  delete right.text;
  delete right.textStyle;
  return [left, right];
}

export type Timeline = { el: HTMLElement; draw: () => void; playhead: (out: number) => void; zoom: (factor: number) => void; choose: (cut: number, chip: string | null) => void; selected: () => { cut: number; chip: string | null } };

export function createTimeline(o: {
  t: (key: any, vars?: Record<string, string | number>) => string;
  plan: () => AiPlan;
  clip: (id: string) => { title: string; durationSeconds: number; thumb: string | null };
  chipLabel: (cut: AiCut, chip: FxChip) => { icon: IconName; text: string };
  transitionLabel: (cut: AiCut) => string;
  /** Řádky řeči klipu (vteřiny klipu) - pod střihem je vidět, kde se mluví. */
  speech?: (clip: string) => readonly { t0: number; t1: number }[];
  /** Doby a drop hudby (čas videa); null = bez hudby nebo ještě nerozebraná. */
  music: () => { name: string; beats: number[]; drop: number | null } | null;
  /** Před změnou (pro Zpět) / po ní. */
  before: () => void;
  changed: () => void;
  select: (cut: number, chip: string | null) => void;
  seek: (cut: number, clipSeconds: number) => void;
  /** Ukazatel se posunul (vteřiny výsledku, celková délka). */
  time?: (out: number, total: number) => void;
}): Timeline {
  const { t } = o;
  let zoom = 1;
  let sel: { cut: number; chip: string | null } = { cut: 0, chip: null };
  let headAt = 0;
  const ruler = h('div', { class: 'tl2-ruler' });
  const video = h('div', { class: 'tl2-track tl2-video' });
  const fx = h('div', { class: 'tl2-track tl2-fx' });
  const music = h('div', { class: 'tl2-track tl2-music' });
  const head = h('div', { class: 'tl2-head', 'aria-hidden': 'true' });
  const lane = h('div', { class: 'tl2-lane' }, ruler, video, fx, music, head);
  const scroller = h('div', { class: 'tl2-scroll' }, lane);
  const el = h('div', { class: 'tl2', tabindex: '-1', role: 'group', 'aria-label': t('aiTimeline') }, scroller);

  const total = () => Math.max(1, o.plan().cuts.reduce((n, c) => n + cutOutputSeconds(c), 0));
  const width = () => Math.max(200, (scroller.clientWidth || 700) - 2) * zoom;
  const px = () => width() / total();
  const starts = () => {
    let at = 0;
    return o.plan().cuts.map((c) => {
      const s = at;
      at += cutOutputSeconds(c);
      return s;
    });
  };

  const drag = (e: PointerEvent, move: (dx: number, ev: PointerEvent) => void, end: (moved: boolean) => void) => {
    e.preventDefault();
    e.stopPropagation();
    // Klávesy (S, Delete, mezerník, Ctrl+Z) patří po kliknutí do osy - bločky se překreslují, osa zůstává.
    el.focus({ preventScroll: true });
    const x0 = e.clientX;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      moved = true;
      move(ev.clientX - x0, ev);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      end(moved);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const pick = (cut: number, chip: string | null) => {
    sel = { cut, chip };
    mark();
    o.select(cut, chip);
  };
  const mark = () => {
    video.querySelectorAll<HTMLElement>('.tl2-cut').forEach((x, i) => x.classList.toggle('selected', i === sel.cut));
    fx.querySelectorAll<HTMLElement>('.tl2-chip').forEach((x) => x.classList.toggle('selected', x.dataset.cut === String(sel.cut) && x.dataset.chip === sel.chip));
  };

  const drawCuts = () => {
    clear(video);
    clear(fx);
    const cuts = o.plan().cuts;
    const k = px();
    const at = starts();
    // Bločky, které by se překrývaly, jdou do druhé / třetí řádky.
    const rows: number[] = [];
    cuts.forEach((cut, i) => {
      const w = cutOutputSeconds(cut) * k;
      const info = o.clip(cut.clip);
      const block = h('div', { class: `tl2-cut ${i === sel.cut ? 'selected' : ''}`, 'data-i': String(i), tabindex: '0', role: 'button', title: `${i + 1}. ${info.title}`, 'aria-label': `${t('aiTlCut')} ${i + 1}: ${info.title}`, style: `left:${at[i] * k}px;width:${Math.max(4, w - 2)}px${info.thumb ? `;background-image:url("${info.thumb.replace(/["\\]/g, encodeURIComponent)}")` : ''}` },
        cut.transition && i > 0 ? h('i', { class: 'tl2-trans', title: o.transitionLabel(cut) }, icon('sparkle', 12)) : null,
        h('span', { class: 'tl2-n' }, String(i + 1)),
        h('span', { class: `tl2-len ${w < 62 ? 'hidden' : ''}` }, `${(Math.round(cutOutputSeconds(cut) * 10) / 10).toFixed(1)} s`)
      );
      const length = cut.end - cut.start;
      const total = cutOutputSeconds(cut) || 1;
      const lead = cut.card?.dur ?? 0;
      for (const l of o.speech?.(cut.clip) ?? []) {
        const a = Math.max(0, l.t0 - cut.start);
        const b = Math.min(length, l.t1 - cut.start);
        if (b - a < 0.05) continue;
        // Řádek, do kterého kraj střihu zasahuje, je zvýrazněný - tam věta nedozní.
        const broken = l.t0 < cut.start - 0.12 || l.t1 > cut.end + 0.12;
        const x = lead + cutTimeOut(cut, a);
        block.append(h('u', { class: `tl2-talk ${broken ? 'broken' : ''}`, title: t('aiTlSpeech'), style: `left:${(x / total) * 100}%;width:${((lead + cutTimeOut(cut, b) - x) / total) * 100}%` }));
      }
      const edge = (side: 'l' | 'r') => {
        const grip = h('b', { class: `tl2-grip ${side}`, title: t('aiTlTrim') });
        grip.addEventListener('pointerdown', (e: PointerEvent) => {
          pick(i, null);
          const was = { ...cut };
          const speed = cut.speed ?? 1;
          drag(e, (dx) => {
            const by = (dx / k) * speed;
            if (side === 'l') {
              const start = Math.max(0, Math.min(was.end - MIN_CUT, was.start + by));
              Object.assign(cut, shiftCutStart(was, start - was.start), { end: was.end });
            } else cut.end = r2(Math.max(was.start + MIN_CUT, Math.min(info.durationSeconds || was.end, was.end + by)));
            // Při tažení se mění jen tenhle blok; ostatní se srovnají po puštění.
            const now = cutOutputSeconds(cut) * k;
            block.style.width = `${Math.max(4, now - 2)}px`;
            if (side === 'l') block.style.left = `${at[i] * k + (w - now)}px`;
            (block.querySelector('.tl2-len') as HTMLElement).textContent = `${cutOutputSeconds(cut).toFixed(1)} s`;
          }, (moved) => {
            if (!moved) return;
            const now = { ...cut };
            Object.assign(cut, was);
            o.before();
            Object.assign(cut, now);
            o.changed();
          });
        });
        return grip;
      };
      block.append(edge('l'), edge('r'));
      block.addEventListener('pointerdown', (e: PointerEvent) => {
        if (e.button !== 0) return;
        let to = i;
        const inBlock = (e.clientX - block.getBoundingClientRect().left) / k;
        drag(e, (dx) => {
          block.classList.add('dragging');
          block.style.transform = `translateX(${dx}px)`;
          const mid = at[i] + w / k / 2 + dx / k;
          to = at.reduce((n, s, j) => (j !== i && mid > s + cutOutputSeconds(cuts[j]) / 2 ? n + 1 : n), 0);
          video.querySelectorAll<HTMLElement>('.tl2-cut').forEach((x, j) => {
            if (j === i) return;
            const pos = j < i ? j : j - 1;
            const shift = (pos >= to ? 1 : 0) - (j > i ? 1 : 0);
            x.style.transform = shift ? `translateX(${shift * w}px)` : '';
          });
        }, (moved) => {
          if (!moved) {
            pick(i, null);
            const inside = Math.max(0, inBlock - (cut.card?.dur ?? 0));
            o.seek(i, cut.start + cutTimeIn(cut, inside));
            return;
          }
          if (to !== i) {
            o.before();
            const [item] = cuts.splice(i, 1);
            cuts.splice(to, 0, item);
            sel = { cut: to, chip: null };
          }
          o.changed();
        });
      });
      block.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pick(i, null); o.seek(i, cut.start); } });
      video.append(block);

      const base = at[i] + (cut.card?.dur ?? 0);
      for (const chip of fxChips(cut)) {
        const from = (base + cutTimeOut(cut, chip.at)) * k;
        const label = o.chipLabel(cut, chip);
        const cw = Math.max(24, (cutTimeOut(cut, Math.min(cut.end - cut.start, chip.at + chip.dur)) - cutTimeOut(cut, chip.at)) * k);
        let row = rows.findIndex((end) => end <= from);
        if (row < 0) row = rows.length < 3 ? rows.length : rows.indexOf(Math.min(...rows));
        rows[row] = from + cw + 2;
        const c = h('div', { class: `tl2-chip ${chip.type}`, 'data-cut': String(i), 'data-chip': chip.key, tabindex: '0', role: 'button', title: label.text, 'aria-label': `${label.text}, ${i + 1}`, style: `left:${from}px;width:${cw}px;top:${row * 24}px` }, icon(label.icon, 12), cw > 60 ? h('em', {}, label.text) : null);
        c.addEventListener('pointerdown', (e: PointerEvent) => {
          if (e.button !== 0) return;
          pick(i, chip.key);
          let next = chip.at;
          drag(e, (dx) => {
            if (!chip.movable) return;
            next = Math.max(0, Math.min(cut.end - cut.start - 0.05, cutTimeIn(cut, cutTimeOut(cut, chip.at) + dx / k)));
            c.style.left = `${(base + cutTimeOut(cut, next)) * k}px`;
          }, (moved) => {
            if (!moved || !chip.movable) return o.seek(i, cut.start + chip.at);
            o.before();
            Object.assign(cut, patchChip(cut, chip, next));
            o.changed();
          });
        });
        c.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pick(i, chip.key); } });
        fx.append(c);
      }
    });
    fx.style.height = `${Math.max(1, rows.length) * 24 + 2}px`;
    mark();
  };

  const drawRuler = () => {
    clear(ruler);
    const k = px();
    const end = total();
    const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((x) => x * k >= 58) ?? 300;
    for (let s = 0; s <= end; s += step) ruler.append(h('span', { style: `left:${s * k}px` }, step < 1 ? `${s.toFixed(1)}` : formatDuration(s)));
  };
  const drawMusic = () => {
    clear(music);
    const m = o.music();
    music.classList.toggle('hidden', !m);
    if (!m) return;
    const k = px();
    const end = total();
    const every = Math.max(1, Math.ceil(5 / (((m.beats[1] ?? 0.5) - (m.beats[0] ?? 0)) * k || 1)));
    m.beats.forEach((b, i) => { if (b <= end && i % every === 0) music.append(h('i', { class: i % 4 === 0 ? 'bar' : '', style: `left:${b * k}px` })); });
    if (m.drop !== null && m.drop < end) music.append(h('strong', { style: `left:${m.drop * k}px` }, 'DROP'));
    music.append(h('span', {}, `♪ ${m.name}`));
  };
  const playhead = (out: number) => {
    headAt = out;
    o.time?.(out, total());
    const x = out * px();
    head.style.transform = `translateX(${x}px)`;
    if (zoom > 1 && (x < scroller.scrollLeft || x > scroller.scrollLeft + scroller.clientWidth - 40)) scroller.scrollLeft = Math.max(0, x - 80);
  };
  const draw = () => {
    sel.cut = Math.max(0, Math.min(o.plan().cuts.length - 1, sel.cut));
    lane.style.width = `${width()}px`;
    drawRuler();
    drawCuts();
    drawMusic();
    playhead(Math.min(headAt, total()));
  };
  const seekAt = (clientX: number) => {
    const out = Math.max(0, Math.min(total() - 0.01, (clientX - lane.getBoundingClientRect().left) / px()));
    const at = starts();
    let i = at.length - 1;
    while (i > 0 && at[i] > out) i--;
    const cut = o.plan().cuts[i];
    sel = { cut: i, chip: null };
    mark();
    playhead(out);
    o.seek(i, cut.start + cutTimeIn(cut, Math.max(0, out - at[i] - (cut.card?.dur ?? 0))));
  };
  ruler.addEventListener('pointerdown', (e: PointerEvent) => {
    seekAt(e.clientX);
    drag(e, (_dx, ev) => seekAt(ev.clientX), () => o.select(sel.cut, null));
  });
  // Ctrl + kolečko přibližuje k místu pod myší.
  el.addEventListener('wheel', (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const x = e.clientX - lane.getBoundingClientRect().left;
    const share = x / width();
    const left = e.clientX - scroller.getBoundingClientRect().left;
    zoom = Math.max(1, Math.min(12, zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
    draw();
    scroller.scrollLeft = share * width() - left;
  }, { passive: false });
  new ResizeObserver(() => { if (el.isConnected) draw(); }).observe(scroller);
  return { el, draw, playhead, choose: (cut, chip) => { sel = { cut, chip }; mark(); }, zoom: (factor) => { zoom = Math.max(1, Math.min(12, zoom * factor)); draw(); playhead(headAt); }, selected: () => ({ ...sel }) };
}
