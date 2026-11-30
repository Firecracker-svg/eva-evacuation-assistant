/**
 * E.V.A Audio & Automated Voice-Over Engine
 * - Synthesizes realistic piezo buzzer / emergency alarm tones via Web Audio API
 * - Speaks live evacuation announcements via Web Speech API (speechSynthesis)
 */
class EvaAudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.85;
    this.buzzerTimer = null;
    this.voiceTimer = null;
    this.activeMode = "none"; // "none" | "manual" | "fire" | "quake" | "dual"
    this.selectedVoiceName = "";
    this.onTranscriptChange = null;
    this.onSpeakingChange = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted) {
      this.stopAll();
    }
  }

  setVolume(val01) {
    this.volume = Math.max(0, Math.min(1, val01));
  }

  getVoices() {
    if (!("speechSynthesis" in window)) return [];
    return window.speechSynthesis.getVoices() || [];
  }

  setVoiceName(name) {
    this.selectedVoiceName = name;
  }

  playTone(freq, durationSec, type = "square", gainScale = 0.28) {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    const targetGain = Math.max(0.001, this.volume * gainScale);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(targetGain, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  playManualBuzzerPulse() {
    this.playTone(960, 0.18, "sawtooth", 0.25);
    setTimeout(() => this.playTone(760, 0.18, "sawtooth", 0.22), 200);
  }

  playFireSirenPulse() {
    this.playTone(1180, 0.22, "square", 0.24);
    setTimeout(() => this.playTone(880, 0.22, "square", 0.22), 240);
  }

  playQuakeAlertPulse() {
    this.playTone(540, 0.26, "sawtooth", 0.28);
    setTimeout(() => this.playTone(420, 0.28, "sawtooth", 0.26), 300);
  }

  startAlarmLoop(mode) {
    this.stopBuzzerLoop();
    this.activeMode = mode;

    if (mode === "none" || this.muted) return;

    const runPulse = () => {
      if (this.muted) return;
      if (mode === "manual") this.playManualBuzzerPulse();
      else if (mode === "fire" || mode === "dual") this.playFireSirenPulse();
      else if (mode === "quake") this.playQuakeAlertPulse();
    };

    runPulse();
    const intervalMs = mode === "manual" ? 650 : 950;
    this.buzzerTimer = setInterval(runPulse, intervalMs);
  }

  stopBuzzerLoop() {
    if (this.buzzerTimer) {
      clearInterval(this.buzzerTimer);
      this.buzzerTimer = null;
    }
  }

  speak(text) {
    if (this.onTranscriptChange) {
      this.onTranscriptChange(text);
    }
    if (this.muted || !("speechSynthesis" in window)) return;

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.volume = this.volume;
      utter.rate = 0.98;
      utter.pitch = 1.0;

      const voices = this.getVoices();
      if (this.selectedVoiceName) {
        const found = voices.find((v) => v.name === this.selectedVoiceName);
        if (found) utter.voice = found;
      }

      utter.onstart = () => {
        if (this.onSpeakingChange) this.onSpeakingChange(true);
      };
      utter.onend = () => {
        if (this.onSpeakingChange) this.onSpeakingChange(false);
      };
      utter.onerror = () => {
        if (this.onSpeakingChange) this.onSpeakingChange(false);
      };

      window.speechSynthesis.speak(utter);
    } catch {
      if (this.onSpeakingChange) this.onSpeakingChange(false);
    }
  }

  startEmergencyVoiceLoop(type, occupancyText) {
    this.stopVoiceLoop();
    const getScript = () => {
      if (type === "dual") {
        return `Emergency! Flame and seismic earthquake activity detected simultaneously. ${occupancyText} Evacuate Office Rooms 1 and 2 immediately and scan your RFID badge at the Safe Assembly Area.`;
      }
      if (type === "fire") {
        return `Attention! Flame detected by ESP32 Fire Node. ${occupancyText} Please evacuate Office Rooms 1 and 2 immediately via the nearest exit and proceed to the Safe Assembly Area.`;
      }
      if (type === "quake") {
        return `Warning! Earthquake seismic activity detected by ESP32 Seismic Node. Drop, cover, and hold on until shaking stops, then evacuate Office Rooms 1 and 2 to the Safe Assembly Area. ${occupancyText}`;
      }
      return "Emergency evacuation alarm active. Proceed to the Safe Assembly Area.";
    };

    this.speak(getScript());
    this.voiceTimer = setInterval(() => {
      if (!this.muted && (!("speechSynthesis" in window) || !window.speechSynthesis.speaking)) {
        this.speak(getScript());
      }
    }, 11000);
  }

  stopVoiceLoop() {
    if (this.voiceTimer) {
      clearInterval(this.voiceTimer);
      this.voiceTimer = null;
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (this.onSpeakingChange) this.onSpeakingChange(false);
  }

  stopAll() {
    this.stopBuzzerLoop();
    this.stopVoiceLoop();
    this.activeMode = "none";
  }
}

window.EvaAudioEngine = EvaAudioEngine;
