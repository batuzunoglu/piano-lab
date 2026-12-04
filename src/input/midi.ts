export interface MidiOptions {
  onNoteOff?: (n: number) => void;
  onSustain?: (active: boolean) => void;
}

export class MidiInput {
  held = new Set<number>();
  private access?: MIDIAccess;
  private generation = 0;
  constructor(
    private onNote: (n: number, velocity?: number, timestampMs?: number) => void,
    private onHeld: (held: Set<number>) => void,
    private status: (s: string) => void,
    private options: MidiOptions = {},
  ) {}
  message(data: ArrayLike<number>, timestampMs?: number) {
    const [status, n, v] = Array.from(data),
      command = status & 240;
    if (command === 176 && n === 64) {
      this.options.onSustain?.(v >= 64);
      return;
    }
    if (command === 128 || (command === 144 && v === 0)) {
      if (this.held.delete(n)) {
        this.options.onNoteOff?.(n);
      }
      this.onHeld(new Set(this.held));
      return;
    }
    if (command !== 144 || !v || this.held.has(n)) return;
    this.held.add(n);
    this.onHeld(new Set(this.held));
    this.onNote(n, v / 127, timestampMs);
  }
  clear() {
    const prev = Array.from(this.held);
    this.held.clear();
    for (const n of prev) {
      this.options.onNoteOff?.(n);
    }
    this.options.onSustain?.(false);
    this.onHeld(new Set());
  }
  async connect() {
    if (!navigator.requestMIDIAccess) {
      this.status("Web MIDI desteklenmiyor. Chrome kullanın.");
      return;
    }
    const generation = ++this.generation;
    try {
      const access = await navigator.requestMIDIAccess();
      if (generation !== this.generation) return;
      this.access = access;
      const bind = () => {
        this.clear();
        for (const input of access.inputs.values())
          input.onmidimessage = (e) => {
            if (e.data) this.message(e.data, e.timeStamp);
          };
        this.status(
          access.inputs.size
            ? `${access.inputs.size} MIDI girişi bağlı`
            : "MIDI klavye bulunamadı",
        );
      };
      access.onstatechange = bind;
      bind();
    } catch {
      this.status("MIDI izni alınamadı. Ekran klavyesini kullanabilirsiniz.");
    }
  }
  dispose() {
    this.generation++;
    if (this.access) {
      this.access.onstatechange = null;
      for (const input of this.access.inputs.values())
        input.onmidimessage = null;
    }
    this.clear();
  }
}
