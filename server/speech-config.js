export function getV2Endpoint(region) {
  return `wss://${region}.stt.speech.microsoft.com/speech/universal/v2`;
}

export function resolveSpeechConfig({
  speechKey,
  speechRegion = "eastus",
  speechResourceName = "",
} = {}) {
  const resourceName = speechResourceName?.trim() || "";

  if (!speechKey) {
    return { error: "Missing SPEECH_KEY in .env" };
  }

  if (resourceName.includes("://") || resourceName.endsWith("/")) {
    return {
      error:
        'If set, SPEECH_RESOURCE_NAME must be the Azure resource name only (e.g. "my-speech"), not a URL.',
      hint: "You can also remove SPEECH_RESOURCE_NAME — the app uses the regional v2 endpoint by default.",
      invalidValue: resourceName,
    };
  }

  return {
    region: speechRegion,
    resourceName: resourceName || null,
    v2Endpoint: getV2Endpoint(speechRegion),
  };
}

export function buildConfigError(speechConfig) {
  if (!speechConfig.error) return null;
  return {
    error: speechConfig.error,
    hint: speechConfig.hint,
    invalidValue: speechConfig.invalidValue,
  };
}
