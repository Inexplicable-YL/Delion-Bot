import { useState, type ComponentType, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import sidebarLens from './sidebar-lens.svg';
import {
  Bars3Icon as Menu,
  BellIcon as Bell,
  CheckIcon as Check,
  ChevronDownIcon as ChevronDown,
  ChevronLeftIcon as ChevronLeft,
  ChevronRightIcon as ChevronRight,
  CodeBracketIcon as CodeXml,
  Cog6ToothIcon as Settings,
  CommandLineIcon as SquareTerminal,
  FolderOpenIcon as FolderOpen,
  MagnifyingGlassIcon as Search,
} from '@heroicons/react/24/outline';
import { Sheet, SheetContent, SheetTrigger } from '../../../ui/Sheet';
import { useEditorSettings } from '../../../modules/document/view';
import { usePreferences } from './preferences';
import { showToast, Toaster } from '../../../ui/Toast';
import { NisyroBrand } from '../../../modules/settings/view';
import { cn } from '../../../ui/cn';
import { useMediaQuery } from '../../../ui/use-media-query';
import { withViewTransition } from '../../../ui/view-transition';
import type { NavTarget } from '../../module';
import { useNavigationStore, type AppView, type ShellPage } from '../navigation/view';
import { NARROW_WINDOW_QUERY, type MobileDrawer } from './mobile-drawer';
import { useShortcuts } from './shortcuts';
import {
  ProjectSessionNav,
  type BusinessNavId,
  type NavSessionSummary,
} from '../navigation/ProjectSessionNav';
import { zoomLevels, type ZoomPreference } from '../../../modules/settings/contract';
import { acceleratorKeys, matchShortcut, shortcutGroups } from '../../../modules/settings/contract';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { navRow } from '../navigation/nav-styles';
import { NewChatIcon } from '../navigation/NewChatIcon';
import { ConnectedAppIcons } from '../../../modules/connectors/view';
import { UpdateBadge } from '../../../modules/update/view';
import { navEntries, useVisibleNavEntries } from '../navigation/entries';
import { SessionSchedules } from '../navigation/SessionSchedules';
import { pageHasDrawer } from '../../views';
import { IconButton } from '../../../ui/IconButton';
import { SidebarIcon } from '../../../ui/SidebarIcon';
import { Button } from '../../../ui/Button';
import { WindowControls as WindowControlBar } from '../../../ui/WindowControls';
import { Kbd } from '../../../ui/Kbd';
import { workspaceClient, useWorkspaceStore } from '../../../modules/workspace/view';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';

const platform = window.nisyro?.platform === 'darwin' ? 'mac' : 'other';
function fileManagerName(): string {
  return window.nisyro?.platform === 'darwin' ? 'Finder' : t('shell.explorer');
}

function ShortcutSection({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section aria-label={title}>
      <h3 className="text-ui-subhead text-ink-2">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function ShortcutRow({ hint, keys, label }: { hint?: string; keys?: string[]; label: string }) {
  return (
    <div className="flex h-9 items-center justify-between gap-8">
      <span className="min-w-0 truncate text-ui-body text-ink-2">{label}</span>
      {keys ? (
        <span className="flex shrink-0 items-center gap-1">
          {keys.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}
        </span>
      ) : (
        <span className="shrink-0 text-ui-body text-ink-2">{hint}</span>
      )}
    </div>
  );
}

function WindowControls() {
  const windowState = useQuery({
    queryKey: ['window', 'state'],
    queryFn: () => window.nisyro!.window.getState(),
    enabled: Boolean(window.nisyro),
  });
  const maximized = windowState.data?.maximized ?? false;
  if (!window.nisyro || platform === 'mac') return null;

  return (
    <WindowControlBar
      maximized={maximized}
      onClose={() => window.nisyro?.window.close()}
      onMinimize={() => window.nisyro?.window.minimize()}
      onToggleMaximize={() => window.nisyro?.window.toggleMaximize()}
    />
  );
}

type AppShellProps = {
  view: AppView;
  onNavigate: (next: ShellPage | NavTarget) => void;
  mobileDrawer?: MobileDrawer | null;
  onMobileDrawerChange?: (drawer: MobileDrawer | null) => void;
  onDrawerSlot: (element: HTMLElement | null) => void;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
  zoom: ZoomPreference;
  onZoomChange: (zoom: ZoomPreference) => void;
  children: ReactNode;
  onImportFiles: () => void;
  onNewProject: () => void;
  onSearch: () => void;
  notificationCount: number;
  sessionsByProject: Record<string, NavSessionSummary[]>;
  generalSessions: NavSessionSummary[];
  activeSessionId: string | null;
  projectId: string | null;
  onOpenProject: (id: string) => void;
  onOpenSession: (sessionId: string) => void;
  onDeleteSession?: (sessionId: string) => void;
  onNewGeneralChat: () => void;
  onOpenSources: () => void;
  onNavigateBusiness: (id: BusinessNavId) => void;
};

export function AppShell({
  view,
  onNavigate,
  mobileDrawer,
  onMobileDrawerChange,
  onDrawerSlot,
  onBack,
  onForward,
  canBack,
  canForward,
  zoom,
  onZoomChange,
  children,
  onImportFiles,
  onNewProject,
  onSearch,
  notificationCount,
  sessionsByProject,
  generalSessions,
  activeSessionId,
  projectId,
  onOpenProject,
  onOpenSession,
  onDeleteSession,
  onNewGeneralChat,
  onOpenSources,
  onNavigateBusiness,
}: AppShellProps) {
  const bindings = useShortcuts((state) => state.bindings);
  const sidebarCollapsed = usePreferences((state) => state.shellSidebarCollapsed);
  const projectOpenTarget = usePreferences((state) => state.projectOpenTarget);
  const setPreference = usePreferences((state) => state.setPreference);
  const narrow = useMediaQuery(NARROW_WINDOW_QUERY);
  const drawer = mobileDrawer ?? null;
  const navDrawerOpen = drawer === 'nav' || drawer === 'page';
  const [helpOpen, setHelpOpen] = useState(false);
  const [scrolledView, setScrolledView] = useState<AppView | null>(null);
  const projectIsRemote = useWorkspaceStore(
    (state) => state.workspace.entries.find((item) => item.id === projectId)?.remoteId != null,
  );
  const effectiveOpenTarget: 'vscode' | 'explorer' = projectIsRemote ? 'vscode' : projectOpenTarget;
  const vscodeOpenLabel = projectIsRemote
    ? t('shell.open_in_vs_code')
    : t('shell.open_project_in_vs');

  const visibleEntries = useVisibleNavEntries();
  const sourcesActive = view === 'sources';

  const openProjectDirectory = (target: 'vscode' | 'explorer') => {
    if (view !== 'workbench' || !projectId || !window.nisyro) return;
    const effective: 'vscode' | 'explorer' = projectIsRemote ? 'vscode' : target;
    if (effective === target) setPreference('projectOpenTarget', target);
    void workspaceClient
      .openProjectDirectory({ id: projectId, target: effective })
      .catch((cause: unknown) => {
        showToast({
          variant: 'error',
          title: t('shell.couldn_t_open_project'),
          description: errorMessage(cause),
        });
      });
  };

  const navigate = (next: ShellPage | NavTarget) => {
    onNavigate(next);
    if (narrow)
      onMobileDrawerChange?.(typeof next !== 'string' && pageHasDrawer(next.page) ? 'page' : null);
  };

  const stepZoom = (direction: 1 | -1 | 0) => {
    if (direction === 0) {
      onZoomChange(1);
      return;
    }
    const index = zoomLevels.indexOf(zoom);
    onZoomChange(zoomLevels[Math.max(0, Math.min(index + direction, zoomLevels.length - 1))]!);
  };

  const runShortcut = (action: NonNullable<ReturnType<typeof matchShortcut>>) => {
    switch (action) {
      case 'new-project':
        onNewProject();
        break;
      case 'import-files':
        onImportFiles();
        break;
      case 'global-search':
        onSearch();
        break;
      case 'zoom-in':
        stepZoom(1);
        break;
      case 'zoom-out':
        stepZoom(-1);
        break;
      case 'zoom-reset':
        stepZoom(0);
        break;
      case 'toggle-word-wrap':
        useEditorSettings.getState().toggleWordWrap();
        break;
      case 'open-home':
        onNewGeneralChat();
        break;
      case 'open-connectors':
        navigate({ page: 'connectors' });
        break;
      case 'open-settings':
        navigate('settings');
        break;
      case 'open-shortcuts':
        setHelpOpen(true);
        break;
    }
  };
  const attachShortcuts = (element: HTMLElement | null) => {
    if (!element) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const action = matchShortcut(useShortcuts.getState().bindings, event, 'global', platform);
      if (!action) return;
      event.preventDefault();
      runShortcut(action);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  };

  const toggleSidebar = () =>
    withViewTransition(() => setPreference('shellSidebarCollapsed', !sidebarCollapsed));

  const sidebarToggle = (
    <IconButton
      aria-controls="main-nav"
      aria-expanded={narrow ? navDrawerOpen : !sidebarCollapsed}
      aria-label={
        narrow || sidebarCollapsed ? t('shell.expand_sidebar') : t('shell.collapse_sidebar')
      }
      className="desktop-no-drag size-control-md"
      size={null}
      onClick={narrow ? undefined : toggleSidebar}
      title={narrow || sidebarCollapsed ? t('shell.expand_sidebar') : t('shell.collapse_sidebar')}
    >
      {narrow ? <Menu /> : <SidebarIcon />}
    </IconButton>
  );

  const newChatItem = {
    id: 'new-chat',
    label: t('shell.new_chat_3'),
    icon: NewChatIcon,
    action: onNewGeneralChat,
  };
  const settingsItem = {
    id: 'settings',
    label: t('shell.settings'),
    icon: Settings,
    action: () => navigate('settings'),
  };
  const notificationsItem = {
    id: 'notifications',
    label: t('shell.notifications'),
    icon: Bell,
    action: () => navigate({ page: 'notifications' }),
    count: notificationCount,
  };
  const searchItem = {
    id: 'search',
    label: t('shell.global_search'),
    icon: Search,
    action: onSearch,
  };
  const businessItems = visibleEntries.map((item) => ({
    ...item,
    label: t(item.label),
    action: () => (item.id === 'sources' ? onOpenSources() : onNavigateBusiness(item.id)),
  }));

  const navItems = (
    items: Array<{
      id: string;
      label: string;
      icon: ComponentType<{ className?: string }>;
      action: () => void;
      count?: number;
    }>,
    placement: 'header' | 'rail' | 'tab',
  ) =>
    items.map(({ id, label, icon: Icon, action, count }) => (
      <IconButton
        key={id}
        aria-current={(id === 'sources' ? sourcesActive : view === id) ? 'page' : undefined}
        aria-label={count ? t('shell.unread', { label, count }) : label}
        className={cn(
          'relative',
          placement === 'tab' && 'app-tab-button',
          placement === 'tab' && id === 'sources' && 'app-tab-sources',
        )}
        onClick={action}
        size={placement === 'rail' ? 'lg' : 'md'}
        title={label}
      >
        <Icon className={placement === 'tab' ? 'size-6' : 'size-5'} />
        {placement === 'tab' && <span className="text-ui-caption">{label}</span>}
        {!!count && <span aria-hidden className="nav-unread-dot" />}
      </IconButton>
    ));

  const connectorItem = businessItems.find((item) => item.id === 'connectors');
  const compactFooter = !narrow && sidebarCollapsed;
  const footerItems = compactFooter ? [connectorItem, settingsItem] : [settingsItem, connectorItem];
  const sidebarFooter = compactFooter ? (
    <div className="app-rail-footer">
      {navItems(
        footerItems.filter((item) => item !== undefined),
        'rail',
      )}
    </div>
  ) : (
    <div className="app-nav-footer flex shrink-0 items-center gap-1.5 pt-2">
      {footerItems.map((item) => {
        if (!item) return null;
        const { id, label, icon: Icon, action } = item;
        const showLabel = id === 'connectors';
        return (
          <Button
            key={id}
            aria-current={view === id ? 'page' : undefined}
            aria-label={showLabel ? undefined : label}
            className={
              showLabel
                ? 'h-control-md min-w-0 flex-1 justify-start gap-2.5 px-2'
                : 'size-control-md touch:min-w-control-lg'
            }
            onClick={id === 'connectors' ? () => navigate({ page: 'connectors' }) : action}
            size={null}
            variant="glass"
          >
            <Icon className="size-5" />
            {showLabel && (
              <>
                <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                <ConnectedAppIcons />
              </>
            )}
          </Button>
        );
      })}
    </div>
  );

  const navToggle = narrow ? <SheetTrigger asChild>{sidebarToggle}</SheetTrigger> : sidebarToggle;

  return (
    <Sheet
      open={narrow && navDrawerOpen}
      onOpenChange={(open) =>
        onMobileDrawerChange?.(open ? (pageHasDrawer(view) ? 'page' : 'nav') : null)
      }
    >
      <div
        className="app-shell"
        data-density="product"
        data-sidebar={sidebarCollapsed ? 'collapsed' : 'expanded'}
      >
        <svg aria-hidden="true" className="pointer-events-none absolute size-0">
          <defs>
            <filter
              id="sidebar-lens"
              x="0"
              y="0"
              width="100%"
              height="100%"
              colorInterpolationFilters="sRGB"
            >
              <feImage href={sidebarLens} preserveAspectRatio="none" result="lens" />
              <feDisplacementMap
                in="SourceGraphic"
                in2="lens"
                scale="28"
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          </defs>
        </svg>
        <header ref={attachShortcuts} className="app-toolbar" data-scrolled={scrolledView === view}>
          <div className="flex min-w-0 items-center gap-1">
            <div className={cn('flex justify-center', !narrow && 'w-sidebar-collapsed')}>
              {navToggle}
            </div>
            <IconButton
              aria-label={t('shell.back')}
              className="[-webkit-app-region:no-drag] ml-0.5"
              disabled={!canBack}
              onClick={onBack}
              title={t('shell.back')}
            >
              <ChevronLeft />
            </IconButton>
            <IconButton
              aria-label={t('shell.forward')}
              className="[-webkit-app-region:no-drag] ml-0.5"
              disabled={!canForward}
              onClick={onForward}
              title={t('shell.forward')}
            >
              <ChevronRight />
            </IconButton>
          </div>
          <div className="flex h-full shrink-0 items-center">
            <UpdateBadge onOpen={() => useNavigationStore.getState().openSettings('general')} />
            {(view === 'chat' || view === 'workbench') && activeSessionId && (
              <SessionSchedules sessionId={activeSessionId} navigate={navigate} />
            )}
            {narrow && (
              <IconButton
                aria-label={t('shell.global_search')}
                className="desktop-no-drag"
                onClick={onSearch}
                title={t('shell.global_search')}
              >
                <Search />
              </IconButton>
            )}
            {view === 'workbench' && projectId && window.nisyro && (
              <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-1 px-2">
                <div className="glass flex h-control-md items-center rounded-full px-0.5">
                  <button
                    aria-label={
                      effectiveOpenTarget === 'vscode'
                        ? vscodeOpenLabel
                        : t('shell.open_project_in', { fileManager: fileManagerName() })
                    }
                    className="grid size-control-sm place-items-center rounded-full text-ink-2 transition-colors duration-base hover:bg-hover hover:text-ink"
                    onClick={() => openProjectDirectory(effectiveOpenTarget)}
                    title={
                      effectiveOpenTarget === 'vscode'
                        ? vscodeOpenLabel
                        : t('shell.open_project_in', { fileManager: fileManagerName() })
                    }
                    type="button"
                  >
                    {effectiveOpenTarget === 'vscode' ? (
                      <CodeXml className="size-4" />
                    ) : (
                      <FolderOpen className="size-4" />
                    )}
                  </button>
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <button
                        aria-label={t('shell.choose_how_to_open')}
                        className="grid size-control-xs place-items-center rounded-full text-ink-2 transition-colors duration-base hover:bg-hover hover:text-ink data-[state=open]:bg-selected"
                        title={t('shell.choose_how_to_open')}
                        type="button"
                      >
                        <ChevronDown className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {!projectIsRemote && (
                        <DropdownMenuItem onSelect={() => openProjectDirectory('explorer')}>
                          <FolderOpen />
                          {fileManagerName()}
                          {effectiveOpenTarget === 'explorer' && <Check className="ml-auto" />}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => openProjectDirectory('vscode')}>
                        <CodeXml />
                        {projectIsRemote ? t('shell.vs_code_ssh') : 'VS Code'}
                        {effectiveOpenTarget === 'vscode' && <Check className="ml-auto" />}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <IconButton
                  aria-label={t('shell.open_project_terminal')}
                  onClick={() => projectId && useNavigationStore.getState().openTerminal(projectId)}
                  title={t('shell.open_project_terminal')}
                >
                  <SquareTerminal />
                </IconButton>
              </div>
            )}
            <WindowControls />
          </div>
        </header>
        <Dialog onOpenChange={setHelpOpen} open={helpOpen}>
          <DialogContent size="xl" className="p-8 max-md:p-6">
            <DialogHeader className="items-start gap-4">
              <div>
                <DialogTitle className="text-ui-title-2">{t('shell.shortcuts')}</DialogTitle>
                <DialogDescription>{t('shell.these_match_settings_shortcuts')}</DialogDescription>
              </div>
              <DialogClose className="-mr-1 -mt-1" />
            </DialogHeader>
            <div className="mt-8 grid items-start gap-x-12 gap-y-8 sm:grid-cols-2">
              {shortcutGroups().map((group) => (
                <ShortcutSection key={group.title} title={t(group.title)}>
                  {group.actions.map((action) => {
                    const keys = bindings[action.id]
                      ? acceleratorKeys(bindings[action.id], platform, action.family)
                      : null;
                    return (
                      <ShortcutRow
                        hint={keys ? undefined : t('shell.unbound')}
                        key={action.id}
                        keys={keys ?? undefined}
                        label={t(action.label)}
                      />
                    );
                  })}
                </ShortcutSection>
              ))}
              <ShortcutSection title={t('shell.mouse')}>
                <ShortcutRow hint={t('shell.close_tab')} label={t('shell.middle_click_a_tab')} />
                <ShortcutRow
                  hint={t('shell.new_file')}
                  label={t('shell.double_click_empty_folder')}
                />
              </ShortcutSection>
            </div>
          </DialogContent>
        </Dialog>
        {narrow && (
          <nav aria-label={t('shell.quick_navigation')} className="app-tab-bar glass">
            {navItems(
              [
                newChatItem,
                ...businessItems.filter((item) => item.id === 'sources'),
                notificationsItem,
                settingsItem,
              ],

              'tab',
            )}
          </nav>
        )}
        <NavigationPanel
          narrow={narrow}
          collapsed={sidebarCollapsed}
          pageDrawer={drawer === 'page'}
          onBack={() => onMobileDrawerChange?.('nav')}
          onDrawerSlot={onDrawerSlot}
        >
          {!narrow && sidebarCollapsed ? (
            <nav aria-label={t('shell.quick_access')} className="app-rail">
              <div className="grid h-toolbar place-items-center">
                <NisyroBrand className="size-6" />
              </div>
              <div className="app-rail-primary">
                {navItems(
                  [
                    newChatItem,
                    ...businessItems.filter((item) => item.id !== 'connectors'),
                    notificationsItem,
                    searchItem,
                  ],

                  'rail',
                )}
              </div>
              {sidebarFooter}
            </nav>
          ) : (
            <>
              <div className="flex h-toolbar shrink-0 items-center gap-0.5 px-1">
                <div className="flex min-w-0 items-center gap-2 px-1">
                  <NisyroBrand alt="" className="-ml-0.5 size-6 shrink-0" />
                  <span className="truncate text-ui-title-3">Nisyro</span>
                </div>
                <div className="flex-1" />
                {navItems([notificationsItem, searchItem], 'header')}
              </div>
              <ProjectSessionNav
                activeBusinessId={navEntries.find((entry) => entry.id === view)?.id ?? null}
                activeProjectId={view === 'workbench' ? projectId : null}
                activeSessionId={activeSessionId}
                generalSessions={generalSessions}
                onDeleteSession={onDeleteSession}
                onNewChat={(id) => void useNavigationStore.getState().newChat(id)}
                onNavigateBusiness={onNavigateBusiness}
                onNewProject={() => {
                  onNewProject();
                  if (narrow) onMobileDrawerChange?.(null);
                }}
                onNewGeneralChat={() => {
                  onNewGeneralChat();
                  if (narrow) onMobileDrawerChange?.(null);
                }}
                onOpenProject={onOpenProject}
                onOpenSession={onOpenSession}
                onOpenSources={onOpenSources}
                sessionsByProject={sessionsByProject}
                sourcesActive={sourcesActive}
              />
              {sidebarFooter}
            </>
          )}
        </NavigationPanel>
        <main
          className="app-content"
          id="app-main"
          onScrollCapture={(event) => {
            if (event.target instanceof HTMLElement)
              setScrolledView(event.target.scrollTop > 4 ? view : null);
          }}
        >
          {children}
        </main>
        <Toaster />
      </div>
    </Sheet>
  );
}

function NavigationPanel({
  narrow,
  collapsed,
  pageDrawer,
  onBack,
  onDrawerSlot,
  children,
}: {
  narrow: boolean;
  collapsed: boolean;
  pageDrawer: boolean;
  onBack: () => void;
  onDrawerSlot: (element: HTMLElement | null) => void;
  children: ReactNode;
}) {
  if (!narrow)
    return (
      <aside
        aria-label={t('shell.main_navigation')}
        className={cn('app-sidebar glass-thick', collapsed && 'items-center')}
        id="main-nav"
      >
        {children}
      </aside>
    );

  return (
    <SheetContent
      title={pageDrawer ? t('shell.section_navigation') : t('shell.main_navigation')}
      id="main-nav"
    >
      <div className={cn('min-h-0 flex-1 flex-col', pageDrawer ? 'hidden' : 'flex')}>
        {children}
      </div>
      <div className={cn('min-h-0 flex-1 flex-col', pageDrawer ? 'flex' : 'hidden')}>
        <button className={navRow(false)} onClick={onBack} type="button">
          <ChevronLeft className="size-4" />
          {t('shell.main_menu')}
        </button>
        <div className="flex min-h-0 flex-1 flex-col" ref={onDrawerSlot} />
      </div>
    </SheetContent>
  );
}
