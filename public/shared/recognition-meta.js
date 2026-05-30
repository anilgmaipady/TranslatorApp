/** Extract source language + display text from Azure translation results. */
export function extractRecognitionMeta(sdk, result) {
  const text = String(result?.text ?? "").trim();
  let detectedLanguage =
    result?.properties?.getProperty?.(
      sdk.PropertyId.SpeechServiceConnection_AutoDetectSourceLanguageResult
    ) || "";

  if (!detectedLanguage) {
    detectedLanguage =
      result?.properties?.getProperty?.(sdk.PropertyId.SpeechServiceConnection_RecoLanguage) || "";
  }

  if (!detectedLanguage && result?.language) {
    detectedLanguage = result.language;
  }

  return { text, detectedLanguage: detectedLanguage || "?" };
}

/** Skip repeated final results (common when speaker audio feeds back into the mic). */
export function shouldSkipDuplicateFinal({ text, now, lastText, lastAt, windowMs = 6000 }) {
  if (!text) return false;
  return text === lastText && now - lastAt < windowMs;
}
