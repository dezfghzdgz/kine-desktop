import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage, shell } from 'electron';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NO_PRICES, hasClipsPlus, hasKinePlus, normalizePlan, type AccountInfo } from '../shared/plan';
import { appOutdated } from '../shared/kineClient';
import { generatedUsername, isGeneratedUsername, validateUsername } from '../shared/username';
import { log } from './log';

/**
 * Přihlášení k Kine.
 *
 * Appka NEMÁ zadrátované klíče k databázi - stáhne si je z Kine
 * (/api/desktop/config: adresa Supabase a veřejný "anon" klíč, ten samý,
 * který má každý návštěvník webu v prohlížeči). Díky tomu jde appka
 * přepnout na jinou instalaci Kine (vývoj na localhostu) bez nové verze.
 *
 * Přihlášení jen přes prohlížeč: appka otevře kine.../connect?port=…&state=…,
 * hráč se tam přihlásí (nebo už přihlášený je) a klikne "Připojit počítač".
 * Stránka si od Kine vyžádá jednorázový přihlašovací token PRO TENHLE počítač
 * a pošle ho na http://127.0.0.1:<port>/link (nebo přes odkaz kine://link…).
 * Appka z něj udělá vlastní relaci - s vlastním obnovovacím tokenem, takže se
 * prohlížeč a appka navzájem neodhlašují.
 *
 * E-mail a heslo přímo v appce od 0.13.3 nejsou: web má ochranu proti botům
 * (Cloudflare Turnstile, ověřuje ji Supabase) a appka by ji obcházet neměla.
 * Heslo se tak zadává jen na webu Kine - appka ho nikdy nevidí.
 *
 * Relace se ukládá zašifrovaná systémem (safeStorage: na Windows DPAPI),
 * takže si ji nepřečte jiný uživatel počítače. Kde šifrování není (Linux bez
 * klíčenky), relace zůstane jen v paměti - nešifrovaně se nezapisuje.
 */

/** Pod tímhle klíčem má knihovna Supabase relaci v úložišti appky (auth.bin). */
const STORAGE_KEY = 'kine-desktop-auth';

export type DesktopConfig = { supabaseUrl: string; supabaseAnonKey: string; siteUrl: string };

export type Account = AccountInfo;

type Listener = (account: Account | null) => void;

export class Auth {
  private client: SupabaseClient | null = null;
  private clientFor: string | null = null;
  private account: Account | null = null;
  private listeners = new Set<Listener>();
  private linkServer: Server | null = null;
  private linkState: string | null = null;
  private readonly dir: string;
  /**
   * Relace jen v paměti - když systém neumí šifrovat (Linux bez klíčenky). Drží se
   * mezi klienty Supabase (jiná adresa webu); null = relace je v šifrovaném auth.bin.
   */
  private memory: Record<string, string> | null = null;
  private memoryNoticed = false;
  /** Kine řekla, že je appka moc stará (minDesktopVersion / 426 / updateRequired). */
  onUpdateRequired: (() => void) | null = null;

  /**
   * `fetchImpl`: fetch s hlavičkou appky (X-Kine-App - src/shared/kineClient.ts),
   * ať server ví, jaká verze se ptá.
   */
  constructor(
    private siteUrl: () => string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.dir = app.getPath('userData');
  }

  private updateRequired(why: string): void {
    log(`Kine: appka je moc stará (${why}) - je potřeba aktualizovat`);
    try {
      this.onUpdateRequired?.();
    } catch {
      // nic
    }
  }

  onChange(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  current(): Account | null {
    return this.account;
  }

  /** Běží přihlášení přes prohlížeč (appka čeká na odkaz z webu)? */
  loginPending(): boolean {
    return this.linkState !== null;
  }

  /** Ověření účtu u Kine po startu (běží na pozadí) - pro testy a pro to, co chce čerstvá data. */
  private startup: Promise<void> = Promise.resolve();

  verified(): Promise<void> {
    return this.startup;
  }

  /**
   * Při startu: kdo je přihlášený, se ví hned z relace na disku (a z poslední odpovědi
   * Kine - jméno, předplatné); ověření u Kine běží na pozadí. Dřív start appky na
   * přihlášení čekal - bez sítě (počítač se právě zapnul) i půl minuty, a po tu dobu
   * appka nehlídala hry ani nenahrávala.
   */
  async init(): Promise<void> {
    const stored = this.storedUser();
    if (stored) this.setAccount(this.offlineAccount(stored));
    this.startup = (async () => {
      try {
        const client = await this.getClient();
        const { data } = await client.auth.getSession();
        if (data.session) await this.loadAccount();
        // Relace na disku je, jen ji teď nejde obnovit (není síť): hráč zůstává přihlášený
        // a obnova se zkusí znovu (keepOffline). Relaci, kterou server odmítl, knihovna
        // z disku smazala - pak je hráč odhlášený doopravdy.
        else if (!this.keepOffline('při startu není síť') && this.account) {
          log('přihlášení: uložená relace už neplatí - v appce odhlášeno');
          this.setAccount(null);
        }
      } catch (e) {
        log(`obnova přihlášení: ${(e as Error).message}`);
        this.keepOffline((e as Error).message);
      }
    })();
  }

  /**
   * Kdo je přihlášený podle relace uložené na disku - i když přístupový token mezitím
   * vypršel a obnovit ho teď nejde (není síť). Null = žádná relace uložená není.
   */
  private storedUser(): { id: string; email: string | null } | null {
    try {
      const raw = this.storage().getItem(STORAGE_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw) as { refresh_token?: unknown; user?: { id?: unknown; email?: unknown } } | null;
      if (!session || typeof session.refresh_token !== 'string' || !session.refresh_token || typeof session.user?.id !== 'string') return null;
      return { id: session.user.id, email: typeof session.user.email === 'string' ? session.user.email : null };
    } catch {
      return null;
    }
  }

  /** Poslední účet, jak ho potvrdila Kine (bez e-mailu) - pro start appky bez sítě. */
  private rememberAccount(account: Account): void {
    try {
      const { email: _email, prices: _prices, ...rest } = account;
      writeFileSync(join(this.dir, 'account.json'), JSON.stringify(rest));
    } catch {
      // nevadí - bez sítě se vezme náhradní jméno
    }
  }

  private lastAccount(userId: string): Omit<Account, 'email' | 'prices'> | null {
    try {
      const raw = JSON.parse(readFileSync(join(this.dir, 'account.json'), 'utf8')) as Partial<Account> | null;
      if (!raw || raw.userId !== userId || typeof raw.username !== 'string') return null;
      const plan = normalizePlan(raw.plan);
      return {
        userId,
        username: raw.username,
        usernameChosen: raw.usernameChosen === true,
        plan,
        planUntil: typeof raw.planUntil === 'string' ? raw.planUntil : null,
        clipsPlus: raw.clipsPlus === true,
        kinePlus: raw.kinePlus === true,
        maxClipSeconds: typeof raw.maxClipSeconds === 'number' && raw.maxClipSeconds > 0 ? raw.maxClipSeconds : 60,
        plusAvailable: raw.plusAvailable === true,
        brandColor: typeof raw.brandColor === 'string' ? raw.brandColor : null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Účet bez sítě: jméno a předplatné z poslední úspěšné odpovědi Kine (account.json), ať
   * hráč s Klipy Plus není bez sítě chvíli "zdarma"; bez ní náhradní jméno a základní plán.
   */
  private offlineAccount(stored: { id: string; email: string | null }): Account {
    const last = this.lastAccount(stored.id);
    return {
      userId: stored.id,
      username: last?.username ?? generatedUsername(stored.id),
      usernameChosen: last?.usernameChosen ?? false,
      email: stored.email,
      plan: last?.plan ?? 'free',
      planUntil: last?.planUntil ?? null,
      clipsPlus: last?.clipsPlus ?? false,
      kinePlus: last?.kinePlus ?? false,
      maxClipSeconds: last?.maxClipSeconds ?? 60,
      plusAvailable: last?.plusAvailable ?? false,
      prices: NO_PRICES,
      brandColor: last?.brandColor ?? null,
    };
  }

  /** Právě běží odhlášení z appky (událost SIGNED_OUT pak není "odhlášení odjinud"). */
  private loggingOut = false;
  private offlineRetry: ReturnType<typeof setTimeout> | null = null;
  private offlineTries = 0;

  /**
   * Kine / Supabase teď neodpovídá, ale relace je na disku: hráč zůstává přihlášený
   * (účet z minula, nebo aspoň z uložené relace) a obnova se zkouší znovu - za 15 s,
   * pak pomaleji, nejdéle po 5 minutách. Dřív ho appka po probuzení počítače nebo po
   * startu bez sítě ukázala jako odhlášeného (až do další hodinové kontroly) a hráč se
   * přihlašoval znovu. Vrací false, když žádná uložená relace není.
   */
  private keepOffline(why: string): boolean {
    const stored = this.storedUser();
    if (!stored) return false;
    if (!this.offlineRetry) log(`přihlášení: Kine teď neodpovídá (${why.slice(0, 120)}) - hráč zůstává přihlášený, ověří se, až bude síť`);
    if (this.account?.userId !== stored.id) this.setAccount(this.offlineAccount(stored));
    if (!this.offlineRetry) {
      const delay = Math.min(5 * 60 * 1000, 15000 * 2 ** Math.min(this.offlineTries, 5));
      this.offlineTries++;
      this.offlineRetry = setTimeout(() => {
        this.offlineRetry = null;
        void this.loadAccount().catch(() => undefined);
      }, delay);
      this.offlineRetry.unref?.();
    }
    return true;
  }

  /**
   * Náhled klipu jako vlastní náhled videa na Kine - stejně, jako to dělá
   * web při nahrávání: obrázek do úložiště "thumbnails" pod
   * <uživatel>/<video>.jpg a u videa se zapne custom_thumbnail. Jde to
   * přes relaci hráče (pravidla RLS pustí jen vlastní videa), žádný
   * zvláštní endpoint na Kine to nepotřebuje.
   */
  async uploadThumbnail(videoId: string, file: string): Promise<void> {
    const client = await this.getClient();
    const { data } = await client.auth.getUser();
    const userId = data.user?.id;
    if (!userId) throw new Error('not signed in');
    const path = `${userId}/${videoId}.jpg`;
    const bytes = readFileSync(file);
    const { error } = await client.storage.from('thumbnails').upload(path, bytes, { upsert: true, contentType: 'image/jpeg' });
    if (error) throw new Error(error.message);
    const { data: pub } = client.storage.from('thumbnails').getPublicUrl(path);
    const { error: updateError } = await client
      .from('videos')
      .update({ thumbnail_url: `${pub.publicUrl}?t=${Date.now()}`, custom_thumbnail: true })
      .eq('id', videoId);
    if (updateError) throw new Error(updateError.message);
  }

  /** Přístupový token pro volání Kine; supabase-js ho sám obnoví, když vypršel. */
  async getToken(): Promise<string | null> {
    try {
      const client = await this.getClient();
      const { data } = await client.auth.getSession();
      return data.session?.access_token ?? null;
    } catch {
      return null;
    }
  }

  // ---- konfigurace a klient ------------------------------------------------

  private async fetchConfig(): Promise<DesktopConfig> {
    const site = this.siteUrl();
    const cacheFile = join(this.dir, 'kine-config.json');
    try {
      const res = await this.fetchImpl(`${site}/api/desktop/config`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<DesktopConfig> & { minDesktopVersion?: unknown };
      if (!data.supabaseUrl || !data.supabaseAnonKey) throw new Error('no config');
      if (appOutdated(app.getVersion(), data.minDesktopVersion)) this.updateRequired(`Kine chce aspoň ${String(data.minDesktopVersion)}`);
      const config: DesktopConfig = { supabaseUrl: data.supabaseUrl, supabaseAnonKey: data.supabaseAnonKey, siteUrl: site };
      writeFileSync(cacheFile, JSON.stringify(config));
      return config;
    } catch (e) {
      // Offline: vezme se poslední známá konfigurace pro tuhle adresu.
      if (existsSync(cacheFile)) {
        const cached = JSON.parse(readFileSync(cacheFile, 'utf8')) as DesktopConfig;
        if (cached.siteUrl === site) return cached;
      }
      throw new Error(`no-config:${(e as Error).message}`);
    }
  }

  private async getClient(): Promise<SupabaseClient> {
    const site = this.siteUrl();
    if (this.client && this.clientFor === site) return this.client;
    const config = await this.fetchConfig();
    this.client = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storage: this.storage(),
        storageKey: STORAGE_KEY,
      },
    });
    this.clientFor = site;
    // Knihovna si relaci obnovila sama (síť je zpátky) nebo ji server zrušil: účet podle toho.
    // Mimo zámek knihovny (setTimeout) - volání Supabase přímo odsud by se zaseklo.
    this.client.auth.onAuthStateChange((event) => {
      if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        if (this.offlineRetry) setTimeout(() => void this.loadAccount().catch(() => undefined), 0);
      } else if (event === 'SIGNED_OUT' && this.account && !this.loggingOut) {
        setTimeout(() => {
          if (this.loggingOut || !this.account || this.storedUser()) return;
          log('přihlášení: relace skončila (odhlášení jinde, změna hesla nebo ji server zrušil) - v appce odhlášeno');
          this.setAccount(null);
        }, 0);
      }
    });
    return this.client;
  }

  /**
   * Umí systém relaci opravdu zašifrovat? Windows (DPAPI) a macOS (Klíčenka) ano. Linux
   * bez klíčenky buď vůbec, nebo jen "basic_text" - pevné heslo zabudované v Chromiu,
   * to je jen zamaskovaný text, ne šifrování; bere se jako "neumí".
   */
  private canEncrypt(): boolean {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return false;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Úložiště relace: jeden soubor zašifrovaný systémem. Když šifrovat nejde, relace
   * (s obnovovacím tokenem) se na disk NEzapisuje - zůstane jen v paměti a po restartu
   * appky se hráč přihlásí znovu. Dřív se v tom případě psala jako čitelný text.
   */
  private storage() {
    const file = join(this.dir, 'auth.bin');
    /** Relace ze souboru; `weak` = ležela tam čitelně ("plain:" ze starší verze) nebo jen zamaskovaná (basic_text). */
    const readFile = (): { data: Record<string, string>; weak: boolean } => {
      try {
        const buf = readFileSync(file);
        // Starší verze bez šifrování psaly "plain:" + JSON - přečte se, zapíše už jen zašifrovaně (nebo do paměti).
        if (buf.subarray(0, 6).toString('utf8') === 'plain:') return { data: JSON.parse(buf.subarray(6).toString('utf8')) as Record<string, string>, weak: true };
        if (!safeStorage.isEncryptionAvailable()) return { data: {}, weak: false };
        return { data: JSON.parse(safeStorage.decryptString(buf)) as Record<string, string>, weak: !this.canEncrypt() };
      } catch {
        return { data: {}, weak: false };
      }
    };
    const toMemory = (data: Record<string, string>, dropWeakFile: boolean): Record<string, string> => {
      this.memory = data;
      if (!this.memoryNoticed) {
        this.memoryNoticed = true;
        log('přihlášení: systém neumí relaci zašifrovat (safeStorage) - zůstává jen v paměti, po restartu appky je potřeba se přihlásit znovu');
      }
      // Čitelná (nebo jen zamaskovaná) relace z dřívějška na disku nezůstane. Opravdu zašifrovaná
      // (klíčenka se jen ještě nerozjela) zůstává - na disku je v bezpečí.
      if (dropWeakFile) {
        try {
          unlinkSync(file);
        } catch {
          // soubor není
        }
      }
      return data;
    };
    const readAll = (): Record<string, string> => {
      if (this.memory) return this.memory;
      if (this.canEncrypt()) return readFile().data;
      const { data, weak } = readFile();
      return toMemory(data, weak);
    };
    const writeAll = (data: Record<string, string>) => {
      if (!this.canEncrypt()) {
        // Poprvé do paměti (bez předchozího čtení): čitelný soubor z dřívějška taky pryč.
        toMemory(data, this.memory === null && readFile().weak);
        return;
      }
      this.memory = null;
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(file, safeStorage.encryptString(JSON.stringify(data)));
    };
    return {
      getItem: (key: string) => readAll()[key] ?? null,
      setItem: (key: string, value: string) => {
        const data = readAll();
        data[key] = value;
        writeAll(data);
      },
      removeItem: (key: string) => {
        const data = readAll();
        delete data[key];
        writeAll(data);
      },
    };
  }

  private async loadAccount(): Promise<void> {
    const client = await this.getClient();
    const { data, error } = await client.auth.getUser();
    const user = data.user;
    if (!user && error && isNetworkError(error)) {
      // Kine / Supabase teď neodpovídá (výpadek sítě, počítač se právě probudil): přihlášení
      // zůstává, dokud je relace na disku - i když přístupový token vypršel a obnovit ho
      // teď nejde. Dřív se hráč v té chvíli ukázal jako odhlášený.
      if (!this.keepOffline(error.message ?? '')) this.setAccount(null);
      return;
    }
    if (this.offlineRetry) clearTimeout(this.offlineRetry);
    this.offlineRetry = null;
    this.offlineTries = 0;
    if (!user) {
      if (this.account) log(`přihlášení: relace už neplatí (${error ? `${(error as { status?: number }).status ?? ''} ${error.message}`.trim() : 'žádná relace'}) - v appce odhlášeno`);
      this.setAccount(null);
      return;
    }
    const previous = this.account;
    const same = previous?.userId === user.id ? previous : null;
    const account: Account = {
      userId: user.id,
      // Nikdy kus e-mailu (jméno je veřejné, okno appky bývá vidět ve vysílání) - do odpovědi Kine
      // jméno z minula, jinak náhradní z id jako na webu.
      username: same?.username ?? generatedUsername(user.id),
      usernameChosen: same?.usernameChosen ?? false,
      email: user.email ?? null,
      plan: same?.plan ?? 'free',
      planUntil: same?.planUntil ?? null,
      clipsPlus: same?.clipsPlus ?? false,
      kinePlus: same?.kinePlus ?? false,
      maxClipSeconds: same?.maxClipSeconds ?? 60,
      plusAvailable: previous?.plusAvailable ?? false,
      prices: previous?.prices ?? NO_PRICES,
      brandColor: same?.brandColor ?? null,
    };

    // Kdo jsem a co smím (plán Kine Plus, barva Kine) - z Kine, ne z
    // databáze napřímo: pravidla jsou na jednom místě (lib/plus.ts).
    try {
      const { data: session } = await client.auth.getSession();
      const token = session.session?.access_token;
      if (token) {
        const res = await this.fetchImpl(`${this.siteUrl()}/api/desktop/me`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10000),
        });
        if (res.status === 426) this.updateRequired('/api/desktop/me 426');
        if (res.ok) {
          const me = (await res.json()) as Partial<AccountInfo> & { id?: string; plusPriceLabel?: string | null; updateRequired?: boolean };
          if (me.updateRequired === true) this.updateRequired('/api/desktop/me');
          if (me.username) account.username = me.username;
          account.usernameChosen = !isGeneratedUsername(account.username);
          account.plan = normalizePlan(me.plan);
          account.planUntil = me.planUntil ?? null;
          account.clipsPlus = typeof me.clipsPlus === 'boolean' ? me.clipsPlus : hasClipsPlus(account.plan);
          account.kinePlus = typeof me.kinePlus === 'boolean' ? me.kinePlus : hasKinePlus(account.plan);
          account.maxClipSeconds = typeof me.maxClipSeconds === 'number' ? me.maxClipSeconds : account.clipsPlus ? 300 : 60;
          account.plusAvailable = Boolean(me.plusAvailable);
          const prices = (me.prices ?? {}) as Partial<AccountInfo['prices']>;
          account.prices = {
            kine: typeof prices.kine === 'string' ? prices.kine : null,
            clips: typeof prices.clips === 'string' ? prices.clips : me.plusPriceLabel ?? null,
            all: typeof prices.all === 'string' ? prices.all : null,
          };
          account.brandColor = typeof me.brandColor === 'string' ? me.brandColor : null;
          this.rememberAccount(account);
        } else {
          log(`/api/desktop/me odpověděla ${res.status}`);
        }
      }
    } catch (e) {
      log(`/api/desktop/me: ${(e as Error).message}`);
    }
    this.setAccount(account);
  }

  /**
   * Barva Kine zvolená v appce (5x klik na logo) -> na účet hráče, ať ji
   * má stejnou i web. Stejná cesta jako z prohlížeče (profiles.brand_color,
   * vlastní řádek). Bez přihlášení se nic neposílá.
   */
  /**
   * Vlastní přezdívka (@jméno) - stejná cesta jako nastavení na webu: vlastní
   * řádek v profiles přes relaci hráče, pravidla a jedinečnost hlídá
   * databáze. Zobrazované jméno se změní taky, když bylo stejné jako staré
   * jméno (nebo prázdné). Vrací chybu jako klíč překladu, null = uloženo.
   */
  async setUsername(raw: string): Promise<string | null> {
    if (!this.account) return 'usernameNeedLogin';
    const name = String(raw ?? '').trim();
    const problem = validateUsername(name);
    if (problem) return problem;
    try {
      const client = await this.getClient();
      const { data: profile } = await client.from('profiles').select('username, display_name').eq('id', this.account.userId).maybeSingle();
      const patch: Record<string, string> = { username: name };
      const display = String(profile?.display_name ?? '').trim();
      if (!display || display === profile?.username || isGeneratedUsername(display)) patch.display_name = name;
      const { error } = profile
        ? await client.from('profiles').update(patch).eq('id', this.account.userId)
        : await client.from('profiles').insert({ id: this.account.userId, ...patch, display_name: name });
      if (error) {
        log(`přezdívka: ${error.code ?? ''} ${error.message}`);
        if (error.code === '23505') return 'usernameTaken';
        if (error.code === '23514') return 'usernameBadCharacters';
        return 'usernameSaveFailed';
      }
      this.setAccount({ ...this.account, username: name, usernameChosen: true });
      log('přezdívka změněna');
      return null;
    } catch (e) {
      log(`přezdívka: ${(e as Error).message}`);
      return 'usernameSaveFailed';
    }
  }

  async setBrandColor(color: string | null): Promise<void> {
    if (!this.account) return;
    try {
      const client = await this.getClient();
      const { error } = await client.from('profiles').update({ brand_color: color }).eq('id', this.account.userId);
      if (error) {
        log(`barva na účet: ${error.message}`);
        return;
      }
      this.account = { ...this.account, brandColor: color };
    } catch (e) {
      log(`barva na účet: ${(e as Error).message}`);
    }
  }

  /**
   * Jednorázový přihlašovací token pro web Kine v okně appky: appka je
   * přihlášená, web ne -> web dostane vlastní relaci (stejná cesta jako
   * /connect, jen obráceně). Null bez přihlášení nebo když Kine neodpoví.
   */
  async webLinkToken(): Promise<string | null> {
    const token = await this.getToken();
    if (!token) return null;
    try {
      const res = await this.fetchImpl(`${this.siteUrl()}/api/desktop/link`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const data = (await res.json()) as { token_hash?: string };
      return data.token_hash ?? null;
    } catch (e) {
      log(`token pro web: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Opačný směr: hráč se přihlásil ve webu v okně appky, appka ne. Z jeho
   * přístupového tokenu si přes Kine vyžádá jednorázový token a udělá
   * z něj vlastní relaci - obnovovací tokeny se nesdílí.
   */
  async loginFromWebToken(webAccessToken: string): Promise<void> {
    const res = await this.fetchImpl(`${this.siteUrl()}/api/desktop/link`, { method: 'POST', headers: { Authorization: `Bearer ${webAccessToken}` }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`link ${res.status}`);
    const data = (await res.json()) as { token_hash?: string };
    if (!data.token_hash) throw new Error('missing token');
    const client = await this.getClient();
    const { error } = await client.auth.verifyOtp({ type: 'magiclink', token_hash: data.token_hash });
    if (error) throw new Error(translateAuthError(error.message));
    await this.loadAccount();
  }

  /**
   * Znovu se zeptat na plán a barvu (po startu, po přihlášení, občas). Když
   * appka při startu Kine nezastihla (výpadek), zkusí relaci obnovit teď -
   * dřív zůstal hráč "odhlášený" až do restartu appky.
   */
  async refresh(): Promise<void> {
    try {
      if (!this.account) {
        const client = await this.getClient();
        const { data } = await client.auth.getSession();
        if (!data.session) {
          this.keepOffline('relaci teď nejde obnovit');
          return;
        }
      }
      await this.loadAccount();
    } catch (e) {
      log(`obnova účtu: ${(e as Error).message}`);
    }
  }

  private setAccount(account: Account | null): void {
    this.account = account;
    for (const l of this.listeners) l(account);
  }

  // ---- přihlášení ----------------------------------------------------------

  async logout(): Promise<void> {
    this.loggingOut = true;
    try {
      const client = await this.getClient();
      // Jen tahle relace - "global" by odhlásil i prohlížeč a mobil hráče.
      await client.auth.signOut({ scope: 'local' });
    } catch {
      // I když odhlášení na serveru neprojde, lokálně se relace zahodí.
    }
    try {
      unlinkSync(join(this.dir, 'auth.bin'));
    } catch {
      // Soubor už není.
    }
    if (this.memory) this.memory = {};
    try {
      unlinkSync(join(this.dir, 'account.json'));
    } catch {
      // Soubor už není.
    }
    if (this.offlineRetry) clearTimeout(this.offlineRetry);
    this.offlineRetry = null;
    this.offlineTries = 0;
    this.setAccount(null);
    this.loggingOut = false;
  }

  /**
   * Přihlášení přes prohlížeč. Vrací, až přijde token (nebo po 10 minutách
   * skončí chybou). Mezitím appka poslouchá na 127.0.0.1.
   */
  async loginViaBrowser(opts: { signup?: boolean } = {}): Promise<void> {
    this.closeLinkServer();
    const state = randomBytes(16).toString('hex');
    this.linkState = state;

    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => this.handleLinkRequest(req, res));
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        resolve(typeof address === 'object' && address ? address.port : 0);
      });
      this.linkServer = server;
    });

    // signup=1: hráč ještě účet nemá - stránka nabídne rovnou registraci (a po ní se vrátí sem).
    const url = `${this.siteUrl()}/connect?port=${port}&state=${state}${opts.signup ? '&signup=1' : ''}`;
    log(`přihlášení přes prohlížeč: ${url}`);
    await shell.openExternal(url);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.closeLinkServer();
        reject(new Error('browser-timeout'));
      }, 10 * 60 * 1000);
      this.linkResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      this.linkReject = (e) => {
        clearTimeout(timer);
        reject(e);
      };
    });
  }

  private linkResolve: (() => void) | null = null;
  private linkReject: ((e: Error) => void) | null = null;

  cancelBrowserLogin(): void {
    this.closeLinkServer();
    this.linkReject?.(new Error('cancelled'));
    this.linkResolve = null;
    this.linkReject = null;
  }

  private closeLinkServer(): void {
    this.linkServer?.close();
    this.linkServer = null;
  }

  /** Odkaz kine://link?th=…&state=… (když prohlížeč nemohl na 127.0.0.1). */
  async handleDeepLink(url: string): Promise<boolean> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'kine:' || (parsed.hostname !== 'link' && parsed.pathname.replace(/^\/+/, '') !== 'link')) return false;
    const th = parsed.searchParams.get('th');
    const state = parsed.searchParams.get('state');
    if (!th) return false;
    await this.finishLink(th, state);
    return true;
  }

  private async finishLink(tokenHash: string, state: string | null): Promise<void> {
    if (!this.linkState || state !== this.linkState) throw new Error('bad-state');
    const client = await this.getClient();
    const { error } = await client.auth.verifyOtp({ type: 'magiclink', token_hash: tokenHash });
    if (error) throw new Error(translateAuthError(error.message));
    this.linkState = null;
    await this.loadAccount();
    this.closeLinkServer();
    this.linkResolve?.();
    this.linkResolve = null;
    this.linkReject = null;
  }

  private handleLinkRequest(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): void {
    const origin = req.headers.origin ?? '';
    const allowed = origin === this.siteUrl();
    const cors: Record<string, string> = allowed
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        }
      : {};

    if (req.method === 'OPTIONS') {
      res.writeHead(allowed ? 204 : 403, cors);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/ping')) {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ app: 'kine-desktop', version: app.getVersion() }));
      return;
    }
    if (req.method !== 'POST' || !req.url?.startsWith('/link') || !allowed) {
      res.writeHead(404, cors);
      res.end();
      return;
    }
    let body = '';
    req.on('data', (d) => {
      body += d.toString();
      if (body.length > 10000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const data = JSON.parse(body) as { token_hash?: string; state?: string };
        if (!data.token_hash) throw new Error('missing token');
        await this.finishLink(data.token_hash, data.state ?? null);
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        log(`připojení přes prohlížeč selhalo: ${(e as Error).message}`);
        res.writeHead(400, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
      }
    });
  }
}

/**
 * Chyby přihlášení jako kódy - text v jazyce hráče dosadí okno
 * (renderer/errors.ts: bad-credentials -> authErrBadCredentials…).
 */
function translateAuthError(message: string): string {
  if (/invalid login credentials/i.test(message)) return 'bad-credentials';
  if (/email not confirmed/i.test(message)) return 'email-not-confirmed';
  if (/rate limit/i.test(message)) return 'rate-limit';
  if (/expired|invalid/i.test(message)) return 'link-expired';
  return message;
}

/** Chyba přihlášení kvůli síti (Kine / Supabase neodpovídá), ne kvůli neplatné relaci. */
function isNetworkError(error: { name?: string; status?: number; message?: string }): boolean {
  if (error.name === 'AuthRetryableFetchError') return true;
  if (typeof error.status === 'number' && error.status !== 0) return error.status >= 500;
  return /fetch|network|timeout|ECONN|ENOTFOUND|EAI_AGAIN|socket/i.test(error.message ?? '');
}
