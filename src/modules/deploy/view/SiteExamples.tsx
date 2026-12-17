import type { ReactNode } from 'react';
import { cn } from '../../../ui/cn';

type ExampleKind = 'profile' | 'event' | 'product';

const examples: { kind: ExampleKind; title: string; description: string; prompt: string }[] = [
  {
    kind: 'profile',
    title: '个人主页',
    description: '介绍自己，放上作品和联系方式。',
    prompt:
      '帮我做一个个人主页：介绍我是谁、在做什么，放上联系方式和几个代表作品的链接。先问我需要的信息，做好后发布成网站。',
  },
  {
    kind: 'event',
    title: '活动邀请',
    description: '写清时间、地点、流程和报名方式。',
    prompt:
      '帮我做一个活动邀请页：写清时间、地点、流程和报名方式。先问我活动的具体信息，做好后发布成网站。',
  },
  {
    kind: 'product',
    title: '产品介绍',
    description: '一句话说清产品，列出主要功能。',
    prompt:
      '帮我做一个产品介绍页：一句话说清产品是什么，列出主要功能和适合谁用，最后放上联系方式或下载入口。先问我产品的情况，做好后发布成网站。',
  },
];

export const newSitePrompt =
  '帮我做一个网站并发布。先问我想做什么样的网站、给谁看、要放哪些内容，再动手。';

function Line({ className }: { className: string }) {
  return <span className={cn('block h-1 shrink-0 rounded-pill', className)} />;
}

function Tile({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <span className={cn('block rounded-chip bg-surface shadow-hairline', className)}>
      {children}
    </span>
  );
}

function ExamplePage({ kind }: { kind: ExampleKind }) {
  if (kind === 'profile')
    return (
      <span className="flex flex-1 flex-col items-center justify-center gap-1.5">
        <span className="size-6 shrink-0 rounded-pill bg-accent-tint shadow-hairline" />
        <Line className="w-1/3 bg-ink-3" />
        <Line className="w-1/2 bg-fill" />
        <span className="mt-1 grid w-3/4 grid-cols-3 gap-1">
          <Tile className="aspect-4/3" />
          <Tile className="aspect-4/3" />
          <Tile className="aspect-4/3" />
        </span>
      </span>
    );
  if (kind === 'event')
    return (
      <span className="flex flex-1 flex-col gap-1.5">
        <span className="flex flex-1 flex-col justify-end gap-1 rounded-control bg-accent-tint p-2">
          <Line className="w-1/2 bg-accent" />
          <Line className="w-1/3 bg-surface" />
        </span>
        <span className="flex gap-1">
          <Tile className="h-2 w-1/5" />
          <Tile className="h-2 w-1/4" />
        </span>
        <Line className="w-3/4 bg-fill" />
        <span className="h-2.5 w-1/4 shrink-0 rounded-pill bg-accent" />
      </span>
    );
  return (
    <span className="flex flex-1 flex-col gap-2">
      <span className="flex flex-1 gap-2">
        <span className="flex flex-1 flex-col justify-center gap-1">
          <Line className="w-3/4 bg-ink-3" />
          <Line className="w-1/2 bg-fill" />
          <span className="mt-1 h-2.5 w-1/3 shrink-0 rounded-pill bg-accent" />
        </span>
        <Tile className="w-2/5" />
      </span>
      <span className="grid grid-cols-3 gap-1">
        {[0, 1, 2].map((index) => (
          <Tile className="grid gap-1 p-1" key={index}>
            <Line className="w-2/3 bg-fill" />
            <Line className="w-full bg-field" />
          </Tile>
        ))}
      </span>
    </span>
  );
}

export function SitePreviewFrame({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="flex aspect-video min-w-0 flex-col overflow-hidden rounded-card bg-inset shadow-hairline in-data-wallpaper:wallpaper-panel"
    >
      <span className="flex h-4 shrink-0 items-center border-b border-line bg-surface px-2">
        <span className="h-1.5 w-1/3 rounded-pill bg-field" />
      </span>
      <span className="flex min-h-0 flex-1 flex-col bg-page">{children}</span>
    </span>
  );
}

export function SiteExamples({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (prompt: string) => void;
}) {
  return (
    <section aria-label="示例" className="grid min-w-0 gap-3">
      <h2 className="text-ui-title-3 text-ink">示例</h2>
      <ul className="grid min-w-0 gap-app-gap @md:grid-cols-3">
        {examples.map((example) => (
          <li className="group min-w-0" key={example.kind}>
            <button
              className="grid w-full gap-2 rounded-card text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:opacity-50"
              disabled={disabled}
              onClick={() => onChoose(example.prompt)}
              type="button"
            >
              <span className="block transition-opacity duration-base group-hover:opacity-90">
                <SitePreviewFrame>
                  <span className="flex flex-1 flex-col p-3">
                    <ExamplePage kind={example.kind} />
                  </span>
                </SitePreviewFrame>
              </span>
              <span className="grid min-w-0 px-1">
                <span className="truncate text-ui-body text-ink">{example.title}</span>
                <span className="truncate text-ui-subhead text-ink-2">{example.description}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
