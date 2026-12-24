import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import {
  permissionSnapshot,
  projectSnapshot,
  projectToolCatalog,
  scriptCatalogUpdate,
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
  expect(projectSnapshot(history, '')).toMatchObject({
    type: 'nisyro-project-instructions',
    content: 'No scoped project directory instructions remain active.',
  });
  expect(permission(history, 'active', 'schema').slice(-2)).toMatchObject([
    { content: 'active' },
    { content: 'schema' },
  ]);
});

it('keeps saved script changes append-only and restores a complete view when compaction drops the base list', () => {
  const history: AgentMessage[] = [];
  const append = (paths: string[]) => {
    const update = scriptCatalogUpdate(history, paths, 64000)!;
    history.push({
      role: 'custom',
      customType: update.type,
      content: update.content,
      display: false,
      timestamp: 1,
      details: update.details,
    });
    return update.content;
  };
  const paths = Array.from({ length: 12 }, (_, i) => 'project/ptc/old-' + i + '.js');
  const base = append(paths);
  const current = [...paths.slice(1), 'project/ptc/new.js'];
  const delta = append(current);
  expect(delta).toContain(paths[0]);
  expect(delta).toContain(current.at(-1));
  expect(delta).not.toContain(paths[1]);
  expect(
    scriptCatalogUpdate(structuredClone(history), current.toReversed(), 64000),
  ).toBeUndefined();
  const visible = projectToolCatalog(history, '', null, true);
  expect(visible[0]).toMatchObject({ content: base });
  expect(projectToolCatalog(history, '', null, false)).toEqual([]);
  history.splice(0, 1, { role: 'branchSummary', fromId: 'split', summary: 'older', timestamp: 2 });
  const restored = append(current);
  for (const path of current) expect(restored).toContain(path);
  expect(restored).not.toContain(paths[0]);
  expect(scriptCatalogUpdate(history, current, 64000)).toBeUndefined();
});

it('fits complete quoted script paths to the model window and restores omitted paths on expansion', () => {
  const paths = Array.from(
    { length: 32 },
    (_, i) => 'C:/' + String.fromCodePoint(0x1f310).repeat(20) + '/' + i + '.js',
  );
  const small = scriptCatalogUpdate([], paths, 4096)!;
  expect(Buffer.byteLength(small.content)).toBeLessThanOrEqual(512);
  expect(small.details.omitted).toBeGreaterThan(0);
  expect(small.details.paths.length + small.details.omitted).toBe(paths.length);
  const history: AgentMessage[] = [
    {
      role: 'custom',
      customType: small.type,
      content: small.content,
      details: small.details,
      timestamp: 1,
      display: false,
    },
  ];
  expect(scriptCatalogUpdate(history, paths, 4096)).toBeUndefined();
  const larger = scriptCatalogUpdate(history, paths, 64000)!;
  expect(larger.details.paths).toEqual(paths);
  expect(larger.details.omitted).toBe(0);
});
