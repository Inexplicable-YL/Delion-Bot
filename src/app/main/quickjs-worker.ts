import type { ProgramLimits } from '../../core/agent/turn/execution/program/budget';
import { on } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
} from 'quickjs-emscripten-core';

const port = parentPort!;

const { code, script, names, unloaded, maxCalls, saved, limits } = workerData as {
  code?: string;
  script?: { filename: string; modules: Map<string, string>; args: string };
  names: string[];
  unloaded: string[];
  maxCalls: number;
  limits: ProgramLimits;
  saved: Map<string, { json: string; description: string }>;
};

const reads = new Set<string>();
let all = false;
function recordRead(key: string) {
  if (all || !key || key.length > limits.keyLength) return;
  reads.add(key);
  if (reads.size > limits.maxKeys) {
    all = true;
    reads.clear();
  }
}
class UnawaitedToolsError extends Error {
  readonly pending: number[];
  readonly unsent: { requestId: number; name: string }[];
  constructor(message: string, pending: number[], unsent: { requestId: number; name: string }[]) {
    super(message);
    this.pending = pending;
    this.unsent = unsent;
  }
}

async function run() {
  const quickjs = await newQuickJSWASMModuleFromVariant(variant);
  using vm = quickjs.newContext();
  vm.runtime.setMemoryLimit(limits.memoryBytes);
  vm.runtime.setMaxStackSize(limits.stackBytes);
  if (script)
    vm.runtime.setModuleLoader(
      (name) => {
        const source = script.modules.get(name);
        if (source === undefined) throw new Error('Only saved sibling modules can be imported.');
        return source;
      },
      (_base, name) => {
        if (!name.startsWith('./') || name.slice(2).includes('/'))
          throw new Error('Only relative sibling imports are allowed.');
        return name.slice(2);
      },
    );
  const pending = new Map<number, { promise: QuickJSDeferredPromise; bytes: number }>();
  const outgoing: { requestId: number; name: string; args: string }[] = [];
  const refusal = (
    requestId: number,
    code = 'PTC_TOOL_CALL_LIMIT_EXCEEDED',
    message = 'The ' + maxCalls + '-call limit was reached. This call did not run.',
  ) =>
    JSON.stringify({
      status: 'failed',
      isError: true,
      data: null,
      truncation: { truncated: 'unknown' },
      error: {
        code,
        message,
        toolCallId: `ptc-${requestId}`,
      },
    });
  let count = 0;
  let outstanding = 0;
  using call = vm.newFunction('call', (name, args) => {
    const requestId = ++count;
    if (requestId > maxCalls) return vm.newString(refusal(requestId));
    if (!name || !args || vm.typeof(name) !== 'string' || vm.typeof(args) !== 'string')
      throw new Error('Expected tool name and JSON arguments');
    const json = vm.getString(args);
    const size = Buffer.byteLength(json);
    if (size > limits.argumentBytes)
      return vm.newString(
        refusal(requestId, 'PTC_ARGUMENTS_TOO_LARGE', 'Tool arguments exceed 2 MiB'),
      );
    if (outstanding + size > limits.outstandingBytes)
      return vm.newString(
        refusal(
          requestId,
          'PTC_QUEUE_FULL',
          'Too many pending arguments. Await earlier calls before submitting more. This call did not run.',
        ),
      );
    const promise = vm.newPromise();
    outstanding += size;
    pending.set(requestId, { promise, bytes: size });
    outgoing.push({ requestId, name: vm.getString(name), args: json });
    return promise.handle;
  });
  const bytes = (key: string, json: string, description: string) =>
    Buffer.byteLength(key) + Buffer.byteLength(json) + Buffer.byteLength(description);
  const { maxKeys, maxBytes } = limits;
  let usedBytes = 0;
  for (const [key, entry] of saved) usedBytes += bytes(key, entry.json, entry.description);
  const storedBytes = (key: string) => {
    const entry = saved.get(key);
    return entry ? bytes(key, entry.json, entry.description) : 0;
  };
  using forget = vm.newFunction('forget', (name) => {
    if (!name || vm.typeof(name) !== 'string') throw new Error('Expected a string key');
    const key = vm.getString(name);
    recordRead(key);
    usedBytes -= storedBytes(key);
    return saved.delete(key) ? vm.true : vm.false;
  });
  using usage = vm.newFunction('storageUsage', () => {
    all = true;
    return vm.newString(JSON.stringify({ keys: saved.size, maxKeys, bytes: usedBytes, maxBytes }));
  });
  using store = vm.newFunction('store', (name, value, desc) => {
    if (
      !name ||
      !value ||
      !desc ||
      vm.typeof(name) !== 'string' ||
      vm.typeof(value) !== 'string' ||
      vm.typeof(desc) !== 'string'
    )
      throw new Error('Expected a string key, a JSON value and an optional description');
    const key = vm.getString(name);
    const json = vm.getString(value);
    const description = vm.getString(desc);
    if (!key || key.length > limits.keyLength || description.length > limits.descriptionLength)
      throw new Error('Expected a key of 1-128 characters and at most 256 description characters');
    if (!saved.has(key) && saved.size >= maxKeys)
      throw new Error('Storage limit of 64 keys exceeded');
    const size = usedBytes - storedBytes(key) + bytes(key, json, description);
    if (size > maxBytes) throw new Error('Storage limit of 2 MiB exceeded');
    saved.set(key, { json, description });
    usedBytes = size;
  });
  using load = vm.newFunction('load', (name) => {
    if (!name || vm.typeof(name) === 'undefined') {
      all = true;
      return vm.newString(
        JSON.stringify(
          Object.fromEntries([...saved].map(([key, entry]) => [key, entry.description])),
        ),
      );
    }
    if (vm.typeof(name) !== 'string') throw new Error('Expected a string key');
    const key = vm.getString(name);
    recordRead(key);
    const entry = saved.get(key);
    return entry ? vm.newString(entry.json) : vm.undefined;
  });
  vm.setProp(vm.global, 'store', store);
  vm.setProp(vm.global, 'forget', forget);
  vm.setProp(vm.global, 'storageUsage', usage);
  vm.setProp(vm.global, 'load', load);
  vm.setProp(vm.global, 'call', call);
  const replies = on(port, 'message');
  try {
    using program = vm.unwrapResult(
      vm.evalCode(`
      (async () => {
        const {parse,stringify}=JSON;const invoke=globalThis.call;
        const save = globalThis.store;
        const get = globalThis.load;
        const forget=globalThis.forget;
        const usage=globalThis.storageUsage;
        const storageUsage=()=>parse(usage());
        delete globalThis.forget;
        delete globalThis.storageUsage;
        delete globalThis.call;
        delete globalThis.store;
        delete globalThis.load;
        const store = (key, value, desc = '') => save(key, stringify(value), desc);
        const load = key => {
          const json = get(key);
          return json === undefined ? undefined : parse(json);
        };
        const bind = name => async (args = {}) => {
          let json;
          try { json = stringify(args); } catch {}
          const result = parse(await invoke(name, json ?? 'null'));
          if (result.isError) result.error.toolName = name;
          return result;
        };
        const tools = Object.fromEntries(${JSON.stringify(names)}.map(name => [name, bind(name)]));
        for (const name of ${JSON.stringify(unloaded)}) Object.defineProperty(tools, name, { value: bind(name) });
        ${
          script
            ? `
          Object.assign(globalThis, {tools, store, load, forget, storageUsage});
          const module = await import(${JSON.stringify('./' + script.filename)});
          if (typeof module.default !== 'function') throw new TypeError('A saved script must export a default function.');
          const value = await module.default(JSON.parse(${JSON.stringify(script.args)}));
        `
            : `
          const AsyncFunction = (async () => {}).constructor;
          const value = await new AsyncFunction("tools", "store", "load", "forget", "storageUsage", ${JSON.stringify(code)})(tools, store, load, forget, storageUsage);
        `
        }
        return typeof value === 'string' ? value : stringify(value) ?? '';
      })()
    `),
    );
    for (;;) {
      vm.unwrapResult(vm.runtime.executePendingJobs());
      const state = vm.getPromiseState(program);
      if (state.type !== 'pending') {
        using result = vm.unwrapResult(state);
        if (pending.size) throw new Error('Await every tool call before returning.');
        return vm.getString(result);
      }
      if (!pending.size) throw new Error('Program stalled with an unresolved promise');
      if (outgoing.length) port.postMessage({ calls: outgoing.splice(0) });
      const packet = await replies.next();
      if (packet.done) throw new Error('Program host stopped before replying.');
      const reply: unknown = packet.value[0];
      if (
        !reply ||
        typeof reply !== 'object' ||
        !('requestId' in reply) ||
        typeof reply.requestId !== 'number'
      )
        throw new Error('Invalid host reply.');
      const pendingCall = pending.get(reply.requestId);
      if (!pendingCall) throw new Error('Unexpected host reply.');
      const refused = 'refused' in reply && reply.refused === true;
      const text = 'text' in reply ? reply.text : undefined;
      if (refused ? 'text' in reply : typeof text !== 'string' || 'refused' in reply)
        throw new Error('Invalid tool reply.');
      using value = vm.newString(typeof text === 'string' ? text : refusal(reply.requestId));
      pendingCall.promise.resolve(value);
      outstanding -= pendingCall.bytes;
      pending.delete(reply.requestId);
    }
  } catch (error) {
    if (pending.size)
      throw new UnawaitedToolsError(
        error instanceof Error ? error.message : String(error),
        [...pending.keys()],
        outgoing.map(({ requestId, name }) => ({ requestId, name })),
      );
    throw error;
  } finally {
    await replies.return?.();
    for (const { promise } of pending.values()) promise.dispose();
  }
}

void run().then(
  (text) => port.postMessage({ text, isError: false, saved, reads: all ? 'all' : [...reads] }),
  (error: unknown) =>
    port.postMessage({
      text: error instanceof Error ? error.message : String(error),
      isError: true,
      ...(error instanceof UnawaitedToolsError && {
        unawaited: { pending: error.pending, unsent: error.unsent },
      }),
    }),
);
