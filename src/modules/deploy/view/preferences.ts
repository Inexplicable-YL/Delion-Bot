import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const siteLayouts = ['list', 'grid'] as const;
export type SiteLayout = (typeof siteLayouts)[number];

type SitePreferences = { layout: SiteLayout };

export const useSitePreferences = create<SitePreferences>()(
  persist((): SitePreferences => ({ layout: 'list' }), {
    name: 'nisyro.deploy.preferences',
    version: 1,
  }),
);
