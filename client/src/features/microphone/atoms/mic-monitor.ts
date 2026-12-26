import { atom } from 'jotai';
import { atomWithStorage } from 'jotai/utils';

const storedMonitoringAtom = atomWithStorage<unknown>(
  'nightingale:mic_monitoring',
  false,
  undefined,
  { getOnInit: true },
);

/** The monitor's on/off switch, kept on each device: one that never used it stays silent. */
export const micMonitoringAtom = atom(
  (get) => get(storedMonitoringAtom) === true,
  (_get, set, on: boolean) => set(storedMonitoringAtom, on),
);

/** The players' mics while a multiplayer song is open; the monitor follows them. */
export const sessionMicsAtom = atom<readonly (string | null)[] | null>(null);

/** Stops the monitor while the delay test listens for its beep. */
export const micMonitorPausedAtom = atom(false);
