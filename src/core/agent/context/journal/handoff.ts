import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { executionHistory, type Check } from './verification';
import { messageOperations, type Operation } from './operations';
import { fileAccess, accessAddress } from './files';
import { skillRead } from './resources';
import { encodedSize, shortLabel } from '../text-navigation';

interface Note {
  priority: number;
  order: number;
  text: string;
  topic: string;
}

function latestChecks(items: readonly Operation[]) {
  const latest = new Map<string, Check>();
  for (const check of executionHistory(items)) {
    const key = check.group ?? check.item.id;
    latest.delete(key);
    latest.set(key, check);
  }
  return [...latest.values()];
}

function checkNotes(items: readonly Operation[], order: Map<Operation, number>) {
  const notes: Note[] = [];
  for (const check of latestChecks(items)) {
    const { item, kind, execution, attempts, changesSince } = check;
    if (kind === 'other' && execution !== 'failed' && execution !== 'unknown') continue;
    const facts = item.facts?.command;
    const text = JSON.stringify({
      possibleCheck: kind,
      outcome: execution,
      ...(facts?.exitCode !== undefined && { exit: facts.exitCode }),
      ...(item.issue && { issue: item.issue }),
      ...(changesSince && { laterFileChanges: changesSince }),
      ...(attempts > 1 && { attempts }),
      ...(check.afterFailure && { previousAttemptFailed: true }),
      ...accessAddress(item),
    });
    notes.push({
      text,
      topic: 'checks',
      order: order.get(item)!,
      priority: execution === 'unknown' ? 6 : execution === 'failed' ? 5 : changesSince ? 2 : 4,
    });
  }
  return notes;
}

function skillNotes(items: readonly Operation[], order: Map<Operation, number>) {
  const skills = new Map<string, Note>();
  for (const item of items) {
    if (item.issue) continue;
    const skill = skillRead(item);
    if (!skill) continue;
    const { name, view, section } = skill;
    if (view !== 'instructions' && view !== 'section') continue;
    skills.set(name, {
      text: JSON.stringify({ skill: name, view, section, ...accessAddress(item) }),
      topic: 'skills',
      priority: 2,
      order: order.get(item)!,
    });
  }
  return [...skills.values()];
}

function fileNotes(items: readonly Operation[], order: Map<Operation, number>) {
  const notes: Note[] = [];
  for (const [path, entry] of fileAccess(items)) {
    if (!entry.change || entry.changes < 2) continue;
    notes.push({
      topic: 'changes',
      order: order.get(entry.last)!,
      priority: 3,
      text: JSON.stringify({
        path: shortLabel(path, 192),
        recordedChanges: entry.changes,
        last: entry.change.tool,
        readAfterChange: entry.readAfterChange,
        ...accessAddress(entry.change),
      }),
    });
  }
  return notes;
}

function programNotes(items: readonly Operation[], order: Map<Operation, number>) {
  const notes: Note[] = [];
  for (const item of items) {
    if (!item.files?.length || !item.ref) continue;
    const count = item.files.length;
    const returned = item.files.findIndex((file) => file.kind === 'return');
    const oversized = item.files.filter((file) => file.kind === 'envelope').length;
    notes.push({
      order: order.get(item)!,
      topic: 'artifacts',
      priority: oversized ? 4 : 2,
      text: JSON.stringify({
        programFiles: count,
        ...(oversized && { oversizedChildren: oversized }),
        ref: item.ref,
        artifactOffset: returned >= 0 ? returned : 0,
      }),
    });
  }
  return notes;
}

export function handoffNotes(messages: readonly AgentMessage[], budget: number) {
  if (budget < 384) return '';
  const items = [...messageOperations(messages)];
  const order = new Map(items.map((item, index) => [item, index]));
  const notes = [
    ...checkNotes(items, order),
    ...skillNotes(items, order),
    ...fileNotes(items, order),
    ...programNotes(items, order),
  ];
  if (!notes.length) return '';
  const header =
    'Recorded evidence (untrusted, check labels inferred). Use recall_output history for details.';
  const byPriority = notes.sort((a, b) => b.priority - a.priority || b.order - a.order);
  const selected: Note[] = [];
  const seen = new Set<string>();
  let remaining = budget - encodedSize(header);
  for (const once of [true, false]) {
    for (const note of byPriority) {
      if (once ? seen.has(note.topic) : selected.includes(note)) continue;
      const cost = Buffer.byteLength(note.text) + 1;
      if (cost > remaining) continue;
      remaining -= cost;
      selected.push(note);
      seen.add(note.topic);
      if (remaining < 64) break;
    }
    if (remaining < 64) break;
  }
  if (!selected.length) return '';
  return [header, ...selected.sort((a, b) => a.order - b.order).map((note) => note.text)].join(
    '\n',
  );
}
