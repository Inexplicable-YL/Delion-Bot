import { t as i18nT } from '../../../core/protocol/i18n';
import type { ReactNode } from 'react';
import { cn } from '../../../ui/cn';

type ExampleKind = 'profile' | 'event' | 'product';

const examples: { kind: ExampleKind; title: string; description: string; prompt: string }[] = [
  {
    kind: 'profile',
    title: 'deploy.personal_homepage',
    description: 'deploy.introduce_yourself_include_your',
    prompt: 'deploy.help_me_make_a',
  },
  {
    kind: 'event',
    title: 'deploy.event_invitation',
    description: 'deploy.write_down_the_time',
    prompt: 'deploy.help_me_make_an',
  },
  {
    kind: 'product',
    title: 'deploy.product_introduction',
    description: 'deploy.describe_the_product_clearly',
    prompt: 'deploy.help_me_make_a_2',
  },
];

export const newSitePrompt = 'deploy.help_me_make_a_3';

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
    <ul aria-label={i18nT('deploy.example')} className="grid min-w-0 gap-app-gap @md:grid-cols-3">
      {examples.map((example) => (
        <li className="group min-w-0" key={example.kind}>
          <button
            className="grid w-full gap-2 rounded-card text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:opacity-50"
            disabled={disabled}
            onClick={() => onChoose(i18nT(example.prompt))}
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
              <span className="truncate text-ui-body text-ink">{i18nT(example.title)}</span>
              <span className="truncate text-ui-subhead text-ink-2">
                {i18nT(example.description)}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
