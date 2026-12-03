import './messages';
import { useEffect, useState } from 'react';
import { NavLink, Navigate, Outlet } from 'react-router-dom';
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/shared/api';
import { AppHeader, DemoBanner } from '@/shared/ui';
import { publicEnvironment } from '@/shared/config/env';
import { useAction } from './data';

export function AdminShell() {
  const api = useApiClient();
  const [identity, setIdentity] = useState<string | null>();
  useEffect(() => api.observeSession?.(setIdentity), [api]);
  const { t } = useTranslation('admin');
  if (publicEnvironment.dataMode === 'live' && !identity)
    return identity === null ? (
      <Navigate replace to="/403" />
    ) : (
      <p>{t('loading')}</p>
    );
  return <PrivateSession key={identity ?? 'demo'} identity={identity} />;
}
function PrivateSession({ identity }: { identity?: string | null }) {
  const [cache] = useState(() => new QueryClient());
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <QueryClientProvider client={cache}>
      <Authorized identity={identity} />
    </QueryClientProvider>
  );
}
function Authorized({ identity }: { identity?: string | null }) {
  const me = useAction('me', {});
  const { t } = useTranslation('admin');
  if (me.isPending) return <p>{t('loading')}</p>;
  if (
    me.isError ||
    !me.data?.village_id ||
    (identity && me.data.user_id !== identity) ||
    !['staff', 'admin'].includes(me.data.role ?? '')
  )
    return <Navigate replace to="/403" />;
  return (
    <Village
      key={me.data.village_id + me.data.role}
      admin={me.data.role === 'admin'}
      village={me.data.village_name ?? ''}
    />
  );
}
function Village({ admin, village }: { admin: boolean; village: string }) {
  const [viewCache] = useState(() => new QueryClient());
  const api = useApiClient();
  const parent = useQueryClient();
  const me = useAction('me', {});
  const userId = me.data?.user_id;
  useEffect(() => () => viewCache.clear(), [viewCache]);
  useEffect(
    () =>
      userId
        ? api.observeNotifications?.(userId, () => {
            void parent.invalidateQueries();
            void viewCache.invalidateQueries();
          })
        : undefined,
    [userId, viewCache, parent, api],
  );
  return (
    <>
      <AppHeader />
      {publicEnvironment.dataMode === 'mock' && <DemoBanner />}
      <main className="mx-auto grid w-full max-w-[75rem] min-w-0 gap-5 p-4 [overflow-wrap:anywhere] sm:p-6 [&_fieldset]:min-w-0 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:font-semibold [&_input]:max-w-full [&_input:not([type=checkbox])]:min-h-11 [&_section]:min-w-0 [&_select]:min-h-11 [&_select]:max-w-full [&_textarea]:max-w-full">
        <h1 className="text-2xl font-bold">{village}</h1>
        <Navigation admin={admin} />
        <QueryClientProvider client={viewCache}>
          <Outlet context={{ admin }} />
        </QueryClientProvider>
      </main>
    </>
  );
}
function Navigation({ admin }: { admin: boolean }) {
  const { t } = useTranslation('admin');
  const paths: [string, string][] = [
    ['/admin', 'overview'],
    ['/admin/issues', 'issues'],
    ['/admin/map', 'map'],
  ];
  if (admin)
    paths.push(['/admin/staff', 'staff'], ['/admin/settings', 'settings']);
  return (
    <nav aria-label={t('navigation')} className="flex flex-wrap gap-3">
      {paths.map(([path, key]) => (
        <NavLink
          end={path === '/admin'}
          className="inline-flex min-h-11 items-center underline aria-[current=page]:font-bold"
          key={path}
          to={path}
        >
          {t(key)}
        </NavLink>
      ))}
    </nav>
  );
}
