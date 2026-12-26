import { t } from '@/i18n';
import type { AppConfig } from '@/types/AppConfig';
import type { MicCaptureOptions } from '@/types/MicCaptureOptions';
import type { MicrophoneInfo } from '@/types/MicrophoneInfo';
import type { MicSampleFrame } from '@/types/MicSampleFrame';

import { createMonitorBus, type MonitorBus, type MonitorChannel } from './mic-monitor-bus';
import type { MicrophoneAdapter } from './microphone';
import { dispatchMicFrame, subscribeMicSamples } from './microphone-samples';

/**
 * Matches `SAMPLE_CHUNK` in `client/src-tauri/src/microphones.rs` (=512) so JS
 * consumers (`SampleRing`, `useMicPitch`) see the same chunk cadence in either
 * transport. Smaller chunks lower latency but increase main-thread wakeups.
 */
const SAMPLE_CHUNK = 512;
const DEFAULT_MONITOR_GAIN = 0.65;
const MAX_MONITOR_GAIN = 2.0;
/** The delay test must hear its own beep, so it captures raw. */
const RAW_CAPTURE_ID = 'latency-test';

const WORKLET_SRC = `
class MicProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.chunkSize = (options && options.processorOptions && options.processorOptions.chunkSize) || 512;
    this.buffer = new Float32Array(this.chunkSize);
    this.offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channels = input.length;
    const frames = input[0].length;
    for (let i = 0; i < frames; i++) {
      let sample = 0;
      for (let c = 0; c < channels; c++) sample += input[c][i];
      sample /= channels;
      this.buffer[this.offset++] = sample;
      if (this.offset >= this.chunkSize) {
        this.port.postMessage(this.buffer.slice(0));
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("nightingale-mic-processor", MicProcessor);
`;

type ActiveCapture = {
  preferred: string | null;
  source: MediaStreamAudioSourceNode;
  node: AudioWorkletNode;
  onMessage: (event: MessageEvent<Float32Array>) => void;
  stream: MediaStream;
  channel: MonitorChannel | null;
  emitAudio: boolean;
  /** The chosen mic is missing and the browser's default one was opened instead. */
  substitute: boolean;
};

/** One context for every capture, so all monitored mics share the reverb and howl guard. */
type Audio = { context: AudioContext; bus: MonitorBus };

type MicSettings = {
  gain: number;
  gains: Readonly<Record<string, number | undefined>>;
  reverb: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
};

/** `undefined` means the browser does not report that setting. */
export type AppliedMicSettings = {
  echoCancellation: boolean | undefined;
  noiseSuppression: boolean | undefined;
};

const activeCaptures = new Map<string, ActiveCapture>();
let microphoneAccess: Promise<void> | null = null;
let workletUrl: string | null = null;
let audio: Audio | null = null;
let settings: MicSettings | null = null;
let applied: AppliedMicSettings | null = null;
const appliedListeners = new Set<() => void>();
const howlListeners = new Set<() => void>();
let captureOpChain: Promise<unknown> = Promise.resolve();

const enqueueCaptureOperation = <T>(operation: () => Promise<T>): Promise<T> => {
  const next = captureOpChain.catch(() => undefined).then(operation);
  captureOpChain = next;
  return next;
};

const ensureWorkletUrl = (): string => {
  if (workletUrl !== null) {
    return workletUrl;
  }
  const blob = new Blob([WORKLET_SRC], { type: 'application/javascript' });
  workletUrl = URL.createObjectURL(blob);
  return workletUrl;
};

const clampGain = (value: number): number => Math.min(Math.max(value, 0), MAX_MONITOR_GAIN);

const readSettings = (config: AppConfig | undefined): MicSettings => ({
  gain: clampGain(config?.mic_monitor_gain ?? DEFAULT_MONITOR_GAIN),
  gains: config?.mic_monitor_gains ?? {},
  reverb: Math.min(Math.max(config?.mic_monitor_reverb ?? 0, 0), 1),
  // Off unless chosen: browser processing adds delay, and the delay test measures without it.
  echoCancellation: config?.mic_echo_cancellation === true,
  noiseSuppression: config?.mic_noise_suppression === true,
});

const currentSettings = (): MicSettings => {
  settings ??= readSettings(
    typeof window === 'undefined' ? undefined : window.__NIGHTINGALE_APP_CONFIG__,
  );
  return settings;
};

/** Volumes are saved by mic name; Chrome calls the default one "Default - <name>". */
const gainFor = (label: string): number => {
  const { gain, gains } = currentSettings();
  const captured = label.trim();
  const name = Object.keys(gains).find((key) => captured === key || captured.endsWith(` - ${key}`));
  return clampGain((name === undefined ? undefined : gains[name]) ?? gain);
};

const notify = (listeners: ReadonlySet<() => void>): void => {
  for (const listener of listeners) {
    listener();
  }
};

const resumeOnGesture = (): void => {
  void audio?.context.resume();
};

const openAudio = async (): Promise<Audio> => {
  if (audio === null) {
    const context = new AudioContext();
    await context.audioWorklet.addModule(ensureWorkletUrl());
    const bus = createMonitorBus(context, () => notify(howlListeners));
    bus.setReverb(currentSettings().reverb);
    audio = { context, bus };
    // A page that loads with the monitor already on may not play until a gesture.
    for (const type of ['pointerdown', 'keydown']) {
      window.addEventListener(type, resumeOnGesture, true);
    }
  }
  if (audio.context.state === 'suspended') {
    void audio.context.resume();
  }
  return audio;
};

const closeAudioWhenIdle = (): void => {
  if (audio === null || activeCaptures.size > 0) {
    return;
  }
  for (const type of ['pointerdown', 'keydown']) {
    window.removeEventListener(type, resumeOnGesture, true);
  }
  audio.bus.close();
  void audio.context.close().catch(() => {});
  audio = null;
  applied = null;
  notify(appliedListeners);
};

const release = (captureId: string): void => {
  const active = activeCaptures.get(captureId);
  if (!active) {
    return;
  }
  const { stream, source, node, onMessage, channel } = active;
  channel?.remove();
  try {
    source.disconnect();
  } catch {
    // already detached
  }
  try {
    node.port.removeEventListener('message', onMessage);
    node.disconnect();
  } catch {
    // already detached
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // tracks may already be ended
    }
  }
  activeCaptures.delete(captureId);
};

const browserMediaDevices = (): MediaDevices | undefined => {
  if (typeof navigator === 'undefined') {
    return undefined;
  }
  return navigator.mediaDevices;
};

const ensureMicrophoneAccess = async (mediaDevices: MediaDevices): Promise<void> => {
  microphoneAccess ??= mediaDevices.getUserMedia({ audio: true }).then((stream) => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    return undefined;
  });
  try {
    await microphoneAccess;
  } catch (error) {
    microphoneAccess = null;
    throw error;
  }
};

const listDevices = async (_combineChannels: boolean): Promise<MicrophoneInfo[]> => {
  const mediaDevices = browserMediaDevices();
  if (!mediaDevices) {
    throw new Error(t('settings.microphone.discoveryUnavailable'));
  }

  await ensureMicrophoneAccess(mediaDevices);
  const devices = await mediaDevices.enumerateDevices();
  const audioInputs = devices.filter(
    (device) => device.kind === 'audioinput' && device.deviceId !== '',
  );
  const namedInputs = audioInputs.filter((device) => device.deviceId !== 'default');
  // Browsers list the default microphone first, but Chrome gives it an extra
  // 'default' entry, so move the device in that entry's group to the front.
  const defaultGroup = audioInputs.find((device) => device.deviceId === 'default')?.groupId;
  const isDefault = (device: MediaDeviceInfo): boolean =>
    device.groupId === defaultGroup && device.deviceId !== 'communications';
  const inputs = (namedInputs.length > 0 ? namedInputs : audioInputs).toSorted(
    (left, right) => Number(isDefault(right)) - Number(isDefault(left)),
  );

  return inputs.map((device, index) => {
    const name = device.label.trim() || `Microphone ${index + 1}`;
    return {
      id: device.deviceId || name,
      name,
      host: 'Browser',
      channel_count: 1,
    };
  });
};

const findDeviceId = async (preferred: string | null): Promise<string | undefined> => {
  if (typeof preferred !== 'string' || preferred === '' || typeof navigator === 'undefined') {
    return undefined;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const match = devices.find(
      (d) => d.kind === 'audioinput' && (d.label === preferred || d.deviceId === preferred),
    );
    return match?.deviceId;
  } catch {
    return undefined;
  }
};

const audioConstraints = (deviceId: string | undefined, raw: boolean): MediaTrackConstraints => {
  const { echoCancellation, noiseSuppression } = currentSettings();
  const constraints: MediaTrackConstraints = {
    deviceId: typeof deviceId === 'string' && deviceId !== '' ? { exact: deviceId } : undefined,
    echoCancellation: !raw && echoCancellation,
    noiseSuppression: !raw && noiseSuppression,
    // Gain control raises the mic in every pause, which feeds back through speakers.
    autoGainControl: false,
  };
  // Ask for the smallest input buffer. Chrome only honors this on an unprocessed capture.
  Reflect.set(constraints, 'latency', { ideal: 0 });
  return constraints;
};

const reportApplied = (track: MediaStreamTrack): void => {
  const { echoCancellation, noiseSuppression } = track.getSettings();
  applied = {
    // Chrome reports "all" or "remote-only" when one of those was requested.
    echoCancellation: echoCancellation === undefined ? undefined : echoCancellation !== false,
    noiseSuppression,
  };
  notify(appliedListeners);
};

const startCaptureInternal = async (
  captureId: string,
  preferred: string | null,
  options: MicCaptureOptions,
): Promise<string> => {
  release(captureId);

  const raw = captureId === RAW_CAPTURE_ID;
  const chosen = preferred !== null && preferred !== '';
  let deviceId = await findDeviceId(preferred);
  if (chosen && deviceId === undefined) {
    // Without mic permission the browser hides IDs and names, so ask and look again.
    await ensureMicrophoneAccess(navigator.mediaDevices);
    deviceId = await findDeviceId(preferred);
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: audioConstraints(deviceId, raw),
  });

  const { context } = await openAudio();
  const [track] = stream.getAudioTracks();
  if (!raw) {
    reportApplied(track);
  }

  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, 'nightingale-mic-processor', {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    processorOptions: { chunkSize: SAMPLE_CHUNK },
  });

  const onMessage = (event: MessageEvent<Float32Array>): void => {
    const samples = event.data;
    const frame: MicSampleFrame = {
      sample_rate: context.sampleRate,
      // `MicSampleFrame.samples` is generated as `Array<number>` (ts-rs);
      // copy into a real Array so consumers reading `.length` / `[i]` don't
      // depend on Float32Array's surface.
      samples: Array.from(samples),
    };
    dispatchMicFrame(captureId, frame);
  };
  node.port.addEventListener('message', onMessage);
  node.port.start();

  source.connect(node);

  activeCaptures.set(captureId, {
    preferred,
    source,
    node,
    onMessage,
    stream,
    channel: null,
    emitAudio: false,
    substitute: chosen && deviceId === undefined,
  });
  setMonitoringInternal(captureId, options.emit_audio);

  return (
    [track.label, preferred].find((label) => typeof label === 'string' && label !== '') ?? 'default'
  );
};

const stopCaptureInternal = async (captureId: string): Promise<void> => {
  release(captureId);
  closeAudioWhenIdle();
};

const setMonitoringInternal = (captureId: string, enabled: boolean): void => {
  const active = activeCaptures.get(captureId);
  if (!active || !audio || active.emitAudio === enabled) {
    return;
  }

  if (enabled && active.substitute) {
    // Another mic through the speakers could howl, so only the chosen one is played.
    throw new Error(t('microphone.monitor.missing'));
  }
  if (enabled) {
    const [track] = active.stream.getAudioTracks();
    active.channel = audio.bus.add(active.source, gainFor(track.label));
  } else {
    active.channel?.remove();
    active.channel = null;
  }
  active.emitAudio = enabled;
};

/** Processing is fixed when a mic is opened, so a change reopens every capture. */
const restartCaptures = (): Promise<void> =>
  enqueueCaptureOperation(async () => {
    const reopen = [...activeCaptures].map(([captureId, { preferred, emitAudio }]) =>
      startCaptureInternal(captureId, preferred, { emit_audio: emitAudio }),
    );
    // shortcut: a mic that fails to reopen stays closed until the song is paused or the
    // monitor is switched off and on. Retry here if it happens in practice.
    // Wait for every mic even if one fails, or a later stop could run before a reopen lands.
    const failed = (await Promise.allSettled(reopen)).find(
      (result) => result.status === 'rejected',
    );
    if (failed) {
      throw failed.reason;
    }
  });

/**
 * Applies the saved mic settings to the captures in flight. The web build has no
 * server-side monitor, so it takes them from the config the browser just saved.
 */
export const applyWebMicConfig = async (config: AppConfig): Promise<void> => {
  const previous = currentSettings();
  settings = readSettings(config);
  for (const active of activeCaptures.values()) {
    const [track] = active.stream.getAudioTracks();
    active.channel?.setGain(gainFor(track.label));
  }
  audio?.bus.setReverb(settings.reverb);
  if (
    previous.echoCancellation !== settings.echoCancellation ||
    previous.noiseSuppression !== settings.noiseSuppression
  ) {
    await restartCaptures();
  }
};

/** What the browser applied to the last mic it opened, for the settings page. */
export const getAppliedMicSettings = (): AppliedMicSettings | null => applied;

export const subscribeAppliedMicSettings = (listener: () => void): (() => void) => {
  appliedListeners.add(listener);
  return () => appliedListeners.delete(listener);
};

export const subscribeMicHowl = (listener: () => void): (() => void) => {
  howlListeners.add(listener);
  return () => howlListeners.delete(listener);
};

const startCapture = (
  captureId: string,
  preferred: string | null,
  options: MicCaptureOptions,
): Promise<string> =>
  enqueueCaptureOperation(() => startCaptureInternal(captureId, preferred, options));

const stopCapture = (captureId: string): Promise<void> =>
  enqueueCaptureOperation(() => stopCaptureInternal(captureId));

const setMonitoring = (captureId: string, enabled: boolean): Promise<void> =>
  enqueueCaptureOperation(() => Promise.resolve(setMonitoringInternal(captureId, enabled)));

export const webMicrophoneAdapter: MicrophoneAdapter = {
  listDevices,
  startCapture,
  stopCapture,
  setMonitoring,
  subscribe: async (captureId, callback) => subscribeMicSamples(captureId, callback),
};
