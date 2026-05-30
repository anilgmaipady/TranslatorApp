/**
 * WebRTC voice helpers — media tracks for audio, Socket.IO only for signaling.
 * @see https://learn.microsoft.com/azure/ai-services/speech-service/voice-live-webrtc
 */

/** Prefer Opus with short packetization for conversational latency. */
export function tuneSdpForVoice(sdp) {
  if (!sdp) return sdp;

  let out = sdp;

  // Opus fmtp lines vary by browser; add low-latency flags when missing.
  out = out.replace(/^a=fmtp:(\d+) (.+)$/gm, (line, pt, params) => {
    if (!params.toLowerCase().includes("opus") && !params.includes("minptime")) {
      const lower = params.toLowerCase();
      if (lower.includes("111") || lower.includes("minptime") || params.includes("useinbandfec")) {
        return line;
      }
    }
    if (params.includes("minptime")) return line;
    return `a=fmtp:${pt} ${params};minptime=10;useinbandfec=1`;
  });

  // Some browsers emit fmtp without opus in the string — patch common Opus PT 111.
  out = out.replace(
    /a=fmtp:111 ([^\r\n]+)/g,
    (line, params) => {
      if (params.includes("minptime")) return line;
      return `a=fmtp:111 ${params};minptime=10;useinbandfec=1`;
    }
  );

  return out;
}

/** Tune only the local side SDP before setLocalDescription — never modify remote SDP. */
export function tuneLocalSdpForVoice(description) {
  if (!description?.sdp) return description;
  return { ...description, sdp: tuneSdpForVoice(description.sdp) };
}

export function readAudioRtpBytes(statsReport) {
  let bytesSent = 0;
  let bytesReceived = 0;

  statsReport.forEach((report) => {
    if (report.type === "outbound-rtp" && report.kind === "audio" && report.bytesSent) {
      bytesSent = Math.max(bytesSent, report.bytesSent);
    }
    if (report.type === "inbound-rtp" && report.kind === "audio" && report.bytesReceived) {
      bytesReceived = Math.max(bytesReceived, report.bytesReceived);
    }
  });

  return { bytesSent, bytesReceived };
}
