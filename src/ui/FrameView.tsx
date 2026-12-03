import { cn } from './cn';

export function FrameView({
  title,
  html,
  className,
  initialScroll,
  onScroll,
  onLink,
}: {
  title: string;
  html: string | undefined;
  className?: string;
  initialScroll?: () => number;
  onScroll?: (top: number) => void;
  onLink?: (href: string) => void;
}) {
  return (
    <iframe
      title={title}
      className={cn('size-full border-0 bg-paper', className)}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={html}
      onLoad={(event) => {
        const frame = event.currentTarget;
        const frameDoc = frame.contentDocument;
        if (!frameDoc) return;
        frame.contentWindow?.scrollTo(0, initialScroll?.() ?? 0);
        frameDoc.addEventListener('click', (click) => {
          const target = (click.target as Element).closest?.('a[data-preview-href]');
          const href = target?.getAttribute('data-preview-href');
          if (!href) return;
          click.preventDefault();
          onLink?.(href);
        });
        frame.contentWindow?.addEventListener('scroll', () =>
          onScroll?.(frame.contentWindow?.scrollY ?? 0),
        );
      }}
    />
  );
}
