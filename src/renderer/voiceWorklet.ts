/**
 * AudioWorklet snímací stránky pro hlasové povely: mikrofon hráče na mono
 * 16 kHz po kouscích 100 ms (1600 vzorků). Běží ve zvukovém vlákně
 * Chromia, takže hlavní vlákno stránky (recordery, kousky do ffmpeg) se
 * tím nezdržuje.
 *
 * Převzorkování: klouzavý průměr (aby nad 8 kHz nic nezůstalo a
 * "nepřeskakovalo" do řeči) a lineární prolnutí v místech nových vzorků.
 * Na hledání pár slov to stačí - model si z toho stejně bere jen
 * 80 pásem do 8 kHz.
 */
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const OUT_RATE = 16000;
const CHUNK = 1600;

class KineVoiceTap extends AudioWorkletProcessor {
  private readonly ratio = sampleRate / OUT_RATE;
  private readonly boxSize = Math.max(1, Math.round(sampleRate / OUT_RATE));
  private readonly box = new Float32Array(Math.max(1, Math.round(sampleRate / OUT_RATE)));
  private boxSum = 0;
  private boxIdx = 0;
  /** Poloha dalšího výstupního vzorku vůči začátku bloku (-1 = poslední vzorek minulého bloku). */
  private next = 0;
  private last = 0;
  private filtered = new Float32Array(128);
  private out = new Float32Array(CHUNK);
  private outLen = 0;

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const n = input[0].length;
    if (this.filtered.length < n) this.filtered = new Float32Array(n);
    const channels = input.length;
    for (let i = 0; i < n; i++) {
      let x = 0;
      for (let c = 0; c < channels; c++) x += input[c][i] ?? 0;
      x /= channels;
      this.boxSum += x - this.box[this.boxIdx];
      this.box[this.boxIdx] = x;
      this.boxIdx = (this.boxIdx + 1) % this.boxSize;
      this.filtered[i] = this.boxSum / this.boxSize;
    }
    while (this.next < n - 1) {
      const i0 = Math.floor(this.next);
      const f = this.next - i0;
      const a = i0 < 0 ? this.last : this.filtered[i0];
      const b = this.filtered[i0 + 1];
      this.out[this.outLen++] = a + (b - a) * f;
      if (this.outLen === CHUNK) {
        const chunk = this.out;
        this.port.postMessage(chunk, [chunk.buffer]);
        this.out = new Float32Array(CHUNK);
        this.outLen = 0;
      }
      this.next += this.ratio;
    }
    this.next -= n;
    this.last = this.filtered[n - 1];
    return true;
  }
}

registerProcessor('kine-voice-tap', KineVoiceTap);
