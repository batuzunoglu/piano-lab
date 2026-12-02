import type { NoteEvent } from "../types";
/** Standard MIDI File 0/1, PPQ beats. Tempo selection belongs to the practice UI. */
export function parseMidi(buffer: ArrayBuffer): NoteEvent[] {
  if (buffer.byteLength > 2e6) throw Error("Dosya en fazla 2 MB olabilir.");
  const a = new Uint8Array(buffer),
    v = new DataView(buffer);
  let i = 0;
  const str = (p: number, n: number) =>
    String.fromCharCode(...a.slice(p, p + n));
  const fail = () => {
    throw Error("Eksik veya geçersiz MIDI dosyası.");
  };
  if (a.length < 14 || str(0, 4) !== "MThd") return fail();
  const h = v.getUint32(4),
    format = v.getUint16(8),
    tracks = v.getUint16(10),
    division = v.getUint16(12);
  if (
    h < 6 ||
    8 + h > a.length ||
    format > 1 ||
    !tracks ||
    (format === 0 && tracks !== 1) ||
    !division ||
    division & 0x8000
  )
    throw Error("Yalnızca PPQ tabanlı MIDI format 0/1 desteklenir.");
  i = 8 + h;
  const out: NoteEvent[] = [];
  for (let tr = 0; tr < tracks; tr++) {
    if (i + 8 > a.length || str(i, 4) !== "MTrk") return fail();
    const end = i + 8 + v.getUint32(i + 4);
    i += 8;
    if (end > a.length) return fail();
    let tick = 0,
      run = 0;
    const active = new Map<string, number[]>();
    const byte = () => {
      if (i >= end) return fail();
      return a[i++];
    };
    const vlq = () => {
      let val = 0;
      for (let k = 0; k < 4; k++) {
        const z = byte();
        val = val * 128 + (z & 127);
        if (!(z & 128)) return val;
      }
      return fail();
    };
    while (i < end) {
      tick += vlq();
      let s = byte();
      if (s < 128) {
        if (!run) return fail();
        i--;
        s = run;
      } else if (s < 240) run = s;
      if (s === 255) {
        byte();
        const len = vlq();
        if (i + len > end) return fail();
        i += len;
        continue;
      }
      if (s === 240 || s === 247) {
        run = 0;
        const len = vlq();
        if (i + len > end) return fail();
        i += len;
        continue;
      }
      if (s >= 240) return fail();
      const type = s >> 4,
        ch = s & 15,
        p = byte(),
        q = type === 12 || type === 13 ? 0 : byte();
      if (p > 127 || q > 127) return fail();
      if (ch === 9 || !(type === 8 || type === 9)) continue;
      const key = ch + ":" + p,
        queue = active.get(key) || [];
      if (type === 9 && q > 0) {
        queue.push(tick);
        active.set(key, queue);
      } else if (queue.length) {
        const start = queue.shift()!;
        if (p >= 21 && p <= 108)
          out.push({
            n: p,
            t: start / division,
            d: Math.max(0.125, (tick - start) / division),
            hand: p < 60 ? "L" : "R",
            f: 0,
          });
        if (!queue.length) active.delete(key);
      }
      if (out.length > 5000) throw Error("En fazla 5000 nota desteklenir.");
    }
  }
  if (!out.length) throw Error("Çalınabilir nota bulunamadı.");
  const start = Math.min(...out.map((e) => e.t));
  return out
    .map((e) => ({ ...e, t: e.t - start }))
    .sort((a, b) => a.t - b.t || a.n - b.n);
}
