import { t as i18nT } from '../../../../core/protocol/i18n';
import type { CSSProperties, Ref } from 'react';
import { cn } from '../../../../ui/cn';

export function CodeScrollbar({
  ref,
  label = i18nT('document.horizontal_scrolling_code'),
  className,
  style,
}: {
  ref?: Ref<HTMLDivElement>;
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      ref={ref}
      aria-label={label}
      className={cn('h-(--scrollbar-size) min-w-0 overflow-x-auto overflow-y-hidden', className)}
      data-code-scrollbar=""
      hidden
      role="region"
      style={style}
      tabIndex={0}
    >
      <div className="h-px" />
    </div>
  );
}
