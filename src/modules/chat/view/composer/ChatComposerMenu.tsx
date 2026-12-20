import { t as i18nT } from '../../../../core/protocol/i18n';
import { useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AdjustmentsHorizontalIcon,
  CheckIcon,
  CloudIcon,
  CodeBracketIcon,
  DocumentPlusIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeAltIcon,
  PlusIcon,
  WrenchScrewdriverIcon,
  AtSymbolIcon,
  ChatBubbleLeftIcon,
} from '@heroicons/react/24/outline';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { Input } from '../../../../ui/Input';
import { LibraryIcon } from '../../../../ui/LibraryIcon';
import type { SkillView, WebSearchEntrySummary } from '../../../../core/protocol/capabilities';
import type { PermissionMode } from '../../../../core/protocol/agent';
import { ConnectorAppIcon, type ConnectorApp } from '../../../connectors/view';
import type { ProjectBranchKind } from '../../../workspace/contract';
import { useWorkspaceStore, workspaceClient } from '../../../workspace/view';
import { useChatTabSource } from '../ChatSource';
import { capabilitiesClient } from '../client';
import { SkillIcon } from './SkillIcon';
import { visibleComposerSkills } from './skill-tokens';
import { errorMessage } from '../../../../core/protocol/contract';
import { showToast } from '../../../../ui/Toast';

export function ChatComposerMenu({
  className = '',
  size = 'lg',
  allowProjectSwitch,
  projectId,
  onSelectProject,
  projectSwitching,
  connectors,
  connectorsFailed,
  connectorsLoading,
  onConnector,
  onUpload,
  onLibrary,
  onReference,
  onSkill,
  searchEntries,
  searchFailed,
  searchSelectedId,
  onRefreshSearch,
  onSelectSearch,
  permissionMode = null,
}: {
  className?: string;
  size?: 'md' | 'lg';
  allowProjectSwitch: boolean;
  projectId: string | null;
  onSelectProject?: (projectId: string | null) => void;
  projectSwitching: boolean;
  connectors?: ConnectorApp[];
  connectorsFailed: boolean;
  connectorsLoading: boolean;
  onConnector: (app: ConnectorApp) => void;
  onUpload: () => void;
  onLibrary?: () => void;
  onReference: () => void;
  onSkill: (skill: Pick<SkillView, 'name' | 'origin'>) => void;
  searchEntries: WebSearchEntrySummary[] | null;
  searchFailed: boolean;
  searchSelectedId: string | null;
  onRefreshSearch: () => void;
  onSelectSearch?: (id: string | null) => void;
  permissionMode?: PermissionMode | null;
}) {
  const { navigate, onCreateProject } = useChatTabSource();
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const projectSearch = useRef<HTMLInputElement>(null);
  const [projectQuery, setProjectQuery] = useState('');
  const projectKeyword = projectQuery.trim().toLowerCase();
  const projects = entries.filter(
    (entry) => entry.kind === 'project' && entry.name.toLowerCase().includes(projectKeyword),
  );
  const showGeneral = i18nT('chat.general_chats').includes(projectKeyword);
  const project = entries.find((entry) => entry.id === projectId) ?? null;
  const localProject = project !== null && !project.remoteId;
  const branchQuery = useQuery({
    queryKey: ['workspace', 'branch', projectId],
    queryFn: () => (projectId ? workspaceClient.projectBranch(projectId) : null),
    enabled: localProject && Boolean(window.nisyro),
  });
  const [branchesOpen, setBranchesOpen] = useState(false);
  const branchSearch = useRef<HTMLInputElement>(null);
  const [branchKeyword, setBranchKeyword] = useState('');
  const branchesQuery = useQuery({
    queryKey: ['workspace', 'branches', projectId],
    queryFn: () => (projectId ? workspaceClient.projectBranches(projectId) : null),
    enabled: localProject && branchesOpen && Boolean(window.nisyro),
  });
  const branchFilter = branchKeyword.trim().toLowerCase();
  const branchGroups = (['local', 'remote'] as const).map((kind) => ({
    kind,
    label: kind === 'local' ? i18nT('chat.local_branch') : i18nT('chat.remote_branch'),
    names:
      branchesQuery.data?.[kind].filter((name) => name.toLowerCase().includes(branchFilter)) ?? [],
  }));
  const switchBranch = useMutation({
    mutationFn: async ({ branch, kind }: { branch: string; kind: ProjectBranchKind }) => {
      if (projectId) await workspaceClient.switchProjectBranch({ id: projectId, branch, kind });
    },
    onSuccess: () => {
      void branchQuery.refetch();
    },
    onError: (cause: unknown) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.failed_to_switch_branches'),
        description: errorMessage(cause),
      }),
  });
  const [skillsOpen, setSkillsOpen] = useState(false);
  const { data: skills, isError } = useQuery({
    queryKey: ['capabilities', 'skills'],
    queryFn: () => capabilitiesClient.listSkills(),
    enabled: skillsOpen && Boolean(window.nisyro),
  });
  const visibleSkills = visibleComposerSkills(skills, projectId);
  const { defer, onCloseAutoFocus } = useAfterMenuClose();
  const selectProject = (nextProjectId: string | null) => {
    if (nextProjectId === projectId) return;
    if (onSelectProject) onSelectProject(nextProjectId);
    else navigate({ page: 'chat', projectId: nextProjectId });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={i18nT('chat.add_to_chat')}
          className={`rounded-pill bg-hover hover:bg-hover-strong aria-expanded:bg-hover-strong ${className}`}
          data-slot="composer-add"
          size={size}
        >
          <PlusIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-52 rounded-panel"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DropdownMenuItem onSelect={onUpload}>
          <DocumentPlusIcon />
          {i18nT('chat.upload_files')}
        </DropdownMenuItem>
        {onLibrary && (
          <DropdownMenuItem onSelect={() => defer(onLibrary)}>
            <LibraryIcon />
            {i18nT('chat.add_from_database')}
          </DropdownMenuItem>
        )}
        {allowProjectSwitch && (
          <DropdownMenuSub
            onOpenChange={(open) => {
              if (!open) setProjectQuery('');
            }}
          >
            <DropdownMenuSubTrigger disabled={projectSwitching}>
              <FolderIcon />
              {i18nT('chat.projects')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              className="w-56 rounded-panel"
              onKeyDown={(event) => {
                if (event.key !== 'Tab') return;
                event.preventDefault();
                projectSearch.current?.focus();
              }}
            >
              <Input
                aria-label={i18nT('chat.search_projects')}
                className="px-2"
                onChange={(event) => setProjectQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') return;
                  event.stopPropagation();
                  if (event.key === 'ArrowDown' || event.key === 'Tab') {
                    event.preventDefault();
                    event.currentTarget
                      .closest('[role="menu"]')
                      ?.querySelector<HTMLElement>('[role="menuitem"]')
                      ?.focus();
                  }
                }}
                placeholder={i18nT('chat.search_projects_2')}
                ref={projectSearch}
                value={projectQuery}
                variant="ghost"
              />
              <DropdownMenuSeparator />
              <div className="max-h-56 overflow-y-auto">
                {showGeneral && (
                  <DropdownMenuItem onSelect={() => selectProject(null)}>
                    <ChatBubbleLeftIcon />
                    {i18nT('chat.general_chats')}
                    {projectId === null && <CheckIcon className="ml-auto" />}
                  </DropdownMenuItem>
                )}
                {projects.map((entry) => (
                  <DropdownMenuItem key={entry.id} onSelect={() => selectProject(entry.id)}>
                    {entry.remoteId ? <CloudIcon /> : <FolderIcon />}
                    <span className="truncate">{entry.name}</span>
                    {entry.id === projectId && <CheckIcon className="ml-auto" />}
                  </DropdownMenuItem>
                ))}
                {!showGeneral && !projects.length && (
                  <p className="px-2 py-2 text-ui-callout text-ink-2" role="status">
                    {i18nT('chat.no_matching_items')}
                  </p>
                )}
              </div>
              {onCreateProject && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => defer(onCreateProject)}>
                    <FolderPlusIcon />
                    {i18nT('chat.create_project')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {localProject && (
          <DropdownMenuSub
            onOpenChange={(open) => {
              setBranchesOpen(open);
              if (open) setBranchKeyword('');
            }}
          >
            <DropdownMenuSubTrigger className="whitespace-nowrap" disabled={branchQuery.isLoading}>
              <CodeBracketIcon />
              {i18nT('chat.branch')}
              <span className="ml-auto truncate text-ui-callout text-ink-2">
                {branchQuery.data ?? '—'}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              className="flex w-56 min-w-0 max-w-(--radix-dropdown-menu-content-available-width) flex-col overflow-hidden rounded-panel"
              onKeyDown={(event) => {
                if (event.key !== 'Tab') return;
                event.preventDefault();
                branchSearch.current?.focus();
              }}
            >
              <Input
                aria-label={i18nT('chat.search_branch')}
                className="shrink-0 px-2"
                onChange={(event) => setBranchKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') return;
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'ArrowDown' || event.key === 'Tab') {
                    event.preventDefault();
                    event.currentTarget
                      .closest('[role="menu"]')
                      ?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
                      ?.focus();
                  }
                }}
                placeholder={i18nT('chat.search_branch_2')}
                ref={branchSearch}
                value={branchKeyword}
                variant="ghost"
              />
              <DropdownMenuSeparator className="shrink-0" />
              <div
                className="max-h-56 min-h-0 space-y-1 overflow-y-auto"
                data-slot="branch-list-content"
              >
                {branchGroups.map(({ kind, label, names }) =>
                  names.length ? (
                    <div key={kind} role="group" aria-label={label}>
                      <DropdownMenuLabel>{label}</DropdownMenuLabel>
                      {names.map((branch) => (
                        <DropdownMenuItem
                          key={branch}
                          disabled={switchBranch.isPending}
                          onSelect={() => switchBranch.mutate({ branch, kind })}
                          title={branch}
                        >
                          <span className="truncate">{branch}</span>
                          {kind === 'local' && branch === branchQuery.data && (
                            <CheckIcon className="ml-auto" />
                          )}
                        </DropdownMenuItem>
                      ))}
                    </div>
                  ) : null,
                )}
                {!branchGroups.some(({ names }) => names.length) && (
                  <p className="px-2 py-2 text-ui-callout text-ink-2" role="status">
                    {branchesQuery.isFetching
                      ? i18nT('chat.read_branch')
                      : branchesQuery.isError
                        ? i18nT('chat.unable_to_read_branch')
                        : branchFilter
                          ? i18nT('chat.no_matching_branch')
                          : i18nT('chat.no_switchable_branches')}
                  </p>
                )}
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        <DropdownMenuSeparator />
        {onSelectSearch &&
          (permissionMode === null ||
            permissionMode === 'approval' ||
            permissionMode === 'auto-approval' ||
            permissionMode === 'full') && (
            <DropdownMenuSub onOpenChange={(open) => open && onRefreshSearch()}>
              <DropdownMenuSubTrigger>
                <GlobeAltIcon />
                {i18nT('chat.internet_search')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-56">
                {searchEntries?.length ? (
                  <DropdownMenuRadioGroup
                    value={searchSelectedId ?? ''}
                    onValueChange={(id) => onSelectSearch(id || null)}
                  >
                    <DropdownMenuRadioItem value="">{i18nT('chat.close')}</DropdownMenuRadioItem>
                    {searchEntries.map((entry) => (
                      <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                        {entry.provider === 'deepseek' && (
                          <span className="shrink-0 text-ui-subhead text-ink-2">
                            {i18nT('chat.pay_per_view')}
                          </span>
                        )}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                ) : searchEntries === null && !searchFailed ? (
                  <DropdownMenuItem disabled>
                    {i18nT('chat.loading_search_configuration')}
                  </DropdownMenuItem>
                ) : (
                  <>
                    {searchFailed && (
                      <DropdownMenuItem disabled>
                        {i18nT('chat.search_configuration_loading_failed')}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      onSelect={() => navigate({ page: 'settings', section: 'capabilities' })}
                    >
                      {i18nT('chat.configure_search_service')}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
        <DropdownMenuSub onOpenChange={setSkillsOpen} open={skillsOpen}>
          <DropdownMenuSubTrigger>
            <WrenchScrewdriverIcon />
            {i18nT('chat.skills')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56 rounded-panel">
            <div className="max-h-56 overflow-y-auto">
              {visibleSkills.length ? (
                visibleSkills.map((skill) => (
                  <DropdownMenuItem
                    key={skill.name}
                    onSelect={() => defer(() => onSkill(skill))}
                    title={skill.description}
                  >
                    <SkillIcon skill={skill} />
                    <span className="truncate">{skill.name}</span>
                  </DropdownMenuItem>
                ))
              ) : (
                <DropdownMenuItem disabled>
                  {skills
                    ? i18nT('chat.no_skills_available')
                    : isError
                      ? i18nT('chat.skill_loading_failed')
                      : i18nT('chat.loading_skills')}
                </DropdownMenuItem>
              )}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate({ page: 'settings', section: 'skills' })}>
              <AdjustmentsHorizontalIcon />
              {i18nT('chat.management_skills')}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8.25 3.75v4.5m7.5-4.5v4.5M6.75 8.25h10.5v3.375a5.25 5.25 0 0 1-10.5 0V8.25ZM12 16.875v3.375" />
            </svg>
            {i18nT('chat.connector')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56 rounded-panel">
            <div className="max-h-56 overflow-y-auto">
              {connectors?.length ? (
                connectors.map((app) => (
                  <DropdownMenuItem key={app.slug} onSelect={() => defer(() => onConnector(app))}>
                    <ConnectorAppIcon logo={app.logo} size="sm" />
                    <span className="truncate">{app.name}</span>
                  </DropdownMenuItem>
                ))
              ) : (
                <DropdownMenuItem disabled>
                  {connectorsFailed
                    ? i18nT('chat.connector_loading_failed')
                    : connectorsLoading
                      ? i18nT('chat.loading_connectors')
                      : i18nT('chat.no_services_connected_yet')}
                </DropdownMenuItem>
              )}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate({ page: 'connectors' })}>
              <AdjustmentsHorizontalIcon />
              {i18nT('chat.management_connector')}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => defer(onReference)}>
          <AtSymbolIcon />
          {i18nT('chat.cited_documents')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
