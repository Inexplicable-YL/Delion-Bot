import { on } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
} from 'quickjs-emscripten-core';

const port = parentPort!;

const { code, script, names, unloaded, maxCalls, saved } = workerData as {
  code?: string;
  script?: { filename: string; modules: Map<string, string>; args: string };
  names: string[];
  unloaded: string[];
  maxCalls: number;
  saved: Map<string, { json: string; description: string }>;
};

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
  vm.runtime.setMemoryLimit(32 * 1024 * 1024);
  vm.runtime.setMaxStackSize(512 * 1024);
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
  const pending = new Map<number, QuickJSDeferredPromise>();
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
  using call = vm.newFunction('call', (name, args) => {
    const requestId = ++count;
    if (requestId > maxCalls) return vm.newString(refusal(requestId));
    if (!name || !args || vm.typeof(name) !== 'string' || vm.typeof(args) !== 'string')
      throw new Error('Expected tool name and JSON arguments');
    const json = vm.getString(args);
    if (Buffer.byteLength(json) > 2 * 1024 * 1024)
      return vm.newString(
        refusal(requestId, 'PTC_ARGUMENTS_TOO_LARGE', 'Tool arguments exceed 2 MiB'),
      );
    const promise = vm.newPromise();
    pending.set(requestId, promise);
    outgoing.push({ requestId, name: vm.getString(name), args: json });
    return promise.handle;
  });
  const bytes = (key: string, json: string, description: string) =>
    Buffer.byteLength(key) + Buffer.byteLength(json) + Buffer.byteLength(description);
  const maxKeys = 64;
  const maxBytes = 2 * 1024 * 1024;
  let usedBytes = 0;
  for (const [key, entry] of saved) usedBytes += bytes(key, entry.json, entry.description);
  const storedBytes = (key: string) => {
    const entry = saved.get(key);
    return entry ? bytes(key, entry.json, entry.description) : 0;
  };
  using forget = vm.newFunction('forget', (name) => {
    if (!name || vm.typeof(name) !== 'string') throw new Error('Expected a string key');
    const key = vm.getString(name);
    usedBytes -= storedBytes(key);
    return saved.delete(key) ? vm.true : vm.false;
  });
  using usage = vm.newFunction('storageUsage', () =>
    vm.newString(JSON.stringify({ keys: saved.size, maxKeys, bytes: usedBytes, maxBytes })),
  );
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
    if (!key || key.length > 128 || description.length > 256)
      throw new Error('Expected a key of 1-128 characters and at most 256 description characters');
    if (!saved.has(key) && saved.size >= maxKeys)
      throw new Error('Storage limit of 64 keys exceeded');
    const size = usedBytes - storedBytes(key) + bytes(key, json, description);
    if (size > maxBytes) throw new Error('Storage limit of 2 MiB exceeded');
    saved.set(key, { json, description });
    usedBytes = size;
  });
  using load = vm.newFunction('load', (name) => {
    if (!name || vm.typeof(name) === 'undefined')
      return vm.newString(
        JSON.stringify(
          Object.fromEntries([...saved].map(([key, entry]) => [key, entry.description])),
        ),
      );
    if (vm.typeof(name) !== 'string') throw new Error('Expected a string key');
    const entry = saved.get(vm.getString(name));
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
        const invoke = globalThis.call;
        const save = globalThis.store;
        const get = globalThis.load;
        const forget=globalThis.forget;
        const usage=globalThis.storageUsage;
        const storageUsage=()=>JSON.parse(usage());
        delete globalThis.forget;
        delete globalThis.storageUsage;
        delete globalThis.call;
        delete globalThis.store;
        delete globalThis.load;
        const store = (key, value, desc = '') => save(key, JSON.stringify(value), desc);
        const load = key => {
          const json = get(key);
          return json === undefined ? undefined : JSON.parse(json);
        };
        const bind = name => async (args = {}) => {
          let json;
          try { json = JSON.stringify(args); } catch {}
          const result = JSON.parse(await invoke(name, json ?? 'null'));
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
        return typeof value === 'string' ? value : JSON.stringify(value) ?? '';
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
      const [reply] = (await replies.next()).value as [
        { requestId: number } & ({ refused: true } | { text: string }),
      ];
      const promise = pending.get(reply.requestId)!;
      if ('refused' in reply) {
        using value = vm.newString(refusal(reply.requestId));
        promise.resolve(value);
      } else {
        using value = vm.newString(reply.text);
        promise.resolve(value);
      }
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
    for (const promise of pending.values()) promise.dispose();
  }
}

void run().then(
  (text) => port.postMessage({ text, isError: false, saved }),
  (error: unknown) =>
    port.postMessage({
      text: error instanceof Error ? error.message : String(error),
      isError: true,
      ...(error instanceof UnawaitedToolsError && {
        unawaited: { pending: error.pending, unsent: error.unsent },
      }),
    }),
);
