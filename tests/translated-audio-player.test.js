import { describe, it, expect, beforeEach, vi } from "vitest";
import { TranslatedAudioPlayer } from "../public/shared/translated-audio-player.js";

function installMockAudioContext() {
  class MockBuffer {
    constructor(channels, length, sampleRate) {
      this.length = length;
      this.sampleRate = sampleRate;
      this.duration = length / sampleRate;
      this._data = new Float32Array(length);
    }
    copyToChannel(data) {
      this._data.set(data);
    }
  }

  class MockSource {
    start(at) {
      this.startedAt = at;
    }
    connect() {}
  }

  global.AudioContext = class {
    constructor(opts) {
      this.sampleRate = opts?.sampleRate ?? 44100;
      this.currentTime = 0;
      this.state = "running";
      this.destination = {};
    }
    createGain() {
      return { connect: vi.fn() };
    }
    createBuffer(_ch, len, rate) {
      return new MockBuffer(1, len, rate);
    }
    createBufferSource() {
      return new MockSource();
    }
    async resume() {}
  };
}

describe("TranslatedAudioPlayer", () => {
  beforeEach(() => {
    installMockAudioContext();
  });

  it("buffers audio before starting playback", async () => {
    const player = new TranslatedAudioPlayer({
      sampleRate: 16000,
      minLatencyMs: 60,
      frameMs: 25,
    });

    player.playPcmChunk(new Int16Array(100).buffer);
    expect(player.pendingSamples).toBe(100);
    expect(player.started).toBe(false);

    const enough = new Int16Array(1600).fill(1000);
    player.playPcmChunk(enough.buffer);
    await player.ensureContext();
    player.schedule();

    expect(player.started).toBe(true);
  });

  it("pullSamples splits across queued parts", () => {
    const player = new TranslatedAudioPlayer({ sampleRate: 16000, minLatencyMs: 0 });
    player.pendingParts = [new Int16Array([1, 2]), new Int16Array([3, 4, 5])];
    player.pendingSamples = 5;

    const pulled = player.pullSamples(4);
    expect(Array.from(pulled)).toEqual([1 / 32768, 2 / 32768, 3 / 32768, 4 / 32768]);
    expect(player.pendingParts).toHaveLength(1);
    expect(player.pendingParts[0].length).toBe(1);
    expect(player.pendingSamples).toBe(1);
  });

  it("trimQueue drops excess latency", () => {
    const player = new TranslatedAudioPlayer({
      sampleRate: 16000,
      maxLatencyMs: 100,
    });
    player.audioContext = { currentTime: 1 };
    player.pendingParts = [new Int16Array(2000)];
    player.pendingSamples = 2000;
    player.nextStartTime = 5;

    player.trimQueue();
    expect(player.pendingSamples).toBeLessThanOrEqual(1600);
  });

  it("reset clears queue state", () => {
    const player = new TranslatedAudioPlayer();
    player.pendingParts = [new Int16Array([1])];
    player.pendingSamples = 1;
    player.started = true;
    player.reset();
    expect(player.pendingSamples).toBe(0);
    expect(player.started).toBe(false);
  });

  it("getBufferedMs reports queued audio duration", () => {
    const player = new TranslatedAudioPlayer({ sampleRate: 16000 });
    player.pendingSamples = 1600;
    expect(player.getBufferedMs()).toBeCloseTo(100, 1);
  });
});
