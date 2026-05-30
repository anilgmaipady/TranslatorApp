export function isMicrophoneContextOk() {
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1";
}

export function getRecommendedMicUrl() {
  const { protocol, hostname, port } = window.location;
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    if (protocol === "https:") return null;
    const httpsPort = port === "3000" ? "3443" : port;
    return `https://${hostname}:${httpsPort}${window.location.pathname}`;
  }
  const httpsPort = port === "3000" ? "3443" : port || "3443";
  return `https://${hostname}:${httpsPort}${window.location.pathname}`;
}

export function formatMicrophoneError(err) {
  const name = err?.name || "";
  const message = err?.message || String(err);

  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return new Error(
      "Microphone blocked. On Mac: System Settings → Privacy & Security → Microphone → turn on your browser. Reload and click Allow."
    );
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return new Error("No microphone found. Connect a mic or check System Settings → Sound → Input.");
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return new Error(
      "Microphone is in use by another app (Zoom, Teams, etc.). Close it and try again."
    );
  }
  if (!isMicrophoneContextOk()) {
    const url = getRecommendedMicUrl();
    return new Error(
      url
        ? `Microphone blocked on this URL. Open ${url} instead (HTTPS or localhost required).`
        : "Microphone requires HTTPS or http://localhost — not a LAN IP over plain HTTP."
    );
  }
  return new Error(`Microphone error (${name || "unknown"}): ${message}`);
}

let sharedStream = null;
let micMuted = false;

export function isMicrophoneMuted() {
  return micMuted;
}

export function setMicrophoneMuted(muted) {
  micMuted = Boolean(muted);
  if (sharedStream) {
    const tracks =
      (sharedStream.getAudioTracks?.().length
        ? sharedStream.getAudioTracks()
        : null) ||
      sharedStream.getTracks?.().filter((track) => track.kind === "audio") ||
      [];
    for (const track of tracks) {
      track.enabled = !micMuted;
    }
  }
  return micMuted;
}

export function getSharedMicrophoneStream() {
  return sharedStream;
}

export async function acquireMicrophone() {
  if (sharedStream?.active) {
    return sharedStream;
  }

  if (sharedStream) {
    sharedStream = null;
  }

  if (!isMicrophoneContextOk()) {
    throw formatMicrophoneError({ name: "SecurityError" });
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      "This browser cannot access the microphone. Use Chrome or Edge on Mac for best results."
    );
  }

  try {
    sharedStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: { ideal: 16000 },
      },
      video: false,
    });
    setMicrophoneMuted(micMuted);
    return sharedStream;
  } catch (err) {
    sharedStream = null;
    throw formatMicrophoneError(err);
  }
}

export function releaseMicrophone() {
  if (sharedStream) {
    sharedStream.getTracks().forEach((track) => track.stop());
    sharedStream = null;
  }
  micMuted = false;
}

export async function listMicrophoneDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === "audioinput");
}
