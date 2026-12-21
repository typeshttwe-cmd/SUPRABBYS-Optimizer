import { useEffect } from 'react';
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './tauri-bridge';
import { useStore } from './store';

/** False when Windows itself has transparency effects turned off. */
export const useTransparency = create<{ enabled: boolean }>(() => ({ enabled: true }));

/**
 * Applies theme, accent, motion and window material. The desktop shell reports
 * which backdrop is really in effect (Windows can refuse one), and every
 * surface falls back to an opaque color when there is none.
 */
export function useAppearance() {
  const settings = useStore((s) => s.settings);
  const { accent = 'blue', reduceMotion = false, theme = 'system', material = 'auto' } = settings ?? {};

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = accent;
    root.dataset.reduceMotion = String(reduceMotion);
  }, [accent, reduceMotion]);

  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia?.('(prefers-color-scheme: light)');
    let alive = true;
    const apply = async () => {
      const setTheme = (light: boolean) => (root.dataset.theme = light ? 'light' : 'dark');
      setTheme(theme === 'light' || (theme === 'system' && !!mq?.matches));
      if (!isTauri()) {
        root.dataset.material = 'solid';
        return;
      }
      const r = await invoke<{ material: string; dark: boolean; transparencyEnabled: boolean }>('set_appearance', { theme, material }).catch(() => null);
      if (!alive) return;
      root.dataset.material = r?.material ?? 'solid';
      if (r) useTransparency.setState({ enabled: r.transparencyEnabled });
      if (r && theme === 'system') setTheme(!r.dark);
    };
    void apply();
    mq?.addEventListener('change', apply);
    return () => {
      alive = false;
      mq?.removeEventListener('change', apply);
    };
  }, [theme, material]);
}
