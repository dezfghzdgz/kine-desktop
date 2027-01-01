// Sestavení: esbuild slepí hlavní proces, preload a každou stránku
// renderer do jednoho souboru. Typy hlídá zvlášť tsc (npm run build).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { recorder } from './recorder.mjs';
import { uklid } from './uklid.mjs';

// Nejdřív pryč se soubory ze starších verzí (viz uklid.mjs), pak sestavení.
uklid();
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

// KINE_RELEASE=1 (Vydání na GitHubu): to, co se zabalí do appky, se zmenší a
// zamotá (minify, bez zdrojových map). Kód z nainstalované appky jde pořád
// vytáhnout - ochrana to není; o placených věcech rozhoduje server Kine, ne
// appka. Jen se v tom hůř hrabe a instalátor je menší. Při vývoji a testech
// zůstává čitelný kód se zdrojovými mapami.
const release = process.env.KINE_RELEASE === '1';
// keepNames: názvy tříd a funkcí zůstanou (hlášky v deníku, instanceof podle jména) - zamotá se zbytek.
const common = { bundle: true, sourcemap: release ? false : 'inline', minify: release, keepNames: release, logLevel: 'warning', target: 'es2022' };
if (release) console.log('sestavení pro vydání: minify, bez zdrojových map');

// Zdrojáky pomocníků v C# (src/helper/*.cs) jdou do hlavního procesu jako text - zapíše je a přeloží PowerShell.
const loader = { '.cs': 'text' };

// Samočinná zkouška (testDriver.ts) do vydané appky nepatří - jen by ukazovala, jak je co udělané.
// KINE_KEEP_TEST=1 ji nechá (zkouška sestavení pro vydání).
const withoutTests = {
  name: 'bez-zkousek',
  setup(b) {
    b.onResolve({ filter: /\/testDriver$/ }, () => ({ path: 'testDriver', namespace: 'prazdne' }));
    b.onLoad({ filter: /.*/, namespace: 'prazdne' }, () => ({ contents: 'export const runTestDriver = async () => undefined;', loader: 'js' }));
  },
};

await build({
  ...common,
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist/main/main.js',
  plugins: release && process.env.KINE_KEEP_TEST !== '1' ? [withoutTests] : [],
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  loader,
});

// Hlasové povely: rozpoznávání ve vlastním procesu (utilityProcess) - sherpa-onnx zůstává v node_modules.
await build({
  ...common,
  entryPoints: ['src/main/voiceWorker.ts'],
  outfile: 'dist/main/voiceWorker.js',
  platform: 'node',
  format: 'cjs',
  packages: 'external',
});

// Titulky: rozpoznávání řeči ve vlastním procesu. Nativní knihovna (sherpa-onnx-node) se načítá
// za běhu ze složky mimo archiv asar; rozbalování archivu modelu (unbzip2-stream, tar-stream)
// se přibalí rovnou sem, ať nezávisí na node_modules v zabalené appce.
await build({
  ...common,
  entryPoints: ['src/main/speechWorker.ts'],
  outfile: 'dist/main/speechWorker.js',
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});

// Čtení nápisů z obrazu (AI sestřih) ve vlastním procesu; Tesseract (WebAssembly) a data angličtiny leží v dist/ocr.
await build({
  ...common,
  entryPoints: ['src/main/screenWorker.ts'],
  outfile: 'dist/main/screenWorker.js',
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});
mkdirSync('dist/ocr', { recursive: true });
cpSync('node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'dist/ocr/tesseract-core-simd-lstm.wasm.js');
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'dist/ocr/eng.traineddata.gz');

await build({
  ...common,
  entryPoints: ['src/preload/preload.ts'],
  outfile: 'dist/preload/preload.js',
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});

await build({
  ...common,
  entryPoints: {
    settings: 'src/renderer/settings.ts',
    review: 'src/renderer/review.ts',
    toast: 'src/renderer/toast.ts',
    capture: 'src/renderer/capture.ts',
    // AudioWorklet snímací stránky: mikrofon na 16 kHz pro hlasové povely (načítá se jako samostatný soubor).
    voiceWorklet: 'src/renderer/voiceWorklet.ts',
  },
  outdir: 'dist/renderer',
  platform: 'browser',
  format: 'iife',
});

// Zamotání ČÁSTI appky (KINE_RELEASE=1, vypnout KINE_OBFUSCATE=0): jen renderer stránky, které vidí
// každý přes Vývojářské nástroje (settings/review/toast/capture). Mění se JEN tyhle JS soubory UVNITŘ
// appky (asar), ne instalátor ani .exe - SmartScreen/antivirus kouká na podepsaný .exe, ne na tyhle
// soubory, takže by to blokování stahování nemělo zhoršit. Ochrana to není (o placených věcech rozhoduje
// server Kine), jen se v tom cizí člověk mnohem hůř vyzná a hůř se kód krade. Nastavení je schválně mírné:
// bez controlFlowFlattening/deadCode/selfDefending/debugProtection a bez kódování řetězců - ty bývají pomalé
// a nejčastěji dráždí antiviry. voiceWorklet (zvuk v reálném čase) se nechává být, ať nezpomalí.
if (release && process.env.KINE_OBFUSCATE !== '0') {
  const { default: JavaScriptObfuscator } = await import('javascript-obfuscator');
  const options = {
    compact: true,
    identifierNamesGenerator: 'mangled-shuffled',
    renameGlobals: false,
    stringArray: true,
    stringArrayThreshold: 0.75,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayEncoding: [],
    splitStrings: false,
    numbersToExpressions: false,
    simplify: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    selfDefending: false,
    debugProtection: false,
    disableConsoleOutput: false,
    unicodeEscapeSequence: false,
    target: 'browser',
  };
  for (const name of ['settings', 'review', 'toast', 'capture', 'main']) {
    const main = name === 'main';
    const file = main ? 'dist/main/main.js' : `dist/renderer/${name}.js`;
    const code = readFileSync(file, 'utf8');
    const out = JavaScriptObfuscator.obfuscate(code, main ? { ...options, target: 'node', stringArrayThreshold: 0.6 } : options).getObfuscatedCode();
    writeFileSync(file, out);
    console.log(`zamotáno: ${name}.js (${(code.length / 1024) | 0} kB -> ${(out.length / 1024) | 0} kB)`);
  }
}

for (const f of ['settings.html', 'review.html', 'toast.html', 'capture.html', 'style.css']) {
  cpSync(`src/renderer/${f}`, `dist/renderer/${f}`);
}
cpSync('src/renderer/fonts', 'dist/renderer/fonts', { recursive: true });

// Jen mimo vydání: do 0.41 se tahle čitelná složka omylem balila do instalátoru.
if (!release) {
// Čisté moduly (bez electronu) zvlášť jako ESM pro testy (do appky se nebalí - vždy čitelné).
await build({
  ...common,
  minify: false,
  sourcemap: false,
  entryPoints: {
    segments: 'src/main/segments.ts',
    cameraOpen: 'src/renderer/cameraOpen.ts',
    gamesParse: 'src/main/gamesParse.ts',
    gamePaths: 'src/main/gamePaths.ts',
    screenText: 'src/shared/screenText.ts',
    grade: 'src/shared/grade.ts',
    aiTaste: 'src/shared/aiTaste.ts',
    aiShorts: 'src/shared/aiShorts.ts',
    gameEventsParse: 'src/main/gameEventsParse.ts',
    editPlan: 'src/main/editPlan.ts',
    updaterParse: 'src/main/updaterParse.ts',
    tus: 'src/main/tus.ts',
    uploader: 'src/main/uploader.ts',
    clips: 'src/main/clips.ts',
    kineApi: 'src/main/kineApi.ts',
    hotkeys: 'src/shared/hotkeys.ts',
    settingsSchema: 'src/shared/settingsSchema.ts',
    clipNaming: 'src/shared/clipNaming.ts',
    i18n: 'src/shared/i18n/index.ts',
    plan: 'src/shared/plan.ts',
    kineClient: 'src/shared/kineClient.ts',
    performance: 'src/shared/performance.ts',
    types: 'src/shared/types.ts',
    upload: 'src/shared/upload.ts',
    live: 'src/shared/live.ts',
    livePlan: 'src/main/livePlan.ts',
    liveHealth: 'src/main/liveHealth.ts',
    liveController: 'src/main/live.ts',
    liveLayout: 'src/shared/liveLayout.ts',
    storage: 'src/shared/storage.ts',
    displayPick: 'src/shared/displayPick.ts',
    scenes: 'src/shared/scenes.ts',
    siteMove: 'src/main/siteMove.ts',
    updateOutcome: 'src/main/updateOutcome.ts',
    compress: 'src/shared/compress.ts',
    audioLoopback: 'src/main/audioLoopback.ts',
    winHelperScript: 'src/main/winHelperScript.ts',
    elevatedHotkeys: 'src/main/elevatedHotkeys.ts',
    updateSplash: 'src/main/updateSplash.ts',
    ico: 'src/shared/ico.ts',
    redact: 'src/shared/redact.ts',
    webGuard: 'src/shared/webGuard.ts',
    safePath: 'src/main/safePath.ts',
    voice: 'src/shared/voice.ts',
    social: 'src/shared/social.ts',
    voiceCustom: 'src/shared/voiceCustom.ts',
    username: 'src/shared/username.ts',
    chatApps: 'src/shared/chatApps.ts',
    angles: 'src/shared/angles.ts',
    subtitles: 'src/shared/subtitles.ts',
    speech: 'src/shared/speech.ts',
    speechEngine: 'src/main/speech.ts',
    subtitleStore: 'src/main/subtitleStore.ts',
    aiDrafts: 'src/main/aiDrafts.ts',
    aiSpeech: 'src/shared/aiSpeech.ts',
    aiEvents: 'src/shared/aiEvents.ts',
    aiEdit: 'src/shared/aiEdit.ts',
    kinePro: 'src/shared/kinePro.ts',
    aiProviders: 'src/shared/aiProviders.ts',
    aiEffects: 'src/shared/aiEffects.ts',
    aiMusic: 'src/shared/aiMusic.ts',
    aiMontage: 'src/shared/aiMontage.ts',
    aiMoments: 'src/shared/aiMoments.ts',
    nativeVideo: 'src/shared/nativeVideo.ts',
    aiYoutube: 'src/shared/aiYoutube.ts',
    aiWords: 'src/shared/aiWords.ts',
    aiDirector: 'src/shared/aiDirector.ts',
  },
  outdir: 'dist/esm',
  platform: 'node',
  format: 'esm',
  packages: 'external',
  loader,
});

// Přihlášení (src/main/auth.ts) pro test bez Electronu: modul electron nahradí tests/stubs/electron.mjs.
await build({
  ...common,
  minify: false,
  sourcemap: false,
  entryPoints: { authForTest: 'src/main/auth.ts' },
  outdir: 'dist/esm',
  platform: 'node',
  format: 'esm',
  packages: 'external',
  alias: { electron: './tests/stubs/electron.mjs' },
});
}

// Program na přímé nahrávání obrazu (jen Windows).
await recorder();

console.log('build ok');
