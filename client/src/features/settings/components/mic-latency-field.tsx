import { useState } from 'react';
import { toast } from 'sonner';

import {
  measureMicLatency,
  type MicLatencyMeasurement,
} from '@/features/microphone/lib/latency-test';
import type { MicLatency } from '@/features/settings/hooks/use-mic-latency';
import { t } from '@/i18n';
import { Button } from '@/shared/components/ui/button';
import { Field } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Slider } from '@/shared/components/ui/slider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/components/ui/tooltip';

import { Hint } from './settings-controls';

type MicLatencyFieldProps = {
  selectedMicId: string | null;
  latency: MicLatency;
  sliderClassName?: string;
  buttonClassName?: string;
  disabled?: boolean;
  onMeasuringChange?: (measuring: boolean) => void;
};

type MeasureResult = MicLatencyMeasurement & { beforeSec: number };

const toMs = (sec: number): number => Math.round(sec * 1000);

const resultSummary = ({ runs, medianSec, spreadSec, beforeSec }: MeasureResult): string =>
  t('settings.micLatencyField.measureResult', {
    value1: runs.map((run) => (run === null ? '—' : toMs(run))).join(' · '),
    value2: toMs(medianSec),
    value3: toMs(spreadSec),
    value4: toMs(beforeSec),
  });

const micStatus = ({ loading, measured, micName }: MicLatency): string | null => {
  if (loading) {
    return null;
  }
  if (micName === null) {
    return t('settings.micLatencyField.sharedValue');
  }
  return t(
    measured === true
      ? 'settings.micLatencyField.savedFor'
      : 'settings.micLatencyField.notMeasured',
    { value1: micName },
  );
};

export function MicLatencyField({
  selectedMicId,
  latency,
  sliderClassName,
  buttonClassName,
  disabled = false,
  onMeasuringChange,
}: MicLatencyFieldProps) {
  const [measuring, setMeasuring] = useState(false);
  const [result, setResult] = useState<MeasureResult | null>(null);
  const latencyMs = toMs(latency.latencySec);
  const status = micStatus(latency);

  const runTest = async () => {
    if (measuring) {
      return;
    }

    setMeasuring(true);
    setResult(null);
    onMeasuringChange?.(true);
    try {
      const measured = await measureMicLatency(selectedMicId);
      const beforeSec = latency.save(measured.medianSec, measured.deviceName);
      setResult({ ...measured, beforeSec });
      toast.success(
        t('settings.micLatencyField.micLatencyMeasuredMs', { value1: toMs(measured.medianSec) }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(t('settings.micLatencyField.micLatencyTestFailed', { value1: message }));
    } finally {
      setMeasuring(false);
      onMeasuringChange?.(false);
    }
  };

  return (
    <Field>
      <Label>{t('settings.micLatencyField.micLatencyCompensation')}</Label>
      <Hint>
        {t('settings.micLatencyField.alignsMicPitchWithGuideDescription', { value1: latencyMs })}
      </Hint>
      {status === null ? null : <Hint>{status}</Hint>}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Slider
          min={0}
          max={500}
          step={5}
          value={[latencyMs]}
          disabled={measuring || latency.loading}
          onValueChange={([ms]) => latency.save(ms / 1000)}
          className={sliderClassName}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              onClick={() => void runTest()}
              disabled={disabled || measuring}
              className={buttonClassName}
            >
              {t(
                measuring
                  ? 'settings.microphone.measuringLatency'
                  : 'settings.microphone.measureLatency',
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent align="end">
            {t('settings.micLatencyField.playsAShortBeepListensDescription')}
          </TooltipContent>
        </Tooltip>
      </div>
      {result === null ? null : <Hint>{resultSummary(result)}</Hint>}
    </Field>
  );
}
