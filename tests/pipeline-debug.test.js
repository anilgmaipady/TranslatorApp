import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { PipelineDebug } from "../public/shared/pipeline-debug.js";

describe("PipelineDebug", () => {
  let debug;

  beforeEach(() => {
    debug = new PipelineDebug("caller");
  });

  afterEach(() => {
    debug.unmount();
  });

  it("diagnose flags mic without azure synthesis", () => {
    debug.setState("roomReady", true);
    debug.setState("azureRunning", true);
    debug.setState("voiceLinkReady", true);
    debug.setState("webrtcConnection", "connected");
    debug.recordMicToAzure(3200);
    expect(debug.diagnose()).toMatch(/no Azure synthesis/i);
  });

  it("diagnose flags azure synth without pcm to webrtc", () => {
    debug.setState("roomReady", true);
    debug.setState("azureRunning", true);
    debug.setState("voiceLinkReady", true);
    debug.setState("webrtcConnection", "connected");
    debug.recordAzureSynth(4000);
    debug.touch("azureSynth");
    expect(debug.diagnose()).toMatch(/not reaching WebRTC/i);
  });

  it("snapshot includes counters and diagnosis", () => {
    debug.recordMicToAzure(1000);
    const snap = debug.snapshot();
    expect(snap.role).toBe("caller");
    expect(snap.counters.micToAzureBytes).toBe(1000);
    expect(typeof snap.diagnosis).toBe("string");
  });
});
