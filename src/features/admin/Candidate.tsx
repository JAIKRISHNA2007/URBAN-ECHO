import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ActionData } from '@/shared/contracts';
import { Card, Button } from '@/shared/ui';
import { useAction, useWrite } from './data';
type Detail = ActionData<'admin_issue_get'>;
export function Candidate({
  candidate,
  source,
}: {
  candidate: Detail['candidates'][number];
  source: Detail;
}) {
  const { t } = useTranslation('admin');
  const [reason, setReason] = useState('');
  const detail = useAction('admin_issue_get', {
    issue_id: candidate.candidate_issue_id,
  });
  const write = useWrite('admin_duplicate_decide');
  const report = source.reports.length === 1 ? source.reports[0] : undefined;
  if (!report || candidate.decision !== 'pending') return null;
  if (!detail.data) return <p>{t(detail.isError ? 'failed' : 'loading')}</p>;
  const target = detail.data.issue;
  return (
    <Card>
      <h3>
        {t('possibleDuplicate')} · {target.reference}
      </h3>
      <p>
        {t(target.category)} · {Math.round(candidate.distance_m)} m
      </p>
      <label>
        {t('reason')}{' '}
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {(['accepted', 'rejected'] as const).map((decision) => (
        <Button
          key={decision}
          disabled={write.isPending || !reason.trim()}
          onClick={() =>
            write.mutate({
              report_id: report.report_id,
              candidate_issue_id: target.issue_id,
              decision,
              source_expected_version: source.issue.version,
              target_expected_version: target.version,
              reason,
            })
          }
        >
          {t(decision === 'accepted' ? 'merge' : 'rejectMatch')}
        </Button>
      ))}
      {write.isError && <p role="alert">{t('failed')}</p>}
    </Card>
  );
}
