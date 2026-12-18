import { Squares2X2Icon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { Skeleton } from '../../../ui/Skeleton';
import { siteTitle } from '../contract';
import { useSites } from './client';
import { copyLink } from './site-links';
import { SiteThumbnail } from './SiteThumbnail';

export function SiteCard({
  siteId,
  onPreview,
  children,
}: {
  siteId: string;
  onPreview?: () => void;
  children?: ReactNode;
}) {
  const sites = useSites();
  const site = sites.data?.find((item) => item.id === siteId);
  if (!site && !sites.isFetching) return children;
  const title = site && siteTitle(site);
  return (
    <Card className="my-4 min-w-0 first:mt-0 last:mb-0">
      <div className="flex items-center gap-2 p-3">
        <span className="grid size-control-md shrink-0 place-items-center rounded-control shadow-hairline">
          <Squares2X2Icon aria-hidden className="size-5" />
        </span>
        {title ? (
          <h3 className="min-w-0 flex-1 truncate text-ui-title-3 text-ink" title={title}>
            {title}
          </h3>
        ) : (
          <div className="min-w-0 flex-1">
            <Skeleton className="h-4 max-w-40" />
          </div>
        )}
        <Button
          className="rounded-control text-ink disabled:text-ink-3"
          disabled={!site || Boolean(site.unpublishedAt)}
          onClick={() => site && void copyLink(site)}
          variant="ghost"
        >
          分享
        </Button>
        {onPreview && (
          <Button className="rounded-control px-5" onClick={onPreview} variant="outline">
            预览
          </Button>
        )}
      </div>
      {site ? (
        <SiteThumbnail className="w-full grid-cols-1 grid-rows-1 rounded-card" site={site} />
      ) : (
        <Skeleton className="aspect-video rounded-card" />
      )}
    </Card>
  );
}
