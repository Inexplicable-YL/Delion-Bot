import { z } from 'zod';

const editSchema = z.strictObject({
  oldText: z.string().min(1),
  newText: z.string(),
});

export function editBlocks(input: Record<string, unknown>) {
  if (input.edits !== undefined) {
    const parsed = editSchema.array().min(1).safeParse(input.edits);
    if (parsed.success) return parsed.data;
    return;
  }
  const parsed = editSchema.safeParse({ oldText: input.oldText, newText: input.newText });
  return parsed.success ? [parsed.data] : undefined;
}

function prefixed(text: string, prefix: string) {
  return text.split('\n').map((line) => prefix + line);
}

export function patchCommand(name: string, path: string, input: Record<string, unknown>) {
  if (/[\r\n\0]/.test(path)) return;
  const lines = ['*** Begin Patch'];
  if (name === 'write' && typeof input.content === 'string') {
    lines.push('*** Add File: ' + path);
    for (const line of prefixed(input.content, '+')) lines.push(line);
  } else if (name === 'edit') {
    const edits = editBlocks(input);
    if (!edits) return;
    lines.push('*** Update File: ' + path);
    for (const change of edits) {
      lines.push('@@');
      for (const line of prefixed(change.oldText, '-')) lines.push(line);
      for (const line of prefixed(change.newText, '+')) lines.push(line);
    }
  } else return;
  lines.push('*** End Patch');
  return lines.join('\n');
}

function invalid(): never {
  throw new Error('HOOK_INVALID_PATCH');
}

export function readPatch(command: string, tool: string, batch: boolean) {
  const lines = command.split('\n');
  if (lines[0] !== '*** Begin Patch' || lines.at(-1) !== '*** End Patch') invalid();
  const header = tool === 'write' ? '*** Add File: ' : '*** Update File: ';
  const file = lines[1];
  if (!file?.startsWith(header)) invalid();
  const path = file.slice(header.length);
  if (!path.trim() || /[\r\n\0]/.test(path)) invalid();
  let index = 2;
  const end = lines.length - 1;
  function section(prefix: string) {
    const start = index;
    while (index < end && lines[index]!.startsWith(prefix)) index++;
    if (index === start) invalid();
    return lines
      .slice(start, index)
      .map((line) => line.slice(prefix.length))
      .join('\n');
  }
  if (tool === 'write') {
    const content = section('+');
    if (index !== end) invalid();
    return { path, content };
  }
  if (tool !== 'edit') invalid();
  const edits: z.output<typeof editSchema>[] = [];
  while (index < end) {
    if (lines[index++] !== '@@') invalid();
    const oldText = section('-');
    const newText = section('+');
    if (!oldText) invalid();
    edits.push({ oldText, newText });
  }
  if (!edits.length) invalid();
  if (batch) return { path, edits };
  if (edits.length !== 1) invalid();
  return { path, ...edits[0]! };
}
