import { useQueryClient } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { subscribeConfigSavedElsewhere } from '@/bridge/config';
import { applyMicConfig, canCaptureMic, subscribeMicHowl } from '@/bridge/microphone';
import { isSessionPlayback } from '@/bridge/playback-session';
import {
  micMonitoringAtom,
  micMonitorPausedAtom,
  sessionMicsAtom,
} from '@/features/microphone/atoms/mic-monitor';
import { useMicCapture } from '@/features/microphone/hooks/use-mic-pitch';
import { t } from '@/i18n';
import { useConfig } from '@/shared/config/use-config';
import { CONFIG } from '@/shared/query-keys';
import type { AppConfig } from '@/types/AppConfig';

const MONITOR_OPTIONS = { emit_audio: true };
const MONITOR_LOCK = 'nightingale-mic-monitor';
// Without Web Locks (old engines) every window plays, which beats not playing.
const HAS_WEB_LOCKS = 'locks' in navigator;

const reportError = (error: unknown): void => {
  const message = error instanceof Error ? error.message : String(error);
  toast.error(t('microphone.monitor.failed', { value1: message }), { id: MONITOR_LOCK });
};

/**
 * Two windows playing the same mic would double it, so one at a time holds the monitor.
 * A window that needs it takes it over, and the others queue to get it back.
 */
function useMonitorOwner(enabled: boolean, takeOver: boolean): boolean {
  const [owned, setOwned] = useState(false);

  useEffect(() => {
    if (!enabled || !HAS_WEB_LOCKS) {
      return undefined;
    }
    const controller = new AbortController();
    const released = new Promise<void>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(), { once: true });
    });

    const claim = (steal: boolean): void => {
      navigator.locks
        .request(MONITOR_LOCK, steal ? { steal } : { signal: controller.signal }, () => {
          // A steal takes no signal, so it can be granted after the cleanup.
          setOwned(!controller.signal.aborted);
          return released;
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          if (error instanceof DOMException && error.name === 'AbortError') {
            // Another window took it over: queue to get it back.
            setOwned(false);
            claim(false);
            return;
          }
          reportError(error);
        });
    };
    claim(takeOver);

    return () => {
      controller.abort();
      setOwned(false);
    };
  }, [enabled, takeOver]);

  return enabled && (owned || !HAS_WEB_LOCKS);
}

/** Mics open in this window follow the saved settings, whichever window saved them. */
function useMicConfigSync(config: AppConfig | undefined): void {
  const queryClient = useQueryClient();

  useEffect(
    () =>
      subscribeConfigSavedElsewhere(() => {
        void queryClient.invalidateQueries({ queryKey: CONFIG });
      }),
    [queryClient],
  );

  useEffect(() => {
    if (config) {
      void applyMicConfig(config).catch(reportError);
    }
  }, [config]);
}

/** Changes when a mic is plugged in or pulled out, so the monitor reopens its mics. */
function useDeviceGeneration(): number {
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!('mediaDevices' in navigator)) {
      return undefined;
    }
    const { mediaDevices } = navigator;
    const bump = (): void => setGeneration((previous) => previous + 1);
    mediaDevices.addEventListener('devicechange', bump);
    return () => mediaDevices.removeEventListener('devicechange', bump);
  }, []);

  return generation;
}

function MonitoredMic({ deviceId }: { deviceId: string | null }) {
  const { error } = useMicCapture({
    captureId: `monitor:${deviceId ?? ''}`,
    deviceId,
    enabled: true,
    options: MONITOR_OPTIONS,
  });

  useEffect(() => {
    if (error !== null) {
      reportError(error);
    }
  }, [error]);

  return null;
}

/** Plays the mic through the speakers on every screen while monitoring is on. */
export function MicMonitor() {
  const { data: config } = useConfig();
  const sessionMics = useAtomValue(sessionMicsAtom);
  const monitoring = useAtomValue(micMonitoringAtom);
  // The delay test takes the monitor over and keeps it silent, so no other window plays.
  const testing = useAtomValue(micMonitorPausedAtom);
  // Until the config says which mic was chosen, nothing is opened.
  const enabled = monitoring && config !== undefined && canCaptureMic();
  const owner = useMonitorOwner(enabled, testing || isSessionPlayback());
  const generation = useDeviceGeneration();
  useMicConfigSync(config);

  useEffect(
    () =>
      subscribeMicHowl(() => {
        toast.warning(t('microphone.monitor.howl'), { id: 'mic-howl' });
      }),
    [],
  );

  if (!owner || testing) {
    return null;
  }

  const mics = [...new Set(sessionMics ?? [config?.preferred_mic ?? null])];
  return mics.map((deviceId) => (
    <MonitoredMic key={`${generation}:${deviceId ?? ''}`} deviceId={deviceId} />
  ));
}
