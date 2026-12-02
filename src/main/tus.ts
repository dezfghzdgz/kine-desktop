/**
 * Nahrávání souboru po částech (protokol tus) do Cloudflare Stream.
 *
 * Stejný postup jako v webové Kine (lib/tusUpload.ts), jen pro Node:
 * soubor se čte po kusech z disku a posílá PATCHem, každý kus s údajem,
 * kolik bajtů už druhá strana má. Přerušení (hráč pustil hru) je
 * obyčejný AbortSignal - nahrávání se zastaví a později se HEADem zjistí,
 * kde pokračovat. Nic se neposílá znovu od začátku.
 *
 * Cloudflare chce kusy aspoň 5 MiB a dělitelné 256 KiB (kromě posledního).
 */

/**
 * Velikost kusu - JEDNA pro celé nahrávání. Cloudflare chce kusy stejně
 * velké po celou dobu nahrávání ("Chunk sizes must be consistent across
 * the entire upload and divisible by 256 KiB"), jen poslední smí být menší.
 * Dřív se velikost přizpůsobovala rychlosti (8 -> 16 -> 32 -> 64 MiB, po
 * výpadku menší) - u klipů větších než jeden kus pak Cloudflare nahrávání
 * na konci odmítl a appka hlásila "HEAD 400". Teď se velikost vybere jednou
 * podle velikosti souboru: kolem 1/24 souboru, 8-64 MiB, dělitelná 256 KiB
 * (velký soubor = větší kusy, ať to nezdržuje; malý = průběh se pořád hýbe).
 */
export const TUS_MIN_CHUNK = 8 * 1024 * 1024;
export const TUS_MAX_CHUNK = 64 * 1024 * 1024;
/** Výchozí kus (malé soubory). */
export const TUS_CHUNK_SIZE = TUS_MIN_CHUNK;
const TUS_QUANTUM = 256 * 1024;

export function tusChunkSize(fileSize: number): number {
  if (!(fileSize > 0)) return TUS_MIN_CHUNK;
  const target = Math.ceil(fileSize / 24 / TUS_QUANTUM) * TUS_QUANTUM;
  return Math.min(TUS_MAX_CHUNK, Math.max(TUS_MIN_CHUNK, target));
}

export class TusError extends Error {
  /**
   * maybeComplete: odkaz přestal platit až po odeslání posledního kusu - nahrání se
   * nejspíš dokončilo, jen se ztratila odpověď (Cloudflare pak na HEAD hlásí 400).
   * Volající si to ověří (Kine: stav nahrání u Cloudflare), než začne znovu od začátku.
   */
  constructor(message: string, readonly status?: number, readonly maybeComplete = false) {
    super(message);
    this.name = 'TusError';
  }
}

export class TusAborted extends Error {
  constructor() {
    super('aborted');
    this.name = 'TusAborted';
  }
}

export type ChunkReader = (offset: number, length: number) => Promise<Uint8Array>;

export type TusOptions = {
  url: string;
  size: number;
  read: ChunkReader;
  /** Odkud začít (po pauze); 0 = od začátku. Skutečný stav se ještě ověří HEADem. */
  offset?: number;
  /** Pevná velikost kusu (testy); bez ní tusChunkSize podle velikosti souboru - po celou dobu stejná. */
  chunkSize?: number;
  onProgress?: (uploaded: number) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
};

const HEADERS = { 'Tus-Resumable': '1.0.0' };

/** Kolik bajtů už server má. */
export async function tusOffset(url: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<number> {
  const res = await fetchImpl(url, { method: 'HEAD', headers: HEADERS, signal });
  if (!res.ok) throw new TusError(`HEAD ${res.status}`, res.status);
  const offset = Number(res.headers.get('Upload-Offset'));
  if (!Number.isFinite(offset)) throw new TusError('Server nevrátil Upload-Offset.');
  return offset;
}

/** Text odpovědi Cloudflare (krátce, do logu) - podle něj jde poznat, co vadilo. */
async function bodyText(res: Response): Promise<string> {
  try {
    return (await res.text()).replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch {
    return '';
  }
}

/**
 * Nahraje soubor. Vrací, až je celý u Cloudflare. Při přerušení hodí
 * TusAborted; volající si pamatuje url a příště zavolá znovu.
 */
export async function tusUpload(options: TusOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  // Jedna velikost kusu na celé nahrávání (Cloudflare jinou nepřijme) - i po výpadku a po pauze.
  const chunkSize = options.chunkSize ?? tusChunkSize(options.size);
  const maxRetries = options.maxRetries ?? 4;
  const signal = options.signal;
  // Poslední kus už jednou odešel (odpověď se mohla jen ztratit) - nebo navazujeme na už celé nahrání.
  let finalSent = (options.offset ?? 0) >= options.size;

  const throwIfAborted = () => {
    if (signal?.aborted) throw new TusAborted();
  };
  /** HEAD po problému: odkaz neplatí (4xx) -> chyba, u které se ví, jestli to nebylo až po posledním kusu. */
  const askOffset = async (why: string): Promise<number> => {
    try {
      return await tusOffset(options.url, fetchImpl, signal);
    } catch (e) {
      if (signal?.aborted) throw new TusAborted();
      if (e instanceof TusError && e.status && e.status >= 400 && e.status < 500) {
        throw new TusError(`${e.message}${why ? ` (${why})` : ''}`, e.status, finalSent);
      }
      throw e;
    }
  };

  throwIfAborted();
  let offset = options.offset ?? 0;
  if (offset > 0) {
    // Po pauze se nevěří vlastní představě, ale serveru.
    offset = await askOffset('');
  }
  options.onProgress?.(offset);

  // Stejný kus odmítnutý pořád znovu (400 na stejném místě) = nahrávání je rozbité, ne jen posunuté.
  let rejectedAt = -1;
  let rejectedTimes = 0;

  while (offset < options.size) {
    throwIfAborted();
    const length = Math.min(chunkSize, options.size - offset);
    const chunk = await options.read(offset, length);
    if (offset + length >= options.size) finalSent = true;

    let attempt = 0;
    for (;;) {
      throwIfAborted();
      try {
        const res = await fetchImpl(options.url, {
          method: 'PATCH',
          headers: {
            ...HEADERS,
            'Upload-Offset': String(offset),
            'Content-Type': 'application/offset+octet-stream',
          },
          body: chunk as unknown as BodyInit,
          signal,
        });

        if (res.status === 409 || res.status === 400) {
          // Nesedí offset - server má víc/míň, než si myslíme. Zjistit a jet dál.
          const reason = await bodyText(res);
          const before = offset;
          offset = await askOffset(reason ? `PATCH ${res.status}: ${reason}` : `PATCH ${res.status}`);
          if (offset === before) {
            rejectedTimes = rejectedAt === offset ? rejectedTimes + 1 : 1;
            rejectedAt = offset;
            if (rejectedTimes >= 3) throw new TusError(`Cloudflare odmítl kus (kód ${res.status}${reason ? `: ${reason}` : ''}).`, res.status, finalSent);
          }
          break;
        }
        if (!res.ok) {
          const reason = await bodyText(res);
          throw new TusError(`Cloudflare odmítl kus (kód ${res.status}${reason ? `: ${reason}` : ''}).`, res.status, finalSent && res.status < 500);
        }

        const next = Number(res.headers.get('Upload-Offset'));
        offset = Number.isFinite(next) && next > 0 ? next : offset + length;
        options.onProgress?.(offset);
        break;
      } catch (e) {
        if (signal?.aborted || e instanceof TusAborted) throw new TusAborted();
        // Chyby 4xx kromě offsetu neopakovat - nezmizí samy.
        if (e instanceof TusError && e.status && e.status >= 400 && e.status < 500) throw e;
        attempt += 1;
        if (attempt > maxRetries) throw e instanceof Error ? e : new TusError(String(e));
        await sleep(Math.min(30000, 1000 * 2 ** (attempt - 1)));
        // Po výpadku se raději zeptat, kde jsme. Odkaz neplatí (4xx) -> chyba hned
        // (dřív se PATCH zkoušel dál a skončil stejně); výpadek sítě -> PATCH znovu.
        try {
          offset = await askOffset('po výpadku sítě');
          if (offset >= options.size) return;
          break;
        } catch (headError) {
          if (headError instanceof TusAborted || (headError instanceof TusError && headError.status && headError.status >= 400 && headError.status < 500)) throw headError;
          // HEAD taky nešel (síť) - zkusí se PATCH znovu se stejným offsetem.
        }
      }
    }
  }
}
