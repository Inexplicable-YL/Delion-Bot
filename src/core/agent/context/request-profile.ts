import { createHash } from 'node:crypto';
import { z } from 'zod';

const bodySchema = z.record(z.string(), z.unknown());
const messageSchema = z.record(z.string(), z.unknown());

export interface ProfileRoute {
  id: string;
  provider: string;
  api: string;
  baseUrl?: string;
}

export interface RequestBlockProfile {
  kind: string;
  bytes: number;
  digest: string;
  toolName?: string;
  cacheMarkers: number;
}

export interface RequestMessageProfile {
  index: number;
  role: string;
  kind: string;
  blocks: number;
  blockTypes: string[];
  toolNames: string[];
  bytes: number;
  digest: string;
  cacheMarkers: number;
}

export interface RequestToolProfile {
  name: string;
  bytes: number;
  digest: string;
  cacheMarkers: number;
}

export interface RequestSystemProfile {
  blocks: RequestBlockProfile[];
  digest: string;
  bytes: number;
  cacheMarkers: number;
}

export interface RequestProfile {
  route: string;
  provider: string;
  api: string;
  model: string;
  baseUrl?: string;
  tools: RequestToolProfile[];
  toolsDigest: string;
  toolsCacheMarkers: number;
  system: RequestSystemProfile;
  messages: RequestMessageProfile[];
  cachePolicy: string;
  cachePositions: string;
  cacheMarkers: number;
  bodyBytes: number;
}

export interface ProfileToolDiff {
  added: string[];
  removed: string[];
  changed: string[];
  before: number;
  after: number;
}

export interface ProfileSystemDiff {
  changed: boolean;
  blockChanges: number[];
  before: number;
  after: number;
  bytesBefore: number;
  bytesAfter: number;
}

export interface ProfileMessageDiff {
  firstChangedIndex?: number;
  firstChangedRole?: string;
  firstChangedKinds?: string[];
  firstChangedToolNames?: string[];
  previous: number;
  current: number;
  sharedMessages: number;
  sharedBytes: number;
}

export interface ProfileCacheDiff {
  before: number;
  after: number;
  policyChanged: boolean;
  relocated: boolean;
}

export interface DetailedProfileDiff {
  relation: 'initial' | 'route_change' | 'identical' | 'append' | 'diverged';
  area?: 'tools' | 'system' | 'messages';
  cache?: 'relocated' | 'policy_change';
  firstChangedMessage?: number;
  change?: 'removed' | 'replaced';
  sharedMessages: number;
  sharedBytes: number;
  sharedPrefixBytes?: number;
  sharedPrefixPercent?: number;
  previousMessages: number;
  currentMessages: number;
  tools?: ProfileToolDiff;
  system?: ProfileSystemDiff;
  messages?: ProfileMessageDiff;
  cacheMarkers?: ProfileCacheDiff;
  bodyBytesBefore?: number;
  bodyBytesAfter?: number;
}

function fingerprint(value: unknown) {
  const serialized = JSON.stringify(value ?? null);
  return {
    digest: createHash('sha256').update(serialized).digest('base64'),
    bytes: Buffer.byteLength(serialized),
  };
}

function fingerprintDigest(value: unknown) {
  return fingerprint(value).digest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function blockKind(raw: unknown): string {
  if (typeof raw === 'string') return 'text';
  if (!isRecord(raw)) return typeof raw === 'number' ? 'number' : 'unknown';
  const type = typeof raw.type === 'string' && raw.type ? raw.type : undefined;
  if (type) return type;
  if (Object.hasOwn(raw, 'functionCall')) return 'function_call';
  if (Object.hasOwn(raw, 'functionResponse')) return 'function_response';
  if (Object.hasOwn(raw, 'text')) return 'text';
  if (Object.hasOwn(raw, 'image') || Object.hasOwn(raw, 'inlineData')) return 'image';
  if (Object.hasOwn(raw, 'tool_use')) return 'tool_use';
  if (Object.hasOwn(raw, 'tool_result')) return 'tool_result';
  return 'unknown';
}

function blockToolName(raw: unknown) {
  if (!isRecord(raw)) return undefined;
  const direct = raw.name ?? raw.toolName ?? raw.tool_name;
  if (typeof direct === 'string' && direct) return direct;
  const fn = raw.function;
  if (isRecord(fn) && typeof fn.name === 'string' && fn.name) return fn.name;
  const call = raw.functionCall;
  if (isRecord(call) && typeof call.name === 'string' && call.name) return call.name;
  const toolCall = raw.toolCall;
  if (isRecord(toolCall) && typeof toolCall.name === 'string' && toolCall.name)
    return toolCall.name;
  return undefined;
}

function hasCacheControl(raw: unknown) {
  if (!isRecord(raw)) return false;
  if (Object.hasOwn(raw, 'cache_control')) return true;
  for (const key of ['content', 'parts']) {
    const nested = raw[key];
    if (
      Array.isArray(nested) &&
      nested.some((item) => isRecord(item) && Object.hasOwn(item, 'cache_control'))
    )
      return true;
  }
  return false;
}

function cacheControlValue(raw: unknown): unknown {
  if (!isRecord(raw) || !Object.hasOwn(raw, 'cache_control')) return undefined;
  const control = raw.cache_control;
  if (!isRecord(control)) return control;
  return Object.keys(control)
    .sort()
    .map((key) => [key, control[key]]);
}

function collectCacheMarkers(value: unknown, area: string, path: string, state: CacheState) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries())
      collectCacheMarkers(item, area, `${path}/${index}`, state);
    return;
  }
  if (!isRecord(value)) return;
  const control = cacheControlValue(value);
  if (control !== undefined) {
    const id = fingerprintDigest([area, control]);
    state.policy.push(id);
    state.positions.push(`${path}:${id}`);
    state.count++;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'cache_control') continue;
    if (Array.isArray(child) || isRecord(child))
      collectCacheMarkers(child, area, `${path}/${key}`, state);
  }
}

interface CacheState {
  policy: string[];
  positions: string[];
  count: number;
}

function withoutCacheControl(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const { cache_control: _, ...rest } = raw;
  for (const key of ['content', 'parts']) {
    const nested = rest[key];
    if (!Array.isArray(nested)) continue;
    const [first] = nested;
    rest[key] =
      nested.length === 1 && isRecord(first) && first.type === 'text'
        ? first.text
        : nested.map(withoutCacheControl);
  }
  return rest;
}

function blockProfile(raw: unknown): RequestBlockProfile {
  const meta = fingerprint(withoutCacheControl(raw));
  const kind = blockKind(raw);
  const toolName = blockToolName(raw);
  return {
    kind,
    bytes: meta.bytes,
    digest: meta.digest,
    ...(toolName && { toolName }),
    cacheMarkers: hasCacheControl(raw) ? 1 : 0,
  };
}

function messageProfile(raw: unknown, index: number): RequestMessageProfile {
  const record = isRecord(raw) ? raw : {};
  const role = typeof record.role === 'string' ? record.role : 'unknown';
  const content = record.content ?? record.parts ?? record.text;
  const blocks: RequestBlockProfile[] = [];
  if (typeof content === 'string') blocks.push(blockProfile(content));
  else if (Array.isArray(content)) for (const item of content) blocks.push(blockProfile(item));
  else if (content !== undefined) blocks.push(blockProfile(content));
  if (!blocks.length && record.parts !== content) {
    for (const item of Array.isArray(record.parts) ? record.parts : [])
      blocks.push(blockProfile(item));
  }
  const toolNames = [
    ...new Set(blocks.flatMap((block) => (block.toolName ? [block.toolName] : []))),
  ];
  const kind =
    blocks.length > 0
      ? blocks.some((block) => block.kind === 'tool_use' || block.kind === 'function_call')
        ? 'call'
        : blocks.some((block) => block.kind === 'tool_result' || block.kind === 'function_response')
          ? 'result'
          : blocks[0]!.kind
      : role;
  const meta = fingerprint(withoutCacheControl(raw));
  return {
    index,
    role,
    kind,
    blocks: blocks.length,
    blockTypes: [...new Set(blocks.map((block) => block.kind))].slice(0, 8),
    toolNames: toolNames.slice(0, 12),
    bytes: meta.bytes,
    digest: meta.digest,
    cacheMarkers: blocks.reduce((sum, block) => sum + block.cacheMarkers, 0),
  };
}

function toolProfile(raw: unknown, index: number): RequestToolProfile {
  const record = isRecord(raw) ? raw : {};
  const nested = isRecord(record.function) ? record.function : undefined;
  const name =
    typeof record.name === 'string'
      ? record.name
      : nested && typeof nested.name === 'string'
        ? nested.name
        : `tool-${index}`;
  const meta = fingerprint(withoutCacheControl(raw));
  return {
    name,
    bytes: meta.bytes,
    digest: meta.digest,
    cacheMarkers: hasCacheControl(raw) ? 1 : 0,
  };
}

function systemProfile(raw: unknown): RequestSystemProfile {
  const blocks: RequestBlockProfile[] = [];
  if (typeof raw === 'string') blocks.push(blockProfile(raw));
  else if (Array.isArray(raw)) for (const item of raw) blocks.push(blockProfile(item));
  else if (raw !== undefined && raw !== null) blocks.push(blockProfile(raw));
  return {
    blocks,
    digest: fingerprintDigest(blocks.map((block) => block.digest)),
    bytes: blocks.reduce((sum, block) => sum + block.bytes, 0),
    cacheMarkers: blocks.reduce((sum, block) => sum + block.cacheMarkers, 0),
  };
}

export function profileRoute(route: ProfileRoute) {
  return fingerprintDigest([route.provider, route.api, route.id, route.baseUrl ?? '']);
}

export function buildRequestProfile(
  route: ProfileRoute,
  payload: unknown,
): RequestProfile | undefined {
  const parsed = bodySchema.safeParse(payload);
  if (!parsed.success) return undefined;
  const body = parsed.data;
  const rawMessages = body.messages ?? body.input ?? body.contents;
  if (!Array.isArray(rawMessages)) return undefined;
  const config = isRecord(body.config) ? body.config : body;
  const declared = body.tools ?? config.tools;
  const rawTools = (Array.isArray(declared) ? declared : []).flatMap((tool) =>
    isRecord(tool) && Array.isArray(tool.functionDeclarations) ? tool.functionDeclarations : [tool],
  );
  const rawSystem = body.system ?? body.instructions ?? config.systemInstruction;
  const cache: CacheState = { policy: [], positions: [], count: 0 };
  collectCacheMarkers(body, 'body', '$', cache);
  const tools = rawTools.map(toolProfile);
  const system = systemProfile(rawSystem);
  const messages = rawMessages.map((message, index) => {
    const schema = messageSchema.safeParse(message);
    return messageProfile(schema.success ? schema.data : message, index);
  });
  return {
    route: profileRoute(route),
    provider: route.provider,
    api: route.api,
    model: route.id,
    ...(route.baseUrl && { baseUrl: route.baseUrl }),
    tools,
    toolsDigest: fingerprintDigest(tools.map(({ name, digest }) => [name, digest])),
    toolsCacheMarkers: tools.reduce((sum, tool) => sum + tool.cacheMarkers, 0),
    system,
    messages,
    cachePolicy: fingerprintDigest(cache.policy.sort()),
    cachePositions: fingerprintDigest(cache.positions.sort()),
    cacheMarkers: cache.count,
    bodyBytes: fingerprint(body).bytes,
  };
}

function toolDiff(previous: RequestProfile, current: RequestProfile): ProfileToolDiff {
  const before = new Map(previous.tools.map((tool) => [tool.name, tool]));
  const after = new Map(current.tools.map((tool) => [tool.name, tool]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [name, tool] of after) {
    const earlier = before.get(name);
    if (!earlier) added.push(name);
    else if (earlier.digest !== tool.digest) changed.push(name);
  }
  for (const name of before.keys()) if (!after.has(name)) removed.push(name);
  return {
    added: added.slice(0, 12),
    removed: removed.slice(0, 12),
    changed: changed.slice(0, 12),
    before: previous.tools.length,
    after: current.tools.length,
  };
}

function systemDiff(previous: RequestProfile, current: RequestProfile): ProfileSystemDiff {
  const blockChanges: number[] = [];
  const count = Math.max(previous.system.blocks.length, current.system.blocks.length);
  for (let index = 0; index < count; index++) {
    const left = previous.system.blocks[index];
    const right = current.system.blocks[index];
    if (!left || !right || left.digest !== right.digest) blockChanges.push(index);
  }
  return {
    changed: previous.system.digest !== current.system.digest,
    blockChanges: blockChanges.slice(0, 12),
    before: previous.system.blocks.length,
    after: current.system.blocks.length,
    bytesBefore: previous.system.bytes,
    bytesAfter: current.system.bytes,
  };
}

function messageDiff(
  previous: RequestProfile,
  current: RequestProfile,
  result: DetailedProfileDiff,
) {
  for (const [index, message] of previous.messages.entries()) {
    const next = current.messages[index];
    if (!next || message.digest !== next.digest) {
      result.firstChangedMessage = index;
      result.change = next ? 'replaced' : 'removed';
      return {
        firstChangedIndex: index,
        firstChangedRole: next?.role ?? message.role,
        firstChangedKinds: [...new Set([...message.blockTypes, ...(next?.blockTypes ?? [])])].slice(
          0,
          8,
        ),
        firstChangedToolNames: [
          ...new Set([...message.toolNames, ...(next?.toolNames ?? [])]),
        ].slice(0, 12),
        previous: previous.messages.length,
        current: current.messages.length,
        sharedMessages: result.sharedMessages,
        sharedBytes: result.sharedBytes,
      };
    }
    result.sharedMessages++;
    result.sharedBytes += message.bytes;
  }
  return {
    ...(result.firstChangedMessage !== undefined && {
      firstChangedIndex: result.firstChangedMessage,
    }),
    previous: previous.messages.length,
    current: current.messages.length,
    sharedMessages: result.sharedMessages,
    sharedBytes: result.sharedBytes,
  };
}

export function compareProfiles(
  previous: RequestProfile | undefined,
  current: RequestProfile,
): DetailedProfileDiff {
  const result: DetailedProfileDiff = {
    relation: 'initial',
    sharedMessages: 0,
    sharedBytes: 0,
    previousMessages: previous?.messages.length ?? 0,
    currentMessages: current.messages.length,
    ...(previous && { bodyBytesBefore: previous.bodyBytes }),
    bodyBytesAfter: current.bodyBytes,
  };
  if (!previous) return result;
  const policyChanged = previous.cachePolicy !== current.cachePolicy;
  const positioned = previous.cachePositions !== current.cachePositions;
  const cacheMarkers: ProfileCacheDiff = {
    before: previous.cacheMarkers,
    after: current.cacheMarkers,
    policyChanged,
    relocated: !policyChanged && positioned,
  };
  const sharedPrefix = (bytes: number) => {
    result.sharedPrefixBytes = bytes;
    result.sharedPrefixPercent =
      previous.bodyBytes > 0 ? Math.round((bytes * 100) / previous.bodyBytes) : 0;
  };
  if (policyChanged) result.cache = 'policy_change';
  else if (positioned) result.cache = 'relocated';
  if (previous.route !== current.route) {
    result.relation = 'route_change';
    result.cacheMarkers = cacheMarkers;
    sharedPrefix(0);
    return result;
  }
  const tools = toolDiff(previous, current);
  if (previous.toolsDigest !== current.toolsDigest) {
    result.relation = 'diverged';
    result.area = 'tools';
    result.tools = tools;
    result.system = systemDiff(previous, current);
    result.cacheMarkers = cacheMarkers;
    sharedPrefix(0);
    return result;
  }
  const toolsBytes = previous.tools.reduce((sum, tool) => sum + tool.bytes, 0);
  const system = systemDiff(previous, current);
  if (previous.system.digest !== current.system.digest) {
    result.relation = 'diverged';
    result.area = 'system';
    result.tools = tools;
    result.system = system;
    result.cacheMarkers = cacheMarkers;
    sharedPrefix(toolsBytes);
    return result;
  }
  const messages = messageDiff(previous, current, result);
  result.messages = messages;
  if (result.area === 'messages' || result.change) {
    result.relation = 'diverged';
    result.area = 'messages';
  } else {
    result.relation = previous.messages.length === current.messages.length ? 'identical' : 'append';
  }
  result.tools = tools;
  result.system = system;
  result.cacheMarkers = cacheMarkers;
  sharedPrefix(toolsBytes + previous.system.bytes + result.sharedBytes);
  return result;
}
