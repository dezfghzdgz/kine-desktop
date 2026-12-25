/** Posuvníky ladění barev, kamera s klíčovými snímky a jejich náhled - společné pro úpravy klipu i střižnu AI sestřihu. */
import { CAMERA_KEYS_MAX, CAMERA_ZOOM_MAX, GRADE_KEYS, GRADE_POSITIVE, cameraAt, gradePreview, sanitizeGrade, type CameraKey, type Grade, type GradeKey } from '../shared/grade';
import type { Key } from '../shared/i18n';
import { clear, h } from './ui';
import { icon } from './icons';

type Translate = (key: Key, vars?: Record<string, string | number>) => string;

const SVG = 'http://www.w3.org/2000/svg';
let seq = 0;

/** Náhled barev: SVG filtr se stejnými čísly jako ffmpeg + vinětace přes obraz. */
export class GradePreview {
  private id = `kine-grade-${++seq}`;
  private svg = document.createElementNS(SVG, 'svg');
  private key = '';
  readonly vignette = h('div', { class: 'grade-shade', 'aria-hidden': 'true' });

  constructor() {
    this.svg.setAttribute('width', '0');
    this.svg.setAttribute('height', '0');
    this.svg.style.position = 'absolute';
  }
  /** CSS filtr pro obraz ('' = beze změny). */
  css(grade: Grade | null | undefined): string {
    const g = sanitizeGrade(grade);
    this.vignette.style.opacity = String(Math.min(1, ((g?.vignette ?? 0) / 100) * 1.1));
    if (!g) return '';
    const key = JSON.stringify(g);
    if (key !== this.key) {
      this.key = key;
      const p = gradePreview(g);
      const fn = p.table ? `<feComponentTransfer>${['R', 'G', 'B'].map((c) => `<feFunc${c} type="table" tableValues="${p.table}"/>`).join('')}</feComponentTransfer>` : '';
      this.svg.innerHTML = `<filter id="${this.id}" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1"><feColorMatrix type="matrix" values="${p.matrix}"/>${fn}</filter>`;
    }
    if (!this.svg.isConnected) document.body.append(this.svg);
    return `url(#${this.id})`;
  }
  destroy(): void {
    this.svg.remove();
    this.vignette.remove();
  }
}

const slider = (label: string, min: number, max: number, step: number, value: number, text: (v: number) => string, onInput: (v: number, done: boolean) => void, reset: number, cls = ''): HTMLElement => {
  const val = h('b', { class: 'grade-val' }, text(value));
  const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), 'aria-label': label, class: cls }) as HTMLInputElement;
  const set = (done: boolean) => {
    val.textContent = text(Number(input.value));
    onInput(Number(input.value), done);
  };
  input.addEventListener('input', () => set(false));
  input.addEventListener('change', () => set(true));
  // Dvojklik = zpátky na výchozí hodnotu.
  input.addEventListener('dblclick', () => {
    input.value = String(reset);
    set(true);
  });
  return h('label', { class: 'grade-row' }, h('span', { class: 'faint' }, label), input, val);
};

const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

/** Posuvníky barev; `onChange` dostane nové hodnoty (null = vše výchozí). */
export function gradeControls(t: Translate, grade: Grade | undefined, onChange: (g: Grade | null, done: boolean) => void): HTMLElement {
  const el = h('div', { class: 'grade-panel' });
  let now: Grade = { ...(grade ?? {}) };
  const draw = () => {
    clear(el);
    for (const k of GRADE_KEYS as readonly GradeKey[])
      el.append(
        slider(t(`grade_${k}` as Key), GRADE_POSITIVE.has(k) ? 0 : -100, 100, 1, now[k] ?? 0, GRADE_POSITIVE.has(k) ? String : signed, (v, done) => {
          now = { ...now, [k]: v };
          const clean = sanitizeGrade(now);
          resetBtn.disabled = !clean;
          onChange(clean, done);
        }, 0, `grade-${k}`)
      );
    resetBtn.disabled = !sanitizeGrade(now);
    el.append(resetBtn);
  };
  const resetBtn = h('button', { class: 'small quiet grade-reset', onclick: () => { now = {}; onChange(null, true); draw(); } }, icon('undo', 12), t('gradeReset')) as HTMLButtonElement;
  draw();
  return el;
}

/**
 * Kamera: posuvníky ukazují polohu v místě ukazatele; pohyb posuvníku tam uloží klíčový snímek (nebo
 * upraví ten, na kterém ukazatel stojí). `time()` = čas od začátku klipu / střihu.
 */
export function cameraControls(t: Translate, keys: readonly CameraKey[] | undefined, time: () => number, seek: (at: number) => void, onChange: (keys: CameraKey[] | null, done: boolean) => void, format: (s: number) => string): { el: HTMLElement; refresh: () => void } {
  const el = h('div', { class: 'grade-panel camera-panel' });
  let list: CameraKey[] = [...(keys ?? [])];
  let shown = -1;
  let held = false;
  const near = (at: number) => list.findIndex((k) => Math.abs(k.at - at) < 0.12);
  const change = (patch: Partial<CameraKey>, done: boolean) => {
    held = !done;
    const at = Math.max(0, Math.round(time() * 100) / 100);
    const i = near(at);
    const base = cameraAt(list, at);
    if (i >= 0) list[i] = { ...list[i], ...patch };
    else if (list.length < CAMERA_KEYS_MAX) {
      list.push({ at, zoom: base.zoom, x: base.x, y: base.y, ...patch });
      list.sort((a, b) => a.at - b.at);
    }
    onChange(list.length > 0 ? [...list] : null, done);
    if (done) draw();
  };
  const draw = () => {
    clear(el);
    const at = time();
    shown = at;
    const c = cameraAt(list, at);
    el.append(
      slider(t('cameraZoom'), 100, CAMERA_ZOOM_MAX * 100, 5, Math.round(c.zoom * 100), (v) => `${v} %`, (v, d) => change({ zoom: v / 100 }, d), 100, 'camera-zoom'),
      slider(t('cameraX'), 0, 100, 1, Math.round(c.x * 100), (v) => `${v} %`, (v, d) => change({ x: v / 100 }, d), 50, 'camera-x'),
      slider(t('cameraY'), 0, 100, 1, Math.round(c.y * 100), (v) => `${v} %`, (v, d) => change({ y: v / 100 }, d), 50, 'camera-y'),
      h(
        'div',
        { class: 'row camera-keys', style: 'gap:6px;flex-wrap:wrap' },
        h('button', { class: 'small quiet camera-add', title: t('cameraAddHint'), disabled: list.length >= CAMERA_KEYS_MAX || near(at) >= 0, onclick: () => change({}, true) }, icon('plus', 12), t('cameraAdd')),
        ...list.map((k, i) =>
          h('span', { class: `chip ${near(at) === i ? 'on' : ''}` }, h('button', { class: 'link-btn', onclick: () => { seek(k.at); window.setTimeout(draw, 60); } }, `${format(k.at)} · ${Math.round(k.zoom * 100)} %`), h('button', { class: 'small quiet', 'aria-label': t('aiSceneRemove'), onclick: () => { list.splice(i, 1); onChange(list.length > 0 ? [...list] : null, true); draw(); } }, icon('close', 11)))
        )
      )
    );
  };
  draw();
  return {
    el,
    // Ukazatel se posunul: posuvníky ukážou polohu v novém místě (ne uprostřed tažení).
    refresh: () => {
      if (!held && el.isConnected && Math.abs(time() - shown) > 0.08 && !el.contains(document.activeElement?.matches('input') ? document.activeElement : null)) draw();
      else if (!held && el.isConnected && Math.abs(time() - shown) > 0.4) draw();
    },
  };
}

/** Rozměr obrazu uvnitř prvku s videem (bez černých okrajů kolem). */
export type PictureSize = { w: number; h: number };

/** Transformace videa pro polohu kamery; počátek je střed. Posun je v px obrazu, takže nevadí černé okraje. */
export function cameraCss(keys: readonly CameraKey[] | undefined, at: number, picture: PictureSize): string {
  if (!keys || keys.length === 0) return '';
  const c = cameraAt(keys, at);
  // Střed výřezu, ale výřez vždy celý uvnitř obrazu (stejně jako ffmpeg).
  const half = 0.5 / c.zoom;
  const x = Math.max(half, Math.min(1 - half, c.x));
  const y = Math.max(half, Math.min(1 - half, c.y));
  return `scale(${c.zoom.toFixed(4)}) translate(${((0.5 - x) * picture.w).toFixed(2)}px, ${((0.5 - y) * picture.h).toFixed(2)}px)`;
}
