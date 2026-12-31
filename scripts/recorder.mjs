// Přímé nahrávání obrazu (src/main/nativeVideo.ts) potřebuje ve Windows novější ffmpeg, než je v balíčku
// ffmpeg-static (filtr gfxcapture je až od verze 8.1). Stáhne se při sestavení na Windows z pevné verze,
// zkontroluje se otisk a přibalí se jako dist/recorder/kine-recorder.exe. Bez něj appka nahrává jako dřív.
// Mimo Windows jen s KINE_RECORDER=1 (zkouška stažení).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = '9.1';
const URL = `https://github.com/GyanD/codexffmpeg/releases/download/${VERSION}/ffmpeg-${VERSION}-essentials_build.zip`;
const ZIP_SHA = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const EXE_SHA = 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07';
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

export async function recorder() {
  if (process.platform !== 'win32' && process.env.KINE_RECORDER !== '1') return;
  const cache = join('node_modules', '.cache', 'kine-recorder');
  const exe = join(cache, 'kine-recorder.exe');
  if (!existsSync(exe) || sha(exe) !== EXE_SHA) {
    mkdirSync(cache, { recursive: true });
    const zip = join(cache, 'ffmpeg.zip');
    let error = null;
    for (let i = 0; i < 4; i++) {
      try {
        const res = await fetch(URL);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
        if (sha(zip) !== ZIP_SHA) throw new Error('otisk staženého souboru nesedí');
        error = null;
        break;
      } catch (e) {
        error = e;
        console.log(`kine-recorder: pokus ${i + 1} se nepovedl (${e.message})`);
        await new Promise((r) => setTimeout(r, 5000 * (i + 1)));
      }
    }
    if (error) throw error;
    const inside = `ffmpeg-${VERSION}-essentials_build/bin/ffmpeg.exe`;
    // tar z Windows umí i zip; jinde unzip.
    const r = process.platform === 'win32' ? spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', cache, inside], { stdio: 'inherit' }) : spawnSync('unzip', ['-oq', zip, inside, '-d', cache], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('kine-recorder: rozbalení se nepovedlo');
    copyFileSync(join(cache, ...inside.split('/')), exe);
    rmSync(join(cache, `ffmpeg-${VERSION}-essentials_build`), { recursive: true, force: true });
    rmSync(zip, { force: true });
    if (sha(exe) !== EXE_SHA) throw new Error('kine-recorder: otisk programu nesedí');
  }
  mkdirSync('dist/recorder', { recursive: true });
  copyFileSync(exe, join('dist', 'recorder', 'kine-recorder.exe'));
  writeFileSync(join('dist', 'recorder', 'LICENSE.txt'), `kine-recorder.exe is an unmodified build of FFmpeg ${VERSION} by gyan.dev, licensed under GPL v3.\nBuild: ${URL}\nSource: https://github.com/FFmpeg/FFmpeg/tree/n${VERSION}\n`);
  console.log(`kine-recorder ${VERSION} přibalen`);
}
