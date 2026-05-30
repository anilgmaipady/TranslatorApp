import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  MicEchoGuard,
  shouldSendMicToAzure,
  setEchoSuppressed,
  isEchoSuppressed,
} from "../public/shared/mic-input-gate.js";
import { setMicrophoneMuted, releaseMicrophone } from "../public/shared/mic-capture.js";
import {
  extractRecognitionMeta,
  shouldSkipDuplicateFinal,
} from "../public/shared/recognition-meta.js";

describe("mic-input-gate", () => {
  afterEach(() => {
    setEchoSuppressed(false);
    releaseMicrophone();
    setMicrophoneMuted(false);
  });

  it("shouldSendMicToAzure respects mute and echo guard", () => {
    expect(shouldSendMicToAzure()).toBe(true);
    setMicrophoneMuted(true);
    expect(shouldSendMicToAzure()).toBe(false);
    setMicrophoneMuted(false);
    setEchoSuppressed(true);
    expect(shouldSendMicToAzure()).toBe(false);
  });

  it("MicEchoGuard suppresses while partner audio plays", () => {
    vi.useFakeTimers();
    const changes = [];
    const guard = new MicEchoGuard({
      threshold: 0.05,
      holdMs: 500,
      cooldownMs: 200,
      onChange: (active) => changes.push(active),
    });

    guard.notifySpeakerLevel(0.1);
    expect(isEchoSuppressed()).toBe(true);
    expect(changes).toEqual([true]);

    vi.advanceTimersByTime(800);
    expect(isEchoSuppressed()).toBe(false);
    expect(changes).toEqual([true, false]);

    vi.useRealTimers();
  });
});

describe("recognition-meta", () => {
  it("extractRecognitionMeta falls back when auto-detect property missing", () => {
    const sdk = {
      PropertyId: {
        SpeechServiceConnection_AutoDetectSourceLanguageResult: "AutoDetect",
        SpeechServiceConnection_RecoLanguage: "RecoLanguage",
      },
    };
    const result = {
      text: "  hello  ",
      properties: {
        getProperty(name) {
          if (name === "RecoLanguage") return "en-US";
          return "";
        },
      },
    };
    expect(extractRecognitionMeta(sdk, result)).toEqual({
      text: "hello",
      detectedLanguage: "en-US",
    });
  });

  it("shouldSkipDuplicateFinal ignores repeated text within window", () => {
    const now = 10000;
    expect(
      shouldSkipDuplicateFinal({
        text: "How are you?",
        now,
        lastText: "How are you?",
        lastAt: now - 2000,
      })
    ).toBe(true);
    expect(
      shouldSkipDuplicateFinal({
        text: "How are you?",
        now,
        lastText: "How are you?",
        lastAt: now - 10000,
      })
    ).toBe(false);
  });
});
