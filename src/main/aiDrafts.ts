/**
 * Rozpracované AI střihy - jen v počítači hráče (userData/ai-drafts/<id>.json). Ukládají se samy při
 * úpravách, dají se zavřít a kdykoli otevřít znovu. Obsahují jen plán (časy, efekty, cesty k hudbě a
 * vložkám), ne videa. Bez Electronu - má test (tests/aiDrafts.test.mjs).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planSeconds, type AiDraft, type AiDraftInfo } from '../shared/aiEdit';

const ID = /^[0-9a-z][0-9a-z-]{7,60}$/i;
export const DRAFTS_MAX = 40;
const MAX_BYTES = 3_000_000;

function clean(value: unknown): AiDraft | null {
  const r = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (typeof r.id !== 'string' || !ID.test(r.id) || !Array.isArray(r.ids)) return null;
  const ids = r.ids.filter((x): x is string => typeof x === 'string' && x.length < 100).slice(0, 50);
  const planOf = (x: unknown) => (x && typeof x === 'object' && Array.isArray((x as { cuts?: unknown }).cuts) ? (x as AiDraft['plan']) : null);
  if (ids.length === 0) return null;
  return { id: r.id, ids, plan: planOf(r.plan), planAi: planOf(r.planAi), project: typeof r.project === 'string' ? r.project : null, at: typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : Date.now() };
}

export class AiDraftStore {
  private known: Map<string, AiDraftInfo> | null = null;
  constructor(private dir: string, private log: (line: string) => void = () => undefined) {}

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }
  private static info(d: AiDraft): AiDraftInfo {
    const cuts = d.plan?.cuts ?? [];
    return { id: d.id, ids: d.ids, project: d.project, at: d.at, title: String(d.plan?.title ?? ''), cuts: cuts.length, seconds: d.plan ? planSeconds(d.plan) : 0, clip: cuts[0]?.clip ?? d.ids[0] };
  }

  get(id: unknown): AiDraft | null {
    if (typeof id !== 'string' || !ID.test(id) || !existsSync(this.file(id))) return null;
    try {
      const d = clean(JSON.parse(readFileSync(this.file(id), 'utf8')));
      return d && d.id === id ? d : null;
    } catch (e) {
      this.log(`rozpracovaný střih ${id} nejde přečíst (${(e as Error).message})`);
      return null;
    }
  }

  /** Od naposledy upraveného. */
  list(): AiDraftInfo[] {
    if (!this.known) {
      this.known = new Map();
      for (const f of existsSync(this.dir) ? readdirSync(this.dir) : []) {
        const d = f.endsWith('.json') ? this.get(f.slice(0, -5)) : null;
        try {
          if (d) this.known.set(d.id, AiDraftStore.info(d));
        } catch {
          // poškozený plán - jako by nebyl
        }
      }
    }
    return [...this.known.values()].sort((a, b) => b.at - a.at);
  }

  save(value: unknown): boolean {
    const d = clean(value);
    if (!d) return false;
    d.at = Date.now();
    const text = JSON.stringify(d);
    if (text.length > MAX_BYTES) return false;
    this.list();
    const info = AiDraftStore.info(d);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${this.file(d.id)}.tmp`, text);
    renameSync(`${this.file(d.id)}.tmp`, this.file(d.id));
    this.known!.set(d.id, info);
    for (const old of this.list().slice(DRAFTS_MAX)) this.remove(old.id);
    return true;
  }

  remove(id: unknown): void {
    if (typeof id !== 'string' || !ID.test(id)) return;
    this.list();
    rmSync(this.file(id), { force: true });
    this.known!.delete(id);
  }
}
