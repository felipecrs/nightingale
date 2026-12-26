/**
 * The web mic monitor: every monitored mic goes through its own volume into one bus
 * with a howl guard, an optional reverb and a soft limiter. Nothing on the dry path
 * adds delay, which is why the limiter is a wave shaper and not a compressor (Chrome's
 * compressor looks 6 ms ahead).
 */
import { howlTracker, loneTone } from './howl';

const HOWL_TICK_MS = 50;
/** Each detected howl lowers the monitor by 12 dB. */
const DUCK = 0.25;
const MIN_DUCK = DUCK ** 3;
const RECOVER_AFTER_MS = 3000;
const REVERB_SECONDS = 1.6;

export type MonitorChannel = {
  setGain(gain: number): void;
  remove(): void;
};

export type MonitorBus = {
  add(source: AudioNode, gain: number): MonitorChannel;
  /** 0 is off, 1 is as much reverb as voice. */
  setReverb(amount: number): void;
  close(): void;
};

/** Linear up to 0.7, then rounds off below 0.95. */
function softClipCurve(): Float32Array<ArrayBuffer> {
  return Float32Array.from({ length: 1025 }, (_, i) => {
    const x = i / 512 - 1;
    const level = Math.abs(x);
    return level <= 0.7 ? x : Math.sign(x) * (0.7 + 0.25 * Math.tanh((level - 0.7) / 0.25));
  });
}

/** A room made of decaying noise, -60 dB at the end. */
function impulse(context: BaseAudioContext): AudioBuffer {
  const length = Math.round(context.sampleRate * REVERB_SECONDS);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp((-6.9 * i) / length);
    }
  }
  return buffer;
}

export function createMonitorBus(context: AudioContext, onHowl: () => void): MonitorBus {
  const guard = context.createGain();
  const clip = context.createWaveShaper();
  clip.curve = softClipCurve();
  guard.connect(clip).connect(context.destination);

  let reverb: { convolver: ConvolverNode; wet: GainNode } | null = null;
  const probes = new Set<() => boolean>();
  let level = 1;
  // Where a ducked monitor comes back to. Lower after every howl, or a hot setup howls again.
  let ceiling = 1;
  let lastHowl = 0;

  const timer = setInterval(() => {
    let howling = false;
    for (const probe of probes) {
      howling = probe() || howling;
    }
    const now = performance.now();
    if (howling) {
      // One episode lowers the comeback level once, however long it rings.
      if (level === ceiling) {
        ceiling = Math.max(ceiling / 2, MIN_DUCK);
      }
      level = Math.max(level * DUCK, MIN_DUCK);
      lastHowl = now;
      guard.gain.setTargetAtTime(level, context.currentTime, 0.02);
      onHowl();
    } else if (level < ceiling && now - lastHowl > RECOVER_AFTER_MS) {
      level = ceiling;
      guard.gain.setTargetAtTime(level, context.currentTime, 1);
    }
  }, HOWL_TICK_MS);

  return {
    add(source, gain) {
      const volume = context.createGain();
      volume.gain.value = gain;
      let current = gain;
      source.connect(volume).connect(guard);

      const analyser = context.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      const spectrum = new Float32Array(analyser.frequencyBinCount);
      const track = howlTracker();
      const probe = (): boolean => {
        analyser.getFloatFrequencyData(spectrum);
        return track(loneTone(spectrum, context.sampleRate / analyser.fftSize), performance.now());
      };
      probes.add(probe);

      return {
        setGain(next) {
          if (next === current) {
            return;
          }
          current = next;
          volume.gain.value = next;
          // A volume picked by hand is a fresh start for the guard.
          ceiling = 1;
        },
        remove() {
          probes.delete(probe);
          if (probes.size === 0) {
            // Switching the monitor off and on is a fresh start for the guard too.
            level = 1;
            ceiling = 1;
            guard.gain.value = 1;
          }
          try {
            source.disconnect(volume);
            source.disconnect(analyser);
          } catch {
            // the source may already be disconnected
          }
          volume.disconnect();
        },
      };
    },
    setReverb(amount) {
      if (amount <= 0) {
        if (reverb !== null) {
          guard.disconnect(reverb.convolver);
          reverb.wet.disconnect();
          reverb = null;
        }
        return;
      }
      if (reverb === null) {
        const convolver = context.createConvolver();
        convolver.buffer = impulse(context);
        const wet = context.createGain();
        guard.connect(convolver).connect(wet).connect(clip);
        reverb = { convolver, wet };
      }
      reverb.wet.gain.value = amount;
    },
    close() {
      clearInterval(timer);
    },
  };
}
