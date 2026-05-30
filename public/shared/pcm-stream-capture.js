import { getPipelineDebug } from "./pipeline-debug.js";
import { shouldSendMicToAzure } from "./mic-input-gate.js";

/** Target frame size for mic → Azure streaming (~20 ms at 16 kHz). */
export const MIC_FRAME_SAMPLES = 320;

/**
 * Streams microphone PCM to Azure Speech SDK push input at 16 kHz.
 * Uses AudioWorklet when available; falls back to ScriptProcessor(512).
 */
export async function createMicPushStream(sdk, mediaStream) {
  const sampleRate = 16000;
  const format = sdk.AudioStreamFormat.getWaveFormatPCM(sampleRate, 16, 1);
  const pushStream = sdk.AudioInputStream.createPushStream(format);
  const audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);

  const context = new AudioContext({
    sampleRate,
    latencyHint: "interactive",
  });
  await context.resume();

  const source = context.createMediaStreamSource(mediaStream);
  let closed = false;
  let teardown = () => {};

  const writePcm = (buffer) => {
    if (!closed && buffer?.byteLength && shouldSendMicToAzure()) {
      pushStream.write(buffer);
      getPipelineDebug()?.recordMicToAzure(buffer.byteLength);
    }
  };

  try {
    await context.audioWorklet.addModule("/shared/pcm-capture-processor.js");
    const worklet = new AudioWorkletNode(context, "pcm-capture-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
    });
    worklet.port.onmessage = (event) => writePcm(event.data);
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    source.connect(worklet);
    worklet.connect(silentGain);
    silentGain.connect(context.destination);
    teardown = () => {
      worklet.port.onmessage = null;
      worklet.disconnect();
      silentGain.disconnect();
    };
  } catch {
    const processor = context.createScriptProcessor(512, 1, 1);
    const silentGain = context.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (event) => {
      if (closed) return;
      const input = event.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const sample = Math.max(-1, Math.min(1, input[i]));
        pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      }
      writePcm(pcm.buffer);
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(context.destination);
    teardown = () => {
      processor.onaudioprocess = null;
      processor.disconnect();
      silentGain.disconnect();
    };
  }

  return {
    audioConfig,
    sampleRate,
    async resume() {
      if (context.state === "suspended") {
        await context.resume();
      }
    },
    close() {
      closed = true;
      teardown();
      source.disconnect();
      try {
        pushStream.close();
      } catch {
        /* already closed */
      }
      context.close().catch(() => {});
    },
  };
}
