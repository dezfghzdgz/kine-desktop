import { globalShortcut } from 'electron';
import { backupBlockedVks, hotkeyLabel, hotkeyVks, HotkeyDeduper, isSimpleHotkey, parseHotkey, toAccelerator } from '../shared/hotkeys';
import type { WinHelper } from './winHelper';
import { log } from './log';

/**
 * Zkratky appky - dva motory pod jednou střechou:
 *  - jednoduché (modifikátory + jedna klávesa) přes Electron globalShortcut,
 *  - složené (víc kláves, tlačítka myši, Pause…) přes pomocníka na Windows,
 *    který sleduje GetAsyncKeyState.
 *
 * Jednoduché zkratky na Windows hlídá pomocník navíc i sám (záloha): některé
 * hry systémové zkratky blokují (raw input s RIDEV_NOHOTKEYS - Unity, SDL…),
 * F9 pak ve hře nic neudělá, i když mimo hru jde. Stav klávesy přes
 * GetAsyncKeyState ale vidět je. Když se ozvou oba motory, platí první
 * (HotkeyDeduper) - jeden stisk = jeden klip.
 *
 * Který motor se použije, řeší tahle třída; zbytek appky jen dostane
 * "zkratka X stisknuta".
 */
/** brb = obrazovka "Hned jsem zpět" ve vysílání, scene = další scéna vysílání (obě jen když je hráč nastaví). */
export type HotkeyId = 'clip' | 'toggle' | 'record' | 'brb' | 'scene';
const HOTKEY_IDS: HotkeyId[] = ['clip', 'toggle', 'record', 'brb', 'scene'];

export type HotkeyProblem = { id: HotkeyId; hotkey: string; reason: HotkeyReason };
export type HotkeyReason = 'in-use' | 'unsupported' | 'helper-down' | 'invalid';

/** Do kolika ms je ohlášení druhým motorem pořád tentýž stisk. */
const PAIR_MS = 500;

export class HotkeyManager {
  /** Co pomocník hlídá: index z pomocníka -> zkratka (backup = záloha jednoduché zkratky). */
  private watches: { id: HotkeyId; backup: boolean }[] = [];
  private dedupe = new HotkeyDeduper(PAIR_MS);
  /** Už zapsáno do deníku: zkratka X ve hře Y šla jen přes zálohu. */
  private backupOnlyLogged = new Set<string>();
  private wanted: Record<HotkeyId, string> = { clip: '', toggle: '', record: '', brb: '', scene: '' };
  private problems: HotkeyProblem[] = [];
  private registered = new Set<string>();
  private lastSummary = '';

  constructor(
    private deps: {
      helper: WinHelper | null;
      onFire: (id: HotkeyId) => void;
      onProblemsChanged: () => void;
      /** Je v popředí okno appky? Pak se záloha nepoužije (systémová zkratka tam jde vždy a v poli pro zkratku by překážela). */
      appFocused?: () => boolean;
      /** Program v popředí (pro deník), když ho pomocník zná. */
      foregroundExe?: () => string;
      /** Hlídač pro hry spuštěné jako správce (elevatedHotkeys.ts) - dostává stejné zkratky jako pomocník. */
      elevated?: (chords: number[][], blocked: number[][]) => void;
    }
  ) {
    deps.helper?.on({
      hotkey: (index) => {
        const watch = this.watches[index];
        if (!watch) return;
        if (watch.backup) this.fireBackup(watch.id);
        else if (this.dedupe.accept(watch.id, 'helper')) {
          log(`zkratka ${watch.id}: pomocník (složená zkratka)`);
          deps.onFire(watch.id);
        }
      },
      state: () => {
        // Pomocník naběhl/spadl - složené zkratky s ním ožívají/umírají.
        this.recomputeProblems();
        deps.onProblemsChanged();
      },
    });
  }

  chordsSupported(): boolean {
    return !!this.deps.helper && process.platform === 'win32';
  }

  currentProblems(): HotkeyProblem[] {
    return this.problems;
  }

  /** Zaregistruje zkratky (klip, zásobník, nahrávání, "Hned jsem zpět"); co nejde, skončí v problems (a hráč to uvidí v okně). */
  apply(hotkeys: Record<HotkeyId, string>): HotkeyProblem[] {
    this.wanted = { ...hotkeys };
    globalShortcut.unregisterAll();
    this.registered.clear();
    const chords: number[][] = [];
    const blocked: number[][] = [];
    this.watches = [];

    for (const id of HOTKEY_IDS) {
      const text = hotkeys[id];
      const parsed = parseHotkey(text);
      if (!parsed) continue;
      if (isSimpleHotkey(parsed)) {
        const acc = toAccelerator(parsed)!;
        let ok = false;
        try {
          ok = globalShortcut.register(acc, () => this.fireSystem(id));
        } catch (e) {
          log(`zkratka ${acc}: ${(e as Error).message}`);
        }
        if (ok) this.registered.add(text);
        else log(`zkratku ${acc} nejde zaregistrovat (drží ji jiný program)`);
        // Záloha přes pomocníka (hry, které systémové zkratky blokují).
        if (this.chordsSupported()) {
          this.watches.push({ id, backup: true });
          chords.push(hotkeyVks(parsed));
          blocked.push(backupBlockedVks(parsed));
        }
      } else if (this.chordsSupported()) {
        this.watches.push({ id, backup: false });
        chords.push(hotkeyVks(parsed));
        blocked.push([]);
      }
    }
    // Do deníku, co se opravdu hlídá - bez toho nejde zpětně poznat, jestli appka čekala na stejnou
    // klávesu, kterou hráč mačkal (jen při změně, ať se deník neplní).
    const summary = HOTKEY_IDS.filter((id) => hotkeys[id]).map((id) => {
      const text = hotkeys[id];
      const parsed = parseHotkey(text);
      const how = !parsed ? 'neplatná' : isSimpleHotkey(parsed) ? `${this.registered.has(text) ? 'systémová ano' : 'systémová NE'}${this.chordsSupported() ? ' + záloha' : ''}` : this.chordsSupported() ? 'jen pomocník' : 'nejde';
      return `${id}=${hotkeyLabel(text)} (${how})`;
    }).join(', ');
    if (summary !== this.lastSummary) {
      this.lastSummary = summary;
      log(`zkratky: ${summary || 'žádná není nastavená'}`);
    }
    this.deps.helper?.setHotkeys(chords, blocked);
    this.deps.elevated?.(chords, blocked);
    this.recomputeProblems();
    return this.problems;
  }

  /**
   * Stisk ohlásil hlídač, který běží jako správce - jediný, kdo klávesy vidí, když hra běží
   * jako správce. Jinde ho předběhne systémová zkratka nebo pomocník (jeden stisk = jedna akce).
   */
  fireElevated(index: number): void {
    const watch = this.watches[index];
    if (!watch) return;
    if (watch.backup && this.deps.appFocused?.()) return;
    if (!this.dedupe.accept(watch.id, 'elevated')) return;
    log(`zkratka ${watch.id}: hlídač jako správce (v popředí ${this.deps.foregroundExe?.() || '?'})`);
    this.deps.onFire(watch.id);
  }

  /** Systémová zkratka (globalShortcut). */
  private fireSystem(id: HotkeyId): void {
    const ok = this.dedupe.accept(id, 'system');
    // Do deníku každý stisk (kdo ho zachytil) - bez toho nejde zpětně říct, proč zkratka "nic neudělala".
    log(`zkratka ${id}: systémová${ok ? '' : ' (stejný stisk už ohlásil pomocník)'}`);
    if (ok) this.deps.onFire(id);
  }

  /** Záložní hlídání pomocníkem - jen když stejný stisk neohlásila systémová zkratka. */
  private fireBackup(id: HotkeyId): void {
    // V okně appky jde systémová zkratka vždy; záloha by tam spouštěla akce při
    // nastavování nové zkratky (Shift+F9 do pole, zatímco F9 je klip).
    if (this.deps.appFocused?.()) return;
    const at = Date.now();
    if (!this.dedupe.accept(id, 'helper', at)) return;
    log(`zkratka ${id}: záložní hlídání (pomocník)`);
    this.deps.onFire(id);
    // Systémová zkratka se neozvala vůbec = tahle hra je blokuje (do deníku jednou za hru).
    setTimeout(() => {
      if (!this.dedupe.alone(id, at)) return;
      const exe = this.deps.foregroundExe?.() || '?';
      const key = `${id}|${exe}`;
      if (this.backupOnlyLogged.has(key)) return;
      this.backupOnlyLogged.add(key);
      log(`zkratka ${hotkeyLabel(this.wanted[id])}: zachytilo ji jen záložní hlídání pomocníkem (v popředí ${exe}) - systémové zkratky tu nejdou`);
    }, PAIR_MS + 100).unref?.();
  }

  private recomputeProblems(): void {
    const problems: HotkeyProblem[] = [];
    for (const id of HOTKEY_IDS) {
      const text = this.wanted[id];
      if (!text) continue;
      const parsed = parseHotkey(text);
      if (!parsed) {
        problems.push({ id, hotkey: text, reason: 'invalid' });
        continue;
      }
      if (isSimpleHotkey(parsed)) {
        if (!this.registered.has(text)) problems.push({ id, hotkey: text, reason: 'in-use' });
      } else if (!this.chordsSupported()) {
        problems.push({ id, hotkey: text, reason: 'unsupported' });
      } else if (!this.deps.helper?.isRunning()) {
        problems.push({ id, hotkey: text, reason: 'helper-down' });
      }
    }
    this.problems = problems;
  }

  /**
   * Zkratku držel jiný program (typicky druhá appka Kine, než se vypnula) -
   * zkusit ji zaregistrovat znovu. True, když se něco změnilo.
   */
  retry(): boolean {
    let changed = false;
    for (const id of HOTKEY_IDS) {
      const text = this.wanted[id];
      if (!text || this.registered.has(text)) continue;
      const parsed = parseHotkey(text);
      if (!parsed || !isSimpleHotkey(parsed)) continue;
      const acc = toAccelerator(parsed)!;
      try {
        if (globalShortcut.register(acc, () => this.fireSystem(id))) {
          this.registered.add(text);
          changed = true;
          log(`zkratka ${acc} se uvolnila - zaregistrovaná`);
        }
      } catch {
        // pořád drží někdo jiný
      }
    }
    if (changed) {
      this.recomputeProblems();
      this.deps.onProblemsChanged();
    }
    return changed;
  }

  /** Půjde tahle zkratka? (pro pole v nastavení, ještě před uložením) */
  available(text: string): HotkeyReason | 'ok' {
    const parsed = parseHotkey(text);
    if (!parsed) return 'invalid';
    if (!isSimpleHotkey(parsed)) {
      if (!this.chordsSupported()) return 'unsupported';
      return this.deps.helper?.isRunning() ? 'ok' : 'helper-down';
    }
    if (this.registered.has(text)) return 'ok';
    const acc = toAccelerator(parsed)!;
    if (globalShortcut.isRegistered(acc)) return 'ok';
    try {
      const ok = globalShortcut.register(acc, () => undefined);
      if (ok) globalShortcut.unregister(acc);
      return ok ? 'ok' : 'in-use';
    } catch {
      return 'in-use';
    }
  }

  dispose(): void {
    globalShortcut.unregisterAll();
  }
}
