import { useState } from 'react';
import { ArrowUturnLeftIcon as RotateCcw } from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import { Kbd } from '../../../../ui/Kbd';
import {
  acceleratorFromEvent,
  acceleratorKeys,
  findShortcutConflicts,
  isDigitFamily,
  shortcutActions,
  shortcutGroups,
  type ShortcutActionId,
} from '../../../../modules/settings/contract';
import { useShortcuts } from '../../shell/shortcuts';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { SettingRow } from '../../../../ui/SettingRow';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import {
  alternateShortcut,
  defaultSendShortcuts,
  otherSendKey,
  useSendShortcuts,
} from '../../../../modules/chat/view';
import { showToast } from '../../../../ui/Toast';
import { ErrorText } from '../../../../ui/Alert';
import { errorMessage } from '../../../../core/protocol/contract';
import { getLocale, t } from '../../../../core/protocol/i18n';

const platform = window.nisyro?.platform === 'darwin' ? 'mac' : 'other';

function acceleratorText(accelerator: string | null, family?: 'digit'): string {
  if (!accelerator) return t('shell.unbound');
  return acceleratorKeys(accelerator, platform, family).join(' + ');
}

export function ShortcutsSection() {
  const bindings = useShortcuts((state) => state.bindings);
  const { queueKey, sendKey } = useSendShortcuts();
  const [recording, setRecording] = useState<ShortcutActionId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async (id: ShortcutActionId, accelerator: string | null) => {
    if (busy) return;
    const conflict = findShortcutConflicts({ ...bindings, [id]: accelerator }).find((item) =>
      item.actionIds.includes(id),
    );
    if (conflict) {
      const owner = shortcutActions.find(
        (item) => item.id !== id && conflict.actionIds.includes(item.id),
      )!;
      setError(
        t('shell.is_already_assigned_to', {
          accelerator: acceleratorText(conflict.accelerator),
          owner: t(owner.label),
        }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    const failureTitle =
      shortcutActions.find((item) => item.id === id)?.defaultKeys === accelerator
        ? t('shell.couldn_t_restore_defaults')
        : t('shell.couldn_t_save_shortcut');
    try {
      await useShortcuts.getState().setBinding(id, accelerator);
      setRecording(null);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: failureTitle,
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  const recordKey = (event: KeyboardEvent) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      setRecording(null);
      setError(null);
      return;
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      void apply(recording, null);
      return;
    }
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
    const accelerator = acceleratorFromEvent(event, platform);
    if (!accelerator) return;
    const action = shortcutActions.find((item) => item.id === recording);
    if (action?.family === 'digit' && !isDigitFamily(accelerator)) {
      setError(t('shell.this_shortcut_targets_the'));
      return;
    }
    void apply(recording, accelerator);
  };

  const recordRef = (element: HTMLDivElement | null) => {
    if (!element || !recording) return;
    const onKeyDown = (event: KeyboardEvent) => recordKey(event);
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  };

  const conflicts = findShortcutConflicts(bindings);

  return (
    <div className="grid gap-10" data-setting-id="shortcuts" ref={recordRef}>
      <SectionHeader
        title={t('shell.shortcuts')}
        action={
          <Button
            disabled={busy}
            onClick={() => {
              setError(null);
              setBusy(true);
              void useShortcuts
                .getState()
                .resetAll()
                .then(() => useSendShortcuts.setState(defaultSendShortcuts))
                .catch((cause: unknown) =>
                  showToast({
                    variant: 'error',
                    title: t('shell.couldn_t_restore_defaults'),
                    description: errorMessage(cause),
                  }),
                )
                .finally(() => setBusy(false));
            }}
            size="sm"
            variant="secondary"
          >
            {t('shell.restore_all_defaults')}
          </Button>
        }
      />
      {error && <ErrorText>{error}</ErrorText>}
      {conflicts.length > 0 && (
        <p className="text-ui-subhead text-warning" role="status">
          {conflicts
            .map((conflict) => {
              const labels = conflict.actionIds
                .map((id) => t(shortcutActions.find((item) => item.id === id)?.label ?? id))
                .join(getLocale() === 'zh-CN' ? '、' : ', ');
              const action = shortcutActions.find((item) => item.id === conflict.actionIds[0]);
              return t('shell.is_shared_by', {
                accelerator: acceleratorText(conflict.accelerator, action?.family),
                labels,
              });
            })
            .join(getLocale() === 'zh-CN' ? '；' : '; ')}
        </p>
      )}
      <SettingsGroup title={t('shell.while_a_chat_is')} settingId="shortcut-send">
        {(['Enter', 'Ctrl+Enter'] as const).map((key) => {
          const shortcut = key === 'Enter' ? sendKey : alternateShortcut(sendKey);
          return (
            <SettingRow key={key} title={shortcut} settingId={`shortcut-send-${key}`}>
              <SegmentedControl
                aria-label={t('shell.send_behavior', { shortcut })}
                options={['insert', 'queue'] as const}
                labels={{ insert: t('shell.insert'), queue: t('shell.queue') }}
                value={queueKey === key ? 'queue' : 'insert'}
                onChange={(mode) =>
                  useSendShortcuts.setState({
                    queueKey: mode === 'queue' ? key : otherSendKey(key),
                  })
                }
              />
            </SettingRow>
          );
        })}
      </SettingsGroup>
      {shortcutGroups().map((group) => (
        <SettingsGroup key={group.title} title={t(group.title)}>
          {group.actions.map((action) => {
            const accelerator = bindings[action.id];
            const isRecording = recording === action.id;
            const actionLabel = t(action.label);
            return (
              <div
                className="flex items-center justify-between gap-3 border-b py-3 last:border-0"
                data-setting-id={`shortcut-${action.id}`}
                key={action.id}
              >
                <span className="min-w-0 truncate text-ui-body">{actionLabel}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <button
                    aria-label={t('shell.change_shortcut_for', { action: actionLabel })}
                    className="rounded-control px-1 py-0.5 transition-colors hover:bg-hover"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setRecording(isRecording ? null : action.id);
                    }}
                    type="button"
                  >
                    {isRecording ? (
                      <span className="text-ui-subhead text-ink-2">
                        {t('shell.press_a_new_shortcut')}
                      </span>
                    ) : accelerator ? (
                      <span className="flex items-center gap-1">
                        {acceleratorKeys(accelerator, platform, action.family).map((key) => (
                          <Kbd key={key}>{key}</Kbd>
                        ))}
                      </span>
                    ) : (
                      <span className="text-ui-subhead text-ink-2">{t('shell.unbound')}</span>
                    )}
                  </button>
                  {accelerator !== action.defaultKeys ? (
                    <Button
                      aria-label={t('shell.restore_default_shortcut_for', { action: actionLabel })}
                      disabled={busy}
                      onClick={() => void apply(action.id, action.defaultKeys)}
                      size="icon-xs"
                      title={t('shell.restore_default')}
                      variant="ghost"
                    >
                      <RotateCcw />
                    </Button>
                  ) : null}
                </span>
              </div>
            );
          })}
        </SettingsGroup>
      ))}
    </div>
  );
}
