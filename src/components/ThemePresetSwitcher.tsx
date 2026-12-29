import type { CSSProperties } from 'react';
import { useThemePreset } from '../core/themePreset';
import { useLocale } from '../hooks/useLocale';

interface ThemePresetSwitcherProps {
  variant?: 'dashboard' | 'icon' | 'icon-box';
  className?: string;
}

function LayoutIcon({ target, size = 16 }: { target: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={target === 'classic' ? 1.8 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {target === 'dashboard' ? (
        <>
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.2" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="1.2" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="1.2" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.2" />
        </>
      ) : (
        <>
          <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
          <line x1="8" y1="2" x2="8" y2="18" />
          <line x1="16" y1="6" x2="16" y2="22" />
        </>
      )}
    </svg>
  );
}

export function ThemePresetSwitcher({
  variant = 'dashboard',
  className,
}: ThemePresetSwitcherProps) {
  const { preset, setThemePreset } = useThemePreset();
  const { locale } = useLocale();

  const target = preset === 'dashboard' ? 'classic' : 'dashboard';
  const handleSwitch = () => setThemePreset(target);

  if (variant === 'icon' || variant === 'icon-box') {
    const targetLabel = target === 'dashboard' ? 'Dashboard' : 'Classic';
    const label = `Switch to ${targetLabel} view`;
    const style: CSSProperties =
      variant === 'icon'
        ? {
            width: 40,
            height: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            padding: 0,
            border: 'none',
            borderRadius: '50%',
            cursor: 'pointer',
            backgroundColor: 'var(--color-run-row-hover-background)',
            color: 'inherit',
            transition: 'background-color 0.2s ease',
          }
        : {
            height: 40,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            alignSelf: 'center',
            flexShrink: 0,
            padding: '0 10px',
            border: '1px solid var(--color-run-table-thead)',
            borderRadius: 5,
            cursor: 'pointer',
            backgroundColor: 'var(--color-run-row-hover-background)',
            color: 'var(--color-primary)',
          };
    return (
      <button
        type="button"
        onClick={handleSwitch}
        aria-label={label}
        title={label}
        data-theme-preset={preset}
        className={variant === 'icon-box' ? className : undefined}
        style={variant === 'icon-box' && className ? undefined : style}
      >
        <LayoutIcon target={target} size={22} />
      </button>
    );
  }

  const label =
    locale === 'zh'
      ? target === 'classic'
        ? '切换到经典版'
        : '切换到仪表盘'
      : `Switch to ${target === 'classic' ? 'Classic' : 'Dashboard'} view`;

  return (
    <button
      type="button"
      onClick={handleSwitch}
      aria-label={label}
      title={label}
      data-theme-preset={preset}
      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--color-muted)] transition-colors hover:bg-[var(--color-card)] hover:text-[var(--color-text)]"
    >
      <LayoutIcon target={target} />
    </button>
  );
}
