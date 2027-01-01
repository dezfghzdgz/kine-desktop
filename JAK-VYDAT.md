# Jak vydat Kine do PC (a jak ho dostat k lidem bez GitHubu)

Repo `kine-desktop` už na GitHubu máš a první vydání (v0.1.0) proběhlo.
Tady je, co dělat dál: **A)** nahrát novou verzi kódu, **B)** zapnout
stahování z našeho úložiště místo GitHubu, **C)** podpis, aby Kine pustilo
Inteligentní řízení aplikací ve Windows 11 (a nevarovaly antiviry a SmartScreen).

## A) Nová verze (přes web GitHubu, bez gitu)

1. Rozbal `kine-desktop-zdroj.zip` do složky v počítači.
2. Na GitHubu otevři repo **kine-desktop** → **Add file** → **Upload files**.
3. Ve Windows otevři rozbalenou složku, označ **všechno** v ní (Ctrl+A)
   a přetáhni to do okna prohlížeče. Soubory se stejným názvem se přepíšou,
   nové se přidají.
4. Dole **Commit changes** (klidně s popisem „v0.2.0“).
5. Skryté složky (`.github`) se přetažením nahrají taky – ale kdyby ne,
   otevři v repu `.github/workflows/release.yml` → tužka (Edit) → vlož
   obsah stejného souboru z balíčku → Commit.
6. **Actions** → **Vydání** → **Run workflow** → **Run workflow**.
   Za ~10 minut je v **Releases** verze podle `package.json`
   (teď `0.5.0`) se soubory `Kine-Setup.exe` (appka **Kine** = Kine do PC),
   `Kine-Clipper-Setup.exe` (appka **Kine Clipper** = jen klipovač),
   `latest.yml` a `clipper.yml`.

Každá další verze: v `package.json` zvedni `"version"`, nahraj soubory,
Run workflow. Nainstalovaným appkám se nová verze stáhne na pozadí (až
když se nehraje) a nainstaluje po ukončení.

**Jak workflow vydává (od 0.7.0).** Instalátory se jen postaví
(`--publish never`) a na GitHub je nahraje `gh release upload --clobber`
(až třikrát, přepíše staré). Dřív to dělal electron-builder sám a při
opakovaném běhu stejné verze soubor smazal a nový už nenahrál – tak
zůstalo vydání 0.6.0 bez `Kine-Setup.exe` a `latest.yml` a appka hlásila
„Aktualizace se nepodařilo zkontrolovat“. Krok „Kontrola souborů“ navíc
hlídá, že všech pět souborů existuje, a v **Summary** běhu je seznam
toho, co ve vydání leží. Workflow se nespouští dvakrát naráz
(`concurrency`). Když je `DESKTOP_DOWNLOAD_BASE` nastavené, ale chybí
klíče k R2, krok R2 se přeskočí s varováním – vydání na GitHubu tím
nepadá.

**Kontrola aktualizací v appce** zkouší postupně: odkud byla appka
postavená (R2, nebo GitHub), pak GitHub Releases přímo, a nakonec se
zeptá webu Kine (`/api/desktop/latest`) – když ani automatické stažení
nejde, ukáže aspoň „Je venku verze X“ s tlačítkem ke stažení. Důvod
neúspěchu je vidět v záložce O appce i v protokolu (`kine.log`).

**Dvě appky z jednoho kódu.** Workflow staví instalátor dvakrát:
`scripts/publish-config.mjs` vyrobí `electron-builder.generated.yml`
(Kine: název „Kine“, ikona trojúhelník, `cz.kine.desktop`) a
`electron-builder.clipper.yml` (Kine Clipper: název „Kine Clipper“, ikona
se svorkami, `cz.kine.clipper`, vlastní složka s nastavením). Appka pozná,
která je, z `kineVariant` v zabaleném `package.json` (`src/main/variant.ts`);
Kine do PC má Kine v okně, Kine Clipper jen klipuje. Když běží obě naráz,
klipovač se sám vypne (je součástí Kine do PC). Instalátor je jen anglicky
(jednojazyčný NSIS) – jazyk si hráč vybírá v průvodci appky.

## B) Stahování z naší stránky (Cloudflare R2), ne z GitHubu

Instalátor má 130 MB – na Vercel se nevejde, ale Cloudflare R2 je na
takové soubory dělané a stahování z něj je zdarma (10 GB úložiště a
10 milionů stažení měsíčně zadarmo). Workflow ho tam nahraje sám, web
Kine pak lidi pošle na náš odkaz. Jednou nastavit:

1. **dash.cloudflare.com** → účet (stačí zdarma) → v levém menu **R2
   Object Storage** → **Create bucket** → název `kine-download`, umístění
   nech automatické → Create.
2. V bucketu **Settings** → **Public access** → **R2.dev subdomain** →
   **Allow Access** → potvrď. Objeví se adresa jako
   `https://pub-1a2b3c4d.r2.dev` – tu si zkopíruj (říkejme jí *adresa úložiště*).
   (Až budeš mít vlastní doménu, jde sem přidat třeba `stahnout.kine.cz` –
   **Custom Domains** – a adresa úložiště bude tahle.)
3. Zpátky na přehledu R2 vpravo **Manage R2 API Tokens** → **Create API
   token** → název `kine-github`, Permissions **Object Read & Write**,
   Specify bucket: `kine-download` → Create. Zkopíruj si **Access Key ID**,
   **Secret Access Key** a nahoře na stránce R2 **Account ID** (ukazuje se
   i v adrese `…r2.cloudflarestorage.com`).
4. GitHub → repo kine-desktop → **Settings** → **Secrets and variables** →
   **Actions**:
   - záložka **Secrets** → **New repository secret**, čtyřikrát:
     `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
     `R2_BUCKET` (= `kine-download`)
   - záložka **Variables** → **New repository variable**:
     `DESKTOP_DOWNLOAD_BASE` = adresa úložiště (bez lomítka na konci)
5. Vercel → projekt Kine → **Settings** → **Environment Variables** →
   `NEXT_PUBLIC_DESKTOP_DOWNLOAD_BASE` = stejná adresa úložiště → Save →
   **Redeploy** (Deployments → ⋯ u posledního → Redeploy).
6. Spusť **Run workflow** (krok A6). V logu kroku „Nahrát do Cloudflare
   R2“ uvidíš `nahráno: …/full/Kine-Setup.exe a …/clipper/Kine-Clipper-Setup.exe`.

Od té chvíle `kine…/download/windows` posílá lidi na naše úložiště
(`full/Kine-Setup.exe`, `?variant=clipper` → `clipper/Kine-Clipper-Setup.exe`)
a nainstalované appky si tam hledají aktualizace (`full/latest.yml`,
`clipper/latest.yml`). Kopie Kine leží i v kořeni úložiště – odtud se
aktualizují appky do verze 0.4.0. GitHub Releases zůstávají jako záloha –
kdyby R2 nebylo nastavené, web míří tam.

## C) Podpis – aby Windows Kine pustil (Inteligentní řízení aplikací)

**Proč.** Windows 11 má **Inteligentní řízení aplikací** (anglicky Smart App
Control). Když je zapnuté, pustí jen programy podepsané certifikátem
ověřeného vydavatele – nepodepsaný instalátor zablokuje celý („…zablokovalo
aplikaci, která může být nebezpečná“) nebo jeho část („část této aplikace
byla zablokována“) a tlačítko „Přesto spustit“ tam **není**. Kódem se to
obejít nedá (a nemá). Jediné řešení je **podpis** a ten jde jen na tvoje
jméno – podpis si musíš zařídit ty (ověřují totožnost). Všechno ostatní
je hotové: jakmile do GitHubu přidáš tajemství, každé vydání se podepíše
celé – instalátor, odinstalátor, Kine.exe, všechny .dll, ffmpeg.exe, pluginy
instalátoru (NSIS, ty se rozbalují do %TEMP%) i pomocník `kine-helper.exe`.
Krok „Podpis – kontrola“ ověří, že je podepsaný opravdu každý soubor, jinak
se nevydá.

Do té doby (pro tebe, na tvém PC): Start → napiš „Inteligentní řízení
aplikací“ → **Vypnuto** → spusť instalátor znovu. S aktuálními aktualizacemi
Windows (od dubna 2026) jde později zase zapnout bez přeinstalace Windows –
ale dokud Kine není podepsané, Windows by ho pak blokoval i při spuštění.

### Doporučeno: Azure Artifact Signing (Microsoft, asi 10 $ / měsíc)

V EU ho dostanou firmy – jako OSVČ se ověřuješ jako **Organization** s IČO.
Projít to nemusí; když ne, účet smaž a zaplatíš jen ten měsíc. Ve Windows bude
jako vydavatel jméno z ARES. Platí se celý měsíc dopředu (ne poměrně).

**1. Dva e-maily na playkine.com** – Microsoft je chce na doméně webu (Gmail
neprojde). Zdarma přes **ImprovMX** (improvmx.com): přidej doménu
playkine.com, přeposílání třeba `kontakt@` a `podpis@` do svého Gmailu, a ve
správě domény (Vercel → Domains → playkine.com → DNS) přidej záznamy MX a TXT,
které ImprovMX ukáže.

**2. Azure** – portal.azure.com, přihlas se firemním účtem (…@…onmicrosoft.com):
1. *Subscriptions*: musí tam být placené **Pay-As-You-Go** (zkušební Free
   Trial podpis nebere → *Upgrade*).
2. V předplatném *Resource providers* → **Microsoft.CodeSigning** → *Register*.
3. Vyhledej **Artifact Signing Accounts** → *Create*: Resource group
   `kine-podpis`, Account name třeba `kinepodpis` (jen písmena a čísla),
   Region **North Europe** (West Europe nové zákazníky nebere - „The selected
   region is currently not accepting new customers“), Pricing **Basic**.
   Účet Kine je v North Europe.
4. V účtu *Access control (IAM)* → *Add role assignment* → **Artifact Signing
   Identity Verifier** → sobě (jinak je tlačítko na ověření šedé).
5. *Identity validations* → *Organization* → *New identity* → *Public*:
   Organization Name a adresa **přesně podle ARES**, Business Identifier = IČO,
   Website `https://www.playkine.com`, Primary a Secondary e-mail = ty dva
   z bodu 1, jméno a příjmení přesně jako v občance → *Create*. Pak odkaz
   v e-mailu → ověření totožnosti (mobil + doklad). Můžou chtít výpis ze
   živnostenského rejstříku (ne starší než 12 měsíců). Trvá 1–20 pracovních dní.

**3. Až je ověření „Completed“:**
1. V účtu *Certificate profiles* → *Create* → **Public Trust** → název třeba
   `kine` → *Verified CN and O* = tvoje ověření → *Create*.
2. **Microsoft Entra ID** → *App registrations* → *New registration* → název
   `kine-github` → *Register*. Zkopíruj **Application (client) ID** a
   **Directory (tenant) ID**. Pak *Certificates & secrets* → *New client
   secret* → zkopíruj **Value** (ukáže se jen jednou).
3. Zpátky v Artifact Signing účtu: *Access control (IAM)* → *Add role
   assignment* → **Artifact Signing Certificate Profile Signer** → *Members* →
   vyhledej `kine-github` → *Review + assign*.
4. **GitHub** → repo kine-desktop → *Settings* → *Secrets and variables* →
   *Actions*:
   - *Secrets* (tajné): `AZURE_TENANT_ID` = Directory (tenant) ID,
     `AZURE_CLIENT_ID` = Application (client) ID, `AZURE_CLIENT_SECRET` = Value
   - *Variables* (záložka vedle): `AZURE_SIGN_ENDPOINT` = adresa podle oblasti
     účtu - pro North Europe `https://neu.codesigning.azure.net` (West Europe
     `https://weu…`, East US `https://eus…`), `AZURE_SIGN_ACCOUNT` = název účtu
     (`kinepodpis`), `AZURE_SIGN_PROFILE` = název profilu (třeba `kine`)
5. V repu musí být nový `.github/workflows/release.yml` (kroky „Podpis -
   příprava“, „Podpis - kontrola“). Přetažením se `.github` nenahraje: na GitHubu
   otevři `.github/workflows/release.yml` → tužka → smaž obsah, vlož nový →
   *Commit changes*.
6. *Actions* → *Vydání* → *Run workflow*. V *Summary* uvidíš „Podpis ✅ Azure
   Artifact Signing“ a „Kontrola podpisu ✅ všech N spustitelných souborů je
   podepsaných“. Kontrola u tebe: stažený `Kine-Clipper-Setup.exe` → pravým →
   *Vlastnosti* → *Digitální podpisy*.

**Když krok „Podpis - příprava“ spadne**, pošli mi jeho log. Chybějící nebo
napůl vyplněná tajemství vypíše jménem. Bez tajemství se vydává jako dřív,
jen nepodepsaně.

### Certum „Open Source Code Signing in the Cloud“ (od 49 € / rok) – jen nekomerční

Pozor: Certum ho dává jen na **nekomerční** projekty a když zjistí, že jím
podepisuješ software, který se prodává (Kine má placené Plus), certifikát
zruší. Chce i účet za energie / telefon na tvoje jméno. Pro Kine proto spíš
Azure výš. Kdybys ho přesto chtěl: V podpisu bude „Open Source Developer,
<tvoje jméno>“, workflow ho umí (má přednost před Azure).

1. **Koupit:** shop.certum.eu → Code Signing → **Open Source Code Signing in
   the Cloud** (1 rok) → zaplatit.
2. **Aktivovat a ověřit totožnost:** shop.certum.eu → *My account* → *Data
   security products* → u certifikátu *Activate*. Jméno piš přesně jako
   v občance, ověření buď automaticky (kamera + doklad), nebo nahraješ sken
   dokladu. U open source chtějí i adresu a odkaz na projekt:
   `https://github.com/dezfghzdgz/kine-desktop`. Úložiště klíče: **cloud
   (SimplySign)**, algoritmus nech výchozí. Zadáš e-mail – to je přihlašovací
   jméno do SimplySign. Ověření trvá obvykle pár dní.
3. **Po vydání certifikátu** přijdou tři e-maily. V e-mailu *Regaining access
   to the SimplySign service* otevři odkaz (na počítači) a zadej kód
   z e-mailu *Secret for regaining access* – stránka ukáže **QR kód**.
4. **Než QR kód naskenuješ aplikací SimplySign, vytáhni z něj text:** udělej
   snímek (Win+Shift+S) a přečti ho čtečkou QR, která ukáže text – třeba
   Google Lens (aplikace Google v mobilu) nebo foťák v Androidu. Text začíná
   `otpauth://totp/…` – zkopíruj ho **celý**. To je tajemství pro GitHub;
   kdo ho má spolu s tvým e-mailem, může podepisovat tvým jménem – nikam
   jinam ho nedávej.
   Pak v mobilu: aplikace **SimplySign** → *Activate application* → *Other
   activation methods* → *QR code* → naskenuj → *Generate token* → *Finish*.
   (Kdyby ses k textu nedostal: stejný postup z kroku 3 jde zopakovat – vznikne
   nový QR kód, ten pak znovu naskenuj i v aplikaci.)
5. **GitHub** → repo kine-desktop → *Settings* → *Secrets and variables* →
   *Actions* → *New repository secret*, dvakrát:
   - `CERTUM_USERNAME` = e-mail účtu SimplySign
   - `CERTUM_TOTP` = celý text `otpauth://totp/…` z QR kódu
6. **Workflow:** v repu musí být nový `.github/workflows/release.yml` (má kroky
   „Podpis – příprava“, „Podpis – kontrola“, „Podpis – odhlášení“). Přetažením
   se `.github` nenahraje: na GitHubu otevři `.github/workflows/release.yml` →
   tužka (*Edit*) → smaž obsah, vlož obsah stejného souboru z balíčku →
   *Commit changes*. Stačí jednou – celá logika je v `scripts/podpis.mjs`.
7. **Vydat:** *Actions* → *Vydání* → *Run workflow*. V *Summary* běhu uvidíš
   „Podpis ✅ Certum – Open Source Developer, …“ a „Kontrola podpisu ✅ všech
   N spustitelných souborů je podepsaných“. Kontrola u tebe: na stažený
   `Kine-Setup.exe` pravým tlačítkem → *Vlastnosti* → *Digitální podpisy*.
8. **Obnova:** certifikát platí nejvýš rok a čtvrt (pravidla od února 2026).
   Workflow 30 dní předem napíše varování; obnovíš ho u Certumu, tajemství
   v GitHubu zůstávají (stejný účet SimplySign). Kdyby měl účet víc
   certifikátů, ten správný vybere proměnná (*Variables*) `CERTUM_CERT_SHA1`
   = otisk certifikátu.

**Když krok „Podpis – příprava“ spadne** („Přihlášení do SimplySign se
nepovedlo“): zkontroluj obě tajemství a spusť Vydání znovu. Když to nejde ani
napodruhé, pošli mi log toho kroku – nespouštěj to pořád dokola, opakované
špatné kódy umí účet u Certumu zamknout. Bez tajemství (nebo když je smažeš)
se vydává jako dřív, jen nepodepsaně.

**SmartScreen** („Systém Windows chránil váš počítač“, modré okno) může
u nového certifikátu ještě chvíli varovat, než si podpis vybuduje pověst (pár
set stažení) – tam „Další informace“ → „Přesto spustit“ jde. Inteligentní
řízení aplikací už ale nic neblokuje.

**Aktualizace:** nainstalované nepodepsané verze si podepsanou aktualizaci
stáhnou normálně. Appka u aktualizací jméno v certifikátu nekontroluje
(stahuje přes HTTPS a hlídá kontrolní součet), takže pozdější přechod na jiný
certifikát (třeba firemní) aktualizace nerozbije.

### Další možnosti

- **Microsoft Store** (zdarma, podepíše Microsoft) – Kine Clipper ze Storu
  (balík staví Actions → Microsoft Store, aktualizace dělá Store). Po schválení dát ID ze Storu na Vercel:
  `NEXT_PUBLIC_STORE_CLIPPER_ID` - stránka stahování pak nabídne Store jako první.
- **Certum Standard** (přes prodejce, od ~155 € / rok bez DPH) – komerční
  použití v pořádku, workflow ho umí stejně jako Certum Open Source.
- **SignPath Foundation** (zdarma pro open source) – schvalují projekt ručně,
  v podpisu je „SignPath Foundation“.
- Klasický **OV certifikát** (Certum Standard, SSL.com…) – funguje stejně
  jako Certum Open Source, jen dražší.

**Falešný poplach antiviru** (Defender označí `Kine-Setup.exe` jako
hrozbu) nahlas Microsoftu: microsoft.com/wdsi/filesubmission → *Software
developer* → nahrát soubor. Obvykle to opraví do pár dní a je to zdarma.
Podepsaný instalátor to skoro vždy vyřeší samo.

## Soukromý zdroják

Kód je v soukromém repozitáři a lidi stahují z veřejného, kde jsou jen instalátory. Veřejný si nechá
jméno `kine-desktop`, takže nainstalované appky i web berou aktualizace pořád ze stejné adresy.

1. `kine-desktop` → Settings → *Repository name* → `kine-desktop-zdroj` → Rename.
2. github.com/new → jméno `kine-desktop`, **Public**, zaškrtnout *Add README* → Create.
3. github.com/settings/personal-access-tokens/new → *Only select repositories* → `kine-desktop`,
   *Repository permissions* → Contents: **Read and write** → Generate, zkopírovat.
4. `kine-desktop-zdroj` → Settings → Secrets and variables → Actions:
   záložka *Secrets* → `RELEASE_TOKEN` = zkopírovaný token; záložka *Variables* →
   `RELEASE_REPO` = `dezfghzdgz/kine-desktop`.
5. Actions → Vydání → Run workflow. Až doběhne, zkusit stáhnout appku z webu.
6. Teprve potom `kine-desktop-zdroj` → Settings → úplně dole *Change visibility* → Private.

Soukromé repo má omezené minuty zdarma (minuta na macOS stojí asi desetkrát víc než na Linuxu), proto se
macOS staví jen se zaškrtnutým políčkem *macOS* u Run workflow. Token má platnost - až vyprší, udělat nový.

## Když něco nejde

- **Actions červené** – klikni na běh, otevři krok, který spadl, a pošli
  mi text chyby. Stejnou verzi jde pustit znovu (Run workflow) – soubory ve
  vydání se přepíšou.
- **„Aktualizace se nepodařilo zkontrolovat: …“** – v hlášce je důvod:
  `404` u `latest.yml` = ve vydání na GitHubu (nebo v R2 složce `full/`,
  `clipper/`) soubor chybí → spusť workflow znovu; `ENOTFOUND` /
  `ECONNREFUSED` = bez internetu nebo blokuje firewall.
- **Tlačítko na webu vede na 404** – R2: špatná adresa v
  `NEXT_PUBLIC_DESKTOP_DOWNLOAD_BASE` nebo bucket bez veřejného přístupu;
  GitHub: repo soukromé nebo jinak pojmenované (`NEXT_PUBLIC_DESKTOP_REPO`).
- **Appka po instalaci hlásí problém se zkratkou** – zkratku drží jiný
  program (Discord, NVIDIA…), v nastavení appky vyber jinou.
