import { useQuery } from '@tanstack/react-query';
import { Squares2X2Icon } from '@heroicons/react/24/outline';
import { cn } from '../../../ui/cn';
import type { DeployedSite } from '../contract';
import { deployClient } from './client';

export function SiteThumbnail({ site, className }: { site: DeployedSite; className?: string }) {
  const thumbnail = useQuery({
    queryKey: [
      'deploy',
      'thumbnail',
      site.id,
      site.lastState.deployedAt,
      site.customDomain,
      site.url,
      site.lastState.access?.kind,
      site.unpublishedAt,
    ],
    queryFn: () => deployClient.thumbnail(site.id),
    staleTime: (query) => (query.state.data ? Infinity : 60_000),
  });
  return (
    <span
      aria-hidden
      className={cn(
        'grid aspect-video shrink-0 place-items-center overflow-hidden rounded-control bg-inset text-ink-3 shadow-hairline',
        className,
      )}
    >
      {thumbnail.data ? (
        <img alt="" className="size-full object-cover object-top" src={thumbnail.data} />
      ) : (
        <Squares2X2Icon className="size-5" />
      )}
    </span>
  );
}
