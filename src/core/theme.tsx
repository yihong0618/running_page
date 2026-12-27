import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { DEFAULT_THEME } from './config';

export type ThemeMode = 'light' | 'dark';
export type ThemePreference = ThemeMode | 'system';

const STORAGE_KEY = 'theme';
const PREFERS_DARK = '(prefers-color-scheme: dark)';

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readPreference(): ThemePreference {
  const stored = localStorage.getItem(STORAGE_KEY);
  return isThemePreference(stored) ? stored : DEFAULT_THEME;
}

function resolveTheme(preference: ThemePreference): ThemeMode {
  if (preference === 'system') {
    return window.matchMedia(PREFERS_DARK).matches ? 'dark' : 'light';
  }
  return preference;
}

function applyTheme(theme: ThemeMode) {
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(theme);
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
}

type ThemeContextValue = {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  dark: boolean;
  toggle: () => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState<ThemePreference>(readPreference);
  const [theme, setTheme] = useState<ThemeMode>(() => resolveTheme(preference));

  // Until the user picks a mode, keep following the OS colour scheme.
  useEffect(() => {
    if (preference !== 'system') return;
    const query = window.matchMedia(PREFERS_DARK);
    const sync = () => setTheme(query.matches ? 'dark' : 'light');
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, [preference]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const chooseTheme = useCallback((next: ThemeMode) => {
    // Only persist explicit user choice; untouched users follow config default
    localStorage.setItem(STORAGE_KEY, next);
    setPreference(next);
    setTheme(next);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      setTheme: chooseTheme,
      dark: theme === 'dark',
      toggle: () => chooseTheme(theme === 'dark' ? 'light' : 'dark'),
    }),
    [theme, chooseTheme]
  );

  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme() {
  const ctx = use(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
