import { Squares2X2Icon } from '@heroicons/react/24/outline';
import { defineView } from '../../../app/module';
import { SitesPage } from './SitesPage';

export { CredentialsPanel } from './CredentialsPanel';
export { sitesQuery, useSites } from './client';
export { SiteCard, useSiteLinks } from './SiteCard';
export { SiteThumbnail } from './SiteThumbnail';

export const deployView = defineView({
  pages: {
    sites: { component: SitesPage, nav: { label: 'deploy.website', icon: Squares2X2Icon } },
  },
});
