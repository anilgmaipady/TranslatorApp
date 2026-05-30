import {
  LANGUAGE_OPTIONS,
  getLanguageOption,
  TranslatedAudioPlayer,
  LiveInterpreterSession,
  fetchAzureCredentials,
} from "../shared/azure-interpreter.js";
import { WebRtcCall } from "../shared/webrtc-call.js";

const role = document.body.dataset.role;
const isCaller = role === "caller";

const els = {
  roomId: document.getElementById("roomId"),
  myLanguage: document.getElementById("myLanguage"),
  partnerLanguage: document.getElementById("partnerLanguage"),
  joinBtn: document.getElementById("joinBtn"),
  leaveBtn: document.getElementById("leaveBtn"),
  callStatus: document.getElementById("callStatus"),
  interpreterStatus: document.getElementById("interpreterStatus"),
  log: document.getElementById("log"),
};

let call = null;
let interpreter = null;
let audioPlayer = null;
let sessionActive = false;

function log(message, type = "") {
  const entry = document.createElement("div");
  entry.className = `entry ${type}`.trim();
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
  els.log.prepend(entry);
}

function populateLanguages() {
  for (const select of [els.myLanguage, els.partnerLanguage]) {
    LANGUAGE_OPTIONS.forEach((lang, index) => {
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

function setStatus(el, connected, label) {
  el.innerHTML = `<span class="status-dot ${connected ? "connected" : ""}"></span>${label}`;
}

async function startSession() {
  const roomId = els.roomId.value.trim();
  if (!roomId) {
    log("Enter a room ID", "error");
    return;
  }

  els.joinBtn.disabled = true;

  try {
    const azure = await fetchAzureCredentials();
    const partnerLang = getLanguageOption(els.partnerLanguage.value);

    audioPlayer = new TranslatedAudioPlayer();
    interpreter = new LiveInterpreterSession({
      onLog: log,
      onTranslating: ({ text, detectedLanguage, translations }) => {
        els.interpreterStatus.innerHTML =
          '<span class="status-dot active"></span>Translating…';
        log(`(${detectedLanguage || "?"}) ${text}`);
        const translated = translations[partnerLang.code];
        if (translated) log(`→ ${translated}`);
      },
      onTranslated: ({ text, detectedLanguage, translations }) => {
        els.interpreterStatus.innerHTML =
          '<span class="status-dot connected"></span>Listening';
        log(`Done (${detectedLanguage}): ${text}`, "success");
        const translated = translations[partnerLang.code];
        if (translated) log(`Translated: ${translated}`, "success");
      },
      onAudioChunk: (chunk) => {
        if (call) call.sendAudioChunk(chunk);
      },
    });

    call = new WebRtcCall({
      role,
      onLog: log,
      onPeerJoined: async () => {
        setStatus(els.callStatus, true, "Peer connected — starting interpreter");
        await interpreter.start({
          targetLanguage: partnerLang.code,
          voiceName: partnerLang.voice,
          usePersonalVoice: azure.usePersonalVoice,
          v2Endpoint: azure.v2Endpoint,
          token: azure.token,
          region: azure.region,
        });
        sessionActive = true;
        els.leaveBtn.disabled = false;
      },
      onPeerLeft: async () => {
        setStatus(els.callStatus, false, "Waiting for peer");
        await stopInterpreter();
      },
      onConnectionStateChange: (state) => {
        if (state === "connected") {
          setStatus(els.callStatus, true, "Call connected");
        }
      },
      onAudioData: async (chunk) => {
        await audioPlayer.playPcmChunk(chunk);
      },
    });

    call.connect(roomId);
    setStatus(els.callStatus, false, "Waiting for peer in room…");
    setStatus(els.interpreterStatus, false, "Waiting for call");
    log(`Joined room "${roomId}" as ${role}`, "success");
    log(`You speak freely — Azure detects language. Partner hears ${partnerLang.label}.`);
  } catch (err) {
    log(err.message, "error");
    els.joinBtn.disabled = false;
  }
}

async function stopInterpreter() {
  if (interpreter) {
    await interpreter.stop();
    interpreter = null;
  }
  sessionActive = false;
  if (audioPlayer) audioPlayer.reset();
  setStatus(els.interpreterStatus, false, "Stopped");
}

async function leaveSession() {
  await stopInterpreter();
  if (call) {
    call.disconnect();
    call = null;
  }
  els.joinBtn.disabled = false;
  els.leaveBtn.disabled = true;
  setStatus(els.callStatus, false, "Not connected");
  log("Left session");
}

function init() {
  populateLanguages();
  els.roomId.value = "demo-room-1";
  els.joinBtn.addEventListener("click", startSession);
  els.leaveBtn.addEventListener("click", leaveSession);
  els.leaveBtn.disabled = true;
}

init();
