import { type KeyboardEvent } from 'react';
import type { KeybindingMap } from '../../../modules/settings/contract';
import { digitFromEvent, matchShortcut } from '../../../modules/settings/contract';
import { findKeyOf, useFindStore } from '../../../modules/document/view';
import { useWorkbenchLayout } from './layout-store';
import { kindOf } from './registry';
import { findGroup, walkGroups } from './layout-schema';
import { SplitNodeView } from './SplitNode';
import { TabGroup } from './TabGroup';

export function Workbench({
  bindings,
  onNewChat,
}: {
  bindings: KeybindingMap;
  onNewChat: () => void;
}) {
  const ready = useWorkbenchLayout((s) => s.ready);
  const root = useWorkbenchLayout((s) => s.root);
  const maximized = useWorkbenchLayout((s) => s.maximized);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const mac = window.delionBot?.platform === 'darwin';
    const action = matchShortcut(bindings, event.nativeEvent, 'workbench', mac ? 'mac' : 'other');
    if (!action) return;
    if (target?.closest('[role="dialog"]')) return;
    if (action === 'find') {
      const { root, focus } = useWorkbenchLayout.getState();
      const group = findGroup(root, focus);
      const active = group?.active;
      const kind = active && kindOf(active);
      if (!group || !active || (kind !== 'document' && kind !== 'review')) return;
      event.preventDefault();
      useFindStore.getState().show(findKeyOf(group.id, active));
      return;
    }
    const macCloseTab = mac && action === 'close-tab' && event.metaKey;
    if (!macCloseTab && target?.closest('input, textarea, .cm-editor, [contenteditable="true"]'))
      return;
    const store = useWorkbenchLayout.getState();
    if (action === 'focus-group') {
      const digit = digitFromEvent(event.nativeEvent);
      const group = digit === null ? undefined : walkGroups(store.root)[digit - 1];
      if (!group) return;
      event.preventDefault();
      store.focusGroup(group.id);
      return;
    }
    if (action === 'split-right') {
      event.preventDefault();
      store.splitGroup(store.focus, 'vertical');
      return;
    }
    const group = findGroup(store.root, store.focus);
    if (action === 'close-tab') {
      if (group?.active) {
        event.preventDefault();
        store.closeTab(group.active, group.id);
      }
      return;
    }
    if (action === 'next-tab' || action === 'previous-tab') {
      if (!group || group.tabs.length < 2) return;
      event.preventDefault();
      const current = Math.max(0, group.tabs.indexOf(group.active ?? group.tabs[0]!));
      const offset = action === 'next-tab' ? 1 : -1;
      store.openTab(
        group.tabs[(current + offset + group.tabs.length) % group.tabs.length]!,
        group.id,
      );
    }
  };

  if (!ready) return <div className="flex min-h-0 flex-1 overflow-hidden" />;

  const maximizedGroup = maximized ? findGroup(root, maximized) : null;
  const content = maximizedGroup ? (
    <TabGroup group={maximizedGroup} onNewChat={onNewChat} />
  ) : (
    <SplitNodeView node={root} path={[]} onNewChat={onNewChat} />
  );

  return (
    <div
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="relative flex min-h-0 flex-1 overflow-hidden outline-none"
    >
      {content}
    </div>
  );
}
