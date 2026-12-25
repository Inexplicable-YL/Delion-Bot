'use client';

import type { ReactNode } from 'react';
import { ProgressRing } from '../ProgressRing';
import { Tooltip, TooltipContent, TooltipTrigger } from '../Tooltip';
import { t } from '../i18n';

export type ContextIndicatorUsage = {
  tokens: number | null;
  estimated?: boolean;
  contextWindow: number;
  percent: number | null;
  ttftMs?: number;
  tokensPerSecond?: number;
};

function formatTokens(tokens: number): string {
  return tokens < 1000 ? '0K' : `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}K`;
}

function usageTone(percent: number | null): 'ink' | 'orange' | 'red' {
  if (percent === null) return 'ink';
  if (percent >= 90) return 'red';
  if (percent >= 70) return 'orange';
  return 'ink';
}

export function ContextIndicator({
  usage,
  cacheHitRate,
  actionTitle,
  disabled,
  renderButton,
}: {
  usage: ContextIndicatorUsage;
  cacheHitRate: string;
  actionTitle?: string;
  disabled: boolean;
  renderButton: (ring: ReactNode) => ReactNode;
}) {
  const tone = usageTone(usage.percent);
  const color =
    tone === 'red' ? 'var(--danger)' : tone === 'orange' ? 'var(--warning)' : 'var(--ink-2)';
  const metrics = [{ label: t('ui.cache_hit_rate'), value: cacheHitRate }];
  const { ttftMs } = usage;
  if (ttftMs !== undefined) {
    const value = ttftMs < 1000 ? `${ttftMs} ms` : `${(ttftMs / 1000).toFixed(2)} s`;
    metrics.push({ label: 'TTFT', value });
  }
  if (usage.tokensPerSecond !== undefined)
    metrics.push({
      label: t('ui.generation_speed'),
      value: `${usage.tokensPerSecond.toFixed(1)} token/s`,
    });
  const button = renderButton(
    <ProgressRing
      color={tone === 'ink' ? 'currentColor' : color}
      progress={(usage.percent ?? 0) / 100}
    />,
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? (
          <span
            aria-label={t('ui.context_usage')}
            className="inline-flex shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink"
            role="group"
            tabIndex={0}
          >
            {button}
          </span>
        ) : (
          button
        )}
      </TooltipTrigger>
      <TooltipContent
        align="center"
        className="w-60 max-w-(--radix-tooltip-content-available-width) px-3 py-2.5"
        collisionPadding={12}
        side="top"
      >
        {actionTitle && <div className="mb-2 text-ui-headline text-ink">{actionTitle}</div>}
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-ui-headline text-ink">{t('ui.context')}</span>
          <span className="text-ui-subhead tabular-nums text-ink-2">
            {usage.tokens === null
              ? '—'
              : `${usage.estimated ? `${t('ui.about')} ` : ''}${formatTokens(usage.tokens)}`}{' '}
            / {formatTokens(usage.contextWindow)}
            {usage.percent !== null && ` (${usage.percent.toFixed(1).replace(/\.0$/, '')}%)`}
          </span>
        </div>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-field">
          <div
            className="h-full rounded-full"
            style={{
              width: `${Math.min(100, usage.percent ?? 0)}%`,
              background: color,
              transition: 'width 400ms cubic-bezier(0.23,1,0.32,1)',
            }}
          />
        </div>
        {metrics.map(({ label, value }) => (
          <div key={label} className="mt-2 flex items-baseline justify-between gap-3">
            <span className="text-ui-body text-ink-2">{label}</span>
            <span className="text-ui-subhead tabular-nums text-ink-2">{value}</span>
          </div>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}
