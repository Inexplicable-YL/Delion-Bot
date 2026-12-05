import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { Collapse, CollapseChevron } from './Collapse';

type SidebarSectionProps = Omit<ComponentProps<'section'>, 'title'> & {
  title: ReactNode;
  headerClassName?: string;
};

function SidebarSection({ title, headerClassName, children, ...props }: SidebarSectionProps) {
  const id = useId();
  const [open, setOpen] = useState(true);
  return (
    <section aria-labelledby={id} {...props}>
      <h3 className={headerClassName}>
        <button
          aria-expanded={open}
          className="flex h-control-xs w-full items-center gap-1 rounded-control px-2 text-left text-ui-subhead text-ink-2 transition-colors duration-base hover:text-ink"
          id={id}
          onClick={() => setOpen(!open)}
          type="button"
        >
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <CollapseChevron open={open} />
        </button>
      </h3>
      <Collapse open={open}>
        <div className="pt-1">{children}</div>
      </Collapse>
    </section>
  );
}

export { SidebarSection };
