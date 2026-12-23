import { z } from 'zod';
import type { HookArtifacts } from './artifacts';
import type { HookInput } from './events';

const text = z.object({ type: z.literal('text'), text: z.string() });
const image = z.object({
  type: z.literal('image'),
  data: z.base64().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
});
export const replacementSchema = z.array(z.discriminatedUnion('type', [text, image])).max(128);
export type Replacement = z.output<typeof replacementSchema>;

const shell = z.object({
  stdout: z.string(),
  stderr: z.string(),
  interrupted: z.boolean(),
});
const file = z.object({
  type: z.literal('text'),
  file: z.object({ content: z.string(), startLine: z.number().int().positive() }),
});
const search = z.object({
  mode: z.string().optional(),
  filenames: z.array(z.string()).optional(),
  content: z.string().optional(),
});

function structured(value: unknown) {
  if (Array.isArray(value)) return replacementSchema.safeParse(value);
  if (value && typeof value === 'object' && 'content' in value && Array.isArray(value.content)) {
    return replacementSchema.parse(value.content);
  }
}

export function replacementContent(
  event: HookInput,
  value: unknown,
  compatible: boolean,
): Replacement {
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  const content = structured(value);
  if (Array.isArray(content)) return content;
  if (content?.success) return content.data;
  if (compatible && !event.mcp_server) {
    switch (event.tool_name) {
      case 'Bash':
      case 'PowerShell': {
        const output = shell.parse(value);
        const lines = [output.stdout, output.stderr];
        if (output.interrupted) lines.push('Command interrupted');
        return [{ type: 'text', text: lines.filter(Boolean).join('\n') }];
      }
      case 'Read': {
        const result = file.safeParse(value);
        if (result.success) {
          const { content, startLine } = result.data.file;
          const lines = content
            .split('\n')
            .map((line, index) => String(index + startLine) + '\t' + line);
          return [{ type: 'text', text: lines.join('\n') }];
        }
        break;
      }
      case 'Glob':
      case 'Grep': {
        const result = search.safeParse(value);
        if (result.success) {
          const { filenames, content } = result.data;
          if (content !== undefined) return [{ type: 'text', text: content }];
          if (filenames) return [{ type: 'text', text: filenames.join('\n') }];
        }
        break;
      }
    }
  }
  return [{ type: 'text', text: JSON.stringify(value) }];
}

export async function boundReplacement(
  content: Replacement,
  artifacts: HookArtifacts,
  limit = 4096,
  model?: string,
) {
  if (limit === 0) return content;
  const text = content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  const preview = await artifacts.bound(text, limit, model);
  if (preview === text) return content;
  const result: Replacement = [];
  let inserted = false;
  for (const block of content) {
    if (block.type === 'image') result.push(block);
    else if (!inserted) {
      inserted = true;
      result.push({ type: 'text', text: preview });
    }
  }
  return result;
}
