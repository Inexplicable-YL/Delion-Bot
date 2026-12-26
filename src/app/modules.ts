import type { ModuleDefinition } from './module';
import { chatModule } from '../modules/chat';
import { connectorsModule } from '../modules/connectors';
import { deployModule } from '../modules/deploy';
import { documentModule } from '../modules/document';
import { libraryModule } from '../modules/library';
import { notificationsModule } from '../modules/notifications';
import { onboardingModule } from '../modules/onboarding';
import { remotesModule } from '../modules/remotes';
import { reviewModule } from '../modules/review';
import { scheduleModule } from '../modules/schedule';
import { searchModule } from '../modules/search';
import { settingsModule } from '../modules/settings';
import { telemetryModule } from '../modules/telemetry';
import { terminalModule } from '../modules/terminal';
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
  deployModule,
  reviewModule,
  connectorsModule,
  settingsModule,
  telemetryModule,
  updateModule,
  onboardingModule,
  searchModule,
  notificationsModule,
];
