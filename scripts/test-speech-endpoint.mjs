import "dotenv/config";
import * as sdk from "microsoft-cognitiveservices-speech-sdk";

const key = process.env.SPEECH_KEY;
const region = process.env.SPEECH_REGION;
const resourceName = process.env.SPEECH_RESOURCE_NAME;

async function getToken() {
  const res = await fetch(
    `https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`,
    {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    }
  );
  if (!res.ok) throw new Error(`Token failed: ${res.status} ${await res.text()}`);
  return res.text();
}

function testConfig(label, build) {
  return new Promise((resolve) => {
    let config;
    try {
      config = build();
    } catch (err) {
      resolve({ label, ok: false, error: `config: ${err.message}` });
      return;
    }

    const autoDetect = sdk.AutoDetectSourceLanguageConfig.fromOpenRange();
    const pushStream = sdk.AudioInputStream.createPushStream();
    const audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);

    const recognizer = sdk.TranslationRecognizer.FromConfig(
      config,
      autoDetect,
      audioConfig
    );

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      recognizer.stopContinuousRecognitionAsync(
        () => {
          recognizer.close();
          resolve({ label, ...result });
        },
        () => {
          recognizer.close();
          resolve({ label, ...result });
        }
      );
    };

    recognizer.canceled = (_s, e) => {
      finish({
        ok: false,
        reason: sdk.CancellationReason[e.reason],
        error: e.errorDetails,
      });
    };

    const timer = setTimeout(() => finish({ ok: true, note: "No error for 2s" }), 2000);

    recognizer.startContinuousRecognitionAsync(
      () => {},
      (err) => finish({ ok: false, error: String(err) })
    );
  });
}

async function main() {
  const token = await getToken();
  const custom = `wss://${resourceName}.cognitiveservices.azure.com/stt/speech/universal/v2`;
  const regional = `wss://${region}.stt.speech.microsoft.com/speech/universal/v2`;

  const tests = [
    [
      "fromSubscription + regional v2 property",
      () => {
        const c = sdk.SpeechTranslationConfig.fromSubscription(key, region);
        c.setProperty(sdk.PropertyId.SpeechServiceConnection_Endpoint, regional);
        c.addTargetLanguage("es");
        c.voiceName = "es-ES-ElviraNeural";
        return c;
      },
    ],
    [
      "fromSubscription + custom v2 property",
      () => {
        const c = sdk.SpeechTranslationConfig.fromSubscription(key, region);
        c.setProperty(sdk.PropertyId.SpeechServiceConnection_Endpoint, custom);
        c.addTargetLanguage("es");
        c.voiceName = "es-ES-ElviraNeural";
        return c;
      },
    ],
    [
      "fromEndpoint regional + key",
      () => {
        const c = sdk.SpeechTranslationConfig.fromEndpoint(new URL(regional), key);
        c.addTargetLanguage("es");
        c.voiceName = "es-ES-ElviraNeural";
        return c;
      },
    ],
    [
      "fromEndpoint custom + key",
      () => {
        const c = sdk.SpeechTranslationConfig.fromEndpoint(new URL(custom), key);
        c.addTargetLanguage("es");
        c.voiceName = "es-ES-ElviraNeural";
        return c;
      },
    ],
    [
      "fromAuthorizationToken + custom endpoint property",
      () => {
        const c = sdk.SpeechTranslationConfig.fromAuthorizationToken(token, region);
        c.setProperty(sdk.PropertyId.SpeechServiceConnection_Endpoint, custom);
        c.addTargetLanguage("es");
        c.voiceName = "es-ES-ElviraNeural";
        return c;
      },
    ],
    [
      "fromAuthorizationToken + regional endpoint property",
      () => {
        const c = sdk.SpeechTranslationConfig.fromAuthorizationToken(token, region);
        c.setProperty(sdk.PropertyId.SpeechServiceConnection_Endpoint, regional);
        c.addTargetLanguage("es");
        c.voiceName = "es-ES-ElviraNeural";
        return c;
      },
    ],
  ];

  for (const [label, build] of tests) {
    console.log(await testConfig(label, build));
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
