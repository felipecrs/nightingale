import { useAtom } from 'jotai';
import { useState } from 'react';

import { MIC_EFFECTS_SUPPORTED } from '@/bridge/microphone';
import { micMonitoringAtom } from '@/features/microphone/atoms/mic-monitor';
import type { MicDevice } from '@/features/microphone/queries/use-mic-devices';
import {
  DEFAULTS,
  getMicNav,
  MIC_MONITOR_GAIN_MAX,
  MIC_MONITOR_GAIN_STEP,
  NAV,
} from '@/features/settings/components/constants';
import { useConfigMutation } from '@/shared/config/use-config-mutation';
import type { AppConfig } from '@/types/AppConfig';

const REVERB_STEP = 0.05;

type SliderValues = Partial<
  Pick<AppConfig, 'mic_monitor_gain' | 'mic_monitor_gains' | 'mic_monitor_reverb'>
>;

const clamp = (value: number, max: number): number => Math.min(Math.max(value, 0), max);

/** Slider positions are kept locally, so dragging does not wait for the save round trip. */
function useMonitorSliders(config: AppConfig | undefined) {
  const { mutate } = useConfigMutation();
  const [draft, setDraft] = useState<SliderValues>({});
  const saved = { ...config, ...draft };
  const save = (patch: SliderValues): void => {
    setDraft((previous) => ({ ...previous, ...patch }));
    mutate(patch);
  };

  return {
    gain: saved.mic_monitor_gain ?? DEFAULTS.mic_monitor_gain,
    reverb: saved.mic_monitor_reverb ?? 0,
    gains: saved.mic_monitor_gains ?? {},
    save,
  };
}

function useMonitorSwitches(config: AppConfig | undefined) {
  const { mutate } = useConfigMutation();
  const [monitoring, setMonitoring] = useAtom(micMonitoringAtom);

  return {
    monitoring,
    echoCancellation: config?.mic_echo_cancellation === true,
    noiseSuppression: config?.mic_noise_suppression === true,
    setMonitoring,
    setEchoCancellation: (on: boolean) => mutate({ mic_echo_cancellation: on }),
    setNoiseSuppression: (on: boolean) => mutate({ mic_noise_suppression: on }),
  };
}

export function useMicMonitorSettings(
  config: AppConfig | undefined,
  devices: readonly MicDevice[],
) {
  const switches = useMonitorSwitches(config);
  const { gain, reverb, gains, save } = useMonitorSliders(config);
  // The desktop monitor has one gain for every mic and no effects.
  const volumes =
    MIC_EFFECTS_SUPPORTED && devices.length > 1
      ? devices.map(({ name, label }) => ({ name, label, gain: gains[name] ?? gain }))
      : [];
  const nav = getMicNav(MIC_EFFECTS_SUPPORTED, volumes.length);

  // The overall volume resets the per-mic ones, so it always does something.
  const setGain = (value: number): void => {
    const next = clamp(value, MIC_MONITOR_GAIN_MAX);
    if (next !== gain) {
      save({ mic_monitor_gain: next, mic_monitor_gains: null });
    }
  };
  const setReverb = (value: number): void => save({ mic_monitor_reverb: clamp(value, 1) });
  const setMicGain = (name: string, value: number): void =>
    save({ mic_monitor_gains: { ...gains, [name]: clamp(value, MIC_MONITOR_GAIN_MAX) } });

  /** Gamepad and arrow keys on a slider; false when the segment isn't one of these. */
  const adjust = (segment: number, direction: 'left' | 'right'): boolean => {
    const sign = direction === 'right' ? 1 : -1;
    if (segment === NAV.general.micMonitorGain) {
      setGain(gain + sign * MIC_MONITOR_GAIN_STEP);
      return true;
    }
    if (segment === nav.reverb) {
      setReverb(reverb + sign * REVERB_STEP);
      return true;
    }
    const mic = volumes.find((_, index) => nav.micVolume + index === segment);
    if (mic) {
      setMicGain(mic.name, mic.gain + sign * MIC_MONITOR_GAIN_STEP);
      return true;
    }
    return false;
  };

  return { ...switches, nav, gain, reverb, volumes, setGain, setReverb, setMicGain, adjust };
}
