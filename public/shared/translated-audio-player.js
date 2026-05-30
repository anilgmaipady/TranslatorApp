const DEFAULT_SAMPLE_RATE = 16000;

/**
 * Smooth PCM playback with a small jitter buffer — avoids gaps from tiny Azure/WebRTC chunks.
 */
export class TranslatedAudioPlayer {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
    this.minLatencyMs = options.minLatencyMs ?? 40;
    this.maxLatencyMs = options.maxLatencyMs ?? 400;
    this.scheduleAheadMs = options.scheduleAheadMs ?? 100;
    this.frameMs = options.frameMs ?? 10;

    this.minFrameSamples = Math.max(160, Math.floor((this.sampleRate * this.frameMs) / 1000));

    this.audioContext = null;
    this.gainNode = null;
    this.contextReady = null;

    this.pendingParts = [];
    this.pendingSamples = 0;
    this.nextStartTime = 0;
    this.started = false;
    this.scheduling = false;
  }

  async ensureContext() {
    if (!this.contextReady) {
      this.contextReady = (async () => {
        this.audioContext = new AudioContext({ sampleRate: this.sampleRate });
        this.gainNode = this.audioContext.createGain();
        this.gainNode.connect(this.audioContext.destination);
        if (this.audioContext.state === "suspended") {
          await this.audioContext.resume();
        }
      })();
    }
    await this.contextReady;
  }

  playPcmChunk(arrayBuffer) {
    if (!arrayBuffer?.byteLength) return;

    const samples = new Int16Array(arrayBuffer);
    if (samples.length === 0) return;

    this.pendingParts.push(samples);
    this.pendingSamples += samples.length;
    this.trimQueue();

    void this.ensureContext().then(async () => {
      if (this.audioContext?.state === "suspended") {
        await this.audioContext.resume();
      }
      this.schedule();
    });
  }

  trimQueue() {
    const maxSamples = Math.floor((this.sampleRate * this.maxLatencyMs) / 1000);
    while (this.pendingSamples > maxSamples && this.pendingParts.length > 0) {
      const dropped = this.pendingParts.shift();
      this.pendingSamples -= dropped.length;
      if (this.audioContext) {
        const now = this.audioContext.currentTime;
        this.nextStartTime = Math.min(this.nextStartTime, now + 0.04);
      }
    }
  }

  pullSamples(count) {
    if (this.pendingSamples < count) return null;

    const out = new Float32Array(count);
    let filled = 0;

    while (filled < count && this.pendingParts.length > 0) {
      const head = this.pendingParts[0];
      const need = count - filled;

      if (head.length <= need) {
        for (let i = 0; i < head.length; i++) {
          out[filled++] = head[i] / 32768;
        }
        this.pendingParts.shift();
      } else {
        for (let i = 0; i < need; i++) {
          out[filled++] = head[i] / 32768;
        }
        this.pendingParts[0] = head.slice(need);
      }
    }

    this.pendingSamples -= count;
    return out;
  }

  schedule() {
    if (this.scheduling || !this.audioContext) return;
    this.scheduling = true;

    const ctx = this.audioContext;
    const now = ctx.currentTime;
    const frameSamples = this.minFrameSamples ?? Math.max(160, Math.floor((this.sampleRate * this.frameMs) / 1000));
    const minSamples = Math.floor((this.sampleRate * this.minLatencyMs) / 1000);
    const targetAhead = this.scheduleAheadMs / 1000;

    if (!this.started) {
      if (this.pendingSamples < minSamples) {
        this.scheduling = false;
        return;
      }
      this.started = true;
      this.nextStartTime = now + this.minLatencyMs / 1000;
    }

    while (this.nextStartTime < now + targetAhead) {
      const samples = this.pullSamples(frameSamples);
      if (!samples) {
        if (this.nextStartTime < now - 0.08) {
          this.started = false;
          this.nextStartTime = 0;
        }
        break;
      }

      const buffer = ctx.createBuffer(1, samples.length, this.sampleRate);
      buffer.copyToChannel(samples, 0);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.gainNode);

      const startAt = Math.max(this.nextStartTime, now + 0.004);
      source.start(startAt);
      this.nextStartTime = startAt + buffer.duration;
    }

    this.scheduling = false;

    if (this.pendingSamples >= frameSamples && this.nextStartTime < ctx.currentTime + targetAhead) {
      this.schedule();
    }
  }

  reset() {
    this.pendingParts = [];
    this.pendingSamples = 0;
    this.nextStartTime = 0;
    this.started = false;
    this.scheduling = false;
  }

  /** Buffered audio waiting to play — used to cap conversational latency. */
  getBufferedMs() {
    return samplesToMs(this.pendingSamples, this.sampleRate);
  }
}

function samplesToMs(samples, sampleRate) {
  return (samples / sampleRate) * 1000;
}
