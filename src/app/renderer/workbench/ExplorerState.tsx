import { create } from 'zustand';
import { Bars3BottomLeftIcon as PanelLeft } from '@heroicons/react/24/outline';
import { usePreferences } from '../shell/preferences';
import { NARROW_WINDOW_QUERY, useMobileDrawer } from '../shell/mobile-drawer';
import { IconButton } from '../../../ui/IconButton';
import { withViewTransition } from '../../../ui/view-transition';
import { useWorkbenchLayout } from './layout-store';
import { useNavigationStore } from '../navigation/view';
import { t } from '../../../core/protocol/i18n';

type Store = {
  narrow: boolean;
};

export const useExplorerState = create<Store>(() => ({
  narrow: typeof window !== 'undefined' && window.matchMedia(NARROW_WINDOW_QUERY).matches,
}));

if (typeof window !== 'undefined') {
  const media = window.matchMedia(NARROW_WINDOW_QUERY);
  media.addEventListener('change', () => {
    const narrow = media.matches;
    useExplorerState.setState({ narrow });
    if (!narrow) useMobileDrawer.getState().setDrawer(null);
  });
}

export function useExplorerVisible(): boolean {
  const narrow = useExplorerState((s) => s.narrow);
  const autoCollapsed = useWorkbenchLayout((s) => s.explorerAutoCollapsed);
  const mobileOpen = useMobileDrawer((s) => s.drawer === 'explorer');
  const collapsed = usePreferences((s) => s.workspaceSidebarCollapsed);
  const sessionCollapsed = useNavigationStore((s) =>
    s.view === 'chat' && s.sessionId ? (s.sessionExplorers[s.sessionId]?.collapsed ?? true) : null,
  );
  return narrow ? mobileOpen : !(sessionCollapsed ?? (collapsed || autoCollapsed));
}

export function setExplorerVisible(visible: boolean) {
  if (useExplorerState.getState().narrow) {
    useMobileDrawer.getState().setDrawer(visible ? 'explorer' : null);
    return;
  }
  const navigation = useNavigationStore.getState();
  const sessionId = navigation.view === 'chat' ? navigation.sessionId : null;
  withViewTransition(() => {
    if (sessionId) {
      navigation.setSessionExplorerCollapsed(sessionId, !visible);
      return;
    }
    if (visible) useWorkbenchLayout.setState({ explorerAutoCollapsed: false });
    usePreferences.getState().setPreference('workspaceSidebarCollapsed', !visible);
  });
}

export function ExplorerRevealButton({ className }: { className?: string }) {
  if (useExplorerVisible()) return null;
  return (
    <IconButton
      aria-label={t('shell.expand_folder')}
      className={className}
      onClick={() => setExplorerVisible(true)}
      title={t('shell.expand_folder')}
    >
      <PanelLeft />
    </IconButton>
  );
}
