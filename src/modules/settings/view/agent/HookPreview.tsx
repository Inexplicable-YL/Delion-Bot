import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { HookRule } from '../../../../core/protocol/hook-preferences';
import { t } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { Input } from '../../../../ui/Input';
import { Textarea } from '../../../../ui/Textarea';
import { Field } from '../../../../ui/Field';
import { ErrorText } from '../../../../ui/Alert';
import { settingsClient } from '../client';

const initial = { target: '', input: '', response: '', stdout: '', stderr: '', code: 0 };
export function HookPreview({ rule, valid }: { rule: HookRule; valid: boolean }) {
  const [sample, setSample] = useState(initial);
  const change = (part: Partial<typeof sample>) => setSample({ ...sample, ...part });
  const command = rule.action === 'command';
  const post = rule.event === 'PostToolUse' || rule.event === 'PostToolUseFailure';
  const preview = useMutation({
    mutationFn: ({ rule, sample }: { rule: HookRule; sample: typeof initial }) =>
      settingsClient.previewHook({
        rule,
        target: sample.target,
        input: sample.input,
        response: sample.response,
        ...(rule.action === 'command' &&
          (sample.stdout || sample.stderr || sample.code !== 0) && {
            output: { stdout: sample.stdout, stderr: sample.stderr, code: sample.code },
          }),
      }),
    gcTime: 0,
  });
  const current = preview.variables?.rule === rule && preview.variables.sample === sample;
  const result = current ? preview.data : undefined;
  return (
    <details className="text-ui-body">
      <summary className="cursor-pointer">{t('settings.hook_preview')}</summary>
      <div className="grid gap-2 pt-3">
        <p className="text-ui-subhead text-ink-2">{t('settings.hook_preview_hint')}</p>
        <Input
          aria-label={t('settings.hook_target')}
          placeholder={t('settings.hook_target')}
          value={sample.target}
          onChange={(event) => change({ target: event.target.value })}
        />
        <Textarea
          aria-label={t('settings.hook_sample')}
          placeholder={t('settings.hook_sample')}
          rows={2}
          value={sample.input}
          onChange={(event) => change({ input: event.target.value })}
        />
        {post && (
          <Textarea
            aria-label={t('settings.hook_tool_response')}
            placeholder={t('settings.hook_tool_response')}
            rows={2}
            value={sample.response}
            onChange={(event) => change({ response: event.target.value })}
          />
        )}
        {command && (
          <details>
            <summary className="cursor-pointer">{t('settings.hook_simulated_output')}</summary>
            <div className="grid gap-2 pt-2">
              <Textarea
                aria-label="stdout"
                placeholder="stdout"
                rows={2}
                value={sample.stdout}
                onChange={(event) => change({ stdout: event.target.value })}
              />
              <Textarea
                aria-label="stderr"
                placeholder="stderr"
                rows={2}
                value={sample.stderr}
                onChange={(event) => change({ stderr: event.target.value })}
              />
              <Field label={t('settings.hook_exit_code')}>
                <Input
                  type="number"
                  min={0}
                  max={255}
                  value={sample.code}
                  onChange={(event) => change({ code: Number(event.target.value) })}
                />
              </Field>
            </div>
          </details>
        )}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!valid || preview.isPending}
            onClick={() => preview.mutate({ rule, sample })}
          >
            {t('settings.hook_inspect')}
          </Button>
          {result && (
            <output>
              {t(result.match.matched ? 'settings.hook_match' : 'settings.hook_miss')}
            </output>
          )}
        </div>
        {current && preview.error && <ErrorText>{errorMessage(preview.error)}</ErrorText>}
        {result && (
          <>
            {result.diagnostics.length > 0 && (
              <ErrorText>{result.diagnostics.join('\n')}</ErrorText>
            )}
            {result.match.matched && !result.match.approvable && rule.allowApproval && (
              <p>{t('settings.hook_partial_match')}</p>
            )}
            <ol className="grid gap-1 break-all text-ui-subhead">
              {result.rules.map((step, index) => (
                <li key={index} className={step.draft ? 'text-ink' : 'text-ink-2'}>
                  {index + 1}. {step.name} · {step.source} · {t('settings.hook_step_' + step.state)}
                </li>
              ))}
            </ol>
            {result.invocation && (
              <code className="break-all text-ui-subhead text-ink-2">
                {[result.invocation.path, ...(result.invocation.arguments ?? [])]
                  .map((arg) => JSON.stringify(arg))
                  .join(' ')}
              </code>
            )}
            {result.verdict && (
              <Textarea
                aria-label={t('settings.hook_decision')}
                readOnly
                rows={4}
                value={result.verdict}
              />
            )}
            <details>
              <summary className="cursor-pointer">
                stdin · {result.inputBytes} B · {result.budget} ms
              </summary>
              <Textarea aria-label="stdin" readOnly rows={7} value={result.stdin} />
            </details>
          </>
        )}
      </div>
    </details>
  );
}
