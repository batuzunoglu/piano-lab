export interface DecodedWav {
  samples: Float32Array;
  sampleRate: number;
  channels: number;
  bitDepth: number;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

/**
 * Decodes PCM (8/16/24/32-bit) or IEEE float (32-bit) WAV files to mono Float32Array [-1, 1].
 */
export function decodeWav(buffer: ArrayBuffer | Uint8Array): DecodedWav {
  const bytes =
    buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 44) {
    throw Error("Invalid WAV file: header too short.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== "RIFF" || readAscii(view, 8, 4) !== "WAVE") {
    throw Error("Invalid WAV file: missing RIFF/WAVE header.");
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyOffset = offset + 8;
    if (bodyOffset + chunkSize > bytes.byteLength) {
      if (chunkId === "data") {
        dataOffset = bodyOffset;
        dataSize = bytes.byteLength - bodyOffset;
      }
      break;
    }

    if (chunkId === "fmt " && chunkSize >= 16) {
      audioFormat = view.getUint16(bodyOffset, true);
      channels = view.getUint16(bodyOffset + 2, true);
      sampleRate = view.getUint32(bodyOffset + 4, true);
      bitDepth = view.getUint16(bodyOffset + 14, true);
      if (audioFormat === 65534 && chunkSize >= 40) {
        audioFormat = view.getUint16(bodyOffset + 24, true);
      }
    } else if (chunkId === "data") {
      dataOffset = bodyOffset;
      dataSize = chunkSize;
    }

    offset = bodyOffset + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || !channels || !sampleRate || !bitDepth) {
    throw Error("Invalid WAV file: missing fmt or data chunk.");
  }

  const bytesPerSample = bitDepth / 8;
  const frameSize = channels * bytesPerSample;
  if (!Number.isInteger(bytesPerSample) || frameSize <= 0) {
    throw Error(`Unsupported WAV bit depth: ${bitDepth}`);
  }
  const frameCount = Math.floor(dataSize / frameSize);
  const samples = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let mono = 0;
    const frameBase = dataOffset + i * frameSize;
    for (let ch = 0; ch < channels; ch++) {
      const pos = frameBase + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitDepth === 32) {
        val = view.getFloat32(pos, true);
      } else if (audioFormat === 1 && bitDepth === 16) {
        val = view.getInt16(pos, true) / 32768;
      } else if (audioFormat === 1 && bitDepth === 24) {
        const b0 = view.getUint8(pos);
        const b1 = view.getUint8(pos + 1);
        const b2 = view.getUint8(pos + 2);
        let raw = b0 | (b1 << 8) | (b2 << 16);
        if (raw & 0x800000) raw |= ~0xffffff;
        val = raw / 8388608;
      } else if (audioFormat === 1 && bitDepth === 32) {
        val = view.getInt32(pos, true) / 2147483648;
      } else if (audioFormat === 1 && bitDepth === 8) {
        val = (view.getUint8(pos) - 128) / 128;
      } else {
        throw Error(
          `Unsupported WAV encoding: format=${audioFormat}, bitDepth=${bitDepth}`,
        );
      }
      mono += val;
    }
    samples[i] = mono / channels;
  }

  return { samples, sampleRate, channels, bitDepth };
}

/**
 * Encodes mono Float32Array [-1, 1] into a 16-bit PCM WAV buffer.
 */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataSize = samples.length * 2;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      44 + i * 2,
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767),
      true,
    );
  }
  return out;
}
