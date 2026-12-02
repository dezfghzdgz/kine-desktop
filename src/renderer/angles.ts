import type { Clip } from '../shared/types';
import type { Key } from '../shared/i18n';
import { ANGLES_MAX, ANGLE_MIN_SEGMENT, angleAt, coverage, defaultRange, normalizeCuts, segmentsOf, type AngleCut, type AngleInput, type AngleProject } from '../shared/angles';
import { clear, errorText, fileUrl, h } from './ui';
import { icon } from './icons';

/**
 * Víc úhlů: okno nad přehrávačem. Můj klip je úhel 1 (časová osa), další
 * úhly jsou klipy kamarádů (soubor, odkaz na Kine) nebo moje další klipy
 * z podobné doby. Appka je sama sladí podle zvuku (posun jde doladit),
 * během přehrávání se klávesami 1-4 / tlačítky přepíná úhel (střih) a
 * výsledek se uloží jako nový klip. Všechny úhly hrají naráz (vybraný je
 * velký, ostatní v okénkách vpravo), takže přepnutí je okamžité.
 */
type T = (key: Key, vars?: Record<string, string | number>) => string;
export type AngleInfo = AngleInput & { startedAt: number | null };
type SyncOut = { offset: number; source: 'audio' | 'time' | 'none'; confidence: number };
type Nearby = { id: string; title: string; createdAt: string; durationSeconds: number; thumb: string | null };

export type AngleEditorOptions = {
  clip: Clip;
  t: T;
  api: {
    fromClip: (id: string) => Promise<AngleInfo>;
    pickFile: () => Promise<AngleInfo | null>;
    fromKine: (link: string) => Promise<AngleInfo>;
    sync: (base: AngleInfo, other: AngleInfo) => Promise<SyncOut>;
    nearby: (id: string) => Promise<Nearby[]>;
    export: (id: string, project: AngleProject) => Promise<Clip>;
    onProgress: (cb: (p: { id: string; percent: number }) => void) => () => void;
    onDownload: (cb: (p: { phase: 'prepare' | 'download'; percent: number }) => void) => () => void;
  };
  onDone: (clip: Clip) => void;
  onClose?: () => void;
};

/** Barvy úhlů (osa, štítky, tlačítka) - úhel 1 v barvě Kine. */
const COLORS = ['var(--brand)', '#f59e0b', '#a78bfa', '#38bdf8'];

let current: { close: () => void } | null = null;

export function openAngleEditor(options: AngleEditorOptions): { close: () => void } {
  current?.close();
  const { t, api } = options;
  const base = options.clip;

  type Angle = AngleInfo & { sync?: SyncOut | null; syncing?: boolean };
  const angles: Angle[] = [];
  let cuts: AngleCut[] = [];
  let start = 0;
  let end = Math.max(1, base.durationSeconds);
  let rangeTouched = false;
  let audioAngle = 0;
  let busy: string | null = null;
  let closed = false;
  let raf = 0;
  const videos: HTMLVideoElement[] = [];

  const overlay = h('div', { class: 'overlay angles-overlay' });
  const box = h('div', { class: 'player-box angles-box', role: 'dialog', 'aria-modal': 'true' });
  overlay.append(box);

  const stage = h('div', { class: 'angles-stage' });
  const playBtn = h('button', { class: 'pc-btn angles-play', title: t('anglesPlay'), 'aria-label': t('anglesPlay'), onclick: () => togglePlay() }) as HTMLButtonElement;
  const timeEl = h('span', { class: 'angles-time faint' });
  const angleBtns = h('div', { class: 'row angles-switch', style: 'gap:6px' });
  const timeline = h('div', { class: 'angles-timeline', role: 'slider', 'aria-label': t('anglesTimeline') });
  const lanes = h('div', { class: 'angles-lanes' });
  const list = h('div', { class: 'angles-list stack' });
  const audioSelect = h('select', { class: 'angles-audio', onchange: (e: Event) => { audioAngle = Number((e.target as HTMLSelectElement).value) || 0; } }) as HTMLSelectElement;
  const kineInput = h('input', { type: 'text', class: 'angles-kine-link', placeholder: t('anglesKinePlaceholder') }) as HTMLInputElement;
  const nearbyBox = h('div', { class: 'angles-nearby hidden' });
  const status = h('p', { class: 'hint angles-status', style: 'margin:0' });
  const saveBtn = h('button', { class: 'primary angles-save', onclick: () => void save() }, icon('film', 15), t('anglesSave')) as HTMLButtonElement;

  function close() {
    if (closed) return;
    if (busy === 'export') return;
    closed = true;
    cancelAnimationFrame(raf);
    for (const v of videos) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    offProgress();
    offDownload();
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (current === handle) current = null;
    options.onClose?.();
  }
  const handle = { close };
  current = handle;

  const label = (i: number) => {
    const a = angles[i];
    if (!a) return '';
    if (i === 0) return t('anglesMine');
    return a.owner ? `@${a.owner.username}` : a.title || t('anglesAngle', { n: i + 1 });
  };
  const fmt = (s: number) => {
    const v = Math.max(0, s);
    const m = Math.floor(v / 60);
    return `${m}:${(v - m * 60).toFixed(1).padStart(4, '0')}`;
  };
  const project = (): AngleProject => ({
    angles: angles.map(({ startedAt: _s, sync: _y, syncing: _g, ...a }) => a),
    cuts,
    start,
    end,
    audioAngle,
  });

  // ---- úhly ---------------------------------------------------------------------------
  function addVideo(a: Angle, i: number) {
    const v = h('video', { class: 'angle-video', preload: 'auto', playsinline: '', 'data-index': String(i) }) as HTMLVideoElement;
    v.muted = i !== audioAngle;
    v.src = fileUrl(a.file);
    const wrap = h('div', { class: 'angle-cell', 'data-index': String(i), onclick: () => switchTo(i) }, v, h('span', { class: 'angle-tag', style: `--angle:${COLORS[i]}` }, `${i + 1} · ${label(i)}`), h('span', { class: 'angle-off hidden' }, t('anglesOffCamera')));
    stage.append(wrap);
    videos[i] = v;
    if (i === 0) {
      v.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(v.duration) && v.duration > 0) {
          angles[0].durationSeconds = v.duration;
          if (!rangeTouched) setDefaultRange();
          v.currentTime = start;
          render();
        }
      });
      v.addEventListener('play', refreshPlay);
      v.addEventListener('pause', refreshPlay);
    }
  }

  async function addAngle(load: () => Promise<AngleInfo | null>) {
    if (angles.length >= ANGLES_MAX || busy) return;
    busy = 'add';
    setStatus(t('anglesLoading'));
    render();
    try {
      const info = await load();
      if (!info) {
        setStatus('');
        return;
      }
      if (angles.some((a) => a.file === info.file)) {
        setStatus(t('anglesAlready'));
        return;
      }
      const a: Angle = { ...info, offset: 0, syncing: true };
      angles.push(a);
      addVideo(a, angles.length - 1);
      render();
      setStatus(t('anglesSyncing'));
      await syncAngle(angles.length - 1);
    } catch (e) {
      setStatus(t('anglesAddFailed', { message: errorText(e, t) }), true);
    } finally {
      busy = null;
      render();
    }
  }

  async function syncAngle(i: number) {
    const a = angles[i];
    if (!a || i === 0) return;
    a.syncing = true;
    render();
    try {
      const r = await api.sync(angles[0], a);
      a.offset = r.offset;
      a.sync = r;
      setStatus(r.source === 'audio' ? (r.confidence >= 0.3 ? t('anglesSyncedAudio') : t('anglesSyncedWeak')) : r.source === 'time' ? t('anglesSyncedTime') : t('anglesSyncedNone'), r.source !== 'audio' || r.confidence < 0.3);
    } catch (e) {
      a.sync = null;
      setStatus(t('anglesSyncFailed', { message: errorText(e, t) }), true);
    } finally {
      a.syncing = false;
      if (!rangeTouched) setDefaultRange();
      seekAll(videos[0]?.currentTime ?? start);
      render();
    }
  }

  function removeAngle(i: number) {
    if (i === 0 || busy) return;
    angles.splice(i, 1);
    const v = videos.splice(i, 1)[0];
    v?.pause();
    v?.removeAttribute('src');
    v?.load();
    stage.querySelector(`.angle-cell[data-index="${i}"]`)?.remove();
    // Střihy na odebraný úhel pryč, vyšší úhly o jeden níž.
    cuts = cuts.filter((c) => c.angle !== i).map((c) => ({ ...c, angle: c.angle > i ? c.angle - 1 : c.angle }));
    if (audioAngle === i) audioAngle = 0;
    else if (audioAngle > i) audioAngle--;
    // Přečíslovat buňky.
    [...stage.querySelectorAll('.angle-cell')].forEach((cell, n) => {
      cell.setAttribute('data-index', String(n));
      (cell as HTMLElement).onclick = () => switchTo(n);
      const tag = cell.querySelector('.angle-tag') as HTMLElement | null;
      if (tag) {
        tag.textContent = `${n + 1} · ${label(n)}`;
        tag.style.setProperty('--angle', COLORS[n]);
      }
    });
    if (!rangeTouched) setDefaultRange();
    render();
  }

  function setDefaultRange() {
    const r = angles.length > 1 ? defaultRange(angles) : { start: 0, end: angles[0]?.durationSeconds ?? end };
    start = r.start;
    end = r.end;
    cuts = normalizeCuts(cuts, project());
  }

  // ---- přehrávání a střihy ------------------------------------------------------------------
  const master = () => videos[0];
  function togglePlay() {
    const m = master();
    if (!m) return;
    if (m.paused) {
      if (m.currentTime >= end - 0.05 || m.currentTime < start) m.currentTime = start;
      void m.play().catch(() => undefined);
    } else m.pause();
  }
  function refreshPlay() {
    const m = master();
    clear(playBtn);
    playBtn.append(icon(m && !m.paused ? 'pauseFilled' : 'play', 18));
  }
  function seekAll(time: number) {
    const m = master();
    if (!m) return;
    m.currentTime = Math.max(0, Math.min(angles[0].durationSeconds, time));
    for (let i = 1; i < videos.length; i++) {
      const local = m.currentTime + angles[i].offset;
      if (local >= 0 && local <= angles[i].durationSeconds) videos[i].currentTime = local;
    }
  }
  /** Přepnout na úhel teď (střih na místě přehrávání). */
  function switchTo(i: number) {
    if (i < 0 || i >= angles.length) return;
    const now = master()?.currentTime ?? start;
    const at = Math.max(start, Math.min(end, now));
    cuts = normalizeCuts([...cuts.filter((c) => Math.abs(c.at - at) > ANGLE_MIN_SEGMENT / 2), { at, angle: i }], project());
    render();
  }
  function removeNearestCut() {
    const now = master()?.currentTime ?? start;
    let best = -1;
    let dist = 1.5;
    cuts.forEach((c, i) => {
      if (Math.abs(c.at - now) < dist) {
        dist = Math.abs(c.at - now);
        best = i;
      }
    });
    if (best < 0) return;
    cuts = cuts.filter((_, i) => i !== best);
    render();
  }

  /** Smyčka: ostatní úhly drží krok s prvním (malý rozdíl rychlostí, velký skokem), aktivní úhel velký. */
  function tick() {
    if (closed) return;
    raf = requestAnimationFrame(tick);
    const m = master();
    if (!m) return;
    if (!m.paused && m.currentTime >= end) {
      m.pause();
      m.currentTime = end;
    }
    const time = m.currentTime;
    let active = angleAt(normalizeCuts(cuts, project()), time);
    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      const cell = v.parentElement as HTMLElement;
      const a = angles[i];
      const local = time + a.offset;
      const inside = i === 0 || (local >= 0 && local <= a.durationSeconds);
      if (!inside && i === active) active = 0;
      cell.querySelector('.angle-off')?.classList.toggle('hidden', inside);
      v.muted = i !== audioAngle || !inside;
      if (i === 0) continue;
      if (!inside) {
        if (!v.paused) v.pause();
        continue;
      }
      if (m.paused) {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - local) > 0.05 && !v.seeking) v.currentTime = local;
      } else {
        if (v.paused) void v.play().catch(() => undefined);
        const drift = v.currentTime - local;
        if (Math.abs(drift) > 0.25 && !v.seeking) v.currentTime = local;
        else v.playbackRate = m.playbackRate * Math.max(0.95, Math.min(1.05, 1 - drift * 0.5));
      }
    }
    stage.querySelectorAll('.angle-cell').forEach((cell, i) => cell.classList.toggle('big', i === active));
    const ph = timeline.querySelector('.angles-playhead') as HTMLElement | null;
    const total = angles[0]?.durationSeconds || 1;
    if (ph) ph.style.left = `${(time / total) * 100}%`;
    timeEl.textContent = `${fmt(time - start)} / ${fmt(end - start)}`;
    angleBtns.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', i === active));
  }

  // ---- časová osa -----------------------------------------------------------------------
  let dragCut: number | null = null;
  function timeAt(clientX: number): number {
    const r = timeline.getBoundingClientRect();
    const total = angles[0]?.durationSeconds || 1;
    return Math.max(0, Math.min(total, ((clientX - r.left) / Math.max(1, r.width)) * total));
  }
  timeline.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement;
    const idx = target.closest('.angles-cut')?.getAttribute('data-cut');
    if (idx !== null && idx !== undefined) {
      dragCut = Number(idx);
      timeline.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    seekAll(timeAt(e.clientX));
  });
  timeline.addEventListener('pointermove', (e) => {
    if (dragCut === null) return;
    const c = cuts[dragCut];
    if (!c) return;
    c.at = Math.max(start, Math.min(end, timeAt(e.clientX)));
    renderTimeline();
  });
  timeline.addEventListener('pointerup', () => {
    if (dragCut === null) return;
    dragCut = null;
    cuts = normalizeCuts(cuts, project());
    render();
  });

  function renderTimeline() {
    const total = angles[0]?.durationSeconds || 1;
    const pct = (s: number) => `${(Math.max(0, Math.min(total, s)) / total) * 100}%`;
    clear(timeline);
    timeline.append(h('div', { class: 'angles-dim', style: `left:0;width:${pct(start)}` }), h('div', { class: 'angles-dim', style: `left:${pct(end)};right:0` }));
    for (const s of segmentsOf(project())) {
      timeline.append(h('div', { class: 'angles-seg', style: `left:${pct(s.from)};width:calc(${pct(s.to)} - ${pct(s.from)});--angle:${COLORS[s.angle]}`, title: label(s.angle) }));
    }
    cuts.forEach((c, i) => {
      timeline.append(h('div', { class: 'angles-cut', 'data-cut': String(i), style: `left:${pct(c.at)};--angle:${COLORS[c.angle]}`, title: `${fmt(c.at - start)} → ${label(c.angle)}` }));
    });
    timeline.append(h('div', { class: 'angles-playhead' }));
    clear(lanes);
    angles.forEach((a, i) => {
      const c = coverage(a);
      lanes.append(h('div', { class: 'angles-lane' }, h('span', { class: 'angles-lane-bar', style: `left:${pct(c.from)};width:calc(${pct(c.to)} - ${pct(c.from)});--angle:${COLORS[i]}` })));
    });
  }

  // ---- panel úhlů ---------------------------------------------------------------------------
  function nudge(i: number, delta: number) {
    const a = angles[i];
    if (!a) return;
    a.offset = Math.round((a.offset + delta) * 1000) / 1000;
    seekAll(master()?.currentTime ?? start);
    render();
  }
  function renderList() {
    clear(list);
    angles.forEach((a, i) => {
      const badge = i === 0 ? t('anglesTimelineBase') : a.syncing ? t('anglesSyncing') : a.sync ? (a.sync.source === 'audio' ? t('anglesBadgeAudio', { percent: Math.round(a.sync.confidence * 100) }) : a.sync.source === 'time' ? t('anglesBadgeTime') : t('anglesBadgeNone')) : '';
      list.append(
        h(
          'div',
          { class: 'angles-row', 'data-index': String(i) },
          h('span', { class: 'angles-dot', style: `--angle:${COLORS[i]}` }, String(i + 1)),
          h('div', { class: 'stack grow', style: 'gap:2px;min-width:0' }, h('b', { class: 'angles-name' }, label(i)), h('span', { class: 'faint' }, [a.own ? t('anglesOwn') : t('anglesFriend'), `${Math.round(a.durationSeconds)} s`, badge].filter(Boolean).join(' · '))),
          i === 0
            ? null
            : h(
                'div',
                { class: 'row angles-offset', style: 'gap:4px' },
                h('button', { class: 'small quiet', title: '-0,1 s', onclick: () => nudge(i, -0.1) }, '−0,1'),
                h('button', { class: 'small quiet', title: '-0,01 s', onclick: () => nudge(i, -0.01) }, '−'),
                h('span', { class: 'angles-offset-value' }, `${a.offset >= 0 ? '+' : ''}${a.offset.toFixed(2)} s`),
                h('button', { class: 'small quiet', title: '+0,01 s', onclick: () => nudge(i, 0.01) }, '+'),
                h('button', { class: 'small quiet', title: '+0,1 s', onclick: () => nudge(i, 0.1) }, '+0,1'),
                h('button', { class: 'small quiet angles-resync', disabled: !!busy || a.syncing, title: t('anglesResync'), onclick: () => void syncAngle(i) }, icon('refresh', 14)),
                h('button', { class: 'small quiet angles-remove', disabled: !!busy, title: t('anglesRemove'), 'aria-label': t('anglesRemove'), onclick: () => removeAngle(i) }, icon('close', 13))
              )
        )
      );
    });
  }

  function render() {
    clear(angleBtns);
    angles.forEach((_, i) => angleBtns.append(h('button', { class: 'small quiet angles-pick', style: `--angle:${COLORS[i]}`, title: t('anglesSwitchHint', { n: i + 1 }), onclick: () => switchTo(i) }, h('span', { class: 'angles-dot' }, String(i + 1)), label(i))));
    clear(audioSelect);
    angles.forEach((_, i) => audioSelect.append(h('option', { value: String(i), selected: i === audioAngle }, `${i + 1} · ${label(i)}`)));
    renderTimeline();
    renderList();
    const full = angles.length >= ANGLES_MAX;
    box.querySelectorAll('.angles-add button, .angles-add input').forEach((el) => ((el as HTMLButtonElement).disabled = full || !!busy));
    saveBtn.disabled = angles.length < 2 || !!busy || angles.some((a) => a.syncing) || end - start < 1;
    box.classList.toggle('single', angles.length < 2);
  }

  function setStatus(text: string, warn = false) {
    status.textContent = text;
    status.classList.toggle('warn-text', warn);
  }

  // ---- export -----------------------------------------------------------------------------
  const offProgress = api.onProgress((p) => {
    if (p.id === 'angles' && busy === 'export') setStatus(t('anglesSaving', { percent: p.percent }));
  });
  const offDownload = api.onDownload((p) => {
    if (busy !== 'add') return;
    setStatus(p.phase === 'prepare' ? t('anglesKinePreparing') : p.percent >= 0 ? t('anglesKineDownloading', { percent: p.percent }) : t('anglesKineDownloadingNoSize'));
  });
  async function save() {
    if (busy || angles.length < 2) return;
    busy = 'export';
    master()?.pause();
    render();
    setStatus(t('anglesSaving', { percent: 0 }));
    try {
      const clip = await api.export(base.id, project());
      busy = null;
      close();
      options.onDone(clip);
    } catch (e) {
      busy = null;
      setStatus(t('anglesSaveFailed', { message: errorText(e, t) }), true);
      render();
    }
  }

  async function showNearby() {
    if (!nearbyBox.classList.contains('hidden')) {
      nearbyBox.classList.add('hidden');
      return;
    }
    clear(nearbyBox);
    nearbyBox.classList.remove('hidden');
    const items = await api.nearby(base.id).catch((): Nearby[] => []);
    if (items.length === 0) nearbyBox.append(h('span', { class: 'faint' }, t('anglesNearbyNone')));
    for (const c of items) {
      nearbyBox.append(
        h('button', { class: 'small quiet angles-nearby-item', onclick: () => { nearbyBox.classList.add('hidden'); void addAngle(() => api.fromClip(c.id)); } }, c.thumb ? h('img', { src: fileUrl(c.thumb), alt: '' }) : null, h('span', {}, c.title))
      );
    }
  }

  function onKey(e: KeyboardEvent) {
    const typing = e.target instanceof Element ? e.target.closest('input, textarea, select') : null;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (typing) return;
    if (/^[1-4]$/.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      switchTo(Number(e.key) - 1);
    } else if (e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      togglePlay();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      removeNearestCut();
    }
  }

  box.append(
    h(
      'div',
      { class: 'player-head' },
      h('div', { class: 'title icon-title' }, icon('camera', 16), h('span', {}, t('anglesTitle')), h('span', { class: 'faint', style: 'font-weight:400' }, ` · ${base.title}`)),
      h('button', { class: 'small quiet player-close', title: t('close'), 'aria-label': t('close'), onclick: () => close() }, icon('close', 14))
    ),
    h(
      'div',
      { class: 'angles-body' },
      h(
        'div',
        { class: 'angles-main stack', style: 'gap:10px' },
        stage,
        h('div', { class: 'row angles-transport', style: 'gap:10px;align-items:center' }, playBtn, timeEl, angleBtns),
        timeline,
        lanes,
        h(
          'div',
          { class: 'row angles-range', style: 'gap:8px;align-items:center' },
          h('button', { class: 'small quiet angles-start', onclick: () => { rangeTouched = true; start = Math.min(master()?.currentTime ?? 0, end - 1); cuts = normalizeCuts(cuts, project()); render(); } }, t('anglesStartHere')),
          h('button', { class: 'small quiet angles-end', onclick: () => { rangeTouched = true; end = Math.max(master()?.currentTime ?? end, start + 1); cuts = normalizeCuts(cuts, project()); render(); } }, t('anglesEndHere')),
          h('span', { class: 'faint' }, t('anglesKeysHint'))
        )
      ),
      h(
        'div',
        { class: 'angles-side stack', style: 'gap:12px' },
        h('div', { class: 'field' }, h('label', {}, t('anglesListLabel')), list),
        h(
          'div',
          { class: 'field angles-add' },
          h('label', {}, t('anglesAddLabel')),
          h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
            h('button', { class: 'small angles-add-file', onclick: () => void addAngle(() => api.pickFile()) }, icon('folder', 14), t('anglesFromFile')),
            h('button', { class: 'small quiet angles-add-nearby', onclick: () => void showNearby() }, icon('film', 14), t('anglesFromClips'))
          ),
          nearbyBox,
          h('div', { class: 'row', style: 'gap:6px' }, kineInput, h('button', { class: 'small quiet angles-add-kine', onclick: () => { const link = kineInput.value.trim(); if (link) void addAngle(() => api.fromKine(link)); } }, icon('link', 14), t('anglesFromKine'))),
          h('p', { class: 'hint', style: 'margin:0' }, t('anglesAddHint'))
        ),
        h('div', { class: 'field' }, h('label', {}, t('anglesAudioLabel')), audioSelect, h('p', { class: 'hint', style: 'margin:0' }, t('anglesAudioHint')))
      )
    ),
    h('div', { class: 'upload-foot' }, status, h('div', { class: 'row' }, h('button', { class: 'quiet', onclick: () => close() }, t('cancel')), saveBtn))
  );

  angles.push({
    file: base.file,
    title: base.title,
    offset: 0,
    durationSeconds: base.durationSeconds,
    width: base.width,
    height: base.height,
    fps: null,
    hasAudio: (base.audioTracks?.length ?? 1) > 0,
    own: true,
    owner: null,
    startedAt: null,
  });
  addVideo(angles[0], 0);
  // Skutečné údaje o mém klipu (snímky, zvuk, kdy začal) - z hlavního procesu.
  void api.fromClip(base.id).then((info) => {
    if (closed) return;
    Object.assign(angles[0], { fps: info.fps, hasAudio: info.hasAudio, startedAt: info.startedAt, width: info.width, height: info.height });
    if (info.durationSeconds > 0) angles[0].durationSeconds = info.durationSeconds;
    if (!rangeTouched) setDefaultRange();
    render();
  }).catch(() => undefined);
  setDefaultRange();
  refreshPlay();
  render();
  setStatus(t('anglesIntro'));
  document.body.append(overlay);
  document.addEventListener('keydown', onKey, true);
  raf = requestAnimationFrame(tick);
  return handle;
}
