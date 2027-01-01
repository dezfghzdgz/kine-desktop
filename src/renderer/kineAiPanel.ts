/**
 * Kine AI a sdílení dat pro zlepšování AI - jedna kartička pro Nastavení, průvodce i okno
 * AI sestřihu. Říká na rovinu, co se posílá a proč, a souhlas jde vypnout stejně snadno, jako
 * zapnout. Stav drží server Kine (účet), appka ho jen ukazuje.
 *
 * Pravidlo ("vstupenka"): Kine AI je zdarma pro toho, kdo sdílí data pro zlepšování AI; s Klipy
 * Plus jde i bez sdílení. Vždy je potřeba potvrdit věk 18+ (podmínky poskytovatelů AI).
 */
import type { Key } from '../shared/i18n';
import type { KineAiState } from '../shared/aiEdit';
import { clear, h } from './ui';
import { icon } from './icons';

type T = (key: Key, vars?: Record<string, string | number>) => string;
/** `proAvailable` = server umí i Kine AI Pro (Gemini zhlédne video se zvukem). */
export type KineAiInfo = { loggedIn: boolean; available: boolean; proAvailable?: boolean; state: KineAiState | null };
export type KineAiApi = {
  info: () => Promise<KineAiInfo>;
  consent: (patch: { adult?: boolean; share?: boolean }) => Promise<KineAiState>;
  remove: () => Promise<KineAiState & { deleted: number }>;
  openPrivacy: () => void;
};

export function createKineAiBox(deps: { t: T; api: KineAiApi; onChange?: (info: KineAiInfo) => void; /** Ukázat i minuty Kine AI Pro (Nastavení; okno AI sestřihu má vlastní řádek). */ pro?: boolean }): { el: HTMLElement; refresh: () => Promise<void>; info: () => KineAiInfo | null } {
  const { t, api } = deps;
  const el = h('div', { class: 'kine-ai-box stack' });
  let info: KineAiInfo | null = null;
  let busy = false;
  let note = '';
  let confirmDelete = false;

  const set = (next: KineAiInfo) => {
    info = next;
    deps.onChange?.(next);
    draw();
  };
  async function change(patch: { adult?: boolean; share?: boolean }): Promise<void> {
    if (busy || !info) return;
    busy = true;
    note = '';
    draw();
    try {
      const state = await api.consent(patch);
      busy = false;
      set({ loggedIn: true, available: state.kineAi.configured, proAvailable: state.pro?.configured === true, state });
    } catch {
      busy = false;
      note = t('kineAiSaveFailed');
      draw();
    }
  }
  async function removeAll(): Promise<void> {
    if (busy || !info) return;
    busy = true;
    confirmDelete = false;
    draw();
    try {
      const state = await api.remove();
      busy = false;
      note = t('kineAiDeleted', { count: state.deleted });
      set({ loggedIn: true, available: state.kineAi.configured, proAvailable: state.pro?.configured === true, state });
    } catch {
      busy = false;
      note = t('kineAiSaveFailed');
      draw();
    }
  }

  function statusLine(s: KineAiState): HTMLElement {
    const k = s.kineAi;
    if (k.allowed) return h('p', { class: 'hint kine-ai-status ok', style: 'margin:0' }, icon('check', 14), ' ', t('kineAiReady', { used: k.used, limit: k.limit }));
    const key: Key = k.reason === 'adult' ? 'kineAiNeedAdult' : k.reason === 'consent' ? 'kineAiNeedShare' : k.reason === 'quota' ? 'kineAiQuota' : k.reason === 'busy' ? 'kineAiBusy' : 'kineAiNotReady';
    return h('p', { class: 'hint kine-ai-status', style: 'margin:0' }, icon('info', 14), ' ', t(key, { limit: k.limit, plan: t('planClips') }));
  }

  function proLine(s: KineAiState): HTMLElement | null {
    const p = s.pro;
    if (!deps.pro || !p?.configured) return null;
    const vars = { used: p.usedMinutes, limit: p.limitMinutes, plan: t('planClips') };
    const key: Key = p.allowed ? (p.trial ? 'kineProTrial' : 'kineProReady') : p.reason === 'adult' ? 'kineAiNeedAdult' : p.reason === 'consent' ? 'kineProNeedShare' : p.reason === 'plus' ? 'kineProPlus' : p.reason === 'quota' ? 'kineProQuota' : p.reason === 'busy' ? 'kineProBusy' : 'kineProNotReady';
    return h('p', { class: `hint kine-pro-status${p.allowed ? ' ok' : ''}`, style: 'margin:0' }, icon(p.allowed ? 'check' : 'info', 14), ' ', t(key, vars));
  }

  function draw(): void {
    clear(el);
    if (!info) {
      el.append(h('p', { class: 'hint', style: 'margin:0' }, t('loading')));
      return;
    }
    if (!info.available) {
      el.append(h('p', { class: 'hint kine-ai-status', style: 'margin:0' }, icon('info', 14), ' ', t('kineAiNotReady')));
      return;
    }
    el.append(h('p', { class: 'kine-ai-what', style: 'margin:0' }, t('kineAiWhat')));
    if (!info.loggedIn || !info.state) {
      el.append(h('p', { class: 'hint kine-ai-status', style: 'margin:0' }, icon('user', 14), ' ', t('kineAiLogin')));
      return;
    }
    const s = info.state;
    const adult = h('input', { type: 'checkbox', class: 'kine-ai-adult', disabled: busy }) as HTMLInputElement;
    adult.checked = s.adult;
    adult.addEventListener('change', () => void change({ adult: adult.checked }));
    const share = h('input', { type: 'checkbox', class: 'kine-ai-share', disabled: busy || !s.adult }) as HTMLInputElement;
    share.checked = s.share;
    share.addEventListener('change', () => void change({ share: share.checked }));
    el.append(
      h('p', { class: 'hint', style: 'margin:0' }, t('kineAiTicket', { plan: t('planClips') })),
      h('label', { class: 'check', style: 'align-items:center' }, adult, t('kineAiAdult')),
      h('label', { class: 'check', style: 'align-items:flex-start' }, share, h('span', {}, t('kineAiShare'), h('span', { class: 'hint', 'data-full': '1', style: 'display:block;margin:2px 0 0' }, t('kineAiShareHint')))),
      statusLine(s),
      ...[proLine(s)].filter((x): x is HTMLElement => !!x),
      ...(note ? [h('p', { class: 'hint kine-ai-note', style: 'margin:0' }, note)] : []),
      h(
        'div',
        { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
        h('button', { class: 'small quiet kine-ai-privacy', onclick: () => api.openPrivacy() }, icon('external', 13), t('kineAiPrivacy')),
        confirmDelete
          ? h('button', { class: 'small danger kine-ai-delete-yes', disabled: busy, onclick: () => void removeAll() }, t('kineAiDeleteConfirm'))
          : h('button', { class: 'small quiet danger kine-ai-delete', disabled: busy, onclick: () => { confirmDelete = true; draw(); setTimeout(() => { if (confirmDelete) { confirmDelete = false; draw(); } }, 5000); } }, icon('trash', 13), t('kineAiDelete'))
      )
    );
  }

  async function refresh(): Promise<void> {
    try {
      set(await api.info());
    } catch {
      set({ loggedIn: false, available: false, state: null });
    }
  }
  draw();
  void refresh();
  return { el, refresh, info: () => info };
}
