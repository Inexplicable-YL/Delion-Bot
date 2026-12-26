import { taskControls, type TaskParent } from '../../../src/core/agent/tasks/tasks';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { programTruncation } from '../../../src/core/capabilities/run-code-output';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CommandOutput,
  commandOutputDirectory,
} from '../../../src/core/agent/sandbox/command-output';
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { expect, it, vi } from 'vitest';
import {
  createRunCodeTool,
  PENDING_IMAGE_COUNT,
  runCodeCatalog,
} from '../../../src/core/capabilities/run-code';
import { createToolDisclosure } from '../../../src/core/capabilities/tool-search';
import { provideTestHostPorts } from '../host-mock';

provideTestHostPorts({});

const disclosure = createToolDisclosure();
const runCodeTool = createRunCodeTool('program-test', disclosure);
const executeTool = vi.fn();
const context: Pick<ExtensionToolContext, 'tools' | 'executeTool'> = {
  tools: [
    'read',
    'write',
    'command',
    'task_list',
    'task_output',
    'mcp_demo',
    'ask_user',
    'task',
    'exit_plan_mode',
    'run_code',
    'read_skill',
    'get_goal',
    'update_goal',
  ].map((name) => ({
    name,
    label: name,
    description: name,
    parameters: { type: 'object' },
    execute: vi.fn(),
  })),
  executeTool,
};
function run(code: string, signal?: AbortSignal, timeout?: number) {
  return runCodeTool.execute(
    'program',
    { code, timeout },
    signal,
    undefined,
    context as ExtensionToolContext,
  );
}

it('keeps argument constraints and alternative required fields in the program catalog', () => {
  const catalog = runCodeCatalog([
    {
      name: 'lookup',
      label: 'lookup',
      description: 'Lookup\nPass exactly one identifier.',
      execute: vi.fn(),
      parameters: {
        type: 'object',
        properties: {
          id: { type: ['integer', 'null'], minimum: 1, maximum: 42 },
          path: { type: 'string', pattern: '^/', minLength: 2 },
          wait: { type: 'number', exclusiveMinimum: 0, description: 'Defaults to 120 seconds.' },
        },
        required: ['wait'],
        oneOf: [{ required: ['id'] }, { required: ['path'] }],
      } as ToolDefinition['parameters'],
    },
  ]);
  expect(catalog).toContain('id?:integer|null');
  expect(catalog).toContain('minimum=1 maximum=42');
  expect(catalog).toContain('pattern="^/"');
  expect(catalog).toContain('wait:number [exclusiveMinimum=0 Defaults to 120 seconds.]');
  expect(catalog).toContain('oneOf({id:unknown}|{path:unknown})');
  expect(catalog).toContain('Pass exactly one identifier.');
});

it('only exposes available program tools without Node access', async () => {
  const result = await run(
    'return [Object.keys(tools), typeof process, typeof require, typeof fetch]',
  );
  expect(result.content).toEqual([
    {
      type: 'text',
      text: '[["read","write","command","task_list","task_output","mcp_demo"],"undefined","undefined","undefined"]',
    },
  ]);
  expect(executeTool).not.toHaveBeenCalled();
});

it('keeps successful deployments even when the program omits them from its return value', async () => {
  const siteDeployments = [
    {
      siteId: 'site-1',
      mode: 'created',
      entry: '/site/index.html',
      urls: ['https://demo.example'],
    },
  ];
  const deploymentContext: Pick<ExtensionToolContext, 'tools' | 'executeTool'> = {
    tools: [{ ...context.tools[0]!, name: 'site_deploy' }],
    executeTool: vi.fn().mockResolvedValue({
      toolCall: { id: 'deploy' },
      isError: false,
      result: { content: [{ type: 'text', text: '{}' }], details: { siteDeployments } },
    }),
  };
  const result = await runCodeTool.execute(
    'program',
    { code: 'await tools.site_deploy({}); return "done"' },
    undefined,
    undefined,
    deploymentContext as ExtensionToolContext,
  );
  expect(result.details).toMatchObject({ siteDeployments });
});

it('serializes mutations and exposes structured, JSON and text results', async () => {
  const events: string[] = [];
  executeTool.mockImplementation(async (name: string) => {
    events.push(name);
    await Promise.resolve();
    events.push('done');
    return {
      toolCall: { id: name },
      isError: false,
      result: {
        content: [
          { type: 'text', text: name === 'task_list' ? '[]' : '/workspace/file' },
          ...(name === 'mcp_demo' ? [{ type: 'text', text: JSON.stringify({ count: 3 }) }] : []),
        ],
        ...(name === 'mcp_demo' && { structuredContent: { count: 3 } }),
      },
    };
  });
  const result = await run(`
    const [path, info, tasks] = await Promise.all([
      tools.write({path:'file',content:'a'.repeat(10000)}), tools.mcp_demo({}), tools.task_list()
    ]);
    return [path.data, info.data.count, info.text, tasks.data.length];`);
  expect(result.content).toEqual([
    { type: 'text', text: '["/workspace/file",3,"/workspace/file",0]' },
  ]);
  expect(events).toEqual(['write', 'done', 'mcp_demo', 'done', 'task_list', 'done']);
});

it('terminates the program when a nested call stops the turn', async () => {
  executeTool.mockReset().mockResolvedValue({
    toolCall: { id: 'stop' },
    isError: true,
    result: { content: [{ type: 'text', text: 'stop' }], terminate: true },
  });
  const result = await run('await tools.read({}); await tools.write({}); return "continued"');
  expect(result).toMatchObject({ isError: true, terminate: true });
  expect(executeTool).toHaveBeenCalledTimes(1);
});

it('allows large generated writes and returns a typed refusal above the argument budget', async () => {
  executeTool
    .mockReset()
    .mockResolvedValueOnce({ toolCall: { id: 'write' }, isError: false, result: { content: [] } });
  const result = await run(
    'return [(await tools.write({content:"x".repeat(300000)})).isError,(await tools.write({content:"x".repeat(2100000)})).error.code]',
  );
  expect(result.content).toMatchObject([
    { text: JSON.stringify([false, 'PTC_ARGUMENTS_TOO_LARGE']) },
  ]);
  expect(executeTool).toHaveBeenCalledTimes(1);
});

it('attaches images in call order and keeps connector data available to the program', async () => {
  const second = Promise.withResolvers<void>();
  const images = ['first', 'second', 'connector'].map((data) => ({
    type: 'image',
    mimeType: 'image/png',
    data,
  }));
  executeTool.mockImplementation(async (name: string, { path }: { path?: string }) => {
    if (path === 'first') await second.promise;
    if (path === 'second') second.resolve();
    return {
      toolCall: { id: path ?? name },
      isError: false,
      result: path
        ? { content: [images[path === 'first' ? 0 : 1]] }
        : {
            content: [{ type: 'text', text: 'preview' }, images[2]],
            structuredContent: { count: 3 },
          },
    };
  });
  const result = await run(`
    await Promise.all([tools.read({path:'first'}), tools.read({path:'second'})]);
    return (await tools.mcp_demo()).data.count;`);
  expect(result.content).toEqual([{ type: 'text', text: '3' }, ...images]);
  expect(result.isError).toBe(false);
});

it('reports omitted tool images when the model accepts fewer images or only text', async () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' };
  executeTool.mockResolvedValue({
    toolCall: { id: 'demo' },
    isError: false,
    result: { content: [image, image] },
  });
  for (const count of [0, 1]) {
    const model = {
      input: count ? ['text', 'image'] : ['text'],
      inputLimits: { images: { maxPerMessage: 1 } },
    };
    const result = await runCodeTool.execute(
      'program',
      { code: 'await tools.mcp_demo(); return 1' },
      undefined,
      undefined,
      { ...context, model } as ExtensionToolContext,
    );
    expect(result.content.filter((block) => block.type === 'image')).toHaveLength(count);
    expect(result.content.filter((block) => block.type === 'text')).toEqual([
      { type: 'text', text: '1' },
      { type: 'text', text: expect.any(String) },
    ]);
  }
});

it('deducts images already in the request from the program image budget', async () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' };
  executeTool.mockReset().mockResolvedValue({
    toolCall: { id: 'demo' },
    isError: false,
    result: { content: [image, image, image] },
  });
  const messages: unknown[] = [
    { role: 'user', content: [{ type: 'text', text: 'describe' }, image] },
    { role: 'toolResult', content: [image, image] },
  ];
  const requestContext = {
    ...context,
    model: {
      input: ['text', 'image'],
      inputLimits: { images: { maxPerMessage: 6, maxPerRequest: 4 } },
    },
    sessionManager: { buildSessionProjection: () => ({ messages }) },
  } as ExtensionToolContext;
  const first = await runCodeTool.execute(
    'program-budget',
    { code: 'await tools.mcp_demo(); return 1' },
    undefined,
    undefined,
    requestContext,
  );
  expect(first.content.filter((block) => block.type === 'image')).toHaveLength(1);
  expect(first.content.at(-1)).toMatchObject({
    type: 'text',
    text: expect.stringContaining('after the first 1'),
  });
  messages.push({ role: 'toolResult', content: first.content });
  const second = await runCodeTool.execute(
    'program-budget',
    { code: 'await tools.mcp_demo(); return 2' },
    undefined,
    undefined,
    requestContext,
  );
  expect(second.content.filter((block) => block.type === 'image')).toHaveLength(0);
  expect(second.content.at(-1)).toMatchObject({
    type: 'text',
    text: expect.stringContaining('no remaining image capacity'),
  });
});

it('deducts images queued during a program from the next request budget', async () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' };
  let queued = 0;
  executeTool.mockReset().mockImplementation(async () => {
    queued++;
    return { toolCall: { id: 'demo' }, isError: false, result: { content: [image, image] } };
  });
  const messages: unknown[] = [{ role: 'user', content: [image, image] }];
  const requestContext = {
    ...context,
    model: {
      input: ['text', 'image'],
      inputLimits: { images: { maxPerMessage: 6, maxPerRequest: 4 } },
    },
    sessionManager: { buildSessionProjection: () => ({ messages }) },
  } as ExtensionToolContext;
  const result = await runCodeTool.execute(
    'program-queued-images',
    { code: 'await tools.mcp_demo(); return 1' },
    undefined,
    undefined,
    Object.assign(requestContext, { [PENDING_IMAGE_COUNT]: () => queued }),
  );
  expect(result.content.filter((block) => block.type === 'image')).toHaveLength(1);
  expect(result.content.at(-1)).toMatchObject({
    type: 'text',
    text: expect.stringContaining('after the first 1'),
  });
});

it('commits bounded JSON copies only on successful completion in the same session', async () => {
  expect((await run(`store("items", [1], "results"); load("items").push(2)`)).isError).toBe(false);
  expect((await run(`store("items", [2]); throw Error("stop")`)).isError).toBe(true);
  expect((await run(`store("items", "a".repeat(2097152))`)).isError).toBe(true);
  expect((await run(`return [load(), load("items"), typeof load("missing")]`)).content).toEqual([
    { type: 'text', text: '[{"items":"results"},[1],"undefined"]' },
  ]);
  const other = await createRunCodeTool('other', createToolDisclosure()).execute(
    'other',
    { code: 'return load()' },
    undefined,
    undefined,
    context as ExtensionToolContext,
  );
  expect(other.content).toEqual([{ type: 'text', text: '{}' }]);
});

it('refuses only excess requests and retains results across a scaled budget', async () => {
  executeTool.mockReset().mockImplementation(async (name: string, { path }: { path: string }) => ({
    toolCall: { id: path },
    isError: path === '0',
    result: { content: [{ type: 'text', text: name }] },
  }));
  const result = await run(
    `
    const reads=await Promise.all(Array.from({length:21},(_,i)=>tools.read({path:String(i)})));
    const denied=await tools.write({path:"late",content:"late"});
    return [reads[0].error.code,reads[19].data,reads[20].error.code,denied.isError,denied.error.toolCallId];`,
    undefined,
    24,
  );
  expect(result.content).toEqual([
    {
      type: 'text',
      text: '["PTC_TOOL_FAILED","read","PTC_TOOL_CALL_LIMIT_EXCEEDED",true,"ptc-22"]',
    },
  ]);
  expect(executeTool).toHaveBeenCalledTimes(20);
});

it('preserves error codes, invalid input and truncation across one program', async () => {
  executeTool
    .mockReset()
    .mockResolvedValueOnce({
      toolCall: { id: 'program/1' },
      isError: true,
      result: {
        content: [{ type: 'text', text: 'denied' }],
        details: { errorCode: 'APPROVAL_REJECTED' },
      },
    })
    .mockResolvedValueOnce({
      toolCall: { id: 'program/2' },
      isError: false,
      result: { content: [], structuredContent: { output_truncated: true } },
    })
    .mockResolvedValueOnce({
      toolCall: { id: 'program/3' },
      isError: false,
      result: { content: [{ type: 'text', text: '[]' }], details: { truncated: true } },
    });
  const result = await run(
    'return [await tools.write({}),await tools.command({}),await tools.read(null),await tools.task_list()]',
  );
  const [output] = result.content;
  if (output?.type !== 'text') throw new Error('Missing result');
  expect(JSON.parse(output.text)).toMatchObject([
    { isError: true, error: { code: 'APPROVAL_REJECTED', toolCallId: 'program/1' } },
    { isError: false, error: null, truncation: { truncated: true } },
    { isError: true, error: { code: 'PTC_INVALID_ARGUMENTS' } },
    { data: [], truncation: { truncated: true } },
  ]);
  expect(executeTool).toHaveBeenCalledTimes(3);
});

it('preserves the timeout code of a nested tool for the program', async () => {
  executeTool.mockReset().mockResolvedValue({
    toolCall: { id: 'program/1' },
    isError: true,
    result: {
      content: [{ type: 'text', text: 'Error: tool call timed out after 10ms' }],
      details: { error: { name: 'ToolTimeoutError', code: 'TOOL_TIMEOUT', timeoutMs: 10 } },
    },
  });
  const result = await run('return (await tools.read({})).error.code');
  expect(result.content).toEqual([{ type: 'text', text: 'TOOL_TIMEOUT' }]);
});

it('keeps structured failure data and images from a nested connector result', async () => {
  const image = { type: 'image' as const, mimeType: 'image/png', data: 'aW1hZ2U=' };
  executeTool.mockReset().mockResolvedValue({
    toolCall: { id: 'connector/1' },
    isError: true,
    result: {
      content: [{ type: 'text', text: 'off\nfalse' }, image],
      structuredContent: false,
      details: { errorCode: 'UPSTREAM_ERROR' },
    },
  });
  const result = await run(
    'const failed = await tools.mcp_demo({}); return [failed.isError, failed.data, failed.error.code]',
  );
  expect(result.content).toEqual([{ type: 'text', text: '[true,false,"UPSTREAM_ERROR"]' }, image]);
});

it('fills released parallel slots without letting later reads overtake a waiting write', async () => {
  const first = Promise.withResolvers<void>();
  const events: string[] = [];
  let active = 0;
  let peak = 0;
  executeTool.mockImplementation(async (name: string, { path }: { path: string }) => {
    events.push(name + path);
    peak = Math.max(peak, ++active);
    if (path === '0') await first.promise;
    if (path === '16') first.resolve();
    await Promise.resolve();
    active--;
    events.push('done' + path);
    return {
      toolCall: { id: path },
      isError: false,
      result: { content: [{ type: 'text', text: path }] },
    };
  });
  const result = await run(
    `return Promise.all([...Array.from({length:17},(_,i)=>tools.read({path:String(i)})),tools.write({path:'w',content:'ok'}),tools.read({path:'last'})])`,
  );
  expect(result.isError).toBe(false);
  expect(peak).toBe(16);
  expect(events.indexOf('read16')).toBeLessThan(events.indexOf('done0'));
  expect(events.slice(-4)).toEqual(['writew', 'donew', 'readlast', 'donelast']);
});

it('keeps command output intact inside QuickJS and saves oversized UTF-8 returns separately from display previews', async () => {
  const body = '头' + '文'.repeat(20000) + 'middle' + '😀'.repeat(20000) + '尾';
  executeTool.mockImplementationOnce(async () => {
    const capture = new CommandOutput('program-test');
    capture.append(Buffer.from(body));
    return {
      toolCall: { id: 'command' },
      isError: false,
      result: { content: [{ type: 'text', text: JSON.stringify(await capture.result()) }] },
    };
  });
  const result = await run(
    `const {output}=(await tools.command({command:'sample'})).data; return {data:output,found:output.includes("middle")}`,
  );
  expect(result.isError).toBe(false);
  const preview = (result.details as { previews: Record<string, string> }).previews.command!;
  const content = result.content[0]!;
  if (content.type !== 'text') throw new Error('Expected text');
  const text = content.text;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(65536);
  expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(32768);
  for (const value of [text, preview]) {
    expect(value).toContain('头');
    expect(value).toContain('尾');
    expect(value).not.toMatch(/middle|�/);
    const path = /full_output_path: (.+)\]$/.exec(value)![1]!;
    expect(dirname(path)).toBe(commandOutputDirectory('program-test'));
    const full = JSON.parse(await readFile(path, 'utf8'));
    expect(full).toEqual(value === text ? { data: body, found: true } : { output: body });
  }
  expect(text).toContain('"found":true');
});

it('reuses the saved child output when the program returns it unchanged', async () => {
  const value = 'x'.repeat(70000);
  executeTool.mockImplementationOnce(async () => ({
    toolCall: { id: 'demo' },
    isError: false,
    result: { content: [{ type: 'text', text: value }] },
  }));
  const result = await run('return (await tools.mcp_demo()).data');
  const preview = (result.details as { previews: Record<string, string> }).previews.demo!;
  const path = /full_output_path: (.+)\]$/.exec(preview)![1]!;
  expect(result.content[0]).toMatchObject({ text: expect.stringContaining(path) });
  expect(result.details).toMatchObject({
    savedOutputs: [
      { kind: 'display', tool: 'mcp_demo', callId: 'demo', path },
      { kind: 'return', path },
    ],
  });
});

it('hides on-demand connector tools until tool_search loads them', async () => {
  disclosure.deferred = [{ name: 'mcp_demo' } as ToolDefinition];
  executeTool.mockReset().mockImplementation(async (name: string) => {
    if (name === 'task_list') disclosure.loaded.add('mcp_demo');
    return {
      toolCall: { id: name },
      isError: false,
      result: { content: [{ type: 'text', text: `"${name}"` }] },
    };
  });
  const result = await run(`
    const listed = Object.keys(tools).includes('mcp_demo');
    const before = (await tools.mcp_demo()).error.code;
    await tools.task_list();
    return [listed, before, (await tools.mcp_demo()).data];`);
  expect(result.content).toEqual([
    {
      type: 'text',
      text: '[false,"PTC_TOOL_NOT_LOADED","mcp_demo"]',
    },
  ]);
  expect(executeTool.mock.calls.map(([name]) => name)).toEqual(['task_list', 'mcp_demo']);
  disclosure.deferred = [];
});

it('stops a busy VM without blocking the host', async () => {
  const loop = await run('while(true) {}', undefined, 0.4);
  expect(loop.isError).toBe(true);
});

it('stops without waiting for unresponsive reads and cancels queued commands', async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  executeTool.mockImplementation((_name, _args, { signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    if (signals.length === 2) started.resolve();
    return new Promise(() => {});
  });
  const result = run(
    "return Promise.all([tools.read({path:'a'}),tools.read({path:'b'}),tools.command({command:'echo queued'})])",
    controller.signal,
  );
  await started.promise;
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
});

it('returns the structured timeout result when loading a saved script times out', async () => {
  const loaded = createRunCodeTool(
    'script-timeout-test',
    disclosure,
    (_path, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const result = await loaded.execute(
    'program',
    { path: 'slow.js', timeout: 0.02 },
    undefined,
    undefined,
    context as ExtensionToolContext,
  );
  expect(result).toMatchObject({
    isError: true,
    details: { previews: {}, errorCode: 'RUN_CODE_TIMEOUT' },
    content: [{ text: expect.stringContaining('Program timed out after 0.02s') }],
  });
});

it.each([true, false])(
  'keeps oversized call results readable without replaying the tool (failed=%s)',
  async (isError) => {
    const data = { body: 'x'.repeat(2 * 1024 * 1024), tail: 42 };
    executeTool.mockResolvedValueOnce({
      toolCall: { id: 'large' },
      isError,
      result: {
        content: [{ type: 'text', text: 'summary' }],
        structuredContent: data,
        details: isError ? { errorCode: 'REMOTE_FAILED' } : {},
      },
    });
    const response = await run('return await tools.mcp_demo({})');
    const content = response.content[0]!;
    if (content.type !== 'text') throw Error('Expected text');
    const result = JSON.parse(content.text);
    expect(result).toMatchObject({
      isError: true,
      data: null,
      truncation: { truncated: true },
      error: {
        code: isError ? 'REMOTE_FAILED' : 'PTC_RESULT_TOO_LARGE',
        toolSucceeded: !isError,
        toolCallId: 'large',
      },
    });
    expect(dirname(result.error.full_output_path)).toBe(commandOutputDirectory('program-test'));
    const stored = await readFile(result.error.full_output_path, 'utf8');
    const envelope = JSON.parse(stored);
    expect(envelope.data).toEqual(data);
    expect(envelope.isError).toBe(isError);
    expect(isError ? envelope.error.message : envelope.text).toBe('summary');
    expect(response.details).toMatchObject({
      savedOutputs: [
        {
          kind: 'envelope',
          tool: 'mcp_demo',
          callId: 'large',
          path: result.error.full_output_path,
          bytes: Buffer.byteLength(stored),
        },
      ],
    });
    expect(result.truncation.bytes).toBe(Buffer.byteLength(stored));
    expect(result.truncation.full_output_path).toBe(result.error.full_output_path);
    const preview = (response.details as { previews: Record<string, string> }).previews.large!;
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(32768);
    expect(preview).toContain(result.error.full_output_path);
  },
);

it('passes continuation arguments through QuickJS and stops at the last retained task page', async () => {
  const page = (id: string, data: object) => ({
    result: { content: [{ type: 'text', text: JSON.stringify(data) }] },
    toolCall: { id },
    durationMs: 2,
    isError: false,
  });
  executeTool
    .mockResolvedValueOnce(
      page('first', { output: 'abc', nextOffset: 3, hasMore: true, full_output_path: 'log' }),
    )
    .mockResolvedValueOnce(
      page('last', {
        output: 'def',
        nextOffset: 6,
        hasMore: false,
        output_truncated: true,
        full_output_path: 'log',
      }),
    )
    .mockResolvedValueOnce(
      page('file', { output: 'x', truncated: true, next: { byteOffset: 17 } }),
    );
  const result = await run(`
    const args={taskId:'build',format:'json'};
    const first=await tools.task_output(args);
    const last=await tools.task_output({...args,...first.truncation.next});
    const file=await tools.read({path:first.truncation.full_output_path});
    return [first.truncation,last.truncation,file.truncation];
  `);
  expect(executeTool).toHaveBeenCalledWith(
    'task_output',
    { taskId: 'build', format: 'json', offset: 3 },
    expect.anything(),
  );
  const [output] = result.content;
  if (output?.type !== 'text') throw new Error('Missing result');
  expect(JSON.parse(output.text)).toEqual([
    { truncated: true, hasMore: true, next: { offset: 3 }, full_output_path: 'log' },
    { truncated: true, hasMore: false, full_output_path: 'log' },
    { truncated: true, hasMore: true, next: { byteOffset: 17 } },
  ]);
});

it('reports unawaited calls before dispatch and does not commit program storage', async () => {
  executeTool.mockReset();
  const result = await run(
    `store('partial',1); tools.write({path:'file',content:'private'}); return 'ok';`,
  );
  expect(result.isError).toBe(true);
  expect(result.details).toMatchObject({ errorCode: 'PTC_UNAWAITED_CALLS' });
  const [output] = result.content;
  if (output?.type !== 'text') throw new Error('Missing result');
  expect(JSON.parse(output.text)).toMatchObject({
    unsent: [{ name: 'write', requestId: 1 }],
    queued: [],
    started: [],
  });
  expect(output.text).not.toContain('private');
  expect(executeTool).not.toHaveBeenCalled();
  expect((await run('return typeof load("partial")')).content).toEqual([
    { type: 'text', text: 'undefined' },
  ]);
});

it('separates an interrupted read from a queued write on early return', async () => {
  let pending: AbortSignal | undefined;
  executeTool.mockReset().mockImplementation((_name, { path }, { signal }) => {
    if (path === 'slow') {
      pending = signal;
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    }
    return Promise.resolve({ toolCall: { id: 'done' }, isError: false, result: { content: [] } });
  });
  const result = await run(`
    tools.read({path:'slow'});
    const done=tools.read({path:'ready'});
    tools.write({path:'late',content:'later'});
    await done;
  `);
  const [output] = result.content;
  if (output?.type !== 'text') throw new Error('Missing result');
  expect(JSON.parse(output.text)).toMatchObject({
    unsent: [],
    queued: [{ requestId: 3, name: 'write' }],
    started: [{ requestId: 1, name: 'read' }],
  });
  expect(pending?.aborted).toBe(true);
  expect(executeTool).toHaveBeenCalledTimes(2);
});

it('preserves a thrown error and pending effects after an earlier successful tool call', async () => {
  executeTool
    .mockReset()
    .mockResolvedValueOnce({ toolCall: { id: 'done' }, isError: false, result: { content: [] } });
  const failed = await run(`
    await tools.write({path:'done',content:'saved'});
    tools.write({path:'next',content:'pending'});
    throw new Error('conversion failed');
  `);
  expect(failed.details).toMatchObject({
    errorCode: 'PTC_UNAWAITED_CALLS',
    callCounts: { ok: 1, error: 0, unfinished: 0, queued: 0 },
  });
  const [output] = failed.content;
  if (output?.type !== 'text') throw new Error('Missing result');
  expect(JSON.parse(output.text)).toMatchObject({
    message: expect.stringContaining('conversion failed'),
    unsent: [{ name: 'write', requestId: 2 }],
  });
  expect(executeTool).toHaveBeenCalledTimes(1);
});

it('reclaims UTF-8 storage on replacement and commits deletions only after program success', async () => {
  const isolated = createRunCodeTool('store-test', createToolDisclosure());
  const program = (code: string) =>
    isolated.execute('store', { code }, undefined, undefined, context as ExtensionToolContext);
  const initial = await program('store("note","\u4e2d\u6587","label");return storageUsage()');
  const [text] = initial.content;
  if (text?.type !== 'text') throw new Error('Missing storage usage');
  expect(JSON.parse(text.text)).toMatchObject({ keys: 1, bytes: 17 });
  expect((await program('forget("note");throw Error("rollback")')).isError).toBe(true);
  const result = await program(
    'const prior=load("note");store("note",1);const used=storageUsage().bytes;return [prior,used,forget("note"),forget("note"),storageUsage().bytes]',
  );
  expect(result.content).toEqual([
    { type: 'text', text: JSON.stringify(['\u4e2d\u6587', 5, true, false, 0]) },
  ]);
  expect((await program('return load()')).content).toEqual([{ type: 'text', text: '{}' }]);
});

it('continues a changing unread task listing and separates output matches from text pages', () => {
  const cursor = { startedAt: 73, taskId: 'build' };
  expect(programTruncation('recall_output', { matched: 5, nextOffset: 120 }, {})).toMatchObject({
    hasMore: true,
    next: { offset: 120 },
  });
  expect(programTruncation('task_list', { nextCursor: cursor, nextOffset: 10 }, {})).toMatchObject({
    next: { cursor },
  });
  expect(
    programTruncation('recall_output', { nextMatchOffset: 20000, nextOffset: 4096 }, {}),
  ).toMatchObject({ next: { offset: 20000 }, nextPage: { offset: 4096 } });
  expect(
    programTruncation('recall_output', { matched: true, input: true, nextOffset: 9000 }, {}),
  ).toEqual({
    truncated: true,
    hasMore: false,
    nextPage: { offset: 9000 },
  });
});

it('commits nested task reads only when the enclosing program returns successfully', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'ptc-read-'));
  const path = join(dir.path, 'output.log');
  writeFileSync(path, 'a.a.aaaa');
  const recordState = vi.fn();
  const owner: TaskParent = {
    id: 'program-test',
    publish: () => {},
    deliver: async () => {},
    recordState,
    readTaskRecord: (id) => ({
      id,
      kind: 'bash',
      label: 'test',
      status: 'completed',
      startedAt: 1,
      finishedAt: 2,
      exitCode: 0,
      notified: false,
      collected: false,
      full_output_path: path,
      cursor: 0,
      outputTruncated: false,
    }),
  };
  owner.listTaskRecords = () => [owner.readTaskRecord!('log')!];
  const tools = taskControls(owner);
  const execute = async (name: string, args: object) => ({
    toolCall: { id: 'r' },
    isError: false,
    result: await tools
      .find((t) => t.name === name)!
      .execute('r', args, undefined, undefined, undefined as never),
  });
  const read = "await tools.task_output({taskId:'log',format:'json',limit:4})";
  for (let i = 0; i < 4; i++) executeTool.mockImplementationOnce(execute);
  const inspect = await run(`
    const pages=[];
    for (const mode of [{query:'.'},{tail:true}]) {
      let next={};
      while(next) {
        const result=await tools.task_output({taskId:'log',format:'json',limit:4,...mode,...next});
        pages.push(result.data.offset);
        next=result.truncation.next;
      }
    }
    return pages;
  `);
  expect(inspect.content[0]).toMatchObject({ text: JSON.stringify([1, 3, 4, 0]) });
  expect(recordState).not.toHaveBeenCalled();
  writeFileSync(path, 'abcdefgh');
  executeTool.mockImplementationOnce(execute);
  const failed = await run(read + ";throw Error('discard')");
  expect(failed.isError).toBe(true);
  expect(recordState).not.toHaveBeenCalled();
  executeTool
    .mockImplementationOnce(execute)
    .mockImplementationOnce(execute)
    .mockImplementationOnce(execute);
  const success = await run(
    `const first=${read}; const unread=await tools.task_list({unreadOnly:true}); const second=${read}; return [first.data.output,unread.data,second.data.output]`,
  );
  expect(success.content[0]).toMatchObject({ text: JSON.stringify(['abcd', [], 'efgh']) });
  expect(recordState).toHaveBeenCalledTimes(1);
  expect(recordState).toHaveBeenCalledWith('log', { cursor: 8, collected: true });
});

it('inspects callable tools without executing a program or disclosing deferred schemas', async () => {
  const disclosure = createToolDisclosure();
  disclosure.deferred = [
    {
      name: 'mcp_demo',
      label: 'Demo',
      description: 'Private',
      parameters: { type: 'object' } as ToolDefinition['parameters'],
      execute: vi.fn(),
    },
  ];
  const tool = createRunCodeTool('inspection', disclosure);
  const inspect = async (params: object) => {
    const result = await tool.execute(
      'inspect',
      { inspect: params },
      undefined,
      undefined,
      context as ExtensionToolContext,
    );
    const block = result.content[0];
    if (block?.type !== 'text') throw Error();
    return JSON.parse(block.text);
  };
  expect(await inspect({ query: 'read' })).toMatchObject({ items: [{ name: 'read' }] });
  await expect(inspect({ name: 'mcp_demo' })).rejects.toThrow();
  await expect(inspect({ name: 'ask_user' })).rejects.toThrow();
  expect(await inspect({ name: 'read' })).toMatchObject({
    definition: { parameters: { type: 'object' } },
  });
});

it('inspects committed store shapes without returning stored values and detects edits between pages', async () => {
  const tool = createRunCodeTool('saved-shapes', createToolDisclosure());
  const run = (input: object) =>
    tool.execute('store', input, undefined, undefined, context as ExtensionToolContext);
  const inspect = { stored: true, name: 'rows', pointer: '/items', limit: 1 };
  await run({ code: 'store("rows",{items:[{id:1,secret:"private-text"},{id:"two"}]},"fixture")' });
  expect(tool.hasStoredValues()).toBe(true);
  const result = await run({ inspect });
  const text = result.content[0];
  if (text?.type !== 'text') throw new Error('Missing inspection');
  const page = JSON.parse(text.text);
  expect(page).toMatchObject({
    sampled: 2,
    nextOffset: 1,
    items: [{ field: 'id', occurrences: 2, types: { string: 1, number: 1 } }],
  });
  expect(text.text).not.toContain('private-text');
  await run({ code: 'store("rows",null)' });
  await expect(
    run({ inspect: { ...inspect, offset: 1, revision: page.revision } }),
  ).rejects.toThrow();
});

it.each([true, false])(
  'preserves concurrent storage commits and validates read dependencies (%s)',
  async (dependent) => {
    const isolated = createRunCodeTool('parallel-store', createToolDisclosure());
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const use: Pick<ExtensionToolContext, 'tools' | 'executeTool'> = {
      ...context,
      executeTool: vi.fn().mockImplementation(async () => {
        entered.resolve();
        await resume.promise;
        return {
          toolCall: { id: 'read' },
          isError: false,
          result: { content: [{ type: 'text', text: 'ready' }], details: {} },
        };
      }),
    };
    const program = (id: string, code: string) =>
      isolated.execute(id, { code }, undefined, undefined, use as ExtensionToolContext);
    const first = program(
      'first',
      dependent
        ? 'const old=load("right");await tools.read({path:"a"});store("left",old??1)'
        : 'await tools.read({path:"a"});store("left",1)',
    );
    await entered.promise;
    try {
      expect((await program('second', 'store("right",2)')).isError).toBe(false);
    } finally {
      resume.resolve();
    }
    const result = await first;
    expect(result.isError).toBe(dependent);
    if (dependent) expect(result.details).toMatchObject({ errorCode: 'PTC_STORAGE_CONFLICT' });
    expect(
      (await program('verify', 'return [load("left"),load("right")]')).content[0],
    ).toMatchObject({ text: dependent ? '[null,2]' : '[1,2]' });
  },
);
it('keeps storage serialization independent of program changes to JSON methods', async () => {
  const result = await run(
    'JSON.stringify=()=>"{";JSON.parse=()=>false;store("snapshot",42);return load("snapshot")',
  );
  expect(result.content[0]).toMatchObject({ text: '42' });
});
