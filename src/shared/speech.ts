/**
 * Rozpoznávání řeči v počítači (titulky, hlasy): seznam modelů ke stažení, zprávy mezi
 * hlavním procesem a procesem s modelem (src/main/speechWorker.ts) a složení dokumentu
 * titulků z toho, co model slyšel.
 *
 * Všechno běží v počítači hráče - zvuk ani text nikam neodchází. Modely se stáhnou jednou
 * (asi 600 MB) z vydání projektu sherpa-onnx na GitHubu a ověří se otiskem SHA-256.
 *
 * Čistá logika - má test (tests/speech.test.mjs).
 */
import { DEFAULT_SUB_STYLE, SUB_FX, SUB_ME, SUB_OTHERS, centroid, clusterVoices, matchVoices, speakerColor, type SubLine, type SubSpeaker, type SubStyle, type SubtitleDoc, type VoiceProfile } from './subtitles';

export const SPEECH_SAMPLE_RATE = 16000;
/** Dlouhý záznam se zpracovává po kusech (paměť) - sekundy. */
export const SPEECH_CHUNK_SECONDS = 300;
/** Úsek kratší než tohle nemá otisk hlasu (je nespolehlivý). */
export const SPEECH_VOICE_MIN_SECONDS = 1.0;

export type SpeechModelId = 'asr' | 'vad' | 'speaker';
export type SpeechModelSpec = {
  id: SpeechModelId;
  url: string;
  bytes: number;
  sha256: string;
  /** Archiv .tar.bz2 (rozbalí se), jinak jeden soubor. */
  archive: boolean;
  /** Soubory, které po instalaci musí ležet ve složce modelů. */
  files: string[];
};

const RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
export const SPEECH_MODELS: Record<SpeechModelId, SpeechModelSpec> = {
  // Whisper large-v3-turbo (8bit): česky a slovensky rozumí i přes křik ve hře; menší modely ne.
  asr: {
    id: 'asr',
    url: `${RELEASES}/asr-models/sherpa-onnx-whisper-turbo.tar.bz2`,
    bytes: 563790207,
    sha256: 'b11acbbcd660b44a8e0df33724feb5aaa709cf65668f2823d59f656312544f22',
    archive: true,
    files: ['sherpa-onnx-whisper-turbo/turbo-encoder.int8.onnx', 'sherpa-onnx-whisper-turbo/turbo-decoder.int8.onnx', 'sherpa-onnx-whisper-turbo/turbo-tokens.txt'],
  },
  vad: {
    id: 'vad',
    url: `${RELEASES}/asr-models/silero_vad.onnx`,
    bytes: 643854,
    sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
    archive: false,
    files: ['silero_vad.onnx'],
  },
  speaker: {
    id: 'speaker',
    // Pozor: "recongition" je překlep v názvu vydání na GitHubu, ne tady.
    url: `${RELEASES}/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx`,
    bytes: 29596979,
    sha256: '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5',
    archive: false,
    files: ['3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'],
  },
};
export const SPEECH_MODEL_ORDER: SpeechModelId[] = ['vad', 'speaker', 'asr'];
export const SPEECH_DOWNLOAD_BYTES = SPEECH_MODEL_ORDER.reduce((sum, id) => sum + SPEECH_MODELS[id].bytes, 0);

/** Jazyky, které jdou vybrat ručně (kód Whisperu). Výchozí je 'auto' - jazyk se pozná z řeči. */
export const SPEECH_LANGUAGES = ['cs', 'sk', 'en', 'de', 'pl', 'es', 'fr', 'uk'] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number];
/**
 * Nastavení jazyka řeči -> 'auto' nebo kód jazyka. Starší hodnota 'app' (jazyk appky) se bere
 * jako 'auto': appka v angličtině přepisovala česky mluvené klipy anglicky.
 */
export function speechLanguageOf(setting: unknown): SpeechLanguage | 'auto' {
  return (SPEECH_LANGUAGES as readonly string[]).includes(String(setting)) ? (String(setting) as SpeechLanguage) : 'auto';
}

export type SpeechStatus = {
  /** ready = modely jsou stažené; missing = chybí (nabídnout stažení); downloading = stahuje se. */
  state: 'ready' | 'missing' | 'downloading' | 'error';
  /** Kolik zbývá stáhnout (bajty) - pro text na tlačítku. */
  missingBytes: number;
  percent?: number;
  error?: string;
};

// ---- zprávy pro proces s modelem ---------------------------------------------------------------

export type SpeechTrackKind = 'mic' | 'game' | 'mix';
/** `noise` = je tam slyšet hlas, ale řeč to není (smích, řev) - text je prázdný; hodí se jen pro hlášky. */
export type SpeechSegment = { t0: number; t1: number; text: string; emb?: number[] | null; noise?: boolean };
export type SpeechTrackResult = { kind: SpeechTrackKind; segments: SpeechSegment[] };

export type SpeechRunMessage = {
  type: 'run';
  id: string;
  models: { encoder: string; decoder: string; tokens: string; vad: string; speaker: string | null };
  /** Soubory WAV 16 kHz mono; `offset` = kde kus v klipu začíná (sekundy). */
  tracks: { kind: SpeechTrackKind; wav: string; voices: boolean }[];
  offset: number;
  /** Kód jazyka (cs, en...), nebo 'auto' = poznat z řeči. */
  language: string;
  /** Jazyk appky - rozhodne, když rozpoznání jazyka vyjde nerozhodně. */
  hint?: string;
  threads: number;
};
/** Rozbalit archiv modelu: jen soubory `files` (cesty uvnitř archivu) do složky `dir`. */
export type SpeechExtractMessage = { type: 'extract'; id: string; archive: string; dir: string; files: string[] };
export type SpeechInMessage = SpeechRunMessage | SpeechExtractMessage | { type: 'stop' };
export type SpeechOutMessage =
  | { type: 'ready' }
  | { type: 'extracted'; id: string }
  | { type: 'progress'; id: string; done: number; total: number }
  | { type: 'result'; id: string; tracks: SpeechTrackResult[]; language?: string }
  | { type: 'error'; id: string; message: string };

// ---- z rozpoznané řeči dokument titulků --------------------------------------------------------

/**
 * Věty, které si Whisper vymýšlí na tichu a šumu (naučil se je z titulků k filmům), a popisy
 * zvuků v závorkách / hvězdičkách. To není řeč - do titulků nepatří. Skutečná slova se nemažou nikdy.
 */
const HALLUCINATIONS = [/^titulky\b/i, /amara\.org/i, /^www\./i, /^subtitles by\b/i, /^thanks for watching/i, /^napisy\b/i, /^untertitel\b/i];
export function isNotSpeech(text: string): boolean {
  const t = text.trim();
  if (t === '' || /^[.…!?,\-–—\s]+$/.test(t)) return true;
  if (/^[*([♪]/.test(t)) return true;
  return HALLUCINATIONS.some((re) => re.test(t));
}

/**
 * Dlouhý úsek rozdělí na řádky, které se dají přečíst (nejvýš `maxChars` znaků): dělí se
 * za interpunkcí, jinak na mezeře; čas se rozdělí podle délky textu. Slova se nemění.
 */
export function splitLongSegment(seg: { t0: number; t1: number; text: string }, maxChars = 64): { t0: number; t1: number; text: string }[] {
  const text = seg.text.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return [{ t0: seg.t0, t1: seg.t1, text }];
  const words = text.split(' ');
  const parts: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    // Za tečkou / čárkou se dělí dřív (od poloviny délky), jinde až na hraně.
    const breakHere = cur !== '' && (next.length > maxChars || (cur.length >= maxChars / 2 && /[.!?…,;:]$/.test(cur) && next.length > maxChars * 0.75));
    if (breakHere) {
      parts.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) parts.push(cur);
  const total = parts.reduce((s, p) => s + p.length, 0) || 1;
  const out: { t0: number; t1: number; text: string }[] = [];
  let t = seg.t0;
  parts.forEach((p, i) => {
    const t1 = i === parts.length - 1 ? seg.t1 : t + ((seg.t1 - seg.t0) * p.length) / total;
    out.push({ t0: Math.round(t * 100) / 100, t1: Math.round(t1 * 100) / 100, text: p });
    t = t1;
  });
  return out;
}

/**
 * Hlášky místo titulků tam, kde se mluví, ale není rozumět (lidi přes sebe, řev, smích).
 * Podle jazyka řeči; co tu není, vezme angličtinu.
 */
export const FUNNY_SOUNDS: Record<string, readonly string[]> = {
  cs: ['řev opic', 'všichni naráz', 'nesrozumitelný řev', 'chaos', 'zvuky džungle', 'hádka slepic', 'bojový pokřik', 'tohle nikdo nerozluští', 'kolektivní zmatek', 'někdo něco řekl'],
  sk: ['rev opíc', 'všetci naraz', 'nezrozumiteľný rev', 'chaos', 'zvuky džungle', 'hádka sliepok', 'bojový pokrik', 'toto nikto nerozlúšti', 'kolektívny zmätok', 'niekto niečo povedal'],
  en: ['monkey noises', 'everyone at once', 'unintelligible screaming', 'chaos', 'jungle sounds', 'chicken argument', 'battle cry', 'nobody will ever decode this', 'collective confusion', 'someone said something'],
  de: ['Affengebrüll', 'alle gleichzeitig', 'unverständliches Geschrei', 'Chaos', 'Dschungelgeräusche', 'Hühnerstreit', 'Schlachtruf', 'das entziffert niemand', 'kollektive Verwirrung', 'jemand hat etwas gesagt'],
  pl: ['ryk małp', 'wszyscy naraz', 'niezrozumiały wrzask', 'chaos', 'odgłosy dżungli', 'kłótnia kur', 'okrzyk bojowy', 'tego nikt nie rozszyfruje', 'zbiorowe zamieszanie', 'ktoś coś powiedział'],
  es: ['gritos de monos', 'todos a la vez', 'gritos incomprensibles', 'caos', 'sonidos de la selva', 'pelea de gallinas', 'grito de guerra', 'esto no lo descifra nadie', 'confusión colectiva', 'alguien dijo algo'],
  fr: ['cris de singes', 'tout le monde en même temps', 'hurlements incompréhensibles', 'chaos', 'bruits de jungle', 'dispute de poules', 'cri de guerre', 'personne ne déchiffrera ça', 'confusion collective', 'quelqu’un a dit quelque chose'],
  uk: ['рев мавп', 'усі одночасно', 'нерозбірливий крик', 'хаос', 'звуки джунглів', 'сварка курей', 'бойовий клич', 'цього ніхто не розшифрує', 'колективне сум’яття', 'хтось щось сказав'],
};
export function funnySound(language: string, n: number): string {
  const list = FUNNY_SOUNDS[language] ?? FUNNY_SOUNDS.en;
  return list[((n % list.length) + list.length) % list.length];
}

/**
 * Místa, kde je slyšet hlas, ale řeč to není (smích, řev, výkřiky přes sebe): co citlivější hlídání
 * hlasu (`loose`) našlo navíc proti úsekům řeči (`speech`), aspoň 0,8 s dlouhé a aspoň skoro tak
 * hlasité jako běžná řeč v té stopě - tichý přeslech a šum tak vypadnou. Všechno ve vzorcích;
 * `rms(start, end)` vrací hlasitost úseku (0-1).
 */
export function voiceNoiseRanges(
  loose: readonly { start: number; end: number }[],
  speech: readonly { start: number; end: number }[],
  sampleRate: number,
  rms: (start: number, end: number) => number
): { start: number; end: number }[] {
  const minLength = Math.round(0.8 * sampleRate);
  const maxLength = Math.round(6 * sampleRate);
  const margin = Math.round(0.15 * sampleRate);
  const spoken = [...speech].sort((a, b) => a.start - b.start);
  const speechSamples = spoken.reduce((sum, r) => sum + Math.max(0, r.end - r.start), 0);
  // Hlasitost běžné řeči ve stopě (vážená délkou); bez řeči aspoň pevná mez, ať nevyleze šum.
  const level = speechSamples > 0 ? spoken.reduce((sum, r) => sum + rms(r.start, r.end) * Math.max(0, r.end - r.start), 0) / speechSamples : 0;
  const floor = Math.max(0.02, level * 0.8);
  const out: { start: number; end: number }[] = [];
  const take = (start: number, end: number) => {
    if (end - start < minLength) return;
    const stop = Math.min(end, start + maxLength);
    if (rms(start, stop) >= floor) out.push({ start, end: stop });
  };
  for (const r of loose) {
    let cur = r.start;
    for (const s of spoken) {
      const a = s.start - margin;
      const b = s.end + margin;
      if (b <= cur || a >= r.end) continue;
      take(cur, a);
      cur = Math.max(cur, b);
    }
    take(cur, r.end);
  }
  return out;
}

/**
 * Vypadá text jako rozsypaný čaj? (Model slyšel řeč, ale nerozuměl: nevyšlo z ní ani slovo, nebo
 * opakuje písmeno, slabiku či slovo pořád dokola - tak se u něj pozná, že si vymýšlí.) Jen pro
 * režim s hláškami - bez něj zůstává v titulcích přesně to, co model napsal.
 *
 * Schválně opatrné: "Neeee!", "hahaha" nebo "go go go" jsou normální řeč a zůstávají, jak jsou.
 */
export function looksGarbled(text: string, _seconds = 0): boolean {
  const t = text.trim();
  // Ani jedno slovo (jen tečky, pomlčka, jedno písmeno).
  if ((t.match(/\p{L}/gu) ?? []).length < 2) return true;
  if (/(.)\1{9,}/u.test(t)) return true;
  if (/(\p{L}{2,})(?:[\s,.!?-]+\1){5,}/iu.test(t)) return true;
  if (/(\p{L}{2,3})\1{6,}/iu.test(t)) return true;
  return false;
}

export type BuildDocOptions = {
  language: string;
  /** Kolik dalších lidí mluví (hráč to ví); null = odhadnout. */
  people: number | null;
  profiles: readonly VoiceProfile[];
  style?: SubStyle;
  /** Jména: já, "Hlas 2", ostatní. */
  names: { me: string; voice: (n: number) => string; others: string };
  /** Kde se mluví, ale není rozumět, dát hlášku ("řev opic") místo ničeho. */
  funny?: boolean;
};

/** Práh podobnosti, nad kterým se dva úseky berou za stejný hlas (herní zvuk je zašuměný - nízko). */
export const VOICE_CLUSTER_THRESHOLD = 0.3;
export const VOICE_PROFILE_THRESHOLD = 0.42;
const VOICE_MAX_AUTO = 6;

/**
 * Dokument titulků z rozpoznané řeči. Mikrofon = já (spolehlivě, je to vlastní stopa),
 * herní zvuk / smíchaná stopa = ostatní rozdělení podle otisku hlasu; co se rozdělit nedá,
 * zůstane jako "ostatní". Vrací i otisky skupin, aby šel hlas po pojmenování zapamatovat.
 */
export function buildSubtitleDoc(tracks: readonly SpeechTrackResult[], o: BuildDocOptions): { doc: SubtitleDoc; voiceprints: Record<string, number[]> } {
  const speakers: SubSpeaker[] = [];
  const lines: SubLine[] = [];
  const voiceprints: Record<string, number[]> = {};
  let counter = 0;
  let fxCount = 0;
  let lastFxEnd = -10;
  /** Úsek, kde se mluví, ale titulek z něj není: popis zvuku od modelu se nechá, jinak hláška. */
  const addFx = (seg: SpeechSegment) => {
    if (!o.funny || seg.t1 - seg.t0 < 0.7 || seg.t0 < lastFxEnd + 2.5) return;
    const raw = seg.text.trim();
    const described = /^[*([♪]/.test(raw) ? raw.replace(/^[*([♪\s]+|[*)\]♪\s.]+$/g, '') : '';
    const text = described.length >= 2 && described.length <= 40 ? described.toLocaleLowerCase() : funnySound(o.language, fxCount++ + Math.floor(seg.t0));
    lines.push({ id: `l${counter++}`, t0: seg.t0, t1: Math.min(seg.t1, seg.t0 + 4), text: `*${text}*`, speaker: SUB_FX, fx: true });
    lastFxEnd = seg.t1;
  };
  const unclear = (seg: SpeechSegment) => isNotSpeech(seg.text) || (o.funny === true && looksGarbled(seg.text, seg.t1 - seg.t0));
  const add = (seg: SpeechSegment, speaker: string) => {
    if (unclear(seg)) return;
    for (const part of splitLongSegment(seg)) lines.push({ id: `l${counter++}`, t0: part.t0, t1: part.t1, text: part.text, speaker });
  };
  const mic = tracks.filter((t) => t.kind === 'mic').flatMap((t) => t.segments);
  if (mic.some((s) => !isNotSpeech(s.text))) {
    speakers.push({ id: SUB_ME, name: o.names.me, color: speakerColor(0), voice: null });
    for (const seg of mic) add(seg, SUB_ME);
  }
  const rest = tracks.filter((t) => t.kind !== 'mic').flatMap((t) => t.segments).filter((s) => !unclear(s));
  const withVoice = rest.filter((s) => Array.isArray(s.emb) && s.emb.length > 0);
  const groupOf = new Map<SpeechSegment, number>();
  if (withVoice.length > 0) {
    const max = o.people && o.people > 0 ? Math.min(o.people, 10) : null;
    const labels = clusterVoices(
      withVoice.map((s) => s.emb as number[]),
      { threshold: VOICE_CLUSTER_THRESHOLD, maxClusters: max, minSize: withVoice.length >= 6 ? 2 : 1, attach: 0.15 }
    );
    let count = labels.reduce((m, l) => Math.max(m, l + 1), 0);
    // Bez zadaného počtu nejvýš pár hlasů - zbytek jsou spíš zvuky hry než další lidi.
    if (!max && count > VOICE_MAX_AUTO) count = VOICE_MAX_AUTO;
    withVoice.forEach((s, i) => {
      if (labels[i] >= 0 && labels[i] < count) groupOf.set(s, labels[i]);
    });
    const cents: number[][] = [];
    for (let g = 0; g < count; g++) cents.push(centroid(withVoice.filter((s) => groupOf.get(s) === g).map((s) => s.emb as number[])));
    const matched = matchVoices(cents, o.profiles, VOICE_PROFILE_THRESHOLD);
    for (let g = 0; g < count; g++) {
      const id = `s${g + 1}`;
      const profile = matched[g];
      speakers.push({ id, name: profile?.name ?? o.names.voice(g + 1), color: profile?.color ?? speakerColor(speakers.length), voice: profile?.id ?? null });
      voiceprints[id] = cents[g];
    }
  }
  let usedOthers = false;
  // Krátké úseky bez otisku: nejspíš mluví ten samý, kdo mluvil těsně předtím / potom (do 1,5 s).
  const sorted = [...rest].sort((a, b) => a.t0 - b.t0);
  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    let g = groupOf.get(seg);
    if (g === undefined) {
      const near = [sorted[i - 1], sorted[i + 1]]
        .filter((n): n is SpeechSegment => !!n && groupOf.has(n))
        .map((n) => ({ n, gap: Math.max(0, n.t0 > seg.t0 ? n.t0 - seg.t1 : seg.t0 - n.t1) }))
        .sort((a, b) => a.gap - b.gap)[0];
      if (near && near.gap <= 1.5 && !(Array.isArray(seg.emb) && seg.emb.length > 0)) g = groupOf.get(near.n);
    }
    if (g === undefined) {
      usedOthers = true;
      add(seg, SUB_OTHERS);
    } else add(seg, `s${g + 1}`);
  }
  // Hlášky tam, kde nebylo rozumět - jen když přes ten čas neleží skutečný titulek z jiné stopy.
  const spoken = lines.map((l) => [l.t0, l.t1] as const);
  const allUnclear = tracks.flatMap((t) => t.segments).filter((s) => unclear(s)).sort((a, b) => a.t0 - b.t0);
  for (const seg of allUnclear) {
    // Hlasitý smích nebo řev (noise) dostane hlášku, i když zrovna mluví někdo jiný - ty dva řádky se
    // v obraze snesou. Úsek "řeči" bez textu pod cizím titulkem bývá jen přeslech do mikrofonu.
    const covered = !seg.noise && spoken.some(([a, b]) => Math.min(b, seg.t1) - Math.max(a, seg.t0) > (seg.t1 - seg.t0) * 0.5);
    if (!covered) addFx(seg);
  }
  if (usedOthers || speakers.length === 0) speakers.push({ id: SUB_OTHERS, name: o.names.others, color: speakerColor(9), voice: null });
  if (lines.some((l) => l.fx)) speakers.push({ id: SUB_FX, name: '', color: speakerColor(8), voice: null });
  lines.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  return { doc: { version: 1, language: o.language, lines, speakers, style: o.style ?? { ...DEFAULT_SUB_STYLE }, burn: true }, voiceprints };
}

/**
 * Které zvukové stopy klipu se přepisují: mikrofon zvlášť (= já), hlasy ostatních ze stopy
 * chatu (když ji klip má), jinak z herního zvuku; klip s jedinou stopou celý najednou.
 */
export function speechTracksFor(audioTracks: readonly string[] | null | undefined): { kind: SpeechTrackKind; index: number; voices: boolean }[] {
  const tracks = audioTracks ?? [];
  const out: { kind: SpeechTrackKind; index: number; voices: boolean }[] = [];
  const mic = tracks.indexOf('mic');
  const chat = tracks.indexOf('chat');
  const game = tracks.indexOf('game');
  if (mic >= 0) out.push({ kind: 'mic', index: mic, voices: false });
  if (chat >= 0) out.push({ kind: 'game', index: chat, voices: true });
  else if (game >= 0) out.push({ kind: 'game', index: game, voices: true });
  if (out.length === 0) out.push({ kind: 'mix', index: Math.max(0, tracks.indexOf('mix')), voices: true });
  return out;
}

/** Kolik vteřin řeči se přepisuje najednou (model bere nejvýš 30 s; víc slov pohromadě = lepší porozumění). */
export const SPEECH_GROUP_SECONDS = 26;
/** Ticho vložené mezi úseky řeči, které se přepisují najednou (vteřiny). */
export const SPEECH_GROUP_GAP = 0.35;

/** Úseky řeči do skupin pro jeden průchod modelem: za sebou, dohromady nejvýš `maxSeconds` řeči. */
export function groupRanges<T extends { start: number; end: number }>(ranges: readonly T[], sampleRate: number, maxSeconds = SPEECH_GROUP_SECONDS, maxCount = 14): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let seconds = 0;
  for (const r of ranges) {
    const len = (r.end - r.start) / sampleRate + SPEECH_GROUP_GAP;
    if (cur.length > 0 && (seconds + len > maxSeconds || cur.length >= maxCount)) {
      out.push(cur);
      cur = [];
      seconds = 0;
    }
    cur.push(r);
    seconds += len;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/**
 * Text přepsaný najednou z několika úseků řeči rozdělí zpátky mezi úseky. Úsek řeči končí
 * pauzou a pauza bývá na konci věty - proto se text nejdřív rozdělí na věty (za tečkou,
 * otazníkem..., nebo před slovem s velkým písmenem) a celé věty se pak přidělí úsekům tak, aby
 * množství textu co nejlíp sedělo na délku úseku. Každý úsek dostane aspoň jednu větu, když
 * jich je dost; když ne, dělí se věty na čárkách a nakonec mezi slovy. Slova se nemění ani
 * nepřehazují.
 */
export function distributeText(text: string, durations: readonly number[]): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const n = durations.length;
  if (n === 0) return [];
  if (n === 1 || words.length === 0) return [words.join(' '), ...new Array<string>(Math.max(0, n - 1)).fill('')];
  // Věty jako seznamy slov.
  let units: string[][] = [];
  for (const w of words) {
    const prev = units[units.length - 1];
    const prevWord = prev?.[prev.length - 1];
    const starts = !prev || /[.!?…]$/.test(prevWord ?? '') || (/^\p{Lu}/u.test(w) && !/[,;:]$/.test(prevWord ?? ''));
    if (starts) units.push([w]);
    else prev.push(w);
  }
  // Málo vět na tolik úseků: nejdelší větu rozdělit (na čárce nejblíž středu, jinak v půlce).
  while (units.length < n) {
    let longest = -1;
    for (let i = 0; i < units.length; i++) if (units[i].length > 1 && (longest < 0 || units[i].join(' ').length > units[longest].join(' ').length)) longest = i;
    if (longest < 0) break;
    const u = units[longest];
    const mid = u.length / 2;
    let cut = Math.max(1, Math.round(mid));
    let bestComma = -1;
    for (let k = 1; k < u.length; k++) if (/[,;:]$/.test(u[k - 1]) && (bestComma < 0 || Math.abs(k - mid) < Math.abs(bestComma - mid))) bestComma = k;
    if (bestComma > 0) cut = bestComma;
    units.splice(longest, 1, u.slice(0, cut), u.slice(cut));
  }
  const len = units.map((u) => u.join(' ').length + 1);
  const total = len.reduce((a, b) => a + b, 0);
  const totalDur = durations.reduce((a, d) => a + Math.max(0.05, d), 0);
  const expected = durations.map((d) => (Math.max(0.05, d) / totalDur) * total);
  const U = units.length;
  const prefix = [0];
  for (const l of len) prefix.push(prefix[prefix.length - 1] + l);
  const mustFill = U >= n;
  // dp[i][j] = nejmenší chyba, když prvních i úseků dostalo prvních j vět.
  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(U + 1).fill(INF));
  const from: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(U + 1).fill(0));
  dp[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= U; j++) {
      for (let k = 0; k <= j; k++) {
        if (dp[i - 1][k] === INF) continue;
        if (mustFill && k === j) continue;
        const chars = prefix[j] - prefix[k];
        const cost = dp[i - 1][k] + (chars - expected[i - 1]) ** 2;
        if (cost <= dp[i][j]) {
          dp[i][j] = cost;
          from[i][j] = k;
        }
      }
    }
  }
  const out = new Array<string>(n).fill('');
  let j = U;
  for (let i = n; i >= 1; i--) {
    const k = from[i][j];
    out[i - 1] = units.slice(k, j).map((u) => u.join(' ')).join(' ');
    j = k;
  }
  return out;
}
