import type { AppConfig } from '@/types/AppConfig';

import { invoke } from './runtime';

/** Written on every save; the app's other windows get a `storage` event for it. */
const SAVED_KEY = 'nightingale-config-saved';

export const subscribeConfigSavedElsewhere = (listener: () => void): (() => void) => {
  const onStorage = (event: StorageEvent): void => {
    if (event.key === SAVED_KEY) {
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
};

export function getPreloadedConfig(): AppConfig | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }

  return window.__NIGHTINGALE_APP_CONFIG__;
}

export const loadConfig = async (): Promise<AppConfig> => {
  return await invoke<AppConfig>('load_config');
};

export const saveConfig = async (config: AppConfig): Promise<AppConfig> => {
  const saved = await invoke<AppConfig>('save_config', { config });

  localStorage.setItem(SAVED_KEY, String(Date.now()));

  return saved;
};

export const analyzerSetupRefreshNeeded = async (): Promise<boolean> => {
  return await invoke<boolean>('analyzer_setup_refresh_needed');
};
