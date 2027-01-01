/**
 * AI sestřih - okno: výběr klipů (když se otevře bez výběru), nastavení (kdo navrhuje střihy,
 * délka, titulky), návrh plánu, jeho úprava a vyrenderování. Plán navrhne appka sama (bez AI),
 * vlastní AI hráče (dostane jen text - přepis řeči s časy), Kine AI na serveru Kine, která
 * vidí i obraz (přepis a zmenšené snímky; jen s potvrzeným věkem a buď se sdílením dat, nebo
 * s Klipy Plus), nebo Kine AI Pro, která celé video zhlédne i se zvukem (minuty s Klipy Plus,
 * pár minut na vyzkoušení se sdílením dat). S Klipy Plus se Pro nabízí sama, dokud si hráč
 * nevybere jinak. Každá AI dostane i přání hráče ("Popiš, jaké video chceš"). Video se vždy
 * stříhá v počítači z originálu.
 *
 * Plán není jen seznam čísel: u každého střihu je náhled, jde přehrát (i celý sestřih za sebou,
 * s titulky a efekty přibližně tak, jak ve videu budou), titulky v něm jdou rovnou opravit a
 * efekty (rychlost, přiblížení, filtr, přechod, otřes, nápis) přepnout. AI efekty navrhne podle
 * zvoleného stylu, vyrenderuje je počítač. Plán se uloží k hotovému videu, takže jde otevřít
 * znovu i později (tlačítko u klipu), upravit a video vyrobit znovu. Sestřih jde ohodnotit -
 * hodnocení se odešle jen tomu, kdo má sdílení dat zapnuté.
 */
import { styleDemo } from './styleDemo';
import { AI_WORDS_TEXT_MAX, retextWords } from '../shared/aiWords';
import { formatTime } from './player';
import { Compare } from './compare';
import { workDots, workKind, type WorkKind } from './workDots';
import { GradePreview, cameraControls, cameraCss, gradeControls } from './gradePanel';
import type { Clip, Settings } from '../shared/types';
import type { Key } from '../shared/i18n';
import type { SpeechStatus } from '../shared/speech';
import { AI_FEEDBACK_REASONS, AI_MAX_CLIPS, AI_MAX_INSTRUCTIONS, AI_REVISE_MAX_NOTE, AI_MIN_PLAN_CUT_SECONDS, AI_TARGETS, AI_TARGET_MAX, AI_TARGET_MIN, aiTargetOf, planSeconds, applySubFixes, type AiNeed, sanitizeAiPlan, type AiCut, type AiFeedback, type AiFeedbackReason, type AiPlan } from '../shared/aiEdit';
import type { AiDraft, AiDraftInfo } from '../shared/aiEdit';
import { SUB_MAX_TEXT, activeLines, displayText, type SubtitleDoc } from '../shared/subtitles';
import { clear, errorText, fileUrl, formatDate, formatDuration, h } from './ui';
import { icon, type IconName } from './icons';
import { createKineAiBox, type KineAiApi, type KineAiInfo } from './kineAiPanel';
import { AI_PROVIDERS, AI_PROVIDER_IDS, AI_VIDEO_PROVIDERS, sanitizeAiRef, type AiModelInfo, type AiProviderId, type AiRef } from '../shared/aiProviders';
import { AI_FILTERS, AI_FX_KEYS, AI_HITS_MAX, bigWordSize, wordTitles, cutSegments, cutTimeOut, hitMotionAt, lookForRange, type AiHitKind, AI_FOCUS, AI_SPEEDS, AI_STYLES, AI_TEXT_MAX, type AiStyle, AI_WORD_MAX, AI_CARD_TEXT_MAX, AI_TRANSITIONS, AI_EMOJI, AI_SCENE_KINDS, AI_SCENE_MAX, AI_SFX, AI_BURST_TEXT_MAX, AI_DRAW_MAX, aiStyleOf, cutOutputSeconds, fxPreview, sanitizeCutFx, sceneArtAspect, sceneArtKey, sceneOverlayBox, type AiCutFx, type AiFilter, type AiSceneFx, type AiSceneKind, type AiSfx } from '../shared/aiEffects';
import { SUB_ANIMS, type SubAnim } from '../shared/subtitles';
import { createTimeline, fxChips, patchChip, splitCut, type FxChip } from './aiTimeline';
import { formatMusicTime, parseMusicTime, sanitizeAiMusic, type AiMusic } from '../shared/aiMusic';
import { sceneArtPng, sceneArtUrl } from './sceneArt';

type T = (key: Key, vars?: Record<string, string | number>) => string;
type PlanResult = { plan: AiPlan; clips: { id: string; title: string; durationSeconds: number }[] };
type KeyStatus = { hasKey: boolean; canStore: boolean; watermark?: boolean; keys?: Record<string, boolean> };
type ModelList = { ok: true; models: AiModelInfo[] } | { ok: false; error: string };

export type AiEditApi = {
  plan: (ids: string[], opts: { skipSpeech?: boolean; music?: AiMusic | null; revise?: { note: string; cuts: AiCut[] } }) => Promise<PlanResult>;
  preview: (ids: string[]) => Promise<string>;
  render: (plan: AiPlan, opts: { subtitles: boolean; watermark?: Uint8Array | null; planAi?: AiPlan | null; sceneArt?: Record<string, Uint8Array>; again?: boolean }) => Promise<Clip>;
  /** Krátká videa na výšku: každý střih plánu = samostatný klip. */
  renderShorts?: (plan: AiPlan, opts: { subtitles: boolean; watermark?: Uint8Array | null; planAi?: AiPlan | null; sceneArt?: Record<string, Uint8Array>; again?: boolean }) => Promise<Clip[]>;
  /** Hudba do sestřihu: výběr souboru (dialog v hlavním procesu). */
  pickMusic?: () => Promise<{ file: string; name: string; durationSeconds: number | null } | null>;
  /** Hudba v cloudu (Klipy Plus): seznam, použití (stáhne do PC), nahrání vybraného souboru, smazání. */
  cloudMusic?: {
    list: () => Promise<{ sounds: { id: string; name: string; sizeBytes: number; durationSeconds: number | null }[]; plus: boolean; loggedIn: boolean }>;
    use: (id: string) => Promise<{ file: string; name: string; durationSeconds: number | null }>;
    upload: (file: string) => Promise<{ id: string; name: string }>;
    remove: (id: string) => Promise<void>;
  };
  /** Střihy plánu znovu přesně na doby hudby. */
  beatSnap?: (plan: AiPlan) => Promise<AiPlan>;
  /** Doby a drop hudby pro časovou osu a náhled. */
  musicInfo?: (music: AiMusic) => Promise<{ beats: number[]; drop: number | null; bpm: number | null } | null>;
  /** Zvukový efekt jako soubor do náhledu. */
  sfxFile?: (kind: string) => Promise<string | null>;
  /** Vlastní obrázek / GIF / video do střihu; nebo obrázek od Kine AI. */
  pickInsert?: (kind: string) => Promise<{ file: string; name: string } | null>;
  makeInsert?: (req: { clip: string; at: number; prompt: string }) => Promise<{ file: string; name: string }>;
  /** Obrázek vodoznaku Kine (verze zdarma); null = hlavní proces vezme ikonu appky. */
  watermark?: () => Promise<Uint8Array | null>;
  keyStatus: () => Promise<KeyStatus>;
  setKey: (key: string | null, provider?: string) => Promise<KeyStatus>;
  /** Vlastní AI: seznam modelů poskytovatele (s uloženým klíčem). */
  models?: (provider: string, url?: string) => Promise<ModelList>;
  onProgress: (cb: (p: { stage: 'speech' | 'frames' | 'watch' | 'timing' | 'ai' | 'music' | 'draw' | 'screen'; index: number; total: number; part?: number; parts?: number }) => void) => () => void;
  /** Kine AI a sdílení dat (stav, souhlas, smazání, zásady) - bez něj okno Kine AI nenabízí. */
  kine?: KineAiApi;
  /** Hodnocení a vzorek po hotovém sestřihu; hlavní proces ho pošle jen se zapnutým sdílením dat. */
  feedback?: (feedback: AiFeedback) => Promise<void>;
  /** Titulky klipů: náhled ve střihu a oprava textu přímo v plánu (uloží se ke klipu). */
  subs?: { get: (id: string) => Promise<SubtitleDoc | null>; save: (id: string, doc: SubtitleDoc) => Promise<SubtitleDoc | null> };
  /** Dřívější verze sestřihu do koše, když ho hráč po úpravě vyrobí znovu. */
  discard?: (id: string) => Promise<void>;
  onRenderProgress: (cb: (p: { id: string; percent: number }) => void) => () => void;
  speechStatus: () => Promise<SpeechStatus>;
  speechDownload: () => Promise<SpeechStatus>;
  onSpeechProgress: (cb: (p: { percent: number }) => void) => () => void;
  cancelSpeech: () => Promise<unknown>;
};

/** Které klipy nabídnout předvybrané: poslední hraní (stejné sezení jako nejnovější klip), nejvýš `max`. */
export function lastSessionClips<C extends Pick<Clip, 'id' | 'createdAt' | 'sessionId'>>(clips: readonly C[], max = AI_MAX_CLIPS): C[] {
  const sorted = [...clips].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const newest = sorted[0];
  if (!newest) return [];
  return sorted.filter((c) => (newest.sessionId ? c.sessionId === newest.sessionId : c.id === newest.id)).slice(0, max);
}

/** Běžící okno AI sestřihu schované na pozadí - nové otevření ho vrátí, místo aby vzniklo druhé. */
let background: (() => void) | null = null;

export function openAiEdit(deps: {
  t: T;
  /** Vybrané klipy; prázdné = okno se nejdřív zeptá, z čeho stříhat. */
  ids: string[];
  /** Klipy v knihovně (výběr v okně, náhledy střihů). */
  clips?: () => Clip[];
  settings: () => Settings;
  saveSettings: (patch: Partial<Settings>) => void;
  api: AiEditApi;
  /** Otevřít rovnou nastavení (tři tečky), ne návrh. */
  options?: boolean;
  /** Video je hotové a v knihovně (okno ještě ukazuje popis a hashtagy). */
  onMade?: (clip: Clip) => void;
  /** Hráč chce hotové video rovnou otevřít. */
  onDone: (clip: Clip) => void;
  /** Rozpracovaný střih, na který se navazuje (plán už z úložiště), a co s rozpracovanými jde dělat. */
  draft?: AiDraft;
  drafts?: { list: () => AiDraftInfo[]; open: (id: string) => void; save: (draft: Omit<AiDraft, 'at'>) => Promise<unknown>; remove: (id: string) => Promise<unknown> };
  /** Otevřít k úpravě už hotový AI sestřih (plán uložený u klipu) - střihy, titulky i efekty. */
  project?: Clip;
  /** Okno se zavřelo (jakkoli) - výběr klipů v knihovně už není potřeba. */
  onClose?: () => void;
}): () => void {
  if (background) {
    background();
    return () => undefined;
  }
  const { t, api } = deps;
  let ids = [...deps.ids];
  const library = (): Clip[] => deps.clips?.() ?? [];
  const clipOf = (id: string): Clip | undefined => library().find((c) => c.id === id);
  let state: 'pick' | 'options' | 'working' | 'needModels' | 'plan' | 'rendering' | 'done' = ids.length === 0 ? 'pick' : deps.options ? 'options' : 'working';
  let result: PlanResult | null = null;
  let workText = '';
  let work: WorkKind = 'think';
  let percent = 0;
  let error = '';
  let keyStatus: KeyStatus = { hasKey: false, canStore: true };
  let previewText = '';
  let made: Clip | null = null;
  /** Hotové video, které hráč otevřel k úpravě - po novém vyrenderování půjde do koše. */
  let replaced: Clip | null = null;
  let closed = false;
  // Uložený rozdělaný návrh (došel kredit / zavřené okno) byl obnoven do tohoto okna.
  let resumed = false;
  /** Jednoduchý režim appky: bez jemného ladění (vlastní AI, další efekty, filtr pro celé video). */
  const simple = () => deps.settings().uiMode === 'simple';
  let missingMb = 0;
  /** Hudba pod sestřihem (vlastní soubor hráče) - před návrhem; v plánu žije v result.plan.music. */
  let music: AiMusic | null = null;
  // Hudba v cloudu: seznam se načte jednou za otevření okna; cloudIds = soubor v PC -> id písničky v cloudu.
  let cloud: { sounds: { id: string; name: string; sizeBytes: number; durationSeconds: number | null }[]; plus: boolean; loggedIn: boolean } | null = null;
  let cloudLoading = false;
  const cloudIds = new Map<string, string>();
  // Titulky klipů v plánu (náhled a oprava textu) a který střih má rozbalené řádky.
  const docs = new Map<string, SubtitleDoc | null>();
  const openSubs = new Set<AiCut>();
  let stopPreview: (() => void) | null = null;
  // Kine AI: co o ní appka ví (přihlášení, jestli běží, souhlas) a kartička se souhlasem.
  let kine: KineAiInfo | null = null;
  const kineBox = api.kine
    ? createKineAiBox({
        t,
        api: api.kine,
        onChange: (info) => {
          kine = info;
          updateBadge();
          // S Klipy Plus se nabídne Kine AI Pro (dokud si hráč nevybral sám) - výběr se překreslí.
          if (applyDefaultProvider() && state === 'options') render();
          else if (state === 'options') syncKine();
        },
      })
    : null;
  // Plán tak, jak ho navrhla AI (než ho hráč upravil), a hodnocení výsledku.
  let planAi: AiPlan | null = null;
  let rating: -1 | 0 | 1 = 0;
  const reasons = new Set<AiFeedbackReason>();
  let feedbackSent = false;
  /** Smí teď hráč navrhnout s vybranou AI? Kine AI Pro potřebuje minuty i sestřih od Kine AI (plán píše stejná služba). */
  function kineReady(provider: string): boolean {
    const st = kine?.state;
    if (provider === 'kine') return !!st?.kineAi.allowed;
    if (provider === 'kinePro') return !!st?.pro?.allowed && !!st?.kineAi.allowed;
    return true;
  }
  /** Tlačítko "Navrhnout střihy" a výběr poskytovatele podle stavu Kine AI - bez překreslení celého okna (kartička by ztratila rozepsaný stav). */
  function syncKine(): void {
    const option = box.querySelector('.ai-provider option[value="kine"]') as HTMLOptionElement | null;
    if (option) {
      option.disabled = !kine?.available;
      option.textContent = kine?.available ? t('aiProviderKineOn') : t('aiProviderKine');
    }
    const pro = box.querySelector('.ai-provider option[value="kinePro"]') as HTMLOptionElement | null;
    if (pro) {
      pro.disabled = !kine?.proAvailable;
      pro.textContent = kine?.proAvailable ? t('aiProviderKinePro') : t('aiProviderKineProOff');
    }
    const go = box.querySelector('.ai-go') as HTMLButtonElement | null;
    const select = box.querySelector('.ai-provider') as HTMLSelectElement | null;
    if (go && select) go.disabled = !kineReady(select.value);
    const proLine = box.querySelector('.ai-pro-status');
    if (proLine) proLine.replaceWith(proStatus());
    updateBadge();
  }
  /**
   * Jaký má hráč plán a kolik mu zbývá - pořád vidět v hlavičce (dřív nešlo poznat, jestli AI
   * jede placená, nebo základní). Správce = bez limitů.
   */
  function planBadge(): HTMLElement {
    if (!kineBox) return h('span', { class: 'ai-plan-badge hidden' });
    const st = kine?.state;
    if (!kine) return h('span', { class: 'ai-plan-badge wait faint' }, '…');
    if (!kine.loggedIn || !st) return h('span', { class: 'ai-plan-badge guest', title: t('aiBadgeGuestHint') }, t('aiBadgeGuest'));
    const plan = t('planClips');
    if (st.admin) return h('span', { class: 'ai-plan-badge admin', title: t('aiBadgeAdminHint') }, icon('check', 12), t('aiBadgeAdmin'));
    const minutes = Math.max(0, Math.round(((st.pro?.limitMinutes ?? 0) - (st.pro?.usedMinutes ?? 0)) * 10) / 10);
    if (st.plus) return h('span', { class: 'ai-plan-badge plus', title: t('aiBadgePlusHint', { plan, minutes }) }, icon('sparkle', 12), t('aiBadgePlus', { plan, minutes }));
    const left = Math.max(0, st.kineAi.limit - st.kineAi.used);
    return h('span', { class: 'ai-plan-badge free', title: t('aiBadgeFreeHint', { plan, limit: st.kineAi.limit }) }, t('aiBadgeFree', { left, limit: st.kineAi.limit }));
  }
  function updateBadge(): void {
    box.querySelector('.ai-plan-badge')?.replaceWith(planBadge());
  }
  function sendFeedback(): void {
    if (feedbackSent || !made || !result || !api.feedback || !kine?.state?.share) return;
    feedbackSent = true;
    void api.feedback({ rating, reasons: rating === -1 ? [...reasons] : [], planAi, planFinal: result.plan, clipId: made.id }).catch(() => undefined);
  }

  const overlay = h('div', { class: 'overlay ai-overlay', onclick: (e: Event) => e.target === overlay && state !== 'rendering' && close() });
  const box = h('div', { class: 'player-box ai-dialog', role: 'dialog', 'aria-modal': 'true' });
  overlay.append(box);
  const offProgress = api.onProgress((p) => {
    if (state !== 'working' && !(state === 'rendering' && p.stage === 'draw')) return;
    workText =
      p.stage === 'music' ? t('aiWorkMusic')
      : p.stage === 'draw' ? t('aiWorkDraw')
      : p.stage === 'speech' ? t('aiWorkSpeech', { index: p.index, total: p.total })
      : p.stage === 'screen' ? t('aiWorkScreen')
      : p.stage === 'frames' ? t('aiWorkFrames')
      : p.stage === 'watch' ? ((p.parts ?? 1) > 1 ? t('aiWorkWatchPart', { index: p.index, total: p.total, part: p.part ?? 1, parts: p.parts ?? 1 }) : t('aiWorkWatch', { index: p.index, total: p.total }))
      : p.stage === 'timing' ? t('aiWorkTiming', { index: p.index, total: p.total })
      : t('aiWorkAi');
    work = workKind(p.stage);
    box.querySelector('.ai-working .work-dots')?.setAttribute('data-kind', work);
    const el = box.querySelector('.ai-work-text');
    if (el) el.textContent = workText;
  });
  const offRender = api.onRenderProgress((p) => {
    if (state !== 'rendering' || p.id !== 'ai') return;
    percent = p.percent;
    const bar = box.querySelector('.ai-bar > i') as HTMLElement | null;
    const text = box.querySelector('.ai-work-text');
    if (bar) bar.style.width = `${percent}%`;
    if (text) text.textContent = t('aiRendering', { percent });
  });
  const offSpeech = api.onSpeechProgress((p) => {
    if (state !== 'working' || !box.classList.contains('ai-downloading')) return;
    percent = p.percent;
    const el = box.querySelector('.ai-work-text');
    if (el) el.textContent = t('aiWorkDownload', { percent });
  });
  function close(): void {
    if (closed) return;
    closed = true;
    stopPreview?.();
    offProgress();
    offRender();
    offSpeech();
    if (state === 'working') void api.cancelSpeech();
    // Hotový sestřih: hodnocení (i žádné) a vzorek odejdou při zavření - jen se zapnutým sdílením dat.
    if (state === 'done') sendFeedback();
    saveDraft(); // rozpracovaný střih přežije zavření okna (jen když se od uložení něco změnilo)
    window.clearInterval(autosave);
    overlay.remove();
    if (background === restore) background = null;
    window.clearInterval(pillTimer);
    pill.remove();
    document.removeEventListener('keydown', onKey, true);
    deps.onClose?.();
  }
  // ---- na pozadí (0.27.0): AI navrhuje / video se vyrábí a hráč si mezitím prohlíží klipy ----
  let minimized = false;
  let pillTimer = 0;
  const pill = h('button', { class: 'ai-bg-pill', onclick: () => restore() }) as HTMLButtonElement;
  const pillText = (): string => (state === 'rendering' ? t('aiRendering', { percent }) : state === 'working' ? workText || t('aiWorkStart') : state === 'done' ? t('aiBgDone') : t('aiBgReady'));
  const drawPill = () => {
    clear(pill);
    const busy = state === 'working' || state === 'rendering';
    pill.classList.toggle('ready', !busy);
    pill.append(busy ? h('span', { class: 'spin' }) : icon('sparkle', 14), h('span', {}, pillText()));
  };
  function minimize(): void {
    if (minimized || closed) return;
    minimized = true;
    stopPreview?.();
    overlay.classList.add('ai-min');
    drawPill();
    document.body.append(pill);
    pillTimer = window.setInterval(drawPill, 500);
    background = restore;
  }
  function restore(): void {
    if (!minimized) return;
    minimized = false;
    background = null;
    window.clearInterval(pillTimer);
    pill.remove();
    overlay.classList.remove('ai-min');
    render();
  }
  const backgroundButton = () => h('button', { class: 'small quiet ai-background', title: t('aiBackgroundHint'), onclick: () => minimize() }, icon('shrink', 12), t('aiBackground'));
  const onKey = (e: KeyboardEvent) => {
    if (minimized) return;
    if (e.key === 'Escape' && state !== 'rendering') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);

  const failText = (e: unknown): string => {
    const raw = e instanceof Error ? e.message : String(e);
    const proCode = /ai-kine-pro-([a-z0-9-]+)/.exec(raw)?.[1];
    if (proCode) {
      const key: Key =
        proCode === 'login' || proCode === '401' ? 'kineAiLogin'
        : proCode === 'adult' ? 'kineAiNeedAdult'
        : proCode === 'consent' ? 'kineProNeedShare'
        : proCode === 'plus' ? 'kineProPlus'
        : proCode === 'quota' ? 'kineProQuota'
        : proCode === 'busy' || proCode === 'rate' ? 'kineProBusy'
        : proCode === 'not-configured' || proCode === 'not-ready' ? 'kineProNotReady'
        : proCode === 'update-required' ? 'kineAiUpdate'
        : proCode === 'too-large' ? 'kineProTooLarge'
        : proCode === 'ai-bad-answer' ? 'aiErrorAnswer'
        : proCode === 'ai-timeout' ? 'kineAiTimeout'
        : proCode === 'ai-busy' ? 'kineAiProviderBusy'
        : 'kineAiFailed';
      return t(key, { limit: kine?.state?.pro?.limitMinutes ?? 0, plan: t('planClips') });
    }
    const kineCode = /ai-kine-([a-z0-9-]+)/.exec(raw)?.[1];
    if (kineCode) {
      const key: Key =
        kineCode === 'login' || kineCode === '401' ? 'kineAiLogin'
        : kineCode === 'adult' ? 'kineAiNeedAdult'
        : kineCode === 'consent' ? 'kineAiNeedShare'
        : kineCode === 'quota' ? 'kineAiQuota'
        : kineCode === 'busy' || kineCode === 'rate' ? 'kineAiBusy'
        : kineCode === 'not-configured' || kineCode === 'not-ready' ? 'kineAiNotReady'
        : kineCode === 'update-required' ? 'kineAiUpdate'
        : kineCode === 'ai-bad-answer' ? 'aiErrorAnswer'
        : kineCode === 'ai-timeout' ? 'kineAiTimeout'
        : kineCode === 'ai-busy' ? 'kineAiProviderBusy'
        : 'kineAiFailed';
      return t(key, { limit: kine?.state?.kineAi.limit ?? 0, plan: t('planClips') });
    }
    const noKey = /ai-no-key:([a-z]+)/.exec(raw)?.[1];
    if (noKey) return t('aiErrorNoKey', { provider: (AI_PROVIDER_IDS as readonly string[]).includes(noKey) ? providerLabel(noKey as AiProviderId) : noKey });
    if (/ai-not-set/.test(raw)) return t('aiErrorNotSet');
    if (/ai-music-missing/.test(raw)) return t('aiMusicMissing');
    if (/sound-too-large/.test(raw)) return t('aiMusicCloudTooLarge');
    if (/sound-(upload|download)-failed|sound-bad-answer/.test(raw)) return t('aiMusicCloudFailed');
    if (/ai-music-short/.test(raw)) return t('aiMusicShort');
    if (/ai-http-401|ai-http-403/.test(raw)) return t('aiErrorKey');
    if (/ai-http-(\d+)/.test(raw)) return t('aiErrorHttp', { status: raw.match(/ai-http-(\d+)/)![1] });
    if (/ai-unreachable/.test(raw)) return t('aiErrorUnreachable');
    if (/ai-bad-answer/.test(raw)) return t('aiErrorAnswer');
    if (/ai-empty-plan/.test(raw)) return t('aiErrorEmpty');
    return errorText(e, t);
  };

  /** Titulky klipů, které jsou v plánu - pro náhled a opravy (klip s titulky už v obraze je nepotřebuje). */
  async function loadDocs(): Promise<void> {
    if (!api.subs || !result) return;
    const wanted = [...new Set(result.plan.cuts.map((c) => c.clip))];
    await Promise.all(
      wanted.map(async (id) => {
        const doc = clipOf(id)?.subsBurned ? null : await api.subs!.get(id).catch(() => null);
        // Opravy špatně slyšených řádků od AI (řádek, který hráč upravil sám, zůstane jeho).
        docs.set(id, doc ? applySubFixes(doc, id, result?.plan.subs) : null);
      })
    );
  }

  // ---- uložení rozdělaného AI sestřihu (jako rozečtený chat): když dojde kredit nebo se okno zavře, návrh zůstane ----
  let draftId = deps.draft?.id ?? crypto.randomUUID();
  /** Naposledy uložená podoba plánu - ukládá se, jen když se změnil (hotové video beze změny rozpracované není). */
  let savedPlan = '';
  function saveDraft(pending = false): void {
    if (state === 'done' || !deps.drafts) return;
    const now = result ? JSON.stringify(result.plan) : '';
    if (result ? now === savedPlan : !pending || ids.length === 0) return;
    savedPlan = now;
    void deps.drafts.save({ id: draftId, ids: [...ids], plan: result?.plan ?? null, planAi, project: replaced?.id ?? null }).catch(() => undefined);
  }
  /** Průběžné ukládání při úpravách - ani pád appky nebo vypnutí počítače práci nezahodí. */
  const autosave = window.setInterval(() => {
    if (state === 'plan') saveDraft();
  }, 2500);
  function clearDraft(): void {
    savedPlan = result ? JSON.stringify(result.plan) : '';
    void deps.drafts?.remove(draftId).catch(() => undefined);
    draftId = crypto.randomUUID();
  }

  async function makePlan(skipSpeech = false, revise?: { note: string; cuts: AiCut[] }): Promise<void> {
    stopPreview?.();
    state = 'working';
    error = '';
    workText = t('aiWorkStart');
    box.classList.remove('ai-downloading');
    render();
    try {
      result = await api.plan(ids, { skipSpeech, music, ...(revise ? { revise } : {}) });
      music = result.plan.music ?? music;
      if (closed) return;
      // Kopie návrhu, než ho hráč začne upravovat - rozdíl proti konečnému plánu je to nejcennější, co se AI může naučit.
      planAi = JSON.parse(JSON.stringify(result.plan)) as AiPlan;
      rating = 0;
      reasons.clear();
      feedbackSent = false;
      openSubs.clear();
      await loadDocs();
      if (closed) return;
      // Kine AI Pro odečetla minuty - kartička a řádek s minutami ať ukazují aktuální stav.
      if (result.plan.source === 'kinePro') void kineBox?.refresh();
      state = 'plan';
      saveDraft();
    } catch (e) {
      if (closed) return;
      const raw = e instanceof Error ? e.message : String(e);
      if (/models-missing/.test(raw)) {
        const status = await api.speechStatus().catch(() => null);
        missingMb = Math.max(1, Math.round((status?.missingBytes ?? 0) / 1e6));
        state = 'needModels';
      } else {
        // Došel kredit / limit Kine AI: výběr i (případný) návrh si uložíme, ať se dá navázat, až se kredit obnoví.
        const code = /ai-kine-(?:pro-)?([a-z0-9-]+)/.exec(raw)?.[1];
        if (code === 'quota') {
          error = t('aiDraftQuotaSaved');
          saveDraft(true);
        } else {
          error = /cancelled/.test(raw) ? '' : failText(e);
        }
        state = 'options';
        // Server mohl změnit názor (limit, souhlas) - kartička ať ukazuje pravdu.
        if (/ai-kine-/.test(raw)) void kineBox?.refresh();
      }
    }
    render();
  }
  async function downloadThenPlan(): Promise<void> {
    state = 'working';
    percent = 0;
    workText = t('aiWorkDownload', { percent: 0 });
    box.classList.add('ai-downloading');
    render();
    const status = await api.speechDownload().catch(() => null);
    if (closed) return;
    box.classList.remove('ai-downloading');
    if (status?.state !== 'ready') {
      error = t('subsDownloadFailed', { message: status?.error ?? '' });
      state = 'options';
      render();
      return;
    }
    await makePlan();
  }
  /** Všechna vyrobená videa (krátkých bývá víc). */
  let madeAll: Clip[] = [];
  /** Rozměr hotového obrazu: krátká videa jsou na výšku (stejný výpočet jako při výrobě). */
  function outFrame(w: number, hh: number): { w: number; h: number } {
    return result?.plan.shorts ? { w: Math.max(2, Math.floor(Math.min(w, (hh * 9) / 16) / 2) * 2), h: hh } : { w, h: hh };
  }
  /** Bez návrhu: vybrané klipy celé za sebou do střižny - všechno si nastříhá hráč. */
  function startManual(): void {
    const list = ids.map((id) => clipOf(id)).filter((c): c is Clip => !!c && c.durationSeconds > 0.5).slice(0, 40);
    if (list.length === 0) return;
    const s = deps.settings();
    result = {
      plan: { title: list.length === 1 ? list[0].title.slice(0, 100) : '', description: '', hashtags: [], source: 'local', cuts: list.map((c) => ({ clip: c.id, start: 0, end: Math.round(c.durationSeconds * 100) / 100, note: '' })), ...(music ? { music } : {}), ...(s.aiOutput === 'shorts' ? { shorts: s.aiShortsFrame } : {}) },
      clips: list.map((c) => ({ id: c.id, title: c.title, durationSeconds: c.durationSeconds })),
    };
    planAi = null;
    void loadDocs().then(() => {
      if (closed) return;
      state = 'plan';
      saveDraft();
      render();
    });
  }
  async function renderVideo(): Promise<void> {
    if (!result) return;
    stopPreview?.();
    state = 'rendering';
    percent = 0;
    error = '';
    render();
    try {
      const watermark = keyStatus.watermark ? await api.watermark?.().catch(() => null) : null;
      // Obrázky efektů ve scéně (kroužek, šipka, emoji...) nakreslí okno - stejné jako v náhledu.
      const sceneArt: Record<string, Uint8Array> = {};
      for (const cut of result.plan.cuts) {
        const clip = clipOf(cut.clip);
        const frameSize = outFrame(clip?.width || 1920, clip?.height || 1080);
        for (const sc of sanitizeCutFx(cut).scene ?? []) {
          const key = sceneArtKey(sc, frameSize);
          if (sceneArt[key]) continue;
          const png = await sceneArtPng(sc, frameSize);
          if (png) sceneArt[key] = png;
        }
      }
      const opts = { subtitles: deps.settings().aiSubtitles, watermark: watermark ?? null, planAi, sceneArt, again: !!replaced };
      if (result.plan.shorts && result.plan.cuts.length > 1 && api.renderShorts) {
        madeAll = await api.renderShorts(result.plan, opts);
        made = madeAll[0] ?? null;
        if (!made) throw new Error('ai-empty-plan');
      } else {
        made = await api.render(result.plan, opts);
        madeAll = [made];
      }
      // Upravená verze nahrazuje tu předchozí: ta jde do koše (dá se z něj vrátit).
      const last = made;
      if (replaced && replaced.id !== last.id) void api.discard?.(replaced.id).catch(() => undefined);
      replaced = null;
      deps.onMade?.(last);
      clearDraft();
      if (closed) return;
      state = 'done';
    } catch (e) {
      if (closed) return;
      error = failText(e);
      state = 'plan';
    }
    render();
  }
  /**
   * S Klipy Plus stříhá Kine AI Pro, dokud si hráč sám nevybere jinak (server řekne, jestli Plus
   * má a jestli Pro běží). Vrací, jestli se poskytovatel změnil.
   */
  function applyDefaultProvider(): boolean {
    const s = deps.settings();
    if (s.aiProviderChosen || s.aiProvider === 'kinePro' || !kine?.proAvailable || !kine.state?.plus) return false;
    deps.saveSettings({ aiProvider: 'kinePro' });
    return true;
  }
  /**
   * Začít navrhovat: Kine AI (i Pro) jen když ji server opravdu dovolí; jinak nejdřív nastavení
   * s kartičkou. Dokud si hráč poskytovatele nevybral, nejdřív se zjistí, jestli nemá Plus.
   */
  function start(): void {
    const provider = deps.settings().aiProvider;
    const ask = kineBox && (provider === 'kine' || provider === 'kinePro' || !deps.settings().aiProviderChosen);
    if (!ask || !kineBox) {
      void makePlan();
      return;
    }
    state = 'options';
    render();
    void kineBox.refresh().then(() => {
      if (closed || state !== 'options') return;
      applyDefaultProvider();
      const now = deps.settings().aiProvider;
      if ((now === 'kine' || now === 'kinePro') && kine?.available === false) {
        // Kine AI vůbec neběží: zpátky na appku bez AI (a hned navrhnout), jako dřív.
        deps.saveSettings({ aiProvider: 'local' });
        void makePlan();
      } else if (kineReady(now)) void makePlan();
      else render();
    });
  }

  /**
   * "Popiš, jaké video chceš": přání pro AI (uloží se a platí i příště). Jen jeden řádek dole, po
   * kliknutí se rozbalí - ať okno nezahlcuje, a přitom je pořád po ruce.
   */
  function instructionsControl(action?: HTMLElement): HTMLElement {
    const area = h('textarea', { class: 'ai-instructions', rows: '1', maxlength: String(AI_MAX_INSTRUCTIONS), placeholder: t('aiInstructionsPlaceholder'), spellcheck: 'true', 'aria-label': t('aiInstructions'), title: t('aiInstructionsHint') }) as HTMLTextAreaElement;
    area.value = deps.settings().aiInstructions ?? '';
    const bar = h('div', { class: `ai-prompt${area.value ? ' filled' : ''}` });
    const clearBtn = h('button', { class: 'small quiet ai-prompt-clear', title: t('aiInstructionsClear'), 'aria-label': t('aiInstructionsClear'), onclick: () => { area.value = ''; deps.saveSettings({ aiInstructions: '' }); bar.classList.remove('filled'); area.focus(); } }, icon('close', 11));
    area.addEventListener('focus', () => bar.classList.add('open'));
    area.addEventListener('blur', () => bar.classList.remove('open'));
    area.addEventListener('input', () => bar.classList.toggle('filled', area.value.length > 0));
    area.addEventListener('change', () => deps.saveSettings({ aiInstructions: area.value }));
    bar.append(icon('sparkle', 14), area, clearBtn, ...(action ? [action] : []));
    return bar;
  }

  /** Styl sestřihu jedním klikem (Profi, TikTok, Filmový...) - AI podle něj volí střihy i efekty. */
  function styleControl(local = false): HTMLElement {
    // Bez AI mají vlastní režii jen tyhle; ostatní styly jsou pokyny pro AI.
    const styles = local ? AI_STYLES.filter((x) => x === 'auto' || x === 'montage' || x === 'story' || x === 'words') : AI_STYLES;
    const row = h('div', { class: 'ai-styles', role: 'radiogroup', 'aria-label': t('aiStyle') });
    // Co styl s klipem udělá: ukázka pro styl pod myší, jinak pro vybraný.
    const info = h('div', { class: 'style-info-box' });
    let shown = '';
    const show = (st: AiStyle) => {
      if (shown === st) return;
      shown = st;
      clear(info);
      info.append(styleDemo(st, local && st === 'auto' ? t('aiPrivacyLocal') : t(`aiStyleHint_${st}` as Key)));
    };
    const selected = () => { const saved = aiStyleOf(deps.settings().aiStyle); return styles.some((x) => x === saved) ? saved : ('auto' as AiStyle); };
    row.addEventListener('pointerleave', () => show(selected()));
    const draw = () => {
      clear(row);
      const saved = aiStyleOf(deps.settings().aiStyle);
      const current = styles.some((x) => x === saved) ? saved : 'auto';
      for (const st of styles)
        row.append(
          h('button', { class: `small ai-style ${st === current ? 'active' : 'quiet'}`, 'data-style': st, role: 'radio', 'aria-checked': String(st === current), onpointerenter: () => show(st), onfocus: () => show(st), onclick: () => { deps.saveSettings({ aiStyle: st }); draw(); } }, t(`aiStyle_${st}` as Key))
        );
    };
    // Velká slova: co se má přes obraz psát. Bez textu slova vymyslí AI (bez AI se vezmou z řeči).
    const words = h('textarea', { class: 'ai-words-text', rows: '3', maxlength: String(AI_WORDS_TEXT_MAX), placeholder: t('aiWordsPlaceholder'), 'aria-label': t('aiWordsLabel') }) as HTMLTextAreaElement;
    words.value = deps.settings().aiWords ?? '';
    words.addEventListener('change', () => deps.saveSettings({ aiWords: words.value }));
    const wordsBox = h('label', { class: 'ai-words-box' }, h('span', { class: 'faint' }, t('aiWordsLabel')), words);
    const showWords = () => wordsBox.classList.toggle('hidden', aiStyleOf(deps.settings().aiStyle) !== 'words');
    row.addEventListener('click', showWords);
    draw();
    showWords();
    show(selected());
    return h('div', { class: 'ai-style-box' }, h('span', { class: 'faint' }, t('aiStyle')), row, info, wordsBox);
  }

  /**
   * Hudba do sestřihu ("edit na hudbu"): vlastní soubor z počítače, od kdy hrát, hlasitost hudby
   * a hry pod ní. Před návrhem se jen zapamatuje (rozbor rytmu proběhne s návrhem); v plánu se
   * změna hudby nebo začátku hned promítne - střihy se srovnají na nové doby ("Do rytmu").
   */
  function musicControl(inPlan: boolean): HTMLElement {
    const box = h('div', { class: 'ai-music' });
    const current = (): AiMusic | null => (inPlan ? result?.plan.music ?? null : music);
    const setCurrent = (m: AiMusic | null) => {
      if (inPlan && result) result.plan.music = m;
      music = m;
    };
    const snap = async () => {
      if (!result || !api.beatSnap) return;
      stopPreview?.();
      box.classList.add('busy');
      try {
        const plan = await api.beatSnap(result.plan);
        if (closed || !result) return;
        result.plan = plan;
        music = plan.music ?? null;
        error = '';
      } catch (e) {
        error = failText(e);
      }
      if (!closed) render();
    };
    const pick = async () => {
      if (!api.pickMusic) return;
      const picked = await api.pickMusic().catch((e) => {
        error = failText(e);
        render();
        return null;
      });
      if (!picked || closed) return;
      const m = sanitizeAiMusic({ file: picked.file, name: picked.name, durationSeconds: picked.durationSeconds, offset: 0 });
      if (!m) return;
      setCurrent(m);
      if (inPlan) void snap();
      else draw();
    };
    const slider = (cls: string, label: string, value: number, onInput: (v: number) => void) => {
      const input = h('input', { type: 'range', class: cls, min: '0', max: '100', step: '5', value: String(Math.round(value * 100)), 'aria-label': label }) as HTMLInputElement;
      input.addEventListener('input', () => onInput(Number(input.value) / 100));
      return h('label', { class: 'ai-music-vol', title: label }, h('span', { class: 'faint' }, label), input);
    };
    const draw = () => {
      clear(box);
      const m = current();
      if (!m) {
        // Knihovna hudby: naposledy vybrané písničky jedním výběrem (bez hledání souboru znovu).
        const lib = deps.settings().aiMusicLibrary ?? [];
        const library = h('select', { class: 'ai-music-library', title: t('aiMusicLibraryHint'), 'aria-label': t('aiMusicLibrary') }) as HTMLSelectElement;
        library.append(
          h('option', { value: '' }, t('aiMusicLibrary')),
          ...lib.map((x, i) => h('option', { value: String(i) }, x.durationSeconds ? `${x.name} · ${formatMusicTime(x.durationSeconds)}` : x.name)),
          h('option', { value: 'clear' }, t('aiMusicLibraryClear'))
        );
        library.addEventListener('change', () => {
          if (library.value === 'clear') {
            deps.saveSettings({ aiMusicLibrary: [] });
            draw();
            return;
          }
          const x = lib[Number(library.value)];
          const m = x ? sanitizeAiMusic({ file: x.file, name: x.name, durationSeconds: x.durationSeconds, offset: 0 }) : null;
          if (!m) return;
          setCurrent(m);
          if (inPlan) void snap();
          else draw();
        });
        // Hudba v cloudu (Klipy Plus): písničky uložené na Kine - po výběru se stáhne do PC a použije.
        const cloudSelect = h('select', { class: 'ai-music-cloud', title: t('aiMusicCloudHint'), 'aria-label': t('aiMusicCloud') }) as HTMLSelectElement;
        const fillCloud = () => {
          clear(cloudSelect);
          cloudSelect.append(h('option', { value: '' }, cloud === null ? `${t('aiMusicCloud')} …` : t('aiMusicCloud')));
          for (const x of cloud?.sounds ?? []) cloudSelect.append(h('option', { value: x.id }, x.durationSeconds ? `${x.name} · ${formatMusicTime(x.durationSeconds)}` : x.name));
          if (cloud && cloud.sounds.length === 0) cloudSelect.append(h('option', { value: '', disabled: 'true' }, t(cloud.plus ? 'aiMusicCloudEmpty' : 'aiMusicCloudPlus')));
        };
        fillCloud();
        if (api.cloudMusic && cloud === null && !cloudLoading) {
          cloudLoading = true;
          void api.cloudMusic.list().then((c) => { cloud = c; }, () => { cloud = { sounds: [], plus: false, loggedIn: false }; }).finally(() => { cloudLoading = false; if (!closed) fillCloud(); });
        }
        cloudSelect.addEventListener('change', () => {
          const id = cloudSelect.value;
          if (!id || !api.cloudMusic) return;
          box.classList.add('busy');
          void api.cloudMusic.use(id).then((x) => {
            if (closed) return;
            const m = sanitizeAiMusic({ file: x.file, name: x.name, durationSeconds: x.durationSeconds, offset: 0 });
            if (!m) return;
            cloudIds.set(m.file, id);
            error = '';
            setCurrent(m);
            if (inPlan) void snap();
            else { box.classList.remove('busy'); draw(); }
          }, (e) => { error = failText(e); if (!closed) render(); });
        });
        box.append(
          h('button', { class: 'small quiet ai-music-add', disabled: !api.pickMusic, onclick: () => void pick() }, icon('music', 13), t('aiMusicAdd')),
          ...(lib.length > 0 ? [library] : []),
          ...(api.cloudMusic && cloud?.loggedIn !== false ? [cloudSelect] : []),
          h('span', { class: 'faint ai-music-hint' }, t('aiMusicHint'))
        );
        return;
      }
      const offset = h('input', { type: 'text', class: 'ai-music-offset', value: formatMusicTime(m.offset), title: t('aiMusicFromHint'), 'aria-label': t('aiMusicFrom'), spellcheck: 'false' }) as HTMLInputElement;
      offset.addEventListener('change', () => {
        const v = parseMusicTime(offset.value);
        const max = Math.max(0, (m.durationSeconds ?? 3600) - 3);
        if (v === null) {
          offset.value = formatMusicTime(m.offset);
          return;
        }
        m.offset = Math.round(Math.max(0, Math.min(max, v)) * 100) / 100;
        offset.value = formatMusicTime(m.offset);
        if (inPlan) void snap();
      });
      box.append(
        icon('music', 14),
        h('span', { class: 'ai-music-name', title: m.file }, m.name),
        ...(m.bpm ? [h('span', { class: 'faint ai-music-bpm' }, `${Math.round(m.bpm)} BPM`)] : []),
        h('label', { class: 'ai-music-from' }, h('span', { class: 'faint' }, t('aiMusicFrom')), offset),
        slider('ai-music-volume', t('aiMusicVolume'), m.volume, (v) => (m.volume = v)),
        slider('ai-music-game', t('aiMusicGame'), m.gameVolume, (v) => (m.gameVolume = v)),
        ...(inPlan && api.beatSnap ? [h('button', { class: 'small quiet ai-music-snap', title: t('aiMusicSnapHint'), onclick: () => void snap() }, t('aiMusicSnap'))] : []),
        // Cloud: vybraný soubor z PC jde uložit na Kine (Klipy Plus); písničku z cloudu jde z cloudu smazat.
        ...(api.cloudMusic && cloud?.loggedIn && cloudIds.has(m.file)
          ? [h('button', { class: 'small quiet ai-music-cloud-remove', title: t('aiMusicCloudRemove'), onclick: () => { const id = cloudIds.get(m.file)!; void api.cloudMusic!.remove(id).then(() => { cloudIds.delete(m.file); if (cloud) cloud.sounds = cloud.sounds.filter((x) => x.id !== id); if (!closed) draw(); }, (e) => { error = failText(e); if (!closed) render(); }); } }, icon('trash', 12), t('aiMusicCloudRemoveShort'))]
          : api.cloudMusic && cloud?.loggedIn && cloud.plus
            ? [h('button', { class: 'small quiet ai-music-cloud-save', title: t('aiMusicCloudSaveHint'), onclick: (e: Event) => { const b = e.currentTarget as HTMLButtonElement; b.disabled = true; void api.cloudMusic!.upload(m.file).then((x) => { cloudIds.set(m.file, x.id); cloud?.sounds.unshift({ id: x.id, name: x.name, sizeBytes: 0, durationSeconds: m.durationSeconds ?? null }); if (!closed) draw(); }, (err) => { error = failText(err); if (!closed) render(); }); } }, icon('upload', 12), t('aiMusicCloudSave'))]
            : []),
        h('button', { class: 'small quiet ai-music-remove', title: t('aiMusicRemove'), 'aria-label': t('aiMusicRemove'), onclick: () => { setCurrent(null); if (inPlan) render(); else draw(); } }, icon('close', 11))
      );
    };
    draw();
    return box;
  }

  /** Zadání pro AI: styl + přání (a případně tlačítko, které podle nich navrhne znovu). */
  function askControl(action?: HTMLElement): HTMLElement {
    return h('div', { class: 'ai-ask' }, styleControl(), instructionsControl(action));
  }

  /** "Upravit s AI": co změnit na plánu, který je vidět - AI vrátí stejný plán s tou změnou. */
  function reviseControl(r: PlanResult): HTMLElement {
    const input = h('input', { type: 'text', class: 'ai-revise-input', maxlength: String(AI_REVISE_MAX_NOTE), placeholder: t('aiRevisePlaceholder'), 'aria-label': t('aiRevise') }) as HTMLInputElement;
    const go = h('button', { class: 'small ai-revise-go', title: t('aiReviseHint'), disabled: true }, icon('sparkle', 12), t('aiRevise')) as HTMLButtonElement;
    const run = () => {
      const note = input.value.trim();
      if (note) void makePlan(false, { note, cuts: JSON.parse(JSON.stringify(r.plan.cuts)) as AiCut[] });
    };
    input.addEventListener('input', () => (go.disabled = input.value.trim() === ''));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
    go.addEventListener('click', run);
    return h('div', { class: 'ai-revise' }, h('div', { class: 'row', style: 'gap:8px;align-items:center' }, input, go), h('div', { class: 'hint', style: 'margin:0' }, t('aiReviseHint')));
  }

  /** Řádek s minutami Kine AI Pro (nebo proč teď nejde). */
  function proStatus(): HTMLElement {
    const p = kine?.state?.pro;
    if (!p?.configured) return h('p', { class: 'hint ai-pro-status', style: 'margin:0' }, kine?.proAvailable ? t('kineAiLogin') : t('kineProNotReady'));
    const vars = { used: p.usedMinutes, limit: p.limitMinutes, plan: t('planClips') };
    const key: Key = p.allowed ? (p.trial ? 'kineProTrial' : 'kineProReady') : p.reason === 'adult' ? 'kineAiNeedAdult' : p.reason === 'consent' ? 'kineProNeedShare' : p.reason === 'plus' ? 'kineProPlus' : p.reason === 'quota' ? 'kineProQuota' : p.reason === 'busy' ? 'kineProBusy' : 'kineProNotReady';
    return h('p', { class: `hint ai-pro-status${p.allowed ? ' ok' : ''}`, style: 'margin:0' }, icon(p.allowed ? 'check' : 'info', 14), ' ', t(key, vars));
  }

  // ---- části okna ------------------------------------------------------------------------------

  /** Z čeho stříhat: seznam klipů s náhledy; předvybrané je poslední hraní. */
  /** Rozpracované střihy (ukládají se samy): náhled, délka, kdy naposledy; klik = pokračovat. */
  function draftsView(): HTMLElement[] {
    const drafts = (deps.drafts?.list() ?? []).filter((d) => d.ids.some((id) => clipOf(id)));
    if (drafts.length === 0 || !deps.drafts) return [];
    const store = deps.drafts;
    const row = h('div', { class: 'ai-drafts-row' });
    for (const d of drafts) {
      const clip = clipOf(d.clip) ?? d.ids.map(clipOf).find((c) => c);
      let sure = false;
      const del = h('button', { class: 'small quiet ai-draft-del', title: t('aiDraftDelete'), 'aria-label': t('aiDraftDelete') }, icon('trash', 12)) as HTMLButtonElement;
      const card = h('div', { class: 'ai-draft-card', 'data-draft': d.id },
        h('button', { class: 'ai-draft-open', title: t('aiDraftContinue'), onclick: () => store.open(d.id) },
          clip?.thumb ? h('img', { class: 'ai-draft-thumb', src: fileUrl(clip.thumb), alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { class: 'ai-draft-thumb' }),
          h('span', { class: 'ai-draft-title' }, d.title || clip?.title || t('aiEdit')),
          h('span', { class: 'faint ai-pick-meta' }, d.cuts > 0 ? t('aiDraftMeta', { count: d.cuts, duration: formatDuration(d.seconds) }) : t('aiDraftPending')),
          h('span', { class: 'faint ai-pick-meta' }, formatDate(new Date(d.at).toISOString(), deps.settings().lang))
        ),
        del
      );
      // Smazat až na druhé kliknutí - zpátky to vrátit nejde.
      del.addEventListener('click', () => {
        if (!sure) {
          sure = true;
          del.textContent = t('aiDraftDeleteSure');
          window.setTimeout(() => { sure = false; if (del.isConnected) { clear(del); del.append(icon('trash', 12)); } }, 3000);
          return;
        }
        void store.remove(d.id);
        card.remove();
        if (row.childElementCount === 0) section.remove();
      });
      row.append(card);
    }
    const section = h('div', { class: 'ai-drafts' }, h('div', { class: 'ai-pick-top' }, h('b', {}, t('aiDrafts')), h('span', { class: 'faint' }, t('aiDraftSaved'))), row);
    return [section];
  }

  function pickView(): HTMLElement[] {
    const all = library()
      .filter((c) => c.durationSeconds > 0)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 300);
    const chosen = new Set(ids.filter((id) => all.some((c) => c.id === id)));
    const count = h('b', { class: 'ai-pick-count' });
    const go = h('button', { class: 'small primary ai-pick-go', onclick: () => start() }, icon('sparkle', 14), t('aiPickGo')) as HTMLButtonElement;
    const list = h('div', { class: 'ai-pick-list' });
    const boxes = new Map<string, HTMLInputElement>();
    const sync = () => {
      ids = all.filter((c) => chosen.has(c.id)).map((c) => c.id);
      const seconds = all.filter((c) => chosen.has(c.id)).reduce((sum, c) => sum + c.durationSeconds, 0);
      count.textContent = t('selectionCount', { count: ids.length, duration: formatDuration(seconds) });
      go.disabled = ids.length === 0;
      const full = chosen.size >= AI_MAX_CLIPS;
      for (const [id, input] of boxes) {
        input.checked = chosen.has(id);
        input.disabled = full && !chosen.has(id);
        input.closest('.ai-pick-row')?.classList.toggle('picked', chosen.has(id));
      }
      const head = box.querySelector('.ai-head-count');
      if (head) head.textContent = t('aiClipCount', { count: ids.length });
    };
    const choose = (clips: Clip[]) => {
      chosen.clear();
      for (const c of clips.slice(0, AI_MAX_CLIPS)) chosen.add(c.id);
      sync();
    };
    for (const clip of all) {
      const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
      input.addEventListener('change', () => {
        if (input.checked) chosen.add(clip.id);
        else chosen.delete(clip.id);
        sync();
      });
      boxes.set(clip.id, input);
      list.append(
        h('label', { class: 'ai-pick-row', 'data-id': clip.id },
          input,
          clip.thumb ? h('img', { class: 'ai-pick-thumb', src: fileUrl(clip.thumb), alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { class: 'ai-pick-thumb' }),
          h('span', { class: 'ai-pick-text' }, h('span', { class: 'ai-pick-title' }, clip.title), h('span', { class: 'faint ai-pick-meta' }, [clip.game, formatDuration(clip.durationSeconds), formatDate(clip.createdAt, deps.settings().lang)].filter(Boolean).join(' · ')))
        )
      );
    }
    if (chosen.size === 0) for (const c of lastSessionClips(all)) chosen.add(c.id);
    const today = new Date().toDateString();
    const out: HTMLElement[] = [
      ...draftsView(),
      h('div', { class: 'ai-pick-top' },
        h('b', {}, t('aiPickTitle')),
        h('span', { class: 'grow' }),
        h('button', { class: 'small quiet ai-pick-session', onclick: () => choose(lastSessionClips(all)) }, t('aiPickSession')),
        h('button', { class: 'small quiet ai-pick-today', onclick: () => choose(all.filter((c) => new Date(c.createdAt).toDateString() === today)) }, t('aiPickToday')),
        h('button', { class: 'small quiet ai-pick-none', onclick: () => choose([]) }, t('aiPickNone'))
      ),
      all.length > 0 ? list : h('div', { class: 'hint' }, t('clipsNoMatch')),
      h('div', { class: 'hint', style: 'margin:0' }, t('aiPickHint', { max: AI_MAX_CLIPS })),
      ...(error ? [h('div', { class: 'hint ai-error', style: 'color:var(--danger)' }, error)] : []),
      musicControl(false),
      ...(deps.settings().aiProvider !== 'local' || !deps.settings().aiProviderChosen ? [askControl()] : [h('div', { class: 'ai-ask' }, styleControl(true))]),
      h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end;align-items:center' },
        count,
        h('span', { class: 'grow' }),
        h('button', { class: 'small quiet', onclick: close }, t('close')),
        h('button', { class: 'small quiet ai-pick-options', onclick: () => { if (ids.length === 0) return; state = 'options'; render(); } }, icon('sliders', 12), t('aiSettings')),
        go
      ),
    ];
    sync();
    return out;
  }

  /** Délka výsledku: nabídka + vlastní hodnota ve vteřinách. Vrací prvky a čtení aktuální hodnoty. */
  function targetControl(onChange: () => void): HTMLElement {
    const current = aiTargetOf(deps.settings().aiTargetSeconds);
    const presets = AI_TARGETS as readonly number[];
    const select = h('select', { class: 'ai-target' }) as HTMLSelectElement;
    for (const seconds of presets) select.append(h('option', { value: String(seconds) }, seconds < 60 ? t('aiTargetSeconds', { seconds }) : seconds % 60 === 0 ? t('aiTargetMinutes', { minutes: seconds / 60 }) : t('aiTargetSeconds', { seconds })));
    select.append(h('option', { value: 'custom' }, t('aiTargetCustom')));
    const custom = h('input', { type: 'number', class: 'ai-target-custom', min: String(AI_TARGET_MIN), max: String(AI_TARGET_MAX), step: '5', value: String(current), 'aria-label': t('aiTarget') }) as HTMLInputElement;
    const unit = h('span', { class: 'faint ai-target-unit' }, 's');
    const isPreset = presets.includes(current);
    select.value = isPreset ? String(current) : 'custom';
    custom.classList.toggle('hidden', isPreset);
    unit.classList.toggle('hidden', isPreset);
    const save = (seconds: number) => {
      deps.saveSettings({ aiTargetSeconds: aiTargetOf(seconds) });
      onChange();
    };
    select.addEventListener('change', () => {
      const own = select.value === 'custom';
      custom.classList.toggle('hidden', !own);
      unit.classList.toggle('hidden', !own);
      if (own) custom.focus();
      else save(Number(select.value));
    });
    custom.addEventListener('change', () => {
      const v = Math.max(AI_TARGET_MIN, Math.min(AI_TARGET_MAX, Math.round(Number(custom.value) || 60)));
      custom.value = String(v);
      save(v);
    });
    return h('label', { class: 'row ai-target-box', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('aiTarget')), select, custom, unit);
  }

  // ---- vlastní AI: poskytovatel, klíč, model (ze seznamu nebo vlastní název) a víc AI najednou ----

  /** Rozpracované role (poskytovatel bez modelu se ještě neuloží - ať výběr nezmizí). */
  const drafts: Record<'watch' | 'second' | 'fallback', { provider: AiProviderId; model: string; url?: string } | null> = {
    watch: deps.settings().aiOwnWatch ?? null,
    second: deps.settings().aiOwnSecond ?? null,
    fallback: deps.settings().aiOwnFallback ?? null,
  };
  /** Načtené seznamy modelů (podle poskytovatele a adresy) a které se už zkoušely načíst samy. */
  const modelLists = new Map<string, ModelList>();
  const modelsTried = new Set<string>();
  /** Výběry modelu, které právě visí v okně - seznam načtený později se ukáže ve všech (okno se mezitím mohlo překreslit). */
  const modelFillers = new Map<string, Set<() => void>>();
  let pickerSeq = 0;

  function providerLabel(id: AiProviderId): string {
    return id === 'local' ? t('aiOwnProviderLocal') : id === 'custom' ? t('aiOwnProviderCustom') : AI_PROVIDERS[id].name;
  }

  /**
   * Výběr AI pro jednu roli: poskytovatel, u místního / vlastního adresa, klíč (jeden na
   * poskytovatele, sdílený rolemi), model se seznamem od poskytovatele a s vlastním názvem.
   */
  function aiRefPicker(o: { label: string; hint?: string; value: { provider: AiProviderId; model: string; url?: string } | null; providers: readonly AiProviderId[]; optional: boolean; videoOnly?: boolean; onChange: (v: { provider: AiProviderId; model: string; url?: string } | null) => void }): HTMLElement {
    const id = `ai-models-${++pickerSeq}`;
    const value = o.value;
    const select = h('select', { class: 'ai-ref-provider' }) as HTMLSelectElement;
    if (o.optional) select.append(h('option', { value: '' }, t('aiOwnOff')));
    for (const p of o.providers) select.append(h('option', { value: p }, providerLabel(p)));
    select.value = value?.provider ?? '';
    select.addEventListener('change', () => {
      // Jiný poskytovatel = jiný model i adresa (adresa místního serveru se k OpenAI nehodí).
      o.onChange(select.value ? { provider: select.value as AiProviderId, model: '', url: select.value === value?.provider ? value?.url : undefined } : null);
      render();
    });
    const box = h('div', { class: 'ai-ref' }, h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, o.label), select));
    if (o.hint) box.append(h('div', { class: 'hint', style: 'margin:0' }, o.hint));
    if (!value) return box;
    const spec = AI_PROVIDERS[value.provider];
    const listKey = `${value.provider}|${value.url ?? ''}`;
    if (value.provider === 'local' || value.provider === 'custom') {
      const url = h('input', { type: 'text', class: 'ai-url', value: value.url ?? '', placeholder: value.provider === 'local' ? spec.base : 'https://.../v1/chat/completions', spellcheck: 'false' }) as HTMLInputElement;
      url.addEventListener('change', () => {
        o.onChange({ ...value, url: url.value.trim() });
        render();
      });
      box.append(h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, value.provider === 'local' ? t('aiOwnUrlLocal', { url: spec.base }) : t('aiOwnUrl')), url));
    }
    if (spec.needsKey || value.provider === 'custom') {
      const has = !!keyStatus.keys?.[value.provider];
      const key = h('input', { type: 'password', class: 'ai-key', placeholder: has ? t('aiKeySaved') : t('aiKeyPlaceholder'), autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
      const saveKey = async () => {
        if (!key.value.trim()) return;
        keyStatus = await api.setKey(key.value.trim(), value.provider);
        modelsTried.delete(listKey);
        modelLists.delete(listKey);
        render();
      };
      box.append(
        h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiOwnKeyFor', { provider: providerLabel(value.provider) })),
          h('span', { class: 'row', style: 'gap:6px' }, key,
            h('button', { class: 'small ai-key-save', disabled: !keyStatus.canStore, onclick: () => void saveKey() }, t('save')),
            has ? h('button', { class: 'small quiet', onclick: async () => { keyStatus = await api.setKey(null, value.provider); render(); } }, t('aiKeyRemove')) : null
          )
        ),
        ...(spec.keyPage ? [h('div', { class: 'hint', style: 'margin:0' }, t('aiOwnKeyWhere', { page: spec.keyPage }))] : [])
      );
    }
    // Model: seznam od poskytovatele (datalist - jde i psát vlastní název).
    const list = h('datalist', { id });
    const status = h('span', { class: 'faint ai-models-status' });
    const fill = () => {
      clear(list);
      const got = modelLists.get(listKey);
      if (!got) {
        status.textContent = modelsTried.has(listKey) ? t('loading') : '';
        return;
      }
      if (!got.ok) {
        status.textContent = got.error === 'ai-no-key' ? t('aiOwnModelsNeedKey') : t('aiOwnModelsFailed');
        return;
      }
      const models = o.videoOnly && value.provider === 'openrouter' ? got.models.filter((m) => m.video) : got.models;
      for (const m of models) list.append(h('option', { value: m.id, label: m.video && value.provider === 'openrouter' ? `${m.name} · video` : m.name }));
      status.textContent = t('aiOwnModelsLoaded', { count: models.length });
    };
    const load = async () => {
      if (!api.models) return;
      modelsTried.add(listKey);
      status.textContent = t('loading');
      fill();
      modelLists.set(listKey, await api.models(value.provider, value.url).catch(() => ({ ok: false as const, error: 'ai-unreachable' })));
      for (const f of [...(modelFillers.get(listKey) ?? [])]) f();
    };
    const fillers = modelFillers.get(listKey) ?? new Set<() => void>();
    const live = () => {
      if (list.isConnected) fill();
      else fillers.delete(live);
    };
    fillers.add(live);
    modelFillers.set(listKey, fillers);
    const model = h('input', { type: 'text', class: 'ai-model', list: id, value: value.model, placeholder: t('aiModelPlaceholder'), spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
    model.addEventListener('change', () => o.onChange({ ...value, model: model.value.trim() }));
    box.append(
      h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiOwnModel')),
        h('span', { class: 'row', style: 'gap:6px;align-items:center' }, model, list, api.models ? h('button', { class: 'small quiet ai-models-load', onclick: () => void load() }, icon('download', 12), t('aiOwnLoadModels')) : null)
      ),
      h('div', { class: 'hint', style: 'margin:0' }, t('aiOwnModelHint'), ' ', status)
    );
    fill();
    // Seznam se načte sám, když jde (klíč je uložený nebo ho poskytovatel nechce) - jednou za otevření okna.
    const canList = !spec.needsKey || value.provider === 'openrouter' || !!keyStatus.keys?.[value.provider];
    if (api.models && canList && !modelsTried.has(listKey) && (value.provider !== 'custom' || value.url)) void load();
    return box;
  }

  function ownView(): HTMLElement {
    const s = deps.settings();
    const mainValue = { provider: s.aiOwnProvider, model: s.aiOwnModel, url: s.aiOwnUrl || undefined };
    const saveRole = (role: 'watch' | 'second' | 'fallback', v: { provider: AiProviderId; model: string; url?: string } | null) => {
      drafts[role] = v;
      const clean = v ? sanitizeAiRef(v, role === 'watch') : null;
      deps.saveSettings(role === 'watch' ? { aiOwnWatch: clean } : role === 'second' ? { aiOwnSecond: clean } : { aiOwnFallback: clean });
    };
    const frames = h('input', { type: 'checkbox', class: 'ai-own-frames' }) as HTMLInputElement;
    frames.checked = s.aiOwnFrames;
    frames.addEventListener('change', () => deps.saveSettings({ aiOwnFrames: frames.checked }));
    const anyRole = !!(drafts.watch || drafts.second || drafts.fallback);
    const more = h('details', { class: 'ai-own-more', ...(anyRole ? { open: 'true' } : {}) },
      h('summary', {}, t('aiOwnMore')),
      aiRefPicker({ label: t('aiOwnWatch'), hint: t('aiOwnWatchHint'), value: drafts.watch, providers: AI_VIDEO_PROVIDERS, optional: true, videoOnly: true, onChange: (v) => saveRole('watch', v) }),
      aiRefPicker({ label: t('aiOwnSecond'), hint: t('aiOwnSecondHint'), value: drafts.second, providers: AI_PROVIDER_IDS, optional: true, onChange: (v) => saveRole('second', v) }),
      aiRefPicker({ label: t('aiOwnFallback'), hint: t('aiOwnFallbackHint'), value: drafts.fallback, providers: AI_PROVIDER_IDS, optional: true, onChange: (v) => saveRole('fallback', v) })
    );
    return h('div', { class: 'ai-own' },
      aiRefPicker({
        label: t('aiOwnMain'),
        value: mainValue,
        providers: AI_PROVIDER_IDS,
        optional: false,
        onChange: (v) => {
          if (!v) return;
          deps.saveSettings({ aiOwnProvider: v.provider, aiOwnModel: v.model, aiOwnUrl: v.provider === 'local' || v.provider === 'custom' ? v.url ?? '' : s.aiOwnUrl });
        },
      }),
      ...(AI_PROVIDERS[s.aiOwnProvider].images ? [h('label', { class: 'check', style: 'align-items:center' }, frames, t('aiOwnFrames'))] : []),
      h('div', { class: 'hint', style: 'margin:0' }, keyStatus.canStore ? t('aiOwnHint') : t('aiKeyNoStore')),
      more
    );
  }

  function optionsView(): HTMLElement[] {
    const s = deps.settings();
    const provider = h('select', { class: 'ai-provider' }) as HTMLSelectElement;
    provider.append(
      h('option', { value: 'local' }, t('aiProviderLocal')),
      // Jednoduchý režim: vlastní AI (klíče, modely) jen pro toho, kdo ji už má vybranou.
      ...(simple() && s.aiProvider !== 'own' ? [] : [h('option', { value: 'own' }, t('aiProviderOwn'))]),
      h('option', { value: 'kine', disabled: !kine?.available }, kine?.available ? t('aiProviderKineOn') : t('aiProviderKine')),
      h('option', { value: 'kinePro', disabled: !kine?.proAvailable }, kine?.proAvailable ? t('aiProviderKinePro') : t('aiProviderKineProOff'))
    );
    // Kine AI (i Pro) zůstane vybraná jen tam, kde opravdu běží (jinak zpátky na appku bez AI).
    // Dokud se stav Kine AI zjišťuje (kine === null), výběr se drží - ať ho překreslení nepřepne.
    const known = kine !== null;
    provider.value =
      s.aiProvider === 'own' ? 'own'
      : s.aiProvider === 'kine' && kineBox && (!known || kine?.available) ? 'kine'
      : s.aiProvider === 'kinePro' && kineBox && (!known || kine?.proAvailable) ? 'kinePro'
      : 'local';
    provider.addEventListener('change', () => {
      deps.saveSettings({ aiProvider: provider.value as Settings['aiProvider'], aiProviderChosen: true });
      render();
    });
    const subs = h('input', { type: 'checkbox', class: 'ai-subs' }) as HTMLInputElement;
    subs.checked = s.aiSubtitles;
    subs.addEventListener('change', () => deps.saveSettings({ aiSubtitles: subs.checked }));
    const subsAnim = h('select', { class: 'ai-subs-anim' }, ...SUB_ANIMS.map((v) => h('option', { value: v }, t(`aiSubsAnim_${v}` as Key)))) as HTMLSelectElement;
    subsAnim.value = s.aiSubsAnim;
    subsAnim.addEventListener('change', () => deps.saveSettings({ aiSubsAnim: subsAnim.value as SubAnim }));
    const out: HTMLElement[] = [
      h('div', { class: 'row', style: 'gap:16px;align-items:center;flex-wrap:wrap' },
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('aiProvider')), provider),
        // Jednoduchý režim: délka a titulky se berou z posledního nastavení (mění se v Pro).
        // Jednoduchý režim: délka se bere z posledního nastavení; titulky jdou vypnout i tady (dělají chyby, ne každý je chce).
        ...(simple() || deps.settings().aiOutput === 'shorts' ? [] : [targetControl(() => undefined)]),
        h('label', { class: 'check', style: 'align-items:center' }, subs, t('aiSubtitles')),
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('aiSubsAnim')), subsAnim)
      ),
    ];
    // Co má vzniknout: jedno video, nebo několik krátkých na výšku (Shorts, Reels, TikTok, Sparks).
    const output = h('div', { class: 'row ai-output', role: 'radiogroup', style: 'gap:8px;flex-wrap:wrap;align-items:center' });
    const outBtn = (value: 'one' | 'youtube' | 'shorts', ic: 'film' | 'phone' | 'monitor', label: string, hint: string) =>
      h('button', { class: `small ai-output-${value} ${s.aiOutput === value ? 'active' : 'quiet'}`, role: 'radio', 'aria-checked': String(s.aiOutput === value), title: hint, onclick: () => { deps.saveSettings({ aiOutput: value }); render(); } }, icon(ic, 13), label);
    output.append(h('span', { class: 'faint' }, t('aiOutput')), outBtn('one', 'film', t('aiOutputOne'), ''), outBtn('youtube', 'monitor', t('aiOutputYoutube'), t('aiOutputYoutubeHint')), outBtn('shorts', 'phone', t('aiOutputShorts'), t('aiOutputShortsHint')));
    if (s.aiOutput === 'youtube') output.append(h('span', { class: 'hint', style: 'margin:0;flex-basis:100%' }, t('aiOutputYoutubeHint')));
    if (s.aiOutput === 'shorts') {
      const frame = h('select', { class: 'ai-shorts-frame', 'aria-label': t('aiShortsFrame') }, h('option', { value: 'blur' }, t('aiShortsBlur')), h('option', { value: 'center' }, t('aiShortsCenter'))) as HTMLSelectElement;
      frame.value = s.aiShortsFrame;
      frame.addEventListener('change', () => deps.saveSettings({ aiShortsFrame: frame.value === 'center' ? 'center' : 'blur' }));
      output.append(frame, h('span', { class: 'hint', style: 'margin:0;flex-basis:100%' }, t('aiOutputShortsHint')));
    }
    out.unshift(output);
    out.push(musicControl(false));
    out.push(tasteRow());
    if (provider.value === 'own') out.push(ownView());
    const isKine = provider.value === 'kine' || provider.value === 'kinePro';
    if (provider.value === 'kinePro') out.push(proStatus());
    // Kartička (věk, sdílení dat) jen když po hráči něco chce; jinak je i s vysvětlivkami schovaná dole.
    const card = isKine && kineBox ? h('div', { class: provider.value === 'kinePro' ? 'ai-kine pro' : 'ai-kine' }, kineBox.el) : null;
    const needsAction = isKine && !kineReady(provider.value);
    if (card && needsAction) out.push(card);
    out.push(provider.value !== 'local' ? askControl() : h('div', { class: 'ai-ask' }, styleControl(true)));
    out.push(
      h('details', { class: 'ai-about', open: previewText ? true : undefined },
        h('summary', {}, t('aiAbout')),
        ...(provider.value === 'kinePro' ? [h('p', { class: 'ai-pro-what', style: 'margin:0' }, t('kineProWhat'))] : []),
        h('div', { class: 'hint ai-privacy' }, provider.value === 'own' ? t('aiPrivacyOwn') : provider.value === 'kine' ? t('aiPrivacyKine') : provider.value === 'kinePro' ? t('aiPrivacyKinePro') : t('aiPrivacyLocal')),
        ...(card && !needsAction ? [card] : []),
        ...(provider.value === 'own'
          ? [
              h('button', { class: 'small quiet ai-show', onclick: async () => { previewText = await api.preview(ids).catch((e) => failText(e)); render(); } }, icon('eye', 12), t('aiShowSent')),
              ...(previewText ? [h('pre', { class: 'ai-preview' }, previewText)] : []),
            ]
          : [])
      )
    );
    out.push(
      ...(error ? [h('div', { class: 'hint ai-error', style: 'color:var(--danger)' }, error)] : []),
      h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' },
        h('button', { class: 'small quiet', onclick: close }, t('close')),
        ...(deps.clips ? [h('button', { class: 'small quiet ai-repick', onclick: () => { state = 'pick'; render(); } }, icon('film', 12), t('aiPickChange'))] : []),
        h('button', { class: 'small quiet ai-manual', title: t('aiManualHint'), disabled: ids.length === 0, onclick: () => startManual() }, icon('scissors', 12), t('aiManual')),
        h('button', { class: 'small primary ai-go', disabled: !kineReady(provider.value), onclick: () => void makePlan() }, icon('sparkle', 14), t('aiMakePlan'))
      )
    );
    return out;
  }

  /** Co se AI naučila z hotových videí: kolik jich bylo, vypnout, zapomenout. */
  function tasteRow(): HTMLElement {
    const s = deps.settings();
    const box2 = h('input', { type: 'checkbox', class: 'ai-learn' }) as HTMLInputElement;
    box2.checked = s.aiLearn;
    box2.addEventListener('change', () => { deps.saveSettings({ aiLearn: box2.checked }); render(); });
    const n = s.aiTaste?.n ?? 0;
    return h(
      'div',
      { class: 'row ai-taste', style: 'gap:10px;align-items:center;flex-wrap:wrap' },
      h('label', { class: 'check', style: 'align-items:center', title: t('aiLearnHint') }, box2, t('aiLearn')),
      h('span', { class: 'faint' }, !s.aiLearn ? '' : n >= 2 ? t('aiLearnCount', { count: n }) : t('aiLearnSoon')),
      ...(n > 0 ? [h('button', { class: 'small quiet ai-forget', onclick: () => { deps.saveSettings({ aiTaste: null }); render(); } }, t('aiForget'))] : [])
    );
  }

  function planView(): HTMLElement[] {
    const r = result!;
    const titles = new Map(r.clips.map((c) => [c.id, c]));
    const withSubs = deps.settings().aiSubtitles && !!api.subs;
    const title = h('input', { type: 'text', class: 'ai-title', value: r.plan.title, maxlength: '100' }) as HTMLInputElement;
    title.addEventListener('input', () => (r.plan.title = title.value));
    const total = h('b', { class: 'ai-total' });
    const shorts = r.plan.shorts;
    const refreshTotal = () => (total.textContent = shorts ? t('aiShortsTotal', { count: r.plan.cuts.length }) : t('aiTotal', { count: r.plan.cuts.length, seconds: planSeconds(r.plan) }));
    const list = h('div', { class: 'ai-cuts' });

    // ---- přehrání střihu / celého sestřihu ze zdrojových klipů (nic se nerenderuje) ----
    const video = h('video', { class: 'ai-preview-video', preload: 'metadata', playsinline: 'true', disablepictureinpicture: 'true' }) as HTMLVideoElement;
    const subsLayer = h('div', { class: 'ai-preview-subs' });
    // Náhled efektů (přibližně): nápis nahoře, filtr a přiblížení přes CSS, rychlost přehrávání.
    const titleLayer = h('div', { class: 'ai-preview-title hidden' });
    // Efekty ve scéně (stejné obrázky jako ve výsledku) a zastavený snímek (obraz stojí, hudba hraje dál).
    const sceneLayer = h('div', { class: 'ai-preview-scene' });
    const freezeLayer = h('div', { class: 'ai-preview-freeze hidden' });
    const wordsLayer = h('div', { class: 'ai-preview-words' });
    const insertLayer = h('div', { class: 'ai-preview-insert hidden' });
    const flashLayer = h('div', { class: 'ai-preview-flash' });
    const barsLayer = h('div', { class: 'ai-preview-bars hidden' }, h('i'), h('i'));
    // Barvy (stejný výpočet jako ve výsledku) a u krátkých videí náhled výřezu na výšku.
    const gradeView = new GradePreview();
    const compare: Compare = new Compare(video, (): { left: number; top: number; width: number; height: number } | null => {
      const cut = r.plan.cuts[cue?.index ?? timeline.selected().cut];
      if (closed || !(cut?.filter || cut?.grade)) return null;
      const c = contentRect();
      return { left: c.x, top: c.y, width: c.w, height: c.h };
    }, { before: t('compareBefore'), after: t('compareAfter'), slide: t('compareSlide') });
    const stage = h('div', { class: `ai-preview-stage ${shorts ? `ai-shorts-${shorts}` : ''}` }, video, gradeView.vignette, flashLayer, compare.el, barsLayer, insertLayer, sceneLayer, titleLayer, wordsLayer, subsLayer, freezeLayer);
    // Hudba v náhledu: hraje od místa, kde střih ve výsledku začíná (hlasitosti z ovládání hudby).
    const audio = r.plan.music ? new Audio(fileUrl(r.plan.music.file)) : null;
    if (audio) audio.preload = 'auto';
    /** Kde v náhledu leží obraz videa (video je "contain" ve 16:9). */
    const contentRect = () => {
      const sw = stage.clientWidth || 560;
      const sh = stage.clientHeight || 315;
      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
      const k = Math.min(sw / vw, sh / vh);
      return { x: (sw - vw * k) / 2, y: (sh - vh * k) / 2, w: vw * k, h: vh * k };
    };
    const drawScene = (cut: AiCut | null, at: number, only = -1) => {
      clear(sceneLayer);
      if (!cut) return;
      const fx = sanitizeCutFx(cut);
      const clip = clipOf(cut.clip);
      const frameSize = outFrame(clip?.width || video.videoWidth || 1920, clip?.height || video.videoHeight || 1080);
      const rect = contentRect();
      const speed = fx.speed ?? 1;
      (fx.scene ?? []).forEach((sc, k) => {
        const from = cut.start + sc.at;
        if (!(only === k || (only < 0 && at >= from && at < from + sc.dur * speed))) return;
        const box = sceneOverlayBox(sc, frameSize, 1, 0);
        const w = box.w * rect.w;
        const hh = w / sceneArtAspect(sc.kind, frameSize);
        sceneLayer.append(h('img', { class: 'ai-scene-img', src: sceneArtUrl(sc, frameSize), alt: '', style: `left:${rect.x + box.cx * rect.w - w / 2}px;top:${rect.y + box.cy * rect.h - hh / 2}px;width:${w}px;height:${hh}px` }));
      });
    };
    /** Slova přes obraz - stejné skupiny a časy jako ve výsledku (wordTitles). */
    const drawWords = (cut: AiCut, at: number) => {
      const out = cutTimeOut(cut, Math.max(0, at - cut.start));
      const now = wordTitles(cut.words, (x) => cutTimeOut(cut, x), cutOutputSeconds({ ...cut, card: undefined })).find((w) => out >= w.t0 - 0.02 && out < w.t1);
      clear(wordsLayer);
      if (!now) return;
      const rect = contentRect();
      const frameSize = outFrame(video.videoWidth || 16, video.videoHeight || 9);
      // U videa na výšku je vidět jen prostředek obrazu.
      const w = Math.min(rect.w, (rect.h * frameSize.w) / frameSize.h);
      Object.assign(wordsLayer.style, { left: `${rect.x + (rect.w - w) / 2}px`, top: `${rect.y}px`, width: `${w}px`, height: `${rect.h}px` });
      wordsLayer.className = `ai-preview-words ${now.style}`;
      if (now.style === 'big') wordsLayer.append(h('b', { style: `font-size:${bigWordSize(now.text, w, rect.h) * 0.75}px` }, now.text));
      else wordsLayer.append(h('p', { style: `font-size:${Math.min(w, rect.h * 1.4) * 0.052}px` }, ...now.words.flatMap((x) => [h('span', { style: x.t <= out + 0.02 ? '' : 'opacity:0' }, x.text), ' '])));
    };
    let camera: ReturnType<typeof cameraControls> | null = null;
    let frozen = false;
    let frozenDone = -1;
    let freezeTimer = 0;
    const applyFx = (cut: AiCut | null) => {
      const pv = fxPreview(cut ? sanitizeCutFx(cut) : {});
      video.playbackRate = pv.rate;
      video.style.filter = [gradeView.css(cut?.grade), pv.filter].filter(Boolean).join(' ');
      video.style.transform = pv.transform;
      const pic = contentRect();
      Object.assign(gradeView.vignette.style, { left: `${pic.x}px`, top: `${pic.y}px`, width: `${pic.w}px`, height: `${pic.h}px`, right: 'auto', bottom: 'auto' });
      video.style.transformOrigin = pv.origin;
      titleLayer.textContent = cut?.text ?? '';
      titleLayer.classList.toggle('impact', cut?.textStyle === 'impact');
      barsLayer.classList.toggle('hidden', !cut?.bars);
      flashLayer.style.opacity = '0';
      insertLayer.classList.add('hidden');
      look = cut ? { cut, fx: lookForRange(cut, cut, (beatInfo?.beats ?? []).map((b) => b - outStart(cut))), base: pv.transform } : null;
    };
    // Údery, rampa, doby a vložka v náhledu - stejné časy a síla jako ve výsledku (rozmazání a barvy jen přibližně).
    let look: { cut: AiCut; fx: ReturnType<typeof lookForRange>; base: string } | null = null;
    let beatInfo: { beats: number[]; drop: number | null; bpm: number | null } | null = null;
    const outStart = (cut: AiCut) => r.plan.cuts.slice(0, r.plan.cuts.indexOf(cut)).reduce((n, c) => n + cutOutputSeconds(c), 0) + (cut.card?.dur ?? 0);
    const drawLook = (at: number) => {
      if (!look) return;
      const { cut, fx } = look;
      const inside = Math.max(0, at - cut.start);
      const out = cutTimeOut(cut, inside);
      if (cut.ramp) video.playbackRate = Math.max(0.25, (cutSegments(cut).find((x) => inside < x.to) ?? { speed: 1 }).speed);
      const m = hitMotionAt(fx, out);
      camera?.refresh();
      video.style.transform = `${fx.keys ? cameraCss(fx.keys, out, contentRect()) : look.base} translate(${(-m.x * 100).toFixed(2)}%, ${(-m.y * 100).toFixed(2)}%) scale(${m.zoom.toFixed(4)})`;
      flashLayer.style.opacity = String(Math.min(0.9, m.flash).toFixed(3));
      const ins = cut.insert;
      const shown = !!ins && inside >= ins.at && out < cutTimeOut(cut, ins.at) + ins.dur;
      insertLayer.classList.toggle('hidden', !shown);
      insertLayer.classList.toggle('pop', ins?.fit === 'pop');
      if (ins && shown && insertLayer.dataset.file !== ins.file) {
        insertLayer.dataset.file = ins.file;
        clear(insertLayer);
        insertLayer.append(/\.(mp4|webm|mov)$/i.test(ins.file) ? h('video', { src: fileUrl(ins.file), autoplay: 'true', muted: 'true', loop: 'true', playsinline: 'true' }) : h('img', { src: fileUrl(ins.file), alt: '' }));
      }
      timeline.playhead(outStart(cut) + out);
    };
    // Zvukové efekty v náhledu: přesně ty, které budou ve videu.
    const sounds = new Map<string, HTMLAudioElement>();
    const loadSounds = () => {
      for (const kind of new Set(r.plan.cuts.map((c) => c.sfx).filter((k): k is AiSfx => !!k)))
        if (!sounds.has(kind)) void api.sfxFile?.(kind).then((f) => { if (f && !closed) { const a = new Audio(fileUrl(f)); a.preload = 'auto'; sounds.set(kind, a); } }, () => undefined);
    };
    let sfxPlayed = -1;
    const playSfx = (cut: AiCut, index: number, at: number) => {
      if (!cut.sfx || sfxPlayed === index) return;
      const lead = cut.sfx === 'riser' ? 1.6 : 0;
      if (cutTimeOut(cut, Math.max(0, at - cut.start)) < cutTimeOut(cut, cut.sfxAt ?? 0) - lead) return;
      sfxPlayed = index;
      const a = sounds.get(cut.sfx);
      if (a) { a.currentTime = 0; void a.play().catch(() => undefined); }
    };
    const playAll = h('button', { class: 'ai-play' }) as HTMLButtonElement;
    let playing: { index: number; all: boolean } | null = null;
    let frame = 0;
    const setPlayAll = () => {
      clear(playAll);
      const label = t(playing ? 'playerPause' : 'playerPlay');
      playAll.append(icon(playing ? 'pause' : 'play', 16));
      playAll.title = label;
      playAll.setAttribute('aria-label', label);
    };
    const mark = () => {
      list.querySelectorAll('.ai-cut').forEach((el, i) => el.classList.toggle('playing', playing?.index === i));
      setPlayAll();
    };
    const drawSubs = (clipId: string, at: number) => {
      const doc = withSubs ? docs.get(clipId) ?? null : null;
      const lines = doc ? activeLines(doc, at) : [];
      const key = lines.map((l) => l.id + l.text).join('|');
      if (subsLayer.dataset.key === key) return;
      subsLayer.dataset.key = key;
      clear(subsLayer);
      if (!doc) return;
      subsLayer.style.top = doc.style.y < 50 ? `${doc.style.y}%` : '';
      subsLayer.style.bottom = doc.style.y < 50 ? '' : `${100 - doc.style.y}%`;
      for (const l of lines) subsLayer.append(h('div', { class: `ai-preview-line ${l.fx ? 'fx' : ''}`, style: `color:${doc.speakers.find((sp) => sp.id === l.speaker)?.color ?? '#ffffff'}` }, displayText(doc, l)));
    };
    const stop = () => {
      // Kde se přestalo hrát, tam ukazatel zůstane - příště se pokračuje odtud.
      const on = playing ? r.plan.cuts[playing.index] : undefined;
      if (playing && on && video.currentTime >= on.start && video.currentTime <= on.end) cue = { index: playing.index, at: video.currentTime };
      playing = null;
      cancelAnimationFrame(frame);
      video.pause();
      audio?.pause();
      window.clearTimeout(freezeTimer);
      frozen = false;
      freezeLayer.classList.add('hidden');
      clear(sceneLayer);
      clear(wordsLayer);
      applyFx(null);
      titleLayer.classList.add('hidden');
      mark();
    };
    stopPreview = () => {
      stop();
      video.removeAttribute('src');
      video.load();
      if (audio) {
        audio.removeAttribute('src');
        audio.load();
      }
    };
    const tick = () => {
      if (closed || !playing) return;
      const cut = r.plan.cuts[playing.index];
      if (!cut) return stop();
      if (frozen) {
        frame = requestAnimationFrame(tick);
        return;
      }
      // Zastavený snímek: obraz na chvíli stojí (hudba hraje dál), pak se pokračuje.
      const fz = sanitizeCutFx(cut).freeze;
      if (fz && frozenDone !== playing.index && video.currentTime >= cut.start + fz.at) {
        frozenDone = playing.index;
        frozen = true;
        video.pause();
        freezeLayer.textContent = fz.draw ? t('aiFreezePreviewDraw', { draw: fz.draw }) : t('aiFreezePreview');
        freezeLayer.classList.remove('hidden');
        freezeTimer = window.setTimeout(() => {
          frozen = false;
          freezeLayer.classList.add('hidden');
          if (playing) void video.play().catch(() => undefined);
        }, fz.dur * 1000);
      }
      drawScene(cut, video.currentTime);
      drawLook(video.currentTime);
      playSfx(cut, playing.index, video.currentTime);
      if (cut.words) { clear(subsLayer); subsLayer.dataset.key = ''; } else drawSubs(cut.clip, video.currentTime);
      drawWords(cut, video.currentTime);
      titleLayer.classList.toggle('hidden', !cut.text || video.currentTime - cut.start > 1.9 * (cut.speed ?? 1));
      if (video.currentTime >= cut.end - 0.04 || video.ended) {
        if (playing.all && playing.index + 1 < r.plan.cuts.length) return play(playing.index + 1, true);
        // Konec: ukazatel zpátky na začátek (u jednoho střihu na jeho začátek).
        const back = playing.all ? 0 : playing.index;
        return jump(back);
      }
      frame = requestAnimationFrame(tick);
    };
    const play = (index: number, all = false, from = 0) => {
      const cut = r.plan.cuts[index];
      const clip = cut ? clipOf(cut.clip) : undefined;
      if (!cut || !clip) return;
      cancelAnimationFrame(frame);
      playing = { index, all };
      stage.classList.remove('hidden');
      const go = () => {
        if (closed || playing?.index !== index) return;
        applyFx(cut);
        frozenDone = -1;
        sfxPlayed = -1;
        const at = from > cut.start && from < cut.end - 0.1 ? from : cut.start;
        video.currentTime = at;
        void video.play().catch(() => undefined);
        const m = r.plan.music;
        if (audio && m) {
          video.volume = m.gameVolume;
          audio.volume = m.volume;
          // Celý sestřih za sebou: hudba běží dál (střihy jsou na dobách), jinak od začátku střihu.
          if (!(all && index > 0 && !audio.paused)) {
            audio.currentTime = m.offset + r.plan.cuts.slice(0, index).reduce((sum, c) => sum + cutOutputSeconds(c), 0) + cutTimeOut(cut, at - cut.start);
            void audio.play().catch(() => undefined);
          }
        } else video.volume = 1;
        frame = requestAnimationFrame(tick);
      };
      if (video.dataset.clip !== clip.id) {
        video.dataset.clip = clip.id;
        video.src = fileUrl(clip.file);
        video.addEventListener('loadedmetadata', go, { once: true });
      } else go();
      mark();
    };
    // Přehrává se od místa, kde stojí ukazatel (na konci od začátku).
    let cue: { index: number; at: number } | null = null;
    /** Ukazatel na začátek střihu, obraz stojí. */
    const jump = (index: number) => {
      const cut = r.plan.cuts[index];
      if (!cut) return stop();
      showAt(index, cut.start, -1);
      cue = { index, at: cut.start };
    };
    const toggle = () => {
      if (playing) {
        // Pozastavit = obraz zůstane i s efekty tam, kde je.
        stop();
        if (cue) showAt(cue.index, cue.at, -1);
      } else if (cue && r.plan.cuts[cue.index]) play(cue.index, true, cue.at);
      else play(0, true);
    };
    /** O střih zpět / dál; když se hraje, hraje se dál odtamtud. Zpět uprostřed střihu = na jeho začátek. */
    const step = (dir: -1 | 1) => {
      const was = !!playing;
      stop();
      const i = cue?.index ?? 0;
      const inside = cue && r.plan.cuts[i] && cue.at - r.plan.cuts[i].start > 1;
      const to = Math.max(0, Math.min(r.plan.cuts.length - 1, dir < 0 && inside ? i : i + dir));
      if (was) play(to, true);
      else jump(to);
      timeline.choose(to, null);
      drawInspector();
    };
    playAll.addEventListener('click', toggle);
    setPlayAll();
    /** Ukázat jeden okamžik střihu (stojící obraz) - kvůli umístění efektu ve scéně. */
    const showAt = (index: number, at: number, only: number) => {
      const cut = r.plan.cuts[index];
      const clip = cut ? clipOf(cut.clip) : undefined;
      if (!cut || !clip) return;
      stop();
      stage.classList.remove('hidden');
      const go = () => {
        if (closed) return;
        applyFx(cut);
        video.currentTime = at;
        const drawn = () => {
          drawScene(cut, at, only);
          drawLook(at);
          if (cut.words) { clear(subsLayer); subsLayer.dataset.key = ''; } else drawSubs(cut.clip, at);
          drawWords(cut, at);
          titleLayer.classList.toggle('hidden', !cut.text || at - cut.start > 1.9 * (cut.speed ?? 1));
        };
        video.addEventListener('seeked', drawn, { once: true });
        drawn();
      };
      if (video.dataset.clip !== clip.id) {
        video.dataset.clip = clip.id;
        video.src = fileUrl(clip.file);
        video.addEventListener('loadedmetadata', go, { once: true });
      } else go();
    };
    // Umístění efektu: po kliknutí na terčík se klikne do náhledu, kam efekt patří.
    let placing: { cut: AiCut; k: number } | null = null;
    stage.addEventListener('click', (e: MouseEvent) => {
      if (!placing) return toggle();
      const target = placing;
      placing = null;
      stage.classList.remove('placing');
      const sc = target.cut.scene?.[target.k];
      if (!sc) return;
      const rect = contentRect();
      const box = stage.getBoundingClientRect();
      sc.x = Math.round(Math.max(0, Math.min(1, (e.clientX - box.left - rect.x) / rect.w)) * 100) / 100;
      sc.y = Math.round(Math.max(0, Math.min(1, (e.clientY - box.top - rect.y) / rect.h)) * 100) / 100;
      const index = r.plan.cuts.indexOf(target.cut);
      drawCuts();
      showAt(index, target.cut.start + sc.at, target.k);
    });

    // ---- titulky uvnitř střihu: oprava textu, smazání řádku (ukládá se ke klipu) ----
    const saveTimers = new Map<string, number>();
    const saveDoc = (clipId: string) => {
      window.clearTimeout(saveTimers.get(clipId));
      saveTimers.set(
        clipId,
        window.setTimeout(() => {
          const doc = docs.get(clipId);
          if (doc && api.subs) void api.subs.save(clipId, doc).catch(() => undefined);
        }, 350)
      );
    };
    const linesIn = (cut: AiCut) => (docs.get(cut.clip)?.lines ?? []).filter((l) => l.text.trim() !== '' && l.t1 > cut.start && l.t0 < cut.end);
    const subsEditor = (cut: AiCut, redraw: () => void): HTMLElement => {
      const doc = docs.get(cut.clip)!;
      const rows = linesIn(cut).map((line) => {
        const speaker = doc.speakers.find((sp) => sp.id === line.speaker);
        const input = h('input', { type: 'text', class: 'ai-sub-text', value: line.text, maxlength: String(SUB_MAX_TEXT), spellcheck: 'false' }) as HTMLInputElement;
        input.addEventListener('input', () => {
          line.text = input.value;
          subsLayer.dataset.key = '';
          saveDoc(cut.clip);
        });
        return h('div', { class: 'ai-sub-row' },
          h('span', { class: 'faint ai-sub-time' }, formatDuration(Math.max(0, line.t0 - cut.start))),
          h('span', { class: 'ai-sub-who', style: `color:${speaker?.color ?? '#ffffff'}`, title: speaker?.name ?? '' }, line.fx ? '♪' : speaker?.name || '•'),
          input,
          h('button', { class: 'small quiet ai-sub-del', title: t('aiSubDelete'), 'aria-label': t('aiSubDelete'), onclick: () => { doc.lines = doc.lines.filter((l) => l !== line); subsLayer.dataset.key = ''; saveDoc(cut.clip); redraw(); } }, icon('close', 12))
        );
      });
      return h('div', { class: 'ai-subs-edit' }, ...(rows.length > 0 ? rows : [h('div', { class: 'hint', style: 'margin:0' }, t('aiCutSubsNone'))]));
    };

    // ---- efekty střihu (rychlost, přiblížení, filtr, přechod, otřes, nápis) ----
    const filterName = (f: AiFilter) => t(`aiFilter_${f}` as Key);
    const transName = (v: string) => t((v === 'fade' ? 'aiTransFade' : v === 'flash' ? 'aiTransFlash' : `aiTrans_${v}`) as Key);
    const fxSummary = (cut: AiCut): string => {
      const fx = sanitizeCutFx(cut);
      const parts: string[] = [];
      if (fx.speed) parts.push(`${fx.speed}×`);
      if (fx.zoom) parts.push(`${t('aiFxZoom')} ${fx.zoom}×${fx.push ? '↗' : ''}`);
      if (fx.filter) parts.push(filterName(fx.filter));
      if (fx.card) parts.push(`▮ ${fx.card.text || t('aiFxCard')}`);
      if (fx.transition) parts.push(transName(fx.transition));
      if (fx.shake) parts.push(t('aiFxShake'));
      if (fx.text) parts.push(`„${fx.text}“`);
      if (fx.sfx) parts.push(`♪ ${t(`aiSfx_${fx.sfx}` as Key)}`);
      if (fx.scene?.length) parts.push(t('aiFxSceneCount', { count: fx.scene.length }));
      if (fx.freeze) parts.push(t('aiFxFreeze'));
      if (fx.hits) parts.push(`${t('aiFxHits')} ${fx.hits.length}×`);
      if (fx.ramp) parts.push(t('aiFxRamp'));
      if (fx.detail) parts.push(t('aiFxDetail'));
      if (fx.insert) parts.push(`▣ ${fx.insert.name}`);
      return parts.length > 0 ? parts.join(' · ') : t('aiFxNone');
    };
    const setFx = (cut: AiCut, patch: Partial<AiCutFx>) => {
      remember();
      const next = sanitizeCutFx({ ...sanitizeCutFx(cut), ...patch });
      for (const k of AI_FX_KEYS) delete (cut as Partial<AiCutFx>)[k];
      Object.assign(cut, next);
    };
    const fxEditor = (cut: AiCut, redraw: () => void): HTMLElement => {
      const fx = sanitizeCutFx(cut);
      const flag = (key: 'blur' | 'bars' | 'pulse', label: string) => {
        const input = h('input', { type: 'checkbox', class: `ai-fx-${key}` }) as HTMLInputElement;
        input.checked = fx[key] === true;
        input.addEventListener('change', () => { setFx(cut, { [key]: input.checked || undefined }); if (playing) stop(); redraw(); });
        return h('label', { class: 'check ai-fx-check' }, input, label);
      };
      const select = (cls: string, options: [string, string][], value: string, onChange: (v: string) => void) => {
        const el = h('select', { class: cls }) as HTMLSelectElement;
        for (const [v, label] of options) el.append(h('option', { value: v }, label));
        el.value = value;
        el.addEventListener('change', () => {
          onChange(el.value);
          if (playing) stop();
          refreshTotal();
          redraw();
        });
        return el;
      };
      const field = (label: string, control: HTMLElement) => h('label', { class: 'ai-fx-field' }, h('span', { class: 'faint' }, label), control);
      const push = h('input', { type: 'checkbox', class: 'ai-fx-push', disabled: !fx.zoom }) as HTMLInputElement;
      push.checked = !!fx.push;
      push.addEventListener('change', () => { setFx(cut, { push: push.checked }); redraw(); });
      const shake = h('input', { type: 'checkbox', class: 'ai-fx-shake' }) as HTMLInputElement;
      shake.checked = !!fx.shake;
      shake.addEventListener('change', () => { setFx(cut, { shake: shake.checked }); redraw(); });
      // Kam přiblížit má smysl jen s přiblížením.
      const focusSel = select('ai-fx-focus', AI_FOCUS.map((v) => [v, t(`aiFocus_${v}` as Key)]), fx.focus ?? 'center', (v) => setFx(cut, { focus: v as AiCutFx['focus'] }));
      focusSel.disabled = !fx.zoom;
      const text = h('input', { type: 'text', class: 'ai-fx-text', value: fx.text ?? '', maxlength: String(AI_TEXT_MAX), placeholder: t('aiFxTextPlaceholder'), spellcheck: 'false' }) as HTMLInputElement;
      text.addEventListener('change', () => { setFx(cut, { text: text.value }); redraw(); });
      const wordsText = h('input', { type: 'text', class: 'ai-fx-words', value: fx.words?.list.map((w) => w.text).join(' ') ?? '', maxlength: '400', placeholder: t('aiFxWordsPlaceholder'), title: t('aiFxWordsHint') }) as HTMLInputElement;
      wordsText.addEventListener('change', () => { setFx(cut, { words: retextWords(fx.words, wordsText.value, cut.end - cut.start) }); redraw(); });
      // Černá obrazovka s nápisem před střihem (kapitola): text + jak dlouho.
      const cardText = h('input', { type: 'text', class: 'ai-fx-card', value: fx.card?.text ?? '', maxlength: String(AI_CARD_TEXT_MAX), placeholder: t('aiFxCardPlaceholder'), spellcheck: 'false' }) as HTMLInputElement;
      const cardDur = h('input', { type: 'number', class: 'ai-fx-card-dur', value: String(fx.card?.dur ?? 0), min: '0', max: '4', step: '0.1', title: t('aiFxCardDur') }) as HTMLInputElement;
      const saveCard = (fromText: boolean) => {
        const dur = Math.max(0, Math.min(4, Number(cardDur.value) || 0));
        const text = cardText.value.trim();
        setFx(cut, { card: dur > 0 || (fromText && text) ? { text, dur: dur > 0 ? dur : 1.6 } : undefined });
        if (playing) stop();
        refreshTotal();
        redraw();
      };
      cardText.addEventListener('change', () => saveCard(true));
      cardDur.addEventListener('change', () => saveCard(false));
      return h('div', { class: 'ai-fx-edit' },
        field(t('aiFxSpeed'), select('ai-fx-speed', AI_SPEEDS.map((v) => [String(v), `${v}×`]), String(fx.speed ?? 1), (v) => setFx(cut, { speed: Number(v) }))),
        field(t('aiFxZoom'), select('ai-fx-zoom', [['1', t('aiFxOff')], ...[...new Set([1.15, 1.3, 1.5, ...(fx.zoom ? [fx.zoom] : [])])].sort((a, b) => a - b).map((v) => [String(v), `${v}×`] as [string, string])], String(fx.zoom ?? 1), (v) => setFx(cut, { zoom: Number(v) }))),
        field(t('aiFxFocus'), focusSel),
        h('label', { class: 'check ai-fx-check' }, push, t('aiFxPush')),
        field(t('aiFxFilter'), select('ai-fx-filter', [['', t('aiFxOff')], ...AI_FILTERS.map((v) => [v, filterName(v)] as [string, string])], fx.filter ?? '', (v) => setFx(cut, { filter: (v || undefined) as AiFilter | undefined }))),
        field(t('aiFxTransition'), select('ai-fx-transition', [['', t('aiFxOff')], ...AI_TRANSITIONS.map((v) => [v, transName(v)] as [string, string])], fx.transition ?? '', (v) => setFx(cut, { transition: (v || undefined) as AiCutFx['transition'] }))),
        h('label', { class: 'check ai-fx-check' }, shake, t('aiFxShake')),
        flag('blur', t('aiFxBlur')),
        flag('bars', t('aiFxBars')),
        ...(r.plan.music ? [flag('pulse', t('aiFxPulse'))] : []),
        field(t('aiFxText'), text),
        ...(fx.text ? [field(t('aiFxTextStyle'), select('ai-fx-text-style', [['title', t('aiFxTextTitle')], ['impact', t('aiFxTextImpact')]], fx.textStyle ?? 'title', (v) => setFx(cut, { textStyle: v === 'impact' ? 'impact' : undefined })))] : []),
        field(t('aiFxWords'), wordsText),
        ...(fx.words ? [field(t('aiFxWordsStyle'), select('ai-fx-words-style', [['big', t('aiFxWordsBig')], ['quote', t('aiFxWordsQuote')]], fx.words.style, (v) => setFx(cut, { words: { ...fx.words!, style: v === 'quote' ? 'quote' : 'big' } })))] : []),
        h('label', { class: 'ai-fx-field ai-fx-card-field' }, h('span', { class: 'faint' }, t('aiFxCard')), h('span', { class: 'row', style: 'gap:4px;align-items:center' }, cardText, cardDur, h('span', { class: 'faint' }, 's'))),
        ...(simple() ? [] : [moreFx(cut, redraw)])
      );
    };
    /** Zvuk, zastavený snímek a efekty ve scéně (0.26.0) - pod základními efekty střihu. */
    const moreFx = (cut: AiCut, redraw: () => void): HTMLElement => {
      const fx = sanitizeCutFx(cut);
      const length = Math.max(0.1, cut.end - cut.start);
      const numberInput = (cls: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void) => {
        const input = h('input', { type: 'number', class: cls, value: String(value), min: String(min), max: String(max), step: String(step) }) as HTMLInputElement;
        input.addEventListener('change', () => {
          const v = Math.max(min, Math.min(max, Number(input.value) || 0));
          onChange(Math.round(v * 100) / 100);
          if (playing) stop();
          refreshTotal();
          redraw();
        });
        return input;
      };
      const field = (label: string, ...controls: HTMLElement[]) => h('label', { class: 'ai-fx-field' }, h('span', { class: 'faint' }, label), h('span', { class: 'row', style: 'gap:4px;align-items:center' }, ...controls));
      // Zvuk.
      const sfx = h('select', { class: 'ai-fx-sfx' }) as HTMLSelectElement;
      sfx.append(h('option', { value: '' }, t('aiFxOff')), ...AI_SFX.map((k) => h('option', { value: k }, t(`aiSfx_${k}` as Key))));
      sfx.value = fx.sfx ?? '';
      sfx.addEventListener('change', () => { setFx(cut, { sfx: (sfx.value || undefined) as AiSfx | undefined }); redraw(); });
      const sound = field(t('aiFxSound'), sfx, ...(fx.sfx ? [numberInput('ai-fx-sfx-at', fx.sfxAt ?? 0, 0, length, 0.1, (v) => setFx(cut, { sfxAt: v })), h('span', { class: 'faint' }, 's')] : []));
      // Zastavený snímek.
      const freezeOn = h('input', { type: 'checkbox', class: 'ai-fx-freeze' }) as HTMLInputElement;
      freezeOn.checked = !!fx.freeze;
      freezeOn.addEventListener('change', () => { setFx(cut, { freeze: freezeOn.checked ? { at: Math.round(Math.min(length - 0.2, length / 2) * 100) / 100, dur: 1.2 } : undefined }); refreshTotal(); redraw(); });
      const freezeRow = h('div', { class: 'ai-fx-row' }, h('label', { class: 'check ai-fx-check' }, freezeOn, t('aiFxFreeze')));
      if (fx.freeze) {
        const f = fx.freeze;
        const draw = h('input', { type: 'text', class: 'ai-fx-draw', value: f.draw ?? '', maxlength: String(AI_DRAW_MAX), placeholder: t('aiFxDrawPlaceholder'), spellcheck: 'false' }) as HTMLInputElement;
        draw.addEventListener('change', () => { setFx(cut, { freeze: { ...f, draw: draw.value } }); redraw(); });
        freezeRow.append(
          field(t('aiFxAt'), numberInput('ai-fx-freeze-at', f.at, 0, length, 0.1, (v) => setFx(cut, { freeze: { ...f, at: v } })), h('span', { class: 'faint' }, 's')),
          field(t('aiFxFor'), numberInput('ai-fx-freeze-dur', f.dur, 0.5, 3, 0.1, (v) => setFx(cut, { freeze: { ...f, dur: v } })), h('span', { class: 'faint' }, 's')),
          h('label', { class: 'ai-fx-field grow' }, h('span', { class: 'faint' }, t('aiFxDraw')), draw)
        );
      }
      // Efekty ve scéně.
      const scene = fx.scene ?? [];
      const saveScene = (next: AiSceneFx[]) => setFx(cut, { scene: next.length > 0 ? next : undefined });
      const sceneRows = scene.map((sc, k) => {
        const update = (patch: Partial<AiSceneFx>) => {
          saveScene(scene.map((x, j) => (j === k ? { ...x, ...patch } : x)));
          if (playing) stop();
          redraw();
        };
        const kind = h('select', { class: 'ai-scene-kind' }) as HTMLSelectElement;
        kind.append(...AI_SCENE_KINDS.map((v) => h('option', { value: v }, t(`aiScene_${v}` as Key))));
        kind.value = sc.kind;
        kind.addEventListener('change', () => update({ kind: kind.value as AiSceneKind, ...(kind.value === 'emoji' && !sc.emoji ? { emoji: AI_EMOJI[0] } : {}), ...(kind.value === 'burst' && !sc.text ? { text: 'BOOM!' } : {}) }));
        const extra: HTMLElement[] = [];
        if (sc.kind === 'emoji') {
          const emoji = h('select', { class: 'ai-scene-emoji' }) as HTMLSelectElement;
          emoji.append(...AI_EMOJI.map((v) => h('option', { value: v }, v)));
          emoji.value = sc.emoji ?? AI_EMOJI[0];
          emoji.addEventListener('change', () => update({ emoji: emoji.value }));
          extra.push(emoji);
        }
        if (sc.kind === 'burst') {
          const text = h('input', { type: 'text', class: 'ai-scene-text', value: sc.text ?? '', maxlength: String(AI_BURST_TEXT_MAX), spellcheck: 'false' }) as HTMLInputElement;
          text.addEventListener('change', () => update({ text: text.value }));
          extra.push(text);
        }
        if (sc.kind !== 'lines') {
          const size = h('select', { class: 'ai-scene-size', title: t('aiSceneSize') }) as HTMLSelectElement;
          const sizes: [string, string][] = [['0.12', 'S'], ['0.18', 'M'], ['0.28', 'L']];
          if (!sizes.some(([v]) => Number(v) === sc.size)) sizes.push([String(sc.size), `${Math.round(sc.size * 100)} %`]);
          size.append(...sizes.map(([v, l]) => h('option', { value: v }, l)));
          size.value = sizes.find(([v]) => Number(v) === sc.size)?.[0] ?? '0.18';
          size.addEventListener('change', () => update({ size: Number(size.value) }));
          extra.push(size, h('button', { class: 'small quiet ai-scene-place', title: t('aiScenePlace'), 'aria-label': t('aiScenePlace'), onclick: () => { placing = { cut, k }; stage.classList.add('placing'); showAt(r.plan.cuts.indexOf(cut), cut.start + sc.at, k); } }, icon('target', 12)));
        }
        const at = h('input', { type: 'number', class: 'ai-scene-at', value: String(sc.at), min: '0', max: String(length), step: '0.1', title: t('aiFxAt') }) as HTMLInputElement;
        at.addEventListener('change', () => update({ at: Math.max(0, Math.min(length, Number(at.value) || 0)) }));
        return h('div', { class: 'ai-scene-row' },
          kind, ...extra,
          h('span', { class: 'faint' }, t('aiFxAt')), at, h('span', { class: 'faint' }, 's'),
          h('button', { class: 'small quiet ai-scene-del', title: t('aiSceneRemove'), 'aria-label': t('aiSceneRemove'), onclick: () => { saveScene(scene.filter((_, j) => j !== k)); redraw(); } }, icon('close', 11))
        );
      });
      const add = h('button', { class: 'small quiet ai-scene-add', disabled: scene.length >= AI_SCENE_MAX, onclick: () => { saveScene([...scene, { kind: 'emoji', emoji: AI_EMOJI[0], x: 0.5, y: 0.4, size: 0.18, at: Math.round(Math.min(length / 2, 1) * 10) / 10, dur: 1.2 }]); redraw(); } }, icon('plus', 11), t('aiSceneAdd'));
      return h('div', { class: 'ai-fx-more' },
        sound,
        freezeRow,
        h('div', { class: 'ai-scene-list' }, h('span', { class: 'faint' }, t('aiScene')), ...sceneRows, add)
      );
    };
    const openFx = new Set<AiCut>();
    // ---- časová osa ----
    const undoStack: string[] = [];
    const redoStack: string[] = [];
    const remember = () => {
      const now = JSON.stringify(r.plan.cuts);
      if (undoStack[undoStack.length - 1] === now) return;
      undoStack.push(now);
      if (undoStack.length > 60) undoStack.shift();
      redoStack.length = 0;
    };
    const travel = (from: string[], to: string[]) => {
      const state = from.pop();
      if (!state) return;
      to.push(JSON.stringify(r.plan.cuts));
      stop();
      r.plan.cuts.splice(0, r.plan.cuts.length, ...(JSON.parse(state) as AiCut[]));
      drawCuts();
    };
    const hitName = (k: AiHitKind) => t(`aiHit_${k}` as Key);
    const chipLabel = (cut: AiCut, chip: FxChip): { icon: IconName; text: string } => {
      const fx = sanitizeCutFx(cut);
      switch (chip.type) {
        case 'hit': return { icon: ({ punch: 'expand', flash: 'bolt', shake: 'broadcast', rgb: 'pip', slam: 'target' } as const)[fx.hits![chip.index].kind], text: hitName(fx.hits![chip.index].kind) };
        case 'ramp': return { icon: 'timer', text: t('aiFxRamp') };
        case 'sfx': return { icon: 'music', text: t(`aiSfx_${fx.sfx}` as Key) };
        case 'scene': return { icon: 'starFilled', text: t(`aiScene_${fx.scene![chip.index].kind}` as Key) };
        case 'freeze': return { icon: 'pause', text: t('aiFxFreeze') };
        case 'detail': return { icon: 'search', text: t('aiFxDetail') };
        case 'insert': return { icon: 'image', text: fx.insert!.name };
        case 'word': return { icon: 'chat', text: fx.words!.list[chip.index].text };
        default: return { icon: 'pencil', text: fx.text ?? '' };
      }
    };
    const clock = h('span', { class: 'ai-clock' });
    const timeline = createTimeline({
      time: (out, total) => { clock.textContent = `${formatTime(out)} / ${formatTime(total)}`; },
      speech: (id) => (docs.get(id)?.lines ?? []).filter((l) => !l.fx && l.text.trim() !== ''),
      t,
      plan: () => r.plan,
      clip: (id) => { const c = clipOf(id); return { title: titles.get(id)?.title ?? '', durationSeconds: titles.get(id)?.durationSeconds ?? c?.durationSeconds ?? 0, thumb: c?.thumb ? fileUrl(c.thumb) : null }; },
      chipLabel,
      transitionLabel: (cut) => (cut.transition ? transName(cut.transition) : ''),
      music: () => (r.plan.music ? { name: r.plan.music.name, beats: beatInfo?.beats ?? [], drop: beatInfo?.drop ?? null } : null),
      before: remember,
      changed: () => { stop(); drawCuts(); },
      select: () => drawInspector(),
      seek: (index, at) => { showAt(index, at, -1); cue = { index, at }; },
    });
    if (r.plan.music) void api.musicInfo?.(r.plan.music).then((i) => { if (!closed && i) { beatInfo = i; timeline.draw(); } }, () => undefined);
    /** Kam v klipu patří nový efekt: na ukazatel, když stojí ve vybraném střihu, jinak doprostřed. */
    const markAt = (cut: AiCut): number => {
      const at = cue && r.plan.cuts[cue.index] === cut ? cue.at - cut.start : (cut.end - cut.start) / 2;
      return Math.round(Math.max(0, Math.min(cut.end - cut.start - 0.1, at)) * 100) / 100;
    };
    const edit = (cut: AiCut, patch: Partial<AiCutFx>) => { remember(); setFx(cut, patch); stop(); drawCuts(); };
    const addInsert = async (cut: AiCut, at: number, dur: number, make: () => Promise<{ file: string; name: string } | null | undefined>) => {
      stage.classList.add('busy');
      error = '';
      try {
        const f = await make();
        if (f && !closed) edit(cut, { insert: { ...f, at, dur, fit: 'full' } });
        return !!f;
      } catch (e) {
        error = /insert-bad/.test(String((e as Error)?.message)) ? t('aiInsertBad') : /insert-failed/.test(String((e as Error)?.message)) ? t('aiInsertFailed') : failText(e);
        render();
        return false;
      } finally {
        stage.classList.remove('busy');
      }
    };
    const ADD: Record<string, (cut: AiCut, at: number) => void> = {
      ...Object.fromEntries((['punch', 'slam', 'flash', 'shake', 'rgb'] as AiHitKind[]).map((kind) => [kind, (cut: AiCut, at: number) => edit(cut, { hits: [...(cut.hits ?? []), { at, kind }].slice(-AI_HITS_MAX) })])),
      ramp: (cut, at) => edit(cut, { speed: undefined, freeze: undefined, ramp: { at, slow: 0.45 } }),
      freeze: (cut, at) => edit(cut, { ramp: undefined, freeze: { at, dur: 1 } }),
      sfx: (cut, at) => edit(cut, { sfx: cut.sfx ?? 'boom', sfxAt: at }),
      detail: (cut, at) => edit(cut, { detail: { x: 0.85, y: 0.1, w: 0.28, at, dur: 1.2 } }),
      emoji: (cut, at) => edit(cut, { scene: [...(cut.scene ?? []), { kind: 'emoji' as const, emoji: AI_EMOJI[0], x: 0.5, y: 0.4, size: 0.18, at, dur: 1.2 }].slice(-AI_SCENE_MAX) }),
      text: (cut) => edit(cut, { text: cut.text || t('aiFxTextNew'), textStyle: 'impact' }),
      insert: (cut, at) => void addInsert(cut, at, 1.2, () => api.pickInsert?.('image') ?? Promise.resolve(null)),
    };
    const addNames: Record<string, string> = { punch: hitName('punch'), slam: hitName('slam'), flash: hitName('flash'), shake: hitName('shake'), rgb: hitName('rgb'), ramp: t('aiFxRamp'), freeze: t('aiFxFreeze'), sfx: t('aiFxSound'), detail: t('aiFxDetail'), emoji: 'Emoji', text: t('aiFxText'), insert: t('aiFxInsert') };
    const addSelect = h('select', { class: 'ai-tl-add', 'aria-label': t('aiTlAdd') }, h('option', { value: '' }, `+ ${t('aiTlAdd')}`), ...Object.keys(ADD).filter((k) => k !== 'insert' || !!api.pickInsert).map((k) => h('option', { value: k }, addNames[k]))) as HTMLSelectElement;
    addSelect.addEventListener('change', () => {
      const cut = r.plan.cuts[timeline.selected().cut];
      const kind = addSelect.value;
      addSelect.value = '';
      if (cut && ADD[kind]) ADD[kind](cut, markAt(cut));
      timeline.el.focus({ preventScroll: true });
    });
    const split = () => {
      const i = cue?.index ?? timeline.selected().cut;
      const cut = r.plan.cuts[i];
      const halves = cut && splitCut(cut, cue ? cue.at - cut.start : (cut.end - cut.start) / 2);
      if (!halves) return;
      remember();
      stop();
      r.plan.cuts.splice(i, 1, ...halves);
      timeline.choose(i + 1, null);
      drawCuts();
    };
    const removeSelected = () => {
      const sel = timeline.selected();
      const cut = r.plan.cuts[sel.cut];
      const chip = cut && sel.chip ? fxChips(cut).find((c) => c.key === sel.chip) : undefined;
      if (chip) {
        timeline.choose(sel.cut, null);
        return edit(cut, patchChip(cut, chip, null));
      }
      if (!cut || r.plan.cuts.length <= 1) return;
      remember();
      stop();
      r.plan.cuts.splice(sel.cut, 1);
      cue = null;
      drawCuts();
    };
    const tool = (cls: string, label: string, onclick: () => void, ...body: (Node | string)[]) => h('button', { class: `small quiet ${cls}`, title: label, 'aria-label': label, onclick }, ...body);
    const toolbar = h('div', { class: 'row ai-tl-bar', style: 'gap:6px;align-items:center;flex-wrap:wrap' },
      h('div', { class: 'ai-transport' }, tool('ai-prev-cut', t('aiPrevCut'), () => step(-1), icon('chevronLeft', 14)), playAll, tool('ai-next-cut', t('aiNextCut'), () => step(1), icon('chevronRight', 14)), clock),
      tool('ai-tl-split', t('aiTlSplit'), split, icon('scissors', 12), t('aiTlSplitShort')),
      tool('ai-tl-del', t('aiTlDelete'), removeSelected, icon('trash', 12)),
      addSelect, compare.button(t('compareButton')),
      h('span', { class: 'grow' }),
      tool('ai-tl-undo', t('aiTlUndo'), () => travel(undoStack, redoStack), icon('undo', 12)),
      tool('ai-tl-redo', t('aiTlRedo'), () => travel(redoStack, undoStack), h('span', { style: 'display:inline-flex;transform:scaleX(-1)' }, icon('undo', 12))),
      tool('ai-tl-out', t('aiTlZoomOut'), () => timeline.zoom(0.67), '−'),
      tool('ai-tl-in', t('aiTlZoomIn'), () => timeline.zoom(1.5), '+')
    );
    // Klávesy střižny (jen když se zrovna nepíše do pole): mezerník, S, Delete, Ctrl+Z / Ctrl+Y.
    box.onkeydown = (e: KeyboardEvent) => {
      if (state !== 'plan' || (e.target as HTMLElement).closest('input, textarea, select')) return;
      const key = e.key.toLowerCase();
      const run = key === ' ' && !(e.target as HTMLElement).closest('button, summary') ? toggle : e.ctrlKey && key === 'z' ? () => travel(undoStack, redoStack) : e.ctrlKey && key === 'y' ? () => travel(redoStack, undoStack) : e.ctrlKey || e.altKey || e.metaKey ? null : key === 's' ? split : key === 'delete' || key === 'backspace' ? removeSelected : null;
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    };
    // Pod osou: nastavení vybraného bločku, jinak efekty vybraného střihu.
    const inspector = h('div', { class: 'ai-inspector' });
    const clamp0 = (n: number) => Math.max(0, n);
    const openMore = new Set<'colors' | 'camera'>();
    /** Krátké video má vlastní název (poznámka střihu). */
    const shortTitle = (cut: AiCut) => {
      const input = h('input', { type: 'text', class: 'ai-short-title', maxlength: '100', value: cut.note, placeholder: t('aiTitle') }) as HTMLInputElement;
      input.addEventListener('change', () => { cut.note = input.value.trim(); });
      return h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiShortTitle')), input);
    };
    const drawInspector = () => {
      clear(inspector);
      const sel = timeline.selected();
      const cut = r.plan.cuts[sel.cut];
      if (!cut) return;
      const chip = sel.chip ? fxChips(cut).find((c) => c.key === sel.chip) : undefined;
      const head = (label: string) => h('div', { class: 'ai-inspector-head' }, h('b', {}, label), h('span', { class: 'grow' }), ...(chip ? [tool('ai-chip-del', t('aiTlDelete'), removeSelected, icon('trash', 12))] : []));
      if (!chip) {
        inspector.append(head(`${sel.cut + 1}. ${titles.get(cut.clip)?.title ?? ''}`), ...(shorts ? [shortTitle(cut)] : []), fxEditor(cut, drawCuts));
        // Barvy a kamera: náhled hned při tažení, do plánu (a kroku zpět) až po puštění.
        const live = (patch: Partial<AiCutFx>, done: boolean) => {
          if (done) setFx(cut, patch);
          applyFx({ ...cut, ...patch });
          video.style.transform = cameraCss((patch.keys ?? cut.keys) as AiCut['keys'], clamp0(video.currentTime - cut.start), contentRect()) || video.style.transform;
          if (done) timeline.draw();
        };
        const more = (label: string, ic: 'palette' | 'expand', on: boolean, name: 'colors' | 'camera', ...body: HTMLElement[]) => {
          const el = h('details', { class: `trim-more trim-more-${ic}`, open: openMore.has(name) || undefined }, h('summary', {}, icon(ic, 13), label, on ? h('i', { class: 'trim-more-dot' }) : null), ...body) as HTMLDetailsElement;
          el.addEventListener('toggle', () => (el.open ? openMore.add(name) : openMore.delete(name)));
          return el;
        };
        camera = cameraControls(t, cut.keys, () => clamp0(Math.min(cut.end, video.currentTime) - cut.start), (at) => { stop(); video.currentTime = cut.start + at; }, (keys, done) => { if (playing) stop(); live({ keys: keys ?? undefined }, done); }, (s) => `${s.toFixed(1)} s`);
        inspector.append(
          more(t('gradeTitle'), 'palette', !!cut.grade, 'colors', gradeControls(t, cut.grade, (g, done) => live({ grade: g ?? undefined }, done))),
          more(t('cameraTitle'), 'expand', !!cut.keys, 'camera', h('p', { class: 'hint', style: 'margin:0' }, t('cameraHint')), camera.el)
        );
        return;
      }
      const fx = sanitizeCutFx(cut);
      const range = (label: string, value: number, min: number, max: number, step: number, unit: string, set: (v: number) => Partial<AiCutFx>) => {
        const out = h('span', { class: 'faint' }, `${value}${unit}`);
        const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), 'aria-label': label }) as HTMLInputElement;
        input.addEventListener('input', () => { out.textContent = `${input.value}${unit}`; });
        input.addEventListener('change', () => edit(cut, set(Number(input.value))));
        return h('label', { class: 'ai-fx-field' }, h('span', { class: 'faint' }, label), h('span', { class: 'row', style: 'gap:6px;align-items:center' }, input, out));
      };
      const choice = (label: string, options: [string, string][], value: string, set: (v: string) => Partial<AiCutFx>) => {
        const el = h('select', {}, ...options.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
        el.value = value;
        el.addEventListener('change', () => edit(cut, set(el.value)));
        return h('label', { class: 'ai-fx-field' }, h('span', { class: 'faint' }, label), el);
      };
      const body: HTMLElement[] = [];
      if (chip.type === 'hit') body.push(choice(t('aiTlKind'), (['punch', 'slam', 'flash', 'shake', 'rgb'] as AiHitKind[]).map((k) => [k, hitName(k)]), fx.hits![chip.index].kind, (v) => ({ hits: fx.hits!.map((x, i) => (i === chip.index ? { ...x, kind: v as AiHitKind } : x)) })));
      if (chip.type === 'ramp') body.push(range(t('aiFxRampSlow'), fx.ramp!.slow, 0.3, 0.8, 0.05, '×', (v) => ({ ramp: { ...fx.ramp!, slow: v } })));
      if (chip.type === 'freeze') body.push(range(t('aiFxFor'), fx.freeze!.dur, 0.5, 3, 0.1, ' s', (v) => ({ freeze: { ...fx.freeze!, dur: v } })));
      if (chip.type === 'sfx') body.push(choice(t('aiFxSound'), AI_SFX.map((k) => [k, t(`aiSfx_${k}` as Key)]), fx.sfx!, (v) => ({ sfx: v as AiSfx })), tool('ai-sfx-listen', t('aiFxListen'), () => void api.sfxFile?.(fx.sfx!).then((f) => { if (f) void new Audio(fileUrl(f)).play(); }), icon('play', 12), t('aiFxListen')));
      if (chip.type === 'detail') body.push(...(['x', 'y'] as const).map((k) => range(t(k === 'x' ? 'aiFxDetailX' : 'aiFxDetailY'), Math.round(fx.detail![k] * 100), 0, 100, 1, ' %', (v) => ({ detail: { ...fx.detail!, [k]: v / 100 } }))), range(t('aiSceneSize'), Math.round(fx.detail!.w * 100), 10, 60, 1, ' %', (v) => ({ detail: { ...fx.detail!, w: v / 100 } })), range(t('aiFxFor'), fx.detail!.dur, 0.4, 4, 0.1, ' s', (v) => ({ detail: { ...fx.detail!, dur: v } })));
      if (chip.type === 'insert') body.push(choice(t('aiFxInsertFit'), [['full', t('aiFxInsertFull')], ['pop', t('aiFxInsertPop')]], fx.insert!.fit, (v) => ({ insert: { ...fx.insert!, fit: v === 'pop' ? 'pop' : 'full' } })), range(t('aiFxFor'), fx.insert!.dur, 0.3, 6, 0.1, ' s', (v) => ({ insert: { ...fx.insert!, dur: v } })));
      if (chip.type === 'word') {
        const input = h('input', { type: 'text', class: 'ai-fx-word', maxlength: String(AI_WORD_MAX), value: fx.words!.list[chip.index].text, 'aria-label': t('aiFxWords') }) as HTMLInputElement;
        input.addEventListener('change', () => edit(cut, { words: { ...fx.words!, list: fx.words!.list.map((x, i) => (i === chip.index ? { ...x, text: input.value } : x)) } }));
        body.push(input);
      }
      if (chip.type === 'text' || chip.type === 'scene') body.push(fxEditor(cut, drawCuts));
      inspector.append(head(chipLabel(cut, chip).text || t('aiFx')), h('div', { class: 'ai-fx-edit' }, ...body));
    };
    /** "Tohle mi chybí": co by video zlepšilo - hráč to dá, nechá vyrobit, nebo pustí. */
    const needsView = (): HTMLElement => {
      const wrap = h('div', { class: 'ai-needs' });
      const done = (n: AiNeed) => { r.plan.needs = (r.plan.needs ?? []).filter((x) => x !== n); if (!r.plan.needs.length) delete r.plan.needs; redraw(); };
      const redraw = () => {
        clear(wrap);
        const needs = r.plan.needs ?? [];
        wrap.classList.toggle('hidden', needs.length === 0);
        if (needs.length === 0) return;
        wrap.append(h('b', {}, t('aiNeedsTitle')));
        for (const n of needs) {
          const cut = r.plan.cuts[n.cut];
          const buttons: HTMLElement[] = [];
          if (n.kind === 'music') buttons.push(h('button', { class: 'small primary ai-need-music', onclick: () => void api.pickMusic?.().then((f) => { if (!f || closed) return; music = sanitizeAiMusic({ file: f.file, name: f.name, durationSeconds: f.durationSeconds }); void makePlan(true); }, (e) => { error = failText(e); render(); }) }, icon('upload', 12), t('aiNeedMusicPick')));
          else {
            if (api.pickInsert) buttons.push(h('button', { class: 'small primary ai-need-pick', onclick: () => void addInsert(cut, n.at, n.dur, () => api.pickInsert!(n.kind)).then((ok) => ok && done(n)) }, icon('upload', 12), t('aiNeedPick')));
            if (n.kind === 'image' && api.makeInsert && kine?.loggedIn) buttons.push(h('button', { class: 'small ai-need-make', title: t('aiNeedMakeHint'), onclick: () => void addInsert(cut, n.at, n.dur, () => api.makeInsert!({ clip: cut.clip, at: cut.start + n.at, prompt: n.draw || n.what })).then((ok) => ok && done(n)) }, icon('sparkle', 12), t('aiNeedMake')));
          }
          wrap.append(h('div', { class: 'ai-need' },
            h('div', { class: 'grow' }, h('div', {}, n.kind === 'music' ? n.what || t('aiNeedMusic') : `${n.what} · ${t('aiNeedCut', { n: n.cut + 1 })}`), ...(n.why ? [h('div', { class: 'faint' }, n.why)] : [])),
            ...buttons,
            h('button', { class: 'small quiet ai-need-skip', onclick: () => done(n) }, t('aiNeedSkip'))
          ));
        }
      };
      redraw();
      return wrap;
    };

    const drawCuts = () => {
      timeline.draw();
      drawInspector();
      loadSounds();
      clear(list);
      r.plan.cuts.forEach((cut: AiCut, i: number) => {
        const info = titles.get(cut.clip);
        const clip = clipOf(cut.clip);
        const max = info?.durationSeconds ?? cut.end;
        // Náhled: snímek ze začátku úseku přímo ze zdrojového klipu (adresa s časem - nic se nerenderuje).
        const thumbAt = () => Math.round((cut.start + Math.min(1, (cut.end - cut.start) / 3)) * 10) / 10;
        const thumb = clip
          ? (h('video', { class: 'ai-cut-thumb', preload: 'metadata', muted: 'true', playsinline: 'true', tabindex: '-1', src: `${fileUrl(clip.file)}#t=${thumbAt()}` }) as HTMLVideoElement)
          : null;
        if (thumb) thumb.muted = true;
        const num = (field: 'start' | 'end') => {
          const input = h('input', { type: 'number', class: `ai-${field}`, value: String(cut[field]), min: '0', max: String(max), step: '0.1' }) as HTMLInputElement;
          input.addEventListener('change', () => {
            let v = Math.max(0, Math.min(max, Number(input.value) || 0));
            if (field === 'start') v = Math.min(v, cut.end - AI_MIN_PLAN_CUT_SECONDS);
            else v = Math.max(v, cut.start + AI_MIN_PLAN_CUT_SECONDS);
            cut[field] = Math.round(v * 100) / 100;
            input.value = String(cut[field]);
            if (thumb && clip) thumb.src = `${fileUrl(clip.file)}#t=${thumbAt()}`;
            if (playing?.index === i) stop();
            refreshTotal();
            if (openSubs.has(cut)) drawCuts();
            else subsCount();
          });
          return input;
        };
        const move = (dir: -1 | 1) => {
          const j = i + dir;
          if (j < 0 || j >= r.plan.cuts.length) return;
          remember();
          stop();
          [r.plan.cuts[i], r.plan.cuts[j]] = [r.plan.cuts[j], r.plan.cuts[i]];
          drawCuts();
        };
        const hasDoc = withSubs && !!docs.get(cut.clip);
        const subsBtn = hasDoc ? (h('button', { class: `small quiet ai-cut-subs ${openSubs.has(cut) ? 'active' : ''}`, 'aria-expanded': String(openSubs.has(cut)), onclick: () => { if (openSubs.has(cut)) openSubs.delete(cut); else openSubs.add(cut); drawCuts(); } }) as HTMLButtonElement) : null;
        const subsCount = () => {
          if (subsBtn) subsBtn.textContent = t('aiCutSubs', { count: linesIn(cut).length });
        };
        subsCount();
        const fxBtn = h('button', { class: `small quiet ai-cut-fx ${openFx.has(cut) ? 'active' : ''} ${Object.keys(sanitizeCutFx(cut)).length > 0 ? 'has' : ''}`, 'aria-expanded': String(openFx.has(cut)), title: `${t('aiFx')}: ${fxSummary(cut)}`, onclick: () => { if (openFx.has(cut)) openFx.delete(cut); else openFx.add(cut); drawCuts(); } }, icon('sparkle', 11), fxSummary(cut));
        const row = h('div', { class: `ai-cut ${playing?.index === i ? 'playing' : ''}` },
          h('button', { class: 'ai-cut-play', title: t('aiPlayCut'), 'aria-label': t('aiPlayCut'), disabled: !clip, onclick: () => (playing?.index === i && !playing.all ? stop() : play(i)) }, ...(thumb ? [thumb] : []), h('span', { class: 'ai-cut-play-icon' }, icon('play', 14))),
          h('div', { class: 'ai-cut-main' },
            h('div', { class: 'ai-cut-head' },
              h('span', { class: 'ai-cut-n faint' }, String(i + 1)),
              h('span', { class: 'ai-cut-title', title: info?.title ?? '' }, info?.title ?? cut.clip),
              h('button', { class: 'small quiet', title: t('aiMoveUp'), 'aria-label': t('aiMoveUp'), disabled: i === 0, onclick: () => move(-1) }, '↑'),
              h('button', { class: 'small quiet', title: t('aiMoveDown'), 'aria-label': t('aiMoveDown'), disabled: i === r.plan.cuts.length - 1, onclick: () => move(1) }, '↓'),
              h('button', { class: 'small quiet ai-cut-del', title: t('aiCutRemove'), 'aria-label': t('aiCutRemove'), disabled: r.plan.cuts.length <= 1, onclick: () => { remember(); stop(); openSubs.delete(cut); r.plan.cuts.splice(i, 1); drawCuts(); } }, icon('close', 12))
            ),
            ...(cut.note ? [h('div', { class: 'faint ai-cut-note' }, cut.note)] : []),
            h('div', { class: 'ai-cut-times' }, num('start'), h('span', { class: 'faint' }, '–'), num('end'), h('span', { class: 'faint' }, 's'), h('span', { class: 'grow' }), ...(simple() ? [] : [fxBtn]), ...(subsBtn ? [subsBtn] : []))
          )
        );
        list.append(row);
        if (openFx.has(cut)) list.append(fxEditor(cut, drawCuts));
        if (hasDoc && openSubs.has(cut)) list.append(subsEditor(cut, drawCuts));
      });
      refreshTotal();
      setPlayAll();
    };
    drawCuts();
    window.setTimeout(() => { if (!closed && state === 'plan' && !playing && r.plan.cuts[0]) showAt(0, r.plan.cuts[0].start + 0.05, -1); }, 0);
    const local = r.plan.source === 'local';
    const replan = h('button', { class: 'small quiet ai-replan', title: local ? '' : t('aiReplanHint'), onclick: () => void makePlan() }, icon('sparkle', 12), t('aiReplan'));
    // Filtr pro celé video jedním výběrem (AI ho obvykle drží stejný; "různé" = každý střih jiný).
    const filters = new Set(r.plan.cuts.map((c) => sanitizeCutFx(c).filter ?? ''));
    const allFilter = h('select', { class: 'ai-all-filter', title: t('aiFxAllFilter') }) as HTMLSelectElement;
    allFilter.append(h('option', { value: '' }, t('aiFxOff')), ...AI_FILTERS.map((f) => h('option', { value: f }, filterName(f))));
    if (filters.size > 1) allFilter.append(h('option', { value: '*' }, t('aiFxMixed')));
    allFilter.value = filters.size > 1 ? '*' : [...filters][0] ?? '';
    allFilter.addEventListener('change', () => {
      if (allFilter.value === '*') return;
      for (const c of r.plan.cuts) setFx(c, { filter: (allFilter.value || undefined) as AiFilter | undefined });
      stop();
      drawCuts();
    });
    return [
      ...(resumed ? [h('div', { class: 'row ai-draft-banner', style: 'gap:8px;align-items:center' }, icon('sparkle', 14), h('span', { class: 'grow' }, t('aiDraftResumed')), h('button', { class: 'small quiet ai-draft-fresh', onclick: () => { saveDraft(); draftId = crypto.randomUUID(); resumed = false; replaced = null; result = null; planAi = null; stopPreview?.(); state = 'options'; render(); } }, t('aiDraftFresh')))] : []),
      h('div', { class: 'row ai-plan-bar', style: 'gap:10px;align-items:end;flex-wrap:wrap' },
        h('label', { class: 'ai-field ai-title-field' }, h('span', { class: 'faint' }, t('aiTitle')), title),
        total,
        h('span', { class: 'faint' }, r.plan.source === 'own' ? t('aiSourceOwn') : r.plan.source === 'kinePro' ? t('aiSourceKinePro') : r.plan.source === 'kine' ? t('aiSourceKine') : t('aiSourceLocal')),
        h('span', { class: 'grow' }),
        // Bez AI je nový návrh hned a zadarmo - délka se projeví rovnou; AI se zeptá až na tlačítko.
        ...(simple() ? [] : [h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('aiFxAllFilter')), allFilter)]),
        ...(r.plan.shorts ? [] : [targetControl(() => { if (local) void makePlan(); })]),
        ...(local ? [replan] : [])
      ),
      needsView(),
      h('div', { class: 'ai-editor' }, stage, inspector),
      toolbar,
      timeline.el,
      ...(local ? [] : [reviseControl(r)]),
      musicControl(true),
      h('details', { class: 'ai-list' }, h('summary', {}, t('aiTlList')), h('div', { class: 'hint', style: 'margin:0 0 6px' }, withSubs ? t('aiPlanHintSubs') : t('aiPlanHint')), list),
      // Verze zdarma: říct předem, že ve videu bude malý vodoznak.
      // AI: styl a přání hned u plánu - změnit zadání a nechat navrhnout znovu jde bez nastavení.
      // Úprava hotového plánu slovy: AI dostane současné střihy a jen to, co změnit (zbytek nechá).
      local ? h('div', { class: 'ai-ask' }, styleControl(true)) : askControl(replan),
      ...(keyStatus.watermark ? [h('div', { class: 'hint ai-watermark' }, t('aiWatermarkNote', { plan: t('planClips') }))] : []),
      ...(replaced ? [h('div', { class: 'hint ai-redo-note' }, t('aiRedoHint'))] : []),
      ...(error ? [h('div', { class: 'hint ai-error', style: 'color:var(--danger)' }, error)] : []),
      h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' },
        h('button', { class: 'small quiet ai-settings', onclick: () => { stopPreview?.(); state = 'options'; render(); } }, icon('sliders', 12), t('aiSettings')),
        h('button', { class: 'small quiet ai-save-close', title: t('aiDraftSaved'), onclick: close }, t(deps.drafts ? 'aiSaveClose' : 'cancel')),
        h('button', { class: 'small primary ai-render', onclick: () => void renderVideo() }, icon('film', 14), shorts && r.plan.cuts.length > 1 ? t('aiRenderShorts', { count: r.plan.cuts.length }) : t(replaced ? 'aiRenderAgain' : 'aiRender'))
      ),
    ];
  }

  function doneView(): HTMLElement[] {
    const r = result!;
    const tags = r.plan.hashtags.map((x) => `#${x}`).join(' ');
    const text = [r.plan.description, tags].filter(Boolean).join('\n\n');
    return [
      h('div', { class: 'ai-done' }, icon('check', 16), madeAll.length > 1 ? t('aiShortsDone', { count: madeAll.length }) : t('aiDone', { title: made?.title ?? '' })),
      ...(madeAll.length > 1
        ? [h('div', { class: 'ai-shorts-list' }, ...madeAll.map((c) => h('button', { class: 'small quiet ai-short-open', onclick: () => { close(); deps.onDone(c); } }, icon('play', 12), h('span', { class: 'grow' }, c.title), h('span', { class: 'faint' }, `${Math.round(c.durationSeconds)} s`))))]
        : []),
      ...(made?.aiProject?.drawFailed ? [h('div', { class: 'hint ai-draw-failed' }, t('aiDrawFailed', { count: made.aiProject.drawFailed }))] : []),
      ...(text
        ? [
            h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiDescription')), h('textarea', { class: 'ai-desc', rows: '4', readonly: 'readonly' }, text)),
            h('button', { class: 'small quiet ai-copy', onclick: () => void navigator.clipboard.writeText(text) }, icon('clipboard', 12), t('aiCopy')),
          ]
        : []),
      // Hodnocení: jen když má hráč zapnuté sdílení dat - jinak by ho appka neměla kam poslat.
      ...(kine?.state?.share && api.feedback ? [feedbackView()] : []),
      h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' },
        h('button', { class: 'small quiet', onclick: close }, t('close')),
        // Není to ono? Zpátky do plánu: střihy i titulky jdou upravit a video vyrobit znovu.
        ...(madeAll.length > 1 ? [] : [h('button', { class: 'small quiet ai-redo', title: t('aiRedoHint'), onclick: () => { replaced = made; state = 'plan'; void loadDocs().then(() => { if (!closed && state === 'plan') render(); }); render(); } }, icon('sliders', 12), t('aiRedo'))]),
        h('button', { class: 'small primary ai-open', onclick: () => { const clip = made; close(); if (clip) deps.onDone(clip); } }, icon('play', 14), t('aiOpen'))
      ),
    ];
  }

  function feedbackView(): HTMLElement {
    const el = h('div', { class: 'ai-feedback stack' });
    const draw = () => {
      clear(el);
      const thumb = (value: 1 | -1) =>
        h(
          'button',
          { class: `small ai-rate ${value === 1 ? 'ai-rate-up' : 'ai-rate-down'} ${rating === value ? 'active' : 'quiet'}`, 'aria-pressed': String(rating === value), title: t(value === 1 ? 'aiRateGood' : 'aiRateBad'), onclick: () => { rating = rating === value ? 0 : value; draw(); } },
          icon(value === 1 ? 'thumbUp' : 'thumbDown', 15),
          t(value === 1 ? 'aiRateGood' : 'aiRateBad')
        );
      el.append(h('div', { class: 'row', style: 'gap:8px;align-items:center;flex-wrap:wrap' }, h('span', { class: 'faint' }, t('aiRateTitle')), thumb(1), thumb(-1)));
      if (rating === -1) {
        const labels: Record<AiFeedbackReason, Key> = { moments: 'aiReasonMoments', long: 'aiReasonLong', short: 'aiReasonShort', cuts: 'aiReasonCuts', order: 'aiReasonOrder', subtitles: 'aiReasonSubtitles', other: 'aiReasonOther' };
        el.append(
          h(
            'div',
            { class: 'row ai-reasons', style: 'gap:6px;flex-wrap:wrap' },
            ...AI_FEEDBACK_REASONS.map((r) => h('button', { class: `small ai-reason ${reasons.has(r) ? 'active' : 'quiet'}`, 'aria-pressed': String(reasons.has(r)), onclick: () => { if (reasons.has(r)) reasons.delete(r); else reasons.add(r); draw(); } }, t(labels[r])))
          )
        );
      }
      el.append(h('p', { class: 'hint', style: 'margin:0' }, t('aiRateHint')));
    };
    draw();
    return el;
  }

  function render(): void {
    // Překreslení zakládá přehrávač náhledu znovu - ten starý se musí zastavit a pustit soubor.
    stopPreview?.();
    stopPreview = null;
    clear(box);
    box.classList.toggle('ai-wide', state === 'plan' || state === 'pick');
    box.append(h('div', { class: 'row ai-head', style: 'gap:8px;align-items:center' }, icon('sparkle', 16), h('b', {}, t('aiEdit')), h('span', { class: 'faint ai-head-count' }, t('aiClipCount', { count: ids.length })), h('span', { class: 'grow' }), planBadge(), h('button', { class: 'small quiet', 'aria-label': t('close'), disabled: state === 'rendering', onclick: close }, icon('close', 14))));
    if (state === 'pick') box.append(...pickView());
    else if (state === 'options') box.append(...optionsView());
    else if (state === 'plan') box.append(...planView());
    else if (state === 'done') box.append(...doneView());
    else if (state === 'needModels')
      box.append(
        h('div', { class: 'hint' }, t('aiNeedModels', { size: missingMb })),
        h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' },
          h('button', { class: 'small quiet', onclick: close }, t('cancel')),
          h('button', { class: 'small quiet ai-skip', onclick: () => void makePlan(true) }, t('aiWithoutSpeech')),
          h('button', { class: 'small primary ai-download', onclick: () => void downloadThenPlan() }, icon('download', 14), t('subsCreateDownload', { size: missingMb }))
        )
      );
    else
      box.append(
        h('div', { class: 'ai-working beam', role: 'status' },
          workDots(state === 'rendering' ? 'make' : work),
          h('div', { class: 'stack', style: 'gap:6px;min-width:0;flex:1' },
          h('span', { class: 'ai-work-text' }, state === 'rendering' ? t('aiRendering', { percent }) : workText), state === 'rendering' ? h('span', { class: 'subs-bar ai-bar' }, h('i', { style: `width:${percent}%` })) : null,
          // Co se právě vyrábí podle čeho: přání hráče, ať je vidět, že ho AI dostala.
          state === 'working' && deps.settings().aiInstructions ? h('span', { class: 'ai-work-wish' }, `„${deps.settings().aiInstructions.slice(0, 160)}“`) : null)),
        h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' }, backgroundButton(), ...(state === 'working' ? [h('button', { class: 'small quiet', onclick: close }, t('cancel'))] : []))
      );
  }

  // Rozpracovaný střih, nebo úprava hotového videa (plán uložený u něj) - bez klipů, které mezitím zmizely z knihovny.
  const draft = deps.draft;
  const project = draft?.plan ? { plan: draft.plan, planAi: draft.planAi } : draft ? null : deps.project?.aiProject;
  if (project) {
    const known = library().map((c) => ({ id: c.id, durationSeconds: c.durationSeconds }));
    const plan = sanitizeAiPlan(project.plan, known, project.plan.source);
    if (plan) {
      ids = [...new Set(plan.cuts.map((c) => c.clip))];
      result = { plan, clips: ids.map((id) => ({ id, title: clipOf(id)?.title ?? '', durationSeconds: clipOf(id)?.durationSeconds ?? 0 })) };
      planAi = project.planAi ? sanitizeAiPlan(project.planAi, known, project.planAi.source) : null;
      replaced = deps.project ?? null;
      savedPlan = JSON.stringify(plan);
      resumed = !!draft;
      music = plan.music ?? null;
      state = 'plan';
      if (plan.cuts.length < project.plan.cuts.length) error = t('aiProjectPartial');
      void loadDocs().then(() => { if (!closed && state === 'plan') render(); });
    } else {
      ids = [];
      state = deps.clips ? 'pick' : 'options';
      error = t('aiProjectMissing');
    }
  }
  if (draft && !draft.plan) {
    // Výběr byl uložený, ale návrh ještě nevznikl (došel kredit) - nastavení s nabídkou zkusit znovu.
    ids = draft.ids.filter((id) => clipOf(id));
    resumed = true;
    state = 'options';
  }
  document.body.append(overlay);
  render();
  // Plán (Zdarma / Plus / správce) do hlavičky hned - i když se ještě nic nenavrhuje.
  if (state !== 'working') void kineBox?.refresh();
  void api.keyStatus().then((k) => {
    keyStatus = k;
    if (state === 'options' || state === 'plan') render();
  });
  // S výběrem a bez tří teček se rovnou navrhuje; bez výběru okno nejdřív ukáže klipy.
  if (state === 'working') start();
  return close;
}
