import { channel } from 'node:diagnostics_channel';
import type { TraceScope } from '../../data/diagnostics/trace';
import type { ForecastRisk } from './footprint-forecast';

const budgets = channel('nisyro.agent.context.budget');

export interface ContextBudget {
  model: string;
  tokens: number;
  projectedTokens: number;
  window: number;
  inputLimit: number;
  autoCompactAt?: number;
  historyMessages: number;
  sentMessages: number;
  risk: ForecastRisk;
}

export function publishBudget(budget: ContextBudget, scope: TraceScope): void {
  if (budgets.hasSubscribers) budgets.publish({ ...budget, ...scope.correlation() });
}
