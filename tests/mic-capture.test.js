import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  isMicrophoneContextOk,
  getRecommendedMicUrl,
  formatMicrophoneError,
  acquireMicrophone,
  releaseMicrophone,
  setMicrophoneMuted,
  isMicrophoneMuted,
} from "../public/shared/mic-capture.js";

describe("mic-capture helpers", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    vi.stubGlobal("isSecureContext", true);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        protocol: "https:",
        hostname: "localhost",
        port: "3443",
        pathname: "/caller/",
      },
    });
  });

  afterEach(() => {
    releaseMicrophone();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
    vi.unstubAllGlobals();
  });

  it("isMicrophoneContextOk on secure localhost", () => {
    expect(isMicrophoneContextOk()).toBe(true);
  });

  it("getRecommendedMicUrl returns null on https localhost", () => {
    expect(getRecommendedMicUrl()).toBeNull();
  });

  it("getRecommendedMicUrl suggests https port from http localhost", () => {
    window.location.protocol = "http:";
    window.location.port = "3000";
    expect(getRecommendedMicUrl()).toBe("https://localhost:3443/caller/");
  });

  it("formatMicrophoneError maps permission errors", () => {
    const err = formatMicrophoneError({ name: "NotAllowedError" });
    expect(err.message).toMatch(/Microphone blocked/);
  });

  it("acquireMicrophone reuses active shared stream", async () => {
    const track = { stop: vi.fn() };
    const stream = { active: true, getTracks: () => [track] };
    navigator.mediaDevices = {
      getUserMedia: vi.fn(),
    };

    releaseMicrophone();
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });

    const first = await acquireMicrophone();
    const second = await acquireMicrophone();
    expect(first).toBe(second);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
  });

  it("setMicrophoneMuted toggles track.enabled on shared stream", async () => {
    const track = { enabled: true, stop: vi.fn(), kind: "audio" };
    const stream = {
      active: true,
      getTracks: () => [track],
      getAudioTracks: () => [track],
    };
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });

    releaseMicrophone();
    await acquireMicrophone();
    expect(isMicrophoneMuted()).toBe(false);
    expect(track.enabled).toBe(true);

    setMicrophoneMuted(true);
    expect(isMicrophoneMuted()).toBe(true);
    expect(track.enabled).toBe(false);

    setMicrophoneMuted(false);
    expect(track.enabled).toBe(true);
  });
});
