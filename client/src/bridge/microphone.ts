import type { AppConfig } from '@/types/AppConfig';
import type { MicCaptureOptions } from '@/types/MicCaptureOptions';
import type { MicrophoneInfo } from '@/types/MicrophoneInfo';
import type { MicSampleFrame } from '@/types/MicSampleFrame';

import type { MicSamplesCallback, StopListening } from './microphone-samples';
import { tauriMicrophoneAdapter } from './microphone.tauri';
import { applyWebMicConfig, webMicrophoneAdapter } from './microphone.web';
import { isTauri } from './runtime';

export type { MicSamplesCallback, StopListening } from './microphone-samples';
export type { AppliedMicSettings } from './microphone.web';
export {
  getAppliedMicSettings,
  subscribeAppliedMicSettings,
  subscribeMicHowl,
} from './microphone.web';
export type { MicCaptureOptions, MicSampleFrame };

export type MicrophoneAdapter = {
  listDevices(combineChannels: boolean): Promise<MicrophoneInfo[]>;
  startCapture(
    captureId: string,
    preferred: string | null,
    options: MicCaptureOptions,
  ): Promise<string>;
  stopCapture(captureId: string): Promise<void>;
  setMonitoring(captureId: string, enabled: boolean): Promise<void>;
  subscribe(captureId: string, cb: MicSamplesCallback): Promise<StopListening>;
};

export { tauriMicrophoneAdapter, webMicrophoneAdapter };

/** Reverb, per-mic volume and browser processing exist only in the web monitor. */
export const MIC_EFFECTS_SUPPORTED = !isTauri;

export const microphoneAdapter: MicrophoneAdapter = isTauri
  ? tauriMicrophoneAdapter
  : webMicrophoneAdapter;

/** False where the browser has no microphone API at all, such as the PS5's. */
export const canCaptureMic = (): boolean => isTauri || 'mediaDevices' in navigator;

export const listMicrophones = (combineChannels = true): Promise<MicrophoneInfo[]> =>
  microphoneAdapter.listDevices(combineChannels);

const DEFAULT_CAPTURE_ID = 'default';

export const startMicCapture = (
  preferred: string | null,
  options: MicCaptureOptions,
): Promise<string> => microphoneAdapter.startCapture(DEFAULT_CAPTURE_ID, preferred, options);

export const stopMicCapture = (): Promise<void> =>
  microphoneAdapter.stopCapture(DEFAULT_CAPTURE_ID);

/**
 * Applies saved mic settings to the web captures. In Tauri the monitor gain is
 * applied server-side from `save_config` via `set_monitor_gain`, and the other
 * mic settings are web-only, so this is a no-op in that build.
 */
export const applyMicConfig = async (config: AppConfig): Promise<void> => {
  if (!isTauri) {
    await applyWebMicConfig(config);
  }
};
