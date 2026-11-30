import type { LiveScene, SceneFrame } from '../shared/types';
import { cameraRect, pipRect } from '../shared/liveLayout';

/**
 * Obraz živého vysílání s kamerou a obrazovkou "Hned jsem zpět".
 *
 * Snímky obrazovky chodí z kopie stopy (MediaStreamTrackProcessor) a jdou
 * do nové stopy (MediaStreamTrackGenerator), kterou kóduje recorder
 * vysílání. Dokud není co přidat (kamera vypnutá, žádné "Hned jsem zpět"),
 * snímek se jen přepošle - nic se nekreslí, nic to nestojí. S kamerou se
 * obrazovka a kamera skládají na plátno (grafikou) a ven jde nový snímek;
 * "Hned jsem zpět" místo hry ukáže tmavou obrazovku s textem (soukromí:
 * heslo, zprávy, pauza). Rytmus dává obrazovka - vysílání nikdy nestojí.
 *
 * Plátno má rozměry snímku obrazovky, takže přepnutí kamery nemění
 * rozlišení proudu (RTMP by to nemusel přežít). Vysílání má rozměry
 * zamčené (lockSize): když scéna přepne na jiný zdroj (jiný monitor,
 * okno aplikace), nový obraz se do stejného plátna vejde celý (černé
 * pruhy po stranách) - proud dál běží beze změny rozlišení (setSource).
 *
 * Scény (0.14.0): "Jen kamera" (kamera přes celý obraz) a obrazovka
 * s textem ("Začínáme za chvíli") - kreslí se stejně jako "Hned jsem
 * zpět". Když obraz stojí (snímání nové snímky neposílá), obrazovka
 * s textem se pošle sama, ať diváci hru neuvidí ani na chvíli.
 *
 * Stejné skládání dává kameru i do klipů (nastavení Kamera v klipech):
 * kamera se kreslí do TÉHOŽ snímku jako hra, takže v záznamu sedí přesně -
 * nic se potom nezarovnává. Když obraz obrazovky stojí (menu, pauza -
 * snímání pak nové snímky neposílá), kamera se do posledního snímku
 * dokresluje sama, ať v záznamu nezamrzne.
 */

/* Chromium API (insertable streams) - v typech TypeScriptu není. */
type TrackProcessor = { readable: ReadableStream<VideoFrame> };
type TrackGenerator = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
type ProcessorCtor = new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => TrackProcessor;
type GeneratorCtor = new (init: { kind: 'video' }) => TrackGenerator;

const W = window as unknown as { MediaStreamTrackProcessor?: ProcessorCtor; MediaStreamTrackGenerator?: GeneratorCtor };

/** Jak dlouho bez snímku obrazovky (ms), než se kamera začne dokreslovat sama. */
const SCREEN_IDLE_MS = 120;

export type CompositorDeps = {
  /** Barva proužku na obrazovce "Hned jsem zpět". */
  brand: string;
  /** Kamera nejde (text pro cameraErrorText - obsazená, není, zakázaná, odpojená…). */
  onWarning: (message: string) => void;
  /** Stav kamery: otevírá se / je v obraze (rozměry) / nejde - kamera v klipech ho ukazuje v nastavení. */
  onCamera?: (state: 'starting' | 'on' | 'error', info: { message?: string; width?: number; height?: number }) => void;
  /** Kamera nejde nebo se odpojila: zkusit ji znovu za tolik ms (kamera v klipech běží celé hraní). */
  retryMs?: number;
  /** Rozměry výstupu napořád (vysílání): podle prvního snímku (true), nebo dané - jiný zdroj se do nich vejde. */
  lockSize?: boolean | { width: number; height: number };
};

/** Jak dlouho bez snímku obrazovky (ms), než se obrazovka s textem pošle sama (a pak znovu každých tolik). */
const TEXT_IDLE_MS = 400;

export class LiveCompositor {
  /** Stopa pro recorder vysílání. */
  readonly track: MediaStreamTrack;
  private scene: LiveScene;
  private running = true;
  private reader: ReadableStreamDefaultReader<VideoFrame>;
  private writer: WritableStreamDefaultWriter<VideoFrame>;
  private canvas: OffscreenCanvas | null = null;
  private ctx: OffscreenCanvasRenderingContext2D | null = null;
  /** "Hned jsem zpět" je na plátně nakreslené (stejný text a rozměry) - stačí ho posílat dál. */
  private brbDrawn = '';
  private camStream: MediaStream | null = null;
  private camReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private camFrame: VideoFrame | null = null;
  /** Kamera, která je otevřená / otevírá se ('' = výchozí); null = žádná. */
  private camDevice: string | null = null;
  /** Pořadí žádostí o kameru: platí jen ta poslední (rychlé přepínání A -> vyp -> A). */
  private camRequest = 0;
  /** Kdy přišel poslední snímek obrazovky (performance.now). */
  private lastScreenAt = 0;
  /** Plátno drží poslední snímek hry s kamerou - jen do něj se smí kamera dokreslovat, když obraz stojí. */
  private canvasFresh = false;
  private refreshing = false;
  /** Čas (µs) posledního snímku ven a kdy odešel: časy musí jen růst (dokreslené snímky je posouvají). */
  private lastTs = -1;
  private lastTsAt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Zamčené rozměry výstupu (lockSize); 0 = ještě nepřišel žádný snímek. */
  private outW = 0;
  private outH = 0;
  /** Rozměry posledního snímku ven (pro obrazovku s textem, když obraz stojí). */
  private lastW = 0;
  private lastH = 0;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * Obraz v obraze (druhý monitor / okno): každý jeho snímek se hned překreslí do
   * malého plátna a zavře - snímky z cizího snímání se nedrží (viz grab níž).
   */
  private pipReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private pipCanvas: OffscreenCanvas | null = null;
  private pipAspect = 16 / 9;
  private pipTrack: MediaStreamTrack | null = null;
  /** Vlastní rámečky (obrázky) podle klíče - z dat od hlavního procesu. */
  private frameImages = new Map<string, ImageBitmap | 'loading' | 'error'>();
  /**
   * Náhled v okně appky: další snímek, který odejde, se hned nakreslí (zmenšený) tam, kam chce
   * volající - snímek se NEDRŽÍ. Držet snímky ze snímání déle (kopie posledního) vyčerpá
   * snímání zásobu snímků a obraz se zastaví (viděno: náhled + vysílání = žádná data).
   */
  private grab: ((frame: VideoFrame) => void) | null = null;

  static supported(): boolean {
    return typeof W.MediaStreamTrackProcessor === 'function' && typeof W.MediaStreamTrackGenerator === 'function' && typeof OffscreenCanvas === 'function';
  }

  constructor(
    source: MediaStreamTrack,
    scene: LiveScene,
    private deps: CompositorDeps
  ) {
    this.scene = scene;
    const processor = new W.MediaStreamTrackProcessor!({ track: source, maxBufferSize: 2 });
    const generator = new W.MediaStreamTrackGenerator!({ kind: 'video' });
    this.reader = processor.readable.getReader();
    this.writer = generator.writable.getWriter();
    this.track = generator;
    const lock = deps.lockSize;
    if (lock && typeof lock === 'object' && lock.width > 0 && lock.height > 0) {
      this.outW = even(lock.width);
      this.outH = even(lock.height);
    }
    this.applyCamera();
    this.idleTimer = setInterval(() => void this.idleTick(), 200);
    void this.loop();
  }

  /**
   * Jiný zdroj obrazu za běhu (scéna s jiným monitorem / aplikací): výstupní
   * stopa zůstává stejná, recorder nic nepozná. Stará stopa patří volajícímu.
   */
  setSource(source: MediaStreamTrack): void {
    if (!this.running) return;
    const old = this.reader;
    this.reader = new W.MediaStreamTrackProcessor!({ track: source, maxBufferSize: 2 }).readable.getReader();
    this.canvasFresh = false;
    void old.cancel().catch(() => undefined);
  }

  /** Náhled: další snímek ven se předá `draw` (synchronně, hned se pošle dál); null = zrušit. */
  grabNext(draw: ((frame: VideoFrame) => void) | null): void {
    this.grab = draw;
  }

  /** Za běhu: kamera jinam / jiná / vypnout, "Hned jsem zpět", text. */
  setScene(scene: LiveScene): void {
    this.scene = scene;
    this.brbDrawn = '';
    // Kamera se mohla přesunout / zmenšit - do starého plátna se už nedokresluje (stará by tam zůstala).
    this.canvasFresh = false;
    this.applyCamera();
    // Obrazovka s textem hned, i když obraz stojí (soukromí: "Hned jsem zpět" nesmí čekat na pohyb ve hře).
    void this.idleTick(true);
  }

  stop(): void {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
    this.grab = null;
    void this.reader.cancel().catch(() => undefined);
    void this.writer.close().catch(() => undefined);
    this.setPipTrack(null);
    for (const img of this.frameImages.values()) if (typeof img === 'object') img.close();
    this.frameImages.clear();
    this.closeCamera();
    this.camFrame?.close();
    this.camFrame = null;
  }

  // ---- snímky -------------------------------------------------------------------------

  private async loop(): Promise<void> {
    while (this.running) {
      let frame: VideoFrame | undefined;
      const reader = this.reader;
      try {
        const result = await reader.read();
        if (result.done) {
          // Zdroj se vyměnil (setSource) - čte se dál z nového.
          if (this.running && reader !== this.reader) continue;
          break;
        }
        frame = result.value;
      } catch {
        if (this.running && reader !== this.reader) continue;
        break;
      }
      if (!frame) continue;
      if (reader !== this.reader) {
        // Poslední snímek starého zdroje po výměně - zahodit.
        frame.close();
        continue;
      }
      if (this.deps.lockSize && !this.outW && frame.displayWidth && frame.displayHeight) {
        // Sudé rozměry (H.264); lichý zdroj (okno) se pak kreslí do plátna o pixel menšího.
        this.outW = even(frame.displayWidth);
        this.outH = even(frame.displayHeight);
      }
      this.lastScreenAt = performance.now();
      try {
        const composed = this.needsCompose(frame) ? this.compose(frame) : null;
        if (composed) {
          frame.close();
          // Generátor si snímek převezme (a sám zavře).
          await this.push(composed);
        } else {
          this.canvasFresh = false;
          await this.push(frame);
        }
      } catch {
        try {
          frame.close();
        } catch {
          // už zavřený
        }
        if (!this.running) break;
      }
    }
    this.track.stop();
  }

  private needsCompose(frame?: VideoFrame): boolean {
    if (this.textOnScreen() !== null || this.scene.cameraFull) return true;
    if (frame && this.outW && (frame.displayWidth !== this.outW || frame.displayHeight !== this.outH)) return true;
    if (this.scene.pip && this.pipCanvas) return true;
    return !!this.scene.camera && !!this.camFrame;
  }

  /**
   * Obraz v obraze: stopa druhého snímání (snímací stránka ji drží i pro svůj
   * recorder); null = vypnout. Snímky se čtou zvlášť a hned překreslí.
   */
  setPipTrack(track: MediaStreamTrack | null): void {
    if (track === this.pipTrack) return;
    this.pipTrack = track;
    const old = this.pipReader;
    this.pipReader = null;
    this.pipCanvas = null;
    if (old) void old.cancel().catch(() => undefined);
    if (!track || !this.running) return;
    try {
      const processor = new W.MediaStreamTrackProcessor!({ track, maxBufferSize: 1 });
      const reader = processor.readable.getReader();
      this.pipReader = reader;
      void this.pipLoop(reader);
    } catch {
      this.pipReader = null;
    }
  }

  private async pipLoop(reader: ReadableStreamDefaultReader<VideoFrame>): Promise<void> {
    while (this.running && this.pipReader === reader) {
      let frame: VideoFrame | undefined;
      try {
        const result = await reader.read();
        if (result.done) break;
        frame = result.value;
      } catch {
        break;
      }
      if (!frame) continue;
      try {
        const fw = frame.displayWidth || 1280;
        const fh = frame.displayHeight || 720;
        this.pipAspect = fw / fh;
        // Malé plátno v rozměru, ve kterém se obraz v obraze kreslí (šířka podle scény, nejvýš 1280).
        const outW = this.canvas?.width || this.outW || 1920;
        const w = Math.max(64, Math.min(1280, Math.round(outW * (this.scene.pip?.w ?? 0.3))));
        const h = Math.max(36, Math.round(w / this.pipAspect));
        if (!this.pipCanvas || this.pipCanvas.width !== w || this.pipCanvas.height !== h) this.pipCanvas = new OffscreenCanvas(w, h);
        const pctx = this.pipCanvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null;
        pctx?.drawImage(frame, 0, 0, w, h);
      } catch {
        // další snímek
      } finally {
        frame.close();
      }
    }
  }

  /** Obraz v obraze na plátno (s rámečkem). */
  private drawPip(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number): void {
    const p = this.scene.pip;
    const src = this.pipCanvas;
    if (!p || !src) return;
    const r = pipRect(width, height, this.pipAspect, p);
    ctx.drawImage(src, r.x, r.y, r.w, r.h);
    this.drawFrame(ctx, width, height, { x: r.x, y: r.y, w: r.w, h: r.h, radius: 0 }, p.frame);
  }

  /** Rámeček kolem kamery / obrazu v obraze: vlastní obrázek přes celý obdélník, nebo čára v barvě. */
  private drawFrame(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number, r: { x: number; y: number; w: number; h: number; radius: number }, frame: SceneFrame | null | undefined): void {
    if (!frame) return;
    const img = frame.image && frame.key ? this.frameImage(frame) : null;
    if (img) {
      ctx.drawImage(img, r.x, r.y, r.w, r.h);
      return;
    }
    if (!(frame.width > 0)) return;
    ctx.save();
    const lw = Math.max(1, Math.round((frame.width * height) / 1080));
    ctx.lineWidth = lw;
    ctx.strokeStyle = frame.color || '#ffffff';
    ctx.beginPath();
    // Čára uvnitř obdélníku (nepřečnívá ven - kamera v rohu nezmizí za okrajem obrazu).
    const inset = lw / 2;
    if (r.radius > 0) ctx.roundRect(r.x + inset, r.y + inset, r.w - lw, r.h - lw, Math.max(0, r.radius - inset));
    else ctx.rect(r.x + inset, r.y + inset, r.w - lw, r.h - lw);
    ctx.stroke();
    ctx.restore();
    void width;
  }

  /** Vlastní rámeček jako obrázek (načte se jednou podle klíče; než se načte, kreslí se nic). */
  private frameImage(frame: SceneFrame): ImageBitmap | null {
    const cached = this.frameImages.get(frame.key);
    if (cached && typeof cached === 'object') return cached;
    if (!cached && frame.image) {
      this.frameImages.set(frame.key, 'loading');
      createImageBitmap(new Blob([frame.image as BlobPart], { type: 'image/png' }))
        .then((bmp) => {
          if (!this.running) return bmp.close();
          this.frameImages.set(frame.key, bmp);
          this.canvasFresh = false;
        })
        .catch(() => this.frameImages.set(frame.key, 'error'));
    }
    return null;
  }

  /** Text, který je místo hry vidět ("Hned jsem zpět" nebo scéna s textem); null = hra. */
  private textOnScreen(): string | null {
    if (this.scene.brb) return this.scene.brbText || 'BRB';
    if (typeof this.scene.screenText === 'string') return this.scene.screenText || ' ';
    return null;
  }

  /** Rozměry plátna: zamčené (vysílání), jinak podle snímku. */
  private canvasSize(frame: { displayWidth: number; displayHeight: number } | null): { width: number; height: number } {
    if (this.outW && this.outH) return { width: this.outW, height: this.outH };
    if (frame && frame.displayWidth && frame.displayHeight) return { width: frame.displayWidth, height: frame.displayHeight };
    return { width: this.lastW, height: this.lastH };
  }

  private ensureCanvas(width: number, height: number): OffscreenCanvasRenderingContext2D | null {
    if (!this.canvas || this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas = new OffscreenCanvas(width, height);
      this.ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true }) as OffscreenCanvasRenderingContext2D | null;
      this.brbDrawn = '';
    }
    return this.ctx;
  }

  /**
   * Obraz stojí a scéna je obrazovka s textem: poslat ji sama (hned po
   * přepnutí a pak každých TEXT_IDLE_MS), ať vysílání nemá poslední
   * snímek hry. Bez známých rozměrů (ještě žádný snímek) nic.
   */
  private async idleTick(now = false): Promise<void> {
    if (!this.running || this.refreshing || this.textOnScreen() === null) return;
    if (!now && performance.now() - this.lastScreenAt < TEXT_IDLE_MS) return;
    if (!now && performance.now() - this.lastTsAt < TEXT_IDLE_MS) return;
    const { width, height } = this.canvasSize(null);
    if (!width || !height) return;
    this.refreshing = true;
    try {
      const ctx = this.ensureCanvas(width, height);
      if (!ctx || !this.canvas) return;
      this.drawText(ctx, width, height);
      this.canvasFresh = false;
      const timestamp = this.lastTs + Math.max(1, Math.round((performance.now() - this.lastTsAt) * 1000));
      await this.push(new VideoFrame(this.canvas, { timestamp }));
    } catch {
      // Nevadí - zkusí se to znovu.
    } finally {
      this.refreshing = false;
    }
  }

  /** Snímek ven. Čas snímku jen roste - po dokreslených snímcích by ho skutečný snímek mohl mít menší. */
  private async push(frame: VideoFrame): Promise<void> {
    let out = frame;
    if (frame.timestamp <= this.lastTs) {
      out = new VideoFrame(frame, { timestamp: this.lastTs + 1 });
      frame.close();
    }
    this.lastTs = out.timestamp;
    this.lastTsAt = performance.now();
    this.lastW = out.displayWidth;
    this.lastH = out.displayHeight;
    if (this.grab) {
      const draw = this.grab;
      this.grab = null;
      try {
        draw(out);
      } catch {
        // náhled počká na další snímek
      }
    }
    await this.writer.write(out);
  }

  /**
   * Obraz obrazovky stojí (snímání při nehybném obrazu nové snímky neposílá):
   * nový snímek kamery se nakreslí do posledního snímku hry a pošle se dál -
   * kamera v záznamu běží, i když hra stojí. Plátno už hru má; kamera se
   * kreslí na stejné místo, takže stará kamera se jen přepíše.
   */
  private async refresh(): Promise<void> {
    if (this.refreshing || !this.canvasFresh || !this.canvas || !this.ctx || !this.camFrame || !this.scene.camera || this.textOnScreen() !== null) return;
    this.refreshing = true;
    try {
      if (this.scene.cameraFull) this.drawCameraFull(this.ctx, this.canvas.width, this.canvas.height, this.camFrame);
      else this.drawCamera(this.ctx, this.canvas.width, this.canvas.height, this.camFrame);
      const timestamp = this.lastTs + Math.max(1, Math.round((performance.now() - this.lastTsAt) * 1000));
      await this.push(new VideoFrame(this.canvas, { timestamp }));
    } catch {
      // Nevadí - další snímek kamery to zkusí znovu.
    } finally {
      this.refreshing = false;
    }
  }

  private compose(frame: VideoFrame): VideoFrame | null {
    if (!frame.displayWidth || !frame.displayHeight) return null;
    const { width, height } = this.canvasSize(frame);
    if (!width || !height) return null;
    const ctx = this.ensureCanvas(width, height);
    if (!ctx || !this.canvas) return null;
    if (this.textOnScreen() !== null) {
      this.canvasFresh = false;
      this.drawText(ctx, width, height);
    } else if (this.scene.cameraFull) {
      this.brbDrawn = '';
      if (this.camFrame) this.drawCameraFull(ctx, width, height, this.camFrame);
      else this.drawBackground(ctx, width, height);
      this.canvasFresh = !!this.camFrame;
    } else {
      this.brbDrawn = '';
      this.drawSource(ctx, width, height, frame);
      // Obraz v obraze pod kamerou (kamera je obličej - ta má být navrchu).
      if (this.scene.pip && this.pipCanvas) this.drawPip(ctx, width, height);
      if (this.scene.camera && this.camFrame) this.drawCamera(ctx, width, height, this.camFrame);
      this.canvasFresh = true;
    }
    return new VideoFrame(this.canvas, { timestamp: frame.timestamp });
  }

  /** Obraz zdroje do plátna: stejné rozměry = celý, jinak se vejde celý doprostřed (černé pruhy). */
  private drawSource(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number, frame: VideoFrame): void {
    const fw = frame.displayWidth;
    const fh = frame.displayHeight;
    if (fw === width && fh === height) {
      ctx.drawImage(frame, 0, 0, width, height);
      return;
    }
    const r = fitRect(fw, fh, width, height);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(frame, r.x, r.y, r.w, r.h);
  }

  /** Text místo hry - nakreslí se jednou a pak se plátno jen posílá dál. */
  private drawText(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number): void {
    const text = this.textOnScreen() ?? '';
    const key = `${width}x${height}:${text}`;
    if (this.brbDrawn === key) return;
    this.drawBrb(ctx, width, height, text);
    this.brbDrawn = key;
  }

  private drawBackground(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number): void {
    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, '#08080b');
    bg.addColorStop(1, '#16161d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
  }

  /** Scéna "Jen kamera": kamera vyplní celý obraz (ořízne se, co přečnívá), zrcadlo podle nastavení. */
  private drawCameraFull(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number, cam: VideoFrame): void {
    const cw = cam.displayWidth || 1280;
    const ch = cam.displayHeight || 720;
    const scale = Math.max(width / cw, height / ch);
    const sw = width / scale;
    const sh = height / scale;
    const sx = (cw - sw) / 2;
    const sy = (ch - sh) / 2;
    ctx.save();
    if (this.scene.camera?.mirror) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(cam, sx, sy, sw, sh, 0, 0, width, height);
    ctx.restore();
  }

  private drawCamera(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number, cam: VideoFrame): void {
    const c = this.scene.camera!;
    const r = cameraRect(width, height, cam.displayWidth, cam.displayHeight, c);
    ctx.save();
    ctx.beginPath();
    if (r.radius > 0) ctx.roundRect(r.x, r.y, r.w, r.h, r.radius);
    else ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    if (c.mirror) {
      // Zrcadlo: jak se hráč vidí sám (text za ním je pak pozpátku - proto jde vypnout).
      ctx.translate(r.x + r.w, r.y);
      ctx.scale(-1, 1);
      ctx.drawImage(cam, r.sx, r.sy, r.sw, r.sh, 0, 0, r.w, r.h);
    } else {
      ctx.drawImage(cam, r.sx, r.sy, r.sw, r.sh, r.x, r.y, r.w, r.h);
    }
    ctx.restore();
    // Rámeček podle nastavení (šířka, barva, vlastní obrázek) - dřív vždycky tenký bílý.
    this.drawFrame(ctx, width, height, r, c.frame);
  }

  private drawBrb(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number, text: string): void {
    this.drawBackground(ctx, width, height);
    const size = Math.max(18, Math.round(height * 0.075));
    ctx.fillStyle = '#f2f2f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${size}px "Segoe UI", "Inter", system-ui, sans-serif`;
    ctx.fillText(text, width / 2, height * 0.47, width * 0.9);
    // Proužek v barvě Kine hráče pod textem.
    ctx.fillStyle = this.deps.brand || '#00c9a7';
    const barW = Math.round(width * 0.08);
    ctx.fillRect(Math.round(width / 2 - barW / 2), Math.round(height * 0.47 + size * 0.85), barW, Math.max(3, Math.round(height * 0.006)));
  }

  // ---- kamera -------------------------------------------------------------------------

  private applyCamera(): void {
    const wanted = this.scene.camera ? this.scene.camera.deviceId : null;
    if (wanted === this.camDevice) return;
    this.closeCamera();
    if (wanted === null) return;
    this.camDevice = wanted;
    void this.openCamera(wanted, ++this.camRequest);
  }

  private async openCamera(deviceId: string, request: number): Promise<void> {
    this.deps.onCamera?.('starting', {});
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
      });
    } catch (e) {
      if (this.camRequest === request) {
        this.camDevice = null;
        const message = cameraErrorText(e);
        this.deps.onWarning(message);
        this.deps.onCamera?.('error', { message });
        this.scheduleRetry();
      }
      return;
    }
    // Mezitím se kamera vypnula / změnila (i tam a zpátky), nebo vysílání skončilo.
    if (!this.running || this.camRequest !== request || this.camDevice !== deviceId) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    // Pojistka: předchozí proud kamery se nikdy jen nepřepíše - pak by svítila dál.
    for (const t of this.camStream?.getTracks() ?? []) t.stop();
    this.camStream = stream;
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    track.addEventListener('ended', () => {
      if (this.camStream === stream) this.deps.onWarning('camera disconnected');
    });
    const reader = new W.MediaStreamTrackProcessor!({ track, maxBufferSize: 1 }).readable.getReader();
    this.camReader = reader;
    let reported = false;
    while (this.running && this.camReader === reader) {
      let frame: VideoFrame | undefined;
      try {
        const result = await reader.read();
        if (result.done) break;
        frame = result.value;
      } catch {
        break;
      }
      if (!frame) continue;
      if (this.camReader !== reader) {
        frame.close();
        break;
      }
      // Drží se jen poslední snímek kamery; obrazovka si ho vezme, až přijde její.
      this.camFrame?.close();
      this.camFrame = frame;
      if (!reported) {
        reported = true;
        this.deps.onCamera?.('on', { width: frame.displayWidth, height: frame.displayHeight });
      }
      // Obraz stojí - kamera se dokreslí sama (viz refresh); "Jen kamera" ještě nic nenakreslila - poprvé taky.
      if (performance.now() - this.lastScreenAt > SCREEN_IDLE_MS) {
        if (this.scene.cameraFull && !this.canvasFresh) this.primeCameraFull();
        if (this.canvasFresh) void this.refresh();
      }
    }
    // Kamera skončila sama (odpojená, vzal si ji jiný program): z obrazu pryč - zamrzlý obličej
    // by vypadal jako chyba - a kamera v klipech to za chvíli zkusí znovu.
    if (this.running && this.camReader === reader) {
      this.closeCamera();
      this.deps.onCamera?.('error', { message: 'camera disconnected' });
      this.scheduleRetry();
    }
  }

  /** Kamera nejde: zkusit znovu za chvíli (jen když to chce volající - kamera v klipech). */
  private scheduleRetry(): void {
    if (!this.deps.retryMs || !this.running) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.running) this.applyCamera();
    }, this.deps.retryMs);
  }

  private closeCamera(): void {
    this.camRequest += 1; // rozběhnutá žádost o kameru už neplatí
    const reader = this.camReader;
    this.camReader = null;
    void reader?.cancel().catch(() => undefined);
    for (const t of this.camStream?.getTracks() ?? []) t.stop();
    this.camStream = null;
    this.camDevice = null;
    this.camFrame?.close();
    this.camFrame = null;
  }

  /** "Jen kamera" a obraz stojí: plátno se připraví podle známých rozměrů, ať kamera jde ven i bez pohybu ve hře. */
  private primeCameraFull(): void {
    const { width, height } = this.canvasSize(null);
    if (!width || !height || !this.camFrame) return;
    const ctx = this.ensureCanvas(width, height);
    if (!ctx) return;
    this.drawCameraFull(ctx, width, height, this.camFrame);
    this.canvasFresh = true;
  }
}

function even(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

/** Obdélník, do kterého se obraz w×h vejde celý doprostřed plátna W×H (poměr stran zůstane). */
export function fitRect(w: number, h: number, W: number, H: number): { x: number; y: number; w: number; h: number } {
  if (!w || !h || !W || !H) return { x: 0, y: 0, w: W, h: H };
  const scale = Math.min(W / w, H / h);
  const rw = Math.round(w * scale);
  const rh = Math.round(h * scale);
  return { x: Math.round((W - rw) / 2), y: Math.round((H - rh) / 2), w: rw, h: rh };
}

/** Proč kamera nejde - srozumitelně (obsazená jiným programem je nejčastější). */
export function cameraErrorText(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'camera-busy';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'camera-missing';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'camera-denied';
  return `camera: ${String((e as Error)?.message ?? e).slice(0, 160)}`;
}
