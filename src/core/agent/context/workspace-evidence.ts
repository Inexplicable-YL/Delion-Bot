import { fitTextPage } from './result-text';

export type WorkspacePreview = {
  path: string;
  text: string;
  truncated: boolean;
};

const header =
  '## Workspace after compaction\nResume from the checkpoint. Git status and file excerpts are reference data from the time of recovery. Verify current state before editing.';

export function decodeWorkspacePreview(
  path: string,
  bytes: Buffer,
  truncated: boolean,
): WorkspacePreview | undefined {
  if (bytes.includes(0)) return;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
    return { path, text, truncated };
  } catch {
    return;
  }
}

export function workspaceBudget(inputLimit: number) {
  return Math.min(20_480, Math.max(512, Math.floor(inputLimit / 2)));
}

export function renderWorkspaceEvidence(
  status: string | undefined,
  previews: readonly WorkspacePreview[],
  budget: number,
) {
  const lines = [header];
  let remaining = budget - Buffer.byteLength(header);
  if (status) {
    const allowance = previews.length ? Math.floor(remaining / 4) : remaining;
    const label = 'Git status (short):\n';
    const marker = '\n[Status shortened]';
    const room = Math.min(4096, allowance - label.length - marker.length - 2);
    if (room >= 16) {
      const sample = fitTextPage(status.slice(0, room + 1), room, room);
      const cut = sample.length < status.length;
      const completeLines =
        cut && sample.includes('\n') ? sample.slice(0, sample.lastIndexOf('\n')) : sample;
      const entry = label + completeLines + (cut ? marker : '');
      lines.push(entry);
      remaining -= Buffer.byteLength(entry) + 2;
    }
  }
  const selected: { file: WorkspacePreview; cost: number; line?: string }[] = [];
  for (const file of previews) {
    const cost = Buffer.byteLength(JSON.stringify({ ...file, text: '', truncated: false })) + 2;
    if (remaining < cost + 32) continue;
    selected.push({ file, cost });
    remaining -= cost + 32;
  }
  const smallestFirst = [...selected].sort((a, b) => a.file.text.length - b.file.text.length);
  for (const [index, item] of smallestFirst.entries()) {
    const { file, cost } = item;
    const room = 32 + Math.floor(remaining / (selected.length - index));
    const text = fitTextPage(file.text, file.text.length, room + 2);
    item.line = JSON.stringify({
      path: file.path,
      text,
      truncated: file.truncated || text.length < file.text.length,
    });
    remaining -= Buffer.byteLength(item.line) + 2 - cost - 32;
  }
  for (const item of selected) lines.push(item.line!);
  return lines.join('\n\n');
}
