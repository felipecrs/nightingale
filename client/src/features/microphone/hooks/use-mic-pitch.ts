import { useEffect, useRef, useState } from 'react';

import {
  microphoneAdapter,
  type MicCaptureOptions,
  type MicrophoneAdapter,
} from '@/bridge/microphone';
import { useMicSamples } from '@/features/microphone/hooks/use-mic-samples';
import { SampleRing } from '@/features/microphone/lib/sample-ring';
import { PITCH_WINDOW_SAMPLES } from '@/features/playback/lib/pitch/constants';
import { createPitchDetector, detectPitchFromSamples } from '@/features/playback/lib/pitch/detect';
import type { MicPitchReading } from '@/features/playback/lib/pitch/state';

/** ~30 Hz pitch updates: more than enough for vocal pitch tracking. */
const PITCH_TICK_MS = 33;
const RING_CAPACITY = PITCH_WINDOW_SAMPLES * 2;
/** No new audio for this long means the capture stopped, not that it delivers in bursts. */
const STALLED_CAPTURE_MS = 500;

const defaultAdapter = microphoneAdapter;

export function useMicPitch(captureId: string, enabled: boolean) {
  const [latestPitch, setLatestPitch] = useState<MicPitchReading | null>(null);
  const ringRef = useRef<SampleRing | null>(null);
  const sampleRateRef = useRef(0);
  const frameAtRef = useRef(0);

  if (ringRef.current === null) {
    ringRef.current = new SampleRing(RING_CAPACITY);
  }

  useMicSamples(
    captureId,
    (frame) => {
      frameAtRef.current = performance.now();
      sampleRateRef.current = frame.sample_rate;
      ringRef.current?.push(frame.samples);
    },
    enabled,
  );

  useEffect(() => {
    if (!enabled) {
      ringRef.current?.reset();
      sampleRateRef.current = 0;
      return undefined;
    }

    const detector = createPitchDetector();
    const window = new Float32Array(PITCH_WINDOW_SAMPLES);

    const tick = () => {
      const ring = ringRef.current;
      const sr = sampleRateRef.current;
      const frameAt = frameAtRef.current;
      const live = sr > 0 && performance.now() - frameAt <= STALLED_CAPTURE_MS;
      const hz =
        live && ring?.readMostRecent(window) === true
          ? detectPitchFromSamples(detector, window, sr)
          : null;
      const windowMidMs = (PITCH_WINDOW_SAMPLES / sr / 2) * 1000;
      setLatestPitch(hz === null ? null : { hz, heardAtMs: frameAt - windowMidMs });
    };

    const id = setInterval(tick, PITCH_TICK_MS);

    return () => clearInterval(id);
  }, [enabled]);

  const error: string | null = null;
  return { latestPitch: enabled ? latestPitch : null, active: enabled, error };
}

type MicCaptureInput = {
  captureId: string;
  deviceId: string | null;
  enabled: boolean;
  options: MicCaptureOptions;
};

export function useMicCapture(
  { captureId, deviceId, enabled, options }: MicCaptureInput,
  adapter: MicrophoneAdapter = defaultAdapter,
) {
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The mic actually opened, which may not be `deviceId` (default or stale ID).
  const [deviceName, setDeviceName] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    let cancelled = false;

    const run = async () => {
      try {
        const name = await adapter.startCapture(captureId, deviceId, { emit_audio: false });

        if (cancelled) {
          return;
        }

        setDeviceName(name);
        setActive(true);
        setError(null);
      } catch (e) {
        if (!cancelled) {
          void adapter.stopCapture(captureId).catch(() => {});
          const msg = e instanceof Error ? e.message : String(e);
          setError(msg);
          setActive(false);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      setActive(false);
      setDeviceName(null);
      void adapter.stopCapture(captureId).catch(() => {});
    };
  }, [adapter, captureId, deviceId, enabled]);

  useEffect(() => {
    if (!enabled || !active) {
      return;
    }

    void adapter.setMonitoring(captureId, options.emit_audio).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [active, adapter, captureId, enabled, options.emit_audio]);

  return {
    active: enabled && active,
    error: enabled ? error : null,
    deviceName: enabled ? deviceName : null,
  };
}
