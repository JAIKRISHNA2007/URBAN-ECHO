import { useTranslation } from 'react-i18next';
import { Navigate, useOutletContext } from 'react-router-dom';
import { roles, categories, type ActionData } from '@/shared/contracts';
import { Button, Card } from '@/shared/ui';
import { useAction, useWrite } from './data';
type Staff = ActionData<'admin_staff_list'>;

export function Management({ settings = false }: { settings?: boolean }) {
  const { admin } = useOutletContext<{ admin: boolean }>();
  return admin ? (
    <Members settings={settings} />
  ) : (
    <Navigate to="/403" replace />
  );
}
function Members({ settings }: { settings: boolean }) {
  const { t } = useTranslation('admin');
  const listing = useAction('admin_staff_list', {});
  const save = useWrite('admin_membership_set');
  if (listing.isError || !listing.data)
    return <p>{t(listing.isError ? 'failed' : 'loading')}</p>;
  if (settings) return <Settings teams={listing.data.teams} />;
  return (
    <>
      <h2>{t('staff')}</h2>
      {listing.data.items.map((person) => (
        <Card key={person.user_id}>
          <form
            className="flex flex-wrap items-center gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              save.mutate({
                user_id: person.user_id,
                role: form.get('role') as typeof person.role,
                active: form.has('active'),
              });
            }}
          >
            <strong>{person.display_name}</strong>
            <label>
              {t('role')}{' '}
              <select name="role" defaultValue={person.role}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {t(r === 'staff' ? 'staffRole' : r)}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-flex min-h-11 items-center gap-2">
              <input
                name="active"
                defaultChecked={person.active}
                type="checkbox"
              />{' '}
              {t('active')}
            </label>
            <Button disabled={save.isPending}>{t('save')}</Button>
          </form>
        </Card>
      ))}
      <p role="status">
        {save.isError ? t('failed') : save.isSuccess ? t('saved') : ''}
      </p>
    </>
  );
}
function Settings({ teams }: { teams: Staff['teams'] }) {
  const { t, i18n } = useTranslation('admin');
  const rules = useAction('admin_routing_list', {});
  const route = useWrite('admin_routing_set'),
    team = useWrite('admin_team_set');
  if (rules.isError || !rules.data)
    return <p>{t(rules.isError ? 'failed' : 'loading')}</p>;
  return (
    <>
      <h2>{t('settings')}</h2>
      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            team.mutate({
              name_en: String(f.get('en')),
              name_ta: String(f.get('ta')),
              active: true,
            });
          }}
        >
          <label>
            {t('english')} <input required name="en" />
          </label>{' '}
          <label>
            {t('tamil')} <input required name="ta" />
          </label>{' '}
          <Button disabled={team.isPending}>{t('newTeam')}</Button>
        </form>
      </Card>
      {categories.map((category) => {
        const current = rules.data.items.find((r) => r.category === category);
        return (
          <Card key={category}>
            <h3>{t(category)}</h3>
            <form
              className="flex flex-wrap items-center gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                route.mutate({
                  category,
                  team_id: String(f.get('team')) || null,
                  acknowledgement_hours: Number(f.get('ack')),
                  resolution_hours: Number(f.get('resolution')),
                  escalation_role: 'admin',
                });
              }}
            >
              <label>
                {t('team')}{' '}
                <select name="team" defaultValue={current?.team_id ?? ''}>
                  <option value="">{t('none')}</option>
                  {teams
                    .filter((v) => v.active)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {i18n.language === 'ta' ? v.name_ta : v.name_en}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                {t('ack')}{' '}
                <input
                  name="ack"
                  type="number"
                  min="1"
                  required
                  defaultValue={current?.acknowledgement_hours ?? 24}
                />
              </label>
              <label>
                {t('resolution')}{' '}
                <input
                  name="resolution"
                  type="number"
                  min="1"
                  required
                  defaultValue={current?.resolution_hours ?? 168}
                />
              </label>
              <Button disabled={route.isPending}>{t('save')}</Button>
            </form>
          </Card>
        );
      })}
      <p role="status">
        {route.isError || team.isError
          ? t('failed')
          : route.isSuccess || team.isSuccess
            ? t('saved')
            : ''}
      </p>
    </>
  );
}
