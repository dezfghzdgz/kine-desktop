/**
 * Před / po: přes upravený obraz leží původní a jezdcem se odkrývá, co úprava udělala. Původní obraz se kreslí
 * z téhož videa do plátna (filtr je jen na videu), se stejným přiblížením - liší se tedy jen barvy. Kreslí se,
 * jen dokud je porovnání zapnuté a je co porovnávat (`place` vrátí null = schovat).
 */
import { icon } from './icons';
import { h } from './ui';

export class Compare {
  readonly el: HTMLElement;
  private canvas = h('canvas', {}) as HTMLCanvasElement;
  private before: HTMLElement;
  private handle: HTMLElement;
  private at = 50;
  private on = false;
  private frame = 0;
  private drawn = '';
  private buttons = new Set<HTMLElement>();

  constructor(private video: HTMLVideoElement, private place: () => { left: number; top: number; width: number; height: number } | null, labels: { before: string; after: string; slide: string }) {
    this.before = h('div', { class: 'cmp-before' }, this.canvas);
    this.handle = h('div', { class: 'cmp-handle', role: 'slider', tabindex: '0', 'aria-label': labels.slide, 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', {}, icon('chevronLeft', 13), icon('chevronRight', 13)));
    this.el = h('div', { class: 'cmp hidden' }, this.before, h('b', { class: 'cmp-tag' }, labels.before), h('b', { class: 'cmp-tag after' }, labels.after), this.handle);
    this.handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.handle.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const r = this.el.getBoundingClientRect();
        if (r.width > 0) this.set(((ev.clientX - r.left) / r.width) * 100);
      };
      const up = () => {
        this.handle.removeEventListener('pointermove', move);
        this.handle.removeEventListener('pointerup', up);
        this.handle.removeEventListener('pointercancel', up);
      };
      this.handle.addEventListener('pointermove', move);
      this.handle.addEventListener('pointerup', up);
      this.handle.addEventListener('pointercancel', up);
    });
    // Klik na jezdec není klik na video (pauza) a šipky s ním neskáčou po klipu.
    this.handle.addEventListener('click', (e) => e.stopPropagation());
    this.handle.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : 0;
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      this.set(this.at + step);
    });
    this.set(50);
  }

  private set(at: number): void {
    this.at = Math.max(0, Math.min(100, at));
    this.before.style.clipPath = `inset(0 ${100 - this.at}% 0 0)`;
    this.handle.style.left = `${this.at}%`;
    this.handle.setAttribute('aria-valuenow', String(Math.round(this.at)));
  }

  /** Tlačítko do panelu úprav; panel se překresluje, proto jich může být víc za sebou. */
  button(label: string): HTMLElement {
    for (const b of this.buttons) if (!b.isConnected) this.buttons.delete(b);
    const b = h('button', { class: `small quiet cmp-btn ${this.on ? 'active' : ''}`, 'aria-pressed': String(this.on), onclick: () => this.toggle(!this.on) }, icon('pip', 13), label);
    this.buttons.add(b);
    return b;
  }

  toggle(on: boolean): void {
    this.on = on;
    for (const b of this.buttons) {
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    cancelAnimationFrame(this.frame);
    this.drawn = '';
    if (on) this.tick();
    else this.el.classList.add('hidden');
  }

  private tick = (): void => {
    if (!this.on) return;
    this.frame = requestAnimationFrame(this.tick);
    const box = this.video.isConnected && this.video.readyState >= 2 ? this.place() : null;
    this.el.classList.toggle('hidden', !box);
    if (!box || box.width < 2 || box.height < 2) return;
    Object.assign(this.el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    this.canvas.style.transform = this.video.style.transform;
    this.canvas.style.transformOrigin = this.video.style.transformOrigin;
    const k = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(Math.min(box.width * k, this.video.videoWidth));
    const hh = Math.round((w * box.height) / box.width);
    const key = `${this.video.currentTime}|${w}|${hh}|${this.video.currentSrc}`;
    if (key === this.drawn) return;
    this.drawn = key;
    if (this.canvas.width !== w || this.canvas.height !== hh) {
      this.canvas.width = w;
      this.canvas.height = hh;
    }
    this.canvas.getContext('2d')?.drawImage(this.video, 0, 0, w, hh);
  };

  destroy(): void {
    this.on = false;
    cancelAnimationFrame(this.frame);
    this.el.remove();
  }
}
