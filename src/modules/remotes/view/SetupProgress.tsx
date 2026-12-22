import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { CheckIcon as Check, XMarkIcon as X } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { DownloadProgressRow } from '../../../ui/DownloadProgress';
import { formatBytes } from '../../../ui/format-bytes';
import { cn } from '../../../ui/cn';
import { Collapse, CollapseChevron } from '../../../ui/Collapse';
import type { RemoteSetupProgress, RemoteSetupStep } from '../contract';
import { Spinner } from '../../../ui/Spinner';

const stepLabels: Record<RemoteSetupStep, string> = {
  probe: 'remotes.detection',
  verify: 'remotes.verification',
  upload: 'remotes.upload',
  start: 'remotes.start',
  tunnel: 'remotes.tunnel',
  handshake: 'remotes.handshake',
  ready: 'remotes.ready',
};

const visibleSteps: RemoteSetupStep[] = [
  'probe',
  'verify',
  'upload',
  'start',
  'tunnel',
  'handshake',
];

function failureTitle(step: RemoteSetupStep | undefined): string {
  switch (step) {
    case 'probe':
      return i18nT('remotes.unable_to_ssh_to');
    case 'verify':
    case 'upload':
      return i18nT('remotes.unable_to_put_helper');
    case 'start':
      return i18nT('remotes.unable_to_start_helper');
    case 'tunnel':
    case 'handshake':
      return i18nT('remotes.unable_to_establish_channel');
    default:
      return i18nT('remotes.connection_failed');
  }
}

const stickToBottom = (anchor: HTMLElement | null) => {
  if (anchor?.parentElement) anchor.parentElement.scrollTop = anchor.parentElement.scrollHeight;
};

export function SetupProgress({
  log,
  running,
  failure,
  onRetry,
  onEdit,
}: {
  log: RemoteSetupProgress[];
  running: boolean;
  failure: string | null;
  onRetry: () => void;
  onEdit?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const failedLine = log.findLast((line) => line.ok === false);
  const gitEndpoint =
    failedLine?.step === 'probe' &&
    failedLine.detail?.includes('You appear to be using ssh to clone a git:// URL');
  const failureSummary = gitEndpoint ? i18nT('remotes.git_endpoint_hint') : failure;
  const loggedFailure = failure && failedLine?.detail?.trim() === failure.trim();
  const upload = log.findLast((line) => line.step === 'upload');
  const lines = log.filter((line) => !(line.step === 'upload' && line.bytes && !line.detail));
  const steps = visibleSteps.filter((step) => step !== 'upload' || upload);
  const last = log.at(-1);
  const current =
    last?.step === 'ready' ? steps.length : last ? steps.indexOf(last.step) + (last.ok ? 1 : 0) : 0;
  const active = failure
    ? (failedLine?.step ?? steps[current])
    : running
      ? steps[current]
      : undefined;

  return (
    <Card className="min-h-0 min-w-0 overflow-y-auto">
      <div className="grid grid-cols-1 gap-1.5 px-3 py-2">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <ol className="flex min-w-0 items-center gap-3 overflow-x-auto whitespace-nowrap text-ui-callout text-ink-2">
            {steps.map((step, index) => {
              const selected = step === active;
              return (
                <li
                  key={step}
                  aria-current={selected ? 'step' : undefined}
                  className={cn('flex shrink-0 items-center gap-1', selected && 'text-ink')}
                >
                  {selected && failure ? (
                    <X aria-hidden="true" className="size-3 text-danger" />
                  ) : selected && running ? (
                    <Spinner size="xs" className="text-ink-2" />
                  ) : index < current ? (
                    <Check aria-hidden="true" className="size-3 text-success" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="mx-0.5 size-1.5 rounded-full bg-line-strong"
                    />
                  )}
                  {i18nT(stepLabels[step])}
                </li>
              );
            })}
          </ol>
          <button
            type="button"
            aria-expanded={expanded}
            className="flex shrink-0 items-center gap-1 rounded-control px-1 py-0.5 text-ui-callout text-ink-2 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ink-2"
            onClick={() => setExpanded(!expanded)}
          >
            {i18nT('remotes.detailed_log')}
            <CollapseChevron className="size-3" open={expanded} />
          </button>
        </div>
        {active === 'upload' && !failure && upload?.bytes && (
          <DownloadProgressRow
            label={i18nT('remotes.upload_helper')}
            received={upload.bytes.sent}
            total={upload.bytes.total}
            barClassName="flex-1"
          />
        )}
        {failure && (
          <div className="grid gap-2 border-t border-line pt-2">
            <div
              role="alert"
              className="grid max-h-24 gap-1 overflow-y-auto text-ui-callout wrap-anywhere text-ink-2"
            >
              <p>
                {gitEndpoint
                  ? i18nT('remotes.probe_command_rejected')
                  : failureTitle(failedLine?.step)}
              </p>
              {(gitEndpoint || !expanded || !loggedFailure) && <p>{failureSummary}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={onRetry} size="sm" variant="secondary">
                {i18nT('remotes.retry')}
              </Button>
              {onEdit && (
                <Button onClick={onEdit} size="sm" variant="ghost">
                  {i18nT('remotes.edit_connection')}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      <Collapse open={expanded}>
        <div
          className="grid max-h-36 grid-cols-1 content-start gap-1 overflow-y-auto border-t border-line bg-inset px-4 py-3 font-mono text-ui-subhead font-normal"
          role="log"
        >
          {lines.length === 0 ? (
            <p className="text-ink-2">{i18nT('remotes.waiting_for_server_response')}</p>
          ) : (
            lines.map((line, index) => (
              <p className="flex min-w-0 gap-2" key={`${index}-${line.step}`}>
                <span className="w-24 shrink-0 truncate text-ink-2">
                  {i18nT(stepLabels[line.step])}
                </span>
                <span className="min-w-0 wrap-anywhere text-ink-2">
                  {line.ok === false ? (
                    <X className="mr-1 inline size-3.5 text-danger" />
                  ) : line.ok ? (
                    <Check className="mr-1 inline size-3.5 text-success" />
                  ) : null}
                  {line.detail}
                  {line.bytes && line.detail ? ` · ${formatBytes(line.bytes.total)}` : ''}
                </span>
              </p>
            ))
          )}
          <span aria-hidden="true" className="h-0" key={lines.length} ref={stickToBottom} />
        </div>
      </Collapse>
    </Card>
  );
}
