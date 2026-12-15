import type { LiveCloudflareSeen, Visibility } from '../shared/types';
import { kineAiStateFrom, type KineAiState } from '../shared/aiEdit';

/**
 * Volání na Kine (stejné cesty, jaké používá webová appka při nahrávání).
 *
 *  POST /api/videos/create-upload-url  { fileSize, preferResumable }
 *       -> { mode: 'tus' | 'basic', uploadURL, videoId }
 *  POST /api/videos/confirm            { title, cloudflareVideoId, ... }
 *       -> { video: { id } }
 *  POST /api/videos/status             { videoId }
 *       -> { status: 'ready' | 'processing' }   (Kine se zeptá Cloudflare)
 *  POST /api/videos/cancel-upload      { cloudflareVideoId }
 *       -> { ok }   (zrušené / nepovedené nahrávání uvolní místo na Kine)
 *
 * Token je přístupový token Supabase (Bearer); dodává ho auth.ts.
 */

export class KineApiError extends Error {
  /** Kine říká "zkus to znovu za chvíli" (záznam vysílání ještě není / se uzavírá). */
  readonly retry: boolean;
  constructor(message: string, readonly status: number, retry = false, readonly code: string | null = null) {
    super(message);
    this.name = 'KineApiError';
    this.retry = retry;
  }
}

/** Jak dlouho čekat na Kine při přípravě a uložení nahrávání (pak chyba - fronta se nezasekne). */
export const UPLOAD_API_TIMEOUT_MS = 60_000;

export type UploadTarget = { mode: 'tus' | 'basic'; uploadURL: string; videoId: string };

export type ConfirmInput = {
  title: string;
  description: string;
  cloudflareVideoId: string;
  language: string;
  visibility: 'public' | 'subscribers' | 'private';
  width: number | null;
  height: number | null;
  hashtags: string[];
  /** Kapitoly (s od začátku) - Kine je ukáže na časové ose videa. */
  chapters?: { time: number; title: string }[];
  category: string;
  madeForKids: boolean;
  hasPaidPromotion: boolean;
  isAiGenerated: boolean;
};

export type VideoStatus = 'ready' | 'processing' | 'not-found';

/** Živé vysílání na Kine (/api/live/me): klíč pro vysílání a stav přenosu. */
export type LiveSetup = {
  /** Má server Cloudflare Stream? */
  configured: boolean;
  /** Proběhla na Kine migrace živého vysílání? */
  migrated: boolean;
  input: { rtmpsUrl: string; streamKey: string } | null;
  stream: {
    ownerId: string;
    title: string;
    description: string;
    category: string | null;
    /** Vlastní náhled přenosu (null = snímek z vysílání; undefined = starší Kine to neumí). */
    thumbnailUrl?: string | null;
    /** HLS vysílání u Cloudflare - appka podle něj hlídá, že diváci obraz vidí (null = starší Kine / neznámý kód). */
    hlsUrl?: string | null;
  } | null;
  /** Co se záznamem po skončení (null = nechat ve studiu). */
  recordingVisibility: Visibility | null;
  /** Umí Kine záznam zveřejnit sama (migrace supabase-migration-zive-2.sql)? */
  recordingAutoSupported: boolean;
};

/** Záznam vysílání zveřejněný jako video na Kine. */
export type PublishedRecording = { videoId: string; status: 'ready' | 'processing'; alreadyPublished: boolean };

/** GIF z hledání na Kine (Giphy přes server Kine) - náhled do okna a celý soubor do klipu. */
export type GifHit = {
  id: string;
  title: string;
  preview: { url: string; width: number; height: number };
  full: { url: string; width: number; height: number; size: number };
};

/** Stav nahrání u Cloudflare (KineApi.uploadState). */
export type UploadState = 'uploaded' | 'pending' | 'missing' | 'error';

/** Člověk, kterého jde přizvat ke spolupráci (vzájemný odběr na Kine). */
export type CollabCandidate = { id: string; username: string; avatarUrl: string | null };
export type CollabInviteResult = { invited: string[]; failed: { username: string; reason: string }[] };

/** Video z Kine jako další úhel (víc úhlů): kdo ho nahrál a odkud se dá stáhnout. */
export type AngleSource = {
  videoId: string;
  cloudflareVideoId: string;
  title: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  createdAt: string | null;
  owner: { id: string; username: string } | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Id videa z odkazu na Kine (…/watch/<uuid>, …/embed/<uuid>) nebo samotné id; jinak null. */
export function kineVideoIdFrom(text: string): string | null {
  const t = String(text ?? '').trim();
  if (UUID.test(t)) return t.toLowerCase();
  const m = /\/(?:watch|embed|v)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i.exec(t);
  return m ? m[1].toLowerCase() : null;
}

export type CloudSound = { id: string; name: string; sizeBytes: number; durationSeconds: number | null };

export type KineApi = {
  siteUrl(): string;
  /** Hledání GIFů (stejný zdroj jako GIFy na Kine); prázdný dotaz = trendy. */
  searchGifs(query: string, offset?: number): Promise<GifHit[]>;
  /**
   * `durationSeconds`: délka klipu (Kine podle ní hlídá limity a rezervuje místo); null = neznámá.
   * `signal`: hráč nahrávání zrušil / rozjela se hra - čekání na Kine skončí hned.
   */
  createUploadUrl(fileSize: number, durationSeconds?: number | null, signal?: AbortSignal): Promise<UploadTarget>;
  confirm(input: ConfirmInput): Promise<{ id: string }>;
  /** Zrušené / nepovedené nahrávání: Kine ho přestane počítat mezi rozpracovaná a smaže rezervu u Cloudflare. */
  cancelUpload?(cloudflareVideoId: string): Promise<void>;
  /**
   * Došel soubor celý ke Cloudflare? (Kine se zeptá Cloudflare na stav nahrání.)
   * 'uploaded' = celý (zpracovává se / hotové), 'pending' = nedokončené, 'missing' = nahrání
   * neexistuje, 'error' = Cloudflare ho odmítl; null = Kine to neumí říct (starší web, výpadek).
   */
  uploadState?(cloudflareVideoId: string): Promise<UploadState | null>;
  /** Lidi, které jde přizvat ke spolupráci na videu (vzájemný odběr). */
  collabCandidates?(): Promise<CollabCandidate[]>;
  /** Pozvánky ke spolupráci na nahraném videu (jako na YouTube: video se objeví i na jejich kanálech). */
  inviteCollaborators?(videoId: string, collaboratorIds: string[], message: string): Promise<CollabInviteResult>;
  /** Video z Kine jako další úhel: jen když ho přihlášený smí vidět. */
  angleSource?(videoId: string): Promise<AngleSource>;
  /** Soubor MP4 ke stažení (Cloudflare ho připraví; 'processing' = zeptat se za chvíli). */
  downloadUrl?(cloudflareVideoId: string): Promise<{ status: 'ready' | 'processing'; url: string | null }>;
  /**
   * Je video na Kine už zpracované? Kine se zeptá Cloudflare a když je
   * hotovo, přepne ho na "ready" - do té doby není v žádném seznamu na
   * Kine vidět. Volá se po nahrání dokola, dokud není hotovo.
   */
  status(videoId: string, onPercent?: (percent: number) => void): Promise<VideoStatus>;
  /** Klíč a stav živého vysílání přihlášeného hráče. */
  liveSetup(): Promise<LiveSetup>;
  /** Založí klíč pro vysílání (když ještě není) a vrátí ho. */
  liveCreate(): Promise<LiveSetup>;
  /** Název, popis a kategorie přenosu (vidí je diváci na Kine). */
  liveDetails(details: { title: string; description: string; category: string | null }): Promise<void>;
  /** Co se záznamem po skončení vysílání (null = nechat ve studiu, jinak zveřejnit s touhle viditelností). */
  liveSetRecordingVisibility(visibility: Visibility | null): Promise<{ value: Visibility | null; supported: boolean }>;
  /** Záznam posledního vysílání -> video na Kine (Cloudflare ho nahrálo samo). */
  livePublishRecording(options: { title: string; visibility: Visibility; language?: string }): Promise<PublishedRecording>;
  /**
   * Appka řekne Kine, že vysílá (started / ping po ~15 s / stopped). Kine podle
   * toho ukáže vysílání jako živé hned, ne až když ho najde u Cloudflare.
   * `confirmed`: Cloudflare proud opravdu přijímá.
   */
  liveSignal(action: 'started' | 'ping' | 'stopped'): Promise<{
    confirmed: boolean;
    viewers: number | null;
    recording: { videoId: string; status: 'ready' | 'processing' } | null;
    recordingUid?: string | null;
    /** Je přenos na Kine živě (novější Kine; starší null). */
    live?: boolean | null;
    /** Co o vstupu řekl Cloudflare (novější Kine) - do deníku. */
    cloudflare?: LiveCloudflareSeen | null;
    /** Kontrola obsahu přenos skryla z Živě (čeká na moderátora) - jen majitel ho tam vidí. */
    hidden?: boolean;
  }>;
  /**
   * Záznam vysílání ke stažení do PC: Kine ho nechá u Cloudflare vyrobit jako
   * MP4 - "inprogress" = zeptat se znovu za chvíli. videoUid "latest" = poslední.
   */
  liveRecordingDownload(videoUid: string): Promise<{ uid: string; status: 'ready' | 'inprogress'; url: string | null; percent: number | null }>;
  /** Zahodit záznam vysílání (smaže se u Cloudflare, nikde se neuloží) - vždy konkrétní id, ne "latest". */
  /**
   * Zahodit záznam: podle id, nebo (appka id nezná) všechny záznamy z okna vysílání
   * `since`-`until` (ms). Chyba se `retry` = záznam ještě není / vysílání se ještě uzavírá.
   */
  liveRecordingDiscard(target: string | { since: number; until: number }): Promise<{ uid: string; uids: string[] }>;
  /** Vlastní náhled přenosu (JPEG 1280×720) -> Kine; vrací jeho adresu. */
  liveSetThumbnail(jpeg: Uint8Array): Promise<{ thumbnailUrl: string | null }>;
  /** Náhled přenosu zase jako snímek z vysílání. */
  liveRemoveThumbnail(): Promise<void>;
  /** Kine AI a sdílení dat pro zlepšování AI: stav a souhlas přihlášeného hráče. */
  aiState(): Promise<KineAiState>;
  aiConsent(patch: { adult?: boolean; share?: boolean }): Promise<KineAiState>;
  /** Vypne sdílení a smaže všechno, co hráč sdílel. */
  aiDeleteData(): Promise<KineAiState & { deleted: number }>;
  /** Plán střihů od Kine AI z přepisu a zmenšených snímků (stojí peníze - server hlídá limity). */
  aiEdit(body: unknown, signal?: AbortSignal): Promise<{ plan: unknown; limit: number; used: number }>;
  /**
   * Kine AI Pro: malá kopie kousku klipu (MP4 v base64, nejvýš 180 s) -> co se v něm říká, kdo
   * mluví, zvuky a dění v obraze. Stojí minuty Kine AI Pro (server je hlídá a počítá).
   */
  aiWatch(body: unknown, signal?: AbortSignal): Promise<{ watch: unknown; pro: { usedMinutes: number; limitMinutes: number; trial: boolean } }>;
  /** Vzorek pro zlepšování AI (jen se souhlasem); vrátí adresy, kam nahrát video a snímky. */
  aiSample(body: unknown): Promise<{ id: string; uploads: { video: string | null; frames: string | null } }>;
  /** Hudba v cloudu (Klipy Plus): seznam, adresa ke stažení, začátek a potvrzení nahrání, smazání. */
  sounds(): Promise<{ sounds: CloudSound[]; plus: boolean; maxBytes: number }>;
  soundUrl(id: string): Promise<{ url: string; name: string; ext: string; durationSeconds: number | null }>;
  soundUploadStart(body: { name: string; sizeBytes: number; durationSeconds: number | null }): Promise<{ id: string; url: string }>;
  soundUploadDone(id: string): Promise<void>;
  soundDelete(id: string): Promise<void>;
  /**
   * Dokreslení do zastaveného snímku (Kine AI Pro, 0.26.0): snímek (JPEG v base64) a co dokreslit;
   * vrátí upravený obrázek (base64 + typ). Server hlídá, kolik dokreslení hráč smí.
   */
  aiDraw(body: { jpeg: string; prompt: string; language: string }, signal?: AbortSignal): Promise<{ image: string; mime: string }>;
};

const VISIBILITY_VALUES: readonly Visibility[] = ['public', 'subscribers', 'private'];
function visibilityFrom(value: unknown): Visibility | null {
  return VISIBILITY_VALUES.includes(value as Visibility) ? (value as Visibility) : null;
}

function liveSetupFrom(data: any): LiveSetup {
  const input = data?.input && typeof data.input.rtmpsUrl === 'string' && typeof data.input.streamKey === 'string' ? { rtmpsUrl: data.input.rtmpsUrl as string, streamKey: data.input.streamKey as string } : null;
  const s = data?.stream;
  return {
    configured: data?.configured !== false,
    migrated: data?.migrated !== false,
    input,
    stream:
      s && typeof s.ownerId === 'string'
        ? {
            ownerId: s.ownerId,
            title: String(s.title ?? ''),
            description: String(s.description ?? ''),
            category: typeof s.category === 'string' ? s.category : null,
            // Starší Kine pole vůbec nepošle (undefined) - appka pak náhled nenabízí jako uložený.
            ...(s.thumbnailUrl === undefined ? {} : { thumbnailUrl: typeof s.thumbnailUrl === 'string' && /^https:\/\//.test(s.thumbnailUrl) ? s.thumbnailUrl : null }),
            // Jen HLS od Cloudflare (appka ho čte jako divák - nic jiného tudy nepouští).
            hlsUrl: typeof s.hlsUrl === 'string' && /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\//i.test(s.hlsUrl) ? s.hlsUrl : null,
          }
        : null,
    recordingVisibility: visibilityFrom(data?.recordingVisibility),
    recordingAutoSupported: data?.recordingAutoSupported === true,
  };
}

export function createKineApi(deps: {
  siteUrl: () => string;
  getToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  /** Kine odpověděla 426: appka je moc stará (nahrávat a vysílat nepůjde, dokud se neaktualizuje). */
  onUpdateRequired?: () => void;
}): KineApi {
  const rawFetch = deps.fetchImpl ?? fetch;
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    const res = await rawFetch(input, init);
    if (res.status === 426) {
      try {
        deps.onUpdateRequired?.();
      } catch {
        // Hlášení "aktualizuj" nesmí shodit volání.
      }
    }
    return res;
  }) as typeof fetch;

  async function post(path: string, body: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<any> {
    const token = await deps.getToken();
    if (!token) throw new KineApiError('Nejsi přihlášený.', 401);
    const signals = [...(timeoutMs ? [AbortSignal.timeout(timeoutMs)] : []), ...(signal ? [signal] : [])];
    let res: Response;
    try {
      res = await fetchImpl(`${deps.siteUrl()}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        ...(signals.length > 0 ? { signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) } : {}),
      });
    } catch (e) {
      // Kine neodpověděla včas: srozumitelná chyba místo "The operation was aborted due to timeout".
      if ((e as { name?: string })?.name === 'TimeoutError' && !signal?.aborted) throw new KineApiError('Kine teď neodpovídá - zkus to prosím za chvíli znovu.', 504, true);
      throw e;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new KineApiError(
        typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`,
        res.status,
        data?.retry === true,
        typeof data?.code === 'string' ? data.code : null
      );
    }
    return data;
  }

  async function get(path: string): Promise<any> {
    const token = await deps.getToken();
    if (!token) throw new KineApiError('Nejsi přihlášený.', 401);
    const res = await fetchImpl(`${deps.siteUrl()}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new KineApiError(typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`, res.status, false, typeof data?.code === 'string' ? data.code : null);
    return data;
  }

  /** PATCH / DELETE s přihlášením (stejné zacházení s chybami jako get / post). */
  async function send(method: 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<any> {
    const token = await deps.getToken();
    if (!token) throw new KineApiError('Nejsi přihlášený.', 401);
    const res = await fetchImpl(`${deps.siteUrl()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new KineApiError(typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`, res.status, false, typeof data?.code === 'string' ? data.code : undefined);
    return data;
  }

  /** Adresa ke stažení písničky: jen https a jen úložiště Supabase. */
  const downloadUrl = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    try {
      const u = new URL(v);
      return u.protocol === 'https:' && /\.supabase\.co$/i.test(u.hostname) && u.pathname.startsWith('/storage/v1/object/sign/') ? u.toString() : null;
    } catch {
      return null;
    }
  };

  /** Adresa pro nahrání souboru vzorku: jen https a jen úložiště Supabase (jinam appka nic nepošle). */
  const uploadUrl = (v: unknown): string | null => {
    const url = (v as { url?: unknown } | null)?.url;
    if (typeof url !== 'string') return null;
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && /\.supabase\.co$/i.test(u.hostname) && u.pathname.startsWith('/storage/v1/object/upload/sign/') ? u.toString() : null;
    } catch {
      return null;
    }
  };

  return {
    async aiState() {
      return kineAiStateFrom(await get('/api/desktop/ai-consent'));
    },
    async aiConsent(patch) {
      return kineAiStateFrom(await post('/api/desktop/ai-consent', { ...(typeof patch.adult === 'boolean' ? { adult: patch.adult } : {}), ...(typeof patch.share === 'boolean' ? { share: patch.share } : {}) }, 20000));
    },
    async aiDeleteData() {
      const token = await deps.getToken();
      if (!token) throw new KineApiError('Nejsi přihlášený.', 401);
      const res = await fetchImpl(`${deps.siteUrl()}/api/desktop/ai-consent`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new KineApiError(typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`, res.status, false, typeof data?.code === 'string' ? data.code : null);
      return { ...kineAiStateFrom(data), deleted: Number.isFinite(Number(data?.deleted)) ? Math.max(0, Math.round(Number(data.deleted))) : 0 };
    },
    async aiEdit(body, signal) {
      // Server má na plán až 2 minuty (velký sestřih s efekty) - appka čeká o chvilku déle.
      const data = await post('/api/desktop/ai-edit', body, 140000, signal);
      return { plan: data?.plan ?? null, limit: Number(data?.limit) || 0, used: Number(data?.used) || 0 };
    },
    async aiWatch(body, signal) {
      // Server má na odpověď Gemini až 2 minuty; nahrání pár MB k tomu.
      const data = await post('/api/desktop/ai-watch', body, 140000, signal);
      const pro = data?.pro ?? {};
      return {
        watch: data?.watch ?? null,
        pro: { usedMinutes: Math.max(0, Number(pro.usedMinutes) || 0), limitMinutes: Math.max(0, Number(pro.limitMinutes) || 0), trial: pro.trial === true },
      };
    },
    async aiDraw(body, signal) {
      const data = await post('/api/desktop/ai-draw', body, 90000, signal);
      const image = typeof data?.image === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(data.image) ? data.image : '';
      const mime = data?.mime === 'image/jpeg' || data?.mime === 'image/webp' ? data.mime : 'image/png';
      if (!image) throw new KineApiError('ai-bad-answer', 502, false, 'ai-bad-answer');
      return { image, mime };
    },
    async aiSample(body) {
      const data = await post('/api/desktop/ai-sample', body, 30000);
      return { id: typeof data?.id === 'string' ? data.id : '', uploads: { video: uploadUrl(data?.uploads?.video), frames: uploadUrl(data?.uploads?.frames) } };
    },
    async sounds() {
      const data = await get('/api/desktop/sounds');
      const list = Array.isArray(data?.sounds) ? data.sounds : [];
      return {
        sounds: list
          .filter((x: any) => x && typeof x.id === 'string' && typeof x.name === 'string')
          .map((x: any) => ({ id: x.id, name: String(x.name).slice(0, 200), sizeBytes: Math.max(0, Number(x.sizeBytes) || 0), durationSeconds: Number(x.durationSeconds) > 0 ? Number(x.durationSeconds) : null })),
        plus: data?.plus === true,
        maxBytes: Number(data?.limits?.maxBytes) > 0 ? Number(data.limits.maxBytes) : 20 * 1024 * 1024,
      };
    },
    async soundUrl(id) {
      const data = await get(`/api/desktop/sounds?id=${encodeURIComponent(id)}`);
      const url = downloadUrl(data?.url);
      const ext = typeof data?.ext === 'string' && /^[a-z0-9]{2,5}$/.test(data.ext) ? data.ext : '';
      if (!url || !ext) throw new KineApiError('sound-bad-answer', 502, false, 'sound-bad-answer');
      return { url, ext, name: typeof data?.name === 'string' ? data.name.slice(0, 200) : `hudba.${ext}`, durationSeconds: Number(data?.durationSeconds) > 0 ? Number(data.durationSeconds) : null };
    },
    async soundUploadStart(body) {
      const data = await post('/api/desktop/sounds', body, 30000);
      const url = uploadUrl(data?.upload);
      if (typeof data?.id !== 'string' || !url) throw new KineApiError('sound-bad-answer', 502, false, 'sound-bad-answer');
      return { id: data.id, url };
    },
    async soundUploadDone(id) {
      await send('PATCH', '/api/desktop/sounds', { id });
    },
    async soundDelete(id) {
      await send('DELETE', `/api/desktop/sounds?id=${encodeURIComponent(id)}`);
    },
    siteUrl: deps.siteUrl,
    async searchGifs(query, offset = 0) {
      const params = new URLSearchParams({ q: query.trim().slice(0, 100), offset: String(Math.max(0, Math.min(200, Math.round(offset)))) });
      const data = await get(`/api/gifs/search?${params}`);
      const list = Array.isArray(data?.gifs) ? data.gifs : [];
      const okUrl = (u: unknown) => typeof u === 'string' && /^https:\/\/([a-z0-9-]+\.)*giphy\.com\//i.test(u);
      return list
        .filter((g: any) => g && typeof g.id === 'string' && okUrl(g.preview?.url) && okUrl(g.full?.url))
        .map((g: any) => ({
          id: g.id,
          title: typeof g.title === 'string' ? g.title : '',
          preview: { url: g.preview.url, width: Number(g.preview.width) || 0, height: Number(g.preview.height) || 0 },
          full: { url: g.full.url, width: Number(g.full.width) || 0, height: Number(g.full.height) || 0, size: Number(g.full.size) || 0 },
        }));
    },
    async createUploadUrl(fileSize, durationSeconds, signal) {
      const data = await post(
        '/api/videos/create-upload-url',
        {
          fileSize,
          preferResumable: true,
          ...(typeof durationSeconds === 'number' && durationSeconds > 0 ? { durationSeconds } : {}),
        },
        UPLOAD_API_TIMEOUT_MS,
        signal
      );
      if (!data?.uploadURL || !data?.videoId) throw new KineApiError('Kine nevrátila adresu pro nahrání.', 500);
      return { mode: data.mode === 'tus' ? 'tus' : 'basic', uploadURL: data.uploadURL, videoId: data.videoId };
    },
    async uploadState(cloudflareVideoId) {
      try {
        const data = await post('/api/videos/upload-state', { cloudflareVideoId }, 20_000);
        const state = data?.state;
        return state === 'uploaded' || state === 'pending' || state === 'missing' || state === 'error' ? state : null;
      } catch {
        // Starší Kine (404) nebo výpadek - nevíme.
        return null;
      }
    },
    async collabCandidates() {
      const data = await get('/api/videos/collab-candidates');
      const list = Array.isArray(data?.people) ? data.people : [];
      return list
        .filter((p: any) => p && typeof p.id === 'string' && UUID.test(p.id) && typeof p.username === 'string' && p.username)
        .slice(0, 500)
        .map((p: any) => ({ id: p.id, username: String(p.username).slice(0, 40), avatarUrl: typeof p.avatar_url === 'string' && /^https:\/\//.test(p.avatar_url) ? p.avatar_url : null }));
    },
    async inviteCollaborators(videoId, collaboratorIds, message) {
      const data = await post('/api/videos/collab-invite', { videoId, collaboratorIds: collaboratorIds.slice(0, 3), message: String(message ?? '').slice(0, 300) }, 20_000);
      const invited = Array.isArray(data?.invited) ? data.invited.filter((x: unknown) => typeof x === 'string') : [];
      const failed = Array.isArray(data?.failed)
        ? data.failed.filter((f: any) => f && typeof f.username === 'string').map((f: any) => ({ username: f.username, reason: typeof f.reason === 'string' ? f.reason : 'error' }))
        : [];
      return { invited, failed };
    },
    async angleSource(videoId) {
      const data = await post('/api/videos/angle-source', { videoId }, 20_000);
      const v = data?.video;
      if (!v || typeof v.cloudflareVideoId !== 'string') throw new KineApiError('Video nejde použít.', 404);
      return {
        videoId: String(v.id ?? videoId),
        cloudflareVideoId: v.cloudflareVideoId,
        title: typeof v.title === 'string' ? v.title.slice(0, 150) : '',
        durationSeconds: Number.isFinite(Number(v.durationSeconds)) && Number(v.durationSeconds) > 0 ? Number(v.durationSeconds) : null,
        width: Number(v.width) > 0 ? Number(v.width) : null,
        height: Number(v.height) > 0 ? Number(v.height) : null,
        createdAt: typeof v.createdAt === 'string' ? v.createdAt : null,
        owner: v.owner && typeof v.owner.id === 'string' && typeof v.owner.username === 'string' ? { id: v.owner.id, username: v.owner.username } : null,
      };
    },
    async downloadUrl(cloudflareVideoId) {
      const data = await post('/api/videos/enable-download', { cloudflareVideoId }, 30_000);
      const url = typeof data?.url === 'string' && /^https:\/\/[a-z0-9.-]+\.(cloudflarestream\.com|videodelivery\.net)\//i.test(data.url) ? data.url : null;
      return { status: data?.status === 'ready' && url ? 'ready' : 'processing', url };
    },
    async cancelUpload(cloudflareVideoId) {
      // 404 / 409 = starší Kine (bez zrušení) nebo už uložené video - není co uvolnit, chyba to není.
      try {
        await post('/api/videos/cancel-upload', { cloudflareVideoId }, 20_000);
      } catch (e) {
        if (e instanceof KineApiError && (e.status === 404 || e.status === 409 || e.status === 405)) return;
        throw e;
      }
    },
    async confirm(input) {
      const data = await post('/api/videos/confirm', {
        title: input.title,
        description: input.description,
        cloudflareVideoId: input.cloudflareVideoId,
        madeForKids: input.madeForKids,
        hasPaidPromotion: input.hasPaidPromotion,
        isAiGenerated: input.isAiGenerated,
        language: input.language,
        category: input.category,
        visibility: input.visibility,
        isPremiere: false,
        scheduledAt: null,
        width: input.width,
        height: input.height,
        chapters: input.chapters ?? [],
        captions: [],
        hashtags: input.hashtags,
      }, UPLOAD_API_TIMEOUT_MS);
      if (!data?.video?.id) throw new KineApiError('Kine video neuložila.', 500);
      return { id: data.video.id as string };
    },
    async status(videoId, onPercent) {
      // Bez přihlášení to jde taky (stav videa není tajný), token se ale pošle, když je.
      const token = await deps.getToken();
      const res = await fetchImpl(`${deps.siteUrl()}/api/videos/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ videoId }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 404) return 'not-found';
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new KineApiError(typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`, res.status);
      if (data?.status === 'ready') return 'ready';
      // Novější Kine řekne, kolik má Cloudflare zpracováno (dlouhá videa trvají minuty).
      if (Number.isFinite(data?.percent) && data.percent >= 0 && data.percent <= 100) onPercent?.(Math.floor(data.percent));
      return 'processing';
    },
    async liveSetup() {
      return liveSetupFrom(await get('/api/live/me'));
    },
    async liveCreate() {
      return liveSetupFrom({ configured: true, migrated: true, ...(await post('/api/live/me', { action: 'create' })) });
    },
    async liveSignal(action) {
      const data: any = await post('/api/live/me', { action });
      // Počet diváků posílá novější Kine (Cloudflare); starší nic - pak null.
      const viewers = Number.isInteger(data?.viewers) && data.viewers >= 0 ? Number(data.viewers) : null;
      // Po "stopped": záznam, který Kine zveřejnila sama (nastavení "Po skončení vysílání").
      const r = data?.recording;
      const recording = r && typeof r.videoId === 'string' ? { videoId: r.videoId as string, status: r.status === 'ready' ? ('ready' as const) : ('processing' as const) } : null;
      // Po "stopped": id záznamu právě skončeného vysílání (novější Kine) - Stáhnout / Zahodit míří na něj.
      const recordingUid = typeof data?.recordingUid === 'string' && /^[a-z0-9]{6,64}$/i.test(data.recordingUid) ? (data.recordingUid as string) : null;
      // Novější Kine: je přenos na Kine živě a co o vstupu říká Cloudflare (starší nic - null).
      const live = typeof data?.live === 'boolean' ? (data.live as boolean) : null;
      const c = data?.cloudflare;
      const tri = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
      const cloudflare: LiveCloudflareSeen | null = c && typeof c === 'object' ? { lifecycle: tri(c.lifecycle), listed: c.listed === true, hls: tri(c.hls) } : null;
      return { confirmed: data?.confirmed === true, viewers, recording, recordingUid, live, cloudflare, hidden: data?.hidden === 'moderation' };
    },
    async liveDetails(details) {
      await post('/api/live/me', { action: 'details', title: details.title.slice(0, 100), description: details.description.slice(0, 2000), category: details.category });
    },
    async liveSetRecordingVisibility(visibility) {
      const data: any = await post('/api/live/me', { action: 'details', recordingVisibility: visibility }, 20000);
      // Starší Kine (bez migrace) hodnotu neuloží a pošle recordingAutoSupported: false.
      return { value: visibilityFrom(data?.recordingVisibility), supported: data?.recordingAutoSupported !== false };
    },
    async liveSetThumbnail(jpeg) {
      const token = await deps.getToken();
      if (!token) throw new KineApiError('Nejsi přihlášený.', 401);
      const res = await fetchImpl(`${deps.siteUrl()}/api/live/thumbnail`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` },
        body: jpeg as unknown as BodyInit,
        signal: AbortSignal.timeout(45000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new KineApiError(typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`, res.status);
      // Jen https (jako u liveSetupFrom) - adresa jde do <img> v okně appky.
      return { thumbnailUrl: typeof data?.thumbnailUrl === 'string' && /^https:\/\//.test(data.thumbnailUrl) ? data.thumbnailUrl : null };
    },
    async liveRemoveThumbnail() {
      const token = await deps.getToken();
      if (!token) throw new KineApiError('Nejsi přihlášený.', 401);
      const res = await fetchImpl(`${deps.siteUrl()}/api/live/thumbnail`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new KineApiError(typeof data?.error === 'string' ? data.error : `Kine odpověděla ${res.status}.`, res.status);
    },
    async liveRecordingDownload(videoUid) {
      // Vlastní cesta: starší Kine na ni odpoví 404 (na /api/live/recordings by záznam zveřejnila).
      const data: any = await post('/api/live/recordings/download', { videoUid: videoUid || 'latest' }, 30000);
      if (typeof data?.uid !== 'string') throw new KineApiError('Kine záznam nenašla.', 404);
      const url = typeof data.url === 'string' && /^https:\/\//.test(data.url) ? data.url : null;
      return { uid: data.uid, status: data.status === 'ready' && url ? 'ready' : 'inprogress', url, percent: typeof data.percent === 'number' ? data.percent : null };
    },
    async liveRecordingDiscard(target) {
      // clientNow: hodiny počítače - server si podle nich okno posune na svůj čas (hodiny se můžou lišit).
      const body = typeof target === 'string' ? { videoUid: target } : { since: Math.round(target.since), until: Math.round(target.until), clientNow: Date.now() };
      const data: any = await post('/api/live/recordings/discard', body, 30000);
      if (typeof data?.uid !== 'string') throw new KineApiError('Kine záznam nesmazala.', 500);
      const uids = Array.isArray(data.uids) ? data.uids.filter((u: unknown): u is string => typeof u === 'string') : [data.uid];
      return { uid: data.uid, uids };
    },
    async livePublishRecording(options) {
      const data: any = await post(
        '/api/live/recordings',
        { videoUid: 'latest', title: options.title.slice(0, 150), visibility: options.visibility, language: options.language, rightAfterStream: true },
        45000
      );
      if (typeof data?.videoId !== 'string') throw new KineApiError('Kine záznam nezveřejnila.', 500);
      return { videoId: data.videoId, status: data.status === 'ready' ? 'ready' : 'processing', alreadyPublished: data.alreadyPublished === true };
    },
  };
}
