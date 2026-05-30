import { describe, it, expect } from "vitest";
import {
  getV2Endpoint,
  resolveSpeechConfig,
  buildConfigError,
} from "../server/speech-config.js";

describe("speech-config", () => {
  it("builds regional v2 endpoint URL", () => {
    expect(getV2Endpoint("westus2")).toBe(
      "wss://westus2.stt.speech.microsoft.com/speech/universal/v2"
    );
  });

  it("requires SPEECH_KEY", () => {
    expect(resolveSpeechConfig({ speechKey: "" }).error).toMatch(/SPEECH_KEY/);
  });

  it("accepts valid config with optional resource name", () => {
    const config = resolveSpeechConfig({
      speechKey: "test-key",
      speechRegion: "eastus",
      speechResourceName: "my-speech",
    });
    expect(config.region).toBe("eastus");
    expect(config.resourceName).toBe("my-speech");
    expect(config.v2Endpoint).toContain("eastus");
    expect(config.error).toBeUndefined();
  });

  it("rejects URL as SPEECH_RESOURCE_NAME", () => {
    const config = resolveSpeechConfig({
      speechKey: "test-key",
      speechResourceName: "https://westus2.api.cognitive.microsoft.com/",
    });
    expect(config.error).toMatch(/resource name only/);
    expect(config.hint).toBeTruthy();
  });

  it("buildConfigError returns null for valid config", () => {
    expect(buildConfigError({ region: "eastus" })).toBeNull();
  });

  it("buildConfigError wraps error fields", () => {
    const err = buildConfigError({ error: "bad", hint: "fix it" });
    expect(err).toEqual({ error: "bad", hint: "fix it", invalidValue: undefined });
  });
});
