import { MicOffIcon, MicVocalIcon } from 'lucide-react';
import { useCallback, useEffect } from 'react';

import { canCaptureMic } from '@/bridge/microphone';
import { useMenuFocus } from '@/features/menu/providers/menu-focus-context';
import { t } from '@/i18n';
import { Button } from '@/shared/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/components/ui/tooltip';
import { useConfig } from '@/shared/config/use-config';
import { useConfigMutation } from '@/shared/config/use-config-mutation';
import { cn } from '@/shared/utils/cn';

type MonitorToggleProps = {
  focusedSidebarIndex: number;
  registerCallback: (callback: (() => void) | null) => void;
};

export const MonitorToggle = ({ focusedSidebarIndex, registerCallback }: MonitorToggleProps) => {
  const { focus } = useMenuFocus();
  const { data: config } = useConfig();
  const { mutate } = useConfigMutation();
  const on = config?.mic_monitoring === true;
  // The name stays put; aria-pressed, the icon and the colour carry the state.
  const label = t('settings.micMonitor.playMyMic');
  const Icon = on ? MicVocalIcon : MicOffIcon;

  const handleToggle = useCallback(() => {
    mutate({ mic_monitoring: !on });
  }, [mutate, on]);

  useEffect(() => {
    registerCallback(handleToggle);
    return () => registerCallback(null);
  }, [handleToggle, registerCallback]);

  const isFocused =
    focus.active && focus.panel === 'sidebar' && focus.sidebarIndex === focusedSidebarIndex;

  if (!canCaptureMic()) {
    return null;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          tabIndex={-1}
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          aria-pressed={on}
          onClick={handleToggle}
          data-sidebar-nav-index={focusedSidebarIndex}
          className={cn(
            'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-0 focus-visible:border-transparent',
            on && 'text-primary',
            isFocused && 'ring-2 ring-primary bg-sidebar-accent',
          )}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
};
