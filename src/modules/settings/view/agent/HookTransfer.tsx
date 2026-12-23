import { useState } from 'react';
import { t } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  exportHookCommands,
  importedRules,
  planHookImport,
  scopedHookSettings,
  type HookImportPlan,
} from '../../../../core/protocol/hook-transfer';
import {
  hookFormats,
  type HookFormat,
  type HookRule,
  type HookSettings,
} from '../../../../core/protocol/hook-preferences';
import { DialogFooter } from '../../../../ui/Dialog';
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

export interface HookTransferProps {
  settings: HookSettings;
  scope: HookRule['scope'];
  projectId?: string;
  projects: ReadonlyMap<string, { name: string }>;
  busy: boolean;
  error: Error | null;
  importRules: (rules: HookRule[], onSuccess: () => void) => void;
}

export function HookTransfer({
  settings,
  scope,
  projectId,
  projects,
  busy,
  error,
  importRules,
  fileRules,
  mode,
  back,
}: HookTransferProps & {
  mode: 'import' | 'export';
  fileRules: HookRule[];
  back: () => void;
}) {
  const [text, setText] = useState('');
  const [format, setFormat] = useState<HookFormat>('native');
  const [duplicates, setDuplicates] = useState(false);
  const [plan, setPlan] = useState<HookImportPlan>();
  const [message, setMessage] = useState('');
  const [output, setOutput] = useState('scope');
  const [copied, setCopied] = useState(false);
  const target = { scope, projectId };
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
        fileRules,
      });
      setPlan(next);
      setMessage(
        next.diagnostics.join('\n') ||
          (!next.candidates.length ? t('settings.hook_bad_document') : ''),
      );
    } catch (error) {
      setMessage(
        errorMessage(error) === 'HOOK_PROJECT_UNAVAILABLE'
          ? t('settings.hook_project_required')
          : errorMessage(error),
      );
    }
  }
  if (mode === 'export') {
    const scoped = scopedHookSettings(settings, target, fileRules);
    const grouped = output === 'commands' ? exportHookCommands(scoped, target) : null;
    const selected = output === 'all' ? settings : scoped;
    const limit = !grouped && selected.rules.length > 128;
    const json = grouped?.text ?? JSON.stringify(selected, null, 2);
    return (
      <>
        <div className="mt-3 grid min-h-0 gap-3 overflow-y-auto p-1">
          <Select
            value={output}
            onValueChange={(value) => {
              setOutput(value);
              setMessage('');
              setCopied(false);
            }}
          >
            <SelectTrigger aria-label={t('settings.export')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="scope">{t('settings.hook_export_scope')}</SelectItem>
              <SelectItem value="all">{t('settings.hook_export')}</SelectItem>
              {(scope === 'global' || projectId) && (
                <SelectItem value="commands">{t('settings.hook_export_grouped')}</SelectItem>
              )}
            </SelectContent>
          </Select>
          <Textarea
            readOnly
            rows={10}
            className="font-mono"
            aria-label={t('settings.export')}
            value={json}
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
          />
          {grouped && grouped.excluded.length > 0 && (
            <p className="text-ui-subhead text-ink-2">
              {t('settings.hook_excluded', { value0: grouped.excluded.join(', ') })}
            </p>
          )}
          {limit && <ErrorText>{t('settings.hook_bad_document')}</ErrorText>}
          {message && <ErrorText>{message}</ErrorText>}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={back}>
            {t('ui.back')}
          </Button>
          <Button
            variant="accent"
            disabled={limit || (grouped ? !grouped.count : !selected.rules.length)}
            onClick={() => {
              void navigator.clipboard.writeText(json).then(
                () => {
                  setCopied(true);
                  setMessage('');
                },
                (error: unknown) => {
                  setCopied(false);
                  setMessage(errorMessage(error));
                },
              );
            }}
          >
            {copied ? t('settings.hook_copied') : t('ui.copy')}
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <div className="mt-3 grid min-h-0 gap-3 overflow-y-auto p-1">
        <Textarea
          aria-label={t('settings.hook_import')}
          rows={plan ? 4 : 9}
          className="font-mono"
          placeholder={t('settings.hook_paste')}
          value={text}
          disabled={busy}
          onChange={(event) => change(event.target.value)}
          spellCheck={false}
        />
        <details>
          <summary className="cursor-pointer text-ui-callout text-ink-2">
            {t('settings.hook_format')} · {t('settings.hook_' + format)}
          </summary>
          <div className="pt-2">
            {' '}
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
          </div>
        </details>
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
                  (rule.projectId && projects.get(rule.projectId)?.name) ||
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
        <Button variant="secondary" disabled={busy} onClick={back}>
          {t('ui.back')}
        </Button>
        {!plan ? (
          <Button variant="accent" disabled={busy || !text.trim()} onClick={inspect}>
            {t('settings.hook_inspect')}
          </Button>
        ) : (
          <Button
            variant="accent"
            disabled={busy || !count || count > plan.remaining || !!plan.diagnostics.length}
            onClick={() => importRules(importedRules(plan, duplicates), back)}
          >
            {t('settings.hook_import')} · {count}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
