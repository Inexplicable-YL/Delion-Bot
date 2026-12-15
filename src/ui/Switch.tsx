import { cn } from './cn';

export function Switch({
  checked,
  disabled,
  indeterminate,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  indeterminate?: boolean;
  label: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={label}
      className="glass-switch relative flex h-5 w-10 shrink-0 items-center rounded-pill px-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:pointer-events-none disabled:opacity-50"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      role="switch"
      type="button"
    >
      <span
        className={cn(
          'h-3 w-5 rounded-pill transition-transform duration-fast ease-spring',
          indeterminate ? 'translate-x-1.5' : checked && 'translate-x-3',
        )}
      />
    </button>
  );
}
