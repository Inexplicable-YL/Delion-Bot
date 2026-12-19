import { mergeTaskFacts, type TaskFacts } from '../../tools/execution-facts';
import { accessAddress } from './files';
import type { Operation } from './operations';

interface Observation {
  facts: TaskFacts;
  latest: Operation;
  origin?: Operation;
  report?: Operation;
  observations: number;
  transitions: number;
}

export function taskHistory(operations: Iterable<Operation>) {
  const tasks = new Map<string, Observation>();
  function record(item: Operation, next: TaskFacts) {
    const previous = tasks.get(next.taskId);
    const facts = mergeTaskFacts(previous?.facts, next);
    const stateChanged = previous && previous.facts.status !== facts.status;
    const started = item.tool === 'task' || item.tool === 'command';
    const report = item.tool === 'task_output' && item.ref && next.status === facts.status;
    const observation: Observation = {
      facts,
      latest: next.status === facts.status ? item : (previous?.latest ?? item),
      origin: started ? item : previous?.origin,
      report: report ? item : previous?.report,
      observations: (previous?.observations ?? 0) + 1,
      transitions: (previous?.transitions ?? 0) + (stateChanged ? 1 : 0),
    };
    tasks.delete(next.taskId);
    tasks.set(next.taskId, observation);
  }
  for (const item of operations) {
    const facts = item.facts;
    if (!facts) continue;
    if (facts.task) record(item, facts.task);
    if (facts.taskPage) for (const task of facts.taskPage) record(item, task);
    if (facts.command?.taskId) {
      record(item, {
        taskId: facts.command.taskId,
        status: 'running',
        kind: 'bash',
      });
    }
  }
  return tasks;
}

export function taskSummary(state: Observation) {
  const { facts, origin, report, observations, transitions } = state;
  return {
    ...facts,
    observations,
    transitions,
    ...(origin && { startedAt: origin.timestamp, origin: accessAddress(origin) }),
    ...(report && { lastReadAt: report.timestamp, report: accessAddress(report) }),
  };
}
