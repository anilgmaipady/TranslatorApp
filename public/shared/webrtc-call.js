import { readAudioRtpBytes, tuneLocalSdpForVoice } from "./webrtc-media.js";
import { getPipelineDebug } from "./pipeline-debug.js";

/**
 * Peer voice transport using WebRTC media tracks (RTP/Opus + NetEQ).
 * Signaling only via Socket.IO — never carries audio payload.
 */
export class WebRtcCall {
  constructor({
    role,
    onLog,
    onRoomReady,
    onPeerLeft,
    onConnectionStateChange,
    onMediaReady,
    onRemoteAudioStream,
    onAudioStats,
  }) {
    this.role = role;
    this.onLog = onLog || (() => {});
    this.onRoomReady = onRoomReady || (() => {});
    this.onPeerLeft = onPeerLeft || (() => {});
    this.onConnectionStateChange = onConnectionStateChange || (() => {});
    this.onMediaReady = onMediaReady || (() => {});
    this.onRemoteAudioStream = onRemoteAudioStream || (() => {});
    this.onAudioStats = onAudioStats || (() => {});

    this.socket = null;
    this.pc = null;
    this.roomId = null;
    this.isInitiator = role === "caller";
    this.offerSent = false;
    this.roomReady = false;
    this.mediaReady = false;
    this.outgoingTrackAdded = false;
    this.reconnecting = false;

    this.pendingPcmSender = null;
    this.outgoingAttachPromise = null;
    this.outgoingSender = null;
    this.outgoingStream = null;
    this.remoteAudioEl = null;
    this.remoteStream = null;

    this.pcmBytesQueued = 0;
    this.rtpBytesSent = 0;
    this.rtpBytesReceived = 0;
    this.framesSent = 0;
    this.framesDropped = 0;
    this.sendPaused = false;
    this.statsTimer = null;
  }

  prepareOutgoingMedia(pcmSender) {
    this.pendingPcmSender = pcmSender;
  }

  /** Prepare PCM→MediaStream only — do NOT create RTCPeerConnection yet. */
  async ensureOutgoingMediaPrepared() {
    if (this.outgoingStream) return;
    if (this.outgoingAttachPromise) {
      await this.outgoingAttachPromise;
      return;
    }
    if (!this.pendingPcmSender) {
      throw new Error("Outgoing media not prepared — call prepareOutgoingMedia() first");
    }

    this.outgoingAttachPromise = this.attachOutgoingSender(this.pendingPcmSender);
    await this.outgoingAttachPromise;
    this.outgoingAttachPromise = null;
  }

  handleRoomStatus(status) {
    const ready = status.callerConnected && status.calleeConnected;
    if (ready && !this.roomReady) {
      this.roomReady = true;
      void this.onBothPeersReady();
    } else if (!ready && this.roomReady) {
      this.roomReady = false;
    }
  }

  async onBothPeersReady() {
    try {
      await this.ensureOutgoingMediaPrepared();
      await this.onRoomReady();
      // Caller creates the offer; callee waits for webrtc-offer (never pre-create PC).
      if (this.isInitiator && !this.offerSent) {
        await this.createOffer();
      }
    } catch (err) {
      this.onLog(`Voice media setup failed: ${err.message}`, "error");
      getPipelineDebug()?.event("webrtc", err.message, "error");
    }
  }

  connect(roomId) {
    this.roomId = roomId;
    this.socket = io({ transports: ["websocket", "polling"] });

    this.socket.on("connect", () => {
      this.onLog("Signaling connected (Socket.IO — audio uses WebRTC media tracks)", "success");
      this.socket.emit("join-room", { roomId, role: this.role });
    });

    this.socket.on("room-status", (status) => {
      this.onLog(
        `Room: caller ${status.callerConnected ? "online" : "offline"}, callee ${
          status.calleeConnected ? "online" : "offline"
        }`
      );
      this.handleRoomStatus(status);
    });

    this.socket.on("peer-joined", ({ role }) => {
      this.onLog(`Peer joined (${role})`, "success");
    });

    this.socket.on("peer-left", ({ role }) => {
      this.onLog(`Peer left (${role})`);
      this.onPeerLeft(role);
      this.teardownPeerConnection();
    });

    this.socket.on("webrtc-offer", async ({ offer }) => {
      try {
        await this.ensureOutgoingMediaPrepared();
        await this.createPeerConnection();
        await this.pc.setRemoteDescription(offer);
        await this.addOutgoingTrackToPeerConnection();
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(tuneLocalSdpForVoice(answer));
        this.socket.emit("webrtc-answer", { roomId, answer: this.pc.localDescription });
        this.logNegotiationState("answer-sent");
        this.onLog("Sent WebRTC answer with outbound audio track", "success");
      } catch (err) {
        this.onLog(`Failed to handle WebRTC offer: ${err.message}`, "error");
        getPipelineDebug()?.event("webrtc", `offer failed: ${err.message}`, "error");
      }
    });

    this.socket.on("webrtc-answer", async ({ answer }) => {
      try {
        await this.pc.setRemoteDescription(answer);
        this.logNegotiationState("remote-answer-applied");
        this.onLog("WebRTC negotiation complete — voice on media tracks", "success");
      } catch (err) {
        this.onLog(`Failed to handle WebRTC answer: ${err.message}`, "error");
      }
    });

    this.socket.on("webrtc-ice", async ({ candidate }) => {
      if (candidate && this.pc) {
        try {
          await this.pc.addIceCandidate(candidate);
        } catch (err) {
          getPipelineDebug()?.event("webrtc", `ICE add failed: ${err.message}`, "error");
        }
      }
    });
  }

  ensureRemoteAudioElement() {
    if (this.remoteAudioEl) return this.remoteAudioEl;
    this.remoteAudioEl = document.createElement("audio");
    this.remoteAudioEl.autoplay = true;
    this.remoteAudioEl.playsInline = true;
    this.remoteAudioEl.setAttribute("playsinline", "");
    this.remoteAudioEl.hidden = true;
    document.body.appendChild(this.remoteAudioEl);
    return this.remoteAudioEl;
  }

  async playRemoteAudio(audioEl, attempt = 0) {
    if (!audioEl) return;
    try {
      await audioEl.play();
      getPipelineDebug()?.setState("remoteAudioPlaying", true);
      getPipelineDebug()?.event("webrtc", "Remote audio playing", "success");
    } catch {
      getPipelineDebug()?.setState("remoteAudioPlaying", false);
      if (attempt < 8) {
        setTimeout(() => void this.playRemoteAudio(audioEl, attempt + 1), 250 * (attempt + 1));
      } else {
        this.onLog("Could not autoplay partner audio — click anywhere on the page", "error");
      }
    }
  }

  markMediaReady() {
    if (this.mediaReady) return;
    this.mediaReady = true;
    this.onLog(
      "Voice link open — RTP/Opus media track (browser jitter buffer)",
      "success"
    );
    this.outgoingSender?.setVoiceLinkReady?.(true);
    this.startStatsPolling();
    this.onMediaReady();
    this.emitStats();
  }

  handleIceState(state) {
    getPipelineDebug()?.setState("iceConnection", state);
    if (state === "connected" || state === "completed") {
      this.markMediaReady();
      void this.pollRtpStats();
    }
  }

  handleConnectionState(state) {
    getPipelineDebug()?.setState("webrtcConnection", state);
    getPipelineDebug()?.event(
      "webrtc",
      `Connection: ${state}`,
      state === "connected" ? "success" : "info"
    );
    this.onConnectionStateChange(state);
    this.onLog(`WebRTC: ${state}`);

    if (state === "connected") {
      this.markMediaReady();
      void this.pollRtpStats();
      this.logNegotiationState("connected");
    }

    if ((state === "disconnected" || state === "failed") && this.roomReady && !this.reconnecting) {
      getPipelineDebug()?.event("webrtc", `Connection ${state} — attempting ICE restart`, "error");
      void this.reconnectVoiceLink();
    }
  }

  async reconnectVoiceLink() {
    if (!this.isInitiator || !this.roomReady || this.reconnecting) return;
    this.reconnecting = true;
    this.mediaReady = false;
    this.outgoingSender?.setVoiceLinkReady?.(false);
    this.offerSent = false;
    this.outgoingTrackAdded = false;

    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }

    this.onLog("WebRTC reconnecting (new offer)…", "error");
    try {
      await this.createOffer();
    } catch (err) {
      this.onLog(`WebRTC reconnect failed: ${err.message}`, "error");
    } finally {
      this.reconnecting = false;
    }
  }

  startStatsPolling() {
    this.stopStatsPolling();
    this.statsTimer = setInterval(() => {
      void this.pollRtpStats();
    }, 2000);
  }

  stopStatsPolling() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  async pollRtpStats() {
    if (!this.pc) return;
    try {
      const pcStats = await this.pc.getStats();
      let { bytesSent, bytesReceived } = readAudioRtpBytes(pcStats);

      const audioSender = this.pc.getSenders().find((s) => s.track?.kind === "audio");
      if (audioSender) {
        const senderStats = await audioSender.getStats();
        const senderBytes = readAudioRtpBytes(senderStats).bytesSent;
        if (senderBytes > bytesSent) bytesSent = senderBytes;
      }

      if (bytesSent > 0) this.rtpBytesSent = bytesSent;
      if (bytesReceived > 0) this.rtpBytesReceived = bytesReceived;
      getPipelineDebug()?.recordRtpSent(this.rtpBytesSent);
      getPipelineDebug()?.recordRtpReceived(this.rtpBytesReceived);
      this.emitStats();
    } catch {
      /* ignore */
    }
  }

  createPeerConnection() {
    if (this.pc) return;

    this.pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      bundlePolicy: "max-bundle",
    });

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.emit("webrtc-ice", {
          roomId: this.roomId,
          candidate: event.candidate,
        });
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      this.handleIceState(this.pc.iceConnectionState);
    };

    this.pc.onconnectionstatechange = () => {
      this.handleConnectionState(this.pc.connectionState);
    };

    this.pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      this.remoteStream = stream;
      getPipelineDebug()?.setState("remoteTrackLive", true);
      getPipelineDebug()?.event("webrtc", "Inbound audio track received", "success");
      const audioEl = this.ensureRemoteAudioElement();
      audioEl.srcObject = stream;
      void this.playRemoteAudio(audioEl);
      this.onLog("Receiving partner voice on inbound WebRTC audio track", "success");
      this.onRemoteAudioStream(stream);
      this.emitStats();
    };
  }

  async addOutgoingTrackToPeerConnection() {
    if (!this.pc || !this.outgoingStream || this.outgoingTrackAdded) return;

    const track = this.outgoingStream.getAudioTracks()[0];
    if (!track) {
      throw new Error("Outgoing media stream has no audio track");
    }

    track.enabled = true;
    this.pc.addTrack(track, this.outgoingStream);
    this.outgoingTrackAdded = true;

    getPipelineDebug()?.event(
      "webrtc",
      `addTrack outbound (${track.readyState}, enabled=${track.enabled})`,
      "success"
    );
    this.onLog(`Outbound audio track added to peer connection (${track.readyState})`, "success");
  }

  logNegotiationState(label) {
    if (!this.pc) return;
    const senders = this.pc.getSenders().map((s) => ({
      kind: s.track?.kind,
      readyState: s.track?.readyState,
      enabled: s.track?.enabled,
    }));
    const receivers = this.pc.getReceivers().map((r) => ({
      kind: r.track?.kind,
      readyState: r.track?.readyState,
    }));
    getPipelineDebug()?.event(
      "webrtc",
      `${label}: senders=${JSON.stringify(senders)} receivers=${JSON.stringify(receivers)}`
    );
  }

  async attachOutgoingSender(pcmSender) {
    this.outgoingSender = pcmSender;
    await pcmSender.ensureContext();
    const stream = pcmSender.getMediaStream();
    if (!stream) {
      throw new Error("PCM sender did not produce a MediaStream");
    }
    this.outgoingStream = stream;
    pcmSender.setVoiceLinkReady(this.mediaReady);
    this.onLog("Outbound PCM stream ready (WebRTC track added at offer/answer)", "success");
  }

  async attachOutgoingStream(mediaStream) {
    this.outgoingStream = mediaStream;
    if (this.pc && !this.outgoingTrackAdded) {
      await this.addOutgoingTrackToPeerConnection();
    }
  }

  emitStats() {
    this.onAudioStats({
      bytesSent: Math.max(this.pcmBytesQueued, this.rtpBytesSent),
      bytesReceived: this.rtpBytesReceived,
      chunksSent: this.framesSent,
      chunksDropped: this.framesDropped,
      channelOpen: this.mediaReady,
      sendPaused: this.sendPaused,
      transport: "webrtc-media-track",
    });
  }

  async createOffer() {
    if (this.offerSent) return;

    await this.ensureOutgoingMediaPrepared();
    this.createPeerConnection();
    await this.addOutgoingTrackToPeerConnection();

    const offer = await this.pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: false,
      voiceActivityDetection: false,
    });
    await this.pc.setLocalDescription(tuneLocalSdpForVoice(offer));
    this.socket.emit("webrtc-offer", { roomId: this.roomId, offer: this.pc.localDescription });
    this.offerSent = true;
    this.logNegotiationState("offer-sent");
    this.onLog("Sent WebRTC offer with outbound audio track");
  }

  streamTranslatedPcm(arrayBuffer) {
    return this.sendAudioChunk(arrayBuffer);
  }

  sendAudioChunk(arrayBuffer) {
    if (!arrayBuffer?.byteLength) return false;

    if (this.sendPaused) {
      this.framesDropped += 1;
      getPipelineDebug()?.bump("framesDropped");
      this.emitStats();
      return false;
    }

    if (this.outgoingSender) {
      this.outgoingSender.pushPcm(arrayBuffer);
      this.pcmBytesQueued += arrayBuffer.byteLength;
      this.framesSent += 1;
      this.emitStats();
      return true;
    }

    this.framesDropped += 1;
    getPipelineDebug()?.bump("framesDropped");
    getPipelineDebug()?.event("webrtc", "PCM drop — no outgoing sender", "error");
    return false;
  }

  setSendPaused(paused) {
    this.sendPaused = paused;
    if (!paused && this.outgoingSender) {
      this.outgoingSender.resetSchedule();
    }
    this.emitStats();
  }

  getRemoteStream() {
    return this.remoteStream;
  }

  teardownPeerConnection() {
    this.stopStatsPolling();
    this.outgoingSender?.setVoiceLinkReady?.(false);
    if (this.remoteAudioEl) {
      this.remoteAudioEl.srcObject = null;
    }
    this.remoteStream = null;

    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }

    this.offerSent = false;
    this.mediaReady = false;
    this.outgoingTrackAdded = false;
    this.reconnecting = false;
    this.pcmBytesQueued = 0;
    this.rtpBytesSent = 0;
    this.rtpBytesReceived = 0;
    this.framesSent = 0;
    this.framesDropped = 0;
    this.sendPaused = false;
  }

  disconnect() {
    this.teardownPeerConnection();
    this.outgoingStream = null;
    if (this.remoteAudioEl) {
      this.remoteAudioEl.remove();
      this.remoteAudioEl = null;
    }
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.outgoingSender = null;
    this.pendingPcmSender = null;
  }

  get dataChannel() {
    return { readyState: this.mediaReady ? "open" : "closed" };
  }

  get bytesSent() {
    return Math.max(this.pcmBytesQueued, this.rtpBytesSent);
  }

  get bytesReceived() {
    return this.rtpBytesReceived;
  }

  get canSendVoice() {
    return this.mediaReady && Boolean(this.outgoingSender);
  }
}
