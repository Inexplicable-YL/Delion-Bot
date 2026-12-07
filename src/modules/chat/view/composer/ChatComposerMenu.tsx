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
import { useWorkspaceStore, workspaceClient } from '../../../workspace/view';
import { useChatTabSource } from '../ChatSource';
import { capabilitiesClient } from '../client';
import { SkillIcon } from './SkillIcon';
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
  const showGeneral = '随聊'.includes(projectKeyword);
  const project = entries.find((entry) => entry.id === projectId) ?? null;
  const localProject = project !== null && !project.remoteId;
  const branchQuery = useQuery({
    queryKey: ['workspace', 'branch', projectId],
    queryFn: () => (projectId ? workspaceClient.projectBranch(projectId) : null),
    enabled: localProject && Boolean(window.delionBot),
  });
  const [branchesOpen, setBranchesOpen] = useState(false);
  const branchesQuery = useQuery({
    queryKey: ['workspace', 'branches', projectId],
    queryFn: () => (projectId ? workspaceClient.projectBranches(projectId) : []),
    enabled: localProject && branchesOpen && Boolean(window.delionBot),
  });
  const switchBranch = useMutation({
    mutationFn: async (name: string) => {
      if (projectId) await workspaceClient.switchProjectBranch({ id: projectId, branch: name });
    },
    onSuccess: () => {
      void branchQuery.refetch();
    },
    onError: (cause: unknown) =>
      showToast({ variant: 'error', title: '切换分支失败', description: errorMessage(cause) }),
  });
  const [skillsOpen, setSkillsOpen] = useState(false);
  const { data: skills, isError } = useQuery({
    queryKey: ['capabilities', 'skills'],
    queryFn: () => capabilitiesClient.listSkills(),
    enabled: skillsOpen && Boolean(window.delionBot),
  });
  const visibleSkills = new Map<string, SkillView>();
  for (const skill of skills ?? []) {
    if (skill.enabled && (!skill.group || skill.group.id === projectId))
      visibleSkills.set(skill.name, skill);
  }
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
          aria-label="添加到对话"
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
          <DocumentPlusIcon /> 上传文件
        </DropdownMenuItem>
        {onLibrary && (
          <DropdownMenuItem onSelect={() => defer(onLibrary)}>
            <LibraryIcon /> 从资料库添加
          </DropdownMenuItem>
        )}
        {allowProjectSwitch && (
          <DropdownMenuSub
            onOpenChange={(open) => {
              if (!open) setProjectQuery('');
            }}
          >
            <DropdownMenuSubTrigger disabled={projectSwitching}>
              <FolderIcon /> 项目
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
                aria-label="搜索项目"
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
                placeholder="搜索项目…"
                ref={projectSearch}
                value={projectQuery}
                variant="ghost"
              />
              <DropdownMenuSeparator />
              <div className="max-h-56 overflow-y-auto">
                {showGeneral && (
                  <DropdownMenuItem onSelect={() => selectProject(null)}>
                    <ChatBubbleLeftIcon /> 随聊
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
                    没有匹配的项目
                  </p>
                )}
              </div>
              {onCreateProject && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => defer(onCreateProject)}>
                    <FolderPlusIcon /> 创建项目
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {localProject && (
          <DropdownMenuSub onOpenChange={setBranchesOpen}>
            <DropdownMenuSubTrigger disabled={branchQuery.isLoading}>
              <CodeBracketIcon /> 分支
              <span className="ml-auto truncate text-ui-callout text-ink-2">
                {branchQuery.data ?? '—'}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-64 w-56 overflow-y-auto rounded-panel">
              {branchesQuery.data?.length ? (
                branchesQuery.data.map((name) => (
                  <DropdownMenuItem
                    key={name}
                    disabled={switchBranch.isPending}
                    onSelect={() => switchBranch.mutate(name)}
                  >
                    <span className="truncate">{name}</span>
                    {name === branchQuery.data && <CheckIcon className="ml-auto" />}
                  </DropdownMenuItem>
                ))
              ) : (
                <p className="px-2 py-2 text-ui-callout text-ink-2" role="status">
                  {branchesQuery.isFetching ? '读取分支…' : '没有可切换的分支'}
                </p>
              )}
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
                <GlobeAltIcon /> 联网搜索
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-56">
                {searchEntries?.length ? (
                  <DropdownMenuRadioGroup
                    value={searchSelectedId ?? ''}
                    onValueChange={(id) => onSelectSearch(id || null)}
                  >
                    <DropdownMenuRadioItem value="">关闭</DropdownMenuRadioItem>
                    {searchEntries.map((entry) => (
                      <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                        {entry.provider === 'deepseek' && (
                          <span className="shrink-0 text-ui-subhead text-ink-2">按次计费</span>
                        )}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                ) : searchEntries === null && !searchFailed ? (
                  <DropdownMenuItem disabled>正在加载搜索配置…</DropdownMenuItem>
                ) : (
                  <>
                    {searchFailed && <DropdownMenuItem disabled>搜索配置加载失败</DropdownMenuItem>}
                    <DropdownMenuItem
                      onSelect={() => navigate({ page: 'settings', section: 'capabilities' })}
                    >
                      配置搜索服务
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
        <DropdownMenuSub onOpenChange={setSkillsOpen} open={skillsOpen}>
          <DropdownMenuSubTrigger>
            <WrenchScrewdriverIcon /> 技能
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-56 rounded-panel">
            <div className="max-h-56 overflow-y-auto">
              {visibleSkills.size ? (
                Array.from(visibleSkills.values(), (skill) => (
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
                  {skills ? '没有可用技能' : isError ? '技能加载失败' : '正在加载技能…'}
                </DropdownMenuItem>
              )}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate({ page: 'settings', section: 'skills' })}>
              <AdjustmentsHorizontalIcon /> 管理技能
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
            连接器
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
                    ? '连接器加载失败'
                    : connectorsLoading
                      ? '正在加载连接器…'
                      : '暂无已连接的服务'}
                </DropdownMenuItem>
              )}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate({ page: 'connectors' })}>
              <AdjustmentsHorizontalIcon /> 管理连接器
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => defer(onReference)}>
          <AtSymbolIcon /> 引用文件
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
