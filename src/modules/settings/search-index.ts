import { t } from '../../core/protocol/i18n';
import { settingsSectionLabels, shortcutActions, type SettingsSectionId } from './contract';

type SearchItem = [id: string, title: string, ...keywords: string[]];

const settingsSearchItems: Partial<Record<SettingsSectionId, SearchItem[]>> = {
  general: [
    ['locale', 'settings.interface_language', 'English', 'settings.simplified_chinese'],
    ['desktop', 'settings.application'],
    ['tray', 'settings.display_in_menu_bar', 'tray'],
    ['open-at-login', 'settings.start_automatically_at_boot', 'settings.login', 'login', 'auto'],
    ['keepAwake', 'settings.stay_awake', 'settings.sleep', 'settings.power_supply'],
    ['working-directory', 'settings.working_data_directory'],
    ['notify', 'settings.notifications'],
    ['notifications', 'settings.desktop_notifications', 'settings.system_notification'],
    [
      'notify-run-failed',
      'settings.reminder_when_task_fails',
      'settings.notifications',
      'agent',
      'settings.error',
    ],
    [
      'notify-run-completed',
      'settings.reminder_when_task_is',
      'settings.notifications',
      'agent',
      'settings.target',
      'settings.automation',
      'settings.backstage',
    ],
    [
      'snooze',
      'settings.pause_notifications',
      'settings.do_not_disturb',
      'settings.mute',
      'snooze',
    ],
    ['notify-progress', 'settings.sub_agent_and_background'],
    ['conversation', 'settings.agent_conversation_settings'],
    ['expandTrace', 'settings.default_expansion_execution_process'],
    ['shell', 'settings.agent_command_shell', 'PowerShell', 'bash', 'cmd'],
    ['subagentLimit', 'settings.sub_agent_concurrency_upper', 'subagent'],
    [
      'nativeDelete',
      'settings.use_native_removal_tools',
      'settings.file_deletion',
      'settings.recycle_bin',
    ],
    ['composer', 'settings.input_box_settings'],
    ['send-key', 'settings.send_shortcut_key', 'Enter'],
    [
      'follow-up',
      'settings.follow_up_message_behavior',
      'settings.queue',
      'settings.send_now',
      'settings.insert',
    ],
    ['showContext', 'settings.show_context_window_usage', 'token'],
    ['plainText', 'settings.plain_text_editor', 'Markdown'],
    ['files', 'settings.file_preview_module_settings'],
    ['new-file-tabs', 'settings.open_file_in_new', 'tabs'],
    ['word-wrap', 'settings.file_preview_automatically_wraps', 'word wrap'],
    ['app-update', 'settings.about'],
    [
      'check-update',
      'update.application_version',
      'settings.software_updates',
      'settings.upgrade',
      'settings.version',
      'settings.check_for_updates',
      'update',
      'upgrade',
    ],
  ],

  features: [
    ['execution', 'settings.agent_execution_settings'],
    [
      'capabilities-ptc',
      'settings.programmed_tool_call_ptc',
      'run_code',
      'settings.enable_programmatic_calls',
    ],
    ['capability-save_run_code_script', 'settings.save_and_reuse_scripts', 'save_run_code_script'],
    ['defaults', 'settings.new_session'],
    ['default-model', 'settings.default_model', 'default model'],
    [
      'default-permission',
      'settings.default_permissions',
      'settings.permission_mode',
      'settings.automatic_approval',
      'settings.request_approval',
      'settings.full_access',
      'permission',
    ],
    ['generateTitle', 'settings.automatically_generate_titles'],
    ['recommendations', 'settings.recommendations'],
    ['project-suggestions', 'settings.project_suggestions'],
    ['schedule-recommendations', 'settings.schedule_recommendations'],
    ['advanced', 'settings.advanced_execution'],
    ['autoCompact', 'settings.automatic_compression_context', 'compact'],
    ['keepRecentTokens', 'settings.keep_recent_content', 'token'],
    ['retries', 'settings.automatic_retries', 'retry'],
    ['retryDelay', 'settings.first_retry_wait_time', 'settings.retreat'],
    [
      'retryAfterLimit',
      'settings.the_upper_limit_of_2',
      'settings.current_limiting',
      'Retry-After',
      'settings.retry',
    ],
    ['goalRounds', 'settings.target_round_limit', 'goal'],
    ['backgroundLimit', 'settings.single_session_background_task', 'settings.background_command'],
    ['stopSubagents', 'settings.stop_the_background_sub', 'subagent'],
    ['stopCommands', 'settings.stop_background_command_when'],
    ['backgroundTimeout', 'settings.maximum_running_time_of'],
    ['outputRateLimit', 'settings.command_output_rate_upper', 'settings.fuse'],
    ['outputLimit', 'settings.the_upper_limit_of', 'settings.fuse'],
    ['questions', 'settings.question_settings'],
    [
      'questionPolicy',
      'settings.global_default',
      'settings.ask_a_question',
      'settings.blocking',
      'settings.skip',
    ],
    [
      'goalQuestionPolicy',
      'settings.target_mode',
      'settings.ask_a_question',
      'settings.blocking',
      'settings.skip',
    ],
    [
      'planQuestionPolicy',
      'settings.planning_mode',
      'settings.ask_a_question',
      'settings.blocking',
      'settings.skip',
    ],
  ],

  review: [
    ['code-review', 'settings.code_review', 'review'],
    ['review-mode', 'settings.review_method', 'settings.current_session', 'settings.sub_agent'],
    [
      'changes-card',
      'settings.conversation_flow_review_card',
      'settings.simple',
      'settings.detailed',
    ],
    ['review-rules', 'settings.custom_review_criteria'],
  ],

  appearance: [
    [
      'theme',
      'settings.light_and_dark_mode',
      'settings.topic',
      'settings.dark',
      'settings.light_color',
      'settings.dark_color',
      'settings.night',
      'dark',
      'light',
      'settings.follow_the_system',
    ],
    ['palette', 'settings.theme_color_matching'],
    [
      'wallpaper',
      'settings.wallpaper',
      'settings.background_image',
      'settings.window_background',
      'settings.composition',
      'wallpaper',
    ],
    ['ui-font', 'settings.interface_font', 'font'],
    ['font-size', 'settings.font_size', 'settings.text_size'],
    ['code-font', 'settings.code_font', 'settings.code_font_size', 'font'],
    ['chat-width', 'settings.conversation_width'],
    ['accent', 'settings.accent_color'],
    ['foreground', 'settings.foreground_color'],
    ['background', 'settings.background_color'],
    ['contrast', 'settings.page_contrast'],
    ['zoom', 'settings.page_zoom', 'settings.zoom_in', 'settings.zoom_out', 'zoom'],
    ['icon', 'settings.application_icon', 'logo', 'icon'],
  ],

  shortcuts: [
    [
      'shortcut-send',
      'settings.while_a_chat_is',
      'Ctrl+Enter',
      'Ctrl+Shift+Enter',
      'settings.insert',
      'settings.queue',
    ],
    ...shortcutActions.map<SearchItem>(({ id, label }) => [`shortcut-${id}`, label]),
  ],

  commands: [
    [
      'instruction',
      'settings.custom_instructions',
      'settings.additional_instructions',
      'settings.global_directive',
      'settings.long_term_preference',
      'settings.personality',
      'settings.style',
      'instruction',
      'settings.prompt_word',
      'prompt',
    ],

    ['about-you', 'settings.about_you'],
    ['use-memory', 'settings.use_memory'],
    ['auto-memory', 'settings.automatically_organize_memories'],
    ['memory-model', 'settings.memory_model'],
    ['memory-summary', 'settings.memory_summary'],
    [
      'quick-commands',
      'settings.shortcut_command',
      'settings.slash',
      'settings.command',
      'command',
    ],
  ],

  capabilities: [
    ['capability-read', 'settings.read_file', 'read'],
    ['capability-write', 'settings.write_file', 'write'],
    ['capability-edit', 'settings.edit_file', 'edit'],
    ['capability-command', 'settings.execute_command', 'command'],
    ['capability-grep', 'settings.search_content', 'grep'],
    ['capability-find', 'settings.find_files', 'find'],
    ['capability-ls', 'settings.list_directory', 'ls'],
    ['capability-web_search', 'settings.internet_search', 'web_search', 'settings.search_service'],
    ['capability-web_fetch', 'settings.read_web_pages', 'web_fetch'],
    ['capability-tool_search', 'settings.load_connector_tools_on', 'tool_search'],
    ['capability-task', 'settings.dispatch_sub_agent', 'task', 'subagent'],
    [
      'capability-subagent-limit',
      'settings.simultaneous_running_limit',
      'settings.sub_agent',
      'settings.concurrency',
      'subagent',
    ],
  ],

  storage: [
    ['storage-usage', 'settings.storage_usage', 'settings.disk'],
    ['session-storage', 'settings.conversation_record'],
    [
      'cache-usage',
      'settings.cache_occupied',
      'settings.clean_up',
      'settings.clear',
      'settings.space',
      'settings.disk',
      'cache',
    ],
    ['auto-clean', 'settings.clear_network_cache_on', 'settings.automatically_clear_cache'],
    ['other-storage', 'settings.other_application_data'],
    ['data-directory', 'settings.application_data_directory'],
    ['backup', 'settings.local_backup', 'settings.export'],
  ],
  diagnostics: [
    ['self-check', 'settings.diagnostics_self_check', 'settings.diagnostics', 'health'],
    ['database-health', 'settings.diagnostics_database', 'SQLite'],
    ['migration-health', 'settings.diagnostics_migrations'],
    ['write-health', 'settings.diagnostics_writes'],
    ['log-health', 'settings.diagnostics_log', 'log'],
    ['crash-health', 'settings.diagnostics_crashes', 'crash'],
    ['session-health', 'settings.diagnostics_sessions', 'JSONL'],
    ['disk-health', 'settings.diagnostics_storage', 'settings.disk'],
    ['diagnostic-bundle', 'settings.diagnostics_bundle', 'settings.export', 'zip'],
    ['log-retention', 'settings.diagnostics_log_days', 'log'],
    ['log-size', 'settings.diagnostics_log_size', 'log'],
    ['record-retention', 'settings.diagnostics_record_days', 'trace'],
    ['task-retention', 'settings.diagnostics_task_days'],
    ['artifact-retention', 'settings.diagnostics_artifact_days'],
  ],

  sites: [
    ['sites-default-provider', 'settings.default_publishing_platform', 'settings.default_platform'],
    ['sites-credential-cloudflare', 'Cloudflare', 'API Token', 'Account ID', 'Workers'],
    ['sites-credential-netlify', 'Netlify', 'Token'],
    ['sites-credential-vercel', 'Vercel', 'Token', 'Team ID'],
    [
      'sites-credential-edgeone',
      'settings.edgeone_international_station',
      'Token',
      'settings.tencent_cloud',
      'edgeone.ai',
    ],
    [
      'sites-credential-edgeone-china',
      'settings.edgeone_china_station',
      'Token',
      'settings.tencent_cloud',
      'settings.domestic_station',
    ],
  ],

  workspace: [
    [
      'work-directory',
      'settings.working_directory',
      'settings.folder',
      'settings.save_location',
      'settings.note_location',
      'folder',
    ],
    ['reset-layout', 'settings.reset_layout', 'settings.split_screen', 'settings.label', 'reset'],
  ],
};

const sectionKeywords: Partial<Record<SettingsSectionId, string[]>> = {
  shortcuts: [
    'settings.key_position',
    'settings.button',
    'settings.hotkey',
    'shortcut',
    'keybinding',
  ],
  archived: ['settings.delete_all', 'archive'],
  providers: ['llm', 'settings.supplier', 'settings.key', 'key', 'settings.reasoning'],
  capabilities: [
    'settings.plug_in',
    'settings.tools',
    'settings.permissions',
    'tool',
    'capability',
  ],
  commands: ['settings.plug_in'],
  hooks: ['settings.plug_in', 'hooks', 'PreToolUse', 'PostToolUse', 'Stop'],
  mcp: ['settings.connector', 'connectors'],
  skills: ['settings.plug_in', 'skills'],
  remotes: ['settings.server', 'remote'],
  sites: [
    'settings.website',
    'settings.deploy',
    'settings.publish',
    'settings.static_website',
    'settings.credentials',
    'deploy',
    'hosting',
  ],
  about: ['settings.update', 'credits'],
  privacy: ['settings.safe', 'privacy'],
  terms: ['settings.disclaimer', 'settings.permission', 'settings.open_source', 'terms'],
};

export const settingsSectionSummaries: Record<SettingsSectionId, string> = {
  general: 'settings.general_settings_overview',
  features: 'settings.features_settings_overview',
  appearance: 'settings.theme_color_wallpaper_interface',
  shortcuts: 'settings.view_and_modify_shortcut',
  storage: 'settings.storage_usage_conversation_records',
  diagnostics: 'settings.diagnostics_overview',
  providers: 'settings.ai_model_and_api',
  capabilities: 'settings.built_in_agent_capability',
  commands: 'settings.global_commands_about_you',
  skills: 'settings.skills_in_job_directory',
  hooks: 'settings.hooks_description',
  mcp: 'settings.connector',
  workspace: 'settings.working_directory_and_layout',
  review: 'settings.review_settings_overview',
  remotes: 'settings.ssh_remote_host_and',
  sites: 'settings.credentials_and_default_platform',
  archived: 'settings.restore_or_permanently_delete',
  about: 'settings.version_information',
  privacy: 'settings.data_storage_and_outgoing',
  terms: 'settings.division_of_responsibilities_for',
};

export function settingsMatches(query: string) {
  const normalize = (value: string) => value.toLowerCase().replaceAll(/\s+/g, '');
  const keyword = normalize(query);
  const matches = (value: string) =>
    normalize(value).includes(keyword) || normalize(t(value)).includes(keyword);
  const results = new Map<SettingsSectionId, SearchItem[]>();
  for (const section of Object.keys(settingsSectionLabels) as SettingsSectionId[]) {
    const items = settingsSearchItems[section]?.filter(([, ...terms]) => terms.some(matches)) ?? [];
    if (
      items.length ||
      matches(settingsSectionLabels[section]) ||
      matches(settingsSectionSummaries[section]) ||
      sectionKeywords[section]?.some(matches)
    ) {
      results.set(section, items);
    }
  }
  return results;
}
