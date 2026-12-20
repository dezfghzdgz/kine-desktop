/**
 * Uložené titulky klipů a zapamatované hlasy - jen v počítači hráče (userData), nic z toho
 * appka nikam neposílá.
 *
 *   subtitles/<id klipu>.json   dokument titulků + otisky hlasů mluvčích z tohohle klipu
 *   voices.json                 hlasy, které hráč pojmenoval (jméno, barva, otisk) - příště
 *                               je appka pozná a pojmenuje sama
 *
 * Otisk hlasu je řada čísel, podle které se pozná stejný hlas; hlas se z něj přehrát nedá.
 * Bez Electronu - má test (tests/subtitleStore.test.mjs).
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { centroid, sanitizeSubtitleDoc, shiftSubtitleDoc, type SubtitleDoc, type VoiceProfile } from '../shared/subtitles';

const ID = /^[0-9a-z][0-9a-z_-]{5,80}$/i;
const HEX = /^#[0-9a-f]{6}$/i;
export const VOICES_MAX = 40;

type Stored = { doc: SubtitleDoc; voiceprints: Record<string, number[]> };

function cleanPrints(value: unknown): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  if (!value || typeof value !== 'object') return out;
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[a-z0-9_-]{1,24}$/i.test(key) || !Array.isArray(v) || v.length < 8 || v.length > 2048) continue;
    if (v.every((x) => typeof x === 'number' && Number.isFinite(x))) out[key] = v as number[];
  }
  return out;
}

function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

export class SubtitleStore {
  constructor(private dir: string, private voicesFile: string, private log: (line: string) => void = () => undefined) {}

  private file(clipId: string): string | null {
    return ID.test(clipId) ? join(this.dir, `${clipId}.json`) : null;
  }

  private read(clipId: string): Stored | null {
    const file = this.file(clipId);
    if (!file || !existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { doc?: unknown; voiceprints?: unknown };
      const doc = sanitizeSubtitleDoc(raw.doc);
      return doc ? { doc, voiceprints: cleanPrints(raw.voiceprints) } : null;
    } catch (e) {
      this.log(`titulky: ${clipId} nejdou přečíst (${(e as Error).message})`);
      return null;
    }
  }

  has(clipId: string): boolean {
    const file = this.file(clipId);
    return !!file && existsSync(file);
  }

  get(clipId: string): SubtitleDoc | null {
    return this.read(clipId)?.doc ?? null;
  }

  /** Otisky hlasů mluvčích klipu (id mluvčího -> otisk); bez titulků prázdné. */
  prints(clipId: string): Record<string, number[]> {
    return this.read(clipId)?.voiceprints ?? {};
  }

  /** Nově rozpoznané titulky (s otisky hlasů) - přepíšou, co u klipu bylo. */
  put(clipId: string, doc: SubtitleDoc, voiceprints: Record<string, number[]> = {}): SubtitleDoc | null {
    const file = this.file(clipId);
    const clean = sanitizeSubtitleDoc(doc);
    if (!file || !clean) return null;
    mkdirSync(this.dir, { recursive: true });
    writeJson(file, { doc: clean, voiceprints: cleanPrints(voiceprints) });
    return clean;
  }

  /**
   * Titulky upravené hráčem. Otisky hlasů zůstávají ty z rozpoznání; když hráč mluvčího
   * (který otisk má) přejmenoval, hlas se zapamatuje pod tím jménem a barvou.
   */
  save(clipId: string, incoming: unknown): SubtitleDoc | null {
    const file = this.file(clipId);
    const doc = sanitizeSubtitleDoc(incoming);
    if (!file || !doc) return null;
    const prev = this.read(clipId);
    const prints = prev?.voiceprints ?? {};
    let voices = this.voices();
    let changed = false;
    for (const speaker of doc.speakers) {
      const print = prints[speaker.id];
      if (!print) {
        speaker.voice = null;
        continue;
      }
      const before = prev?.doc.speakers.find((s) => s.id === speaker.id);
      const known = speaker.voice ? voices.find((v) => v.id === speaker.voice) : undefined;
      const renamed = speaker.name !== '' && !!before && speaker.name !== before.name;
      if (known) {
        // Už zapamatovaný hlas: jméno a barva se drží toho, co hráč nastavil naposledy.
        if (known.name !== speaker.name && speaker.name !== '') {
          known.name = speaker.name;
          changed = true;
        }
        if (known.color !== speaker.color) {
          known.color = speaker.color;
          changed = true;
        }
        if (renamed || before?.voice !== speaker.voice) {
          known.centroid = centroid([...new Array<number[]>(Math.min(known.count, 5)).fill(known.centroid), print]);
          known.count += 1;
          changed = true;
        }
      } else if (renamed) {
        const profile: VoiceProfile = { id: randomUUID(), name: speaker.name, color: speaker.color, centroid: print, count: 1 };
        voices = [profile, ...voices].slice(0, VOICES_MAX);
        speaker.voice = profile.id;
        changed = true;
      } else speaker.voice = null;
    }
    if (changed) this.writeVoices(voices);
    // Co okno neposílá zpátky, zůstává: zvuky a popis dění pro plán sestřihu a verze rozpoznávání. Jakmile hráč
    // sáhl na řádky (text, čas, mluvčí), jsou titulky "ručně upravené" a samy se už nepřepíšou.
    if (prev) {
      if (!doc.events && prev.doc.events) doc.events = prev.doc.events;
      if (!doc.scenes && prev.doc.scenes) doc.scenes = prev.doc.scenes;
      if (doc.engine === undefined && prev.doc.engine !== undefined) doc.engine = prev.doc.engine;
      const key = (d: SubtitleDoc) => JSON.stringify(d.lines.map((l) => [l.t0, l.t1, l.text, l.speaker]));
      if (prev.doc.edited || key(prev.doc) !== key(doc)) doc.edited = true;
    }
    mkdirSync(this.dir, { recursive: true });
    writeJson(file, { doc, voiceprints: prints });
    return doc;
  }

  /**
   * Klip byl zkrácen / zrychlen: titulky (nevypálené) se posunou a uloží k výsledku - k témuž
   * klipu (přepsání) nebo k novému. Otisky hlasů jdou s nimi.
   */
  transfer(fromId: string, toId: string, start: number, end: number, speed: number): void {
    const prev = this.read(fromId);
    const file = this.file(toId);
    if (!prev || !file) return;
    const doc = shiftSubtitleDoc(prev.doc, start, end, speed);
    if (doc.lines.length === 0) {
      if (fromId === toId) this.remove(toId);
      return;
    }
    mkdirSync(this.dir, { recursive: true });
    writeJson(file, { doc, voiceprints: prev.voiceprints });
  }

  remove(clipId: string): void {
    const file = this.file(clipId);
    if (file) rmSync(file, { force: true });
  }

  /** Titulky klipů, které už v knihovně nejsou (smazané nadobro), uklidí. Vrátí počet. */
  prune(validIds: ReadonlySet<string>): number {
    let removed = 0;
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      if (validIds.has(name.slice(0, -5))) continue;
      rmSync(join(this.dir, name), { force: true });
      removed++;
    }
    return removed;
  }

  // ---- zapamatované hlasy --------------------------------------------------------------------

  voices(): VoiceProfile[] {
    try {
      const raw = JSON.parse(readFileSync(this.voicesFile, 'utf8')) as unknown;
      if (!Array.isArray(raw)) return [];
      const out: VoiceProfile[] = [];
      for (const v of raw as Partial<VoiceProfile>[]) {
        if (!v || typeof v.id !== 'string' || !ID.test(v.id) || !Array.isArray(v.centroid) || v.centroid.length < 8 || v.centroid.length > 2048) continue;
        if (!v.centroid.every((x) => typeof x === 'number' && Number.isFinite(x))) continue;
        out.push({
          id: v.id,
          name: String(v.name ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40),
          color: typeof v.color === 'string' && HEX.test(v.color) ? v.color.toLowerCase() : '#ffffff',
          centroid: v.centroid,
          count: Number.isFinite(Number(v.count)) ? Math.max(1, Math.floor(Number(v.count))) : 1,
        });
      }
      return out.slice(0, VOICES_MAX);
    } catch {
      return [];
    }
  }

  private writeVoices(voices: VoiceProfile[]): void {
    writeJson(this.voicesFile, voices.slice(0, VOICES_MAX));
  }

  /** Seznam pro nastavení - bez otisků (ty okno nepotřebuje). */
  voiceList(): { id: string; name: string; color: string; count: number }[] {
    return this.voices().map((v) => ({ id: v.id, name: v.name, color: v.color, count: v.count }));
  }

  deleteVoice(id: string): void {
    this.writeVoices(this.voices().filter((v) => v.id !== id));
  }

  deleteAllVoices(): void {
    rmSync(this.voicesFile, { force: true });
  }
}
