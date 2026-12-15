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
import { DEFAULT_SUB_STYLE, SUB_ENGINE, SUB_FX, SUB_ME, SUB_OTHERS, centroid, clusterVoices, matchVoices, speakerColor, type SubEvent, type SubEventKind, type SubLine, type SubSpeaker, type SubStyle, type SubtitleDoc, type VoiceProfile } from './subtitles';

export const SPEECH_SAMPLE_RATE = 16000;
/** Dlouhý záznam se zpracovává po kusech (paměť) - sekundy. */
export const SPEECH_CHUNK_SECONDS = 300;
/** Úsek kratší než tohle nemá otisk hlasu (je nespolehlivý). */
export const SPEECH_VOICE_MIN_SECONDS = 1.0;

export type SpeechModelId = 'asr' | 'asrBig' | 'vad' | 'speaker' | 'tag';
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
  // Whisper large-v3 (8bit) - volba "Přesnější přepis". Na nahrávkách z her zkomolí znatelně míň
  // slov (hlavně u čistého hlasu z mikrofonu), ale je asi desetkrát pomalejší a dvakrát větší.
  // Stahuje se, jen když si ho hráč zapne.
  asrBig: {
    id: 'asrBig',
    url: `${RELEASES}/asr-models/sherpa-onnx-whisper-large-v3.tar.bz2`,
    bytes: 1068482488,
    sha256: '2d0e134b3b5fc4a0533baf24a0c9d473b629aa47f030af0a165a05f461df7a03',
    archive: true,
    files: ['sherpa-onnx-whisper-large-v3/large-v3-encoder.int8.onnx', 'sherpa-onnx-whisper-large-v3/large-v3-decoder.int8.onnx', 'sherpa-onnx-whisper-large-v3/large-v3-tokens.txt'],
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
  // Model na zvuky (CED tiny, AudioSet): pozná řeč, smích, křik, střelbu, hudbu. Díky němu se
  // nepřepisuje zvuk hry, který hlídání řeči splete s hlasem, a hlášky sedí na to, co je slyšet.
  tag: {
    id: 'tag',
    url: `${RELEASES}/audio-tagging-models/sherpa-onnx-ced-tiny-audio-tagging-2024-04-19.tar.bz2`,
    bytes: 28531989,
    sha256: '84baf315b57d61aa69480c4fee878dab54cbc7be3e877db334e65d8b087e23c3',
    archive: true,
    files: ['sherpa-onnx-ced-tiny-audio-tagging-2024-04-19/model.int8.onnx', 'sherpa-onnx-ced-tiny-audio-tagging-2024-04-19/class_labels_indices.csv'],
  },
};
/** Všechno, co se stahuje (v tomhle pořadí). */
export const SPEECH_MODEL_ORDER: SpeechModelId[] = ['vad', 'speaker', 'tag', 'asr'];
/**
 * Bez těchhle přepis nejde. Model na zvuky ('tag') je navíc: kdo má modely stažené ze starší
 * verze, přepisuje dál a malý model se mu dotáhne sám na pozadí (SpeechEngine.fetchOptional).
 */
export const SPEECH_REQUIRED: SpeechModelId[] = ['vad', 'speaker', 'asr'];
/**
 * Které modely platí pro zvolenou přesnost: `asr` = model, který přepisuje, `required` = bez čeho
 * přepis nejde, `order` = co se stahuje (v tomhle pořadí). Přesnější přepis mění jen model řeči.
 */
export function speechModelSet(accurate: boolean): { asr: SpeechModelId; required: SpeechModelId[]; order: SpeechModelId[] } {
  const asr: SpeechModelId = accurate ? 'asrBig' : 'asr';
  return { asr, required: SPEECH_REQUIRED.map((id) => (id === 'asr' ? asr : id)), order: SPEECH_MODEL_ORDER.map((id) => (id === 'asr' ? asr : id)) };
}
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
/**
 * `noise` = není to přepsaná řeč, ale zvuk (text je prázdný): `sound` říká jaký - smích a křik se
 * hodí pro hlášky v titulcích, všechny druhy pro plán sestřihu. Bez `sound` (starší postup bez
 * modelu na zvuky) je to "hlasitý hlas beze slov".
 */
export type SpeechSegment = { t0: number; t1: number; text: string; emb?: number[] | null; noise?: boolean; sound?: SubEventKind };
export type SpeechTrackResult = { kind: SpeechTrackKind; segments: SpeechSegment[] };

export type SpeechRunMessage = {
  type: 'run';
  id: string;
  /** `tag` + `tagLabels` = model na zvuky a jeho seznam tříd; null, když (ještě) není stažený. */
  models: { encoder: string; decoder: string; tokens: string; vad: string; speaker: string | null; tag?: string | null; tagLabels?: string | null };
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
/** Jen úseky řeči ve stopách (Kine AI Pro) - stačí model hlídání řeči `vad`. */
export type SpeechRangesMessage = { type: 'ranges'; id: string; vad: string; tracks: { kind: SpeechTrackKind; wav: string }[]; offset: number };
export type SpeechInMessage = SpeechRunMessage | SpeechExtractMessage | SpeechRangesMessage | { type: 'stop' };
export type SpeechOutMessage =
  | { type: 'ready' }
  | { type: 'extracted'; id: string }
  | { type: 'progress'; id: string; done: number; total: number }
  | { type: 'result'; id: string; tracks: SpeechTrackResult[]; language?: string }
  | { type: 'ranges'; id: string; tracks: { kind: SpeechTrackKind; ranges: { t0: number; t1: number }[] }[] }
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
 * Hlášky místo titulků tam, kde je slyšet hlas, ale není mu rozumět. Podle toho, co to je:
 * `laugh` smích, `shout` křik a řev, `voices` řeč, ze které nevyšlo ani slovo (lidi přes sebe,
 * mumlání). Podle jazyka řeči; co tu není, vezme angličtinu.
 */
export type FunnyKind = 'laugh' | 'shout' | 'voices';
export const FUNNY_SOUNDS: Record<string, Record<FunnyKind, readonly string[]>> = {
  cs: {
    laugh: ['smích', 'výbuch smíchu', 'chechot', 'záchvat smíchu', 'smích až k slzám'],
    shout: ['řev opic', 'bojový pokřik', 'nesrozumitelný řev', 'zvuky džungle', 'chaos'],
    voices: ['všichni naráz', 'hádka slepic', 'tohle nikdo nerozluští', 'kolektivní zmatek', 'někdo něco řekl'],
  },
  sk: {
    laugh: ['smiech', 'výbuch smiechu', 'rehot', 'záchvat smiechu', 'smiech až k slzám'],
    shout: ['rev opíc', 'bojový pokrik', 'nezrozumiteľný rev', 'zvuky džungle', 'chaos'],
    voices: ['všetci naraz', 'hádka sliepok', 'toto nikto nerozlúšti', 'kolektívny zmätok', 'niekto niečo povedal'],
  },
  en: {
    laugh: ['laughter', 'burst of laughter', 'cackling', 'laughing fit', 'crying with laughter'],
    shout: ['monkey noises', 'battle cry', 'unintelligible screaming', 'jungle sounds', 'chaos'],
    voices: ['everyone at once', 'chicken argument', 'nobody will ever decode this', 'collective confusion', 'someone said something'],
  },
  de: {
    laugh: ['Gelächter', 'Lachanfall', 'Gekicher', 'schallendes Lachen', 'Tränen vor Lachen'],
    shout: ['Affengebrüll', 'Schlachtruf', 'unverständliches Geschrei', 'Dschungelgeräusche', 'Chaos'],
    voices: ['alle gleichzeitig', 'Hühnerstreit', 'das entziffert niemand', 'kollektive Verwirrung', 'jemand hat etwas gesagt'],
  },
  pl: {
    laugh: ['śmiech', 'wybuch śmiechu', 'rechot', 'atak śmiechu', 'śmiech do łez'],
    shout: ['ryk małp', 'okrzyk bojowy', 'niezrozumiały wrzask', 'odgłosy dżungli', 'chaos'],
    voices: ['wszyscy naraz', 'kłótnia kur', 'tego nikt nie rozszyfruje', 'zbiorowe zamieszanie', 'ktoś coś powiedział'],
  },
  es: {
    laugh: ['risas', 'carcajadas', 'ataque de risa', 'risa floja', 'llorando de risa'],
    shout: ['gritos de monos', 'grito de guerra', 'gritos incomprensibles', 'sonidos de la selva', 'caos'],
    voices: ['todos a la vez', 'pelea de gallinas', 'esto no lo descifra nadie', 'confusión colectiva', 'alguien dijo algo'],
  },
  fr: {
    laugh: ['rires', 'éclat de rire', 'fou rire', 'gloussements', 'mort de rire'],
    shout: ['cris de singes', 'cri de guerre', 'hurlements incompréhensibles', 'bruits de jungle', 'chaos'],
    voices: ['tout le monde en même temps', 'dispute de poules', 'personne ne déchiffrera ça', 'confusion collective', 'quelqu’un a dit quelque chose'],
  },
  uk: {
    laugh: ['сміх', 'вибух сміху', 'регіт', 'напад сміху', 'сміх до сліз'],
    shout: ['рев мавп', 'бойовий клич', 'нерозбірливий крик', 'звуки джунглів', 'хаос'],
    voices: ['усі одночасно', 'сварка курей', 'цього ніхто не розшифрує', 'колективне сум’яття', 'хтось щось сказав'],
  },
};
export function funnySound(language: string, kind: FunnyKind, n: number): string {
  const list = (FUNNY_SOUNDS[language] ?? FUNNY_SOUNDS.en)[kind];
  return list[((n % list.length) + list.length) % list.length];
}

// ---- zvuky mimo řeč (model na zvuky) -----------------------------------------------------------

/**
 * Rodiny zvuků podle názvů tříd AudioSet, jak je vrací model na zvuky. `speech` je cokoli, kde
 * někdo mluví (i hovor víc lidí), `laugh` smích, `shout` křik a jásot.
 */
export const SOUND_FAMILIES = {
  speech: ['Speech', 'Male speech, man speaking', 'Female speech, woman speaking', 'Child speech, kid speaking', 'Conversation', 'Narration, monologue', 'Hubbub, speech noise, speech babble', 'Chatter'],
  laugh: ['Laughter', 'Baby laughter', 'Giggle', 'Snicker', 'Belly laugh', 'Chuckle, chortle'],
  shout: ['Shout', 'Bellow', 'Whoop', 'Yell', 'Children shouting', 'Screaming', 'Cheering'],
  gunfire: ['Gunshot, gunfire', 'Machine gun', 'Fusillade', 'Artillery fire', 'Cap gun'],
  explosion: ['Explosion', 'Boom', 'Eruption'],
} as const;
export type SoundFamily = keyof typeof SOUND_FAMILIES;
export type SoundScores = Record<SoundFamily, number>;

const FAMILY_OF = new Map<string, SoundFamily>();
for (const [family, names] of Object.entries(SOUND_FAMILIES) as [SoundFamily, readonly string[]][]) for (const name of names) FAMILY_OF.set(name, family);

/** Z pravděpodobností tříd nejvyšší hodnota v každé rodině (0-1). */
export function soundScores(events: readonly { name?: unknown; prob?: unknown }[]): SoundScores {
  const out: SoundScores = { speech: 0, laugh: 0, shout: 0, gunfire: 0, explosion: 0 };
  for (const e of events) {
    const family = FAMILY_OF.get(String(e?.name ?? ''));
    const prob = Number(e?.prob);
    if (family && Number.isFinite(prob) && prob > out[family]) out[family] = Math.min(1, prob);
  }
  return out;
}

/**
 * Co s úsekem, který hlídání řeči označilo za hlas: 'speech' = přepsat, 'laugh' / 'shout' = hlas
 * beze slov (nepřepisuje se - vyšel by nesmysl), 'drop' = hlas to není (střelba, výbuchy, hudba,
 * zvuky hry). Zahazuje se jen s jistotou a jen mimo mikrofon: krátké slovo model na zvuky často
 * nepozná ("Aha" mu zní jako nástroj) a zahozenou řeč už nic nevrátí - nejistý úsek se radši přepíše.
 * Úsek kratší než SOUND_WINDOW_SECONDS se proto posuzuje i s okolím (viz speechWorker).
 */
/**
 * Smích, nebo řev? Model na zvuky je u smíchu často nejistý a "Whoop" / "Cheering" (řev) dává
 * smíchu taky body - proto má smích přednost: stačí mu menší jistota a řev musí být zřetelně
 * silnější. null = ani jedno.
 */
/** Jazyky, které si malý model plete s jazykem appky (podobně znějící sousedé). */
const CONFUSED_WITH: Record<string, readonly string[]> = {
  cs: ['sk', 'pl', 'sl', 'hr', 'bs', 'sr', 'ru', 'uk', 'be', 'bg', 'mk'],
  sk: ['cs', 'pl', 'sl', 'hr', 'bs', 'sr', 'ru', 'uk', 'be', 'bg', 'mk'],
  pl: ['cs', 'sk', 'ru', 'uk', 'be', 'sl', 'hr'],
  uk: ['ru', 'be', 'pl', 'bg'],
};

/**
 * Jazyk, který model poznal sám: když je to podobně znějící soused jazyka appky (čeština poznaná jako
 * polština nebo slovenština), bere se jazyk appky - malý model si je plete a přepsal by celý klip
 * špatným jazykem. Jiný jazyk (angličtina, němčina...) se nechá. Kdo opravdu mluví sousedním jazykem,
 * nastaví si jazyk řeči ručně. Vrací jazyk, kterým se má přepisovat.
 */
export function trustedLanguage(detected: string | null | undefined, hint: string | null | undefined): string {
  const d = (detected ?? '').toLowerCase();
  const h = (hint ?? '').toLowerCase();
  if (!d) return h || 'en';
  return h && (CONFUSED_WITH[h] ?? []).includes(d) ? h : d;
}

export function laughOrShout(scores: Pick<SoundScores, 'laugh' | 'shout'>): 'laugh' | 'shout' | null {
  if (scores.laugh >= 0.2 && scores.laugh >= scores.shout * 0.75) return 'laugh';
  if (scores.shout >= 0.35 && scores.shout > scores.laugh * 1.6) return 'shout';
  return null;
}

export function classifyVoiceRange(scores: SoundScores, mic = false): 'speech' | 'laugh' | 'shout' | 'drop' {
  if (scores.speech >= 0.25) return 'speech';
  const reaction = laughOrShout(scores);
  if (reaction) return reaction;
  if (mic) return 'speech';
  if (scores.gunfire >= 0.3 || scores.explosion >= 0.3) return 'drop';
  return scores.speech < 0.1 && scores.laugh < 0.15 && scores.shout < 0.15 ? 'drop' : 'speech';
}

/** Úsek, ze kterého nevyšel text, se hlásí jako "řeč beze slov" jen když v něm model na zvuky řeč opravdu slyší. */
export const SOUND_UNCLEAR_SPEECH = 0.4;

/** Okno klouzající po stopě: délka a krok ve vteřinách. */
export const SOUND_WINDOW_SECONDS = 1.5;
export const SOUND_HOP_SECONDS = 0.5;

/**
 * Zvukové události z oken klouzajících po stopě: okno, kde rodina přesáhne práh, se bere jako
 * výskyt; okna se překrývají, takže sousední výskyty splynou v jednu událost (a kraje se o kousek
 * stáhnou - okno je širší než zvuk sám). `kinds` = které druhy hledat.
 */
export function soundEventsFrom(windows: readonly { t0: number; t1: number; scores: SoundScores }[], kinds: readonly SubEventKind[], threshold = 0.3): SubEvent[] {
  const out: SubEvent[] = [];
  for (const kind of kinds) {
    let cur: SubEvent | null = null;
    for (const w of [...windows].sort((a, b) => a.t0 - b.t0)) {
      // Smích se od křiku liší málo - rozhodne laughOrShout (smích má přednost).
      const hit = kind === 'laugh' || kind === 'shout' ? laughOrShout(w.scores) === kind && w.scores[kind] >= Math.min(threshold, kind === 'laugh' ? 0.25 : threshold) : w.scores[kind] >= threshold;
      if (!hit) continue;
      const edge = Math.min(0.25, (w.t1 - w.t0) / 4);
      const t0 = w.t0 + edge;
      const t1 = w.t1 - edge;
      if (cur && t0 <= cur.t1 + 0.75) cur.t1 = Math.max(cur.t1, t1);
      else {
        cur = { t0, t1, kind };
        out.push(cur);
      }
    }
  }
  for (const e of out) {
    e.t0 = Math.round(e.t0 * 100) / 100;
    e.t1 = Math.round(e.t1 * 100) / 100;
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

// ---- přeslech v mikrofonu ----------------------------------------------------------------------

/** Kolik vzorků má jeden krok obálky hlasitosti (10 ms při 16 kHz). */
export const ENVELOPE_HOP = 160;

/** Obálka hlasitosti stopy: efektivní hodnota po `hop` vzorcích. */
export function loudnessEnvelope(samples: Float32Array, hop = ENVELOPE_HOP): Float32Array {
  const n = Math.floor(samples.length / hop);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const base = i * hop;
    for (let k = 0; k < hop; k++) sum += samples[base + k] * samples[base + k];
    out[i] = Math.sqrt(sum / hop);
  }
  return out;
}

/**
 * Jak moc obálka mikrofonu v úseku [a, b) kopíruje obálku druhé stopy (korelace -1..1, nejlepší
 * při posunu druhé stopy o -80 až +300 ms - zvuk z reproduktorů dorazí do mikrofonu se zpožděním).
 * Vlastní řeč s druhou stopou nesouvisí (kolem 0), přeslech z reproduktorů ji kopíruje (přes 0,9).
 */
export function envelopeMatch(mic: Float32Array, other: Float32Array, a: number, b: number): number {
  const from = Math.max(0, Math.floor(a));
  const to = Math.min(mic.length, Math.floor(b));
  const n = to - from;
  if (n < 20) return 0;
  let best = -1;
  for (let lag = -8; lag <= 30; lag += 1) {
    const start = from - lag;
    if (start < 0 || start + n > other.length) continue;
    let mp = 0;
    let mq = 0;
    for (let i = 0; i < n; i++) {
      mp += mic[from + i];
      mq += other[start + i];
    }
    mp /= n;
    mq /= n;
    let pq = 0;
    let pp = 0;
    let qq = 0;
    for (let i = 0; i < n; i++) {
      const p = mic[from + i] - mp;
      const q = other[start + i] - mq;
      pq += p * q;
      pp += p * p;
      qq += q * q;
    }
    const r = pp > 0 && qq > 0 ? pq / Math.sqrt(pp * qq) : 0;
    if (r > best) best = r;
  }
  return Math.max(0, best);
}

/**
 * Které úseky mikrofonu jsou jen přeslech (kamarád z reproduktorů, zvuk hry): kopírují druhou
 * stopu (`match` aspoň 0,8) a jsou výrazně tišší než hráčova vlastní řeč v tom klipu (`rms` nejvýš
 * 35 % její běžné hlasitosti). Když v klipu žádná vlastní řeč není, rozhodne pevná mez hlasitosti.
 * Takové úseky se nepřepisují - jinak by titulky hráči připsaly cizí věty.
 */
export function bleedFlags(stats: readonly { rms: number; match: number }[]): boolean[] {
  const reference = ownVoiceLevel(stats);
  return stats.map((s) => s.match >= 0.8 && (reference > 0 ? s.rms <= reference * 0.35 : s.rms < BLEED_QUIET));
}

/** Pevná mez hlasitosti přeslechu pro klip, kde hráč sám nemluví (není s čím srovnat). */
const BLEED_QUIET = 0.012;

/** Běžná hlasitost hráčovy vlastní řeči: horní čtvrtina úseků, které druhou stopu nekopírují (0 = žádný takový není). */
export function ownVoiceLevel(stats: readonly { rms: number; match: number }[]): number {
  const own = stats.filter((s) => s.match < 0.8).map((s) => s.rms).sort((a, b) => a - b);
  return own.length > 0 ? own[Math.min(own.length - 1, Math.floor(own.length * 0.75))] : 0;
}

/**
 * Přeslech uvnitř úseku: kamarád domluví z reproduktorů a hráč hned odpoví - hlídání řeči to vezme
 * jako jeden úsek a model by hráči připsal i tu cizí větu. Vrací kroky obálky (1 = přeslech), kde
 * mikrofon v okně 0,6 s jen potichu kopíruje druhou stopu; ty se před přepisem ztlumí. Hlasitá
 * místa (hráč mluví) zůstávají vždy. `level` = běžná hlasitost hráčovy řeči (ownVoiceLevel).
 */
export function bleedFrames(mic: Float32Array, other: Float32Array, level: number, window = 60, hop = 10): Uint8Array {
  const out = new Uint8Array(mic.length);
  const limit = level > 0 ? level * 0.35 : BLEED_QUIET;
  for (let start = 0; start + window <= mic.length; start += hop) {
    let sum = 0;
    for (let i = start; i < start + window; i++) sum += mic[i] * mic[i];
    const rms = Math.sqrt(sum / window);
    // Ticho není co tlumit; okno, kde mluví hráč, se nechává celé.
    if (rms < 0.0008 || rms > limit) continue;
    if (envelopeMatch(mic, other, start, start + window) < 0.75) continue;
    for (let i = start; i < start + window; i++) if (mic[i] <= limit) out[i] = 1;
  }
  return out;
}

/**
 * Hlasový povel na konci věty z mikrofonu ("Kine, clip that") do titulků nepatří - a rozpoznávání
 * z něj umí udělat i slova, která nikdo neřekl. Pozná se podle stavby: (slovo) + "clip/klip" +
 * that / det / dát... na konci řádku. Jen pro mikrofon a jen se zapnutými hlasovými povely.
 */
export function stripVoiceCommand(text: string): string {
  return text.replace(/(?:(?<=^|[\s,.!?])[^\s,.!?]+[\s,]+[ck]lip|[^\s,.!?]*[ck]lip)[\s,]*(?:that|dead|det|dát|dat|net|it)[.!?…]*\s*$/iu, '').replace(/[\s,]+$/u, '').trim();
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
  /** Kde je slyšet hlas, ale není mu rozumět (smích, křik, lidi přes sebe), dát hlášku místo ničeho. */
  funny?: boolean;
  /** Hlasové povely jsou zapnuté: vyslovený povel se z vět z mikrofonu vynechá (stripVoiceCommand). */
  voiceCommands?: boolean;
  /** Verze rozpoznávání, kterou titulky vznikly (SUB_ENGINE, s přesnějším modelem SUB_ENGINE_ACCURATE). */
  engine?: number;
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
  const fxCount: Record<FunnyKind, number> = { laugh: 0, shout: 0, voices: 0 };
  let lastFxEnd = -10;
  /** Úsek, kde je slyšet hlas, ale titulek z něj není: popis zvuku od modelu se nechá, jinak hláška podle druhu zvuku. */
  const addFx = (seg: SpeechSegment) => {
    if (!o.funny || seg.t1 - seg.t0 < 0.7 || seg.t0 < lastFxEnd + 2.5) return;
    const raw = seg.text.trim();
    const described = /^[*([♪]/.test(raw) ? raw.replace(/^[*([♪\s]+|[*)\]♪\s.]+$/g, '') : '';
    // Smích a křik pozná model na zvuky; úsek řeči beze slov = "všichni naráz". Hlas mimo řeč bez
    // modelu na zvuky (nevíme, jestli je to smích, nebo řev) hlášku nedostane - "řev opic" na smích nesedí.
    if (seg.noise && seg.sound !== 'laugh' && seg.sound !== 'shout') return;
    const kind: FunnyKind = seg.sound === 'laugh' ? 'laugh' : seg.sound === 'shout' ? 'shout' : 'voices';
    const text = described.length >= 2 && described.length <= 40 ? described.toLocaleLowerCase() : funnySound(o.language, kind, fxCount[kind]++ + Math.floor(seg.t0));
    lines.push({ id: `l${counter++}`, t0: seg.t0, t1: Math.min(seg.t1, seg.t0 + 4), text: `*${text}*`, speaker: SUB_FX, fx: true });
    lastFxEnd = seg.t1;
  };
  const unclear = (seg: SpeechSegment) => isNotSpeech(seg.text) || (o.funny === true && looksGarbled(seg.text, seg.t1 - seg.t0));
  const add = (seg: SpeechSegment, speaker: string) => {
    if (unclear(seg)) return;
    for (const part of splitLongSegment(seg)) lines.push({ id: `l${counter++}`, t0: part.t0, t1: part.t1, text: part.text, speaker });
  };
  // Zvuky, které hlas nejsou (střelba, výbuch), do titulků nepatří vůbec - jen do událostí pro plán sestřihu.
  const events: SubEvent[] = [];
  for (const t of tracks) for (const seg of t.segments) if (seg.noise && seg.sound) events.push({ t0: seg.t0, t1: seg.t1, kind: seg.sound });
  events.sort((a, b) => a.t0 - b.t0);
  // Stejný zvuk dvakrát (mikrofon i zvuk hry, úsek i klouzavé okno) je jedna událost.
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; ) {
      if (events[j].kind === events[i].kind && events[j].t0 <= events[i].t1 + 0.5) {
        events[i].t1 = Math.max(events[i].t1, events[j].t1);
        events.splice(j, 1);
      } else j++;
    }
  }
  tracks = tracks.map((t) => {
    const segments: SpeechSegment[] = [];
    for (const seg of t.segments) {
      if (seg.noise && (seg.sound === 'gunfire' || seg.sound === 'explosion')) continue;
      if (o.voiceCommands && t.kind === 'mic' && !seg.noise && seg.text.trim() !== '') {
        // Vyslovený hlasový povel se z věty vynechá; věta, ze které nic nezbylo, zmizí celá.
        const text = stripVoiceCommand(seg.text);
        if (text === '') continue;
        segments.push(text === seg.text ? seg : { ...seg, text });
      } else segments.push(seg);
    }
    return { kind: t.kind, segments };
  });
  // "Mluvím jen já" (people 0): s mikrofonem se řeč z ostatních stop zahodí (bývá to hra - postavy,
  // hlasatel, video); bez mikrofonu (jedna stopa) je všechna řeč hráčova.
  const onlyMe = o.people === 0;
  const hasMic = tracks.some((t) => t.kind === 'mic');
  if (onlyMe && hasMic) tracks = tracks.map((t) => (t.kind === 'mic' ? t : { kind: t.kind, segments: t.segments.filter((seg) => seg.noise && seg.sound !== undefined) }));
  if (onlyMe && !hasMic) tracks = tracks.map((t) => ({ kind: 'mic' as const, segments: t.segments }));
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
    // Smích, který celý leží pod větou (model na zvuky ho slyší i v obyčejné řeči), hlášku nedostane.
    const under = spoken.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, seg.t1) - Math.max(a, seg.t0)), 0);
    const covered = seg.noise ? !!seg.sound && under > (seg.t1 - seg.t0) * 0.7 : spoken.some(([a, b]) => Math.min(b, seg.t1) - Math.max(a, seg.t0) > (seg.t1 - seg.t0) * 0.5);
    if (!covered) addFx(seg);
  }
  if (usedOthers || speakers.length === 0) speakers.push({ id: SUB_OTHERS, name: o.names.others, color: speakerColor(9), voice: null });
  if (lines.some((l) => l.fx)) speakers.push({ id: SUB_FX, name: '', color: speakerColor(8), voice: null });
  lines.sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  return { doc: { version: 1, language: o.language, lines, speakers, style: o.style ?? { ...DEFAULT_SUB_STYLE }, burn: true, ...(events.length > 0 ? { events } : {}), engine: o.engine ?? SUB_ENGINE }, voiceprints };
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

// ---- časy od modelu -> čas v klipu --------------------------------------------------------------

/**
 * Kus zvuku ve spojeném zvuku skupiny (úseky řeči za sebou s krátkým tichem mezi nimi): kde ve
 * spojeném zvuku leží (`at`, `length` - vteřiny, včetně přidaného okraje), kterému času klipu
 * odpovídá jeho začátek (`from`) a úsek řeči v klipu, ze kterého je (`t0`-`t1`).
 */
export type SpeechPiece = { at: number; length: number; from: number; t0: number; t1: number };
/** Úsek textu od modelu s časem ve spojeném zvuku (vteřiny). */
export type TimedText = { start: number; end: number; text: string };
export type PlacedLine = { t0: number; t1: number; text: string; piece: number };

const sameText = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Úseky od modelu vyčistí: pryč se značkami střídání mluvčích na začátku vět ("- Ahoj. - Čau."),
 * s prázdnými úseky a se smyčkami. Smyčka = model se zasekl a opakuje totéž ("Ne." "Ne." "Ne."...);
 * pozná se podle stejného textu několikrát těsně za sebou a zahazuje se celá - co se v tom místě
 * opravdu říkalo, se zkusí přepsat znovu zvlášť. Slova se jinak nemění.
 *
 * Když se model zacyklil, bývá přepis useknutý (smyčka vyčerpá povolenou délku odpovědi): úplně
 * poslední úsek hned za smyčkou, který nekončí jako věta, je pak nejspíš půlka věty - zahodí se
 * taky a jeho místo se přepíše znovu ("Počkej, já ti to uk" -> podruhé celá věta).
 */
export function cleanTimedSegments(segments: readonly TimedText[]): TimedText[] {
  const list: TimedText[] = [];
  for (const seg of segments) {
    const text = String(seg.text ?? '')
      .replace(/(^|[.!?…]\s)\s*[-–—]\s*(?=\p{L})/gu, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    const start = Number(seg.start);
    const end = Number(seg.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    list.push({ start: Math.max(0, start), end: Math.max(start + 0.05, end), text });
  }
  list.sort((a, b) => a.start - b.start);
  const out: TimedText[] = [];
  // Byl úsek těsně před posledním ponechaným součástí smyčky?
  let afterLoop = false;
  for (let i = 0; i < list.length; ) {
    const key = sameText(list[i].text);
    let j = i + 1;
    while (j < list.length && sameText(list[j].text) === key) j++;
    const run = j - i;
    // Krátká věc dvakrát za sebou může být i doopravdy ("Ne. Ne."), ale model ji takhle vyrábí
    // mnohem častěji, než ji lidi říkají; delší věta dvakrát je skoro vždycky smyčka taky.
    const loop = run >= 3 || (run === 2 && (key.length <= 12 || key.length >= 24));
    if (!loop) {
      // Jediný úsek za smyčkou na samém konci: kandidát na useknutou větu.
      const cutOff = afterLoop && j === list.length && run === 1 && !/[.!?…]["”)]?$/.test(list[i].text);
      if (!cutOff) for (let k = i; k < j; k++) out.push(list[k]);
    }
    afterLoop = loop;
    i = j;
  }
  return out;
}

/** Text rozdělí na `weights.length` částí v poměru vah; dělí radši za interpunkcí poblíž. Slova se nemění. */
function splitByWeight(text: string, weights: readonly number[]): string[] {
  const words = text.split(' ').filter(Boolean);
  const n = weights.length;
  if (n <= 1) return [words.join(' ')];
  const total = weights.reduce((a, b) => a + Math.max(0, b), 0) || 1;
  const out: string[] = [];
  let at = 0;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += Math.max(0, weights[i]);
    let cut = i === n - 1 ? words.length : Math.round((acc / total) * words.length);
    cut = Math.max(at, Math.min(words.length, cut));
    if (i < n - 1) {
      // Konec věty nebo čárka do dvou slov od spočítaného místa má přednost.
      let best = -1;
      for (let k = Math.max(at + 1, cut - 2); k <= Math.min(words.length - 1, cut + 2); k++) {
        if (/[.!?…,;:]$/.test(words[k - 1]) && (best < 0 || Math.abs(k - cut) < Math.abs(best - cut))) best = k;
      }
      if (best > 0) cut = best;
    }
    out.push(words.slice(at, cut).join(' '));
    at = cut;
  }
  return out;
}

/**
 * Úseky textu s časy od modelu umístí do času klipu. Model měří čas ve spojeném zvuku (úseky řeči
 * bez ticha mezi nimi) - každý text se proto přiřadí kusu, přes který leží, a přepočte na čas
 * klipu. Čas od modelu bývá zaokrouhlený (často na celé vteřiny), hranice úseku řeči jsou přesné:
 * první řádek v úseku se proto přichytí k jeho začátku a poslední ke konci, když jsou blízko.
 * Text přes víc kusů (věta s nádechem uprostřed) se rozdělí podle toho, kolik ho na který kus vyjde.
 * Vrací i kusy, na které žádný text nevyšel (`empty`) - ty se přepíšou znovu zvlášť.
 */
export function placeTimedSegments(segments: readonly TimedText[], pieces: readonly SpeechPiece[]): { lines: PlacedLine[]; empty: number[] } {
  const lines: PlacedLine[] = [];
  if (pieces.length === 0) return { lines, empty: [] };
  const toClip = (p: SpeechPiece, x: number) => p.from + Math.max(0, Math.min(p.length, x - p.at));
  for (const seg of segments) {
    const length = Math.max(0.05, seg.end - seg.start);
    const need = Math.min(0.25, length * 0.3);
    let hit: { index: number; overlap: number }[] = [];
    pieces.forEach((p, index) => {
      const overlap = Math.min(seg.end, p.at + p.length) - Math.max(seg.start, p.at);
      if (overlap >= need) hit.push({ index, overlap });
    });
    if (hit.length === 0) {
      // Celý v tichu mezi kusy (nebo za koncem): patří nejbližšímu kusu.
      const mid = (seg.start + seg.end) / 2;
      let best = 0;
      let bestGap = Number.POSITIVE_INFINITY;
      pieces.forEach((p, index) => {
        const gap = mid < p.at ? p.at - mid : mid > p.at + p.length ? mid - (p.at + p.length) : 0;
        if (gap < bestGap) {
          bestGap = gap;
          best = index;
        }
      });
      hit = [{ index: best, overlap: 1 }];
    }
    // Na kus, kam z věty vychází jen zlomek, se text nedělí (zbytek slova přes hranu).
    const main = Math.max(...hit.map((x) => x.overlap));
    hit = hit.filter((x) => x.overlap >= Math.min(0.6, main * 0.25));
    const words = seg.text.split(' ').filter(Boolean).length;
    if (hit.length > words) hit = [...hit].sort((a, b) => b.overlap - a.overlap).slice(0, Math.max(1, words)).sort((a, b) => a.index - b.index);
    const texts = splitByWeight(seg.text, hit.map((x) => x.overlap));
    hit.forEach((x, k) => {
      const p = pieces[x.index];
      const text = texts[k];
      if (!text) return;
      const t0 = k === 0 ? Math.max(p.t0 - 0.1, toClip(p, seg.start)) : p.t0;
      const t1 = k === hit.length - 1 ? Math.min(p.t1 + 0.25, Math.max(t0 + 0.2, toClip(p, seg.end))) : p.t1;
      lines.push({ t0, t1, text, piece: x.index });
    });
  }
  lines.sort((a, b) => a.piece - b.piece || a.t0 - b.t0);
  const empty: number[] = [];
  pieces.forEach((p, index) => {
    const mine = lines.filter((l) => l.piece === index);
    if (mine.length === 0) {
      empty.push(index);
      return;
    }
    const length = Math.max(0.2, p.t1 - p.t0);
    for (const line of mine) {
      line.t0 = Math.max(p.t0, Math.min(p.t1 - Math.min(0.2, length / 2), line.t0));
      line.t1 = Math.max(line.t0 + 0.2, Math.min(p.t1 + 0.25, line.t1));
    }
    const first = mine[0];
    const last = mine[mine.length - 1];
    if (first.t0 - p.t0 < 0.8) first.t0 = p.t0;
    if (p.t1 - last.t1 < 1.2 || last.t1 > p.t1) last.t1 = Math.max(last.t0 + 0.2, p.t1);
    for (let i = 0; i < mine.length; i++) {
      const line = mine[i];
      const next = mine[i + 1];
      if (next && next.t0 < line.t0 + 0.2) next.t0 = Math.min(p.t1, line.t0 + 0.2);
      if (next && line.t1 > next.t0) line.t1 = next.t0;
    }
    // Řádek musí trvat aspoň tak dlouho, jak dlouho se dá říct (asi 20 znaků za vteřinu, nejmíň půl
    // vteřiny): čas od modelu občas ujede až na konec úseku. Natahuje se dozadu k dalšímu řádku
    // (konci úseku), a když to nestačí, začátek se vrátí k předchozímu řádku (začátku úseku).
    for (let i = 0; i < mine.length; i++) {
      const line = mine[i];
      const need = Math.min(length, Math.max(0.5, line.text.length / 20));
      const after = mine[i + 1] ? mine[i + 1].t0 : Math.max(p.t1, line.t1);
      if (line.t1 - line.t0 < need) line.t1 = Math.min(after, line.t0 + need);
      const before = mine[i - 1] ? mine[i - 1].t1 : p.t0;
      if (line.t1 - line.t0 < need) line.t0 = Math.max(before, line.t1 - need);
      if (line.t1 <= line.t0) line.t1 = line.t0 + 0.2;
    }
  });
  for (const l of lines) {
    l.t0 = Math.round(l.t0 * 100) / 100;
    l.t1 = Math.round(l.t1 * 100) / 100;
  }
  return { lines, empty };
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
 * nepřehazují. Do úseku se nevejde víc, než se za tu dobu dá říct (asi 24 znaků za vteřinu) -
 * úsek pod půl vteřiny (cvaknutí, nádech) proto radši zůstane prázdný, než aby dostal celou větu odjinud.
 *
 * Nouzová cesta: běžně text umisťují časy od modelu (placeTimedSegments).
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
  const capacity = durations.map((d) => 6 + 24 * Math.max(0.05, d));
  // dp[i][j] = nejmenší chyba, když prvních i úseků dostalo prvních j vět.
  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(U + 1).fill(INF));
  const from: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(U + 1).fill(0));
  dp[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= U; j++) {
      for (let k = 0; k <= j; k++) {
        if (dp[i - 1][k] === INF) continue;
        if (mustFill && k === j && durations[i - 1] >= 0.5) continue;
        const chars = prefix[j] - prefix[k];
        const over = Math.max(0, chars - capacity[i - 1]);
        const cost = dp[i - 1][k] + (chars - expected[i - 1]) ** 2 + over * over * 40;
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
