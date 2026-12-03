import { useEffect, useRef, useState } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { useTranslation } from 'react-i18next';
import { categories, type Category, type ActionData } from '@/shared/contracts';
import { Card } from '@/shared/ui';
import { publicEnvironment } from '@/shared/config/env';
import { useAction } from './data';
type Cells = ActionData<'admin_analytics'>['hotspots'];
export function Analytics({ map = false }: { map?: boolean }) {
  const { t } = useTranslation('admin');
  const [from, setFrom] = useState(() =>
    new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
  );
  const [to, setTo] = useState(() =>
    new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  );
  const [category, setCategory] = useState<Category>();
  const valid = !!from && !!to && from < to;
  const q = useAction(
    'admin_analytics',
    { from: from + 'T00:00:00Z', to: to + 'T00:00:00Z', category },
    valid,
  );
  const d = q.data;
  return (
    <>
      <h2>{t(map ? 'map' : 'overview')}</h2>
      <div>
        <label>
          {t('category')}{' '}
          <select
            value={category ?? ''}
            onChange={(e) =>
              setCategory((e.target.value as Category) || undefined)
            }
          >
            <option value="">{t('all')}</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {t(c)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('from')}{' '}
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>{' '}
        <label>
          {t('to')}{' '}
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
      </div>
      {!valid || q.isError ? (
        <p role="alert">{t(valid ? 'failed' : 'invalidDateRange')}</p>
      ) : !d ? (
        <p>{t('loading')}</p>
      ) : map ? (
        <Hotspots cells={d.hotspots} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {(['total', 'open', 'overdue', 'resolved'] as const).map((k) => (
              <Card key={k}>
                <p>{t(k)}</p>
                <strong>{d[k]}</strong>
              </Card>
            ))}
          </div>
          <p>
            {t('medianAck')}: {d.median_ack_hours?.toFixed(1) ?? '—'} ·{' '}
            {t('medianResolution')}:{' '}
            {d.median_resolution_hours?.toFixed(1) ?? '—'}
          </p>
          <Card>
            <h3>{t('category')}</h3>
            {d.by_category.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={d.by_category}>
                  <XAxis dataKey="category" tickFormatter={(v) => t(v)} />
                  <YAxis allowDecimals={false} />
                  <Tooltip labelFormatter={(v) => t(String(v))} />
                  <Bar
                    dataKey="count"
                    name={t('count')}
                    fill="var(--color-primary)"
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              t('empty')
            )}
            <ul aria-label={t('category')}>
              {d.by_category.map((row) => (
                <li key={row.category}>
                  {t(row.category)} · {row.count}
                </li>
              ))}
            </ul>
            {d.by_status.map((s) => (
              <p key={s.status}>
                {t(s.status)} · {s.count}
              </p>
            ))}
          </Card>
        </>
      )}
    </>
  );
}
function Hotspots({ cells }: { cells: Cells }) {
  const { t } = useTranslation('admin');
  const node = useRef<HTMLDivElement>(null);
  const style = publicEnvironment.mapStyleUrl;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const first = cells[0];
    if (!node.current || !style || !first) return;
    let disposed = false;
    let map: import('maplibre-gl').Map | undefined;
    void import('maplibre-gl')
      .then((lib) => {
        if (disposed || !node.current) return;
        map = new lib.Map({
          container: node.current,
          style,
          center: [first.lng, first.lat],
          zoom: 13,
        });
        map.on('error', () => {
          if (!disposed) setFailed(true);
        });
        map.on('load', () => {
          if (!map || disposed) return;
          map.addSource('cells', {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: cells.map((c) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [c.lng, c.lat] },
                properties: { count: c.count },
              })),
            },
          });
          map.addLayer({
            id: 'density',
            type: 'circle',
            source: 'cells',
            paint: {
              'circle-radius': [
                'interpolate',
                ['linear'],
                ['get', 'count'],
                1,
                6,
                20,
                22,
              ],
              'circle-color': '#176B4D',
              'circle-opacity': 0.7,
            },
          });
          if (cells.length > 1) {
            const bounds = new lib.LngLatBounds();
            cells.forEach((c) => bounds.extend([c.lng, c.lat]));
            map.fitBounds(bounds, { padding: 32, maxZoom: 15, duration: 0 });
          }
        });
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      map?.remove();
    };
  }, [cells, style]);
  if (!cells.length) return <p>{t('empty')}</p>;
  return (
    <Card>
      {style && <div className="h-80" ref={node} aria-label={t('map')} />}
      {(!style || failed) && <p>{t('mapUnavailable')}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('cell')}</th>
            <th>{t('count')}</th>
          </tr>
        </thead>
        <tbody>
          {cells.map((c) => (
            <tr key={c.lat + ',' + c.lng}>
              <td>
                {c.lat}, {c.lng}
              </td>
              <td>{c.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
