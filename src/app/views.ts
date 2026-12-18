import type { ComponentType } from 'react';
import type {
  NavTarget,
  NavTargets,
  Navigate,
  NoticeKind,
  PageDefinition,
  PageDrawer,
  ViewDefinition,
} from './module';
import { chatNotices } from '../modules/chat/view';
import { connectorsView } from '../modules/connectors/view';
import { deployView } from '../modules/deploy/view';
import { notificationsView } from '../modules/notifications/view';
import { scheduleView } from '../modules/schedule/view';
import { updateView } from '../modules/update/view';

const moduleViews = [scheduleView, deployView, connectorsView];

export const noticeKinds: Record<string, NoticeKind> = Object.assign(
  {},
  chatNotices,
  ...moduleViews.map((view) => view.notices),
);

export const views: ViewDefinition[] = [...moduleViews, notificationsView(noticeKinds), updateView];

interface AnyPage {
  component: ComponentType<{ target: NavTarget; navigate: Navigate; drawer: PageDrawer | null }>;
  drawer?: boolean;
  open?(target: NavTarget): void;
}

const pages = new Map(
  views.flatMap((view) => Object.entries(view.pages) as Array<[string, AnyPage]>),
);

export const navPages = views.flatMap((view) =>
  (Object.entries(view.pages) as Array<[keyof NavTargets, PageDefinition<keyof NavTargets>]>)
    .filter(([, page]) => page.nav)
    .map(([id, page]) => ({ id, ...page.nav! })),
);

export function pageOf(page: string): AnyPage | undefined {
  return pages.get(page);
}

export function pageHasDrawer(page: string): boolean {
  return pages.get(page)?.drawer === true;
}

export function opensInApp(url: string): boolean {
  return views.some((view) => view.opensLink?.(url));
}
