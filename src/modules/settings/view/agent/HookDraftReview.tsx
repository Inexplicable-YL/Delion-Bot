import type { HookConfigReview, HookRuleView } from '../../../../core/protocol/hook-file-settings';
import { t } from '../../../../core/protocol/i18n';
import { ErrorText } from '../../../../ui/Alert';
import { cn } from '../../../../ui/cn';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';

function description(rule: HookRuleView) {
  return [
    t(`settings.hook_new_${rule.state}`),
    rule.matcher,
    rule.condition,
    rule.shell,
    rule.command,
    ...rule.args,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function HookDraftReview({ review }: { review: HookConfigReview }) {
  if (review.diagnostics.length) return <ErrorText>{review.diagnostics.join('\n')}</ErrorText>;
  if (review.conflicts.length)
    return (
      <ErrorText>
        {t('settings.hook_conflict')} {review.conflicts.join(', ')}
      </ErrorText>
    );
  return (
    <div className="grid gap-2 text-ui-body">
      {review.rebased && (
        <details>
          <summary className="cursor-pointer">{t('settings.hook_rebased')}</summary>
          <pre className="whitespace-pre-wrap break-all">{review.text}</pre>
        </details>
      )}
      <div className="flex items-center gap-4 rounded-card bg-inset px-4 py-2 text-ui-body">
        {[
          {
            label: t('settings.hook_impact_active'),
            before: review.before.active,
            after: review.after.active,
          },
          {
            label: t('settings.hook_impact_approval'),
            before: review.before.approval,
            after: review.after.approval,
          },
        ].map(({ label, before, after }, index) => {
          const delta = after - before;
          return (
            <span key={label} className="flex items-baseline gap-1.5">
              {index > 0 && <span aria-hidden className="me-2.5 h-4 w-px self-center bg-line" />}
              <span className="text-ui-subhead text-ink-2">{label}</span>
              <span className="font-medium tabular-nums">{after}</span>
              {delta !== 0 && (
                <span
                  className={cn(
                    'text-ui-caption tabular-nums',
                    delta > 0 ? 'text-success' : 'text-danger',
                  )}
                >
                  {delta > 0 ? '+' : '−'}
                  {Math.abs(delta)}
                </span>
              )}
            </span>
          );
        })}
      </div>
      {!!review.changes.length && (
        <SettingsGroup title={t('settings.hook_review_changes')}>
          {review.changes.map(({ before, after, kind, fields }) => {
            const rule = (after ?? before)!;
            return (
              <SettingRow
                key={kind + rule.id}
                settingId={rule.id}
                title={t(`settings.hook_diff_${kind}`) + ' · ' + rule.event + ' · ' + rule.name}
                description={[before && description(before), after && description(after)]
                  .filter(Boolean)
                  .join(' → ')}
              >
                <span className="text-ui-subhead text-ink-2">{fields.join(', ')}</span>
              </SettingRow>
            );
          })}
        </SettingsGroup>
      )}
    </div>
  );
}
