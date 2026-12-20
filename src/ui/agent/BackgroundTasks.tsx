'use client';
import { t as i18nT } from '../i18n';

import {
  CommandLineIcon as SquareTerminal,
  CpuChipIcon as Bot,
  RectangleStackIcon as Layers,
  StopIcon as Square,
  ArrowUpRightIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline';
import { Collapsible } from 'radix-ui';
import { useId } from 'react';
import { cn } from '../cn';
import { IconButton } from '../IconButton';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../Popover';
import { Shimmer } from '../Shimmer';
import { useNow } from '../use-now';
import { Tooltip, TooltipContent, TooltipTrigger } from '../Tooltip';
import { t } from '../i18n';

export type BackgroundTaskItem = {
  id: string;
  kind: 'bash' | 'subagent';
  label: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  exitCode?: number | null;
};

type BackgroundTaskActions = {
  onStop: (taskId: string) => void;
  onOpenSubagent: (taskId: string) => void;
  formatElapsed: (ms: number) => string;
};

export function BackgroundTasks({
  tasks,
  onClearFinished,
  ...actions
}: {
  tasks: BackgroundTaskItem[];
  onClearFinished: (kind: BackgroundTaskItem['kind']) => void;
} & BackgroundTaskActions) {
  const shimmerId = useId();
  if (tasks.length === 0) return null;
  const running = tasks.filter((task) => task.status === 'running');
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton
          aria-label={t('ui.background_tasks_and_subagents_2', {
            running: running.length,
            total: tasks.length,
          })}
          className={cn(
            'aria-expanded:bg-selected aria-expanded:text-ink',
            running.length > 0 && 'w-auto gap-1.5 px-2',
          )}
          title={t('ui.background_tasks_and_subagents')}
        >
          {running.length > 0 && (
            <>
              <Shimmer className="whitespace-nowrap text-ui-subhead tabular-nums">
                {t('ui.background_tasks_2', { count: running.length })}
              </Shimmer>
              <svg aria-hidden="true" className="absolute size-0!" focusable="false">
                <defs>
                  <linearGradient id={shimmerId} x1="-150%" x2="50%">
                    <stop offset="35%" stopColor="var(--ink-3)" />
                    <stop offset="50%" stopColor="var(--ink)" />
                    <stop offset="65%" stopColor="var(--ink-3)" />
                    <animate
                      attributeName="x1"
                      from="-150%"
                      to="50%"
                      dur="1.8s"
                      repeatCount="indefinite"
                    />
                    <animate
                      attributeName="x2"
                      from="50%"
                      to="250%"
                      dur="1.8s"
                      repeatCount="indefinite"
                    />
                  </linearGradient>
                </defs>
              </svg>
            </>
          )}
          <Layers
            aria-hidden="true"
            className={cn(running.length > 0 && 'motion-safe:stroke-(--task-icon-stroke)')}
            style={
              running.length > 0
                ? ({ '--task-icon-stroke': `url(#${shimmerId})` } as React.CSSProperties)
                : undefined
            }
          />
        </IconButton>
      </PopoverTrigger>
      <PopoverAnchor aria-hidden="true" className="pointer-events-none absolute inset-x-3 top-12" />
      <PopoverContent
        align="end"
        aria-label={t('ui.background_tasks_and_subagents')}
        avoidCollisions={false}
        collisionPadding={12}
        className="flex max-h-[min(var(--spacing-task-panel),var(--radix-popover-content-available-height))] w-72 max-w-(--radix-popover-trigger-width) animate-none flex-col overflow-hidden not-in-data-wallpaper:bg-surface! p-2 shadow-raised! backdrop-blur-none motion-safe:data-[state=closed]:animate-slide-out-right motion-safe:data-[state=open]:animate-slide-in-right"
        side="bottom"
        sideOffset={0}
      >
        <div
          data-slot="background-tasks-scroll-content"
          className="grid min-h-0 grid-cols-1 gap-2 overflow-x-hidden overflow-y-auto overscroll-contain"
        >
          {(
            [
              { kind: 'subagent', title: i18nT('ui.subagents') },
              { kind: 'bash', title: i18nT('ui.background_tasks') },
            ] as const
          ).map(({ kind, title }) => {
            const titleText = t(title);
            const items = running.filter((task) => task.kind === kind);
            const finished = tasks.filter(
              (task) => task.kind === kind && task.status !== 'running',
            );
            if (items.length === 0 && finished.length === 0) return null;
            return (
              <section aria-label={titleText} className="min-w-0" key={kind}>
                <div className="flex min-h-control-xs items-center justify-between gap-3 px-2 py-1">
                  <h2 className="text-ui-subhead text-ink-2">{titleText}</h2>
                  <span className="shrink-0 text-ui-subhead text-ink-2">
                    {t('ui.running', { count: items.length })}
                  </span>
                </div>
                {items.length > 0 && <BackgroundTaskList tasks={items} {...actions} />}
                {finished.length > 0 && (
                  <Collapsible.Root>
                    <div className="flex min-h-control-xs items-center gap-3 px-2 py-1">
                      <Collapsible.Trigger asChild>
                        <button
                          className="group flex min-w-0 flex-1 items-center gap-1 text-left text-ui-subhead text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink"
                          type="button"
                        >
                          {t('ui.finished', { count: finished.length })}
                          <ChevronRightIcon
                            aria-hidden="true"
                            className="size-3 shrink-0 group-data-[state=open]:rotate-90"
                          />
                        </button>
                      </Collapsible.Trigger>
                      <button
                        className="shrink-0 text-ui-subhead text-ink-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink"
                        onClick={() => onClearFinished(kind)}
                        type="button"
                      >
                        {t('ui.clear')}
                      </button>
                    </div>
                    <Collapsible.Content>
                      <BackgroundTaskList tasks={finished} {...actions} />
                    </Collapsible.Content>
                  </Collapsible.Root>
                )}
              </section>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function observeTaskTitle(node: HTMLSpanElement) {
  const text = node.firstElementChild as HTMLSpanElement;
  const update = () => {
    const overflow = Math.max(0, text.scrollWidth - node.clientWidth);
    node.toggleAttribute('data-overflow', overflow > 0);
    node.style.setProperty('--task-title-overflow', `${overflow}px`);
  };
  update();
  const observer = new ResizeObserver(update);
  observer.observe(node);
  observer.observe(text);
  return () => observer.disconnect();
}

function BackgroundTaskList({
  tasks,
  onStop,
  onOpenSubagent,
  formatElapsed,
}: { tasks: BackgroundTaskItem[] } & BackgroundTaskActions) {
  const now = useNow(
    1000,
    tasks.some((task) => task.status === 'running'),
  );
  return (
    <ul className="grid grid-cols-1">
      {tasks.map((task) => {
        const Icon = task.kind === 'bash' ? SquareTerminal : Bot;
        const running = task.status === 'running';
        const status = t(
          {
            running: i18nT('ui.running_2'),
            completed: i18nT('ui.completed'),
            failed: i18nT('ui.failed'),
            stopped: i18nT('ui.stopped'),
          }[task.status],
        );
        const exitStatus = `${status}${task.kind === 'bash' && task.exitCode != null ? ` · ${t('ui.exit_code', { code: task.exitCode })}` : ''}`;
        const duration =
          task.durationMs !== undefined || task.startedAt !== undefined
            ? formatElapsed(task.durationMs ?? (task.finishedAt ?? now) - task.startedAt!)
            : '—';
        const elapsed = (task.durationMs !== undefined || task.startedAt !== undefined) && (
          <span className="shrink-0 text-ui-caption tabular-nums text-ink-2">{duration}</span>
        );

        const label = (
          <>
            <Icon
              aria-hidden="true"
              className={cn(
                'size-4 shrink-0',
                running && 'text-ink-2',
                task.status === 'completed' && 'text-success',
                task.status === 'failed' && 'text-danger',
                task.status === 'stopped' && 'text-warning',
              )}
            />
            <span className={cn('min-w-0 flex-1', running ? 'grid' : 'overflow-hidden')}>
              <span
                key={task.label}
                className={cn(
                  'task-title block text-ui-callout text-ink',
                  task.kind === 'bash' && 'font-mono',
                )}
                ref={observeTaskTitle}
              >
                <span>{task.label}</span>
              </span>
              {running ? (
                <span className="flex items-center gap-2 text-ui-caption text-ink-2">
                  {status}
                  {elapsed}
                </span>
              ) : (
                <span className="sr-only">{exitStatus}</span>
              )}
            </span>
            {!running && elapsed}
            {running && task.kind === 'subagent' && (
              <ArrowUpRightIcon className="size-4 shrink-0 text-ink-2" />
            )}
          </>
        );

        return (
          <li
            className={cn(
              'flex min-w-0 items-center gap-1 rounded-control pr-1 transition-colors duration-fast hover:bg-hover focus-within:bg-hover',
              running ? 'min-h-row-regular' : 'min-h-control-xs',
            )}
            key={task.id}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                {task.kind === 'subagent' ? (
                  <button
                    className={cn(
                      'flex min-w-0 flex-1 items-center gap-2 rounded-control px-2 py-1 text-left',
                      running ? 'min-h-row-regular' : 'min-h-control-xs',
                    )}
                    onClick={() => onOpenSubagent(task.id)}
                    type="button"
                  >
                    {label}
                  </button>
                ) : (
                  <div
                    className={cn(
                      'flex min-w-0 flex-1 items-center gap-2 px-2 py-1',
                      running ? 'min-h-row-regular' : 'min-h-control-xs',
                    )}
                  >
                    {label}
                  </div>
                )}
              </TooltipTrigger>
              <TooltipContent
                side="left"
                align="start"
                className="w-48 max-w-(--radix-tooltip-content-available-width) px-3 py-2"
              >
                <div className="grid gap-1">
                  <span className="font-mono">{task.kind === 'bash' ? 'bash' : 'task'}</span>
                  <span>{t('ui.text', { status, duration })}</span>
                  {task.kind === 'bash' && (
                    <span className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          running && 'bg-ink-2',
                          task.status === 'completed' && 'bg-success',
                          task.status === 'failed' && 'bg-danger',
                          task.status === 'stopped' && 'bg-warning',
                        )}
                      />
                      Exit Code: {task.exitCode ?? '—'}
                    </span>
                  )}
                </div>
              </TooltipContent>
            </Tooltip>
            {task.status === 'running' && (
              <IconButton
                aria-label={t('ui.stop_2', { label: task.label })}
                onClick={() => onStop(task.id)}
                title={t('ui.stop')}
              >
                <Square />
              </IconButton>
            )}
          </li>
        );
      })}
    </ul>
  );
}
