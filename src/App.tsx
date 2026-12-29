import { lazy, Suspense, type ComponentType } from 'react';
import { LocaleProvider, useLocale } from './hooks/useLocale';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ThemeProvider } from './core/theme';
import { ThemePresetProvider, useThemePreset } from './core/themePreset';

// 主题注册表 — 新增主题时在此处注册，并在 src/themes/ 下创建对应文件夹
const themes: Record<string, ComponentType> = {
  dashboard: lazy(() => import('./themes/dashboard')),
  classic: lazy(() => import('./themes/classic')),
  // 在此处添加自定义主题，例如：
  // 'my-theme': lazy(() => import('./themes/my-theme')),
};

// Load the interactive theme before replacing the build-time overview.
export async function prepareClassic() {
  themes.classic = (await import('./themes/classic')).default;
}

function ThemeContent() {
  const { preset } = useThemePreset();
  const ThemeComponent = themes[preset] ?? themes.dashboard;

  return (
    <>
      <ErrorBoundary>
        <Suspense fallback={<AppLoading />}>
          <ThemeComponent key={preset} />
        </Suspense>
      </ErrorBoundary>
    </>
  );
}

function AppLoading() {
  const { t } = useLocale();
  return (
    <div
      style={{
        display: 'flex',
        minHeight: '100vh',
        alignItems: 'center',
        justifyContent: 'center',
        color: '#8b949e',
        fontSize: '0.875rem',
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      }}
    >
      {t('loading')}
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <LocaleProvider>
        <ThemePresetProvider>
          <ThemeContent />
        </ThemePresetProvider>
      </LocaleProvider>
    </ThemeProvider>
  );
}
