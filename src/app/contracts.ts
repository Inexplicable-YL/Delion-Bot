import { agentContract } from '../core/protocol/agent';
import { capabilitiesContract } from '../core/protocol/capabilities';
import type { Contract } from '../core/protocol/contract';
import { llmContract } from '../core/protocol/llm';
import { chatContract } from '../modules/chat/contract';
import { connectorsContract } from '../modules/connectors/contract';
import { deployContract } from '../modules/deploy/contract';
import { documentContract } from '../modules/document/contract';
import { libraryContract } from '../modules/library/contract';
import { notificationsContract } from '../modules/notifications/contract';
import { onboardingContract } from '../modules/onboarding/contract';
import { remotesContract } from '../modules/remotes/contract';
import { reviewContract } from '../modules/review/contract';
import { scheduleContract } from '../modules/schedule/contract';
import { searchContract } from '../modules/search/contract';
import { settingsContract } from '../modules/settings/contract';
import { telemetryContract } from '../modules/telemetry/contract';
import { terminalContract } from '../modules/terminal/contract';
import { updateContract } from '../modules/update/contract';
import { workspaceContract } from '../modules/workspace/contract';

export const contracts: Contract[] = [
  agentContract,
  llmContract,
  capabilitiesContract,
  workspaceContract,
  documentContract,
  remotesContract,
  terminalContract,
  chatContract,
  libraryContract,
  scheduleContract,
  deployContract,
  reviewContract,
  connectorsContract,
  settingsContract,
  telemetryContract,
  updateContract,
  onboardingContract,
  searchContract,
  notificationsContract,
];
