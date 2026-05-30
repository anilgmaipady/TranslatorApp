/**
 * Live pipeline diagnostics — traces mic → Azure → WebRTC → partner.
 * Add ?debug=1 for verbose console + server reports every 2s.
 */

const MAX_EVENTS = 40;

export function isVerboseDebug() {
  return new URLSearchParams(window.location.search).has("debug");
}

export class PipelineDebug {
  constructor(role) {
    this.role = role;
    this.verbose = isVerboseDebug();
    this.startedAt = Date.now();

    this.counters = {
      micToAzureBytes: 0,
      micToAzureFrames: 0,
      azureSynthChunks: 0,
      azureSynthBytes: 0,
      azureTranslating: 0,
      azureTranslated: 0,
      pcmToWebRtcBytes: 0,
      pcmToWebRtcFrames: 0,
      pcmQueuedBytes: 0,
      pcmScheduledBytes: 0,
      rtpSentBytes: 0,
      rtpReceivedBytes: 0,
      framesDropped: 0,
    };

    this.state = {
      micStreamActive: false,
      azureRunning: false,
      voiceLinkReady: false,
      webrtcConnection: "new",
      remoteTrackLive: false,
      remoteAudioPlaying: false,
      roomReady: false,
      mediaReady: false,
      micMuted: false,
      echoGuardActive: false,
    };

    this.lastAt = {
      micToAzure: 0,
      azureSynth: 0,
      pcmToWebRtc: 0,
      rtpSent: 0,
      rtpReceived: 0,
    };

    this.events = [];
    this.panelEl = null;
    this.diagnosisEl = null;
    this.countersEl = null;
    this.eventsEl = null;
    this.reportTimer = null;
    this.renderTimer = null;
    this.onReport = null;
    this.onServerEvent = null;
  }

  mount({ panelEl, diagnosisEl, countersEl, eventsEl }) {
    this.panelEl = panelEl;
    this.diagnosisEl = diagnosisEl;
    this.countersEl = countersEl;
    this.eventsEl = eventsEl;
    if (this.panelEl) this.panelEl.hidden = false;
    this.startRenderLoop();
    this.startServerReports();
    this.event("debug", "Pipeline debug panel active", "success");
    if (this.verbose) {
      this.event("debug", "Verbose console (?debug=1) enabled", "success");
    }
  }

  unmount() {
    if (this.reportTimer) clearInterval(this.reportTimer);
    if (this.renderTimer) clearInterval(this.renderTimer);
    this.reportTimer = null;
    this.renderTimer = null;
    if (this.panelEl) this.panelEl.hidden = true;
  }

  setReportHandler(fn) {
    this.onReport = fn;
  }

  startRenderLoop() {
    if (this.renderTimer) return;
    this.renderTimer = setInterval(() => this.render(), 500);
  }

  startServerReports() {
    if (this.reportTimer) return;
    this.reportTimer = setInterval(() => {
      this.onReport?.(this.snapshot());
      if (this.verbose) {
        console.debug(`[pipeline:${this.role}]`, this.snapshot());
      }
    }, 3000);
  }

  setState(key, value) {
    this.state[key] = value;
  }

  bump(counter, delta = 1) {
    this.counters[counter] = (this.counters[counter] || 0) + delta;
  }

  touch(stage) {
    this.lastAt[stage] = Date.now();
  }

  event(stage, message, level = "info") {
    const entry = {
      t: Date.now(),
      stage,
      message,
      level,
    };
    this.events.unshift(entry);
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;

    this.onServerEvent?.({ stage, message, level });

    const prefix = `[${stage}]`;
    const line = `${prefix} ${message}`;
    if (level === "error") {
      console.error(line);
    } else if (this.verbose || level === "success") {
      console.log(line);
    }
  }

  recordMicToAzure(byteLength) {
    this.bump("micToAzureBytes", byteLength);
    this.bump("micToAzureFrames");
    this.touch("micToAzure");
  }

  recordAzureSynth(byteLength) {
    this.bump("azureSynthChunks");
    this.bump("azureSynthBytes", byteLength);
    this.touch("azureSynth");
  }

  recordPcmToWebRtc(byteLength, { queued = false } = {}) {
    if (queued) {
      this.bump("pcmQueuedBytes", byteLength);
    } else {
      this.bump("pcmToWebRtcBytes", byteLength);
      this.bump("pcmToWebRtcFrames");
      this.bump("pcmScheduledBytes", byteLength);
      this.touch("pcmToWebRtc");
    }
  }

  recordRtpSent(bytes) {
    if (bytes > this.counters.rtpSentBytes) {
      this.counters.rtpSentBytes = bytes;
      this.touch("rtpSent");
    }
  }

  recordRtpReceived(bytes) {
    if (bytes > this.counters.rtpReceivedBytes) {
      this.counters.rtpReceivedBytes = bytes;
      this.touch("rtpReceived");
    }
  }

  ago(ms) {
    if (!ms) return "never";
    const sec = Math.round((Date.now() - ms) / 1000);
    if (sec < 1) return "just now";
    if (sec < 60) return `${sec}s ago`;
    return `${Math.floor(sec / 60)}m ago`;
  }

  formatBytes(n) {
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  diagnose() {
    const s = this.state;
    const c = this.counters;
    const now = Date.now();

    if (!s.roomReady) return "Waiting for both peers in the room.";
    if (!s.azureRunning) return "Azure interpreter not running on this side.";
    if (s.echoGuardActive) return "Echo guard active — mic paused while partner audio plays.";
    if (!s.voiceLinkReady) return "WebRTC voice link not open — partner cannot receive yet.";
    if (s.webrtcConnection !== "connected") {
      return `WebRTC is ${s.webrtcConnection} — voice may not flow.`;
    }

    const micRecent = now - this.lastAt.micToAzure < 3000;
    const synthRecent = now - this.lastAt.azureSynth < 8000;
    const pcmRecent = now - this.lastAt.pcmToWebRtc < 8000;
    const rtpSentRecent = now - this.lastAt.rtpSent < 8000;
    const rtpRecvRecent = now - this.lastAt.rtpReceived < 8000;

    if (micRecent && !synthRecent && c.azureTranslating === 0) {
      return "Mic → Azure OK but no Azure synthesis yet. Speak a full sentence and pause.";
    }
    if (c.azureSynthBytes > 0 && !pcmRecent) {
      return "Azure sent audio but PCM is not reaching WebRTC sender (check voice link).";
    }
    if (pcmRecent && c.pcmToWebRtcBytes > 0 && !rtpSentRecent) {
      return "PCM scheduled locally but RTP sent counter not moving — WebRTC encode may be stuck.";
    }
    if (rtpSentRecent && !s.remoteTrackLive) {
      return "You are sending RTP; partner may not have an inbound track yet.";
    }
    if (!rtpRecvRecent && c.rtpReceivedBytes === 0) {
      return "Not receiving partner RTP yet — partner may not be speaking or sending.";
    }
    if (rtpRecvRecent && !s.remoteAudioPlaying) {
      return "Receiving partner RTP but remote audio may not be playing (autoplay?). Click the page.";
    }
    if (micRecent && synthRecent && pcmRecent && rtpSentRecent) {
      return "Send path looks healthy. Check partner tab Received counter.";
    }
    return "Idle — speak to see counters move through each stage.";
  }

  snapshot() {
    return {
      role: this.role,
      at: new Date().toISOString(),
      counters: { ...this.counters },
      state: { ...this.state },
      lastAt: { ...this.lastAt },
      diagnosis: this.diagnose(),
    };
  }

  render() {
    if (!this.countersEl) return;

    const c = this.counters;
    const s = this.state;
    const rows = [
      ["1 Mic → Azure", `${this.formatBytes(c.micToAzureBytes)} (${c.micToAzureFrames} frames)`, this.ago(this.lastAt.micToAzure), s.micStreamActive ? "ok" : "warn"],
      ["2 Azure synth out", `${this.formatBytes(c.azureSynthBytes)} (${c.azureSynthChunks} chunks)`, this.ago(this.lastAt.azureSynth), s.azureRunning ? "ok" : "warn"],
      ["3 PCM → WebRTC", `${this.formatBytes(c.pcmToWebRtcBytes)} (${c.pcmToWebRtcFrames} fr)`, this.ago(this.lastAt.pcmToWebRtc), s.voiceLinkReady ? "ok" : "warn"],
      ["4 RTP sent", this.formatBytes(c.rtpSentBytes), this.ago(this.lastAt.rtpSent), s.mediaReady ? "ok" : "warn"],
      ["5 RTP received", this.formatBytes(c.rtpReceivedBytes), this.ago(this.lastAt.rtpReceived), s.remoteTrackLive ? "ok" : "warn"],
    ];

    const extra = [
      `Azure translating: ${c.azureTranslating}`,
      `Azure translated: ${c.azureTranslated}`,
      `PCM queued: ${this.formatBytes(c.pcmQueuedBytes)}`,
      `WebRTC: ${s.webrtcConnection}`,
      `Remote track: ${s.remoteTrackLive ? "yes" : "no"}`,
      `Remote playing: ${s.remoteAudioPlaying ? "yes" : "no"}`,
      `Echo guard: ${s.echoGuardActive ? "on" : "off"}`,
      `Dropped: ${c.framesDropped}`,
    ];

    this.countersEl.innerHTML =
      rows
        .map(
          ([label, value, when, status]) =>
            `<tr class="debug-row debug-${status}"><td>${label}</td><td>${value}</td><td>${when}</td></tr>`
        )
        .join("") +
      `<tr><td colspan="3" class="debug-extra">${extra.join(" · ")}</td></tr>`;

    if (this.diagnosisEl) {
      const d = this.diagnose();
      this.diagnosisEl.textContent = d;
      this.diagnosisEl.className = d.includes("OK") || d.includes("healthy") || d.includes("Idle") ? "debug-diagnosis" : "debug-diagnosis warn";
    }

    if (this.eventsEl) {
      this.eventsEl.innerHTML = this.events
        .slice(0, 12)
        .map(
          (e) =>
            `<div class="debug-event debug-${e.level}"><span class="debug-time">${new Date(e.t).toLocaleTimeString()}</span> <span class="debug-stage">${e.stage}</span> ${e.message}</div>`
        )
        .join("");
    }
  }
}

let activePipelineDebug = null;

export function setPipelineDebug(debug) {
  activePipelineDebug = debug;
}

export function getPipelineDebug() {
  return activePipelineDebug;
}
