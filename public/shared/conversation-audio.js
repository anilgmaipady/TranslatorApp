import { PcmCoalescer } from "./pcm-coalescer.js";
import { TranslatedAudioPlayer } from "./translated-audio-player.js";

/**
 * Streaming tuning aligned with VoIP practice:
 * - ~20 ms frames (640 bytes @ 16 kHz mono PCM16) — standard WebRTC packetization
 * - Small jitter buffer (~40 ms initial) — NetEQ-style adaptive playback
 * - Phrase silence ~300 ms — Azure turn detection without long dead air
 */
export const CONVERSATION_AUDIO = {
  sampleRate: 16000,
  frameMs: 20,
  frameBytes: 640,
  player: {
    minLatencyMs: 40,
    maxLatencyMs: 200,
    scheduleAheadMs: 60,
    frameMs: 10,
  },
  coalescer: {
    send: { maxWaitMs: 8, maxBytes: 640 },
    play: { maxWaitMs: 5, maxBytes: 640 },
  },
  webrtc: {
    maxScheduleAheadMs: 120,
    bufferHighWaterMark: 256 * 1024,
    bufferLowWaterMark: 64 * 1024,
  },
  azure: {
    segmentationSilenceTimeoutMs: "300",
    synthOutputFormat: "raw-16khz-16bit-mono-pcm",
    initialSilenceTimeoutMs: "15000",
    endSilenceTimeoutMs: "3000",
  },
};

export function msToSamples(ms, sampleRate = CONVERSATION_AUDIO.sampleRate) {
  return Math.floor((sampleRate * ms) / 1000);
}

export function samplesToMs(samples, sampleRate = CONVERSATION_AUDIO.sampleRate) {
  return (samples / sampleRate) * 1000;
}

/** Simulates Azure synthesis micro-chunks (~10 ms each). */
export function simulateAzureMicroChunks(durationMs, chunkMs = 10) {
  const sampleRate = CONVERSATION_AUDIO.sampleRate;
  const samplesPerChunk = msToSamples(chunkMs, sampleRate);
  const totalSamples = msToSamples(durationMs, sampleRate);
  const chunks = [];

  for (let offset = 0; offset < totalSamples; offset += samplesPerChunk) {
    const length = Math.min(samplesPerChunk, totalSamples - offset);
    const pcm = new Int16Array(length);
    for (let i = 0; i < length; i++) {
      pcm[i] = ((offset + i) % 512) - 256;
    }
    chunks.push(pcm.buffer);
  }

  return chunks;
}

export function createConversationPlayer(options = {}) {
  return new TranslatedAudioPlayer({
    sampleRate: CONVERSATION_AUDIO.sampleRate,
    ...CONVERSATION_AUDIO.player,
    ...options,
  });
}

export function createConversationCoalescers({ onSend, onPlay }) {
  return {
    send: new PcmCoalescer(onSend, CONVERSATION_AUDIO.coalescer.send),
    play: new PcmCoalescer(onPlay, CONVERSATION_AUDIO.coalescer.play),
  };
}

/** Resume Web Audio output — required after the initial click before delayed playback. */
export async function unlockAudioPlayback(player) {
  if (!player) return;
  await player.ensureContext();
  if (player.audioContext?.state === "suspended") {
    await player.audioContext.resume();
  }
}

export async function unlockRemoteAudio(audioEl) {
  if (!audioEl) return;
  try {
    await audioEl.play();
  } catch {
    /* autoplay policy — user gesture from Join should unlock */
  }
}

/**
 * End-to-end send/receive path used by tests:
 * Azure micro-chunks → send coalescer → partner → play coalescer → jitter player.
 */
export class ConversationAudioPipeline {
  constructor({ onWireSend = () => {}, onPlayed = () => {} } = {}) {
    this.onWireSend = onWireSend;
    this.onPlayed = onPlayed;
    this.player = createConversationPlayer();
    this.coalescers = createConversationCoalescers({
      onSend: (buffer) => {
        this.wireChunksSent += 1;
        this.onWireSend(buffer);
        this.receiveFromPartner(buffer);
      },
      onPlay: (buffer) => {
        this.playFlushes += 1;
        this.player.playPcmChunk(buffer);
        this.onPlayed(buffer);
      },
    });
    this.wireChunksSent = 0;
    this.playFlushes = 0;
    this.azureChunksIn = 0;
  }

  pushFromAzure(arrayBuffer) {
    this.azureChunksIn += 1;
    this.coalescers.send.push(arrayBuffer);
  }

  receiveFromPartner(arrayBuffer) {
    this.coalescers.play.push(arrayBuffer);
  }

  flush() {
    this.coalescers.send.flush();
    this.coalescers.play.flush();
  }

  reset() {
    this.coalescers.send.reset();
    this.coalescers.play.reset();
    this.player.reset();
    this.wireChunksSent = 0;
    this.playFlushes = 0;
    this.azureChunksIn = 0;
  }

  getPlayerBufferedMs() {
    return this.player.getBufferedMs();
  }
}

export function applyConversationAzureAudioProperties(speechTranslationConfig, sdk) {
  speechTranslationConfig.setProperty(
    sdk.PropertyId.SpeechServiceConnection_SynthOutputFormat,
    CONVERSATION_AUDIO.azure.synthOutputFormat
  );
  speechTranslationConfig.setProperty(
    sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs,
    CONVERSATION_AUDIO.azure.segmentationSilenceTimeoutMs
  );
  if (sdk.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs) {
    speechTranslationConfig.setProperty(
      sdk.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs,
      CONVERSATION_AUDIO.azure.initialSilenceTimeoutMs
    );
  }
  if (sdk.PropertyId.SpeechServiceConnection_EndSilenceTimeoutMs) {
    speechTranslationConfig.setProperty(
      sdk.PropertyId.SpeechServiceConnection_EndSilenceTimeoutMs,
      CONVERSATION_AUDIO.azure.endSilenceTimeoutMs
    );
  }
}
