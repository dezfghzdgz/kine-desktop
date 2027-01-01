import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { BrowserWindow, app, clipboard, nativeImage } from 'electron';
import { log } from './log';
import { trayIcon } from './icon';
import { probe, runFfmpeg, spawnFfmpeg } from './ffmpeg';
import { simulateUpdateProgress } from './updater';
import { aiWatermarkBox } from '../shared/aiEdit';
import { KineApiError } from './kineApi';

/**
 * Samočinná zkouška celé appky bez člověka (KINE_TEST=1).
 *
 * Rozjede zásobník, počká, udělá klip, ukáže okýnko po hře a nastavení,
 * vyfotí okna a skončí. Výsledek vypíše na stdout jako řádek
 * "KINE_TEST_RESULT {...}", ať se dá zkontrolovat skriptem. Slouží
 * k ověření na Linuxu bez obrazovky (Xvfb); na Windows se stejná cesta
 * spouští zkratkou.
 */
export async function runTestDriver(kine: {
  capture: { start: () => Promise<void>; state: string; error: string | null; bufferedSeconds: () => number };
  onClipHotkey: () => Promise<any>;
  openSettings: (tab?: string) => void;
  openReview: (sessionId: string) => void;
  settings: { update: (p: any) => any; get: () => any };
  toast: { show: (m: string, k?: any, o?: any) => Promise<void> };
  library: { list: () => any[]; get: (id: string) => any };
  settingsWindow: BrowserWindow | null;
  reviewWindow: BrowserWindow | null;
}): Promise<void> {
  const outDir = process.env.KINE_TEST_OUT ?? join(app.getPath('temp'), 'kine-test');
  mkdirSync(outDir, { recursive: true });
  const result: Record<string, unknown> = { ok: false };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const shot = async (win: BrowserWindow | null, name: string) => {
    if (!win || win.isDestroyed()) return;
    await sleep(700);
    const image = await win.webContents.capturePage();
    writeFileSync(join(outDir, `${name}.png`), image.toPNG());
  };

  try {
    if (process.env.KINE_TEST_LINK) {
      // Zkouška lokálního serveru pro připojení přes prohlížeč: appka
      // poslouchá, skript zvenku pošle OPTIONS + POST, appka po 15 s skončí.
      (kine as any).auth.loginViaBrowser().catch((e: Error) => log(`[test] loginViaBrowser: ${e.message}`));
      await sleep(15000);
      result.ok = true;
      process.stdout.write(`KINE_TEST_RESULT ${JSON.stringify(result)}\n`);
      setTimeout(() => app.exit(0), 300);
      return;
    }
    const clipSeconds = Number(process.env.KINE_TEST_CLIP_SECONDS ?? 6);
    const waitMs = Number(process.env.KINE_TEST_WAIT_MS ?? 9000);
    // Režim appky určuje varianta (Kine do PC / Kine Clipper), tady se nenastavuje.
    const clipperApp = (kine as any).variant === 'clipper';
    result.variant = clipperApp ? 'clipper' : 'full';
    // Pauza mezi klipy vypnutá - zkouška dělá klipy rychle za sebou schválně (pauzu zkouší zvlášť níž).
    kine.settings.update({ detection: 'always', clipSeconds, onboarded: true, toast: true, afterGame: 'review', clipCooldownSeconds: 0, uiMode: 'pro' });
    // KINE_TEST_FAKE_AUDIO=mix: hlasitost mikrofonu 50 % -> při uložení klipu jde mikrofon přes filtr hlasitosti v ffmpeg.
    if (process.env.KINE_TEST_FAKE_AUDIO === 'mix') kine.settings.update({ micGain: 0.5 });

    // KINE_TEST_VOICE=<wav>: hlasové povely doopravdy - falešný mikrofon Chromia přehrává nahrávku
    // s "Kine, clip that" (a dalšími větami), appka ji musí poznat a klip uložit sama.
    if (process.env.KINE_TEST_VOICE) kine.settings.update({ voiceCommands: true, microphone: true, voiceSensitivity: 'normal', voiceMuteCommand: true });
    // KINE_TEST_PIP=1: obraz v obraze (druhý zdroj = stejná obrazovka) a rámeček kamery.
    if (process.env.KINE_TEST_PIP) kine.settings.update({ clipPip: true, clipPipSource: { kind: 'screen', displayId: '' }, clipPipX: 0.05, clipPipY: 0.08, clipPipW: 0.3, pipFrame: { width: 8, color: '#ff0000', image: '' } });

    await sleep(500);
    await kine.capture.start();
    result.captureState = kine.capture.state;
    if (process.env.KINE_TEST_VOICE || process.env.KINE_TEST_SOCIAL || process.env.KINE_TEST_PIP) {
      if (process.env.KINE_TEST_VOICE) await runVoiceTest(kine, result, sleep, shot);
      if (process.env.KINE_TEST_SOCIAL) await runSocialTest(kine, result, sleep, shot, outDir);
      if (process.env.KINE_TEST_PIP) await runPipTest(kine, result, sleep, shot, outDir);
      result.ok = (!process.env.KINE_TEST_VOICE || result.voiceOk === true) && (!process.env.KINE_TEST_SOCIAL || result.socialOk === true) && (!process.env.KINE_TEST_PIP || result.pipOk === true);
      process.stdout.write(`KINE_TEST_RESULT ${JSON.stringify(result)}\n`);
      setTimeout(() => app.exit(0), 500);
      return;
    }
    // KINE_TEST_NATIVE_VIDEO=1: přímé nahrávání obrazu (nativeVideo.ts) - místo grafiky testovací obraz.
    if (process.env.KINE_TEST_NATIVE_VIDEO) {
      await runNativeVideoTest(kine, result, sleep, outDir);
      process.stdout.write(`KINE_TEST_RESULT ${JSON.stringify(result)}\n`);
      setTimeout(() => app.exit(0), 500);
      return;
    }
    // KINE_TEST_AI_STYLES=1: jen styly Filmové hlášky a Velká slova - návrh bez AI i s AI, náhled a hotové video.
    if (process.env.KINE_TEST_AI_STYLES) {
      await runAiStylesTest(kine, result, sleep, outDir);
      process.stdout.write(`KINE_TEST_RESULT ${JSON.stringify(result)}\n`);
      setTimeout(() => app.exit(0), 500);
      return;
    }
    log(`[test] zásobník běží, čekám ${waitMs} ms`);
    await sleep(waitMs);
    result.bufferedSeconds = kine.capture.bufferedSeconds();

    // Falešný mikrofon (KINE_TEST_FAKE_AUDIO): hladina mikrofonu ze snímací stránky musí být > 0
    // a klip musí mít zvukovou stopu (míchání přes Web Audio doopravdy něco nahrává).
    if (process.env.KINE_TEST_FAKE_AUDIO) {
      let levels: any = null;
      for (let i = 0; i < 20 && !(levels && levels.mic !== null && levels.mic > 0.01); i++) {
        await sleep(300);
        levels = (kine as any).capture.levels;
      }
      result.fakeAudioLevels = levels;
      result.fakeAudioMeter = !!levels && levels.mic !== null && levels.mic > 0.01 && levels.system === null;
    }
    // KINE_TEST_FAKE_LOOPBACK: zvuk hry "přímo z Windows" přes pomocníka (falešný pomocník: tón 440 Hz
    // ze zařízení 7.1, stejný protokol jako KineLoopback.cs) - hladina, značka v nastavení a zpoždění pro klip.
    if (process.env.KINE_TEST_FAKE_LOOPBACK) {
      let levels: any = null;
      for (let i = 0; i < 40 && !(levels && levels.systemNative && levels.system > 0.01); i++) {
        await sleep(300);
        levels = (kine as any).capture.levels;
      }
      result.nativeLoopbackLevels = levels;
      result.nativeLoopbackStarted = (kine as any).capture.lastStarted;
      result.nativeLoopbackMeter = !!levels && levels.systemNative === true && levels.system > 0.01 && (kine as any).capture.lastStarted?.systemLatencyMs > 0;
      // Hlasový chat z jiného výstupu (falešný pomocník v režimu "chat": 660 Hz) - stav "nahrává se".
      let chat: unknown = null;
      for (let i = 0; i < 30 && chat !== 'on'; i++) {
        chat = (kine as any).status().chatAudio ?? null;
        if (chat !== 'on') await sleep(300);
      }
      result.chatAudioStatus = chat;
      // Ukazatel Discordu v Nastavení -> Zvuk: hladina z toho, co se nahrává.
      let chatLevel: number | null = null;
      for (let i = 0; i < 20 && !((chatLevel ?? 0) > 0.05); i++) {
        chatLevel = (kine as any).capture.levels?.chat ?? null;
        await sleep(300);
      }
      result.chatMeterLevel = chatLevel;
      result.chatMeterOk = (chatLevel ?? 0) > 0.05;
    }
    // KINE_TEST_FAKE_AUDIO=full: "zvuk hry" z falešného vstupního zařízení (jako Stereo Mix) + mikrofon ->
    // klip má tři stopy (hra + mikrofon, hra, mikrofon) a v úpravách jde uložit "jen hra".
    let multiClipId: string | null = null;
    if (process.env.KINE_TEST_FAKE_AUDIO === 'full') {
      const capWin = (kine as any).capture.window as BrowserWindow | null;
      const inputs: { id: string; label: string }[] = capWin
        ? await capWin.webContents.executeJavaScript(`navigator.mediaDevices.enumerateDevices().then((d) => d.filter((x) => x.kind === 'audioinput' && x.deviceId !== 'default' && x.deviceId !== 'communications').map((x) => ({ id: x.deviceId, label: x.label })))`)
        : [];
      result.fakeInputs = inputs.map((x) => x.label);
      if (inputs[0]) {
        kine.settings.update({ systemAudio: true, systemAudioDevice: inputs[0].id });
        let both = false;
        for (let i = 0; i < 40 && !both; i++) {
          await sleep(300);
          const l = (kine as any).capture.levels;
          both = kine.capture.state === 'on' && !!l && l.system !== null && l.mic !== null;
        }
        await sleep(6000);
        const multi = await kine.onClipHotkey();
        multiClipId = multi?.id ?? null;
        const probeText = multi ? await runFfmpeg(['-i', multi.file, '-f', 'null', '-t', '0.1', '-']).catch((e: Error) => e.message) : '';
        // Jen vstupní část výpisu (za "Output #0" ffmpeg vypisuje i výstupní proudy).
        const inputAudio = (text: string) => (String(text).split(/Output #0|Stream mapping/)[0].match(/Stream #0:\d+.*?Audio:/g) || []).length;
        const audioStreams = inputAudio(probeText);
        let gameOnly: any = null;
        if (multi) gameOnly = await (kine as any).trimClip(multi.id, { start: 0, end: 2, mute: false, mode: 'new', audio: 'game' });
        const gameProbe = gameOnly ? await runFfmpeg(['-i', gameOnly.file, '-f', 'null', '-t', '0.1', '-']).catch((e: Error) => e.message) : '';
        result.multiTrack = { both, tracks: multi?.audioTracks, audioStreams, gameOnlyTracks: gameOnly?.audioTracks, gameOnlyStreams: inputAudio(gameProbe) };
        // Na Kine jde kopie jen se smíchanou stopou (Kine hraje jednu); podruhé se vezme hotová, po nahrání zmizí.
        let uploadCopy: any = null;
        if (multi) {
          const first = await (kine as any).uploadFileFor(kine.library.get(multi.id));
          const second = await (kine as any).uploadFileFor(kine.library.get(multi.id));
          const copyProbe = await runFfmpeg(['-i', first.file, '-f', 'null', '-t', '0.1', '-']).catch((e: Error) => e.message);
          const hasVideo = /Stream #0:\d+.*?Video:/.test(String(copyProbe).split(/Output #0|Stream mapping/)[0]);
          (kine as any).releaseUploadFile(multi.id);
          uploadCopy = { fresh1: first.fresh, fresh2: second.fresh, same: first.file === second.file, other: first.file !== multi.file, audio: inputAudio(copyProbe), hasVideo, released: !existsSync(first.file) };
        }
        result.uploadCopy = uploadCopy;
        const uploadCopyOk = !!uploadCopy && uploadCopy.fresh1 && !uploadCopy.fresh2 && uploadCopy.same && uploadCopy.other && uploadCopy.audio === 1 && uploadCopy.hasVideo && uploadCopy.released;
        result.multiTrackOk = both && JSON.stringify(multi?.audioTracks) === '["mix","game","mic"]' && audioStreams === 3 && JSON.stringify(gameOnly?.audioTracks) === '["game"]' && inputAudio(gameProbe) === 1 && uploadCopyOk;
        kine.settings.update({ systemAudioDevice: '', systemAudio: true });
        for (let i = 0; i < 40; i++) {
          await sleep(300);
          if (kine.capture.state === 'on' && (kine as any).capture.levels) break;
        }
        await sleep(waitMs);
      }
    }
    await kine.toast.show('Test toastu', 'ok');
    // Okénko "Ukládám klip…" musí vyskočit HNED při stisku (dřív až s hotovým souborem, i za 10 s).
    const toastAny = kine.toast as any;
    const pendingOrig = toastAny.pending.bind(toastAny);
    let pendingAt = 0;
    let doneAt = 0;
    toastAny.pending = (message: string) => {
      pendingAt = Date.now();
      const handle = pendingOrig(message);
      return {
        done: (...args: any[]) => {
          doneAt = Date.now();
          return handle.done(...args);
        },
      };
    };
    const pressedAt = Date.now();
    const clip1 = await kine.onClipHotkey();
    toastAny.pending = pendingOrig;
    result.clip1 = clip1;
    result.clipToast = { pendingMs: pendingAt ? pendingAt - pressedAt : null, doneMs: doneAt ? doneAt - pressedAt : null };
    result.clipToastInstant = !!clip1 && pendingAt > 0 && pendingAt - pressedAt < 50 && doneAt >= pendingAt;
    if (process.env.KINE_TEST_FAKE_AUDIO && clip1) {
      const info = await probe(clip1.file);
      // Stopa nestačí - musí v ní být slyšet tón (ne ticho z uspaného Web Audio): střední hlasitost nad -50 dB.
      let mean = -100;
      try {
        const out = await runFfmpeg(['-i', clip1.file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], 30000);
        const m = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(out);
        if (m) mean = Number(m[1]);
      } catch (e) {
        log(`[test] volumedetect: ${(e as Error).message}`);
      }
      result.fakeAudioMeanDb = mean;
      result.fakeAudioClip = info.hasAudio && mean > -50;
    }
    if (process.env.KINE_TEST_FAKE_LOOPBACK && clip1) {
      // V klipu je tón z pomocníka (ne ticho) - a zvuk je posunutý o zpoždění pomocníka (atrim na začátku).
      const info = await probe(clip1.file);
      let mean = -100;
      try {
        const out = await runFfmpeg(['-i', clip1.file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], 30000);
        const m = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(out);
        if (m) mean = Number(m[1]);
      } catch (e) {
        log(`[test] volumedetect: ${(e as Error).message}`);
      }
      result.nativeLoopbackMeanDb = mean;
      result.nativeLoopbackClip = info.hasAudio && mean > -30;
      // V jedné stopě hra (440 Hz z pomocníka pro zvuk hry) i chat (660 Hz z pomocníka pro chat).
      const tone = async (hz: number, stream = 0) => {
        try {
          const out = await runFfmpeg(['-i', clip1.file, '-map', `0:a:${stream}`, '-af', `bandpass=f=${hz}:width_type=h:w=40,volumedetect`, '-vn', '-f', 'null', '-'], 30000);
          const m = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(out);
          return m ? Number(m[1]) : -100;
        } catch (e) {
          log(`[test] volumedetect ${hz} Hz: ${(e as Error).message}`);
          return -100;
        }
      };
      result.chatToneDb = { game440: await tone(440), chat660: await tone(660), off1000: await tone(1000) };
      const t = result.chatToneDb as { game440: number; chat660: number; off1000: number };
      result.chatAudioClip = t.game440 > -35 && t.chat660 > -35 && t.off1000 < Math.min(t.game440, t.chat660) - 12;
      // Chat zvlášť (výchozí "Hra, mikrofon a chat i zvlášť"): samostatná stopa chatu, stopa hry bez něj.
      const tracks = (clip1.audioTracks ?? []) as string[];
      result.chatTracks = tracks;
      const gi = tracks.indexOf('game');
      const ci = tracks.indexOf('chat');
      if (gi > 0 && ci > 0) {
        result.chatTrackDb = { game660: await tone(660, gi), game440: await tone(440, gi), chat660: await tone(660, ci), chat440: await tone(440, ci) };
        const d = result.chatTrackDb as { game660: number; game440: number; chat660: number; chat440: number };
        result.chatTrackSeparate = d.game440 - d.game660 > 15 && d.chat660 - d.chat440 > 15;
      } else {
        result.chatTrackSeparate = false;
      }
    }
    await sleep(3500);
    const clip2 = await kine.onClipHotkey();
    result.clip2 = clip2;
    result.captureStateAfter = kine.capture.state;
    result.libraryCount = kine.library.list().length;
    // Pauza mezi klipy (0.26.1): dva stisky hned po sobě = jeden klip; po pauze zase klip.
    {
      kine.settings.update({ clipCooldownSeconds: 3 });
      await sleep(3200);
      const before = kine.library.list().length;
      const [a, b] = await Promise.all([kine.onClipHotkey(), kine.onClipHotkey()]);
      const added = kine.library.list().length - before;
      kine.settings.update({ clipCooldownSeconds: 0 });
      result.clipCooldown = { first: !!a, second: b === null, added };
      result.clipCooldownOk = !!a && b === null && added === 1;
      for (const c of [a, b]) if (c?.id) {
        (kine as any).library.remove(c.id);
        (kine as any).library.purge(c.id);
      }
      result.libraryCountAfterCooldown = kine.library.list().length;
    }

    if (clip1) {
      kine.openReview(clip1.sessionId);
      await sleep(1500);
      await shot(kine.reviewWindow, 'review');
      // Zaškrtávátka v okýnku po hře jsou vidět pořád (v knihovně jen při najetí / výběru).
      const rw = kine.reviewWindow;
      if (rw && !rw.isDestroyed()) {
        result.reviewPicks = await rw.webContents.executeJavaScript(
          `(() => { const picks = [...document.querySelectorAll('.clip .thumb .pick')]; return picks.length > 0 && picks.every((p) => getComputedStyle(p).opacity === '1'); })()`
        );
        // Sestřih z celého hraní: tlačítko spojí vybrané (oba klipy) do jednoho, ten zůstane vybraný k nahrání sám.
        const knownIds = new Set(kine.library.list().map((c) => c.id));
        const clicked = await rw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.review-merge'); if (!b || b.disabled) return false; b.click(); return true; })()`);
        let montage: any = null;
        for (let i = 0; i < 120 && clicked && !montage; i++) {
          await sleep(500);
          montage = kine.library.list().find((c) => !knownIds.has(c.id) && /montage/i.test(c.title));
        }
        await sleep(800);
        // Vybraný zůstane jen sestřih; karty drží výšku (3 klipy = 2 řádky, mřížka roluje, nemačká se).
        const onlyMontageSelected = await rw.webContents.executeJavaScript(
          `(() => { const sel = [...document.querySelectorAll('.clip.selected')]; const cards = [...document.querySelectorAll('.clip')]; return sel.length === 1 && !!document.querySelector('.state.done') && cards.length >= 3 && cards.every((c) => c.getBoundingClientRect().height > 250 && c.querySelector('.body .title-edit')); })()`
        );
        result.reviewMerge = clicked && !!montage && montage.sessionId === clip1.sessionId && onlyMontageSelected;
        await shot(rw, 'review-merged');

        // Nastavení nahrání (⚙): pro víc klipů společné (názvy po jednom), pro jeden předvyplněné
        // podle klipu; Nahrát z dialogu předá nastavení hlavnímu procesu a uloží se ke klipu.
        await rw.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.spread button')].find((x) => x.textContent && !x.classList.contains('review-merge') && x.textContent.trim().length > 0); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        const manyOpened = await rw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.review-upload-options'); if (!b || b.disabled) return false; b.click(); return true; })()`);
        await sleep(400);
        const manyDialog = await rw.webContents.executeJavaScript(
          `(() => { const d = document.querySelector('.upload-dialog'); if (!d) return null; const uc = d.querySelector(".upload-clips"); const body = d.querySelector(".upload-body"); return { clips: d.querySelectorAll('.upload-clips:not(.single) .upload-clip').length, vis: d.querySelectorAll('.seg-row button').length, cats: d.querySelector('.upload-body select').options.length, note: !!d.querySelector('.upload-tags .faint'), clipsHeight: uc ? uc.getBoundingClientRect().height : -1, clipsTop: uc ? uc.getBoundingClientRect().top : -1, scrollTop: body ? body.scrollTop : -1, bodyTop: body ? body.getBoundingClientRect().top : -1, thumbH: (d.querySelector('.upload-clip .thumb') || { getBoundingClientRect: () => ({ height: -1 }) }).getBoundingClientRect().height }; })()`
        );
        await shot(rw, 'review-upload-many');
        await rw.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
        const closedByEsc = await rw.webContents.executeJavaScript(`!document.querySelector('.upload-dialog')`);
        // Jen sestřih: jeden klip - popis a hashtagy předvyplněné, přepnout na odběratele, přidat hashtag, nahrát.
        // "Zrušit výběr" je druhé tlačítko v hlavičce (každý klik překreslí okno, proto ne po jednom přes zaškrtávátka).
        await rw.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.spread .row > button')][1]; if (b) b.click(); return !!b; })()`);
        await sleep(300);
        await rw.webContents.executeJavaScript(`(() => { const cards = [...document.querySelectorAll('.clip')]; const card = cards.find((c) => /montage/i.test(c.querySelector('.title-edit').value)); const p = card && card.querySelector('.pick'); if (p && !p.checked) p.click(); return !!p; })()`);
        await sleep(300);
        await rw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.review-upload-options'); if (b && !b.disabled) b.click(); return true; })()`);
        await sleep(400);
        const singleDialog = await rw.webContents.executeJavaScript(
          `(() => { const d = document.querySelector('.upload-dialog'); if (!d) return null; const tags = [...d.querySelectorAll('.upload-tags .tag')].map((x) => x.textContent); const desc = d.querySelector('textarea').value; d.querySelector('.seg-row button[data-visibility="subscribers"]').click(); const inp = d.querySelector('.upload-hashtags'); inp.value = inp.value + ' #Test_Tag'; inp.dispatchEvent(new Event('input')); inp.dispatchEvent(new Event('blur')); return { single: !!d.querySelector('.upload-clips.single'), tags, desc, tagsAfter: [...d.querySelectorAll('.upload-tags .tag')].map((x) => x.textContent), submit: !!d.querySelector('.upload-submit') }; })()`
        );
        await shot(rw, 'review-upload-single');
        await rw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.upload-submit'); if (b) b.click(); return !!b; })()`);
        let saved: any = null;
        for (let i = 0; i < 30 && !saved; i++) {
          await sleep(200);
          saved = montage ? kine.library.get(montage.id)?.uploadOptions ?? null : null;
        }
        // Klipů z hraní je normálně 3 (dva + sestřih); s KINE_TEST_FAKE_AUDIO=full přibudou vícestopý a jeho ořez.
        const sessionClips = kine.library.list().filter((c) => c.sessionId === clip1.sessionId && !c.deletedAt).length;
        result.uploadDialogDebug = { manyOpened, manyDialog, closedByEsc, singleDialog, saved, sessionClips };
        result.uploadDialog =
          manyOpened &&
          !!manyDialog && manyDialog.clips === sessionClips && sessionClips >= 3 && manyDialog.vis === 3 && manyDialog.cats === 15 && manyDialog.note && manyDialog.clipsHeight > 100 &&
          closedByEsc &&
          !!singleDialog && singleDialog.single && singleDialog.tags.includes('#klip') && /Kine/.test(singleDialog.desc) && singleDialog.tagsAfter.includes('#test_tag') &&
          !!saved && saved.visibility === 'subscribers' && Array.isArray(saved.hashtags) && saved.hashtags.includes('test_tag') && saved.category === 'catGaming' && saved.hashtags.includes('klip');
      }
    }
    for (const tab of ['clips', 'settings', 'games', 'upload', 'account', 'app', 'about']) {
      kine.openSettings(tab === 'settings' ? 'settings:hotkeys' : tab);
      await sleep(900);
      await shot(kine.settingsWindow, `settings-${tab}`);
    }
    // Nastavení po oddílech: Záznam má šest ikon nahoře (zkratky, kvalita, zvuk, kamera, výkon, úložiště), každá ukáže
    // jen svůj oddíl; vzhled, obecné a o appce jsou zvlášť v záložce Appka (0.10.8). Vysvětlení až pod otazníčkem.
    kine.openSettings('settings:hotkeys');
    await sleep(700);
    if (kine.settingsWindow && !kine.settingsWindow.isDestroyed()) {
      const sw = kine.settingsWindow;
      const nav = await sw.webContents.executeJavaScript(
        `(() => { const chips = [...document.querySelectorAll('.section-nav .section-chip')]; return { count: chips.length, icons: chips.every((c) => c.querySelector('svg.icon')), active: (document.querySelector('.section-chip.active') || {}).dataset?.section, panels: document.querySelectorAll('.settings-page > .panel').length, hints: document.querySelectorAll('.settings-page .help-text').length, helpBtns: document.querySelectorAll('.settings-page .help-btn').length, groups: document.querySelectorAll('.section-nav .section-group').length }; })()`
      );
      const captureChips = await sw.webContents.executeJavaScript(`[...document.querySelectorAll('.section-nav .section-chip')].map((c) => c.dataset.section).join(',')`);
      // Jednoduchý / Pro režim (0.28.0): Jednoduchý schová hlas, obraz v obraze a výkon; Pro je vrátí.
      const chipsNow = () => sw.webContents.executeJavaScript(`[...document.querySelectorAll('.section-nav .section-chip')].map((c) => c.dataset.section).join(',')`);
      await sw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-mode-btn[data-mode="simple"]'); if (b) b.click(); return !!b; })()`);
      await sleep(400);
      const simpleChips: string = await chipsNow();
      const simpleMore = await sw.webContents.executeJavaScript(`!!document.querySelector('.simple-more-btn') && !!document.querySelector('.side-mode-btn.active[data-mode="simple"]')`);
      const simpleSaved = kine.settings.get().uiMode === 'simple';
      const simpleGames = await sw.webContents.executeJavaScript(`(() => { const g = document.querySelector('.side .tab[data-tab="games"]'); return !!g && getComputedStyle(g).display === 'none'; })()`);
      await sw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.simple-more-btn'); if (b) b.click(); return !!b; })()`);
      await sleep(400);
      const proChips: string = await chipsNow();
      result.uiModeOk = simpleChips === 'hotkeys,quality,audio,camera,storage' && simpleMore && simpleGames && simpleSaved && proChips === captureChips && kine.settings.get().uiMode === 'pro';
      if (!result.uiModeOk) log(`uiMode: simple=${simpleChips} games=${simpleGames} more=${simpleMore} saved=${simpleSaved} pro=${proChips}`);
      // Přepnutí Jednoduchý/Pro (0.38.0): okno se nestaví znovu, položky jen přejedou na nová místa -
      // chvíli po kliknutí běží animace a po ní je klid. Pak zpátky na Pro, ať navazující kroky sedí.
      await sw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-mode-btn[data-mode="simple"]'); if (b) b.click(); return !!b; })()`);
      await sleep(60);
      const afterSwitch = await sw.webContents.executeJavaScript(`document.getAnimations().length > 0`);
      await sleep(300);
      await sw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-mode-btn[data-mode="pro"]'); if (b) b.click(); return !!b; })()`);
      await sleep(400);
      // Překreslení z pozadí (stav z hlavního procesu, stejný pohled) se nesmí animovat.
      (kine as any).pushStatus();
      await sleep(150);
      const afterBg = await sw.webContents.executeJavaScript(`!!document.querySelector('.page.view-enter')`);
      const afterSection = await sw.webContents.executeJavaScript(`(() => { const c = document.querySelector('.section-chip:not(.active)'); if (!c) return false; c.click(); return !!document.querySelector('.page.view-enter'); })()`);
      result.viewMotion = { afterSwitch, afterBg, afterSection };
      result.viewMotionOk = afterSwitch && afterSection && !afterBg;
      await sw.webContents.executeJavaScript(`(() => { const c = document.querySelector('.side .tab[data-tab="app"]'); if (c) c.click(); return !!c; })()`);
      await sleep(300);
      await sw.webContents.executeJavaScript(`(() => { const c = document.querySelector('.section-chip[data-section="general"]'); if (c) c.click(); return !!c; })()`);
      await sleep(400);
      const general = await sw.webContents.executeJavaScript(`(() => ({ active: (document.querySelector('.section-chip.active') || {}).dataset?.section, lang: !!document.querySelector('.general-panel select'), hotkeys: document.querySelectorAll('.hotkey').length, appTab: !!document.querySelector('.side .tab.active[data-tab="app"]'), chips: [...document.querySelectorAll('.section-nav .section-chip')].map((c) => c.dataset.section).join(',') }))()`);
      await sw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.general-panel .help-btn'); if (b) b.click(); return !!b; })()`);
      await sleep(300);
      const helpOpen = await sw.webContents.executeJavaScript(`document.querySelectorAll('.general-panel .help-text').length === 1 && !!document.querySelector('.general-panel .help-btn.open')`);
      await shot(sw, 'settings-general');
      // Emoji v okně nikde (ikony jsou SVG) - text bez znaků z rozsahu emoji / dingbatů.
      const emoji = await sw.webContents.executeJavaScript(`(() => { const t = document.body.innerText; return (t.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/gu) || []).join(''); })()`);
      // Staré cíle z dřívějších verzí (upozornění, hlavní proces): "settings:look" a "about" vedou do Appky.
      const where = () => sw.webContents.executeJavaScript(`({ tab: (document.querySelector('.side .tab.active') || {}).dataset?.tab, section: (document.querySelector('.section-chip.active') || {}).dataset?.section, about: !!document.querySelector('.copy-diagnostics'), look: !!document.querySelector('.appearance-panel') })`);
      kine.openSettings('settings:look');
      await sleep(500);
      const oldLook = await where();
      kine.openSettings('about');
      await sleep(500);
      const oldAbout = await where();
      await shot(sw, 'settings-app-about');
      const legacy = oldLook.tab === 'app' && oldLook.section === 'look' && oldLook.look && oldAbout.tab === 'app' && oldAbout.section === 'about' && oldAbout.about;
      result.settingsSections = { nav, captureChips, general, helpOpen, emoji, oldLook, oldAbout };
      result.settingsSectionsOk =
        nav.count === 8 && nav.groups === 3 && captureChips === 'hotkeys,voice,quality,audio,camera,pip,performance,storage' && nav.icons && nav.active === 'hotkeys' && nav.panels === 1 && nav.hints === 0 && nav.helpBtns >= 3 &&
        general.active === 'general' && general.appTab && general.chips === 'look,general,about' && general.lang && general.hotkeys === 0 && helpOpen && emoji === '' && legacy;
    }

    // Nahrání a sdílení: viditelnost má tři volby (i "jen odběratelé"), k tomu hashtagy ke všemu a kategorie.
    kine.openSettings('upload');
    await sleep(700);
    if (kine.settingsWindow && !kine.settingsWindow.isDestroyed()) {
      result.uploadSettings = await kine.settingsWindow.webContents.executeJavaScript(
        `(() => { const v = document.querySelector('.visibility-select'); const c = document.querySelector('.upload-category-setting'); return !!v && v.options.length === 3 && !!c && c.options.length === 15 && !!document.querySelector('.upload-hashtags-setting'); })()`
      );
    }

    // Zrušit / Znovu u nahrávání: karta klipu (nahrává se 37 %) má Zrušit a Znovu,
    // Zrušit vrátí klip mezi nenahrané; čekající jde zrušit i z hlavičky přehrávače.
    kine.openSettings('clips');
    await sleep(700);
    if (kine.settingsWindow && !kine.settingsWindow.isDestroyed() && clip2) {
      const sw2 = kine.settingsWindow;
      (kine.library as any).setUpload(clip2.id, { state: 'uploading', percent: 37, videoId: 'e2e' + '0'.repeat(29) });
      await sleep(700);
      const card = await sw2.webContents.executeJavaScript(
        `(() => { const c = [...document.querySelectorAll('.clips .clip')].find((x) => x.querySelector('.upload-cancel')); return c ? { cancel: !!c.querySelector('.upload-cancel'), restart: !!c.querySelector('.upload-restart'), text: c.querySelector('.upload-paused-row')?.textContent ?? '' } : null; })()`
      );
      await shot(sw2, 'upload-cancel-card');
      await sw2.webContents.executeJavaScript(`(() => { const b = document.querySelector('.clips .clip .upload-cancel'); if (b) b.click(); return !!b; })()`);
      await sleep(700);
      const cleared = kine.library.get(clip2.id)?.upload == null;
      const buttonsGone = await sw2.webContents.executeJavaScript(`!document.querySelector('.clips .clip .upload-cancel')`);
      // Čekající nahrávání a přehrávač: Zrušit v hlavičce.
      (kine.library as any).setUpload(clip2.id, { state: 'queued' });
      await sleep(600);
      await sw2.webContents.executeJavaScript(`(() => { const c = [...document.querySelectorAll('.clips .clip')].find((x) => x.querySelector('.upload-cancel')); const t = c && c.querySelector('.thumb'); if (t) t.click(); return !!t; })()`);
      await sleep(900);
      const headCancel = await sw2.webContents.executeJavaScript(`(() => { const b = document.querySelector('.overlay .player-head .player-upload-cancel'); return !!b && !b.classList.contains('hidden'); })()`);
      await shot(sw2, 'upload-cancel-player');
      await sw2.webContents.executeJavaScript(`(() => { const b = document.querySelector('.overlay .player-head .player-upload-cancel'); if (b) b.click(); return !!b; })()`);
      await sleep(700);
      const headCleared = kine.library.get(clip2.id)?.upload == null;
      const headHidden = await sw2.webContents.executeJavaScript(`(() => { const b = document.querySelector('.overlay .player-head .player-upload-cancel'); return !b || b.classList.contains('hidden'); })()`);
      await sw2.webContents.executeJavaScript(`(() => { const b = document.querySelector('.overlay .player-close'); if (b) b.click(); return !!b; })()`);
      await sleep(500);
      result.uploadCancelUi = { card, cleared, buttonsGone, headCancel, headCleared, headHidden };
      result.uploadCancelUiOk = !!card && card.cancel && card.restart && /37/.test(card.text) && cleared && buttonsGone && headCancel && headCleared && headHidden;
    }

    // Přehrávač jako vrstva přes okno: klik na náhled prvního klipu otevře
    // .overlay s <video> (mřížka pod ním zůstává - žádná karta se neroztahuje).
    kine.openSettings('clips');
    await sleep(700);
    const win = kine.settingsWindow;
    if (win && !win.isDestroyed()) {
      const gridBefore = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.clips .clip')].map((c) => c.getBoundingClientRect().top + ':' + c.getBoundingClientRect().left).join('|')`);
      await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip .thumb'); if (t) t.click(); return !!t; })()`);
      let videoOk = false;
      for (let i = 0; i < 20 && !videoOk; i++) {
        await sleep(300);
        videoOk = await win.webContents.executeJavaScript(
          `(() => { const v = document.querySelector('.overlay .player-box video'); return !!v && v.readyState >= 1 && v.videoWidth > 0; })()`
        );
      }
      result.inlinePlayer = videoOk;
      const gridAfter = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.clips .clip')].map((c) => c.getBoundingClientRect().top + ':' + c.getBoundingClientRect().left).join('|')`);
      result.gridUntouched = gridBefore === gridAfter && !(await win.webContents.executeJavaScript(`!!document.querySelector('.clip.playing')`));
      await shot(win, 'settings-clips-player');

      // Úpravy: tlačítko Upravit rozbalí osu, I/O nastaví začátek a konec
      // podle přehrávání, "Uložit jako nový klip" vyrobí další klip.
      // Titulky pro zkoušku záložky Titulky (níž): podstrčené dřív, než se úpravy otevřou - záložka si je načte.
      const subsDoc = {
        version: 1, language: 'en', burn: true,
        style: { size: 6, position: 'bottom', outline: true, box: false, uppercase: false, names: false },
        speakers: [{ id: 'me', name: 'Me', color: '#ffffff' }, { id: 's1', name: 'Voice 1', color: '#ffd84a' }],
        lines: [{ id: 'a', t0: 0.2, t1: 1.6, text: 'E2E SUBS ONE', speaker: 'me' }, { id: 'b', t0: 0.8, t1: 1.9, text: 'second line', speaker: 's1' }],
      };
      const subsStore = (kine as any).subs;
      for (const c of kine.library.list()) subsStore.put(c.id, subsDoc);
      const countBefore = kine.library.list().length;
      await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.player-head .player-edit')].find((x) => !x.disabled); if (b) b.click(); return !!b; })()`);
      await sleep(400);
      result.trimPanel = await win.webContents.executeJavaScript(`!!document.querySelector('.player-box.editing .trim:not(.hidden) .tl-handle.start')`);
      await win.webContents.executeJavaScript(
        `(() => { const v = document.querySelector('.overlay video'); v.pause(); v.currentTime = 1; return true; })()`
      );
      await sleep(400);
      await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }))`);
      await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.overlay video'); v.currentTime = Math.min(v.duration - 0.1, 3); return true; })()`);
      await sleep(400);
      await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }))`);
      await sleep(200);
      result.trimValues = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.trim-times b')].map((b) => b.textContent).join(' ')`);
      await shot(win, 'settings-clips-trim');
      // Karty úprav (0.18.0): Zvuk - hlasitost a zatmívačky; změna rozsvítí tečku u karty a povolí uložení.
      const editTabs = await win.webContents.executeJavaScript(`(async () => {
        const q = (sel) => document.querySelector('.player-box.editing ' + sel);
        const visible = (el) => !!el && el.getBoundingClientRect().height > 0;
        const tabs = [...document.querySelectorAll('.player-box.editing .trim-tab')].map((b) => b.dataset.tab);
        const before = { format: visible(q('.trim-output')), sound: visible(q('.trim-sound')), overlays: visible(q('.trim-overlays')) };
        q('.trim-tab[data-tab="sound"]').click();
        const range = q('.trim-volume');
        range.value = '60';
        range.dispatchEvent(new Event('input', { bubbles: true }));
        const fade = q('.trim-fade-in');
        fade.click();
        await new Promise((r) => setTimeout(r, 50));
        const sound = { visible: visible(q('.trim-sound')), formatHidden: !visible(q('.trim-output')), value: q('.trim-volume-val').textContent, dot: !q('.trim-tab[data-tab="sound"] .trim-tab-dot').classList.contains('hidden'), fade: fade.checked };
        return { tabs, before, sound };
      })()`);
      await shot(win, 'settings-clips-sound');
      const editTabsBack = await win.webContents.executeJavaScript(`(async () => {
        const q = (sel) => document.querySelector('.player-box.editing ' + sel);
        const range = q('.trim-volume');
        range.value = '100';
        range.dispatchEvent(new Event('input', { bubbles: true }));
        q('.trim-fade-in').click();
        q('.trim-tab[data-tab="format"]').click();
        await new Promise((r) => setTimeout(r, 50));
        return { dotGone: q('.trim-tab[data-tab="sound"] .trim-tab-dot').classList.contains('hidden'), format: q('.trim-output').getBoundingClientRect().height > 0, steps: document.querySelectorAll('.player-box.editing .trim-step').length };
      })()`);
      result.editTabs = { ...editTabs, back: editTabsBack };
      result.editTabsOk =
        editTabs.tabs.join(',') === 'format,effects,sound,overlays,subs' && editTabs.before.format && !editTabs.before.sound && !editTabs.before.overlays &&
        editTabs.sound.visible && editTabs.sound.formatHidden && editTabs.sound.value === '60 %' && editTabs.sound.dot && editTabs.sound.fade &&
        editTabsBack.dotGone && editTabsBack.format && editTabsBack.steps === 2;
      // Karta Efekty (0.38.0): barvy, pruhy a úder v místě ukazatele; náhled hned, tečka u karty, odebrání uklidí.
      const clipFx = await win.webContents.executeJavaScript(`(async () => {
        const q = (sel) => document.querySelector('.player-box.editing ' + sel);
        q('.trim-tab[data-tab="effects"]').click();
        q('.trim-filter-teal').click();
        q('.trim-fx-bars').click();
        q('.trim-hit-slam').click();
        await new Promise((r) => setTimeout(r, 80));
        const on = { filter: q('.player-video').style.filter, bars: !q('.player-fx-bars').classList.contains('hidden'), chips: document.querySelectorAll('.trim-hits .chip').length, dot: !q('.trim-tab[data-tab="effects"] .trim-tab-dot').classList.contains('hidden'), save: !q('.trim-actions .primary').disabled };
        return on;
      })()`);
      await shot(win, 'settings-clips-effects');
      // Barvy, kamera a zpět/znovu (0.41.0): posuvník hned mění náhled, Zpět ho vrátí, Znovu zase přidá.
      const grade = await win.webContents.executeJavaScript(`(async () => {
        const q = (sel) => document.querySelector('.player-box.editing ' + sel);
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const [colors, camera] = [...document.querySelectorAll('.player-box.editing .trim-more')];
        colors.open = true;
        await wait(50);
        const more = () => [...document.querySelectorAll('.player-box.editing .trim-more')];
        const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
        const rows = [...colors.querySelectorAll('input[type=range]')];
        const before = q('.player-video').style.filter;
        set(rows[0], '40');
        await wait(700);
        const on = q('.player-video').style.filter;
        q('.trim-undo').click(); await wait(150);
        const undone = q('.player-video').style.filter;
        q('.trim-redo').click(); await wait(150);
        const redone = q('.player-video').style.filter;
        q('.cmp-btn').click(); await wait(500);
        const cmpBox = q('.cmp').getBoundingClientRect();
        const compare = { shown: !q('.cmp').classList.contains('hidden'), w: cmpBox.width, drawn: q('.cmp canvas').width > 50 };
        q('.cmp-btn').click(); await wait(60);
        compare.off = q('.cmp').classList.contains('hidden');
        // Zpět / Znovu karty překreslí - vzít je znovu.
        const cam = more()[1];
        cam.open = true;
        await wait(50);
        set(cam.querySelector('input[type=range]'), '250');
        await wait(700);
        cam.scrollIntoView({ block: 'nearest' });
        return { compare, sliders: rows.length, before, on, undone, redone, keys: cam.querySelectorAll('.chip').length, clip: q('.player-video').style.clipPath, zoom: q('.player-video').style.transform };
      })()`);
      await shot(win, 'settings-clips-grade');
      const gradeOff = await win.webContents.executeJavaScript(`(async () => {
        const [colors, camera] = [...document.querySelectorAll('.player-box.editing .trim-more')];
        colors.querySelector('.grade-reset').click();
        for (const b of [...camera.querySelectorAll('.chip button:last-child')]) b.click();
        await new Promise((r) => setTimeout(r, 200));
        const v = document.querySelector('.player-box.editing .player-video');
        colors.open = false; camera.open = false;
        return { filter: v.style.filter, transform: v.style.transform };
      })()`);
      result.grade = { ...grade, gradeOff };
      result.gradeOk = grade.compare.shown && grade.compare.w > 200 && grade.compare.drawn && grade.compare.off && grade.sliders === 10 && /url/.test(grade.on) && !/url/.test(grade.before) && !/url/.test(grade.undone) && /url/.test(grade.redone) && grade.keys >= 1 && /scale/.test(grade.zoom) && !/url/.test(gradeOff.filter) && !/scale/.test(gradeOff.transform);
      const clipFxOff = await win.webContents.executeJavaScript(`(async () => {
        const q = (sel) => document.querySelector('.player-box.editing ' + sel);
        q('.trim-effects .seg').click();
        q('.trim-fx-bars').click();
        q('.trim-hits .chip button:last-child').click();
        q('.trim-tab[data-tab="format"]').click();
        await new Promise((r) => setTimeout(r, 50));
        return q('.player-video').style.filter === '' && q('.trim-tab[data-tab="effects"] .trim-tab-dot').classList.contains('hidden');
      })()`);
      result.clipFx = { ...clipFx, off: clipFxOff };
      result.clipFxOk = /contrast/.test(clipFx.filter) && clipFx.bars && clipFx.chips === 1 && clipFx.dot && clipFx.save && clipFxOff;
      // Titulky (0.19.0): záložka ukáže uložené řádky a mluvčí, náhled leží přes video ve správný čas,
      // úprava textu se sama uloží. Bez modelu řeči (v testu není) - dokument je podstrčený (výš).
      const subsUi = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const q = (sel) => document.querySelector('.player-box.editing ' + sel);
        q('.trim-tab[data-tab="subs"]').click();
        await wait(300);
        const rows = document.querySelectorAll('.player-box.editing .subs-row').length;
        const chips = document.querySelectorAll('.player-box.editing .subs-chip').length;
        const v = document.querySelector('.overlay video');
        v.pause();
        v.currentTime = 1.0;
        await wait(500);
        const layer = [...document.querySelectorAll('.player-stage .subs-line')].map((e) => e.textContent + '|' + getComputedStyle(e).color);
        const box = document.querySelector('.player-stage .subs-layer').getBoundingClientRect();
        const video = v.getBoundingClientRect();
        const text = q('.subs-row .subs-text');
        text.value = 'edited by test';
        text.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(1000);
        const layer2 = [...document.querySelectorAll('.player-stage .subs-line')].map((e) => e.textContent);
        // Poloha posuvníkem: nahoře drží titulky horní okraj obrazu, dole spodní.
        const layerEl = document.querySelector('.player-stage .subs-layer');
        const slide = async (value) => { const y = q('.subs-y'); y.value = String(value); y.dispatchEvent(new Event('input', { bubbles: true })); await wait(150); const line = document.querySelector('.player-stage .subs-line').getBoundingClientRect(); const b = layerEl.getBoundingClientRect(); return { anchor: layerEl.dataset.anchor, rel: Math.round(((line.top + line.bottom) / 2 - b.top) / b.height * 100) }; };
        const up = await slide(15);
        const down = await slide(94);
        return { rows, chips, layer, layer2, up, down, language: !!q('.subs-language') || !!document.querySelector('.player-box.editing .subs-y'), inside: box.width > 100 && box.bottom <= video.bottom + 2 && box.top >= video.top - 2, dot: !q('.trim-tab[data-tab="subs"] .trim-tab-dot').classList.contains('hidden'), canSave: !document.querySelector('.player-box.editing .trim-actions button').disabled, status: (await window.kine.speechStatus()).state };
      })()`);
      await shot(win, 'settings-clips-subs');
      const subsSaved = kine.library.list().some((c) => subsStore.get(c.id)?.lines[0]?.text === 'edited by test');
      result.subs = { ...subsUi, saved: subsSaved };
      result.subsOk =
        subsUi.rows === 2 && subsUi.chips === 2 && subsUi.layer.length === 2 && /^E2E SUBS ONE\|rgb\(255, 255, 255\)$/.test(subsUi.layer[0]) && /^second line\|rgb\(255, 216, 74\)$/.test(subsUi.layer[1]) &&
        subsUi.layer2[0] === 'edited by test' && subsUi.inside && subsUi.dot && subsUi.canSave && subsSaved &&
        subsUi.up.anchor === 'top' && subsUi.up.rel < 40 && subsUi.down.anchor === 'bottom' && subsUi.down.rel > 70 && subsUi.status === (process.env.KINE_TEST_SPEECH_MODELS ? 'ready' : 'missing');
      await win.webContents.executeJavaScript(`(() => { document.querySelector('.player-box.editing .trim-tab[data-tab="format"]').click(); return true; })()`);
      // Formát na výšku: přepínač ukáže stínování mimo výřez 9:16 a zakáže "Nahradit původní".
      await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.trim button.seg')].find((x) => /9:16/.test(x.textContent)); if (b) b.click(); return !!b; })()`);
      await sleep(300);
      result.verticalUi = await win.webContents.executeJavaScript(
        `(() => { const shades = [...document.querySelectorAll('.crop-shade:not(.hidden)')]; const replace = [...document.querySelectorAll('.trim-actions button')][1]; return shades.length === 2 && shades.every((s) => s.getBoundingClientRect().width > 50) && !!replace && replace.disabled; })()`
      );
      await shot(win, 'settings-clips-vertical');
      // Na výšku (9:16) leží náhled titulků ve výřezu a písmo je menší - řádek se musí vejít do úzkého obrazu.
      const subsVertical = await win.webContents.executeJavaScript(`(() => {
        const layer = document.querySelector('.player-stage .subs-layer');
        const l = layer.getBoundingClientRect();
        const c = document.querySelector('.crop-window').getBoundingClientRect();
        const v = document.querySelector('.overlay video').getBoundingClientRect();
        return { layerW: Math.round(l.width), cropW: Math.round(c.width), layerLeft: Math.round(l.left), cropLeft: Math.round(c.left), videoW: Math.round(v.width), font: parseFloat(layer.style.fontSize) };
      })()`);
      result.subsVertical = subsVertical;
      result.subsVerticalOk = Math.abs(subsVertical.layerW - subsVertical.cropW) <= 2 && Math.abs(subsVertical.layerLeft - subsVertical.cropLeft) <= 2 && subsVertical.layerW < subsVertical.videoW * 0.6 && subsVertical.font > 4 && subsVertical.font < subsVertical.layerW * 0.12;
      await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.trim button.seg')][0]; if (b) b.click(); return true; })()`);
      await sleep(200);
      await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.trim-actions button')][0]; if (b && !b.disabled) b.click(); return !!b && !b.disabled; })()`);
      let trimmed = false;
      for (let i = 0; i < 60 && !trimmed; i++) {
        await sleep(500);
        trimmed = kine.library.list().length === countBefore + 1;
      }
      const trimmedClip = kine.library.list().find((c) => /\(edited\)/.test(c.title));
      result.trimNewClip = trimmed && !!trimmedClip && trimmedClip.durationSeconds > 1 && trimmedClip.durationSeconds < 3.5;
      // Nový klip vznikl s titulky vypálenými do obrazu (ffmpeg filtr ass) - dokument se k němu proto nepřenáší.
      result.subsBurned = !!trimmedClip && !subsStore.has(trimmedClip.id);
      for (const c of kine.library.list()) subsStore.remove(c.id);
      result.trimDuration = trimmedClip?.durationSeconds;
      await sleep(600);
      await shot(win, 'settings-clips-trimmed');
      // Escape zavře vrstvu.
      await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(300);
      result.overlayClosed = !(await win.webContents.executeJavaScript(`!!document.querySelector('.overlay')`));

      // Výřez na výšku 9:16: nový klip, šířka = výška · 9/16 (u 1280×800 tedy 450×800).
      if (clip1) {
        const fxClip = await (kine as any).trimClip(clip1.id, { start: 0.5, end: 2.5, mute: false, mode: 'new', look: { filter: 'teal', bars: true, blur: true, push: true, zoom: 1.15, hits: [{ at: 1.5, kind: 'slam' }, { at: 9, kind: 'rgb' }] } });
        result.clipFxRenderOk = !!fxClip && Math.abs(fxClip.durationSeconds - 2) < 0.25;
        if (fxClip) {
          (kine as any).library.remove(fxClip.id);
          (kine as any).library.purge(fxClip.id);
        }
        const vertical = await (kine as any).trimClip(clip1.id, { start: 0, end: 2, mute: false, mode: 'new', vertical: 'center' });
        result.verticalSize = `${vertical.width}x${vertical.height}`;
        result.vertical = !!vertical.width && !!vertical.height && Math.abs(vertical.width - Math.round((vertical.height * 9) / 16)) <= 2 && /vertical/.test(vertical.title);
        // Rozmazané pozadí: taky 9:16, stejná výška jako původní (celý obraz zmenšený doprostřed).
        const blur = await (kine as any).trimClip(clip1.id, { start: 0, end: 2, mute: false, mode: 'new', vertical: 'blur' });
        result.verticalBlurSize = `${blur.width}x${blur.height}`;
        result.verticalBlur = !!blur.width && !!blur.height && Math.abs(blur.width - Math.round((blur.height * 9) / 16)) <= 2 && blur.height === vertical.height && blur.durationSeconds > 1.5;
      }

      // Rychlost a text: přehrávač, Upravit, 2×, text ve žlutém pruhu dole -> nový klip poloviční
      // délky a v obraze žlutý pruh (horní okraj pruhu bez písmen musí být žlutý).
      {
        const before = new Set(kine.library.list().map((c) => c.id));
        await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip .thumb'); if (t) t.click(); return !!t; })()`);
        let ready = false;
        for (let i = 0; i < 20 && !ready; i++) {
          await sleep(300);
          ready = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.overlay .player-box video'); return !!v && v.readyState >= 1 && v.videoWidth > 0; })()`);
        }
        await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.player-head .player-edit')].find((x) => !x.disabled); if (b) b.click(); return !!b; })()`);
        await sleep(400);
        // Rozložení úprav (0.13.1): hlavička jeden řádek a vidět, scéna se nesmrskla (video celé v ní),
        // ovládání POD obrazem bez posuvníku (osa je jen jedna - ta s úchyty pod ovládáním), okno neodrolované.
        const editLayout = await win.webContents.executeJavaScript(`(() => {
          const box = document.querySelector('.player-box.editing'); const head = box && box.querySelector('.player-head'); const st = box && box.querySelector('.player-stage');
          const v = st && st.querySelector('video'); const c = st && st.querySelector('.player-controls'); const seek = c && c.querySelector('.pc-seek'); const tl = box && box.querySelector('.trim .tl');
          if (!box || !head || !st || !v || !c || !seek || !tl) return null;
          const r = (el) => el.getBoundingClientRect();
          return { headH: r(head).height, headTop: r(head).top - r(box).top, stageBottom: r(st).bottom, videoBottom: r(v).bottom, videoTop: r(v).top, stageTop: r(st).top, controlsTop: r(c).top, controlsBottom: r(c).bottom, tlTop: r(tl).top,
            seekHidden: getComputedStyle(seek).display === 'none', controlsOpacity: getComputedStyle(c).opacity, controlsPos: getComputedStyle(c).position, boxScroll: box.scrollTop };
        })()`);
        result.editLayout = editLayout;
        result.editLayoutOk =
          !!editLayout && editLayout.headH < 60 && editLayout.headTop >= -1 && editLayout.videoTop >= editLayout.stageTop - 1 && editLayout.videoBottom <= editLayout.stageBottom + 1 &&
          editLayout.controlsTop >= editLayout.videoBottom - 1 && editLayout.tlTop >= editLayout.controlsBottom - 1 && editLayout.seekHidden && editLayout.controlsOpacity === '1' && editLayout.controlsPos === 'static' && editLayout.boxScroll === 0;
        const speedSet: boolean = await win.webContents.executeJavaScript(
          `(() => { const b = [...document.querySelectorAll('.trim-speed button.seg')].find((x) => x.textContent.trim() === '2×'); if (b) b.click(); return !!b && b.classList.contains('active'); })()`
        );
        const rate: number = await win.webContents.executeJavaScript(`document.querySelector('.overlay video').playbackRate`);
        // Překryvy: "+ Text" přidá text (dole uprostřed), pak pole a styl.
        // Překryvy jsou na vlastní kartě úprav - přepnout na ni jako hráč.
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.player-box.editing .trim-tab[data-tab="overlays"]'); if (b) b.click(); return !!b; })()`);
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.trim-add-text'); if (b) b.click(); return !!b; })()`);
        await sleep(200);
        await win.webContents.executeJavaScript(
          `(() => { const i = document.querySelector('input.trim-text'); i.value = 'E2E TEXT'; i.dispatchEvent(new Event('input', { bubbles: true })); const s = document.querySelector('select.trim-text-style'); s.value = 'yellow'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`
        );
        let preview = false;
        for (let i = 0; i < 20 && !preview; i++) {
          await sleep(200);
          preview = await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.overlay-layer:not(.hidden) .ov-item canvas'); return !!c && c.getBoundingClientRect().width > 20; })()`);
        }
        // Čip překryvu, posuvník velikosti a volba "celou dobu" jsou na místě; obrázek / GIF nabídka taky.
        const overlayUi = await win.webContents.executeJavaScript(
          `(() => ({ chips: document.querySelectorAll('.trim-ov-chips .ov-chip').length, size: !!document.querySelector('input.trim-ov-size'), whole: !!document.querySelector('.trim-ov-time input[type=checkbox]:checked'), image: !!document.querySelector('.trim-add-image'), gif: !!document.querySelector('.trim-add-gif'), selected: !!document.querySelector('.ov-item.selected .ov-handle') }))()`
        );
        // Hledání GIFů (Giphy přes Kine, 0.13.0): tlačítko GIF otevře pole hledání, vlastní soubor a "Powered by GIPHY";
        // bez přihlášení (e2e) napíše stav - nic nespadne; zavření zase schová.
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.trim-add-gif'); if (b) b.click(); return !!b; })()`);
        // Pole hledání musí být čitelné (dřív bílé písmo na bílém poli).
        const field = await win.webContents.executeJavaScript(`(() => { const s = getComputedStyle(document.querySelector('.gif-query')); return { color: s.color, bg: s.backgroundColor }; })()`);
        const lum = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((a, x) => a + Number(x), 0) / 3;
        result.searchField = field;
        result.searchFieldOk = lum(field.color) - lum(field.bg) > 120;
        let gifStatus = '';
        for (let i = 0; i < 25 && !gifStatus; i++) {
          await sleep(200);
          gifStatus = await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.gif-picker:not(.hidden) .gif-status'); const grid = document.querySelector('.gif-picker:not(.hidden) .gif-grid'); return (grid && grid.childElementCount > 0) ? 'results' : (s ? s.textContent : ''); })()`);
        }
        const gifUi = await win.webContents.executeJavaScript(
          `(() => { const p = document.querySelector('.gif-picker'); return { open: !!p && !p.classList.contains('hidden'), query: !!p?.querySelector('input.gif-query'), own: !!p?.querySelector('button[title]'), attribution: (p?.querySelector('.gif-attribution')?.textContent || '').includes('GIPHY') }; })()`
        );
        await shot(win, 'settings-clips-gifs');
        // Panel úprav roluje kolečkem - dolů i ZPÁTKY nahoru (0.13.1; dřív se okno "zamklo" dole):
        // skutečné kolečko myši nad osou, okno přehrávače samo se přitom nehýbe.
        const scrollInfo: { canScroll: boolean; x: number; y: number; top: number; boxTop: number } | null = await win.webContents.executeJavaScript(
          `(() => { const box = document.querySelector('.player-box.editing'); const tr = box && box.querySelector('.trim'); if (!tr) return null; const r = tr.getBoundingClientRect(); return { canScroll: tr.scrollHeight > tr.clientHeight + 4, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 28), top: tr.scrollTop, boxTop: box.scrollTop }; })()`
        );
        const trimScroll = async () => win.webContents.executeJavaScript(`(() => { const box = document.querySelector('.player-box.editing'); const tr = box && box.querySelector('.trim'); return tr ? { top: tr.scrollTop, boxTop: box.scrollTop, max: tr.scrollHeight - tr.clientHeight } : null; })()`);
        const wheel = async (dy: number) => {
          win.webContents.sendInputEvent({ type: 'mouseMove', x: scrollInfo!.x, y: scrollInfo!.y });
          await sleep(60);
          win.webContents.sendInputEvent({ type: 'mouseWheel', x: scrollInfo!.x, y: scrollInfo!.y, deltaX: 0, deltaY: dy, canScroll: true } as any);
          await sleep(350);
          return trimScroll();
        };
        let wheelOk = false;
        let wheelInfo: any = null;
        if (scrollInfo?.canScroll) {
          // Směr kolečka v Chromiu: záporné deltaY = dolů; kdyby ne, zkusí se i opačně.
          let down = await wheel(-600);
          let dir = -600;
          if (down && down.top <= scrollInfo.top) {
            down = await wheel(600);
            dir = 600;
          }
          const up = await wheel(-dir);
          wheelInfo = { start: scrollInfo.top, down: down?.top, up: up?.top, max: down?.max, boxTop: up?.boxTop, dir };
          wheelOk = !!down && !!up && down.top > scrollInfo.top && up.top < down.top && up.boxTop === 0 && down.boxTop === 0;
        } else {
          // Panel úprav se pod video vejde celý (od 0.18.0 jsou volby v kartách) - není co posouvat.
          wheelInfo = { canScroll: false, info: scrollInfo };
          wheelOk = !!scrollInfo && scrollInfo.boxTop === 0;
        }
        result.trimWheel = wheelInfo;
        result.trimWheelOk = wheelOk;
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.trim-add-gif'); if (b) b.click(); return !!b; })()`);
        await sleep(150);
        const gifClosed = await win.webContents.executeJavaScript(`!!document.querySelector('.gif-picker.hidden')`);
        overlayUi.gifPicker = { ...gifUi, status: gifStatus, closed: gifClosed };
        result.overlayUi = overlayUi;
        result.overlayUiOk = overlayUi.chips === 1 && overlayUi.size && overlayUi.whole && overlayUi.image && overlayUi.gif && overlayUi.selected && gifUi.open && gifUi.query && gifUi.own && gifUi.attribution && !!gifStatus && gifClosed;
        const lens: string = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.trim-times b')][2]?.textContent ?? ''`);
        await shot(win, 'settings-clips-text');
        await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.trim-actions button')][0]; if (b && !b.disabled) b.click(); return !!b && !b.disabled; })()`);
        let made: any = null;
        for (let i = 0; i < 80 && !made; i++) {
          await sleep(500);
          made = kine.library.list().find((c) => !before.has(c.id));
        }
        const expected = Number(/→\s*([\d.]+)/.exec(lens)?.[1] ?? NaN);
        let pixel: number[] | null = null;
        if (made) {
          const framePath = join(outDir, 'text-frame.png');
          await runFfmpeg(['-loglevel', 'error', '-ss', '0.3', '-i', made.file, '-frames:v', '1', framePath], 30000).catch(() => undefined);
          const img = nativeImage.createFromPath(framePath);
          const { width: W, height: H } = img.getSize();
          if (W > 0 && H > 0) {
            const font = Math.round(H * 0.065);
            const py = Math.round(font * 0.3);
            const boxH = Math.round(font * 1.2) + 2 * py;
            const y = Math.round(H - boxH - H * 0.08 + py / 2);
            const bmp = img.toBitmap();
            const i = (y * W + Math.round(W / 2)) * 4;
            pixel = [bmp[i + 2], bmp[i + 1], bmp[i]];
          }
        }
        result.textSpeed = { speedSet, rate, preview, lens, expected, duration: made?.durationSeconds, pixel };
        result.textSpeedOk =
          speedSet && rate === 2 && preview && !!made && Math.abs(made.durationSeconds - expected) < 0.4 && !!pixel && pixel[0] > 190 && pixel[1] > 150 && pixel[2] < 120;
        await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
      }

      // Automatické klipy: falešné zprávy CS2 (Game State Integration) na lokální
      // port → série dvou zabití → po uklidnění jeden klip "Double kill".
      const ge = (kine as any).gameEvents;
      const port: number = ge?.port ?? 0;
      if (port) {
        const token = kine.settings.get().gsiToken;
        const postJson = (payload: unknown) =>
          new Promise<void>((resolve) => {
            const body = JSON.stringify(payload);
            const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
              res.resume();
              res.on('end', () => resolve());
            });
            req.on('error', () => resolve());
            req.end(body);
          });
        // CS2 posílá i skóre - do názvu klipu jde mapa a skóre z pohledu hráče ("Test 3:1").
        const post = (roundKills: number, matchKills: number) =>
          postJson({
            auth: { token },
            provider: { steamid: '1', appid: 730 },
            map: { name: 'de_test', team_ct: { score: 3 }, team_t: { score: 1 } },
            player: { steamid: '1', team: 'CT', state: { round_kills: roundKills }, match_stats: { kills: matchKills } },
          });
        // Knihovna přežívá mezi běhy zkoušky - hledá se jen klip, který teď přibyl.
        const knownIds = new Set(kine.library.list().map((c) => c.id));
        await post(0, 0);
        await post(1, 1);
        await post(2, 2);
        result.autoClipsLive = ge.live();
        let auto: any = null;
        for (let i = 0; i < 30 && !auto; i++) {
          await sleep(500);
          auto = kine.library.list().find((c) => !knownIds.has(c.id) && /Double kill/.test(c.title));
        }
        result.autoClip = !!auto;
        // Časy obou zabití jsou u klipu a AI je dostane (0.40.0).
        result.clipEvents = auto?.events ?? null;
        const evInfo = auto ? ((await (kine as any).aiClipInfos([auto.id], false))[0]?.events ?? '') : '';
        result.clipEventsOk = auto?.events?.length === 2 && auto.events.every((e: any) => e.t > 0 && e.t < auto.durationSeconds) && /reported by the game itself.*kill at .*number 2 in a row/.test(evInfo);
        result.autoClipTitle = auto?.title ?? null;
        result.autoClipContext = !!auto && /Double kill · Test 3:1$/.test(auto.title);

        // Dota 2 na stejném serveru (appid 570): dvě zabití v player.kills → "Double kill · Crystal Maiden".
        const dota = (kills: number) =>
          postJson({
            auth: { token },
            provider: { name: 'Dota 2', appid: 570, steamid: '1' },
            map: { matchid: '77', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
            player: { steamid: '1', kills, deaths: 0 },
            hero: { name: 'npc_dota_hero_crystal_maiden' },
          });
        const known2 = new Set(kine.library.list().map((c) => c.id));
        await dota(0);
        await dota(2);
        let dotaClip: any = null;
        for (let i = 0; i < 30 && !dotaClip; i++) {
          await sleep(500);
          dotaClip = kine.library.list().find((c) => !known2.has(c.id) && /Crystal Maiden/.test(c.title));
        }
        result.dota2Clip = !!dotaClip && /Double kill · Crystal Maiden$/.test(dotaClip.title) && ge.live() === 'dota2';

        // Minecraft: appka sleduje logs/latest.log ve složce ze --gameDir; řádek [CHAT] o smrti hráče = klip "Death".
        const mcDir = join(outDir, 'mc');
        mkdirSync(join(mcDir, 'logs'), { recursive: true });
        const mcLog = join(mcDir, 'logs', 'latest.log');
        writeFileSync(mcLog, '[10:00:00] [main/INFO]: Setting user: Tester\n[10:00:01] [Render thread/INFO]: [System] [CHAT] Tester joined the game\n');
        (kine as any).games.minecraftCmdline = `javaw -Xmx2G --gameDir "${mcDir}" --version 1.21`;
        ge.onGame('javaw.exe', 'Minecraft');
        await sleep(300);
        const mcLive = ge.live() === 'minecraft';
        const known3 = new Set(kine.library.list().map((c) => c.id));
        appendFileSync(mcLog, '[10:00:05] [Render thread/INFO]: [System] [CHAT] Tester was slain by Zombie\n[10:00:06] [Render thread/INFO]: [System] [CHAT] Tester has made the advancement [Stone Age]\n');
        let mcClips: any[] = [];
        for (let i = 0; i < 40 && mcClips.length < 2; i++) {
          await sleep(500);
          mcClips = kine.library.list().filter((c) => !known3.has(c.id));
        }
        ge.onGame(null, null);
        result.minecraftTitles = mcClips.map((c) => c.title);
        result.minecraftClip = mcLive && mcClips.length === 2 && mcClips.some((c) => /Death$/.test(c.title)) && mcClips.some((c) => /Advancement$/.test(c.title)) && ge.live() !== 'minecraft';

        // Rocket League: Stats API po TCP (objekty JSON za sebou bez oddělovače, rozsekané kdekoli,
        // Data jako zakódovaný text). Hráč = koho kamera sleduje; cizí gól nic, můj gól = "Goal · 1:0".
        {
          const rlMsg = (event: string, data: unknown) => JSON.stringify({ Event: event, Data: JSON.stringify(data) });
          const me = { Name: 'Tester', Shortcut: 1, TeamNum: 0 };
          const tick = (blue: number, orange: number) =>
            rlMsg('UpdateState', { Players: [], Game: { bHasTarget: true, Target: me, bReplay: false, Teams: [{ TeamNum: 0, Score: blue }, { TeamNum: 1, Score: orange }] } });
          const stream = [
            rlMsg('MatchCreated', {}),
            ...Array.from({ length: 12 }, () => tick(0, 0)),
            rlMsg('GoalScored', { GoalSpeed: 80, Scorer: { Name: 'Bot', Shortcut: 2, TeamNum: 1 } }),
            tick(0, 1),
            rlMsg('GoalScored', { GoalSpeed: 112.5, Scorer: me }),
            tick(1, 1),
          ].join('\r\n');
          const rlServer = createNetServer((sock) => {
            let at = 0;
            const timer = setInterval(() => {
              if (at >= stream.length) return clearInterval(timer);
              sock.write(stream.slice(at, at + 37));
              at += 37;
            }, 4);
            sock.on('error', () => clearInterval(timer));
            sock.on('close', () => clearInterval(timer));
          });
          await new Promise<void>((resolve) => rlServer.listen(0, '127.0.0.1', () => resolve()));
          const rlTestPort = (rlServer.address() as { port: number }).port;
          (ge as any).rlPort = rlTestPort;
          // Konfigurace hry: falešná instalace z Epicu (manifest launcheru s BOM), soubor
          // v UTF-16 s BOM a vypnutým Stats API. Appka ho při startu hry zapne a kódování nechá.
          const rlDir = join(outDir, 'rl');
          const rlManifests = join(rlDir, 'Manifests');
          const rlIni = join(rlDir, 'TAGame', 'Config', 'DefaultStatsAPI.ini');
          mkdirSync(dirname(rlIni), { recursive: true });
          mkdirSync(rlManifests, { recursive: true });
          const shippedIni = `[TAGame.MatchStatsExporter_TA]\r\nPacketSendRate=0\r\nPort=${rlTestPort}\r\n`;
          const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
          writeFileSync(rlIni, utf16(shippedIni));
          writeFileSync(join(rlManifests, 'RocketLeague.item'), '﻿' + JSON.stringify({ DisplayName: 'Rocket League®', LaunchExecutable: 'Binaries/Win64/RocketLeague.exe', InstallLocation: rlDir }));
          (ge as any).deps.epicManifestsDir = () => rlManifests;
          (ge as any).rlConfigFiles = [];
          const known4 = new Set(kine.library.list().map((c) => c.id));
          ge.onGame('rocketleague.exe', 'Rocket League');
          let rlClips: any[] = [];
          for (let i = 0; i < 40 && rlClips.length === 0; i++) {
            await sleep(500);
            rlClips = kine.library.list().filter((c) => !known4.has(c.id));
          }
          await sleep(1500);
          rlClips = kine.library.list().filter((c) => !known4.has(c.id));
          const rlLive = ge.live() === 'rocketleague';
          ge.onGame(null, null);
          await new Promise<void>((resolve) => rlServer.close(() => resolve()));
          result.rocketLeagueTitles = rlClips.map((c) => c.title);
          // Jediný klip (cizí gól ne) se skóre z pohledu hráče po gólu.
          result.rocketLeagueClip = rlClips.length === 1 && /Goal · 1:1$/.test(rlClips[0].title) && rlLive && ge.live() !== 'rocketleague';
          // Konfigurace: zapnutá v UTF-16 (BOM zůstal, port hry převzatý); vypnutí klipů ze hry ji vrátí přesně.
          const iniOn = readFileSync(rlIni);
          const iniOnText = iniOn.subarray(2).toString('utf16le');
          const cfgOn = iniOn[0] === 0xff && iniOn[1] === 0xfe && /^PacketSendRate=5\r$/m.test(iniOnText) && iniOnText.includes(`Port=${rlTestPort}`) && (ge as any).rlPort === rlTestPort;
          (ge as any).removeRlConfigs();
          const cfgBack = readFileSync(rlIni).equals(utf16(shippedIni));
          result.rocketLeagueConfig = cfgOn && cfgBack;
          if (!result.rocketLeagueConfig) log(`test: RL konfigurace ${JSON.stringify({ cfgOn, cfgBack, iniOnText })}`);
        }
      }

      // Přepsání původního klipu (bez zvuku): stejný soubor, kratší, nový náhled.
      if (clip2) {
        // Kopie - knihovna vrací živé objekty a update je mění na místě.
        const found = kine.library.list().find((c) => c.id === clip2.id);
        const before = found ? { ...found } : null;
        const replaced = await (kine as any).trimClip(clip2.id, { start: 0.5, end: 2.5, mute: true, mode: 'replace' });
        result.trimReplace =
          !!before && replaced.file === before.file && replaced.durationSeconds > 1.5 && replaced.durationSeconds < 2.6 && !!replaced.thumb && replaced.thumb !== before.thumb && replaced.upload === null;
        result.trimReplaceDuration = replaced.durationSeconds;
      }

      // Filtr podle hry a hledání nerozbijí stránku.
      const filterOk = await win.webContents.executeJavaScript(
        `(() => { const s = document.querySelector('.filters select'); if (!s) return false; s.value = 'none'; s.dispatchEvent(new Event('change')); return document.querySelectorAll('.clips .clip').length > 0; })()`
      );
      result.filters = filterOk;

      // Postranní panel: položky s ikonami, hlavička "Nastavení", karta stavu
      // s tlačítky Uložit klip (aktivní, zásobník běží) a Pozastavit, účet.
      result.sidebar = await win.webContents.executeJavaScript(
        `(() => { const tabs = [...document.querySelectorAll('.side .tab')]; return tabs.length === ${clipperApp ? 7 : 8} && tabs.every((b) => b.querySelector('svg.tab-icon') && b.querySelector('.tab-label').textContent.trim()) && !!document.querySelector('.side .side-section') && !!document.querySelector('.side-status .side-clip:not(:disabled)') && !!document.querySelector('.side-status .side-pause') && !!document.querySelector('.side-status .side-account') && document.querySelector('.side .tab.active [data-tab], .side .tab.active') !== null; })()`
      );
      await shot(win, 'settings-sidebar');

      // Šipky v přehrávači: další / předchozí klip podle mřížky, "1 / N" v hlavičce, klávesy ↑ ↓.
      {
        const shown = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.clips .clip')].map((c) => c.dataset.id)`);
        await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip .thumb'); if (t) t.click(); return !!t; })()`);
        await sleep(600);
        const first = await win.webContents.executeJavaScript(`(() => { const n = document.querySelector('.player-nav.next'); const p = document.querySelector('.player-nav.prev'); return { next: !!n && !n.classList.contains('hidden') && !n.disabled, prevDisabled: !!p && p.disabled, pos: document.querySelector('.player-pos')?.textContent, title: document.querySelector('.player-head .title')?.textContent }; })()`);
        await win.webContents.executeJavaScript(`(() => { const n = document.querySelector('.player-nav.next'); if (n) n.click(); return !!n; })()`);
        await sleep(600);
        const second = await win.webContents.executeJavaScript(`(() => ({ pos: document.querySelector('.player-pos')?.textContent, title: document.querySelector('.player-head .title')?.textContent, overlay: document.querySelectorAll('.overlay').length }))()`);
        await shot(win, 'settings-clips-next');
        await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`);
        await sleep(500);
        const back = await win.webContents.executeJavaScript(`document.querySelector('.player-pos')?.textContent`);
        const secondClip = kine.library.list().find((c) => c.id === shown[1]);
        result.playerNav = first.next && first.prevDisabled && first.pos === `1 / ${shown.length}` && second.pos === `2 / ${shown.length}` && second.overlay === 1 && !!secondClip && second.title === secondClip.title && back === `1 / ${shown.length}`;
        result.playerNavDebug = { first, second, back };
        // Celá obrazovka: jedna ikona vpravo dole v liště ovládání (jako u videí na Kine) - dovnitř
        // i ven. Kliknutí opravdovou myší (Fullscreen API chce kliknutí uživatele).
        const realClick = async (x: number, y: number, count = 1) => {
          win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
          await sleep(120);
          for (let c = 1; c <= count; c++) {
            win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: c });
            win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: c });
            await sleep(60);
          }
        };
        const videoRect = () =>
          win.webContents.executeJavaScript(`(() => { const r = document.querySelector('.player-stage video').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
        const waitStageFull = async (want: boolean) => {
          let ok = false;
          for (let i = 0; i < 25 && !ok; i++) {
            await sleep(150);
            ok = await win.webContents.executeJavaScript(
              want
                ? `!!document.fullscreenElement && document.fullscreenElement.classList.contains('player-stage') && document.fullscreenElement.classList.contains('fullscreen') && !document.querySelector('video:fullscreen')`
                : `!document.fullscreenElement && !document.querySelector('.player-stage.fullscreen')`
            );
          }
          return ok;
        };
        const rectOf = (sel: string): Promise<{ x: number; y: number; w: number; h: number } | null> =>
          win.webContents.executeJavaScript(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
        const clickEl = async (sel: string, count = 1) => {
          const r = await rectOf(sel);
          if (!r) return false;
          await realClick(Math.round(r.x + r.w / 2), Math.round(r.y + r.h / 2), count);
          return true;
        };
        // Ovládání videa (0.10.8): vlastní lišta dole - posuvník a pod ním jedna řada (přehrát, hlasitost, čas,
        // zvuk hry / mikrofon, rychlost, celá obrazovka). Vestavěné ovládání Chromia (a jeho nabídka ⋮ se
        // zvukovou stopou) není; nic dalšího na ploše videa.
        const bar = await win.webContents.executeJavaScript(`(() => {
          const st = document.querySelector('.player-stage'); const v = st && st.querySelector('video'); const c = st && st.querySelector('.player-controls');
          const row = c && c.querySelector('.pc-row'); const tools = st && st.querySelector('.player-tools');
          return { native: !!v && v.controls, bar: !!c, seek: !!c && !!c.querySelector('.pc-seek'), row: !!row && ['.pc-play', '.pc-mute', '.pc-volume', '.pc-time', '.pc-full'].every((s) => !!row.querySelector(s)), toolsInRow: !!row && !!tools && row.contains(tools), toolsPos: tools ? getComputedStyle(tools).position : null };
        })()`);
        await win.webContents.executeJavaScript(`(() => { document.querySelector('.player-stage video').pause(); return true; })()`);
        await sleep(200);
        await clickEl('.player-controls .pc-play');
        await sleep(400);
        const playedByBtn = await win.webContents.executeJavaScript(`!document.querySelector('.player-stage video').paused`);
        await clickEl('.player-controls .pc-play');
        await sleep(300);
        const pausedByBtn = await win.webContents.executeJavaScript(`document.querySelector('.player-stage video').paused`);
        const sr = await rectOf('.player-controls .pc-seek');
        if (sr) await realClick(Math.round(sr.x + sr.w * 0.5), Math.round(sr.y + sr.h / 2));
        await sleep(400);
        const seeked = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); return { t: v.currentTime, d: v.duration, label: document.querySelector('.pc-time-now').textContent }; })()`);
        const mutedBefore = await win.webContents.executeJavaScript(`document.querySelector('.player-stage video').muted`);
        await clickEl('.player-controls .pc-mute');
        await sleep(200);
        const mutedAfter = await win.webContents.executeJavaScript(`document.querySelector('.player-stage video').muted`);
        await clickEl('.player-controls .pc-mute');
        await sleep(200);
        const mutedBack = await win.webContents.executeJavaScript(`document.querySelector('.player-stage video').muted`);
        await shot(win, 'settings-clips-player-controls');
        result.playerControls = { bar, playedByBtn, pausedByBtn, seeked, mutedBefore, mutedAfter, mutedBack };
        result.playerControlsOk =
          !bar.native && bar.bar && bar.seek && bar.row && bar.toolsInRow && bar.toolsPos !== 'absolute' && playedByBtn && pausedByBtn &&
          Number.isFinite(seeked.d) && seeked.d > 0 && Math.abs(seeked.t - seeked.d / 2) < Math.max(0.6, seeked.d * 0.06) && /^\d+:\d\d$/.test(seeked.label) &&
          mutedAfter === !mutedBefore && mutedBack === mutedBefore;

        // Hlavička u klipu (0.10.9): hvězdička (Oblíbené) a Nahrát na Kine přímo v liště přehrávače;
        // klip čekající na konec hry má "Nahrát hned" (nahraje i během hraní).
        {
          const headId = shown[0];
          const favBefore = !!kine.library.get(headId)?.favorite;
          const head1 = await win.webContents.executeJavaScript(
            `(() => { const f = document.querySelector('.player-head .player-fav'); const u = document.querySelector('.player-head .player-upload'); return { fav: !!f, pressed: f ? f.getAttribute('aria-pressed') : null, upload: !!u && !u.classList.contains('hidden') && !u.disabled }; })()`
          );
          await win.webContents.executeJavaScript(`(() => { const f = document.querySelector('.player-head .player-fav'); if (f) f.click(); return !!f; })()`);
          await sleep(600);
          const favAfter = !!kine.library.get(headId)?.favorite;
          const pressedAfter = await win.webContents.executeJavaScript(`document.querySelector('.player-head .player-fav')?.getAttribute('aria-pressed')`);
          await win.webContents.executeJavaScript(`(() => { const f = document.querySelector('.player-head .player-fav'); if (f) f.click(); return !!f; })()`);
          await sleep(600);
          const favBack = !!kine.library.get(headId)?.favorite;
          const uploadBefore = kine.library.get(headId)?.upload ?? null;
          (kine.library as any).setUpload(headId, { state: 'paused', percent: 0, reason: 'game' });
          await sleep(900);
          const pausedBtn = await win.webContents.executeJavaScript(
            `(() => { const u = document.querySelector('.player-head .player-upload'); const card = document.querySelector('.clips .clip[data-id="${headId}"] .upload-now'); return u ? { text: u.textContent.trim(), disabled: u.disabled, title: u.title, card: !!card } : null; })()`
          );
          (kine.library as any).setUpload(headId, uploadBefore);
          await sleep(600);
          // Rychlé akce na videu (0.31.0): výběr do AI sestřihu z přehrávače (lišta výběru se objeví a zase zmizí), koš je po ruce.
          const quickHas = await win.webContents.executeJavaScript(`({ select: !!document.querySelector('.player-quick .quick-select'), trash: !!document.querySelector('.player-quick .quick-trash'), layout: !!document.querySelector('.trim-side .trim-actions .primary') && !!document.querySelector('.trim-bottom .tl') })`);
          await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.player-quick .quick-select'); if (b) b.click(); return !!b; })()`);
          await sleep(350);
          const quickOn = await win.webContents.executeJavaScript(`({ on: !!document.querySelector('.player-quick .quick-select.on'), bar: !!document.querySelector('.selection-bar'), picked: !!document.querySelector('.clips .clip[data-id="${headId}"] .pick:checked') })`);
          await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.player-quick .quick-select'); if (b) b.click(); return !!b; })()`);
          await sleep(350);
          const quickOff = await win.webContents.executeJavaScript(`({ on: !!document.querySelector('.player-quick .quick-select.on'), bar: !!document.querySelector('.selection-bar') })`);
          result.playerQuickOk = quickHas.select && quickHas.trash && quickHas.layout && quickOn.on && quickOn.bar && quickOn.picked && !quickOff.on && !quickOff.bar;
          if (!result.playerQuickOk) log(`rychlé akce: ${JSON.stringify({ quickHas, quickOn, quickOff })}`);
          await shot(win, 'settings-clips-player-head');
          result.playerHead = { head1, favBefore, favAfter, pressedAfter, favBack, pausedBtn };
          result.playerHeadOk =
            head1.fav && head1.upload && head1.pressed === String(favBefore) && favAfter === !favBefore && pressedAfter === String(!favBefore) && favBack === favBefore &&
            !!pausedBtn && !pausedBtn.disabled && pausedBtn.text === (kine as any).t('uploadNow') && pausedBtn.card;
        }

        const headFull = await win.webContents.executeJavaScript(
          `(() => { const s = document.querySelector('.player-stage .stage-fullscreen'); const v = document.querySelector('.player-stage video'); return !document.querySelector('.player-head .player-full') && !!s && getComputedStyle(s).display === 'none' && !!v && !v.controls && !!document.querySelector('.player-controls .pc-full'); })()`
        );
        let vr = await videoRect();
        await clickEl('.player-controls .pc-full');
        const fsOn = await waitStageFull(true);
        const fsFirst = await win.webContents.executeJavaScript(
          `(() => { const st = document.querySelector('.player-stage.fullscreen'); const n = st && st.querySelector('.stage-nav.next'); const r = n ? n.getBoundingClientRect() : null; return { next: !!n && !n.disabled && getComputedStyle(n).display !== 'none' && !!r && r.right > window.innerWidth - 120, exit: !!st && !!st.querySelector('.player-controls .pc-full'), pos: st ? st.querySelector('.stage-pos')?.textContent : null, title: st ? st.querySelector('.stage-title')?.textContent : null }; })()`
        );
        vr = await videoRect();
        win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(vr.x + vr.w - 30), y: Math.round(vr.y + vr.h - 44) });
        await sleep(400);
        await shot(win, 'settings-clips-player-fullscreen');
        await win.webContents.executeJavaScript(`(() => { const n = document.querySelector('.player-stage.fullscreen .stage-nav.next'); if (n) n.click(); return !!n; })()`, true);
        await sleep(600);
        const fsSecond = await win.webContents.executeJavaScript(
          `({ still: !!document.fullscreenElement, pos: document.querySelector('.player-stage.fullscreen .stage-pos')?.textContent, video: !!document.querySelector('.player-stage.fullscreen video') })`
        );
        // Šipka ← na klávesnici v celé obrazovce = předchozí klip - i když má fokus samotné video.
        await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage.fullscreen video'); if (v) { v.setAttribute('tabindex', '-1'); v.focus(); } (v || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); return true; })()`, true);
        await sleep(600);
        const fsKey = await win.webContents.executeJavaScript(`({ still: !!document.fullscreenElement, pos: document.querySelector('.player-stage.fullscreen .stage-pos')?.textContent })`);
        // Ven tou samou ikonou vpravo dole.
        await clickEl('.player-controls .pc-full');
        const fsOff = await waitStageFull(false);
        // Dvojklik do videa: taky scéna se šipkami (ne holé video), F ji zavře.
        // (Okno se po celé obrazovce chvíli vrací do původní velikosti - až pak měřit.)
        await sleep(900);
        vr = await videoRect();
        await realClick(Math.round(vr.x + vr.w / 2), Math.round(vr.y + vr.h / 3), 2);
        const fsDbl = await waitStageFull(true);
        const dblDebug = { rect: vr, fe: await win.webContents.executeJavaScript(`(() => { const f = document.fullscreenElement; return f ? f.className || f.tagName : null; })()`) };
        await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }))`, true);
        const fsDblOff = await waitStageFull(false);
        const playing = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); return !!v && v.isConnected && v.readyState >= 1; })()`);
        result.playerFullscreen = { headFull, fsOn, fsFirst, fsSecond, fsKey, fsOff, fsDbl, fsDblOff, playing, dblDebug, rectBefore: vr };
        result.playerFullscreenOk =
          headFull && fsOn && fsFirst.next && fsFirst.exit && fsFirst.pos === `1 / ${shown.length}` && fsSecond.still && fsSecond.pos === `2 / ${shown.length}` && fsSecond.video && fsKey.still && fsKey.pos === `1 / ${shown.length}` && fsOff && fsDbl && fsDblOff && playing;
        await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
      }

      // Zvuk hry / mikrofon a rychlost přehrávání v přehrávači (0.10.7): klip se třemi stopami
      // (smíchaná, hra 440 Hz, mikrofon 1000 Hz) - tlačítka vpravo dole přepnou, co je slyšet
      // (měří se to, co video opravdu hraje), stejně se pak uloží v úpravách; rychlost 1× a menu.
      {
        const tracksFile = join((kine as any).settings.clipsDir(), 'E2E tracks.mp4');
        let tracksOk = false;
        try {
          await runFfmpeg(
            [
              '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=8',
              '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8:sample_rate=48000',
              '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=8:sample_rate=48000',
              '-filter_complex', '[1:a][2:a]amix=inputs=2:normalize=0[mix]',
              '-map', '0:v', '-map', '[mix]', '-map', '1:a', '-map', '2:a',
              '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', tracksFile,
            ],
            120000
          );
          (kine as any).library.add({ id: 'e2e-tracks', file: tracksFile, thumb: null, title: 'E2E tracks', game: null, createdAt: new Date().toISOString(), durationSeconds: 8, sizeBytes: statSync(tracksFile).size, width: 640, height: 360, sessionId: 'e2e-tracks', upload: null, audioTracks: ['mix', 'game', 'mic'] });
          tracksOk = true;
        } catch (e) {
          result.playerTracksError = (e as Error).message;
        }
        await sleep(700);
        if (tracksOk) {
          await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.clips .clip[data-id="e2e-tracks"] .thumb'); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } return !!c; })()`);
          let ready = false;
          for (let i = 0; i < 40 && !ready; i++) {
            await sleep(150);
            ready = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); return !!v && v.readyState >= 2 && !!v.audioTracks && v.audioTracks.length === 3; })()`);
          }
          // Co video hraje: úroveň 440 Hz (hra) a 1000 Hz (mikrofon) v jeho výstupu.
          await win.webContents.executeJavaScript(`(() => {
            const v = document.querySelector('.player-stage video');
            v.muted = false; v.volume = 1;
            if (v.paused) v.play().catch(() => {});
            window.__kineTone = async () => {
              const stream = v.captureStream();
              const at = stream.getAudioTracks();
              if (at.length === 0) return { game: -200, mic: -200, tracks: 0 };
              const ctx = new AudioContext();
              const src = ctx.createMediaStreamSource(new MediaStream([at[0]]));
              const an = ctx.createAnalyser(); an.fftSize = 4096; src.connect(an);
              await new Promise((r) => setTimeout(r, 700));
              const data = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(data);
              const bin = (f) => Math.round(f / (ctx.sampleRate / an.fftSize));
              const lvl = (f) => Math.round(Math.max(...data.slice(bin(f) - 2, bin(f) + 3)));
              const out = { game: lvl(440), mic: lvl(1000), tracks: at.length };
              ctx.close();
              return out;
            };
            return true;
          })()`);
          const state = async () =>
            win.webContents.executeJavaScript(`(async () => {
              const v = document.querySelector('.player-stage video');
              const g = document.querySelector('.player-tools .tool-game'); const m = document.querySelector('.player-tools .tool-mic');
              await new Promise((r) => setTimeout(r, 350));
              return { enabled: [...v.audioTracks].map((t) => t.enabled), gameOn: !!g && !g.classList.contains('off'), micOn: !!m && !m.classList.contains('off'), chips: !!g && !g.classList.contains('hidden') && !!m && !m.classList.contains('hidden'), tone: await window.__kineTone() };
            })()`);
          const click = (sel: string) => win.webContents.executeJavaScript(`(() => { const b = document.querySelector('${sel}'); if (b) b.click(); return !!b; })()`);
          await sleep(500);
          const heard = (x: number) => x > -80;
          const silentAt = (x: number) => x < -100;
          const s0 = await state();
          await click('.player-tools .tool-game');
          const s1 = await state();
          await click('.player-tools .tool-mic');
          const s2 = await state();
          await click('.player-tools .tool-game');
          const s3 = await state();
          // Úpravy převezmou, co je slyšet (uloží se jen hra).
          await click('.player-head .player-edit');
          await sleep(400);
          const editChoice = await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.player-box.editing select.trim-audio'); return s ? s.value : null; })()`);
          // Editor (0.36.0): řádek pro každou stopu, křivky, políčka videa, vlastní hlasitost stopy.
          const glideTab = await win.webContents.executeJavaScript(`(async () => { document.querySelector('.trim-tab[data-tab="sound"]').click(); const a = !!document.querySelector('.trim-tabs > .glide-pill'); await new Promise((r) => setTimeout(r, 400)); const b = !document.querySelector('.trim-tabs > .glide-pill, .trim-tabs.gliding'); document.querySelector('.trim-tab[data-tab="format"]').click(); await new Promise((r) => setTimeout(r, 400)); return { a, b }; })()`);
          result.motion = glideTab;
          result.motionOk = glideTab.a && glideTab.b;
          await click('.tl-head.mic .tl-mute');
          await win.webContents.executeJavaScript(`(() => { const g = document.querySelector('.tl-head.game .tl-gain'); if (g) { g.value = '25'; g.dispatchEvent(new Event('input', { bubbles: true })); } return !!g; })()`);
          await sleep(3500);
          const lanes = await win.webContents.executeJavaScript(`(() => {
            const drawn = (c) => { const x = c.getContext('2d'); if (!c.width || !c.height) return false; const d = x.getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true; return false; };
            const box = document.querySelector('.player-box.editing');
            const rows = [...box.querySelectorAll('.tl-lane')];
            const heads = [...box.querySelectorAll('.tl-head')].slice(1);
            const save = box.querySelector('.trim-side .trim-actions .primary').getBoundingClientRect();
            return {
              kinds: rows.map((r) => r.className), waves: rows.map((r) => drawn(r.querySelector('canvas'))), film: [...box.querySelectorAll('.tl-cell')].filter(drawn).length,
              aligned: rows.every((r, i) => Math.abs(r.getBoundingClientRect().top - heads[i].getBoundingClientRect().top) < 2),
              saveVisible: save.height > 0 && save.bottom <= innerHeight, saveOn: !box.querySelector('.trim-side .trim-actions .primary').disabled,
              fits: document.documentElement.scrollWidth <= innerWidth,
            };
          })()`);
          await shot(win, 'settings-clips-lanes');
          const laneClip = kine.library.list().find((c) => (c.audioTracks ?? []).includes('game') && (c.audioTracks ?? []).includes('mic'));
          let laneDb: { before: number; after: number; mic: number } | null = null;
          if (laneClip) {
            const level = async (file: string, hz: number) => {
              const out = await runFfmpeg(['-t', '2', '-i', file, '-map', '0:a:0', '-af', `bandpass=f=${hz}:width_type=h:w=40,volumedetect`, '-vn', '-f', 'null', '-'], 30000);
              return Number(/mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(out)?.[1] ?? -200);
            };
            const quieter = await (kine as any).trimClip(laneClip.id, { start: 0, end: 2, mute: false, mode: 'new', audio: 'mix', trackGains: { game: 0.25 } });
            laneDb = { before: await level(laneClip.file, 440), after: await level(quieter.file, 440), mic: (await level(quieter.file, 1000)) - (await level(laneClip.file, 1000)) };
            (kine as any).library.purge(quieter.id);
          }
          result.editLanes = { lanes, laneDb };
          result.editLanesOk = lanes.kinds.length === 2 && lanes.waves.every(Boolean) && lanes.film === 14 && lanes.aligned && lanes.saveVisible && lanes.saveOn && lanes.fits &&
            !!laneDb && Math.abs(laneDb.before - laneDb.after - 12) < 2 && Math.abs(laneDb.mic) < 2;
          await click('.player-head .player-edit');
          await sleep(300);
          result.playerTracks = { s0, s1, s2, s3, editChoice };
          const en = (s: any, want: boolean[]) => JSON.stringify(s.enabled) === JSON.stringify(want);
          result.playerTracksOk =
            ready && s0.chips && s0.gameOn && s0.micOn && en(s0, [true, false, false]) && heard(s0.tone.game) && heard(s0.tone.mic) &&
            !s1.gameOn && s1.micOn && en(s1, [false, false, true]) && silentAt(s1.tone.game) && heard(s1.tone.mic) &&
            !s2.gameOn && !s2.micOn && en(s2, [false, false, false]) && silentAt(s2.tone.game) && silentAt(s2.tone.mic) &&
            s3.gameOn && !s3.micOn && en(s3, [false, true, false]) && heard(s3.tone.game) && silentAt(s3.tone.mic) &&
            editChoice === 'game';

          // Rychlost: výchozí 1×, menu u tlačítka vpravo dole, klávesa > o stupeň rychleji; i přes celou obrazovku.
          const rate = () => win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); const l = document.querySelector('.player-tools .tool-rate-value'); return { rate: v ? v.playbackRate : null, label: l ? l.textContent : null }; })()`);
          const r0 = await rate();
          const vr2 = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector('.player-stage video').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
          win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(vr2.x + vr2.w / 2), y: Math.round(vr2.y + vr2.h / 2) });
          await click('.player-tools .tool-rate');
          await sleep(300);
          const menu = await win.webContents.executeJavaScript(`(() => { const m = document.querySelector('.player-tools .tool-rate-menu'); return !!m && !m.classList.contains('hidden') ? m.querySelectorAll('.tool-rate-item').length : 0; })()`);
          await shot(win, 'settings-clips-player-tools');
          await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.player-tools .tool-rate-item')].find((x) => x.textContent.startsWith('0.5') || x.textContent.startsWith('0,5')); if (b) b.click(); return !!b; })()`);
          await sleep(300);
          const r1 = await rate();
          await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '>', bubbles: true, cancelable: true }))`, true);
          await sleep(300);
          const r2 = await rate();
          await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }))`, true);
          await sleep(900);
          win.webContents.sendInputEvent({ type: 'mouseMove', x: 400, y: 300 });
          await sleep(200);
          win.webContents.sendInputEvent({ type: 'mouseMove', x: 420, y: 320 });
          await sleep(300);
          const full = await win.webContents.executeJavaScript(`(() => { const st = document.querySelector('.player-stage.fullscreen'); const tl = st && st.querySelector('.player-tools'); const pc = st && st.querySelector('.player-controls'); return { full: !!st, tools: !!tl && !!pc && pc.contains(tl) && getComputedStyle(pc).opacity !== '0', label: tl ? tl.querySelector('.tool-rate-value')?.textContent : null }; })()`);
          await shot(win, 'settings-clips-player-tools-fullscreen');
          await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }))`, true);
          await sleep(900);
          // Jiný klip (šipka vedle videa): rychlost zase 1× (0.26.1 - dřív zůstávala z předchozího klipu).
          const navigated = await win.webContents.executeJavaScript(`(() => { const n = document.querySelector('.player-nav.next'); if (!n || n.disabled || n.classList.contains('hidden')) { const p = document.querySelector('.player-nav.prev'); if (!p || p.disabled || p.classList.contains('hidden')) return false; p.click(); return true; } n.click(); return true; })()`);
          await sleep(900);
          const r3 = await rate();
          result.playerSpeed = { r0, menu, r1, r2, full, navigated, r3 };
          result.playerSpeedOk = r0.rate === 1 && r0.label === '1×' && menu === 7 && r1.rate === 0.5 && r2.rate === 0.75 && full.full && full.tools && (full.label === '0.75×' || full.label === '0,75×') && (!navigated || (r3.rate === 1 && r3.label === '1×'));
          await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await sleep(300);
          // Hlasový chat jako čtvrtá stopa (0.17.0): tlačítko Chat, vypnutí = hra + mikrofon bez chatu -
          // video hraje stopu hry a pomocník <audio> stopu mikrofonu, úpravy uloží "game+mic".
          try {
            const chatFile = join((kine as any).settings.clipsDir(), 'E2E chat tracks.mp4');
            await runFfmpeg(
              [
                '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=8',
                '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8:sample_rate=48000',
                '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=8:sample_rate=48000',
                '-f', 'lavfi', '-i', 'sine=frequency=660:duration=8:sample_rate=48000',
                '-filter_complex', '[1:a][2:a][3:a]amix=inputs=3:normalize=0[mix]',
                '-map', '0:v', '-map', '[mix]', '-map', '1:a', '-map', '2:a', '-map', '3:a',
                '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', chatFile,
              ],
              120000
            );
            (kine as any).library.add({ id: 'e2e-chat-tracks', file: chatFile, thumb: null, title: 'E2E chat tracks', game: null, createdAt: new Date().toISOString(), durationSeconds: 8, sizeBytes: statSync(chatFile).size, width: 640, height: 360, sessionId: 'e2e-chat-tracks', upload: null, audioTracks: ['mix', 'game', 'mic', 'chat'] });
            await sleep(700);
            await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
            await sleep(400);
            await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.clips .clip[data-id="e2e-chat-tracks"] .thumb'); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } return !!c; })()`);
            let chatReady = false;
            for (let i = 0; i < 40 && !chatReady; i++) {
              await sleep(150);
              chatReady = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); return !!v && v.readyState >= 2 && !!v.audioTracks && v.audioTracks.length === 4; })()`);
            }
            const measure = `async (el) => {
              const stream = el.captureStream();
              const at = stream.getAudioTracks();
              if (at.length === 0) return null;
              const ctx = new AudioContext();
              const an = ctx.createAnalyser(); an.fftSize = 4096;
              ctx.createMediaStreamSource(new MediaStream([at[0]])).connect(an);
              await new Promise((r) => setTimeout(r, 700));
              const data = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(data);
              const bin = (f) => Math.round(f / (ctx.sampleRate / an.fftSize));
              const lvl = (f) => Math.round(Math.max(...data.slice(bin(f) - 2, bin(f) + 3)));
              const out = { game: lvl(440), mic: lvl(1000), chat: lvl(660) };
              ctx.close();
              return out;
            }`;
            const chatState = () =>
              win.webContents.executeJavaScript(`(async () => {
                const v = document.querySelector('.player-stage video');
                v.muted = false; v.volume = 1;
                if (v.paused) await v.play().catch(() => {});
                await new Promise((r) => setTimeout(r, 500));
                const c = document.querySelector('.player-tools .tool-chat');
                const m = ${measure};
                const pair = window.__kinePairAudio;
                return { enabled: [...v.audioTracks].map((t) => t.enabled), chip: !!c && !c.classList.contains('hidden'), chatOn: !!c && !c.classList.contains('off'), video: await m(v), pair: pair && !pair.paused ? await m(pair) : null, pairDrift: pair && !pair.paused ? Math.round(Math.abs(pair.currentTime - v.currentTime) * 1000) : null };
              })()`);
            const c0 = await chatState();
            await click('.player-tools .tool-chat');
            const c1 = await chatState();
            await click('.player-head .player-edit');
            await sleep(400);
            const chatEdit = await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.player-box.editing select.trim-audio'); return s ? { value: s.value, options: [...s.options].map((o) => o.value) } : null; })()`);
            await click('.player-head .player-edit');
            await sleep(300);
            result.playerChat = { chatReady, c0, c1, chatEdit };
            const loud = (x: number | undefined) => typeof x === 'number' && x > -80;
            const quiet = (x: number | undefined) => typeof x === 'number' && x < -100;
            result.playerChatOk =
              chatReady && c0.chip && c0.chatOn && JSON.stringify(c0.enabled) === '[true,false,false,false]' && loud(c0.video?.chat) && !c0.pair &&
              !c1.chatOn && JSON.stringify(c1.enabled) === '[false,true,false,false]' && loud(c1.video?.game) && quiet(c1.video?.chat) && loud(c1.pair?.mic) && typeof c1.pair?.chat === 'number' && c1.pair.chat < c1.pair.mic - 30 &&
              !!chatEdit && chatEdit.value === 'game+mic' && chatEdit.options.includes('game+chat') && chatEdit.options.includes('chat');
          } catch (e) {
            result.playerChatError = (e as Error).message;
          }
          await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await sleep(300);
          try {
            (kine as any).library.purge('e2e-chat-tracks');
          } catch {
            // nic
          }

        }
        try {
          (kine as any).library.purge('e2e-tracks');
        } catch {
          // nic
        }
        await sleep(400);
      }

      // Víc úhlů (0.17.0): můj klip (červený) + klip kamaráda (modrý) se stejnými pípnutími o 1,37 s
      // později - appka ho sama sladí podle zvuku, klávesa 2 přepne úhel, uloží se nový klip se střihem.
      try {
        const beeps = [0.7, 1.9, 2.4, 4.1, 5.0, 5.6, 7.3, 8.8, 9.2, 10.9, 12.5, 13.1, 14.6];
        const expr = (shift: number) => beeps.map((b) => `between(t,${(b + shift).toFixed(3)},${(b + shift + 0.08).toFixed(3)})*sin(2*PI*900*t)`).join('+');
        const angleA = join((kine as any).settings.clipsDir(), 'E2E angle A.mp4');
        const angleB = join(outDir, 'E2E angle B.mp4');
        await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=16', '-f', 'lavfi', '-i', `aevalsrc='0.6*(${expr(0)})':s=48000:d=16`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-metadata', 'creation_time=2026-12-02T10:00:00.000000Z', angleA], 120000);
        await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:r=30:d=16', '-f', 'lavfi', '-i', `aevalsrc='0.25*(${expr(1.37)})+0.02*(random(0)-0.5)':s=48000:d=16`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', angleB], 120000);
        (kine as any).library.add({ id: 'e2e-angle-a', file: angleA, thumb: null, title: 'E2E angle', game: null, createdAt: new Date().toISOString(), durationSeconds: 16, sizeBytes: statSync(angleA).size, width: 640, height: 360, sessionId: 'e2e-angles', upload: null });
        process.env.KINE_TEST_ANGLE_FILE = angleB;
        await sleep(700);
        const js = (code: string) => win.webContents.executeJavaScript(code, true);
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
        await js(`(() => { const c = document.querySelector('.clips .clip[data-id="e2e-angle-a"] .thumb'); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } return !!c; })()`);
        await sleep(900);
        const button = await js(`(() => { const b = document.querySelector('.player-head .player-angles'); if (b) b.click(); return !!b; })()`);
        await sleep(800);
        const opened = await js(`!!document.querySelector('.angles-box')`);
        await js(`(() => { const b = document.querySelector('.angles-add-file'); if (b) b.click(); return !!b; })()`);
        let offsetText = '';
        for (let i = 0; i < 60; i++) {
          await sleep(300);
          offsetText = await js(`(() => { const v = document.querySelector('.angles-row[data-index="1"] .angles-offset-value'); const r = document.querySelector('.angles-row[data-index="1"]'); return v && r && !/Slaďuji|Syncing/.test(r.textContent) ? v.textContent : ''; })()`);
          if (offsetText) break;
        }
        const offset = Number(String(offsetText).replace(/[^0-9.+-]/g, ''));
        await sleep(800);
        // Střih: na 4 s klávesa 2 (úhel kamaráda); na 1 s je velký můj klip, na 6 s kamarád.
        const bigAt = async (time: number) => {
          await js(`(() => { const v = document.querySelectorAll('.angle-video')[0]; v.currentTime = ${time}; return true; })()`);
          await sleep(500);
          return js(`(() => { const b = document.querySelector('.angle-cell.big'); return b ? Number(b.getAttribute('data-index')) : -1; })()`);
        };
        await js(`(() => { const v = document.querySelectorAll('.angle-video')[0]; v.currentTime = 4; return true; })()`);
        await sleep(400);
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }))`);
        await sleep(300);
        const cuts = await js(`document.querySelectorAll('.angles-timeline .angles-cut').length`);
        const big1 = await bigAt(1);
        const big6 = await bigAt(6);
        const tiles = await js(`[...document.querySelectorAll('.angle-cell')].map((c) => { const r = c.getBoundingClientRect(); return Math.round(r.width); })`);
        await shot(win, 'angles-editor');
        const before = new Set((kine as any).library.list().map((c: any) => c.id));
        await js(`(() => { const b = document.querySelector('.angles-save'); if (b && !b.disabled) b.click(); return !!b && !b.disabled; })()`);
        let made: any = null;
        for (let i = 0; i < 160 && !made; i++) {
          await sleep(500);
          made = (kine as any).library.list().find((c: any) => !before.has(c.id) && c.angles);
        }
        let pixels: { before: number[]; after: number[] } | null = null;
        let duration = 0;
        if (made) {
          duration = made.durationSeconds;
          const pixel = async (t: number) => {
            const tmp = join(outDir, `angle-px-${t}.raw`);
            await runFfmpeg(['-ss', String(t), '-i', made.file, '-frames:v', '1', '-vf', 'crop=2:2:320:180,format=rgb24', '-f', 'rawvideo', tmp], 30000);
            return [...readFileSync(tmp)].slice(0, 3);
          };
          pixels = { before: await pixel(2), after: await pixel(6) };
        }
        await sleep(800);
        const afterUi = await js(`({ editor: !!document.querySelector('.angles-box'), title: document.querySelector('.player-head .title')?.textContent ?? null })`);
        result.angles = { button, opened, offsetText, offset, cuts, big1, big6, tiles, made: made ? { title: made.title, duration, angles: made.angles } : null, pixels, afterUi };
        result.anglesOk =
          button && opened && Math.abs(offset - 1.37) <= 0.05 && cuts === 1 && big1 === 0 && big6 === 1 &&
          !!made && Math.abs(duration - 14.63) < 0.3 && !!pixels && pixels.before[0] > 150 && pixels.before[2] < 90 && pixels.after[2] > 150 && pixels.after[0] < 90 &&
          !afterUi.editor && String(afterUi.title ?? '').includes('E2E angle');
        delete process.env.KINE_TEST_ANGLE_FILE;
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
        try {
          (kine as any).library.purge('e2e-angle-a');
          if (made) (kine as any).library.purge(made.id);
        } catch {
          // nic
        }
      } catch (e) {
        result.anglesError = (e as Error).message;
      }

      // Klip s jednou stopou: "bez zvuku" v úpravách ztlumí i náhled (dřív hrál dál) a po zavření
      // úprav hraje zase se zvukem (mimo úpravy "bez zvuku" nic neukazuje).
      {
        const singleFile = join((kine as any).settings.clipsDir(), 'E2E single.mp4');
        let singleOk = false;
        try {
          await runFfmpeg(
            [
              '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=8',
              '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8:sample_rate=48000',
              '-map', '0:v', '-map', '1:a',
              '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', singleFile,
            ],
            120000
          );
          (kine as any).library.add({ id: 'e2e-single', file: singleFile, thumb: null, title: 'E2E single', game: null, createdAt: new Date().toISOString(), durationSeconds: 8, sizeBytes: statSync(singleFile).size, width: 640, height: 360, sessionId: 'e2e-single', upload: null });
          singleOk = true;
        } catch (e) {
          result.playerMuteError = (e as Error).message;
        }
        await sleep(700);
        if (singleOk) {
          await win.webContents.executeJavaScript(`(() => { const c = document.querySelector('.clips .clip[data-id="e2e-single"] .thumb'); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } return !!c; })()`);
          let ready = false;
          for (let i = 0; i < 40 && !ready; i++) {
            await sleep(150);
            ready = await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); return !!v && v.readyState >= 2 && decodeURIComponent(v.currentSrc).includes('E2E single') && !!v.audioTracks && v.audioTracks.length === 1; })()`);
          }
          const probe = async () =>
            win.webContents.executeJavaScript(`(async () => {
              const v = document.querySelector('.player-stage video');
              v.volume = 1;
              if (v.paused) v.play().catch(() => {});
              await new Promise((r) => setTimeout(r, 350));
              const g = document.querySelector('.player-tools .tool-game');
              const box = document.querySelector('.trim-mute input');
              const at = v.captureStream().getAudioTracks();
              let level = -200;
              if (at.length > 0) {
                const ctx = new AudioContext();
                const src = ctx.createMediaStreamSource(new MediaStream([at[0]]));
                const an = ctx.createAnalyser(); an.fftSize = 4096; src.connect(an);
                await new Promise((r) => setTimeout(r, 700));
                const data = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(data);
                const bin = Math.round(440 / (ctx.sampleRate / an.fftSize));
                level = Math.round(Math.max(...data.slice(bin - 2, bin + 3)));
                ctx.close();
              }
              return { level: Number.isFinite(level) ? level : -999, enabled: [...v.audioTracks].map((t) => t.enabled), muted: v.muted, chips: !!g && !g.classList.contains('hidden'), box: box ? box.checked : null };
            })()`);
          const click = (sel: string) => win.webContents.executeJavaScript(`(() => { const b = document.querySelector('${sel}'); if (b) b.click(); return !!b; })()`);
          await win.webContents.executeJavaScript(`(() => { const v = document.querySelector('.player-stage video'); if (v) v.muted = false; return true; })()`);
          await sleep(400);
          const m0 = await probe();
          await click('.player-head .player-edit');
          await sleep(400);
          await click('.player-box.editing .trim-mute input');
          const m1 = await probe();
          await click('.player-head .player-edit');
          await sleep(300);
          const m2 = await probe();
          result.playerMute = { ready, m0, m1, m2 };
          result.playerMuteOk = ready && !m0.chips && m0.level > -80 && m1.box === true && m1.level < -100 && m2.box === false && m2.level > -80 && !m2.muted;
          await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await sleep(300);
        }
        try {
          (kine as any).library.purge('e2e-single');
        } catch {
          // nic
        }
        await sleep(400);
      }

      // Řazení knihovny: "nejdelší první" dá nahoru nejdelší klip.
      {
        await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.clips-sort'); s.value = 'longest'; s.dispatchEvent(new Event('change')); return true; })()`);
        await sleep(500);
        const firstId = await win.webContents.executeJavaScript(`document.querySelector('.clips .clip')?.dataset.id`);
        const visible = kine.library.list().filter((c) => !c.game);
        const longest = [...visible].sort((a, b) => b.durationSeconds - a.durationSeconds)[0];
        result.clipsSort = !!longest && firstId === longest.id && kine.settings.get().clipsSort === 'longest';
        await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.clips-sort'); s.value = 'newest'; s.dispatchEvent(new Event('change')); return true; })()`);
        await sleep(400);
      }

      // Oblíbené: hvězdička na kartě, filtr "Oblíbené" ukáže jen ty.
      if (clip1) {
        await win.webContents.executeJavaScript(`(() => { const s = document.querySelector('.clip[data-id="${clip1.id}"] .star'); if (s) s.click(); return !!s; })()`);
        let fav = false;
        for (let i = 0; i < 10 && !fav; i++) {
          await sleep(200);
          fav = kine.library.list().find((c) => c.id === clip1.id)?.favorite === true;
        }
        await sleep(300);
        const cardFav = await win.webContents.executeJavaScript(`!!document.querySelector('.clip[data-id="${clip1.id}"].favorite .star.on')`);
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.fav-filter'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        const onlyFav = await win.webContents.executeJavaScript(
          `(() => { const cards = [...document.querySelectorAll('.clips .clip')]; return cards.length >= 1 && cards.every((c) => c.classList.contains('favorite')) && document.querySelector('.fav-filter').classList.contains('active'); })()`
        );
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.fav-filter'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        result.favorite = fav && cardFav && onlyFav;
      }

      // Přepnutí Jednoduchý/Pro nemá stavět mřížku klipů znovu (jinak náhledy problikávají a okno se "načítá znovu").
      // Označíme si hotovou mřížku a po přepnutí režimu tam má být pořád ta samá (stejný DOM uzel = nestavěla se znovu).
      if (clip1) {
        const mode0 = kine.settings.get().uiMode;
        const other = mode0 === 'simple' ? 'pro' : 'simple';
        await win.webContents.executeJavaScript(`(() => { const g = document.querySelector('.clips'); if (g) g.dataset.e2eGrid = 'keep'; return !!g; })()`);
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-mode-btn[data-mode="${other}"]'); if (b) b.click(); return !!b; })()`);
        await sleep(350);
        const gridReused = await win.webContents.executeJavaScript(`(() => { const g = document.querySelector('.clips'); return !!g && g.dataset.e2eGrid === 'keep'; })()`);
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-mode-btn[data-mode="${mode0}"]'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        result.gridReuseOk = gridReused;
      }

      // Náhled při najetí myší: na kartě se rozjede tiché video, po odjetí zmizí.
      if (clip1) {
        await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip[data-id="${clip1.id}"] .thumb'); t.dispatchEvent(new Event('mouseenter')); return true; })()`);
        let previewing = false;
        for (let i = 0; i < 20 && !previewing; i++) {
          await sleep(250);
          previewing = await win.webContents.executeJavaScript(
            `(() => { const v = document.querySelector('.clip[data-id="${clip1.id}"] .thumb.previewing video.preview'); return !!v && v.readyState >= 2 && !v.paused && v.muted; })()`
          );
        }
        await shot(win, 'settings-clips-preview');
        await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip[data-id="${clip1.id}"] .thumb'); t.dispatchEvent(new Event('mouseleave')); return true; })()`);
        await sleep(200);
        const gone = !(await win.webContents.executeJavaScript(`!!document.querySelector('video.preview')`));
        result.hoverPreview = previewing && gone;
      }

      // Výběr dvou klipů → lišta "2 vybráno" → sestřih do jednoho klipu (délka = součet).
      if (clip1 && clip2) {
        const a = kine.library.list().find((c) => c.id === clip1.id);
        const b = kine.library.list().find((c) => c.id === clip2.id);
        const knownIds = new Set(kine.library.list().map((c) => c.id));
        for (const id of [clip1.id, clip2.id]) {
          await win.webContents.executeJavaScript(`(() => { const p = document.querySelector('.clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`);
          await sleep(250);
        }
        const barOk = await win.webContents.executeJavaScript(
          `(() => { const bar = document.querySelector('.selection-bar'); return !!bar && /^2\\b/.test(bar.querySelector('.sel-count').textContent) && document.querySelectorAll('.clip.selected').length === 2 && !!bar.querySelector('.sel-merge:not(:disabled)'); })()`
        );
        await shot(win, 'settings-clips-selection');
        await win.webContents.executeJavaScript(`(() => { const m = document.querySelector('.selection-bar .sel-merge'); if (m) m.click(); return !!m; })()`);
        let merged: any = null;
        for (let i = 0; i < 120 && !merged; i++) {
          await sleep(500);
          merged = kine.library.list().find((c) => !knownIds.has(c.id) && c.file.endsWith('.mp4') && /montage/i.test(c.title));
        }
        const expected = (a?.durationSeconds ?? 0) + (b?.durationSeconds ?? 0);
        result.mergeDuration = merged ? `${merged.durationSeconds} ~ ${expected.toFixed(2)}` : null;
        result.merge = barOk && !!merged && Math.abs(merged.durationSeconds - expected) < 1.0 && merged.width === 1280 && merged.height === 800 && !!merged.thumb;
        await sleep(400);
        result.mergeNote = await win.webContents.executeJavaScript(`!!document.querySelector('.selection-bar .state.done') && document.querySelectorAll('.clip.selected').length === 0`);
      }

      // AI sestřih (0.19.0): tlačítko v liště výběru -> bez modelu řeči nabídne pokračovat bez něj ->
      // plán střihů (bez AI) -> video. Všechno v počítači, nic se nikam neposílá.
      if (clip1 && clip2) {
        const knownIds = new Set(kine.library.list().map((c) => c.id));
        for (const id of [clip1.id, clip2.id]) {
          await win.webContents.executeJavaScript(`(() => { const p = document.querySelector('.clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`);
          await sleep(250);
        }
        const aiButtons = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.selection-bar .sel-ai'); const more = document.querySelector('.selection-bar .sel-ai-more'); if (more) more.click(); return !!b && !!more; })()`);
        await sleep(400);
        const aiOptions = await win.webContents.executeJavaScript(`(() => { const d = document.querySelector('.ai-dialog'); return !!d && !!d.querySelector('.ai-provider') && !!d.querySelector('.ai-target') && d.querySelector('.ai-provider').value === 'local' && !d.querySelector('.ai-key'); })()`);
        await shot(win, 'settings-ai-options');
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.ai-dialog .ai-go'); if (b) b.click(); return !!b; })()`);
        await sleep(800);
        const aiNeed = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.ai-dialog .ai-skip'); const ok = !!b && !!document.querySelector('.ai-dialog .ai-download'); if (b) b.click(); return ok; })()`);
        await sleep(800);
        // Se skutečným modelem řeči se klipy nejdřív přepisují - na plán se čeká, dokud se neukáže.
        for (let i = 0; i < 120 && !(await win.webContents.executeJavaScript(`!!document.querySelector('.ai-dialog .ai-cut')`)); i++) await sleep(250);
        const aiPlan = await win.webContents.executeJavaScript(`(() => { const d = document.querySelector('.ai-dialog'); return { cuts: d ? d.querySelectorAll('.ai-cut').length : 0, title: d?.querySelector('.ai-title')?.value ?? '', total: d?.querySelector('.ai-total')?.textContent ?? '', watermark: !!d?.querySelector('.ai-watermark') }; })()`);
        await shot(win, 'settings-ai-plan');
        // Uložení stavu AI (jako rozečtený chat): zavři okno s návrhem (nerenderuj) -> návrh se uloží do nastavení.
        // Zavření záměrně zruší výběr v knihovně (jako v reálu) - tak znovu vyber ty samé klipy a otevři AI:
        // návrh se vrátí hned, bez nového dotazu na AI (žádné další utrácení kreditu).
        await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.ai-dialog .ai-head button')].pop(); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        const aiDraftHasPlan = (kine as any).aiDrafts.list()[0]?.cuts === 2;
        // Rozpracovaný střih je vidět v liště klipů; otevře se odtud, jde zavřít a otevřít znovu i s úpravou.
        const draftJs = (code: string) => win.webContents.executeJavaScript(code);
        await sleep(300);
        const draftCycle: any[] = [];
        for (let round = 0; round < 2; round++) {
          await draftJs(`(() => { const b = document.querySelector('.clips-drafts'); if (b) b.click(); return !!b; })()`);
          await sleep(500);
          if (round === 0) await shot(win, 'settings-ai-drafts');
          const cards = await draftJs(`document.querySelectorAll('.ai-dialog .ai-draft-card').length`);
          await draftJs(`(() => { const b = document.querySelector('.ai-dialog .ai-draft-open'); if (b) b.click(); return !!b; })()`);
          await sleep(900);
          const cuts = await draftJs(`document.querySelectorAll('.ai-dialog .ai-cut').length`);
          const title = await draftJs(`(() => { const i = document.querySelector('.ai-dialog .ai-title'); if (!i) return null; const was = i.value; i.value = was + ' X'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return was; })()`);
          await draftJs(`(() => { const b = document.querySelector('.ai-dialog .ai-save-close'); if (b) b.click(); return !!b; })()`);
          await sleep(400);
          draftCycle.push({ cards, cuts, title, closed: await draftJs(`!document.querySelector('.ai-dialog')`), stored: (kine as any).aiDrafts.list().length });
        }
        const draftCycleOk = draftCycle.every((d) => d.cards === 1 && d.cuts === 2 && d.closed && d.stored === 1) && draftCycle[1].title === `${draftCycle[0].title} X`;
        for (const id of [clip1.id, clip2.id]) {
          await win.webContents.executeJavaScript(`(() => { const p = document.querySelector('.clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`);
          await sleep(200);
        }
        const aiReopen = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.selection-bar .sel-ai'); if (b) b.click(); return !!b; })()`);
        await sleep(700);
        const aiResume = await win.webContents.executeJavaScript(`(() => { const d = document.querySelector('.ai-dialog'); return !!d && !!d.querySelector('.ai-draft-banner') && d.querySelectorAll('.ai-cut').length === 2 && !!d.querySelector('.ai-render'); })()`);
        result.aiDraft = { aiDraftHasPlan, draftCycle, aiReopen, aiResume };
        result.aiDraftOk = aiDraftHasPlan && draftCycleOk && aiReopen && aiResume;
        await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.ai-dialog .ai-render'); if (b) b.click(); return !!b; })()`);
        let made: any = null;
        for (let i = 0; i < 120 && !made; i++) {
          await sleep(500);
          made = kine.library.list().find((c) => !knownIds.has(c.id) && /AI edit/i.test(c.title));
        }
        await sleep(500);
        const aiDone = await win.webContents.executeJavaScript(`(() => { const ok = !!document.querySelector('.ai-dialog .ai-done'); const b = [...document.querySelectorAll('.ai-dialog .ai-actions button')][0]; if (b) b.click(); return ok; })()`);
        await sleep(300);
        result.ai = { aiButtons, aiOptions, aiNeed, aiPlan, aiDone, made: made ? `${made.durationSeconds} s ${made.width}x${made.height}` : null };
        result.aiEditOk = aiButtons && aiOptions && (aiNeed || !!process.env.KINE_TEST_SPEECH_MODELS) && aiPlan.cuts === 2 && /AI edit/i.test(aiPlan.title) && aiDone && !!made && made.durationSeconds > 2 && !!made.thumb && !(await win.webContents.executeJavaScript(`!!document.querySelector('.ai-dialog')`));
        // Po hotovém videu výběr zmizí sám (jako u obyčejného sestřihu).
        const aiSelectionCleared = await win.webContents.executeJavaScript(`document.querySelectorAll('.clip.selected').length === 0 && !document.querySelector('.selection-bar .sel-ai')`);
        // Verze zdarma (zkouška běží bez účtu): okno předem řekne, že ve videu bude vodoznak.
        result.aiEditOk = result.aiEditOk && aiSelectionCleared && aiPlan.watermark === true;
        // 0.41.0: nápisy v obraze (vlastní proces) a krátká videa na výšku - ruční střih, barvy, výroba.
        const js = (code: string) => win.webContents.executeJavaScript(code);
        const read = await (kine as any).readClipScreen({ ...kine.library.get(clip1.id), screen: undefined }, null);
        const readAgain = kine.library.get(clip1.id)?.screen?.v;
        const before = new Set(kine.library.list().map((c) => c.id));
        for (const id of [clip1.id, clip2.id]) {
          await js(`(() => { const p = document.querySelector('.clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`);
          await sleep(250);
        }
        await js(`(() => { const b = document.querySelector('.selection-bar .sel-ai-more'); if (b) b.click(); return !!b; })()`);
        await sleep(500);
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-output-shorts'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        const shortsUi = await js(`(() => { const d = document.querySelector('.ai-dialog'); return { youtube: !!d?.querySelector('.ai-output-youtube'), on: !!d?.querySelector('.ai-output-shorts.active'), frame: d?.querySelector('.ai-shorts-frame')?.value ?? '', learn: !!d?.querySelector('.ai-learn:checked') }; })()`);
        await shot(win, 'settings-ai-shorts-options');
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-manual'); if (b) b.click(); return !!b; })()`);
        await sleep(900);
        const manual = await js(`(() => { const d = document.querySelector('.ai-dialog'); return { cuts: d?.querySelectorAll('.ai-cut').length ?? 0, button: d?.querySelector('.ai-render')?.textContent ?? '', total: d?.querySelector('.ai-total')?.textContent ?? '' }; })()`);
        const inspector = await js(`(async () => { const c = document.querySelector('.ai-dialog .ai-tl .ai-tl-cut, .ai-dialog .ai-cut'); c?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); c?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); c?.click(); await new Promise((r) => setTimeout(r, 300)); const m = document.querySelector('.ai-dialog .ai-inspector .trim-more-palette'); if (!m) return null; m.open = true; const s = m.querySelectorAll('input[type=range]')[2]; s.value = '60'; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); return { filter: document.querySelector('.ai-dialog .ai-preview-stage video')?.style.filter ?? '', dot: !!document.querySelector('.ai-dialog .ai-inspector'), title: !!document.querySelector('.ai-dialog .ai-short-title') }; })()`);
        await sleep(300);
        await shot(win, 'settings-ai-shorts-plan');
        // Přehrávání: pozastavit nechá ukazatel na místě a pokračuje se odtud; další střih, klik do obrazu.
        const transport = await js(`(async () => {
          const d = document.querySelector('.ai-dialog'); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const b = d.querySelector('.ai-play'), v = d.querySelector('.ai-preview-stage video'), clock = () => d.querySelector('.ai-clock').textContent;
          b.click(); await wait(1500); const running = !v.paused; b.click(); await wait(250);
          const at = v.currentTime, stopped = v.paused, c1 = clock(); b.click(); await wait(500); const later = v.currentTime;
          d.querySelector('.ai-preview-stage').click(); await wait(200); const click = v.paused;
          d.querySelector('.ai-next-cut').click(); await wait(400); const c2 = clock(); d.querySelector('.ai-prev-cut').click(); await wait(300);
          return { running, stopped, at, later, click, c1, c2, c3: clock(), text: b.textContent };
        })()`);
        result.transport = transport;
        result.transportOk = transport.running && transport.stopped && transport.at > 0.4 && transport.later > transport.at && transport.later < transport.at + 1.5 && transport.click && !transport.c1.startsWith('0:00.0') && transport.c2 !== transport.c1 && transport.c3.startsWith('0:00.0') && transport.text === '';
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-render'); if (b) b.click(); return !!b; })()`);
        for (let i = 0; i < 240 && !(await js(`!!document.querySelector('.ai-dialog .ai-done, .ai-dialog .ai-error:not(:empty)')`)); i++) await sleep(500);
        const shortsList = await js(`document.querySelectorAll('.ai-dialog .ai-short-open').length`);
        await shot(win, 'settings-ai-shorts-done');
        const shortsMade = kine.library.list().filter((c) => !before.has(c.id)).map((c) => ({ w: c.width, h: c.height, s: c.durationSeconds, thumb: !!c.thumb }));
        await js(`(() => { const b = [...document.querySelectorAll('.ai-dialog .ai-actions button')][0]; if (b) b.click(); return !!b; })()`);
        await sleep(300);
        result.shorts = { read, readAgain, shortsUi, manual, inspector, shortsList, shortsMade, taste: (kine as any).settings.get().aiTaste?.n ?? 0 };
        result.screenReadOk = !!read && Array.isArray(read.events) && read.v === readAgain;
        result.shortsOk = shortsUi.on && shortsUi.youtube && shortsUi.frame === 'blur' && shortsUi.learn && manual.cuts === 2 && /2/.test(manual.button) && !!inspector && /url/.test(inspector.filter) && inspector.title && shortsList === 2 && shortsMade.length === 2 &&
          shortsMade.every((m) => (m.h ?? 0) > (m.w ?? 0) && m.s > 1 && m.thumb) && !(await js(`!!document.querySelector('.ai-dialog')`));
        (kine as any).settings.update({ aiOutput: 'one', aiTaste: null });
        for (const c of kine.library.list().filter((x) => !before.has(x.id))) { (kine as any).library.remove(c.id); (kine as any).library.purge(c.id); }
        // Po vyrobení videa se uložený návrh zahodí (práce je hotová).
        result.aiDraftOk = result.aiDraftOk && (kine as any).aiDrafts.list().length === 0;
      }

      // 0.22.0 - AI sestřih bez výběru: tlačítko je v liště klipů pořád -> okno se zeptá, z čeho stříhat ->
      // v plánu má každý střih náhled, jde přehrát (s titulky), titulky jdou opravit, délka se volí
      // přímo tam -> video -> "Upravit a vyrobit znovu" (předchozí verze jde do koše).
      if (clip1 && clip2) {
        const js = (code: string) => win.webContents.executeJavaScript(code);
        const waitFor = async (code: string, tries = 40, ms = 250) => {
          for (let i = 0; i < tries; i++) {
            const v = await js(code).catch(() => null);
            if (v) return v;
            await sleep(ms);
          }
          return null;
        };
        const before = kine.settings.get();
        // Kdyby po předchozí zkoušce zůstalo okno otevřené, zavřít - tahle začíná od knihovny.
        await js(`(() => { const o = document.querySelector('.ai-overlay'); if (o) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !!o; })()`);
        await sleep(200);
        // Titulky u prvního klipu (jako po přepisu novou verzí) - ať je v plánu co opravovat.
        (kine as any).subs.put(clip1.id, { version: 1, language: 'cs', burn: true, engine: 2, style: { size: 5.5, y: 94, outline: true, box: false, uppercase: false, names: false }, speakers: [{ id: 'me', name: 'Hráč', color: '#ffffff', voice: null }], lines: [{ id: 'l0', t0: 0.2, t1: clip1.durationSeconds - 0.2, text: 'Zkouska titulku', speaker: 'me' }] });
        const top = await js(`(() => { const b = document.querySelector('.filters .clips-ai'); const none = document.querySelectorAll('.clip.selected').length === 0 && !document.querySelector('.selection-bar .sel-ai'); if (b) b.click(); return !!b && none; })()`);
        const picker = await waitFor(`(() => { const d = document.querySelector('.ai-dialog'); const rows = d ? [...d.querySelectorAll('.ai-pick-row')] : []; if (rows.length < 2) return null; return { rows: rows.length, pre: rows.filter((r) => r.querySelector('input').checked).length, thumbs: d.querySelectorAll('img.ai-pick-thumb').length, go: !d.querySelector('.ai-pick-go').disabled }; })()`);
        // Zrušit výběr -> pokračovat nejde; pak zaškrtnout dva klipy.
        const cleared = await js(`(() => { const d = document.querySelector('.ai-dialog'); const none = d && d.querySelector('.ai-pick-none'); if (!none) return false; none.click(); return d.querySelector('.ai-pick-go').disabled && [...d.querySelectorAll('.ai-pick-row input')].every((i) => !i.checked); })()`);
        for (const id of [clip1.id, clip2.id]) await js(`(() => { const i = document.querySelector('.ai-dialog .ai-pick-row[data-id="${id}"] input'); if (i) i.click(); return !!i; })()`);
        const picked = await js(`(() => { const d = document.querySelector('.ai-dialog'); const go = d && d.querySelector('.ai-pick-go'); if (!go) return false; const ok = !go.disabled && d.querySelectorAll('.ai-pick-row.picked').length === 2; go.click(); return ok; })()`);
        const planReady = async () => {
          for (let i = 0; i < 80; i++) {
            await js(`(() => { const b = document.querySelector('.ai-dialog .ai-skip'); if (b) b.click(); return !!b; })()`);
            if (await js(`!!document.querySelector('.ai-dialog .ai-cut')`)) return true;
            await sleep(300);
          }
          return false;
        };
        const planned = await planReady();
        await sleep(600);
        const plan = await js(`(() => { const d = document.querySelector('.ai-dialog'); if (!d || !d.querySelector('.ai-preview-stage')) return { cuts: 0, thumbs: 0, timed: false, target: false, replan: false, subs: [], stageHidden: false }; const thumbs = [...d.querySelectorAll('.ai-cut .ai-cut-thumb')]; return { cuts: d.querySelectorAll('.ai-cut').length, thumbs: thumbs.length, timed: thumbs.every((v) => /#t=[0-9]/.test(v.getAttribute('src') || '')), target: !!d.querySelector('.ai-plan-bar .ai-target'), replan: !!d.querySelector('.ai-replan'), subs: [...d.querySelectorAll('.ai-cut-subs')].map((b) => b.textContent), stageHidden: d.querySelector('.ai-preview-stage').classList.contains('hidden') }; })()`);
        // Editor sestřihu (0.38.0): časová osa se všemi střihy, rozdělení a Zpět; seznam střihů je pod rozbalením.
        const editor = await js(`(async () => { const d = document.querySelector('.ai-dialog'); const n = () => d.querySelectorAll('.ai-cut').length; const seg = d.querySelectorAll('.tl2-cut').length; const list = d.querySelector('details.ai-list'); if (list) list.open = true; const key = (k, extra) => d.querySelector('.tl2').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...extra })); return { seg, before: n(), list: !!list, add: !!d.querySelector('.ai-editor') }; })()`);
        const editorOk = !!editor && editor.seg === 2 && editor.list && editor.add;
        await shot(win, 'settings-ai-editor');
        // Přehrání střihu: náhled se ukáže, video běží uvnitř úseku a titulek je vidět.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-cut .ai-cut-play'); if (b) b.click(); return !!b; })()`);
        const playing = await waitFor(`(() => { const d = document.querySelector('.ai-dialog'); const v = d && d.querySelector('.ai-preview-video'); if (!v || !d.querySelector('.ai-cut .ai-start')) return null; const start = Number(d.querySelector('.ai-cut .ai-start').value); const end = Number(d.querySelector('.ai-cut .ai-end').value); if (!v || d.querySelector('.ai-preview-stage').classList.contains('hidden') || !(v.currentTime > start + 0.35)) return null; return { at: v.currentTime, inside: v.currentTime >= start - 0.1 && v.currentTime <= end + 0.3, row: !!d.querySelector('.ai-cut.playing'), sub: d.querySelector('.ai-preview-subs')?.textContent ?? '' }; })()`, 40, 200);
        await shot(win, 'settings-ai-plan-preview');
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-cut .ai-cut-play'); if (b) b.click(); return !!b; })()`);
        // Oprava titulku přímo v plánu se uloží ke klipu.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-cut-subs'); if (b) b.click(); return !!b; })()`);
        await sleep(250);
        const edited = await js(`(() => { const i = document.querySelector('.ai-dialog .ai-subs-edit .ai-sub-text'); if (!i) return false; i.value = 'Opraveny titulek'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await sleep(900);
        const savedDoc = (kine as any).subs.get(clip1.id);
        // Délka výsledku: vlastní hodnota se uloží a plán (bez AI) se hned navrhne znovu.
        await js(`(() => { const d = document.querySelector('.ai-dialog'); const s = d && d.querySelector('.ai-plan-bar .ai-target'); if (!s) return false; s.value = 'custom'; s.dispatchEvent(new Event('change', { bubbles: true })); const c = d.querySelector('.ai-plan-bar .ai-target-custom'); c.value = '47'; c.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await sleep(300);
        const replanned = (await planReady()) && kine.settings.get().aiTargetSeconds === 47;
        await sleep(400);
        const knownIds = new Set(kine.library.list().map((c) => c.id));
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-render'); if (b) b.click(); return !!b; })()`);
        let first: any = null;
        for (let i = 0; i < 120 && !first; i++) {
          await sleep(500);
          first = kine.library.list().find((c) => !knownIds.has(c.id) && /AI edit/i.test(c.title));
        }
        // Hotovo -> zpátky do plánu -> vyrobit znovu: nová verze v knihovně, ta předchozí v koši.
        const redo = await waitFor(`(() => { const b = document.querySelector('.ai-dialog .ai-redo'); if (!b) return null; b.click(); return true; })()`, 40, 250);
        const again = await waitFor(`(() => { const d = document.querySelector('.ai-dialog'); return d && d.querySelector('.ai-cut') && d.querySelector('.ai-redo-note') ? { cuts: d.querySelectorAll('.ai-cut').length } : null; })()`);
        if (first) knownIds.add(first.id);
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-render'); if (b) b.click(); return !!b; })()`);
        let second: any = null;
        for (let i = 0; i < 120 && !second; i++) {
          await sleep(500);
          second = kine.library.list().find((c) => !knownIds.has(c.id) && /AI edit/i.test(c.title));
        }
        await sleep(800);
        const firstGone = !!first && !kine.library.list().some((c) => c.id === first.id) && ((kine as any).library.trash() as { id: string }[]).some((c) => c.id === first.id);
        await waitFor(`!!document.querySelector('.ai-dialog .ai-done')`, 20, 250);
        await js(`(() => { const b = [...document.querySelectorAll('.ai-dialog .ai-actions button')][0]; if (b) b.click(); return !!b; })()`);
        await sleep(300);
        // Lišta výběru se drží nahoře při rolování.
        await js(`(() => { const p = document.querySelector('.clip[data-id="${clip1.id}"] .pick'); if (p) p.click(); return !!p; })()`);
        await sleep(300);
        const sticky = await js(`(() => { const b = document.querySelector('.selection-bar'); if (!b) return null; const cs = getComputedStyle(b); return { position: cs.position, top: cs.top }; })()`);
        await js(`(() => { const x = document.querySelector('.selection-bar button:last-child'); if (x) x.click(); return !!x; })()`);
        await sleep(200);
        result.aiStudio = { editor, top, picker, cleared, picked, planned, plan, playing, edited, savedText: savedDoc?.lines?.[0]?.text ?? null, savedEdited: savedDoc?.edited === true, replanned, first: first ? first.durationSeconds : null, redo, again, second: second ? second.durationSeconds : null, firstGone, sticky };
        result.aiStudioOk =
          top && !!picker && picker.pre >= 1 && picker.thumbs >= 2 && cleared && picked && planned && plan.cuts === 2 && plan.thumbs === 2 && plan.timed && plan.target && plan.replan && !plan.stageHidden && editorOk &&
          plan.subs.length >= 1 && /1/.test(plan.subs[0]) && !!playing && playing.inside && playing.row && /Zkouska titulku/.test(playing.sub) && edited && savedDoc?.lines?.[0]?.text === 'Opraveny titulek' && savedDoc?.edited === true &&
          replanned && !!first && !!redo && !!again && !!second && second.durationSeconds > 2 && firstGone && sticky?.position === 'sticky';
        (kine as any).subs.remove(clip1.id);
        // Úklid: obě verze sestřihu pryč nadobro, ať další zkoušky (koš, náhledy) najdou knihovnu, jak ji čekají.
        if (first) (kine as any).library.purge(first.id);
        if (second) {
          (kine as any).library.remove(second.id);
          (kine as any).library.purge(second.id);
        }
        (kine as any).pushClips();
        kine.settings.update({ aiTargetSeconds: before.aiTargetSeconds });
        await sleep(300);
      }

      // 0.20.0 - Přidat video z počítače: tlačítko v liště klipů -> soubor se zkopíruje do knihovny
      // (MKV se přebalí do MP4), co není video, se viditelně ohlásí; přidaná videa jsou rovnou vybraná.
      // A vodoznak ve verzi zdarma: AI sestřih z přidaného videa ho má vlevo nahoře.
      if (clip1) {
        const { copyFileSync } = await import('node:fs');
        const tmpDir = join(app.getPath('temp'), `kine-e2e-import-${Date.now()}`);
        mkdirSync(tmpDir, { recursive: true });
        const good = join(tmpDir, 'Friend video.mp4');
        const mkv = join(tmpDir, 'Old recording.mkv');
        const bad = join(tmpDir, 'not a video.mp4');
        copyFileSync(clip1.file, good);
        await runFfmpeg(['-loglevel', 'error', '-y', '-i', clip1.file, '-t', '2', '-c', 'copy', mkv], 60000).catch(() => undefined);
        writeFileSync(bad, 'this is not a video');
        const knownIds = new Set(kine.library.list().map((c) => c.id));
        (kine as any).testImportPaths = [good, mkv, bad];
        const importBtn = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.clips-import'); if (b) b.click(); return !!b && !b.closest('.selection-bar'); })()`);
        let added: any[] = [];
        let noted = '';
        for (let i = 0; i < 120 && !(added.length >= 2 && noted); i++) {
          await sleep(500);
          added = kine.library.list().filter((c) => !knownIds.has(c.id));
          noted = await win.webContents.executeJavaScript(`document.querySelector('.clips-import-note')?.textContent ?? ''`);
        }
        (kine as any).testImportPaths = null;
        await sleep(400);
        await shot(win, 'settings-clips-import');
        const friend = added.find((c) => c.title === 'Friend video');
        const old = added.find((c) => c.title === 'Old recording');
        const clipsDir = (kine as any).settings.clipsDir() as string;
        const importUi = await win.webContents.executeJavaScript(`({ selected: document.querySelectorAll('.clip.selected').length, ai: !!document.querySelector('.selection-bar .sel-ai'), idle: !document.querySelector('.clips-import')?.disabled })`);
        const importOk =
          importBtn && added.length === 2 && !!friend && !!old && friend.file.startsWith(clipsDir) && existsSync(friend.file) && existsSync(good) && !!friend.thumb && Math.abs(friend.durationSeconds - clip1.durationSeconds) < 0.5 &&
          old.file.startsWith(clipsDir) && old.file.endsWith('.mp4') && existsSync(old.file) && old.durationSeconds > 1 && old.durationSeconds < 4 && friend.sessionId === old.sessionId && !friend.game &&
          /not a video\.mp4/.test(noted) && importUi.selected === 2 && importUi.ai && importUi.idle;
        // Vodoznak: známý obrázek (purpurový obdélník) -> ve výsledku je přesně tam, kam patří, a jinde ne.
        let wm: any = null;
        let watermarkOk = false;
        try {
          const W = 300;
          const H = 100;
          const bitmap = Buffer.alloc(W * H * 4);
          for (let i = 0; i < W * H; i++) bitmap.set([255, 0, 255, 255], i * 4);
          const png = nativeImage.createFromBitmap(bitmap, { width: W, height: H }).toPNG();
          const made = friend ? await (kine as any).aiRender({ title: 'AI edit watermark', cuts: [{ clip: friend.id, start: 0, end: 2 }], source: 'local' }, { subtitles: false, watermark: new Uint8Array(png) }) : null;
          const frames = made ? await rawFrames(made.file, 320, 200, 2) : [];
          const source = friend ? await rawFrames(friend.file, 320, 200, 2) : [];
          const box = made ? aiWatermarkBox({ width: made.width, height: made.height }, { width: W, height: H }) : null;
          const px = (f: Buffer, x: number, y: number) => [f[(y * 320 + x) * 3], f[(y * 320 + x) * 3 + 1], f[(y * 320 + x) * 3 + 2]];
          const isMark = (c: number[]) => c[0] > 180 && c[1] < 90 && c[2] > 180;
          const at = frames[1] && box ? px(frames[1], Math.round(box.cx * 320), Math.round(box.cy * 200)) : null;
          const before = source[1] && box ? px(source[1], Math.round(box.cx * 320), Math.round(box.cy * 200)) : null;
          const away = frames[1] ? px(frames[1], 300, 180) : null;
          wm = { made: made ? `${made.durationSeconds} s ${made.width}x${made.height}` : null, box, at, before, away };
          watermarkOk = !!made && !!at && !!before && !!away && isMark(at) && !isMark(before) && !isMark(away) && Math.abs(made.durationSeconds - 2) < 0.6;
          if (made) {
            (kine as any).library.remove(made.id);
            (kine as any).library.purge(made.id);
          }
        } catch (e) {
          wm = { error: String((e as Error).message) };
        }
        // Zkušební videa pryč nadobro (knihovna zkoušek přežívá mezi běhy).
        for (const c of added) {
          (kine as any).library.remove(c.id);
          (kine as any).library.purge(c.id);
        }
        (kine as any).pushClips?.();
        await sleep(400);
        const importGone = await win.webContents.executeJavaScript(`(() => { const x = document.querySelector('.clips-import-note button'); if (x) x.click(); return document.querySelectorAll('.clip.selected').length === 0 && !document.querySelector('.selection-bar .sel-ai'); })()`);
        await sleep(200);
        rmSync(tmpDir, { recursive: true, force: true });
        result.importVideo = { importBtn, added: added.map((c) => `${c.title} ${c.durationSeconds} s ${basename(c.file)}`), noted, importUi, importGone, wm };
        result.importOk = importOk && importGone && !(await win.webContents.executeJavaScript(`!!document.querySelector('.clips-import-note')`));
        result.watermarkOk = watermarkOk;
      }

      // Skutečné rozpoznání řeči v appce (jen na požádání - model má 1 GB a v CI není):
      //   KINE_TEST_SPEECH_MODELS=<složka s nainstalovanými modely> KINE_TEST_SPEECH_CLIP=<klip s řečí>
      // Ověří to hlavní: nativní knihovna se v podprocesu Electronu načte a přepis doběhne.
      if (process.env.KINE_TEST_SPEECH_MODELS && process.env.KINE_TEST_SPEECH_CLIP) {
        const { copyFileSync } = await import('node:fs');
        const { join: joinPath } = await import('node:path');
        const { randomUUID: uuid } = await import('node:crypto');
        const file = joinPath((kine as any).settings.clipsDir(), 'Kine speech test.mp4');
        copyFileSync(process.env.KINE_TEST_SPEECH_CLIP, file);
        const id = uuid();
        // Jazyk se nenastavuje: appka je tu anglicky, v klipu se mluví česky - musí to poznat sama.
        (kine as any).library.add({ id, file, thumb: null, title: 'Speech test', game: null, createdAt: new Date().toISOString(), durationSeconds: 30, sizeBytes: 1, width: 1920, height: 1080, audioTracks: ['mix', 'game', 'mic'], upload: null } as any);
        const started = Date.now();
        try {
          const doc = await (kine as any).generateSubtitles(id, {});
          result.speechReal = { engine: doc.engine, sounds: (kine as any).speech.installed('tag'), events: (doc.events ?? []).map((e: any) => `${e.kind} ${e.t0}-${e.t1}`), language: doc.language, seconds: Math.round((Date.now() - started) / 100) / 10, lines: doc.lines.length, speakers: doc.speakers.map((sp: any) => sp.id), first: doc.lines.slice(0, 3).map((l: any) => `${l.speaker}: ${l.text}`) };
          result.speechRealOk = doc.engine === 2 && doc.language === (process.env.KINE_TEST_SPEECH_LANG || 'cs') && doc.lines.length >= 4 && doc.speakers.some((sp: any) => sp.id === 'me') && !!(kine as any).subs.get(id);
        } catch (e) {
          result.speechReal = { error: String((e as Error).message) };
          result.speechRealOk = false;
        }
        (kine as any).speech.stop();
        // Zkušební klip pryč nadobro (knihovna zkoušek přežívá mezi běhy - v koši by mátl zkoušku koše).
        (kine as any).library.remove(id);
        (kine as any).library.purge(id);
      }

      // GIF: úsek klipu do souboru vedle něj (bez knihovny); v úpravách třetí formát "GIF".
      if (clip1) {
        const gif = await (kine as any).gifFromClip(clip1.id, { start: 0, end: 2 });
        result.gifSize = gif.sizeBytes;
        result.gif = /\.gif$/.test(gif.file) && gif.sizeBytes > 1000 && gif.lengthSeconds === 2;
        // Hlídání úseku: moc krátký úsek se odmítne ještě před ffmpegem.
        let guarded = false;
        try {
          await (kine as any).gifFromClip(clip1.id, { start: 0, end: 0.1 });
        } catch (e) {
          guarded = /too-short/.test((e as Error).message);
        }
        result.gifLimit = guarded;
        await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip[data-id="${clip1.id}"] .thumb'); if (t) t.click(); return !!t; })()`);
        await sleep(600);
        await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.player-head .player-edit')].find((x) => !x.disabled); if (b) b.click(); return !!b; })()`);
        await sleep(400);
        await win.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.trim button.seg')].find((x) => /GIF/.test(x.textContent)); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        result.gifUi = await win.webContents.executeJavaScript(
          `(() => { const hint = document.querySelector('.gif-hint'); const save = document.querySelectorAll('.trim-actions button')[0]; const replace = document.querySelectorAll('.trim-actions button')[1]; return !!hint && !hint.classList.contains('hidden') && /GIF/.test(save.textContent) && !save.disabled && replace.classList.contains('hidden'); })()`
        );
        await shot(win, 'settings-clips-gif');
        await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
      }

      // Pozastavit / pokračovat z karty stavu: zásobník se vypne a zase rozjede.
      await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-status .side-pause'); if (b) b.click(); return !!b; })()`);
      let pausedOk = false;
      for (let i = 0; i < 20 && !pausedOk; i++) {
        await sleep(250);
        pausedOk = (kine as any).paused === true && kine.capture.state === 'off';
      }
      await sleep(300);
      const pausedUi = await win.webContents.executeJavaScript(`!!document.querySelector('.side-status .side-clip:disabled') && !!document.querySelector('.side-status .side-pause[data-paused="1"] svg.icon')`);
      await shot(win, 'settings-sidebar-paused');
      await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-status .side-pause'); if (b) b.click(); return !!b; })()`);
      let resumed = false;
      for (let i = 0; i < 60 && !resumed; i++) {
        await sleep(500);
        resumed = (kine as any).paused === false && kine.capture.state === 'on';
      }
      result.sidePause = pausedOk && pausedUi && resumed;
    }
    if (!clipperApp) {
      // Záložka Kine (web vložený do okna): stránka nahlásí plochu, hlavní
      // proces položí WebContentsView; po přepnutí na klipy se schová.
      kine.openSettings('kine');
      await sleep(1500);
      await shot(kine.settingsWindow, 'settings-kine');
      result.kineViewShown = (kine as any).kineViewShown === true && !!(kine as any).kineView;
      // Web v okně je vidět a nehraje se → není uspaný (zvuk není ztlumený).
      result.kineViewAwake = !!(kine as any).kineView && (kine as any).kineView.webContents.isAudioMuted() === false;
      // Záložka Kine je bez postranního panelu, jen s lištou dole (stav + Klipy + Nastavení).
      const kineWin = kine.settingsWindow;
      if (kineWin && !kineWin.isDestroyed()) {
        result.kineBar = await kineWin.webContents.executeJavaScript(
          `(() => { const bar = document.querySelector('.kine-bar'); return !!bar && !document.querySelector('.side') && bar.querySelectorAll('button').length === 2 && document.querySelector('.kine-host').getBoundingClientRect().left === 0; })()`
        );
        // Tlačítko Klipy v liště vede zpátky na klipy (a panel se vrátí).
        await kineWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.kine-bar button'); if (b) b.click(); return !!b; })()`);
        await sleep(500);
        result.kineBarBack = await kineWin.webContents.executeJavaScript(`!!document.querySelector('.side') && !!document.querySelector('.clips')`);
      }
      kine.openSettings('clips');
      await sleep(600);
      result.kineViewHidden = (kine as any).kineViewShown === false;
      // Schovaný web spí: ztlumený a s omezeným během na pozadí.
      result.kineViewAsleep = !!(kine as any).kineView && (kine as any).kineView.webContents.isAudioMuted() === true;
    } else {
      // Kine Clipper: žádná záložka Kine, štítek "Clipper" u loga, v nastavení
      // panel "Tahle appka" s ikonou klipovače a odkazem na Kine do PC.
      kine.openSettings('clips');
      await sleep(700);
      const w = kine.settingsWindow;
      if (w && !w.isDestroyed()) {
        result.clipperSide = await w.webContents.executeJavaScript(
          `(() => { const tabs = [...document.querySelectorAll('.side .tab')].map((b) => b.textContent.trim()); return !tabs.some((x) => x === 'Kine') && !!document.querySelector('.brand-tag') && document.querySelectorAll('.brand .mark svg path').length === 3; })()`
        );
        kine.openSettings('app:general');
        await sleep(700);
        result.clipperPanel = await w.webContents.executeJavaScript(`document.querySelectorAll('.app-icon svg path').length === 3 && !document.querySelector('.kine-host')`);
        await shot(w, 'settings-settings-clipper');
      }
      result.kineViewNever = !(kine as any).kineView && kine.settings.get().appMode === 'clipper';
    }

    // Barva Kine: 5x klik na logo otevře výběr, barva ze vzorníku se propíše do CSS.
    const colorWin = kine.settingsWindow;
    if (colorWin && !colorWin.isDestroyed()) {
      await colorWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.brand'); for (let i = 0; i < 5; i++) b.click(); return true; })()`);
      await sleep(300);
      result.colorPicker = await colorWin.webContents.executeJavaScript(`!!document.querySelector('.color-picker')`);
      await shot(colorWin, 'settings-color');
      await colorWin.webContents.executeJavaScript(`(() => { const s = document.querySelectorAll('.color-picker .swatch')[4]; if (s) s.click(); return true; })()`);
      await sleep(400);
      result.brandColor = kine.settings.get().brandColor;
      // Ikona okna / u hodin v barvě hráče: střed ikony (trojúhelník) má být fialový (#a34ff7).
      const icon = (kine as any).appIcon();
      const { width } = icon.getSize();
      const bmp: Buffer = icon.toBitmap();
      const i = (Math.floor(width / 2) * width + Math.floor(width / 2)) * 4;
      const px = [bmp[i], bmp[i + 1], bmp[i + 2]];
      result.brandIconPixel = px;
      result.brandIcon = Math.abs(px[1] - 79) <= 3 && Math.abs(Math.max(px[0], px[2]) - 247) <= 3 && Math.abs(Math.min(px[0], px[2]) - 163) <= 3;
      // Značka v panelu je SVG v barvě Kine (žádný tyrkysový obrázek).
      result.brandMarkSvg = await colorWin.webContents.executeJavaScript(`!!document.querySelector('.brand .mark svg') && getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() === '#a34ff7'`);
    }

    // Výkon appky: tři volby v Záznamu; "Úsporný" vypne náhledy při najetí, uloží se do nastavení.
    kine.openSettings('settings:performance');
    await sleep(700);
    const perfWin = kine.settingsWindow;
    if (perfWin && !perfWin.isDestroyed()) {
      // Technické údaje (jak často se hlídá hra…) až po kliknutí na otazníček.
      const hiddenFirst = await perfWin.webContents.executeJavaScript(`!document.querySelector('.panel.performance .perf-now')`);
      await perfWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.panel.performance .panel-title .help-btn'); if (b) b.click(); return !!b; })()`);
      await sleep(300);
      const panel = hiddenFirst && (await perfWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.panel.performance'); return !!p && p.querySelectorAll('input[type=radio][name=performance]').length === 3 && !!p.querySelector('.perf-now') && !!p.querySelector('.help-text'); })()`));
      await perfWin.webContents.executeJavaScript(`(() => { const r = document.querySelector('.panel.performance input[value=low]'); r.click(); return true; })()`);
      let low = false;
      for (let i = 0; i < 10 && !low; i++) {
        await sleep(200);
        low = kine.settings.get().performance === 'low';
      }
      await perfWin.webContents.executeJavaScript(`(() => { document.querySelector('.panel.performance').scrollIntoView({ block: 'start' }); return true; })()`);
      await shot(perfWin, 'settings-performance');
      kine.openSettings('clips');
      await sleep(600);
      await perfWin.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip .thumb'); t.dispatchEvent(new Event('mouseenter')); return true; })()`);
      await sleep(800);
      const noPreview = !(await perfWin.webContents.executeJavaScript(`!!document.querySelector('video.preview')`));
      kine.settings.update({ performance: 'balanced' });
      await sleep(300);
      result.performance = panel && low && noPreview && kine.settings.get().performance === 'balanced';
    }

    // ---- 0.14.0: co se nahrává (monitor / aplikace), živý náhled -------------------------------
    // S oknovým správcem (KINE_TEST_WM - bez něj Xvfb okna aplikací nehlásí): cizí okno (druhý
    // Electron s fialovou stránkou), výběr zdrojů s náhledy, náhled ze snímání, přepnutí na okno
    // bez nového startu (zásobník zůstává), klip z okna, zavřené okno -> monitor, otevřené -> zpět.
    const E2E_WINDOW = 'Kine E2E okno';
    let e2eWin: ChildProcess | null = null;
    let e2eWinRef: { kind: 'window'; id: string; name: string } | null = null;
    const startE2eWindow = async (): Promise<ChildProcess> => {
      const dir = join(outDir, 'e2e-window-app');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'kine-e2e-window', version: '1.0.0', main: 'main.js' }));
      const page = `<title>${E2E_WINDOW}</title><body style="margin:0;background:#ff00ff;color:#fff;font:90px sans-serif"><div id=t>E2E</div><script>setInterval(()=>{t.textContent=String(Date.now()%100000)},40)</script></body>`;
      writeFileSync(
        join(dir, 'main.js'),
        `const { app, BrowserWindow } = require('electron');\napp.whenReady().then(() => {\n  const w = new BrowserWindow({ width: 640, height: 480, x: 40, y: 40, title: ${JSON.stringify(E2E_WINDOW)}, backgroundColor: '#ff00ff' });\n  w.loadURL('data:text/html,' + encodeURIComponent(${JSON.stringify(page)}));\n});\n`
      );
      const child = spawn(process.execPath, ['--no-sandbox', `--user-data-dir=${join(outDir, 'e2e-window-ud')}`, dir], { stdio: 'ignore', env: { ...process.env, KINE_TEST: '', ELECTRON_RUN_AS_NODE: '' } });
      await sleep(3000);
      return child;
    };
    const avgColor = async (file: string, at: number): Promise<[number, number, number] | null> => {
      const frames = await rawFramesAt(file, at);
      return frames;
    };
    if (process.env.KINE_TEST_WM) {
      const k = kine as any;
      e2eWin = await startE2eWindow();
      const list = await k.listCaptureSources();
      const win = list.windows.find((w: any) => w.name === E2E_WINDOW);
      e2eWinRef = win ? { kind: 'window', id: win.id, name: win.name } : null;
      const ownListed = list.windows.some((w: any) => /^Kine( Clipper)?$/.test(w.name));
      // Náhled ze snímání (to, co jde do klipů): malé JPEGy, dvakrát za sekundu.
      const previews: { size: number; jpeg: boolean; kind: string; width: number; height: number }[] = [];
      const origPreview = k.capture.deps.onPreviewFrame;
      k.capture.deps.onPreviewFrame = (data: Uint8Array, info: any) => {
        previews.push({ size: data.byteLength, jpeg: data[0] === 0xff && data[1] === 0xd8, ...info });
        origPreview?.(data, info);
      };
      k.setPreviewWant('record');
      await sleep(2600);
      const previewScreen = { count: previews.length, last: previews[previews.length - 1] ?? null };
      // Okno "Co nahrávat" v Záznamu: náhled, dvě záložky, karty s náhledy, Esc zavře.
      kine.openSettings('settings:quality');
      await sleep(1500);
      const ui = kine.settingsWindow && !kine.settingsWindow.isDestroyed()
        ? await kine.settingsWindow.webContents.executeJavaScript(`(async () => {
            const panel = !!document.querySelector('.record-source-panel');
            const img = document.querySelector('.record-source-panel img.preview-feed');
            // Náhled se opravdu ukáže (obrázek se načte - dřív ho CSP okna nepustila).
            for (let i = 0; i < 20 && !(img && img.complete && img.naturalWidth > 0); i++) await new Promise((r) => setTimeout(r, 150));
            const fed = !!img && img.src.startsWith('blob:') && img.complete && img.naturalWidth > 0;
            const name = document.querySelector('.source-current-name')?.textContent ?? '';
            document.querySelector('.source-choose')?.click();
            await new Promise((r) => setTimeout(r, 1500));
            const dialog = !!document.querySelector('.source-dialog');
            const screens = document.querySelectorAll('.source-dialog .source-card').length;
            const tabs = [...document.querySelectorAll('.source-tabs [role=tab]')];
            tabs[1]?.click();
            await new Promise((r) => setTimeout(r, 300));
            const apps = [...document.querySelectorAll('.source-dialog .source-card .source-name')].map((n) => n.textContent);
            return { panel, fed, name, dialog, screens, apps };
          })()`)
        : null;
      await shot(kine.settingsWindow, 'settings-source-picker');
      if (kine.settingsWindow && !kine.settingsWindow.isDestroyed()) await kine.settingsWindow.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); !document.querySelector('.source-dialog')`);
      await sleep(300);
      const dialogClosed = kine.settingsWindow && !kine.settingsWindow.isDestroyed() ? await kine.settingsWindow.webContents.executeJavaScript(`!document.querySelector('.source-dialog')`) : false;
      // Přepnout na okno: snímání se nerestartuje (stav pořád 'on', zásobník zůstává), nahrává se okno.
      const bufferedBefore = kine.capture.bufferedSeconds();
      let toWindow = false;
      let windowClip: any = null;
      let windowColor: [number, number, number] | null = null;
      let bufferKept = false;
      let previewWindow: any = null;
      if (e2eWinRef) {
        kine.settings.update({ captureWindow: e2eWinRef });
        for (let i = 0; i < 40 && !toWindow; i++) {
          await sleep(250);
          toWindow = k.status().captureSource?.kind === 'window' && k.capture.state === 'on';
        }
        await sleep(4500);
        previewWindow = previews[previews.length - 1] ?? null;
        bufferKept = kine.capture.bufferedSeconds() >= bufferedBefore && k.capture.state === 'on';
        await shot(kine.settingsWindow, 'settings-source-window');
        windowClip = await kine.onClipHotkey().catch((e: Error) => ({ error: e.message }));
        if (windowClip?.file) windowColor = await avgColor(windowClip.file, 1);
      }
      // Zpátky na monitor.
      kine.settings.update({ captureWindow: null });
      let backToScreen = false;
      for (let i = 0; i < 40 && !backToScreen; i++) {
        await sleep(250);
        backToScreen = k.status().captureSource?.kind === 'screen';
      }
      // Zavřená aplikace: nahrává se monitor (missing) a po otevření se snímání vrátí na ni samo.
      let missing = false;
      let reopened = false;
      if (e2eWinRef) {
        kine.settings.update({ captureWindow: e2eWinRef });
        for (let i = 0; i < 40 && k.status().captureSource?.kind !== 'window'; i++) await sleep(250);
        e2eWin.kill();
        for (let i = 0; i < 60 && !missing; i++) {
          await sleep(250);
          const info = k.status().captureSource;
          missing = !!info && info.kind === 'screen' && info.missing === E2E_WINDOW && k.capture.state === 'on';
        }
        e2eWin = await startE2eWindow();
        for (let i = 0; i < 60 && !reopened; i++) {
          await sleep(250);
          const info = k.status().captureSource;
          reopened = !!info && info.kind === 'window' && !info.missing;
        }
        const relist = await k.listCaptureSources();
        const again = relist.windows.find((w: any) => w.name === E2E_WINDOW);
        if (again) e2eWinRef = { kind: 'window', id: again.id, name: again.name };
        kine.settings.update({ captureWindow: null });
        for (let i = 0; i < 40 && k.status().captureSource?.kind !== 'screen'; i++) await sleep(250);
      }
      k.setPreviewWant(null);
      k.capture.deps.onPreviewFrame = origPreview;
      result.sources = {
        screens: list.screens.length,
        windows: list.windows.length,
        found: !!win,
        thumb: !!win?.thumb,
        ownListed,
        previewScreen,
        previewWindow,
        ui,
        dialogClosed,
        toWindow,
        bufferKept,
        windowClip: windowClip ? { width: windowClip.width ?? null, height: windowClip.height ?? null, duration: windowClip.durationSeconds ?? null, error: windowClip.error ?? null } : null,
        windowColor,
        backToScreen,
        missing,
        reopened,
        captureState: k.capture.state,
      };
      const magenta = (c: [number, number, number] | null) => !!c && c[0] > 150 && c[1] < 120 && c[2] > 150;
      result.sourcesOk =
        !!win && !!win.thumb && !ownListed && list.screens.length >= 1 &&
        previewScreen.count >= 3 && !!previewScreen.last?.jpeg && previewScreen.last.width >= 1000 &&
        !!ui && ui.panel && ui.fed && !!ui.name && ui.dialog && ui.screens >= 1 && ui.apps.includes(E2E_WINDOW) && dialogClosed === true &&
        toWindow && bufferKept && !!previewWindow && previewWindow.width < 1000 &&
        !!windowClip?.width && windowClip.width < 1000 && magenta(windowColor) &&
        backToScreen && missing && reopened && k.capture.state === 'on';
    }

    // Nahrávání celého zápasu: tlačítko v postranním panelu spustí nahrávku
    // (tiká v něm čas), druhý klik ji uloží jako dlouhý klip s odznakem REC.
    // Zkratka pro nahrávání je v Záznamu třetí pole zkratky.
    kine.openSettings('clips');
    await sleep(700);
    const recWin = kine.settingsWindow;
    if (recWin && !recWin.isDestroyed()) {
      const started = await recWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-record'); if (!b || b.disabled) return false; b.click(); return true; })()`);
      let running = false;
      for (let i = 0; i < 40 && !running; i++) {
        await sleep(250);
        running = !!(kine as any).capture.recordingInfo();
      }
      await sleep(1200);
      // Čas v tlačítku tiká jednou za vteřinu od chvíle, kdy se tlačítko vykreslilo - první tik může přijít
      // až po téhle pauze (dřív zkouška občas přečetla ještě "0:00"). Proto chvíli počkat, až naskočí.
      let timer = false;
      for (let i = 0; i < 12 && !timer; i++) {
        timer = await recWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-record.recording'); const t = b && b.querySelector('.rec-time'); return !!t && /^0:0[1-9]$/.test(t.textContent.trim()); })()`);
        if (!timer) await sleep(250);
      }
      const timerText: string | null = await recWin.webContents.executeJavaScript(`document.querySelector('.side-record .rec-time')?.textContent ?? null`);
      await shot(recWin, 'settings-recording');
      // Klip během nahrávání = moment v nahrávce (značka, na Kine kapitola).
      const markedAt = Date.now();
      await (kine as any).onClipHotkey();
      await sleep(Math.max(0, 4500 - (Date.now() - markedAt)));
      // Pád uprostřed zápasu (appka nebo Windows): kopie rozjeté složky zásobníku jako po jiném, mrtvém
      // procesu (<název>-99999) - při dalším startu se z ní má slepit nahrávka "obnoveno po pádu".
      const bufDir: string = (kine as any).capture.bufferDir;
      const leftover = `${bufDir}-99999`;
      rmSync(leftover, { recursive: true, force: true });
      cpSync(bufDir, leftover, { recursive: true });
      const beforeStop = new Set(kine.library.list().map((c) => c.id));
      await recWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-record.recording'); if (b) b.click(); return !!b; })()`);
      // Hned po kliku: tlačítko "Ukládám…" (nejde zmáčknout), stav ukládání, žádné "nahrávám". Druhý klik / zkratka
      // během ukládání nesmí uložit nahrávku podruhé (dřív se uložila tolikrát, kolikrát hráč klikl).
      const savingUi = await recWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-record'); return !!b && b.classList.contains('saving') && b.disabled && !document.querySelector('.side-record.recording'); })()`);
      await sleep(150);
      // Stav "ukládám" bez "nahrávám" - nebo už uloženo: krátkou nahrávku rychlý disk uloží i do 150 ms.
      // Napřed stav, pak knihovna (nahrávka je v knihovně dřív, než stav "ukládám" zmizí).
      const savingNow = !!(kine as any).status().recordingSaving;
      const savedAlready = kine.library.list().some((c) => !beforeStop.has(c.id) && c.kind === 'recording');
      const savingStatus = (savingNow || savedAlready) && !(kine as any).capture.recordingInfo();
      // Jen dokud se ukládá (kdyby uložení stihlo doběhnout, další stisk by správně začal novou nahrávku).
      if ((kine as any).status().recordingSaving) await (kine as any).toggleRecording();
      await recWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-record.saving'); if (b) b.click(); return true; })()`);
      let rec: any = null;
      for (let i = 0; i < 120 && !rec; i++) {
        await sleep(500);
        rec = kine.library.list().find((c) => !beforeStop.has(c.id) && c.kind === 'recording');
      }
      await sleep(2500);
      const recordingsAfterStop = kine.library.list().filter((c) => !beforeStop.has(c.id) && c.kind === 'recording').length;
      result.recordingStopOnce = { savingUi, savingStatus, savedAlready, recordingsAfterStop, savingAfter: !!(kine as any).status().recordingSaving };
      result.recordingStopOnceOk = savingUi && savingStatus && recordingsAfterStop === 1 && !(kine as any).status().recordingSaving;
      const badge = await recWin.webContents.executeJavaScript(`!!document.querySelector('.clip .thumb .kind-badge') && !document.querySelector('.side-record.recording')`);
      result.recordingClip = rec ? { durationSeconds: rec.durationSeconds, title: rec.title, file: rec.file } : null;
      // Dílčí výsledky zvlášť - když zkouška nahrávání spadne, je hned vidět na čem.
      result.recordingParts = { started, running, timer, badge, timerText };
      // Ikona u hodin s červenou tečkou (pravý dolní roh) - zvětšená do souboru, ať se dá prohlédnout.
      const dotIcon = trayIcon((kine as any).appIcon(), true);
      const { width: dw, height: dh } = dotIcon.getSize();
      const bmp: Buffer = dotIcon.toBitmap();
      const px = (x: number, y: number) => {
        const i = (y * dw + x) * 4;
        return [bmp[i], bmp[i + 1], bmp[i + 2]];
      };
      const corner = px(dw - 3, dh - 3);
      const opposite = px(2, 2);
      writeFileSync(join(outDir, 'tray-recording.png'), dotIcon.resize({ width: 128, height: 128 }).toPNG());
      writeFileSync(join(outDir, 'tray-normal.png'), trayIcon((kine as any).appIcon(), false).resize({ width: 128, height: 128 }).toPNG());
      result.trayDotPixels = { corner, opposite };
      // Červená v BGRA (Linux/Windows): B ~70, G ~70, R ~255; protější roh tečku nemá.
      const red = (p: number[]) => p[2] >= 240 && p[1] <= 90 && p[0] <= 90;
      result.trayDot = red(corner) && !red(opposite);
      result.recording = started && running && timer && !!rec && rec.durationSeconds >= 4 && /recording/i.test(rec.title) && badge && !(kine as any).capture.recordingInfo() && kine.capture.state === 'on';
      // Moment z klipu během nahrávání: v knihovně, na kartě (🚩 1) a v přehrávači jako tlačítko.
      if (rec) {
        const recCard = await recWin.webContents.executeJavaScript(
          `(() => { const c = document.querySelector('.clip[data-id="${rec.id}"]'); const b = c && c.querySelector('.kind-badge'); const m = b && b.querySelector('.kind-moments'); const t = c && c.querySelector('.thumb'); if (t) t.click(); return !!m && !!m.querySelector('svg.icon') && m.textContent.includes('1'); })()`
        );
        let chips = 0;
        for (let i = 0; i < 20 && chips === 0; i++) {
          await sleep(250);
          chips = await recWin.webContents.executeJavaScript(`document.querySelectorAll('.player-markers:not(.hidden) .marker-chip').length`);
        }
        await shot(recWin, 'settings-recording-moments');
        await recWin.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(300);
        const m = rec.markers ?? [];
        result.recordingMarkers = { markers: m, recCard, chips };
        result.recordingMarkersOk = m.length === 1 && m[0].time > 0.5 && m[0].time < rec.durationSeconds && recCard && chips === 1;
      }

      // Obnova po pádu: složka mrtvého procesu se odloží a slepí; nic nezůstane v dočasné složce.
      const { moved, waiting } = (kine as any).capture.salvageLeftovers();
      const recovered: any[] = await (kine as any).recoverRecordings();
      const rc = recovered[0];
      const recoverDirs = readdirSync(dirname(bufDir)).filter((n) => n.startsWith(`${basename(bufDir)}.recover-`));
      result.recoveryDebug = { moved, waiting, count: recovered.length, duration: rc?.durationSeconds, title: rc?.title, tracks: rc?.audioTracks, leftoverGone: !existsSync(leftover), recoverDirs };
      result.recovery = moved === 1 && waiting === 1 && recovered.length === 1 && rc.durationSeconds >= 3 && rc.kind === 'recording' && /recovered/i.test(rc.title) && existsSync(rc.file) && !existsSync(leftover) && recoverDirs.length === 0;

      // Spadne snímací stránka uprostřed nahrávání zápasu: kousky se odloží a slepí hned,
      // zásobník se za pár sekund sám rozjede znovu.
      await (kine as any).toggleRecording();
      await sleep(5000);
      const beforeCrash = new Set(kine.library.list().map((c) => c.id));
      const capWin = (kine as any).capture.window as BrowserWindow | null;
      if (capWin && !capWin.isDestroyed()) capWin.webContents.forcefullyCrashRenderer();
      // Hra spadla s ním (konec hry hned po pádu snímání): uložení nahrávky nesmí kousky zahodit.
      await sleep(400);
      const finishedDuringCrash = await (kine as any).finishRecording('game-ended');
      let crashRec: any = null;
      let backOn = false;
      for (let i = 0; i < 120 && !(crashRec && backOn); i++) {
        await sleep(250);
        crashRec = kine.library.list().find((c) => !beforeCrash.has(c.id) && c.kind === 'recording');
        backOn = kine.capture.state === 'on';
      }
      result.crashRecovery = { recovered: !!crashRec, duration: crashRec?.durationSeconds, title: crashRec?.title, backOn, stillRecording: !!(kine as any).capture.recordingInfo(), finishedDuringCrash: !!finishedDuringCrash };
      result.crashRecoveryOk = !!crashRec && crashRec.durationSeconds >= 3 && /recovered/i.test(crashRec.title) && backOn && !(kine as any).capture.recordingInfo() && !finishedDuringCrash;
      await sleep(waitMs);

      // Snímací stránka nahlásí chybu (nespadne) a nahrávka se pak zastaví: ani tak se kousky nezahodí.
      await (kine as any).toggleRecording();
      await sleep(4500);
      const beforeError = new Set(kine.library.list().map((c) => c.id));
      const gens = (kine as any).capture.generations as { id: number }[];
      (kine as any).capture.handleEvent({ type: 'error', generation: gens[gens.length - 1]?.id ?? 0, message: 'test: MediaRecorder error' });
      const finishedAfterError = await (kine as any).finishRecording('user');
      // Nahrávka se slepí z kousků a zásobník se za pár sekund rozjede sám (chyba za běhu, ne při startu).
      let errorRec: any = null;
      let errorBackOn = false;
      for (let i = 0; i < 120 && !(errorRec && errorBackOn); i++) {
        await sleep(250);
        errorRec = kine.library.list().find((c) => !beforeError.has(c.id) && c.kind === 'recording');
        errorBackOn = kine.capture.state === 'on';
      }
      result.errorStopRecovery = { finished: !!finishedAfterError, recovered: !!errorRec, duration: errorRec?.durationSeconds, backOn: errorBackOn };
      result.errorStopRecoveryOk = !finishedAfterError && !!errorRec && errorRec.durationSeconds >= 2 && errorBackOn && !(kine as any).capture.recordingInfo();
      await sleep(waitMs);
      kine.openSettings('settings:hotkeys');
      await sleep(700);
      // Zkratky v nastavení: klip, zapnout/vypnout, nahrávka zápasu (snímek obrazovky už v appce není).
      result.recordHotkeyField = await recWin.webContents.executeJavaScript(`document.querySelectorAll('.panel .field .hotkey').length === 3 && !document.querySelector('.side-shot')`);

      // Živé vysílání: tlačítko Vysílat -> dialog -> vysílá se na místní RTMP server (místo Cloudflare),
      // ten proud uloží; musí mít obraz v kvalitě vysílání (720p) i zvuk. Klip během vysílání jde dál.
      const liveUrl = process.env.KINE_TEST_LIVE_URL;
      if (liveUrl) {
        kine.openSettings('clips');
        await sleep(700);
        const liveWin = kine.settingsWindow;
        const liveOut = join(outDir, 'live.flv');
        rmSync(liveOut, { force: true });
        const listener = spawnFfmpeg(['-loglevel', 'error', '-y', '-listen', '1', '-timeout', '60', '-i', liveUrl, '-c', 'copy', '-f', 'flv', liveOut]);
        let listenerLog = '';
        listener.stderr.on('data', (d) => (listenerLog += d.toString()));
        const listenerClosed = new Promise<void>((resolve) => listener.on('close', () => resolve()));
        await sleep(800);
        let opened = false;
        let liveState = '';
        let sideLive: string | null = null;
        let clipDuringLive = false;
        let titleKept = false;
        let brbOn = false;
        let brbOff = false;
        let micMuted = false;
        let stoppingUi = false;
        let endedCard = false;
        let endedPublished = false;
        let endedClosed = false;
        let onKineLine = false;
        let liveScenes: Record<string, unknown> | null = null;
        // Kamera (falešná kamera Chromia při KINE_TEST_FAKE_AUDIO) vpravo dole, velká, obdélník.
        const withCamera = !!process.env.KINE_TEST_FAKE_AUDIO;
        kine.settings.update({ liveCamera: withCamera, liveCameraPosition: 'bottom-right', liveCameraSize: 'large', liveCameraShape: 'rect', liveCameraMirror: false, liveBrbText: 'E2E BRB' });
        await sleep(300);
        if (liveWin && !liveWin.isDestroyed()) {
          // Tlačítko Vysílat v panelu otevře záložku Živě (žádný dialog).
          opened = await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-live'); if (b) b.click(); return true; })()`);
          await sleep(500);
          opened = opened && (await liveWin.webContents.executeJavaScript(`!!document.querySelector('.live-start') && !!document.querySelector('.live-scene-panel') && !!document.querySelector('.live-preview') && ${withCamera ? "!!document.querySelector('.corner-picker')" : 'true'}`));
          await shot(liveWin, 'settings-live-tab');
          // Studio (0.29.0): dva sloupce na širokém okně, panel jde sbalit a po překreslení sbalený zůstane.
          const studio = await liveWin.webContents.executeJavaScript(`(() => { const m = document.querySelector('.live-col-main'), sd = document.querySelector('.live-col-side'); if (!m || !sd) return null; const a = m.getBoundingClientRect(), b = sd.getBoundingClientRect(); return { wide: window.innerWidth >= 1200, beside: b.left >= a.right - 1, below: b.top >= a.bottom - 1, folds: document.querySelectorAll('.live-col-side .fold-btn').length }; })()`);
          await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.panel[data-fold="liveBrb"] .fold-btn'); if (b) b.click(); return !!b; })()`);
          await sleep(250);
          (kine as any).pushStatus();
          await sleep(250);
          const foldedNow = await liveWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.panel[data-fold="liveBrb"]'); return !!p && p.classList.contains('folded') && [...p.children].filter((c) => !c.classList.contains('panel-title')).every((c) => getComputedStyle(c).display === 'none'); })()`);
          await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.panel[data-fold="liveBrb"] .fold-btn'); if (b) b.click(); return !!b; })()`);
          await sleep(250);
          const unfolded = await liveWin.webContents.executeJavaScript(`!document.querySelector('.panel[data-fold="liveBrb"]').classList.contains('folded')`);
          // Pořadí panelů: šipka nahoru posune druhý panel na první místo a pořadí vydrží překreslení; pak zpátky.
          const orderNow = () => liveWin.webContents.executeJavaScript(`[...document.querySelectorAll('.live-col-side .panel[data-fold]')].map((p) => p.dataset.fold).join(',')`);
          const orderBefore: string = await orderNow();
          await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelectorAll('.live-col-side .panel[data-fold] .move-btn')[1]; if (b) b.click(); return !!b; })()`);
          await sleep(250);
          (kine as any).pushStatus();
          await sleep(250);
          const orderAfter: string = await orderNow();
          await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelectorAll('.live-col-side .panel[data-fold] .move-btn')[1]; if (b) b.click(); return !!b; })()`);
          await sleep(250);
          const orderBack: string = await orderNow();
          const moved = orderBefore === 'liveInfo,liveChat,liveBrb,liveHow' && orderAfter === 'liveChat,liveInfo,liveBrb,liveHow' && orderBack === orderBefore;
          if (!moved) log(`live pořadí: ${orderBefore} -> ${orderAfter} -> ${orderBack}`);
          // Odpojený panel (0.30.0): tlačítko otevře okno jen s tím panelem, změna v něm se uloží; neznámý panel se neotevře.
          await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.panel[data-fold="liveBrb"] .detach-btn'); if (b) b.click(); return !!b; })()`);
          let panelWin: any = null;
          for (let i = 0; i < 30 && !panelWin; i++) {
            await sleep(200);
            panelWin = (kine as any).panelWindows.get('liveBrb') ?? null;
          }
          let detached: any = null;
          for (let i = 0; i < 30 && panelWin && !detached?.panels; i++) {
            await sleep(200);
            detached = await panelWin.webContents.executeJavaScript(`({ panels: document.querySelectorAll('.main.panel-only .panel').length, side: !!document.querySelector('.side'), buttons: document.querySelectorAll('.fold-btn, .move-btn, .detach-btn').length, check: !!document.querySelector('.main.panel-only input[type="checkbox"]') })`).catch(() => null);
          }
          const refused = (kine as any).openPanelWindow('cokoli') === false;
          if (panelWin && !panelWin.isDestroyed()) panelWin.close();
          const detachOk = !!detached && detached.panels === 1 && !detached.side && detached.buttons === 0 && detached.check && refused;
          if (!detachOk) log(`live odpojený panel: ${JSON.stringify(detached)} refused=${refused}`);
          result.liveStudioOk = !!studio && studio.folds === 4 && (studio.wide ? studio.beside : studio.below) && foldedNow && unfolded && moved && detachOk;
          if (!result.liveStudioOk) log(`live studio: ${JSON.stringify(studio)} folded=${foldedNow} unfolded=${unfolded}`);
          // Psaní do názvu: stav z hlavního procesu (překreslení) nesmí sebrat kurzor ani rozepsaný text.
          await liveWin.webContents.executeJavaScript(`(() => { const i = document.querySelector('input.live-title'); i.focus(); i.value = 'E2E li'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
          (kine as any).pushStatus();
          await sleep(400);
          titleKept = await liveWin.webContents.executeJavaScript(`(() => { const i = document.querySelector('input.live-title'); return !!i && document.activeElement === i && i.value === 'E2E li'; })()`);
          await liveWin.webContents.executeJavaScript(`(() => { const i = document.querySelector('input.live-title'); i.value = 'E2E live'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); const b = document.querySelector('.live-start'); if (b) b.click(); return !!b; })()`);
          for (let i = 0; i < 60 && liveState !== 'live'; i++) {
            await sleep(500);
            liveState = (kine as any).live.current().state;
          }
          await sleep(4000);
          sideLive = await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-live.on .live-time'); return b ? b.textContent : null; })()`);
          await shot(liveWin, 'settings-live');
          // Řádek "na Kine jsi živě / Kine tě neukazuje" vedle "diváci tě vidí" (0.10.6) - dřív appka
          // hlásila jen to druhé a na Kine přitom "nikdo nevysílá". Test vysílá na místní RTMP bez
          // playlistu HLS, takže hlídání "diváci tě vidí" by stav hned přepsalo na "nejde ověřit" -
          // na dobu kontroly se vypne (metoda na instanci zakryje tu ze třídy, delete ji vrátí).
          const liveCtl = (kine as any).live;
          liveCtl.startHealth = () => {};
          try {
            liveCtl.set({ health: 'ok', onKine: false, confirmed: false });
            await sleep(400);
            const onKineNo = await liveWin.webContents.executeJavaScript(`!!document.querySelector('.live-health.ok') && !!document.querySelector('.live-on-kine.warn')`);
            await shot(liveWin, 'settings-live-onkine-no');
            liveCtl.set({ onKine: true, confirmed: true });
            await sleep(400);
            const onKineOk = await liveWin.webContents.executeJavaScript(`!!document.querySelector('.live-health.ok') && !!document.querySelector('.live-on-kine.ok') && !document.querySelector('.live-on-kine.warn')`);
            await shot(liveWin, 'settings-live-onkine-ok');
            onKineLine = onKineNo && onKineOk;
          } finally {
            delete liveCtl.startHealth;
            liveCtl.set({ onKine: null, confirmed: null });
          }
          clipDuringLive = !!(await (kine as any).onClipHotkey());
          await sleep(1500);
          // "Hned jsem zpět": hra i kamera pryč, jen tmavá obrazovka s textem; pak zpět. Mikrofon ve vysílání ztlumit.
          brbOn = (kine as any).toggleLiveBrb(true) === true && (kine as any).live.current().scene?.brb === true;
          await sleep(4000);
          await shot(liveWin, 'settings-live-brb');
          brbOff = (kine as any).toggleLiveBrb(false) === false && (kine as any).live.current().scene?.brb === false;
          micMuted = (kine as any).setLiveMicMuted(true) === true && (kine as any).live.current().scene?.micMuted === true;
          await sleep(3000);
          // Scény (0.14.0): text "Začínáme za chvíli", aplikace (okno) - za běhu, bez přerušení vysílání;
          // náhled v okně ukazuje to, co jde ven. Po konci vysílání se snímání vrátí na monitor.
          {
            const k = kine as any;
            const previews: { kind: string; width: number; height: number; color: number[] | null }[] = [];
            const origPreview = k.capture.deps.onPreviewFrame;
            k.capture.deps.onPreviewFrame = (data: Uint8Array, info: any) => {
              previews.push({ ...info, color: jpegColor(data) });
              origPreview?.(data, info);
            };
            k.setPreviewWant('live');
            const sceneIds = k.settings.get().liveScenes.map((x: any) => x.id);
            const textOk = k.setLiveScene('starting') === true;
            await sleep(2500);
            const textScene = k.live.current().scene?.screenText === k.t('sceneStartingText') && k.live.current().scene?.brb === false;
            const textPreview = previews[previews.length - 1] ?? null;
            await liveWin.webContents.executeJavaScript(`(() => { document.querySelector('.live-scene-panel')?.scrollIntoView({ block: 'start' }); return true; })()`);
            await shot(liveWin, 'settings-live-scene-text');
            const uiStrip = await liveWin.webContents.executeJavaScript(`(() => { const img = document.querySelector('.live-preview.on-air img.preview-feed'); return { strip: document.querySelectorAll('.scene-strip .scene-btn[data-scene]').length, active: document.querySelector('.scene-btn.active')?.dataset.scene ?? null, img: !!img && img.complete && img.naturalWidth > 0 }; })()`);
            let appScene = false;
            let appPreview: any = null;
            let stillLive = false;
            if (e2eWinRef) {
              kine.settings.update({ liveScenes: [...k.settings.get().liveScenes, { id: 'e2e-app', name: 'E2E aplikace', kind: 'source', source: e2eWinRef, camera: false, text: '' }] });
              await sleep(300);
              k.setLiveScene('e2e-app');
              for (let i = 0; i < 40 && !appScene; i++) {
                await sleep(250);
                appScene = k.status().captureSource?.kind === 'window';
              }
              await sleep(4000);
              appPreview = previews[previews.length - 1] ?? null;
              stillLive = k.live.current().state === 'live';
              await liveWin.webContents.executeJavaScript(`(() => { document.querySelector('.live-scene-panel')?.scrollIntoView({ block: 'start' }); return true; })()`);
            await shot(liveWin, 'settings-live-scene-app');
            }
            k.setLiveScene('game');
            let gameBack = false;
            for (let i = 0; i < 40 && !gameBack; i++) {
              await sleep(250);
              gameBack = k.status().captureSource?.kind === 'screen' && k.live.current().scene?.sceneId === 'game';
            }
            await sleep(1500);
            k.setPreviewWant(null);
            k.capture.deps.onPreviewFrame = origPreview;
            // Před koncem vysílání znovu scéna s aplikací: po konci se snímání musí vrátit na monitor samo.
            if (e2eWinRef) {
              k.setLiveScene('e2e-app');
              for (let i = 0; i < 40 && k.status().captureSource?.kind !== 'window'; i++) await sleep(250);
              await sleep(1500);
            }
            liveScenes = { sceneIds, textOk, textScene, textPreview, uiStrip, appScene, appPreview, stillLive, gameBack };
          }
          // Ukončit: tlačítko hned "Ukončuji…" a nejde zmáčknout znovu.
          await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-live.on'); if (b) b.click(); return !!b; })()`);
          await sleep(100);
          stoppingUi = await liveWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.side-live'); return !!b && b.disabled; })()`);
          await (kine as any).stopLive();
          if (liveScenes) {
            let reverted = false;
            for (let i = 0; i < 40 && !reverted; i++) {
              await sleep(250);
              reverted = (kine as any).status().captureSource?.kind === 'screen';
            }
            liveScenes.revertedAfterLive = reverted;
            kine.settings.update({ liveScenes: kine.settings.get().liveScenes.filter((x: any) => x.id !== 'e2e-app'), liveSceneId: 'game' });
          }
          // Po konci: karta záznamu v záložce Živě (zveřejnit na Kine); bez přihlášení tlačítko nejde.
          kine.openSettings('live');
          await sleep(700);
          const card = (kine as any).live.current().ended;
          endedCard = !!card && card.title === 'E2E live' && /^\d+:\d\d$/.test(card.duration) &&
            (await liveWin.webContents.executeJavaScript(`(() => { const c = document.querySelector('.live-ended'); const b = c && c.querySelector('.live-ended-publish'); const t = c && c.querySelector('input.live-ended-title'); return !!c && !!b && b.disabled === true && !!t && t.value === 'E2E live' && !!document.querySelector('.live-chat-panel .live-after-stream'); })()`));
          await shot(liveWin, 'settings-live-ended');
          // Zveřejněný záznam: odkaz "Otevřít záznam" místo tlačítka.
          (kine as any).live.set({ ended: { ...card, video: { id: 'e2e', url: 'https://kine.test/watch/e2e', status: 'processing', auto: true } } });
          await sleep(500);
          endedPublished = await liveWin.webContents.executeJavaScript(`!!document.querySelector('.live-ended.published .live-ended-open') && !document.querySelector('.live-ended-publish')`);
          await shot(liveWin, 'settings-live-ended-published');
          (kine as any).live.dismissEnded();
          await sleep(400);
          endedClosed = (kine as any).live.current().ended === null && (await liveWin.webContents.executeJavaScript(`!document.querySelector('.live-ended')`));
        } else {
          await (kine as any).stopLive();
        }
        await Promise.race([listenerClosed, sleep(8000)]);
        if (listener.exitCode === null) listener.kill();
        const info = existsSync(liveOut) ? await probe(liveOut).catch(() => null) : null;
        // Snímky z vysílání (2 za sekundu, zmenšené na 64x36): najít "Hned jsem zpět" (tmavé, uprostřed světlý text)
        // a s kamerou snímek, kde je pravý dolní roh jiný než zbytek obrazu (kamera je tam vidět).
        const frames = existsSync(liveOut) ? await rawFrames(liveOut, 64, 36, 2) : [];
        const lum = (f: Buffer, x0: number, y0: number, x1: number, y1: number) => {
          let sum = 0;
          let n = 0;
          for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
            const i = (y * 64 + x) * 3;
            sum += 0.2126 * f[i] + 0.7152 * f[i + 1] + 0.0722 * f[i + 2];
            n += 1;
          }
          return n ? sum / n : 0;
        };
        const brbFrames = frames.filter((f) => lum(f, 0, 0, 64, 10) < 30 && lum(f, 0, 26, 18, 36) < 30 && lum(f, 16, 13, 48, 19) > lum(f, 0, 0, 64, 10) + 12);
        // Kamera "large" vpravo dole = asi 21x12 px v rohu 64x36; falešná kamera Chromia je pestrá (ne černá).
        const camFrames = frames.filter((f) => !brbFrames.includes(f) && Math.abs(lum(f, 44, 23, 62, 34) - lum(f, 2, 2, 20, 13)) > 20);
        // Záznam do PC (0.10.3): karta má Stáhnout / Zahodit a ukazuje stav stahování; skutečné stažení
        // (místní HTTP server místo Cloudflare) skončí v knihovně jako nahrávka s náhledem.
        let endedExtras = false;
        let recordingSaved: Record<string, unknown> | null = null;
        if (liveWin && !liveWin.isDestroyed() && existsSync(liveOut)) {
          const base = { at: Date.now(), duration: '0:12', title: 'E2E live', autoPending: false, video: null, publishing: false, error: null, recordingUid: null, download: null, discarded: false, discarding: false };
          kine.openSettings('live');
          (kine as any).live.set({ ended: base });
          await sleep(500);
          const buttons = await liveWin.webContents.executeJavaScript(`(() => { const c = document.querySelector('.live-ended'); return !!c && !!c.querySelector('.live-ended-download') && !!c.querySelector('.live-ended-discard'); })()`);
          (kine as any).live.set({ ended: { ...base, download: { state: 'preparing', percent: 42, file: null, error: null } } });
          await sleep(400);
          const preparing = await liveWin.webContents.executeJavaScript(`/42 %/.test(document.querySelector('.live-ended-progress')?.textContent ?? '')`);
          await shot(liveWin, 'settings-live-ended-preparing');
          const data = readFileSync(liveOut);
          const server = createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': data.length });
            res.end(data);
          });
          await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
          const port = (server.address() as { port: number }).port;
          const before = kine.library.list().length;
          const progress: (number | null)[] = [];
          let file: string | null = null;
          try {
            file = await (kine as any).saveStreamRecording({ url: `http://127.0.0.1:${port}/rec.mp4`, title: 'E2E live', endedAt: Date.now(), onProgress: (p: number | null) => progress.push(p) });
          } catch (e) {
            log(`e2e: stažení záznamu vysílání: ${(e as Error).message}`);
          }
          server.close();
          const added = kine.library.list().find((c) => c.file === file);
          recordingSaved = {
            inClips: !!file && file.startsWith((kine as any).settings.clipsDir()),
            exists: !!file && existsSync(file),
            noPart: !!file && !existsSync(`${file}.part`),
            kind: added?.kind ?? null,
            thumb: !!added?.thumb && existsSync(added.thumb),
            duration: added?.durationSeconds ?? null,
            added: kine.library.list().length - before,
            title: added?.title ?? null,
          };
          (kine as any).live.set({ ended: { ...base, download: { state: 'done', percent: 100, file, error: null } } });
          await sleep(400);
          const done = await liveWin.webContents.executeJavaScript(`!!document.querySelector('.live-ended-saved')`);
          (kine as any).live.set({ ended: { ...base, discarded: true } });
          await sleep(400);
          const discarded = await liveWin.webContents.executeJavaScript(`!!document.querySelector('.live-ended-discarded') && !document.querySelector('.live-ended-publish')`);
          await shot(liveWin, 'settings-live-ended-discarded');
          (kine as any).live.dismissEnded();
          endedExtras =
            buttons && preparing && done && discarded &&
            recordingSaved.inClips === true && recordingSaved.exists === true && recordingSaved.noPart === true && recordingSaved.kind === 'recording' &&
            recordingSaved.thumb === true && Number(recordingSaved.duration) >= 5 && recordingSaved.added === 1;
          // Stažený záznam z knihovny pryč, ať neplete další kroky.
          if (added) (kine as any).library.purge(added.id);
        }
        // Scény ve vysílání: snímky s aplikací (fialové okno uprostřed, černé pruhy), rozměry proudu stejné celou dobu.
        if (liveScenes) {
          const appFrames = frames.filter((f) => {
            let r = 0;
            let g = 0;
            let b = 0;
            let n = 0;
            for (let y = 12; y < 24; y++) for (let x = 24; x < 40; x++) {
              const i = (y * 64 + x) * 3;
              r += f[i];
              g += f[i + 1];
              b += f[i + 2];
              n += 1;
            }
            return r / n > 150 && g / n < 120 && b / n > 150;
          });
          const gaps = existsSync(liveOut) ? await videoPacketGaps(liveOut) : null;
          const tp = liveScenes.textPreview as any;
          const ap = liveScenes.appPreview as any;
          liveScenes.appFrames = appFrames.length;
          liveScenes.maxGapMs = gaps;
          result.liveScenes = liveScenes;
          result.liveScenesOk =
            liveScenes.textOk === true && liveScenes.textScene === true && !!tp && tp.kind === 'live' && !!tp.color && tp.color[0] < 60 && tp.color[1] < 60 &&
            (liveScenes.uiStrip as any)?.strip >= 3 && (liveScenes.uiStrip as any)?.img === true &&
            liveScenes.appScene === true && liveScenes.stillLive === true && !!ap && ap.kind === 'live' && !!info && ap.width === info.width && ap.height === info.height &&
            !!ap.color && ap.color[0] > 60 && ap.color[2] > 60 && ap.color[1] < ap.color[0] &&
            liveScenes.gameBack === true && liveScenes.revertedAfterLive === true && appFrames.length >= 4 && gaps !== null && gaps < 2500;
        }
        result.live = {
          opened, liveState, sideLive, clipDuringLive, titleKept, brbOn, brbOff, micMuted, stoppingUi, withCamera, endedCard, endedPublished, endedClosed, endedExtras, recordingSaved, onKineLine,
          frames: frames.length, brbFrames: brbFrames.length, camFrames: camFrames.length, cameraError: (kine as any).live.current().cameraError,
          after: (kine as any).live.current().state, info, listenerLog: listenerLog.slice(-300),
        };
        result.liveOk =
          opened && liveState === 'live' && !!sideLive && clipDuringLive && titleKept && brbOn && brbOff && micMuted && stoppingUi && (kine as any).live.current().state === 'idle' &&
          endedCard && endedPublished && endedClosed && endedExtras && onKineLine &&
          !!info && (info.durationSeconds ?? 0) >= 8 && (info.height ?? 0) > 0 && (info.height ?? 0) <= 720 && info.hasAudio &&
          brbFrames.length >= 2 && (!withCamera || camFrames.length >= 2);
        kine.settings.update({ liveCamera: false });

        // Kompatibilní režim (0.10.5): ffmpeg obraz zakóduje znovu (x264) - klíčový snímek přesně
        // každé 2 s a pevných 30 snímků za sekundu, i když recorder dává snímky nepravidelně.
        {
          const compatOut = join(outDir, 'live-compat.flv');
          rmSync(compatOut, { force: true });
          const listener2 = spawnFfmpeg(['-loglevel', 'error', '-y', '-listen', '1', '-timeout', '60', '-i', liveUrl, '-c', 'copy', '-f', 'flv', compatOut]);
          const closed2 = new Promise<void>((resolve) => listener2.on('close', () => resolve()));
          await sleep(800);
          const openPageBefore = kine.settings.get().liveOpenPage;
          kine.settings.update({ liveCompat: true, liveOpenPage: false });
          let compatState = '';
          let compatOn = false;
          try {
            await (kine as any).startLive({ title: 'E2E compat', quality: '720p30' });
            for (let i = 0; i < 60 && compatState !== 'live'; i++) {
              await sleep(500);
              compatState = (kine as any).live.current().state;
            }
            compatOn = (kine as any).live.current().compat === true;
            await sleep(7000);
          } catch (e) {
            log(`e2e: kompatibilní režim: ${(e as Error).message}`);
          }
          await (kine as any).stopLive();
          (kine as any).live.dismissEnded();
          kine.settings.update({ liveCompat: false, liveOpenPage: openPageBefore });
          await Promise.race([closed2, sleep(8000)]);
          if (listener2.exitCode === null) listener2.kill();
          const keyframes = existsSync(compatOut) ? await keyframeTimes(compatOut) : [];
          const cinfo = existsSync(compatOut) ? await probe(compatOut).catch(() => null) : null;
          const gaps = keyframes.slice(1).map((at, i) => at - keyframes[i]);
          result.liveCompat = { state: compatState, compatOn, keyframes: keyframes.slice(0, 6), gaps: gaps.slice(0, 5), fps: cinfo?.fps ?? null, duration: cinfo?.durationSeconds ?? null, audio: cinfo?.hasAudio ?? null };
          result.liveCompatOk =
            compatState === 'live' && compatOn && keyframes.length >= 3 && gaps.every((g) => Math.abs(g - 2) < 0.15) && Math.abs((cinfo?.fps ?? 0) - 30) < 0.6 && cinfo?.hasAudio === true;
        }
      }
    }

    // Kvalita: předvolba "Doporučené (1080p60)", řádek o tom, kdo kóduje (grafika / procesor), a posun zvuku ±300 ms.
    kine.openSettings('settings:quality');
    await sleep(700);
    const qWin = kine.settingsWindow;
    if (qWin && !qWin.isDestroyed()) {
      const quality = await qWin.webContents.executeJavaScript(
        `(() => { const r = document.querySelector('.quality-recommended'); const e = document.querySelector('.encoder-status'); return !!r && !!e && e.textContent.trim().length > 10 && !!e.querySelector('svg.icon'); })()`
      );
      await sleep(200);
      await shot(qWin, 'settings-quality');
      kine.openSettings('settings:audio');
      await sleep(600);
      const offset = await qWin.webContents.executeJavaScript(`(() => { const o = document.querySelector('input.audio-offset'); return !!o && o.min === '-300' && o.max === '300'; })()`);
      result.qualityPanel = quality && offset;
    }

    // Diagnostika pro podporu: verze, snímání, zvuk, konec protokolu - bez domovské složky; tlačítko v O aplikaci ji dá do schránky.
    const diag: string = await (kine as any).diagnostics();
    kine.openSettings('about');
    await sleep(700);
    const diagWin = kine.settingsWindow;
    if (diagWin && !diagWin.isDestroyed()) {
      await clipboard.writeText('');
      await diagWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.copy-diagnostics'); if (b) b.click(); return !!b; })()`);
      await sleep(900);
      const copied = await diagWin.webContents.executeJavaScript(`!!document.querySelector('.diagnostics-copied')`);
      const board = await clipboard.readText();
      await diagWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.diagnostics'); if (p) p.scrollIntoView({ block: 'center' }); return true; })()`);
      await shot(diagWin, 'settings-about-diagnostics');
      result.diagnosticsHead = diag.split('\n').slice(0, 8);
      result.diagnostics = /Capture: /.test(diag) && /Audio: /.test(diag) && /--- log ---/.test(diag) && !diag.includes(homedir() + '/') && copied && board.includes('Capture: ');
    }

    // Klip na výšku (9:16) má v knihovně stejně vysokou kartu jako ostatní: náhled 16:9, obraz uprostřed
    // na rozmazaném pozadí a štítek 9:16 (dřív se karta natáhla přes dvě řady).
    kine.openSettings('clips');
    await sleep(800);
    const gridWin = kine.settingsWindow;
    if (gridWin && !gridWin.isDestroyed()) {
      result.portraitCard = await gridWin.webContents.executeJavaScript(`(() => {
        const cards = [...document.querySelectorAll('.clips .clip')];
        // Karty mimo obrazovku se nekreslí (content-visibility: auto, 0.13.2) - pro měření rozložení
        // všechny vykreslit, ať se porovnává skutečná velikost, ne odhad přeskočené karty.
        for (const c of cards) c.style.contentVisibility = 'visible';
        const portrait = cards.find((c) => c.querySelector('.thumb.portrait'));
        const landscape = cards.find((c) => !c.querySelector('.thumb.portrait'));
        if (!portrait || !landscape) return { found: false };
        const ph = portrait.querySelector('.thumb').getBoundingClientRect().height;
        const lh = landscape.querySelector('.thumb').getBoundingClientRect().height;
        return { found: true, ph, lh, badge: !!portrait.querySelector('.ratio-badge'), fg: !!portrait.querySelector('.thumb-fg'), bg: !!portrait.querySelector('.thumb-bg') };
      })()`);
      const pc = result.portraitCard as any;
      result.portraitCardOk = !!pc.found && Math.abs(pc.ph - pc.lh) < 1 && pc.badge && pc.fg && pc.bg;
      await gridWin.webContents.executeJavaScript(`(() => { const c = document.querySelector('.clips .clip .thumb.portrait'); if (c) c.scrollIntoView({ block: 'center' }); return true; })()`);
      await shot(gridWin, 'settings-clips-portrait');

      // Klip se samostatnými stopami: v úpravách je místo "bez zvuku" výběr zvuku (hra + mikrofon / jen hra / ...).
      if (multiClipId) {
        const opened = await gridWin.webContents.executeJavaScript(`(() => { const c = document.querySelector('.clips .clip[data-id="${multiClipId}"] .thumb'); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } return !!c; })()`);
        await sleep(1200);
        await gridWin.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.player-head .player-edit')].find((x) => !x.disabled); if (b) b.click(); return !!b; })()`);
        await sleep(600);
        const trimAudio = await gridWin.webContents.executeJavaScript(`(() => { const r = document.querySelector('.player-box.editing .trim-audio-row'); const m = document.querySelector('.player-box.editing .trim input[type=checkbox]'); return { row: !!r && !r.classList.contains('hidden'), options: r ? r.querySelector('select').options.length : 0 }; })()`);
        await shot(gridWin, 'settings-clips-trim-audio');
        result.trimAudioSelect = opened && trimAudio.row && trimAudio.options === 4;
        await gridWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.player-close'); if (b) b.click(); return !!b; })()`);
        await sleep(400);
      }
    }

    // Koš: smazání z karty dá klip hned do koše (bez potvrzování v kartě) a dole lišta "Vrátit";
    // tlačítko Koš ho ukáže, "Vrátit" na kartě ho vrátí. Soubor se mezitím stěhuje do .trash a zpátky.
    kine.openSettings('clips');
    await sleep(700);
    const trashWin = kine.settingsWindow;
    if (trashWin && !trashWin.isDestroyed() && clip2) {
      const before = kine.library.list().length;
      const clickDelete = () =>
        trashWin.webContents.executeJavaScript(`(() => { const card = document.querySelector('.clip[data-id="${clip2.id}"]'); if (!card) return false; const b = card.querySelector('.card-tools button.delete'); if (!b) return false; b.click(); return true; })()`);
      // 1) smazat -> lišta dole -> Vrátit z lišty
      const undoClicked = await clickDelete();
      let undoBar: any = null;
      for (let i = 0; i < 20 && !undoBar?.shown; i++) {
        await sleep(150);
        undoBar = await trashWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.undo-bar'); const r = b ? b.getBoundingClientRect() : null; return { shown: !!b, text: b ? b.querySelector('.undo-text')?.textContent : null, inView: !!r && r.bottom <= window.innerHeight && r.top >= 0, card: !!document.querySelector('.clip[data-id="${clip2.id}"]') }; })()`);
      }
      const trashedByUndoTest = !!(kine as any).library.trash().find((c: any) => c.id === clip2.id);
      await shot(trashWin, 'settings-clips-undo');
      await trashWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.undo-bar .undo-restore'); if (b) b.click(); return !!b; })()`);
      let undone = false;
      for (let i = 0; i < 20 && !undone; i++) {
        await sleep(150);
        const c = kine.library.list().find((x) => x.id === clip2.id);
        undone = !!c && !c.deletedAt && (await trashWin.webContents.executeJavaScript(`!document.querySelector('.undo-bar') && !!document.querySelector('.clip[data-id="${clip2.id}"]')`));
      }
      result.trashUndo = { undoClicked, undoBar, trashedByUndoTest, undone };
      result.trashUndoOk = undoClicked && !!undoBar?.shown && !!undoBar?.inView && !undoBar?.card && /„|"|“/.test(String(undoBar?.text)) && trashedByUndoTest && undone;
      await sleep(300);
      // 1b) Dvojklik na koš: druhé kliknutí (na stejném místě už je jiný klip) se nepočítá a klip se
      //     nesmaže nadobro, ani když appce přijde druhý požadavek "do koše". Ctrl+Z podle písmene
      //     (česká klávesnice: Z má kód KeyY), Ctrl+Y (kód KeyZ) nic nevrací.
      const trashBefore = (kine as any).library.trash().length;
      const dbl = await trashWin.webContents.executeJavaScript(`(() => {
        const card = document.querySelector('.clip[data-id="${clip2.id}"]');
        const b = card && card.querySelector('.card-tools button.delete');
        if (!b) return { clicked: false };
        b.scrollIntoView({ block: 'center' });
        const r = b.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }));
        const under = document.elementFromPoint(x, y);
        const second = under && under.closest('.card-tools button.delete') ? under.closest('.card-tools button.delete') : b;
        second.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2, clientX: x, clientY: y }));
        void window.kine.trashClip(${JSON.stringify(clip2.id)});
        return { clicked: true, secondOnOther: second !== b };
      })()`);
      await sleep(700);
      const afterDbl = kine.library.get(clip2.id);
      const dblState = {
        ...dbl,
        inTrash: !!afterDbl?.deletedAt,
        fileKept: !!afterDbl && existsSync(afterDbl.file),
        trashAdded: (kine as any).library.trash().length - trashBefore,
        bar: await trashWin.webContents.executeJavaScript(`document.querySelector('.undo-bar .undo-text')?.textContent ?? null`),
      };
      await trashWin.webContents.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true })), true`);
      await sleep(400);
      const ctrlYIgnored = !!kine.library.get(clip2.id)?.deletedAt;
      await trashWin.webContents.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyY', ctrlKey: true, bubbles: true, cancelable: true })), true`);
      let qwertzUndo = false;
      for (let i = 0; i < 20 && !qwertzUndo; i++) {
        await sleep(150);
        const c = kine.library.get(clip2.id);
        qwertzUndo = !!c && !c.deletedAt && (await trashWin.webContents.executeJavaScript(`!document.querySelector('.undo-bar') && !!document.querySelector('.clip[data-id="${clip2.id}"]')`));
      }
      result.trashDouble = { ...dblState, ctrlYIgnored, qwertzUndo };
      result.trashDoubleOk = !!dbl?.clicked && dblState.inTrash && dblState.fileKept && dblState.trashAdded === 1 && /„|"|“/.test(String(dblState.bar)) && ctrlYIgnored && qwertzUndo;
      await sleep(300);
      // 2) smazat znovu a nechat v koši
      const clicked = await clickDelete();
      let inTrash: any = null;
      for (let i = 0; i < 20 && !inTrash; i++) {
        await sleep(200);
        const live = (kine as any).library.trash().find((c: any) => c.id === clip2.id) ?? null;
        // Kopie - knihovna vrací živé objekty a vrácení z koše by cestu přepsalo.
        inTrash = live ? { ...live } : null;
      }
      await sleep(500);
      const trashBtn = await trashWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.filters .trash-filter'); if (!b) return false; b.click(); return b.querySelector('.count').textContent === '1'; })()`);
      await sleep(500);
      const trashView = await trashWin.webContents.executeJavaScript(`!!document.querySelector('.trash-bar') && document.querySelectorAll('.clips.in-trash .clip').length === 1 && !!document.querySelector('.clip .trash-restore') && !document.querySelector('.clip .thumb .pick')`);
      await shot(trashWin, 'settings-clips-trash');
      // Mazání nadobro se musí podržet: ťuknutí nic neudělá, půlka držení taky ne.
      const holdAt = await trashWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.clip .delete-forever'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
      if (holdAt) {
        const mouse = (type: 'mouseDown' | 'mouseUp') => trashWin.webContents.sendInputEvent({ type, x: holdAt.x, y: holdAt.y, button: 'left', clickCount: 1 });
        mouse('mouseDown');
        await sleep(60);
        mouse('mouseUp');
        await sleep(300);
        mouse('mouseDown');
        await sleep(250);
        (kine as any).pushStatus();
        await sleep(60);
        const holding = await trashWin.webContents.executeJavaScript(`!!document.querySelector('.clip .delete-forever.holding')`);
        mouse('mouseUp');
        await sleep(1100);
        const kept = !!(kine as any).library.trash().find((c: any) => c.id === clip2.id);
        const released = await trashWin.webContents.executeJavaScript(`!document.querySelector('.holding')`);
        result.hold = { holding, kept, released };
        result.holdOk = holding && kept && released;
      } else result.holdOk = false;
      await trashWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.clip .trash-restore'); if (b) b.click(); return !!b; })()`);
      let restored: any = null;
      for (let i = 0; i < 20 && !restored; i++) {
        await sleep(200);
        const live = kine.library.list().find((c) => c.id === clip2.id) ?? null;
        restored = live ? { ...live } : null;
      }
      let backInLibrary = false;
      for (let i = 0; i < 15 && !backInLibrary; i++) {
        await sleep(200);
        backInLibrary = await trashWin.webContents.executeJavaScript(`!document.querySelector('.filters .trash-filter') && !document.querySelector('.trash-bar') && !!document.querySelector('.clip[data-id="${clip2.id}"]')`);
      }
      const filtersHtml = backInLibrary ? '' : await trashWin.webContents.executeJavaScript(`((document.querySelector('.filters') || {}).outerHTML || '').slice(0, 400) + ' | cards=' + document.querySelectorAll('.clip').length + ' trashbar=' + !!document.querySelector('.trash-bar')`);
      result.trashDebug = { clicked, inTrashFile: inTrash?.file, restoredFile: restored?.file, trashBtn, trashView, backInLibrary, filtersHtml };
      result.trash =
        clicked && !!inTrash && /[\\/]\.trash[\\/]/.test(inTrash.file) && !!inTrash.deletedAt && trashBtn && trashView && !!restored && !restored.deletedAt && !/\.trash/.test(restored.file) && backInLibrary && kine.library.list().length === before;
    }

    // Náhled ze snímku: v úpravách tlačítko vezme snímek, na kterém přehrávač stojí - klip má nový soubor náhledu.
    kine.openSettings('clips');
    await sleep(600);
    if (trashWin && !trashWin.isDestroyed() && clip1) {
      const beforeThumb = kine.library.list().find((c) => c.id === clip1.id)?.thumb ?? null;
      await trashWin.webContents.executeJavaScript(`(() => { const card = document.querySelector('.clip[data-id="${clip1.id}"]'); const b = card && card.querySelector('.actions .card-edit'); if (b) b.click(); return !!b; })()`);
      await sleep(900);
      await trashWin.webContents.executeJavaScript(`(() => { const v = document.querySelector('.overlay video'); if (v) { v.pause(); v.currentTime = 2; } return !!v; })()`);
      await sleep(500);
      const thumbBtn = await trashWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.overlay .thumb-frame'); if (!b) return false; b.click(); return true; })()`);
      let newThumb: string | null = null;
      for (let i = 0; i < 30 && (!newThumb || newThumb === beforeThumb); i++) {
        await sleep(300);
        newThumb = kine.library.list().find((c) => c.id === clip1.id)?.thumb ?? null;
      }
      await sleep(300);
      const noteOk = await trashWin.webContents.executeJavaScript(`(() => { const n = document.querySelector('.overlay .player-note'); return !!n && !n.classList.contains('hidden') && n.classList.contains('ok'); })()`);
      result.thumbFrameDebug = { thumbBtn, beforeThumb, newThumb, noteOk, overlay: await trashWin.webContents.executeJavaScript(`!!document.querySelector('.overlay')`) };
      await trashWin.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(300);
      result.thumbFrame = thumbBtn && !!newThumb && newThumb !== beforeThumb && existsSync(newThumb) && noteOk;
    }

    // Úložiště: v Záznamu je přehled místa (klipy, koš, zásobník, volno).
    kine.openSettings('settings:storage');
    await sleep(900);
    const storageWin = kine.settingsWindow;
    if (storageWin && !storageWin.isDestroyed()) {
      let ok = false;
      for (let i = 0; i < 20 && !ok; i++) {
        await sleep(250);
        // (v šabloně nejde psát \d - byl by z toho jen "d")
        ok = await storageWin.webContents.executeJavaScript(`(() => { const g = document.querySelector('.storage-grid'); return !!g && g.querySelectorAll('b').length === 4 && /[0-9]/.test(g.querySelectorAll('b')[0].textContent); })()`);
      }
      result.storage = ok;
      if (!ok) result.storageDebug = await storageWin.webContents.executeJavaScript(`(document.querySelector('.storage') || {}).outerHTML || 'no .storage'`);
      await storageWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.storage'); if (p) p.closest('.panel').scrollIntoView({ block: 'start' }); return true; })()`);
      await shot(storageWin, 'settings-storage');
    }

    // Zvuk: měřáky hry a mikrofonu v Záznamu; hladiny ze snímací stránky se propíšou do proužků a do věty "odkud jde zvuk".
    kine.openSettings('settings:audio');
    await sleep(800);
    const audioWin = kine.settingsWindow;
    if (audioWin && !audioWin.isDestroyed()) {
      const panel = await audioWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.audio-panel'); return !!p && p.querySelectorAll('.meter:not(.chat)').length === 2 && !!p.querySelector('.audio-live-note') && !!p.querySelector('.microphone-device') && p.querySelectorAll('.gain input[type=range]').length >= 1; })()`);
      if (process.env.KINE_TEST_FAKE_AUDIO) {
        // Skutečné hladiny z falešného mikrofonu: proužek mikrofonu se hýbe, hra žádná (Linux).
        await sleep(1500);
        const real = await audioWin.webContents.executeJavaScript(`(() => { const m = document.querySelector('.meter.mic > span'); const s = document.querySelector('.meter.system'); return { mic: m ? parseFloat(m.style.width) : -1, systemOff: !!s && s.classList.contains('off') }; })()`);
        await audioWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.audio-panel'); if (p) p.scrollIntoView({ block: 'start' }); return true; })()`);
        await sleep(200);
        await shot(audioWin, 'settings-audio');
        result.audioDebug = { panel, real };
        // Linux (0.35.9): zvuk počítače jde z monitoru výstupu přes pomocníka - už nemusí být vypnutý.
        result.audioPanel = panel && real.mic > 5 && (real.systemOff || process.platform === 'linux');
      } else if (process.env.KINE_TEST_FAKE_LOOPBACK) {
        // Zvuk hry přes pomocníka: skutečné hladiny tónu a věta, že jde přímo z Windows.
        await sleep(1500);
        const native = await audioWin.webContents.executeJavaScript(`(() => { const s = document.querySelector('.meter.system > span'); const n = document.querySelector('.audio-live-note'); return { width: s ? parseFloat(s.style.width) : -1, note: n ? n.textContent : null }; })()`);
        await audioWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.audio-panel'); if (p) p.scrollIntoView({ block: 'start' }); return true; })()`);
        await sleep(200);
        await shot(audioWin, 'settings-audio-native');
        const chatUi = await audioWin.webContents.executeJavaScript(`(() => { const m = document.querySelector('.audio-panel .meter.chat > span'); const n = document.querySelector('.audio-chat-note'); return { width: m ? parseFloat(m.style.width) : null, note: n ? n.textContent : null }; })()`);
        result.chatMeterUi = chatUi;
        result.chatMeterUiOk = (chatUi.width ?? 0) > 10 && /own track/.test(chatUi.note ?? '');
        result.audioDebug = { panel, native };
        result.audioPanel = panel && native.width > 10 && /OBS/.test(native.note ?? '');
        // Výstupy (0.17.1): v nabídce "odkud brát zvuk hry" i výstupy od pomocníka; vybraný výstup
        // nahrává pomocník (věta řekne jeho název), když není připojený, nahrává se náhradou výchozí.
        try {
          const aw = audioWin;
          let values: string[] = [];
          for (let i = 0; i < 40 && !values.includes('out:fake-headset'); i++) {
            await sleep(300);
            values = await aw.webContents.executeJavaScript(`[...document.querySelectorAll('.system-audio-device option')].map((o) => o.value)`);
          }
          const groups = await aw.webContents.executeJavaScript(`[...document.querySelectorAll('.system-audio-device optgroup')].map((g) => g.label)`);
          const pick = (value: string) => aw.webContents.executeJavaScript(`(() => { const s = document.querySelector('.system-audio-device'); if (!s) return false; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value === ${JSON.stringify(value)}; })()`);
          const waitLevels = async (ok: (l: any) => boolean) => {
            let l: any = null;
            for (let i = 0; i < 60; i++) {
              await sleep(300);
              l = (kine as any).capture.levels;
              if (kine.capture.state === 'on' && l && ok(l)) return l;
            }
            return l;
          };
          const picked = await pick('out:fake-headset');
          const chosen = await waitLevels((l) => l.systemDevice === 'Headset (fake)' && l.system > 0.01);
          const setting = { id: kine.settings.get().systemAudioOutput, name: kine.settings.get().systemAudioOutputName };
          await sleep(500);
          const chosenNote = await aw.webContents.executeJavaScript(`(document.querySelector('.audio-live-note') || {}).textContent || ''`);
          process.env.KINE_TEST_FAKE_OUTPUT_MISSING = '1';
          await (kine as any).capture.restartIfOn();
          const missing = await waitLevels((l) => l.systemOutputMissing === true && l.system > 0.01);
          await sleep(500);
          const missingNote = await aw.webContents.executeJavaScript(`(document.querySelector('.audio-live-note') || {}).textContent || ''`);
          await shot(aw, 'settings-audio-output-missing');
          delete process.env.KINE_TEST_FAKE_OUTPUT_MISSING;
          await pick('');
          const back = await waitLevels((l) => !l.systemOutputMissing && l.system > 0.01 && l.systemDevice !== 'Headset (fake)');
          result.outputs = { values, groups, picked, chosen: chosen && { device: chosen.systemDevice, missing: chosen.systemOutputMissing ?? false }, setting, chosenNote, missing: missing && { device: missing.systemDevice, missing: missing.systemOutputMissing }, missingNote, backDevice: back?.systemDevice ?? null, backSetting: kine.settings.get().systemAudioOutput };
          result.outputsOk =
            values.includes('out:fake-default') && values.includes('out:fake-headset') && groups.length >= 1 && picked &&
            chosen?.systemDevice === 'Headset (fake)' && !chosen?.systemOutputMissing && setting.id === 'fake-headset' && setting.name === 'Headset (fake)' && /Headset \(fake\)/.test(chosenNote) && !/OBS/.test(chosenNote) &&
            missing?.systemOutputMissing === true && /Headset \(fake\)/.test(missingNote) &&
            kine.settings.get().systemAudioOutput === '' && !!back && !back.systemOutputMissing;
        } catch (e) {
          result.outputsError = (e as Error).message;
        }
      } else {
      // Hladiny jako by přišly ze snímací stránky (v Xvfb žádný zvuk není).
      (kine as any).capture.handleEvent({ type: 'levels', generation: 0, levels: { system: 0.25, mic: 0.05, systemDevice: 'Test Speakers', systemSilentSeconds: 0 } });
      await sleep(600);
      const live = await audioWin.webContents.executeJavaScript(`(() => { const s = document.querySelector('.meter.system > span'); const n = document.querySelector('.audio-live-note'); return { width: s ? s.style.width : null, note: n ? n.textContent : null }; })()`);
      (kine as any).capture.handleEvent({ type: 'levels', generation: 0, levels: { system: 0, mic: 0.05, systemDevice: 'Test Speakers', systemSilentSeconds: 25 } });
      await sleep(600);
      const silent = await audioWin.webContents.executeJavaScript(`(() => { const n = document.querySelector('.audio-live-note'); return { note: n ? n.textContent : null, error: !!n && n.classList.contains('error'), help: !!document.querySelector('.audio-silent-help') }; })()`);
      await audioWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.audio-panel'); if (p) p.scrollIntoView({ block: 'start' }); return true; })()`);
      await shot(audioWin, 'settings-audio');
      result.audioDebug = { panel, live, silent };
      // Linux se skutečným zvukem počítače (pomocník, 0.35.9): hladiny i věta jsou opravdové, ne nasimulované.
      const linuxReal = process.platform === 'linux' && /PulseAudio/.test(live.note ?? '') && parseFloat(live.width) > 5;
      result.audioPanel = linuxReal ? panel : panel && !!live.width && parseFloat(live.width) > 50 && /Test Speakers/.test(live.note ?? '') && /Test Speakers/.test(silent.note ?? '') && /25/.test(silent.note ?? '') && silent.error && silent.help;
      }
    }

    // O appce: "Zkontrolovat aktualizace" ukáže stav (při vývoji "dev"), ne jen chybu.
    kine.openSettings('about');
    await sleep(700);
    const aboutWin = kine.settingsWindow;
    if (aboutWin && !aboutWin.isDestroyed()) {
      await aboutWin.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.panel button')].find((x) => /update/i.test(x.textContent)); if (b) b.click(); return !!b; })()`);
      let shown = false;
      for (let i = 0; i < 20 && !shown; i++) {
        await sleep(250);
        shown = await aboutWin.webContents.executeJavaScript(`!!document.querySelector('.update-status')`);
      }
      result.updateUi = shown;
      // Stahování aktualizace: průběh (procenta, MB, rychlost), pak "Aktualizovat teď"; v postranním panelu odkaz.
      simulateUpdateProgress({ phase: 'downloading', version: '9.9.9', percent: 42, transferred: 35 * 1048576, total: 84 * 1048576, bytesPerSecond: 4.2 * 1048576, error: null });
      await sleep(700);
      const downloading = await aboutWin.webContents.executeJavaScript(
        `(() => { const b = document.querySelector('.update-progress.downloading'); const bar = b && b.querySelector('.update-bar > span'); return !!b && !!bar && bar.style.width === '42%' && /42/.test(b.textContent) && /84/.test(b.textContent) && !!document.querySelector('.side-update'); })()`
      );
      await shot(aboutWin, 'settings-about-update-downloading');
      simulateUpdateProgress({ phase: 'ready', version: '9.9.9', percent: 100 });
      await sleep(700);
      const ready = await aboutWin.webContents.executeJavaScript(
        `(() => { const b = document.querySelector('.update-progress.ready .update-now'); return !!b && !b.disabled && !!document.querySelector('.side-update.ready') && /9\\.9\\.9/.test(document.querySelector('.update-progress').textContent); })()`
      );
      await shot(aboutWin, 'settings-about-update-ready');
      // Název appky v O appce (od 0.10.8 podnadpis pod "Appka"; dřív nadpis stránky).
      const title = await aboutWin.webContents.executeJavaScript(`(document.querySelector('.about-name') || document.querySelector('h1') || {}).textContent || ''`);
      await shot(aboutWin, 'settings-about-update-ready');
      simulateUpdateProgress({ phase: 'idle', version: null, percent: null, transferred: null, total: null, bytesPerSecond: null });
      await sleep(400);
      const gone = await aboutWin.webContents.executeJavaScript(`!document.querySelector('.update-progress') && !document.querySelector('.side-update')`);
      result.updateProgress = { downloading, ready, gone, title };
      result.updateProgressOk = downloading && ready && gone && (clipperApp ? title === 'Kine Clipper' : title !== 'Kine Clipper' && title.length > 0);

      // Aktualizace neprošla (Smart App Control zablokoval část instalátoru): nahoře v O appce
      // vysvětlení s verzí a tlačítky do Zabezpečení Windows, upozornění v panelu; "Rozumím" obojí zavře.
      // U připravené aktualizace s Smart App Control varování u tlačítka.
      // (Připravená aktualizace nejdřív - při ní si appka stav Smart App Control zjistí znovu, tady null.)
      const k = kine as any;
      simulateUpdateProgress({ phase: 'ready', version: '9.9.9', percent: 100 });
      await sleep(300);
      k.simulateUpdateIssue({ version: '9.9.9', reason: 'blocked' }, 'on');
      await sleep(700);
      const issueShown = await aboutWin.webContents.executeJavaScript(
        `(() => { const b = document.querySelector('.update-issue'); return { box: !!b, version: !!b && /9\.9\.9/.test(b.textContent), sac: !!(b && b.querySelector('.open-sac')), history: !!(b && b.querySelector('.open-history')), notice: [...document.querySelectorAll('.side-notice')].some((n) => /9\.9\.9/.test(n.textContent)), hint: !!document.querySelector('.update-sac-hint') }; })()`
      );
      await shot(aboutWin, 'settings-about-update-blocked');
      k.simulateUpdateIssue({ version: '9.9.9', reason: 'in-use' }, 'off');
      await sleep(600);
      const inUse = await aboutWin.webContents.executeJavaScript(
        `(() => { const b = document.querySelector('.update-issue'); return !!b && !b.querySelector('.open-sac') && !b.querySelector('.open-history') && !document.querySelector('.update-sac-hint'); })()`
      );
      await aboutWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.update-issue .dismiss-issue'); if (b) b.click(); return !!b; })()`);
      await sleep(700);
      const issueGone = await aboutWin.webContents.executeJavaScript(`!document.querySelector('.update-issue') && ![...document.querySelectorAll('.side-notice')].some((n) => /9\.9\.9/.test(n.textContent))`);
      simulateUpdateProgress({ phase: 'idle', version: null, percent: null, transferred: null, total: null, bytesPerSecond: null });
      k.simulateUpdateIssue(null, null);
      await sleep(300);
      result.updateIssue = { ...issueShown, inUse, issueGone };
      result.updateIssueOk = issueShown.box && issueShown.version && issueShown.sac && issueShown.history && issueShown.notice && issueShown.hint && inUse && issueGone;
    }

    // Vzhled: sklo (barvy Západ slunce, silné) -> <html> dostane atributy a pozadí; pak zpět klasický.
    kine.openSettings('app:look');
    await sleep(700);
    const lookWin = kine.settingsWindow;
    if (lookWin && !lookWin.isDestroyed()) {
      await lookWin.webContents.executeJavaScript(`(() => { const p = document.querySelector('.appearance-panel'); if (p) p.scrollIntoView({ block: 'center' }); const b = [...document.querySelectorAll('.look-option')][1]; if (b) b.click(); return !!b; })()`);
      await sleep(500);
      await lookWin.webContents.executeJavaScript(`(() => { const c = [...document.querySelectorAll('.look-chip')].find((x) => x.querySelector('.look-swatch.sunset')); if (c) c.click(); return !!c; })()`);
      await sleep(500);
      kine.settings.update({ glassStrength: 80 });
      await sleep(500);
      const look = await lookWin.webContents.executeJavaScript(
        `(() => { const r = document.documentElement; const bd = document.querySelector('.app-backdrop'); const side = document.querySelector('.side'); return { look: r.getAttribute('data-look'), backdrop: r.getAttribute('data-backdrop'), k: r.style.getPropertyValue('--glass-k'), backdropShown: !!bd && getComputedStyle(bd).display === 'block', sideBg: side ? getComputedStyle(side).backgroundColor : null, chips: document.querySelectorAll('.look-chip').length, panel: !!document.querySelector('.appearance-panel') }; })()`
      );
      await shot(lookWin, 'settings-look-glass');
      kine.openSettings('clips');
      await sleep(700);
      await shot(kine.settingsWindow, 'settings-clips-glass');
      // Barvy podle obrazu + pohyblivé barvy: pozadí podle nejnovějšího klipu, pak podle karty
      // pod myší; kolem přehrávače světlo z videa; po vypnutí atributy pryč.
      kine.settings.update({ lookFollow: true, lookMotion: true });
      await sleep(1200);
      const fw = kine.settingsWindow!;
      // Obrázek pozadí se načítá a prolíná - na vytíženém stroji to trvá déle než pevná pauza.
      for (let i = 0; i < 15 && !(await fw.webContents.executeJavaScript(`!!document.querySelector('.app-backdrop-image.in')`)); i++) await sleep(200);
      const followBase = await fw.webContents.executeJavaScript(
        `(() => { const r = document.documentElement; const bd = document.querySelector('.app-backdrop'); return { follow: r.getAttribute('data-follow'), motion: r.getAttribute('data-motion'), anim: bd ? getComputedStyle(bd, '::before').animationName : null, first: !!document.querySelector('.app-backdrop-image.in'), src: bd ? bd.dataset.src || null : null }; })()`
      );
      const hovered = await fw.webContents.executeJavaScript(
        `(() => { const cur = document.querySelector('.app-backdrop')?.dataset.src || ''; const t = [...document.querySelectorAll('.clip .thumb')].find((x) => { const i = x.querySelector('img'); return i && i.getAttribute('src') !== cur; }); if (!t) return null; t.dispatchEvent(new MouseEvent('mouseenter')); return t.querySelector('img').getAttribute('src'); })()`
      );
      await sleep(1400);
      const followHover = await fw.webContents.executeJavaScript(
        `(() => { const bd = document.querySelector('.app-backdrop'); return { src: bd ? bd.dataset.src || null : null, layers: document.querySelectorAll('.app-backdrop-image').length, shown: !!document.querySelector('.app-backdrop-image.in') }; })()`
      );
      await shot(fw, 'settings-clips-glass-follow');
      await fw.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clip .thumb'); if (t) t.click(); return !!t; })()`);
      let frames = 0;
      for (let i = 0; i < 24 && frames < 1; i++) {
        await sleep(250);
        frames = await fw.webContents.executeJavaScript(`Number(document.querySelector('.player-ambient')?.dataset.frames || 0)`);
      }
      await sleep(500);
      const ambientBox = await fw.webContents.executeJavaScript(
        `(() => { const a = document.querySelector('.player-ambient'); const s = document.querySelector('.player-stage'); if (!a || !s) return null; const ar = a.getBoundingClientRect(); const sr = s.getBoundingClientRect(); return { wider: ar.width > sr.width * 1.4, around: ar.left < sr.left && ar.right > sr.right && ar.top < sr.top, z: getComputedStyle(a).zIndex, shown: a.classList.contains('in') }; })()`
      );
      await shot(fw, 'settings-clips-player-ambient');
      await fw.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(500);
      const ambientGone = await fw.webContents.executeJavaScript(`!document.querySelector('.player-ambient') && !document.querySelector('.overlay')`);
      kine.settings.update({ lookFollow: false, lookMotion: false });
      await sleep(500);
      const followOff = await fw.webContents.executeJavaScript(
        `!document.documentElement.hasAttribute('data-follow') && !document.documentElement.hasAttribute('data-motion') && getComputedStyle(document.querySelector('.app-backdrop'), '::before').animationName === 'none'`
      );
      result.lookFollow = { followBase, hovered, followHover, frames, ambientBox, ambientGone, followOff };
      result.lookFollowOk =
        followBase.follow === '1' && followBase.motion === '1' && followBase.anim === 'app-backdrop-drift' && followBase.first && !!followBase.src &&
        !!hovered && followHover.src === hovered && followHover.shown &&
        frames >= 1 && !!ambientBox && ambientBox.wider && ambientBox.around && ambientBox.shown && ambientGone && followOff;
      kine.settings.update({ look: 'classic' });
      await sleep(500);
      const back = await kine.settingsWindow!.webContents.executeJavaScript(`!document.documentElement.hasAttribute('data-look') && getComputedStyle(document.querySelector('.app-backdrop')).display === 'none'`);
      result.look = { ...look, back };
      // Průsvitný postranní panel = alfa < 1 v barvě pozadí.
      const alpha = /rgba\([^)]*,\s*([0-9.]+)\)/.exec(look.sideBg ?? '');
      result.lookOk = look.look === 'glass' && look.backdrop === 'sunset' && look.k === '0.8' && look.backdropShown && look.chips === 6 && look.panel && !!alpha && Number(alpha[1]) < 0.7 && back;

      // Velikost písma, rohy, karty klipů, klidný režim (Vzhled): atributy na <html> a opravdu větší písmo / kulatější rohy.
      kine.openSettings('app:look');
      await sleep(700);
      const sw = kine.settingsWindow!;
      const fontBefore = await sw.webContents.executeJavaScript(`parseFloat(getComputedStyle(document.body).fontSize)`);
      const segments = await sw.webContents.executeJavaScript(`[...document.querySelectorAll('.look-segmented')].map((g) => g.querySelectorAll('button').length)`);
      kine.settings.update({ lookText: 'l', lookCorners: 'round', lookCards: 's', lookCalm: true });
      await sleep(600);
      const sizes = await sw.webContents.executeJavaScript(
        `(() => { const r = document.documentElement; const p = document.querySelector('.panel'); const btn = document.querySelector('.look-segmented.look-text button.active'); return { text: r.getAttribute('data-text'), corners: r.getAttribute('data-corners'), cards: r.getAttribute('data-cards'), calm: r.getAttribute('data-calm'), font: parseFloat(getComputedStyle(document.body).fontSize), radius: p ? parseFloat(getComputedStyle(p).borderTopLeftRadius) : 0, active: btn ? btn.getAttribute('aria-checked') : null, anim: p ? getComputedStyle(p).transitionDuration : '' }; })()`
      );
      await shot(sw, 'settings-look-sizes');
      kine.settings.update({ lookText: 'm', lookCorners: 'normal', lookCards: 'm', lookCalm: false });
      await sleep(500);
      const sizesBack = await sw.webContents.executeJavaScript(`['data-text', 'data-corners', 'data-cards', 'data-calm'].every((a) => !document.documentElement.hasAttribute(a))`);
      result.lookSizes = { fontBefore, segments, sizes, sizesBack };
      result.lookSizesOk =
        Array.isArray(segments) && segments.length === 3 && segments.every((n: number) => n === 3) &&
        sizes.text === 'l' && sizes.corners === 'round' && sizes.cards === 's' && sizes.calm === '1' && sizes.font > fontBefore && sizes.radius >= 20 && sizes.active === 'true' && sizesBack;
    }

    // Zmenšování klipů: velký klip (1080p30, 20 Mb/s) v knihovně -> Klipy -> úložiště nahoře ->
    // úrovně s odhadem -> Zmenšit; soubor se nahradí menším (stejná délka), knihovna to ví.
    kine.openSettings('clips');
    await sleep(700);
    const cw = kine.settingsWindow;
    if (cw && !cw.isDestroyed()) {
      const bigFile = join((kine as any).settings.clipsDir(), 'E2E big clip.mp4');
      try {
        await runFfmpeg(
          ['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=5,noise=alls=6:allf=t', '-f', 'lavfi', '-i', 'sine=f=440:d=5', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '20M', '-minrate', '20M', '-maxrate', '20M', '-bufsize', '40M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', bigFile],
          180000
        );
        const info = await probe(bigFile);
        const before = statSync(bigFile).size;
        (kine as any).library.add({ id: 'e2e-big', file: bigFile, thumb: null, title: 'E2E big clip', game: null, createdAt: new Date().toISOString(), durationSeconds: info.durationSeconds ?? 5, sizeBytes: before, width: 1920, height: 1080, sessionId: 'e2e-compress', upload: null });
        // Hra by zmenšování pozdržela - tady se s žádnou nepočítá.
        const games = (kine as any).games;
        const realCurrent = games?.current;
        if (games) games.current = () => null;
        await sleep(800);
        const pill = await cw.webContents.executeJavaScript(`(() => { const p = document.querySelector('.storage-pill'); const worth = !!p && p.classList.contains('worth'); if (p) p.click(); return { found: !!p, worth }; })()`);
        await sleep(500);
        const panelInfo = await cw.webContents.executeJavaScript(`(() => ({ levels: document.querySelectorAll('.compress-panel .compress-level').length, savings: [...document.querySelectorAll('.compress-panel .compress-level-saving')].map((x) => x.textContent), start: !!document.querySelector('.compress-panel .compress-start') }))()`);
        await shot(cw, 'settings-clips-compress');
        await cw.webContents.executeJavaScript(`(() => { const b = document.querySelector('.compress-panel .compress-start'); if (b) b.click(); return !!b; })()`);
        let finished: any = null;
        let sawRunning = false;
        for (let i = 0; i < 360 && !finished; i++) {
          await sleep(500);
          const c = (kine as any).compressor.current();
          if (c?.running) sawRunning = true;
          if (c && !c.running && c.finishedAt) finished = c;
          if (i === 2) await shot(cw, 'settings-clips-compressing');
        }
        if (games) games.current = realCurrent;
        await sleep(700);
        const after = kine.library.get('e2e-big');
        const afterInfo = existsSync(bigFile) ? await probe(bigFile) : null;
        // Okno se o dokončení dozví zprávou a překreslí se - chvilku to trvá (pevná pauza občas nestačila).
        let doneUi = false;
        for (let i = 0; i < 12 && !doneUi; i++) {
          doneUi = await cw.webContents.executeJavaScript(`!!document.querySelector('.storage-pill.done')`);
          if (!doneUi) await sleep(250);
        }
        await shot(cw, 'settings-clips-compressed');
        const leftovers = readdirSync((kine as any).settings.clipsDir()).filter((n) => /kine-small|kine-orig/.test(n));
        result.compress = { pill, panelInfo, sawRunning, finished, before, after: after?.sizeBytes, level: after?.compressed?.level, original: after?.compressed?.originalBytes, duration: afterInfo?.durationSeconds, doneUi, leftovers };
        result.compressOk =
          pill.found && pill.worth === false && panelInfo.levels === 3 && panelInfo.start && sawRunning && !!finished && finished.done === 1 && finished.skipped === 0 &&
          !!after && after.compressed?.level === 'medium' && after.compressed.originalBytes === before && after.sizeBytes < before * 0.7 && statSync(bigFile).size === after.sizeBytes &&
          !!afterInfo && Math.abs((afterInfo.durationSeconds ?? 0) - 5) < 0.3 && doneUi && leftovers.length === 0;
        await cw.webContents.executeJavaScript(`(() => { const p = document.querySelector('.storage-pill.done'); if (p) p.click(); return true; })()`);
        await sleep(300);
      } catch (e) {
        result.compress = { error: (e as Error).message };
      } finally {
        (kine as any).library.purge('e2e-big');
        rmSync(bigFile, { force: true });
      }
    }

    // Kamera v klipech (0.10.9, falešná kamera Chromia při KINE_TEST_FAKE_AUDIO): zapnutí rozjede snímání znovu
    // a kamera je v klipu vpravo dole (velká, obdélník); přesun do levého horního rohu klikem v nastavení se
    // projeví za běhu - bez nového startu snímání - a další klip ji má vlevo nahoře. Kamera se v klipu hýbe
    // (falešná kamera je animovaná), rozměry klipu jsou rozměry obrazovky. Vypnutí = snímání zase bez kamery.
    if (process.env.KINE_TEST_FAKE_AUDIO) {
      const camStatus = () => (kine as any).status().clipCamera;
      try {
        kine.settings.update({ clipCamera: true, clipCameraPosition: 'bottom-right', clipCameraSize: 'large', clipCameraShape: 'rect', clipCameraMirror: false });
        let camOn = false;
        for (let i = 0; i < 80 && !camOn; i++) {
          await sleep(300);
          camOn = kine.capture.state === 'on' && camStatus()?.state === 'on';
        }
        await sleep(waitMs);
        const clipA = await kine.onClipHotkey();
        kine.openSettings('settings:camera');
        await sleep(900);
        const sw = kine.settingsWindow;
        const ui =
          sw && !sw.isDestroyed()
            ? await sw.webContents.executeJavaScript(
                `(() => ({ panel: !!document.querySelector('.camera-panel'), preview: !!document.querySelector('.clip-camera-preview .live-preview-cam'), ok: !!document.querySelector('.clip-camera-state.ok'), corners: document.querySelectorAll('.camera-panel .corner-picker .corner').length, device: !!document.querySelector('.clip-camera-device'), active: (document.querySelector('.section-chip.active') || {}).dataset?.section, video: !!document.querySelector('.clip-camera-preview video') }))()`
              )
            : null;
        await shot(sw, 'settings-camera');
        const session = (kine as any).capture.captureSession();
        const moved = sw && !sw.isDestroyed() ? await sw.webContents.executeJavaScript(`(() => { const c = document.querySelector('.camera-panel .corner.top-left'); if (c) c.click(); return !!c; })()`) : false;
        await sleep(clipSeconds * 1000 + 4500);
        const sameSession = (kine as any).capture.captureSession() === session && kine.capture.state === 'on' && kine.settings.get().clipCameraPosition === 'top-left';
        const clipB = await kine.onClipHotkey();
        const lum = (f: Buffer, x0: number, y0: number, x1: number, y1: number) => {
          let sum = 0;
          let n = 0;
          for (let y = y0; y < y1; y++)
            for (let x = x0; x < x1; x++) {
              const i = (y * 64 + x) * 3;
              sum += 0.2126 * f[i] + 0.7152 * f[i + 1] + 0.0722 * f[i + 2];
              n += 1;
            }
          return n ? sum / n : 0;
        };
        // Pohyb v oblasti kamery: průměrný rozdíl pixelů mezi po sobě jdoucími snímky.
        const motion = (frames: Buffer[], x0: number, y0: number, x1: number, y1: number) => {
          let best = 0;
          for (let k = 1; k < frames.length; k++) {
            let sum = 0;
            let n = 0;
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const i = (y * 64 + x) * 3;
                for (let c = 0; c < 3; c++) sum += Math.abs(frames[k][i + c] - frames[k - 1][i + c]);
                n += 3;
              }
            best = Math.max(best, n ? sum / n : 0);
          }
          return Math.round(best * 10) / 10;
        };
        // 64x36: velká kamera = 21x12 px, okraj 1 px (shared/liveLayout) - vpravo dole x 42-63 / y 23-35, vlevo nahoře x 1-22 / y 1-13.
        const BR = [44, 24, 62, 34] as const;
        const TL = [3, 2, 20, 12] as const;
        const framesA = clipA ? await rawFrames(clipA.file, 64, 36, 2) : [];
        const framesB = clipB ? await rawFrames(clipB.file, 64, 36, 2) : [];
        const camA = framesA.filter((f) => Math.abs(lum(f, ...BR) - lum(f, ...TL)) > 20).length;
        const camB = framesB.filter((f) => Math.abs(lum(f, ...TL) - lum(f, ...BR)) > 20).length;
        const infoA = clipA ? await probe(clipA.file).catch(() => null) : null;
        const infoB = clipB ? await probe(clipB.file).catch(() => null) : null;
        if (framesB[1]) {
          // Jeden snímek klipu jako obrázek (kontrola očima).
          const rgba = Buffer.alloc(64 * 36 * 4);
          for (let i = 0; i < 64 * 36; i++) {
            rgba[i * 4] = framesB[1][i * 3 + 2];
            rgba[i * 4 + 1] = framesB[1][i * 3 + 1];
            rgba[i * 4 + 2] = framesB[1][i * 3];
            rgba[i * 4 + 3] = 255;
          }
          writeFileSync(join(outDir, 'clip-camera-frame.png'), nativeImage.createFromBitmap(rgba, { width: 64, height: 36 }).resize({ width: 640, height: 360, quality: 'good' }).toPNG());
        }
        const motionB = motion(framesB, ...TL);
        const before = camStatus();
        kine.settings.update({ clipCamera: false });
        let off = false;
        for (let i = 0; i < 80 && !off; i++) {
          await sleep(300);
          off = kine.capture.state === 'on' && camStatus() === null && (kine as any).capture.captureSession() !== session;
        }
        result.clipCamera = {
          camOn, ui, moved, sameSession, status: before, framesA: framesA.length, framesB: framesB.length, camA, camB, motionB,
          sizeA: infoA ? `${infoA.width}x${infoA.height}` : null, sizeB: infoB ? `${infoB.width}x${infoB.height}` : null, durationB: infoB?.durationSeconds, off,
        };
        result.clipCameraOk =
          camOn && !!ui && ui.panel && ui.preview && ui.ok && ui.corners === 4 && ui.device && ui.active === 'camera' && moved && sameSession &&
          !!clipA && !!clipB && camA >= 2 && camB >= 2 && motionB > 1 && !!infoB && infoB.width === 1280 && infoB.height === 800 && off;
      } catch (e) {
        result.clipCamera = { error: (e as Error).stack ?? String(e) };
        kine.settings.update({ clipCamera: false });
        for (let i = 0; i < 60; i++) {
          await sleep(300);
          if (kine.capture.state === 'on' && camStatus() === null) break;
        }
      }

      // Kamera zvlášť (0.12.0): kamera jde do vlastního souboru "<klip>.camera.webm" vedle klipu; samotný klip ji
      // v obraze nemá. Kopie k nahrání (bakedFileFor) ji má vpravo dole (33 % šířky, obdélník); po přesunu
      // v přehrávači (setClipCameraLayout -> vlevo nahoře) má nová kopie kameru vlevo nahoře. Úprava (nový klip)
      // kameru zapeče a nový klip už ji zvlášť nemá. Přehrávač ukazuje kameru jako .player-cam a tažením
      // se poloha uloží ke klipu. Koš: soubor kamery jde do koše s klipem a zpátky.
      try {
        kine.settings.update({ clipCamera: true, clipCameraSeparate: true, clipCameraPosition: 'bottom-right', clipCameraScale: 0.33, clipCameraShape: 'rect', clipCameraMirror: false, clipCameraX: null, clipCameraY: null });
        let camOn = false;
        for (let i = 0; i < 80 && !camOn; i++) {
          await sleep(300);
          camOn = kine.capture.state === 'on' && camStatus()?.state === 'on';
        }
        await sleep(waitMs);
        const clipC = await kine.onClipHotkey();
        const cam = clipC?.camera ?? null;
        const camFile = !!cam && existsSync(cam.file) && /\.camera\.(webm|mp4)$/.test(cam.file);
        const camInfo = cam ? await probe(cam.file).catch(() => null) : null;
        // Rozdíl dvou videí v oblasti (průměr přes snímky i pixely): kamera v obraze = velký rozdíl.
        const regionDiff = (a: Buffer[], b: Buffer[], x0: number, y0: number, x1: number, y1: number) => {
          const n = Math.min(a.length, b.length);
          if (n === 0) return 0;
          let sum = 0;
          let count = 0;
          for (let k = 0; k < n; k++)
            for (let y = y0; y < y1; y++)
              for (let x = x0; x < x1; x++) {
                const i = (y * 64 + x) * 3;
                for (let c = 0; c < 3; c++) sum += Math.abs(a[k][i + c] - b[k][i + c]);
                count += 3;
              }
          return Math.round((sum / count) * 10) / 10;
        };
        const BR2 = [44, 24, 62, 34] as const;
        const TL2 = [3, 2, 20, 12] as const;
        const raw = clipC ? await rawFrames(clipC.file, 64, 36, 2) : [];
        const bakedBR = clipC ? await (kine as any).bakedFileFor(clipC) : null;
        const framesBR = bakedBR ? await rawFrames(bakedBR.file, 64, 36, 2) : [];
        const diffBR1 = regionDiff(raw, framesBR, ...BR2);
        const diffTL1 = regionDiff(raw, framesBR, ...TL2);
        // Přesun vlevo nahoru (jako tažením v přehrávači) - nová kopie k nahrání.
        const movedClip = clipC ? (kine as any).setClipCameraLayout(clipC.id, { x: 0.02, y: 0.02, w: 0.33 }) : null;
        const bakedTL = movedClip ? await (kine as any).bakedFileFor(movedClip) : null;
        const framesTL = bakedTL ? await rawFrames(bakedTL.file, 64, 36, 2) : [];
        const diffTL2 = regionDiff(raw, framesTL, ...TL2);
        const diffBR2 = regionDiff(raw, framesTL, ...BR2);
        if (framesTL[1]) {
          const rgba = Buffer.alloc(64 * 36 * 4);
          for (let i = 0; i < 64 * 36; i++) {
            rgba[i * 4] = framesTL[1][i * 3 + 2];
            rgba[i * 4 + 1] = framesTL[1][i * 3 + 1];
            rgba[i * 4 + 2] = framesTL[1][i * 3];
            rgba[i * 4 + 3] = 255;
          }
          writeFileSync(join(outDir, 'clip-camera-separate-baked.png'), nativeImage.createFromBitmap(rgba, { width: 64, height: 36 }).resize({ width: 640, height: 360, quality: 'good' }).toPNG());
        }
        // Úprava: nový klip z první části - kamera zapečená vlevo nahoře, nový klip bez kamery zvlášť.
        const edited = clipC ? await (kine as any).trimClip(clipC.id, { start: 0, end: Math.min(2, clipC.durationSeconds), mute: false, mode: 'new' }) : null;
        const framesE = edited ? await rawFrames(edited.file, 64, 36, 2) : [];
        const diffTLE = regionDiff(raw, framesE, ...TL2);
        // Přehrávač: kamera jako .player-cam na místě (vlevo nahoře), tažením o kus doprava se poloha uloží.
        kine.openSettings('clips');
        await sleep(900);
        const sw2 = kine.settingsWindow;
        let playerCam: unknown = null;
        let dragged: unknown = null;
        let opened = false;
        if (sw2 && !sw2.isDestroyed() && clipC) {
          // Filtr z dřívějšího kroku (jen bez hry) by kartu schoval - všechny hry.
          await sw2.webContents.executeJavaScript(`(() => { for (const s of document.querySelectorAll('.filters select')) { if ([...s.options].some((o) => o.value === 'all') && s.value !== 'all') { s.value = 'all'; s.dispatchEvent(new Event('change')); } } return true; })()`);
          await sleep(500);
          opened = await sw2.webContents.executeJavaScript(`(() => { const t = document.querySelector('.clips .clip[data-id="${clipC.id}"] .thumb'); if (t) t.click(); return !!t; })()`);
          let ready = false;
          for (let i = 0; i < 40 && !ready; i++) {
            await sleep(250);
            ready = await sw2.webContents.executeJavaScript(`(() => { const c = document.querySelector('.player-cam:not(.player-pip)'); const v = c && c.querySelector('video'); return !!c && !c.classList.contains('hidden') && !!v && v.readyState >= 1 && c.getBoundingClientRect().width > 10; })()`);
          }
          // Poloha vůči opravdovému obrazu (prvek videa může mít po stranách černé pruhy).
          const frameJs = `const v = document.querySelector('.player-stage .player-video'); const b = v.getBoundingClientRect(); const sc = Math.min(b.width / v.videoWidth, b.height / v.videoHeight); const fw = v.videoWidth * sc, fh = v.videoHeight * sc; const fr = { left: b.left + (b.width - fw) / 2, top: b.top + (b.height - fh) / 2, width: fw, height: fh };`;
          playerCam = await sw2.webContents.executeJavaScript(
            `(() => { const st = document.querySelector('.player-stage'); const c = st && st.querySelector('.player-cam:not(.player-pip)'); if (!c || !st.querySelector('.player-video')) return null; ${frameJs} const cr = c.getBoundingClientRect(); return { ready: ${ready}, w: Math.round(cr.width), h: Math.round(cr.height), relX: Math.round(((cr.left - fr.left) / fr.width) * 100) / 100, relY: Math.round(((cr.top - fr.top) / fr.height) * 100) / 100, relW: Math.round((cr.width / fr.width) * 100) / 100, handle: !!c.querySelector('.player-cam-handle'), camSrc: /\\.camera\\.(webm|mp4)/.test(c.querySelector('video').currentSrc || '') }; })()`
          );
          await shot(sw2, 'player-camera-separate');
          // Tažení o 40 % šířky obrazu doprava (události ukazatele na rámečku kamery).
          dragged = await sw2.webContents.executeJavaScript(
            `(() => { const c = document.querySelector('.player-cam:not(.player-pip)'); if (!c || !document.querySelector('.player-stage .player-video')) return null; ${frameJs} const cr = c.getBoundingClientRect(); const x0 = cr.left + cr.width / 2, y0 = cr.top + cr.height / 2; const dx = fr.width * 0.4; const ev = (type, x, y, target) => (target || window).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: 1 })); ev('pointerdown', x0, y0, c); ev('pointermove', x0 + dx / 2, y0); ev('pointermove', x0 + dx, y0); ev('pointerup', x0 + dx, y0); return { dx: Math.round(dx) }; })()`
          );
          await sleep(900);
          await sw2.webContents.executeJavaScript(`(() => { const b = document.querySelector('.player-close'); if (b) b.click(); return !!b; })()`);
          await sleep(300);
        }
        const afterDrag = clipC ? kine.library.get(clipC.id)?.camera ?? null : null;
        // Koš a zpět: soubor kamery putuje s klipem.
        let trashOk = false;
        if (clipC) {
          (kine as any).library.remove(clipC.id);
          const inTrash = kine.library.get(clipC.id);
          const camTrashed = !!inTrash?.camera && inTrash.camera.file.includes('.trash') && existsSync(inTrash.camera.file) && !existsSync(cam!.file);
          const restored = (kine as any).library.restore(clipC.id);
          trashOk = camTrashed && !!restored?.camera && !restored.camera.file.includes('.trash') && existsSync(restored.camera.file);
        }
        const before2 = camStatus();
        const session2 = (kine as any).capture.captureSession();
        kine.settings.update({ clipCamera: false, clipCameraSeparate: false });
        let off2 = false;
        for (let i = 0; i < 80 && !off2; i++) {
          await sleep(300);
          off2 = kine.capture.state === 'on' && camStatus() === null && (kine as any).capture.captureSession() !== session2;
        }
        result.clipCameraSeparate = {
          camOn, status: before2, clip: !!clipC, camera: cam ? { ...cam, file: basename(cam.file) } : null, camFile, camInfo: camInfo ? { duration: camInfo.durationSeconds, size: `${camInfo.width}x${camInfo.height}`, audio: camInfo.hasAudio } : null,
          raw: raw.length, diffBR1, diffTL1, diffTL2, diffBR2, moved: movedClip?.camera ? { x: movedClip.camera.x, y: movedClip.camera.y } : null,
          edited: edited ? { camera: edited.camera ?? null, duration: edited.durationSeconds } : null, diffTLE, opened, playerCam, dragged, afterDrag: afterDrag ? { x: afterDrag.x, y: afterDrag.y, w: afterDrag.w } : null, trashOk, off2,
        };
        const pc = playerCam as { ready: boolean; relX: number; relY: number; relW: number; handle: boolean; camSrc: boolean } | null;
        result.clipCameraSeparateOk =
          camOn && !!clipC && !!cam && camFile && !!camInfo && (camInfo.durationSeconds ?? 0) > 1 && camInfo.hasAudio === false && raw.length >= 2 &&
          diffBR1 > 12 && diffTL1 < 6 && diffTL2 > 12 && diffBR2 < 6 && !!edited && !edited.camera && diffTLE > 12 &&
          !!pc && pc.ready && pc.camSrc && pc.handle && pc.relX < 0.08 && pc.relY < 0.08 && pc.relW > 0.28 && pc.relW < 0.38 &&
          !!afterDrag && afterDrag.x > 0.36 && afterDrag.x < 0.48 && Math.abs(afterDrag.y - 0.02) < 0.03 && trashOk && off2;
      } catch (e) {
        result.clipCameraSeparate = { error: (e as Error).stack ?? String(e) };
        kine.settings.update({ clipCamera: false, clipCameraSeparate: false });
        for (let i = 0; i < 60; i++) {
          await sleep(300);
          if (kine.capture.state === 'on' && camStatus() === null) break;
        }
      }
    }

    // 0.21.0 - Kine AI s napodobeným serverem (skutečný ve zkoušce není): kartička souhlasu v Účtu
    // (věk -> sdílení -> připraveno), AI sestřih přes Kine AI - appka vytáhne z klipů snímky a pošle je
    // s přepisem, plán přijde zpátky a jde vyrenderovat - a po hodnocení odejde vzorek (jen se sdílením).
    try {
      const k = kine as any;
      const real = { current: k.auth.current, aiState: k.kineApi.aiState, aiConsent: k.kineApi.aiConsent, aiDeleteData: k.kineApi.aiDeleteData, aiEdit: k.kineApi.aiEdit, aiSample: k.kineApi.aiSample, aiDraw: k.kineApi.aiDraw };
      // 0.26.0: hudba (údery každých 0,5 s = 120 BPM) a obrázek, který "dokreslí" napodobená AI.
      const musicFile = join(outDir, 'e2e-hudba.m4a');
      await runFfmpeg(['-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*80*t)*exp(-25*mod(t\\,0.5))+0.15*sin(2*PI*440*t)':s=44100:d=30", '-c:a', 'aac', musicFile], 60000);
      const drawnPng = join(outDir, 'e2e-dokresleno.png');
      await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=yellow:s=640x360:d=1', '-frames:v', '1', drawnPng], 30000);
      k.testMusicPath = musicFile;
      const drawCalls: { prompt: string; jpeg: number; language: string }[] = [];
      k.kineApi.aiDraw = async (body: any) => {
        drawCalls.push({ prompt: String(body?.prompt ?? ''), jpeg: String(body?.jpeg ?? '').length, language: String(body?.language ?? '') });
        return { image: readFileSync(drawnPng).toString('base64'), mime: 'image/png' };
      };
      const fake = { adult: false, share: false };
      const stateOf = () => ({ adult: fake.adult, share: fake.share, plus: false, kineAi: { configured: true, allowed: fake.adult && fake.share, reason: !fake.adult ? 'adult' : !fake.share ? 'consent' : 'ok', limit: 5, used: 1 } });
      let edit: any = null;
      let sample: any = null;
      k.auth.current = () => ({ id: 'e2e-user', username: 'e2e', usernameChosen: true, plan: 'free' });
      k.kineApi.aiState = async () => stateOf();
      k.kineApi.aiConsent = async (patch: { adult?: boolean; share?: boolean }) => {
        if (typeof patch.adult === 'boolean') fake.adult = patch.adult;
        if (typeof patch.share === 'boolean') fake.share = patch.share;
        if (!fake.adult) fake.share = false;
        return stateOf();
      };
      k.kineApi.aiDeleteData = async () => {
        fake.share = false;
        return { ...stateOf(), deleted: 2 };
      };
      // 0.26.1: první pokus "nestihla včas" - appka to zkusí znovu sama, s polovinou snímků.
      let editCalls = 0;
      const editFrames: number[] = [];
      k.kineApi.aiEdit = async (body: any) => {
        editCalls++;
        editFrames.push(body.clips.reduce((n: number, c: any) => n + (c.frames?.length ?? 0), 0));
        if (editCalls === 1) {
          edit = body;
          throw new KineApiError('AI nestihla odpovědět včas.', 502, false, 'ai-timeout');
        }
        // Efekty (0.25.0): první střih zrychlený, černobílý, se zábleskem a nápisem; druhý s pomalým najetím.
        // 0.26.0: zvuky, efekty ve scéně a zastavený snímek s dokreslením.
        return {
          plan: {
            title: 'AI edit kine',
            description: 'popis',
            hashtags: ['kine'],
            cuts: body.clips.slice(0, 2).map((c: any, i: number) => ({
              clip: c.id,
              start: 0.5,
              end: 3,
              note: 'e2e',
              ...(i === 0
                ? { speed: 2, filter: 'bw', text: 'E2E', transition: 'flash', sfx: 'whoosh', textStyle: 'impact', hits: [{ at: 0.4, kind: 'slam' }, { at: 0.9, kind: 'rgb' }], blur: true, scene: [{ kind: 'ring', x: 0.4, y: 0.5, size: 0.2, at: 0.5, dur: 1 }] }
                : { zoom: 1.3, push: true, sfx: 'boom', sfxAt: 1, transition: 'dissolve', card: { text: 'O chvili pozdeji', dur: 1 }, freeze: { at: 1, dur: 1, draw: 'obri korunu' }, bars: true, detail: { x: 0.5, y: 0.5, w: 0.3, at: 1.5, dur: 0.8 }, scene: [{ kind: 'emoji', emoji: '🔥', x: 0.5, y: 0.3, size: 0.15, at: 0.2, dur: 1 }, { kind: 'lines', at: 1.2, dur: 0.8 }] }),
            })),
          },
          limit: 5,
          used: 2,
        };
      };
      k.kineApi.aiSample = async (body: any) => {
        sample = body;
        return { id: 'vzorek-e2e', uploads: { video: null, frames: null } };
      };
      const restore = () => {
        k.auth.current = real.current;
        k.testMusicPath = null;
        Object.assign(k.kineApi, { aiState: real.aiState, aiConsent: real.aiConsent, aiDeleteData: real.aiDeleteData, aiEdit: real.aiEdit, aiSample: real.aiSample, aiDraw: real.aiDraw });
      };
      try {
        kine.openSettings('account');
        await sleep(600);
        const kw = kine.settingsWindow!;
        // Nové načtení okna: kartička si stav zjistí znovu (teď už od napodobeného serveru).
        kw.webContents.reload();
        await sleep(2500);
        kine.openSettings('account');
        await sleep(1200);
        const js = (code: string) => kw.webContents.executeJavaScript(code);
        const box = () => js(`(() => { const b = document.querySelector('.kine-ai-panel'); const a = b?.querySelector('.kine-ai-adult'); const s = b?.querySelector('.kine-ai-share'); return { adult: a ? a.checked : null, share: s ? s.checked : null, shareDisabled: s ? s.disabled : null, status: b?.querySelector('.kine-ai-status')?.textContent ?? '', note: b?.querySelector('.kine-ai-note')?.textContent ?? '', privacy: !!b?.querySelector('.kine-ai-privacy'), del: !!b?.querySelector('.kine-ai-delete') }; })()`);
        const b0 = await box();
        await js(`document.querySelector('.kine-ai-panel .kine-ai-adult').click()`);
        await sleep(600);
        const b1 = await box();
        await js(`document.querySelector('.kine-ai-panel .kine-ai-share').click()`);
        await sleep(600);
        const b2 = await box();
        await shot(kw, 'settings-account-kine-ai-on');
        // AI sestřih přes Kine AI ze dvou čerstvých klipů (jsou nahoře v mřížce a jistě mají soubor).
        const freshA: any = await kine.onClipHotkey();
        await sleep(2500);
        const freshB: any = await kine.onClipHotkey();
        kine.openSettings('clips');
        await sleep(1200);
        const before = new Set(kine.library.list().map((c) => c.id));
        await js(`(() => { for (const s of document.querySelectorAll('.filters select')) { if ([...s.options].some((o) => o.value === 'all') && s.value !== 'all') { s.value = 'all'; s.dispatchEvent(new Event('change')); } } return true; })()`);
        await sleep(500);
        // Po jednom a s pauzou: každý výběr mřížku překreslí (druhé tlačítko by mezitím bylo jiný prvek).
        let picked = 0;
        for (const id of [freshA?.id, freshB?.id]) {
          if (await js(`(() => { const p = document.querySelector('.clips .clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`)) picked += 1;
          await sleep(300);
        }
        await sleep(500);
        await js(`(() => { const b = document.querySelector('.selection-bar .sel-ai-more'); if (b) b.click(); return !!b; })()`);
        await sleep(900);
        const offered = await js(`(() => { const s = document.querySelector('.ai-dialog .ai-provider'); const o = s && s.querySelector('option[value="kine"]'); if (!o || o.disabled) return { ok: false, text: o ? o.textContent : null }; s.value = 'kine'; s.dispatchEvent(new Event('change')); return { ok: true, text: o.textContent }; })()`);
        await sleep(900);
        // Styl jedním klikem (Profi edit) - odejde na server s požadavkem.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-style[data-style="pro"]'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        // Hudba z vlastního souboru (napodobený výběr souboru).
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-music-add'); if (b) b.click(); return !!b; })()`);
        let musicPicked: string | null = null;
        for (let i = 0; i < 30 && !musicPicked; i++) {
          await sleep(200);
          musicPicked = await js(`(() => { const n = document.querySelector('.ai-dialog .ai-music-name'); return n ? n.textContent : null; })()`);
        }
        // Knihovna hudby (0.28.0): vybraná písnička se zapamatuje; po odebrání jde vrátit jedním výběrem.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-music-remove'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        const libOptions = await js(`(() => { const s = document.querySelector('.ai-dialog .ai-music-library'); if (!s) return -1; const n = s.options.length; s.value = '0'; s.dispatchEvent(new Event('change')); return n; })()`);
        await sleep(300);
        const libBack = await js(`(() => { const n = document.querySelector('.ai-dialog .ai-music-name'); return n ? n.textContent : null; })()`);
        result.musicLibraryOk = !!musicPicked && libOptions === 3 && libBack === musicPicked && kine.settings.get().aiMusicLibrary.length === 1;
        if (!result.musicLibraryOk) log(`knihovna hudby: picked=${musicPicked} options=${libOptions} back=${libBack} saved=${kine.settings.get().aiMusicLibrary.length}`);
        const ready = await js(`(() => ({ box: !!document.querySelector('.ai-dialog .ai-kine .kine-ai-box'), go: !!document.querySelector('.ai-dialog .ai-go:not(:disabled)'), privacy: document.querySelector('.ai-dialog .ai-privacy')?.textContent ?? '', badge: document.querySelector('.ai-dialog .ai-plan-badge')?.textContent ?? '', style: document.querySelector('.ai-dialog .ai-style.active')?.getAttribute('data-style') ?? '', prompt: !!document.querySelector('.ai-dialog .ai-prompt .ai-instructions'), about: !!document.querySelector('.ai-dialog details.ai-about .ai-privacy') }))()`);
        await shot(kw, 'settings-ai-kine');
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-go'); if (b) b.click(); return !!b; })()`);
        let planned: any = null;
        for (let i = 0; i < 160 && !planned; i++) {
          await sleep(500);
          // Bez modelu řeči se appka zeptá - pokračovat bez něj.
          await js(`(() => { const b = document.querySelector('.ai-dialog .ai-skip'); if (b) b.click(); return !!b; })()`);
          const p = await js(`(() => { const d = document.querySelector('.ai-dialog'); const cuts = d ? d.querySelectorAll('.ai-cut').length : 0; return cuts > 0 ? { cuts, title: d.querySelector('.ai-title')?.value ?? '', text: d.textContent ?? '', fx: d.querySelectorAll('.ai-cut-fx.has').length, times: [...d.querySelectorAll('.ai-cut')].map((c) => [Number(c.querySelector('.ai-start').value), Number(c.querySelector('.ai-end').value)]), music: d.querySelector('.ai-music-name')?.textContent ?? '', bpm: d.querySelector('.ai-music-bpm')?.textContent ?? '' } : (d?.querySelector('.ai-error')?.textContent ? { error: d.querySelector('.ai-error').textContent } : null); })()`);
          if (p) planned = p;
        }
        // Editor efektů prvního střihu: hodnoty od AI jdou přepnout.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-cut-fx'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        const fxEdit = await js(`(() => { const e = document.querySelector('.ai-dialog .ai-fx-edit'); return e ? { speed: e.querySelector('.ai-fx-speed')?.value ?? '', filter: e.querySelector('.ai-fx-filter')?.value ?? '', transition: e.querySelector('.ai-fx-transition')?.value ?? '', text: e.querySelector('.ai-fx-text')?.value ?? '', sfx: e.querySelector('.ai-fx-sfx')?.value ?? '', scene: e.querySelectorAll('.ai-scene-row').length, sceneKind: e.querySelector('.ai-scene-kind')?.value ?? '' } : null; })()`);
        // Efekt ve scéně umístit kliknutím do náhledu (terčík -> klik do levé horní čtvrtiny).
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-fx-edit .ai-scene-place'); if (b) b.click(); return !!b; })()`);
        await sleep(900);
        const placed = await js(`(() => { const st = document.querySelector('.ai-dialog .ai-preview-stage'); if (!st || !st.classList.contains('placing')) return { armed: false }; const r = st.getBoundingClientRect(); st.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.25, clientY: r.top + r.height * 0.25 })); return { armed: true }; })()`);
        await sleep(700);
        placed.preview = await js(`document.querySelectorAll('.ai-dialog .ai-preview-scene .ai-scene-img').length`);
        await shot(kw, 'settings-ai-kine-fx');
        const frames: any[] = edit ? edit.clips.flatMap((c: any) => c.frames ?? []) : [];
        const sent = edit ? { clips: edit.clips.length, frames: frames.length, jpegs: frames.every((f) => typeof f.jpeg === 'string' && f.jpeg.startsWith('/9j/') && f.jpeg.length > 500), times: frames.every((f) => typeof f.t === 'number'), language: edit.language, target: edit.targetSeconds, bytes: JSON.stringify(edit).length } : null;
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-render'); if (b) b.click(); return !!b; })()`);
        // 0.27.0: výroba videa na pozadí - okno se schová, v rohu je pilulka, klik ho vrátí.
        await sleep(300);
        const bgClicked = await js(`(() => { const b = document.querySelector('.ai-dialog .ai-background'); if (b) b.click(); return !!b; })()`);
        await sleep(400);
        const bg = await js(`(() => { const p = document.querySelector('.ai-bg-pill'); const o = document.querySelector('.ai-overlay'); return { pill: !!p, hidden: !!o && getComputedStyle(o).display === 'none', text: p?.textContent ?? '' }; })()`);
        await js(`(() => { const p = document.querySelector('.ai-bg-pill'); if (p) p.click(); return !!p; })()`);
        await sleep(300);
        const bgBack = await js(`(() => { const o = document.querySelector('.ai-overlay'); return !document.querySelector('.ai-bg-pill') && !!o && getComputedStyle(o).display !== 'none'; })()`);
        let made: any = null;
        for (let i = 0; i < 160 && !made; i++) {
          await sleep(500);
          made = kine.library.list().find((c) => !before.has(c.id) && /AI edit kine/.test(c.title));
        }
        await sleep(700);
        const rated = await js(`(() => { const f = document.querySelector('.ai-dialog .ai-feedback'); const down = f && f.querySelector('.ai-rate-down'); if (!down) return { feedback: !!f }; down.click(); const reason = document.querySelector('.ai-dialog .ai-reason'); if (reason) reason.click(); const out = { feedback: true, reasons: document.querySelectorAll('.ai-dialog .ai-reason').length, active: document.querySelectorAll('.ai-dialog .ai-reason.active').length }; return out; })()`);
        await shot(kw, 'settings-ai-kine-done');
        await js(`(() => { const b = [...document.querySelectorAll('.ai-dialog .ai-actions button')][0]; if (b) b.click(); return !!b; })()`);
        for (let i = 0; i < 120 && !sample; i++) await sleep(500);
        // Hotový AI sestřih jde otevřít znovu z přehrávače (plán i s efekty je uložený u videa).
        const madeNow: any = made ? kine.library.get(made.id) : null;
        const madeInfo = made ? await probe(made.file).catch(() => null) : null;
        let reopened: any = null;
        if (made) {
          await sleep(600);
          await js(`(() => { const c = document.querySelector('.clips .clip[data-id="${made.id}"] .thumb'); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } return !!c; })()`);
          await sleep(900);
          const button = await js(`(() => { const b = document.querySelector('.player-head .player-ai-project:not(.hidden)'); if (b) b.click(); return !!b; })()`);
          for (let i = 0; i < 20 && !reopened?.cuts; i++) {
            await sleep(300);
            reopened = await js(`(() => { const d = document.querySelector('.ai-dialog'); return d ? { cuts: d.querySelectorAll('.ai-cut').length, fx: d.querySelectorAll('.ai-cut-fx.has').length, redo: !!d.querySelector('.ai-redo-note'), title: d.querySelector('.ai-title')?.value ?? '' } : null; })()`);
          }
          reopened = { button, ...(reopened ?? {}) };
          await shot(kw, 'settings-ai-reopen');
          await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await sleep(500);
          reopened.closed = await js(`!document.querySelector('.ai-dialog')`);
        }
        // Okno zavřené bez videa: výběr klipů se zruší (dřív zůstával).
        await js(`(() => { const p = document.querySelector('.clips .clip[data-id="${freshA?.id}"] .pick'); if (p) p.click(); return !!p; })()`);
        await sleep(400);
        const selBefore = await js(`document.querySelectorAll('.clip.selected').length`);
        await js(`(() => { const b = document.querySelector('.selection-bar .sel-ai-more'); if (b) b.click(); return !!b; })()`);
        await sleep(700);
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(500);
        const selAfter = await js(`document.querySelectorAll('.clip.selected').length + (document.querySelector('.selection-bar .sel-ai') ? 100 : 0)`);
        // Smazání sdílených dat v Účtu: sdílení se vypne a appka řekne, kolik vzorků zmizelo.
        kine.openSettings('account');
        await sleep(900);
        await js(`(() => { const b = document.querySelector('.kine-ai-panel .kine-ai-delete'); if (b) b.click(); return !!b; })()`);
        await sleep(300);
        await js(`(() => { const b = document.querySelector('.kine-ai-panel .kine-ai-delete-yes'); if (b) b.click(); return !!b; })()`);
        await sleep(700);
        const b3 = await box();
        result.kineAi = {
          b0, b1, b2, b3, picked, offered, ready, planned: planned ? { cuts: planned.cuts, title: planned.title, error: planned.error, source: /picked by Kine AI/.test(planned.text ?? ''), fx: planned.fx, times: planned.times, music: planned.music, bpm: planned.bpm } : null, sent, style: edit?.style ?? null, fxEdit, musicPicked, musicSent: typeof edit?.music === 'string' ? edit.music.slice(0, 120) : null, placed, drawCalls, audio: madeInfo?.hasAudio ?? null,
          retry: { calls: editCalls, frames: editFrames },
          background: { bgClicked, bg, bgBack },
          made: made ? `${made.durationSeconds} s` : null, project: madeNow?.aiProject ? { cuts: madeNow.aiProject.plan.cuts.length, speed: madeNow.aiProject.plan.cuts[0]?.speed ?? null, planAi: !!madeNow.aiProject.planAi } : null, reopened, selBefore, selAfter, rated,
          sample: sample ? { provider: sample.provider, rating: sample.rating, reasons: sample.reasons, planAi: sample.planAi?.cuts?.length ?? null, planFinal: sample.planFinal?.cuts?.length ?? null, clips: sample.clips?.length ?? null, video: sample.video, frames: sample.frames, appVersion: sample.appVersion } : null,
        };
        result.kineAiOk =
          b0.adult === false && b0.share === false && b0.shareDisabled === true && /18/.test(b0.status) && b0.privacy && b0.del &&
          b1.adult === true && b1.shareDisabled === false && b1.share === false &&
          b2.share === true && /ready/i.test(b2.status) && /1 of 5/.test(b2.status) &&
          bgClicked && bg.pill && bg.hidden && bgBack &&
          editCalls === 2 && editFrames[1] > 0 && editFrames[1] < editFrames[0] &&
          picked === 2 && offered.ok && ready.box && ready.go && /Kine server/.test(ready.privacy) && /Free · 4\/5/.test(ready.badge) && ready.style === 'pro' && ready.prompt && ready.about && edit?.style === 'pro' &&
          !!planned && planned.cuts === 2 && /picked by Kine AI/.test(planned.text ?? '') && planned.fx === 2 &&
          !!fxEdit && fxEdit.speed === '2' && fxEdit.filter === 'bw' && fxEdit.transition === 'flash' && fxEdit.text === 'E2E' && fxEdit.sfx === 'whoosh' && fxEdit.scene === 1 && fxEdit.sceneKind === 'ring' &&
          /e2e-hudba/.test(musicPicked ?? '') && /120 BPM|119 BPM|121 BPM/.test(planned?.bpm ?? '') && /120|119|121/.test(edit?.music ?? '') && /BPM/.test(edit?.music ?? '') &&
          // Střihy na dobách: první skončí na 1 s výsledku (0,5-2,5 zrychleně), druhý (+ zastavení 1 s) na celé půlvteřině.
          !!planned?.times && Math.abs((planned.times[0][1] - planned.times[0][0]) / 2 - Math.round(((planned.times[0][1] - planned.times[0][0]) / 2) * 2) / 2) < 0.06 &&
          placed.armed && placed.preview >= 1 &&
          drawCalls.length === 1 && drawCalls[0].prompt === 'obri korunu' && drawCalls[0].jpeg > 1000 &&
          !!madeNow?.aiProject && madeNow.aiProject.plan.cuts[0]?.speed === 2 && !!madeNow.aiProject.planAi && !!madeNow.aiProject.plan.music && !madeNow.aiProject.drawFailed && made.durationSeconds > 4.4 && made.durationSeconds < 6.7 && madeInfo?.hasAudio === true && madeNow.aiProject.plan.cuts[1]?.transition === 'dissolve' && madeNow.aiProject.plan.cuts[1]?.card?.dur === 1 &&
          !!reopened && reopened.button && reopened.cuts === 2 && reopened.fx === 2 && reopened.redo && reopened.closed &&
          selBefore === 1 && selAfter === 0 &&
          !!sent && sent.clips === 2 && sent.frames >= 4 && sent.jpegs && sent.times && sent.target > 0 && sent.bytes < 3_800_000 &&
          !!made && made.durationSeconds > 3 && rated.feedback && rated.reasons === 7 && rated.active === 1 &&
          !!sample && sample.provider === 'kine' && sample.rating === -1 && sample.reasons.length === 1 && sample.planAi.cuts.length === 2 && sample.planFinal.cuts.length === 2 && sample.clips.length === 2 &&
          !!sample.video && sample.video.bytes > 1000 && !!sample.frames && sample.frames.bytes > 1000 &&
          b3.share === false && /2/.test(b3.note);
        for (const c of [made, freshA, freshB]) {
          if (!c?.id) continue;
          k.library.remove(c.id);
          k.library.purge(c.id);
        }
      } finally {
        restore();
        kine.settings.update({ aiProvider: 'local' });
        // Okno zase bez napodobeného účtu (kartička i stav se načtou znovu).
        kine.settingsWindow?.webContents.reload();
        await sleep(2500);
      }
    } catch (e) {
      result.kineAi = { error: (e as Error).stack ?? String(e) };
      result.kineAiOk = false;
    }

    // 0.23.0 - Kine AI Pro s napodobeným serverem: s Klipy Plus (a bez vlastní volby) se sama nabídne
    // Kine AI Pro, appka z klipů udělá malé kopie (MP4, 1 snímek za vteřinu, se zvukem) a pošle je
    // "zhlédnout"; z odpovědi vzniknou titulky (hráč, bez hlasů hry, verze 4) a s přáním hráče plán.
    // Došlé minuty = srozumitelná chyba.
    try {
      const k = kine as any;
      const real = { current: k.auth.current, aiState: k.kineApi.aiState, aiEdit: k.kineApi.aiEdit, aiWatch: k.kineApi.aiWatch };
      const watches: any[] = [];
      let edit: any = null;
      let failWatch = false;
      k.auth.current = () => ({ id: 'e2e-user', username: 'e2e', usernameChosen: true, plan: 'plus' });
      k.kineApi.aiState = async () => ({ adult: true, share: false, plus: true, kineAi: { configured: true, allowed: true, reason: 'ok', limit: 30, used: 1 }, pro: { configured: true, allowed: true, reason: 'ok', limitMinutes: 60, usedMinutes: 3, trial: false } });
      k.kineApi.aiWatch = async (body: any) => {
        const bytes = Buffer.from(String(body?.video ?? ''), 'base64');
        watches.push({ seconds: body.seconds, offset: body.offset, index: body.index, total: body.total, language: body.language, bytes: bytes.length, mp4: bytes.toString('latin1', 4, 8) === 'ftyp', speakers: Array.isArray(body.speakers) ? body.speakers.length : -1 });
        if (failWatch) throw new KineApiError('Kine AI Pro teď nejde použít.', 403, false, 'plus');
        return {
          watch: {
            language: 'cs',
            speakers: [{ id: 'A', kind: 'player', description: '' }, { id: 'G', kind: 'game', description: 'hlasatel' }],
            lines: [{ t0: 0.3, t1: 1.6, speaker: 'A', text: 'zkouska pro titulek' }, { t0: 1.8, t1: 2.6, speaker: 'G', text: 'hlas ze hry' }],
            sounds: [{ t0: 2, t1: 2.8, kind: 'laugh' }],
            scenes: [{ t0: 0, t1: 3, text: 'e2e highlight', interest: 3 }],
          },
          pro: { usedMinutes: 3.2, limitMinutes: 60, trial: false },
        };
      };
      k.kineApi.aiEdit = async (body: any) => {
        edit = body;
        return { plan: { title: 'AI edit pro', description: '', hashtags: [], cuts: body.clips.slice(0, 2).map((c: any) => ({ clip: c.id, start: 0.2, end: 2.5, note: 'e2e' })) }, limit: 30, used: 2 };
      };
      const restore = () => {
        k.auth.current = real.current;
        Object.assign(k.kineApi, { aiState: real.aiState, aiEdit: real.aiEdit, aiWatch: real.aiWatch });
      };
      let freshA: any = null;
      let freshB: any = null;
      try {
        kine.settings.update({ aiProvider: 'local', aiProviderChosen: false, aiInstructions: 'jen nejlepsi momenty e2e' });
        kine.openSettings('clips');
        await sleep(600);
        const kw = kine.settingsWindow!;
        kw.webContents.reload();
        await sleep(2500);
        kine.openSettings('clips');
        await sleep(1000);
        const js = (code: string) => kw.webContents.executeJavaScript(code);
        freshA = await kine.onClipHotkey();
        await sleep(2500);
        freshB = await kine.onClipHotkey();
        await sleep(1200);
        await js(`(() => { for (const s of document.querySelectorAll('.filters select')) { if ([...s.options].some((o) => o.value === 'all') && s.value !== 'all') { s.value = 'all'; s.dispatchEvent(new Event('change')); } } return true; })()`);
        await sleep(500);
        let picked = 0;
        for (const id of [freshA?.id, freshB?.id]) {
          if (await js(`(() => { const p = document.querySelector('.clips .clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`)) picked += 1;
          await sleep(300);
        }
        await sleep(400);
        // Rovnou "AI sestřih" (bez tří teček): appka zjistí, že hráč má Plus, a vybere Kine AI Pro sama.
        await js(`(() => { const b = document.querySelector('.selection-bar .sel-ai'); if (b) b.click(); return !!b; })()`);
        let planned: any = null;
        let sawWatching = false;
        for (let i = 0; i < 400 && !planned; i++) {
          await sleep(150);
          const p = await js(`(() => { const d = document.querySelector('.ai-dialog'); const work = d?.querySelector('.ai-work-text')?.textContent ?? ''; const cuts = d ? d.querySelectorAll('.ai-cut').length : 0; return { work, cuts, text: cuts > 0 ? d.textContent : '', error: d?.querySelector('.ai-error')?.textContent ?? '' }; })()`);
          if (/Kine AI Pro is watching/.test(p.work)) sawWatching = true;
          if (p.cuts > 0 || p.error) planned = p;
        }
        await shot(kw, 'settings-ai-kine-pro-plan');
        const doc = freshA?.id ? k.subs.get(freshA.id) : null;
        const after = kine.settings.get();
        // Nastavení sestřihu: vybraná Pro, přání hráče, minuty a co se posílá.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-settings'); if (b) b.click(); return !!b; })()`);
        await sleep(600);
        const opts = await js(`(() => { const d = document.querySelector('.ai-dialog'); return { provider: d?.querySelector('.ai-provider')?.value ?? '', instructions: d?.querySelector('.ai-instructions')?.value ?? null, pro: d?.querySelector('.ai-pro-status')?.textContent ?? '', what: !!d?.querySelector('.ai-pro-what'), privacy: d?.querySelector('.ai-privacy')?.textContent ?? '', go: !!d?.querySelector('.ai-go:not(:disabled)') }; })()`);
        await shot(kw, 'settings-ai-kine-pro-options');
        // Minuty na vyzkoušení došly: klip bez titulků se pošle znovu a server odmítne -> srozumitelná chyba.
        if (freshA?.id) k.subs.remove(freshA.id);
        failWatch = true;
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-go'); if (b) b.click(); return !!b; })()`);
        let failed = '';
        for (let i = 0; i < 120 && !failed; i++) {
          await sleep(250);
          failed = await js(`document.querySelector('.ai-dialog .ai-error')?.textContent ?? ''`);
        }
        await js(`(() => { const o = document.querySelector('.ai-overlay'); if (o) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !!o; })()`);
        const lines: any[] = edit ? edit.clips.flatMap((c: any) => c.lines ?? []) : [];
        const sent = edit ? { clips: edit.clips.length, frames: edit.clips.reduce((n: number, c: any) => n + (c.frames?.length ?? 0), 0), instructions: edit.instructions, scene: lines.some((l) => l.who === 'scene' && /e2e highlight/.test(l.text)), said: lines.some((l) => l.text === 'zkouska pro titulek'), game: lines.some((l) => /hlas ze hry/.test(l.text)) } : null;
        const docInfo = doc ? { engine: doc.engine, me: doc.lines.some((l: any) => l.speaker === 'me' && l.text === 'zkouska pro titulek'), said: doc.lines.some((l: any) => l.text === 'zkouska pro titulek'), game: doc.lines.some((l: any) => /hlas ze hry/.test(l.text)), scenes: doc.scenes?.length ?? 0 } : null;
        result.kinePro = { picked, sawWatching, planned: planned ? { cuts: planned.cuts, error: planned.error, source: /picked by Kine AI Pro/.test(planned.text ?? '') } : null, watches, sent, doc: docInfo, after: { provider: after.aiProvider, chosen: after.aiProviderChosen }, opts, failed };
        const okWatch = (w: any) => w && w.mp4 && w.bytes > 1000 && w.bytes < 2_800_000 && w.seconds > 1 && w.seconds <= 120 && w.offset === 0 && w.index === 1 && w.total === 1 && (w.language === null || /^[a-z]{2}$/.test(w.language));
        result.kineProOk =
          picked === 2 && sawWatching && !!planned && planned.cuts === 2 && /picked by Kine AI Pro/.test(planned.text ?? '') &&
          watches.length === 3 && okWatch(watches[0]) && okWatch(watches[1]) &&
          !!sent && sent.clips === 2 && sent.frames === 0 && sent.instructions.startsWith('jen nejlepsi momenty e2e') && sent.scene && sent.said && !sent.game &&
          !!docInfo && docInfo.engine === 4 && (docInfo.me || (!!process.env.KINE_TEST_SPEECH_MODELS && docInfo.said)) && !docInfo.game && docInfo.scenes === 1 &&
          after.aiProvider === 'kinePro' && after.aiProviderChosen === false &&
          opts.provider === 'kinePro' && opts.instructions === 'jen nejlepsi momenty e2e' && /3 of 60/.test(opts.pro) && opts.what && /Google Gemini/.test(opts.privacy) && opts.go &&
          /trial minutes are used up/i.test(failed);
      } finally {
        for (const c of [freshA, freshB]) {
          if (!c?.id) continue;
          k.library.remove(c.id);
          k.library.purge(c.id);
        }
        restore();
        kine.settings.update({ aiProvider: 'local', aiProviderChosen: false, aiInstructions: '' });
        kine.settingsWindow?.webContents.reload();
        await sleep(2500);
      }
    } catch (e) {
      result.kinePro = { error: (e as Error).stack ?? String(e) };
      result.kineProOk = false;
    }

    // 0.24.0 - vlastní AI s víc poskytovateli a víc AI najednou (napodobený server poskytovatelů na
    // 127.0.0.1): model v tomhle počítači se seznamem modelů, výběr modelu, snímky z videa; pak
    // sledování videa přes Gemini (klíč jen v paměti - zkouška), druhý názor a záloha, když hlavní
    // AI spadne; chybějící klíč = srozumitelná chyba.
    try {
      const k = kine as any;
      const calls: any[] = [];
      const fake = { failMain: false };
      const planText = (title: string, n: number) => JSON.stringify({ title, description: '', hashtags: ['kine'], cuts: Array.from({ length: n }, (_, i) => ({ clip: i + 1, start: 0.2, end: 2.4, note: title })) });
      const server = createServer((req, res) => {
        let body = '';
        req.on('data', (d) => (body += d));
        req.on('end', () => {
          const send = (status: number, v: unknown) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(v));
          };
          const url = req.url ?? '';
          if (req.method === 'GET' && url === '/v1/models') return send(200, { object: 'list', data: [{ id: 'mistni-model' }, { id: 'mistni-zaloha' }, { id: 'mistni-druhy' }, { id: 'nomic-embed-text' }] });
          if (req.method === 'GET' && url.startsWith('/models')) return send(200, { models: [{ name: 'models/gemini-test', displayName: 'Gemini test', supportedGenerationMethods: ['generateContent'] }] });
          let j: any = {};
          try {
            j = JSON.parse(body || '{}');
          } catch {
            return send(400, {});
          }
          if (url.startsWith('/models/') && url.endsWith(':generateContent')) {
            const parts = j.contents?.[0]?.parts ?? [];
            const video = parts.some((p: any) => p.inlineData?.mimeType === 'video/mp4');
            calls.push({ kind: 'watch', model: decodeURIComponent(url.slice(8).split(':')[0]), key: req.headers['x-goog-api-key'] ?? null, video });
            const text = JSON.stringify({ language: 'cs', speakers: [{ id: 'A', kind: 'player', description: '' }], lines: [{ t0: 0.3, t1: 1.6, speaker: 'A', text: 'vlastni sledovani' }], sounds: [], scenes: [{ t0: 0, t1: 3, text: 'own watch scene', interest: 3 }] });
            return send(200, { candidates: [{ content: { parts: [{ text }] } }] });
          }
          if (url === '/v1/chat/completions') {
            const content = j.messages?.[1]?.content;
            const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n') : '';
            const judge = /chief editor/.test(j.messages?.[0]?.content ?? '');
            const images = Array.isArray(content) ? content.filter((p: any) => p.type === 'image_url').length : 0;
            calls.push({ kind: judge ? 'judge' : 'plan', model: j.model, images, auth: req.headers.authorization ?? null, wishes: /creator's wishes/.test(text), scene: /own watch scene/.test(text) });
            if (fake.failMain && j.model === 'mistni-model') return send(500, { error: 'overloaded' });
            const clipsCount = (text.match(/### Clip \d+/g) ?? []).length || 1;
            const answer = judge ? planText('Rozhodnuty plan', 2) : planText(`Plan ${j.model}`, Math.min(2, clipsCount));
            return send(200, { choices: [{ message: { role: 'assistant', content: answer } }] });
          }
          send(404, {});
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      const base = `http://127.0.0.1:${(server.address() as any).port}`;
      process.env.KINE_TEST_AI_BASE = base;
      let freshA: any = null;
      let freshB: any = null;
      let step = 'start';
      try {
        kine.settings.update({ aiProvider: 'own', aiProviderChosen: true, aiOwnProvider: 'local', aiOwnUrl: `${base}/v1`, aiOwnModel: '', aiOwnFrames: true, aiOwnWatch: null, aiOwnSecond: null, aiOwnFallback: null, aiInstructions: 'hlavne akce' });
        kine.openSettings('clips');
        await sleep(600);
        const kw = kine.settingsWindow!;
        const js = (code: string) => kw.webContents.executeJavaScript(code);
        freshA = await kine.onClipHotkey();
        await sleep(2500);
        freshB = await kine.onClipHotkey();
        await sleep(1200);
        await js(`(() => { for (const s of document.querySelectorAll('.filters select')) { if ([...s.options].some((o) => o.value === 'all') && s.value !== 'all') { s.value = 'all'; s.dispatchEvent(new Event('change')); } } return true; })()`);
        await sleep(500);
        let picked = 0;
        for (const id of [freshA?.id, freshB?.id]) {
          if (await js(`(() => { const p = document.querySelector('.clips .clip[data-id="${id}"] .pick'); if (p) p.click(); return !!p; })()`)) picked += 1;
          await sleep(300);
        }
        await sleep(400);
        await js(`(() => { const b = document.querySelector('.selection-bar .sel-ai-more'); if (b) b.click(); return !!b; })()`);
        // Seznam modelů z místního serveru se načte sám (klíč nechce).
        let listed: any = null;
        for (let i = 0; i < 40 && !listed; i++) {
          await sleep(250);
          listed = await js(`(() => { const r = document.querySelectorAll('.ai-dialog .ai-ref')[0]; const n = r ? r.querySelectorAll('datalist option').length : 0; return n > 0 ? { provider: document.querySelector('.ai-dialog .ai-provider')?.value, own: r.querySelector('.ai-ref-provider')?.value, options: [...r.querySelectorAll('datalist option')].map((o) => o.value), status: r.querySelector('.ai-models-status')?.textContent ?? '', frames: !!document.querySelector('.ai-dialog .ai-own-frames'), more: !!document.querySelector('.ai-dialog .ai-own-more') } : null; })()`);
        }
        await shot(kw, 'settings-ai-own-models');
        await js(`(() => { const m = document.querySelectorAll('.ai-dialog .ai-ref')[0].querySelector('.ai-model'); m.value = 'mistni-model'; m.dispatchEvent(new Event('change')); return true; })()`);
        await sleep(300);
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-go'); if (b) b.click(); return !!b; })()`);
        const waitPlan = async () => {
          for (let i = 0; i < 200; i++) {
            await sleep(300);
            // Bez modelu řeči se appka zeptá (přepis z počítače) - pokračovat bez něj.
            await js(`(() => { const b = document.querySelector('.ai-dialog .ai-skip'); if (b) b.click(); return !!b; })()`);
            const p = await js(`(() => { const d = document.querySelector('.ai-dialog'); const cuts = d ? d.querySelectorAll('.ai-cut').length : 0; return cuts > 0 ? { cuts, title: d.querySelector('.ai-title')?.value ?? '', text: d.textContent ?? '' } : (d?.querySelector('.ai-error')?.textContent ? { error: d.querySelector('.ai-error').textContent } : null); })()`);
            if (p) return p;
          }
          return null;
        };
        step = 'first plan';
        const first = await waitPlan();
        const firstCalls = calls.splice(0);
        step = `roles (first: ${JSON.stringify(first)?.slice(0, 200)}, state: ${await js(`(document.querySelector('.ai-dialog')?.textContent ?? 'no dialog').slice(0, 300)`)})`;
        // Víc AI najednou: sledování videa (Gemini, klíč), druhý názor a záloha.
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-settings'); if (b) b.click(); return !!b; })()`);
        await sleep(600);
        const role = async (index: number, provider: string, model: string, key?: string) => {
          await js(`(() => { const d = document.querySelector('.ai-dialog .ai-own-more'); if (d) d.open = true; const s = document.querySelectorAll('.ai-dialog .ai-ref')[${index}].querySelector('.ai-ref-provider'); s.value = '${provider}'; s.dispatchEvent(new Event('change')); return true; })()`);
          await sleep(400);
          if (key) {
            await js(`(() => { const r = document.querySelectorAll('.ai-dialog .ai-ref')[${index}]; const k = r.querySelector('.ai-key'); k.value = '${key}'; r.querySelector('.ai-key-save').click(); return true; })()`);
            await sleep(900);
          }
          await js(`(() => { const d = document.querySelector('.ai-dialog .ai-own-more'); if (d) d.open = true; const m = document.querySelectorAll('.ai-dialog .ai-ref')[${index}].querySelector('.ai-model'); m.value = '${model}'; m.dispatchEvent(new Event('change')); return true; })()`);
          await sleep(300);
        };
        await role(1, 'gemini', 'gemini-test', 'zkusebni-klic-gemini-e2e-0000');
        let geminiList: string[] = [];
        for (let i = 0; i < 20 && geminiList.length === 0; i++) {
          geminiList = await js(`(() => [...(document.querySelectorAll('.ai-dialog .ai-ref')[1]?.querySelectorAll('datalist option') ?? [])].map((o) => o.value))()`);
          if (geminiList.length === 0) await sleep(250);
        }
        await role(2, 'local', 'mistni-druhy');
        await role(3, 'local', 'mistni-zaloha');
        const saved = kine.settings.get();
        step = 'second plan';
        await shot(kw, 'settings-ai-own-more');
        fake.failMain = true;
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-go'); if (b) b.click(); return !!b; })()`);
        const second = await waitPlan();
        const secondCalls = calls.splice(0);
        const doc = freshA?.id ? k.subs.get(freshA.id) : null;
        // Klíč pro Gemini smazaný a klip bez titulků: sledování nejde -> srozumitelná chyba.
        k.setAiKey(null, 'gemini');
        if (freshA?.id) k.subs.remove(freshA.id);
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-settings'); if (b) b.click(); return !!b; })()`);
        await sleep(500);
        await js(`(() => { const b = document.querySelector('.ai-dialog .ai-go'); if (b) b.click(); return !!b; })()`);
        let failed = '';
        for (let i = 0; i < 80 && !failed; i++) {
          await sleep(250);
          failed = await js(`document.querySelector('.ai-dialog .ai-error')?.textContent ?? ''`);
        }
        await js(`(() => { const o = document.querySelector('.ai-overlay'); if (o) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !!o; })()`);
        const watchCalls = secondCalls.filter((c) => c.kind === 'watch');
        const planCalls = secondCalls.filter((c) => c.kind === 'plan');
        const judgeCalls = secondCalls.filter((c) => c.kind === 'judge');
        result.ownAi = {
          picked, listed, first: first ? { cuts: first.cuts, title: first.title, error: first.error, own: /picked by your AI/.test(first.text ?? '') } : null, firstCalls, geminiList,
          saved: { watch: saved.aiOwnWatch, second: saved.aiOwnSecond, fallback: saved.aiOwnFallback, model: saved.aiOwnModel },
          second: second ? { cuts: second.cuts, title: second.title, error: second.error } : null, secondCalls, doc: doc ? { engine: doc.engine, said: doc.lines.some((l: any) => l.text === 'vlastni sledovani'), scenes: doc.scenes?.length ?? 0 } : null, failed,
        };
        result.ownAiOk =
          picked === 2 && !!listed && listed.provider === 'own' && listed.own === 'local' && listed.options.join(',') === 'mistni-druhy,mistni-model,mistni-zaloha' && /3/.test(listed.status) && listed.frames && listed.more &&
          !!first && first.cuts === 2 && first.title === 'Plan mistni-model' && /picked by your AI/.test(first.text ?? '') &&
          firstCalls.length === 1 && firstCalls[0].model === 'mistni-model' && firstCalls[0].images >= 4 && firstCalls[0].wishes && firstCalls[0].auth === null &&
          geminiList.join(',') === 'gemini-test' &&
          saved.aiOwnModel === 'mistni-model' && saved.aiOwnWatch?.provider === 'gemini' && saved.aiOwnWatch?.model === 'gemini-test' && saved.aiOwnSecond?.model === 'mistni-druhy' && saved.aiOwnFallback?.model === 'mistni-zaloha' &&
          !!second && second.title === 'Rozhodnuty plan' &&
          watchCalls.length === 2 && watchCalls.every((c) => c.video && c.key === 'zkusebni-klic-gemini-e2e-0000' && c.model === 'gemini-test') &&
          planCalls.map((c) => c.model).sort().join(',') === 'mistni-druhy,mistni-model,mistni-zaloha' && planCalls.every((c) => c.images === 0 && c.scene) &&
          judgeCalls.map((c) => c.model).join(',') === 'mistni-model,mistni-zaloha' &&
          !!doc && doc.engine === 4 && doc.lines.some((l: any) => l.text === 'vlastni sledovani') &&
          /API key for Google Gemini is missing/.test(failed);
      } catch (e) {
        if (e && typeof e === 'object') (e as any).step = step;
        throw e;
      } finally {
        delete process.env.KINE_TEST_AI_BASE;
        server.close();
        for (const c of [freshA, freshB]) {
          if (!c?.id) continue;
          k.library.remove(c.id);
          k.library.purge(c.id);
        }
        k.setAiKey(null, 'gemini');
        kine.settings.update({ aiProvider: 'local', aiProviderChosen: false, aiOwnProvider: 'openai', aiOwnUrl: '', aiOwnModel: '', aiOwnWatch: null, aiOwnSecond: null, aiOwnFallback: null, aiInstructions: '' });
        kine.settingsWindow?.webContents.reload();
        await sleep(2500);
      }
    } catch (e) {
      result.ownAi = { error: (e as Error).stack ?? String(e), step: (e as any)?.step ?? null };
      result.ownAiOk = false;
    }

    // Průvodce jde spustit znovu z Appka -> O appce (kdo appku už má, jinak by nový krok nikdy neviděl).
    kine.openSettings('app:about');
    await sleep(700);
    const again = kine.settingsWindow;
    result.wizardAgainOk = !!again && !again.isDestroyed() && (await again.webContents.executeJavaScript(`(() => { const b = document.querySelector('.wizard-again'); if (!b) return false; b.click(); return !!document.querySelector('.wizard .lang-grid') && !document.querySelector('.side'); })()`));
    // Průvodce: výběr jazyka a režimu.
    kine.openSettings('wizard');
    await sleep(800);
    await shot(kine.settingsWindow, 'wizard-language');
    const wiz = kine.settingsWindow;
    if (wiz && !wiz.isDestroyed()) {
      await wiz.webContents.executeJavaScript(`(() => { const b = [...document.querySelectorAll('.wizard button.primary')].pop(); if (b) b.click(); })()`);
      await sleep(500);
      await shot(wiz, 'wizard-mode');
      // 0.20.0 - krok "Co se nahrává": co je vidět a slyšet, kdy se nahrává, kvalita a zkušební klip,
      // který si hráč hned přehraje. Při pokračování se zkušební klip zahodí (nezůstane ani v koši).
      try {
        const next = () => wiz.webContents.executeJavaScript(`(() => { const b = document.querySelector('.wizard .wizard-next'); if (b) b.click(); return !!b; })()`);
        await next();
        await sleep(400);
        // 0.33.0 - krok Zkratka: výběr Jednoduchý / Pro (a na Windows zapnutí zkratek pro hry spuštěné jako správce).
        const modeBefore = await wiz.webContents.executeJavaScript(`({ cards: document.querySelectorAll('.wizard-mode-card').length, ui: document.documentElement.dataset.ui, elevated: !!document.querySelector('.wizard-elevated .elevated-on') })`);
        await wiz.webContents.executeJavaScript(`(() => { const b = document.querySelector('.wizard-mode-card[data-mode="' + (document.documentElement.dataset.ui === 'pro' ? 'simple' : 'pro') + '"]'); if (b) b.click(); })()`);
        await sleep(400);
        const modeAfter = await wiz.webContents.executeJavaScript(`({ ui: document.documentElement.dataset.ui, active: document.querySelector('.wizard-mode-card.active')?.dataset.mode ?? '' })`);
        await shot(wiz, 'wizard-hotkey');
        await wiz.webContents.executeJavaScript(`(() => { const b = document.querySelector('.wizard-mode-card[data-mode="${modeBefore.ui === 'pro' ? 'pro' : 'simple'}"]'); if (b) b.click(); })()`);
        await sleep(300);
        result.wizardMode = { modeBefore, modeAfter };
        result.wizardModeOk = modeBefore.cards === 2 && modeAfter.ui !== modeBefore.ui && modeAfter.active === modeAfter.ui && modeBefore.elevated === !!process.env.KINE_TEST_ELEVATED_UI;
        await next();
        await sleep(600);
        const check = await wiz.webContents.executeJavaScript(`new Promise((resolve) => { let n = 0; const t = setInterval(() => { const items = [...document.querySelectorAll('.wizard-check .check-item')].map((e) => e.dataset.id + ':' + e.className.replace('check-item ', '')); if (items.length > 0 || ++n > 40) { clearInterval(t); resolve(items); } }, 100); })`);
        result.wizardCheck = check;
        result.wizardCheckOk = check.some((c: string) => c.startsWith('hotkey:')) && check.some((c: string) => c.startsWith('capture:')) && check.some((c: string) => c.startsWith('disk:'));
        const step = await wiz.webContents.executeJavaScript(`({
          steps: document.querySelectorAll('.wizard .steps span').length,
          done: document.querySelectorAll('.wizard .steps span.done').length,
          see: !!document.querySelector('.wizard-see .source-current'),
          hear: document.querySelectorAll('.wizard-hear input[type=checkbox]').length,
          when: document.querySelectorAll('.wizard-when input[type=radio]').length,
          quality: document.querySelectorAll('.wizard-quality .wizard-q').length,
          test: !!document.querySelector('.wizard-test .wizard-test-start:not(:disabled)'),
          skip: !!document.querySelector('.wizard-skip'),
        })`);
        await shot(wiz, 'wizard-recording');
        const idsBefore = new Set(kine.library.list().map((c) => c.id));
        // Krok je dlouhý: zkouška je dole - po překreslení (průběh, hotový klip) musí stránka zůstat tam, kde byla.
        await wiz.webContents.executeJavaScript(`(() => { const m = document.querySelector('.main'); m.scrollTop = m.scrollHeight; const b = document.querySelector('.wizard-test-start'); if (b) b.click(); return !!b; })()`);
        await sleep(600);
        const working = await wiz.webContents.executeJavaScript(`!!document.querySelector('.wizard-test-working') && !!document.querySelector('.wizard-test-start:disabled')`);
        let played = false;
        for (let i = 0; i < 100 && !played; i++) {
          await sleep(400);
          played = await wiz.webContents.executeJavaScript(`(() => { const v = document.querySelector('.wizard-test video'); return !!v && v.readyState >= 1 && v.videoWidth > 0; })()`);
        }
        const testClip: any = kine.library.list().find((c) => !idsBefore.has(c.id)) ?? null;
        const facts = await wiz.webContents.executeJavaScript(`document.querySelector('.wizard-test-facts')?.textContent ?? ''`);
        const scrollKept = await wiz.webContents.executeJavaScript(`document.querySelector('.main').scrollTop > 150`);
        await shot(wiz, 'wizard-test');
        const captureKept = kine.capture.state === 'on';
        await next();
        await sleep(900);
        // 0.21.0 - krok Kine AI a sdílení dat je jen tam, kde Kine AI běží. Ve zkoušce neběží (server ji nemá),
        // takže průvodce jde rovnou na konec; kartička je k vidění v Nastavení -> Účet a nic sama nezapíná.
        const after = await wiz.webContents.executeJavaScript(`({ done: document.querySelectorAll('.wizard .steps span.done').length, skip: !!document.querySelector('.wizard-skip'), test: !!document.querySelector('.wizard-test') })`);
        const discarded = !!testClip && !kine.library.get(testClip.id) && !existsSync(testClip.file);
        kine.openSettings('account');
        await sleep(900);
        const aw = kine.settingsWindow;
        const kineStep = aw && !aw.isDestroyed() ? await aw.webContents.executeJavaScript(`({ box: !!document.querySelector('.kine-ai-panel .kine-ai-box'), status: document.querySelector('.kine-ai-panel .kine-ai-status')?.textContent ?? '', inputs: document.querySelectorAll('.kine-ai-panel input').length })`) : { box: false, status: '', inputs: -1 };
        if (aw && !aw.isDestroyed()) await shot(aw, 'settings-account-kine-ai');
        result.wizard = { step, kineStep, working, played, scrollKept, testClip: testClip ? `${testClip.title} · ${testClip.durationSeconds} s` : null, facts, captureKept, after, discarded };
        result.wizardOk =
          step.steps === 6 && step.done === 4 && kineStep.box && kineStep.status.length > 5 && kineStep.inputs === 0 && step.see && step.hear === 2 && step.when === 3 && step.quality === 2 && step.test && step.skip && working && played && scrollKept && !!testClip &&
          /test clip/i.test(testClip.title) && testClip.durationSeconds > 2 && testClip.durationSeconds < 13 && !testClip.upload && /\d+×\d+/.test(facts) && captureKept && after.done === 6 && !after.skip && !after.test && discarded;
      } catch (e) {
        result.wizard = { error: (e as Error).stack ?? String(e) };
        result.wizardOk = false;
      }
    }
    const common = [
      'inlinePlayer', 'gridUntouched', 'editLanesOk', 'holdOk', 'motionOk', 'viewMotionOk', 'gridReuseOk', 'clipCooldownOk', 'uiModeOk', 'musicLibraryOk', 'playerQuickOk', 'liveStudioOk', 'trimPanel', 'editTabsOk', 'clipFxOk', 'gradeOk', 'searchFieldOk', 'screenReadOk', 'shortsOk', 'transportOk', 'clipFxRenderOk', 'clipEventsOk', 'subsOk', 'subsVerticalOk', 'subsBurned', 'aiEditOk', 'aiDraftOk', 'aiStudioOk', 'wizardModeOk', 'wizardCheckOk', 'importOk', 'watermarkOk', 'kineAiOk', 'kineProOk', 'ownAiOk', 'wizardOk', 'wizardAgainOk', 'trimNewClip', 'trimReplace', 'vertical', 'verticalUi', 'autoClip', 'overlayClosed', 'filters',
      'sidebar', 'favorite', 'hoverPreview', 'merge', 'mergeNote', 'gif', 'gifLimit', 'gifUi', 'sidePause', 'reviewPicks', 'reviewMerge', 'updateUi',
      'playerNav', 'playerControlsOk', 'playerHeadOk', 'playerTracksOk', 'playerChatOk', 'anglesOk', 'playerSpeedOk', 'playerMuteOk', 'clipsSort', 'performance', 'recording', 'recordHotkeyField', 'trayDot',
      'autoClipContext', 'dota2Clip', 'minecraftClip', 'rocketLeagueClip', 'rocketLeagueConfig', 'verticalBlur', 'trash', 'trashUndoOk', 'trashDoubleOk', 'thumbFrame', 'storage', 'uploadDialog', 'uploadSettings', 'audioPanel', 'portraitCardOk', 'recovery', 'crashRecoveryOk', 'errorStopRecoveryOk', 'diagnostics', 'qualityPanel',
      'colorPicker', 'brandIcon', 'brandMarkSvg', 'textSpeedOk', 'recordingMarkersOk', 'clipToastInstant', 'recordingStopOnceOk', 'updateProgressOk', 'playerFullscreenOk', 'lookOk', 'lookSizesOk', 'lookFollowOk',
      'updateIssueOk', 'settingsSectionsOk', 'compressOk', 'uploadCancelUiOk', 'overlayUiOk',
    ];
    if (process.env.KINE_TEST_LIVE_URL) common.push('liveOk', 'liveCompatOk');
    if (process.env.KINE_TEST_FAKE_LOOPBACK) common.push('outputsOk');
    if (process.env.KINE_TEST_WM) common.push('sourcesOk');
    if (process.env.KINE_TEST_WM && process.env.KINE_TEST_LIVE_URL) common.push('liveScenesOk');
    const checks = clipperApp ? [...common, 'clipperSide', 'clipperPanel', 'kineViewNever'] : [...common, 'kineViewShown', 'kineViewAwake', 'kineBar', 'kineBarBack', 'kineViewHidden', 'kineViewAsleep'];
    if (process.env.KINE_TEST_FAKE_AUDIO) checks.push('fakeAudioMeter', 'fakeAudioClip', 'clipCameraOk', 'clipCameraSeparateOk');
    if (process.env.KINE_TEST_FAKE_LOOPBACK) checks.push('nativeLoopbackMeter', 'nativeLoopbackClip', 'chatMeterOk', 'chatMeterUiOk', 'chatAudioClip', 'chatTrackSeparate');
    if (process.env.KINE_TEST_FAKE_AUDIO === 'full') checks.push('multiTrackOk', 'trimAudioSelect');
    // Cizí okno pro zkoušku nahrávání aplikace (KINE_TEST_WM) už netřeba.
    e2eWin?.kill();
    result.failed = checks.filter((k) => result[k] !== true);
    result.ok = !!clip1 && !!clip2 && kine.capture.state === 'on' && (result.failed as string[]).length === 0 && result.brandColor === '#a34ff7';
  } catch (e) {
    result.error = (e as Error).stack ?? String(e);
  }
  process.stdout.write(`KINE_TEST_RESULT ${JSON.stringify(result)}\n`);
  setTimeout(() => app.exit(result.ok ? 0 : 1), 500);
}

/** Časy klíčových snímků videa (s) - ffmpeg dekóduje jen klíčové snímky a showinfo vypíše jejich čas. */
async function keyframeTimes(file: string): Promise<number[]> {
  return new Promise((resolve) => {
    const child = spawnFfmpeg(['-hide_banner', '-skip_frame', 'nokey', '-i', file, '-map', '0:v:0', '-vf', 'showinfo', '-f', 'null', '-']);
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('close', () => {
      const times = [...stderr.matchAll(/pts_time:\s*([0-9.]+)/g)].map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
      resolve(times);
    });
    child.on('error', () => resolve([]));
  });
}

/** Snímky videa jako surové RGB (zmenšené), `fps` za sekundu - pro kontrolu obsahu vysílání v testu. */
/** Průměrná barva snímku klipu v čase `at` (s) - zmenšeno na 1×1 px. */
async function rawFramesAt(file: string, at: number): Promise<[number, number, number] | null> {
  return new Promise((resolve) => {
    const child = spawnFfmpeg(['-loglevel', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    const chunks: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.on('close', () => {
      const all = Buffer.concat(chunks);
      resolve(all.length >= 3 ? [all[0], all[1], all[2]] : null);
    });
    child.on('error', () => resolve(null));
  });
}

/** Průměrná barva JPEGu náhledu (RGB). */
function jpegColor(data: Uint8Array): number[] | null {
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(data));
    if (img.isEmpty()) return null;
    const small = img.resize({ width: 8, height: 8, quality: 'good' });
    const bmp = small.toBitmap();
    let r = 0;
    let g = 0;
    let b = 0;
    const n = bmp.length / 4;
    for (let i = 0; i < bmp.length; i += 4) {
      // toBitmap: BGRA
      b += bmp[i];
      g += bmp[i + 1];
      r += bmp[i + 2];
    }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  } catch {
    return null;
  }
}

/** Největší mezera mezi snímky obrazu v souboru (ms) - vysílání se při přepnutí scény nesmí zastavit. */
async function videoPacketGaps(file: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawnFfmpeg(['-loglevel', 'error', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', 'pipe:1']);
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.on('close', () => {
      const dts = out
        .split('\n')
        .filter((l) => /^\s*0,/.test(l))
        .map((l) => Number(l.split(',')[2]))
        .filter((n) => Number.isFinite(n));
      if (dts.length < 2) return resolve(null);
      let max = 0;
      for (let i = 1; i < dts.length; i++) max = Math.max(max, dts[i] - dts[i - 1]);
      resolve(max);
    });
    child.on('error', () => resolve(null));
  });
}

async function rawFrames(file: string, width: number, height: number, fps: number): Promise<Buffer[]> {
  return new Promise((resolve) => {
    const child = spawnFfmpeg(['-loglevel', 'error', '-i', file, '-vf', `fps=${fps},scale=${width}:${height}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    const chunks: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.on('close', () => {
      const all = Buffer.concat(chunks);
      const size = width * height * 3;
      const frames: Buffer[] = [];
      for (let i = 0; i + size <= all.length; i += size) frames.push(all.subarray(i, i + size));
      resolve(frames);
    });
    child.on('error', () => resolve([]));
  });
}


/**
 * Hlasové povely v celé appce: snímání běží, falešný mikrofon hraje nahrávku s povely
 * (tests/fixtures/voice-commands.wav, dokola). Musí naběhnout model, appka musí uslyšet
 * "Kine, clip that", uložit klip a říct snímání, kde v něm ztlumit mikrofon.
 */
async function runVoiceTest(kine: any, result: Record<string, unknown>, sleep: (ms: number) => Promise<unknown>, shot: (win: BrowserWindow | null, name: string) => Promise<void>): Promise<void> {
  const cap = kine.capture;
  const calls: { at: number; micMute: { startWall: number; endWall: number } | null }[] = [];
  const origMakeClip = cap.makeClip.bind(cap);
  cap.makeClip = (...args: any[]) => {
    calls.push({ at: Date.now(), micMute: args[4]?.micMute ?? null });
    return origMakeClip(...args);
  };
  const before = kine.library.list().length;
  const states: string[] = [];
  const started = Date.now();
  let listeningAt: number | null = null;
  let heard: any = null;
  for (let i = 0; i < 160 && !heard; i++) {
    await sleep(250);
    const st = kine.voice.status();
    if (!states.includes(st.state)) states.push(st.state);
    if (st.state === 'listening' && listeningAt === null) listeningAt = Date.now() - started;
    if (st.heard && st.heard.id === 'clip') heard = { ...st.heard, afterMs: st.heard.at - started };
  }
  // Klip se ukládá chvilku po povelu.
  for (let i = 0; i < 60 && kine.library.list().length === before; i++) await sleep(250);
  const clips = kine.library.list();
  const clip = clips.length > before ? clips.reduce((a: any, b: any) => (a.createdAt > b.createdAt ? a : b)) : null;
  const call = calls[0] ?? null;
  const phraseMs = call?.micMute ? call.micMute.endWall - call.micMute.startWall : null;
  const agoMs = call?.micMute ? call.at - call.micMute.endWall : null;
  result.voice = { states, listeningAt, heard, calls: calls.length, phraseMs, agoMs, clip: clip ? { file: clip.file, seconds: clip.durationSeconds, tracks: clip.audioTracks } : null };
  // Okno: Záznam -> Hlasové povely (stav "Slyšel jsem…").
  kine.openSettings('settings:voice');
  await sleep(1500);
  await shot(kine.settingsWindow, 'voice-settings');

  // Vlastní povel: učení ve vlastním procesu (utilityProcess) ze 3 nahrávek "Save that clip" (tests/fixtures).
  let custom: any = null;
  const fixture = join(app.getAppPath(), 'tests', 'fixtures', 'voice-custom.wav');
  if (existsSync(fixture)) {
    const b = readFileSync(fixture);
    const pcm = b.subarray(44);
    const samples = new Float32Array(pcm.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    const marks = [[8000, 19517], [27517, 42006], [50006, 63194]];
    const takes = marks.map(([a, z]) => samples.slice(Math.max(0, a - 3200), z + 3200));
    const t0 = Date.now();
    try {
      const r = await kine.voice.enroll('Save that clip', takes);
      custom = { quality: r.quality, prons: r.prons.length, ms: Date.now() - t0 };
      if (r.prons.length) kine.settings.update({ voiceCustom: [{ id: 'p1', text: 'Save that clip', action: 'clip', prons: r.prons }] });
    } catch (e) {
      custom = { error: (e as Error).message };
    }
    const short = await kine.voice.enroll('pog', takes).catch((e: Error) => ({ quality: e.message }));
    custom.short = short.quality;
  }
  // Okno: seznam vlastních povelů a rozdělaný nový povel.
  const win: BrowserWindow | null = kine.settingsWindow;
  if (win && !win.isDestroyed()) {
    await sleep(800);
    await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.voice-custom-add'); if (b) b.click(); const i = document.querySelector('.voice-custom-text'); if (i) { i.value = 'Kine, ulož to'; i.dispatchEvent(new Event('input', { bubbles: true })); } return !!b; })()`);
    await sleep(500);
    custom = { ...custom, ui: await win.webContents.executeJavaScript(`({ items: document.querySelectorAll('.voice-custom-item').length, form: !!document.querySelector('.voice-custom-form'), record: !!document.querySelector('.voice-custom-form button.primary') })`) };
    await shot(win, 'voice-custom');
  }
  result.voiceCustom = custom;
  result.voiceOk =
    custom?.quality === 'ok' &&
    custom.short === 'too-short' &&
    custom.ui?.items === 1 &&
    custom.ui.form === true &&
    states.includes('listening') &&
    !!heard &&
    heard.done === true &&
    !!clip &&
    existsSync(clip.file) &&
    phraseMs !== null &&
    phraseMs > 300 &&
    phraseMs < 4000 &&
    agoMs !== null &&
    agoMs >= 0 &&
    agoMs < 3000;
}


/**
 * Export na sítě v celé appce: klip -> přehrávač -> Export -> na výšku s vodoznakem
 * a závěrečnou kartou (kreslí okno, skládá ffmpeg) -> soubor 1080×1920 o 2,5 s delší
 * než klip; pak YouTube (rozměr klipu). Fotky dialogu a snímků z výsledku do KINE_TEST_OUT.
 */
async function runSocialTest(kine: any, result: Record<string, unknown>, sleep: (ms: number) => Promise<unknown>, shot: (win: BrowserWindow | null, name: string) => Promise<void>, outDir: string): Promise<void> {
  await sleep(Number(process.env.KINE_TEST_WAIT_MS ?? 7000));
  const clip = await kine.onClipHotkey();
  const out: Record<string, unknown> = { clip: clip ? { seconds: clip.durationSeconds, w: clip.width, h: clip.height } : null };
  result.social = out;
  if (!clip) return;
  kine.openSettings('clips');
  await sleep(1200);
  const win: BrowserWindow | null = kine.settingsWindow;
  if (!win || win.isDestroyed()) return;
  const js = (code: string) => win.webContents.executeJavaScript(code);
  await js(`(() => { const t = document.querySelector('.clip .thumb'); if (t) t.click(); return !!t; })()`);
  await sleep(1500);
  out.shareButton = await js(`(() => { const b = document.querySelector('.overlay .player-head .player-share'); if (b) b.click(); return !!b; })()`);
  await sleep(1200);
  out.dialog = await js(`!!document.querySelector('.social-dialog')`);
  // Na výšku (výchozí), rozmazané pozadí, vodoznak i karta zapnuté.
  await js(`(() => { const b = [...document.querySelectorAll('.social-tile')][0]; if (b) b.click(); return !!b; })()`);
  await sleep(600);
  await shot(win, 'social-dialog');
  const exportDir = join(kine.settings.clipsDir(), 'Export');
  const list = () => (existsSync(exportDir) ? readdirSync(exportDir).filter((f) => f.endsWith('.mp4')) : []);
  const before = new Set(list());
  const runOnce = async (label: string) => {
    await js(`(() => { const b = document.querySelector('.social-run'); if (b) b.click(); return !!b; })()`);
    let done = false;
    for (let i = 0; i < 240 && !done; i++) {
      await sleep(250);
      done = await js(`!!document.querySelector('.social-done') || !!document.querySelector('.social-dialog .hint.warn[role="alert"]')`);
    }
    const error = await js(`(() => { const e = document.querySelector('.social-dialog .hint.warn[role="alert"]'); return e ? e.textContent : null; })()`);
    const file = list().find((f) => !before.has(f)) ?? null;
    if (file) before.add(file);
    const info = file ? await probe(join(exportDir, file)) : null;
    return { label, error, file, info };
  };
  const vertical = await runOnce('vertical');
  await shot(win, 'social-done');
  out.vertical = vertical;
  // Snímek z klipu (vodoznak) a ze závěrečné karty - na kontrolu očima.
  if (vertical.file) {
    const file = join(exportDir, vertical.file);
    await runFfmpeg(['-loglevel', 'error', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', 'scale=540:-2', join(outDir, 'social-vertical-clip.png')]).catch(() => undefined);
    await runFfmpeg(['-loglevel', 'error', '-ss', String(Math.max(0, (vertical.info?.durationSeconds ?? 3) - 0.8)), '-i', file, '-frames:v', '1', '-vf', 'scale=540:-2', join(outDir, 'social-vertical-outro.png')]).catch(() => undefined);
  }
  // YouTube: rozměr klipu, vodoznak vpravo dole.
  await js(`(() => { const b = [...document.querySelectorAll('.social-tile')][1]; if (b) b.click(); return !!b; })()`);
  await sleep(500);
  const youtube = await runOnce('youtube');
  out.youtube = youtube;
  if (youtube.file) await runFfmpeg(['-loglevel', 'error', '-ss', '1', '-i', join(exportDir, youtube.file), '-frames:v', '1', '-vf', 'scale=960:-2', join(outDir, 'social-youtube-clip.png')]).catch(() => undefined);
  const expectLen = (clip.durationSeconds ?? 0) + 2.5;
  const lenOk = (info: any) => !!info && Math.abs((info.durationSeconds ?? 0) - expectLen) < 0.35;
  result.socialOk =
    out.shareButton === true &&
    out.dialog === true &&
    !vertical.error &&
    !!vertical.info &&
    // Na výšku 1080×1920 z 1080p a víc, z menšího 720×1280 (Xvfb má 1280×800).
    vertical.info.width === ((clip.height ?? 1080) >= 900 ? 1080 : 720) &&
    vertical.info.height === ((clip.height ?? 1080) >= 900 ? 1920 : 1280) &&
    lenOk(vertical.info) &&
    !youtube.error &&
    !!youtube.info &&
    youtube.info.width === clip.width &&
    youtube.info.height === clip.height &&
    lenOk(youtube.info);
}


/**
 * Obraz v obraze v celé appce: zdroj se otevře, klip dostane "<klip>.pip.webm",
 * přehrávač ukáže okénko a lištu vrstev, prohození a vyhození se uloží, kopie
 * k nahrání má obraz v obraze zapečený (i prohozený) s červeným rámečkem.
 */
async function runPipTest(kine: any, result: Record<string, unknown>, sleep: (ms: number) => Promise<unknown>, shot: (win: BrowserWindow | null, name: string) => Promise<void>, outDir: string): Promise<void> {
  const out: Record<string, unknown> = {};
  result.pip = out;
  let st: any = null;
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    st = kine.status().pip;
    if (st?.state === 'on') break;
  }
  out.state = st;
  await sleep(6000);
  const clip = await kine.onClipHotkey();
  out.clip = clip ? { pip: clip.pip, seconds: clip.durationSeconds } : null;
  if (!clip?.pip) return;
  const info = await probe(clip.pip.file);
  out.pipInfo = info;
  kine.openSettings('clips');
  await sleep(1200);
  const win: BrowserWindow | null = kine.settingsWindow;
  if (!win || win.isDestroyed()) return;
  const js = (code: string) => win.webContents.executeJavaScript(code);
  await js(`(() => { const t = document.querySelector('.clip .thumb'); if (t) t.click(); return !!t; })()`);
  await sleep(2000);
  out.ui = await js(`({ pip: !!document.querySelector('.player-pip:not(.hidden)'), layers: [...document.querySelectorAll('.player-layers .layer-chip')].map((b) => b.textContent) })`);
  await shot(win, 'pip-player');
  // Prohodit s hrou.
  await js(`(() => { const b = document.querySelector('.player-layers .layer-chip.swap'); if (b) b.click(); return !!b; })()`);
  await sleep(1500);
  const swapped = kine.library.get(clip.id);
  out.swapped = !!swapped?.pip?.swapped;
  out.swapUi = await js(`!!document.querySelector('.player-pip.swapped') && !document.querySelector('.player-pip-bg').classList.contains('hidden')`);
  await shot(win, 'pip-player-swapped');
  // 0.30.1: po změně velikosti okna (stejně jako na celé obrazovce) prohozený obraz dál přesně kryje video
  // a okénko zůstává uvnitř něj - dřív zůstaly na staré velikosti.
  const fitNow = () => js(`(() => { const v = document.querySelector('.player-stage video'), bg = document.querySelector('.player-pip-bg'), pp = document.querySelector('.player-pip'); if (!v || !bg || !pp || !v.videoWidth) return null; const b = v.getBoundingClientRect(); const k = Math.min(b.width / v.videoWidth, b.height / v.videoHeight); const w = v.videoWidth * k, hh = v.videoHeight * k; const x = b.left + (b.width - w) / 2, y = b.top + (b.height - hh) / 2; const r = bg.getBoundingClientRect(), q = pp.getBoundingClientRect(); return { w: Math.round(w), cover: Math.abs(r.left - x) < 2 && Math.abs(r.top - y) < 2 && Math.abs(r.width - w) < 2 && Math.abs(r.height - hh) < 2, inside: q.left >= x - 2 && q.top >= y - 2 && q.right <= x + w + 2 && q.bottom <= y + hh + 2 }; })()`);
  const fitBefore = await fitNow();
  const boundsBefore = win.getBounds();
  win.setBounds({ ...boundsBefore, width: boundsBefore.width + 260, height: boundsBefore.height + 150 });
  await sleep(900);
  const fitAfter = await fitNow();
  win.setBounds(boundsBefore);
  await sleep(500);
  out.resizeFit = { before: fitBefore, after: fitAfter };
  out.resizeOk = !!fitBefore && !!fitAfter && fitBefore.cover && fitAfter.cover && fitAfter.inside && fitAfter.w !== fitBefore.w;
  // Kopie k nahrání: zapečený prohozený obraz v obraze.
  const baked = await kine.bakedFileFor(swapped);
  const bakedInfo = await probe(baked.file);
  out.baked = { file: baked.file, fresh: baked.fresh, info: bakedInfo };
  await runFfmpeg(['-loglevel', 'error', '-y', '-ss', '1.5', '-i', baked.file, '-frames:v', '1', '-vf', 'scale=640:-2', join(outDir, 'pip-baked-swapped.png')]).catch(() => undefined);
  // Zpátky a vyhodit z klipu.
  await js(`(() => { const b = document.querySelector('.player-layers .layer-chip.swap'); if (b) b.click(); return !!b; })()`);
  await sleep(1200);
  const normal = kine.library.get(clip.id);
  const bakedNormal = await kine.bakedFileFor(normal);
  await runFfmpeg(['-loglevel', 'error', '-y', '-ss', '1.5', '-i', bakedNormal.file, '-frames:v', '1', '-vf', 'scale=640:-2', join(outDir, 'pip-baked.png')]).catch(() => undefined);
  // Pixel rámečku (červený, 8 px při 1080 = ~6 px při 800): levý okraj okénka v půlce výšky.
  const rawPx = await runFfmpeg(['-loglevel', 'error', '-ss', '1.5', '-i', bakedNormal.file, '-frames:v', '1', '-vf', `crop=2:2:${Math.round(normal.pip.x * (bakedInfo.width ?? 1280)) + 2}:${Math.round(normal.pip.y * (bakedInfo.height ?? 800)) + 20},format=rgb24`, '-f', 'rawvideo', '-']).catch(() => '');
  out.framePixel = typeof rawPx === 'string' ? rawPx.length : 0;
  await js(`(() => { const b = [...document.querySelectorAll('.player-layers .layer-chip')].find((x) => !x.classList.contains('swap') && x.querySelector('svg')); const pipChip = [...document.querySelectorAll('.player-layers .layer-chip')].filter((x) => !x.classList.contains('swap')).pop(); if (pipChip) pipChip.click(); return !!pipChip; })()`);
  await sleep(1200);
  const hidden = kine.library.get(clip.id);
  out.hidden = !!hidden?.pip?.hidden;
  const bakedHidden = await kine.bakedFileFor(hidden);
  out.hiddenBakedIsOriginal = bakedHidden.file === hidden.file;
  await shot(win, 'pip-player-hidden');

  // Export na výšku s vlastním rozložením: obraz v obraze (v klipu schovaný) jde do exportu vrátit
  // a roztáhnout přes celou šířku, výřez hry vlevo. Vrstva se položí do hotového 9:16 (s rámečkem).
  await js(`(() => { const b = document.querySelector('.overlay .player-head .player-share'); if (b) b.click(); return !!b; })()`);
  await sleep(1200);
  await js(`(() => { const b = [...document.querySelectorAll('.social-tile')][0]; if (b) b.click(); return !!b; })()`);
  await sleep(400);
  await js(`(() => { const b = [...document.querySelectorAll('.social-crop button')][1]; if (b) b.click(); return !!b; })()`);
  await sleep(400);
  const layersUi = await js(`(() => { const box = document.querySelector('.social-layers'); const cb = document.querySelector('.social-layer[data-layer="pip"] input[type="checkbox"]'); const was = cb ? cb.checked : null; if (cb && !cb.checked) cb.click(); return { box: !!box, was }; })()`);
  await sleep(400);
  await js(`(() => { const r = document.querySelector('.social-layer[data-layer="pip"] input[type="range"]'); if (!r) return false; r.value = '100'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(400);
  await shot(win, 'pip-social-layers');
  const exportDir = join(kine.settings.clipsDir(), 'Export');
  const mp4s = () => (existsSync(exportDir) ? readdirSync(exportDir).filter((f) => f.endsWith('.mp4')) : []);
  const beforeExport = new Set(mp4s());
  await js(`(() => { const b = document.querySelector('.social-run'); if (b) b.click(); return !!b; })()`);
  let exportDone = false;
  for (let i = 0; i < 240 && !exportDone; i++) {
    await sleep(250);
    exportDone = await js(`!!document.querySelector('.social-done') || !!document.querySelector('.social-dialog .hint.warn[role="alert"]')`);
  }
  const exportError = await js(`(() => { const e = document.querySelector('.social-dialog .hint.warn[role="alert"]'); return e ? e.textContent : null; })()`);
  const exported = mp4s().find((f) => !beforeExport.has(f)) ?? null;
  const exportInfo = exported ? await probe(join(exportDir, exported)) : null;
  // Rámeček obrazu v obraze (červený): ve sloupci uprostřed obrazu musí být červené řádky (vrstva přes celou šířku).
  let framePx: number[] | null = null;
  if (exported && exportInfo?.width && exportInfo.height) {
    const W = exportInfo.width;
    const H = exportInfo.height;
    const raw = join(outDir, 'pip-social-px.raw');
    await runFfmpeg(['-loglevel', 'error', '-ss', '1', '-i', join(exportDir, exported), '-frames:v', '1', '-vf', `crop=2:${H}:${Math.round(W / 2)}:0,format=rgb24`, '-f', 'rawvideo', raw]).catch(() => undefined);
    if (existsSync(raw)) {
      const px = readFileSync(raw);
      for (let y = 0; y < H && !framePx; y++) {
        const i = y * 2 * 3;
        if (px[i] > 150 && px[i + 1] < 90 && px[i + 2] < 90) framePx = [px[i], px[i + 1], px[i + 2], y];
      }
    }
    await runFfmpeg(['-loglevel', 'error', '-ss', '1', '-i', join(exportDir, exported), '-frames:v', '1', '-vf', 'scale=360:-2', join(outDir, 'pip-social-vertical.png')]).catch(() => undefined);
  }
  out.socialLayers = { ui: layersUi, error: exportError, file: exported, info: exportInfo, framePx };
  await js(`(() => { const b = document.querySelector('.social-dialog .player-close'); if (b) b.click(); return !!b; })()`);
  await sleep(400);

  // Rychlý ovladač vysílání: zapnout v záložce Živě a otevřít malé okno.
  await js(`(() => { const b = document.querySelector('.overlay .player-close'); if (b) b.click(); return !!b; })()`);
  await sleep(400);
  kine.settings.update({ liveQuickPanel: true });
  kine.openSettings('live');
  await sleep(1200);
  const quickTab = await js(`(() => ({ panel: !!document.querySelector('.quick-panel'), tiles: document.querySelectorAll('.quick-panel .quick-tile').length, pip: [...document.querySelectorAll('.quick-panel .quick-tile')].some((b) => b.querySelector('.quick-label') && b.textContent && b.textContent.length > 0) }))()`);
  await shot(win, 'quick-panel');
  kine.openQuickWindow();
  await sleep(2000);
  const qw: BrowserWindow | null = kine.quickWindow;
  const quickWin = qw && !qw.isDestroyed() ? await qw.webContents.executeJavaScript(`({ only: !!document.querySelector('.main.quick-only'), tiles: document.querySelectorAll('.quick-tile').length, side: !!document.querySelector('.side'), onTop: true })`) : null;
  if (qw && !qw.isDestroyed()) {
    out.quickOnTop = qw.isAlwaysOnTop();
    await shot(qw, 'quick-window');
    qw.close();
  }
  out.quick = { tab: quickTab, win: quickWin };
  result.pipOk =
    st?.state === 'on' &&
    !!clip.pip &&
    !!info.width &&
    (out.ui as any)?.pip === true &&
    out.swapped === true &&
    out.resizeOk === true &&
    out.swapUi === true &&
    !!bakedInfo.width &&
    bakedInfo.width === clip.width &&
    out.hidden === true &&
    out.hiddenBakedIsOriginal === true &&
    layersUi?.box === true &&
    !exportError &&
    !!exportInfo &&
    exportInfo.height === (exportInfo.width === 1080 ? 1920 : 1280) &&
    !!framePx &&
    framePx[0] > 150 &&
    framePx[1] < 90 &&
    framePx[2] < 90 &&
    quickTab?.panel === true &&
    quickTab.tiles >= 5 &&
    quickWin?.only === true &&
    quickWin.side === false &&
    quickWin.tiles >= 5 &&
    out.quickOnTop === true;
}

/** Přímé nahrávání: přepne se s hrou, klipy (i přes hranici generací), zápas, pád programu, konec hry. */
async function runAiStylesTest(kine: any, result: Record<string, unknown>, sleep: (ms: number) => Promise<unknown>, outDir: string): Promise<void> {
  const k = kine as any;
  const old = { ...k.settings.get() };
  try {
    // Dva klipy s vymyšlenou řečí a ranami, hudba 120 BPM.
    const music = join(outDir, 'styly-hudba.m4a');
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*80*t)*exp(-25*mod(t\\,0.5))+0.15*sin(2*PI*440*t)':s=44100:d=40", '-c:a', 'aac', music], 60000);
    const ids: string[] = [];
    for (const [n, src] of [['styl-a', 'mandelbrot=s=1920x1080:r=30'], ['styl-b', 'testsrc2=s=1920x1080:r=30']] as const) {
      const file = join(outDir, `${n}.mp4`);
      await runFfmpeg(['-y', '-f', 'lavfi', '-i', src, '-f', 'lavfi', '-i', "aevalsrc='0.08*sin(2*PI*300*t)+0.9*sin(2*PI*90*t)*exp(-18*mod(t+3\\,6))':s=48000:d=30", '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file], 180000);
      k.library.add({ id: n, file, thumb: null, title: n, game: null, createdAt: new Date().toISOString(), durationSeconds: 30, sizeBytes: 1000, width: 1920, height: 1080, audioTracks: ['mix'], upload: null });
      const say = n === 'styl-a' ? [[4.2, 6.4, 'Teď nebo nikdy, jdeme na to!'], [13.5, 15, 'Někdo tam pořád je.']] : [[7.2, 8.8, 'Tohle jsem vážně nečekal.'], [25.5, 27, 'A je to doma!']];
      k.subs.put(n, { version: 1, language: 'cs', burn: true, engine: 4, style: { size: 5.5, y: 94, outline: true, box: false, uppercase: false, names: false }, speakers: [{ id: 'me', name: 'Hráč', color: '#ffffff', voice: null }], lines: say.map(([t0, t1, text], i) => ({ id: `l${i}`, t0, t1, text, speaker: 'me' })) });
      ids.push(n);
    }
    const track = { file: music, name: 'hudba', durationSeconds: 40, offset: 0, volume: 0.8, gameVolume: 0.35 };
    const words = 'Letím výš\nnež kdy dřív\na nikdo mě nezastaví';
    const flat = (plan: any) => plan.cuts.flatMap((c: any) => c.words?.list.map((w: any) => w.text) ?? []).join(' ');
    const base = { aiProvider: 'local', aiTargetSeconds: 15, aiOutput: 'one', aiInstructions: '', aiLearn: false };
    k.settings.update({ ...base, aiStyle: 'story' });
    const story = (await k.aiPlan(ids, { music: track, skipSpeech: true })).plan;
    const storyDry = (await k.aiPlan(ids, { skipSpeech: true })).plan;
    k.settings.update({ ...base, aiStyle: 'words', aiWords: words });
    const big = (await k.aiPlan(ids, { music: track, skipSpeech: true })).plan;
    const bigDry = (await k.aiPlan(ids, { skipSpeech: true })).plan;
    k.settings.update({ aiOutput: 'shorts' });
    const shorts = (await k.aiPlan(ids, { skipSpeech: true })).plan;
    // Přes Kine AI: server styl nezná, musí dostat pravidla v zadání; slova dodá appka.
    const real = { current: k.auth.current, aiEdit: k.kineApi.aiEdit };
    let sent: any = null;
    let kinePlan: any = null;
    try {
      k.auth.current = () => ({ id: 'e2e', username: 'e2e', usernameChosen: true, plan: 'free' });
      k.kineApi.aiEdit = async (body: any) => { sent = { style: body.style, instructions: body.instructions }; return { plan: { title: 'T', cuts: [{ clip: 1, start: 4, end: 6.8 }, { clip: 2, start: 14, end: 16 }] } }; };
      k.settings.update({ aiProvider: 'kine', aiOutput: 'one', aiStyle: 'story' });
      kinePlan = (await k.aiPlan(ids, { skipSpeech: true })).plan;
    } finally {
      k.auth.current = real.current;
      k.kineApi.aiEdit = real.aiEdit;
    }
    k.settings.update({ aiProvider: 'local' });
    const vids: Record<string, any> = {};
    for (const [name, plan] of [['story', story], ['big', big], ['shorts', { ...shorts, cuts: shorts.cuts.slice(0, 1) }]] as const) {
      const clip = await k.aiRender(plan, {});
      vids[name] = { file: clip.file, seconds: clip.durationSeconds, planned: plan.cuts.reduce((n: number, c: any) => n + (c.end - c.start) / (c.speed ?? 1), 0), burned: !!clip.subsBurned };
    }
    result.styles = { story, storyDry, big, bigDry, shorts, sent, kinePlan, vids };
    const all = 'Letím výš než kdy dřív a nikdo mě nezastaví';
    const quotes = (p: any) => p.cuts.filter((c: any) => c.words?.style === 'quote').length;
    const checks = {
      story: quotes(story) >= 2 && story.cuts.some((c: any) => !c.words && c.hits?.length) && story.cuts.every((c: any) => c.bars),
      storyDry: quotes(storyDry) >= 2 && !!storyDry.needs?.some((n: any) => n.kind === 'music'),
      big: flat(big) === all && big.cuts.length > 3 && big.cuts.every((c: any) => !c.hits && !c.ramp),
      bigDry: flat(bigDry) === all,
      shorts: shorts.cuts.every((c: any) => c.words?.list.map((w: any) => w.text).join(' ') === all),
      kine: sent?.style === 'auto' && /^Style: FILM EDIT/.test(sent.instructions) && quotes(kinePlan) === 1,
      length: Object.values(vids).every((v: any) => Math.abs(v.seconds - v.planned) < 1),
    };
    // Náhled v okně: plán s velkými slovy a políčko na slova u stylu.
    const win = await (async () => { k.openSettings('clips'); await sleep(2500); return k.settingsWindow; })();
    const js = (c: string) => win.webContents.executeJavaScript(c, true);
    k.settings.update({ ...base, aiStyle: 'words' });
    await sleep(500);
    await js(`document.querySelector('.filters .clips-ai')?.click()`);
    await sleep(800);
    await js(`(() => { document.querySelector('.ai-pick-none')?.click(); for (const id of ['styl-a', 'styl-b']) document.querySelector('.ai-pick-row[data-id="' + id + '"] input')?.click(); })()`);
    await sleep(400);
    writeFileSync(join(outDir, 'styly-vyber.png'), (await win.webContents.capturePage()).toPNG());
    await js(`document.querySelector('.ai-pick-go')?.click()`);
    let ready = false;
    let field = false;
    await sleep(1500);
    writeFileSync(join(outDir, 'styly-volba.png'), (await win.webContents.capturePage()).toPNG());
    for (let i = 0; i < 60 && !ready; i++) {
      await sleep(400);
      field ||= await js(`(() => { const x = document.querySelector('.ai-dialog .ai-words-box'); return !!x && !x.classList.contains('hidden') && x.querySelector('textarea').value.startsWith('Letím'); })()`);
      ready = await js(`(() => { const d = document.querySelector('.ai-dialog'); if (!d) return false; if (d.querySelector('.ai-cut')) return true; (d.querySelector('.ai-skip') || d.querySelector('.ai-go'))?.click(); return false; })()`);
    }
    await sleep(800);
    const chips = await js(`document.querySelectorAll('.tl2-chip.word').length`);
    await js(`document.querySelector('.tl2-chip.word')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 })); window.dispatchEvent(new PointerEvent('pointerup', { clientX: 5, clientY: 5 }))`);
    await sleep(1200);
    const preview = await js(`document.querySelector('.ai-preview-words')?.textContent ?? ''`);
    writeFileSync(join(outDir, 'styly-plan.png'), (await win.webContents.capturePage()).toPNG());
    result.stylesUi = { ready, field, chips, preview, dialog: await js(`document.querySelector('.ai-dialog')?.innerText.slice(0, 300) ?? ''`) };
    // Před / po: původní obraz přes upravený, jezdec se dá posunout.
    const cmp = await js(`(async () => { const b = document.querySelector('.ai-dialog .cmp-btn'); b?.click(); await new Promise((r) => setTimeout(r, 400)); const c = document.querySelector('.ai-dialog .cmp'); const k = c?.querySelector('canvas'); const r = c?.getBoundingClientRect(); const hdl = c?.querySelector('.cmp-handle'); hdl?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); return { shown: !!c && !c.classList.contains('hidden'), w: Math.round(r?.width ?? 0), drawn: !!k && k.width > 50, at: hdl?.getAttribute('aria-valuenow') }; })()`);
    writeFileSync(join(outDir, 'styly-porovnani.png'), (await win.webContents.capturePage()).toPNG());
    await js(`document.querySelector('.ai-dialog .cmp-btn')?.click()`);
    await sleep(150);
    result.compare = { ...cmp, off: await js(`document.querySelector('.ai-dialog .cmp')?.classList.contains('hidden')`) };
    Object.assign(checks, { compare: cmp.shown && cmp.w > 200 && cmp.drawn && cmp.at === '55' && (result.compare as any).off === true });
    // Najetí na styl ukáže, co udělá; po odjetí zase vybraný.
    const demo = await js(`(() => { const row = document.querySelector('.ai-dialog .ai-styles'); const now = () => document.querySelector('.ai-dialog .style-demo')?.className ?? ''; const before = now(); row?.querySelector('[data-style="story"]')?.dispatchEvent(new PointerEvent('pointerenter')); const over = now(); row?.dispatchEvent(new PointerEvent('pointerleave')); return { before, over, after: now(), text: document.querySelector('.ai-dialog .style-info p')?.textContent ?? '' }; })()`);
    result.styleDemo = demo;
    Object.assign(checks, { demo: /sd-words/.test(demo.before) && /sd-story/.test(demo.over) && demo.after === demo.before && demo.text.length > 20 });
    await js(`document.querySelector('.ai-dialog .ai-ask')?.scrollIntoView({ block: 'end' })`);
    await sleep(500);
    writeFileSync(join(outDir, 'styly-dole.png'), (await win.webContents.capturePage()).toPNG());
    Object.assign(checks, { ui: ready && field && chips >= 5 });
    result.checks = checks;
    result.ok = Object.values(checks).every(Boolean);
  } catch (e) {
    result.error = (e as Error).stack ?? String(e);
    result.ok = false;
  } finally {
    k.settings.update(old);
  }
}

async function runNativeVideoTest(kine: any, result: Record<string, unknown>, sleep: (ms: number) => Promise<unknown>, outDir: string): Promise<void> {
  const until = async (check: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end && !check()) await sleep(200);
    return check();
  };
  const dir = join(outDir, 'native');
  const facts = async (file: string) => {
    const info = await probe(file);
    const decode = await runFfmpeg(['-v', 'error', '-i', file, '-f', 'null', '-'], 60000).then(() => 'ok', (e) => (e as Error).message);
    return { ...info, decode };
  };
  const good = (c: any, f: any, min: number, max: number) => f.width === 1280 && f.height === 800 && c.durationSeconds >= min && c.durationSeconds <= max && Math.abs(f.durationSeconds - c.durationSeconds) < 0.35 && f.decode === 'ok' && c.audioTracks.length > 0;
  const game = { exe: 'testgame.exe', name: 'Test game' };
  const realCurrent = kine.games.current.bind(kine.games);
  const classicFirst = kine.capture.engine;
  kine.games.current = () => game;
  await kine.prepareNativeVideo();
  const direct = await until(() => kine.capture.engine === 'direct' && kine.capture.state === 'on', 25000);
  await sleep(8000);
  const one = await kine.capture.makeClip(6, dir, 'Test game');
  const oneFacts = await facts(one.file);
  await sleep(3000);
  // Druhý klip sahá přes hranici předchozího (dvě generace v jednom souboru).
  const two = await kine.capture.makeClip(6, dir, 'Test game');
  const twoFacts = await facts(two.file);
  await kine.capture.startRecording('Test game');
  await sleep(6500);
  const rec = (await kine.capture.stopRecording(dir))[0];
  const recFacts = await facts(rec.file);
  // Pád programu: snímání jede dál (jednou se zkusí znovu, podruhé už zůstane Chromium).
  const kill = () => {
    const pid = kine.capture.generations[kine.capture.generations.length - 1]?.native?.pid;
    if (pid) process.kill(pid, 'SIGKILL');
    return !!pid;
  };
  const killed = kill();
  const back = await until(() => kine.nativeFails === 1 && kine.capture.state === 'on' && kine.capture.engine === 'direct', 25000);
  await sleep(1500);
  kill();
  const gaveUp = await until(() => kine.nativeFails === 2 && kine.capture.state === 'on' && kine.capture.engine === 'classic', 25000);
  await sleep(5000);
  const three = await kine.capture.makeClip(4, dir, 'Test game');
  const stays = kine.capture.engine === 'classic';
  // Konec hry: po minutě zpátky na snímání přes Chromium.
  kine.nativeFails = 0;
  await until(() => kine.capture.engine === 'direct' && kine.capture.state === 'on', 25000);
  kine.games.current = () => null;
  await sleep(4000);
  const keeps = kine.capture.engine === 'direct';
  kine.nativeIdleSince = Date.now() - 61000;
  const after = await until(() => kine.capture.engine === 'classic' && kine.capture.state === 'on', 20000);
  // Obraz přestane chodit (program stojí, ale žije): do pár vteřin zpátky na Chromium.
  kine.nativeFails = 0;
  kine.games.current = () => game;
  kine.awaySince = null;
  await until(() => kine.capture.engine === 'direct' && kine.capture.state === 'on', 25000);
  await sleep(1500);
  const frozen = kine.capture.generations[kine.capture.generations.length - 1]?.native?.pid;
  if (frozen) process.kill(frozen, 'SIGSTOP');
  const stallSeen = !!frozen && (await until(() => kine.nativeFails === 1, 25000));
  await until(() => kine.capture.state === 'on', 25000);
  kine.nativeFails = 0;
  // Celá hra: s novou hrou se zápas začne nahrávat sám, jednou za hru.
  kine.settings.update({ recordMode: 'match' });
  kine.sessionId = 'match-test';
  kine.games.current = () => game;
  const matchStarted = await until(() => !!kine.capture.recordingInfo(), 40000);
  const matchEngine = kine.capture.engine;
  await sleep(4000);
  await kine.toggleRecording();
  await sleep(5000);
  const matchOnce = !kine.capture.recordingInfo();
  kine.settings.update({ recordMode: 'clips' });
  kine.games.current = realCurrent;
  result.match = { stallSeen, matchStarted, matchEngine, matchOnce };
  result.native = { classicFirst, direct, one: { s: one.durationSeconds, tracks: one.audioTracks, ...oneFacts }, two: { s: two.durationSeconds, ...twoFacts }, rec: { s: rec.durationSeconds, ...recFacts }, killed, back, gaveUp, three: three.durationSeconds, stays, keeps, after };
  result.ok = classicFirst === 'classic' && direct && good(one, oneFacts, 5, 8.6) && good(two, twoFacts, 5, 8.6) && good(rec, recFacts, 5.5, 10) && killed && back && gaveUp && three.durationSeconds > 3 && stays && keeps && after && stallSeen && matchStarted && matchEngine === 'direct' && matchOnce;
}
