import { useSyncExternalStore } from 'react';

import {
  canCaptureMic,
  getAppliedMicSettings,
  MIC_EFFECTS_SUPPORTED,
  subscribeAppliedMicSettings,
} from '@/bridge/microphone';
import type { useMicMonitorSettings } from '@/features/settings/hooks/use-mic-monitor-settings';
import { t } from '@/i18n';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { Field } from '@/shared/components/ui/field';
import { Label } from '@/shared/components/ui/label';
import { Slider } from '@/shared/components/ui/slider';

import { MIC_MONITOR_GAIN_MAX, NAV } from './constants';
import { Hint } from './settings-controls';

const appliedState = (value: boolean | undefined): string => {
  if (value === undefined) {
    return t('settings.micMonitor.unsupported');
  }
  return t(value ? 'settings.micMonitor.on' : 'settings.micMonitor.off');
};

type MicMonitorFieldsProps = {
  settings: ReturnType<typeof useMicMonitorSettings>;
  getFocusClassName: (segment: number, slot?: number) => string;
};

export function MicMonitorFields({ settings, getFocusClassName }: MicMonitorFieldsProps) {
  const applied = useSyncExternalStore(subscribeAppliedMicSettings, getAppliedMicSettings);
  const { nav, volumes } = settings;
  const gainPct = Math.round(settings.gain * 100);
  const reverbPct = Math.round(settings.reverb * 100);

  return (
    <>
      <Field>
        <Label>{t('settings.micMonitor.hearYourself')}</Label>
        <Hint>
          {canCaptureMic()
            ? t('settings.micMonitor.hearYourselfDescription')
            : t('settings.micMonitor.noMicAccess')}
        </Hint>
        <Label className="gap-1.5 text-xs/relaxed font-normal">
          <Checkbox
            checked={settings.monitoring}
            className={getFocusClassName(NAV.general.hearYourself)}
            onCheckedChange={(checked) => settings.setMonitoring(checked === true)}
          />
          {t('settings.micMonitor.playMyMic')}
        </Label>
      </Field>

      <Field>
        <Label>{t('settings.microphoneSettings.micMonitorGain')}</Label>
        <Hint>
          {t('settings.microphoneSettings.volumeOfYourMicrophonePlayedDescription', {
            value1: gainPct,
          })}
        </Hint>
        <Slider
          min={0}
          max={MIC_MONITOR_GAIN_MAX * 100}
          step={1}
          value={[gainPct]}
          onValueChange={([pct]) => settings.setGain(pct / 100)}
          className={getFocusClassName(NAV.general.micMonitorGain)}
        />
      </Field>

      {volumes.length > 0 ? (
        <Field>
          <Label>{t('settings.micMonitor.micVolumes')}</Label>
          <Hint>{t('settings.micMonitor.micVolumesDescription')}</Hint>
          {volumes.map((mic, index) => (
            <fieldset key={mic.name} aria-label={mic.label} className="flex flex-col gap-1">
              <Hint>{`${mic.label} (${Math.round(mic.gain * 100)}%)`}</Hint>
              <Slider
                min={0}
                max={MIC_MONITOR_GAIN_MAX * 100}
                step={1}
                value={[Math.round(mic.gain * 100)]}
                onValueChange={([pct]) => settings.setMicGain(mic.name, pct / 100)}
                className={getFocusClassName(nav.micVolume + index)}
              />
            </fieldset>
          ))}
        </Field>
      ) : null}

      {MIC_EFFECTS_SUPPORTED ? (
        <>
          <Field>
            <Label>{t('settings.micMonitor.reverb')}</Label>
            <Hint>{t('settings.micMonitor.reverbDescription', { value1: reverbPct })}</Hint>
            <Slider
              min={0}
              max={100}
              step={5}
              value={[reverbPct]}
              onValueChange={([pct]) => settings.setReverb(pct / 100)}
              className={getFocusClassName(nav.reverb)}
            />
          </Field>

          <Field>
            <Label>{t('settings.micMonitor.processing')}</Label>
            <Hint>{t('settings.micMonitor.processingDescription')}</Hint>
            <div className="flex flex-wrap gap-4">
              <Label className="gap-1.5 text-xs/relaxed font-normal">
                <Checkbox
                  checked={settings.echoCancellation}
                  className={getFocusClassName(nav.processing, 0)}
                  onCheckedChange={(checked) => settings.setEchoCancellation(checked === true)}
                />
                {t('settings.micMonitor.echoCancellation')}
              </Label>
              <Label className="gap-1.5 text-xs/relaxed font-normal">
                <Checkbox
                  checked={settings.noiseSuppression}
                  className={getFocusClassName(nav.processing, 1)}
                  onCheckedChange={(checked) => settings.setNoiseSuppression(checked === true)}
                />
                {t('settings.micMonitor.noiseSuppression')}
              </Label>
            </div>
            {applied ? (
              <Hint>
                {t('settings.micMonitor.applied', {
                  value1: appliedState(applied.echoCancellation),
                  value2: appliedState(applied.noiseSuppression),
                })}
              </Hint>
            ) : null}
          </Field>
        </>
      ) : null}
    </>
  );
}
