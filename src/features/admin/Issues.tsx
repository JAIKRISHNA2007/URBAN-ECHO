import { Candidate } from './Candidate';
import { useState } from 'react';
import { Link, useParams, useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '@/shared/api';
import { useMutation } from '@tanstack/react-query';
import { Button, Card } from '@/shared/ui';
import {
  categories,
  statuses,
  priorities,
  type ActionPayload,
  type ActionData,
} from '@/shared/contracts';
import { useAction, useWrite } from './data';

export function Issues() {
  const { t } = useTranslation('admin');
  const [filters, setFilters] = useState<ActionPayload<'admin_issues'>>({});
  const list = useAction('admin_issues', filters);
  return (
    <>
      <h2>{t('issues')}</h2>
      <div className="flex flex-wrap gap-4">
        {Object.entries({
          category: categories,
          status: statuses,
          priority: priorities,
        }).map(([key, options]) => (
          <label key={key}>
            {t(key)}{' '}
            <select
              value={filters[key as keyof typeof filters]?.toString() ?? ''}
              onChange={(e) =>
                setFilters({
                  ...filters,
                  cursor: undefined,
                  [key]: e.target.value || undefined,
                })
              }
            >
              <option value="">{t('all')}</option>
              {options.map((value) => (
                <option key={value} value={value}>
                  {t(value)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="inline-flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={!!filters.overdue}
            onChange={(e) =>
              setFilters({
                ...filters,
                cursor: undefined,
                overdue: e.target.checked || undefined,
              })
            }
          />{' '}
          {t('overdue')}
        </label>
      </div>
      {list.isError ? (
        <p role="alert">{t('failed')}</p>
      ) : !list.data ? (
        <p>{t('loading')}</p>
      ) : (
        <>
          {!list.data.items.length && <p>{t('empty')}</p>}
          {list.data.items.map((i) => (
            <Card key={i.issue_id}>
              <Link
                className="inline-flex min-h-11 items-center underline"
                to={'/admin/issues/' + i.issue_id}
              >
                {i.reference} · {t(i.category)}
              </Link>
              <p>
                {t(i.status)} · {t(i.priority)} {i.overdue && t('overdue')}
              </p>
            </Card>
          ))}
          <div>
            {filters.cursor && (
              <Button
                onClick={() => setFilters({ ...filters, cursor: undefined })}
              >
                {t('first')}
              </Button>
            )}{' '}
            {list.data.next_cursor && (
              <Button
                onClick={() =>
                  setFilters({
                    ...filters,
                    cursor: list.data.next_cursor ?? undefined,
                  })
                }
              >
                {t('next')}
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
export function IssueDetail() {
  const { issueId = '' } = useParams();
  const { t } = useTranslation('admin');
  const detail = useAction('admin_issue_get', { issue_id: issueId });
  if (detail.isError || !detail.data)
    return <p>{t(detail.isError ? 'failed' : 'loading')}</p>;
  return (
    <IssueForm
      key={detail.data.issue.issue_id + ':' + detail.data.issue.version}
      detail={detail.data}
    />
  );
}
function IssueForm({ detail: d }: { detail: ActionData<'admin_issue_get'> }) {
  const { t } = useTranslation('admin');
  const i = d.issue;
  const [category, setCategory] = useState(i.category);
  const [visible, setVisible] = useState(d.public_visible);
  const [summary, setSummary] = useState(d.public_summary ?? '');
  const [priority, setPriority] = useState(d.official_priority);
  const [severity, setSeverity] = useState(d.verified_severity);
  const [reason, setReason] = useState('');
  const [referral, setReferral] = useState('');
  const review = useWrite('admin_review'),
    assign = useWrite('admin_assign'),
    transition = useWrite('admin_transition');
  const api = useApiClient();
  const { admin } = useOutletContext<{ admin: boolean }>();
  const resolve = useWrite('admin_resolve'),
    feedback = useWrite('admin_feedback_decide');
  const [file, setFile] = useState<File | null>(null);
  const [exception, setException] = useState('');
  const finish = useMutation({
    mutationFn: async () => {
      const media =
        file && api.uploadEvidence ? [await api.uploadEvidence(file)] : [];
      return resolve.mutateAsync({
        ...version,
        action_summary: reason,
        media_ids: media,
        ...(!media.length ? { exception_reason: exception } : {}),
      });
    },
  });
  const rules = useAction('admin_routing_list', {});
  const team = rules.data?.items.find(
    (r) => r.category === i.category,
  )?.team_id;
  const recommendedLine = d.events
    .slice()
    .reverse()
    .find((e) => e.kind === 'received' || e.kind === 'admin_review')
    ?.internal_note?.split('\n')
    .at(-1);
  const eligible =
    team &&
    recommendedLine?.startsWith('Suggested routing: ') &&
    recommendedLine.endsWith('(' + team + ')');
  const directory = useAction('admin_staff_list', {}, admin);
  const [selectedTeam, setSelectedTeam] = useState('');
  const [assignee, setAssignee] = useState('');
  const confirmedTeam = selectedTeam || (eligible ? team : null);
  const version = { issue_id: i.issue_id, expected_version: i.version };
  const targets: Partial<Record<typeof i.status, (typeof i.status)[]>> = {
    received: ['under_review'],
    under_review: ['rejected', 'referred'],
    assigned: ['in_progress', 'under_review', 'referred'],
    in_progress: ['under_review', 'referred'],
    referred: ['under_review'],
    resolved: ['reopened'],
    rejected: admin ? ['under_review'] : [],
    reopened: ['under_review'],
  };
  const pending =
    review.isPending ||
    assign.isPending ||
    transition.isPending ||
    finish.isPending ||
    feedback.isPending;
  return (
    <>
      <Card>
        <h2>
          {i.reference} · {t(i.status)}
        </h2>
        <p>
          {t(i.category)} · {t(i.priority)}
        </p>
        <h3>{t('reports')}</h3>
        {d.reports.map((r) => (
          <p key={r.report_id}>
            {r.reference} · {r.description}
          </p>
        ))}
      </Card>
      <Card>
        <fieldset disabled={pending} className="grid gap-3">
          <label>
            {t('reason')}{' '}
            <input
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {['under_review', 'received'].includes(i.status) && (
            <>
              <label>
                {t('category')}{' '}
                <select
                  value={category}
                  onChange={(e) =>
                    setCategory(e.target.value as typeof category)
                  }
                >
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {t(c)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('priority')}{' '}
                <select
                  value={priority ?? ''}
                  onChange={(e) =>
                    setPriority((e.target.value || null) as typeof priority)
                  }
                >
                  <option value="">—</option>
                  {priorities.map((p) => (
                    <option key={p} value={p}>
                      {t(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t('severity')}{' '}
                <select
                  value={severity ?? ''}
                  onChange={(e) =>
                    setSeverity(
                      (Number(e.target.value) || null) as typeof severity,
                    )
                  }
                >
                  <option value="">—</option>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label>
                {t('publicSummary')}{' '}
                <textarea
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) => setVisible(e.target.checked)}
                />{' '}
                {t('publish')}
              </label>
              <Button
                disabled={!reason.trim() || (visible && !summary.trim())}
                onClick={() =>
                  review.mutate({
                    ...version,
                    category,
                    public_visible: visible,
                    public_summary: summary.trim() || null,
                    official_priority: priority,
                    verified_severity: severity,
                    reason,
                  })
                }
              >
                {t('review')}
              </Button>
            </>
          )}
          {admin &&
            ['under_review', 'assigned', 'in_progress'].includes(i.status) && (
              <>
                <label>
                  {t('team')}{' '}
                  <select
                    value={selectedTeam}
                    onChange={(e) => setSelectedTeam(e.target.value)}
                  >
                    <option value="">{t(eligible ? 'assign' : 'none')}</option>
                    {directory.data?.teams
                      .filter((x) => x.active)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name_en} · {x.name_ta}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {t('staffRole')}{' '}
                  <select
                    value={assignee}
                    onChange={(e) => setAssignee(e.target.value)}
                  >
                    <option value="">{t('none')}</option>
                    {directory.data?.items
                      .filter((x) => x.active && x.role !== 'resident')
                      .map((x) => (
                        <option key={x.user_id} value={x.user_id}>
                          {x.display_name}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            )}
          {['under_review', 'assigned', 'in_progress'].includes(i.status) &&
            (confirmedTeam ? (
              <Button
                onClick={() =>
                  assign.mutate({
                    ...version,
                    team_id: confirmedTeam,
                    user_id: assignee || null,
                    internal_note: reason.trim() || undefined,
                  })
                }
              >
                {t('assign')} · {t(i.category)}
              </Button>
            ) : (
              <p>
                {t(
                  rules.isError
                    ? 'failed'
                    : rules.isPending
                      ? 'loading'
                      : 'none',
                )}
              </p>
            ))}
          {targets[i.status]?.includes('referred') && (
            <label>
              {t('referral')}{' '}
              <input
                value={referral}
                onChange={(e) => setReferral(e.target.value)}
              />
            </label>
          )}
          {(targets[i.status] ?? []).map((to) => (
            <Button
              key={to}
              variant="secondary"
              disabled={
                !reason.trim() || (to === 'referred' && !referral.trim())
              }
              onClick={() =>
                transition.mutate({
                  ...version,
                  to_status: to,
                  reason,
                  referral_details: to === 'referred' ? referral : null,
                })
              }
            >
              {t('transition')} · {t(to)}
            </Button>
          ))}
          {i.status === 'in_progress' && (
            <>
              <label>
                {t('afterPhoto')}{' '}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
              {admin && !file && (
                <label>
                  {t('exception')}{' '}
                  <input
                    value={exception}
                    onChange={(e) => setException(e.target.value)}
                  />
                </label>
              )}
              <Button
                disabled={
                  !reason.trim() || (!file && (!admin || !exception.trim()))
                }
                onClick={() => finish.mutate()}
              >
                {t('resolve')}
              </Button>
            </>
          )}
          {d.feedback
            .filter((f) => f.review_state === 'pending')
            .map((f) => (
              <div key={f.id}>
                <p>
                  {t(f.decision)} · {f.comment}
                </p>
                {(['accepted', 'rejected'] as const).map((decision) => (
                  <Button
                    key={decision}
                    disabled={!reason.trim()}
                    onClick={() =>
                      feedback.mutate({
                        ...version,
                        feedback_id: f.id,
                        decision,
                        reason,
                      })
                    }
                  >
                    {t(decision)}
                  </Button>
                ))}
              </div>
            ))}
          {(finish.isError ||
            feedback.isError ||
            review.isError ||
            assign.isError ||
            transition.isError) && <p role="alert">{t('failed')}</p>}
        </fieldset>
      </Card>
      {d.candidates
        .filter((c) => c.decision === 'pending')
        .map((c) => (
          <Candidate key={c.candidate_issue_id} candidate={c} source={d} />
        ))}
      <Card>
        <h3>{t('history')}</h3>
        {d.events.map((e) => (
          <p key={e.id}>
            {new Date(e.created_at).toLocaleString(undefined, {
              timeZone: 'Asia/Kolkata',
            })}{' '}
            · {e.to_status ? t(e.to_status) : e.kind} {e.internal_note}
          </p>
        ))}
      </Card>
    </>
  );
}
