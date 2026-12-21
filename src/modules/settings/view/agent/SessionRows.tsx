import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import {
  sessionPreferencesSchema,
  type SessionPreferences,
} from '../../../../core/protocol/session-preferences';
import { Input } from '../../../../ui/Input';
import { SettingRow } from '../../../../ui/SettingRow';
import { showToast } from '../../../../ui/Toast';

export type SavePreferences = (
  patch: Partial<SessionPreferences>,
  options?: { onSuccess?: () => void },
) => void;

export type NumberKey = {
  [K in keyof SessionPreferences]: SessionPreferences[K] extends number ? K : never;
}[keyof SessionPreferences];

export function NumberRow({
  name,
  title,
  description,
  value,
  save,
}: {
  name: NumberKey;
  title: string;
  description: string;
  value: number;
  save: SavePreferences;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const schema = sessionPreferencesSchema.shape[name];
  return (
    <SettingRow settingId={name} title={title} description={description}>
      <Input
        type="number"
        aria-label={title}
        className="w-20 text-center tabular-nums"
        min={schema.minValue!}
        max={schema.maxValue!}
        step={1}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(null);
        }}
        onBlur={(event) => {
          const next = event.currentTarget.valueAsNumber;
          setDraft(null);
          if (!schema.safeParse(next).success) {
            showToast({
              variant: 'error',
              title: i18nT('settings.please_enter_an_integer', {
                value0: schema.minValue,
                value1: schema.maxValue,
              }),
            });
          } else if (next !== value) save({ [name]: next });
        }}
      />
    </SettingRow>
  );
}
