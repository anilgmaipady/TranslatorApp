import {
  LANGUAGE_OPTIONS,
  getLanguageOption,
  localeForLanguageCode,
  translationForPartner,
  LiveInterpreterSession,
  fetchAzureCredentials,
} from "../shared/azure-interpreter.js";
import { StreamingPcmSender } from "../shared/streaming-pcm-sender.js";
import { WebRtcCall } from "../shared/webrtc-call.js";
import {
  MicLevelMonitor,
  LevelMeterDisplay,
  pcmLevel,
} from "../shared/audio-meters.js";
import {
  acquireMicrophone,
  releaseMicrophone,
  setMicrophoneMuted,
  getSharedMicrophoneStream,
  isMicrophoneContextOk,
  getRecommendedMicUrl,
} from "../shared/mic-capture.js";
import { PipelineDebug, setPipelineDebug } from "../shared/pipeline-debug.js";
import { MicEchoGuard, isEchoSuppressed } from "../shared/mic-input-gate.js";

const role = document.body.dataset.role;
const isCaller = role === "caller";
const TOKEN_REFRESH_MS = 9 * 60 * 1000;

const els = {
  roomId: document.getElementById("roomId"),
  myLanguage: document.getElementById("myLanguage"),
  partnerLanguage: document.getElementById("partnerLanguage"),
  joinBtn: document.getElementById("joinBtn"),
  leaveBtn: document.getElementById("leaveBtn"),
  callStatus: document.getElementById("callStatus"),
  speakStatus: document.getElementById("speakStatus"),
  listenStatus: document.getElementById("listenStatus"),
  peerBanner: document.getElementById("peerBanner"),
  micMeterFill: document.getElementById("micMeterFill"),
  micMeterLabel: document.getElementById("micMeterLabel"),
  speakerMeterFill: document.getElementById("speakerMeterFill"),
  speakerMeterLabel: document.getElementById("speakerMeterLabel"),
  audioStats: document.getElementById("audioStats"),
  micHelp: document.getElementById("micHelp"),
  muteMicBtn: document.getElementById("muteMicBtn"),
  log: document.getElementById("log"),
  debugPanel: document.getElementById("debugPanel"),
  debugDiagnosis: document.getElementById("debugDiagnosis"),
  debugCounters: document.getElementById("debugCounters"),
  debugEvents: document.getElementById("debugEvents"),
};

let pipelineDebug = null;

let call = null;
let interpreter = null;
let pcmSender = null;
let remoteMonitor = null;
let micMonitor = null;
let micStream = null;
let azureConfig = null;
let interpreterStarted = false;
let roomReady = false;
let mediaReady = false;
let tokenRefreshTimer = null;
let sendWatchdogTimer = null;
let lastWatchPcmBytes = 0;
let lastWatchRtpBytes = 0;
let micMuted = false;
let activeRoomId = null;
let pendingServerLogs = [];
let serverLogFlushTimer = null;
let micEchoGuard = null;
let echoSuppressedUi = false;

const micMeter = new LevelMeterDisplay({
  fillEl: els.micMeterFill,
  labelEl: els.micMeterLabel,
  idleLabel: "Mic idle",
  activeLabel: "Mic streaming to Azure",
  mutedLabel: "Mic muted — not sent to Azure",
});

const speakerMeter = new LevelMeterDisplay({
  fillEl: els.speakerMeterFill,
  labelEl: els.speakerMeterLabel,
  idleLabel: "Speaker idle",
  activeLabel: "Playing partner voice",
});

function log(message, type = "") {
  const entry = document.createElement("div");
  entry.className = `entry ${type}`.trim();
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  els.log.prepend(entry);
  pipelineDebug?.event("app", message, type === "error" ? "error" : type === "success" ? "success" : "info");
}

function queueServerLog(message, type = "", source = "app") {
  if (!activeRoomId) return;
  pendingServerLogs.push({
    at: new Date().toISOString(),
    source,
    level: type === "error" ? "error" : type === "success" ? "success" : "info",
    message: String(message ?? ""),
  });
  scheduleServerLogFlush();
}

function scheduleServerLogFlush() {
  if (serverLogFlushTimer) return;
  serverLogFlushTimer = setTimeout(() => {
    flushServerLogs();
  }, 800);
}

function flushServerLogs() {
  serverLogFlushTimer = null;
  if (!pendingServerLogs.length || !call?.socket?.connected || !activeRoomId) {
    return;
  }
  const batch = pendingServerLogs.splice(0, 40);
  call.socket.emit("client-activity-log", {
    roomId: activeRoomId,
    role,
    entries: batch,
  });
}

function clearServerLogQueue() {
  if (serverLogFlushTimer) {
    clearTimeout(serverLogFlushTimer);
    serverLogFlushTimer = null;
  }
  pendingServerLogs = [];
  activeRoomId = null;
}

function populateLanguages() {
  for (const select of [els.myLanguage, els.partnerLanguage]) {
    LANGUAGE_OPTIONS.forEach((lang) => {
      const option = document.createElement("option");
      option.value = lang.code;
      option.textContent = lang.label;
      select.appendChild(option);
      if (isCaller) {
        if (select === els.myLanguage && lang.code === "en") option.selected = true;
        if (select === els.partnerLanguage && lang.code === "es") option.selected = true;
      } else {
        if (select === els.myLanguage && lang.code === "es") option.selected = true;
        if (select === els.partnerLanguage && lang.code === "en") option.selected = true;
      }
    });
  }
}

function setStatus(el, connected, label, active = false) {
  const dotClass = active ? "active" : connected ? "connected" : "";
  el.innerHTML = `<span class="status-dot ${dotClass}"></span>${label}`;
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function updateAudioStats(stats) {
  if (!stats) return;
  const parts = [
    `Sent to partner: ${formatKb(stats.bytesSent)} (${stats.chunksSent || 0} frames)`,
    `Received: ${formatKb(stats.bytesReceived)}`,
    stats.channelOpen ? "WebRTC voice open" : "WebRTC voice connecting",
  ];
  if (stats.chunksDropped > 0) {
    parts.push(`${stats.chunksDropped} dropped`);
  }
  if (stats.sendPaused) {
    parts.push("send paused");
  }
  els.audioStats.textContent = parts.join(" · ");
}

function warnIfMixedProtocol() {
  const protocol = window.location.protocol;
  log(
    `Using ${protocol}// — open BOTH tabs with the same URL type (both https://localhost:3443 recommended).`,
    protocol === "https:" ? "" : "error"
  );
}

function setPeerBanner(visible, message) {
  els.peerBanner.hidden = !visible;
  els.peerBanner.textContent = message;
}

function updateSpeakStatusForMicGate() {
  if (!interpreterStarted) return;
  const partnerLang = getLanguageOption(els.partnerLanguage.value);
  if (micMuted) {
    setStatus(els.speakStatus, true, "Mic muted — partner will not hear you");
  } else if (echoSuppressedUi) {
    setStatus(els.speakStatus, true, "Partner speaking — mic paused (echo guard)");
  } else {
    setStatus(els.speakStatus, true, `Speaking — partner hears ${partnerLang.label}`);
  }
}

function updateMicMuteUi() {
  const stream = getSharedMicrophoneStream() || micStream;
  const muted = micMuted;
  if (els.muteMicBtn) {
    els.muteMicBtn.disabled = !stream?.active;
    els.muteMicBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    els.muteMicBtn.textContent = muted ? "Unmute microphone" : "Mute microphone";
  }
  els.micMeterFill?.parentElement?.classList.toggle("muted", muted || echoSuppressedUi);
  micMeter.setMuted(muted);
  micMeter.setEchoPaused(echoSuppressedUi && !muted);
  pipelineDebug?.setState("micMuted", muted);
  pipelineDebug?.setState("echoGuardActive", echoSuppressedUi);
  updateSpeakStatusForMicGate();
}

function handleEchoGuardChange(active) {
  echoSuppressedUi = active;
  pipelineDebug?.setState("echoGuardActive", active);
  if (active) {
    micMeter.reset();
    pipelineDebug?.event("mic", "Echo guard — mic paused while partner audio plays", "info");
  }
  updateMicMuteUi();
}

function toggleMicMute() {
  const stream = getSharedMicrophoneStream() || micStream;
  if (!stream?.active) return;
  micMuted = setMicrophoneMuted(!micMuted);
  updateMicMuteUi();
  log(micMuted ? "Microphone muted — Azure will not receive your voice" : "Microphone unmuted", micMuted ? "" : "success");
}

async function ensureMicrophone() {
  micStream = await acquireMicrophone();
  return micStream;
}

async function startMicMonitor() {
  micMonitor = new MicLevelMonitor((level) => micMeter.set(level));
  try {
    const stream = await ensureMicrophone();
    await micMonitor.start(stream);
    if (els.micHelp) els.micHelp.hidden = true;
    updateMicMuteUi();
    log("Microphone streaming (16 kHz path to Azure when interpreter starts)", "success");
  } catch (err) {
    showMicHelp(err.message);
    throw err;
  }
}

function showMicHelp(message) {
  if (!els.micHelp) return;
  const url = getRecommendedMicUrl();
  els.micHelp.hidden = false;
  els.micHelp.innerHTML = message + (url ? ` <a href="${url}">Open secure URL</a>` : "");
}

async function stopMicMonitor() {
  if (micMonitor) {
    await micMonitor.stop();
    micMonitor = null;
  }
  micMeter.reset();
}

async function stopRemoteMonitor() {
  if (remoteMonitor) {
    await remoteMonitor.stop();
    remoteMonitor = null;
  }
  speakerMeter.reset();
}

async function releaseMic() {
  await stopMicMonitor();
  releaseMicrophone();
  micStream = null;
  micMuted = false;
  updateMicMuteUi();
}

function clearSendWatchdog() {
  if (sendWatchdogTimer) {
    clearInterval(sendWatchdogTimer);
    sendWatchdogTimer = null;
  }
  lastWatchPcmBytes = 0;
  lastWatchRtpBytes = 0;
}

function startSendWatchdog() {
  clearSendWatchdog();
  sendWatchdogTimer = setInterval(() => {
    if (!call?.mediaReady || !interpreterStarted) return;

    const pcmBytes = call.pcmBytesQueued ?? 0;
    const rtpBytes = call.rtpBytesSent ?? 0;

    if (pcmBytes > lastWatchPcmBytes + 2000 && rtpBytes <= lastWatchRtpBytes + 100) {
      const msg =
        "Translated audio queued locally but WebRTC RTP is not moving — retrying voice link";
      log(msg, "error");
      pipelineDebug?.event("watchdog", msg, "error");
      pcmSender?.setVoiceLinkReady(true);
      pcmSender?.flushPendingQueue();
      void call.playRemoteAudio(call.remoteAudioEl);
    }

    lastWatchPcmBytes = pcmBytes;
    lastWatchRtpBytes = rtpBytes;
  }, 5000);
}

async function unlockAllAudio() {
  if (call?.remoteAudioEl) {
    try {
      await call.remoteAudioEl.play();
    } catch {
      /* needs gesture */
    }
  }
  if (pcmSender) {
    await pcmSender.ensureContext();
    await pcmSender.resumeContext();
  }
}

function clearTokenRefresh() {
  if (tokenRefreshTimer) {
    clearInterval(tokenRefreshTimer);
    tokenRefreshTimer = null;
  }
}

function scheduleTokenRefresh() {
  clearTokenRefresh();
  tokenRefreshTimer = setInterval(async () => {
    if (!interpreterStarted || !interpreter) return;
    try {
      const tokenRes = await fetch("/api/token");
      const tokenBody = await tokenRes.json();
      if (tokenRes.ok && tokenBody.token) {
        const updated = await interpreter.refreshAuthorizationToken(tokenBody.token);
        if (updated) {
          log("Azure token updated on live session", "success");
        }
      }
    } catch {
      log("Azure token refresh failed — reconnect if translation stops", "error");
    }
  }, TOKEN_REFRESH_MS);
}

async function maybeStartInterpreter() {
  if (interpreterStarted || !interpreter || !azureConfig || !roomReady) return;

  const partnerLang = getLanguageOption(els.partnerLanguage.value);
  const myLang = getLanguageOption(els.myLanguage.value);

  try {
    setStatus(els.speakStatus, false, "Starting Azure streaming translator…", true);

    await stopMicMonitor();
    if (!micStream?.active) {
      micStream = await acquireMicrophone();
      log("Microphone ready for Azure", "success");
    }

    const tokenRes = await fetch("/api/token");
    const tokenBody = await tokenRes.json();
    if (!tokenRes.ok) {
      throw new Error(tokenBody.error || "Failed to fetch Azure token");
    }

    await interpreter.start({
      targetLanguage: partnerLang.code,
      targetLocale: localeForLanguageCode(partnerLang.code),
      voiceName: partnerLang.voice,
      usePersonalVoice: azureConfig.usePersonalVoice,
      v2Endpoint: azureConfig.v2Endpoint,
      token: tokenBody.token,
      region: azureConfig.region,
      mediaStream: micStream,
    });

    interpreterStarted = true;
    scheduleTokenRefresh();
    startSendWatchdog();
    setStatus(els.speakStatus, true, `Speaking — partner hears ${partnerLang.label}`);
    log(
      `Streaming mic → Azure → partner (${myLang.label} → ${partnerLang.label}). Speak naturally.`,
      "success"
    );
  } catch (err) {
    const message = err?.message || String(err);
    setStatus(els.speakStatus, false, `Interpreter failed: ${message.slice(0, 60)}`);
    log(message, "error");
  }
}

async function startSession() {
  const roomId = els.roomId.value.trim();
  if (!roomId) {
    log("Enter a room ID", "error");
    return;
  }

  els.joinBtn.disabled = true;
  interpreterStarted = false;
  roomReady = false;
  mediaReady = false;
  activeRoomId = roomId;
  pendingServerLogs = [];
  speakerMeter.reset();
  setPeerBanner(
    true,
    isCaller
      ? "Waiting for the Callee app — open /callee/ in another tab and join the same room."
      : "Waiting for the Caller app — they must join the same room too."
  );

  try {
    await startMicMonitor();
    micEchoGuard = new MicEchoGuard({ onChange: handleEchoGuardChange });
    pipelineDebug = new PipelineDebug(role);
    setPipelineDebug(pipelineDebug);
    pipelineDebug.mount({
      panelEl: els.debugPanel,
      diagnosisEl: els.debugDiagnosis,
      countersEl: els.debugCounters,
      eventsEl: els.debugEvents,
    });
    pipelineDebug.onServerEvent = ({ stage, message, level }) => {
      queueServerLog(message, level === "error" ? "error" : level === "success" ? "success" : "info", stage);
    };
    pipelineDebug.setState("micStreamActive", true);

    azureConfig = await fetchAzureCredentials();
    const partnerLang = getLanguageOption(els.partnerLanguage.value);

    pcmSender = new StreamingPcmSender();
    await pcmSender.ensureContext();

    interpreter = new LiveInterpreterSession({
      onLog: log,
      onPrepareMic: async () => {
        await stopMicMonitor();
      },
      onTranslating: ({ text, detectedLanguage, translations }) => {
        if (isEchoSuppressed() || !text) return;
        setStatus(els.speakStatus, true, "Translating your speech…", true);
        log(`You said (${detectedLanguage}): ${text}`);
        const translated = translationForPartner(translations, partnerLang);
        if (translated) log(`Sending to partner: ${translated}`);
      },
      onTranslated: ({ text, detectedLanguage, translations }) => {
        if (!text) return;
        updateSpeakStatusForMicGate();
        log(`Sent (${detectedLanguage}): ${text}`, "success");
        const translated = translationForPartner(translations, partnerLang);
        if (translated) log(`Partner will hear: ${translated}`, "success");
      },
      onAudioChunk: (chunk, chunkNum) => {
        if (micMuted || isEchoSuppressed()) return;
        const level = pcmLevel(chunk);
        micMeter.pulse(Math.max(level, 0.15));
        if (!call) return;
        call.streamTranslatedPcm(chunk);
        if (chunkNum === 1) {
          log("Translated voice streaming to partner (WebRTC media track)", "success");
        }
      },
    });

    call = new WebRtcCall({
      role,
      onLog: log,
      onRoomReady: async () => {
        roomReady = true;
        pipelineDebug?.setState("roomReady", true);
        pipelineDebug?.event("room", "Both peers in room", "success");
        setPeerBanner(false);
        setStatus(els.callStatus, true, "Both sides in room — WebRTC voice negotiating…");
        log("Both apps connected — starting Azure on this side", "success");
        els.leaveBtn.disabled = false;
        await maybeStartInterpreter();
      },
      onPeerLeft: async () => {
        roomReady = false;
        mediaReady = false;
        pipelineDebug?.setState("roomReady", false);
        pipelineDebug?.setState("mediaReady", false);
        setStatus(els.callStatus, false, "Waiting for peer");
        setStatus(els.speakStatus, false, "Not speaking");
        setStatus(els.listenStatus, false, "Not listening");
        setPeerBanner(true, "Partner left the room. Waiting for them to rejoin.");
        await pauseSpeakingForPeerDisconnect();
      },
      onConnectionStateChange: (state) => {
        if (state === "connected") {
          setStatus(els.callStatus, true, "Call connected");
        } else if (state === "disconnected" || state === "failed") {
          setStatus(els.listenStatus, false, "Partner voice disconnected");
        }
      },
      onMediaReady: async () => {
        mediaReady = true;
        pipelineDebug?.setState("mediaReady", true);
        pipelineDebug?.setState("voiceLinkReady", true);
        setStatus(els.listenStatus, true, "Listening — partner voice via WebRTC");
        pcmSender?.setVoiceLinkReady(true);
        await unlockAllAudio();
        startSendWatchdog();
      },
      onRemoteAudioStream: async (stream) => {
        setStatus(els.listenStatus, true, "Listening — playing partner translation", true);
        await stopRemoteMonitor();
        remoteMonitor = new MicLevelMonitor((level) => {
          speakerMeter.set(level);
          micEchoGuard?.notifySpeakerLevel(level);
        });
        await remoteMonitor.start(stream);
        log("Partner translated voice playing (Opus + jitter buffer)", "success");
      },
      onAudioStats: updateAudioStats,
    });

    call.prepareOutgoingMedia(pcmSender);
    call.connect(roomId);

    pipelineDebug.setReportHandler((snapshot) => {
      if (call?.socket?.connected) {
        call.socket.emit("debug-pipeline-report", {
          roomId,
          role,
          snapshot,
        });
      }
    });
    warnIfMixedProtocol();
    log("Partner audio path: WebRTC media track (Opus/RTP), not data channel", "success");
    setStatus(els.callStatus, false, "Waiting for peer in room…");
    setStatus(els.speakStatus, false, "Not speaking yet");
    setStatus(els.listenStatus, false, "Not listening yet");
    updateAudioStats({ bytesSent: 0, bytesReceived: 0, chunksDropped: 0, channelOpen: false });
    log(`Joined room "${roomId}" as ${role}`, "success");
    log(`Caller: Partner hears = Spanish. Callee: Partner hears = English.`);
  } catch (err) {
    log(err.message, "error");
    els.joinBtn.disabled = false;
    setPeerBanner(false);
    await releaseMic();
  }
}

async function pauseSpeakingForPeerDisconnect() {
  clearTokenRefresh();
  clearSendWatchdog();
  if (interpreter) {
    interpreter.clearRestartTimer();
    if (interpreter.running) {
      await interpreter.stop();
    }
  }
  interpreterStarted = false;
  pcmSender?.setVoiceLinkReady(false);
  pcmSender?.resetSchedule();
  pipelineDebug?.setState("voiceLinkReady", false);
  pipelineDebug?.setState("azureRunning", false);
}

async function stopInterpreter() {
  clearTokenRefresh();
  clearSendWatchdog();
  if (interpreter) {
    interpreter.clearRestartTimer();
    await interpreter.stopAndForget();
    interpreter = null;
  }
  interpreterStarted = false;
  setStatus(els.speakStatus, false, "Not speaking");
  speakerMeter.reset();
}

async function destroyMediaPipeline() {
  if (pcmSender) {
    await pcmSender.close();
    pcmSender = null;
  }
}

async function leaveSession() {
  log("Left session");
  flushServerLogs();
  pipelineDebug?.unmount();
  setPipelineDebug(null);
  pipelineDebug = null;
  micEchoGuard?.reset();
  micEchoGuard = null;
  echoSuppressedUi = false;

  await stopInterpreter();
  await destroyMediaPipeline();
  await stopRemoteMonitor();
  await releaseMic();
  if (call) {
    call.disconnect();
    call = null;
  }
  azureConfig = null;
  roomReady = false;
  mediaReady = false;
  els.joinBtn.disabled = false;
  els.leaveBtn.disabled = true;
  setStatus(els.callStatus, false, "Not connected");
  setStatus(els.listenStatus, false, "Not listening");
  setPeerBanner(false);
  updateAudioStats({ bytesSent: 0, bytesReceived: 0, chunksDropped: 0, channelOpen: false });
  clearServerLogQueue();
}

function init() {
  populateLanguages();
  els.roomId.value = "demo-room-1";
  els.joinBtn.addEventListener("click", () => {
    void unlockAllAudio();
    void startSession();
  });
  els.leaveBtn.addEventListener("click", leaveSession);
  if (els.muteMicBtn) {
    els.muteMicBtn.disabled = true;
    els.muteMicBtn.addEventListener("click", () => {
      void unlockAllAudio();
      toggleMicMute();
    });
  }
  document.addEventListener(
    "click",
    () => {
      void unlockAllAudio();
    },
    { once: false }
  );
  els.leaveBtn.disabled = true;
  setPeerBanner(false);

  if (!isMicrophoneContextOk()) {
    showMicHelp(
      "This page URL cannot use the microphone. Browsers require HTTPS or http://localhost."
    );
  }
}

init();

/** Test hook for Playwright E2E (not used in normal demo). */
window.__demoTest = () => ({
  interpreterStarted,
  bytesSent: call?.bytesSent ?? pcmSender?.getBytesScheduled?.() ?? 0,
  bytesReceived: call?.bytesReceived ?? 0,
  channelOpen: call?.mediaReady ?? false,
  roomReady,
  mediaReady,
  micMuted,
  pipeline: pipelineDebug?.snapshot?.() ?? null,
});
