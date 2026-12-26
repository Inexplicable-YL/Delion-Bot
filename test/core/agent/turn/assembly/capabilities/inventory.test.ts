import { expect, it } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { CapabilityInventory } from '../../../../../../src/core/agent/turn/assembly/capabilities/inventory';
import { connectorDigest } from '../../../../../../src/core/capabilities/connector-results';
import {
  bindOrigin,
  ownConnector,
} from '../../../../../../src/core/agent/turn/assembly/capabilities/ownership';
import { CapabilityLifecycle } from '../../../../../../src/core/agent/turn/assembly/capabilities/lifecycle';
import { DelegationLedger } from '../../../../../../src/core/agent/turn/assembly/capabilities/delegation';
function connector(owner: string, name = 'mcp_docs') {
  const tool: ToolDefinition = {
    name,
    label: 'tool',
    description: 'read',
    namespace: { name: 'docs' },
    parameters: { type: 'object' },
    exposure: 'deferred',
    async execute() {
      return { content: [], details: undefined };
    },
  };
  return ownConnector(tool, { server: 'docs', approvalKey: owner, readOnly: true });
}
function inventory(owner = 'one', name = 'mcp_docs') {
  const tool = connector(owner, name);
  const tools = new Map([[name, tool]]);
  return new CapabilityInventory({
    active: tools,
    declarations: tools,
    disabled: new Set(),
    direct: new Set(['run_code']),
  });
}
it('keeps disclosed schemas usable through wrappers only for the original connector authority', () => {
  const source = connector('approved');
  const wrapper = { ...source, execute: source.execute.bind(source) };
  const replacement = connector('different');
  const originalDigest = connectorDigest(source);
  const replacementDigest = connectorDigest(replacement);
  expect(connectorDigest(bindOrigin(source, wrapper))).toBe(originalDigest);
  expect(replacementDigest).not.toBe(originalDigest);
  expect(() => bindOrigin(replacement, wrapper)).toThrow(/ownership mismatch/);
  expect(() => bindOrigin(source, { ...wrapper, name: 'mcp_other' })).toThrow(/ownership mismatch/);
  expect(connectorDigest(wrapper)).toBe(originalDigest);
  expect(connectorDigest(replacement)).toBe(replacementDigest);
});
it('distinguishes changed connector authority without emitting names or configuration', () => {
  const one = inventory('private-owner');
  const next = inventory('other-owner');
  expect(next.compare(one)).toMatchObject({ ownerChanged: 1, replaced: 1 });
  expect(one.snapshot()).toMatchObject({ connectorGroups: 1, verifiedReads: 1, deferred: 1 });
  expect(JSON.stringify(one.snapshot())).not.toMatch(/private-owner|docs/);
  expect(() => inventory('one', 'run_code')).toThrow(/reserved/);
});
it('prevents a losing publisher from replacing a committed inventory', () => {
  const life = new CapabilityLifecycle();
  const input = {
    mode: 'full' as const,
    owner: 'session',
    program: false,
    route: 'model',
    inventory: inventory(),
  };
  const first = life.prepare(input);
  const winner = life.prepare({ ...input, inventory: inventory('winner') });
  winner.commit();
  expect(first.current()).toBe(false);
  expect(first.commit).toThrow(/superseded/);
  expect(life.inventory?.snapshot()).toEqual(inventory('winner').snapshot());
});
it('ties each connector delegation to the approved input, owner, target and one child', () => {
  let catalog = inventory();
  const grants = new DelegationLedger({ lookup: (name) => catalog.get(name), loaded: () => true });
  const parent = { id: 'p', input: { tool_name: 'mcp_docs', arguments: { id: 1 } } };
  const child = { id: 'call', name: 'mcp_docs', input: { id: 1 } };
  expect(grants.authorize(parent)).toBeUndefined();
  parent.input.arguments.id = 2;
  expect(grants.claim('p', { ...child, input: { id: 2 } })).toBe('arguments');
  expect(grants.claim('p', { ...child, name: 'mcp_other' })).toBe('target');
  expect(grants.claim('p', child)).toBeUndefined();
  expect(grants.claim('p', child)).toBe('consumed');
  expect(grants.current('p', 'call', 'mcp_docs')).toBe(true);
  expect(grants.verify('p', 'call', 'mcp_docs', { id: 2 })).toBe('arguments');
  expect(grants.verify('p', 'call', 'mcp_docs', { id: 1 })).toBeUndefined();
  catalog = inventory('other');
  expect(grants.current('p', 'call', 'mcp_docs')).toBe(false);
  grants.release('p');
  expect(grants.claim('p', child)).toBe('scope');
});
