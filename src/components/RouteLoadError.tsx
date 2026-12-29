import { retryActivityPolylines } from '../hooks/useActivities';
import { useLocale } from '../hooks/useLocale';

export function RouteLoadError() {
  const { locale } = useLocale();
  return (
    <p role="alert" className="text-sm text-[var(--color-muted)]">
      {locale === 'zh' ? '轨迹加载失败' : 'Failed to load routes'}
      <button
        type="button"
        className="ml-2 cursor-pointer text-[var(--color-accent)] underline"
        onClick={retryActivityPolylines}
      >
        {locale === 'zh' ? '重试' : 'Retry'}
      </button>
    </p>
  );
}
