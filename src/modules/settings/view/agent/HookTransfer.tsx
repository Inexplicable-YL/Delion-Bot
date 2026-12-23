import { useState } from 'react';
import { t } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  exportHookCommands,
  importedRules,
  planHookImport,
  type HookImportPlan,
} from '../../../../core/protocol/hook-transfer';
import {
  hookFormats,
  type HookFormat,
  type HookRule,
  type HookSettings,
} from '../../../../core/protocol/hook-preferences';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogClose,
  DialogDescription,
  DialogFooter,
} from '../../../../ui/Dialog';
import { Button } from '../../../../ui/Button';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '../../../../ui/Select';
import { Switch } from '../../../../ui/Switch';
import { Textarea } from '../../../../ui/Textarea';
import { ErrorText } from '../../../../ui/Alert';

export function HookTransfer({
  settings,
  scope,
  projectId,
  busy,
  error,
  close,
  importRules,
}: {
  settings: HookSettings;
  scope: HookRule['scope'];
  projectId?: string;
  busy: boolean;
  error: Error | null;
  close: () => void;
  importRules: (rules: HookRule[]) => void;
}) {
  const [text, setText] = useState('');
  const [format, setFormat] = useState<HookFormat>('native');
  const [duplicates, setDuplicates] = useState(false);
  const [plan, setPlan] = useState<HookImportPlan>();
  const [message, setMessage] = useState('');
  const target = { scope, projectId };
  const missingProject = scope === 'project' && !projectId;
  const count =
    plan?.candidates.filter((candidate) => duplicates || !candidate.duplicate).length ?? 0;
  function change(value: string) {
    setText(value);
    setPlan(undefined);
    setMessage('');
    setDuplicates(false);
  }
  function inspect() {
    try {
      const next = planHookImport(text, {
        windows: window.nisyro?.platform === 'win32',
        format: format === 'native' ? undefined : format,
        target,
        existing: settings.rules,
      });
      setPlan(next);
      setMessage(
        next.diagnostics.join('\n') ||
          (!next.candidates.length ? t('settings.hook_bad_document') : ''),
      );
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="lg" className="flex min-h-0 flex-col">
        <DialogHeader>
          <DialogTitle>{t('settings.hook_transfer')}</DialogTitle>
          <DialogClose disabled={busy} />
        </DialogHeader>
        <DialogDescription>{t('settings.hook_transfer_hint')}</DialogDescription>
        <div className="mt-3 grid min-h-0 gap-3 overflow-y-auto p-1">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={format}
              onValueChange={(value) => {
                const next = hookFormats.find((item) => item === value);
                if (next) {
                  setFormat(next);
                  change(text);
                }
              }}
            >
              <SelectTrigger aria-label={t('settings.hook_format')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {hookFormats.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t('settings.hook_' + value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !!text || !settings.rules.length}
              onClick={() => change(JSON.stringify(settings, null, 2))}
            >
              {t('settings.hook_export')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !!text || missingProject || scope === 'chat'}
              onClick={() => {
                const output = exportHookCommands(settings, target);
                change(output.count ? output.text : '');
                if (output.excluded.length)
                  setMessage(t('settings.hook_excluded', { value0: output.excluded.join(', ') }));
                else if (!output.count) setMessage(t('settings.hook_no_rules'));
              }}
            >
              {t('settings.hook_export_grouped')}
            </Button>
          </div>
          <Textarea
            aria-label={t('settings.hook_transfer')}
            rows={10}
            className="font-mono"
            value={text}
            onChange={(event) => change(event.target.value)}
            spellCheck={false}
          />
          {plan && (
            <>
              {plan.candidates.some((candidate) => candidate.duplicate) && (
                <label className="flex items-center justify-between gap-2 text-ui-body">
                  {t('settings.hook_include_duplicates')}
                  <Switch
                    label={t('settings.hook_include_duplicates')}
                    checked={duplicates}
                    onChange={setDuplicates}
                  />
                </label>
              )}
              {plan.candidates.map(({ rule, duplicate, approval }) => (
                <div key={rule.id} className="break-all text-ui-subhead text-ink-2">
                  {[
                    rule.name,
                    rule.event,
                    rule.format ?? 'native',
                    t('settings.hook_' + rule.scope),
                    duplicate && t('settings.hook_duplicate'),
                    approval && t('settings.hook_allow_approval'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              ))}
              {count > plan.remaining && <ErrorText>{t('settings.hook_bad_document')}</ErrorText>}
            </>
          )}
          {message && <ErrorText>{message}</ErrorText>}
          {error && <ErrorText>{errorMessage(error)}</ErrorText>}
        </div>
        <DialogFooter>
          <Button disabled={busy} variant="secondary" onClick={close}>
            {t('settings.cancel')}
          </Button>
          {!plan ? (
            <Button variant="accent" disabled={busy || !text.trim()} onClick={inspect}>
              {t('settings.hook_inspect')}
            </Button>
          ) : (
            <Button
              variant="accent"
              disabled={busy || !count || count > plan.remaining || !!plan.diagnostics.length}
              onClick={() => importRules(importedRules(plan, duplicates))}
            >
              {t('settings.hook_import')} · {count}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
