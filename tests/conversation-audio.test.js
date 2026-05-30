import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  CONVERSATION_AUDIO,
  ConversationAudioPipeline,
  applyConversationAzureAudioProperties,
  createConversationCoalescers,
  createConversationPlayer,
  msToSamples,
  samplesToMs,
  simulateAzureMicroChunks,
} from "../public/shared/conversation-audio.js";

const scheduledSegments = [];

function installSchedulingAudioContext() {
  class MockBuffer {
    constructor(_channels, length, sampleRate) {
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
    constructor() {
      this.buffer = null;
    }
    start(at) {
      scheduledSegments.push({
        start: at,
        end: at + (this.buffer?.duration ?? 0),
        duration: this.buffer?.duration ?? 0,
      });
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

function maxGapMs(segments) {
  if (segments.length < 2) return 0;
  let maxGap = 0;
  for (let i = 1; i < segments.length; i++) {
    const gap = segments[i].start - segments[i - 1].end;
    if (gap > maxGap) maxGap = gap;
  }
  return maxGap * 1000;
}

describe("CONVERSATION_AUDIO tuning", () => {
  it("targets conversational latency bounds", () => {
    const { player, coalescer } = CONVERSATION_AUDIO;
    expect(player.minLatencyMs).toBeLessThanOrEqual(80);
    expect(player.maxLatencyMs).toBeLessThanOrEqual(500);
    expect(player.frameMs).toBeGreaterThanOrEqual(10);
    expect(coalescer.send.maxWaitMs).toBeLessThanOrEqual(15);
    expect(samplesToMs(coalescer.send.maxBytes / 2)).toBeLessThanOrEqual(25);
  });

  it("uses 16 kHz mono PCM for predictable playback", () => {
    expect(CONVERSATION_AUDIO.sampleRate).toBe(16000);
    expect(CONVERSATION_AUDIO.azure.synthOutputFormat).toBe("raw-16khz-16bit-mono-pcm");
  });

  it("uses short phrase silence for turn-taking", () => {
    expect(Number(CONVERSATION_AUDIO.azure.segmentationSilenceTimeoutMs)).toBeLessThanOrEqual(400);
  });

  it("targets ~20 ms wire frames for VoIP-style streaming", () => {
    expect(CONVERSATION_AUDIO.frameBytes).toBe(640);
    expect(CONVERSATION_AUDIO.coalescer.send.maxBytes).toBeLessThanOrEqual(640);
  });
});

describe("simulateAzureMicroChunks", () => {
  it("produces many small chunks like live synthesis", () => {
    const chunks = simulateAzureMicroChunks(500, 10);
    expect(chunks.length).toBeGreaterThan(30);
    for (const chunk of chunks) {
      expect(new Int16Array(chunk).length).toBeLessThanOrEqual(msToSamples(10) + 1);
    }
  });

  it("covers the requested duration without sample loss", () => {
    const chunks = simulateAzureMicroChunks(250, 10);
    const totalSamples = chunks.reduce((sum, c) => sum + new Int16Array(c).length, 0);
    expect(totalSamples).toBe(msToSamples(250));
  });
});

describe("createConversationCoalescers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("batches micro-chunks before send/play for smoother conversation", () => {
    const sent = [];
    const played = [];
    const { send, play } = createConversationCoalescers({
      onSend: (buf) => sent.push(buf),
      onPlay: (buf) => played.push(buf),
    });

    const micro = simulateAzureMicroChunks(200, 10);
    for (const chunk of micro) {
      send.push(chunk);
      play.push(chunk);
    }

    vi.advanceTimersByTime(CONVERSATION_AUDIO.coalescer.send.maxWaitMs);
    vi.runAllTimers();

    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThanOrEqual(micro.length);
    expect(played.length).toBeGreaterThan(0);
    expect(played.length).toBeLessThanOrEqual(micro.length);
  });

  it("preserves sample order across merged batches", () => {
    const sent = [];
    const { send } = createConversationCoalescers({ onSend: (buf) => sent.push(buf) });

    send.push(new Int16Array([1, 2]).buffer);
    send.push(new Int16Array([3, 4]).buffer);
    send.flush();

    expect(new Int16Array(sent[0])).toEqual(new Int16Array([1, 2, 3, 4]));
  });
});

describe("ConversationAudioPipeline", () => {
  beforeEach(() => {
    scheduledSegments.length = 0;
    installSchedulingAudioContext();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reduces wire traffic vs raw Azure micro-chunks", () => {
    const pipeline = new ConversationAudioPipeline();
    const micro = simulateAzureMicroChunks(400, 10);

    for (const chunk of micro) {
      pipeline.pushFromAzure(chunk);
    }
    pipeline.flush();

    expect(pipeline.azureChunksIn).toBe(micro.length);
    expect(pipeline.wireChunksSent).toBeGreaterThan(0);
    expect(pipeline.wireChunksSent).toBeLessThanOrEqual(micro.length);
  });

  it("keeps player buffer under max latency during long utterance", async () => {
    const pipeline = new ConversationAudioPipeline();
    const micro = simulateAzureMicroChunks(2000, 10);

    for (const chunk of micro) {
      pipeline.pushFromAzure(chunk);
      pipeline.flush();
      await pipeline.player.ensureContext();
      pipeline.player.schedule();
    }

    expect(pipeline.getPlayerBufferedMs()).toBeLessThanOrEqual(
      CONVERSATION_AUDIO.player.maxLatencyMs + 5
    );
  });

  it("schedules contiguous playback frames without audible gaps", async () => {
    const pipeline = new ConversationAudioPipeline();
    const micro = simulateAzureMicroChunks(800, 10);

    for (const chunk of micro) {
      pipeline.pushFromAzure(chunk);
    }
    pipeline.flush();

    await pipeline.player.ensureContext();
    const player = pipeline.player;
    for (let step = 0; step < 40; step++) {
      player.audioContext.currentTime = step * 0.025;
      player.schedule();
    }

    expect(scheduledSegments.length).toBeGreaterThanOrEqual(2);
    expect(maxGapMs(scheduledSegments)).toBeLessThan(5);
  });

  it("recovers after underrun when partner speaks again (next turn)", async () => {
    const pipeline = new ConversationAudioPipeline();
    const firstTurn = simulateAzureMicroChunks(300, 10);
    for (const chunk of firstTurn) pipeline.pushFromAzure(chunk);
    pipeline.flush();

    await pipeline.player.ensureContext();
    pipeline.player.schedule();
    expect(pipeline.player.started).toBe(true);

    pipeline.player.pendingParts = [];
    pipeline.player.pendingSamples = 0;
    pipeline.player.audioContext.currentTime = 10;
    pipeline.player.nextStartTime = 9.5;
    pipeline.player.schedule();
    expect(pipeline.player.started).toBe(false);

    scheduledSegments.length = 0;
    const secondTurn = simulateAzureMicroChunks(300, 10);
    for (const chunk of secondTurn) pipeline.pushFromAzure(chunk);
    pipeline.flush();
    pipeline.player.schedule();

    expect(pipeline.player.started).toBe(true);
    expect(scheduledSegments.length).toBeGreaterThan(0);
  });

  it("reset clears pipeline for a fresh conversational turn", () => {
    const pipeline = new ConversationAudioPipeline();
    for (const chunk of simulateAzureMicroChunks(200, 10)) {
      pipeline.pushFromAzure(chunk);
    }
    pipeline.flush();
    expect(pipeline.getPlayerBufferedMs()).toBeGreaterThan(0);

    pipeline.reset();
    expect(pipeline.getPlayerBufferedMs()).toBe(0);
    expect(pipeline.azureChunksIn).toBe(0);
    expect(pipeline.wireChunksSent).toBe(0);
  });
});

describe("createConversationPlayer", () => {
  beforeEach(() => {
    installSchedulingAudioContext();
  });

  it("waits for min jitter buffer before first spoken frame", async () => {
    const player = createConversationPlayer();
    const minSamples = msToSamples(CONVERSATION_AUDIO.player.minLatencyMs);

    player.playPcmChunk(new Int16Array(minSamples - 100).buffer);
    await player.ensureContext();
    player.schedule();
    expect(player.started).toBe(false);

    player.playPcmChunk(new Int16Array(200).buffer);
    player.schedule();
    expect(player.started).toBe(true);
    expect(player.getBufferedMs()).toBeGreaterThan(0);
  });
});

describe("applyConversationAzureAudioProperties", () => {
  it("sets PCM format and phrase silence for natural turn-taking", () => {
    const properties = [];
    const config = {
      setProperty: vi.fn((id, value) => properties.push([id, value])),
    };
    const sdk = {
      PropertyId: {
        SpeechServiceConnection_SynthOutputFormat: "SynthOutputFormat",
        Speech_SegmentationSilenceTimeoutMs: "SegmentationSilenceTimeoutMs",
      },
    };

    applyConversationAzureAudioProperties(config, sdk);

    expect(properties).toEqual([
      ["SynthOutputFormat", "raw-16khz-16bit-mono-pcm"],
      ["SegmentationSilenceTimeoutMs", "300"],
    ]);
  });
});
