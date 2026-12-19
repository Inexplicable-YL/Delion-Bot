import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import {
  permissionSnapshot,
  projectSnapshot,
  projectToolCatalog,
} from '../../../../src/core/agent/context/request-prefix';

function permission(history: AgentMessage[], content: string, catalog: string) {
  const snapshot = permissionSnapshot(history, content, 'full', 'project', catalog);
  if (snapshot.changed)
    history.push({
      role: 'custom',
      customType: snapshot.type,
      content,
      display: false,
      timestamp: history.length,
      details: snapshot.details,
    });
  return projectToolCatalog(history, catalog, snapshot.details.catalogId, false);
}

it('refreshes live instructions without moving an unchanged catalog or repeating the update on resume', () => {
  const history: AgentMessage[] = [];
  const initial = permission(history, 'original', 'schema');
  history.push({ role: 'user', content: 'next', timestamp: 2 });
  const changed = permission(history, 'updated', 'schema');
  expect(changed.slice(0, initial.length)).toEqual(initial);
  expect(changed.at(-1)).toMatchObject({ content: 'updated' });
  expect(permission(structuredClone(history), 'updated', 'schema')).toEqual(changed);
});

it('projects only the active catalog at its current permission boundary after disabling and restoring tools', () => {
  const history: AgentMessage[] = [];
  permission(history, 'active', 'old');
  const changed = permission(history, 'active', 'new');
  expect(changed.map((message) => 'content' in message && message.content)).toEqual([
    'active',
    'active',
    'new',
  ]);
  const disabled = permission(history, 'restricted', '');
  expect(disabled).toEqual(history);
  const restored = permission(history, 'active', 'new');
  expect(restored.slice(0, disabled.length)).toEqual(disabled);
  expect(restored.at(-1)).toMatchObject({ content: 'new' });
});

it('clears stale project scope and reissues snapshots when a summary cuts their history', () => {
  const history: AgentMessage[] = [];
  permission(history, 'active', 'schema');
  const project = projectSnapshot(history, 'directory')!;
  history.push({
    role: 'custom',
    customType: project.type,
    content: project.content,
    display: false,
    timestamp: 1,
    details: undefined,
  });
  expect(projectSnapshot(history, '')).toBeDefined();
  history.push({ role: 'branchSummary', summary: 'state', fromId: 'origin', timestamp: 2 });
  expect(projectSnapshot(history, 'directory')).toEqual(project);
  expect(permission(history, 'active', 'schema').slice(-2)).toMatchObject([
    { content: 'active' },
    { content: 'schema' },
  ]);
});
