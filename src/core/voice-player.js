import {
  clamp,
  computeLipLevelFromSpectrum,
  pickPreferredVoice,
} from "../rig.js";

const MIN_SPEED_RATE = 0.75;
const MAX_SPEED_RATE = 1.35;

/**
 * Compute normalized audio playbackRate and TTS rate/pitch parameters.
 */
export function computeAudioPlayConfig(speedRate = 1.0) {
  const raw =
    typeof speedRate === "number"
      ? speedRate
      : typeof speedRate === "string" && speedRate.trim() !== ""
      ? Number(speedRate)
      : NaN;

  const playbackRate = Number.isFinite(raw)
    ? clamp(raw, MIN_SPEED_RATE, MAX_SPEED_RATE)
    : 1.0;

  return {
    playbackRate,
    ttsRate: playbackRate,
    ttsPitch: clamp(1.15 + (playbackRate - 1) * 0.25, 0.85, 1.5),
  };
}

function defaultNow() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * Create a reusable voice playback & microphone lip-sync controller.
 */
export function createVoicePlayer() {
  let voiceAudio = null;
  let voiceAudioCtx = null;
  let voiceSource = null;
  let voiceAnalyser = null;
  let voiceData = null;
  let voicePlaying = false;
  let playbackToken = 0;
  let activeAudioToken = 0;

  let synthSpeechUntil = 0;
  let synthFallbackTimer = null;
  let activeOnEnd = null;

  let disposed = false;
  let micActive = false;
  let micToken = 0;
  let micPendingPromise = null;
  let micStream = null;
  let micAudioCtx = null;
  let micSource = null;
  let micAnalyser = null;
  let micData = null;

  function stopStreamTracks(stream) {
    if (stream && typeof stream.getTracks === "function") {
      for (const track of stream.getTracks()) {
        track?.stop?.();
      }
    }
  }

  function closeAudioContext(ctx) {
    if (ctx && typeof ctx.close === "function") {
      Promise.resolve(ctx.close()).catch(() => {});
    }
  }

  function invokeOnEnd() {
    const cb = activeOnEnd;
    activeOnEnd = null;
    if (typeof cb === "function") {
      cb();
    }
  }

  function clearSynthTimer() {
    if (synthFallbackTimer !== null) {
      clearTimeout(synthFallbackTimer);
      synthFallbackTimer = null;
    }
  }

  function ensureVoiceAudio() {
    if (voiceAudio) return voiceAudio;
    const AudioCtor = globalThis.Audio;
    if (typeof AudioCtor !== "function") {
      throw new Error("当前环境不支持 Audio 播放。");
    }
    voiceAudio = new AudioCtor();
    voiceAudio.preload = "auto";
    voiceAudio.addEventListener?.("ended", () => {
      if (!voicePlaying || activeAudioToken !== playbackToken) return;
      voicePlaying = false;
      invokeOnEnd();
    });
    voiceAudio.addEventListener?.("error", () => {
      if (!voicePlaying || activeAudioToken !== playbackToken) return;
      voicePlaying = false;
      invokeOnEnd();
    });
    return voiceAudio;
  }

  function ensureVoiceAnalyser() {
    if (voiceAnalyser) return;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioCtx !== "function" || !voiceAudio) return;

    voiceAudioCtx = new AudioCtx();
    voiceSource = voiceAudioCtx.createMediaElementSource(voiceAudio);
    const analyser = voiceAudioCtx.createAnalyser();
    analyser.fftSize = 256;
    voiceSource.connect(analyser);
    analyser.connect(voiceAudioCtx.destination);
    voiceAnalyser = analyser;
    voiceData = new Uint8Array(analyser.frequencyBinCount);
  }

  function stopAll() {
    playbackToken += 1;
    clearSynthTimer();
    synthSpeechUntil = 0;
    voicePlaying = false;
    activeOnEnd = null;

    if (voiceAudio) {
      try {
        voiceAudio.pause?.();
        if ("currentTime" in voiceAudio) {
          voiceAudio.currentTime = 0;
        }
      } catch {
        // Ignore reset errors on unloaded media elements
      }
    }

    const synth = globalThis.speechSynthesis;
    if (synth && typeof synth.cancel === "function") {
      synth.cancel();
    }
  }

  async function playLine({ text = "", audioSrc, speedRate = 1.0, onEnd } = {}) {
    stopAll();
    const myToken = playbackToken;
    activeOnEnd = typeof onEnd === "function" ? onEnd : null;

    const { playbackRate, ttsRate, ttsPitch } = computeAudioPlayConfig(speedRate);

    if (audioSrc) {
      try {
        const audio = ensureVoiceAudio();
        ensureVoiceAnalyser();
        if (voiceAudioCtx && voiceAudioCtx.state === "suspended") {
          await voiceAudioCtx.resume?.();
        }
        if (myToken !== playbackToken) {
          return { mode: "cancelled" };
        }
        audio.pause?.();
        audio.src = audioSrc;
        audio.currentTime = 0;
        audio.playbackRate = playbackRate;
        if (myToken !== playbackToken) {
          return { mode: "cancelled" };
        }
        activeAudioToken = myToken;
        await audio.play();
        if (myToken !== playbackToken) {
          if (activeAudioToken === myToken) {
            try {
              audio.pause?.();
            } catch {
              // Ignore pause errors during cancellation
            }
            voicePlaying = false;
          }
          return { mode: "cancelled" };
        }
        voicePlaying = true;
        return { mode: "audio", playbackRate };
      } catch {
        if (myToken !== playbackToken) {
          return { mode: "cancelled" };
        }
        if (activeAudioToken === myToken) {
          voicePlaying = false;
        }
      }
    }

    if (myToken !== playbackToken) {
      return { mode: "cancelled" };
    }

    const safeText = String(text ?? "");
    const durationMs = Math.max(1800, safeText.length * 145) / playbackRate;
    synthSpeechUntil = defaultNow() + durationMs;

    const synth = globalThis.speechSynthesis;
    const Utterance = globalThis.SpeechSynthesisUtterance;
    if (synth && typeof synth.speak === "function" && typeof Utterance === "function") {
      synth.cancel?.();
      const utter = new Utterance(safeText);
      utter.lang = "zh-CN";
      const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
      const preferred = pickPreferredVoice(voices, "zh");
      if (preferred) utter.voice = preferred;
      utter.rate = ttsRate;
      utter.pitch = ttsPitch;
      utter.onend = () => {
        if (myToken !== playbackToken) return;
        synthSpeechUntil = 0;
        clearSynthTimer();
        invokeOnEnd();
      };
      utter.onerror = () => {
        if (myToken !== playbackToken) return;
        synthSpeechUntil = 0;
        clearSynthTimer();
        invokeOnEnd();
      };
      synth.speak(utter);
      return { mode: "tts", ttsRate, ttsPitch, durationMs };
    }

    synthFallbackTimer = setTimeout(() => {
      if (myToken !== playbackToken) return;
      synthSpeechUntil = 0;
      synthFallbackTimer = null;
      invokeOnEnd();
    }, durationMs);

    return { mode: "silent", ttsRate, ttsPitch, durationMs };
  }

  async function startMic() {
    if (disposed) return { active: false };
    if (micActive) return true;
    if (micPendingPromise) return micPendingPromise;

    const getUserMedia = globalThis.navigator?.mediaDevices?.getUserMedia;
    if (typeof getUserMedia !== "function") {
      throw new Error("当前环境不支持麦克风访问。");
    }

    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioCtx !== "function") {
      throw new Error("当前环境不支持 AudioContext。");
    }

    const myMicToken = micToken;
    const pending = (async () => {
      let stream = null;
      let ctx = null;
      try {
        stream = await getUserMedia.call(globalThis.navigator.mediaDevices, {
          audio: true,
        });
        if (disposed || myMicToken !== micToken) {
          stopStreamTracks(stream);
          return { active: false };
        }

        ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);

        if (disposed || myMicToken !== micToken) {
          try {
            src?.disconnect?.();
            analyser?.disconnect?.();
          } catch {
            // Ignore disconnect errors
          }
          stopStreamTracks(stream);
          closeAudioContext(ctx);
          return { active: false };
        }

        micStream = stream;
        micAudioCtx = ctx;
        micSource = src;
        micAnalyser = analyser;
        micData = new Uint8Array(analyser.frequencyBinCount);
        micActive = true;
        return true;
      } catch (err) {
        stopStreamTracks(stream);
        closeAudioContext(ctx);
        throw err;
      } finally {
        if (micPendingPromise === pending) {
          micPendingPromise = null;
        }
      }
    })();

    micPendingPromise = pending;
    return pending;
  }

  function stopMic() {
    micToken += 1;
    micPendingPromise = null;
    micActive = false;

    try {
      micSource?.disconnect?.();
      micAnalyser?.disconnect?.();
    } catch {
      // Ignore disconnect errors
    }

    stopStreamTracks(micStream);
    closeAudioContext(micAudioCtx);

    micStream = null;
    micAudioCtx = null;
    micSource = null;
    micAnalyser = null;
    micData = null;
  }

  function sampleLipLevel(now = defaultNow()) {
    if (micActive && micAnalyser && micData) {
      micAnalyser.getByteFrequencyData(micData);
      return computeLipLevelFromSpectrum(micData);
    }
    if (voicePlaying && voiceAnalyser && voiceData) {
      voiceAnalyser.getByteFrequencyData(voiceData);
      return computeLipLevelFromSpectrum(voiceData);
    }
    if (now < synthSpeechUntil) {
      const tSec = now / 1000;
      return clamp(
        0.45 + 0.4 * Math.sin(tSec * 22) + 0.2 * Math.cos(tSec * 35),
        0.08,
        0.95
      );
    }
    return 0;
  }

  function isMicActive() {
    return micActive;
  }

  function isPlaying() {
    return voicePlaying || defaultNow() < synthSpeechUntil;
  }

  function dispose() {
    disposed = true;
    stopAll();
    stopMic();

    try {
      voiceSource?.disconnect?.();
      voiceAnalyser?.disconnect?.();
    } catch {
      // Ignore disconnect errors
    }

    closeAudioContext(voiceAudioCtx);

    voiceAudio = null;
    voiceAudioCtx = null;
    voiceSource = null;
    voiceAnalyser = null;
    voiceData = null;
    activeAudioToken = 0;
  }

  return {
    playLine,
    startMic,
    stopMic,
    stopAll,
    sampleLipLevel,
    isMicActive,
    isPlaying,
    dispose,
  };
}
