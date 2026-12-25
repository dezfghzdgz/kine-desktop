import { contextBridge, ipcRenderer } from 'electron';
import type { AudioLevels, CaptureCommand, CaptureEvent, CaptureSourceOption, Clip, DisplayInfo, PreviewFrameInfo, PreviewKind, GameSource, LiveAfterStream, LiveQuality, LiveStatus, ProcessInfo, ResourceUsage, Settings, Status, UploadRequest, Visibility } from '../shared/types';
import type { AngleInput, AngleProject } from '../shared/angles';
import type { SubtitleDoc } from '../shared/subtitles';
import type { SpeechStatus } from '../shared/speech';

/** Průběh AI sestřihu: přepis řeči, snímky, Kine AI Pro sleduje klip (po částech), ladění časů titulků, AI vybírá. */
type AiProgress = { stage: 'speech' | 'frames' | 'watch' | 'timing' | 'ai'; index: number; total: number; part?: number; parts?: number };
import type { AiDraft, AiDraftInfo, AiPlan, AiFeedback, KineAiState } from '../shared/aiEdit';
import type { AiMusic } from '../shared/aiMusic';

/** Úhel pro okno Víc úhlů (jako angleEditor.AngleInfo). */
type AngleInfo = AngleInput & { startedAt: number | null };

/**
 * Most mezi stránkami a hlavním procesem. Stránky nemají Node ani
 * electron - jen tohle úzké rozhraní (window.kine, window.kineCapture).
 */

const on = <T>(channel: string, cb: (payload: T) => void) => {
  const listener = (_e: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const kine = {
  platform: process.platform,
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:update', patch),
  onSettings: (cb: (s: Settings) => void) => on<Settings>('settings', cb),
  getStatus: (): Promise<Status> => ipcRenderer.invoke('status:get'),
  onStatus: (cb: (s: Status) => void) => on<Status>('status', cb),
  onNavigate: (cb: (target: string) => void) => on<string>('navigate', cb),

  listClips: (): Promise<Clip[]> => ipcRenderer.invoke('clips:list'),
  onClips: (cb: (clips: Clip[]) => void) => on<Clip[]>('clips', cb),
  /** Smazat = do koše (po týdnu zmizí samo); klip už v koši se smaže nadobro. */
  deleteClip: (id: string): Promise<void> => ipcRenderer.invoke('clips:delete', id),
  /** Do koše (klip už v koši zůstane, kde je - na rozdíl od deleteClip ho nesmaže nadobro). */
  trashClip: (id: string): Promise<void> => ipcRenderer.invoke('clips:trash', id),
  /** Vrátit klip z koše. */
  restoreClip: (id: string): Promise<Clip | null> => ipcRenderer.invoke('clips:restore', id),
  emptyTrash: (): Promise<void> => ipcRenderer.invoke('clips:emptyTrash'),
  /** Místo: klipy, koš, zásobník, volno na disku. */
  storageInfo: (): Promise<{ clipsBytes: number; clipsCount: number; trashBytes: number; trashCount: number; bufferBytes: number; freeBytes: number; clipsDir: string }> => ipcRenderer.invoke('storage:info'),
  renameClip: (id: string, title: string): Promise<Clip | null> => ipcRenderer.invoke('clips:rename', id, title),
  setClipGame: (id: string, game: string | null): Promise<Clip | null> => ipcRenderer.invoke('clips:setGame', id, game),
  openClip: (id: string): Promise<string> => ipcRenderer.invoke('clips:open', id),
  revealClip: (id: string): Promise<void> => ipcRenderer.invoke('clips:reveal', id),
  uploadClips: (requests: UploadRequest[]): Promise<void> => ipcRenderer.invoke('clips:upload', requests),
  /** Odkaz na klip, který se nahrává: zkopíruje se, až bude nahraný (true = už je, zkopírováno hned). */
  copyLinkWhenDone: (id: string): Promise<boolean> => ipcRenderer.invoke('clips:copyLinkWhenDone', id),
  /** Výstupy Windows (sluchátka, reproduktory…) pro výběr zvuku hry; `force` = zeptat se znovu hned. */
  audioOutputs: (force = false): Promise<{ id: string; name: string; isDefault: boolean }[]> => ipcRenderer.invoke('audio:outputs', force),
  /** Víc úhlů: úhel z klipu v knihovně / ze souboru (dialog) / z odkazu na Kine; sladění; klipy z podobné doby; export. */
  anglesFromClip: (id: string): Promise<AngleInfo> => ipcRenderer.invoke('angles:fromClip', id),
  anglesPickFile: (): Promise<AngleInfo | null> => ipcRenderer.invoke('angles:pickFile'),
  anglesFromKine: (link: string): Promise<AngleInfo> => ipcRenderer.invoke('angles:fromKine', link),
  anglesSync: (base: AngleInfo, other: AngleInfo): Promise<{ offset: number; source: 'audio' | 'time' | 'none'; confidence: number }> => ipcRenderer.invoke('angles:sync', base, other),
  anglesNearby: (id: string): Promise<{ id: string; title: string; createdAt: string; durationSeconds: number; thumb: string | null }[]> => ipcRenderer.invoke('angles:nearby', id),
  anglesExport: (id: string, project: AngleProject): Promise<Clip> => ipcRenderer.invoke('angles:export', id, project),
  onAnglesProgress: (cb: (p: { phase: 'prepare' | 'download'; percent: number }) => void) => on('angles:progress', cb),
  /** Lidi, které jde přizvat ke spolupráci (vzájemný odběr na Kine). */
  collabCandidates: (): Promise<{ id: string; username: string; avatarUrl: string | null }[]> => ipcRenderer.invoke('kine:collabCandidates'),
  /** Zrušit nahrávání klipu (klip zůstane nenahraný). */
  cancelUpload: (id: string): Promise<boolean> => ipcRenderer.invoke('clips:cancelUpload', id),
  /** Zkusit nahrát znovu od začátku (hned, i během hraní). */
  restartUpload: (id: string): Promise<boolean> => ipcRenderer.invoke('clips:restartUpload', id),
  openOnKine: (id: string): Promise<void> => ipcRenderer.invoke('clips:openOnKine', id),
  openClipsDir: (): Promise<string> => ipcRenderer.invoke('clips:openDir'),
  pickClipsDir: (): Promise<string | null> => ipcRenderer.invoke('clips:pickDir'),
  clipNow: (): Promise<Clip | null> => ipcRenderer.invoke('clips:clipNow'),
  /** Úprava klipu (výběr, zvuk, formát, rychlost, text jako PNG); 'new' = nový klip vedle, 'replace' = přepsat původní. */
  trimClip: (
    id: string,
    opts: {
      start: number;
      end: number;
      mute: boolean;
      mode: 'new' | 'replace';
      vertical?: 'left' | 'center' | 'right' | 'blur';
      cropPos?: number | null;
      audio?: 'mix' | 'none' | 'game' | 'mic' | 'chat' | 'game+mic' | 'game+chat' | 'mic+chat';
      speed?: number;
      look?: unknown;
      denoise?: boolean;
      leveling?: boolean;
      overlays?: { kind: 'text' | 'image' | 'gif' | 'hide'; hide?: 'blur' | 'pixel' | 'black'; h?: number; png?: Uint8Array; file?: string; cx: number; cy: number; w: number; from?: number | null; to?: number | null }[] | null;
      text?: { png: Uint8Array; position: 'top' | 'center' | 'bottom' } | null;
      subtitles?: SubtitleDoc | null;
    }
  ): Promise<Clip> => ipcRenderer.invoke('clips:trim', id, opts),
  /** Videa z počítače do knihovny (dialog); vrátí přidané klipy a jména souborů, které přidat nešly. Průběh chodí jako onImportProgress. */
  importVideos: (): Promise<{ added: Clip[]; failed: string[]; noSpace: string[] }> => ipcRenderer.invoke('clips:import'),
  onImportProgress: (cb: (p: { index: number; total: number; name: string }) => void) => on<{ index: number; total: number; name: string }>('clips:importProgress', cb),
  // Titulky z řeči: rozpoznávání běží v počítači, nic se nikam neposílá.
  speechStatus: (): Promise<SpeechStatus> => ipcRenderer.invoke('speech:status'),
  speechDownload: (): Promise<SpeechStatus> => ipcRenderer.invoke('speech:download'),
  speechCancelDownload: (): Promise<void> => ipcRenderer.invoke('speech:cancelDownload'),
  onSpeechProgress: (cb: (p: { percent: number }) => void) => on<{ percent: number }>('speech:progress', cb),
  subsGet: (id: string): Promise<SubtitleDoc | null> => ipcRenderer.invoke('subs:get', id),
  subsSave: (id: string, doc: SubtitleDoc): Promise<SubtitleDoc | null> => ipcRenderer.invoke('subs:save', id, doc),
  subsRemove: (id: string): Promise<void> => ipcRenderer.invoke('subs:remove', id),
  subsGenerate: (id: string, opts: { people: number | null }): Promise<SubtitleDoc> => ipcRenderer.invoke('subs:generate', id, opts),
  /** Přesné titulky přes Kine AI Pro (stojí minuty Pro). */
  subsGeneratePro: (id: string): Promise<SubtitleDoc> => ipcRenderer.invoke('subs:generatePro', id),
  subsCancel: (): Promise<void> => ipcRenderer.invoke('subs:cancel'),
  onSubsProgress: (cb: (p: { id: string; percent: number }) => void) => on<{ id: string; percent: number }>('subs:progress', cb),
  // AI sestřih: plán střihů z přepisu a jeho vyrenderování (průběh renderu jako onTrimProgress s id "ai").
  aiPlan: (ids: string[], opts: { skipSpeech?: boolean; music?: AiMusic | null; revise?: { note: string; cuts: unknown[] } }): Promise<{ plan: AiPlan; clips: { id: string; title: string; durationSeconds: number }[] }> => ipcRenderer.invoke('ai:plan', ids, opts),
  aiPreview: (ids: string[]): Promise<string> => ipcRenderer.invoke('ai:preview', ids),
  aiRender: (plan: AiPlan, opts: { subtitles: boolean; watermark?: Uint8Array | null; planAi?: AiPlan | null; sceneArt?: Record<string, Uint8Array>; again?: boolean }): Promise<Clip> => ipcRenderer.invoke('ai:render', plan, opts),
  aiRenderShorts: (plan: AiPlan, opts: { subtitles: boolean; watermark?: Uint8Array | null; planAi?: AiPlan | null; sceneArt?: Record<string, Uint8Array>; again?: boolean }): Promise<Clip[]> => ipcRenderer.invoke('ai:renderShorts', plan, opts),
  aiPickMusic: (): Promise<{ file: string; name: string; durationSeconds: number | null } | null> => ipcRenderer.invoke('ai:pickMusic'),
  aiCloudMusicList: (): Promise<{ sounds: { id: string; name: string; sizeBytes: number; durationSeconds: number | null }[]; plus: boolean; loggedIn: boolean }> => ipcRenderer.invoke('ai:cloudMusicList'),
  aiCloudMusicUpload: (file: string): Promise<{ id: string; name: string; sizeBytes: number; durationSeconds: number | null }> => ipcRenderer.invoke('ai:cloudMusicUpload', file),
  aiCloudMusicUse: (id: string): Promise<{ file: string; name: string; durationSeconds: number | null }> => ipcRenderer.invoke('ai:cloudMusicUse', id),
  aiCloudMusicDelete: (id: string): Promise<void> => ipcRenderer.invoke('ai:cloudMusicDelete', id),
  aiDrafts: (): Promise<AiDraftInfo[]> => ipcRenderer.invoke('ai:drafts'),
  aiDraftGet: (id: string): Promise<AiDraft | null> => ipcRenderer.invoke('ai:draftGet', id),
  aiDraftSave: (draft: Omit<AiDraft, 'at'>): Promise<boolean> => ipcRenderer.invoke('ai:draftSave', draft),
  aiDraftRemove: (id: string): Promise<void> => ipcRenderer.invoke('ai:draftRemove', id),
  onAiDrafts: (cb: (list: AiDraftInfo[]) => void) => on<AiDraftInfo[]>('ai:draftsChanged', cb),
  aiMusicInfo: (music: AiMusic): Promise<{ beats: number[]; drop: number | null; bpm: number | null } | null> => ipcRenderer.invoke('ai:musicInfo', music),
  aiSfxFile: (kind: string): Promise<string | null> => ipcRenderer.invoke('ai:sfxFile', kind),
  aiPickInsert: (kind: string): Promise<{ file: string; name: string } | null> => ipcRenderer.invoke('ai:pickInsert', kind),
  aiMakeInsert: (req: { clip: string; at: number; prompt: string }): Promise<{ file: string; name: string }> => ipcRenderer.invoke('ai:makeInsert', req),
  aiBeatSnap: (plan: AiPlan): Promise<AiPlan> => ipcRenderer.invoke('ai:beatSnap', plan),
  /** Klíč k vlastní AI se jen ukládá (zašifrovaně) - zpátky do okna se nevrací. */
  aiKeyStatus: (): Promise<{ hasKey: boolean; canStore: boolean; watermark: boolean; keys?: Record<string, boolean> }> => ipcRenderer.invoke('ai:keyStatus'),
  aiSetKey: (key: string | null, provider?: string): Promise<{ hasKey: boolean; canStore: boolean; watermark: boolean; keys?: Record<string, boolean> }> => ipcRenderer.invoke('ai:setKey', key, provider),
  /** Vlastní AI: seznam modelů poskytovatele (s uloženým klíčem). */
  aiModels: (provider: string, url?: string): Promise<{ ok: true; models: { id: string; name: string; video: boolean; images: boolean | null }[] } | { ok: false; error: string }> => ipcRenderer.invoke('ai:models', provider, url ?? ''),
  /** Kine AI (server Kine, vidí i obraz) a sdílení dat pro zlepšování AI: stav, souhlas, smazání, hodnocení po sestřihu. */
  aiKineState: (): Promise<{ loggedIn: boolean; available: boolean; state: KineAiState | null }> => ipcRenderer.invoke('ai:kineState'),
  aiKineConsent: (patch: { adult?: boolean; share?: boolean }): Promise<KineAiState> => ipcRenderer.invoke('ai:kineConsent', patch),
  aiKineDelete: (): Promise<KineAiState & { deleted: number }> => ipcRenderer.invoke('ai:kineDelete'),
  aiFeedback: (feedback: AiFeedback): Promise<void> => ipcRenderer.invoke('ai:feedback', feedback),
  aiOpenPrivacy: (): Promise<void> => ipcRenderer.invoke('ai:openPrivacy'),
  /** Průvodce: zkušební klip (zásobník se na chvíli zapne) a jeho zahození. */
  testClip: (): Promise<Clip | null> => ipcRenderer.invoke('wizard:testClip'),
  discardTestClip: (id: string): Promise<void> => ipcRenderer.invoke('wizard:discardTest', id),
  onAiProgress: (cb: (p: AiProgress) => void) => on<AiProgress>('ai:progress', cb),
  /** Zapamatované hlasy (jen jména a barvy; otisky zůstávají v hlavním procesu). */
  voicesList: (): Promise<{ id: string; name: string; color: string; count: number }[]> => ipcRenderer.invoke('voices:list'),
  voicesDelete: (id: string | null): Promise<{ id: string; name: string; color: string; count: number }[]> => ipcRenderer.invoke('voices:delete', id),
  /** Text do schránky (odkaz na klip). */
  /** Obrázek / GIF do klipu (překryv v úpravách) - dialog; null = zrušeno. */
  pickOverlayImage: (): Promise<{ file: string; kind: 'image' | 'gif'; name: string; url: string } | null> => ipcRenderer.invoke('clips:pickOverlayImage'),
  /** GIFy z Kine (Giphy přes server Kine) do překryvů: hledání a výběr (stáhne se do appky). */
  searchGifs: (query: string, offset = 0): Promise<{ id: string; title: string; preview: { url: string; width: number; height: number }; full: { url: string; width: number; height: number; size: number } }[]> =>
    ipcRenderer.invoke('gifs:search', query, offset),
  pickGif: (gif: { id: string; title: string; full: { url: string } }): Promise<{ file: string; kind: 'gif'; name: string; url: string } | null> => ipcRenderer.invoke('gifs:pick', gif),
  /** Kamera zvlášť (Clip.camera) posunutá / zvětšená v přehrávači: levý horní roh a šířka jako podíly obrazu. */
  /** Průběh hlasitosti stop klipu (časová osa editoru). */
  clipPeaks: (id: string): Promise<{ kind: string; peaks: number[] }[]> => ipcRenderer.invoke('clips:peaks', id),
  setClipCamera: (id: string, layout: { x: number; y: number; w: number }): Promise<Clip | null> => ipcRenderer.invoke('clips:setCamera', id, layout),
  /** Obraz v obraze / kamera v klipu: poloha, schovat, prohodit s hlavním obrazem. */
  setClipLayers: (id: string, patch: { pip?: { x?: number; y?: number; w?: number; hidden?: boolean; swapped?: boolean }; camera?: { hidden?: boolean } }): Promise<Clip | null> => ipcRenderer.invoke('clips:setLayers', id, patch),
  /** Vlastní rámeček (PNG) z dialogu - vrací cestu ke kopii u appky, nebo null. */
  pickFrameImage: (): Promise<string | null> => ipcRenderer.invoke('frames:pick'),
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('app:copy', text),
  /** Klip na Discord (webhook z nastavení): nahraný jako odkaz, jinak jako soubor do 10 MB. */
  shareToDiscord: (id: string): Promise<void> => ipcRenderer.invoke('clips:discord', id),
  /** Soubor ze složky s klipy (GIF, krátký klip) na Discord. Chyba 'too-large' = přes limit. */
  shareFileToDiscord: (file: string, title: string): Promise<void> => ipcRenderer.invoke('clips:discordFile', file, title),
  /** Hvězdička u klipu. */
  setFavorite: (id: string, favorite: boolean): Promise<Clip | null> => ipcRenderer.invoke('clips:favorite', id, favorite),
  /** Sestřih vybraných klipů do jednoho nového (průběh chodí jako onTrimProgress s id "merge"). */
  mergeClips: (ids: string[]): Promise<Clip> => ipcRenderer.invoke('clips:merge', ids),
  /** GIF z úseku klipu - soubor vedle klipu (průběh jako onTrimProgress s id klipu). */
  makeGif: (id: string, range: { start: number; end: number }): Promise<{ file: string; sizeBytes: number; lengthSeconds: number }> => ipcRenderer.invoke('clips:gif', id, range),
  /** Náhled klipu ze snímku v daném čase (přehrávač: "Tenhle snímek jako náhled"). */
  setThumbnailFrame: (id: string, atSeconds: number): Promise<Clip | null> => ipcRenderer.invoke('clips:thumbFrame', id, atSeconds),
  /** Ukázat soubor ze složky s klipy (třeba GIF) ve složce. */
  revealFile: (file: string): Promise<void> => ipcRenderer.invoke('clips:revealFile', file),
  /** Vlastní povel: jde fráze použít (není moc krátká)? */
  voiceCheck: (text: string): Promise<{ ok: boolean; tooShort: boolean; empty: boolean }> => ipcRenderer.invoke('voice:check', text),
  /** Vlastní povel: naučit frázi ze tří nahrávek (16 kHz mono) - vrátí výslovnosti, které model v hlase slyší. */
  voiceEnroll: (text: string, takes: ArrayBuffer[]): Promise<{ quality: 'ok' | 'weak' | 'fail' | 'too-short'; prons: string[]; takesHeard: number; takes: number }> =>
    ipcRenderer.invoke('voice:enroll', text, takes),
  /** Export na sítě (YouTube / TikTok / Shorts / Reels) s vodoznakem a závěrečnou kartou - soubor do složky Export. */
  exportSocial: (
    id: string,
    req: {
      target: 'youtube' | 'vertical';
      crop?: 'left' | 'center' | 'right' | 'blur';
      cropPos?: number | null;
      layout?: { camera?: { x: number; y: number; w: number } | null; pip?: { x: number; y: number; w: number } | null } | null;
      start?: number;
      end?: number;
      watermark?: { png: Uint8Array; corner?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' } | null;
      outro?: { png: Uint8Array } | null;
    }
  ): Promise<{ file: string; sizeBytes: number; seconds: number; width: number; height: number }> => ipcRenderer.invoke('clips:exportSocial', id, req),
  /** Tažení klipu z knihovny ven (do Discordu, prohlížeče, složky) - volá se z ondragstart, bez čekání. */
  dragClip: (id: string): void => ipcRenderer.send('clips:dragStart', id),
  onTrimProgress: (cb: (p: { id: string; percent: number }) => void) => on<{ id: string; percent: number }>('clips:trimProgress', cb),
  toggleCapture: (): Promise<void> => ipcRenderer.invoke('capture:toggle'),
  /** Pozastavit / obnovit nahrávání do zásobníku (jako v nabídce u hodin). */
  togglePause: (): Promise<void> => ipcRenderer.invoke('capture:pause'),
  /** Start / stop nahrávání celého zápasu (uloží se jako dlouhý klip). */
  toggleRecording: (): Promise<void> => ipcRenderer.invoke('capture:record'),
  /** Živé vysílání na Kine (tlačítko Vysílat): název a kvalita; chyba = proč to nešlo. */
  startLive: (opts: { title: string; quality: LiveQuality }): Promise<LiveStatus> => ipcRenderer.invoke('live:start', opts),
  stopLive: (): Promise<void> => ipcRenderer.invoke('live:stop'),
  /** Stránka vysílání na Kine (diváci, chat). */
  openLivePage: (): Promise<void> => ipcRenderer.invoke('live:openPage'),
  /** Chat vlastního vysílání v malém okně. */
  openLiveChat: (): Promise<void> => ipcRenderer.invoke('live:openChat'),
  /** Záznam posledního vysílání -> video na Kine (karta po skončení). */
  publishLiveRecording: (opts: { title: string; visibility: Visibility }): Promise<void> => ipcRenderer.invoke('live:publishRecording', opts),
  dismissLiveEnded: (): Promise<void> => ipcRenderer.invoke('live:dismissEnded'),
  downloadLiveRecording: (): Promise<void> => ipcRenderer.invoke('live:downloadRecording'),
  discardLiveRecording: (): Promise<void> => ipcRenderer.invoke('live:discardRecording'),
  openLiveRecording: (): Promise<void> => ipcRenderer.invoke('live:openRecording'),
  /** Co se záznamem po skončení (nastavení na Kine, stejné jako ve studiu); null = nepřihlášený / Kine nejde. */
  liveAfterStream: (): Promise<LiveAfterStream | null> => ipcRenderer.invoke('live:afterStream'),
  setLiveAfterStream: (value: Visibility | null): Promise<LiveAfterStream | null> => ipcRenderer.invoke('live:setAfterStream', value),
  /** Vlastní náhled přenosu (JPEG 1280×720, zmenšený v okně) -> Kine. */
  setLiveThumbnail: (jpeg: Uint8Array): Promise<{ thumbnailUrl: string | null }> => ipcRenderer.invoke('live:setThumbnail', jpeg),
  removeLiveThumbnail: (): Promise<void> => ipcRenderer.invoke('live:removeThumbnail'),
  /** Obrazovka "Hned jsem zpět" ve vysílání (bez argumentu = přepnout). Vrací, jestli je zapnutá. */
  liveBrb: (on?: boolean): Promise<boolean> => ipcRenderer.invoke('live:brb', on),
  /** Mikrofon jen ve vysílání ztlumit / zapnout. */
  liveMuteMic: (muted: boolean): Promise<boolean> => ipcRenderer.invoke('live:muteMic', muted),
  /** Obraz v obraze jen ve vysílání schovat / ukázat. */
  liveHidePip: (hidden: boolean): Promise<boolean> => ipcRenderer.invoke('live:hidePip', hidden),
  /** Rychlý ovladač vysílání v malém okně navrchu. */
  openQuickWindow: (): Promise<void> => ipcRenderer.invoke('live:quickWindow'),
  openPanelWindow: (id: string): Promise<boolean> => ipcRenderer.invoke('live:panelWindow', id),
  /** Přepnout scénu vysílání (během vysílání hned; jinak scéna, kterou vysílání začne). */
  setLiveScene: (id: string): Promise<boolean> => ipcRenderer.invoke('live:scene', id),
  /** Monitory a otevřené aplikace s náhledy (okno "Co nahrávat", jako sdílení na Discordu). */
  listCaptureSources: (): Promise<{ screens: CaptureSourceOption[]; windows: CaptureSourceOption[] }> => ipcRenderer.invoke('capture:listSources'),
  /** Náhled toho, co se nahrává / vysílá (null = nic, okno ho nevidí). */
  setPreview: (want: PreviewKind | null): Promise<void> => ipcRenderer.invoke('preview:want', want),
  /** Snímek náhledu (JPEG) - dvakrát za sekundu, jen když ho okno chce. */
  onPreviewFrame: (cb: (frame: { data: Uint8Array; info: PreviewFrameInfo }) => void) => on<{ data: Uint8Array; info: PreviewFrameInfo }>('preview:frame', cb),
  /** Kolik appka právě bere (procesor, paměť). */
  resourceUsage: (): Promise<ResourceUsage> => ipcRenderer.invoke('app:usage'),
  /** Schovat upozornění v panelu. */
  dismissNotice: (id: string): Promise<void> => ipcRenderer.invoke('notice:dismiss', id),

  /** Přihlášení přes prohlížeč; signup = hráč účet ještě nemá (stránka nabídne registraci). */
  loginBrowser: (opts?: { signup?: boolean }): Promise<void> => ipcRenderer.invoke('auth:loginBrowser', opts ?? {}),
  /** Vlastní přezdívka (@jméno) na Kine - vrací klíč chyby, nebo null. */
  setUsername: (name: string): Promise<string | null> => ipcRenderer.invoke('auth:setUsername', name),
  cancelBrowserLogin: (): Promise<void> => ipcRenderer.invoke('auth:cancelBrowser'),
  logout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  refreshAccount: (): Promise<void> => ipcRenderer.invoke('auth:refresh'),
  onAuthWaiting: (cb: (waiting: boolean) => void) => on<boolean>('auth:waiting', cb),

  listProcesses: (): Promise<ProcessInfo[]> => ipcRenderer.invoke('games:listProcesses'),
  currentGame: (): Promise<{ name: string; exe: string; source: GameSource } | null> => ipcRenderer.invoke('games:current'),
  /** Názvy her pro výběr u klipu: z klipů, z "mých her", ze seznamu známých. */
  gameNames: (): Promise<string[]> => ipcRenderer.invoke('games:names'),
  addGame: (exe: string, name: string): Promise<void> => ipcRenderer.invoke('games:add', exe, name),
  removeGame: (exe: string): Promise<void> => ipcRenderer.invoke('games:remove', exe),

  listDisplays: (): Promise<DisplayInfo[]> => ipcRenderer.invoke('displays:list'),
  /** 'ok', nebo důvod, proč zkratka nepůjde ('in-use' | 'unsupported' | 'helper-down' | 'invalid'). */
  healthCheck: (): Promise<{ id: string; state: 'ok' | 'warn' | 'bad' | 'info'; detail: string }[]> => ipcRenderer.invoke('health:check'),
  elevatedHotkeysInstall: (): Promise<{ ok: boolean; reason?: string; detail?: string }> => ipcRenderer.invoke('hotkey:elevatedInstall'),
  elevatedHotkeysRemove: (): Promise<{ ok: boolean; reason?: string; detail?: string }> => ipcRenderer.invoke('hotkey:elevatedRemove'),
  hotkeyAvailable: (hotkey: string): Promise<string> => ipcRenderer.invoke('hotkey:available', hotkey),

  reviewClips: (sessionId: string): Promise<Clip[]> => ipcRenderer.invoke('review:clips', sessionId),
  reviewDone: (requests: UploadRequest[]): Promise<void> => ipcRenderer.invoke('review:done', requests),

  /** Kontrola aktualizací: stav, verze, odkud, důvod chyby, odkaz na ruční stažení (viz main/updater.ts). */
  checkUpdate: (): Promise<{ status: string; version?: string; url?: string; message?: string; source?: string; waitingForGame?: boolean }> => ipcRenderer.invoke('app:checkUpdate'),
  /** Stažená aktualizace: nainstalovat hned (appka se zavře a znovu spustí). 'busy' = běží vysílání / nahrávání zápasu. */
  installUpdate: (): Promise<'ok' | 'busy' | 'not-ready'> => ipcRenderer.invoke('app:installUpdate'),
  /** Aktualizace čeká na konec hry: stáhnout hned. */
  downloadUpdate: (): Promise<void> => ipcRenderer.invoke('app:downloadUpdate'),
  openLogs: (): Promise<string> => ipcRenderer.invoke('app:openLogs'),
  /** Snímání znovu (zvuk hry nešel otevřít). 'busy' = běží nahrávka zápasu nebo vysílání. */
  restartCapture: (): Promise<'ok' | 'busy'> => ipcRenderer.invoke('capture:restart'),
  /** Zvuk ve Windows (výchozí zařízení, Stereo Mix, výhradní režim). */
  openSoundSettings: (): Promise<void> => ipcRenderer.invoke('app:openSoundSettings'),
  /** Zmenšování klipů (Klipy -> úložiště): odhad, spuštění (bez ids = všechny vhodné), zrušení, zavření hlášení. */
  compressSummary: (level: 'light' | 'medium' | 'strong'): Promise<{ count: number; bytes: number; estimatedBytes: number; savingBytes: number }> =>
    ipcRenderer.invoke('clips:compressSummary', level),
  compressClips: (level: 'light' | 'medium' | 'strong', ids?: string[]): Promise<number> => ipcRenderer.invoke('clips:compress', level, ids),
  compressCancel: (): Promise<void> => ipcRenderer.invoke('clips:compressCancel'),
  compressDismiss: (): Promise<void> => ipcRenderer.invoke('clips:compressDismiss'),
  /** Který klip je otevřený v přehrávači (null = žádný) - zmenšování ho přeskočí. */
  setPlayerClip: (id: string | null): Promise<void> => ipcRenderer.invoke('player:current', id),
  /** Okno přes celou obrazovku (náhradní celá obrazovka přehrávače, když Fullscreen API nejde). */
  setWindowFullscreen: (on: boolean): Promise<void> => ipcRenderer.invoke('window:fullscreen', on),
  /** Scéna přehrávače přes celou obrazovku po kliknutí na ikonu ve videu (to kliknutí si vezme video). */
  playerStageFullscreen: (): Promise<void> => ipcRenderer.invoke('player:stageFullscreen'),
  /** Zabezpečení Windows: nastavení Smart App Control / Historie ochrany. */
  openWindowsSecurity: (page: 'smartapp' | 'history'): Promise<void> => ipcRenderer.invoke('app:openWindowsSecurity', page),
  copyDiagnostics: (): Promise<boolean> => ipcRenderer.invoke('app:copyDiagnostics'),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('app:openExternal', url),
  /** Otevře Kine: v režimu "Kine + klipy" jako záložku hlavního okna, jinak v prohlížeči. */
  openKine: (path?: string): Promise<void> => ipcRenderer.invoke('app:openKine', path ?? ''),
  /** Web Kine v okně: kde má ležet (obdélník obsahu), schovat, obnovit. */
  kineViewShow: (bounds: { x: number; y: number; width: number; height: number }): Promise<void> => ipcRenderer.invoke('kineView:show', bounds),
  kineViewHide: (): Promise<void> => ipcRenderer.invoke('kineView:hide'),
  kineViewReload: (): Promise<void> => ipcRenderer.invoke('kineView:reload'),
  onKineViewFailed: (cb: (description: string) => void) => on<string>('kineView:failed', cb),
  onKineViewRetry: (cb: () => void) => on<null>('kineView:retry', cb),
  /** Barva Kine (5x klik na logo); null = výchozí. Uloží se i na účet, když je hráč přihlášený. */
  setBrandColor: (color: string | null): Promise<void> => ipcRenderer.invoke('brand:set', color),
  /** Zápis do protokolu appky (chyby přehrávače apod.). */
  log: (message: string): Promise<void> => ipcRenderer.invoke('app:log', message),
  quit: (): Promise<void> => ipcRenderer.invoke('app:quit'),

  /** Okénko v rohu: text, druh (ok / warn / error / pending), jestli pípnout a jestli okénko vůbec ukázat (jen zvuk). */
  onToast: (cb: (t: { message: string; kind: string; sound?: boolean; show?: boolean }) => void) =>
    on<{ message: string; kind: string; sound?: boolean; show?: boolean }>('toast:show', cb),
  /** Hladiny zvuku hry a mikrofonu ze snímání (zhruba každou sekundu, jen když zásobník běží). */
  onAudioLevels: (cb: (levels: AudioLevels) => void) => on<AudioLevels>('audio:levels', cb),
  /** Poslední známé hladiny (null = zásobník neběží). */
  getAudioLevels: (): Promise<AudioLevels | null> => ipcRenderer.invoke('audio:levels'),
  /** Měřáky jsou na obrazovce - plynule (true), nebo už ne (false). */
  watchAudio: (fast: boolean): Promise<void> => ipcRenderer.invoke('audio:watch', fast),
};

const kineCapture = {
  platform: process.platform,
  onCommand: (cb: (c: CaptureCommand) => void) => on<CaptureCommand>('capture:command', cb),
  /** Kousek proudu: 'av' (obraz + zvuk hry, výchozí) nebo 'mic' (samostatný proud mikrofonu). */
  chunk: (generation: number, data: ArrayBuffer, kind: 'av' | 'mic' | 'cam' | 'pip' | 'chat' = 'av') => ipcRenderer.send('capture:chunk', generation, data, kind),
  /** Kousek proudu živého vysílání (generace vysílání). */
  liveChunk: (generation: number, data: ArrayBuffer) => ipcRenderer.send('capture:liveChunk', generation, data),
  event: (event: CaptureEvent) => ipcRenderer.send('capture:event', event),
  /** Snímek náhledu pro okno appky (malý JPEG). */
  previewFrame: (data: ArrayBuffer, info: PreviewFrameInfo) => ipcRenderer.send('capture:preview', data, info),
  /** Hlasové povely: 100 ms mikrofonu (float32, 16 kHz) a čas prvního vzorku. */
  voiceAudio: (data: ArrayBuffer, wall: number) => ipcRenderer.send('voice:audio', data, wall),
  sources: (): Promise<{ id: string; name: string; display_id: string; preferred?: boolean }[]> => ipcRenderer.invoke('capture:sources'),
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  /** Zvuk hry přímo z Windows (pomocník, WASAPI loopback) - když ho Chromium otevřít nejde. */
  loopbackStart: (): Promise<{ ok: true; format: { sampleRate: number; channels: number; channelMask: number; device: string } } | { ok: false; error: string }> =>
    ipcRenderer.invoke('loopback:start'),
  loopbackStop: () => ipcRenderer.send('loopback:stop'),
  /** Kousky zvuku: float32 stereo prokládaně (L, R, L, R...). */
  onLoopbackAudio: (cb: (samples: Uint8Array) => void) => on<Uint8Array>('loopback:audio', cb),
  /** Pomocník zařízení otevřel znovu (třeba s jinou vzorkovací frekvencí). */
  onLoopbackFormat: (cb: (format: { sampleRate: number; channels: number; channelMask: number; device: string }) => void) => on('loopback:format', cb),
  /** Pomocník skončil a znovu to nejde (důvod). */
  onLoopbackEnded: (cb: (why: string) => void) => on<string>('loopback:ended', cb),
  /** Hlasový chat (Discord…) z jiného výstupu než výchozího - stejný protokol; prázdné `device` = teď nic. */
  chatLoopbackStart: (): Promise<{ ok: true; format: { sampleRate: number; channels: number; channelMask: number; device: string } } | { ok: false; error: string }> =>
    ipcRenderer.invoke('loopback-chat:start'),
  chatLoopbackStop: () => ipcRenderer.send('loopback-chat:stop'),
  onChatLoopbackAudio: (cb: (samples: Uint8Array) => void) => on<Uint8Array>('loopback-chat:audio', cb),
  onChatLoopbackFormat: (cb: (format: { sampleRate: number; channels: number; channelMask: number; device: string }) => void) => on('loopback-chat:format', cb),
  onChatLoopbackEnded: (cb: (why: string) => void) => on<string>('loopback-chat:ended', cb),
};

contextBridge.exposeInMainWorld('kine', kine);
contextBridge.exposeInMainWorld('kineCapture', kineCapture);

export type KineBridge = typeof kine;
export type KineCaptureBridge = typeof kineCapture;
