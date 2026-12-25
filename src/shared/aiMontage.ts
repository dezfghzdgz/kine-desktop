/**
 * Režisér montáže (0.38.0): z klipů, úderů ve zvuku a rytmu hudby udělá edit - bez AI, jen podle
 * řemesla, které je vidět na lidských herních editech:
 *   - zásah padne přesně na dobu, ten nejlepší na drop;
 *   - klidná část hudby = delší záběry a filmové pruhy, divoká = střihy po jedné až dvou dobách;
 *   - na každý zásah úder kamery, na nejlepší rampa a záblesk; mezi místy rozmazaný přechod;
 *   - jeden vzhled barev na celé video, skoro žádný text.
 * Stejná pravidla doladí i plán od AI (dressMontage) - AI vybere chvíle, přesnost a tempo dodá počítač.
 *
 * Čistá logika - test tests/aiMontage.test.mjs.
 */
import { cutOutputSeconds, cutTimeOut, endForOutput, sanitizeCutFx, type AiCutFx, type AiHit } from './aiEffects';
import type { AiCut } from './aiEdit';
import type { AudioMoments, AudioPeak } from './aiMoments';
import type { MusicInfo } from './aiMusic';

const round2 = (n: number) => Math.round(n * 100) / 100;

export type MontageClip = { id: string; durationSeconds: number; moments: AudioMoments | null };
type Moment = { clip: string; t: number; strength: number; order: number; motion: number };

/** Pohyb v obraze kolem zásahu (vteřina před a po); bez rozboru obrazu null. */
function motionAround(m: AudioMoments | null, t: number): number | null {
  const part = (m?.motion ?? []).slice(Math.max(0, Math.floor(t - 1)), Math.floor(t + 1) + 1);
  return part.length > 0 ? part.reduce((a, b) => a + b, 0) / part.length : null;
}

/** Zásahy ze všech klipů, nejsilnější první; klip bez úderů dá svůj konec (klip vzniká těsně po akci). */
export function montageMoments(clips: readonly MontageClip[]): Moment[] {
  const out: Moment[] = [];
  clips.forEach((c, order) => {
    const still = c.moments?.still ?? [];
    const peaks = (c.moments?.peaks ?? []).filter((p) => p.t < c.durationSeconds - 0.2 && !still.some((s) => p.t >= s.t0 && p.t <= s.t1));
    if (peaks.length === 0 && c.durationSeconds >= 1.5) out.push({ clip: c.id, t: round2(Math.max(0.6, c.durationSeconds - Math.min(3, c.durationSeconds / 2))), strength: 1, order, motion: 0 });
    for (const p of peaks) out.push({ clip: c.id, t: p.t, strength: p.strength, order, motion: motionAround(c.moments, p.t) ?? 0 });
  });
  // Rána bez pohybu je hovor při čekání, ne akce: takové jdou jen, když nic lepšího není.
  const moving = out.map((m) => m.motion).filter((v) => v > 0).sort((a, b) => a - b);
  const usual = moving.length > 0 ? moving[Math.floor(moving.length / 2)] : 0;
  const live = usual > 0 ? out.filter((m) => m.motion >= Math.max(4, usual * 0.4)) : out;
  const pool = live.length >= 4 ? live : out;
  const score = (m: Moment) => m.strength + (usual > 0 ? Math.min(2, m.motion / usual) : 0);
  return pool.sort((a, b) => score(b) - score(a) || a.order - b.order || a.t - b.t);
}

const levelAt = (info: MusicInfo, t: number) => (info.sections.find((s) => t < s.t1) ?? info.sections[info.sections.length - 1])?.level ?? 'mid';

/**
 * Střihy na hudbu: mřížka podle dob a síly hudby, do ní zásahy (nejlepší na drop, ostatní tak, aby
 * vedle sebe nebyl dvakrát stejný klip). Zásah leží ve střihu na době. Vrací střihy i s efekty.
 */
export function montageCuts(clips: readonly MontageClip[], info: MusicInfo, targetSeconds = info.durationSeconds): AiCut[] {
  const length = Math.min(targetSeconds, info.durationSeconds);
  const beats = [0, ...info.beats.filter((b) => b > 0.05 && b < length - 0.2)];
  const moments = montageMoments(clips);
  if (moments.length === 0 || beats.length < 2) return [];
  // Hranice střihů v dobách. Drop musí být hranice.
  const drop = info.drops.find((d) => d > 1 && d < length - 1) ?? null;
  const dropBeat = drop === null ? -1 : beats.reduce((best, b, i) => (Math.abs(b - drop) < Math.abs(beats[best] - drop) ? i : best), 0);
  const slots: { t0: number; t1: number; level: 'calm' | 'mid' | 'intense'; drop: boolean }[] = [];
  let i = 0;
  let n = 0;
  while (i < beats.length && slots.length < 38) {
    const level = levelAt(info, beats[i]);
    const pattern = level === 'calm' ? [8, 6] : level === 'intense' ? [2, 1, 1, 4, 2] : [4, 3, 2];
    let step = pattern[n++ % pattern.length];
    const beat = (beats[Math.min(beats.length - 1, i + 1)] - beats[i]) || 0.5;
    while (step * beat < 0.55) step++;
    if (dropBeat > i && i + step > dropBeat) step = dropBeat - i;
    if (dropBeat > i && dropBeat - (i + step) === 1 && step > 1) step--;
    const next = i + step;
    slots.push({ t0: beats[i], t1: next < beats.length ? beats[next] : length, level, drop: i === dropBeat });
    i = next;
  }
  const last = slots[slots.length - 1];
  if (last && last.t1 - last.t0 < 0.5 && slots.length > 1) {
    slots[slots.length - 2].t1 = last.t1;
    slots.pop();
  }
  // Pořadí: nejlepší zásah na drop, druhý nejlepší na konec, zbytek podle toho, jak se natáčelo.
  const pool = [...moments];
  const pick = new Map<number, Moment>();
  const dropSlot = slots.findIndex((s) => s.drop);
  // Na drop nejsilnější zásah, před kterým se v klipu už něco dělo (ne hned první vteřina).
  if (dropSlot >= 0) pick.set(dropSlot, pool.splice(Math.max(0, pool.findIndex((m) => m.strength >= pool[0].strength && m.t > 2)), 1)[0]);
  if (pool.length > 0 && slots.length > 2 && !pick.has(slots.length - 1)) pick.set(slots.length - 1, pool.shift()!);
  const need = slots.length - pick.size;
  const rest = pool.slice(0, need).sort((a, b) => a.order - b.order || a.t - b.t);
  // Málo zásahů: zopakují se s jiným začátkem (v editech běžné - druhý pohled na tu samou chvíli).
  const base = rest.length > 0 ? rest : moments;
  let k = 0;
  const cuts: AiCut[] = [];
  slots.forEach((slot, s) => {
    let m = pick.get(s);
    if (!m) {
      m = base[k % base.length];
      const prev = cuts[cuts.length - 1]?.clip;
      if (m.clip === prev && base.length > 2) {
        const swap = base.findIndex((x, j) => j > k % base.length && x.clip !== prev);
        if (swap > 0 && k < base.length) [base[k], base[swap]] = [base[swap], base[k]];
        m = base[k % base.length];
      }
      k++;
    }
    const dur = clips.find((c) => c.id === m!.clip)?.durationSeconds ?? 0;
    const out = slot.t1 - slot.t0;
    const inside = beats.filter((b) => b > slot.t0 + 0.05 && b < slot.t1 - 0.15);
    // Kde ve střihu má zásah padnout: na dropu hned, jinak na dobu kolem 45 % střihu.
    const lead = slot.drop ? 0.05 : inside.length > 0 ? inside.reduce((best, b) => (Math.abs(b - slot.t0 - out * 0.45) < Math.abs(best - slot.t0 - out * 0.45) ? b : best), inside[0]) - slot.t0 : Math.min(0.25, out * 0.35);
    const start = round2(Math.max(0, Math.min(dur - out, m.t - lead)));
    if (dur < 0.5) return;
    cuts.push({ clip: m.clip, start, end: round2(Math.min(dur, start + out)), note: '', hits: [{ at: round2(Math.max(0, m.t - start)), kind: slot.drop || s === slots.length - 1 ? 'slam' : 'punch' }] });
  });
  return dressMontage(cuts, new Map(clips.map((c) => [c.id, c.moments?.peaks ?? []])), info);
}

/**
 * Doladění plánu ve stylu montáž (od AI i z montageCuts): údery na skutečné rány ve zvuku, rampy na
 * nejlepších, přechody mezi místy, jednotný vzhled a cukání v divoké části. Co si AI nebo hráč
 * vybrali sami, zůstává. Délky střihů ve výsledku se nemění (jsou na dobách).
 */
export function dressMontage<C extends AiCut>(cuts: readonly C[], peaks: ReadonlyMap<string, readonly AudioPeak[]>, info: MusicInfo | null, clipSeconds?: (id: string) => number): C[] {
  const looks = cuts.map((c) => sanitizeCutFx(c).filter).filter(Boolean);
  const look = looks[0] ?? 'teal';
  let t = 0;
  let ramps = cuts.filter((c) => !!c.ramp).length;
  const maxRamps = Math.max(1, Math.round(cuts.length / 5));
  return cuts.map((raw, i) => {
    const cut: C = { ...raw };
    const outLen = cutOutputSeconds({ ...cut, card: undefined });
    const from = t + (cut.card?.dur ?? 0);
    const onDrop = !!info && info.drops.some((d) => Math.abs(d - from) < 0.12);
    const level = info ? levelAt(info, from + 0.05) : 'mid';
    const length = cut.end - cut.start;
    const inside = (peaks.get(cut.clip) ?? []).filter((p) => p.t >= cut.start + 0.05 && p.t <= cut.end - 0.1);
    if (!cut.hits || cut.hits.length === 0) {
      const best = [...inside].sort((a, b) => b.strength - a.strength || a.t - b.t).slice(0, length > 2.5 ? 2 : 1);
      // Všechno naráz (slam) jen na dropu - kdyby bouchl každý střih, nevyčnívá žádný.
      const hits: AiHit[] = best.map((p, k) => ({ at: round2(p.t - cut.start), kind: k === 0 && onDrop ? 'slam' : 'punch' }));
      if (hits.length > 0) cut.hits = hits.sort((a, b) => a.at - b.at);
    }
    cut.filter ??= look;
    if (level !== 'calm') cut.blur ??= true;
    if (info && level === 'intense') cut.pulse ??= true;
    if (level === 'calm' && i < cuts.length * 0.35) {
      cut.bars ??= true;
      if (!cut.zoom && !cut.ramp) Object.assign(cut, { zoom: 1.12, push: true });
    }
    // Rampa na nejlepší zásahy; v delších střizích i na obyčejný - střídání rychle / pomalu dělá tempo editu.
    const strong = cut.hits?.find((h) => h.kind === 'slam') ?? (outLen >= 1.4 ? cut.hits?.[0] : undefined);
    if (strong && level !== 'calm' && ramps < maxRamps && !cut.freeze && !cut.speed && !cut.ramp && outLen >= 0.9 && strong.at > 0.35 && strong.at < length - 0.3) {
      // Rampa zabere víc klipu za stejný čas: konec se posune tak, aby střih ve výsledku trval stejně.
      const withRamp = { ...cut, ramp: { at: strong.at, slow: 0.45 } };
      const total = clipSeconds?.(cut.clip) ?? cut.end + 4;
      const end = endForOutput(withRamp, outLen, total);
      if (Math.abs(cutOutputSeconds({ ...withRamp, end, card: undefined }) - outLen) < 0.06 && cutTimeOut({ ...withRamp, end }, strong.at) < outLen - 0.15) {
        cut.ramp = withRamp.ramp;
        cut.end = end;
        ramps++;
      }
    }
    const prev = cuts[i - 1];
    if (prev && !cut.transition && outLen >= 0.8) {
      const place = prev.clip !== cut.clip || Math.abs(prev.end - cut.start) > 6;
      if (onDrop) cut.transition = 'flash';
      else if (place && level !== 'calm' && i % 2 === 0) cut.transition = i % 4 === 0 ? 'zoom' : 'blur';
      else if (place && level === 'calm') cut.transition = 'dip';
    }
    t += cutOutputSeconds(cut);
    return cut;
  });
}

/**
 * Zásahy na doby: střih se posune v klipu (délka zůstane), aby jeho hlavní zásah padl na nejbližší dobu.
 * Nejvýš o 0,35 s a jen v mezích klipu - o víc už by se ztratil začátek akce.
 */
export function hitsOnBeats<C extends AiCut>(cuts: readonly C[], beats: readonly number[], clipSeconds: (id: string) => number): C[] {
  let t = 0;
  return cuts.map((cut) => {
    const len = cutOutputSeconds(cut);
    const from = t + (cut.card?.dur ?? 0);
    t += len;
    const hit = cut.hits?.find((h) => h.kind === 'slam') ?? cut.hits?.[0];
    if (!hit || cut.ramp || cut.freeze) return cut;
    const speed = cut.speed && cut.speed > 0 ? cut.speed : 1;
    const at = from + cutTimeOut(cut, hit.at);
    const near = beats.filter((b) => b >= from + 0.02 && b < from + len - 0.1).reduce<number | null>((best, b) => (best === null || Math.abs(b - at) < Math.abs(best - at) ? b : best), null);
    if (near === null) return cut;
    // Zásah má být ve výsledku později o `move` -> střih v klipu začne dřív.
    const move = (near - at) * speed;
    if (Math.abs(move) < 0.02 || Math.abs(move) > 0.35) return cut;
    const start = round2(cut.start - move);
    const end = round2(cut.end - move);
    if (start < 0 || end > clipSeconds(cut.clip)) return cut;
    const shift = (v: number) => round2(Math.max(0, v + move));
    return {
      ...cut,
      start,
      end,
      hits: cut.hits!.map((h) => ({ ...h, at: shift(h.at) })),
      ...(cut.sfxAt !== undefined ? { sfxAt: shift(cut.sfxAt) } : {}),
      ...(cut.scene ? { scene: cut.scene.map((s) => ({ ...s, at: shift(s.at) })) } : {}),
      ...(cut.detail ? { detail: { ...cut.detail, at: shift(cut.detail.at) } } : {}),
    };
  });
}
