import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { microphoneAdapter } from '@/bridge/microphone';
import { micLatencyKey, micLatencySec } from '@/features/microphone/lib/mic-latency';
import { useMicDevices } from '@/features/microphone/queries/use-mic-devices';
import { useConfigMutation } from '@/shared/config/use-config-mutation';
import { CONFIG, MIC_DEVICES } from '@/shared/query-keys';
import type { AppConfig } from '@/types/AppConfig';

const PROBE_ID = 'mic-latency-probe';

// Delays are saved under the name a capture reports, as playback reads them, so open the mic.
async function capturedMicName(micId: string | null): Promise<string> {
  const name = await microphoneAdapter.startCapture(PROBE_ID, micId, { emit_audio: false });
  await microphoneAdapter.stopCapture(PROBE_ID);
  return name;
}

/** The delay of the mic picked in settings, and how to change it. */
export function useMicLatency(config: AppConfig | undefined, micId: string | null) {
  const devices = useMicDevices();
  const queryClient = useQueryClient();
  const { mutate } = useConfigMutation();
  const probe = useQuery({
    queryKey: [...MIC_DEVICES, 'latency', micId],
    queryFn: () => capturedMicName(micId),
    staleTime: Infinity,
    cacheTime: 0,
    retry: false,
  });
  // Null while asking, or if the mic can't be opened: then the shared value is edited.
  const micName = probe.data === undefined ? null : micLatencyKey(probe.data, devices);
  const [input, setInput] = useState<{ micName: string | null; sec: number } | null>(null);

  /** Returns the delay that applied before. `capturedName` is the mic a measurement ran on. */
  const save = (sec: number, capturedName?: string): number => {
    const name = capturedName === undefined ? micName : micLatencyKey(capturedName, devices);
    const current = queryClient.getQueryData<AppConfig>(CONFIG) ?? config ?? null;
    setInput({ micName: name, sec });
    mutate(
      name === null
        ? { mic_latency_compensation_sec: sec }
        : { mic_latency_by_device: { ...current?.mic_latency_by_device, [name]: sec } },
    );
    return micLatencySec(current, name);
  };

  return {
    micName,
    measured: micName === null ? null : config?.mic_latency_by_device?.[micName] !== undefined,
    latencySec: input?.micName === micName ? input.sec : micLatencySec(config ?? null, micName),
    loading: probe.isLoading,
    save,
  };
}

export type MicLatency = ReturnType<typeof useMicLatency>;
