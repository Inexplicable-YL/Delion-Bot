import { cn } from './cn';

export function FrameView({
  title,
  html,
  className,
  scrollEndInset,
  initialScroll,
  onScroll,
  onLink,
}: {
  title: string;
  html: string | undefined;
  className?: string;
  scrollEndInset?: number;
  initialScroll?: () => number;
  onScroll?: (top: number) => void;
  onLink?: (href: string) => void;
}) {
  const reserveScrollEnd = (frame: HTMLIFrameElement | null) => {
    if (scrollEndInset !== undefined)
      frame?.contentDocument?.documentElement?.style.setProperty(
        '--frame-scroll-end-inset',
        `${scrollEndInset}px`,
      );
  };
  return (
    <iframe
      ref={reserveScrollEnd}
      title={title}
      className={cn('size-full border-0 bg-paper', className)}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={html}
      onLoad={(event) => {
        const frame = event.currentTarget;
        const frameDoc = frame.contentDocument;
        if (!frameDoc) return;
        reserveScrollEnd(frame);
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
