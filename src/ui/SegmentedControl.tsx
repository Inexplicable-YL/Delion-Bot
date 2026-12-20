'use client';

import type { OutlineIcon } from './outline-icon';

export function SegmentedControl<T extends string>({
  options,
  labels,
  icons,
  value,
  onChange,
  className = '',
  compact = false,
  'aria-label': label,
}: {
  options: readonly T[];
  labels?: Readonly<Record<T, string>>;
  icons?: Readonly<Partial<Record<T, OutlineIcon>>>;
  value: T | null;
  onChange: (v: T) => void;
  className?: string;
  compact?: boolean;
  'aria-label'?: string;
}) {
  return (
    <div
      data-slot="segmented-control"
      className={`inline-flex max-w-full overflow-x-auto scrollbar-none select-none glass
        ${compact ? 'rounded-control p-0.5' : 'rounded-full p-1'} ${className}`}
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const current = buttons.findIndex((button) => button === event.target);
        if (current === -1) return;
        event.preventDefault();
        const direction = event.key === 'ArrowRight' ? 1 : -1;
        const next = (current + direction + options.length) % options.length;
        buttons[next]?.focus();
        const option = options[next];
        if (option !== undefined) onChange(option);
      }}
    >
      {options.map((opt) => {
        const Icon: OutlineIcon | undefined = icons?.[opt];
        const text = labels?.[opt] ?? opt;
        return (
          <button
            key={opt}
            aria-label={compact ? text : undefined}
            aria-pressed={opt === value}
            onClick={() => onChange(opt)}
            title={compact ? text : undefined}
            type="button"
            className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap
            ${compact ? 'size-6 rounded-chip touch:size-control-lg' : 'min-h-control-xs touch:min-h-control-lg rounded-full px-3 text-ui-button'}
            transition-colors duration-base
            ${opt === value ? 'bg-surface text-ink shadow-hairline' : 'text-ink-2 hover:text-ink'}`}
          >
            {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
            {!compact && text}
          </button>
        );
      })}
    </div>
  );
}
