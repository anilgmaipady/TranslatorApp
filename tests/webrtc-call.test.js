import { describe, it, expect, vi, beforeEach } from "vitest";
import { tuneSdpForVoice, tuneLocalSdpForVoice, readAudioRtpBytes } from "../public/shared/webrtc-media.js";
import { pcmLevel } from "../public/shared/audio-meters.js";
import { WebRtcCall } from "../public/shared/webrtc-call.js";

describe("webrtc-media", () => {
  it("tuneSdpForVoice adds low-latency Opus fmtp", () => {
    const sdp = "v=0\r\na=fmtp:111 opus/48000/2\r\n";
    const tuned = tuneSdpForVoice(sdp);
    expect(tuned).toContain("minptime=10");
    expect(tuned).toContain("useinbandfec=1");
  });

  it("readAudioRtpBytes sums inbound and outbound audio RTP", () => {
    const stats = new Map([
      ["o", { type: "outbound-rtp", kind: "audio", bytesSent: 5000 }],
      ["i", { type: "inbound-rtp", kind: "audio", bytesReceived: 3000 }],
    ]);
    expect(readAudioRtpBytes(stats)).toEqual({ bytesSent: 5000, bytesReceived: 3000 });
  });

  it("tuneLocalSdpForVoice only tunes local description object", () => {
    const desc = { type: "offer", sdp: "v=0\r\na=fmtp:111 opus/48000/2\r\n" };
    const tuned = tuneLocalSdpForVoice(desc);
    expect(tuned.sdp).toContain("minptime=10");
    expect(tuned.type).toBe("offer");
  });
});

describe("pcmLevel", () => {
  it("returns 0 for empty input", () => {
    expect(pcmLevel(null)).toBe(0);
    expect(pcmLevel(new ArrayBuffer(0))).toBe(0);
  });

  it("returns higher level for louder PCM", () => {
    const quiet = new Int16Array(100).fill(100);
    const loud = new Int16Array(100).fill(16000);
    expect(pcmLevel(loud.buffer)).toBeGreaterThan(pcmLevel(quiet.buffer));
  });
});

describe("WebRtcCall", () => {
  let call;

  beforeEach(() => {
    call = new WebRtcCall({ role: "caller" });
  });

  it("caller is initiator", () => {
    expect(call.isInitiator).toBe(true);
    const callee = new WebRtcCall({ role: "callee" });
    expect(callee.isInitiator).toBe(false);
  });

  it("handleRoomStatus triggers onRoomReady once when both connected", async () => {
    const onRoomReady = vi.fn().mockResolvedValue(undefined);
    const callee = new WebRtcCall({ role: "callee" });
    callee.onRoomReady = onRoomReady;
    callee.prepareOutgoingMedia({
      ensureContext: vi.fn().mockResolvedValue(undefined),
      setVoiceLinkReady: vi.fn(),
      getMediaStream: () => {
        const stream = new MediaStream();
        stream.addTrack({ kind: "audio", id: "test-mic", enabled: true, readyState: "live" });
        return stream;
      },
    });

    callee.handleRoomStatus({ callerConnected: true, calleeConnected: false });
    expect(onRoomReady).not.toHaveBeenCalled();

    callee.handleRoomStatus({ callerConnected: true, calleeConnected: true });
    await vi.waitFor(() => expect(onRoomReady).toHaveBeenCalledOnce());

    callee.handleRoomStatus({ callerConnected: true, calleeConnected: true });
    expect(onRoomReady).toHaveBeenCalledOnce();
    expect(callee.pc).toBeNull();
    expect(callee.offerSent).toBe(false);
  });

  it("caller initiates offer after outgoing media is attached", async () => {
    global.RTCPeerConnection = vi.fn(() => ({
      createOffer: vi.fn().mockResolvedValue({ type: "offer", sdp: "v=0" }),
      setLocalDescription: vi.fn().mockResolvedValue(undefined),
      setRemoteDescription: vi.fn().mockResolvedValue(undefined),
      addIceCandidate: vi.fn().mockResolvedValue(undefined),
      addTrack: vi.fn(),
      getSenders: vi.fn(() => []),
      close: vi.fn(),
      localDescription: { type: "offer", sdp: "v=0" },
      onicecandidate: null,
      onconnectionstatechange: null,
      oniceconnectionstatechange: null,
      ontrack: null,
    }));

    call.prepareOutgoingMedia({
      ensureContext: vi.fn().mockResolvedValue(undefined),
      setVoiceLinkReady: vi.fn(),
      getMediaStream: () => {
        const stream = new MediaStream();
        stream.addTrack({ kind: "audio" });
        return stream;
      },
    });
    call.socket = { emit: vi.fn() };
    call.onRoomReady = vi.fn().mockResolvedValue(undefined);

    call.handleRoomStatus({ callerConnected: true, calleeConnected: true });
    await vi.waitFor(() => expect(call.offerSent).toBe(true));
    expect(call.socket.emit).toHaveBeenCalledWith(
      "webrtc-offer",
      expect.objectContaining({ roomId: null })
    );
  });

  it("streamTranslatedPcm feeds outgoing sender", async () => {
    const pushPcm = vi.fn();
    call.outgoingSender = {
      pushPcm,
      resetSchedule: vi.fn(),
    };
    const chunk = new Int16Array([1, 2, 3]).buffer;

    expect(call.streamTranslatedPcm(chunk)).toBe(true);
    expect(pushPcm).toHaveBeenCalledWith(chunk);
    expect(call.bytesSent).toBe(6);
  });

  it("increments framesDropped when sender missing", () => {
    const chunk = new Int16Array([1]).buffer;
    expect(call.sendAudioChunk(chunk)).toBe(false);
    expect(call.framesDropped).toBe(1);
  });

  it("markMediaReady fires once", () => {
    const onMediaReady = vi.fn();
    call.onMediaReady = onMediaReady;
    call.markMediaReady();
    call.markMediaReady();
    expect(onMediaReady).toHaveBeenCalledOnce();
    expect(call.mediaReady).toBe(true);
  });
});
