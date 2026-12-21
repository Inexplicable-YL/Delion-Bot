import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { errorMessage } from '../../../core/protocol/contract';
import { sessionPreferencesSchema } from '../../../core/protocol/session-preferences';
import { Button } from '../../../ui/Button';
import { SectionHeader } from '../../../ui/SectionHeader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { Textarea } from '../../../ui/Textarea';
import { showToast } from '../../../ui/Toast';
import { useChatDisplay } from '../../chat/view';
import { type SavePreferences } from './agent/SessionRows';
import { useSessionPreferences } from './agent/use-session-preferences';

function ReviewRules({
  value,
  save,
  isPending,
}: {
  value: string;
  save: SavePreferences;
  isPending: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="grid gap-3 py-3.5" data-setting-id="review-rules">
      <h3 className="text-ui-body text-ink">{i18nT('settings.custom_review_criteria')}</h3>
      <Textarea
        aria-label={i18nT('settings.custom_review_criteria')}
        className="min-h-28 resize-y px-4 py-3"
        disabled={isPending}
        maxLength={2000}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={i18nT('settings.enter_code_review_rules')}
        rows={5}
        value={draft ?? value}
      />
      <Button
        className="justify-self-end"
        disabled={isPending || draft === null || draft === value}
        onClick={() =>
          save(
            { reviewRules: draft ?? value },
            {
              onSuccess: () => {
                setDraft(null);
                showToast({ variant: 'success', title: i18nT('settings.saved') });
              },
            },
          )
        }
        size="sm"
        variant="secondary"
      >
        {i18nT('settings.save')}
      </Button>
    </div>
  );
}

export function CodeReviewSection() {
  const { data, error, save, isPending } = useSessionPreferences();
  const display = useChatDisplay();

  if (!data)
    return (
      <div className="grid gap-10">
        <SectionHeader title={i18nT('settings.code_review')} />
        {error && (
          <p role="alert" className="py-2 text-ui-callout text-danger">
            {errorMessage(error)}
          </p>
        )}
      </div>
    );

  return (
    <div className="grid gap-10">
      <SectionHeader title={i18nT('settings.code_review')} />
      <SettingsGroup
        title={i18nT('settings.code_review')}
        description={i18nT('settings.customize_the_execution_method')}
        settingId="code-review"
      >
        <SettingRow settingId="review-mode" title={i18nT('settings.review_method')}>
          <Select
            disabled={isPending}
            value={data.reviewMode}
            onValueChange={(value) =>
              save({ reviewMode: sessionPreferencesSchema.shape.reviewMode.parse(value) })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.review_method')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="inline">{i18nT('settings.current_session')}</SelectItem>
              <SelectItem value="subagent">{i18nT('settings.sub_agent')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          settingId="changes-card"
          title={i18nT('settings.conversation_flow_review_card')}
          description={i18nT('settings.adjust_whether_the_dialog')}
        >
          <Select
            value={display.changesCard}
            onValueChange={(value) =>
              useChatDisplay.setState({ changesCard: value === 'compact' ? 'compact' : 'detailed' })
            }
          >
            <SelectTrigger aria-label={i18nT('settings.conversation_flow_review_card')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="compact">{i18nT('settings.simple')}</SelectItem>
              <SelectItem value="detailed">{i18nT('settings.detailed')}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <ReviewRules value={data.reviewRules} save={save} isPending={isPending} />
      </SettingsGroup>
    </div>
  );
}
