import { t as i18nT } from '../../../../core/protocol/i18n';
import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../../../../core/protocol/contract';
import { Card } from '../../../../ui/Card';
import { cn } from '../../../../ui/cn';
import { ConfirmDialog } from '../../../../ui/Dialog';
import { IconButton } from '../../../../ui/IconButton';
import { showToast } from '../../../../ui/Toast';
import type { PermissionDecision, PermissionRequest } from '../../contract';
import { chatClient } from '../client';
import { ChatMarkdown } from '../thread/Markdown';

const optionRow =
  'flex min-h-control-sm w-full min-w-0 items-center gap-2.5 rounded-control px-2 text-left text-ui-body transition-colors duration-fast';
const visible = (value: string) =>
  value.replace(/\p{Cf}/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);

export function ChatPermissionRequest({
  floating = false,
  request,
  sessionId,
}: {
  floating?: boolean;
  request: PermissionRequest;
  sessionId: string;
}) {
  const [note, setNote] = useState('');
  const [detailed, setDetailed] = useState(false);
  const client = useQueryClient();
  const decision = useMutation({
    mutationFn: async (choice: PermissionDecision) => {
      await chatClient.decidePermissionRequest({
        sessionId,
        id: request.id,
        decision: choice,
        ...(choice === 'deny' && note.trim() && { note: note.trim() }),
      });
    },
    onSuccess: (_, choice) => {
      if (choice !== 'deny' && choice !== 'once')
        void client.invalidateQueries({ queryKey: ['chat', 'permission-grants'] });
    },
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.submit_decision_failed'),
        description: errorMessage(cause),
      }),
  });
  const decide = (choice: PermissionDecision) => {
    if (!decision.isPending) decision.mutate(choice);
  };
  if (request.kind === 'full')
    return (
      <ConfirmDialog
        open
        onOpenChange={(open) => {
          if (!open) decide('deny');
        }}
        title={request.title}
        description={i18nT('chat.the_agent_will_obtain')}
        confirmLabel={i18nT('chat.enable_full_access')}
        acknowledgement={i18nT('chat.i_understand_the_risks')}
        onConfirm={() => decide('once')}
        busy={decision.isPending}
        destructive
      />
    );

  const grant = request.grant;
  const planning = request.kind === 'plan';
  const grantScope =
    grant?.scope === 'project' ? i18nT('chat.this_project') : i18nT('chat.this_session');
  const alwaysAllow = (scope: string, label: string) =>
    request.kind === 'command'
      ? i18nT('chat.permission_same_command', { value0: scope })
      : i18nT('chat.is_always_allowed_in', { value0: scope, value1: label });
  const options: { label: string; choice: PermissionDecision }[] = [
    {
      label: planning ? i18nT('chat.approve_plan') : i18nT('chat.allow_this_time'),
      choice: 'once',
    },
    ...(grant
      ? [
          ...(grant.scope === 'project'
            ? [
                {
                  label: alwaysAllow(i18nT('chat.this_session'), grant.label),
                  choice: 'session' as const,
                },
              ]
            : []),
          {
            label: alwaysAllow(grantScope, grant.label),
            choice: 'always' as const,
          },
          ...(grant.directoryLabel
            ? [
                {
                  label: i18nT('chat.is_always_allowed_in', {
                    value0: grantScope,
                    value1: grant.directoryLabel,
                  }),
                  choice: 'directory' as const,
                },
              ]
            : []),
        ]
      : []),
    {
      label: planning
        ? i18nT('chat.continue_planning')
        : note.trim()
          ? i18nT('chat.decline_and_tell_agent')
          : i18nT('chat.reject'),
      choice: 'deny',
    },
  ];

  const [primary, ...secondary] = request.fields;
  return (
    <Card asChild className={cn('p-4', floating && 'rounded-t-none')} variant="surface">
      <section
        aria-label={planning ? i18nT('chat.plan_review') : i18nT('chat.permission_approval')}
        className="grid max-h-permission-grants min-w-0 gap-2.5 overflow-y-auto overscroll-contain"
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.repeat ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey
          )
            return;
          const typing = event.target instanceof HTMLInputElement;
          if (event.key === 'Escape') {
            event.preventDefault();
            decide('deny');
            return;
          }
          const option = options[Number(event.key) - 1];
          if (!typing && option) {
            event.preventDefault();
            decide(option.choice);
            return;
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          const targets = [
            ...event.currentTarget.querySelectorAll<HTMLElement>('[data-option], input'),
          ];

          const index = targets.indexOf(event.target as HTMLElement);
          const next = targets[index + (event.key === 'ArrowDown' ? 1 : -1)];
          if (!next) return;
          event.preventDefault();
          next.focus();
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <h3 aria-live="polite" className="min-w-0 flex-1 truncate text-ui-headline text-ink">
            {request.title}
          </h3>
          {!planning && request.fields.length > 0 && (
            <IconButton
              autoFocus={Boolean(request.reason)}
              aria-controls={`${request.id}-fields`}
              aria-expanded={detailed}
              aria-label={
                detailed
                  ? i18nT('chat.collapse_request_content')
                  : i18nT('chat.expand_request_content')
              }
              className="-my-1 -mr-1"
              onClick={() => setDetailed(!detailed)}
              size="xs"
            >
              <ChevronDownIcon
                className={cn('transition-transform duration-fast', detailed && 'rotate-180')}
              />
            </IconButton>
          )}
        </div>
        {request.reason && (
          <p className="text-ui-callout wrap-anywhere text-ink-2">{visible(request.reason)}</p>
        )}
        {planning && primary ? (
          <Card
            aria-label={i18nT('chat.plan_content')}
            className="max-h-60 min-w-0 overflow-y-auto rounded-control shadow-hairline wrap-anywhere"
            role="region"
            tabIndex={0}
            variant="inset"
          >
            <ChatMarkdown animated={false}>{primary.value}</ChatMarkdown>
          </Card>
        ) : (
          primary && (
            <div className="grid min-w-0 gap-1" id={`${request.id}-fields`}>
              {detailed ? (
                <dl className="grid max-h-60 min-w-0 gap-1.5 overflow-y-auto">
                  {request.fields.map(({ label, value }, index) => (
                    <div key={`${label}:${index}`} className="grid min-w-0 gap-0.5">
                      <dt className="text-ui-subhead text-ink-2">{label}</dt>
                      <dd
                        className="font-mono text-ui-callout wrap-anywhere whitespace-pre-wrap text-ink"
                        dir="auto"
                      >
                        {visible(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <>
                  <p
                    className="max-h-32 overflow-y-auto font-mono text-ui-callout wrap-anywhere whitespace-pre-wrap text-ink"
                    dir="auto"
                    title={primary.label}
                  >
                    {visible(primary.value)}
                  </p>
                  {secondary.length > 0 && (
                    <p className="line-clamp-3 text-ui-callout wrap-anywhere text-ink-2">
                      {secondary.map(({ value }) => visible(value)).join(' · ')}
                    </p>
                  )}
                </>
              )}
            </div>
          )
        )}
        <div className="-mx-2 grid gap-0.5">
          {options.map(({ label, choice }, index) => (
            <button
              autoFocus={!request.reason && index === 0}
              className={cn(
                optionRow,
                'text-ink outline-hidden enabled:hover:bg-hover focus-visible:bg-selected disabled:opacity-50',
              )}
              data-option
              disabled={decision.isPending}
              key={choice}
              onClick={() => decide(choice)}
              type="button"
            >
              <span aria-hidden="true" className="w-2.5 shrink-0 text-ink-2 tabular-nums">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1 wrap-anywhere py-1">{visible(label)}</span>
            </button>
          ))}
          <input
            aria-label={
              planning
                ? i18nT('chat.opinions_on_plan_modifications')
                : i18nT('chat.instructions_to_tell_the')
            }
            className={cn(
              optionRow,
              'bg-transparent pl-7 text-ink outline-none placeholder:text-ink-2 hover:bg-hover focus:bg-selected disabled:opacity-50',
            )}
            disabled={decision.isPending}
            maxLength={2000}
            onChange={(event) => setNote(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (!event.nativeEvent.isComposing && event.key === 'Enter' && note.trim()) {
                event.preventDefault();
                decide('deny');
              }
            }}
            placeholder={
              planning ? i18nT('chat.tell_the_agent_how') : i18nT('chat.or_tell_the_agent')
            }
            value={note}
          />
        </div>
        <p className="text-ui-caption text-ink-2">
          {planning ? i18nT('chat.esc_to_continue_planning') : i18nT('chat.esc_reject')}
        </p>
      </section>
    </Card>
  );
}
