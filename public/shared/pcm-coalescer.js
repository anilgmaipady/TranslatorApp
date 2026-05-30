/** Batches small PCM chunks to cut message overhead and playback scheduling gaps. */
export class PcmCoalescer {
  constructor(onFlush, { maxWaitMs = 25, maxBytes = 4096 } = {}) {
    this.onFlush = onFlush;
    this.maxWaitMs = maxWaitMs;
    this.maxBytes = maxBytes;
    this.parts = [];
    this.byteLength = 0;
    this.timer = null;
  }

  push(arrayBuffer) {
    if (!arrayBuffer?.byteLength) return;
    this.parts.push(new Uint8Array(arrayBuffer));
    this.byteLength += arrayBuffer.byteLength;
    if (this.byteLength >= this.maxBytes) {
      this.flush();
      return;
    }
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.maxWaitMs);
    }
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.byteLength === 0) return;

    const merged = new Uint8Array(this.byteLength);
    let offset = 0;
    for (const part of this.parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    this.parts = [];
    this.byteLength = 0;
    this.onFlush(merged.buffer);
  }

  reset() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.parts = [];
    this.byteLength = 0;
  }
}
