import { atom } from 'jotai';

/** The players' mics while a multiplayer song is open; the monitor follows them. */
export const sessionMicsAtom = atom<readonly (string | null)[] | null>(null);

/** Stops the monitor while the delay test listens for its beep. */
export const micMonitorPausedAtom = atom(false);
