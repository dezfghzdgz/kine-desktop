/**
 * Obrázky efektů ve scéně (AI sestřih, 0.26.0): kroužek, šipka, emoji, komiksový výbuch s textem,
 * rychlostní čáry. Kreslí je okno (canvas - umí i barevná emoji ze systému); stejný obrázek je
 * v náhledu plánu i ve výsledku (hlavní proces ho položí přes video jako překryv).
 */
import { sceneArtAspect, sceneArtKey, type AiSceneFx } from '../shared/aiEffects';

const RED = '#ff2d2d';
const YELLOW = '#ffe14a';
const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';

/** Nakreslí efekt do nového canvasu (průhledné pozadí). */
export function drawSceneArt(fx: Pick<AiSceneFx, 'kind' | 'emoji' | 'text'>, frame: { w: number; h: number }): HTMLCanvasElement {
  const aspect = sceneArtAspect(fx.kind, frame);
  const w = fx.kind === 'lines' ? 1280 : fx.kind === 'burst' ? 640 : 512;
  const h = Math.max(8, Math.round(w / aspect));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (!c) return canvas;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  if (fx.kind === 'ring') {
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = 18;
    c.strokeStyle = RED;
    c.lineWidth = 34;
    c.beginPath();
    c.arc(w / 2, h / 2, w / 2 - 40, 0, Math.PI * 2);
    c.stroke();
    c.shadowBlur = 0;
    c.strokeStyle = 'rgba(255,255,255,0.85)';
    c.lineWidth = 6;
    c.beginPath();
    c.arc(w / 2, h / 2, w / 2 - 62, 0, Math.PI * 2);
    c.stroke();
  } else if (fx.kind === 'arrow') {
    // Šipka dolů, špička dole uprostřed (tam míří x, y).
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = 16;
    c.beginPath();
    c.moveTo(w * 0.4, h * 0.04);
    c.lineTo(w * 0.6, h * 0.04);
    c.lineTo(w * 0.6, h * 0.56);
    c.lineTo(w * 0.82, h * 0.56);
    c.lineTo(w * 0.5, h * 0.97);
    c.lineTo(w * 0.18, h * 0.56);
    c.lineTo(w * 0.4, h * 0.56);
    c.closePath();
    c.fillStyle = RED;
    c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = '#ffffff';
    c.lineWidth = 14;
    c.stroke();
  } else if (fx.kind === 'emoji') {
    c.shadowColor = 'rgba(0,0,0,0.55)';
    c.shadowBlur = 20;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `${Math.round(h * 0.82)}px ${EMOJI_FONT}`;
    c.fillText(fx.emoji ?? '😂', w / 2, h * 0.54);
  } else if (fx.kind === 'burst') {
    // Komiksový výbuch: hvězda s 18 cípy, žlutá s červeným okrajem, text uprostřed.
    const spikes = 18;
    c.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const a = (Math.PI * i) / spikes - Math.PI / 2;
      const outer = i % 2 === 0;
      const rx = (outer ? 0.48 : 0.34) * w * (i % 4 === 0 ? 1 : 0.94);
      const ry = (outer ? 0.47 : 0.33) * h * (i % 4 === 0 ? 1 : 0.94);
      const x = w / 2 + Math.cos(a) * rx;
      const y = h / 2 + Math.sin(a) * ry;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.closePath();
    c.shadowColor = 'rgba(0,0,0,0.55)';
    c.shadowBlur = 18;
    c.fillStyle = YELLOW;
    c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = RED;
    c.lineWidth = 16;
    c.stroke();
    const text = (fx.text ?? 'BOOM!').toUpperCase();
    let size = 150;
    c.font = `900 ${size}px "Inter", "Arial Black", sans-serif`;
    while (size > 40 && c.measureText(text).width > w * 0.56) {
      size -= 6;
      c.font = `900 ${size}px "Inter", "Arial Black", sans-serif`;
    }
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineWidth = Math.max(6, size * 0.12);
    c.strokeStyle = '#1a1a1a';
    c.strokeText(text, w / 2, h / 2 + size * 0.04);
    c.fillStyle = '#ffffff';
    c.fillText(text, w / 2, h / 2 + size * 0.04);
  } else if (fx.kind === 'lines') {
    // Rychlostní čáry od okrajů ke středu (střed zůstane volný), pevné "náhodné" rozložení.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const cx = w / 2;
    const cy = h / 2;
    const far = Math.hypot(cx, cy) * 1.05;
    c.fillStyle = 'rgba(255,255,255,0.6)';
    for (let i = 0; i < 90; i++) {
      const a = rnd() * Math.PI * 2;
      const width = 0.004 + rnd() * 0.012;
      const inner = far * (0.5 + rnd() * 0.25);
      c.beginPath();
      c.moveTo(cx + Math.cos(a - width) * far, cy + Math.sin(a - width) * far);
      c.lineTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      c.lineTo(cx + Math.cos(a + width) * far, cy + Math.sin(a + width) * far);
      c.closePath();
      c.fill();
    }
  }
  return canvas;
}

const urls = new Map<string, string>();
/** Obrázek efektu jako data URL pro náhled (pamatuje se podle klíče). */
export function sceneArtUrl(fx: Pick<AiSceneFx, 'kind' | 'emoji' | 'text'>, frame: { w: number; h: number }): string {
  const key = sceneArtKey(fx, frame);
  let url = urls.get(key);
  if (!url) {
    url = drawSceneArt(fx, frame).toDataURL('image/png');
    if (urls.size > 60) urls.clear();
    urls.set(key, url);
  }
  return url;
}

/** Obrázek efektu jako PNG pro hlavní proces (výsledek). */
export function sceneArtPng(fx: Pick<AiSceneFx, 'kind' | 'emoji' | 'text'>, frame: { w: number; h: number }): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    try {
      drawSceneArt(fx, frame).toBlob((blob) => {
        if (!blob) return resolve(null);
        void blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), () => resolve(null));
      }, 'image/png');
    } catch {
      resolve(null);
    }
  });
}
