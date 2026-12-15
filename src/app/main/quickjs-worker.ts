import { once } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
} from 'quickjs-emscripten-core';

const port = parentPort!;

const parallel = new Set(['read', 'grep', 'ls', 'find', 'web_fetch', 'web_search']);
const { code, names, maxCalls, maxOutput, saved } = workerData as {
  code: string;
  names: string[];
  maxCalls: number;
  maxOutput: number;
  saved: Map<string, { json: string; description: string }>;
};

async function run() {
  const quickjs = await newQuickJSWASMModuleFromVariant(variant);
  using vm = quickjs.newContext();
  vm.runtime.setMemoryLimit(32 * 1024 * 1024);
  vm.runtime.setMaxStackSize(512 * 1024);
  const queue: { name: string; args: string; promise: QuickJSDeferredPromise }[] = [];
  let count = 0;
  using call = vm.newFunction('call', (name, args) => {
    if (++count > maxCalls) throw new Error('Tool call limit exceeded');
    if (!name || !args || vm.typeof(name) !== 'string' || vm.typeof(args) !== 'string')
      throw new Error('Expected tool name and JSON arguments');
    const json = vm.getString(args);
    if (Buffer.byteLength(json) > 256 * 1024) throw new Error('Tool arguments exceed 256 KiB');
    const promise = vm.newPromise();
    queue.push({ name: vm.getString(name), args: json, promise });
    return promise.handle;
  });
  const bytes = (key: string, json: string, description: string) =>
    Buffer.byteLength(key) + Buffer.byteLength(json) + Buffer.byteLength(description);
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
    if (!saved.has(key) && saved.size >= 64) throw new Error('Storage limit of 64 keys exceeded');
    let size = bytes(key, json, description);
    for (const [other, entry] of saved)
      if (other !== key) size += bytes(other, entry.json, entry.description);
    if (size > 2 * 1024 * 1024) throw new Error('Storage limit of 2 MiB exceeded');
    saved.set(key, { json, description });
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
  vm.setProp(vm.global, 'load', load);
  vm.setProp(vm.global, 'call', call);
  try {
    using program = vm.unwrapResult(
      vm.evalCode(`
      (async () => {
        const invoke = globalThis.call;
        const save = globalThis.store;
        const get = globalThis.load;
        delete globalThis.call;
        delete globalThis.store;
        delete globalThis.load;
        const store = (key, value, desc = '') => save(key, JSON.stringify(value), desc);
        const load = key => {
          const json = get(key);
          return json === undefined ? undefined : JSON.parse(json);
        };
        const tools = Object.fromEntries(${JSON.stringify(names)}.map(name => [name,
          async (args = {}) => {
            try {
              const result = await invoke(name, JSON.stringify(args));
              try { return JSON.parse(result); } catch { return result; }
            } catch (error) {
              error.toolName = name;
              error.message = name + ": " + error.message;
              throw error;
            }
          }
        ]));
        const AsyncFunction = (async () => {}).constructor;
        const value = await new AsyncFunction("tools", "store", "load", ${JSON.stringify(code)})(tools, store, load);
        return typeof value === 'string' ? value : JSON.stringify(value) ?? '';
      })()
    `),
    );
    for (;;) {
      vm.unwrapResult(vm.runtime.executePendingJobs());
      const state = vm.getPromiseState(program);
      if (state.type !== 'pending') {
        using result = vm.unwrapResult(state);
        if (queue.length) throw new Error('Await every tool call before returning');
        const text = vm.getString(result);
        if (text.length > maxOutput)
          throw new Error('Result too large. Filter it before returning.');
        return text;
      }
      if (!queue.length) throw new Error('Program stalled with an unresolved promise');
      const exclusive = queue.findIndex(({ name }) => !parallel.has(name));
      const size = exclusive === 0 ? 1 : Math.min(8, exclusive < 0 ? queue.length : exclusive);
      const batch = queue.slice(0, size);
      port.postMessage({ calls: batch.map(({ name, args }) => ({ name, args })) });
      const [replies] = (await once(port, 'message')) as [{ text: string; isError: boolean }[]];
      for (const [index, reply] of replies.entries()) {
        const { promise } = batch[index]!;
        using value = reply.isError ? vm.newError(reply.text) : vm.newString(reply.text);
        if (reply.isError) promise.reject(value);
        else promise.resolve(value);
      }
      queue.splice(0, size);
    }
  } finally {
    for (const { promise } of queue) promise.dispose();
  }
}

void run().then(
  (text) => port.postMessage({ text, isError: false, saved }),
  (error: unknown) =>
    port.postMessage({
      text: (error instanceof Error ? error.message : String(error)).slice(0, maxOutput),
      isError: true,
    }),
);
