import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { z } from 'zod';
import type { AgentToolResult } from '../../../../core/protocol/agent';

const siteDeployment = z.object({
  siteId: z.uuid(),
  mode: z.enum(['created', 'updated']),
  entry: z.string().min(1),
  urls: z.array(z.string().min(1)).nonempty(),
});
const deploymentDetails = z.object({ siteDeployments: z.array(siteDeployment).optional() });

type SiteDeployment = z.infer<typeof siteDeployment>;
type Placement = { siteId: string; entry: string; from: number; to: number };

export function siteCardPlacements(text: string, steps: AgentToolResult[], streaming: boolean) {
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
  if (!sites.size) return cards;
  for (const node of unified().use(remarkParse).parse(text).children) {
    if (node.type !== 'paragraph' || node.children.length !== 1) continue;
    const link = node.children[0]!;
    if (link.type !== 'link') continue;
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) continue;
    const site = [...sites.values()].find((item) => item.urls.includes(link.url));
    if (!site) continue;
    cards.push({ siteId: site.siteId, entry: site.entry, from, to });
    sites.delete(site.siteId);
  }
  if (!streaming) {
    for (const { siteId, mode, entry } of sites.values()) {
      if (mode === 'created') cards.push({ siteId, entry, from: text.length, to: text.length });
    }
  }
  return cards;
}
