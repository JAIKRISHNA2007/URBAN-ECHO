import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
const Analytics = lazy(() =>
  import('./Analytics').then((m) => ({ default: m.Analytics })),
);
export function AnalyticsRoute({ map = false }: { map?: boolean }) {
  const { t } = useTranslation('admin');
  return (
    <Suspense fallback={<p>{t('loading')}</p>}>
      <Analytics map={map} />
    </Suspense>
  );
}
