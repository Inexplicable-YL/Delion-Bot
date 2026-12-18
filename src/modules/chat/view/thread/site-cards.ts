import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { z } from 'zod';
import type { AgentToolResult } from '../../../../core/protocol/agent';
import type { ChatTabSource } from '../ChatSource';

const siteDeployment = z.object({
  siteId: z.uuid(),
  mode: z.enum(['created', 'updated']),
  entry: z.string().min(1),
  urls: z.array(z.string().min(1)).nonempty(),
});
const deploymentDetails = z.object({ siteDeployments: z.array(siteDeployment).optional() });

type SiteDeployment = z.infer<typeof siteDeployment>;
type Placement = { siteId: string; entry: string; from: number; to: number; duplicate?: boolean };

export function siteCardPlacements(
  text: string,
  steps: AgentToolResult[],
  streaming: boolean,
  siteLinks?: ChatTabSource['siteLinks'],
) {
  const sites = new Map<string, SiteDeployment>();
  for (const step of steps) {
    if (step.name !== 'run_code' && step.name !== 'site_deploy') continue;
    if (!step.output?.details || (step.name === 'site_deploy' && step.output.isError)) continue;
    const deployments = deploymentDetails.safeParse(step.output.details).data?.siteDeployments;
    if (!deployments) continue;
    for (const site of deployments) {
      if (sites.get(site.siteId)?.mode === 'created') site.mode = 'created';
      sites.set(site.siteId, site);
    }
  }
  const cards: Placement[] = [];
  if (!sites.size && (!siteLinks?.size || !text.includes('.'))) return cards;
  const shown = new Set<string>();
  for (const node of unified().use(remarkParse).parse(text).children) {
    if (node.type !== 'paragraph' || node.children.length !== 1) continue;
    const child = node.children[0]!;
    const link =
      child.type === 'strong' && child.children.length === 1 ? child.children[0]! : child;
    const address = link.type === 'link' ? link.url : link.type === 'text' ? link.value.trim() : '';
    if (!address || /\s/.test(address)) continue;
    const url = URL.parse(/^https?:\/\//i.test(address) ? address : `https://${address}`);
    if (!url || url.username || url.password) continue;
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) continue;
    const target = siteLinks?.get(url.hostname);
    const site = target
      ? (sites.get(target.siteId) ?? target)
      : [...sites.values()].find((item) =>
          item.urls.some((value) => URL.parse(value)?.hostname === url.hostname),
        );
    if (!site) continue;
    cards.push({
      siteId: site.siteId,
      entry: site.entry,
      from,
      to,
      ...(shown.has(site.siteId) && { duplicate: true }),
    });
    shown.add(site.siteId);
  }
  if (!streaming) {
    for (const { siteId, mode, entry } of sites.values()) {
      if (mode === 'created' && !shown.has(siteId))
        cards.push({ siteId, entry, from: text.length, to: text.length });
    }
  }
  return cards;
}
