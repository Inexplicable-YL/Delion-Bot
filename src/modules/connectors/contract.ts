import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';

export const appCategories = [
  'Email & Calendar',
  'Docs & Storage',
  'Development',
  'Communication',
  'Projects & Tasks',
  'Design',
  'Social Media',
] as const;
export const featuredApps = {
  gmail: { category: 'Email & Calendar', description: 'connectors.search_your_inbox_summarize' },
  outlook: { category: 'Email & Calendar', description: 'connectors.send_and_receive_emails' },
  googlecalendar: { category: 'Email & Calendar', description: 'connectors.view_the_schedule_and' },
  googlemeet: { category: 'Email & Calendar', description: 'connectors.create_a_meeting_and' },
  zoom: { category: 'Email & Calendar', description: 'connectors.schedule_a_meeting_and' },
  googledrive: {
    category: 'Docs & Storage',
    description: 'connectors.find_information_and_answers',
  },
  googledocs: { category: 'Docs & Storage', description: 'connectors.read_write_and_modify' },
  googlesheets: { category: 'Docs & Storage', description: 'connectors.read_table_data_and' },
  notion: { category: 'Docs & Storage', description: 'connectors.search_pages_documents_and' },
  airtable: {
    category: 'Docs & Storage',
    description: 'connectors.query_and_update_multidimensional',
  },
  dropbox: { category: 'Docs & Storage', description: 'connectors.find_upload_and_organize' },
  one_drive: { category: 'Docs & Storage', description: 'connectors.access_files_in_onedrive' },
  github: { category: 'Development', description: 'connectors.find_code_issues_and' },
  gitlab: { category: 'Development', description: 'connectors.manage_repository_merge_requests' },
  linear: { category: 'Development', description: 'connectors.track_issues_projects_and' },
  jira: { category: 'Development', description: 'connectors.query_and_update_work' },
  sentry: { category: 'Development', description: 'connectors.review_error_reports_and' },
  vercel: { category: 'Development', description: 'connectors.view_deployment_status_and' },
  slack: { category: 'Communication', description: 'connectors.search_channel_messages_and' },
  microsoft_teams: { category: 'Communication', description: 'connectors.read_chats_and_channels' },
  discord: { category: 'Communication', description: 'connectors.read_the_server_channel' },
  lark: { category: 'Communication', description: 'connectors.feishu_international_version_of' },
  trello: { category: 'Projects & Tasks', description: 'connectors.manage_boards_lists_and' },
  asana: { category: 'Projects & Tasks', description: 'connectors.create_tasks_and_track' },
  clickup: { category: 'Projects & Tasks', description: 'connectors.manage_tasks_documents_and' },
  todoist: { category: 'Projects & Tasks', description: 'connectors.add_to_dos_and' },
  figma: { category: 'Design', description: 'connectors.read_design_files_comments' },
  canva: { category: 'Design', description: 'connectors.browse_and_export_design' },
  miro: { category: 'Design', description: 'connectors.read_and_edit_whiteboard' },
  youtube: { category: 'Social Media', description: 'connectors.search_videos_manage_channels' },
  twitter: { category: 'Social Media', description: 'connectors.search_tweets_and_post' },
  reddit: { category: 'Social Media', description: 'connectors.browse_community_posts_and' },
} satisfies Record<string, { category: (typeof appCategories)[number]; description: string }>;
export const recommendedApps: (keyof typeof featuredApps)[] = [
  'gmail',
  'googlecalendar',
  'googledrive',
  'notion',
  'github',
  'slack',
  'outlook',
  'googledocs',
  'googlesheets',
  'linear',
  'figma',
  'zoom',
];

export const pipedreamApps = {
  gmail: 'gmail',
  outlook: 'microsoft_outlook',
  googlecalendar: 'google_calendar',
  googlemeet: 'google_meet',
  zoom: 'zoom',
  googledrive: 'google_drive',
  googledocs: 'google_docs',
  googlesheets: 'google_sheets',
  notion: 'notion',
  airtable: 'airtable_oauth',
  dropbox: 'dropbox',
  one_drive: 'microsoft_onedrive',
  github: 'github',
  gitlab: 'gitlab',
  linear: 'linear_app',
  jira: 'jira',
  sentry: 'sentry',
  vercel: 'vercel_token_auth',
  slack: 'slack',
  microsoft_teams: 'microsoft_teams',
  discord: 'discord',
  lark: 'lark',
  trello: 'trello',
  asana: 'asana',
  clickup: 'clickup',
  todoist: 'todoist',
  figma: 'figma',
  canva: 'canva',
  miro: 'miro',
  youtube: 'youtube_data_api',
  twitter: 'twitter',
  reddit: 'reddit',
} satisfies Record<keyof typeof featuredApps, string>;
export const providers = ['composio', 'pipedream'] as const;
export const provider = z.enum(providers);
export const providerNames = {
  composio: 'Composio',
  pipedream: 'Pipedream',
} satisfies Record<(typeof providers)[number], string>;
export const toolkit = z.enum(
  Object.keys(featuredApps) as [keyof typeof featuredApps, ...(keyof typeof featuredApps)[]],
);
export const app = z.object({ slug: toolkit, name: z.string(), logo: z.string() });
export const account = z.object({
  id: z.string(),
  alias: z.string().nullish(),
  toolkit: z.object({ slug: z.string() }),
  status: z.string(),
});
export const authorization = z.object({
  connected_account_id: z.string().optional(),
  redirect_url: z.url({ protocol: /^https$/ }),
});
const secret = z.string().trim().min(1).max(4096);
export const credentials = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('composio'), key: secret }),
  z.object({
    provider: z.literal('pipedream'),
    clientId: secret,
    clientSecret: secret,
    projectId: z
      .string()
      .trim()
      .regex(/^proj_[a-zA-Z0-9]+$/, 'connectors.project_ids_start_with'),
  }),
]);
export const connectorsContract = defineContract('connectors', {
  status: {
    input: z.undefined(),
    output: z.object({
      active: provider.nullable(),
      configured: z.record(provider, z.boolean()),
    }),
  },
  activate: { input: provider.nullable(), output: z.void() },
  setup: { input: credentials, output: z.void() },
  catalog: { input: provider, output: z.array(app) },
  accounts: { input: provider, output: z.array(account) },
  connect: { input: z.object({ provider, slug: toolkit }), output: authorization },
  disconnect: { input: z.object({ provider, id: z.string().min(1) }), output: z.void() },
});
declare module '../../app/module' {
  interface NavTargets {
    connectors: Record<never, never>;
  }
}
