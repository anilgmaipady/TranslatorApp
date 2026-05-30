import { isMicrophoneMuted } from "./mic-capture.js";

let echoSuppressed = false;

export function setEchoSuppressed(suppressed) {
  echoSuppressed = Boolean(suppressed);
}

export function isEchoSuppressed() {
  return echoSuppressed;
}

/** True when mic PCM may be sent to Azure (not user-muted, not echo-guarded). */
export function shouldSendMicToAzure() {
  return !isMicrophoneMuted() && !echoSuppressed;
}

/**
 * Pauses mic → Azure while partner audio is playing (prevents speaker→mic feedback loops).
 */
export class MicEchoGuard {
  constructor({
    threshold = 0.035,
    holdMs = 700,
    cooldownMs = 450,
    onChange = null,
  } = {}) {
    this.threshold = threshold;
    this.holdMs = holdMs;
    this.cooldownMs = cooldownMs;
    this.onChange = onChange;
    this.releaseTimer = null;
  }

  notifySpeakerLevel(level) {
    if (level >= this.threshold) {
      this.extendHold();
    }
  }

  extendHold() {
    if (!echoSuppressed) {
      setEchoSuppressed(true);
      this.onChange?.(true);
    }
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      setEchoSuppressed(false);
      this.onChange?.(false);
    }, this.holdMs + this.cooldownMs);
  }

  reset() {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
    if (echoSuppressed) {
      setEchoSuppressed(false);
      this.onChange?.(false);
    }
  }
}
