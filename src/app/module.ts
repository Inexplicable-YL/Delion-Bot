import type { Implementation } from '../core/protocol/contract';
import type { ComponentType } from 'react';
import type { Schema } from '../core/ports';
import type { TabId } from '../core/protocol/workbench';
import type { OutlineIcon } from '../ui/outline-icon';

export interface NavTargets {}

export type NavTarget = {
  [Page in keyof NavTargets]: { page: Page } & NavTargets[Page];
}[keyof NavTargets];

export interface ModuleDefinition {
  id: string;
  ipc?: Implementation;
  schema?: Schema;
  register?(): void;
  start?(): (() => void) | void;
  openLink?(url: string): boolean;
}

export function defineModule(definition: ModuleDefinition): ModuleDefinition {
  return definition;
}

export type Navigate = (target: NavTarget) => boolean;

export interface Workbench {
  open(tab: TabId, options?: { aside?: boolean }): void;
  openDocument(key: string, options?: { aside?: boolean }): void;
  close(tab: TabId): void;
}

export interface PageDrawer {
  container: HTMLElement;
  close(): void;
}

export interface PageDefinition<Page extends keyof NavTargets> {
  component: ComponentType<{
    target: NavTargets[Page];
    navigate: Navigate;
    drawer: PageDrawer | null;
  }>;
  drawer?: boolean;
  nav?: { label: string; icon: ComponentType<{ className?: string; strokeWidth?: number }> };
  open?(target: NavTargets[Page]): void;
}

export interface ViewDefinition {
  pages: { [Page in keyof NavTargets]?: PageDefinition<Page> };
  notices?: Record<string, NoticeKind>;
  start?(navigate: Navigate): void;
  settings?: {
    credentials?: ComponentType<{ navigate: Navigate }>;
    storage?: ComponentType;
  };
  onboarding?: ComponentType<{ onDone: () => void }>;
  leaveGuard?(proceed: () => void): boolean;
  opensLink?(url: string): boolean;
}

export interface NoticeKind {
  label: string;
  icon: OutlineIcon;
  actionable?: boolean;
}

export function defineView(definition: ViewDefinition): ViewDefinition {
  return definition;
}
