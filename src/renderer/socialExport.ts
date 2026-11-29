import type { Clip } from '../shared/types';
import type { Key } from '../shared/i18n';
import {
  SOCIAL_OUTRO_SECONDS,
  SOCIAL_UPLOAD_URLS,
  SOCIAL_VERTICAL_MAX_SECONDS,
  defaultSocialCorner,
  socialDescription,
  socialFrameSize,
  socialSiteHost,
  socialWatermarkRect,
  type SocialCorner,
  type SocialSite,
  type SocialTarget,
} from '../shared/social';
import { clear, errorText, fileUrl, formatBytes, h } from './ui';
import { icon, type IconName } from './icons';

/**
 * Export na sítě: klip pro YouTube (16:9) nebo na výšku pro Shorts /
 * TikTok / Reels (1080×1920), s vodoznakem Kine v rohu a na konci
 * závěrečnou kartou jako u TikToku (rozmazaný poslední snímek, logo,
 * @jméno, playkine.com). Medal dává vodoznak jen svůj - tady je na něm
 * i jméno tvůrce, takže se diváci dostanou k němu, ne jen k appce.
 *
 * Vodoznak a kartu kreslí tohle okno (písmo appky, barva Kine hráče) a
 * hlavní proces je jen položí do videa (ffmpeg nemá drawtext). Náhled
 * v okně počítá polohu stejně jako ffmpeg (shared/social.ts).
 *
 * Nahrát přímo na YouTube / TikTok by chtělo jejich schválení appky
 * (Google a TikTok ho dávají až po prověrce) - zatím se hotový soubor
 * ukáže ve složce, popis jde do schránky a otevře se stránka nahrávání.
 */
type T = (key: Key, vars?: Record<string, string | number>) => string;
type Crop = 'blur' | 'left' | 'center' | 'right';
type Result = { file: string; sizeBytes: number; seconds: number; width: number; height: number };

export type SocialExportRequest = {
  target: SocialTarget;
  crop?: Crop;
  start?: number;
  end?: number;
  watermark?: { png: Uint8Array; corner?: SocialCorner } | null;
  outro?: { png: Uint8Array } | null;
};

export type SocialExportOptions = {
  clip: Clip;
  t: T;
  /** Výběr z úprav (začátek / konec); null = celý klip. */
  range?: { start: number; end: number } | null;
  /** Přihlášený hráč (na vodoznak a kartu); null = jen Kine a playkine.com. */
  username: string | null;
  siteUrl: string;
  run: (clip: Clip, request: SocialExportRequest) => Promise<Result>;
  onProgress: (cb: (p: { id: string; percent: number }) => void) => () => void;
  reveal: (file: string) => void;
  copy: (text: string) => Promise<void> | void;
  openUrl: (url: string) => void;
  onClose?: () => void;
};

type Prefs = { target: SocialTarget; crop: Crop; watermark: boolean; outro: boolean; corner: Record<SocialTarget, SocialCorner> };
const PREFS_KEY = 'kine.socialExport';

function loadPrefs(): Prefs {
  const base: Prefs = { target: 'vertical', crop: 'blur', watermark: true, outro: true, corner: { youtube: defaultSocialCorner('youtube'), vertical: defaultSocialCorner('vertical') } };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return base;
    const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
    return {
      target: raw.target === 'youtube' ? 'youtube' : 'vertical',
      crop: ['blur', 'left', 'center', 'right'].includes(raw.crop) ? raw.crop : 'blur',
      watermark: raw.watermark !== false,
      outro: raw.outro !== false,
      corner: {
        youtube: corners.includes(raw.corner?.youtube) ? raw.corner.youtube : base.corner.youtube,
        vertical: corners.includes(raw.corner?.vertical) ? raw.corner.vertical : base.corner.vertical,
      },
    };
  } catch {
    return base;
  }
}

function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // nevadí - příště výchozí
  }
}

// ---- kreslení vodoznaku a karty -----------------------------------------------------

const FONT = "'Inter', 'Segoe UI', sans-serif";

function brandColor(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim();
  return value || '#00c9a7';
}

let fontReady: Promise<unknown> | null = null;
function ensureFont(): Promise<unknown> {
  fontReady ??= Promise.all([document.fonts.load(`800 64px ${FONT}`), document.fonts.load(`600 32px ${FONT}`)]).catch(() => undefined);
  return fontReady;
}

/** Logo Kine (zaoblený čtverec s trojúhelníkem) - stejné jako ikona appky. */
function drawLogo(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, brand: string): void {
  const k = size / 64;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 14 * k);
  ctx.fillStyle = '#0a0a0b';
  ctx.fill();
  ctx.globalAlpha = 0.15;
  ctx.fillStyle = brand;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.moveTo(x + 24 * k, y + 18 * k);
  ctx.lineTo(x + 46 * k, y + 32 * k);
  ctx.lineTo(x + 24 * k, y + 46 * k);
  ctx.closePath();
  ctx.fillStyle = brand;
  ctx.fill();
  ctx.restore();
}

/** Host adresy Kine pro text ("playkine.com"). */
const siteHost = socialSiteHost;

/**
 * Vodoznak: tmavá pilulka, logo, "Kine" a pod tím @jméno (bez přihlášení
 * playkine.com). Kreslí se velký (výška 120 px) - ffmpeg ho zmenší na
 * velikost podle výšky videa.
 */
export function drawWatermark(username: string | null, siteUrl: string, brand = brandColor()): HTMLCanvasElement {
  const H = 120;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const pad = 18;
  const logo = 80;
  const gap = 16;
  const line1 = 'Kine';
  const line2 = username ? `@${username}` : siteHost(siteUrl);
  ctx.font = `800 46px ${FONT}`;
  const w1 = ctx.measureText(line1).width;
  ctx.font = `600 28px ${FONT}`;
  const w2 = Math.min(560, ctx.measureText(line2).width);
  const W = Math.ceil(pad + logo + gap + Math.max(w1, w2) + pad * 1.4);
  canvas.width = W;
  canvas.height = H;
  ctx.beginPath();
  ctx.roundRect(0, 0, W, H, 30);
  ctx.fillStyle = 'rgba(8, 8, 12, 0.5)';
  ctx.fill();
  drawLogo(ctx, pad, (H - logo) / 2, logo, brand);
  const tx = pad + logo + gap;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 46px ${FONT}`;
  ctx.fillText(line1, tx, 58);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
  ctx.font = `600 28px ${FONT}`;
  ctx.fillText(line2, tx, 94, 560);
  return canvas;
}

/**
 * Závěrečná karta přes celý obraz (průhledná - pod ní je poslední snímek
 * rozmazaný a ztmavený ffmpegem): logo se září v barvě Kine, @jméno,
 * "Klipnuto v Kine" a pilulka s adresou.
 */
export function drawOutro(frame: { w: number; h: number }, username: string | null, siteUrl: string, line: string, brand = brandColor()): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = frame.w;
  canvas.height = frame.h;
  const ctx = canvas.getContext('2d')!;
  const m = Math.min(frame.w, frame.h);
  const logo = Math.round(m * 0.2);
  const nameSize = Math.round(m * 0.075);
  const lineSize = Math.round(m * 0.04);
  const pillSize = Math.round(m * 0.038);
  const pillH = Math.round(pillSize * 2.1);
  const gap1 = Math.round(m * 0.05);
  const gap2 = Math.round(m * 0.022);
  const gap3 = Math.round(m * 0.045);
  const total = logo + gap1 + nameSize + gap2 + lineSize + gap3 + pillH;
  let y = Math.round((frame.h - total) / 2);
  const cx = frame.w / 2;
  ctx.save();
  ctx.shadowColor = brand;
  ctx.shadowBlur = logo * 0.45;
  drawLogo(ctx, cx - logo / 2, y, logo, brand);
  ctx.restore();
  y += logo + gap1;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 ${nameSize}px ${FONT}`;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = nameSize * 0.3;
  ctx.fillText(username ? `@${username}` : 'Kine', cx, y, frame.w * 0.9);
  y += nameSize + gap2;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.font = `600 ${lineSize}px ${FONT}`;
  ctx.fillText(line, cx, y, frame.w * 0.9);
  ctx.shadowBlur = 0;
  y += lineSize + gap3;
  const host = siteHost(siteUrl);
  ctx.font = `800 ${pillSize}px ${FONT}`;
  const pillW = Math.round(ctx.measureText(host).width + pillSize * 1.8);
  ctx.beginPath();
  ctx.roundRect(cx - pillW / 2, y, pillW, pillH, pillH / 2);
  ctx.fillStyle = brand;
  ctx.fill();
  ctx.fillStyle = '#0a0a0b';
  ctx.textBaseline = 'middle';
  ctx.fillText(host, cx, y + pillH / 2 + 1);
  return canvas;
}

async function pngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('canvas');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Obrázek pokryje obdélník (bez deformace, přebytek se ořízne); `anchor` 0-1 = kde se vodorovně řízne. */
function drawCover(ctx: CanvasRenderingContext2D, img: CanvasImageSource & { width: number; height: number }, x: number, y: number, w: number, h: number, anchor = 0.5): void {
  const iw = img.width;
  const ih = img.height;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (iw - sw) * anchor, (ih - sh) / 2, sw, sh, x, y, w, h);
}

// ---- okno -----------------------------------------------------------------------------

let current: { close: () => void } | null = null;

export function openSocialExport(o: SocialExportOptions): { close: () => void } {
  current?.close();
  const { t, clip } = o;
  const prefs = loadPrefs();
  const start = Math.max(0, o.range?.start ?? 0);
  const end = Math.max(start, o.range?.end ?? clip.durationSeconds);
  const length = end - start;
  let busy = false;
  let percent = 0;
  let result: Result | null = null;
  let error: string | null = null;
  let copied = false;
  let description = socialDescription({ title: clip.title, game: clip.game, target: prefs.target, siteUrl: o.siteUrl, username: o.username, line: t('socialDescLine') });
  let descriptionEdited = false;
  const brand = brandColor();
  let watermark: HTMLCanvasElement | null = null;
  let thumb: HTMLImageElement | null = null;

  const overlay = h('div', { class: 'overlay upload-overlay social-overlay', onclick: (e: Event) => e.target === overlay && !busy && close() });
  const box = h('div', { class: 'player-box upload-dialog social-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('socialTitle') });
  overlay.append(box);
  const unsubscribe = o.onProgress((p) => {
    if (p.id !== `social:${clip.id}` || !busy) return;
    percent = Math.max(percent, Math.min(100, Math.round(p.percent)));
    render();
  });

  function close() {
    if (!overlay.isConnected) return;
    overlay.remove();
    unsubscribe();
    window.removeEventListener('keydown', onKey, true);
    if (current === handle) current = null;
    o.onClose?.();
  }
  // Klávesy patří dialogu - přehrávač pod ním (mezerník, šipky, Escape) je nesmí dostat.
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && !busy) {
      e.stopPropagation();
      e.preventDefault();
      close();
      return;
    }
    e.stopPropagation();
  }
  const handle = { close };
  current = handle;

  const frame = () => socialFrameSize(clip.width, clip.height, prefs.target);
  const previewCanvas = h('canvas', { class: 'social-preview-main', 'aria-hidden': 'true' }) as HTMLCanvasElement;
  const outroCanvas = h('canvas', { class: 'social-preview-outro', 'aria-hidden': 'true' }) as HTMLCanvasElement;

  /** Náhled: snímek klipu ve formátu výsledku a vodoznak tam, kam ho dá ffmpeg; vedle závěrečná karta. */
  function drawPreviews() {
    const f = frame();
    const boxH = 240;
    const scale = boxH / f.h;
    const pw = Math.round(f.w * scale);
    for (const c of [previewCanvas, outroCanvas]) {
      c.width = pw * 2;
      c.height = boxH * 2;
      c.style.width = `${pw}px`;
      c.style.height = `${boxH}px`;
    }
    const k = 2 * scale;
    const drawBase = (c: HTMLCanvasElement) => {
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, c.width, c.height);
      if (!thumb || !thumb.complete || !thumb.naturalWidth) return ctx;
      if (prefs.target === 'youtube') {
        drawCover(ctx, thumb, 0, 0, c.width, c.height);
      } else if (prefs.crop === 'blur') {
        ctx.save();
        ctx.filter = `blur(${Math.round(c.width * 0.04)}px)`;
        drawCover(ctx, thumb, -20, -20, c.width + 40, c.height + 40);
        ctx.restore();
        const fh = (c.width / thumb.naturalWidth) * thumb.naturalHeight;
        ctx.drawImage(thumb, 0, (c.height - fh) / 2, c.width, fh);
      } else {
        drawCover(ctx, thumb, 0, 0, c.width, c.height, prefs.crop === 'left' ? 0 : prefs.crop === 'right' ? 1 : 0.5);
      }
      return ctx;
    };
    const ctx = drawBase(previewCanvas);
    if (prefs.watermark) {
      watermark ??= drawWatermark(o.username, o.siteUrl, brand);
      const r = socialWatermarkRect(f, prefs.target, prefs.corner[prefs.target], watermark.width / watermark.height);
      ctx.drawImage(watermark, r.x * k, r.y * k, r.w * k, r.h * k);
    }
    if (prefs.outro) {
      // Jako ffmpeg: poslední snímek rozmazaný a ztmavený, přes něj karta.
      const base = document.createElement('canvas');
      base.width = outroCanvas.width;
      base.height = outroCanvas.height;
      drawBase(base);
      const octx = outroCanvas.getContext('2d')!;
      octx.save();
      octx.filter = `blur(${Math.round(outroCanvas.width * 0.03)}px)`;
      octx.drawImage(base, 0, 0);
      octx.restore();
      octx.fillStyle = 'rgba(0, 0, 0, 0.38)';
      octx.fillRect(0, 0, outroCanvas.width, outroCanvas.height);
      const card = drawOutro({ w: outroCanvas.width, h: outroCanvas.height }, o.username, o.siteUrl, t('socialOutroLine'), brand);
      octx.drawImage(card, 0, 0);
    } else drawBase(outroCanvas);
  }

  function setPrefs(patch: Partial<Prefs>) {
    Object.assign(prefs, patch);
    savePrefs(prefs);
    if (!descriptionEdited) description = socialDescription({ title: clip.title, game: clip.game, target: prefs.target, siteUrl: o.siteUrl, username: o.username, line: t('socialDescLine') });
    result = null;
    error = null;
    render();
  }

  async function run() {
    if (busy) return;
    busy = true;
    percent = 0;
    error = null;
    result = null;
    render();
    try {
      await ensureFont();
      const f = frame();
      watermark = drawWatermark(o.username, o.siteUrl, brand);
      const request: SocialExportRequest = {
        target: prefs.target,
        crop: prefs.target === 'vertical' ? prefs.crop : undefined,
        start,
        end,
        watermark: prefs.watermark ? { png: await pngBytes(watermark), corner: prefs.corner[prefs.target] } : null,
        outro: prefs.outro ? { png: await pngBytes(drawOutro(f, o.username, o.siteUrl, t('socialOutroLine'), brand)) } : null,
      };
      result = await o.run(clip, request);
      revealDone = true;
    } catch (e) {
      error = errorText(e, t);
      revealDone = true;
    } finally {
      busy = false;
      render();
    }
  }

  function openSite(site: SocialSite) {
    void o.copy(description);
    copied = true;
    if (result) o.reveal(result.file);
    o.openUrl(SOCIAL_UPLOAD_URLS[site]);
    render();
  }

  const tile = (target: SocialTarget, iconName: IconName, title: string, sub: string) =>
    h(
      'button',
      { class: `social-tile ${prefs.target === target ? 'active' : ''}`, role: 'radio', 'aria-checked': prefs.target === target ? 'true' : 'false', disabled: busy, onclick: () => setPrefs({ target }) },
      h('span', { class: `social-tile-shape ${target}` }, icon(iconName, 18)),
      h('span', { class: 'social-tile-text' }, h('b', {}, title), h('span', { class: 'faint' }, sub))
    );
  const cornerBtn = (corner: SocialCorner, label: Key) =>
    h('button', {
      class: `social-corner ${corner} ${prefs.corner[prefs.target] === corner ? 'active' : ''}`,
      title: t(label),
      'aria-label': t(label),
      'aria-pressed': prefs.corner[prefs.target] === corner ? 'true' : 'false',
      disabled: busy || !prefs.watermark,
      onclick: () => setPrefs({ corner: { ...prefs.corner, [prefs.target]: corner } }),
    });
  const flag = (label: string, hint: string, value: boolean, set: (v: boolean) => void, extra: Node | null = null) =>
    h(
      'div',
      { class: 'social-flag' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, disabled: busy, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), h('span', {}, h('b', {}, label), h('span', { class: 'faint' }, hint))),
      extra
    );

  /** Po dokončení (nebo chybě) odrolovat k výsledku - je pod náhledy. */
  let revealDone = false;

  function render() {
    // Překreslení (průběh, přepínače) nesmí odrolovat nahoru.
    const scrollTop = (box.querySelector('.social-body') as HTMLElement | null)?.scrollTop ?? 0;
    clear(box);
    const vertical = prefs.target === 'vertical';
    const cropRow = vertical
      ? h(
          'div',
          { class: 'row seg-row social-crop' },
          h('span', { class: 'faint' }, t('socialCrop')),
          ...(['blur', 'left', 'center', 'right'] as Crop[]).map((c) =>
            h('button', { class: `small ${prefs.crop === c ? 'active' : 'quiet'}`, disabled: busy, onclick: () => setPrefs({ crop: c }) }, t(c === 'blur' ? 'exportCropBlur' : c === 'left' ? 'exportCropLeft' : c === 'right' ? 'exportCropRight' : 'exportCropCenter'))
          )
        )
      : null;
    const tooLong = vertical && length > SOCIAL_VERTICAL_MAX_SECONDS + 0.5;
    const status = busy
      ? h('div', { class: 'social-progress', role: 'status' }, h('div', { class: 'bar' }, h('span', { style: `width:${percent}%` })), h('span', { class: 'faint' }, t('socialWorking', { percent })))
      : error
        ? h('p', { class: 'hint warn', role: 'alert' }, icon('warning', 14), ' ', t('socialFailed', { message: error }))
        : null;
    const done = result
      ? h(
          'div',
          { class: 'social-done stack' },
          h('p', { class: 'social-done-title', role: 'status' }, icon('check', 16), ' ', t('socialDone', { size: formatBytes(result.sizeBytes), w: result.width, h: result.height })),
          h(
            'div',
            { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
            h('button', { class: 'small', onclick: () => result && o.reveal(result.file) }, icon('folder', 14), t('socialShowFile')),
            h('button', { class: 'small', onclick: () => { void o.copy(description); copied = true; render(); } }, icon(copied ? 'check' : 'clipboard', 14), t(copied ? 'socialCopied' : 'socialCopyDesc'))
          ),
          h(
            'div',
            { class: 'row social-sites', style: 'gap:6px;flex-wrap:wrap' },
            h('span', { class: 'faint' }, t('socialUploadTo')),
            ...(vertical
              ? [
                  h('button', { class: 'small primary', onclick: () => openSite('tiktok') }, 'TikTok'),
                  h('button', { class: 'small primary', onclick: () => openSite('youtube') }, 'YouTube Shorts'),
                  h('button', { class: 'small primary', onclick: () => openSite('instagram') }, 'Instagram Reels'),
                ]
              : [h('button', { class: 'small primary', onclick: () => openSite('youtube') }, 'YouTube')])
          ),
          h('p', { class: 'hint' }, t('socialUploadHint'))
        )
      : null;
    const desc = h('textarea', {
      class: 'social-desc',
      rows: '4',
      spellcheck: 'false',
      oninput: (e: Event) => {
        description = (e.target as HTMLTextAreaElement).value;
        descriptionEdited = true;
        copied = false;
      },
    }) as HTMLTextAreaElement;
    desc.value = description;
    box.append(
      h(
        'div',
        { class: 'player-head' },
        h('div', { class: 'title' }, icon('send', 16), ' ', t('socialTitle')),
        h('button', { class: 'small quiet player-close', title: t('playerClose'), 'aria-label': t('playerClose'), disabled: busy, onclick: () => close() }, icon('close', 16))
      ),
      h(
        'div',
        { class: 'upload-body stack social-body' },
        h('p', { class: 'hint', style: 'margin:0' }, t('socialIntro'), o.range ? ` ${t('socialRangeNote', { seconds: Math.round(length) })}` : ''),
        h('div', { class: 'social-tiles', role: 'radiogroup', 'aria-label': t('socialTitle') }, tile('vertical', 'phone', t('socialVertical'), t('socialVerticalSub')), tile('youtube', 'desktop', 'YouTube', t('socialYoutubeSub'))),
        cropRow,
        h(
          'div',
          { class: 'social-previews' },
          h('figure', {}, previewCanvas, h('figcaption', { class: 'faint' }, t('socialPreviewClip'))),
          h('figure', { class: prefs.outro ? '' : 'off' }, outroCanvas, h('figcaption', { class: 'faint' }, t('socialPreviewOutro', { seconds: SOCIAL_OUTRO_SECONDS })))
        ),
        flag(
          t('socialWatermark'),
          o.username ? t('socialWatermarkHint', { name: `@${o.username}` }) : t('socialWatermarkHintAnon'),
          prefs.watermark,
          (v) => setPrefs({ watermark: v }),
          h('div', { class: 'social-corners', role: 'group', 'aria-label': t('socialCorner') }, cornerBtn('top-left', 'socialCornerTL'), cornerBtn('top-right', 'socialCornerTR'), cornerBtn('bottom-left', 'socialCornerBL'), cornerBtn('bottom-right', 'socialCornerBR'))
        ),
        flag(t('socialOutro'), t('socialOutroHint', { seconds: SOCIAL_OUTRO_SECONDS }), prefs.outro, (v) => setPrefs({ outro: v })),
        tooLong ? h('p', { class: 'hint warn' }, icon('warning', 14), ' ', t('socialTooLong', { max: Math.round(SOCIAL_VERTICAL_MAX_SECONDS / 60) })) : null,
        h('div', { class: 'field' }, h('label', {}, t('socialDescLabel')), desc),
        status,
        done
      ),
      h(
        'div',
        { class: 'upload-foot' },
        h('span', { class: 'faint' }, t('socialWhere')),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'quiet', disabled: busy, onclick: () => close() }, t('cancel')),
          h('button', { class: 'primary social-run', disabled: busy, onclick: () => void run() }, busy ? h('span', { class: 'spin' }) : icon('download', 15), result ? t('socialRunAgain') : t('socialRun'))
        )
      )
    );
    drawPreviews();
    const body = box.querySelector('.social-body') as HTMLElement | null;
    if (body) body.scrollTop = scrollTop;
    if (revealDone) {
      revealDone = false;
      (box.querySelector('.social-done') ?? box.querySelector('.social-dialog [role="alert"]'))?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  if (clip.thumb) {
    thumb = new Image();
    thumb.onload = () => {
      if (overlay.isConnected) drawPreviews();
    };
    thumb.src = fileUrl(clip.thumb);
  }
  render();
  document.body.append(overlay);
  window.addEventListener('keydown', onKey, true);
  // Písmo se načítá líně - po načtení překreslit vodoznak a kartu v náhledu.
  void ensureFont().then(() => {
    watermark = null;
    if (overlay.isConnected) drawPreviews();
  });
  (box.querySelector('.social-run') as HTMLButtonElement | null)?.focus();
  return handle;
}
