import { useSetAtom } from 'jotai';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';

import type { PlaybackPlayer } from '@/bridge/playback-session';
import { sessionMicsAtom } from '@/features/microphone/atoms/mic-monitor';
import { useMicCapture, useMicPitch } from '@/features/microphone/hooks/use-mic-pitch';
import { useMicReactive, type MicReactiveRef } from '@/features/microphone/hooks/use-mic-reactive';
import { micLatencyKey, micLatencySec } from '@/features/microphone/lib/mic-latency';
import {
  findMicDevice,
  useMicDevices,
  type MicDevice,
} from '@/features/microphone/queries/use-mic-devices';
import {
  usePitchScoring,
  type PitchScoringSource,
} from '@/features/playback/hooks/use-pitch-scoring';
import { usePlaybackConfigPersist } from '@/features/playback/hooks/use-playback-config-persist';
import type { PitchSeries } from '@/features/playback/lib/pitch/state';
import { t } from '@/i18n';
import { defaultPlayerColor, type PlayerColor } from '@/shared/player-colors';
import type { AppConfig } from '@/types/AppConfig';

import {
  usePlaybackTransportActions,
  usePlaybackTransportState,
} from './playback-transport-context';

export type PlaybackPlayerMicState = {
  id: string;
  profile: string | null;
  microphoneId: string | null;
  color: PlayerColor;
  micName: string;
  pitchScore: number | null;
  rawScore: number;
  series: PitchSeries;
  micCaptureActive: boolean;
  micPitchActive: boolean;
  micReady: boolean;
  error: string | null;
};

export type PlaybackMicState = {
  multiplayer: boolean;
  players: PlaybackPlayerMicState[];
  devices: readonly MicDevice[];
  micUserEnabled: boolean;
  micMonitorUserEnabled: boolean;
  selectedMicId: string | null;
  micName: string;
  pitchScore: number | null;
  rawScore: number;
  series: PitchSeries;
  micCaptureActive: boolean;
  micPitchActive: boolean;
  micReady: boolean;
};

export type PlaybackMicActions = {
  reactiveRef: MicReactiveRef;
  handleToggleMic: () => void;
  handleCycleMic: () => void;
  handleToggleMicMonitor: () => void;
  selectMic: (deviceId: string) => void;
};

const EMPTY_PLAYERS: readonly PlaybackPlayer[] = [];
const MicStateContext = createContext<PlaybackMicState | null>(null);
const MicActionsContext = createContext<PlaybackMicActions | null>(null);

type PlaybackMicProviderProps = {
  config: AppConfig | null;
  players?: readonly PlaybackPlayer[];
  children: ReactNode;
};

type MicPlayerConfig = {
  present: boolean;
  id: string;
  profile: string | null;
  microphoneId: string | null;
  color: PlayerColor;
};

type InternalPlayerMicState = PlaybackPlayerMicState & { present: boolean };

type PlayerMicInput = {
  player: MicPlayerConfig;
  enabled: boolean;
  source: PitchScoringSource;
  latencyFor: (deviceName: string | null) => number;
};

/** The app-wide monitor plays the voice, so these captures only feed pitch tracking. */
const CAPTURE_OPTIONS = { emit_audio: false };

const combineMultiChannel = (config: AppConfig | null, multiplayer: boolean): boolean =>
  multiplayer
    ? (config?.multiplayer_combine_multi_channel ?? true)
    : (config?.combine_multi_channel ?? true);

// Without a usable saved microphone, take the first one, which is the default.
// Capture gets the same ID, so the menu shows the device in use.
const micInUse = (devices: readonly MicDevice[], saved: string | null): string | null =>
  (findMicDevice(devices, saved) ?? devices.at(0))?.deviceId ?? saved;

function playerConfigs(
  players: readonly PlaybackPlayer[],
  selectedMicId: string | null,
): MicPlayerConfig[] {
  if (players.length === 0) {
    return [
      {
        present: true,
        id: 'solo',
        profile: null,
        microphoneId: selectedMicId,
        color: defaultPlayerColor(0),
      },
    ];
  }
  return players.map((player) => ({
    present: true,
    id: player.id,
    profile: player.profile,
    microphoneId: player.microphoneId,
    color: player.color,
  }));
}

function playerAt(players: readonly MicPlayerConfig[], index: number): MicPlayerConfig {
  const player = players.at(index);
  if (player !== undefined) {
    return player;
  }
  return {
    present: false,
    id: `inactive-${index + 1}`,
    profile: null,
    microphoneId: null,
    color: defaultPlayerColor(index),
  };
}

/** Multiplayer captures whenever a song plays; solo only with the mic on. */
const captureWhile = (playing: boolean, multiplayer: boolean, micOn: boolean): boolean =>
  playing && (multiplayer || micOn);

/** Lets the app-wide monitor play the players' mics while their song is open. */
function usePublishSessionMics(players: readonly PlaybackPlayer[]): void {
  const setSessionMics = useSetAtom(sessionMicsAtom);

  useEffect(() => {
    if (players.length === 0) {
      return undefined;
    }
    setSessionMics(players.map((player) => player.microphoneId));
    return () => setSessionMics(null);
  }, [players, setSessionMics]);
}

function usePlayerMic({
  player,
  enabled,
  source,
  latencyFor,
}: PlayerMicInput): InternalPlayerMicState {
  const shouldCapture = enabled && player.present;
  const {
    active: micCaptureActive,
    error: micCaptureError,
    deviceName,
  } = useMicCapture({
    captureId: player.id,
    deviceId: player.microphoneId,
    enabled: shouldCapture,
    options: CAPTURE_OPTIONS,
  });
  const {
    latestPitch,
    active: micPitchActive,
    error: micPitchError,
  } = useMicPitch(player.id, shouldCapture);
  const { series, score } = usePitchScoring(
    { ...source, isReady: source.isReady && player.present },
    latestPitch,
    latencyFor(deviceName),
  );
  const micReady = micCaptureActive && micPitchActive;

  return {
    ...player,
    micName: '',
    pitchScore: micReady ? score : null,
    rawScore: score,
    series,
    micCaptureActive,
    micPitchActive,
    micReady,
    error: micCaptureError ?? micPitchError,
  };
}

function namePlayer(player: InternalPlayerMicState, devices: readonly MicDevice[]) {
  const device = devices.find((candidate) => candidate.deviceId === player.microphoneId);
  return {
    id: player.id,
    profile: player.profile,
    microphoneId: player.microphoneId,
    color: player.color,
    micName: device?.label ?? player.microphoneId ?? t('settings.microphone.default'),
    pitchScore: player.pitchScore,
    rawScore: player.rawScore,
    series: player.series,
    micCaptureActive: player.micCaptureActive,
    micPitchActive: player.micPitchActive,
    micReady: player.micReady,
    error: player.error,
  } satisfies PlaybackPlayerMicState;
}

function errorPrefix(multiplayer: boolean, index: number): string {
  return multiplayer
    ? t('playback.players.playerNumber', { number: index + 1 })
    : t('settings.microphone.label');
}

type MicStateInput = {
  multiplayer: boolean;
  players: PlaybackPlayerMicState[];
  devices: readonly MicDevice[];
  primary: PlaybackPlayerMicState;
  micUserEnabled: boolean;
  micMonitorUserEnabled: boolean;
};

function micState(input: MicStateInput): PlaybackMicState {
  const { multiplayer, players, primary } = input;
  if (multiplayer) {
    return {
      multiplayer,
      players,
      devices: input.devices,
      micUserEnabled: true,
      micMonitorUserEnabled: input.micMonitorUserEnabled,
      selectedMicId: primary.microphoneId,
      micName: primary.micName,
      pitchScore: primary.pitchScore,
      rawScore: primary.rawScore,
      series: primary.series,
      micCaptureActive: primary.micCaptureActive,
      micPitchActive: primary.micPitchActive,
      micReady: primary.micReady,
    };
  }
  return {
    multiplayer,
    players,
    devices: input.devices,
    micUserEnabled: input.micUserEnabled,
    micMonitorUserEnabled: input.micMonitorUserEnabled,
    selectedMicId: primary.microphoneId,
    micName: primary.micName,
    pitchScore: primary.pitchScore,
    rawScore: primary.rawScore,
    series: primary.series,
    micCaptureActive: primary.micCaptureActive,
    micPitchActive: primary.micPitchActive,
    micReady: primary.micReady,
  };
}

export function PlaybackMicProvider({ config, players, children }: PlaybackMicProviderProps) {
  const sessionPlayers = players ?? EMPTY_PLAYERS;
  const { isReady, isPlaying, paused, duration } = usePlaybackTransportState();
  const { subscribe, getScoringBuffer } = usePlaybackTransportActions();
  const persistConfig = usePlaybackConfigPersist(config);
  const multiplayer = sessionPlayers.length > 0;
  const [micUserEnabled, setMicUserEnabled] = useState(config?.mic_active ?? true);
  const micMonitorUserEnabled = config?.mic_monitoring ?? false;
  usePublishSessionMics(sessionPlayers);
  const [selectedMicId, setSelectedMicId] = useState<string | null>(config?.preferred_mic ?? null);
  const micDevices = useMicDevices(undefined, combineMultiChannel(config, multiplayer));
  const playing = isReady && isPlaying && !paused;
  const captureEnabled = captureWhile(playing, multiplayer, micUserEnabled);
  const activeMicId = micInUse(micDevices, selectedMicId);
  const source = useMemo<PitchScoringSource>(
    () => ({ isReady, duration, getReferenceBuffer: getScoringBuffer, subscribe }),
    [duration, getScoringBuffer, isReady, subscribe],
  );
  const configs = playerConfigs(sessionPlayers, activeMicId);
  const latencyFor = (deviceName: string | null) =>
    micLatencySec(config, deviceName === null ? null : micLatencyKey(deviceName, micDevices));
  const playerInput = (index: number): PlayerMicInput => ({
    player: playerAt(configs, index),
    enabled: captureEnabled,
    source,
    latencyFor,
  });
  const slotOne = usePlayerMic(playerInput(0));
  const slotTwo = usePlayerMic(playerInput(1));
  const slotThree = usePlayerMic(playerInput(2));
  const slotFour = usePlayerMic(playerInput(3));
  const namedPlayers = [slotOne, slotTwo, slotThree, slotFour]
    .filter((player) => player.present)
    .map((player) => namePlayer(player, micDevices));
  const primary = namedPlayers[0];
  const reactiveRef = useMicReactive([
    { captureId: slotOne.id, enabled: slotOne.micReady },
    { captureId: slotTwo.id, enabled: slotTwo.micReady },
    { captureId: slotThree.id, enabled: slotThree.micReady },
    { captureId: slotFour.id, enabled: slotFour.micReady },
  ]);

  const shownErrors = useRef(new Set<string>());
  useEffect(() => {
    for (const [index, player] of namedPlayers.entries()) {
      if (player.error === null) {
        shownErrors.current.delete(player.id);
        continue;
      }
      if (!shownErrors.current.has(player.id)) {
        shownErrors.current.add(player.id);
        toast.error(
          t('playback.playbackMicContext.message', {
            value1: errorPrefix(multiplayer, index),
            value2: player.error,
          }),
        );
      }
    }
  }, [multiplayer, namedPlayers]);

  const handleToggleMic = useCallback(() => {
    if (multiplayer) {
      return;
    }
    const next = !micUserEnabled;
    setMicUserEnabled(next);
    persistConfig(
      !next && micMonitorUserEnabled
        ? { mic_active: false, mic_monitoring: false }
        : { mic_active: next },
    );
  }, [micMonitorUserEnabled, micUserEnabled, multiplayer, persistConfig]);

  const selectMic = useCallback(
    (deviceId: string) => {
      if (multiplayer || !micDevices.some((device) => device.deviceId === deviceId)) {
        return;
      }
      setSelectedMicId(deviceId);
      persistConfig({ preferred_mic: deviceId });
    },
    [micDevices, multiplayer, persistConfig],
  );

  const handleCycleMic = useCallback(() => {
    if (multiplayer || micDevices.length <= 1) {
      return;
    }
    const currentIndex = micDevices.findIndex((device) => device.deviceId === activeMicId);
    const next = micDevices[(currentIndex + 1) % micDevices.length];
    selectMic(next.deviceId);
  }, [activeMicId, micDevices, multiplayer, selectMic]);

  const handleToggleMicMonitor = useCallback(() => {
    const next = !micMonitorUserEnabled;
    // One write: a second one would start from the config without the first.
    if (!multiplayer && next && !micUserEnabled) {
      setMicUserEnabled(true);
      persistConfig({ mic_monitoring: next, mic_active: true });
    } else {
      persistConfig({ mic_monitoring: next });
    }
  }, [micMonitorUserEnabled, micUserEnabled, multiplayer, persistConfig]);

  const stateValue = useMemo(
    () =>
      micState({
        multiplayer,
        players: namedPlayers,
        devices: micDevices,
        primary,
        micUserEnabled,
        micMonitorUserEnabled,
      }),
    [micDevices, micMonitorUserEnabled, micUserEnabled, multiplayer, namedPlayers, primary],
  );
  const actionsValue = useMemo<PlaybackMicActions>(
    () => ({ reactiveRef, handleToggleMic, handleCycleMic, handleToggleMicMonitor, selectMic }),
    [handleCycleMic, handleToggleMic, handleToggleMicMonitor, reactiveRef, selectMic],
  );

  return (
    <MicStateContext.Provider value={stateValue}>
      <MicActionsContext.Provider value={actionsValue}>{children}</MicActionsContext.Provider>
    </MicStateContext.Provider>
  );
}

export function usePlaybackMicState(): PlaybackMicState {
  const context = useContext(MicStateContext);
  if (!context) {
    throw new Error('usePlaybackMicState must be used within a PlaybackMicProvider');
  }
  return context;
}

export function usePlaybackMicActions(): PlaybackMicActions {
  const context = useContext(MicActionsContext);
  if (!context) {
    throw new Error('usePlaybackMicActions must be used within a PlaybackMicProvider');
  }
  return context;
}
