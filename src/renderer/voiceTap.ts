/**
 * Hlasové povely ve snímací stránce: odbočka z mikrofonu hráče (jen
 * mikrofon - zvuk hry a hlasy kamarádů z Discordu se sem nedostanou).
 *
 * Do záznamu z Web Audia nic nejde (mikrofon do klipu nahrává vlastní
 * MediaRecorder, viz capture.ts) - tohle je jen kopie pro rozpoznávání.
 * Zvukové vlákno (voiceWorklet.ts) dělá 16 kHz kousky po 100 ms, stránka
 * je jen pošle hlavnímu procesu a ten procesu s modelem (voiceWorker.ts).
 * Kontext bez výstupního zařízení (sinkId 'none') - nic se nepřehrává.
 */
export class VoiceTap {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private track: MediaStreamTrack | null = null;

  constructor(private readonly send: (samples: ArrayBuffer, wall: number) => void) {}

  /** Na tomhle mikrofonu už běží. */
  runsOn(track: MediaStreamTrack | null): boolean {
    return !!track && this.track === track && !!this.ctx;
  }

  async start(track: MediaStreamTrack): Promise<void> {
    this.stop();
    this.track = track;
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ latencyHint: 'playback', sinkId: { type: 'none' } } as AudioContextOptions);
    } catch {
      ctx = new AudioContext({ latencyHint: 'playback' });
    }
    this.ctx = ctx;
    try {
      await ctx.audioWorklet.addModule('./voiceWorklet.js');
      if (this.ctx !== ctx) return;
      const node = new AudioWorkletNode(ctx, 'kine-voice-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      node.port.onmessage = (e: MessageEvent) => {
        const chunk = e.data as Float32Array;
        if (!(chunk instanceof Float32Array) || chunk.length === 0) return;
        // Čas prvního vzorku kousku (hodiny počítače) - podle něj se pak v klipu ztlumí vyslovený povel.
        const latency = ((ctx.baseLatency || 0) + (chunk.length / 16000)) * 1000;
        this.send(chunk.buffer as ArrayBuffer, Date.now() - latency);
      };
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(node);
      // Výstup worklet nepíše (ticho); připojení k cíli jen drží graf v běhu (cíl bez zařízení).
      node.connect(ctx.destination);
      this.node = node;
      this.source = source;
      if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    } catch (e) {
      this.stop();
      throw e;
    }
  }

  stop(): void {
    try {
      this.source?.disconnect();
      this.node?.disconnect();
      if (this.node) this.node.port.onmessage = null;
    } catch {
      // nevadí
    }
    const ctx = this.ctx;
    this.ctx = null;
    this.node = null;
    this.source = null;
    this.track = null;
    if (ctx) void ctx.close().catch(() => undefined);
  }
}
