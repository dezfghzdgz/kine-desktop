# Kine do PC / Kine Clipper – technické poznámky a historie změn

> Dřív tohle bylo v README. README je teď jen krátké představení; podrobnosti pro vývoj a novinky jednotlivých verzí jsou tady.


Program do Windows, který běží v liště u hodin: když hraješ, drží
posledních N sekund obrazu (a zvuku, včetně mikrofonu). Zmáčkneš klávesu
a uloží se klip. Po dohrání se klipy nabídnou k nahrání na Kine – **nikdy
během hry**, aby online hra na slabší wifi nelagovala.

Z jednoho kódu se staví **dvě appky** (`src/main/variant.ts`,
`scripts/publish-config.mjs`): **Kine** („Kine do PC“) – první záložka
hlavního okna je samotné Kine (web vložený do okna, `WebContentsView`,
s přihlášením společným s appkou) a klipy s nastavením hned vedle; a
**Kine Clipper** („Kine Klipovač“) – jen klipovač, Kine se otvírá
v prohlížeči. Klipovač je součástí Kine do PC a funguje stejně; režim se
v appce nepřepíná, je dán tím, kterou appku si člověk stáhl. Anglicky
v základu, osm jazyků (stejné jako web). Pětkrát klik na logo = barva
appky (jako na webu, ukládá se i na účet).

Samostatný projekt vedle webu Kine (repo `Kine`). Web potřebuje
`/api/desktop/config`, `/api/desktop/link`, `/api/desktop/me` a stránky
`/connect`, `/download`, `/plus` (balíčky „kine-do-pc“ a „kine-do-pc-plus“).

## Jak to funguje

```
hra běží  ──►  GameWatcher (procesy z pomocníka / tasklist + okno v popředí + Steam + seznam her)
                    │
                    ▼
   skrytá stránka (Chromium getDisplayMedia + MediaRecorder, H.264)
                    │  souvislý WebM proud po sekundě
                    ▼
   ffmpeg -c copy -f segment  ──►  %TEMP%\kine-buffer\gen-N\00042.mkv (2 s kousky)
                    │                staré kousky se mažou
   zkratka (F8) ────┤  nahrávání se zastaví (přesný konec) a hned rozjede znovu
   zabití ve hře ───┤  (CS2 / Dota 2 Game State Integration, LoL Live Client API,
                    │   Minecraft logs/latest.log - GameEvents)
   Ctrl+F8 ─────────┤  nahrávání celého zápasu: od stisku se kousky nemažou,
                    │   druhý stisk je slepí do jednoho dlouhého videa
                    ▼
   ffmpeg -f concat -c copy  ──►  Videos\Kine\Kine 2026-09-21 20-14-05 CS2.mp4 + .jpg
                    │
   hra skončila ────┤  okýnko „4 klipy z CS2 – nahrát?“ (nebo automaticky)
                    ▼
   Uploader: tus po 8 MiB kusech do Cloudflare → /api/videos/confirm na Kine
             pauza, jakmile se rozjede hra; po hře pokračuje od místa, kam došel
             → /api/videos/status dokola, dokud Kine video nezpracuje („Je na Kine“)
```

- **Bez překódování.** Obraz kóduje Chromium (H.264 přes hardware
  grafiky, kde to jde), ffmpeg jen krájí a lepí. Zátěž ve hře je proto
  malá.
- **Nic se do hry nevkládá**, jen se snímá obrazovka – anticheaty nemají
  důvod protestovat.
- **Rozpoznání hry** (`src/main/gamesParse.ts`, `chooseGame`): vyhrává
  hra, jejíž **okno je v popředí** – to hlídá pomocník
  (`src/main/winHelper.ts` + `src/helper/KineHelper.cs`, jeden dlouho
  běžící přeložený program s `GetForegroundWindow`), takže CS2 před sebou vyhraje nad Robloxem
  zapomenutým na pozadí. Dál Steam (registr `RunningAppID` + název z
  `appmanifest_<id>.acf`), ~300 známých her podle názvu .exe, hry přidané
  hráčem, a **neznámý program přes celou obrazovku bez rámečku** (tak běží
  skoro každá hra; pojmenuje se podle programu, hráč ji může přejmenovat).
  Alt-tab do Discordu hru neukončí – drží se, dokud její proces běží.
  Hra, která jen běží někde na pozadí a hráč ji nemá před sebou
  (zapomenutý Roblox), se nehraje – po zavření CS2 appka čeká na další
  hru, místo aby „hrála Roblox“. Minecraft Java (`javaw.exe`) se
  potvrzuje podle příkazové řádky.
- **Zkratky** (`src/shared/hotkeys.ts`, `src/main/hotkeys.ts`): jedna
  klávesa s Ctrl/Alt/Shift jde přes systémovou zkratku Electronu; víc
  kláves najednou („F8+F9“), tlačítka myši (Mouse4/5) a klávesy jako
  Pause hlídá pomocník na Windows přes `GetAsyncKeyState`. **Ovladač**
  (Xbox / XInput, PlayStation přes Steam): tlačítka `PadA`, `PadRB`,
  `PadBack`… se do zkratky nahrají tak, že je hráč podrží, když je pole
  aktivní (Gamepad API v okně); pomocník je pak čte přes
  `XInputGetState` (`xinput1_4.dll`, záložně `xinput9_1_0.dll`) jako
  pseudo-klávesy `0x100000 + maska`, takže platí stejná pravidla jako
  pro kombinace kláves (držet všechno najednou, delší kombinace vyhrává).
  Odpojené sloty ovladače se zkouší jen každé 2 s, ať to nežere výkon.
- **Přihlášení:** jen přes prohlížeč (Kine `/connect` → jednorázový token →
  `http://127.0.0.1:<port>/link` nebo `kine://link?…`); heslo se zadává jen
  na webu (ochrana proti botům), appka ho nevidí. Relace se ukládá zašifrovaná
  (`safeStorage`, na Windows DPAPI).
  Klíče k Supabase si appka bere z `/api/desktop/config` – nic není
  zadrátované. V režimu „Kine + klipy“ je přihlášení **společné s webem
  v okně**: přihlásíš se v appce → web v okně dostane vlastní relaci
  (`/connect/app?th=…`, stejný jednorázový token jako u `/connect`, jen
  obráceně); přihlásíš se ve webu → appka si z jeho tokenu udělá svou
  relaci. Odhlášení na jedné straně odhlásí i druhou. Obnovovací tokeny
  se nesdílí (jsou jednorázové, sdílení by jednu stranu odhlásilo).
- **Přehrávač a úpravy** (`src/renderer/player.ts`): klip se přehrává ve
  vrstvě přes okno (mřížka pod ním se nehýbe). „Upravit“ rozbalí časovou
  osu se dvěma úchyty, klávesy I/O nastaví začátek a konec, jde odstranit
  zvuk; „Uložit jako nový klip“ nebo „Nahradit původní“ – řez dělá
  `src/main/edit.ts` (ffmpeg, libx264 veryfast / libvpx u WebM), průběh
  chodí do okna. **Formát na výšku 9:16** (TikTok, Shorts, Reels): ve
  vrstvě se zastíní, co se odřízne, hráč vybere levou/střední/pravou část
  obrazu a uloží se nový klip `… (9:16)` (výška zůstane, šířka =
  výška·9/16; `crop` filtr, `editPlan.verticalCropFilter`), nebo čtvrtou
  volbu **Rozmazané pozadí**: celý obraz zmenšený doprostřed a nad ním
  i pod ním rozmazaná kopie (`split` → `crop`+`boxblur` / `scale` →
  `overlay`, jeden filtergraph do `-vf`). Původní se nikdy nepřepisuje.
  V úpravách je i **Náhled z tohohle snímku**: snímek, na kterém
  přehrávač stojí, se stane náhledem klipu (`clips:thumbFrame`, ffmpeg
  `-ss`; nový soubor náhledu, starý se smaže).
  **Rychlost** 0,5× – 2× (zpomalení i zrychlení): obraz `setpts` + `fps`
  zdroje (bez toho by zpomalení ztrácelo snímky a zrychlení mělo 120 fps),
  zvuk `atempo` (hlas nezmění výšku), délka se omezuje už při čtení (`-t`
  před `-i`); náhled v úpravách hraje zvolenou rychlostí.
  **Text ve videu** (nahoře / uprostřed / dole; obrys, tmavý pruh, žlutý
  pruh; tři velikosti): přibalený ffmpeg nemá `drawtext`, proto text
  kreslí okno na canvas písmem Inter (nejvýš tři řádky, dlouhý se zmenší)
  a hlavní proces ho jako PNG jen položí na obraz (`overlay`, po výřezu
  9:16 i po změně rychlosti – vše jedním `-filter_complex`,
  `editPlan.trimArgs`). Náhled textu ve vrstvě je přesně ten obrázek,
  který se uloží.
  **GIF** (třetí formát): úsek do 15 s, 480 px, 15 fps, paleta +
  dithering (`editPlan.gifArgs`), bez zvuku, soubor `.gif` vedle klipu
  (do knihovny nepatří - tam jsou jen videa), tlačítko „Ukázat ve složce“.
  **Šipky po stranách** přepnou na předchozí / další klip podle mřížky,
  jak ji hráč vidí (filtry, řazení), stejně klávesy ↑ ↓; v hlavičce je
  „3 / 24“, u nahraného klipu „Kopírovat odkaz“. Klávesy: mezerník,
  ← → (±1 s, se Shiftem 5 s), M ztlumí, F celá obrazovka, I/O v úpravách.
  Hlasitost si přehrávač pamatuje.
- **Živé vysílání na Kine bez OBS** (záložka „Živě“, tlačítko „Vysílat“
  v panelu, položka v liště): název, kvalita (720p30 3 Mb/s / 1080p30
  4,5 Mb/s / 1080p60 6 Mb/s), **kamera v rohu** (roh, velikost, kulatá /
  zaoblená, zrcadlení), **„Hned jsem zpět“** (vlastní text, zkratka, při
  ní se ztlumí mikrofon), ztlumení mikrofonu, živé údaje (kb/s, fps,
  fronta v rouře) a **počet diváků** z Kine. Kamera i scény se přepínají
  za běhu bez odpojení (příkaz `live-scene`); skládání obrazu dělá
  `src/renderer/liveCompositor.ts` (MediaStreamTrackProcessor/Generator
  + OffscreenCanvas) - bez kamery a „Hned jsem zpět“ jde obraz beze
  změny (žádná práce navíc). Klíč si appka vezme z Kine (`/api/live/me`,
  stejný jako pro OBS ve studiu) a každých 15 s hlásí, že vysílá - web
  ukáže „živě“ hned, ne až když přenos najde Cloudflare. Snímací stránka pustí třetí recorder na stejném
  snímání - kopie obrazové stopy zmenšená na kvalitu vysílání, zvuk hry
  a mikrofonu smíchaný přes Web Audio (hlasitosti z nastavení, omezovač),
  vždy H.264, klíčový snímek každé 2 s - a jeho kousky jdou rourou do
  ffmpeg: obraz beze změny, zvuk na AAC, FLV přes RTMPS na Cloudflare
  (`src/main/live.ts`, čistá část `livePlan.ts`). Výpadek se připojí znovu
  sám (2, 3, 5… s, nová „generace“ = nový recorder a ffmpeg), špatný klíč
  se neopakuje, visící spojení hlídá hlídač, nestíhající upload se ohlásí.
  Klipy se během vysílání ukládají dál; zásobník se během vysílání
  nevypne (konec hry, pauza, přepínač), a když ho rozjelo jen vysílání,
  po konci se zase vypne. V Kine do PC je nad webem čas vysílání
  a „Ukončit“, stránka vysílání s chatem se otevře v okně. Zkouška:
  `KINE_TEST_LIVE_URL` = místní RTMP server (ffmpeg `-listen 1`).
- **Momenty v nahrávce zápasu**: každý klip uložený během nahrávání
  (zkratkou i sám ze zabití) je značka v nahrávce. V přehrávači jsou pod
  videem jako tlačítka (skok 10 s před okamžik uložení), v úpravách
  žluté značky na časové ose, na kartě vlaječka s počtem. Na Kine jdou jako
  **kapitoly** videa (i do popisu: „0:00 Začátek / 4:55 Triple kill“),
  po zkrácení se posunou (`editPlan.shiftMarkers`).
- **Knihovna klipů** (`src/renderer/settings.ts`): řazení (nejnovější,
  nejstarší, nejdelší, největší), `/` skočí do hledání; najetí myší na kartu
  tiše přehrává klip (jeden náhled naráz, po odjetí se pustí z ruky);
  hvězdička = oblíbený (`Clip.favorite`) a filtr „Oblíbené“; zaškrtávátka
  na kartách vyberou víc klipů a lišta nad mřížkou je **spojí do jednoho
  klipu** (sestřih: `editPlan.mergePlan` - společný rozměr s černými
  pruhy místo roztažení, společné fps, zvuk 48 kHz stereo a ticho tam,
  kde klip zvuk nemá, `concat` filtr, libx264), nebo je naráz nahraje či
  smaže. Sestřih je nový klip `Kine … sestřih.mp4`, původní zůstávají.
  Kartu jde **přetáhnout ven z okna** (Discord, prohlížeč, Průzkumník) -
  `ondragstart` → `clips:dragStart` → `webContents.startDrag` se souborem
  a náhledem jako ikonou.
- **Koš** (`src/main/clips.ts`): smazání klip nemaže, přesune soubor do
  `<složka s klipy>/.trash` a klip dostane `deletedAt`; v knihovně je
  tlačítko **Koš (N)** s kartami „Vrátit“ / „Smazat nadobro“ a „Vysypat
  koš“. Po 7 dnech (`TRASH_DAYS`) zmizí samy (při startu a jednou za
  hodinu). Klip v koši se nenahrává ani neukazuje jinde. V Záznamu je
  přehled **Úložiště**: klipy, koš, zásobník a volné místo na disku
  (`storage:info`, `statfs`), s varováním pod 5 GB.
- **Nahrávání celého zápasu** (`capture.ts` → `startRecording` /
  `stopRecording`): zkratka (výchozí Ctrl+F8, jde vypnout), tlačítko
  **Nahrát zápas** v postranním panelu (za běhu tiká čas a je z něj
  Zastavit), položka v nabídce u hodin (ikona u hodin má červenou tečku).
  Zásobník musí běžet - nahrávka jsou jeho kousky, které se od startu
  nemažou (`prune` je nechá), stop je slepí stejně jako klip (`-c copy`,
  H.264 s AAC), takže se nic nepřekóduje a hra to nepocítí. Uloží se jako
  klip s `kind: 'recording'` (odznak **REC** v knihovně i po hře), název
  „Hra · nahrávka 23. 9. 20:14“, soubor `… recording.mp4`. Strop 3 h
  (`RECORDING_MAX_SECONDS`) a hlídání volného místa (pod 2 GB se
  nahrávka sama uloží a skončí, kontrola po 30 s). Konec hry, pauza,
  změna kvality, vypnutí zásobníku i ukončení appky rozjetou nahrávku
  nejdřív uloží. Po hře se nahrávka nabídne v okýnku, ale nepředzaškrtne
  se a v režimu „nahrát všechno“ se nenahrává sama (hodiny videa jen na
  přání hráče). Popis na Kine: „Celý zápas …“.
- **Postranní panel:** nahoře Kine a Klipy, pod hlavičkou Nastavení
  Záznam / Hry / Nahrání a sdílení / Účet / O appce (každá položka
  s ikonou), dole karta stavu: co appka dělá, jak dlouhý zásobník drží
  a jakou zkratkou se klip uloží, tlačítka **Uložit klip** a
  **Pozastavit / Pokračovat** (v ručním režimu Zapnout/Vypnout
  zásobník), a účet (avatar, @jméno, PLUS) nebo Přihlásit se.
- **Klipy samy z událostí ve hře** (`src/main/gameEvents.ts`, čistá část
  `gameEventsParse.ts` s testy): appka pozná zabití a uloží klip bez
  zkratky – v základu od dvojnásobného zabití výš („Dvojité zabití“,
  „Trojité“, „Čtyřnásobné“, „Ace“ v názvu klipu), volitelně každé zabití,
  nebo vypnuto. **CS2**: oficiální *Game State Integration* – appka
  poslouchá na `127.0.0.1:27381` (nebo dalším volném do 27385) a do
  `steamapps/common/Counter-Strike Global Offensive/game/csgo/cfg/` zapíše
  `gamestate_integration_kine.cfg` (s náhodným tokenem, aby jí nic
  cizího nepodstrkovalo události); hra ho načte při dalším spuštění a
  posílá stav po každé změně. Počítá se jen vlastní hráč (steamid
  pozorovaného = steamid hráče), ne spoluhráči při sledování. **League of
  Legends**: *Live Client Data API* hry (`https://127.0.0.1:2999/liveclientdata/…`),
  dotaz každé 2 s, jen když běží `League of Legends.exe`; události
  `ChampionKill`/`Multikill`/`Ace` s hráčem jako zabijákem. Série zabití se
  spojí do jednoho klipu (3,5 s klid, nejvýš 12 s), klip vzniká až po
  konci série, aby v něm bylo všechno. **Dota 2**: stejný GSI server
  (zprávy se poznají podle `provider.appid` 570 / 730), cfg se zapíše do
  `game/dota/cfg/gamestate_integration/` (podsložka se založí), zabití =
  nárůst `player.kills`. **Minecraft (Java)**: hra nic neposílá, ale
  všechno z chatu zapisuje do `logs/latest.log` - appka soubor sleduje
  (od konce, každých 1,5 s; složka z `--gameDir` příkazové řádky, jinak
  `%APPDATA%\.minecraft`), jméno hráče má z řádku `Setting user:`, a
  klipuje **smrt** (anglická znění zpráv o smrti), **PvP zabití** („… by
  <hráč>“) a **pokrok** („has made the advancement“ v kterémkoli jazyce
  podle názvu pokroku v závorkách). Smrt a pokrok jsou samostatné klipy
  („Smrt“, „Pokrok“ v názvu), zabití jdou do série jako jinde.
  **Název automatického klipu nese kontext**: u CS2 mapa a skóre
  z pohledu hráče („Trojité zabití · Mirage 7:5“), u Doty hrdina
  („Dvojité zabití · Crystal Maiden“). Ani jedno není zásah do hry – jsou
  to rozhraní, která hry samy nabízejí (stejně je používá Medal, Overwolf,
  Allstar).
- **Nahrání na Kine s nastavením** (`src/renderer/uploadDialog.ts`):
  tlačítko Nahrát v knihovně (a ⚙ u klipu, ⚙ v okýnku po hře) otevře
  vrstvu se stejnými poli, jaká má web při nahrávání - název, popis
  (předvyplněný podle hry), hashtagy (předvyplněné `#klip` + hra +
  hashtagy z nastavení; u víc klipů se píšou jen společné navíc),
  viditelnost **veřejné / jen odběratelé / soukromé**, kategorie (15,
  stejné klíče jako web), jazyk, „pro děti“ / placená propagace / AI,
  a **náhled z appky jako náhled videa na Kine** (nahraje se do úložiště
  `thumbnails` přes relaci hráče, jako to dělá web). V Nahrání a sdílení
  jde nastavit, jestli se appka před nahráním ptá (jinak Nahrát pošle
  klip rovnou s výchozím), hashtagy ke každému klipu, výchozí kategorie
  a posílání náhledu. Požadavek na nahrání (`UploadRequest`,
  `shared/types.ts`) se uloží ke klipu (`uploadOptions`), takže přežije
  restart appky; hlavní proces všechna pole očistí (`sanitizeUploadRequests`).
- **„Je na Kine“ až doopravdy:** Kine video po nahrání teprve zpracovává
  (Cloudflare) a do té doby ho v žádném seznamu neukazuje. Dřív se appka
  po potvrzení už nezeptala, takže video mohlo na Kine viset jako
  „zpracovává se“ donekonečna (webhook od Cloudflare není nastavený a
  doptával se jen prohlížeč). Teď se appka ptá `/api/videos/status`
  podle rozvrhu (3 s / 10 s / 30 s, do ~45 min; `readySchedule`), karta
  ukazuje „Nahráno · Kine ho zpracovává…“ a teprve po `ready` „✓ Na Kine“
  s oznámením; po restartu se čekání naváže (`upload.ready === false`).
  Web má k tomu záchranu na své straně (`sweepProcessing`, viz repo Kine).
- **Zvuk hry** (`src/renderer/capture.ts`): na Windows se bere „zvuk systému“
  - Chromium loopback **výchozího výstupního zařízení Windows** (`audio:
  'loopback'` v `setDisplayMediaRequestHandler`). Když hra hraje jinam
  (jiné sluchátka zvolené ve hře nebo ve Windows > Zvuk > hlasitost
  aplikací), nahrává se ticho, i když hráč hru slyší. Proto: v Záznamu
  jsou **živé měřáky** zvuku hry a mikrofonu (AnalyserNode jen na měření,
  10x za sekundu, když je Záznam otevřený - `audio:watch`, jinak jednou za
  sekundu; proužek nahoru hned, dolů pomalu), pod nimi „Zvuk hry se bere
  z: <zařízení>“, a když je zvuk hry 10 s digitální nula, nápověda co s
  tím (u sluchátek Bluetooth vlastní); při běžící hře a 20 s ticha jednou
  upozornění (`toastSystemAudioSilent`). Hráč může zvuk hry brát i **z
  jiného záznamového zařízení** (`systemAudioDevice`: Stereo Mix, „What U
  Hear“, VB-Cable), vybrat **mikrofon** (`microphoneDevice`) a nastavit
  **hlasitost hry a mikrofonu v klipu** (`systemGain`, `micGain`, 0-200 %).
  Změna výchozího výstupu Windows za běhu (`devicechange`) snímání rozjede
  znovu, protože loopback zůstává na starém zařízení.
- **Zvuk sedí na obraz (0.9.3).** Zvuk hry jde do stejného MediaRecorderu
  jako obraz, **bez Web Audio** (to dřív při míchání přidávalo zpoždění a
  zvuk ujížděl). **Mikrofon má vlastní MediaRecorder** a vlastní segmenter
  (`m00042.mka`, `mic.csv`) a do klipu se přimíchá až při uložení:
  `planClip` (`src/main/segments.ts`) položí každý kousek mikrofonu podle
  hodin počítače na místo vůči obrazu STEJNÉ generace (i přes mezery po
  uloženém klipu), odečte zpoždění mikrofonu podle Chromia
  (`getSettings().latency`), ffconcat s `duration`/`outpoint`, `aresample
  async` proti ujetí; `clipMuxArgs` (`src/main/editPlan.ts`) smíchá
  (`amix normalize=0` + `alimiter latency=1`, ať limiter nezpožďuje).
  Ověřeno skutečným ffmpeg: klik v obraze, zvuku hry i mikrofonu do 2 ms.
  Ruční **posun zvuku** ±300 ms (`audioOffsetMs`) pro případ, že by přesto
  něco nesedělo. Výsledný zvuk AAC 192 kb/s.
- **Hra a mikrofon zvlášť.** Klip s oběma má tři stopy: *Hra + mikrofon*
  (výchozí, hraje všude), *Hra*, *Mikrofon* (`separateMicTrack`, zapnuté).
  V úpravách je místo „bez zvuku“ výběr **Hra + mikrofon / Jen hra / Jen
  mikrofon / Bez zvuku** (`trimAudioPlan`) - klip jde uložit bez vlastního
  hlasu. Kamarádi z hlasového chatu ve hře jsou ve zvuku hry. Na Kine jde
  takový klip **jen se smíchanou stopou** (Kine hraje jednu a nikde není
  psáno, kterou by vybral): kopie bez překódování v `userData/upload-cache`
  (`prepareFile` v uploaderu), přežije restart kvůli navázání, po nahrání
  zmizí.
- **Sluchátka Bluetooth.** Jakmile cokoli otevře mikrofon sluchátek
  Bluetooth, Windows je přepne do režimu hovoru (HFP): všechno zní hůř,
  mono, a zvuk hry jde na jiné „zařízení“, které loopback nenahrává -
  ticho. Appka proto výchozí mikrofon Bluetooth **sama vynechá** (vezme
  jiný vstup, nebo nahrává bez mikrofonu), řekne to (`bluetoothMic`) a v
  seznamu mikrofonů je u Bluetooth varování. Ručně vybraný se použije.
- **Kvalita a zátěž.** Výchozí 1080p / 60 fps / 20 Mb/s (nastavení v3:
  kdo měl staré výchozí 1080p30 8 Mb/s, dostane nové; vlastní hodnoty
  zůstávají). Snímací stránka před startem zjistí, jestli grafika umí
  kódovat H.264 (`VideoEncoder.isConfigSupported`, `prefer-hardware`):
  s hardwarem profil High, bez něj se nahrává nejvýš 30 fps (procesor by
  jinak hru brzdil). V Záznamu je vidět, čím se kóduje, předvolba
  „Doporučené (1080p60)“ a „Nízká zátěž“. `contentHint = 'motion'`.
- **Nahrávka zápasu přežije pád.** Při nahrávání celého zápasu leží ve
  složce zásobníku `recording.json` a v každé generaci `gen.json` (start,
  formát, zvuk). Spadne-li appka nebo Windows, při dalším startu se
  složka místo smazání odloží (`<název>.recover-*`, `salvageLeftovers`) a
  slepí jako nahrávka „obnoveno po pádu“ (`recoverLeftovers`,
  `recoverySegments`); když složku ještě drží spadlý ffmpeg, nechá se být
  a zásobník jde vedle. Spadne-li snímání za běhu (snímací stránka,
  ovladač grafiky, obrazovka přestane posílat obraz, chyba kodéru -
  `onState(..., runtime)`), kousky nahrávky se odloží a slepí hned a
  zásobník se za 3 s sám rozjede znovu (nejvýš 3x za 10 minut,
  `restartAfterCrash`) - dřív stál až do konce hry. I zastavení nahrávky
  ve chvíli pádu (hra spadla s ním) kousky nezahodí (`interrupted`).
- **Diagnostika.** O aplikaci > „Zkopírovat diagnostiku“: verze, systém,
  grafika, kodér, nastavení snímání a zvuku, hladiny a konec protokolu do
  schránky - bez jména uživatele ve cestách a bez e-mailů.
- **Klipy na výšku v knihovně** mají stejně velký náhled jako ostatní
  (16:9, obraz uprostřed na rozmazaném pozadí, štítek 9:16).
- **Zkoušky zvuku:** `KINE_TEST_FAKE_AUDIO=1` dá Chromiu falešný mikrofon
  s tónem a ověří měřáky i slyšitelný zvuk v klipu (`volumedetect`);
  `=full` k tomu vezme falešný vstup jako „zvuk hry“ a ověří klip se třemi
  stopami a ořez „jen hra“.
- **Kine v prohlížeči (Kine Clipper):** „Otevřít na Kine“ jde přes
  `/connect/app` s jednorázovým tokenem, takže se prohlížeč přihlásí
  stejným účtem jako appka - čerstvě nahraný (soukromý) klip je hned
  vidět, i když v prohlížeči nikdo přihlášený nebyl. Bez přihlášení v
  appce jde odkaz rovnou.
- **Sdílení:** u nahraného klipu je „Kopírovat odkaz“ (odkaz na Kine do
  schránky) a „Poslat na Discord“ – webhook kanálu se vyplní v záložce
  Nahrání a sdílení. Nahraný klip se pošle jako název + odkaz, **nenahraný
  rovnou jako soubor** (multipart, do 10 MB - `DISCORD_FILE_MAX_BYTES`;
  větší má tlačítko vypnuté s vysvětlením), a hotový **GIF má v přehrávači
  tlačítko Poslat na Discord** (`shareFileToDiscord`, jen soubory ze
  složky s klipy).
- **Dvě appky vedle sebe** se hlídají: hlídání her dává každé kolo (5 s)
  seznam procesů i hlavnímu procesu (`onProcesses`); Kine Clipper se při
  běžícím `Kine.exe` sám vypne (klipovač je v Kine do PC), Kine při
  běžícím `Kine Clipper.exe` upozorní. Zkratka, kterou držel druhý
  program, se každých 15 s zkouší zaregistrovat znovu (`HotkeyManager.retry`).
  Každá appka má vlastní složku zásobníku (`%TEMP%\kine-buffer`,
  `%TEMP%\kine-clipper-buffer`); když ji nejde vyčistit (EPERM - drží ji
  jiný proces), vezme se `<název>-<pid>` místo pádu nahrávání.
- **Ikona v barvě hráče** (`src/main/icon.ts`): ikona okna a ikona u hodin
  se přebarví podle zvolené barvy Kine (tyrkys v PNG se nahradí, tmavý
  podklad zůstane); značka v panelu je SVG v `--brand`. Ikona .exe a
  zástupce zůstává tyrkysová (za běhu se měnit nedá).
- **Aktualizace** (`src/main/updater.ts`, čistá část `updaterParse.ts`):
  kontrola po startu a každých 6 h. Zkouší postupně zdroj z
  `app-update.yml` (naše úložiště R2, nebo GitHub), pak GitHub Releases
  přímo a nakonec web Kine (`/api/desktop/latest`) - když automatické
  stažení nejde, řekne aspoň „je venku verze X“ s tlačítkem ke stažení,
  a v záložce O appce je vidět i důvod (např. `404 latest.yml`). Stahuje
  se **jen když se nehraje** (vyšla-li verze během hry, stáhne se po
  ní), instaluje po ukončení appky.
- **Web Kine v okně spí**, když ho nikdo nevidí: při přepnutí na jinou
  záložku, zmenšení okna a hlavně **po celou dobu, co běží hra** se
  zastaví přehrávání, ztlumí zvuk a omezí běh na pozadí
  (`sleepKineView`) - procesor, grafika i síť patří hře. Při návratu
  na záložku (a bez hry) se probere.
- **Po hře** umí okýnko s klipy **spojit vybrané do jednoho klipu**
  (sestřih z celého hraní) - spojený klip zůstane vybraný k nahrání,
  původní se odškrtnou. Popis nahraného videa je v jazyce appky a končí
  odkazem na stažení appky (`uploadDescription*`).
- **Výkon appky** (`src/shared/performance.ts`): jedna volba v Záznamu -
  Úsporný / Vyvážený / Výkon - řídí, jak často se appka na co ptá: hlídání
  her (10 / 5 / 2 s), smyčka pomocníka pro kombinace kláves a ovladač
  (50 / 30 / 15 ms), popředí a seznam procesů, dotazy na LoL (4 / 2 / 1 s),
  náhledy při najetí (v úsporném vypnuté) a kontrola aktualizací (1× denně
  / 6 h). Změna se projeví hned (restart smyčky pomocníka a hlídání her).
  Kvalitu klipů to nemění - ta je zvlášť; v úsporném režimu se nabídne
  tlačítko Nízká zátěž (720p).
- **Po aktualizaci** appka jednou řekne, že běží nová verze
  (`toastUpdated`, klik otevře O appce); pamatuje si `lastVersion`.
- **Zátěž při hraní** je záměrně malá: pomocník pro Windows se bez
  složených zkratek ptá jen jednou za sekundu (s nimi každých 30 ms, aby
  neušel stisk), programy a okna čte přes Win32 API (`EnumProcesses`,
  `QueryFullProcessImageName`, `EnumWindows`) místo `Get-Process`, a
  appka díky tomu nespouští každých pár sekund `tasklist` ani `reg`.
  Hlídání her jede jednou za 5 s. V nastavení kvality je tlačítko **Nízká
  zátěž (720p)** – 720p / 30 fps / 5 Mb/s jedním klikem.

## Novinky 0.9.6

- **Klip hned:** okénko „Ukládám klip…“ vyskočí v okamžiku stisku zkratky
  (ne až po uložení) a pak se změní na „Klip uložen“.
- **Konec nahrávky zápasu:** stav „Ukládám…“ s procenty hned po kliknutí;
  další kliknutí nahrávku neuloží znovu (jedno ukládání, `finishRecording`).
- **Žádná okénka po spuštění:** problémy (zkratka obsazená, mikrofon…) jsou
  tichá upozornění v okně; okénkem jen jednou, když začne hra a klipovací
  zkratka pořád nejde - nejdřív 45 s po spuštění appky.
- **Po spuštění:** volba Snímat hned / až se hrou / pozastavené
  (`launchCapture`).
- **Méně zátěže:** pomocník (PowerShell) posílá jen změny, ffmpeg zásobníku
  a ukládání nahrávek běží s nižší prioritou, na baterii 720p · 30 fps,
  přehled spotřeby appky v Nastavení.
- **Místo na klipy:** strop (20-500 GB); nejstarší klipy se smažou samy -
  nikdy oblíbené, nahrávané na Kine ani čerstvé (hodinu od uložení).
- **Vysílání:** záložka Živě (kamera, „Hned jsem zpět“, diváci, viz výš).

## Novinky 0.9.7

- **Aktualizace s průběhem:** O appce ukazuje stahování nové verze
  (procenta, MB, rychlost) a pak jedno tlačítko **Aktualizovat teď** -
  appka se zavře, tiše nainstaluje novou verzi a sama se znovu spustí
  (`installUpdateNow` -> `quitAndInstall(true, true)`). Během vysílání a
  nahrávání zápasu to nejde (o vysílání by hráč přišel). Stejné tlačítko
  je v liště u hodin a odkaz v postranním panelu. Kine Clipper má v O appce
  svůj název.
- **Zvuk hry nejde otevřít** (chyba „the audio source could not be
  opened“): snímání to samo zkusí znovu, pak vezme zařízení, které zvuk
  počítače umí nahrát (Stereo Mix, VB-Cable, Voicemeeter), a když nic,
  řekne proč, jaké je výchozí zařízení a co s tím (4 kroky, tlačítko Zkusit
  znovu a Zvuk ve Windows). V seznamu zdrojů jsou taková zařízení zvlášť od
  mikrofonů; v diagnostice je řádek „Game audio“.
- **Záznam vysílání na Kine:** po skončení vysílání je v záložce Živě karta
  se záznamem - název, kdo ho uvidí a **Zveřejnit záznam na Kine**
  (`/api/live/recordings`, `videoUid: 'latest'`). Nebo se zveřejní sám:
  volba **Po skončení vysílání** (stejné nastavení jako ve studiu na webu,
  ukládá se na Kine). Zveřejněný záznam na webu přehrává i záznam chatu.
- **Chat v okně:** chat vlastního vysílání v malém okně (dá se nechat
  nahoře nad hrou v okně bez rámečku), včetně moderování.
- **Vzhled (Nastavení -> Vzhled):** klasický nebo **sklo** - průhledné
  plochy nad barevným rozmazaným pozadím (moje barva, Noc, Západ slunce,
  Les, Oceán, Neon), posuvník průhlednosti, barva appky přímo v nastavení.
  Na Windows 11 jde zapnout **průhledné okno** (Acrylic - prosvítá plocha za
  appkou; `setBackgroundMaterial`). Pozadí je jedna vrstva `.app-backdrop`,
  nic se nerozmazává za běhu.
- **Přehrávač klipů přes celou obrazovku** (F, dvojklik, ⛶): celá scéna
  i se šipkami na předchozí / další klip, nahoře název a pozice „3 / 12“;
  ovládání se po chvíli bez pohybu myši schová.
- Nahrání bez přihlášení hlásí přeloženou chybu (dřív česká odpověď
  serveru i v angličtině); klik na okénko vede do Účtu.

## Vývoj

```
npm install
npm start          # sestaví (esbuild + tsc) a spustí Electron
npm test           # testy čisté logiky (segmenty, hry, tus, uploader…)
```

Užitečné proměnné prostředí:

| proměnná | k čemu |
| --- | --- |
| `KINE_DEBUG=1` | protokol i na stdout (jinak jen `%APPDATA%\kine-desktop\logs\kine.log`) |
| `KINE_USER_DATA=…` | jiná složka s nastavením (zkoušky) |
| `KINE_FFMPEG=…` | vlastní ffmpeg místo přibaleného |
| `KINE_TEST=1` | samočinná zkouška: zásobník → dva klipy → přehrávač, úpravy, 9:16, GIF, sestřih, oblíbené, panel → screenshoty → konec (`tests/e2e.sh`) |
| `KINE_TEST_LIVE_URL` | (se `KINE_TEST`) vysílání jde sem místo na Kine - `tests/e2e.sh` pouští místní RTMP server a kontroluje, co přišlo |
| `KINE_NO_HELPER=1` | nespouštět pomocníka pro Windows (hry jen podle seznamu a Steamu, jen jednoduché zkratky) |
| `KINE_VARIANT=clipper` | při vývoji se chovat jako appka Kine Clipper (zabalená appka to má v package.json) |

Adresu Kine jde v nastavení (Účet → Adresa Kine) přepnout třeba na
`http://localhost:3000`.

## Vydání nové verze

1. V `package.json` zvedni `version`.
2. Nahraj soubory do repa (git, nebo přes web GitHubu) a spusť workflow
   **Vydání** (nebo pushni tag `v0.2.0`).
3. GitHub Actions (`.github/workflows/release.yml`) na Windows sestaví
   obě appky – `Kine-Setup.exe` (Kine do PC) a `Kine-Clipper-Setup.exe`
   (Kine Clipper) – a nahraje je do **Cloudflare R2** do složek `full/`
   a `clipper/` (odsud stahují lidi z `kine…/download` a odsud si
   nainstalované appky berou aktualizace podle `latest.yml`) a záložně do
   GitHub Releases. `scripts/publish-config.mjs` k tomu z proměnných
   prostředí sestaví `electron-builder.generated.yml` (Kine) a
   `electron-builder.clipper.yml` (Kine Clipper): název, ikona, appId,
   složka s aktualizacemi, podpis. Instalátor je jen anglicky. Krok za
   krokem včetně R2 a podpisu: **JAK-VYDAT.md**.

**Podpis:** bez certifikátu Windows ukáže „Neznámý vydavatel“ a SmartScreen
varuje. S Azure Trusted Signing (tajemství `AZURE_*` v GitHubu) workflow
podepisuje sám.

## Struktura

```
src/main/        hlavní proces (Electron, Node)
  main.ts        tray, okna (nastavení/klipy, okýnko po hře, okno Kine), IPC
  variant.ts     která ze dvou appek běží (Kine / Kine Clipper) - název, ikona, režim
  icon.ts        ikona okna a lišty přebarvená podle barvy Kine hráče
  capture.ts     zásobník: skrytá stránka → ffmpeg segmenty → klip
  segments.ts    čistá logika výběru kousků, plán klipu s mikrofonem, obnova po pádu (test)
  games.ts       hlídání her (procesy, Steam, popředí), gamesParse.ts čistá část (test)
  gameEvents.ts  klipy samy z událostí: CS2 Game State Integration (lokální server + cfg), LoL Live Client API
  gameEventsParse.ts  čistá část: rozbor událostí CS2/LoL, série zabití, obsah cfg (test)
  edit.ts        zkrácení / ztlumení / výřez 9:16 / rychlost / text, sestřih víc klipů, GIF (ffmpeg), náhled k upravenému klipu
  live.ts        živé vysílání na Kine: klíč z Kine, ffmpeg -> RTMPS, znovupřipojení, hlídač
  livePlan.ts    čistá část vysílání: adresa, argumenty ffmpeg, průběh, pokusy (test)
  editPlan.ts    čistá část úprav: slepení klipu se stopami zvuku, zkrácení (trimArgs), sestřih, GIF, momenty, rozbor hlavičky ffmpeg (test)
  winHelper.ts   pomocník pro Windows: podepsaný kine-helper.exe (src/helper/KineHelper.cs), jinak tentýž KineHelper.cs přeložený PowerShellem (winHelperScript.ts): okno v popředí, procesy, okna, Steam, stav kláves
  hotkeys.ts     zkratky: systémové (Electron) + složené přes pomocníka + záloha jednoduchých přes pomocníka (hry, které systémové zkratky blokují)
  clips.ts       knihovna klipů (index.json ve složce s klipy)
  updater.ts     aktualizace: R2 / GitHub / web Kine jako záloha, stahování až po hře; updaterParse.ts čistá část (test)
  uploader.ts    fronta nahrávání, pauza při hře (test), tus.ts klient (test)
  auth.ts        přihlášení, lokální server pro /connect, kine:// odkazy
  kineApi.ts     volání Kine (create-upload-url, confirm)
  settings.ts    nastavení (userData/settings.json), shared/settingsSchema.ts (test)
  toast.ts       okénko „Klip uložen“ v rohu
  voice.ts       hlasové povely: proces s modelem, mikrofon ze snímací stránky, povely -> klip / nahrávka / scéna
  voiceWorker.ts rozpoznávání povelů (utilityProcess, sherpa-onnx WebAssembly, model build/voice)
src/renderer/    stránky oken: settings (postranní panel s kartou stavu, záložka Kine s lištou,
                 klipy s filtry / oblíbenými / výběrem a sestřihem, nastavení, průvodce),
                 player (přehrávač + úpravy klipu ve vrstvě: řez, 9:16, GIF, rychlost, text, momenty), review
                 (okýnko po hře), toast, capture (skrytá snímací), socialExport (export na sítě s vodoznakem
                 a závěrečnou kartou), voiceTap + voiceWorklet (mikrofon 16 kHz pro hlasové povely)
src/preload/     most window.kine / window.kineCapture
src/shared/      typy, překlady (i18n/: en cs sk de pl es fr uk), názvy klipů, zkratky, plány, výkon (performance.ts),
                 voice.ts (povely, výslovnosti, ztlumení), social.ts (export na sítě: rozměry, vodoznak, popis)
build/voice/     model hlasových povelů (sherpa-onnx kws zipformer zh-en 3M, Apache-2.0)
```

## Předplatné

Pravidla jsou v `src/shared/plan.ts` a na webu v `lib/plus.ts`; appka se
ptá `/api/desktop/me`, kdo je a co smí. Tři varianty: **Kine Plus**
(web: odznak, vyšší limit nahrávání), **Klipy Plus** (appka: „nahrát
všechny klipy automaticky“, klipy až 5 minut) a **Kine Plus + Klipy**.
Zdarma: klipování bez omezení, klipy do 60 s, nahrání na Kine ručně
(okýnko po hře, záložka Klipy) – se stejnými pravidly jako každé video.
Když Klipy Plus vyprší, appka se sama vrátí na ruční nahrávání. Barvu
Kine, kterou má hráč u loga na webu, appka převezme z jeho účtu.

## Co ještě není

- macOS/Linux (od 0.13.0 se stavějí instalátory): zvuk hry jen ze vstupu,
  který ho nahrává (Linux „Monitor of …“ sám, macOS po instalaci BlackHole),
  bez pomocníka (hry podle seznamu procesů a Steamu, jen jednoduché
  zkratky, bez gamepadu), macOS bez podpisu Apple (ruční „Přesto otevřít“,
  aktualizace ručně).
- Klip je dlouhý N až N+2 s (kousky po 2 s, řez jen na klíčovém snímku).
  Když hra mezitím přepnula rozlišení, klip začíná až od místa, kde má
  obraz stejné rozměry (jinak by ho prohlížeč nepřehrál).
- Náhledy klipů (první snímek videa) leží v `%APPDATA%\kine-desktop\thumbs`,
  ve složce s klipy jsou jen videa.
- Hry v režimu *exclusive fullscreen* okénko „Klip uložen“ neukážou –
  přijde zvukové pípnutí a systémové oznámení.
- Klipy samy z událostí umí zatím jen CS2 a League of Legends (jediné
  velké hry s oficiálním rozhraním pro stav hry). U CS2 se cfg zapíše, až
  když appka běží s CS2 nainstalovaným přes Steam; hra ho načte při
  dalším spuštění. Ostatní hry: jen zkratka.
- Zkratka na ovladači je podle dokumentace XInput a projde testy, ale na
  skutečném ovladači zatím vyzkoušená není (tady žádný není). Ovladač
  připojený přes Bluetooth bez XInputu (starší DualShock bez Steamu)
  appka nevidí.

## Novinky 0.9.8

- **Barvy podle obrazu (Nastavení -> Vzhled):** kolem přehrávače klipů
  svítí barvy videa (jako ambientní režim na YouTube) a se sklem se pozadí
  appky mění podle klipu, na který se díváš - i podle karty pod myší.
  Levně: obraz se kreslí do malinkého plátna (desítky pixelů) už rozmazaný
  a jen se roztáhne, žádný filtr přes celé okno ani čtení pixelů
  (`src/renderer/ambient.ts`). Funguje i v klasickém vzhledu (jen světlo
  kolem přehrávače).
- **Pohyblivé barvy:** se sklem se barvy pozadí pomalu přelévají (jen
  posun vrstev; s vypnutými animacemi ve Windows stojí).
- **Kine na vlastní doméně:** appka si novou adresu webu vezme sama
  (`src/main/siteMove.ts`) - po startu a jednou denně se zeptá webu na
  hlavní adresu (`/api/desktop/config`) a přejde na ni, jen když tam běží
  stejné Kine (stejná databáze) a nová adresa to potvrdí. Nikdy zpátky na
  `*.vercel.app` a nikdy z localhostu. Přihlášení zůstává.
- **Podpory ve vysílání:** v záložce Živě je nápověda - podpory od diváků
  (💛) se v okně chatu ukážou zvýrazněné a ikonkou 🔊 si je streamer nechá
  číst nahlas (nebo všechny nové zprávy).

## Novinky 0.9.9

- **Aktualizace už nesmaže appku.** Při aktualizaci z 0.9.7 na 0.9.8 se
  stalo, že Windows (Smart App Control - "Část této aplikace byla
  zablokována") zablokoval kus instalátoru, který rozbaluje novou verzi.
  Instalátor z electron-builderu ale v tu chvíli už měl starou verzi
  odinstalovanou - zůstala prázdná složka a zástupce do prázdna ("Problém se
  zástupcem"). Ověřeno pod wine: zablokovaný `nsis7z.dll` = appka pryč.
  Teď (`build/installer.nsh`):
  - nová verze se nejdřív celá rozbalí a zkontroluje a teprve potom se stará
    odinstaluje; když rozbalení nejde, stará verze zůstane, instalátor to
    řekne a appku znovu spustí,
  - když starou verzi nejde odinstalovat (soubory drží jiný program),
    zůstane a spustí se znovu (dřív instalátor jen potichu skončil),
  - po instalaci se zkontroluje, že appka na disku opravdu je,
  - zástupci, kteří před aktualizací byli a během ní zmizeli (klik na
    zástupce zrovna ve chvíli výměny souborů -> Windows nabídne smazat),
    se vytvoří znovu,
  - čerstvá instalace, kterou Windows zablokuje, už nevytvoří zástupce do
    prázdna - řekne, co se stalo a co s tím.
  Výsledek zapíše do `%LOCALAPPDATA%\<appka>-updater\installer-result.txt`.
- **Aktualizace jen tlačítkem a s okénkem:** "Aktualizovat teď" spustí
  instalátor viditelně ("Installing, please wait…"), ne potichu. Tichá
  instalace po ukončení appky je vypnutá (při vypínání Windows ji systém
  mohl useknout uprostřed). Stažená aktualizace počká na kliknutí.
- **Appka řekne, jak aktualizace dopadla** (`src/main/updateOutcome.ts`):
  když neprošla, otevře se O appce s vysvětlením (Smart App Control /
  antivir / soubory držené jiným programem / instalátor se nespustil) a
  tlačítky rovnou do Zabezpečení Windows (nastavení Smart App Control,
  Historie ochrany). U stažené aktualizace appka upozorní, když je Smart
  App Control zapnutý.
- **Pomocník při Smart App Control:** Windows pouští nepodepsané skripty
  jen v omezeném režimu, kde pomocník (PowerShell) nejde. Dřív se tvářil,
  že běží, a do logu psal chybu každých 30 ms; teď to pozná, skončí, appka
  jede bez něj (jednoduché zkratky jako F8 fungují) a řekne proč.
- **Podpis:** jediné opravdové řešení pro Smart App Control je podepsaná
  appka (instalátor, appka i pluginy instalátoru). Azure Artifact Signing
  (dřív Trusted Signing) je zatím pro jednotlivce jen v USA a Kanadě; od
  0.10.1 workflow podepisuje certifikátem Certum Open Source (SimplySign),
  viz Novinky 0.10.1 a JAK-VYDAT.md, část C.

## Novinky 0.10.0

- **Přehlednější nastavení:** záložka Záznam má nahoře sedm ikon (Zkratky,
  Kvalita, Zvuk, Výkon, Úložiště, Vzhled, Obecné) a ukazuje vždy jen jeden
  oddíl. U voleb jsou krátké popisky a ikony; vysvětlení se ukáže až po
  kliknutí na otazníček. Tečka na ikoně oddílu = tam je něco k vyřešení
  (zvuk je ticho, zkratka nejde…). Upozornění v panelu vedou rovnou na
  správný oddíl (`settings:audio` apod.).
- **Ikony místo emoji** v celém okně (postranní panel, karty klipů,
  přehrávač, Živě, okno po hře, nastavení nahrání) - jedna sada SVG ikon
  (`src/renderer/icons.ts`), na Windows vypadají stejně jako všude.
  Na kartě klipu jsou vedlejší akce (složka, přejmenovat, smazat, odkaz,
  Discord) jen ikonkami s popiskem v bublině.
- **Zmenšování klipů** (Klipy -> úložiště vpravo nahoře, nebo Úložiště ->
  Zmenšit klipy): klipy se na pozadí překódují menším datovým tokem
  (libx264; Jemně / Doporučeno do 1080p / Nejmenší 720p) s odhadem, kolik
  to ušetří. Když jde ušetřit hodně, údaj o místě se zbarví - nic
  nevyskakuje. Běží s nejnižší prioritou na polovině jader; když se zapne
  hra, nahrávání nebo vysílání, rozdělaný klip se odloží a pokračuje se po
  hře. Původní soubor se nahradí, až je zmenšený v pořádku (stejná délka,
  má obraz, je opravdu menší); klip otevřený v přehrávači nebo změněný
  mezitím se nechá. Výpadek uprostřed výměny opraví další start appky
  (`.kine-orig` zpátky). `src/shared/compress.ts`, `src/main/compress.ts`.
- **Snímek obrazovky odstraněn** (Windows to umí samo: Win+Shift+S).
- **Přehrávač přes celou obrazovku:** tlačítko v hlavičce přehrávače
  (i F a dvojklik), šipky ← → přepínají klipy i přes celou obrazovku; když
  okno celou obrazovku odmítne, přehrávač vyplní okno roztažené přes
  obrazovku.
- **Ikona na ploše:** appka ji po instalaci i po každé aktualizaci vytvoří
  znovu, když chybí (Nastavení -> Obecné -> Ikona na ploše; vypnutím se
  smaže). Instalátor ji vytváří vždycky (`createDesktopShortcut: always`).
- **Plynulejší světlo kolem přehrávače:** barvy z videa se přelévají
  (desetkrát za sekundu, s prolínáním), neskáčou.

## Novinky 0.10.1

- **Podpis celé appky (Inteligentní řízení aplikací / Smart App Control):**
  Windows 11 s ním pustí jen podepsaný kód, nepodepsaný instalátor zablokuje
  celý. Workflow Vydání teď umí podepisovat certifikátem **Certum Open Source
  (SimplySign v cloudu)** – stačí tajemství `CERTUM_USERNAME` a `CERTUM_TOTP`
  (celý odkaz `otpauth://…` z QR kódu při aktivaci). `scripts/podpis.mjs
  priprav` nainstaluje SimplySign Desktop (ověří podpis jeho instalátoru),
  přihlásí se jednorázovým kódem (TOTP, SHA-256 – `scripts/podpisCore.mjs`),
  najde certifikát v úložišti Windows a podepíše kopie pluginů NSIS
  (`ELECTRON_BUILDER_NSIS_DIR` / `ELECTRON_BUILDER_NSIS_RESOURCES_DIR` – instalátor
  je rozbaluje do %TEMP% a načítá); electron-builder pak podepíše Kine.exe,
  **všechny .dll a .node** (`signExts`), ffmpeg.exe, elevate.exe,
  odinstalátor i instalátor (`scripts/publish-config.mjs`). `podpis.mjs over`
  po sestavení zkontroluje každý spustitelný soubor včetně toho, co je
  uvnitř instalátoru (7-Zip), a nepodepsané vydání zastaví. Bez tajemství se
  vydává jako dřív. Azure Artifact Signing zůstává (podepíše i pluginy).
  Zkouška naostro na Linuxu (skutečné Electron pro Windows + NSIS, testovací
  certifikát, `osslsigncode verify`): 18 z 18 souborů podepsaných, instalátor
  pod wine instaluje.
- **Pomocník jako program:** `src/helper/KineHelper.cs` → `kine-helper.exe`
  (csc.exe z .NET Frameworku, který je v každých Windows) dělá totéž co
  PowerShell skript a mluví stejně (řádky JSON). Při Inteligentním řízení
  aplikací PowerShell jede v omezeném režimu a skript nejde – podepsaný
  program projde. Přibalí se jen v podepsaném sestavení (nepodepsaný by
  blokoval stejně); appka ho pak použije, a když se dvakrát nerozjede, vrátí
  se k PowerShellu. Sám skončí, když appka zavře stdin (nezůstane viset po
  pádu appky). Testy: `tests/helper.test.mjs` (logika přes mono / csc),
  ve Vydání ho `podpis.mjs priprav` vždycky přeloží a pustí naostro.
- Česky se Smart App Control v textech jmenuje jako ve Windows –
  **Inteligentní řízení aplikací**.
- **Smazání klipu bez potvrzování:** ikonka koše dá klip hned do koše
  a dole se ukáže lišta „Přesunuto do koše · Vrátit“ (8 s, i **Ctrl+Z** –
  podle písmene, takže funguje i na české klávesnici QWERTZ); dřív se
  v kartě rozbalovalo dlouhé „Přesunout do koše?…“, které z karty
  přetékalo. Stejně hromadné smazání vybraných klipů. Co se smaže, dokud
  lišta svítí, vrátí Vrátit všechno. Karta zmizí hned a druhé kliknutí
  dvojkliku se nepočítá (na stejném místě už je další klip); do koše jde
  zvláštní požadavek `clips:trash`, který klip už v koši nechá být – dřív by
  ho druhé „smazat“ smazalo nadobro. Smazat nadobro a Vysypat koš (z koše)
  se dál potvrzují (dvojklik nepotvrdí), jen kratším textem. Klip vrácený
  z koše, který Kine ještě zpracovává, se zase dočká „Klip je na Kine“.
- **Přehrávač: jedno tlačítko celé obrazovky.** Mimo celou obrazovku jen
  „Celá obrazovka“ v hlavičce; tlačítko ve videu je až v celé obrazovce
  (jak z ní ven). Šipky na předchozí / další klip beze změny.
- **Náhled přenosu** (Živě -> O přenosu): vlastní obrázek, který lidé uvidí
  na Kine v řadě Živě a v náhledu odkazu; appka ho ořízne na 16:9
  (1280×720 JPEG) a pošle na Kine (`/api/live/thumbnail`). Bez něj snímek
  z vysílání jako dřív. Jde měnit i během vysílání. Adresu náhledu od Kine
  appka bere jen https.
- **Vzhled:** velikost písma, rohy (hranaté / normální / kulaté), velikost
  karet klipů a klidný režim bez animací (Záznam -> Vzhled).
- **Rychlejší nahrávání dlouhých videí:** velikost kusu se přizpůsobuje
  rychlosti připojení (8–64 MiB, cíl ~8 s na kus - Cloudflare doporučuje
  kolem 50 MB); na rychlém připojení (i optice, kde kus trvá pod půl
  vteřiny) výrazně méně čekání na potvrzení kusů. Kusy se z disku čtou
  asynchronně, ať velký kus nezastaví okna appky. Po nahrání karta
  ukazuje, kolik procent má Cloudflare zpracováno.

## Novinky 0.10.2

- **Zvuk hry i u headsetů s vlastním programem (Logitech G HUB, Razer
  Synapse…), Oculus / Meta Quest, Steam Streaming - jako v OBS.** Chromium
  otevírá zvuk výchozího výstupu ve stereu a virtuální zařízení 7.1 to
  odmítnou („Could not start audio source"), takže klipy byly bez zvuku hry.
  Když se to stane, appka teď sama pustí pomocníka
  (`src/helper/KineLoopback.cs`, přeloží ho PowerShell přes Add-Type -
  C# 5), který zařízení otevře jako OBS: WASAPI loopback v jeho vlastním
  formátu (mix format), převede ho na stereo (střed a zadní kanály do stran,
  LFE pryč, jako Web Audio) a posílá binárně (`KLB1` + zprávy F / A / E).
  Hlavní proces ho čte (`src/main/audioLoopback.ts`) a předává snímací
  stránce, kde z něj Web Audio (bez výstupu do reproduktorů) udělá stopu
  místo té z Chromia - nahrávání, klipy, měřáky i vysílání jedou beze změny.
  Zpoždění proti obrazu je stálé (náskok 60 ms + čtení) a klip ho při stavbě
  srovná (`systemLatencyMs` → `clipMuxArgs`). Rozdíl hodin zvukovky a Web
  Audio vyrovná nepatrná změna rychlosti (±0,3 %). Pořadí záchrany: znovu
  přes Chromium → pomocník → Stereo Mix a spol. → bez zvuku hry (a proč).
  Hráč nic nenastavuje; v Nastavení → Záznam → Zvuk je vidět, že zvuk jde
  „přímo z Windows (jako v OBS)". Přepnutí výchozího výstupu (reproduktory
  ↔ sluchátka) pomocník pozná do vteřiny a jde za ním, odpojení zařízení
  přečká (čeká, až zase bude). Když pomocník spadne, rozjede se znovu
  (nejvýš 3× za minutu). Při Inteligentním řízení aplikací PowerShell
  nejde (omezený režim) - pak zbývá Stereo Mix.
  Testy: `tests/loopback.test.mjs` (protokol, převod formátů 7.1 / 5.1 /
  16 / 24 / 32 bit přes mono `mcs -langversion:5`, celý skript v PowerShellu),
  e2e `KINE_TEST_FAKE_LOOPBACK=1` (falešný pomocník s tónem 440 Hz ze
  „zařízení 7.1": hladina, poznámka v nastavení, tón v klipu).
- **Ikona celé obrazovky vpravo dole v přehrávači** (jako u videí na Kine)
  místo tlačítka v hlavičce - ve vestavěném ovládání videa, dovnitř i ven
  (v celé obrazovce ukazuje „zmenšit"). Tlačítko ve videu by dalo přes celou
  obrazovku jen holé video a kliknutí si „vezme" - scénu se šipkami na další
  klip pak zapne hlavní proces jako kliknutím (`player:stageFullscreen`,
  `executeJavaScript` s gestem) a video se z vrstvy celé obrazovky vyjme
  (vyndá a hned vrátí - hraje dál). Okno při tom z celé obrazovky nevyskočí.
  Dvojklik do videa a F fungují dál; skryté jsou stahování, rychlost, obraz
  v obraze a přenos do TV (jinak by v rohu byla nabídka ⋮ místo ikony).

## Novinky 0.10.3

- **Záznam vysílání jen na přání.** Karta skončeného vysílání (záložka
  Živě) má vedle „Nahrát na Kine" i **Stáhnout do PC** a **Zahodit**.
  Stáhnout: Kine nechá u Cloudflare vyrobit MP4 (`/api/live/recordings`,
  `/api/live/recordings/download` - u dlouhého vysílání pár minut, karta ukazuje
  procenta), appka ho stáhne do složky s klipy (napřed do `.part`, pak
  přejmenuje) a přidá do knihovny jako nahrávku s náhledem - jde přehrát,
  zkrátit i nahrát jako každý klip (`LiveController.downloadRecording`,
  `saveStreamRecording` v `main.ts` - stahuje přes `pipeline`, takže plný
  disk nebo zamčený soubor skončí chybou na kartě, ne zaseknutím; `.part`
  se smaže). Zahodit: po potvrzení se záznam u Cloudflare hned smaže
  (`/api/live/recordings/discard`) a nikde se neuloží. Karta míří vždy na
  záznam PRÁVĚ skončeného vysílání - Kine pošle jeho id v odpovědi na
  „skončil jsem" (`recordingUid`), ne „nejnovější" (mezitím mohlo začít
  vysílání z OBS). Stáhnout / Zahodit mají vlastní adresy: starší web na ně
  odpoví 404 a nic neudělá (na `/api/live/recordings` by záznam zveřejnil).
  Když hráč neudělá nic, nezveřejněný záznam se nikde neukazuje a Cloudflare
  ho po 30 dnech smaže sám (jako dřív).
- **Vlastní doména s přesměrováním.** Když Kine hlásí novou adresu
  (`/api/desktop/config`) a ta přesměruje (holá doména → www), appka
  přejde rovnou tam, kde web opravdu odpovídá (`checkSiteMove` čte
  konečnou adresu odpovědi) - jinak by okno Kine bralo každý odkaz jako
  cizí web a API by chodilo přes přesměrování, které zahodí přihlášení.
  Appka na www zůstane (zpátky na holou doménu nikdy) a appka na holé doméně
  (přesměrovává) přejde na www. `playkine.com` a `www.playkine.com` jsou
  pro okno Kine totéž (`isKineUrl`).

## Novinky 0.10.4

- **Klipy samy z Rocket League** (`gameEventsParse.ts` - `JsonStreamFramer`,
  `rlDecode`, `rlEvents`, `RlMoments`, `rlConfigEnable`; `gameEvents.ts`):
  oficiální **Stats API** Psyonixu (rocketleague.com/developer/stats-api),
  bez zásahu do hry. Appka v instalaci hry (Steam `steamapps/common/rocketleague`,
  Epic podle manifestů launcheru v `ProgramData\Epic\EpicGamesLauncher\Data\Manifests`)
  zapne v `TAGame/Config` (TAStatsAPI.ini, jinak DefaultStatsAPI.ini) oddíl
  `[TAGame.MatchStatsExporter_TA]`: `PacketSendRate=5` jen když je vypnutý
  (0) - nad řádek si dá značku s původní hodnotou a vypnutí klipů ze hry ji
  vrátí; zapnutý jiným programem (overlay) nechá být a převezme jeho `Port`.
  Hra konfiguraci čte při startu. Když `rocketleague.exe` běží, appka se
  připojí na `127.0.0.1:<Port>` (TCP, v základu 49123; Stats API posílá jen
  během zápasu - spojení se zkouší znovu po 3 s). Proud jsou objekty JSON za
  sebou bez oddělovače (rámování podle závorek s ohledem na texty v uvozovkách),
  `Data` je znovu zakódovaný JSON. **Kdo jsem já:** API hráče neoznačuje -
  `Game.Target` je ten, koho kamera sleduje (při hraní vlastní auto); hlasuje
  se přes zápas mimo opakované záběry, platí od 10 hlasů s většinou 60 %
  (divák přepínající hráče žádné „já" nemá → žádné klipy). Klipy: můj **gól**
  (`GoalScored.Scorer`), třetí gól = **hattrick**, **skvělý zákrok**
  (`StatfeedEvent` EpicSave), s volbou „Každé zabití" i **zákrok** (Save)
  a **demolice** (Demolish, MainTarget = já). Momenty těsně za sebou = jeden
  klip s nejdůležitějším názvem, 3 s po posledním (výbuch po gólu je v klipu).
  Název nese skóre z pohledu hráče: „Gól · 2:1". Konfigurace se čte i zapisuje
  ve svém kódování (`decodeIni` / `encodeIni`: UTF-8 i UTF-16, s BOM i bez).
  Když složku hry nejde zapsat (chráněná instalace), appka to ukáže
  v záložce Hry (`autoClipsRlNoAccess`). Testy: `tests/gameEvents.test.mjs`
  (rámování proudu rozsekaného kdekoli, „já", jen moje momenty, hattrick,
  skóre, režimy, spojování, zapnutí a vrácení konfigurace, kódování), e2e:
  falešný server Stats API (cizí gól nic, můj gól = jeden klip „Goal · 1:1")
  a falešná instalace z Epicu s konfigurací v UTF-16 (zapnutí a přesné vrácení).

## Novinky 0.10.5

- **Vidí diváci obraz?** (`liveHealth.ts`, `live.ts`): appka během vysílání čte
  HLS playlist vysílání u Cloudflare (adresu `stream.hlsUrl` dá Kine v
  `/api/live/me`) - jen playlist, žádné video, každých 5 s - a hlídá, že
  přibývají nové kousky. V záložce Živě: „Diváci tě vidí" / „Ověřuji…" /
  „Diváci vidí zamrzlý obraz". Playlist je, ale nepřibývá (minutu od startu,
  nebo 25 s po posledním kousku) = zamrzlý obraz -> **kompatibilní režim**:
  nové spojení (Cloudflare přenos minutu drží, diváci zůstávají), ve kterém
  ffmpeg obraz zakóduje znovu (`livePlan.ts`: x264 veryfast/zerolatency,
  `-r` pevné snímky, klíčový snímek přesně každé 2 s, CBR, bez B-snímků).
  Když pomůže, zapamatuje se (`liveCompat` v nastavení; jde i ručně: Živě ->
  Jak vysílat). Playlist nejde přečíst vůbec: s potvrzením od Kine „nejde
  ověřit" (nic se nepřepíná), bez potvrzení po 90 s zamrzlý obraz.
- **Zahodit záznam** vždycky smaže: id záznamu appka zná už z „pořád
  vysílám" (Kine ho posílá s potvrzením od Cloudflare); bez id pošle okno
  vysílání (`since`-`until` + `clientNow` = hodiny počítače, server si okno
  posune na svůj čas) a Kine smaže záznamy z něj. Záznam, který
  Cloudflare ještě zakládá / uzavírá (odpověď `retry`), zkouší znovu po 10 s
  až 3 minuty („Mažu záznam…"); id, které u vstupu není, -> okno vysílání.
- **„Skončil jsem"** se při chybě sítě pošle znovu (3 pokusy), ať Kine po
  konci neukazuje vysílání jako živé.
- **Placení na Kine zatím neběží**: místo odkazu na Kine Plus štítek
  „Připravujeme" (`plusAvailable` od Kine je false).
- Testy: `tests/live.test.mjs` (kompatibilní režim, playlisty HLS, verdikt
  hlídání, přepnutí při zamrzlém obrazu a zapamatování, Zahodit podle okna
  a opakování, id nesedí -> okno, zveřejněný záznam = chyba),
  `tests/uploader.test.mjs` (co appka posílá při Zahodit), e2e: vysílání
  v kompatibilním režimu na místní RTMP server (klíčové snímky přesně po 2 s,
  30 snímků za sekundu, zvuk).

## Novinky 0.10.6

- **Na Kine živě?** (`live.ts`, `kineApi.ts`, `settings.ts`): Kine teď v odpovědi
  na „začal jsem / pořád vysílám" posílá, jestli je přenos na Kine opravdu
  živě (`live`) a co o vstupu řekl Cloudflare (`cloudflare`: lifecycle, běžící
  záznam vstupu, HLS). Záložka Live ukazuje dva řádky: „Diváci tě vidí"
  (appka si sama čte HLS) a „Na Kine jsi živě" / „Kine tě teď neukazuje" -
  dřív bylo vidět jen to první a na webu přitom „nikdo nevysílá". Změny se
  zapisují do deníku (O appce -> Kopírovat diagnostiku).
- Server Kine (stejné kolo) přenos potvrzuje i podle seznamu videí vstupu
  a HLS vstupu, a „pořád vysílám" vrátí přenos, který Kine stáhla, jakmile
  ho Cloudflare vidí.
- Testy: `tests/live.test.mjs` (stav „na Kine", zápis do deníku jen při
  změně, starší Kine bez `live`), e2e: oba řádky v záložce Live.

## Novinky 0.10.7

- **Zvuk hry a mikrofon v přehrávači** (`renderer/player.ts`): vpravo dole
  nad ovládáním videa (i přes celou obrazovku) jsou u klipů se samostatnými
  stopami tlačítka „Hra" a „Mikrofon" - kliknutím se ztlumí / zapnou hned
  v tom, co hraje (dřív šel zvuk vybrat jen v úpravách a v náhledu se nic
  neztlumilo). Úpravy převezmou, co je slyšet, a stejně klip uloží. Stopy
  přepíná Chromium (`enableBlinkFeatures: 'AudioVideoTracks'` u oken
  s přehrávačem - `main.ts`); bez toho aspoň „bez zvuku". Po vypnutí všech
  stop pustí Chromium tutéž stopu znovu až za 1-2 s (změřeno) - přehrávač
  proto po zapnutí skočí na stejné místo a zvuk je hned zpátky.
- Klipy s jednou stopou: „Odstranit zvuk" v úpravách ztlumí i náhled; po zavření
  úprav hraje náhled zase se zvukem (mimo úpravy tu volbu nic neukazuje).
- **Rychlost přehrávání**: tlačítko „1×" vedle (0,25× až 2×), i přes celou
  obrazovku, klávesy `<` a `>`; výchozí 1×, zůstává i pro další klipy.
  V úpravách náhled hraje rychlostí, se kterou se klip uloží.
- **Živě**: když kontrola obsahu přenos skryje z Živě, záložka Live to řekne
  (dřív „Na Kine jsi živě", i když ho ostatní neviděli).
- Testy: e2e `playerTracksOk` (klip se třemi stopami 440 / 1000 Hz - měří se,
  co video opravdu hraje), `playerSpeedOk`, `playerMuteOk` (klip s jednou
  stopou: „Odstranit zvuk" ztlumí náhled, po zavření úprav zase hraje); `tests/live.test.mjs`
  a `tests/uploader.test.mjs` (skrytý přenos).

## Novinky 0.10.8

- **Vlastní ovládání přehrávače** (`renderer/player.ts`): místo vestavěného
  ovládání Chromia lišta dole přes obraz - posuvník (načtené světleji,
  momenty nahrávky žlutě, při najetí čas) a pod ním jedna řada: přehrát /
  pozastavit, hlasitost (posuvník se vysune u reproduktoru), čas, vpravo
  „Hra" a „Mikrofon" (jen klipy se samostatnými stopami), rychlost a celá
  obrazovka. Všechno u posuvníku, nic dalšího na ploše videa; stejné i přes
  celou obrazovku. Pryč je nabídka ⋮ se „zvukovou stopou" (Chromium ji
  přidávalo ke klipům s víc stopami). Klik do obrazu přehraje / pozastaví,
  dvojklik dá celou obrazovku. Při přehrávání se lišta po 2,5 s bez pohybu
  myši schová (i kurzor), při pauze zůstává. Klávesy beze změny (mezerník / K,
  šipky, M, F, < >).
- **Nastavení přeuspořádané**: záložka Záznam má jen to, co se týká
  nahrávání (zkratky, kvalita, zvuk, výkon, úložiště); vzhled, obecné
  (jazyk, start s Windows, oznámení, co po spuštění) a O appce jsou v nové
  záložce **Appka** (místo O appce v postranním panelu - počet položek
  zůstal). Staré cíle (`about`, `settings:look`, `settings:general` -
  upozornění, odkazy `kine://`) vedou na nové místo (`resolveTarget`).
- Testy: e2e `playerControlsOk` (žádné vestavěné ovládání, lišta s posuvníkem
  a jednou řadou tlačítek, přehrát / pozastavit, posun kliknutím, ztlumení),
  `playerFullscreenOk` přes tlačítko v liště, `settingsSectionsOk` (Záznam
  pět oddílů, Appka vzhled / obecné / o appce, staré cíle).

## Novinky 0.43.2

- **Druhý monitor ve hře úsporně:** v deníku hráče přímé nahrávání naběhlo (200 -> 180 FPS) a po zapnutí druhého
  obrazu spadlo na 160. Snímá a kóduje ho procesor (VP9): v testu 30 fps = 94 % jádra pro snímací stránku,
  10 fps = 51 %, bez něj celá appka 11 %. Ve hře proto 10 fps (`pipGameFps`: úsporný 5, výkon 30).
- Přímé nahrávání na Intelu zkouší nejdřív pevný obvod kodéru (`-low_power 1`), pak dnešní způsob (`nativeModes`).
- Deník: `zátěž ve hře` - procenta jádra po částech appky (15 s, minuta, pak po 10 minutách).
- **AI sestřih pod dohledem** (`shared/aiDirector.ts`): zvukový efekt zůstane jen na změřené ráně, u efektu nebo přechodu
  (ne přes řeč, nejvýš jeden za 6 s), emoji jen v Meme / TikToku nebo na přání, nejlepší chvíle dostane rampu (s řečí
  jen přiblížení), hluché místo zrychlí. Přechody `whip`, `punch` (oba střihy v pohybu, `AiLook.outro`) a `light`.
  Hudba se ztiší pod každou řečí, střihy mají měkké kraje zvuku, vyrobené zvuky dozvuk a svist jede zleva doprava.
- **Vzhled:** přepínače, kolečka, fajfky a posuvníky vlastní (`--brand-ink` = čitelná barva na barvě appky), dlouhé
  texty na první větu + „Více“ (`renderer/moreText.ts`), ukázka stylu po najetí (`renderer/styleDemo.ts`).
- **Před / po** (`renderer/compare.ts`) v úpravě klipu i ve střižně AI: původní obraz v plátně přes video s filtrem, jezdec.
  Oprava: vrstva tmavých okrajů (`GradePreview.vignette`) se po otevření klipu nevracela do obrazu a nebyla v náhledu vidět.
- **Čekání na AI** (`renderer/workDots.ts`, `.beam`): tečky podle fáze (poslouchá / vybírá / vyrábí) a světlo kolem rámečku;
  u hlasových povelů záře podle mikrofonu. Když běží hra a okno není vepředu, animace stojí (`html[data-away]`).
- **Co je nového** (`shared/news.ts`) je první věc v O appce - tam vede oznámení po aktualizaci. Doplnit s každou verzí.
- Vydání jde do jiného repozitáře než je kód (`RELEASE_REPO` + `RELEASE_TOKEN`), viz JAK-VYDAT.md, Soukromý zdroják.

## Novinky 0.43.1

- **Oprava přímého nahrávání obrazu:** `gfxcapture` neměl určený monitor a zkouška vždycky skončila na „No capture
  source specified“, takže 0.42.0 a 0.43.0 nahrávaly přes Chromium i na notebooku (hráč: 195 -> 155 FPS). Číslo
  hlavního monitoru v pořadí Windows teď hlásí pomocník (`KineHelper.cs` `PrimaryMonitor`, řádek `mon`).
- Když neprojde zmenšení přímo při snímání, zkusí se videoprocesor Intelu (`vpp_qsv`). Neúspěšná zkouška se už
  neukládá (dřív platila do další verze appky) a v deníku je celá chyba.

## Novinky 0.43.0

- **Styl Filmové hlášky** (`shared/aiWords.ts`, `story`): celé hlášky z řeči klipů, slova naskakují podle toho, jak
  je člověk říká, mezi nimi krátké záběry s údery na skutečné rány, filmové pruhy, nejsilnější chvíle na konec.
  Hudba se pod hláškou plynule ztiší na třetinu a hlas je naplno (`finalMixArgs`, `voice`).
- **Styl Velká slova** (`words`): klidné záběry a přes ně slova přes celý obraz, každé na dobu hudby (nejrychleji
  jedno za 0,3 s, bez hudby po půl vteřině). Slova píše hráč (`settings.aiWords`), jinak je navrhne AI (`text`
  u střihů), jinak se vezmou z řeči. Po změně hudby se přerovnají (`rebeatWords`).
- Slova jsou pole `words` u střihu: na ose jdou posouvat a mazat po jednom, text se opravuje v efektech střihu.
  Ve střihu se slovy nejsou obyčejné titulky (byly by tam dvakrát).
- Server Kine nové styly nezná, a nemusí: dostane `auto` a pravidla stylu v zadání (`styleBrief`).
- Výběr stylu je vidět i bez AI (Auto, Montáž, Filmové hlášky, Velká slova) - ty umí appka sama.

## Novinky 0.42.0

- **Přímé nahrávání obrazu** (`shared/nativeVideo.ts`, `main/nativeVideo.ts`): na notebooku se dvěma grafikami
  (obrazovku kreslí Intel) nahrává obraz samostatný ffmpeg 9.1 (`gfxcapture` -> Quick Sync), ne Chromium.
  Změřeno s hráčem (i7-14650HX + RTX 5070, 1440p, Cyberpunk 2077): bez nahrávání 176-179 FPS, tahle cesta 176
  (nejhorší 1 % 148), Chromium 139 (46) a při 30 fps 135, takže tam snížení snímků nepomáhá. Na stolním Radeonu
  vyšel ffmpeg hůř než Chromium, proto `auto` přímou cestu zkouší jen u Intelu s další grafikou a jen když na
  Intelu visí obrazovka (`displayProbe`). Zkouška běží jednou na verzi appky a výsledek se uloží.
  - Jen ve hře (na stojící ploše Windows nové snímky neposílají) a jen hlavní monitor; vysílání, okno aplikace,
    jiný monitor a kamera v obraze jedou dál přes Chromium. Přepíná `syncVideoEngine` každé 3 s novým startem
    zásobníku, nikdy během nahrávání zápasu.
  - Obraz a zvuk hry jsou dvě řady kousků; srovnají se podle času prvního snímku, který ffmpeg vypíše.
    Při klipu se nové nahrávání rozjede dřív, než staré skončí. Pád: hned zpátky na Chromium, po druhém
    se do vypnutí appky nezkouší.
  - `kine-recorder.exe` stahuje `scripts/recorder.mjs` při sestavení na Windows (pevná verze, otisk) - instalátor
    je asi o 40 MB větší. **Na Windows neověřeno v celé appce**, jen samotný příkaz v testu 9.
- **Sestřih pro YouTube** (`aiYoutube.ts`): zadání pro AI podle toho, co drží diváky, a počítač dohlédne na ukázku
  na začátku, konec bez hluchého místa, pohyb v dlouhých záběrech a kapitoly v popisu.
- **Co nahrávat** (`recordMode`): jen klipy, nebo i celá hra sama od začátku do konce. V průvodci i v nastavení;
  průvodce nově nabízí i druhý monitor.
- **Ochrana kódu:** do instalátoru se omylem balila čitelná složka `dist/esm` - ve vydání se už nevytváří. Hlavní proces
  se zamotává jako stránky a zkušební kód (`testDriver.ts`) ve vydání není.
- Testy: `nativeVideo`, `aiYoutube`; e2e s `KINE_TEST_NATIVE_VIDEO=1`; e2e nad sestavením pro vydání `KINE_KEEP_TEST=1`.

## Novinky 0.41.1

- **Přehrávání ve střižně AI sestřihu**: místo tlačítka "Přehrát celý sestřih" je kulaté přehrát / pozastavit,
  předchozí / další střih a čas. Pozastavení nechá obraz i ukazatel na místě a pokračuje se odtud (dřív se
  vracelo tam, kam se naposledy kliklo). Klik do obrazu a mezerník dělají totéž.
- Test: e2e `transportOk`.

## Novinky 0.41.0

- **Krátká videa z dlouhého** (`aiShorts.ts`): v AI sestřihu volba "Několik shorts". Z klipu nebo záznamu
  se vybere několik částí a z každé vznikne samostatné video 9:16 (celý obraz s rozmazanými okraji, nebo
  výřez prostředku). Funguje s Kine AI, vlastní AI i bez AI.
- **Nápisy z obrazu** (`screenText.ts`, `screenWorker.ts`): hra, která události sama nehlásí, je většinou napíše
  do obrazu (vyřazení, vítězství, gól, birdie...). Při AI sestřihu se čtou z klipu přímo v počítači - vlastní
  proces, nejvýš 90 s na klip, výsledek se uloží ke klipu (`Clip.screen`). Ve hře to neběží. Po dvou chybách se
  čtení do restartu vypne a sestřih jede dál bez něj. Rozpoznávání: Tesseract (`tesseract.js-core`, Apache-2.0)
  a anglická data (`@tesseract.js-data/eng`), asi 7 MB, přibalené v `dist/ocr`.
  Automatické klipy při hraní dál spouští jen hry, které události hlásí samy.
- **AI se učí styl** (`aiTaste.ts`): po vyrobení videa se porovná návrh s tím, co z něj hráč udělal (délka střihů,
  ponechané a smazané efekty, vzhled). Od druhého videa to dostává AI v zadání. Jen v nastavení
  v počítači; jde vypnout a zapomenout.
- **Barvy a pohyb kamery** (`grade.ts`, `gradePanel.ts`): deset posuvníků a klíčové snímky přiblížení, v úpravách klipu
  i u každého střihu v AI sestřihu. Náhled je přibližný (SVG filtr), výsledek počítá ffmpeg.
- **Skrýt místo v obraze** (rozmazat, kostičky, černě), **ubrat šum**, **srovnat hlasitost**, **Zpět / Znovu**
  (Ctrl+Z / Ctrl+Y) v úpravách klipu, **ruční střih** více klipů bez návrhu AI.
- **Náhled hry stojí**, když během hraní není okno Clipperu aktivní; po kliknutí do okna zase běží.
- **Oprava:** pole hledání (GIFy) mělo bílé písmo na bílém pozadí. Pravidlo pro pole teď platí pro všechna
  textová pole, ne jen pro vyjmenované typy.
- Testy: `screenText`, `aiTaste`, `aiShorts`, `grade`; e2e `gradeOk`, `searchFieldOk`, `screenReadOk`, `shortsOk`.

## Novinky 0.40.0

- **AI sestřih ví, co se ve hře stalo** (`aiEvents.ts`): CS2, Dota 2, LoL, Rocket League a Minecraft hlásí
  zabití, góly a zákroky samy. Dřív z nich byl jen název automatického klipu; teď se časy uloží ke každému
  klipu i nahrávce zápasu (`Clip.events`), přichytí se na výstřel ve zvuku a dostane je Kine AI, vlastní AI,
  montáž i plán bez AI. Z nahrávky zápasu tak jde udělat sestřih zabití bez hádání z obrazu.
  Platí pro nové klipy a jen se zapnutými automatickými klipy (ve výchozím nastavení jsou).
- **Hry ze všech obchodů** (`gamePaths.ts`): pomocník hlásí celou cestu programu v popředí a hra se
  pozná podle složky - Steam, Epic (popisy v ProgramData), GOG (`goggame-*.info`), Xbox, EA, Ubisoft,
  Riot, Rockstar, Amazon, itch.io, Heroic; mimo obchody podle enginu (Unity, Unreal). Platí i v okně a se správným
  názvem. Seznam v `gamesParse.ts` má dál přednost. Nástroje ze Steamu a spouštěče se vynechají.
- **Méně práce pro procesor:** kamera zvlášť se kóduje v H.264 na grafice, když to umí (dřív vždy VP9 na
  procesoru; 720p30 VP9 zabralo na testovacím stroji asi půl jádra). Soubor je pak `.camera.mp4`.
  Obraz v obraze zůstává ve VP9 - jeho zdroj mění rozměry za běhu.
- **Mimo okno hry déle než 20 s** (prohlížeč, Discord) se snímá nejvýš 30 fps, po návratu hned naplno.
  Neplatí při nahrávání zápasu a vysílání; vypíná se stejnou volbou jako úspora mimo hru.

## Novinky 0.39.0

- **Rozpracované střihy** (`aiDrafts.ts`, userData/ai-drafts): ukládají se samy při úpravách i při zavření okna,
  může jich být víc (nejvýš 40) a otevírají se z lišty klipů nebo z okna AI sestřihu. Dřív byl jen jeden
  a vrátil se, jen když hráč vybral přesně tytéž klipy. Ukládá se i rozpracovaná úprava hotového videa.
- **Nestříhá se do řeči** (`aiSpeech.ts`): kraje střihů od AI se srovnají podle přepisu - nechá se domluvit
  (nejvýš 5 s), nebo se skončí před další větou. Nedůležitou řeč může AI označit ("loose") a tam se
  střihnout smí. Do rytmu hudby se vybírají doby, které nikoho neutnou. Na časové ose je vidět, kde se mluví.
- **Montáž jen na přání:** v jiném stylu se montážní efekty z plánu vyhodí (`calmEffects`).

## Novinky 0.38.0

(0.37.2 se nikdy nevydala - její mřížka klipů uměla ukázat starý stav; všechno je tady opravené.)

- **Přepnutí Jednoduchý/Pro bez překreslení okna.** Mění se jen `data-ui` na dokumentu; řádky a karty
  přejedou na nová místa (`flip.ts`), nové se vynoří. Knihovna s 520 klipy: zablokování okna po kliknutí
  229-363 ms -> 21-46 ms.
- **Střižna AI sestřihu** (`aiTimeline.ts`, `aiEditDialog.ts`): po návrhu časová osa se střihy, efekty a
  dobami hudby; přidat, posunout, smazat, rozdělit (S), zkrátit tažením, Zpět / Znovu, nebo napsat AI,
  co změnit. Náhled hraje efekty i zvuky.
- **Nové efekty** (`aiEffects.ts`): údery na přesný okamžik (přiblížení, záblesk, otřes, rozpad barev, velký
  úder), rampa rychlosti, pohybové rozmazání, filmové pruhy, tep v rytmu, výřez detailu, vložený obrázek /
  video, velký titulek, vzhledy teal a neon.
- **Styl Montáž** (`aiMontage.ts`): herní edit na hudbu. Funguje i bez AI - momenty jsou špičky zvuku krát
  pohyb v obraze, střihy sedí na doby a nejlepší moment na drop.
- **"Tohle mi chybí"**: AI řekne, co by pomohlo (hudba, obrázek, video); hráč ho dodá, nebo ho nechá vytvořit.
- **Titulky:** AI opraví špatně slyšené řádky (jen v sestřihu), animace vyskočení / po slovech.
- **Zvuky** riser, glitch, bass, buzzer a scratch jsou udělané znovu.
- **Úprava klipu:** karta Efekty (vzhled, najetí, pruhy, rozmazání, údery v místě ukazatele) s náhledem;
  Zvuk, Překryvy a rychlost jsou i v Jednoduchém režimu.
- Kine AI navrhuje nové efekty až s webem 0181 (`lib/kineAi.ts`); se starším webem appka funguje jako dřív.

## Novinky 0.37.1

- **Přepínání Jednoduchý/Pro už se neseká.** Po kliknutí na režim se okno překreslilo dvakrát hned po
  sobě (jednou s animací, podruhé když se nastavení vrátilo z hlavního procesu) a druhé překreslení
  animaci uťalo - vypadalo to, jako by se celá stránka načítala znovu. Dvě opravy: vlastní "ozvěna"
  nastavení, která nic nemění, se teď přeskočí (`onSettings`), a hlavně překreslení z pozadí (stav,
  klipy, nastavení) počká, dokud animace najetí nedoběhne (`animatingUntil` ve `scheduleRender`), místo
  aby ji přerušilo. Animace přepnutí režimu i oddílů je teď plynulá. Ověřeno celým e2e proti zamotané verzi.

## Novinky 0.37.0

- **Plynulé přepínání Jednoduchý / Pro a vůbec.** Když se změní pohled (záložka, oddíl nastavení,
  Jednoduchý/Pro), obsah jemně najede zdola místo "bum, a je tam"; oddílové chipy naběhnou popořadě
  a levý panel při změně režimu taky. Řídí to `render()` (klíč pohledu `viewKey` - na překreslení
  z pozadí se nic neanimuje), styly `.view-enter` / `chip-in` v style.css. Dialogy a okna najížděla
  už dřív. Omezené animace v systému nebo Klidný režim = bez pohybu.
- **Uložení rozdělaného AI sestřihu (jako rozečtený chat).** Když u AI sestřihu dojde kredit Kine AI
  (nebo se okno zavře), výběr klipů i navržený plán se uloží do nastavení (`aiDraft` v settings.json).
  Při dalším otevření AI na ty samé klipy se návrh vrátí hned - bez nového dotazu na AI (žádné další
  utrácení kreditu) - s páskou "Navázal jsem na tvůj uložený návrh" a tlačítkem Začít znovu. Po
  vyrobení videa se uložený návrh zahodí. Hláška při vyčerpaném kreditu teď říká, že výběr je uložený.
- **Zašifrování (obfuskace) částí appky.** Při sestavení pro vydání (`KINE_RELEASE=1`) se renderer
  stránky, které jsou vidět přes Vývojářské nástroje (settings/review/toast/capture), navíc zamotají
  (javascript-obfuscator): nečitelné názvy, schované řetězce. Mění se jen tyhle JS soubory UVNITŘ
  appky (asar), ne instalátor ani `.exe`, takže na blokování stahování (SmartScreen kouká na `.exe`)
  by to nemělo mít vliv. Ochrana placených věcí to není (o tom rozhoduje server Kine) - jen se v kódu
  mnohem hůř vyzná a hůř se krade. Nastavení je schválně mírné (bez controlFlowFlattening, deadCode,
  selfDefending, debugProtection ani kódování řetězců - ty bývají pomalé a nejčastěji dráždí antiviry).
  Vypnout jde `KINE_OBFUSCATE=0`. Ověřeno celým e2e proti zamotané verzi.

## Novinky 0.36.2

- **Mazání nadobro se drží.** "Podrž pro smazání" v koši a "Podrž pro vysypání koše" (i v Úložišti, kde se koš
  dřív vysypal na jedno kliknutí). `ui.ts` `holdButton`; po dobu držení se okno nepřekresluje (`whileHolding`).
- **Tlačítko = průběh.** Uložit klip, uložení v editoru (procenta přímo v tlačítku) a Nahrát na kartě klipu.
- **Pohyby:** karty editoru, Jednoduchý / Pro a volby Vzhledu kloužou (`glide`, `glideRebuilt`), zaškrtávátka v
  nastavení jsou přepínače, nabídka rychlosti vyroste z tlačítka. Omezené animace v systému = bez pohybu.

## Novinky 0.36.1

- **Ukazatel Discordu v Nastavení -> Zvuk.** Od 0.35.9 jde hlasový chat vlastní stopou, takže ho měřák zvuku
  hry neukazoval a nešlo ověřit, že se nahrává. Nový řádek "Discord / chat" měří přesně to, co jde do
  záznamu (`ChatMix.tap`), a věta pod ním řekne stav: neběží / nikdo nemluví / je slyšet / je ve zvuku hry.
- Věta u zvuku hry už při nahrávání chatu zvlášť netvrdí, že zařízení "běžným způsobem nešlo otevřít".

## Novinky 0.36.0

- **Discord zase v klipech.** Od 0.35.9 zvuk hry proces chatu vynechává a chat jde vlastní stopou. Pomocník
  ale po startu hlásí "nic" a hned nato "chat jede"; druhé hlášení přišlo dřív, než ho okno snímání
  poslouchalo, a zvuk chatu se celou dobu zahazoval (`capture.ts` `requestChatHelper`: poslouchá se hned).
  Když chat zvlášť nejde vůbec, snímání se rozjede znovu a chat zůstane ve zvuku hry (`dropChatSplit`).
  Zvuk hry vynechá proces chatu jen tehdy, když chat hraje do výchozího výstupu (`SplitPid` v
  `KineLoopback.cs`) - s virtuálními mixéry by byl jinak dvakrát.
  Test: falešný pomocník se na Linuxu od 0.35.9 vůbec nepouštěl (podmínka `platform !== 'linux'`), takže
  `chatAudioClip` / `chatTrackSeparate` vycházely false a nikdo je nehlídal. Teď jsou povinné.
- **Nový editor klipu.** Přes celé okno: vlevo velké video, vpravo nástroje a uložení, dole časová osa s
  políčky videa a řádkem pro každou stopu zvuku (křivka, vypnutí, vlastní hlasitost 0-200 %; dvojklik na
  posuvník = 100 %). Pod 900 px šířky se skládá pod sebe. Křivky počítá `clips:peaks` (do 15 min).
- **Hlasitost jednotlivých stop** (`trackGains` -> `trimAudioPlan`): výsledek se míchá ze samostatných stop,
  takže upravený klip má pak jen jednu společnou stopu. Náhled hlasitost stop nepřehrává, jen vypnutí.

## Novinky 0.35.9

(Verze 0.35.8 vyšla jen s novým číslem - soubory opravy se nahrály do kořene repa místo do složek,
takže v ní oprava okénka nebyla. Je až tady.)

- **Okénko aktualizace nezmizí hned.** Hráč: vlastní okénko se ukáže "na půl chvilky" a pak je vidět
  okno instalátoru. Okénko se zavíralo, jakmile našlo soubor s výsledkem instalátoru - ten ale zůstává
  z minulé aktualizace, takže ho našlo okamžitě. Teď se počítá jen výsledek novější než start okénka.
  Projeví se až při aktualizaci Z téhle verze na další.
- **Hlasový chat zvlášť, ať hraje kamkoli** (dřív jen když Discord hrál do jiného výstupu než hra).
  Pomocník (KineLoopback.cs) bere zvuk přímo z procesu chatu ("process loopback", Windows 10 2004+)
  a zvuk hry jako "všechno kromě procesu chatu" (`KINE_LOOPBACK_SPLIT`). Zkušební skript u hráče
  (Windows 11): obojí se otevřelo a nahrálo 12 s. Když to Windows neumí, zůstává starý způsob.
  Zvuk hry jde při zapnutém chatu vždy přes pomocníka (stopa z Chromia je celý výstup i s chatem).
  **V appce na Windows neověřeno** - jen zkušebním skriptem a překladem.
- **Linux: zvuk hry / plochy se nahrává.** Hlášení (CachyOS / Arch, KDE, AppImage): "Record game sound"
  bylo šedé s nápisem "Windows only" a zvuk plochy v klipu nebyl. Chromium na Linuxu zvuk počítače
  nedá; teď ho bere pomocník v Node appky (`LINUX_HELPER`, audioLoopback.ts): `parec` z monitoru
  výchozího výstupu (PulseAudio i pipewire-pulse), jinak `pw-record`, a posílá ho stejným protokolem
  jako pomocník pro Windows. Ověřeno tady se skutečným PulseAudiem (tón z prázdného výstupu došel až
  do záznamu, celý průchod appkou prošel); na CachyOS / PipeWire neověřeno. Hlasový chat zvlášť je
  dál jen na Windows.

## Novinky 0.35.7

**Jiný způsob nahrávání se nedělá - změřeno šesti testy s hráčem** (Radeon RX 7900, 1440p, hra ~125 FPS):
samotné snímání obrazovky 60x za vteřinu (ffmpeg `ddagrab` bez kódování) hru nestojí nic; Kine při
60 fps bere ~10 FPS, při 30 fps nic; ffmpeg 9.1 `ddagrab` -> `vpp_amf` -> `h264_amf` (obraz celou dobu
v grafice) shodil hru na ~63 FPS, oklika přes paměť (`hwdownload`) na ~41; snímání přes ovladač AMD
(`vsrc_amf`) při puštěné hře nevytvořilo kodér a spadlo. Přibalený ffmpeg 6.1 navíc `h264_amf`
z `ddagrab` vůbec nepustí ("bgra is not supported by AMF"). Závěr: současná cesta přes Chromium je
z vyzkoušených zdaleka nejšetrnější; cena je za každý ZAKÓDOVANÝ snímek. (Dřívější poznámka u 0.35.5,
že zkouška mimo Chromium dala 114-116, neplatí - kodér v ní vůbec neběžel.)

- **Mimo hru úsporně** (nové nastavení, zapnuté): když neběží hra, zásobník nahrává nejvýš 30 fps
  a naplno přepne, jakmile hra začne (i při vysílání a nahrávání celého zápasu). Bez restartu
  zásobníku - snímací stránka jen změní strop snímků (`applyConstraints`). main `syncCaptureFps`,
  povel `fps`. **Na Windows neověřeno**, jestli Chromium strop za běhu opravdu sníží práci kodéru.

- **Zvuk hry mlčí -> sám se vezme přímo z Windows.** Hlášení od hráče (Windows 10, headset s vlastním
  ovladačem a virtuálním zařízením): mikrofon v klipu je, hra ne. Pomocník (WASAPI loopback) se dřív
  pouštěl jen při chybě; tady Chromium zařízení otevře bez chyby a dává ticho. Teď: 20 s ticha při
  hře -> snímání se jednou rozjede znovu se zvukem přes pomocníka (`preferNativeLoopback`), a teprve
  když mlčí i ten, přijde upozornění. Ruční cesta stejného účinku: Zvuk -> "Odkud brát zvuk hry" ->
  vybrat sluchátka ve skupině Výstupy. **Na jeho počítači neověřeno** (bez diagnostiky).

- **Režimy výkonu něco dělají:** hráč správně namítl, že přepínání nic nemění (měnily jen, jak často
  se appka na co ptá). Úsporný režim teď nahrává nejvýš 30 fps i ve hře (kromě vysílání).
- **Paměť:** web Kine v okně (stovky MB) se zahodí minutu po startu hry nebo po pěti minutách na
  jiné záložce a vznikne znovu, až se na záložku Kine hráč vrátí (`planKineViewDrop`).
  Hráč hlásil 1372 MB; kolik to ubere, není změřeno.

## Novinky 0.35.6

Podle prvního AI sestřihu, který hráč poslal (2 min, 1080p):

- **Barvy titulků podle lidí přes celý sestřih.** Hlasy se rozpoznávají u každého klipu zvlášť,
  takže "Hlas 1" byl v každém klipu někdo jiný a barvy skákaly. Před sestřihem se teď hlasy klipů
  spárují podle otisků (`unifyVoiceColors`, shared/subtitles.ts) a stejný člověk má jednu barvu.
  Kdo zrovna mluví, se tím nezpřesní - jen přestane barva měnit majitele mezi klipy.
- **Zvukové efekty nejdou na smích.** `snapFxToEvents` přichytával zvuk až 2,5 s na začátek smíchu
  nebo křiku - ten ale přichází až po události, takže zvuk hrál pozdě. Teď: na výstřel / výbuch
  přesně, u reakce 0,4 s před ni (jen když ho AI dala až do reakce), jinak zůstane, kde ho AI dala.
- **Popisy zvuků věcně:** "smích", "křik", "nesrozumitelné hlasy" (dřív "smích až k slzám",
  "hádka slepic"…).
- Web 0174: zadání pro AI - zvuk na událost, ne na reakci; aspoň jeden obrazový efekt na 20-30 s.
- **Upravit s AI** u hotového plánu (před vytvořením videa i po něm přes "Upravit a vytvořit znovu"):
  hráč napíše, co změnit, AI dostane současné střihy (`aiReviseBrief`, shared/aiEdit.ts) a vrátí
  stejný plán s tou změnou. Jde to cestou přání hráče, takže bez změny serveru a i s vlastní AI.
  Přehrání celého sestřihu před renderem tu bylo už dřív - tlačítko je teď výraznější.

## Novinky 0.35.5

**Kolik nahrávání bere hře - změřeno s hráčem** (grafika AMD, monitor 1440p, kóduje grafika):
bez appky ~122 FPS, s nahráváním 60 fps ~112 (stejně při 1080p i 1440p - zmenšování obrazu to
není), při 30 fps ~119. Zkouška mimo Chromium (ffmpeg `ddagrab` + `h264_amf`, obraz celou dobu
v grafice) dala 114-116, tedy skoro totéž. Závěr: cena je za každý nasnímaný snímek a jiný způsob
snímání by ji nezměnil - přestavba jádra nahrávání se nedělá. Chromium navíc způsob snímání
přepnout nedovolí (přepínače zmizely).

- Nová volba **45 fps** (mezi 30 a 60) a u kvality věta, že 60 fps bere asi třikrát víc než 30.
- Kráječ hlasového chatu se pouští až s prvními daty. Když chat hraje do výchozího výstupu, nic
  nepřijde a ffmpeg s prázdným vstupem končil chybou při každém klipu.
- Hra ze Steamu se po přepnutí do jiného okna nepřipíše cizímu programu (v deníku pak byla
  "hra (cizí program)" a oznámení o hře chodilo znovu).
- Tlačítka pod stavem v levém panelu se zalomí pod sebe, když se vedle sebe nevejdou.

## Novinky 0.35.4

**Okénko aktualizace - třetí pokus, tentokrát s nalezeným rozdílem.** V 0.34.1 i 0.35.2 se neukázalo.
Okénko se spouštělo jako `detached` proces; na Windows to znamená proces úplně bez konzole a
PowerShell se v něm zřejmě vůbec nerozjede. Pomocník na klávesy, který `detached` nemá, běží - proto
se teď okénko spouští stejně jako on. Navíc si skript píše vlastní deník (`update-splash/splash.log`:
start / shown / error) a appka ho po startu přepíše do svého deníku ("okénko aktualizace (minule)"),
takže příště bude vidět, co se stalo. Instalátor dál běží se svým oknem - neúspěch nic nerozbije.
**Na Windows neověřeno.**

Z deníku hráče: na notebooku na baterii video pokaždé kódoval procesor ("hardwarový kodér není"),
ze sítě grafika. Příčina zatím neznámá - neměněno.

## Novinky 0.35.3

**AI sestřih podle prvního skutečného klipu** (30 s herního klipu: 5 s tabulka, 14 s hra,
11 s čekání na ostatní, u toho se pořád mluví).

- **Údery ze zvuku byly k ničemu:** ve smíchané stopě našel rozbor 30 "úderů" za 30 s - každá
  slabika hovoru. Teď se hledají ve stopě hry, když ji klip má zvlášť (`decodeAudioMono(…, track)`),
  kraje klipu se nepočítají a hustý sled se zredukuje na výrazné, nebo na nic (`calmPeaks`).
  Na tom klipu: 30 -> 2. Slabé údery se AI říkají jen u klipu, kde je jich pár.
- **Kde stojí obraz** (`stillRanges`, `decodeGrayFrames`): z malých šedých snímků (64×36, 4/s) se
  pozná, kde se nic nehýbe. Na tom klipu přesně 1-5,5 s a 18,8-30,3 s. AI to dostane jako
  "picture still …" s pokynem takový úsek nechat jen kvůli tomu, co se v něm říká (web 0173 totéž).
  Rozbor 30 s klipu 1080p trvá tady ~5 s na dvou jádrech, běží s nízkou prioritou a jednou za klip.
- Poznatek: u takového klipu je obsah v hovoru, ne v obraze ani ve zvuku hry - kvalita střihu tu
  stojí hlavně na přepisu řeči.

## Novinky 0.35.2

**Okénko aktualizace v barvách appky - tentokrát jen navíc.** Instalátor běží vždy se svým oknem
(jistota). Vlastní okénko (`updateSplash.ts`: 560×230, vždy navrchu, uprostřed) se ukáže přes něj
a zakryje ho; když se neukáže, je vidět okno instalátoru a nic se nerozbije. Zavře se, když
instalátor zapíše výsledek (`installer-result.txt` - i při neúspěchu, ať jeho hláška nezůstane
schovaná), když se appka znovu spustí, nejpozději za 150 s. Možná příčina, proč se v 0.34.1
neukázalo: proces spuštěný skrytě může první zobrazení okna ignorovat - okno se proto ukáže,
schová a ukáže znovu. **Na Windows neověřeno**; neúspěch = vypadá to jako dřív.

## Novinky 0.35.1

**Aktualizace zpátky s oknem instalátoru.** Tichý instalátor s vlastním okénkem z 0.34.1 se na
Windows neosvědčil: okénko se neukázalo, chvíli nebylo nic vidět, hráč klikl na zástupce a Windows
hlásil "Problem with Shortcut" (soubory appky se zrovna vyměňovaly). Aktualizace teď běží zase
s oknem instalátoru ("Installing, please wait…"), které bylo spolehlivé. Appka při startu dál
zapisuje značku, aby se případné okénko ze starší verze zavřelo. Poučení: věc, která běží jen na
Windows a nejde tu spustit, nepouštět do vydání bez zkoušky na skutečném PC.

## Novinky 0.35.0

**AI sestřih: ostré snímky z okamžiků ve zvuku.** Kine AI dostávala jen snímky 384 px rozmístěné
rovnoměrně - pozná z nich scénu, ale ne detail, o který ve hře jde (skóre, killfeed, míček).
Descript o svém agentovi píše totéž: stejný záběr model ve 4K pochopí a ve 360p ne. Teď jde čtvrtina
rozpočtu snímků (nejvýš 16 z 64) na větší snímky (768 px) přesně z okamžiků, které počítač našel ve
zvuku (`aiMoments`) - 0,12 s za úderem, ať je vidět, co se stalo (`sharpFrameTimes`, `aiSharpFrames`,
`mergeFrames`). Nejsilnější údery napříč klipy, v klipu nejvýš 4 a aspoň 1,5 s od sebe. Zadání pro
AI říká, že větší snímky jsou z úderů a má se na ně dívat pozorně (web 0172 totéž). Platí pro
obyčejnou Kine AI, vlastní AI se snímky a pro klipy, které Kine AI Pro nezhlédla.
Ověřeno testy a skutečným ffmpeg (snímek 768 px ~40 kB); přínos pro střih neověřen.

## Novinky 0.34.2

**Kine AI Pro: když poskytovatel AI nestíhá, sestřih neskončí chybou.** Deník hráče (18. 12.):
krok "AI se dívá na video" dostal od serveru `ai-busy` (poskytovatel přetížený / došel limit klíče)
a po opakování `ai-timeout`; celý sestřih pak skončil hláškou "did not finish in time". Teď se
takový klip nechá bez zhlédnutí (`aiProSkipped`) a jede z přepisu, změřeného zvuku a snímků jako
u obyčejné Kine AI; po dvou nezhlédnutých klipech se Pro pro zbytek sestřihu už nezkouší (ať
hráč nečeká 4 minuty na každý klip). Hráč dostane okénko, kolik klipů Pro nezhlédla a proč.
Limit minut, přihlášení a zrušení dál sestřih ukončí. Neověřeno se skutečným serverem.

## Novinky 0.34.1

**Aktualizace s vlastním okénkem** (Windows). Šedé okno instalátoru "Installing, please wait…"
nahrazuje tmavé okénko v barvě appky: ikona, "Kine Clipper se aktualizuje", verze a běžící proužek.
Instalátor běží potichu (`quitAndInstall(true, true)`); okénko kreslí samostatný PowerShell
(WinForms, `src/main/updateSplash.ts`), protože appka se kvůli výměně souborů musí zavřít. Zavře
se, když se appka znovu spustí (soubor-značka), nejpozději za 150 s. Kde PowerShell okna kreslit
nesmí (omezený režim - Smart App Control), zůstává okno instalátoru jako dřív. Pojistky instalátoru
(build/installer.nsh: při zablokování zůstane stará verze, spustí se a řekne proč) platí i potichu.
**Na Windows neověřeno** - skript projde parserem, vzhled jsem neviděl.

**"Kine AI did not finish in time"** u velkých sestřihů (6 klipů, cíl 3 min): druhý pokus appka
posílá s `fast: true` a server (web 0171) pak - a u každého velkého zadání rovnou - přemýšlí méně.

## Novinky 0.34.0

**AI sestřih: přesné okamžiky ze zvuku** (první krok plánu "počítač najde momenty, AI jen vybírá").
AI čas neumí - vidí snímek za vteřinu nebo jen přepis, takže efekty dávala o 1-2 s vedle.

- `src/shared/aiMoments.ts`: ze zvuku klipu (mono 8 kHz přes `decodeAudioMono`) se najdou údery
  (výstřel, rána, výkřik, drop - hlasitost vyskočí proti posledním 0,3 s i proti běžné hlasitosti
  klipu; dávka ran do 0,35 s = jeden okamžik; síla 1-3) a tichá místa (aspoň 2,5 s).
- AI dostane u každého klipu řádek `audio` s přesnými časy (nejvýš 14 úderů, 4 tichá místa) a
  v zadání větu, co s nimi (efekty přesně na úder, ticho vynechat). Jde stejnou cestou jako
  přepis, takže ho dostane AI v počítači, vlastní AI i Kine AI (web 0170 přidává vysvětlení).
- Po plánu se časy zvuku, zastavení a efektů ve scéně přichytí na nejbližší úder
  (`snapFxToMoments`: do 0,6 s vždy, do 1,5 s jen výrazný) - po dosavadním přichycení na
  události z titulků (`snapFxToEvents`). Do deníku: kolik úderů se našlo a u kolika střihů se čas posunul.
- Ověřeno na umělém zvuku (testy: časy na ±0,03 s) a průchodem appkou. Na skutečných herních
  klipech neověřeno - prahy se doladí podle zkušební sady.

## Novinky 0.33.2

**Aktualizace v levém sloupci** vypadala jako cizí tlačítko (obecný styl tlačítka s rámečkem).
Teď je to malá kartička v barvě značky: ikona, "Aktualizace připravena" + číslo verze a tlačítko
**Aktualizovat**, které ji rovnou nainstaluje (dřív klik jen vedl do O appce). Při stahování
kartička ukazuje procenta a proužek průběhu.

## Novinky 0.33.1

**Kvalita zvuku v nastavení** (Nastavení → Nahrávání, pod datovým tokem videa; `audioQuality`):
Běžná 160 kb/s (jako dřív), Vysoká 256 kb/s (nový základ), Nejvyšší 320 kb/s. Řídí datový tok
zvuku hry při nahrávání (Opus v MediaRecorderu) i AAC při ukládání klipu, střihu, AI sestřihu a
míchání hudby (`editPlan.setAudioRates`, `settingsSchema.audioRates`). Důvod: hudba v klipech zněla
hůř než na YouTube - zvuk prochází 3-4 ztrátovými kompresemi (zásobník, klip, střih, Cloudflare).
Poslední kompresi (Cloudflare Stream po nahrání na Kine) appka neovlivní.

## Novinky 0.33.0

F9 ve hrách spuštěných jako správce, průvodce, složka na každý klip, přechody jako ve střižně.

**Zkratky ve hrách spuštěných jako správce (hlavní věc).** Deník hráče ukázal: F9 je zaregistrované a
funguje všude, jen ne v CS2 - a když se appka pustila jako správce, šlo i tam (jenže pak nenaběhlo
snímání). Příčina: Windows nepředá stisky kláves z okna s právy správce programu bez nich (UIPI) -
neprojde systémová zkratka ani GetAsyncKeyState pomocníka. Řešení bez nastavování jinde:

- `src/helper/KineHotkeys.cs` - malý hlídač, který běží jako správce a hlásí appce jen „zkratka číslo
  N“. Schválně hloupý: nic nespouští ani nečte, samotná písmena / čísla / mezeru bez Ctrl/Alt/Win
  odmítne (nejde z něj udělat odposlech psaní), nejvýš 12 zkratek.
- `src/main/elevatedHotkeys.ts` - po jednom potvrzení Windows (UAC) PowerShell jako správce hlídače
  přeloží do `Program Files\Kine Hotkeys` (tam ho bez práv správce nikdo nepřepíše) a založí
  naplánovanou úlohu `KineHotkeys-<appka>` bez spouštěče s nejvyššími právy. Appka ji pak jen spouští
  (`schtasks /run`, bez dalšího potvrzování) a hlídač se jí ozve pojmenovanou rourou
  `kine-hotkeys-…` (roura patří appce; hlídač ji otevírá s SECURITY_IDENTIFICATION). Když appka
  skončí, skončí i on.
- Po odinstalování úloha zůstane, ale nic nespouští; nová instalace ji najde a jede bez potvrzování.
- `HotkeyDeduper` umí tři motory (systémová, pomocník, hlídač) - jeden stisk = jedna akce.
- Zapíná se v průvodci (krok Zkratka) a v Nastavení → Zkratky; stávajícím hráčům se to jednou nabídne.
- **Neověřeno na Windows** (tady nejde spustit UAC ani Plánovač úloh). Ověřeno: C# se přeloží jako
  v Add-Type (C# 5, bez System.Core, bez varování), řeč hlídače (tests/elevatedHotkeys.test.mjs),
  skripty PowerShellu projdou parserem.

**„Nenahrává se - žádná hra neběží“** se ukazovalo i tehdy, když snímání spadlo chybou nebo se teprve
rozjíždělo. Teď se řekne pravda (chyba snímání / rozjíždí se).

**Průvodce:** výběr Jednoduchý / Pro (krok Zkratka) a rychlá kontrola, která proběhne sama (krok
Nahrávání): zkratka, snímání, zvuk hry, místo na disku, mikrofon, kamera.

**Složka na každý klip** (`clipFolders`, základ zapnuto): klip, kamera zvlášť i druhá obrazovka leží
ve složce pojmenované po klipu. Staré klipy zůstávají. Koš: do koše jde i druhá obrazovka (dřív
zůstávala ležet), prázdná složka se uklidí, vrácení z koše ji obnoví.

**AI sestřih - přechody jako ve střižně:** prolínačka, přes černou, stírání, odsunutí, kruh, zoom,
rozmazání, pixely (ffmpeg `xfade` + `acrossfade` při spojování - `mergePlan`, vstupy dorovnané na
celé snímky), glitch (na začátku střihu) a černá obrazovka s nápisem před střihem (`card`). AI jen
řekne kde; vyrábí je Clipper. Stejný seznam je na webu (Kine AI, web 0168).

**Zatím ne:** Discord a hra na oddělených stopách ze stejných sluchátek (potřebuje nahrávání po
procesech ve Windows - bez zkoušky na Windows by ohrozilo zvuk hry, jde zvlášť).

## Novinky 0.32.0

- **AI sestřih: zadání hráče je hlavní vstup** (`aiPrompt`; stejně Kine AI na serveru, web 0167): přání
  hráče je první věc, kterou AI čte, a na konci se připomene („zkontroluj plán proti každému bodu");
  má přednost před stylem i vkusem AI. Nová pravidla: stříhat jako člověk (efekt jen s důvodem v záběru),
  nebrat každý klip jako vlastní short, text na obraze nejvýš jednou dvakrát za video, emoji jen na přání
  nebo ve stylu meme, zvukový efekt jen na událost, kterou jde ukázat, a nejvýš asi jeden za 8 s.
- Titulky v AI sestřihu jdou vypnout i v Jednoduchém režimu.

## Novinky 0.31.6

- **Proč F9 ve hře nešlo: hra běží jako správce.** Deník z 17. 12.: F9 se zachytilo v okně jiné appky, v CS
  ne; po spuštění Kine jako správce se v CS zachytilo. Windows oknu správce nepředá běžné appce stisky
  kláves (ani systémovou zkratku, ani `GetAsyncKeyState`). Pomocník teď u okna v popředí zjistí, jestli
  běží jako správce (`Native.Elevated`, pole `admin` ve zprávě `fg`), a appka to hráči řekne upozorněním
  a jednou za běh okénkem (`hotkeyAdminNotice`) i s postupem. Spouštět Kine jako správce řešení není -
  snímání obrazovky pak nenaběhne („Could not start video source").

## Novinky 0.31.5

- **Deník zkratek**: při startu a při každé změně se zapíše, které zkratky appka hlídá a jak
  (`zkratky: clip=F9 (systémová ano + záloha), …`), a zapisuje se i stisk složené zkratky. Deník
  z 16. 12. ukázal, že za 2,5 hodiny hraní appka nedostala jediný stisk zkratky (klipy šly tlačítkem) -
  chybělo ale, na jakou klávesu vlastně čekala.

## Novinky 0.31.4

- **Linux (AppImage): přihlášení přes prohlížeč** - plocha neuměla otevřít odkaz `kine://link…` („Could not
  read file kine://link…", „launching executables is not allowed in this context"), protože AppImage se do
  systému neinstaluje. Appka si při startu založí zástupce `~/.local/share/applications/<id>-appimage.desktop`
  (`registerLinuxAppImage`, `Exec="$APPIMAGE" %U`, `MimeType=x-scheme-handler/kine`) a přihlásí ho přes
  `xdg-mime`. Appka je tím i v nabídce aplikací. Balíček .deb to měl vždy.
- **Zkratky na Windows: zpět osvědčené hlídání, jen hustší** - pokus z 0.31.1 (bit „stisknuto od minulého
  dotazu") je pryč; po něm přišla hlášení, že F9 nejde ani v CS, a na Windows se nedal ověřit. Záložní
  hlídání se zase dívá jen na „klávesa se drží", ale častěji: krok 12 ms místo 30 (úsporný 30, vysoký 8).

## Novinky 0.31.3

- **Proužek jiného obrazu vpravo a dole u prohozeného klipu**: nebyla to chyba rozložení, ale záře kolem
  přehrávače (Vzhled -> Barvy podle obrazu). Kreslila se z hlavního videa (hra), i když je po prohození
  velký druhý obraz - kolem tmavého obrazu pak svítila hra. Teď bere barvy z toho, co je opravdu vidět
  (`playerAmbient(…, visible)`), a přes celou obrazovku / celé okno se schová.
- **Zkratky do deníku**: každý stisk zkratky se zapíše (systémová / záložní hlídání) a u klipu i to, že
  snímání neběží - ať jde z deníku poznat, proč zkratka „nic neudělala".

## Novinky 0.31.2

- **Kamera obsazená jinou appkou** (`src/renderer/cameraOpen.ts`, nastavení `cameraFallback`, základně zapnuté):
  když vybranou kameru drží jiný program (filtrová kamera jako Veil, OBS, Discord), zkusí se ostatní kamery
  v systému - typicky virtuální kamera té appky. Platí pro kameru v klipu (zapečenou i zvlášť) i ve vysílání.
  Která kamera se zkouší první, dál určuje výběr v Záznam -> Kamera.
- **Oprava: prohozený druhý obraz nedosáhl k pravému a dolnímu okraji** - rozměry se měřily během animace
  otevření přehrávače (okno je při ní o pár procent menší). Po animaci se přeměří (`animationend` + pojistka).
- Levý sloupec na nízkém okně: místo nadpisu „Nastavení" zůstane oddělovací čára.

## Novinky 0.31.1

- **Zkratka ve hře i při rychlém ťuknutí**: záložní hlídání kláves (pomocník, `GetAsyncKeyState`) bralo jen
  „klávesa se právě drží" - ťuknutí kratší než krok smyčky (30 ms + zpoždění, když smyčka vypisuje procesy)
  se ztratilo. Teď se bere i bit „stisknuto od minulého dotazu" (`KeyHit`, maska 0x8001; jedna klávesa se
  v kole čte jednou - `HitCache`). Klávesy, které při zkratce stisknuté být nesmí, dál jen podle držení.
  Stejně v záložním skriptu PowerShellu.
- **Schované okno se nepřekresluje**: když je okno v liště u hodin nebo minimalizované (při hraní), stav
  z hlavního procesu už nepřestavuje celou stránku (mřížku klipů); překreslí se jednou po ukázání okna.
- **Levý sloupec je pevný**: neposouvá se, na nižším okně se zhustí (`@media (max-height)`); posun bez
  posuvníku zůstal jen jako pojistka pod 580 px výšky.
- **Klipy Plus** nenápadně pod účtem v levém sloupci (jen bez předplatného) - otevře stránku předplatného.

## Novinky 0.31.0

- **Rychlé akce na videu** (`renderQuick`, `.player-quick` v liště ovládání - v okně i přes celou obrazovku):
  vybrat / zrušit výběr do AI sestřihu, kamera a druhý obraz ukázat / schovat, prohodit, smazat do koše
  (otevře se další klip, přehrávač ani celá obrazovka se nezavře).
- **Úpravy klipu ve třech krocích**: 1 Vyber úsek (časy v nadpisu, Začátek / Konec / Přehrát výběr hned
  pod osou), 2 Uprav (záložky), 3 Ulož (hlavní tlačítko vpravo).
- **Jednoduchý režim schovává víc**: v přehrávači Export, Více úhlů, Otevřít jinde a řádek vrstev; v úpravách
  jemné kroky, náhled ze snímku, rychlost, zvuk, překryvy a „Nahradit původní"; v menu Nahrání a sdílení
  a Nahrát zápas; u klipů Přidat video a řazení.
- Testy: e2e `playerQuickOk`.

## Novinky 0.30.3

- **Linux na Waylandu** (výchozí plocha Ubuntu, Fedory…; psáno naslepo - tady běží jen X11, viz níže):
  - zkratky přes portál systému (`enable-features=…,GlobalShortcutsPortal`; KDE Plasma 6, GNOME 48+),
  - okno systému „Sdílet obrazovku" jen jednou za běh appky: seznam obrazovek se na Waylandu pamatuje
    (`screenSources`), po chybě snímání se zapomene a systém se zeptá znovu,
  - když snímání na Waylandu selže, upozornění řekne proč a co s tím (`waylandCaptureNotice`),
  - do protokolu a diagnostiky jde řádek `Linux: session … · desktop … · AppImage/deb · sandbox on/off`.
  Na X11, Windows a macOS se nic nemění (`isWayland()` je tam vždy false).
  Neověřeno na skutečném Waylandu - ověřeno jen, že X11 (e2e pod Xvfb) funguje dál.

## Novinky 0.30.2

- **Linux - AppImage se spustí i bez libfuse2**: starý spouštěč AppImage potřeboval v systému knihovnu
  libfuse2, kterou Ubuntu 22.04+ (a další) už nemají - appka po dvojkliku neudělala nic a v terminálu
  psala „AppImages require FUSE to run". `electron-builder.yml` teď bere novější sadu (`toolsets.appimage:
  1.0.3`, statický spouštěč). Ověřeno sestavením tady: starý AppImage skončil na `dlopen(): error loading
  libfuse.so.2`, nový se spustil pod běžným uživatelem i se sandboxem a ukázal průvodce.
  Sandbox: když systém nedovolí uživatelské jmenné prostory, přidá spouštěč AppImage sám `--no-sandbox`
  (chování electron-builderu); balíček .deb si instaluje profil AppArmor a sandbox drží.

## Novinky 0.30.1

- **Oprava: druhý obraz / kamera po zvětšení přehrávače**: okénko a prohozený velký obraz leží nad videem
  v pixelech a po zvětšení okna nebo na celé obrazovce se nepřepočítaly (zůstaly na staré velikosti - druhý
  obraz „ujel", prohozený nevyplnil plochu). `onResize` teď přepočítá i `layoutCamera` / `layoutPip` a
  velikost videa hlídá `ResizeObserver`. Test: e2e obrazu v obraze `resizeOk`.
- Štítky souborů na kartě klipu mají vlastní třídu (`file-chip`) - dřív sdílely styl s přepínači vrstev
  v přehrávači.

## Novinky 0.30.0

- **Živě - panely do vlastního okna a přetahování**: každý panel pravého sloupce má tlačítko „Otevřít ve
  vlastním okně" (`openPanelWindow`, stejná stránka s `?view=panel&panel=…`, okno vždy navrchu; z postavené
  záložky se vezme jen ten panel - žádná druhá kopie kódu). Panel jde přetáhnout myší za nadpis na jiný
  panel (zařadí se před něj), šipka nahoru zůstává. Povolené panely: `LIVE_PANEL_IDS`.
- **Hudba na Kine (Klipy Plus)**: v AI sestřihu výběr „Hudba na Kine" a u vybrané písničky „Uložit na Kine"
  / „Z Kine" (smazat). Appka soubor nahraje přímo do soukromého úložiště na podepsanou adresu
  (`aiCloudMusicUpload`), při použití ho jednou stáhne do `userData/cloud-music` (`aiCloudMusicUse`).
  Server: web `/api/desktop/sounds`, migrace `supabase-migration-zvuky.sql`.
- **Jednoduchý režim schovává víc** (`html[data-ui]`, style.css): položku Hry v menu, výběr hry a období
  u klipů, na kartě klipu nastavení nahrání / přejmenování / Discord / štítky vrstev, v AI sestřihu délku,
  titulky a efekty jednotlivých střihů, v Živě panely „Hned jsem zpět" a kvalitu, rychlé ovládání,
  posouvání a odpojování panelů. Přepnutí do Jednoduchého vynuluje filtr hry a období.
- Testy: e2e `liveStudioOk` (odpojené okno má jen jeden panel, neznámý panel se neotevře).

## Novinky 0.29.0

- **Živě jako studio**: na širokém okně (od 1200 px) jsou vedle sebe dva sloupce - vlevo stav vysílání,
  rychlé ovládání a náhled se scénami, vpravo nastavení (`.live-studio-grid`). Na úzkém okně pod sebou
  jako dřív. Panely vpravo jdou sbalit šipkou v nadpisu (`foldable`, pamatuje si to `kine-live-folded`).
  Šipka nahoru v nadpisu posune panel o jedno výš (`orderedPanels`, `kine-live-order`). Do vlastního okna
  jdou odpojit Rychlé ovládání (`openQuickWindow`) a chat („Okno chatu", vždy navrchu).
- **Dochází místo na disku**: pod 3 GB volného místa ve složce klipů appka upozorní v levém panelu
  (`checkDiskSpace`, `isDiskLow`; kontrola po startu a každých 5 minut, klik vede do Úložiště).
- Testy: e2e `liveStudioOk`; unit test `isDiskLow`.

## Novinky 0.28.0

- **Jednoduchý / Pro režim** (`Settings.uiMode`, přepínač v levém panelu pod
  položkami): Jednoduchý schová oddíly Hlas, Obraz v obraze a Výkon (otevřený
  oddíl zůstane vidět, pod nastavením je „Ukázat všechno (Pro)") a v AI sestřihu
  vlastní AI, další efekty střihu (zvuk, stopka, scéna) a filtr pro celé video.
  Nic nevypíná - co je nastavené v Pro, platí dál. Nová instalace začíná
  v Jednoduchém; kdo už prošel průvodcem (`onboarded`), zůstává v Pro.
- **Klipy přes celou šířku okna**: `.page.wide` už nemá strop 1100 px, mřížka
  se na širokém monitoru roztáhne (dřív zůstávala vlevo).
- **Knihovna hudby** (`Settings.aiMusicLibrary`, `musicLibraryOf` /
  `musicLibraryAdd`): vybraná písnička se zapamatuje (jen cesta, název, délka -
  soubor se nekopíruje ani nenahrává), v AI sestřihu je výběr „Moje hudba…"
  (nejnovější první, nejvíc 24, „Vymazat seznam").
- **Soubory nahrané zvlášť na kartě klipu**: štítky Kamera / Druhý obraz, klik
  ukáže ten soubor ve složce (`clips:revealFile`).
- Testy: e2e `uiModeOk`, `musicLibraryOk`; unit testy režimu a knihovny hudby.

## Novinky 0.27.0

- **Stejná chvíle jen jednou**: klipy uložené krátce po sobě se překrývají; AI se to řekne (`overlapNotes`)
  a plán se pročistí (`dedupeCuts`) - překrytý střih se zkrátí nebo vypadne.
- **Efekty na správný okamžik**: čas zvuku, zastavení a efektu ve scéně se přichytí na skutečnou zvukovou
  událost do 2,5 s (`snapFxToEvents` - smích, křik, střelba, výbuch z titulků klipu).
- **AI stříhá jedno video, ne klip po klipu** (zadání: háček, stavba, vrchol, konec); přání hráče až 4000 znaků.
- **Jazyk řeči**: když model pozná podobný sousední jazyk (polštinu / slovenštinu místo češtiny), bere se
  jazyk appky (`trustedLanguage`); angličtina a jiné jazyky se poznávají dál samy.
- **AI sestřih na pozadí**: tlačítko „Nechat na pozadí“ při navrhování i výrobě videa; v rohu pilulka s průběhem.

## Novinky 0.26.1

- **„Kine AI did not answer“**: větší sestřih trval AI déle, než server (60 s) a appka (75 s) čekaly. Appka teď
  čeká až 140 s (server web 0161 má 2 minuty), rozumí kódům ai-timeout / ai-busy (a 504 od Vercelu bere
  jako „nestihla“) a sama to jednou zkusí znovu - plán s polovinou snímků, kousek videa u Pro napůl.
  Hráči napíše, co se stalo (nestihla to / přetížená nebo došel limit klíče).
- **Rychlost v přehrávači** se při přepnutí na jiný klip vrátí na 1×.
- **Pauza mezi klipy** (Nastavení → Zkratky, výchozí 3 s): druhý stisk hned po prvním (dvojitý stisk,
  klávesa + ovladač, automatický klip ve stejné chvíli) neuloží stejný klip dvakrát.

## Novinky 0.26.0

- **Edit na hudbu** (`src/shared/aiMusic.ts`): hráč vybere vlastní písničku z PC (MP3/WAV/M4A/OGG/FLAC)
  a od kdy má hrát. Appka v ní najde tempo a doby (spektrální změna + autokorelace + dynamické
  programování), drop a klidné / divoké části. AI dostane jen popis rytmu (žádný zvuk), střihy se pak
  srovnají přesně na doby (`fitToBeats`), střih na dropu dostane záblesk a „bum“. V plánu tlačítko
  „Do rytmu“, hlasitost hudby a hry pod ní; náhled hraje hudbu. Při renderu se rozdíl skutečné a
  plánované délky kousků dorovnává, ať střihy zůstanou na dobách. Hudba se míchá posledním průchodem
  (`finalMixArgs`, obraz se jen kopíruje).
- **Zvukové efekty** (whoosh, bum, úder, cink, napětí, glitch, foťák, lup, basy, bzučák, skřípnutí desky):
  vyrábí je ffmpeg z rovnic (`SFX_SOURCES`, aevalsrc) - žádné cizí nahrávky.
- **Efekty ve scéně**: kroužek, šipka, emoji, komiksový výbuch s textem, rychlostní čáry. AI určí co,
  kdy a kde (z toho, co viděla); obrázky kreslí okno (`src/renderer/sceneArt.ts`), hlavní proces je
  položí jako překryv s plynulým naskočením. V editoru jde efekt umístit kliknutím do náhledu.
- **Zastavený snímek** s dokreslením: obraz na chvíli stojí (pomalé najetí), Kine AI Pro do něj může
  dokreslit, co AI / hráč napíše (server `/api/desktop/ai-draw`, obrázkový model Gemini). Hotové
  dokreslení se pamatuje (`userData/ai-draw`); když nejde, zůstane obyčejný zastavený snímek.
- Plán drží časy na setiny a střihy od 0,4 s (střih do rytmu bývá jen doba).

## Novinky 0.25.0

- **AI efekty** (`src/shared/aiEffects.ts`, render `src/main/editPlan.ts` – `look` v `trimArgs`): u každého
  střihu rychlost (0,5–2×), přiblížení (i pomalé najetí přes `zoompan`, bod přiblížení), barevný filtr
  (sytý, teplý, studený, černobílý, retro, dramatický, filmový), přechod (ztmavení / bílý záblesk),
  otřes a krátký nápis nahoře (styl ASS `t_title` s naskočením). AI efekty navrhne, vyrobí je počítač.
  Náhled v plánu přibližně přes CSS (filtr, zvětšení, rychlost přehrávání, nápis).
- **Styly sestřihu** (Auto, Profi edit, TikTok, Filmový, Meme, Klidný) jedním klikem – inspirace
  předvolbami Higgsfieldu. Styl jde do zadání AI (appka i server Kine, stejné texty).
- **AI nejdřív pochopí příběh**: plán začíná polem `story`; Kine AI Pro / sledování videa vrací i
  `summary` (co se v klipu děje), uloží se k titulkům a dostane ho AI, která stříhá.
- **AI sestřih jde upravit i později**: plán (i původní návrh AI) je uložený u videa (`Clip.aiProject`);
  v přehrávači tlačítko „Upravit AI sestřih“ – střihy, titulky i efekty, nové video nahradí staré (to jde
  do koše). Rozdíl návrh AI → konečný plán odchází jako vzorek (jen se zapnutým sdílením dat).
- **Jednodušší okno AI sestřihu**: v hlavičce je vidět plán (Zdarma · zbývá dnes / Klipy Plus · minuty
  Pro / Správce · bez limitu), zadání je jednořádkový pruh dole (rozbalí se po kliknutí), vysvětlivky
  a souhlas jsou schované pod „Co se posílá a kam“ (souhlas se ukáže sám, jen když je potřeba).
- **Výběr klipů se po zavření okna AI zruší** (dřív zůstával).
- **Titulky**: hlas mimo řeč bez modelu na zvuky už nedostane vymyšlenou hlášku („řev“ na smích);
  smích vs. křik s předností smíchu; nová volba „0 – jen já“ (řeč ze hry se nepřepisuje); tlačítko
  „Přesnější titulky (Kine AI Pro)“ přímo v titulcích klipu.
- README zkrácené, technika a historie sem; licence změněná z MIT na „všechna práva vyhrazena“.

## Novinky 0.24.0

Vlastní AI pro zkušené: víc poskytovatelů, seznam modelů i vlastní název modelu a víc AI najednou.
Kdo nechce nic nastavovat, má dál Kine AI / Kine AI Pro jedním tlačítkem. Web Kine 0158 k tomu
umí totéž na serveru (KINE_AI_PLAN / KINE_AI_WATCH / KINE_AI_SECOND ve Vercelu); appka 0.24.0
funguje i bez něj.

- **Poskytovatelé** (`src/shared/aiProviders.ts`): OpenAI (GPT), Anthropic (Claude), Google Gemini,
  OpenRouter (jeden klíč, stovky modelů), model v tomhle počítači (Ollama, LM Studio) a vlastní
  adresa kompatibilní s OpenAI. Hráč vybere poskytovatele, nic dalšího o adresách vědět nemusí.
- **Seznam modelů**: appka si ho stáhne od poskytovatele (s uloženým klíčem; OpenRouter a místní
  server i bez něj) a nabídne v poli modelu - jde ale napsat i vlastní název. Modely na obrázky,
  hlas a vektory se nenabízí; u OpenRouteru se u sledování videa ukazují jen modely, které video berou.
- **Klíče** jeden na poskytovatele, zašifrované systémem (`ai-keys.bin`; starý jeden klíč se převezme
  jako klíč pro vlastní adresu). Každý jde jen na adresu svého poskytovatele.
- **Snímky z videa** (výchozí zapnuto): vlastní AI dostane i zmenšené snímky z klipů, když model
  obrázky umí - dřív dostávala jen text.
- **Víc AI najednou** (sbalené "pro zkušené"):
  - *sledování videa*: Gemini nebo video model přes OpenRouter zhlédne malou kopii klipů i se zvukem
    - stejně jako Kine AI Pro (titulky verze 4, popis dění), jen s klíčem hráče a bez minut Kine;
  - *druhý názor*: jiná AI napíše vlastní plán ve stejnou chvíli a hlavní z obou vybere / složí
    lepší (rozhodčí dostane jen přepis a oba plány);
  - *záloha*: když hlavní AI neodpoví nebo odpoví nesmysl, zkusí se tahle (i jako rozhodčí).
- Když model nezná nastavení přemýšlení, appka to zkusí znovu bez něj. Čas ve tvaru "MM:SS" od AI
  se převede na vteřiny.
- Testy: unit `aiProviders.test.mjs` (adresy, požadavky všech tří tvarů, odpovědi, seznamy modelů,
  role, nastavení postaru, zadání se snímky, sledování, rozhodčí); e2e `ownAiOk` (napodobený
  server: seznam modelů z místního serveru, výběr modelu, snímky v požadavku; pak sledování videa
  přes Gemini s klíčem, druhý názor a záloha při výpadku hlavní AI; chybějící klíč = srozumitelná chyba).

## Novinky 0.23.0

Kine AI Pro: AI, která klipy opravdu zhlédne i se zvukem, a pole „Popiš, jaké video chceš".
Patří k tomu web Kine 0157 (nová cesta `/api/desktop/ai-watch` a migrace
`supabase-migration-ai-pro.sql`); bez ní appka Pro nenabízí a všechno ostatní běží jako dřív.

- **Kdo stříhá: Kine AI Pro.** Appka z každého klipu udělá malou kopii (`src/shared/kinePro.ts`
  `PRO_PROXY`: 360p, 1 snímek za vteřinu, celý smíchaný zvuk, H.264/AAC, asi 1 MB na minutu)
  a po kouscích nejvýš 2 minuty (`proChunks`) ji pošle přes server Kine do Gemini. Když se kousek
  nevejde (hodně pohybu v obraze), zkusí menší kopii (`PRO_PROXY_SMALL`) a pak kousek rozpůlí.
  Gemini vrátí doslovný přepis s mluvčími (hráč / kamarád / hlas hry), smích, křik, střelbu
  a výbuchy a co se děje v obraze s hodnocením 0-3 (`proWatchFrom`, `mergeProWatch` - odpověď
  se bere jako cizí data). Mluvčí z předchozích kousků jdou s dalším kouskem, ať se značky nemění.
- **Počítač dělá jen to, co umí spolehlivě:** kdy přesně kdo mluví a který hlas je hráč. Malý
  model hlídání řeči (0,6 MB, `SpeechEngine.speechRanges` + zpráva `ranges` v procesu s modelem,
  bez modelu přepisu) najde úseky řeči v každé stopě, v mikrofonu bez přeslechu (`voiceRanges`).
  Časy vět od Gemini se na ně přichytí (`snapToSpeech`) a hráč je ten, jehož řeč zní
  z mikrofonu (`proPlayerSpeaker`; bez mikrofonu ten, koho Gemini označila jako hráče). Hlasy
  hry (postavy, hlasatel) do titulků nejdou. Z toho jsou titulky (`buildProSubtitleDoc`, verze
  `SUB_ENGINE_GEMINI` = 4 - starší přepis z počítače je nepřepíše) i s popisem dění
  (`doc.scenes`), který dostane plán sestřihu jako řádky `scene` - i AI bez Pro a plán bez AI
  (zajímavý moment z obrazu je kandidát na střih i bez řeči kolem). Ručně upravené titulky
  zůstanou, přibude jen popis dění. Klip, který Gemini jednou zhlédla, se znovu neposílá.
- **Plán střihů** pak napíše Kine AI z přepisu a popisu dění (bez snímků - Gemini video viděla).
  Stříhá se v počítači z původního videa.
- **Minuty:** s Klipy Plus 60 minut videa za měsíc, bez Plus 5 minut na vyzkoušení se zapnutým
  sdílením dat (hlídá a počítá server, čísla jdou změnit ve Vercelu). Okno ukazuje, kolik je
  využito; došlé minuty, chybějící souhlas a další důvody mají srozumitelný text (8 jazyků).
- **S Klipy Plus stříhá Kine AI Pro sama**, dokud si hráč v okně nevybere jinak
  (`aiProviderChosen`). Do té doby se okno AI sestřihu nejdřív zeptá serveru, jestli hráč Plus má.
- **„Popiš, jaké video chceš"** (`aiInstructions`, nejvýš 600 znaků): v okně AI sestřihu při
  výběru klipů i v nastavení sestřihu. Dostane ho Kine AI, Kine AI Pro i vlastní AI - jako přání
  tvůrce, které nemůže změnit formát odpovědi ani pravidla střihu.
- Testy: unit `kinePro.test.mjs` (kousky, odpověď serveru, spojení, přichycení časů, kdo je hráč,
  dokument titulků), úseky řeči v `speechEngine` (i se skutečným modelem), přání a popis dění
  v `aiEdit`, `aiWatch` v `kineClient`, nastavení; e2e `kineProOk` (s Plus se Pro vybere sama,
  malé kopie jsou MP4 se zvukem, titulky verze 4 bez hlasu hry, přání v plánu, minuty v okně,
  došlé minuty na vyzkoušení = srozumitelná chyba).

## Novinky 0.22.0

Titulky, které sedí na to, co se zrovna říká, a AI sestřih, u kterého je vidět, co se stříhá.
Web k tomu chce jen drobnost (Kine 0156: zadání pro Kine AI a délka výsledku); bez ní appka běží
stejně.

- **Titulky ve správném čase.** Dřív se text přepsaný najednou z několika úseků řeči rozděloval
  mezi úseky odhadem podle jejich délky - a věta tak často skončila o 2-6 vteřin (i víc) jinde,
  hlavně když hlídání řeči chytlo zvuk hry nebo přeslech v mikrofonu. Teď Whisper ke každé větě
  vrací čas (`enableSegmentTimestamps`) a věta se umístí podle něj (`placeTimedSegments`
  v src/shared/speech.ts): každá do svého úseku řeči, první řádek přichycený k jeho začátku,
  poslední ke konci, řádek trvá aspoň tak dlouho, jak dlouho se dá říct. Když se model zacyklí
  ("Ne. Ne. Ne.") nebo skončí dřív, smyčka se zahodí (`cleanTimedSegments`) a úseky, na které text
  nevyšel, se přepíšou ještě jednou zvlášť. Staré rozdělování podle délky zůstává jen jako nouzová
  cesta (`distributeText`, nově se stropem znaků za vteřinu).
- **Přeslech v mikrofonu.** Kamarád z reproduktorů se do mikrofonu nahraje taky a titulky pak jeho
  věty připsaly hráči. Úsek mikrofonu, který potichu kopíruje druhou stopu, se nepřepisuje
  (`bleedFlags`: obálka hlasitosti koreluje se zvukem hry / hlasy ostatních a je výrazně tišší
  než hráčova řeč); když kamarád domluví a hráč hned odpoví, ztlumí se jen ta cizí část
  (`bleedFrames`).
- **Model na zvuky** (CED tiny, 28 MB ke stažení, 6 MB na disku; sherpa-onnx `AudioTagging`):
  pozná řeč, smích, křik, střelbu a výbuchy. Co hlídání řeči označilo, ale hlas to není, se
  nepřepisuje a **hlášku nedostane** (střelba v CS už není "řev opic"); smích a křik beze slov
  se nepřepisují (vyšel by nesmysl) a hlášku mají podle toho, co to je: `*smích*`, `*bojový
  pokřik*`, u řeči beze slov `*všichni naráz*` (`FUNNY_SOUNDS` podle druhu, osm jazyků).
  Zahazuje se jen s jistotou a v mikrofonu nikdy - krátké slovo model na zvuky často nepozná.
  Zvuky se navíc ukládají k titulkům jako události (`doc.events`: smích, křik, střelba, výbuch)
  pro plán sestřihu. Model je navíc: kdo má modely ze starší verze, přepisuje dál a malý model
  se mu dotáhne sám na pozadí při prvním přepisu (`SpeechEngine.fetchOptional`, stejné místo
  a ověření otisku jako u ostatních).
- **Hlasový povel** ("Kine, clip that") se z vět z mikrofonu vynechá (`stripVoiceCommand`, jen se
  zapnutými hlasovými povely) - rozpoznávání z něj umělo udělat slova, která nikdo neřekl.
- **Přesnější přepis** (Nastavení -> Titulky, výchozí vypnuto): větší model řeči (Whisper
  large-v3, dalších asi 1 GB). Na zkušebních nahrávkách zkomolil znatelně míň slov, hlavně
  u hlasu z mikrofonu, ale je řádově pomalejší (na dvou jádrech 12x) - proto jen na přání.
- **AI sestřih rozumí reakcím.** Smích nebo křik je reakce na něco, co se stalo těsně předtím;
  plán bez AI (`localPlan`) proto u reakce bere i to, co k ní vedlo: střih začíná o pár vteřin
  dřív na začátku věty a končí kousek po reakci (dřív vybral místo, kde se nejvíc mluví - často až
  smích bez vtipu). Střih nezačíná ani nekončí uprostřed věty. AI (vlastní i Kine AI) dostává
  zvuky věcně popsané - `(laughter)`, `(shouting)`, `(gunfire)`, `(explosion)` - a v zadání má, že
  střih musí obsahovat i příčinu reakce.
- **Plán střihů je vidět.** U každého střihu náhled (snímek přímo ze zdrojového klipu), klik ho
  přehraje - přesně ten úsek, s titulky tak, jak ve videu budou; jde přehrát i celý sestřih za
  sebou. Nic se kvůli tomu nerenderuje. Titulky v úseku jdou rovnou opravit nebo smazat (uloží se
  ke klipu). **Délka výsledku** se volí přímo v plánu (15 s až 10 min, nebo vlastní 10-900 s);
  bez AI se plán hned navrhne znovu, AI na tlačítko *Navrhnout znovu*.
- **Upravit a vyrobit znovu.** Po hotovém videu jde plán otevřít znovu, upravit střihy a titulky
  a video vyrobit znovu; předchozí verze jde do koše.
- **Tlačítko AI sestřih je vidět pořád** (lišta nad klipy), ne až po označení klipů: bez výběru
  se okno zeptá, z čeho stříhat (seznam s náhledy, předvybrané poslední hraní). **Lišta výběru**
  drží nahoře i při rolování knihovnou.
- Titulky mají verzi rozpoznávání (`doc.engine`) a značku ručních úprav (`doc.edited`): AI
  sestřih si titulky ze starší verze vytvoří znovu samy, ručně opravené nikdy nepřepíše.
- Co hotové není: slova zkomolená modelem (rychlý model na křik přes hru nestačí - pomáhá
  Přesnější přepis, a i ten u hlasů ze hry chybuje) a přepínání na kameru / druhý monitor podle
  toho, kde se něco děje (klip má druhý obraz jako celek - `pip.swapped` - po střizích to AI
  zatím nevolí).
- Testy: unit umístění vět podle času, čištění smyček, zvukové rodiny a události, přeslech
  (obálky, příznaky, ztlumení uvnitř úseku), hlasový povel, hlášky podle druhu, události
  v dokumentu, verze titulků, plán s reakcí, délka výsledku, řádky pro AI, model na zvuky navíc
  a přesnější model v `SpeechEngine`; e2e `aiStudioOk` (tlačítko bez výběru -> výběr klipů ->
  plán s náhledy -> přehrání s titulkem -> oprava titulku -> vlastní délka -> video -> upravit
  a vyrobit znovu -> předchozí v koši; lišta výběru sticky). Na skutečných nahrávkách ověřeno
  pracovním procesem appky (věty ve správných úsecích, přeslech pryč, smích poznán); střelba
  jen na umělém zvuku.

## Novinky 0.21.0

Kine AI, která vidí i obraz, a dobrovolné sdílení dat pro zlepšování AI. Patří k webu Kine 0155
(routy `/api/desktop/ai-consent`, `/api/desktop/ai-edit`, `/api/desktop/ai-sample`); dokud na
webu není klíč poskytovatele AI, appka Kine AI nenabízí a nic z toho se neděje.

- **Kine AI** (AI sestřih -> Kdo vybírá momenty -> *Kine AI (vidí i obraz)*): appka pošle na
  server Kine přepis řeči s časy a zmenšené snímky z vybraných klipů (nejvýš 64, delší strana
  384 px, celý požadavek pod 1 MB u šesti půlminutových klipů) a server je předá poskytovateli AI.
  Zpátky přijde plán střihů - bere se jako cizí data (`sanitizeAiPlan`), jde upravit a video se
  dál stříhá jen v počítači. Snímky se tahají z klíčových snímků videa (`aiClipFrames`
  v src/main/main.ts: vteřina na klip místo pěti), rozdělují podle délky klipů (`framePlan`)
  a když by byly moc velké, proředí se (`fitFrames`).
- **Kdo ji smí použít ("vstupenka")**: zdarma ten, kdo sdílí data pro zlepšování AI; s Klipy Plus
  i bez sdílení. Vždy je potřeba potvrdit věk 18+ (podmínky poskytovatelů AI). Rozhoduje server,
  ne appka - appka jen ukazuje stav a denní limit.
- **Sdílení dat** (dobrovolné, výchozí vypnuto; Nastavení -> Účet -> Kine AI a sdílení dat,
  průvodce krok 5 ze 6 - jen když Kine AI na serveru běží - a přímo v okně AI sestřihu; všude
  ta samá kartička, src/renderer/kineAiPanel.ts):
  po AI sestřihu se pošle plán od AI, plán po úpravách hráče, hodnocení, přepis, zmenšené snímky
  zdrojových klipů a zmenšená kopie výsledku (delší strana 854 px, nejvýš 5 minut a 40 MB).
  Posílá se na pozadí a jen když sdílení potvrdí server (`aiFeedback`). Vypnout jde stejně
  snadno jako zapnout; **Smazat moje sdílená data** smaže ze serveru všechno odeslané.
  Klipování, titulky, hlasy a sestřih bez AI dál běží jen v počítači a nic neposílají.
- **Hodnocení po sestřihu**: palec nahoru / dolů a u palce dolů důvod (špatné momenty, moc
  dlouhé, střihy uprostřed věty...). Ukazuje se jen se zapnutým sdílením - jinak by nebylo kam
  ho poslat.
- **Soubory vzorku** jdou rovnou do soukromého úložiště na podepsanou adresu; appka nahrává jen
  na `https://*.supabase.co/storage/v1/object/upload/sign/...` (src/main/kineApi.ts).
- Testy: unit `kineAiStateFrom`, `framePlan`, `splitJpegStream`, `fitFrames`, klient Kine
  (stav, souhlas, smazání, chyba s kódem, adresy pro nahrání); e2e `kineAiOk` (s napodobeným
  serverem: kartička souhlasu věk -> sdílení -> připraveno, snímky z klipů v požadavku, plán,
  render, hodnocení, odeslaný vzorek se zmenšeným videem, smazání dat), `wizardOk` (šest kroků,
  bez Kine AI na serveru se její krok přeskočí a kartička v Účtu nic nenabízí), `recordingParts`
  (dílčí výsledky zkoušky nahrávání; čekání na první tik časovače a na hotové zmenšování).

## Novinky 0.20.0

Čtyři věci kolem toho, aby první klip i AI sestřih dopadly tak, jak hráč čeká:

- **Přidat video z počítače** (Klipy -> **Přidat video**): záznam od kamaráda, starší nahrávka,
  cokoli - zkopíruje se do složky s klipy (originál zůstane, kde byl) a chová se jako každý jiný
  klip: úpravy, titulky, AI sestřih, nahrání. Co appka umí přehrát (H.264 / VP9 / AV1 v MP4
  nebo WebM), jde tak, jak je; jiný obal (MOV, MKV, AVI) se jen přebalí do MP4; zvuk, který
  přehrávač neumí (AC-3, PCM), se převede do AAC; a obraz, který neumí (HEVC z telefonu,
  ProRes), nebo video otočené značkou se převede celé do H.264 - po převodu je obraz opravdu
  na výšku a rozměry sedí (`importPlan` v src/main/editPlan.ts, `importVideos`
  v src/main/main.ts). Přidaná videa jsou rovnou vybraná. Co video není, to se viditelně
  ohlásí; se zapnutým stropem místa se nepřidá video, které by se do něj nevešlo (jinak by
  kvůli němu úklid smazal starší klipy).
- **Průvodce: krok "Co se nahrává"** (nový čtvrtý krok z pěti): co je vidět (monitor / aplikace,
  kamera), co je slyšet (zvuk počítače, mikrofon), kdy se nahrává a kvalita dvěma tlačítky.
  A hlavně **zkušební klip**: appka na pár vteřin zapne zásobník, natočí osmivteřinový klip
  a hned ho přehraje - hráč vidí a slyší přesně to, co se bude ukládat, dřív než mu první klip
  ze hry dopadne jinak. Zkušební klip se nikam nenahrává a s odchodem z kroku se zahodí
  (`testClip` / `discardTestClip`). Průvodce jde kdykoli přeskočit a kdykoli spustit znovu:
  Appka -> O appce -> **Spustit průvodce znovu** (kdo appku už má, uvidí nový krok tam).
- **Vodoznak v AI sestřihu ve verzi zdarma**: malá pilulka Kine vlevo nahoře (na výšku níž, mimo
  tlačítka TikToku / Shorts) - stejný obrázek jako u exportu na sítě. O tom, kdo ho dostane,
  rozhoduje hlavní proces (`hasClipsPlus`), ne okno; okno to před vytvořením videa řekne.
  S Klipy Plus tam není. Kam přesně patří, počítá `aiWatermarkBox` (src/shared/aiEdit.ts).
- **Vtipné hlášky v titulcích** (přepínač, výchozí zapnuto): kde je slyšet hlas, ale slova z toho
  nejsou - smích, řev, všichni přes sebe - dají titulky místo ničeho krátkou hlášku kurzívou
  (`*řev opic*`, `*kolektivní zmatek*`...; popis zvuku od modelu, třeba `*smích*`, se nechá).
  Hledají se dvěma způsoby: úsek řeči, ze kterého nevyšel text nebo jen smyčka ("la la la la la
  la"), a nově **hlasitý hlas, který není řeč** - druhý, citlivější průchod hlídáním hlasu
  a z něj jen místa aspoň tak hlasitá jako běžná řeč v té stopě (`voiceNoiseRanges`
  v src/shared/speech.ts; tichý přeslech a šum vypadnou). Srozumitelná řeč se **nemění** -
  "Neeee!", "hahaha" i "go go go" zůstávají přesně tak, jak zazněly. Hláška je obyčejný řádek:
  jde přepsat i smazat. Vypnout jde v Nastavení -> Titulky a řeč i přímo v záložce Titulky.
- Testy: unit `voiceNoiseRanges`, hlášky (`looksGarbled`, `buildSubtitleDoc` s `funny`),
  `aiWatermarkBox`, `importPlan`; e2e `importOk` (MP4, MKV -> MP4, soubor, který video není), `watermarkOk`
  (známý obrázek je ve výsledku přesně na svém místě), `wizardOk` (zkušební klip se natočí,
  přehraje a zahodí).

## Novinky 0.19.1

Opravy titulků po prvním vyzkoušení na Windows:

- **OPRAVA: jazyk titulků.** Appka v angličtině přepisovala česky mluvené klipy anglicky (jazyk
  řeči se bral z jazyka appky). Teď se jazyk **pozná z řeči**: model si poslechne nejdelší kusy
  (mikrofon má přednost), hlasuje se podle délky a výsledek platí pro celý klip
  (src/main/speechWorker.ts -> detectLanguage). Jazyk jde i vybrat ručně - v záložce Titulky
  hned vedle tlačítka a v Nastavení -> Titulky a řeč. Starší nastavení "podle appky" se bere
  jako "poznat z řeči". Kvůli tomu se nic nestahuje znovu a model je v paměti pořád jen jednou.
- **Poloha titulků posuvníkem** (4-96 % výšky obrazu) místo tří poloh; pod polovinou drží titulky
  horní okraj a rostou dolů, od poloviny spodní okraj a rostou nahoru. Starší titulky
  (dole / uprostřed / nahoře) se převedou samy.
- **Titulky na výšku (9:16)**: velikost písma se bere z menšího rozměru obrazu (subFontPx),
  takže se v úzkém obraze zmenší a zalomí, místo aby vyjely ven. Náhled v přehrávači je při
  formátu 9:16 přímo ve výřezu - ukazuje to, co bude ve výsledku.
- **Víc lidí naráz**: řádky, které se v čase překrývají, se skládají nad sebe ve stejném pořadí
  v náhledu i ve vypáleném klipu. (Když přes sebe mluví víc lidí v jedné zvukové stopě - třeba
  kamarádi v hovoru - je to pro rozpoznávání jeden úsek a jeden řádek; rozdělit se dá ručně.)
- **Titulky se nepálí dvakrát**: klip, který už titulky v obraze má (`subsBurned`), je při
  AI sestřihu podruhé nedostane a záložka Titulky na to upozorní.

## Novinky 0.19.0

Titulky z řeči, rozpoznání hlasů a AI sestřih - všechno běží v počítači hráče:

- **Automatické titulky** (úpravy klipu -> záložka **Titulky**): řeč se rozpozná přímo v počítači,
  nic se nikam neposílá. Poprvé se jednou stáhne model (asi 600 MB ke stažení, 1,1 GB na disku:
  Whisper large-v3-turbo, hlídání řeči Silero a model otisků hlasu) z vydání projektu
  sherpa-onnx na GitHubu; každý soubor se ověří otiskem SHA-256 (src/shared/speech.ts). Přepis
  běží ve vlastním procesu s nízkou prioritou (src/main/speech.ts, src/main/speechWorker.ts,
  nativní knihovna `sherpa-onnx-node`), po 90 s nečinnosti se proces ukončí a uvolní paměť.
- **Kdo mluví**: mikrofon je vlastní zvuková stopa klipu, takže "já" je spolehlivé. Ostatní
  hlasy (stopa chatu, jinak herní zvuk) se dělí podle otisku hlasu do skupin "Hlas 1, Hlas 2...";
  počet lidí jde zadat ručně. V křiku přes sebe se to plete - proto jde mluvčí u každého řádku
  přepnout. Každý mluvčí má barvu a jméno.
- **Zapamatované hlasy**: když hráč hlas pojmenuje, appka si uloží jeho otisk (řada čísel,
  ze které se hlas přehrát nedá) a příště ho pojmenuje sama. Jen v počítači
  (`userData/voices.json`), smazat jdou v Nastavení -> Titulky a řeč.
- **Titulky doslovně**: text se nikdy sám neopravuje ani necenzuruje - co rozpoznávání slyšelo,
  to tam je. Vyhodí se jen to, co řeč není (popisy zvuků v závorkách a věty, které si model
  vymýšlí na tichu). Opravuje člověk: text, začátek a konec řádku, mluvčí, smazat / přidat řádek.
- **Vzhled a vypálení**: velikost, poloha, obrys / tmavý podklad, velká písmena, jména mluvčích;
  náhled leží přes video. "Vypálit do uloženého klipu" = při uložení úprav je ffmpeg vykreslí
  do obrazu (filtr `ass`, src/shared/subtitles.ts -> buildAss). Nevypálené titulky se při
  zkrácení klipu posunou a zůstanou u výsledku.
- **AI sestřih** (knihovna -> vybrat klipy -> **AI sestřih**, vedle **tři tečky** = nastavení):
  z vybraných klipů (nebo jednoho dlouhého záznamu) navrhne střihy, hráč je může přehodit,
  zkrátit nebo vyhodit, a appka z nich v počítači vyrobí jedno video (i s titulky, kamerou
  a obrazem v obraze). Kdo střihy navrhuje:
  - **bez AI** (výchozí): appka sama podle toho, kde se nejvíc mluví - nic neodchází z počítače;
  - **vlastní AI**: adresa + model + klíč (Anthropic, nebo cokoli, co mluví jako OpenAI - i místní
    model). AI dostane **jen text** (názvy klipů, hru, přepis s časy); co přesně, ukáže tlačítko
    "Ukázat přesně, co se odešle". Klíč je uložený zašifrovaně systémem (safeStorage) a okno ho
    zpátky nedostane. Odpověď AI se bere jako cizí data (src/shared/aiEdit.ts -> sanitizeAiPlan);
  - **Kine AI**: připravuje se (potřebuje část na webu Kine) - v nabídce je zatím vypnutá.
- **Nastavení -> Titulky a řeč**: jazyk řeči, výchozí vzhled titulků, zapamatované hlasy.
- Testy: tests/subtitles.test.mjs, tests/subtitleStore.test.mjs, tests/aiEdit.test.mjs,
  tests/speechEngine.test.mjs, v tests/editPlan.test.mjs skutečné vypálení titulků ffmpegem,
  v průchodu appkou (tests/e2e.sh) záložka Titulky a AI sestřih. Se skutečným modelem (1 GB)
  se zkouší jen na požádání - viz hlavička tests/speechEngine.test.mjs a
  `KINE_TEST_SPEECH_MODELS` / `KINE_TEST_SPEECH_CLIP` u tests/e2e.sh.

## Novinky 0.18.0

Přihlášení, které drží, editor klipu po záložkách, připomenutí při startu hry a ikona v barvě appky:

- **Appka se sama neodhlašuje** (src/main/auth.ts). Dřív stačilo, aby při startu nebo po probuzení
  počítače nebyla síť a platnost tokenu mezitím vypršela - appka pak ukázala "nepřihlášeno",
  i když relace na disku byla v pořádku. Teď je hráč přihlášený hned z uložené relace a z poslední
  odpovědi Kine (`account.json`, bez e-mailu a cen), ověření běží na pozadí a při výpadku sítě se
  zkouší znovu (15 s, pak dvojnásobek až do 5 minut). Odhlásí se jen tehdy, když relaci odmítne
  server (odhlášení všech zařízení, změna hesla) nebo když se hráč odhlásí sám. Start appky už na
  přihlášení nečeká. Test: tests/authOffline.test.mjs.
- **Aktualizace nepřeruší přihlašování**: dokud běží přihlášení přes prohlížeč, appka se sama
  neaktualizuje (restart by rozpracované přihlášení zahodil).
- **Druhé spuštění appky nic nerozbije**: druhá instance (zástupce, start s Windows) se ukončí dřív,
  než sáhne na uložené přihlášení a nastavení; tichý start (`--hidden`) nevytahuje okno dopředu.
- **Připomenutí při startu hry**: když appka pozná hru a zásobník je vypnutý, ukáže upozornění
  (klik nebo zkratka = zapnout zásobník). Vypínač "Připomenout vypnutý zásobník při startu hry"
  je v nastavení u rozpoznávání her (`remindBufferOff`, výchozí zapnuto). Funguje, když appka běží
  na liště - tedy i po startu s Windows.
- **Ikona podle barvy appky**: zástupce na ploše, v nabídce Start a připnutá ikona na hlavním
  panelu berou ikonu v barvě z Nastavení -> Vzhled (`kine-<barva>.ico`, src/shared/ico.ts,
  src/main/icon.ts). Ikona samotného souboru .exe se měnit nedá. Test: tests/ico.test.mjs.
- **Editor klipu přehledněji** (src/renderer/player.ts, style.css): pod časovou osou je řádek
  s hodnotami a tlačítky (krok -0,1 s / +0,1 s, Začátek zde, Konec zde, Přehrát výběr, Náhled
  z tohoto snímku), pod ním záložky **Formát a rychlost | Zvuk | Překryvy** s tečkou u záložky,
  kde je něco změněné, a dole vždy stejné místo pro uložení.
- **Zvuk v editoru**: hlasitost 0-200 % (dvojklik = 100 %), plynulý náběh na začátku a doznění na
  konci (0,5 s, obraz i zvuk; `fadeFilters` v src/main/editPlan.ts). Platí pro uložený klip,
  náhled hraje původní zvuk. Testy v tests/editPlan.test.mjs včetně skutečného běhu ffmpeg.
- **Hardwarový kodér se zkouší znovu** (src/renderer/capture.ts): když ho Windows při prvním
  dotazu nenabídnou (typicky hned po startu nebo na baterii), appka to zkusí ještě dvakrát a při
  dalším zapnutí záznamu znovu - dřív zůstala celou dobu u softwarového kódování, které bere
  procesor. Do logu se jednou zapíše stav grafiky (`video_encode`, `gpu_compositing`).
- **Méně zbytečné práce na pozadí** (src/main/uploader.ts): dotazy na zpracování nahraného klipu
  bez sítě zpomalují a nezahlcují log; klip, který na Kine už není, se přestane hlídat.

## Novinky 0.17.3

Kontrola bezpečnosti a spolehlivosti (prosinec 2026) - žádná nová funkce, jen pojistky:

- **Electron 44.4.3 -> 44.12.1** (bezpečnostní opravy Electronu a Chromia, `npm audit`: vysoká
  závažnost) a opravy v nástrojích sestavení (`cross-spawn`, `undici`, `fast-uri`, `tar`).
  Zbylá hlášení `npm audit` (minimatch, tar) jsou jen v electron-builderu při sestavení a
  bez jeho nové hlavní verze opravit nejdou - do appky se nedostanou.
- **Okna appky nikam nepřecházejí** (`web-contents-created` -> `will-navigate`): odkaz nebo
  soubor přetažený do okna Kine by jinak načetl cizí stránku do okna, které smí mluvit
  s hlavním procesem (mazat klipy, měnit nastavení). Nová okna (`window.open`) jsou zakázaná,
  dokud si je okno samo nepovolí (odkazy do prohlížeče).
- **IPC jen ze stránek appky**: každou zprávu z okna hlavní proces přijme jen od stránky
  načtené ze souboru v relaci appky (`isAppPageUrl`, src/shared/webGuard.ts) - druhá pojistka
  k té předchozí.
- **Web Kine v okně** (záložka Kine): hlavní stránka smí jen na web - soubor z disku
  přetažený do okna se už neotevře (`isWebPageUrl`).
- **Neošetřená chyba v hlavním procesu** jde do protokolu místo okna „A JavaScript error
  occurred in the main process“, které by hráče uprostřed hry vyhodilo na plochu
  (`uncaughtException`, `unhandledRejection`; stejná chyba nejvýš jednou za minutu).
- **Odkaz `kine://`**: starý nebo cizí odkaz na přihlášení (appka o něj nežádala) a rozbitý
  odkaz už nevyvolají okno s chybou - jen záznam v protokolu.

## Novinky 0.17.2

- **F9 (a ostatní jednoduché zkratky) i ve hrách, které systémové zkratky blokují** (Golf With
  Your Friends a další hry na Unity/SDL, které čtou klávesnici přes raw input s
  `RIDEV_NOHOTKEYS`): na Windows jednoduchou zkratku hlídá navíc i pomocník přes
  `GetAsyncKeyState` (záloha). Když se ozve systémová zkratka i pomocník, platí první
  (`HotkeyDeduper`, 500 ms) - jeden stisk = jeden klip. Zálohu nespustí Alt ani Win navíc
  (Alt+F9 v jiném programu), F-klávesy jdou i s drženým Shiftem/Ctrl (běh, plížení), ostatní
  klávesy jen s přesnými modifikátory (`KINE_HOTKEY_BLOCK`). V okně appky se záloha nepoužije.
  Když zkratku zachytí jen záloha, deník to jednou za hru zapíše.
- **Méně procesoru:**
  - pomocník pro Windows bez podpisu už neběží jako smyčka v PowerShellu - PowerShell jen přeloží
    `KineHelper.cs` (stejný kód jako podepsaný `kine-helper.exe`) a pustí ho; hlídání zkratek po
    30 ms tak skoro nic nestojí. Kdyby se `.cs` nepřeložil, jede původní skript (záloha).
    Pomocník navíc skončí sám, když appka spadne (hlídá stdin jako exe);
  - zvuk z výstupu / hlasový chat (`KineLoopback.cs`): buzení po 10 ms místo 5 ms a posílání po
    ~20 ms místo každého kousku zvlášť - zhruba polovina zpráv do appky a polovina zvukových
    uzlů ve snímací stránce;
  - měřáky zvuku bez výstupního zařízení (`sinkId: 'none'`) - Chromium kvůli nim neotevírá
    zvukový výstup.
- `KineHelper.cs` jen z mscorlib + System.dll (bez `HashSet` ze System.Core) a bez varování -
  test to hlídá stejně, jak překládá Add-Type; nový test pouští skript naostro v PowerShellu.

## Novinky 0.17.1

- **Zvuk hry z konkrétního výstupu** (Záznam -> Zvuk -> „Odkud brát zvuk hry“): kromě výchozího
  výstupu Windows nová skupina **Výstupy** - sluchátka, reproduktory, Oculus… (seznam dává
  pomocník: `KineLoopback.cs` v režimu `list`, název z `PKEY_Device_FriendlyName`). Vybraný výstup
  nahrává pomocník (`KINE_LOOPBACK_DEVICE`), i když není výchozí - Chromium umí jen výchozí.
  Když vybraný výstup zrovna není (vypnutá bezdrátová sluchátka), nahrává se náhradou výchozí
  a appka to řekne; jakmile se vrátí, pomocník přepne zpátky sám. Hlasový chat zvlášť pak
  přeskakuje vybraný výstup místo výchozího (`KINE_LOOPBACK_EXCLUDE`), ať není dvakrát.
- **Mikrofony z nabídky zvuku hry pryč** (jen přes „Ukázat i mikrofony“): mikrofon jako zvuk hry
  nahraje hlas, ne hru - lidi si ho vybírali omylem. Vstupy, které nahrávají zvuk počítače
  (Stereo Mix, VB-Cable, Voicemeeter), zůstávají.

## Novinky 0.17.0

- **Víc úhlů** (přehrávač -> „Víc úhlů“): klip kamaráda ze stejné chvíle na jedné časové ose
  s mým klipem. Úhel jde přidat ze souboru (kamarád ho pošle přes Discord), z odkazu na Kine
  (appka ho stáhne přes `/api/videos/angle-source` + `enable-download`, se stejnými limity jako
  stažení na webu) nebo z vlastních klipů z podobné doby. Appka úhel **sama sladí podle zvuku**
  (`shared/angles.ts`: obálka nástupů zvuku po 10 ms a normalizovaná korelace přes FFT -
  výstřely, hlasy, Discord; když zvuk nic neřekne, podle `creation_time`, kterou teď klipy
  dostávají), posun jde doladit po 0,01 s. Všechny úhly hrají naráz (vybraný velký, ostatní
  v okénkách), klávesy 1-4 / tlačítka přepínají úhel (střih), střihy jdou tahat a mazat
  (Delete). Zvuk jde z jednoho úhlu přes celé video. Uloží se jako nový klip (ffmpeg: každý
  úsek vlastní vstup `-ss/-t`, společný rozměr a snímky, concat; `angleExportArgs`); úsek,
  kde úhel nemá záběr, dostane můj klip. Nejvýš 4 úhly.
- **Spolupráce jako na YouTube** (okno nahrání -> „Spolupráce“): až 3 spolutvůrci (jen
  vzájemný odběr, stejně jako na webu); po přijetí pozvánky se video ukáže i na jejich
  kanálech, do té doby je soukromé. U videa z víc úhlů se autoři klipů z Kine nabídnou sami.
  Pozvánky jdou přes nové `/api/videos/collab-invite`, seznam lidí `/api/videos/collab-candidates`
  (web 0152).
- **Discord jako samostatná zvuková stopa**: s „Hra, mikrofon a chat i zvlášť“ (dřív „Hra
  a mikrofon i zvlášť“) se chat z jiného výstupu nahrává vlastním recorderem (`chat` kousky
  vedle `mic`) a klip má stopy vše / hra / mikrofon / chat. V přehrávači tlačítko **Chat**
  (ztlumí kamarády), v úpravách „Bez chatu“ / „Bez mého hlasu“ - dvojice zdrojů se při
  uložení smíchá do jedné stopy (`trimAudioPlan`), v náhledu ji hraje druhý skrytý
  přehrávač srovnaný s videem. Klip dostane stopu chatu, jen když chat v jeho době opravdu hrál.
- **Odkaz pro Discord jedním klikem**: tlačítko „Odkaz“ i u nenahraného klipu - nahraje ho
  (s upozorněním, že soukromé video kamarádi neotevřou) a po nahrání odkaz sám zkopíruje
  do schránky; u klipu, který se právě nahrává, se odkaz zkopíruje po dokončení.

## Novinky 0.16.1

- **Hlasový chat z jiného výstupu** (Záznam -> Zvuk, „Nahrávat i hlasový chat“, výchozí
  zapnuto): Discord (TeamSpeak, Mumble, Teams…) často hraje do jiného zařízení než výchozího -
  sluchátka zvolená přímo v Discordu, nebo Discord puštěný dřív, než hráč přepnul výstup ve
  Windows (Discord „Výchozí“ změnu nesleduje). Loopback výchozího výstupu ho pak neslyšel.
  Druhý pomocník (`KineLoopback.cs`, `KINE_LOOPBACK_MODE=chat`) projde zvukové relace všech
  aktivních výstupů (`IAudioSessionManager2`), najde výstup, kam hraje chat, a nahrává ho;
  snímací stránka ho přimíchá do stopy hry (`startChatMix`, Web Audio bez výstupu). Hraje-li
  chat do výchozího výstupu, je ve stopě hry už tak - pomocník hlásí „nic“ a nepřidá nic.
  Spouští se jen když běží chat (`src/shared/chatApps.ts`, stejný seznam jako v pomocníkovi);
  spuštění Discordu za běhu snímání rozjede znovu (ne pod nahrávkou zápasu ani ve vysílání).
  S vlastním vstupem (Voicemeeter, VB-Cable) se nepouští.
- **Oprava „HEAD 400“ při nahrávání na Kine**: velikost kusu (tus) se po výpadku sítě
  zmenšovala - Cloudflare ale chce všechny kusy stejně velké (jen poslední může být menší)
  a rozbité nahrávání pak odmítal. Kus je teď pevný pro celé nahrání (`tusChunkSize`: 8-64 MiB
  podle velikosti souboru). Když se ztratí odpověď na poslední kus, appka se zeptá Kine
  (`/api/videos/upload-state`), jestli Cloudflare soubor má - a nenahrává ho zbytečně znovu.
  Místo „HEAD 400“ srozumitelná hláška, technický důvod (text od Cloudflare) v logu.
  Patří k webu z dodávky kine-0151 (bez něj appka jen nahraje znovu od začátku jako dřív).

## Novinky 0.16.0

- **Obraz v obraze** (Záznam -> Obraz v obraze, výchozí vypnuto): druhý monitor nebo okno
  (webka na druhém monitoru, chat, statistiky…) se nahrává zvlášť jako `<klip>.pip.webm`
  (vlastní záznam max 1280×720 30 fps, `ClipPip` v klipu). Nastavuje se jako kamera: poloha,
  velikost, rámeček. V přehrávači lišta **„V klipu“**: kameru i obraz v obraze jde z klipu
  vyhodit (soubor zůstane, jde vrátit) a obraz v obraze **prohodit s hrou** (velký je on, hra
  v okénku). Zapéká se při nahrání na Kine / GIFu / exportu (`editPlan.pipChain`, `trimArgs`).
  Platí i **pro živé vysílání** (skládání ve snímací stránce, `liveCompositor.drawPip`).
- **Rámečky**: šířka (0-24 px při 1080p), barva, nebo **vlastní PNG rámeček** jako na Twitchi -
  zvlášť pro kameru a pro obraz v obraze (`FrameStyle`). Čára přes `drawbox`, u kulaté /
  zaoblené kamery barevný prstenec pod ní, vlastní obrázek přes celý obdélník. Stejně v klipu,
  přehrávači i vysílání. Bílý rámeček už není napevno.
- **Na výšku (9:16) máš plnou kontrolu**: v úpravách klipu jde výřez **chytit a posunout** do
  strany (`cropPos`, `verticalCropFilter`), v exportu na sítě taky (tažením obrazu v náhledu).
  Kamera a obraz v obraze se v exportu na výšku **rozmístí samostatně** - táhneš je v náhledu
  myší, kolečkem / posuvníkem měníš velikost (až přes celou šířku), každou vrstvu jde pro export
  vypnout. Rozložení si appka pamatuje (`SOCIAL_LAYER_DEFAULTS`, `socialExportArgs` s vrstvami
  z čistého záznamu hry).
- **Vlastní hlasové povely** (Záznam -> Hlas -> Vlastní povely, až 6): napíšeš frázi („Kine,
  ulož to“, „save that clip“…), vybereš, co má udělat, a **3× ji řekneš**. Z textu se udělají
  možné výslovnosti (anglická slova ze slovníku CMU `build/voice/en-lexicon.txt.gz`, ostatní
  podle pravidel české výslovnosti s různým přízvukem - `src/shared/voiceCustom.ts`) a model
  ve vlastním krátkém procesu nechá jen ty, které v hlase hráče opravdu slyší (aspoň 2 ze 3
  nahrávek). Nic se nikam neposílá, nahrávky se po naučení zahodí. Krátké fráze (spouštěly by se
  z běžné řeči) appka nevezme.
- **Účet a přezdívka z Klipperu**: kdo nemá účet, vytvoří si ho z appky (registrace na webu se
  vrátí zpět do appky) a hned si zvolí přezdívku (stejná pravidla jako web). V appce, na
  vodoznaku a na závěrečné kartě exportu je **@přezdívka, nikdy e-mail** (e-mail v Účtu jen
  napůl - okno bývá vidět ve vysílání). Náhradní jméno `user_xxxxxxxx` z id účtu.
- **Rychlý ovladač vysílání** (Živě -> „Rychlý ovladač“, volba): velká tlačítka na scény,
  „Hned jsem zpět“, mikrofon, kameru ve scéně, obraz v obraze (jen pro vysílání), klip,
  nahrávku zápasu a chat. Jde otevřít i v **malém okně navrchu** (pro hraní na jednom monitoru).
- **Přehlednější nastavení**: oddíly Záznamu ve skupinách (Ovládání / Co je v klipu / Počítač).

## Novinky 0.15.0

- **Hlasové povely („Kine, clip that“)** - Záznam -> Hlas, výchozí vypnuto. Řekneš „Kine, clip
  that“ a klip se uloží sám (jako zkratka). Další povely: „Kine, start / stop recording“
  (nahrávání celého zápasu), „Kine, next scene“ a „Kine, be right back“ / „Kine, I'm back“
  (ve vysílání). Na rozdíl od Medalu (rozpoznávání řeči z Windows, jen angličtina USA jako jazyk
  systému) se rozpoznává **přímo v appce** a na jazyku Windows nezáleží:
  - Model pro hledání klíčových slov (`build/voice`, sherpa-onnx zipformer zh-en 3M, ~5,4 MB,
    Apache-2.0, fonémy ARPAbet) běží ve vlastním procesu (`utilityProcess`,
    `src/main/voiceWorker.ts`, WebAssembly z npm `sherpa-onnx`), takže hlavní proces nic nezdrží
    a pád rozpoznávání appku neshodí (3 pokusy za 10 min, pak stav „nefunguje“).
  - Poslouchá **jen mikrofon hráče**: snímací stránka z jeho stopy dělá AudioWorkletem 16 kHz
    po 100 ms (`src/renderer/voiceWorklet.ts`, `voiceTap.ts`, kontext bez výstupu) - zvuk hry a
    kamarádi z Discordu se k rozpoznávání nedostanou. Ticho se modelu nedává (hlídání hlasitosti
    s 0,4 s zpětně), takže když hráč mlčí, proces skoro nic nedělá; při řeči ~3 % jednoho jádra.
  - Fráze jsou zapsané hláskami s víc výslovnostmi („Kine“ jako [kajn], [kyne] i [kíne], „that“
    i s českým [det], navíc „klipni to“) - `src/shared/voice.ts`. Citlivost nízká / normální /
    vysoká (`maxActivePaths` 8 / 16 / 24). Ověřeno na stovkách syntetických vět (různé hlasy,
    šum): normální citlivost chytí ~85 % povelů a hovor bez „Kine“ nespustí.
  - **Vyslovený povel se v klipu ztlumí** (výchozí zapnuto): model vrátí časy hlásek, z nich se
    spočítá, kdy fráze zazněla (hodiny počítače), a při slepení klipu dostane mikrofon na tu
    chvilku `volume` s náběhy 60 ms (`micMuteFilter` v `editPlan.clipMuxArgs`, `voiceMuteWindow`).
    Hra a obraz zůstanou.
  - Nic se nenahrává ani neposílá; zvuk žije jen v paměti po dobu rozpoznání. Poslouchá se jen,
    když běží zásobník (jinak mikrofon není otevřený); proces s modelem se po konci snímání zavře.
  - V nastavení stav (poslouchám / načítám / chybí mikrofon) a „Slyšel jsem „Kine, clip that“ -
    hotovo“, takže jde hned vyzkoušet. Okénko u klipu má „· hlasem“.
- **Export na sítě** (přehrávač -> Export): kopie klipu pro **Shorts · TikTok · Reels**
  (1080×1920, rozmazané pozadí nebo výřez vlevo / uprostřed / vpravo) nebo **YouTube** (rozměr
  klipu), do složky `Export` vedle klipů (do knihovny nepatří, jako GIF). V úpravách s vybraným
  úsekem se exportuje jen ten.
  - **Vodoznak Kine** v rohu (logo, „Kine“ a **@jméno tvůrce** - Medal má jen svoje logo), roh jde
    vybrat; na výšku dál od okrajů, kde má TikTok popis a tlačítka. **Závěrečná karta** 2,5 s jako
    u TikToku: poslední snímek se podrží, rozmaže a ztmaví a rozsvítí se logo se září v barvě Kine,
    @jméno, „Klipnuto v Kine“ a playkine.com; zvuk klipu krátce dozní. Obojí jde vypnout.
  - Vodoznak a kartu kreslí okno (písmo appky, barva hráče) a ffmpeg je jen položí do videa
    (`editPlan.socialExportArgs`: `tpad` + `boxblur` + `drawbox` + `overlay` s `enable`, `fade`
    karty, `afade` + `apad`), H.264 + AAC s faststart. Náhled v okně počítá polohu stejně jako
    ffmpeg (`src/shared/social.ts`).
  - Po exportu: Ukázat ve složce, Zkopírovat popis (název, „Klipnuto v Kine: <profil na Kine>“,
    #kine #hra #gaming, na výšku #shorts) a tlačítka TikTok / YouTube Shorts / Instagram Reels
    (YouTube): popis jde do schránky, soubor se ukáže ve složce a otevře se stránka nahrávání.
    Přímé nahrání přes API YouTube / TikToku by chtělo jejich schválení appky - zatím takhle.
  - Odkazy a adresa na kartě jsou vždy www.playkine.com (i když appka ještě běží na staré adrese
    vercel.app - `publicSite`).
- Testy: `tests/voice.test.mjs` (hlásky v modelu, časy fráze, ztlumení doopravdy ve ffmpeg,
  **skutečné rozpoznávání** nahrávky `tests/fixtures/voice-commands.wav`: povely ano, hovor ne,
  časy ±0,45 s), `tests/social.test.mjs` (rozměry, poloha vodoznaku okno = ffmpeg, popis,
  export doopravdy: pixel vodoznaku, karta, délky). E2E: `KINE_TEST_VOICE=<wav>` (falešný
  mikrofon Chromia přehrává povely -> model, klip uložený hlasem, úsek ke ztlumení) a
  `KINE_TEST_SOCIAL=1` (přehrávač -> Export -> soubory na výšku i na šířku, snímky).

## Novinky 0.14.1

- **Chyba "HEAD 400" při nahrávání klipů opravená**: odkaz na nahrávání u Cloudflare platil jen
  30 minut. Appka nahrávání během hraní pozastaví, takže po delší hře (nebo u pomalého nahrávání
  velké nahrávky) navazovala na prošlý odkaz - Cloudflare odpověděl 400 a klip skončil chybou.
  Teď si appka při 400 / 404 / 410 od Cloudflare vezme od Kine nový odkaz a nahraje klip znovu
  od začátku (staré místo na Kine uvolní) - jednou, sama, bez chyby (`uploadLinkGone`
  v `src/main/uploader.ts`). Web Kine od dodávky 0148 dává odkazy platné skoro 6 hodin.
- Testy: dva nové případy v `tests/uploader.test.mjs` (prošlý odkaz po hře; prošlý i nový
  odkaz = jen jeden nový pokus a pak chyba).

## Novinky 0.14.0

Co se nahrává je teď vidět a jde přepnout - monitor, nebo jen jedna aplikace (jako sdílení
obrazovky na Discordu) - a vysílání má scény:

- **Co se nahrává** (Záznam → Kvalita, nahoře): živý náhled toho, co jde do klipů (malý obrázek
  dvakrát za sekundu, jen když je okno vidět), co se právě nahrává a tlačítko **Vybrat monitor
  nebo aplikaci**. Okno výběru má záložky Obrazovky / Aplikace s náhledy (okna appky samotné
  v něm nejsou). Monitor i aplikace se přepnou **bez nového startu snímání**: zvuk běží dál,
  zásobník zůstává (pokračuje novou generací - klip hned po přepnutí na jiné rozměry začne až od
  přepnutí, jako když hra změní rozlišení) a vysílání se nepřeruší. Dřív změna monitoru
  zásobník smazala a vysílání na pár vteřin vypadlo.
- **Aplikace, která není otevřená** (zavřela se, po restartu PC ještě neběží): nahrává se hlavní
  monitor, appka to řekne a každých 5 s zkouší, jestli se aplikace otevřela - pak se na ni
  přepne sama. Okno se po restartu aplikace najde podle názvu (u prohlížeče podle části za
  poslední pomlčkou, "Stránka - Opera"). Zvuk se i u jedné aplikace nahrává z celého počítače.
- **Scény vysílání** (záložka Živě, panel Co jde do vysílání - teď hned pod stavem vysílání):
  tlačítka scén, živý náhled toho, co opravdu vidí diváci (během vysílání přímo z vysílání),
  úprava scény (název; co ukazuje: hru / aplikaci, jen kameru, text na obrazovce; vlastní obraz
  - jiný monitor nebo aplikace; kamera v rohu), přidat (až 8) / smazat. Výchozí scény: Hra,
  Jen kamera, Začínáme za chvíli. Přepíná se kliknutím, zkratkou **Další scéna** nebo v liště
  (Scéna ▸). Bez vysílání tlačítko vybere scénu, kterou vysílání začne. Scéna s vlastním obrazem
  přepne snímání jen během vysílání, po konci se vrátí na to, co je v Záznamu. "Hned jsem zpět"
  zůstává zvlášť nad každou scénou.
- Vysílání drží rozměry proudu: obraz jiného zdroje se do nich vejde celý (černé pruhy po
  stranách), vysílání, které začíná na aplikaci, má plátno 16:9 podle kvality. Obrazovka
  s textem (scéna i "Hned jsem zpět") se pošle hned i když obraz stojí - dřív čekala na
  pohyb ve hře.
- Kód: `src/shared/scenes.ts` (čistá logika - zdroje, scény, hledání okna), `src/renderer/sourcePicker.ts`
  (okno výběru, náhled), povel `source` a náhled v `src/renderer/capture.ts`, `setSource`
  a scény v `src/renderer/liveCompositor.ts`, přepínání v `src/main/main.ts`
  (`applyCaptureSource`) a `src/main/capture.ts` (`switchSource`). Náhled snímky ze snímání
  nedrží (jen je hned zmenšeně překreslí) - držet je vyčerpá zásobu snímků a obraz se zastaví.
- Testy: `tests/scenes.test.mjs`; samočinná zkouška se správcem oken (`KINE_TEST_WM=1 bash
  tests/e2e.sh`, potřebuje openbox) nahrává cizí okno, přepíná scény za vysílání a hlídá, že
  vysílání nevypadne (největší mezera mezi snímky při přepnutí 73 ms).

## Novinky 0.13.6

Oprava „sekání“ zvuku v klipech (hlášení: seká se všechno kromě VP8):

- **Kousky zásobníku se skládají přesně**: délka každého dvousekundového kousku v klipu je
  teď čas do začátku dalšího kousku. Dřív se brala délka ze seznamu ffmpeg (od prvního do
  posledního snímku), která vychází o pár až desítky ms jinak - nejvíc u VP9 (až ~60 ms),
  u H.264 ~10 ms, u VP8 skoro vůbec. Každý spoj tak posunul zbytek klipu: obraz na spoji
  poskočil, zvuk dostal překryv a mikrofon (samostatný proud) se proti obrazu za 20 s
  posunul až o desetiny sekundy. Když odstup nedává smysl (chybějící kousek, jiná
  generace), bere se délka ze seznamu jako dřív (`pieceDuration` v `src/main/segments.ts`).
- **Zvuk se při stavbě klipu nesrovnává po milisekundách**: časové značky zvuku z Chromia
  kolísají o milisekundy až desítky ms (zvuk Windows chodí po kouscích, při zátěži později)
  a ffmpeg (`aresample`) je srovnával už od 10 ms - vkládal ticho a ořezával zvuk mnohokrát
  za sekundu. Týkalo se to klipů, kde se zvuk znovu kóduje: vždy H.264 (mp4 + AAC), u VP8
  a VP9 s mikrofonem nebo změněnou hlasitostí. Srovnává se teď až od 100 ms - skutečné
  mezery (výpadek zvuku, nová generace po klipu) se tichem doplní dál (`src/main/editPlan.ts`).
- Ověřeno na stejné nahrávce s rozkolísanými značkami: dřív 276 skoků ve zvuku, teď 0.
  Zkouška celé appky (zvuk hry přes pomocníka, klip 20 s): dřív 191 skoků a 40 krátkých
  výpadků (zhruba každé 0,3 s), teď žádné pravidelné - zbylé jednotlivé jen ve chvílích,
  kdy byl zkušební počítač přetížený.
- Klipy uložené dřív zůstávají, jak jsou - oprava platí pro nové klipy.
- Testy: nové případy v `tests/segments.test.mjs`, upravené `tests/editPlan.test.mjs`.

## Novinky 0.13.5

Bezpečnostní vydání (z bezpečnostní kontroly appky):

- **Web Kine v appce má pravidla od startu**: záložka Kine i okno s chatem vysílání (relace
  `persist:kine-web`) mají pravidla oprávnění nastavená hned při startu - dřív je dostala až
  záložka Kine, takže v Kine Clipperu (záložku nemá) dostal chat od Electronu cokoli. Kamera
  a mikrofon jen hlavní stránce Kine; oznámení, schránka a celá obrazovka jen Kine; všechno
  ostatní (i otevírání jiných protokolů systémem) nikdo (`src/shared/webGuard.ts`).
  Přesměrování serverem (`will-redirect`) hlídá stejné pravidlo jako odkazy, vložené rámce
  (`will-frame-navigate`) smí jen na web. Oficiální adresy Kine se berou jako Kine.
- **Klíč vysílání se neukáže**: chyby ffmpeg (adresa `rtmps://…/live/<klíč>`) v protokolu,
  důvod pádu vysílání v okně i „Zkopírovat diagnostiku“ klíč skryjí (`src/shared/redact.ts`).
- **index.json ve složce s klipy appka nebere naslepo** (složku může sdílet síť, cloud nebo
  jiný účet na druhém disku): klip i kamera musí ležet ve složce s klipy, náhled tam nebo ve
  složce s náhledy - jinak se záznam při načtení vynechá a nic se nemaže. Rozjeté nahrávání
  naváže jen na adresu u Cloudflare. „Otevřít“ pustí jen video ze složky s klipy.
- Kontroly cest (poslat na Discord, ukázat ve složce, mazání v koši) přes `path.relative`
  a skutečnou cestu místo začátku textu; složku s klipy z okna mění jen dialog.
- Zabalená appka nebere zkušební proměnné (`KINE_TEST`, `KINE_FFMPEG`, `KINE_USER_DATA`).
- Linux bez klíčenky: přihlášení se nezapisuje nešifrovaně, drží se jen v paměti (po restartu
  appky je potřeba se přihlásit znovu).
- Vydání: `DESKTOP_DOWNLOAD_BASE` musí být https; joby Linux a macOS nenechávají token gitu
  v `.git/config`. Kontrola podpisu aktualizací se po nastavení podpisu zapne jedním řádkem
  (`VERIFY_UPDATE_SIGNATURE` v `scripts/publish-config.mjs`).
- Testy: `tests/redact.test.mjs`, `tests/webGuard.test.mjs`, `tests/safePath.test.mjs`,
  nové případy v `tests/clips.test.mjs` a `tests/publishConfig.test.mjs`.

## Novinky 0.13.4

- **Vysílání z jiného monitoru**: v záložce **Živě** (oddíl Jak se vysílá) je výběr
  monitoru - dřív šlo vysílat jen hlavní obrazovku (výběr byl schovaný v nastavení
  snímání). Je to stejné nastavení jako pro klipy (vysílání i klipy jdou z jednoho
  snímání); změna během vysílání obraz na pár vteřin přeruší (snímání se rozjede
  znovu, vysílání se samo znovu připojí). Seznam monitorů se obnoví při otevření
  záložky Živě / Nastavení (monitor připojený až po spuštění appky).
- **Výběr monitoru i bez display_id**: na některých Windows (dvě grafiky, notebook +
  monitor) Electron u zdrojů obrazovky nevyplní `display_id` a snímal se vždy první -
  teď se v tom případě vezme zdroj podle pořadí monitorů (`src/shared/displayPick.ts`,
  hlavní proces i starší cesta snímání).
- Testy: unit testy výběru monitoru (`tests/displayPick.test.mjs`).

## Novinky 0.13.3

- **Přihlášení jen přes prohlížeč**: e-mail a heslo přímo v appce jsou pryč. Web Kine
  má ochranu proti botům (Cloudflare Turnstile, hlídá ji Supabase) - po jejím zapnutí by
  přihlášení heslem v appce stejně nešlo. „Připojit přes prohlížeč“ otevře Kine
  (`/connect`), hráč se tam přihlásí (heslo + ověření) a appka dostane vlastní relaci.
  Appka tak heslo vůbec nevidí; v hlavním procesu už není ani obsluha `auth:loginPassword`.
  Mobilní appka se přihlašuje stejně (beze změny).

## Novinky 0.13.2

- **macOS se zase staví**: univerzální (Intel + Apple Silicon v jednom) sestavení padalo -
  `ffmpeg-static` má v `node_modules` jen binárku pro procesor runneru (Apple Silicon) a
  `@electron/universal` ji neumí spojit; Intel Mac by navíc dostal špatnou. Teď se staví
  **zvlášť x64 a arm64** (`Kine-Mac-x64.dmg`, `Kine-Mac-arm64.dmg`, zip pro aktualizace,
  jeden `latest-mac.yml`), workflow stáhne ffmpeg pro obě architektury z vydání balíčku
  `ffmpeg-static` do `build/ffmpeg/darwin-<arch>` a electron-builder ho přibalí podle
  architektury (`extraResources`, `src/main/ffmpeg.ts` ho na macOS bere z `resources/ffmpeg`);
  krok „Kontrola souborů“ ověří architekturu binárky v každé appce. Appka při kontrole
  verze posílá `mac` / `mac-intel` (web `/api/desktop/latest` -> `downloads`).
- **Pojistky Electronu (fuses)** v zabalené appce (`electron-builder.yml`): appku nejde
  spustit jako holý Node (`ELECTRON_RUN_AS_NODE`), nejde do ní připojit ladicí program
  (`--inspect`), nečte `NODE_OPTIONS`, kód se bere jen z `app.asar` a jeho neporušenost se
  při startu kontroluje (Windows, macOS); cookies vloženého webu Kine šifrované klíčem
  systému. Testy a vývoj (`electron .`) běží dál bez pojistek.
- **Plynulejší okno**: průběh nahrávání (každý kus tus) a zpracování u Cloudflare se do
  seznamu klipů zapisuje a oknu hlásí nejvýš jednou za 600 ms (`Library.setUpload`), a
  okno při něm vymění jen dotčené karty (`patchClipCards`) místo překreslení všeho -
  u stovky klipů to trhalo, hlavně s otevřeným přehrávačem. Průběh stahování aktualizace
  překresluje nejvýš dvakrát za sekundu. Karty klipů mimo obrazovku se nekreslí
  (`content-visibility: auto`).

## Novinky 0.13.1

- **Přehrávač a úpravy (podle hlášení z Kine Clipperu)**: hlavička přehrávače je
  vždycky jeden řádek - tlačítka se nelámou do dvou řádků (`white-space: nowrap`,
  zkracuje se název), v užším okně zůstanou u „Otevřít v přehrávači systému“ a
  dalších jen ikony (`.lbl` + media queries). Scéna s videem se už nesmrskne
  (`flex: none`): dřív se při dlouhém panelu úprav stlačila na 200 px, video z ní
  přečuhovalo přes hlavičku i přes časovou osu a ovládání „plavalo“ uprostřed
  obrazu. V úpravách je ovládání (přehrát, hlasitost, čas, zvuk hry / mikrofon,
  celá obrazovka) **pod videem**, ne přes obraz, a bez vlastního posuvníku -
  časová osa je jen jedna, ta s úchyty (klik / tažení po ní = posun přehrávání);
  přes celou obrazovku zůstává běžné ovládání přes obraz. Video je v úpravách
  nižší na malém okně (`clamp(220px, 100vh - 520px, 50vh)`).
- **Kolečko myši v úpravách**: panel úprav (`.trim`) roluje sám (`overflow-y:
  auto`), nahoru i dolů; okno přehrávače má `overflow: clip`, takže ho zaostření
  pole (hledání GIFů, text překryvu) už neposune a člověk nezůstane „zamčený dole“
  bez možnosti vyrolovat zpátky.
- Testy: e2e `editLayoutOk` (hlavička do 60 px a vidět, video celé ve scéně,
  ovládání pod videem, posuvník schovaný, osa pod ovládáním, okno neodrolované)
  a `trimWheelOk` (skutečné kolečko myši nad panelem: dolů i zpátky nahoru, okno
  samo stojí).

## Novinky 0.13.0

- **Linux a macOS**: `release.yml` staví vedle Windows i Linux (AppImage +
  deb, `Kine-Linux.*`, `Kine-Clipper-Linux.*`) a macOS (dmg + zip,
  univerzální pro Intel i Apple Silicon, `Kine-Mac.*`) pro obě appky a nahrává
  je do stejného vydání na GitHubu i do R2 (`full/`, `clipper/`). Web nabízí
  stažení podle systému (`/download` s přepínačem, `/download/mac`,
  `/download/linux[?format=deb]`, `/api/desktop/latest` -> `downloads`).
  macOS je bez podpisu Apple (Developer účet zatím není): první otevření přes
  Nastavení systému -> Soukromí a zabezpečení -> Přesto otevřít; appka po
  startu hlídá povolení Záznam obrazovky (`checkMacPermissions`) a odkáže do
  nastavení systému. Aktualizace: Linux AppImage přes electron-updater
  (`latest-linux.yml`), deb a macOS jen ručně - appka hledá novou verzi na
  webu Kine a nabídne stažení (`manualOnly` v `updater.ts`).
- **Zvuk hry mimo Windows**: Linux ze vstupu „Monitor of …“ (PipeWire /
  PulseAudio), macOS z virtuálního zařízení (BlackHole, Soundflower, Loopback) -
  `loopbackInputTrack` v `renderer/capture.ts`; bez něj nastavení řekne, co
  zapnout (`audioNoLoopbackLinux` / `audioNoLoopbackMac`). Linux s Waylandem
  snímá přes PipeWire (`WebRTCPipeWireCapturer`), spouštění se systémem přes
  `~/.config/autostart/kine-<varianta>.desktop`, poznání hry z celé příkazové
  řádky (`parsePsLinux` - `comm` zkracuje na 15 znaků, hry přes Proton / Wine
  jako `*.exe`).
- **GIFy z Kine v překryvech**: tlačítko GIF v úpravách hledá GIFy přes Kine
  (`/api/gifs/search` - Giphy přes server, jen pro přihlášené, „Powered by
  GIPHY“), vybraný se stáhne do `userData/overlays` (jen z giphy.com, do
  15 MB, nechává se posledních 40) a položí do klipu jako překryv; vlastní
  soubor zůstává. Od kdy do kdy je překryv vidět (od - do) je v editoru od
  0.12.0.
- Kopie k nahrání s kamerou zvlášť se překódovává s nižší prioritou (`low`).
- Mobil: Kine Clipper pro Android je vlastní repo `kine-mobile` (web zná
  hlavičku `X-Kine-App: android/<verze>` a `/connect?app=mobile`).

## Novinky 0.12.0

- **Překryvy v úpravách klipu**: text, vlastní obrázek (PNG / JPG / WebP / BMP)
  nebo GIF kamkoli do obrazu - až 8 najednou; tažením se posouvají, rohem
  zvětšují, každý může být vidět celou dobu nebo jen od - do. Text se kreslí
  v okně (písmo Inter, styly) do PNG, obrázky a GIFy pokládá ffmpeg
  (`main/editPlan.ts` - `overlayFilter`, GIF ve smyčce `-stream_loop -1`,
  obrázek `-loop 1`, polohy jako podíly výsledného obrazu, takže sedí i u
  výřezu na výšku). Obrázek jde jen z dialogu appky (ne libovolná cesta
  z okna), nejvýš 60 MB. Panel úprav je přeskládaný do rámečků Výstup
  (formát, výřez, rychlost) a Překryvy.
- **Kamera v klipech podle sebe**: velikost posuvníkem 8-60 % šířky
  (`clipCameraScale`), kamera se v náhledu nastavení dá přetáhnout kamkoli
  (`clipCameraX` / `clipCameraY`; „Zpátky do rohu" vrátí roh). Stejná čísla
  bere nahrávání (`shared/liveLayout.ts` - `cameraRect` s vlastní šířkou a
  polohou), náhled, přehrávač i zapečení.
- **Kamera zvlášť** (Záznam -> Kamera -> „Nahrávat kameru zvlášť"): místo
  skládání do obrazu se kamera nahrává třetím recorderem (jen obraz, VP9/VP8)
  do vlastních kousků (`c%05d.mkv`, `cam.csv`) a při uložení klipu se slepí
  bez překódování do `<klip>.camera.webm` vedle klipu (`CaptureBuffer.muxCamera`
  - stejné zarovnání podle hodin jako mikrofon, `planClip`; událost
  `camera-started` říká, od kdy kamera jede, když naběhla později než obraz).
  Klip má v knihovně `camera` (soubor, offset, poloha, šířka, tvar, zrcadlo).
  V přehrávači je kamera druhé video přes obraz (`player-cam`), hraje v rytmu
  s klipem (čas, rychlost, hraje / stojí), tažením se posouvá a rohem zvětšuje
  KDYKOLI - i u klipů z minulého týdne; poloha se uloží ke klipu
  (`clips:setCamera`). Do obrazu se kamera zapéká až tam, kde musí být jeden
  soubor: kopie k nahrání na Kine, Discord, sestřih, GIF (`bakedFileFor` -
  překódování, kopie v `upload-cache` platí do další změny) a úprava klipu
  (nový i přepsaný klip má kameru v obraze a soubor kamery už ne). Filtr
  `cameraChain`: čas (offset, začátek výběru, rychlost), zrcadlo, výřez pro
  kruh, velikost, tvar maskou z jednoho snímku (`color` + `geq` + `loop` +
  `alphamerge` - výraz se počítá jednou, ne pro každý snímek). Koš bere
  soubor kamery s klipem (a zpátky). Vypnuto (výchozí) = kamera v obraze hned
  jako dřív.
- **Aktualizace samy** (Obecné -> „Aktualizace samy", výchozí zapnuto):
  stažená novější verze se nainstaluje sama nejpozději 14 dní od chvíle, kdy
  ji appka poprvé viděla (`update-seen.json`, `autoInstallDue`), a to jen v
  klidné chvíli - bez hry, nahrávání, vysílání, ukládání a bez otevřeného
  nastavení; kontrola každou půlhodinu a po konci hry. Když Kine verzi odmítne
  (426, zastaralá), instaluje se hned, jakmile je stažená. Instalace je ta
  samá viditelná jako dřív (okno instalátoru, appka se pak spustí znovu) -
  žádná tichá při vypínání (ta jednou appku smazala). Vypnuto = jen upozornění
  jako dřív.
- **Vydání**: zabalená appka se staví zmenšená (esbuild `minify` +
  `keepNames`, `KINE_RELEASE=1` v `release.yml`) - menší instalátor a kód
  bez komentářů; starší vydání na GitHubu se po nahrání nového smažou (ke
  stažení je jen poslední; značky zůstávají). Co kdo smí (Klipy Plus, reklamy,
  limity) rozhoduje Kine na serveru a nejstarší povolenou verzi hlídá
  `minDesktopVersion` - to je skutečná pojistka, zmenšení kódu jen ztěžuje
  čtení.
- Testy: `tests/editPlan.test.mjs` (překryvy a kamera - argumenty i opravdový
  ffmpeg), `tests/liveLayout.test.mjs` (vlastní šířka a poloha),
  `tests/clips.test.mjs` (koš se souborem kamery), `tests/settings.test.mjs`,
  `tests/updater.test.mjs` (14 dní, soubor „viděno"); e2e `clipCameraSeparateOk`
  (kamera v souboru vedle klipu, zapečení vpravo dole / po přesunu vlevo
  nahoře, úprava, přehrávač s tažením, koš) a `overlayUiOk`.

## Novinky 0.11.1

- **Zrušit / Znovu u nahrávání** (karta klipu, hlavička přehrávače): rozjeté,
  čekající i pozastavené nahrávání jde zrušit (`Uploader.cancel` - klip
  zůstane nenahraný, nic se nenavazuje) a zaseknuté zkusit znovu od začátku
  (`Uploader.restart` - jede hned, i během hraní, se stejným nastavením).
  Zrušené i nepovedené nahrávání appka řekne Kine (`/api/videos/cancel-upload`),
  takže tam přestane držet místo mezi rozpracovanými; dřív jeden nepovedený
  pokus blokoval další nahrávání až do vypršení lístku (24 h).
- **Dva pruhy nahrávání**: klipy (do 5 minut) a dlouhá videa / nahrávky
  zápasů (`uploadLane`). V každém jede jedno nahrávání po druhém, ale klip už
  nikdy nečeká, až se dohraje hodinová nahrávka.
- Čekání na Kine při přípravě a uložení nahrávání má strop 60 s (dřív mohl
  zaseknutý dotaz zastavit celou frontu) a jde ho přerušit (hra, Zrušit).
- Testy: `tests/uploader.test.mjs` (pruhy, Zrušit rozjeté / čekající /
  pozastavené, Zkusit znovu, uvolnění nepovedeného pokusu).

## Novinky 0.11.0

- **Verze appky v každém dotazu na Kine** (`X-Kine-App: clipper/0.11.0` -
  `shared/kineClient.ts`): Kine pozná zastaralou appku a nepustí ji nahrávat
  ani vysílat (odpoví 426). Appka pak ukáže upozornění „aktualizuj" (O appce)
  a hned hledá aktualizaci. Nejstarší povolenou verzi hlásí i
  `/api/desktop/config` (`minDesktopVersion`). Starší verze hlavičku neposílají
  a Kine je pozná podle toho, že volají z Node.js - po vydání 0.11.0 musí
  aktualizovat.
- **Jen oficiální Kine**: zabalená appka mluví jen s www.playkine.com (a
  starší kine-lac.vercel.app); jiná adresa v nastavení se vrátí. Vývoj
  (nezabalená appka) a testy můžou cokoli. Předplatné tak nejde „zapnout"
  vlastním falešným webem.
- **Klipy Plus hlídá i appka**: konec předplatného (`planUntil`) - po něm se
  hned vrátí 60s klipy a ruční nahrávání, i bez spojení s Kine; strop délky
  klipu od serveru nejvýš 5 minut, bez Plus vždy 60 s. Předplatné se ověřuje
  každou hodinu (dřív 6 h).
- **Přihlášení po výpadku**: když Kine / Supabase při startu neodpovídá, appka
  hráče neodhlásí (relace je na disku) a přihlášení obnoví, jakmile Kine
  odpoví - dřív se tvářil jako odhlášený až do restartu appky.
- **Délka klipu do nahrání**: Kine podle ní hlídá limity nahrávání a u
  Cloudflare rezervuje jen tolik místa, kolik klip opravdu má.
- Nezveřejněné záznamy vysílání Kine maže po pár dnech (texty v appce).
- Testy: `tests/kineClient.test.mjs` (hlavička, oficiální adresy, verze,
  426 -> upozornění, délka klipu, konec Klipy Plus).

## Novinky 0.10.9

- **Kamera v klipech** (Záznam -> Kamera, výchozí vypnuto): obraz z kamery se
  do záznamu skládá rovnou při nahrávání (`renderer/capture.ts` -
  `startClipCamera`, stejné skládání jako kamera ve vysílání -
  `renderer/liveCompositor.ts`). Kamera je ve STEJNÉM snímku jako hra, takže
  v klipu sedí přesně (nic se dodatečně nezarovnává a klip se při uložení
  znovu nekóduje). Výběr kamery, roh, velikost, tvar, zrcadlo a náhled; poloha
  / velikost / tvar / jiná kamera se mění za běhu povelem `clip-camera` (bez
  restartu zásobníku), zapnutí / vypnutí snímání rozjede znovu (jako změna
  kvality). Vypnutá = kamera se vůbec neotevře. Stav (zapíná se / nahrává se
  / nejde) je v nastavení; nejde-li (obsazená, odpojená), nahrává se dál bez ní,
  upozornění jednou a nový pokus každých 15 s. Vysílání bere obrazovku bez
  téhle kamery (má svou scénu). Když obraz hry stojí (snímání pak nové snímky
  neposílá), skládání kameru dokresluje samo - v záznamu ani ve vysílání
  nezamrzne (časy snímků jen rostou). Odpojená kamera zmizí z obrazu (dřív
  ve vysílání zůstal zamrzlý obličej).
- **Nahrát na Kine i během hraní**: „Nahrát hned" u klipu, který čeká na konec
  hry (karta v knihovně i lišta přehrávače), ho pošle hned (`uploader.enqueue`
  s `now` - vynucené nahrání hra nepozastaví, jen chybějící připojení).
  Automatické nahrávání během hry dál čeká.
- **Hlavička přehrávače u klipu**: hvězdička (Oblíbené) a Nahrát na Kine (stav
  nahrávání / „Nahrát hned") přímo v liště nad klipem.
- Testy: e2e `clipCameraOk` (falešná kamera Chromia: kamera vpravo dole v klipu,
  přesun doleva nahoru za běhu bez restartu, kamera se v klipu hýbe, vypnutí),
  `playerHeadOk` (hvězdička mění oblíbené, Nahrát, „Nahrát hned" v liště i na
  kartě), `settingsSectionsOk` (Záznam má šest oddílů), unit testy nastavení
  kamery a vynuceného nahrávání během hry.
