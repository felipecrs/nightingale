import { useEffect, useRef, useState } from 'react';

import type { TimeSubscriber } from '@/features/playback/hooks/use-audio-player';
import {
  DEFAULT_MIC_LATENCY_COMPENSATION_SEC,
  MAX_MIC_LATENCY_COMPENSATION_SEC,
  MIN_MIC_LATENCY_COMPENSATION_SEC,
  PITCH_WINDOW_SAMPLES,
} from '@/features/playback/lib/pitch/constants';
import { createPitchDetector, detectPitchFromSamples } from '@/features/playback/lib/pitch/detect';
import type {
  MicPitchReading,
  PitchSeries,
  ReferencePitchTrack,
} from '@/features/playback/lib/pitch/state';
import {
  analyzeReferencePitches,
  PitchScoring,
  PitchStateBuffer,
  pitchSimilarity,
  sampleVocalsWindow,
} from '@/features/playback/lib/pitch/state';
import { useLatestRef } from '@/shared/hooks/use-latest-ref';

export type PitchScoringSource = {
  isReady: boolean;
  duration: number;
  getReferenceBuffer: () => AudioBuffer | null;
  subscribe: (fn: TimeSubscriber) => () => void;
};

export function usePitchScoring(
  { isReady, duration, getReferenceBuffer, subscribe }: PitchScoringSource,
  micPitch: MicPitchReading | null,
  latencyCompensationSec = DEFAULT_MIC_LATENCY_COMPENSATION_SEC,
) {
  const refDetector = useRef(createPitchDetector());
  const scratchRef = useRef(new Float32Array(PITCH_WINDOW_SAMPLES));
  const bufferRef = useRef(new PitchStateBuffer());
  const scoringRef = useRef(new PitchScoring(1));
  const referenceTrackRef = useRef<ReferencePitchTrack | null>(null);
  const micPitchRef = useLatestRef(micPitch);
  const latencyRef = useLatestRef(
    Math.min(
      MAX_MIC_LATENCY_COMPENSATION_SEC,
      Math.max(MIN_MIC_LATENCY_COMPENSATION_SEC, latencyCompensationSec),
    ),
  );
  const [series, setSeries] = useState<PitchSeries>({
    refPitches: [],
    userPitches: [],
    displaySemitones: [],
    similarities: [],
    times: [],
    referenceTrack: null,
    referenceTime: 0,
    currentTime: 0,
  });
  const [score, setScore] = useState(0);

  useEffect(() => {
    if (!isReady || duration <= 0) {
      return;
    }
    bufferRef.current.reset();

    const reference = getReferenceBuffer();
    const track = reference ? analyzeReferencePitches(reference) : null;
    bufferRef.current.setOctaveAnchor(track?.octaveAnchorSemitone ?? null);
    referenceTrackRef.current = track;
    scoringRef.current = new PitchScoring(track?.singableTime ?? duration);

    setSeries(bufferRef.current.snapshot());
    setScore(0);
  }, [isReady, duration, getReferenceBuffer]);

  useEffect(() => {
    if (!isReady) {
      return undefined;
    }

    const run = (t: number) => {
      const reference = getReferenceBuffer();
      const track = referenceTrackRef.current;
      const reading = micPitchRef.current;
      const mp = reading?.hz ?? null;
      const referenceTime = Math.max(0, t - latencyRef.current);
      // The mic reading is older than this tick, on top of the mic's measured delay: score it
      // against the reference of its own moment, matching the middles of the two windows.
      const readingAgeSec =
        reference && reading
          ? (performance.now() - reading.heardAtMs) / 1000 +
            PITCH_WINDOW_SAMPLES / reference.sampleRate / 2
          : 0;
      const refHz =
        reference &&
        sampleVocalsWindow(reference, t - readingAgeSec, scratchRef.current, latencyRef.current)
          ? detectPitchFromSamples(refDetector.current, scratchRef.current, reference.sampleRate)
          : null;
      const sim = refHz !== null && mp !== null ? pitchSimilarity(refHz, mp) : 0;

      bufferRef.current.tryPush(refHz, mp, sim, t);
      scoringRef.current.accumulate(t, refHz, mp, sim);

      const snapshot = bufferRef.current.snapshot();
      snapshot.referenceTrack = track;
      snapshot.referenceTime = referenceTime;
      snapshot.currentTime = t;
      setSeries(snapshot);
      setScore(scoringRef.current.score());
    };

    return subscribe(run);
  }, [getReferenceBuffer, isReady, latencyRef, micPitchRef, subscribe]);

  return { series, score };
}
