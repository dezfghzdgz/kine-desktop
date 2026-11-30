import type { LiveCameraPosition, LiveCameraShape, LiveCameraSize } from './types';

/**
 * Kde a jak velká je kamera ve vysílání - stejná čísla pro kreslení do
 * vysílání (renderer/liveCompositor.ts) i pro náhled v záložce Živě, ať
 * hráč vidí přesně to, co diváci. Čistá funkce - má test.
 */

/** Šířka kamery jako podíl šířky obrazu. */
export const CAMERA_WIDTH: Record<LiveCameraSize, number> = { small: 0.18, medium: 0.25, large: 0.33 };

export type CameraRect = {
  /** Kam do obrazu (px). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Jaký výřez z kamery (px kamery) - kruh bere čtverec ze středu. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Zaoblení rohů (kruh = polovina šířky). */
  radius: number;
};

/** Vlastní šířka kamery (podíl šířky obrazu) jde od 8 % do 60 %. */
export const CAMERA_WIDTH_MIN = 0.08;
export const CAMERA_WIDTH_MAX = 0.6;

/** Šířka kamery jako podíl obrazu: vlastní (posuvník), jinak podle velikosti. */
export function cameraWidthFraction(cam: { size: LiveCameraSize; width?: number | null; maxWidth?: number | null }): number {
  const custom = cam.width;
  // Export na výšku dovolí kameru přes celou šířku (maxWidth 1) - v 9:16 je to běžné rozložení.
  const max = typeof cam.maxWidth === 'number' && cam.maxWidth > 0 ? Math.min(1, cam.maxWidth) : CAMERA_WIDTH_MAX;
  if (typeof custom === 'number' && Number.isFinite(custom)) return Math.max(CAMERA_WIDTH_MIN, Math.min(max, custom));
  return CAMERA_WIDTH[cam.size] ?? CAMERA_WIDTH.medium;
}

export function cameraRect(
  frameW: number,
  frameH: number,
  camW: number,
  camH: number,
  cam: { position: LiveCameraPosition; size: LiveCameraSize; shape: LiveCameraShape; width?: number | null; x?: number | null; y?: number | null; maxWidth?: number | null }
): CameraRect {
  const W = Math.max(2, frameW);
  const H = Math.max(2, frameH);
  const cw = camW > 0 ? camW : 1280;
  const ch = camH > 0 ? camH : 720;
  let w = Math.round(W * cameraWidthFraction(cam));
  let sx = 0;
  let sy = 0;
  let sw = cw;
  let sh = ch;
  let h: number;
  if (cam.shape === 'circle') {
    // Kruh: čtverec ze středu kamery (obličej bývá uprostřed).
    const side = Math.min(cw, ch);
    sx = (cw - side) / 2;
    sy = (ch - side) / 2;
    sw = side;
    sh = side;
    h = w;
  } else {
    h = Math.round((w * ch) / cw);
  }
  // Kamera nikdy nezabere víc než polovinu výšky (kamera na výšku, obraz 21:9…).
  const maxH = Math.round(H * 0.5);
  if (h > maxH) {
    w = Math.max(2, Math.round((w * maxH) / h));
    h = maxH;
  }
  const margin = Math.round(Math.min(W, H) * 0.03);
  // Vlastní poloha (hráč kameru přetáhl): levý horní roh jako podíl obrazu, drží se uvnitř obrazu.
  const custom = typeof cam.x === 'number' && Number.isFinite(cam.x) && typeof cam.y === 'number' && Number.isFinite(cam.y);
  const x = custom ? Math.round(Math.max(0, Math.min(W - w, cam.x! * W))) : cam.position.endsWith('left') ? margin : W - w - margin;
  const y = custom ? Math.round(Math.max(0, Math.min(H - h, cam.y! * H))) : cam.position.startsWith('top') ? margin : H - h - margin;
  const radius = cam.shape === 'circle' ? w / 2 : cam.shape === 'rounded' ? Math.round(Math.min(w, h) * 0.12) : 0;
  return { x, y, w, h, sx, sy, sw, sh, radius };
}

/** Nejmenší / největší šířka obrazu v obraze (podíl šířky obrazu). */
export const PIP_WIDTH_MIN = 0.1;
export const PIP_WIDTH_MAX = 0.8;

/**
 * Obraz v obraze (druhý monitor / okno): obdélník v poměru stran zdroje,
 * šířka jako podíl obrazu, levý horní roh jako podíl obrazu - drží se
 * uvnitř. Stejná funkce pro vysílání, přehrávač i zapečení do klipu.
 */
export function pipRect(frameW: number, frameH: number, aspect: number, p: { x: number; y: number; w: number; maxW?: number | null }): { x: number; y: number; w: number; h: number } {
  const W = Math.max(2, frameW);
  const H = Math.max(2, frameH);
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 16 / 9;
  const max = typeof p.maxW === 'number' && p.maxW > 0 ? Math.min(1, p.maxW) : PIP_WIDTH_MAX;
  let w = Math.round(W * Math.min(max, Math.max(PIP_WIDTH_MIN, Number.isFinite(p.w) ? p.w : 0.3)));
  let h = Math.round(w / a);
  // Nikdy víc než 80 % výšky (okno na výšku na monitoru na šířku).
  if (h > H * 0.8) {
    h = Math.round(H * 0.8);
    w = Math.round(h * a);
  }
  w = Math.max(2, w - (w % 2));
  h = Math.max(2, h - (h % 2));
  const x = Math.round(Math.max(0, Math.min(W - w, (Number.isFinite(p.x) ? p.x : 0) * W)));
  const y = Math.round(Math.max(0, Math.min(H - h, (Number.isFinite(p.y) ? p.y : 0) * H)));
  return { x, y, w, h };
}
