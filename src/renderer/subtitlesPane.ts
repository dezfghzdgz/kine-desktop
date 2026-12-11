/**
 * Titulky v editoru klipu (záložka "Titulky" v přehrávači): vytvoření z řeči, úprava textu,
 * času a mluvčího, barvy a jména mluvčích, vzhled, náhled přes video.
 *
 * Řeč se rozpoznává v počítači (hlavní proces, src/main/speech.ts) - tady je jen okno.
 * Text se nikdy sám neopravuje: co rozpoznávání slyšelo, to tu je, a mění ho jen člověk.
 */
import type { Clip } from '../shared/types';
import type { Key } from '../shared/i18n';
import type { SpeechStatus } from '../shared/speech';
import { DEFAULT_SUB_STYLE, SUB_COLORS, SUB_MAX_LINES, activeLines, displayText, sanitizeSubtitleDoc, subAnchor, subFontPx, type SubLine, type SubtitleDoc, SUB_FX } from '../shared/subtitles';
import { clear, errorText, h } from './ui';
import { icon } from './icons';

export type SubsApi = {
  status: () => Promise<SpeechStatus>;
  download: () => Promise<SpeechStatus>;
  cancelDownload: () => Promise<unknown>;
  onDownloadProgress: (cb: (p: { percent: number }) => void) => () => void;
  get: (id: string) => Promise<SubtitleDoc | null>;
  save: (id: string, doc: SubtitleDoc) => Promise<SubtitleDoc | null>;
  remove: (id: string) => Promise<unknown>;
  generate: (id: string, opts: { people: number | null }) => Promise<SubtitleDoc>;
  cancel: () => Promise<unknown>;
  onProgress: (cb: (p: { id: string; percent: number }) => void) => () => void;
  /** Jazyk řeči: 'auto' = poznat z nahrávky, nebo kód jazyka. Bez tohohle výběr v záložce není. */
  language?: { get: () => string; set: (value: string) => void; options: () => { value: string; label: string }[] };
  /** Vtipné hlášky tam, kde není rozumět (nastavení). Bez tohohle zaškrtávátko v záložce není. */
  funny?: { get: () => boolean; set: (value: boolean) => void };
  /**
   * Přesné titulky přes Kine AI Pro (Gemini klip zhlédne i se zvukem; stojí minuty Pro). `proInfo`
   * řekne, jestli to jde (null = Pro tu není / hráč není přihlášený) - bez toho tlačítko chybí.
   */
  generatePro?: (id: string) => Promise<SubtitleDoc>;
  proInfo?: () => Promise<{ allowed: boolean; usedMinutes: number; limitMinutes: number; trial: boolean } | null>;
};

export type SubsPane = {
  el: HTMLElement;
  /** Náhled titulků - patří do plochy s videem. */
  layer: HTMLElement;
  setClip: (clip: Clip | null) => void;
  /** Titulky k vypálení při uložení úprav (null = nevypalovat / žádné nejsou). */
  burnDoc: () => SubtitleDoc | null;
  hasLines: () => boolean;
  /** Přepočítat náhled (čas videa, velikost plochy). */
  refresh: () => void;
  /** Rozpracované úpravy uložit hned (před uložením klipu, zavřením okna). */
  flush: () => Promise<void>;
  destroy: () => void;
};

type T = (key: Key, vars?: Record<string, string | number>) => string;

const fmtTime = (s: number): string => {
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest.toFixed(1).padStart(4, '0')}`;
};

export function createSubsPane(deps: {
  t: T;
  api: SubsApi;
  video: HTMLVideoElement;
  stage: HTMLElement;
  onChange: () => void;
  /** Kde na obrazovce leží obraz výsledku, když je jiný než celé video (výřez 9:16); null = celé video. */
  frame?: () => { left: number; top: number; width: number; height: number } | null;
}): SubsPane {
  const { t, api, video, stage } = deps;
  let clip: Clip | null = null;
  let doc: SubtitleDoc | null = null;
  let status: SpeechStatus | null = null;
  let busy: 'download' | 'generate' | null = null;
  let percent = 0;
  let error = '';
  let people: number | null = null;
  let saveTimer: number | null = null;
  let saving: Promise<void> = Promise.resolve();
  let raf = 0;
  let lastActive = '';
  let destroyed = false;

  const el = h('div', { class: 'trim-section trim-pane trim-subs hidden' });
  const layer = h('div', { class: 'subs-layer', 'aria-hidden': 'true' });
  const rows = new Map<string, HTMLElement>();

  // ---- ukládání --------------------------------------------------------------------------------
  function changed(): void {
    deps.onChange();
    paint();
    if (!clip || !doc) return;
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void flush(), 600);
  }
  function flush(): Promise<void> {
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = null;
    const id = clip?.id;
    const snapshot = doc;
    if (!id || !snapshot) return saving;
    saving = saving
      .then(() => api.save(id, snapshot))
      .then((saved) => {
        // Hlavní proces doplní zapamatovaný hlas u přejmenovaného mluvčího - převzít jen to.
        if (saved && doc && clip?.id === id) for (const s of doc.speakers) s.voice = saved.speakers.find((x) => x.id === s.id)?.voice ?? s.voice ?? null;
      })
      .catch(() => undefined);
    return saving;
  }

  // ---- náhled přes video -----------------------------------------------------------------------
  function layout(): void {
    // Kde v ploše leží obraz výsledku: prvek videa (pod ním je v ploše ještě ovládání) a v něm
    // obraz se zachovaným poměrem stran - nebo výřez na výšku, když se klip ukládá jako 9:16.
    const sr = stage.getBoundingClientRect();
    const vr = video.getBoundingClientRect();
    if (!vr.width || !vr.height) return;
    let rect: { left: number; top: number; width: number; height: number } | null = null;
    try {
      rect = deps.frame?.() ?? null;
    } catch {
      rect = null;
    }
    if (!rect || !rect.width || !rect.height) {
      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
      const scale = Math.min(vr.width / vw, vr.height / vh);
      rect = { left: vr.left + (vr.width - vw * scale) / 2, top: vr.top + (vr.height - vh * scale) / 2, width: vw * scale, height: vh * scale };
    }
    const style = doc?.style ?? DEFAULT_SUB_STYLE;
    const anchor = subAnchor(style);
    layer.style.left = `${rect.left - sr.left}px`;
    layer.style.top = `${rect.top - sr.top}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;
    layer.style.fontSize = `${subFontPx(rect.width, rect.height, style.size)}px`;
    // Okraje jako ve vypáleném výsledku: 5 % šířky po stranách, svisle podle polohy.
    const side = rect.width * 0.05;
    const edge = (rect.height * anchor.margin) / 100;
    layer.style.padding = anchor.top ? `${edge}px ${side}px 0` : `0 ${side}px ${edge}px`;
    layer.dataset.anchor = anchor.top ? 'top' : 'bottom';
  }
  function paint(force = false): void {
    if (destroyed) return;
    const time = video.currentTime || 0;
    const active = doc && !el.classList.contains('subs-preview-off') ? activeLines(doc, time) : [];
    const key = active.map((l) => l.id).join(',') + (doc ? `|${JSON.stringify(doc.style)}|${active.map((l) => l.text + l.speaker).join('|')}|${doc.speakers.map((s) => s.color + s.name).join()}` : '');
    if (!force && key === lastActive) return;
    lastActive = key;
    clear(layer);
    layout();
    for (const [id, row] of rows) row.classList.toggle('active', active.some((l) => l.id === id));
    if (!doc || active.length === 0) return;
    const st = doc.style;
    for (const line of active) {
      const speaker = doc.speakers.find((s) => s.id === line.speaker);
      layer.append(h('div', { class: `subs-line${st.outline ? ' outline' : ''}${st.box ? ' box' : ''}${line.fx ? ' fx' : ''}`, style: `color:${speaker?.color ?? '#fff'}` }, displayText(doc, line)));
    }
  }
  function loop(): void {
    cancelAnimationFrame(raf);
    const step = () => {
      paint();
      if (!video.paused && !destroyed) raf = requestAnimationFrame(step);
    };
    step();
  }
  const onTime = () => paint();
  video.addEventListener('timeupdate', onTime);
  video.addEventListener('seeked', onTime);
  video.addEventListener('play', loop);
  video.addEventListener('loadedmetadata', onTime);
  const resizeObserver = new ResizeObserver(() => paint(true));
  resizeObserver.observe(stage);

  // ---- vytvoření titulků -----------------------------------------------------------------------
  const megabytes = (bytes: number) => Math.max(1, Math.round(bytes / 1e6));
  const offProgress = api.onProgress((p) => {
    if (busy !== 'generate' || p.id !== clip?.id) return;
    percent = p.percent;
    renderProgress();
  });
  const offDownload = api.onDownloadProgress((p) => {
    if (busy !== 'download') return;
    percent = p.percent;
    renderProgress();
  });
  let progressText: HTMLElement | null = null;
  let progressBar: HTMLElement | null = null;
  function renderProgress(): void {
    if (progressText) progressText.textContent = busy === 'download' ? t('subsDownloading', { percent }) : t('subsWorking', { percent });
    if (progressBar) progressBar.style.width = `${Math.max(2, Math.min(100, percent))}%`;
  }

  /** Stav Kine AI Pro pro tlačítko "přesně přes Kine AI Pro" (zjistí se jednou za otevření klipu). */
  let pro: { allowed: boolean; usedMinutes: number; limitMinutes: number; trial: boolean } | null = null;
  async function startPro(): Promise<void> {
    if (!clip || busy || !api.generatePro) return;
    const id = clip.id;
    error = '';
    busy = 'generate';
    percent = 0;
    render();
    try {
      const made = await api.generatePro(id);
      if (clip?.id !== id) return;
      doc = sanitizeSubtitleDoc(made);
      busy = null;
      render();
      deps.onChange();
      paint(true);
      void api.proInfo?.().then((p) => (pro = p), () => undefined);
    } catch (e) {
      busy = null;
      const raw = e instanceof Error ? e.message : String(e);
      const code = /ai-kine-pro-([a-z0-9-]+)/.exec(raw)?.[1];
      const key: Key | null = !code ? null : code === 'plus' ? 'kineProPlus' : code === 'quota' ? 'kineProQuota' : code === 'consent' ? 'kineProNeedShare' : code === 'busy' || code === 'rate' ? 'kineProBusy' : code === 'login' || code === '401' ? 'kineAiLogin' : code === 'adult' ? 'kineAiNeedAdult' : code === 'ai-timeout' ? 'kineAiTimeout' : code === 'ai-busy' ? 'kineAiProviderBusy' : 'kineAiFailed';
      error = /cancelled/.test(raw) ? '' : key ? t(key, { limit: pro?.limitMinutes ?? 0, plan: t('planClips') }) : t('subsFailed', { message: errorText(e, t).slice(0, 200) });
      if (clip?.id === id) render();
    }
  }
  function proButton(quiet: boolean): HTMLElement | null {
    if (!api.generatePro || !pro) return null;
    return h(
      'button',
      { class: `small ${quiet ? 'quiet ' : ''}subs-pro`, disabled: !pro.allowed, title: t('subsProHint', { used: pro.usedMinutes, limit: pro.limitMinutes }), onclick: () => void startPro() },
      icon('sparkle', 12),
      t('subsPro')
    );
  }

  async function start(): Promise<void> {
    if (!clip || busy) return;
    const id = clip.id;
    error = '';
    try {
      status = await api.status();
      if (status.state !== 'ready') {
        busy = 'download';
        percent = 0;
        render();
        status = await api.download();
        if (status.state !== 'ready') {
          busy = null;
          error = status.error ? t('subsDownloadFailed', { message: status.error }) : '';
          render();
          return;
        }
      }
      busy = 'generate';
      percent = 0;
      render();
      const made = await api.generate(id, { people });
      if (clip?.id !== id) return;
      doc = sanitizeSubtitleDoc(made);
      busy = null;
      render();
      deps.onChange();
      paint(true);
    } catch (e) {
      busy = null;
      const text = errorText(e, t);
      error = /cancelled/.test(text) ? '' : t('subsFailed', { message: text.slice(0, 200) });
      if (clip?.id === id) render();
    }
  }
  function cancel(): void {
    if (busy === 'download') void api.cancelDownload();
    else if (busy === 'generate') void api.cancel();
  }

  // ---- kreslení záložky ------------------------------------------------------------------------
  function speakerSelect(line: SubLine): HTMLSelectElement {
    const sel = h('select', { class: 'subs-speaker', title: t('subsSpeaker') }) as HTMLSelectElement;
    for (const s of doc!.speakers) sel.append(h('option', { value: s.id }, s.id === SUB_FX ? t('subsFxName') : s.name || s.id));
    sel.value = line.speaker;
    sel.style.color = doc!.speakers.find((s) => s.id === line.speaker)?.color ?? '';
    sel.addEventListener('change', () => {
      line.speaker = sel.value;
      // Řádek přepnutý na "Zvuky" je popis zvuku (kurzívou, bez jména); přepnutý na člověka je zase řeč.
      if (sel.value === SUB_FX) line.fx = true;
      else delete line.fx;
      sel.style.color = doc!.speakers.find((s) => s.id === line.speaker)?.color ?? '';
      changed();
    });
    return sel;
  }
  function lineRow(line: SubLine): HTMLElement {
    const text = h('input', { type: 'text', class: 'subs-text', value: line.text, maxlength: '400', spellcheck: 'false' }) as HTMLInputElement;
    text.addEventListener('input', () => {
      line.text = text.value;
      changed();
    });
    text.addEventListener('focus', () => {
      video.pause();
      if (Math.abs((video.currentTime || 0) - line.t0) > 0.05 && !((video.currentTime || 0) >= line.t0 && (video.currentTime || 0) < line.t1)) video.currentTime = line.t0 + 0.01;
    });
    const timeBtn = h('button', { class: 'small quiet subs-time', title: t('subsJump'), onclick: () => (video.currentTime = line.t0 + 0.01) }, `${fmtTime(line.t0)} – ${fmtTime(line.t1)}`);
    const setEdge = (edge: 't0' | 't1') => {
      const now = Math.round((video.currentTime || 0) * 100) / 100;
      if (edge === 't0' && now < line.t1 - 0.1) line.t0 = now;
      if (edge === 't1' && now > line.t0 + 0.1) line.t1 = now;
      timeBtn.textContent = `${fmtTime(line.t0)} – ${fmtTime(line.t1)}`;
      changed();
    };
    const row = h(
      'div',
      { class: 'subs-row', 'data-line': line.id },
      timeBtn,
      h('button', { class: 'small quiet subs-edge', title: t('subsSetStart'), 'aria-label': t('subsSetStart'), onclick: () => setEdge('t0') }, '['),
      h('button', { class: 'small quiet subs-edge', title: t('subsSetEnd'), 'aria-label': t('subsSetEnd'), onclick: () => setEdge('t1') }, ']'),
      speakerSelect(line),
      text,
      h(
        'button',
        {
          class: 'small quiet subs-del',
          title: t('subsDeleteLine'),
          'aria-label': t('subsDeleteLine'),
          onclick: () => {
            if (!doc) return;
            doc.lines = doc.lines.filter((l) => l !== line);
            rows.delete(line.id);
            row.remove();
            changed();
          },
        },
        icon('close', 12)
      )
    );
    rows.set(line.id, row);
    return row;
  }

  function renderDoc(): void {
    const d = doc!;
    const speakers = h('div', { class: 'subs-speakers' });
    for (const s of d.speakers) {
      const color = h('input', { type: 'color', class: 'subs-color', value: s.color, title: t('subsColor') }) as HTMLInputElement;
      color.addEventListener('input', () => {
        s.color = color.value.toLowerCase();
        for (const sel of el.querySelectorAll<HTMLSelectElement>('.subs-speaker')) if (sel.value === s.id) sel.style.color = s.color;
        changed();
      });
      const name = h('input', { type: 'text', class: 'subs-name', value: s.id === SUB_FX ? t('subsFxName') : s.name, maxlength: '40', placeholder: t('subsNamePlaceholder'), spellcheck: 'false' }) as HTMLInputElement;
      // "Zvuky" nejsou člověk: jméno se v obraze neukazuje, mění se jen barva.
      if (s.id === SUB_FX) name.readOnly = true;
      name.addEventListener('input', () => {
        if (s.id === SUB_FX) return;
        s.name = name.value.trim();
        for (const opt of el.querySelectorAll<HTMLOptionElement>(`.subs-speaker option[value="${s.id}"]`)) opt.textContent = s.name || s.id;
        changed();
      });
      speakers.append(h('label', { class: `subs-chip${s.voice ? ' known' : ''}`, title: s.voice ? t('subsVoiceKnown') : '' }, color, name));
    }
    const swatches = h('datalist', { id: 'subs-colors' }, ...SUB_COLORS.map((c) => h('option', { value: c })));
    for (const input of speakers.querySelectorAll<HTMLInputElement>('.subs-color')) input.setAttribute('list', 'subs-colors');

    const size = h('input', { type: 'range', class: 'subs-size', min: '3', max: '10', step: '0.5', value: String(d.style.size) }) as HTMLInputElement;
    size.addEventListener('input', () => {
      d.style.size = Number(size.value);
      changed();
    });
    const position = h('input', { type: 'range', class: 'subs-y', min: '4', max: '96', step: '1', value: String(d.style.y) }) as HTMLInputElement;
    position.addEventListener('input', () => {
      d.style.y = Number(position.value);
      changed();
    });
    const toggle = (cls: string, label: Key, get: () => boolean, set: (v: boolean) => void) => {
      const box = h('input', { type: 'checkbox', class: cls }) as HTMLInputElement;
      box.checked = get();
      box.addEventListener('change', () => {
        set(box.checked);
        changed();
      });
      return h('label', { class: 'check', style: 'align-items:center' }, box, t(label));
    };
    const list = h('div', { class: 'subs-list' });
    rows.clear();
    for (const line of d.lines) list.append(lineRow(line));
    if (d.lines.length === 0) list.append(h('div', { class: 'faint subs-empty' }, t('subsEmpty')));
    const addLine = () => {
      if (d.lines.length >= SUB_MAX_LINES) return;
      const t0 = Math.round((video.currentTime || 0) * 100) / 100;
      const line: SubLine = { id: `m${Date.now().toString(36)}`, t0, t1: Math.round((t0 + 2) * 100) / 100, text: '', speaker: d.speakers[0].id };
      d.lines.push(line);
      d.lines.sort((a, b) => a.t0 - b.t0);
      render();
      changed();
      (rows.get(line.id)?.querySelector('.subs-text') as HTMLInputElement | null)?.focus();
    };
    el.append(
      swatches,
      h(
        'div',
        { class: 'row subs-top', style: 'gap:8px;align-items:center;flex-wrap:wrap' },
        speakers,
        h('span', { class: 'grow' }),
        h('button', { class: 'small quiet subs-add', onclick: addLine }, icon('plus', 12), t('subsAddLine')),
        h('button', { class: 'small quiet subs-redo', onclick: () => void start() }, icon('refresh', 12), t('subsRegenerate')),
        proButton(true),
        h(
          'button',
          {
            class: 'small quiet danger subs-remove',
            onclick: () => {
              const id = clip?.id;
              if (saveTimer !== null) window.clearTimeout(saveTimer);
              saveTimer = null;
              doc = null;
              render();
              deps.onChange();
              paint(true);
              if (id) void saving.then(() => api.remove(id));
            },
          },
          icon('trash', 12),
          t('subsRemove')
        )
      ),
      h(
        'div',
        { class: 'row subs-style', style: 'gap:14px;align-items:center;flex-wrap:wrap' },
        toggle('subs-burn', 'subsBurn', () => d.burn, (v) => (d.burn = v)),
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('subsSize')), size),
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('subsPosition')), position),
        toggle('subs-outline', 'subsOutline', () => d.style.outline, (v) => (d.style.outline = v)),
        toggle('subs-box', 'subsBox', () => d.style.box, (v) => (d.style.box = v)),
        toggle('subs-upper', 'subsUppercase', () => d.style.uppercase, (v) => (d.style.uppercase = v)),
        toggle('subs-names', 'subsNames', () => d.style.names, (v) => (d.style.names = v))
      ),
      list,
      h('div', { class: 'hint subs-hint' }, t('subsCheckHint'))
    );
  }

  function renderIntro(): void {
    const missing = status && status.state !== 'ready' ? megabytes(status.missingBytes) : 0;
    const select = h('select', { class: 'subs-people' }) as HTMLSelectElement;
    select.append(h('option', { value: '' }, t('subsPeopleAuto')), h('option', { value: '0' }, t('subsPeopleOnlyMe')));
    for (let n = 1; n <= 8; n++) select.append(h('option', { value: String(n) }, String(n)));
    select.value = people === null ? '' : String(people);
    select.addEventListener('change', () => (people = select.value === '' ? null : Number(select.value)));
    if (busy) {
      progressText = h('span', { class: 'subs-progress-text' });
      progressBar = h('i', {});
      el.append(
        h('div', { class: 'row', style: 'gap:10px;align-items:center' }, progressText, h('span', { class: 'subs-bar' }, progressBar), h('button', { class: 'small quiet subs-cancel', onclick: cancel }, t('cancel'))),
        h('div', { class: 'hint' }, busy === 'download' ? t('subsDownloadHint') : t('subsWorkingHint'))
      );
      renderProgress();
      return;
    }
    const langApi = api.language;
    let langLabel: HTMLElement | null = null;
    if (langApi) {
      const lang = h('select', { class: 'subs-language' }) as HTMLSelectElement;
      for (const o of langApi.options()) lang.append(h('option', { value: o.value }, o.label));
      lang.value = langApi.get();
      lang.addEventListener('change', () => langApi.set(lang.value));
      langLabel = h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('subsLanguage')), lang);
    }
    let funnyLabel: HTMLElement | null = null;
    const funnyApi = api.funny;
    if (funnyApi) {
      const box = h('input', { type: 'checkbox', class: 'subs-funny' }) as HTMLInputElement;
      box.checked = funnyApi.get();
      box.addEventListener('change', () => funnyApi.set(box.checked));
      funnyLabel = h('label', { class: 'check', style: 'align-items:center', title: t('subsFunnyHint') }, box, t('subsFunny'));
    }
    el.append(
      ...(clip?.subsBurned ? [h('div', { class: 'hint subs-burned' }, t('subsAlreadyBurned'))] : []),
      h(
        'div',
        { class: 'row', style: 'gap:12px;align-items:center;flex-wrap:wrap' },
        h('button', { class: 'small subs-create', onclick: () => void start() }, icon('sparkle', 14), missing ? t('subsCreateDownload', { size: missing }) : t('subsCreate')),
        proButton(false),
        langLabel,
        h('label', { class: 'row', style: 'gap:6px;align-items:center' }, h('span', { class: 'faint' }, t('subsPeople')), select),
        funnyLabel
      ),
      ...(error ? [h('div', { class: 'hint subs-error', style: 'color:var(--danger)' }, error)] : []),
      h('div', { class: 'hint' }, missing ? t('subsIntroDownload', { size: missing }) : t('subsIntro'))
    );
  }

  function render(): void {
    clear(el);
    progressText = null;
    progressBar = null;
    rows.clear();
    lastActive = '';
    if (doc && !busy) renderDoc();
    else renderIntro();
  }

  function setClip(next: Clip | null): void {
    void flush();
    const id = next?.id ?? null;
    if (id === (clip?.id ?? null) && (doc || busy)) return;
    clip = next;
    doc = null;
    busy = null;
    error = '';
    render();
    paint(true);
    if (!id) return;
    void api.status().then((s) => {
      status = s;
      if (clip?.id === id && !doc && !busy) render();
    });
    if (api.proInfo && pro === null) {
      void api.proInfo().then(
        (p) => {
          pro = p;
          if (p && clip?.id === id && !busy) render();
        },
        () => undefined
      );
    }
    void api.get(id).then((d) => {
      if (clip?.id !== id || busy) return;
      doc = d ? sanitizeSubtitleDoc(d) : null;
      render();
      deps.onChange();
      paint(true);
    });
  }

  render();
  return {
    el,
    layer,
    setClip,
    burnDoc: () => (doc && doc.burn && doc.lines.some((l) => l.text.trim() !== '') ? doc : null),
    hasLines: () => !!doc && doc.lines.length > 0,
    refresh: () => paint(true),
    flush,
    destroy: () => {
      destroyed = true;
      void flush();
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      offProgress();
      offDownload();
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('seeked', onTime);
      video.removeEventListener('play', loop);
      video.removeEventListener('loadedmetadata', onTime);
    },
  };
}
