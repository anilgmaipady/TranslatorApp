export class WebRtcCall {
  constructor({ role, onLog, onPeerJoined, onPeerLeft, onConnectionStateChange, onAudioData }) {
    this.role = role;
    this.onLog = onLog || (() => {});
    this.onPeerJoined = onPeerJoined || (() => {});
    this.onPeerLeft = onPeerLeft || (() => {});
    this.onConnectionStateChange = onConnectionStateChange || (() => {});
    this.onAudioData = onAudioData || (() => {});

    this.socket = null;
    this.pc = null;
    this.dataChannel = null;
    this.roomId = null;
    this.isInitiator = role === "caller";
  }

  connect(roomId) {
    this.roomId = roomId;
    this.socket = io({ transports: ["websocket", "polling"] });

    this.socket.on("connect", () => {
      this.onLog("Connected to signaling server", "success");
      this.socket.emit("join-room", { roomId, role: this.role });
    });

    this.socket.on("room-status", (status) => {
      this.onLog(
        `Room: caller ${status.callerConnected ? "online" : "offline"}, callee ${
          status.calleeConnected ? "online" : "offline"
        }`
      );
      if (
        this.isInitiator &&
        status.callerConnected &&
        status.calleeConnected &&
        !this.pc
      ) {
        this.createOffer();
      }
    });

    this.socket.on("peer-joined", ({ role }) => {
      this.onLog(`Peer joined (${role})`, "success");
      this.onPeerJoined(role);
      if (this.isInitiator) {
        this.createOffer();
      }
    });

    this.socket.on("peer-left", ({ role }) => {
      this.onLog(`Peer left (${role})`);
      this.onPeerLeft(role);
      this.teardownPeerConnection();
    });

    this.socket.on("webrtc-offer", async ({ offer }) => {
      await this.ensurePeerConnection();
      await this.pc.setRemoteDescription(offer);
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      this.socket.emit("webrtc-answer", { roomId, answer });
      this.onLog("Sent WebRTC answer");
    });

    this.socket.on("webrtc-answer", async ({ answer }) => {
      await this.pc.setRemoteDescription(answer);
      this.onLog("WebRTC negotiation complete", "success");
    });

    this.socket.on("webrtc-ice", async ({ candidate }) => {
      if (candidate && this.pc) {
        await this.pc.addIceCandidate(candidate);
      }
    });
  }

  async ensurePeerConnection() {
    if (this.pc) return;

    this.pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.emit("webrtc-ice", {
          roomId: this.roomId,
          candidate: event.candidate,
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      this.onConnectionStateChange(this.pc.connectionState);
      this.onLog(`WebRTC: ${this.pc.connectionState}`);
    };

    this.dataChannel = this.pc.createDataChannel("translation-audio", {
      ordered: true,
    });
    this.setupDataChannel(this.dataChannel);

    this.pc.ondatachannel = (event) => {
      this.setupDataChannel(event.channel);
    };
  }

  setupDataChannel(channel) {
    channel.binaryType = "arraybuffer";
    channel.onopen = () => this.onLog("Translation audio channel open", "success");
    channel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.onAudioData(event.data);
      }
    };
  }

  async createOffer() {
    await this.ensurePeerConnection();
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.socket.emit("webrtc-offer", { roomId: this.roomId, offer });
    this.onLog("Sent WebRTC offer");
  }

  sendAudioChunk(arrayBuffer) {
    if (
      this.dataChannel &&
      this.dataChannel.readyState === "open" &&
      arrayBuffer.byteLength > 0
    ) {
      this.dataChannel.send(arrayBuffer);
    }
  }

  teardownPeerConnection() {
    if (this.dataChannel) {
      this.dataChannel.close();
      this.dataChannel = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
  }

  disconnect() {
    this.teardownPeerConnection();
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  }
}
