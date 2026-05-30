export class MicLevelMonitor {
  constructor(onLevel) {
    this.onLevel = onLevel || (() => {});
    this.stream = null;
    this.context = null;
    this.analyser = null;
    this.raf = null;
    this.ownsStream = false;
  }

  async start(stream) {
    await this.stop(false);

    if (stream) {
      this.stream = stream;
      this.ownsStream = false;
    } else {
      const { acquireMicrophone } = await import("./mic-capture.js");
      this.stream = await acquireMicrophone();
      this.ownsStream = false;
    }

    this.context = new AudioContext();
    if (this.context.state === "suspended") {
      await this.context.resume();
    }

    const source = this.context.createMediaStreamSource(this.stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 512;
    source.connect(this.analyser);

    const data = new Uint8Array(this.analyser.fftSize);

    const tick = () => {
      if (!this.analyser) return;
      this.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const sample = (data[i] - 128) / 128;
        sum += sample * sample;
      }
      const rms = Math.sqrt(sum / data.length);
      this.onLevel(Math.min(1, rms * 5));
      this.raf = requestAnimationFrame(tick);
    };

    tick();
  }

  async stop(resetLevel = true) {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = null;
    }
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
    }
    this.analyser = null;
    this.stream = null;
    if (resetLevel) {
      this.onLevel(0);
    }
  }
}

export function pcmLevel(arrayBuffer) {
  if (!arrayBuffer?.byteLength) return 0;
  const samples = new Int16Array(arrayBuffer);
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const n = samples[i] / 32768;
    sum += n * n;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

export class LevelMeterDisplay {
  constructor({ fillEl, labelEl, idleLabel, activeLabel, mutedLabel }) {
    this.fillEl = fillEl;
    this.labelEl = labelEl;
    this.idleLabel = idleLabel;
    this.activeLabel = activeLabel;
    this.mutedLabel = mutedLabel || "Muted";
    this.echoPausedLabel = "Mic paused — partner speaking (echo guard)";
    this.level = 0;
    this.muted = false;
    this.echoPaused = false;
    this.decayTimer = null;
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted) {
      clearTimeout(this.decayTimer);
      this.level = 0;
    }
    this.render(false);
  }

  setEchoPaused(paused) {
    this.echoPaused = paused;
    if (paused) {
      clearTimeout(this.decayTimer);
      this.level = 0;
    }
    this.render(false);
  }

  pulse(level) {
    if (this.muted || this.echoPaused) return;
    this.level = Math.max(level, this.level);
    this.render(true);
    clearTimeout(this.decayTimer);
    this.decayTimer = setTimeout(() => this.decay(), 80);
  }

  set(level) {
    if (this.muted || this.echoPaused) return;
    this.level = level;
    this.render(level > 0.03);
  }

  decay() {
    this.level *= 0.85;
    if (this.level < 0.02) {
      this.level = 0;
      this.render(false);
      return;
    }
    this.render(true);
    this.decayTimer = setTimeout(() => this.decay(), 80);
  }

  render(active) {
    const pct = this.muted || this.echoPaused ? 0 : Math.round(this.level * 100);
    this.fillEl.style.width = `${pct}%`;
    this.fillEl.parentElement.classList.toggle("active", !this.muted && !this.echoPaused && active);
    if (this.muted) {
      this.labelEl.textContent = this.mutedLabel;
      return;
    }
    if (this.echoPaused) {
      this.labelEl.textContent = this.echoPausedLabel;
      return;
    }
    this.labelEl.textContent = active ? this.activeLabel : this.idleLabel;
  }

  reset() {
    clearTimeout(this.decayTimer);
    this.level = 0;
    this.render(this.muted || this.echoPaused);
  }
}
