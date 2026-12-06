import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { Collapse, CollapseChevron } from './Collapse';
import { cn } from './cn';
import { PlusIcon } from '@heroicons/react/24/outline';

function SidebarCreateButton({ children, className, ...props }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'flex min-h-row-compact w-full min-w-0 items-center gap-2.5 rounded-control px-2 text-left text-ui-button text-ink-2 hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:opacity-50 touch:min-h-row-regular',
        className,
      )}
      {...props}
    >
      <span className="grid size-5 shrink-0 place-items-center">
        <PlusIcon className="size-4" aria-hidden />
      </span>
      {children}
    </button>
  );
}

function SidebarSectionHeader({
  title,
  titleId,
  open,
  onOpenChange,
  action,
  className,
}: {
  title: ReactNode;
  titleId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-h-control-xs shrink-0 items-center gap-1 pb-1 pl-2 pr-0.5',
        className,
      )}
    >
      <h3 className="min-w-0">
        <button
          aria-expanded={open}
          className="flex min-w-0 max-w-full items-center gap-1 rounded-chip text-ui-subhead text-ink-2 hover:text-ink"
          id={titleId}
          onClick={() => onOpenChange(!open)}
          type="button"
        >
          <span className="truncate">{title}</span>
          <CollapseChevron
            className={cn(
              'size-3.5',
              open && 'invisible group-hover/list:visible group-focus-within/list:visible',
            )}
            open={open}
          />
        </button>
      </h3>
      <div className="flex-1" />
      {action && (
        <div className="invisible flex shrink-0 items-center gap-0.5 group-hover/list:visible group-focus-within/list:visible has-[[data-state=open]]:visible max-md:visible touch:visible">
          {action}
        </div>
      )}
    </div>
  );
}

type SidebarSectionProps = Omit<ComponentProps<'section'>, 'title'> & {
  title: ReactNode;
  headerClassName?: string;
  action?: ReactNode;
};

function SidebarSection({
  title,
  headerClassName,
  action,
  className,
  children,
  ...props
}: SidebarSectionProps) {
  const id = useId();
  const [open, setOpen] = useState(true);
  return (
    <section aria-labelledby={id} className={cn('group/list', className)} {...props}>
      <SidebarSectionHeader
        title={title}
        titleId={id}
        open={open}
        onOpenChange={setOpen}
        action={action}
        className={headerClassName}
      />
      <Collapse open={open}>{children}</Collapse>
    </section>
  );
}

export { SidebarSection, SidebarSectionHeader, SidebarCreateButton };
