import type { SiteProvider } from '../../contract';
import type { Credential } from '../credentials';
import { cloudflare } from './cloudflare';
import { edgeone } from './edgeone';
import { netlify } from './netlify';
import type { Adapter } from './types';
import { vercel } from './vercel';

export const adapters: { [P in SiteProvider]: Adapter<Credential<P>> } = {
  cloudflare,
  netlify,
  vercel,
  edgeone,
};

export function adapterFor<P extends SiteProvider>(provider: P): Adapter<Credential<P>> {
  return adapters[provider] as Adapter<Credential<P>>;
}
