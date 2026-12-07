/**
 * AI sestřih - okno: nastavení (kdo navrhuje střihy, délka, titulky), návrh plánu, jeho úprava
 * a vyrenderování. Plán navrhne appka sama (bez AI), vlastní AI hráče (dostane jen text - přepis
 * řeči s časy), nebo Kine AI na serveru Kine, která vidí i obraz (přepis a zmenšené snímky; jen
 * s potvrzeným věkem a buď se sdílením dat, nebo s Klipy Plus). Video se vždy stříhá v počítači.
 * Po hotovém videu jde sestřih ohodnotit - odešle se jen tomu, kdo má sdílení dat zapnuté.
 */
import type { Clip, Settings } from '../shared/types';
import type { Key } from '../shared/i18n';
import type { SpeechStatus } from '../shared/speech';
import { AI_FEEDBACK_REASONS, AI_TARGETS, planSeconds, type AiCut, type AiFeedback, type AiFeedbackReason, type AiPlan } from '../shared/aiEdit';
import { clear, errorText, h } from './ui';
import { icon } from './icons';
import { createKineAiBox, type KineAiApi, type KineAiInfo } from './kineAiPanel';

type T = (key: Key, vars?: Record<string, string | number>) => string;
type PlanResult = { plan: AiPlan; clips: { id: string; title: string; durationSeconds: number }[] };
type KeyStatus = { hasKey: boolean; canStore: boolean; watermark?: boolean };

export type AiEditApi = {
  plan: (ids: string[], opts: { skipSpeech?: boolean }) => Promise<PlanResult>;
  preview: (ids: string[]) => Promise<string>;
  render: (plan: AiPlan, opts: { subtitles: boolean; watermark?: Uint8Array | null }) => Promise<Clip>;
  /** Obrázek vodoznaku Kine (verze zdarma); null = hlavní proces vezme ikonu appky. */
  watermark?: () => Promise<Uint8Array | null>;
  keyStatus: () => Promise<KeyStatus>;
  setKey: (key: string | null) => Promise<KeyStatus>;
  onProgress: (cb: (p: { stage: 'speech' | 'frames' | 'ai'; index: number; total: number }) => void) => () => void;
  /** Kine AI a sdílení dat (stav, souhlas, smazání, zásady) - bez něj okno Kine AI nenabízí. */
  kine?: KineAiApi;
  /** Hodnocení a vzorek po hotovém sestřihu; hlavní proces ho pošle jen se zapnutým sdílením dat. */
  feedback?: (feedback: AiFeedback) => Promise<void>;
  onRenderProgress: (cb: (p: { id: string; percent: number }) => void) => () => void;
  speechStatus: () => Promise<SpeechStatus>;
  speechDownload: () => Promise<SpeechStatus>;
  onSpeechProgress: (cb: (p: { percent: number }) => void) => () => void;
  cancelSpeech: () => Promise<unknown>;
};

export function openAiEdit(deps: {
  t: T;
  ids: string[];
  settings: () => Settings;
  saveSettings: (patch: Partial<Settings>) => void;
  api: AiEditApi;
  /** Otevřít rovnou nastavení (tři tečky), ne návrh. */
  options?: boolean;
  /** Video je hotové a v knihovně (okno ještě ukazuje popis a hashtagy). */
  onMade?: (clip: Clip) => void;
  /** Hráč chce hotové video rovnou otevřít. */
  onDone: (clip: Clip) => void;
}): void {
  const { t, ids, api } = deps;
  let state: 'options' | 'working' | 'needModels' | 'plan' | 'rendering' | 'done' = deps.options ? 'options' : 'working';
  let result: PlanResult | null = null;
  let workText = '';
  let percent = 0;
  let error = '';
  let keyStatus: KeyStatus = { hasKey: false, canStore: true };
  let previewText = '';
  let made: Clip | null = null;
  let closed = false;
  let missingMb = 0;
  // Kine AI: co o ní appka ví (přihlášení, jestli běží, souhlas) a kartička se souhlasem.
  let kine: KineAiInfo | null = null;
  const kineBox = api.kine
    ? createKineAiBox({
        t,
        api: api.kine,
        onChange: (info) => {
          kine = info;
          if (state === 'options') syncKine();
        },
      })
    : null;
  // Plán tak, jak ho navrhla AI (než ho hráč upravil), a hodnocení výsledku.
  let planAi: AiPlan | null = null;
  let rating: -1 | 0 | 1 = 0;
  const reasons = new Set<AiFeedbackReason>();
  let feedbackSent = false;
  /** Tlačítko "Navrhnout střihy" a výběr poskytovatele podle stavu Kine AI - bez překreslení celého okna (kartička by ztratila rozepsaný stav). */
  function syncKine(): void {
    const option = box.querySelector('.ai-provider option[value="kine"]') as HTMLOptionElement | null;
    if (option) {
      option.disabled = !kine?.available;
      option.textContent = kine?.available ? t('aiProviderKineOn') : t('aiProviderKine');
    }
    const go = box.querySelector('.ai-go') as HTMLButtonElement | null;
    const select = box.querySelector('.ai-provider') as HTMLSelectElement | null;
    if (go && select) go.disabled = select.value === 'kine' && !kine?.state?.kineAi.allowed;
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
    if (state !== 'working') return;
    workText = p.stage === 'speech' ? t('aiWorkSpeech', { index: p.index, total: p.total }) : p.stage === 'frames' ? t('aiWorkFrames') : t('aiWorkAi');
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
    offProgress();
    offRender();
    offSpeech();
    if (state === 'working') void api.cancelSpeech();
    // Hotový sestřih: hodnocení (i žádné) a vzorek odejdou při zavření - jen se zapnutým sdílením dat.
    if (state === 'done') sendFeedback();
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && state !== 'rendering') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);

  const failText = (e: unknown): string => {
    const raw = e instanceof Error ? e.message : String(e);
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
        : 'kineAiFailed';
      return t(key, { limit: kine?.state?.kineAi.limit ?? 0, plan: t('planClips') });
    }
    if (/ai-not-set/.test(raw)) return t('aiErrorNotSet');
    if (/ai-http-401|ai-http-403/.test(raw)) return t('aiErrorKey');
    if (/ai-http-(\d+)/.test(raw)) return t('aiErrorHttp', { status: raw.match(/ai-http-(\d+)/)![1] });
    if (/ai-unreachable/.test(raw)) return t('aiErrorUnreachable');
    if (/ai-bad-answer/.test(raw)) return t('aiErrorAnswer');
    if (/ai-empty-plan/.test(raw)) return t('aiErrorEmpty');
    return errorText(e, t);
  };

  async function makePlan(skipSpeech = false): Promise<void> {
    state = 'working';
    error = '';
    workText = t('aiWorkStart');
    box.classList.remove('ai-downloading');
    render();
    try {
      result = await api.plan(ids, { skipSpeech });
      if (closed) return;
      // Kopie návrhu, než ho hráč začne upravovat - rozdíl proti konečnému plánu je to nejcennější, co se AI může naučit.
      planAi = JSON.parse(JSON.stringify(result.plan)) as AiPlan;
      rating = 0;
      reasons.clear();
      feedbackSent = false;
      state = 'plan';
    } catch (e) {
      if (closed) return;
      const raw = e instanceof Error ? e.message : String(e);
      if (/models-missing/.test(raw)) {
        const status = await api.speechStatus().catch(() => null);
        missingMb = Math.max(1, Math.round((status?.missingBytes ?? 0) / 1e6));
        state = 'needModels';
      } else {
        error = /cancelled/.test(raw) ? '' : failText(e);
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
  async function renderVideo(): Promise<void> {
    if (!result) return;
    state = 'rendering';
    percent = 0;
    error = '';
    render();
    try {
      const watermark = keyStatus.watermark ? await api.watermark?.().catch(() => null) : null;
      made = await api.render(result.plan, { subtitles: deps.settings().aiSubtitles, watermark: watermark ?? null });
      deps.onMade?.(made);
      if (closed) return;
      state = 'done';
    } catch (e) {
      if (closed) return;
      error = failText(e);
      state = 'plan';
    }
    render();
  }

  // ---- části okna ------------------------------------------------------------------------------
  function optionsView(): HTMLElement[] {
    const s = deps.settings();
    const provider = h('select', { class: 'ai-provider' }) as HTMLSelectElement;
    provider.append(h('option', { value: 'local' }, t('aiProviderLocal')), h('option', { value: 'own' }, t('aiProviderOwn')), h('option', { value: 'kine', disabled: !kine?.available }, kine?.available ? t('aiProviderKineOn') : t('aiProviderKine')));
    // Kine AI zůstane vybraná jen tam, kde opravdu běží (jinak zpátky na appku bez AI).
    provider.value = s.aiProvider === 'own' ? 'own' : s.aiProvider === 'kine' && kineBox && kine?.available ? 'kine' : 'local';
    provider.addEventListener('change', () => {
      deps.saveSettings({ aiProvider: provider.value as Settings['aiProvider'] });
      render();
    });
    const target = h('select', { class: 'ai-target' }) as HTMLSelectElement;
    for (const seconds of AI_TARGETS) target.append(h('option', { value: String(seconds) }, seconds < 60 ? t('aiTargetSeconds', { seconds }) : t('aiTargetMinutes', { minutes: seconds / 60 })));
    target.value = String(s.aiTargetSeconds);
    target.addEventListener('change', () => deps.saveSettings({ aiTargetSeconds: Number(target.value) }));
    const subs = h('input', { type: 'checkbox', class: 'ai-subs' }) as HTMLInputElement;
    subs.checked = s.aiSubtitles;
    subs.addEventListener('change', () => deps.saveSettings({ aiSubtitles: subs.checked }));
    const out: HTMLElement[] = [
      h('div', { class: 'row', style: 'gap:16px;align-items:center;flex-wrap:wrap' },
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('aiProvider')), provider),
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('aiTarget')), target),
        h('label', { class: 'check', style: 'align-items:center' }, subs, t('aiSubtitles'))
      ),
    ];
    if (provider.value === 'own') {
      const url = h('input', { type: 'text', class: 'ai-url', value: s.aiOwnUrl, placeholder: 'https://api.anthropic.com/v1/messages', spellcheck: 'false' }) as HTMLInputElement;
      url.addEventListener('change', () => deps.saveSettings({ aiOwnUrl: url.value.trim() }));
      const model = h('input', { type: 'text', class: 'ai-model', value: s.aiOwnModel, placeholder: t('aiModelPlaceholder'), spellcheck: 'false' }) as HTMLInputElement;
      model.addEventListener('change', () => deps.saveSettings({ aiOwnModel: model.value.trim() }));
      const key = h('input', { type: 'password', class: 'ai-key', placeholder: keyStatus.hasKey ? t('aiKeySaved') : t('aiKeyPlaceholder'), autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
      const saveKey = async () => {
        if (!key.value.trim()) return;
        keyStatus = await api.setKey(key.value.trim());
        render();
      };
      out.push(
        h('div', { class: 'ai-own' },
          h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiOwnUrl')), url),
          h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiOwnModel')), model),
          h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiOwnKey')),
            h('span', { class: 'row', style: 'gap:6px' }, key,
              h('button', { class: 'small', disabled: !keyStatus.canStore, onclick: () => void saveKey() }, t('save')),
              keyStatus.hasKey ? h('button', { class: 'small quiet', onclick: async () => { keyStatus = await api.setKey(null); render(); } }, t('aiKeyRemove')) : null
            )
          ),
          h('div', { class: 'hint' }, keyStatus.canStore ? t('aiOwnHint') : t('aiKeyNoStore'))
        )
      );
    }
    if (provider.value === 'kine' && kineBox) out.push(h('div', { class: 'ai-kine' }, kineBox.el));
    out.push(
      h('div', { class: 'hint ai-privacy' }, provider.value === 'own' ? t('aiPrivacyOwn') : provider.value === 'kine' ? t('aiPrivacyKine') : t('aiPrivacyLocal')),
      ...(provider.value === 'own'
        ? [
            h('button', { class: 'small quiet ai-show', onclick: async () => { previewText = await api.preview(ids).catch((e) => failText(e)); render(); } }, icon('eye', 12), t('aiShowSent')),
            ...(previewText ? [h('pre', { class: 'ai-preview' }, previewText)] : []),
          ]
        : []),
      ...(error ? [h('div', { class: 'hint ai-error', style: 'color:var(--danger)' }, error)] : []),
      h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' },
        h('button', { class: 'small quiet', onclick: close }, t('close')),
        h('button', { class: 'small primary ai-go', disabled: provider.value === 'kine' && !kine?.state?.kineAi.allowed, onclick: () => void makePlan() }, icon('sparkle', 14), t('aiMakePlan'))
      )
    );
    return out;
  }

  function planView(): HTMLElement[] {
    const r = result!;
    const titles = new Map(r.clips.map((c) => [c.id, c]));
    const title = h('input', { type: 'text', class: 'ai-title', value: r.plan.title, maxlength: '100' }) as HTMLInputElement;
    title.addEventListener('input', () => (r.plan.title = title.value));
    const total = h('b', { class: 'ai-total' });
    const refreshTotal = () => (total.textContent = t('aiTotal', { count: r.plan.cuts.length, seconds: planSeconds(r.plan) }));
    const list = h('div', { class: 'ai-cuts' });
    const drawCuts = () => {
      clear(list);
      r.plan.cuts.forEach((cut: AiCut, i: number) => {
        const info = titles.get(cut.clip);
        const max = info?.durationSeconds ?? cut.end;
        const num = (field: 'start' | 'end') => {
          const input = h('input', { type: 'number', class: `ai-${field}`, value: String(cut[field]), min: '0', max: String(max), step: '0.5' }) as HTMLInputElement;
          input.addEventListener('change', () => {
            let v = Math.max(0, Math.min(max, Number(input.value) || 0));
            if (field === 'start') v = Math.min(v, cut.end - 1.5);
            else v = Math.max(v, cut.start + 1.5);
            cut[field] = Math.round(v * 10) / 10;
            input.value = String(cut[field]);
            refreshTotal();
          });
          return input;
        };
        const move = (dir: -1 | 1) => {
          const j = i + dir;
          if (j < 0 || j >= r.plan.cuts.length) return;
          [r.plan.cuts[i], r.plan.cuts[j]] = [r.plan.cuts[j], r.plan.cuts[i]];
          drawCuts();
        };
        list.append(
          h('div', { class: 'ai-cut' },
            h('span', { class: 'ai-cut-n faint' }, String(i + 1)),
            h('span', { class: 'ai-cut-title', title: info?.title ?? '' }, info?.title ?? cut.clip, cut.note ? h('span', { class: 'faint ai-cut-note' }, ` · ${cut.note}`) : null),
            num('start'), h('span', { class: 'faint' }, '–'), num('end'), h('span', { class: 'faint' }, 's'),
            h('button', { class: 'small quiet', title: t('aiMoveUp'), 'aria-label': t('aiMoveUp'), disabled: i === 0, onclick: () => move(-1) }, '↑'),
            h('button', { class: 'small quiet', title: t('aiMoveDown'), 'aria-label': t('aiMoveDown'), disabled: i === r.plan.cuts.length - 1, onclick: () => move(1) }, '↓'),
            h('button', { class: 'small quiet ai-cut-del', title: t('aiCutRemove'), 'aria-label': t('aiCutRemove'), disabled: r.plan.cuts.length <= 1, onclick: () => { r.plan.cuts.splice(i, 1); drawCuts(); } }, icon('close', 12))
          )
        );
      });
      refreshTotal();
    };
    drawCuts();
    return [
      h('label', { class: 'ai-field' }, h('span', { class: 'faint' }, t('aiTitle')), title),
      h('div', { class: 'row', style: 'gap:10px;align-items:center' }, total, h('span', { class: 'faint' }, r.plan.source === 'own' ? t('aiSourceOwn') : r.plan.source === 'kine' ? t('aiSourceKine') : t('aiSourceLocal'))),
      list,
      // Verze zdarma: říct předem, že ve videu bude malý vodoznak.
      ...(keyStatus.watermark ? [h('div', { class: 'hint ai-watermark' }, t('aiWatermarkNote', { plan: t('planClips') }))] : []),
      ...(error ? [h('div', { class: 'hint ai-error', style: 'color:var(--danger)' }, error)] : []),
      h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' },
        h('button', { class: 'small quiet', onclick: () => { state = 'options'; render(); } }, icon('sliders', 12), t('aiSettings')),
        h('button', { class: 'small quiet', onclick: close }, t('cancel')),
        h('button', { class: 'small primary ai-render', onclick: () => void renderVideo() }, icon('film', 14), t('aiRender'))
      ),
    ];
  }

  function doneView(): HTMLElement[] {
    const r = result!;
    const tags = r.plan.hashtags.map((x) => `#${x}`).join(' ');
    const text = [r.plan.description, tags].filter(Boolean).join('\n\n');
    return [
      h('div', { class: 'ai-done' }, icon('check', 16), t('aiDone', { title: made?.title ?? '' })),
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
    clear(box);
    box.append(h('div', { class: 'row ai-head', style: 'gap:8px;align-items:center' }, icon('sparkle', 16), h('b', {}, t('aiEdit')), h('span', { class: 'faint' }, t('aiClipCount', { count: ids.length })), h('span', { class: 'grow' }), h('button', { class: 'small quiet', 'aria-label': t('close'), disabled: state === 'rendering', onclick: close }, icon('close', 14))));
    if (state === 'options') box.append(...optionsView());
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
        h('div', { class: 'row', style: 'gap:10px;align-items:center' }, h('span', { class: 'ai-work-text' }, state === 'rendering' ? t('aiRendering', { percent }) : workText), state === 'rendering' ? h('span', { class: 'subs-bar ai-bar' }, h('i', { style: `width:${percent}%` })) : null),
        ...(state === 'working' ? [h('div', { class: 'row ai-actions', style: 'gap:8px;justify-content:flex-end' }, h('button', { class: 'small quiet', onclick: close }, t('cancel')))] : [])
      );
  }

  document.body.append(overlay);
  render();
  void api.keyStatus().then((k) => {
    keyStatus = k;
    if (state === 'options' || state === 'plan') render();
  });
  // Bez tří teček se rovnou navrhuje - Kine AI ale jen když ji server opravdu dovolí; jinak nejdřív nastavení s kartičkou.
  if (!deps.options) {
    if (deps.settings().aiProvider === 'kine' && kineBox) {
      state = 'options';
      render();
      void kineBox.refresh().then(() => {
        if (closed || state !== 'options') return;
        if (kine?.state?.kineAi.allowed) void makePlan();
        else render();
      });
    } else void makePlan();
  }
}
