import { useState } from 'react';
import { ArrowLeftIcon, ChartBarIcon } from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
import { Button } from '../../../ui/Button';
import { EmptyState } from '../../../ui/EmptyState';
import { SectionHeader } from '../../../ui/SectionHeader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { providerNames, siteTitle } from '../contract';
import { useSites } from './client';
import { hostOf, siteAddress, visitorDataNote } from './site-links';

const ranges = { '7': '近 7 天', '30': '近 30 天', '90': '近 90 天' } as const;

const panel = 'rounded-card bg-surface shadow-hairline in-data-wallpaper:wallpaper-panel';

function Metric({ label }: { label: string }) {
  return (
    <div className={`${panel} grid gap-1 p-4`}>
      <span className="text-ui-subhead text-ink-2">{label}</span>
      <span className="text-ui-title-2 text-ink-3">没有数据</span>
    </div>
  );
}

export function SiteAnalytics({ siteId, navigate }: { siteId: string; navigate: Navigate }) {
  const sites = useSites();
  const [range, setRange] = useState<keyof typeof ranges>('30');
  const back = (
    <Button
      className="justify-self-start px-0"
      onClick={() => navigate({ page: 'sites' })}
      size="sm"
      variant="link"
    >
      <ArrowLeftIcon />
      返回网站
    </Button>
  );
  if (!sites.data) return null;
  const site = sites.data.find((item) => item.id === siteId);
  if (!site)
    return (
      <div className="grid gap-4">
        {back}
        <EmptyState
          className="rounded-card py-10 shadow-hairline"
          description="它可能已经被删除了。"
          icon={ChartBarIcon}
          title="找不到这个网站"
        />
      </div>
    );
  const note = visitorDataNote(site.provider);
  return (
    <div className="grid gap-8">
      <div className="grid gap-2">
        {back}
        <SectionHeader
          description={`${siteTitle(site)} · ${hostOf(siteAddress(site))}`}
          title="分析"
        />
        <p className="text-ui-callout text-ink-2">
          这里只显示 {providerNames[site.provider]} 给出的真实数据。{note}
        </p>
      </div>
      <section aria-label="站点表现" className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui-title-3 text-ink">站点表现</h2>
          <Select onValueChange={(value) => setRange(value as keyof typeof ranges)} value={range}>
            <SelectTrigger aria-label="时间范围">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {Object.entries(ranges).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-3 @md:grid-cols-2">
          <Metric label="独立访客" />
          <Metric label="页面浏览量" />
        </div>
      </section>
      <section aria-label="流量分析" className="grid gap-3">
        <h2 className="text-ui-title-3 text-ink">流量分析</h2>
        <div className={`${panel} relative grid h-48 grid-rows-4 px-4 py-6`}>
          {[0, 1, 2, 3].map((line) => (
            <span aria-hidden className="border-t border-line" key={line} />
          ))}
          <span className="absolute inset-0 grid place-items-center text-ui-callout text-ink-3">
            <span className="bg-surface px-2">没有数据</span>
          </span>
        </div>
      </section>
      <section aria-label="页面分析" className="grid gap-3">
        <h2 className="text-ui-title-3 text-ink">页面分析</h2>
        <div className={`${panel} overflow-hidden`}>
          <table className="w-full text-ui-callout">
            <thead className="border-b border-line text-left text-ui-subhead text-ink-2">
              <tr>
                <th className="px-4 py-2 font-normal">页面</th>
                <th className="px-4 py-2 text-right font-normal">页面浏览量</th>
                <th className="px-4 py-2 text-right font-normal">独立访客</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="px-4 py-6 text-center text-ink-3" colSpan={3}>
                  没有数据
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
