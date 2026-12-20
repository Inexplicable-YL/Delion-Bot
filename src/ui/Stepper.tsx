import { useState } from 'react';
import { cn } from './cn';
import {
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
  MinusIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { t } from './i18n';

function useHoldRepeat(action: () => void, enabled: boolean) {
  const [hold] = useState(() => {
    let delay: number;
    let interval: number;
    const stop = () => {
      window.clearTimeout(delay);
      window.clearInterval(interval);
    };
    return {
      stop,
      attach: (button: HTMLButtonElement | null) => (button ? stop : undefined),
      start: (button: HTMLButtonElement) => {
        stop();
        delay = window.setTimeout(() => {
          interval = window.setInterval(() => button.click(), 64);
        }, 400);
      },
    };
  });
  return {
    ref: enabled ? hold.attach : undefined,
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      hold.start(event.currentTarget);
      action();
    },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      if (event.detail === 0) action();
    },
    onPointerUp: hold.stop,
    onPointerLeave: hold.stop,
    onPointerCancel: hold.stop,
  } as const;
}

function StepperInput({
  label,
  max,
  min,
  onChange,
  unit,
  value,
  variant,
}: {
  label: string;
  max: number;
  min: number;
  onChange: (value: number) => void;
  unit: string;
  value: number;
  variant: 'default' | 'regular';
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const parsed = Number(draft.trim());
    if (draft.trim() === '' || !Number.isFinite(parsed)) return;
    const next = Math.min(max, Math.max(min, Math.round(parsed)));
    if (next !== value) onChange(next);
  };
  return (
    <span
      className={cn(
        'flex h-8 min-w-16 items-center justify-end gap-0.5 rounded-control bg-field pl-2 pr-1.5 text-ui-body tabular-nums text-ink shadow-hairline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent',
        variant === 'regular' &&
          'justify-center bg-transparent px-0 shadow-none focus-within:outline-none',
      )}
    >
      <input
        aria-label={label}
        className={cn(
          'w-6 bg-transparent text-right outline-none',
          variant === 'regular' && 'w-8 text-center',
        )}
        inputMode="numeric"
        onBlur={commit}
        onChange={(event) => setDraft(event.target.value.replace(/[^\d]/g, ''))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        value={draft ?? String(value)}
      />
      <span className="text-ink-2">{unit}</span>
    </span>
  );
}

export function StepperControl({
  canDecrease = true,
  canIncrease = true,
  display,
  input,
  label,
  onStep,
  variant = 'default',
}: {
  canDecrease?: boolean;
  canIncrease?: boolean;
  display: string;
  input?: {
    unit: string;
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
  };
  label: string;
  onStep: (delta: 1 | -1) => void;
  variant?: 'default' | 'regular';
}) {
  const increase = useHoldRepeat(() => onStep(1), canIncrease);
  const decrease = useHoldRepeat(() => onStep(-1), canDecrease);
  const buttonClass =
    'grid size-7 place-items-center rounded-control text-ink-2 transition-colors duration-base hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent select-none disabled:pointer-events-none disabled:opacity-40';
  return (
    <div
      aria-label={label}
      className={cn(
        'flex items-center gap-0.5',
        variant === 'regular' &&
          'h-control-sm rounded-control bg-field px-0.5 shadow-hairline focus-within:shadow-focus',
      )}
      role="group"
    >
      <button
        aria-label={t('ui.decrease', { label })}
        className={buttonClass}
        disabled={!canDecrease}
        type="button"
        {...decrease}
      >
        {variant === 'regular' ? (
          <MinusIcon className="size-4" />
        ) : (
          <ChevronLeft className="size-4" />
        )}
      </button>
      {input ? (
        <StepperInput
          label={label}
          max={input.max}
          min={input.min}
          onChange={input.onChange}
          unit={input.unit}
          value={input.value}
          variant={variant}
        />
      ) : (
        <span className="grid h-8 min-w-16 place-items-center rounded-control bg-field px-2 text-ui-body tabular-nums text-ink shadow-hairline">
          {display}
        </span>
      )}
      <button
        aria-label={t('ui.increase', { label })}
        className={buttonClass}
        disabled={!canIncrease}
        type="button"
        {...increase}
      >
        {variant === 'regular' ? (
          <PlusIcon className="size-4" />
        ) : (
          <ChevronRight className="size-4" />
        )}
      </button>
    </div>
  );
}
