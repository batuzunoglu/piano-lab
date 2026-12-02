import { pitch } from "./pitch";
export class AttackGate {
  private last: number | null = null;
  private stable: number | null = null;
  private frames = 0;
  private releases = 0;
  private peak = 0;
  private gate = 0;
  feed(n: number | null, rms: number, time: number) {
    if (n === null) {
      if (++this.releases >= 3) {
        this.last = null;
        this.stable = null;
        this.frames = 0;
        this.peak = 0;
      }
      return false;
    }
    this.releases = 0;
    this.frames = this.stable === n ? this.frames + 1 : 1;
    this.stable = n;
    const attack =
      this.last === n &&
      this.peak > 0 &&
      rms > this.peak * 2.7 &&
      time - this.gate > 250;
    this.peak = this.peak ? this.peak * 0.82 + rms * 0.18 : rms;
    if (this.frames >= 2 && (this.last !== n || attack)) {
      this.last = n;
      this.gate = time;
      return true;
    }
    return false;
  }
}
export class MicrophoneInput {
  private stream?: MediaStream;
  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private analyser?: AnalyserNode;
  private raf = 0;
  private generation = 0;
  private gate = new AttackGate();
  running = false;
  constructor(
    private onNote: (n: number) => void,
    private onLevel: (rms: number, n: number | null) => void,
    private blocked: () => boolean,
  ) {}
  async start(
    devices:
      Pick<MediaDevices, "getUserMedia"> | undefined = navigator.mediaDevices,
  ) {
    const generation = ++this.generation;
    if (!devices?.getUserMedia)
      throw Error("Mikrofon için localhost veya HTTPS kullanın.");
    try {
      const stream = await devices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
      if (generation !== this.generation) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.context = new AudioContext();
      await this.context.resume();
      if (generation !== this.generation) return;
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 8192;
      this.source = this.context.createMediaStreamSource(stream);
      this.source.connect(this.analyser);
      this.running = true;
      this.gate = new AttackGate();
      const data = new Float32Array(8192);
      let last = 0;
      const listen = (now: number) => {
        if (!this.running || !this.analyser || !this.context) return;
        this.raf = requestAnimationFrame(listen);
        if (now - last < 65) return;
        last = now;
        this.analyser.getFloatTimeDomainData(data);
        const rms = Math.sqrt(
          data.reduce((s, x) => s + x * x, 0) / data.length,
        );
        if (this.blocked()) {
          this.onLevel(rms, null);
          return;
        }
        const p = pitch(data, this.context.sampleRate);
        const n = p ? Math.round(69 + 12 * Math.log2(p.f / 440)) : null;
        const valid =
          p &&
          n !== null &&
          n >= 21 &&
          n <= 98 &&
          Math.abs(1200 * Math.log2(p.f / (440 * 2 ** ((n - 69) / 12)))) <= 45
            ? n
            : null;
        this.onLevel(rms, valid);
        if (this.gate.feed(valid, rms, now) && valid !== null)
          this.onNote(valid);
      };
      this.raf = requestAnimationFrame(listen);
    } catch (e) {
      this.stop();
      throw Error(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Mikrofon izni alınamadı. Tarayıcı ve macOS ayarlarını kontrol edin."
          : "Mikrofon açılamadı. Ekran klavyesiyle devam edebilirsiniz.",
      );
    }
  }
  stop() {
    this.generation++;
    this.running = false;
    cancelAnimationFrameSafe(this.raf);
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.context?.close();
    this.stream = undefined;
    this.context = undefined;
    this.analyser = undefined;
    this.gate = new AttackGate();
  }
}
const cancelAnimationFrameSafe = (id: number) => {
  if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(id);
};
