import { DEFAULT_MIC_LATENCY_COMPENSATION_SEC } from '@/features/playback/lib/pitch/constants';
import type { AppConfig } from '@/types/AppConfig';

/**
 * The name a mic's delay is saved under. Not the device ID, which may change
 * between launches. Chromium reports the system default device as
 * "<localized Default> - <name>", which resolves to the listed name.
 */
export function micLatencyKey(capturedName: string, devices: readonly { name: string }[]): string {
  const name = capturedName.trim();
  const listed =
    devices.find((device) => device.name.trim() === name) ??
    devices.find((device) => name.endsWith(` - ${device.name.trim()}`));
  return listed?.name.trim() ?? name;
}

export function micLatencySec(config: AppConfig | null, key: string | null): number {
  const saved = key === null ? undefined : config?.mic_latency_by_device?.[key];
  return saved ?? config?.mic_latency_compensation_sec ?? DEFAULT_MIC_LATENCY_COMPENSATION_SEC;
}
