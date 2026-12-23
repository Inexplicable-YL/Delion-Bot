import type { HookConfigReview, HookRuleView } from '../../../../core/protocol/hook-file-settings';
import { t } from '../../../../core/protocol/i18n';
import { ErrorText } from '../../../../ui/Alert';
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
      <p>
        {t('settings.hook_impact', {
          value0: review.before.active,
          value1: review.after.active,
          value2: review.before.approval,
          value3: review.after.approval,
        })}
      </p>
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
