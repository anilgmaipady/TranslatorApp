import { CONVERSATION_AUDIO } from "./conversation-audio.js";
import { getPipelineDebug } from "./pipeline-debug.js";

/**
 * Feeds translated PCM into a MediaStreamDestination for WebRTC audio tracks.
 * Queues audio until the voice link is ready; never drops on schedule overflow.
 */
export class StreamingPcmSender {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate ?? CONVERSATION_AUDIO.sampleRate;
    this.maxScheduleAheadSec =
      (options.maxScheduleAheadMs ?? CONVERSATION_AUDIO.webrtc.maxScheduleAheadMs) / 1000;

    this.context = null;
    this.gain = null;
    this.destination = null;
    this.nextStartTime = 0;
    this.bytesScheduled = 0;
    this.contextReady = null;
    this.pendingQueue = [];
    this.voiceLinkReady = false;
    this.keepAliveSource = null;
  }

  async ensureContext() {
    if (!this.contextReady) {
      this.contextReady = (async () => {
        this.context = new AudioContext({
          sampleRate: this.sampleRate,
          latencyHint: "interactive",
        });
        this.gain = this.context.createGain();
        this.gain.gain.value = 1;
        this.destination = this.context.createMediaStreamDestination();
        this.gain.connect(this.destination);
        await this.resumeContext();
        this.startKeepAlive();
      })();
    }
    await this.contextReady;
  }

  async resumeContext() {
    if (this.context?.state === "suspended") {
      await this.context.resume();
    }
  }

  startKeepAlive() {
    if (!this.context || this.keepAliveSource) return;
    const buffer = this.context.createBuffer(1, 160, this.sampleRate);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(this.gain);
    source.start();
    this.keepAliveSource = source;
  }

  getMediaStream() {
    return this.destination?.stream ?? null;
  }

  getBytesScheduled() {
    return this.bytesScheduled;
  }

  setVoiceLinkReady(ready) {
    this.voiceLinkReady = ready;
    getPipelineDebug()?.setState("voiceLinkReady", ready);
    getPipelineDebug()?.event("webrtc", ready ? "Voice link ready — flushing PCM queue" : "Voice link paused", ready ? "success" : "info");
    if (ready) {
      this.resetSchedule();
      this.flushPendingQueue();
    }
  }

  pushPcm(arrayBuffer) {
    if (!arrayBuffer?.byteLength) return;
    if (!this.voiceLinkReady) {
      if (this.pendingQueue.length < 256) {
        this.pendingQueue.push(arrayBuffer.slice(0));
        getPipelineDebug()?.recordPcmToWebRtc(arrayBuffer.byteLength, { queued: true });
      }
      return;
    }
    void this.schedulePcm(arrayBuffer);
  }

  flushPendingQueue() {
    const queued = this.pendingQueue.splice(0);
    for (const buffer of queued) {
      void this.schedulePcm(buffer);
    }
  }

  async schedulePcm(arrayBuffer) {
    await this.ensureContext();
    await this.resumeContext();

    const samples = new Int16Array(arrayBuffer);
    if (samples.length === 0) return;

    const floats = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      floats[i] = samples[i] / 32768;
    }

    const buffer = this.context.createBuffer(1, floats.length, this.sampleRate);
    buffer.copyToChannel(floats, 0);

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);

    const now = this.context.currentTime;
    const minStart = now + 0.008;
    if (this.nextStartTime < minStart) {
      this.nextStartTime = minStart;
    }

    // Cap lookahead but keep audio — compress timeline instead of dropping.
    const maxEnd = now + this.maxScheduleAheadSec;
    if (this.nextStartTime > maxEnd) {
      this.nextStartTime = maxEnd;
    }

    source.start(this.nextStartTime);
    this.nextStartTime += buffer.duration;
    this.bytesScheduled += arrayBuffer.byteLength;
    getPipelineDebug()?.recordPcmToWebRtc(arrayBuffer.byteLength);
  }

  resetSchedule() {
    this.nextStartTime = 0;
  }

  async close() {
    this.pendingQueue = [];
    this.voiceLinkReady = false;
    this.resetSchedule();
    this.bytesScheduled = 0;
    if (this.keepAliveSource) {
      try {
        this.keepAliveSource.stop();
      } catch {
        /* ignore */
      }
      this.keepAliveSource = null;
    }
    if (this.context) {
      await this.context.close().catch(() => {});
    }
    this.context = null;
    this.gain = null;
    this.destination = null;
    this.contextReady = null;
  }
}
