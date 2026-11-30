/**
 * Hlasové povely ("Kine, clip that") - čistá část bez Electronu (testy).
 *
 * Rozpoznávání běží celé v počítači (src/main/voiceWorker.ts): malý model
 * pro hledání klíčových slov (sherpa-onnx, zipformer 3M, fonémy ARPAbet),
 * žádná služba Windows ani internet. Medal na to bere rozpoznávání řeči
 * z Windows, a tak mu to jde jen s angličtinou (USA) jako jazykem systému -
 * tady na jazyku Windows nezáleží.
 *
 * Model neumí "přepisovat" řeč, jen hledá předem dané fráze zapsané
 * hláskami. Každý povel má proto pár výslovností: "Kine" jako anglické
 * [kajn] i jak ho čte Čech [kyne], "that" i s českým [det]. Hledá se jen
 * v mikrofonu hráče (ne ve zvuku hry), takže kamarádi z Discordu klip
 * nespustí.
 */

/** Povely, které appka umí. */
export type VoiceCommandId = 'clip' | 'rec_start' | 'rec_stop' | 'scene' | 'brb' | 'back';
export const VOICE_COMMANDS: readonly VoiceCommandId[] = ['clip', 'rec_start', 'rec_stop', 'scene', 'brb', 'back'];

/** Citlivost: nízká = míň omylů, vysoká = slyší i nezřetelně řečený povel (a víc se splete). */
export type VoiceSensitivity = 'low' | 'normal' | 'high';
export const VOICE_SENSITIVITIES: readonly VoiceSensitivity[] = ['low', 'normal', 'high'];

/** Vzorkovací kmitočet, který model chce (mikrofon se na něj převzorkuje už ve snímací stránce). */
export const VOICE_SAMPLE_RATE = 16000;

/** Soubory modelu (build/voice) - chunk 16 = zpoždění ~0,3 s, na klip úplně stačí. */
export const VOICE_MODEL_FILES = {
  encoder: 'encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx',
  decoder: 'decoder-epoch-13-avg-2-chunk-16-left-64.onnx',
  joiner: 'joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx',
  tokens: 'tokens.txt',
} as const;

/** Jak se "Kine" vysloví: anglicky [kajn], česky [kyne] a "kíne" (polsky, španělsky…). */
const KINE = ['K AY1 N', 'K IH1 N EH1', 'K IY1 N EH1'];
export const KINE_PRONUNCIATIONS: readonly string[] = KINE;

/**
 * Fráze za "Kine" (hlásky ARPAbet ze slovníku CMU, jak je zná model).
 * Ověřeno na syntetických hlasech (stovky vět, i hlasité hovory bez povelu).
 */
const PHRASES: Record<VoiceCommandId, string[]> = {
  // clip that / clip it / clip "det" (česká výslovnost) / klipni to
  clip: ['K L IH1 P DH AE1 T', 'K L IH1 P IH1 T', 'K L IH1 P D EH1 T', 'K L IH1 P N IH0 T OW1'],
  // start recording / stop recording
  rec_start: ['S T AA1 R T R AH0 K AO1 R D IH0 NG'],
  rec_stop: ['S T AA1 P R AH0 K AO1 R D IH0 NG'],
  // next scene
  scene: ['N EH1 K S T S IY1 N'],
  // be right back
  brb: ['B IY1 R AY1 T B AE1 K'],
  // I'm back / I am back
  back: ['AY1 M B AE1 K', 'AY1 AE1 M B AE1 K'],
};

/** Jak povel zní - do nastavení (vždy anglicky, tak se říká). */
export const VOICE_PHRASE_TEXT: Record<VoiceCommandId, string> = {
  clip: 'Kine, clip that',
  rec_start: 'Kine, start recording',
  rec_stop: 'Kine, stop recording',
  scene: 'Kine, next scene',
  brb: 'Kine, be right back',
  back: "Kine, I'm back",
};

/**
 * Seznam klíčových slov pro model: jeden řádek = jedna výslovnost,
 * za "@" je id povelu (to model vrátí, když frázi uslyší).
 */
export function voiceKeywords(commands: readonly VoiceCommandId[] = VOICE_COMMANDS, extra: readonly string[] = []): string {
  const lines: string[] = [];
  for (const id of commands) {
    for (const kine of KINE) for (const rest of PHRASES[id] ?? []) lines.push(`${kine} ${rest} @${id}`);
  }
  // Vlastní povely hráče (src/shared/voiceCustom.ts) - řádky "HLÁSKY @u_<id>".
  lines.push(...extra);
  return lines.join('\n') + '\n';
}

/** Nastavení hledání podle citlivosti (maxActivePaths je u malého modelu to hlavní, co rozhoduje). */
export function voiceTuning(sensitivity: VoiceSensitivity): { maxActivePaths: number; keywordsScore: number; keywordsThreshold: number } {
  if (sensitivity === 'low') return { maxActivePaths: 8, keywordsScore: 1, keywordsThreshold: 0.3 };
  if (sensitivity === 'high') return { maxActivePaths: 24, keywordsScore: 1.5, keywordsThreshold: 0.2 };
  return { maxActivePaths: 16, keywordsScore: 1, keywordsThreshold: 0.25 };
}

/** Výsledek modelu -> id povelu (cokoli jiného = null). */
export function voiceCommandOf(keyword: unknown): VoiceCommandId | null {
  const id = String(keyword ?? '').trim();
  return (VOICE_COMMANDS as readonly string[]).includes(id) ? (id as VoiceCommandId) : null;
}

export function isVoiceSensitivity(value: unknown): value is VoiceSensitivity {
  return (VOICE_SENSITIVITIES as readonly unknown[]).includes(value);
}

/**
 * Kdy fráze zazněla (hodiny počítače): model dává časy hlásek od svého
 * posledního vynulování, snímací stránka ke každému kousku zvuku čas jeho
 * konce. `anchors` = [index vzorku na začátku kousku, čas toho vzorku].
 */
export function voiceWallTime(sample: number, anchors: readonly { sample: number; wall: number }[]): number | null {
  if (anchors.length === 0) return null;
  let best: { sample: number; wall: number } | null = null;
  for (const a of anchors) if (a.sample <= sample && (!best || a.sample > best.sample)) best = a;
  best ??= anchors[0];
  return Math.round(best.wall + ((sample - best.sample) / VOICE_SAMPLE_RATE) * 1000);
}

/**
 * Úsek mikrofonu, který se v klipu ztlumí (povel vyslovený do mikrofonu
 * v klipu nemusí být): od začátku fráze do jejího konce s rezervou,
 * v sekundách od začátku klipu. Mimo klip = null.
 */
export function voiceMuteWindow(phrase: { startWall: number; endWall: number }, clipStartWall: number, clipSeconds: number): { from: number; to: number } | null {
  if (!Number.isFinite(phrase.startWall) || !Number.isFinite(phrase.endWall) || !Number.isFinite(clipStartWall) || !(clipSeconds > 0)) return null;
  const from = Math.max(0, (phrase.startWall - 250 - clipStartWall) / 1000);
  const to = Math.min(clipSeconds, (phrase.endWall + 350 - clipStartWall) / 1000);
  if (!(to > from) || to - from > 6) return null;
  return { from: Math.round(from * 1000) / 1000, to: Math.round(to * 1000) / 1000 };
}

/** Stav hlasových povelů pro okno appky. */
export type VoiceState = 'off' | 'loading' | 'listening' | 'no-mic' | 'idle' | 'error';
export type VoiceStatus = {
  state: VoiceState;
  /** Poslední slyšený povel (na zkoušku v nastavení) - id a čas. */
  heard: { id: VoiceCommandId; at: number; done: boolean; text?: string } | null;
  /** Chyba rozpoznávání (krátce). */
  error: string | null;
};
