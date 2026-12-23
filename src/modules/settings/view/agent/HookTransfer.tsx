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
import { duplicateProjectNames, type HookScopeProps } from './HookScopePicker';
import { Field } from '../../../../ui/Field';
import { Switch } from '../../../../ui/Switch';
import { Textarea } from '../../../../ui/Textarea';
import { ErrorText } from '../../../../ui/Alert';

export interface HookTransferProps extends HookScopeProps {
  settings: HookSettings;
  busy: boolean;
  error: Error | null;
  importRules: (rules: HookRule[], onSuccess: () => void) => void;
}

interface TransferPageProps extends HookTransferProps {
  mode: 'import' | 'export';
  file?: { text: string; revision: string };
  loading: boolean;
  fileError: Error | null;
  back: () => void;
}

export function HookTransfer(props: TransferPageProps) {
  const { mode, scope, projectId, projects, changeScope, busy } = props;
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);
  const importing = mode === 'import';
  const needsProject = importing && !all && scope === 'project' && !projectId;
  const scopeLabel = t(importing ? 'settings.hook_import_to' : 'settings.hook_export_from');
  const duplicates = duplicateProjectNames(projects);
  const selectedScope = all
    ? 'all'
    : scope !== 'project'
      ? scope
      : projectId
        ? 'project:' + projectId
        : importing
          ? ''
          : 'projects';
  return (
    <>
      <Field className="mt-3 min-w-0 shrink-0 px-1" label={scopeLabel}>
        <Select
          disabled={busy}
          value={selectedScope}
          onValueChange={(value) => {
            setAll(value === 'all');
            if (value === 'global' || value === 'chat') changeScope(value);
            else if (value === 'projects') changeScope('project');
            else if (value.startsWith('project:'))
              changeScope('project', value.slice('project:'.length));
          }}
        >
          <SelectTrigger className="w-full" aria-label={scopeLabel}>
            <SelectValue placeholder={t('settings.hook_pick_project')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="global">{t('settings.hook_global')}</SelectItem>
            <SelectItem value="chat">{t('settings.hook_chat')}</SelectItem>
            {!importing && (
              <SelectItem value="projects">{t('settings.hook_all_projects')}</SelectItem>
            )}
            {Array.from(projects.values(), (project) => (
              <SelectItem key={project.id} value={'project:' + project.id} title={project.path}>
                {t('settings.hook_project')} · {project.name}
                {duplicates.has(project.name) && project.path && ' · ' + project.path}
              </SelectItem>
            ))}
            <SelectItem value="all">
              {t(importing ? 'settings.hook_original_scope' : 'settings.hook_all_scopes')}
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <TransferContent
        key={all ? 'all' : scope + ':' + (projectId ?? '') + ':' + (props.file?.revision ?? '')}
        {...props}
        all={all}
        text={text}
        setText={setText}
        needsProject={needsProject}
      />
    </>
  );
}

function TransferContent({
  settings,
  scope,
  projectId,
  projects,
  busy,
  error,
  importRules,
  file,
  loading,
  fileError,
  mode,
  back,
  all,
  text,
  setText,
  needsProject,
}: TransferPageProps & {
  all: boolean;
  text: string;
  setText: (value: string) => void;
  needsProject: boolean;
}) {
  const target = { scope, projectId };
  const [fileRules] = useState(() =>
    !all && file
      ? planHookImport(file.text, {
          windows: window.nisyro?.platform === 'win32',
          target,
        }).candidates.map((item) => item.rule)
      : [],
  );
  const pending = !all && loading;
  const readError = !all && fileError;
  const [format, setFormat] = useState<HookFormat>('native');
  const [duplicates, setDuplicates] = useState(false);
  const [plan, setPlan] = useState<HookImportPlan>();
  const [message, setMessage] = useState('');
  const [output, setOutput] = useState<'rules' | 'commands'>('rules');
  const [copied, setCopied] = useState(false);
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
        target: all ? 'original' : target,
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
        errorMessage(error) === 'HOOK_SCOPE_REQUIRED'
          ? t('settings.hook_scope_required')
          : errorMessage(error),
      );
    }
  }
  if (mode === 'export') {
    const selected = all ? settings : scopedHookSettings(settings, target, fileRules);
    const grouped = output === 'commands' ? exportHookCommands(selected, target) : null;
    const rulesCount = grouped?.count ?? selected.rules.length;
    const limit = !grouped && rulesCount > 128;
    const json = grouped?.text ?? JSON.stringify(selected, null, 2);
    const canChooseFormat = !all && (scope !== 'project' || !!projectId);
    const hint = grouped
      ? 'settings.hook_commands_hint'
      : all
        ? 'settings.hook_backup_hint'
        : scope === 'project' && !projectId
          ? 'settings.hook_projects_hint'
          : 'settings.hook_rules_hint';
    return (
      <>
        <div className="mt-3 grid min-h-0 gap-3 overflow-y-auto p-1">
          {canChooseFormat && (
            <Field className="min-w-0" label={t('settings.hook_export_format')}>
              <Select
                value={output}
                onValueChange={(next) => {
                  if (next !== 'rules' && next !== 'commands') return;
                  setOutput(next);
                  setMessage('');
                  setCopied(false);
                }}
              >
                <SelectTrigger className="w-full" aria-label={t('settings.hook_export_format')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="rules">{t('settings.hook_export_rules')}</SelectItem>
                  <SelectItem value="commands">{t('settings.hook_export_grouped')}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          <p className="text-ui-subhead text-ink-2">{t(hint)}</p>
          {pending ? (
            <p>{t('settings.hook_loading')}</p>
          ) : readError ? (
            <ErrorText>{errorMessage(readError)}</ErrorText>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-ui-body">
                <span>{t('settings.hook_export_count', { value0: rulesCount })}</span>
                {!!fileRules.length && !grouped && (
                  <span className="text-ui-subhead text-ink-2">
                    {t('settings.hook_file_count', { value0: fileRules.length })}
                  </span>
                )}
              </div>
              {grouped && grouped.excluded.length > 0 && (
                <p className="break-words text-ui-subhead text-ink-2">
                  {t('settings.hook_excluded', { value0: grouped.excluded.join(', ') })}
                </p>
              )}
              {limit ? (
                <ErrorText>{t('settings.hook_export_limit')}</ErrorText>
              ) : (
                rulesCount > 0 && (
                  <details>
                    <summary className="cursor-pointer text-ui-callout text-ink-2">
                      {t('settings.hook_preview_json')}
                    </summary>
                    <Textarea
                      readOnly
                      rows={8}
                      className="mt-2 font-mono"
                      aria-label={t('settings.export')}
                      value={json}
                      spellCheck={false}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                  </details>
                )
              )}
            </>
          )}
          {message && <ErrorText>{message}</ErrorText>}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={back}>
            {t('ui.back')}
          </Button>
          <Button
            variant="accent"
            disabled={pending || !!readError || limit || !rulesCount}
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
            {copied ? t('settings.hook_copied') : t('settings.hook_copy_rules')}
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <div className="mt-3 grid min-h-0 gap-3 overflow-y-auto p-1">
        <p className="text-ui-subhead text-ink-2">
          {t(all ? 'settings.hook_restore_hint' : 'settings.hook_transfer_hint')}
        </p>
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
              <SelectTrigger className="w-full" aria-label={t('settings.hook_format')}>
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
        {readError && <ErrorText>{errorMessage(readError)}</ErrorText>}
        {error && <ErrorText>{errorMessage(error)}</ErrorText>}
      </div>
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={back}>
          {t('ui.back')}
        </Button>
        {!plan ? (
          <Button
            variant="accent"
            disabled={busy || pending || !!readError || needsProject || !text.trim()}
            onClick={inspect}
          >
            {pending ? t('settings.hook_loading') : t('settings.hook_inspect')}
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
