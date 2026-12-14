import { once } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
} from 'quickjs-emscripten-core';

const port = parentPort!;

const { code, names, maxCalls, maxOutput } = workerData as {
  code: string;
  names: string[];
  maxCalls: number;
  maxOutput: number;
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
    if (json.length > 8192) throw new Error('Tool arguments exceed 8192 characters');
    const promise = vm.newPromise();
    queue.push({ name: vm.getString(name), args: json, promise });
    return promise.handle;
  });
  vm.setProp(vm.global, 'call', call);
  try {
    using program = vm.unwrapResult(
      vm.evalCode(`
      (async () => {
        const invoke = globalThis.call;
        delete globalThis.call;
        const tools = Object.fromEntries(${JSON.stringify(names)}.map(name => [name,
          async args => {
            try {
              return JSON.parse(await invoke(name, JSON.stringify(args)));
            } catch (error) {
              error.toolName = name;
              error.message = name + ": " + error.message;
              throw error;
            }
          }
        ]));
        const AsyncFunction = (async () => {}).constructor;
        const value = await new AsyncFunction("tools", ${JSON.stringify(code)})(tools);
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
      const command = queue.findIndex(({ name }) => name === 'sandbox_command');
      const size = command === 0 ? 1 : Math.min(8, command < 0 ? queue.length : command);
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
  (text) => port.postMessage({ text, isError: false }),
  (error: unknown) =>
    port.postMessage({
      text: (error instanceof Error ? error.message : String(error)).slice(0, maxOutput),
      isError: true,
    }),
);
