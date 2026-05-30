import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConversationAudioPipeline, simulateAzureMicroChunks } from "../public/shared/conversation-audio.js";
import { TranslatedAudioPlayer } from "../public/shared/translated-audio-player.js";

function installMockAudioContext() {
  class MockBuffer {
    constructor(_ch, len, rate) {
      this.length = len;
      this.duration = len / rate;
    }
    copyToChannel() {}
  }
  class MockSource {
    start() {}
    connect() {}
  }
  global.AudioContext = class {
    constructor(opts) {
      this.sampleRate = opts?.sampleRate ?? 16000;
      this.currentTime = 0;
      this.state = "running";
      this.destination = {};
    }
    createGain() {
      return { connect: vi.fn() };
    }
    createBuffer(_c, l, r) {
      return new MockBuffer(1, l, r);
    }
    createBufferSource() {
      return new MockSource();
    }
    async resume() {}
  };
}

describe("E2E audio wire (integration)", () => {
  beforeEach(() => {
    installMockAudioContext();
  });

  it("caller pipeline sends bytes callee player accepts", () => {
    let wireBytes = 0;
    let calleePlayed = 0;

    const caller = new ConversationAudioPipeline({
      onWireSend: (buf) => {
        wireBytes += buf.byteLength;
        callee.player.playPcmChunk(buf);
        calleePlayed += buf.byteLength;
      },
    });
    const callee = { player: new TranslatedAudioPlayer({ minLatencyMs: 0, frameMs: 20 }) };

    for (const chunk of simulateAzureMicroChunks(400, 10)) {
      caller.pushFromAzure(chunk);
    }
    caller.flush();

    expect(wireBytes).toBeGreaterThan(800);
    expect(calleePlayed).toBe(wireBytes);
    expect(callee.player.pendingSamples + callee.player.getBufferedMs()).toBeGreaterThan(0);
  });

  it("bidirectional pipelines exchange audio both ways", () => {
    const callerHeard = { bytes: 0 };
    const calleeHeard = { bytes: 0 };

    const caller = new ConversationAudioPipeline({
      onWireSend: (buf) => {
        calleeHeard.bytes += buf.byteLength;
      },
    });
    const callee = new ConversationAudioPipeline({
      onWireSend: (buf) => {
        callerHeard.bytes += buf.byteLength;
      },
    });

    for (const chunk of simulateAzureMicroChunks(200, 10)) {
      caller.pushFromAzure(chunk);
    }
    caller.flush();

    for (const chunk of simulateAzureMicroChunks(200, 10)) {
      callee.pushFromAzure(chunk);
    }
    callee.flush();

    caller.receiveFromPartner(simulateAzureMicroChunks(200, 10)[0]);
    callee.receiveFromPartner(simulateAzureMicroChunks(200, 10)[0]);

    expect(callerHeard.bytes).toBeGreaterThan(0);
    expect(calleeHeard.bytes).toBeGreaterThan(0);
  });
});
