import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hostPorts } from '../../ports';
import type { ScopedCommandResult } from '../../remote/helper';
import { loadPi } from '../pi';
import { hasDeadline } from '../tools/timeout';

const previewWindowBytes = 100 * 1024;
export const maxCommandOutputBytes = 8 * 1024 * 1024;
const captureLimitNotice = `Output exceeded the ${maxCommandOutputBytes / (1024 * 1024)} MiB capture limit. full_output_path keeps the first ${maxCommandOutputBytes / (1024 * 1024)} MiB and the preview shows the tail.`;
const incompleteNotice = 'The command output is incomplete. Only the received content is kept.';

export function commandOutputDirectory(session: string) {
  return join(hostPorts().paths.userData(), 'command-output', session);
}

export async function saveToolOutput(session: string, text: string, signal?: AbortSignal) {
  const directory = commandOutputDirectory(session);
  const path = join(directory, `${randomUUID()}.log`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, text, { flag: 'wx', mode: 0o600, signal });
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
      await rm(path, { force: true }).catch(() => {});
    throw error;
  }
}

export class CommandOutput {
  private readonly tail = Buffer.allocUnsafe(previewWindowBytes);
  private totalBytes = 0;
  private log?: Buffer;

  constructor(private readonly session: string) {}

  append(chunk: Buffer) {
    if (!chunk.length) return;
    const total = this.totalBytes + chunk.length;
    const logged = Math.min(this.totalBytes, maxCommandOutputBytes);
    const kept = Math.min(total, maxCommandOutputBytes);
    if (kept > previewWindowBytes && kept > logged) {
      if (!this.log || this.log.length < kept) {
        const capacity = Math.min(
          maxCommandOutputBytes,
          Math.max(kept, 2 * (this.log?.length ?? previewWindowBytes)),
        );
        const next = Buffer.allocUnsafe(capacity);
        (this.log ?? this.tail).copy(next, 0, 0, logged);
        this.log = next;
      }
      chunk.copy(this.log, logged, 0, kept - logged);
    }
    const tail = chunk.subarray(-previewWindowBytes);
    const start = (total - tail.length) % previewWindowBytes;
    const copied = tail.copy(this.tail, start);
    tail.copy(this.tail, 0, copied);
    this.totalBytes = total;
  }

  async result(
    complete = true,
  ): Promise<
    Pick<ScopedCommandResult, 'output' | 'full_output_path' | 'output_truncated' | 'output_notice'>
  > {
    const start = this.totalBytes % previewWindowBytes;
    const tail =
      this.totalBytes > previewWindowBytes
        ? Buffer.concat([this.tail.subarray(start), this.tail.subarray(0, start)])
        : this.tail.subarray(0, this.totalBytes);
    const captured =
      this.log?.subarray(0, Math.min(this.totalBytes, maxCommandOutputBytes)) ?? tail;
    const incomplete =
      this.totalBytes > maxCommandOutputBytes
        ? { output_truncated: true, output_notice: captureLimitNotice }
        : complete
          ? {}
          : { output_truncated: true, output_notice: incompleteNotice };
    if (hasDeadline('RUN_CODE_TIMEOUT') && this.totalBytes <= maxCommandOutputBytes)
      return { output: captured.toString('utf8'), ...incomplete };
    const { truncateTail } = await loadPi();
    const preview = truncateTail(tail.toString('utf8'));
    const result = { output: preview.content };
    if (this.totalBytes <= previewWindowBytes && !preview.truncated)
      return { ...result, ...incomplete };
    try {
      const path = await saveToolOutput(this.session, captured.toString('utf8'));
      return {
        ...result,
        ...incomplete,
        full_output_path: path,
      };
    } catch {
      return {
        ...result,
        output_truncated: true,
        output_notice: 'Unable to save the full output. Showing the tail.',
      };
    }
  }
}
