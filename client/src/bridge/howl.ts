/**
 * Feedback howl detection on an `AnalyserNode` spectrum. A howl is close to one steady
 * sine; a voice spreads its energy over harmonics and its pitch moves.
 *
 * shortcut: a loud, pure whistle held perfectly still also trips it; compare against the
 * playing song if singers run into that.
 */
const MIN_HZ = 150;
const MAX_HZ = 8000;
/** Analyser dB of a sine at about -26 dBFS. Quieter tones are left alone. */
const MIN_PEAK_DB = -40;
const MIN_PEAK_SHARE = 0.9;
/** A howl holds well within half a percent; vibrato does not. */
const MAX_DRIFT = 0.005;
export const HOWL_HOLD_MS = 700;

/** Frequency of a loud tone that carries nearly all the energy, or null. */
export function loneTone(spectrum: Float32Array, binHz: number): number | null {
  const from = Math.ceil(MIN_HZ / binHz);
  const to = Math.min(spectrum.length - 4, Math.floor(MAX_HZ / binHz));
  let total = 0;
  let peak = from;
  for (let i = from; i <= to; i++) {
    total += 10 ** (spectrum[i] / 10);
    if (spectrum[i] > spectrum[peak]) {
      peak = i;
    }
  }
  if (!(spectrum[peak] >= MIN_PEAK_DB)) {
    return null;
  }
  let near = 0;
  for (let i = peak - 3; i <= peak + 3; i++) {
    near += 10 ** (spectrum[i] / 10);
  }
  if (near < MIN_PEAK_SHARE * total) {
    return null;
  }
  // Parabolic fit around the peak, so drift smaller than one bin still shows.
  const [left, mid, right] = [spectrum[peak - 1], spectrum[peak], spectrum[peak + 1]];
  const offset = (left - right) / (2 * (left - 2 * mid + right)) || 0;
  return (peak + offset) * binHz;
}

/** Call on every tick: true once one tone has held still for `HOWL_HOLD_MS`. */
export function howlTracker(): (tone: number | null, now: number) => boolean {
  let low = 0;
  let high = 0;
  let since: number | null = null;
  return (tone, now) => {
    if (tone === null) {
      since = null;
      return false;
    }
    if (since === null || Math.max(high, tone) > Math.min(low, tone) * (1 + MAX_DRIFT)) {
      low = tone;
      high = tone;
      since = now;
      return false;
    }
    low = Math.min(low, tone);
    high = Math.max(high, tone);
    if (now - since < HOWL_HOLD_MS) {
      return false;
    }
    since = null;
    return true;
  };
}
