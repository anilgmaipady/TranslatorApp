export const LANGUAGE_OPTIONS = [
  { code: "en", label: "English", voice: "en-US-JennyNeural" },
  { code: "es", label: "Spanish", voice: "es-ES-ElviraNeural" },
  { code: "fr", label: "French", voice: "fr-FR-DeniseNeural" },
  { code: "de", label: "German", voice: "de-DE-KatjaNeural" },
  { code: "it", label: "Italian", voice: "it-IT-ElsaNeural" },
  { code: "pt", label: "Portuguese", voice: "pt-BR-FranciscaNeural" },
  { code: "ja", label: "Japanese", voice: "ja-JP-NanamiNeural" },
  { code: "ko", label: "Korean", voice: "ko-KR-SunHiNeural" },
  { code: "zh-Hans", label: "Chinese (Simplified)", voice: "zh-CN-XiaoxiaoNeural" },
  { code: "hi", label: "Hindi", voice: "hi-IN-SwaraNeural" },
  { code: "ar", label: "Arabic", voice: "ar-SA-ZariyahNeural" },
  { code: "ru", label: "Russian", voice: "ru-RU-SvetlanaNeural" },
];

export function getLanguageOption(code) {
  return LANGUAGE_OPTIONS.find((l) => l.code === code) || LANGUAGE_OPTIONS[0];
}

export class TranslatedAudioPlayer {
  constructor(sampleRate = 16000) {
    this.sampleRate = sampleRate;
    this.audioContext = null;
    this.nextStartTime = 0;
  }

  async ensureContext() {
    if (!this.audioContext) {
      this.audioContext = new AudioContext({ sampleRate: this.sampleRate });
    }
    if (this.audioContext.state === "suspended") {
      await this.audioContext.resume();
    }
  }

  async playPcmChunk(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength === 0) return;

    await this.ensureContext();

    const int16 = new Int16Array(arrayBuffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }

    const buffer = this.audioContext.createBuffer(1, float32.length, this.sampleRate);
    buffer.copyToChannel(float32, 0);

    const source = this.audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(this.audioContext.destination);

    const now = this.audioContext.currentTime;
    if (this.nextStartTime < now) {
      this.nextStartTime = now + 0.02;
    }

    source.start(this.nextStartTime);
    this.nextStartTime += buffer.duration;
  }

  reset() {
    this.nextStartTime = 0;
  }
}

export class LiveInterpreterSession {
  constructor({ onLog, onTranslating, onTranslated, onAudioChunk }) {
    this.onLog = onLog || (() => {});
    this.onTranslating = onTranslating || (() => {});
    this.onTranslated = onTranslated || (() => {});
    this.onAudioChunk = onAudioChunk || (() => {});
    this.recognizer = null;
    this.running = false;
  }

  async start({ targetLanguage, voiceName, usePersonalVoice, v2Endpoint, token, region }) {
    await this.stop();

    const sdk = window.SpeechSDK;
    if (!sdk) {
      throw new Error("Azure Speech SDK not loaded");
    }

    const endpointUrl = new URL(v2Endpoint);
    const speechTranslationConfig = sdk.SpeechTranslationConfig.fromEndpoint(
      endpointUrl,
      ""
    );
    speechTranslationConfig.authorizationToken = token;
    speechTranslationConfig.addTargetLanguage(targetLanguage);
    speechTranslationConfig.voiceName = usePersonalVoice
      ? "personal-voice"
      : voiceName;

    const autoDetectConfig = sdk.AutoDetectSourceLanguageConfig.fromOpenRange();
    const audioConfig = sdk.AudioConfig.fromDefaultMicrophoneInput();

    this.recognizer = sdk.TranslationRecognizer.FromConfig(
      speechTranslationConfig,
      autoDetectConfig,
      audioConfig
    );

    this.recognizer.recognizing = (_s, e) => {
      if (e.result.reason === sdk.ResultReason.TranslatingSpeech) {
        const lid = e.result.properties.getProperty(
          sdk.PropertyId.SpeechServiceConnection_AutoDetectSourceLanguageResult
        );
        this.onTranslating({
          text: e.result.text,
          detectedLanguage: lid,
          translations: Object.fromEntries(e.result.translations),
        });
      }
    };

    this.recognizer.recognized = (_s, e) => {
      if (e.result.reason === sdk.ResultReason.TranslatedSpeech) {
        const lid = e.result.properties.getProperty(
          sdk.PropertyId.SpeechServiceConnection_AutoDetectSourceLanguageResult
        );
        this.onTranslated({
          text: e.result.text,
          detectedLanguage: lid,
          translations: Object.fromEntries(e.result.translations),
        });
      }
    };

    this.recognizer.canceled = (_s, e) => {
      if (e.reason === sdk.CancellationReason.Error) {
        this.onLog(`Azure error: ${e.errorDetails}`, "error");
      }
    };

    this.recognizer.synthesizing = (_s, e) => {
      const audio = e.result.audio;
      if (audio && audio.byteLength > 0) {
        this.onAudioChunk(audio.slice(0));
      }
    };

    await new Promise((resolve, reject) => {
      this.recognizer.startContinuousRecognitionAsync(resolve, reject);
    });

    this.running = true;
    this.onLog(
      `Live Interpreter active (v2 endpoint, target: ${targetLanguage}${
        usePersonalVoice ? ", personal voice" : ""
      })`,
      "success"
    );
  }

  async stop() {
    if (!this.recognizer) return;

    const recognizer = this.recognizer;
    this.recognizer = null;
    this.running = false;

    await new Promise((resolve) => {
      recognizer.stopContinuousRecognitionAsync(
        () => {
          recognizer.close();
          resolve();
        },
        () => {
          recognizer.close();
          resolve();
        }
      );
    });
  }
}

export async function fetchAzureCredentials() {
  const [configRes, tokenRes] = await Promise.all([
    fetch("/api/config"),
    fetch("/api/token"),
  ]);

  if (!configRes.ok) {
    const err = await configRes.json();
    throw new Error(err.error || "Failed to load Azure config");
  }
  if (!tokenRes.ok) {
    const err = await tokenRes.json();
    throw new Error(err.error || "Failed to fetch Azure token");
  }

  const config = await configRes.json();
  const { token } = await tokenRes.json();
  return { ...config, token };
}
