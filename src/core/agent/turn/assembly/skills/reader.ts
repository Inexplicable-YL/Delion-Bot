import { channel } from 'node:diagnostics_channel';
import type { SkillOrigin } from '../../../../protocol/capabilities';
import { skillSelection } from './selection';
import {
  bindingStamp,
  skillRevision,
  supportsInvocation,
  verifyFrontmatter,
  type SkillBinding,
} from './authority';
import { waitFor } from '../../provider/source';
import { skillSizeLimit } from '../skill-read';
const observations = channel('nisyro.agent.skills.read');
type Status =
  'ok' | 'unavailable' | 'changed' | 'unreadable' | 'cancelled' | 'metadata' | 'expired';
interface Options {
  name: string;
  selected: ReadonlyMap<string, SkillOrigin>;
  signal?: AbortSignal;
  resolve: (name: string, origin?: SkillOrigin) => SkillBinding | undefined;
  read: (binding: SkillBinding, signal: AbortSignal) => Promise<string | undefined>;
  parse: (body: string) => Promise<unknown>;
}
export async function readManagedSkill(input: Options) {
  const started = performance.now();
  const { signal, name } = input;
  signal?.throwIfAborted();
  const selection = skillSelection(input.selected, name, signal);
  const binding = selection && input.resolve(name, selection.origin);
  let status: Status = 'unavailable';
  let size: number | undefined;
  const fail = (reason: Status) => {
    status = reason;
    switch (reason) {
      case 'unavailable':
        return { error: 'The skill does not exist or is disabled.' } as const;
      case 'changed':
      case 'metadata':
        return { error: 'The skill instructions changed.' } as const;
      default:
        return { error: 'Unable to read the skill instructions.' } as const;
    }
  };
  try {
    if (!selection || !binding || !supportsInvocation(binding, selection.origin))
      return fail('unavailable');
    const stamp = bindingStamp(binding);
    const revision = skillRevision(binding, selection.origin);
    const deadline = AbortSignal.timeout(10000);
    const cancellation = AbortSignal.any([selection.signal, deadline]);
    function current() {
      const candidate = input.resolve(name, selection?.origin);
      return selection?.current() && candidate && bindingStamp(candidate) === stamp;
    }
    try {
      cancellation.throwIfAborted();
      const body = await waitFor(input.read(binding, cancellation), cancellation);
      cancellation.throwIfAborted();
      if (!current()) return fail('changed');
      if (body === undefined || body.includes('\u0000')) return fail('unreadable');
      size = Buffer.byteLength(body);
      if (size > skillSizeLimit) return fail('unreadable');
      if (/^\uFEFF?---[ \t]*\r?\n/u.test(body)) {
        const metadata = await waitFor(input.parse(body), cancellation);
        cancellation.throwIfAborted();
        if (!verifyFrontmatter(metadata, binding, selection.origin)) return fail('metadata');
      }
      if (!current()) return fail('changed');
      status = 'ok';
      return { body, revision };
    } catch {
      if (signal?.aborted) {
        status = 'cancelled';
        signal.throwIfAborted();
      }
      if (!selection.current()) return fail('changed');
      if (deadline.aborted) return fail('expired');
      return fail('unreadable');
    }
  } finally {
    if (observations.hasSubscribers)
      observations.publish({
        status,
        source: binding?.source,
        explicit: !!selection?.origin,
        manual: !!binding?.skill.disableModelInvocation,
        bytes: size,
        durationMs: Math.round(performance.now() - started),
      });
  }
}
