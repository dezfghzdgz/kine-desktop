/**
 * Ladění barev a pohyb kamery v obraze - ruční nástroje editoru (klip i střižna AI sestřihu).
 *
 * Barvy: jas, kontrast, sytost, teplota, odstín, stíny, světla, vinětace, ostrost a zrno (-100 až 100,
 * 0 = beze změny). Náhled v okně počítá stejným vzorcem jako ffmpeg (SVG filtr s maticí a křivkou),
 * takže to, co je vidět, vyjde i ve výsledku; ostrost a zrno náhled neukazuje.
 *
 * Kamera: klíčové snímky (kdy, přiblížení, střed) - mezi nimi se obraz plynule přesune.
 */
export const GRADE_KEYS = ['exposure', 'contrast', 'saturation', 'temperature', 'tint', 'shadows', 'highlights', 'vignette', 'sharpen', 'grain'] as const;
export type GradeKey = (typeof GRADE_KEYS)[number];
/** Co jde jen přidat (0-100). */
export const GRADE_POSITIVE: ReadonlySet<GradeKey> = new Set(['vignette', 'sharpen', 'grain']);
export type Grade = Partial<Record<GradeKey, number>>;

export function sanitizeGrade(raw: unknown): Grade | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Grade = {};
  for (const k of GRADE_KEYS) {
    const v = Math.round(Number((raw as Record<string, unknown>)[k]));
    if (!Number.isFinite(v) || v === 0) continue;
    out[k] = Math.max(GRADE_POSITIVE.has(k) ? 0 : -100, Math.min(100, v));
    if (out[k] === 0) delete out[k];
  }
  return Object.keys(out).length > 0 ? out : null;
}

const f4 = (n: number) => String(Math.round(n * 10000) / 10000);
const part = (g: Grade, k: GradeKey) => (g[k] ?? 0) / 100;

/** Zesílení barevných kanálů (teplota: do oranžova / do modra, odstín: do fialova / do zelena, jas). */
function gains(g: Grade): [number, number, number] {
  const t = part(g, 'temperature') * 0.18;
  const n = part(g, 'tint') * 0.14;
  const e = Math.pow(2, part(g, 'exposure') * 0.9);
  return [(1 + t + n / 2) * e, (1 - n) * e, (1 - t + n / 2) * e];
}

/** Křivka stínů a světel v pěti bodech (0, 1/4, 1/2, 3/4, 1). */
export function gradeCurve(g: Grade): number[] | null {
  const s = part(g, 'shadows');
  const h = part(g, 'highlights');
  if (!s && !h) return null;
  const lim = (n: number) => Math.max(0, Math.min(1, n));
  return [lim(s > 0 ? s * 0.08 : 0), lim(0.25 + s * 0.12), 0.5, lim(0.75 + h * 0.12), lim(h < 0 ? 1 + h * 0.08 : 1)];
}

/** Filtry ffmpeg pro ladění barev. `h` = výška obrazu (síla ostření). */
export function gradeFilters(g: Grade): string[] {
  const out: string[] = [];
  const c = 1 + part(g, 'contrast') * 0.6;
  const s = 1 + part(g, 'saturation');
  const [r, gr, b] = gains(g);
  if (c !== 1 || s !== 1 || r !== 1 || gr !== 1 || b !== 1) {
    // Všechno jednou maticí 3x3 v RGB + posun kontrastu (colorchannelmixer posun neumí, proto lutrgb).
    const m = colorMatrix(g);
    out.push(`format=gbrp,colorchannelmixer=rr=${f4(m[0])}:rg=${f4(m[1])}:rb=${f4(m[2])}:gr=${f4(m[3])}:gg=${f4(m[4])}:gb=${f4(m[5])}:br=${f4(m[6])}:bg=${f4(m[7])}:bb=${f4(m[8])}`);
    if (c !== 1) {
      const shift = f4((1 - c) * 127.5);
      out.push(`lutrgb=r='clip(val*${f4(c)}+${shift},0,255)':g='clip(val*${f4(c)}+${shift},0,255)':b='clip(val*${f4(c)}+${shift},0,255)'`);
    }
  }
  const curve = gradeCurve(g);
  // Přímky mezi body (stejně jako náhled), ne vyhlazená křivka.
  if (curve) {
    const seg = (i: number) => `${f4(curve[i] * 255)}+(val-${f4(i * 63.75)})*${f4((curve[i + 1] - curve[i]) * 4)}`;
    const e = `if(lt(val,63.75),${seg(0)},if(lt(val,127.5),${seg(1)},if(lt(val,191.25),${seg(2)},${seg(3)})))`;
    out.push(`${out.length ? '' : 'format=gbrp,'}lutrgb=r='${e}':g='${e}':b='${e}'`);
  }
  if (g.sharpen) out.push(`unsharp=5:5:${f4(part(g, 'sharpen') * 1.6)}:5:5:0`);
  if (g.vignette) out.push(`vignette=a=${f4(part(g, 'vignette') * 0.9)}`);
  if (g.grain) out.push(`noise=alls=${Math.round(part(g, 'grain') * 28)}:allf=t`);
  if (out.length > 0) out.push('format=yuv420p');
  return out;
}

/** Matice 3x3 (řádky R, G, B): sytost a teplota / odstín / jas. */
export function colorMatrix(g: Grade): number[] {
  const s = 1 + part(g, 'saturation');
  const k = gains(g);
  const l = [0.2126, 0.7152, 0.0722];
  const out: number[] = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) out.push((l[col] * (1 - s) + (row === col ? s : 0)) * k[row]);
  return out;
}

/** Totéž pro náhled: hodnoty feColorMatrix (4x5) a tabulka feFuncR/G/B (null = bez křivky). */
export function gradePreview(g: Grade): { matrix: string; table: string | null; vignette: number } {
  const c = 1 + part(g, 'contrast') * 0.6;
  const m = colorMatrix(g).map((v) => f4(v * c));
  const o = f4((1 - c) / 2);
  const curve = gradeCurve(g);
  return { matrix: `${m[0]} ${m[1]} ${m[2]} 0 ${o} ${m[3]} ${m[4]} ${m[5]} 0 ${o} ${m[6]} ${m[7]} ${m[8]} 0 ${o} 0 0 0 1 0`, table: curve ? curve.map(f4).join(' ') : null, vignette: part(g, 'vignette') };
}

// ---- kamera ------------------------------------------------------------------------------------------

export type CameraKey = { /** Vteřiny od začátku střihu. */ at: number; /** 1 = celý obraz, až 4. */ zoom: number; /** Střed výřezu (0-1). */ x: number; y: number };
export const CAMERA_KEYS_MAX = 12;
export const CAMERA_ZOOM_MAX = 4;

export function sanitizeCameraKeys(raw: unknown): CameraKey[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CameraKey[] = [];
  const lim = (v: unknown, lo: number, hi: number, d: number) => (Number.isFinite(Number(v)) && v !== null ? Math.round(Math.max(lo, Math.min(hi, Number(v))) * 1000) / 1000 : d);
  for (const item of raw.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const k = item as Record<string, unknown>;
    const at = Number(k.at);
    if (!Number.isFinite(at) || at < 0 || at > 3600) continue;
    out.push({ at: Math.round(at * 100) / 100, zoom: lim(k.zoom, 1, CAMERA_ZOOM_MAX, 1), x: lim(k.x, 0, 1, 0.5), y: lim(k.y, 0, 1, 0.5) });
  }
  out.sort((a, b) => a.at - b.at);
  const unique = out.filter((k, i) => i === out.length - 1 || out[i + 1].at - k.at > 0.04).slice(0, CAMERA_KEYS_MAX);
  return unique.length > 0 ? unique : null;
}

/** Přiblížení a střed v čase `t`: mezi klíčovými snímky plynule (rozjezd i dojezd). */
export function cameraAt(keys: readonly CameraKey[], t: number): { zoom: number; x: number; y: number } {
  if (keys.length === 0) return { zoom: 1, x: 0.5, y: 0.5 };
  if (t <= keys[0].at) return keys[0];
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (t > b.at) continue;
    const p = (t - a.at) / Math.max(0.001, b.at - a.at);
    const e = p * p * (3 - 2 * p);
    return { zoom: a.zoom + (b.zoom - a.zoom) * e, x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
  }
  return keys[keys.length - 1];
}

/** Výrazy ffmpeg pro totéž (`v` = proměnná času): přiblížení, levý a horní okraj výřezu. */
export function cameraExpr(keys: readonly CameraKey[], v: string): { zoom: string; x: string; y: string } {
  const expr = (get: (k: CameraKey) => number) => {
    let e = f4(get(keys[keys.length - 1]));
    for (let i = keys.length - 1; i > 0; i--) {
      const a = keys[i - 1];
      const b = keys[i];
      const p = `((${v}-${f4(a.at)})/${f4(Math.max(0.001, b.at - a.at))})`;
      const d = get(b) - get(a);
      const mid = d === 0 ? f4(get(a)) : `${f4(get(a))}+${f4(d)}*${p}*${p}*(3-2*${p})`;
      e = `if(lt(${v},${f4(b.at)}),${mid},${e})`;
    }
    return keys.length > 1 ? `if(lt(${v},${f4(keys[0].at)}),${f4(get(keys[0]))},${e})` : e;
  };
  return { zoom: expr((k) => k.zoom), x: expr((k) => k.x), y: expr((k) => k.y) };
}

/** Kamera od zadaného místa: časy od `start`, a co bylo před ním, platí jako výchozí poloha. */
export function keysFrom(keys: readonly CameraKey[] | undefined, start: number): CameraKey[] | undefined {
  if (!keys || keys.length === 0) return undefined;
  const later = keys.filter((k) => k.at > start).map((k) => ({ ...k, at: Math.round((k.at - start) * 100) / 100 }));
  return keys[0].at <= start ? [{ at: 0, ...pick(cameraAt(keys, start)) }, ...later] : later;
}
const pick = (c: { zoom: number; x: number; y: number }) => ({ zoom: c.zoom, x: c.x, y: c.y });
