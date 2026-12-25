import {
  BookOpenIcon,
  BugAntIcon,
  CalendarDaysIcon,
  ChatBubbleLeftIcon,
  ChatBubbleLeftRightIcon,
  ClipboardDocumentListIcon,
  CodeBracketIcon,
  DocumentTextIcon,
  EnvelopeIcon,
  FolderOpenIcon,
  GlobeAltIcon,
  LinkIcon,
  PencilSquareIcon,
  PresentationChartBarIcon,
  QueueListIcon,
  Squares2X2Icon,
  SwatchIcon,
  TableCellsIcon,
} from '@heroicons/react/24/outline';

type SuggestionIcon = typeof EnvelopeIcon;

type SuggestionBase = {
  id: string;
  icon: SuggestionIcon;
  label: string;
  prompt: string;
};

export type ChatSuggestion =
  | (SuggestionBase & { group: 'connector'; slug: string })
  | (SuggestionBase & { group: 'skill'; skill: string })
  | (SuggestionBase & { group: 'capability'; requires: 'webFetch' | 'webSearch' })
  | (SuggestionBase & { group: 'starter' });

const chatSuggestions: readonly ChatSuggestion[] = [
  {
    id: 'gmail',
    group: 'connector',
    slug: 'gmail',
    icon: EnvelopeIcon,
    label: 'chat.view_unread_messages_in',
    prompt: 'chat.help_me_review_my',
  },
  {
    id: 'outlook',
    group: 'connector',
    slug: 'outlook',
    icon: EnvelopeIcon,
    label: 'chat.check_outlook_unread_messages',
    prompt: 'chat.help_me_review_recent',
  },
  {
    id: 'googlecalendar',
    group: 'connector',
    slug: 'googlecalendar',
    icon: CalendarDaysIcon,
    label: 'chat.view_today_s_schedule',
    prompt: 'chat.help_me_see_today',
  },
  {
    id: 'googledrive',
    group: 'connector',
    slug: 'googledrive',
    icon: FolderOpenIcon,
    label: 'chat.find_google_drive_files',
    prompt: 'chat.please_find_these_files',
  },
  {
    id: 'slack',
    group: 'connector',
    slug: 'slack',
    icon: ChatBubbleLeftIcon,
    label: 'chat.search_slack_messages',
    prompt: 'chat.please_search_this_topic',
  },
  {
    id: 'notion',
    group: 'connector',
    slug: 'notion',
    icon: DocumentTextIcon,
    label: 'chat.find_the_notion_page',
    prompt: 'chat.please_find_these_pages',
  },
  {
    id: 'github',
    group: 'connector',
    slug: 'github',
    icon: CodeBracketIcon,
    label: 'chat.query_github_repository',
    prompt: 'chat.check_out_this_github',
  },
  {
    id: 'googledocs',
    group: 'connector',
    slug: 'googledocs',
    icon: DocumentTextIcon,
    label: 'chat.draft_in_google_docs',
    prompt: 'chat.please_draft_a_google',
  },
  {
    id: 'googlesheets',
    group: 'connector',
    slug: 'googlesheets',
    icon: TableCellsIcon,
    label: 'chat.inspect_google_sheets',
    prompt: 'chat.please_review_my_google',
  },
  {
    id: 'linear',
    group: 'connector',
    slug: 'linear',
    icon: QueueListIcon,
    label: 'chat.review_linear_issues',
    prompt: 'chat.please_list_my_linear',
  },
  {
    id: 'jira',
    group: 'connector',
    slug: 'jira',
    icon: ClipboardDocumentListIcon,
    label: 'chat.review_jira_issues',
    prompt: 'chat.please_list_my_open_jira',
  },
  {
    id: 'discord',
    group: 'connector',
    slug: 'discord',
    icon: ChatBubbleLeftRightIcon,
    label: 'chat.search_discord_messages',
    prompt: 'chat.please_search_discord_for',
  },
  {
    id: 'figma',
    group: 'connector',
    slug: 'figma',
    icon: SwatchIcon,
    label: 'chat.inspect_figma_design',
    prompt: 'chat.please_review_this_figma',
  },
  {
    id: 'skill-website',
    group: 'skill',
    skill: 'deploy-site',
    icon: Squares2X2Icon,
    label: 'chat.suggestion_website',
    prompt: 'deploy.help_me_make_a_3',
  },
  {
    id: 'skill-personal-site',
    group: 'skill',
    skill: 'deploy-site',
    icon: Squares2X2Icon,
    label: 'chat.suggestion_personal_site',
    prompt: 'deploy.help_me_make_a',
  },
  {
    id: 'skill-schedule',
    group: 'skill',
    skill: 'schedule',
    icon: CalendarDaysIcon,
    label: 'chat.suggestion_schedule',
    prompt: 'chat.suggestion_schedule_prompt',
  },
  {
    id: 'skill-docx',
    group: 'skill',
    skill: 'docx',
    icon: DocumentTextIcon,
    label: 'chat.suggestion_word_document',
    prompt: 'chat.suggestion_word_document_prompt',
  },
  {
    id: 'skill-xlsx',
    group: 'skill',
    skill: 'xlsx',
    icon: TableCellsIcon,
    label: 'chat.suggestion_excel_sheet',
    prompt: 'chat.suggestion_excel_sheet_prompt',
  },
  {
    id: 'skill-pptx',
    group: 'skill',
    skill: 'pptx',
    icon: PresentationChartBarIcon,
    label: 'chat.suggestion_presentation',
    prompt: 'chat.suggestion_presentation_prompt',
  },
  {
    id: 'skill-document-reading',
    group: 'skill',
    skill: 'document-reading',
    icon: BookOpenIcon,
    label: 'chat.suggestion_read_document',
    prompt: 'chat.suggestion_read_document_prompt',
  },
  {
    id: 'web-fetch',
    group: 'capability',
    requires: 'webFetch',
    icon: LinkIcon,
    label: 'chat.summary_page',
    prompt: 'chat.please_read_and_summarize',
  },
  {
    id: 'web-search',
    group: 'capability',
    requires: 'webSearch',
    icon: GlobeAltIcon,
    label: 'chat.search_the_web',
    prompt: 'chat.please_search_online',
  },
  {
    id: 'starter-plan-project',
    group: 'starter',
    icon: ClipboardDocumentListIcon,
    label: 'chat.suggestion_plan_project',
    prompt: 'chat.suggestion_plan_project_prompt',
  },
  {
    id: 'starter-review-changes',
    group: 'starter',
    icon: CodeBracketIcon,
    label: 'chat.suggestion_review_changes',
    prompt: 'chat.suggestion_review_changes_prompt',
  },
  {
    id: 'starter-write-docs',
    group: 'starter',
    icon: PencilSquareIcon,
    label: 'chat.suggestion_write_docs',
    prompt: 'chat.suggestion_write_docs_prompt',
  },
  {
    id: 'starter-debug-error',
    group: 'starter',
    icon: BugAntIcon,
    label: 'chat.suggestion_debug_error',
    prompt: 'chat.suggestion_debug_error_prompt',
  },
  {
    id: 'starter-draft-email',
    group: 'starter',
    icon: EnvelopeIcon,
    label: 'chat.suggestion_draft_email',
    prompt: 'chat.suggestion_draft_email_prompt',
  },
  {
    id: 'starter-summarize-text',
    group: 'starter',
    icon: DocumentTextIcon,
    label: 'chat.suggestion_summarize_text',
    prompt: 'chat.suggestion_summarize_text_prompt',
  },
  {
    id: 'starter-organize-library',
    group: 'starter',
    icon: FolderOpenIcon,
    label: 'chat.suggestion_organize_library',
    prompt: 'chat.suggestion_organize_library_prompt',
  },
];

export type SuggestionAvailability = {
  connected: ReadonlySet<string>;
  skills: ReadonlySet<string>;
  webFetch: boolean;
  webSearch: boolean;
};

export function randomSuggestionOrder(random = Math.random): ChatSuggestion[] {
  return chatSuggestions
    .map((item) => ({ item, order: random() }))
    .sort((left, right) => left.order - right.order)
    .map(({ item }) => item);
}

function isAvailable(suggestion: ChatSuggestion, availability: SuggestionAvailability): boolean {
  if (suggestion.group === 'connector') return availability.connected.has(suggestion.slug);
  if (suggestion.group === 'skill') return availability.skills.has(suggestion.skill);
  if (suggestion.group === 'capability')
    return suggestion.requires === 'webFetch' ? availability.webFetch : availability.webSearch;
  return true;
}

export function pickChatSuggestions(
  order: readonly ChatSuggestion[],
  availability: SuggestionAvailability,
  limit = 3,
): ChatSuggestion[] {
  const eligible = order.filter((item) => isAvailable(item, availability));
  return [
    ...eligible.filter((item) => item.group === 'connector'),
    ...eligible.filter((item) => item.group === 'skill'),
    ...eligible.filter((item) => item.group === 'capability'),
    ...eligible.filter((item) => item.group === 'starter'),
  ].slice(0, limit);
}
