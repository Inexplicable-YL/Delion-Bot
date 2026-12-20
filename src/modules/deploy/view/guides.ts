import type { EdgeOneProvider, SiteProvider } from '../contract';

export interface Permission {
  name: string;
  need: string;
  why: string;
}

export interface Guide {
  summary: string;
  permissions: Permission[];
  steps: string[];
  access?: string;
  caveat?: string;
}

const edgeonePermissions: Permission[] = [
  {
    name: 'API Token',
    need: 'deploy.required',
    why: 'deploy.there_is_no_permission_2',
  },
  {
    name: 'deploy.sub_account_authorization',
    need: 'deploy.when_using_a_sub',
    why: 'deploy.the_administrator_needs_to',
  },
];

export const guides: Record<SiteProvider, Guide> = {
  cloudflare: {
    summary: 'deploy.for_api_tokens_that',
    permissions: [
      {
        name: 'deploy.workers_script_edit',
        need: 'deploy.required',
        why: 'deploy.upload_update_and_delete',
      },
      {
        name: 'deploy.account_settings_read',
        need: 'deploy.optional',
        why: 'deploy.it_is_only_used',
      },
      {
        name: 'deploy.area_read',
        need: 'deploy.when_binding_a_domain',
        why: 'deploy.find_out_which_domain',
      },
      {
        name: 'deploy.workers_routing_edit',
        need: 'deploy.when_binding_a_domain',
        why: 'deploy.bind_the_selected_domain',
      },
    ],
    steps: [
      'deploy.the_create_token_page',
      'deploy.the_token_expiration_time',
      'deploy.scroll_to_the_bottom',
    ],
    access: 'deploy.the_workers_dev_url',
  },
  netlify: {
    summary: 'deploy.personal_access_token_cannot',
    permissions: [
      {
        name: 'Personal access token',
        need: 'deploy.required',
        why: 'deploy.there_is_no_permission',
      },
      {
        name: 'deploy.team_owner_role',
        need: 'deploy.when_deleting',
        why: 'deploy.developer_can_publish_only',
      },
    ],
    steps: ['deploy.open_netlify_s_create', 'deploy.fill_in_a_name', 'deploy.copy_the_token_you'],
    access: 'deploy.for_teams_created_after',
  },
  vercel: {
    summary: 'deploy.for_token_s_scope',
    permissions: [
      {
        name: 'deploy.scope_full_account_or',
        need: 'deploy.required',
        why: 'deploy.vercel_cannot_subdivide_permissions',
      },
      {
        name: 'deploy.team_owner_or_member',
        need: 'deploy.when_publishing_to_a_2',
        why: 'deploy.developer_requires_the_team',
      },
    ],
    steps: [
      'deploy.click_create_token_in',
      'deploy.fill_in_a_name_2',
      'deploy.copy_the_token_displayed',
    ],
    access: 'deploy.the_official_domain_name',
  },
  edgeone: {
    summary: 'deploy.create_it_on_the_2',
    permissions: edgeonePermissions,
    steps: ['deploy.log_in_to_the_2', 'deploy.click_create_api_token', 'deploy.copy_the_token_and'],
  },
  'edgeone-china': {
    summary: 'deploy.create_it_on_the',
    permissions: edgeonePermissions,
    steps: ['deploy.log_in_to_the', 'deploy.click_create_api_token_2', 'deploy.copy_the_token_and'],
  },
};

const previewOnly = 'deploy.the_preview_link_is';

export const edgeoneAreaNotes = {
  global: previewOnly,
  overseas: 'deploy.the_default_domain_name',
  mainland: previewOnly,
} as const;

const certificatePermissions: Permission[] = [
  {
    name: 'teo:DescribeHostCertificates',
    need: 'deploy.required',
    why: 'deploy.read_only_check_the',
  },
  {
    name: 'teo:ModifyHostsCertificate',
    need: 'deploy.required',
    why: 'deploy.apply_for_and_deploy',
  },
  {
    name: 'deploy.resource_scope',
    need: 'deploy.optional',
    why: 'deploy.the_in_the_policy',
  },
];

const fallback = 'deploy.if_the_application_cannot';

export const certificateKeyGuides: Record<EdgeOneProvider, Guide> = {
  'edgeone-china': {
    summary: 'deploy.it_is_recommended_to',
    permissions: certificatePermissions,
    steps: [
      'deploy.open_tencent_cloud_access',
      'deploy.policy_name_fill_in_2',
      'deploy.select_users_user_list_2',
      'deploy.fill_in_the_user',
      'deploy.search_for_nisyroedgeonecertificate_in_2',
      'deploy.copy_the_secretid_and',
    ],
    caveat: fallback,
  },
  edgeone: {
    summary: 'deploy.please_use_the_tencent',
    permissions: certificatePermissions,
    steps: [
      'deploy.use_the_international_site',
      'deploy.policy_name_fill_in',
      'deploy.select_users_user_list',
      'deploy.fill_in_the_user_2',
      'deploy.search_for_nisyroedgeonecertificate_in',
      'deploy.copy_the_secretid_and',
    ],
    caveat: 'deploy.international_pages_certificate_note',
  },
};
