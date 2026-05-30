import { applyConversationAzureAudioProperties } from "./conversation-audio.js";
import { createMicPushStream } from "./pcm-stream-capture.js";
import { getPipelineDebug } from "./pipeline-debug.js";
import {
  extractRecognitionMeta,
  shouldSkipDuplicateFinal,
} from "./recognition-meta.js";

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

function translationsToObject(translations) {
  if (!translations) return {};
  if (typeof translations.entries === "function") {
    return Object.fromEntries(translations.entries());
  }
  if (typeof translations === "object") {
    return { ...translations };
  }
  return {};
}

export function translationForPartner(translations, partnerLang) {
  const locale = localeForLanguageCode(partnerLang.code);
  return translations[locale] || translations[partnerLang.code];
}

function toArrayBuffer(audio) {
  if (!audio) return null;
  if (audio instanceof ArrayBuffer) return audio;
  if (ArrayBuffer.isView(audio)) {
    return audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength);
  }
  if (typeof audio.slice === "function") return audio.slice(0);
  return null;
}

function createPushAudioPipeline(sdk, mediaStream) {
  return createMicPushStream(sdk, mediaStream);
}

export { createMicPushStream };

const LOCALE_BY_CODE = {
  en: "en-US",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  it: "it-IT",
  pt: "pt-BR",
  ja: "ja-JP",
  ko: "ko-KR",
  "zh-Hans": "zh-CN",
  hi: "hi-IN",
  ar: "ar-SA",
  ru: "ru-RU",
};

export function localeForLanguageCode(code) {
  return LOCALE_BY_CODE[code] || "en-US";
}

/** Azure v2 Live Interpreter expects https in fromEndpoint; server may return wss. */
export function normalizeV2EndpointUrl(v2Endpoint) {
  return v2Endpoint.replace(/^wss:\/\//i, "https://");
}

function createSpeechTranslationConfig(sdk, { token, region, v2Endpoint }) {
  const endpointUrl = normalizeV2EndpointUrl(v2Endpoint);

  if (typeof sdk.SpeechTranslationConfig.fromEndpoint === "function") {
    const config = sdk.SpeechTranslationConfig.fromEndpoint(new URL(endpointUrl));
    config.authorizationToken = token;
    return config;
  }

  const config = sdk.SpeechTranslationConfig.fromAuthorizationToken(token, region);
  config.setProperty(sdk.PropertyId.SpeechServiceConnection_Endpoint, v2Endpoint);
  return config;
}

export class LiveInterpreterSession {
  constructor({ onLog, onTranslating, onTranslated, onAudioChunk, onPrepareMic }) {
    this.onLog = onLog || (() => {});
    this.onTranslating = onTranslating || (() => {});
    this.onTranslated = onTranslated || (() => {});
    this.onAudioChunk = onAudioChunk || (() => {});
    this.onPrepareMic = onPrepareMic || (() => Promise.resolve());
    this.recognizer = null;
    this.audioPipeline = null;
    this.speechTranslationConfig = null;
    this.lastStartOptions = null;
    this.running = false;
    this.synthChunks = 0;
    this.restartTimer = null;
    this.lastFinalText = "";
    this.lastFinalAt = 0;
  }

  clearRestartTimer() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  scheduleRestart(reason) {
    if (!this.lastStartOptions || this.restartTimer) return;
    this.onLog(`Azure session ended (${reason}) — restarting in 1s…`, "error");
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.lastStartOptions) {
        void this.start(this.lastStartOptions).catch((err) => {
          this.onLog(`Azure restart failed: ${err.message}`, "error");
        });
      }
    }, 1000);
  }

  async refreshAuthorizationToken(token) {
    if (!token) return false;
    if (this.speechTranslationConfig) {
      this.speechTranslationConfig.authorizationToken = token;
      return true;
    }
    return false;
  }

  buildRecognizer(sdk, speechTranslationConfig, audioConfig) {
    const autoDetectConfig = sdk.AutoDetectSourceLanguageConfig.fromOpenRange();

    if (typeof sdk.TranslationRecognizer?.FromConfig === "function") {
      return sdk.TranslationRecognizer.FromConfig(
        speechTranslationConfig,
        autoDetectConfig,
        audioConfig
      );
    }

    autoDetectConfig.properties.mergeTo(speechTranslationConfig.properties);
    speechTranslationConfig.setProperty(
      sdk.PropertyId.SpeechServiceConnection_RecoLanguage,
      "en-US"
    );
    return new sdk.TranslationRecognizer(speechTranslationConfig, audioConfig);
  }

  wireRecognizer(sdk) {
    this.recognizer.recognizing = (_s, e) => {
      if (e.result.reason === sdk.ResultReason.TranslatingSpeech) {
        const { text, detectedLanguage } = extractRecognitionMeta(sdk, e.result);
        if (!text) return;
        this.onTranslating({
          text,
          detectedLanguage,
          translations: translationsToObject(e.result.translations),
        });
        getPipelineDebug()?.bump("azureTranslating");
        getPipelineDebug()?.event("azure", `Translating (${detectedLanguage}): ${text.slice(0, 60)}`);
      }
    };

    this.recognizer.recognized = (_s, e) => {
      if (e.result.reason === sdk.ResultReason.TranslatedSpeech) {
        const { text, detectedLanguage } = extractRecognitionMeta(sdk, e.result);
        const now = Date.now();
        if (
          shouldSkipDuplicateFinal({
            text,
            now,
            lastText: this.lastFinalText,
            lastAt: this.lastFinalAt,
          })
        ) {
          getPipelineDebug()?.event("azure", `Skipped duplicate: ${text.slice(0, 50)}`);
          return;
        }
        this.lastFinalText = text;
        this.lastFinalAt = now;

        this.onTranslated({
          text,
          detectedLanguage,
          translations: translationsToObject(e.result.translations),
        });
        getPipelineDebug()?.bump("azureTranslated");
        getPipelineDebug()?.event(
          "azure",
          `Translated (${detectedLanguage}): ${text.slice(0, 50) || ""}`,
          "success"
        );
      } else if (e.result.reason === sdk.ResultReason.RecognizedSpeech) {
        this.onLog("Speech recognized but not translated — check Azure language support", "error");
      }
    };

    this.recognizer.canceled = (_s, e) => {
      if (e.reason === sdk.CancellationReason.Error) {
        this.onLog(`Azure error: ${e.errorDetails}`, "error");
        getPipelineDebug()?.event("azure", `Error: ${e.errorDetails}`, "error");
        this.running = false;
        this.scheduleRestart("error");
      } else if (e.reason === sdk.CancellationReason.EndOfStream) {
        this.running = false;
      }
    };

    this.recognizer.synthesizing = (_s, e) => {
      const raw = e.result?.audio;
      const audio = toArrayBuffer(raw);
      if (audio && audio.byteLength > 0) {
        this.synthChunks += 1;
        getPipelineDebug()?.recordAzureSynth(audio.byteLength);
        this.onAudioChunk(audio, this.synthChunks);
      }
    };
  }

  async start(options) {
    const {
      targetLanguage,
      targetLocale,
      voiceName,
      usePersonalVoice,
      v2Endpoint,
      token,
      region,
      mediaStream,
    } = options;

    this.clearRestartTimer();
    await this.stop();

    this.lastStartOptions = { ...options };

    const sdk = window.SpeechSDK;
    if (!sdk) {
      throw new Error("Azure Speech SDK not loaded");
    }

    if (!token) {
      throw new Error("Missing Azure speech token — reload and try again");
    }

    const translationTarget = targetLocale || targetLanguage;

    await this.onPrepareMic();

    const speechTranslationConfig = createSpeechTranslationConfig(sdk, {
      token,
      region,
      v2Endpoint,
    });
    this.speechTranslationConfig = speechTranslationConfig;
    speechTranslationConfig.addTargetLanguage(translationTarget);
    speechTranslationConfig.voiceName = usePersonalVoice ? "personal-voice" : voiceName;
    applyConversationAzureAudioProperties(speechTranslationConfig, sdk);

    const attempts = [];

    if (mediaStream?.active) {
      attempts.push({
        label: "shared microphone stream (16 kHz streaming)",
        getConfig: async () => {
          this.audioPipeline = await createMicPushStream(sdk, mediaStream);
          return this.audioPipeline.audioConfig;
        },
      });
    }

    if (typeof sdk.AudioConfig.fromDefaultMicrophoneInput === "function") {
      attempts.push({
        label: "default microphone",
        getConfig: async () => sdk.AudioConfig.fromDefaultMicrophoneInput(),
      });
    }

    if (attempts.length === 0) {
      throw new Error("No microphone input available for Azure Speech SDK");
    }

    let lastError = null;

    for (const attempt of attempts) {
      try {
        if (this.audioPipeline) {
          this.audioPipeline.close();
          this.audioPipeline = null;
        }

        const audioConfig = await attempt.getConfig();
        if (this.audioPipeline?.resume) {
          await this.audioPipeline.resume();
        }

        this.recognizer = this.buildRecognizer(sdk, speechTranslationConfig, audioConfig);
        this.synthChunks = 0;
        this.wireRecognizer(sdk);

        await new Promise((resolve, reject) => {
          this.recognizer.startContinuousRecognitionAsync(
            resolve,
            (err) =>
              reject(new Error(typeof err === "string" ? err : err?.message || String(err)))
          );
        });

        this.running = true;
        getPipelineDebug()?.setState("azureRunning", true);
        getPipelineDebug()?.event("azure", `Session active → ${translationTarget}`, "success");
        this.onLog(
          `Live Interpreter active (${attempt.label}) → ${translationTarget}. Speak a full sentence.`,
          "success"
        );
        return;
      } catch (err) {
        lastError = err;
        this.onLog(`${attempt.label} failed: ${err.message}`, "error");
        if (this.recognizer) {
          try {
            this.recognizer.close();
          } catch {
            /* ignore */
          }
          this.recognizer = null;
        }
        if (this.audioPipeline) {
          this.audioPipeline.close();
          this.audioPipeline = null;
        }
      }
    }

    throw lastError || new Error("Could not start Azure Live Interpreter");
  }

  async stop() {
    this.clearRestartTimer();

    if (this.recognizer) {
      const recognizer = this.recognizer;
      this.recognizer = null;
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

    if (this.audioPipeline) {
      this.audioPipeline.close();
      this.audioPipeline = null;
    }

    this.running = false;
    this.synthChunks = 0;
    this.lastFinalText = "";
    this.lastFinalAt = 0;
    getPipelineDebug()?.setState("azureRunning", false);
  }

  async stopAndForget() {
    this.lastStartOptions = null;
    await this.stop();
    this.speechTranslationConfig = null;
  }
}

export async function fetchAzureCredentials() {
  const [configRes, tokenRes] = await Promise.all([
    fetch("/api/config"),
    fetch("/api/token"),
  ]);

  const configBody = await configRes.json().catch(() => ({}));
  const tokenBody = await tokenRes.json().catch(() => ({}));

  if (!configRes.ok) {
    const parts = [configBody.error, configBody.hint].filter(Boolean);
    throw new Error(parts.join(" — ") || "Failed to load Azure config");
  }
  if (!tokenRes.ok) {
    throw new Error(tokenBody.error || "Failed to fetch Azure token");
  }

  return { ...configBody, token: tokenBody.token };
}
