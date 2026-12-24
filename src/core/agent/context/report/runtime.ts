import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { runtimeContextDetails } from '../runtime-context';
import type { ContextPressure } from '../system-reminder/budget';

type Estimate = (message: AgentMessage) => number;

function contentBytes(message: Extract<AgentMessage, { role: 'custom' }>) {
  if (typeof message.content === 'string') return Buffer.byteLength(message.content);
  return Buffer.byteLength(JSON.stringify(message.content ?? ''));
}

export function runtimeReport(messages: readonly AgentMessage[], estimate: Estimate) {
  const rows = [];
  const sectionChanges: Record<string, number> = {};
  const pressureCounts: Record<string, number> = {};
  let turn = 0;
  let fullUpdates = 0;
  let deltaUpdates = 0;
  let sectionUpdates = 0;
  let totalBytes = 0;
  let totalTokens = 0;
  let pressureTransitions = 0;
  let previousPressure: ContextPressure | undefined;
  let previousSections: Record<string, string> = {};
  let latest:
    | {
        pressure?: ContextPressure;
        remaining?: number;
        full: boolean;
      }
    | undefined;
  for (const [position, message] of messages.entries()) {
    if (message.role === 'user') {
      turn++;
      continue;
    }
    if (message.role !== 'custom') continue;
    const details = runtimeContextDetails(message);
    if (!details) continue;
    const current: Record<string, string> = {};
    for (const [name, value] of Object.entries(details.sections))
      if (typeof value === 'string' && value.length > 0) current[name] = value;
    const updated = Object.keys(current).filter((name) => previousSections[name] !== current[name]);
    const removed = Object.keys(previousSections).filter((name) => !(name in current));
    for (const name of [...updated, ...removed]) {
      sectionChanges[name] = (sectionChanges[name] ?? 0) + 1;
      sectionUpdates++;
    }
    previousSections = current;
    if (details.full) fullUpdates++;
    else deltaUpdates++;
    const tokens = estimate(message);
    const bytes = contentBytes(message);
    totalBytes += bytes;
    totalTokens += tokens;
    const budget = details.budget;
    if (budget) {
      pressureCounts[budget.pressure] = (pressureCounts[budget.pressure] ?? 0) + 1;
      if (previousPressure !== undefined && previousPressure !== budget.pressure)
        pressureTransitions++;
      previousPressure = budget.pressure;
      latest = {
        pressure: budget.pressure,
        ...(budget.remaining !== undefined && { remaining: budget.remaining }),
        full: details.full,
      };
    } else {
      latest = { full: details.full };
    }
    rows.push({
      position,
      turn,
      timestamp: message.timestamp,
      full: details.full,
      ...(updated.length > 0 && { updated }),
      ...(removed.length > 0 && { removed }),
      bytes,
      tokens,
      ...(budget && {
        pressure: budget.pressure,
        window: budget.window,
        inputLimit: budget.inputLimit,
        ...(budget.remaining !== undefined && { remaining: budget.remaining }),
        ...(budget.autoCompactAt !== undefined && { autoCompactAt: budget.autoCompactAt }),
        ...(budget.advice && { advice: true }),
      }),
    });
  }
  const sortedSections = Object.entries(sectionChanges).sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  return {
    rows: rows.reverse(),
    summary: {
      updates: rows.length,
      fullUpdates,
      deltaUpdates,
      ...(sectionUpdates > 0 && {
        sectionUpdates,
        sectionChanges: Object.fromEntries(sortedSections),
      }),
      ...(pressureTransitions > 0 && { pressureTransitions }),
      ...(Object.keys(pressureCounts).length > 0 && { pressureCounts }),
      totalBytes,
      totalTokens,
      ...(latest && {
        ...(latest.pressure && { latestPressure: latest.pressure }),
        ...(latest.remaining !== undefined && { latestRemaining: latest.remaining }),
        latestFull: latest.full,
      }),
    },
  };
}
