import { describe, expect, it } from 'vitest';
import {
  buildRequestProfile,
  compareProfiles,
  profileRoute,
} from '../../../../src/core/agent/context/request-profile';

const route = {
  id: 'claude-test',
  provider: 'anthropic',
  api: 'anthropic-messages',
};

function body(messages: unknown[], extra: Record<string, unknown> = {}) {
  return {
    model: route.id,
    system: [{ type: 'text', text: 'private system prompt', cache_control: { type: 'ephemeral' } }],
    tools: [
      { name: 'read', description: 'read a file', input_schema: { type: 'object' } },
      { name: 'write', description: 'write a file', input_schema: { type: 'object' } },
    ],
    messages,
    ...extra,
  };
}

describe('request profile', () => {
  it('fingerprints a payload without exposing text', () => {
    const profile = buildRequestProfile(
      route,
      body([
        { role: 'user', content: 'secret request text' },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'private reply text', cache_control: { type: 'ephemeral' } },
            { type: 'tool_use', id: 'call-1', name: 'read', input: { path: '/secret' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'confidential output' }],
        },
      ]),
    );
    expect(profile).toBeDefined();
    expect(profile!.route).toBe(profileRoute(route));
    expect(profile!.tools.map((tool) => tool.name)).toEqual(['read', 'write']);
    expect(profile!.messages.map((message) => message.kind)).toEqual(['text', 'call', 'result']);
    expect(profile!.messages[1]!.toolNames).toEqual(['read']);
    expect(profile!.cacheMarkers).toBe(2);
    expect(profile!.system.cacheMarkers).toBe(1);
    const serialized = JSON.stringify(profile);
    expect(serialized).not.toMatch(
      /secret request|private reply|confidential output|private system/,
    );
  });

  it('falls back to text when block type is absent and rejects non-object payloads', () => {
    const profile = buildRequestProfile(route, {
      messages: [
        { role: 'user', content: [{ text: 'hello' }] },
        { role: 'user', content: 'plain message' },
      ],
      instructions: 'system text',
    });
    expect(profile!.messages.map((message) => message.kind)).toEqual(['text', 'text']);
    expect(profile!.system.blocks).toHaveLength(1);
    expect(buildRequestProfile(route, null)).toBeUndefined();
    expect(buildRequestProfile(route, { messages: 'nope' })).toBeUndefined();
  });

  it('compares appended messages, tool changes, system changes and cache movement', () => {
    const initial = buildRequestProfile(route, body([{ role: 'user', content: 'one' }]))!;
    const appended = buildRequestProfile(
      route,
      body([
        { role: 'user', content: 'one' },
        { role: 'assistant', content: 'two' },
      ]),
    )!;
    const appendDiff = compareProfiles(initial, appended);
    expect(appendDiff).toMatchObject({
      relation: 'append',
      sharedMessages: 1,
      previousMessages: 1,
      currentMessages: 2,
    });
    expect(appendDiff.sharedPrefixPercent).toBeGreaterThan(0);
    expect(appendDiff.sharedPrefixBytes).toBeGreaterThan(
      initial.system.bytes + initial.tools.reduce((sum, tool) => sum + tool.bytes, 0),
    );
    expect(appendDiff.tools).toMatchObject({ added: [], removed: [], changed: [] });
    expect(appendDiff.system?.changed).toBe(false);

    const same = compareProfiles(appended, appended);
    expect(same.relation).toBe('identical');

    const toolsChanged = buildRequestProfile(
      route,
      body(
        [
          { role: 'user', content: 'one' },
          { role: 'assistant', content: 'two' },
        ],
        {
          tools: [
            { name: 'read', description: 'changed read', input_schema: { type: 'object' } },
            { name: 'search', description: 'search', input_schema: { type: 'object' } },
          ],
        },
      ),
    )!;
    const toolDiff = compareProfiles(appended, toolsChanged);
    expect(toolDiff).toMatchObject({
      relation: 'diverged',
      area: 'tools',
      tools: { added: ['search'], removed: ['write'], changed: ['read'] },
      sharedPrefixBytes: 0,
      sharedPrefixPercent: 0,
    });

    const systemChanged = buildRequestProfile(
      route,
      body(
        [
          { role: 'user', content: 'one' },
          { role: 'assistant', content: 'two' },
        ],
        { system: 'different system' },
      ),
    )!;
    const systemDiff = compareProfiles(appended, systemChanged);
    expect(systemDiff).toMatchObject({
      relation: 'diverged',
      area: 'system',
      system: { changed: true, before: 1, after: 1 },
    });
    expect(systemDiff.sharedPrefixBytes).toBe(
      appended.tools.reduce((sum, tool) => sum + tool.bytes, 0),
    );

    const replaced = buildRequestProfile(
      route,
      body([
        { role: 'user', content: 'edited one' },
        { role: 'assistant', content: 'two' },
      ]),
    )!;
    const replaceDiff = compareProfiles(appended, replaced);
    expect(replaceDiff).toMatchObject({
      relation: 'diverged',
      area: 'messages',
      change: 'replaced',
      firstChangedMessage: 0,
      messages: { firstChangedIndex: 0, firstChangedRole: 'user' },
    });

    const truncated = buildRequestProfile(route, body([{ role: 'user', content: 'one' }]))!;
    expect(compareProfiles(appended, truncated)).toMatchObject({
      relation: 'diverged',
      change: 'removed',
      firstChangedMessage: 1,
    });

    const cacheMoved = buildRequestProfile(
      route,
      body([
        { role: 'user', content: 'one', cache_control: { type: 'ephemeral' } },
        { role: 'assistant', content: 'two' },
      ]),
    )!;
    const cacheDiff = compareProfiles(initial, cacheMoved);
    expect(cacheDiff.cache).toBeDefined();
    expect(cacheDiff.cacheMarkers?.relocated || cacheDiff.cacheMarkers?.policyChanged).toBe(true);
  });

  it('treats a cache marker moving to the newest message as an append', () => {
    const marked = (text: string) => [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
    const before = buildRequestProfile(route, body([{ role: 'user', content: marked('one') }]))!;
    const after = buildRequestProfile(
      route,
      body([
        { role: 'user', content: 'one' },
        { role: 'assistant', content: [{ type: 'text', text: 'two' }] },
        { role: 'user', content: marked('three') },
      ]),
    )!;
    expect(compareProfiles(before, after)).toMatchObject({
      relation: 'append',
      cache: 'relocated',
      sharedMessages: 1,
    });
  });

  it('reads Gemini tools and system instructions from the request config', () => {
    const payload = (names: string[], systemInstruction: string) => ({
      model: 'gemini-test',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: names.map((name) => ({ name })) }],
      },
    });
    const before = buildRequestProfile(route, payload(['read'], 'first'))!;
    const toolAdded = buildRequestProfile(route, payload(['read', 'write'], 'first'))!;
    expect(compareProfiles(before, toolAdded)).toMatchObject({
      area: 'tools',
      tools: { added: ['write'], before: 1, after: 2 },
    });
    const systemChanged = buildRequestProfile(route, payload(['read'], 'second'))!;
    expect(compareProfiles(before, systemChanged)).toMatchObject({ area: 'system' });
  });

  it('marks route changes and initial profiles', () => {
    const initial = buildRequestProfile(route, body([{ role: 'user', content: 'one' }]))!;
    expect(compareProfiles(undefined, initial)).toMatchObject({
      relation: 'initial',
      sharedMessages: 0,
    });
    const other = buildRequestProfile(
      { ...route, id: 'claude-other' },
      body([{ role: 'user', content: 'one' }]),
    )!;
    expect(compareProfiles(initial, other)).toMatchObject({
      relation: 'route_change',
      sharedPrefixBytes: 0,
      sharedPrefixPercent: 0,
    });
  });
});
