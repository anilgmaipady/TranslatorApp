import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getLanguageOption,
  localeForLanguageCode,
  normalizeV2EndpointUrl,
  translationForPartner,
  LiveInterpreterSession,
} from "../public/shared/azure-interpreter.js";

describe("language helpers", () => {
  it("getLanguageOption falls back to English", () => {
    expect(getLanguageOption("unknown").code).toBe("en");
    expect(getLanguageOption("es").label).toBe("Spanish");
  });

  it("localeForLanguageCode maps codes to BCP-47", () => {
    expect(localeForLanguageCode("es")).toBe("es-ES");
    expect(localeForLanguageCode("zh-Hans")).toBe("zh-CN");
    expect(localeForLanguageCode("xx")).toBe("en-US");
  });

  it("normalizeV2EndpointUrl converts wss to https", () => {
    expect(normalizeV2EndpointUrl("wss://eastus.stt.speech.microsoft.com/speech/universal/v2")).toBe(
      "https://eastus.stt.speech.microsoft.com/speech/universal/v2"
    );
  });

  it("translationForPartner prefers locale key then code", () => {
    const partner = getLanguageOption("es");
    expect(translationForPartner({ "es-ES": "Hola" }, partner)).toBe("Hola");
    expect(translationForPartner({ es: "Hola" }, partner)).toBe("Hola");
    expect(translationForPartner({}, partner)).toBeUndefined();
  });
});

describe("LiveInterpreterSession", () => {
  let session;

  beforeEach(() => {
    session = new LiveInterpreterSession({
      onLog: vi.fn(),
      onAudioChunk: vi.fn(),
      onPrepareMic: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(async () => {
    session.recognizer = null;
    await session.stop();
    delete global.window?.SpeechSDK;
  });

  it("buildRecognizer uses FromConfig when available", () => {
    const recognizer = { close: vi.fn() };
    const sdk = {
      AutoDetectSourceLanguageConfig: {
        fromOpenRange: () => ({ properties: { mergeTo: vi.fn() } }),
      },
      TranslationRecognizer: {
        FromConfig: vi.fn(() => recognizer),
      },
      PropertyId: { SpeechServiceConnection_RecoLanguage: "RecoLanguage" },
    };

    const config = { properties: { setProperty: vi.fn() } };
    const audio = {};
    const result = session.buildRecognizer(sdk, config, audio);
    expect(sdk.TranslationRecognizer.FromConfig).toHaveBeenCalled();
    expect(result).toBe(recognizer);
  });

  it("wireRecognizer forwards synthesis audio chunks", () => {
    const sdk = {
      ResultReason: { TranslatingSpeech: 1, TranslatedSpeech: 2, RecognizedSpeech: 3 },
      PropertyId: { SpeechServiceConnection_AutoDetectSourceLanguageResult: "lid" },
      CancellationReason: { Error: 1 },
    };

    session.recognizer = {};
    session.wireRecognizer(sdk);

    const audio = new ArrayBuffer(4);
    session.recognizer.synthesizing(null, {
      result: { audio },
    });

    expect(session.onAudioChunk).toHaveBeenCalledWith(expect.any(ArrayBuffer), 1);
  });

  it("start throws when Speech SDK is missing", async () => {
    global.window = {};
    await expect(
      session.start({
        targetLanguage: "es",
        targetLocale: "es-ES",
        voiceName: "es-ES-ElviraNeural",
        usePersonalVoice: false,
        v2Endpoint: "wss://eastus.stt.speech.microsoft.com/speech/universal/v2",
        token: "token",
        region: "eastus",
      })
    ).rejects.toThrow(/Speech SDK not loaded/);
  });

  it("start configures translation with v2 endpoint and token", async () => {
    const properties = [];
    const config = {
      authorizationToken: "",
      addTargetLanguage: vi.fn(),
      voiceName: "",
      setProperty: vi.fn((id, value) => properties.push([id, value])),
    };

    global.window = {
      SpeechSDK: {
        SpeechTranslationConfig: {
          fromEndpoint: vi.fn(() => config),
        },
        PropertyId: {
          SpeechServiceConnection_SynthOutputFormat: "SynthOutputFormat",
          Speech_SegmentationSilenceTimeoutMs: "SegmentationSilenceTimeoutMs",
          SpeechServiceConnection_RecoLanguage: "RecoLanguage",
        },
        AutoDetectSourceLanguageConfig: {
          fromOpenRange: () => ({ properties: { mergeTo: vi.fn() } }),
        },
        TranslationRecognizer: {
          FromConfig: vi.fn(() => ({
            startContinuousRecognitionAsync: (ok) => ok(),
            close: vi.fn(),
          })),
        },
        AudioConfig: {
          fromDefaultMicrophoneInput: vi.fn(() => ({})),
        },
      },
    };

    await session.start({
      targetLanguage: "es",
      targetLocale: "es-ES",
      voiceName: "es-ES-ElviraNeural",
      usePersonalVoice: false,
      v2Endpoint: "wss://eastus.stt.speech.microsoft.com/speech/universal/v2",
      token: "my-token",
      region: "eastus",
    });

    expect(global.window.SpeechSDK.SpeechTranslationConfig.fromEndpoint).toHaveBeenCalled();
    expect(config.authorizationToken).toBe("my-token");
    expect(config.addTargetLanguage).toHaveBeenCalledWith("es-ES");
    expect(config.voiceName).toBe("es-ES-ElviraNeural");
    expect(config.setProperty).toHaveBeenCalledWith("SynthOutputFormat", "raw-16khz-16bit-mono-pcm");
    expect(config.setProperty).toHaveBeenCalledWith("SegmentationSilenceTimeoutMs", "300");
    expect(session.running).toBe(true);
  });
});
