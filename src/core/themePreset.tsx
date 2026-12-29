import {
  createContext,
  use,
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { THEME_PRESET } from './config';

export const THEME_PRESETS = ['dashboard', 'classic'] as const;
export type BuiltinThemePreset = (typeof THEME_PRESETS)[number];

const STORAGE_KEY = 'theme-preset';

function isBuiltinPreset(value: string | null): value is BuiltinThemePreset {
  return THEME_PRESETS.includes(value as BuiltinThemePreset);
}

function resolveThemePreset(): string {
  if (import.meta.env.SSR) return 'classic';
  const fromUrl = new URLSearchParams(window.location.search).get('theme');
  if (isBuiltinPreset(fromUrl)) return fromUrl;
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored) return stored;
  return THEME_PRESET || 'dashboard';
}

function pathForPreset(preset: string): string {
  const base = import.meta.env.BASE_URL;
  const rel = window.location.pathname.slice(base.length).replace(/\/+$/, '');
  const nextRel =
    preset === 'dashboard'
      ? rel === 'summary' || rel === 'tracks'
        ? rel
        : ''
      : rel === 'summary'
        ? 'summary'
        : '';
  return `${base}${nextRel}`;
}

type ThemePresetContextValue = {
  preset: string;
  setThemePreset: (preset: string) => void;
};

const ThemePresetContext = createContext<ThemePresetContextValue | null>(null);

export function ThemePresetProvider({ children }: { children: ReactNode }) {
  const [preset, setPreset] = useState<string>(resolveThemePreset);

  const setThemePreset = useCallback((next: string) => {
    if (!next) return;
    localStorage.setItem(STORAGE_KEY, next);
    window.history.replaceState(null, '', pathForPreset(next));
    setPreset(next);
    window.scrollTo({ top: 0 });
  }, []);

  const value = useMemo<ThemePresetContextValue>(
    () => ({ preset, setThemePreset }),
    [preset, setThemePreset]
  );

  return <ThemePresetContext value={value}>{children}</ThemePresetContext>;
}

export function useThemePreset() {
  const ctx = use(ThemePresetContext);
  if (!ctx)
    throw new Error('useThemePreset must be used within ThemePresetProvider');
  return ctx;
}
