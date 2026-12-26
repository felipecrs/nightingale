import { microphoneAdapter, type MicrophoneAdapter, type StopListening } from '@/bridge/microphone';
import {
  MAX_MIC_LATENCY_COMPENSATION_SEC,
  MIN_MIC_LATENCY_COMPENSATION_SEC,
} from '@/features/playback/lib/pitch/constants';
import { t } from '@/i18n';

const BASELINE_MS = 300;
const LATENCY_RUNS = 5;
const MIN_HEARD_RUNS = 3;
// Listen this long after each beep starts: past the largest compensation, and long enough for
// one beep and its echo to die away before the next.
const RUN_WINDOW_MS = 800;
const BEEP_DELAY_MS = 120;
const BEEP_FREQ_HZ = 1000;
const BEEP_DURATION_SEC = 0.16;
const BEEP_GAIN = 0.9;
const NOOP: StopListening = () => {};
const CAPTURE_ID = 'latency-test';

function toneAmplitude(samples: number[], sampleRate: number, frequency: number): number {
  if (samples.length === 0 || sampleRate <= 0) {
    return 0;
  }

  const coefficient = 2 * Math.cos((2 * Math.PI * frequency) / sampleRate);
  let previous = 0;
  let beforePrevious = 0;
  for (const sample of samples) {
    const current = sample + coefficient * previous - beforePrevious;
    beforePrevious = previous;
    previous = current;
  }

  const power =
    previous * previous + beforePrevious * beforePrevious - coefficient * previous * beforePrevious;
  return (2 * Math.sqrt(Math.max(0, power))) / samples.length;
}

function clampLatency(sec: number): number {
  return Math.min(
    MAX_MIC_LATENCY_COMPENSATION_SEC,
    Math.max(MIN_MIC_LATENCY_COMPENSATION_SEC, sec),
  );
}

async function createUnlockedAudioContext(): Promise<AudioContext> {
  const AudioContextCtor = window.AudioContext;
  const context = new AudioContextCtor();
  await context.resume();

  // Unlock output during the button click gesture; the audible beep plays after baseline capture.
  // Use a real one-sample buffer: some WebAudio hosts ignore a BufferSource with no buffer.
  const unlock = context.createBufferSource();
  unlock.buffer = context.createBuffer(1, 1, context.sampleRate);
  unlock.connect(context.destination);
  unlock.start();

  return context;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => window.setTimeout(resolve, ms));

export type MicLatencyMeasurement = {
  /** The mic that was measured, which may not be the requested ID (default or stale). */
  deviceName: string;
  /** Delay of each beep in seconds, `null` where the mic didn't hear it. */
  runs: (number | null)[];
  medianSec: number;
  /** Slowest minus fastest heard run. */
  spreadSec: number;
};

function summarizeLatencyRuns(runs: readonly (number | null)[]) {
  const heard = runs.filter((run) => run !== null).toSorted((a, b) => a - b);
  if (heard.length < MIN_HEARD_RUNS) {
    return null;
  }
  const middle = Math.floor(heard.length / 2);
  const median = heard.length % 2 === 1 ? heard[middle] : (heard[middle - 1] + heard[middle]) / 2;
  return { medianSec: clampLatency(median), spreadSec: heard[heard.length - 1] - heard[0] };
}

async function playBeep(context: AudioContext): Promise<number> {
  if (context.state !== 'running') {
    await context.resume();
  }

  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = 'square';
  oscillator.frequency.value = BEEP_FREQ_HZ;
  gain.gain.setValueAtTime(0.0001, context.currentTime);

  const startAt = context.currentTime + BEEP_DELAY_MS / 1000;
  gain.gain.exponentialRampToValueAtTime(BEEP_GAIN, startAt + 0.01);
  gain.gain.setValueAtTime(BEEP_GAIN, startAt + BEEP_DURATION_SEC - 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + BEEP_DURATION_SEC);

  oscillator.connect(gain).connect(context.destination);
  oscillator.start(startAt);
  oscillator.stop(startAt + BEEP_DURATION_SEC);

  return performance.now() + (startAt - context.currentTime) * 1000;
}

type LevelTap = { onLevel: (level: number) => void };

const ignoreLevel = (_level: number): void => {};

/** Plays `remaining` beeps one after another and returns when the mic heard each. */
async function timeBeeps(
  context: AudioContext,
  tap: LevelTap,
  threshold: number,
  remaining: number,
): Promise<(number | null)[]> {
  if (remaining === 0) {
    return [];
  }

  tap.onLevel = ignoreLevel;
  const beepStart = await playBeep(context);
  let heard: number | null = null;
  tap.onLevel = (level) => {
    const now = performance.now();
    if (heard === null && now >= beepStart && level >= threshold) {
      heard = (now - beepStart) / 1000;
    }
  };
  await sleep(beepStart - performance.now() + RUN_WINDOW_MS);
  const run = heard;

  return [run, ...(await timeBeeps(context, tap, threshold, remaining - 1))];
}

export async function measureMicLatency(
  deviceId: string | null,
  adapter: MicrophoneAdapter = microphoneAdapter,
): Promise<MicLatencyMeasurement> {
  let stopListening = NOOP;
  const tap: LevelTap = { onLevel: ignoreLevel };
  const context = await createUnlockedAudioContext();

  try {
    const deviceName = await adapter.startCapture(CAPTURE_ID, deviceId, { emit_audio: false });
    stopListening = await adapter.subscribe(CAPTURE_ID, (frame) => {
      tap.onLevel(toneAmplitude(frame.samples, frame.sample_rate, BEEP_FREQ_HZ));
    });

    // How loud the room already is at the beep's frequency sets what counts as hearing it.
    let sum = 0;
    let peak = 0;
    let count = 0;
    tap.onLevel = (level) => {
      sum += level;
      peak = Math.max(peak, level);
      count += 1;
    };
    await sleep(BASELINE_MS);
    const threshold = Math.max(0.0005, (count > 0 ? sum / count : 0) * 3, peak * 1.5);

    const runs = await timeBeeps(context, tap, threshold, LATENCY_RUNS);

    const summary = summarizeLatencyRuns(runs);
    if (summary === null) {
      throw new Error(
        t('settings.microphone.latencyToneNotDetected', {
          value1: runs.filter((run) => run !== null).length,
          value2: LATENCY_RUNS,
        }),
      );
    }
    return { deviceName, runs, ...summary };
  } finally {
    stopListening();
    await adapter.stopCapture(CAPTURE_ID).catch(() => {});
    await context.close().catch(() => {});
  }
}
