/**
 * Injected in place of the Azure Speech SDK bundle during Playwright E2E runs.
 * Emits synthetic PCM on an interval so the real app sends audio over WebRTC.
 */
export const MOCK_SPEECH_SDK_SOURCE = `
(function () {
  const PropertyId = {
    SpeechServiceConnection_Endpoint: "SpeechServiceConnection_Endpoint",
    SpeechServiceConnection_SynthOutputFormat: "SpeechServiceConnection_SynthOutputFormat",
    Speech_SegmentationSilenceTimeoutMs: "Speech_SegmentationSilenceTimeoutMs",
    SpeechServiceConnection_AutoDetectSourceLanguageResult:
      "SpeechServiceConnection_AutoDetectSourceLanguageResult",
    SpeechServiceConnection_RecoLanguage: "SpeechServiceConnection_RecoLanguage",
  };

  const ResultReason = {
    TranslatingSpeech: 1,
    TranslatedSpeech: 2,
    RecognizedSpeech: 3,
  };

  const CancellationReason = { Error: 1 };

  class FakeRecognizer {
    constructor() {
      this.synthesizing = null;
      this.recognizing = null;
      this.recognized = null;
      this.canceled = null;
      this._interval = null;
      this._ticks = 0;
    }

    startContinuousRecognitionAsync(onSuccess, onError) {
      try {
        this._interval = setInterval(() => {
          this._ticks += 1;
          const pcm = new Int16Array(320);
          for (let i = 0; i < pcm.length; i++) {
            pcm[i] = Math.round(Math.sin((this._ticks + i) / 8) * 12000);
          }
          if (this.synthesizing) {
            this.synthesizing(null, { result: { audio: pcm.buffer } });
          }
          if (this._ticks % 4 === 0 && this.recognized) {
            this.recognized(null, {
              result: {
                reason: ResultReason.TranslatedSpeech,
                text: "e2e test phrase",
                properties: {
                  getProperty: () => "en-US",
                },
                translations: {
                  entries: function () {
                    return [
                      ["es-ES", "frase de prueba"],
                      ["es", "frase de prueba"],
                    ];
                  },
                },
              },
            });
          }
        }, 80);
        onSuccess();
      } catch (err) {
        onError(err);
      }
    }

    stopContinuousRecognitionAsync(onSuccess) {
      clearInterval(this._interval);
      this._interval = null;
      onSuccess();
    }

    close() {
      clearInterval(this._interval);
      this._interval = null;
    }
  }

  window.SpeechSDK = {
    PropertyId,
    ResultReason,
    CancellationReason,
    SpeechTranslationConfig: {
      fromEndpoint: function () {
        return {
          authorizationToken: "",
          voiceName: "",
          addTargetLanguage: function () {},
          setProperty: function () {},
        };
      },
      fromAuthorizationToken: function () {
        return {
          authorizationToken: "",
          voiceName: "",
          addTargetLanguage: function () {},
          setProperty: function () {},
        };
      },
    },
    AutoDetectSourceLanguageConfig: {
      fromOpenRange: function () {
        return { properties: { mergeTo: function () {} } };
      },
    },
    TranslationRecognizer: {
      FromConfig: function () {
        return new FakeRecognizer();
      },
    },
    AudioConfig: {
      fromDefaultMicrophoneInput: function () {
        return {};
      },
      fromStreamInput: function () {
        return {};
      },
    },
    AudioStreamFormat: {
      getWaveFormatPCM: function () {
        return {};
      },
    },
    AudioInputStream: {
      createPushStream: function () {
        return { write: function () {}, close: function () {} };
      },
    },
  };
})();
`;
