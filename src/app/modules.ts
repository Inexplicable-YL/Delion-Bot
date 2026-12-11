import type { ModuleDefinition } from './module';
import { chatModule } from '../modules/chat';
import { connectorsModule } from '../modules/connectors';
import { documentModule } from '../modules/document';
import { libraryModule } from '../modules/library';
import { notificationsModule } from '../modules/notifications';
import { onboardingModule } from '../modules/onboarding';
import { remotesModule } from '../modules/remotes';
import { reviewModule } from '../modules/review';
import { scheduleModule } from '../modules/schedule';
import { searchModule } from '../modules/search';
import { settingsModule } from '../modules/settings';
import { terminalModule } from '../modules/terminal';
import { todoModule } from '../modules/todo';
import { updateModule } from '../modules/update';
import { workspaceModule } from '../modules/workspace';

export const modules: ModuleDefinition[] = [
  workspaceModule,
  documentModule,
  remotesModule,
  terminalModule,
  chatModule,
  libraryModule,
  scheduleModule,
  reviewModule,
  connectorsModule,
  settingsModule,
  updateModule,
  onboardingModule,
  searchModule,
  todoModule,
  notificationsModule,
];
