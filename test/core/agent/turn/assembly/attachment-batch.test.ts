import { expect, it, vi, afterEach } from 'vitest';
import {
  linkSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  mkdirSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAttachments } from '../../../../../src/core/agent/turn/assembly/attachment-batch';
import { saveInputFile } from '../../../../../src/core/agent/turn/assembly/upload-store';
const roots: string[] = [];
function directory() {
  const dir = mkdtempSync(join(tmpdir(), 'turn-media-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const policy = { ordinary: true, remote: false, mode: 'full' as const };
function source(path: string) {
  return { image: vi.fn(() => path), attachment: vi.fn(() => ({ name: 'paper.pdf', path })) };
}
it('preserves media order while reading the same image once and retaining its original data', () => {
  const path = join(directory(), 'a.png');
  const data = Buffer.from('GIF89a...');
  writeFileSync(path, data);
  const reader = source(path);
  const file = { id: 'a', name: 'a.jpg' };
  const prepared = prepareAttachments(reader, [], [file, file], policy);
  expect(prepared.images).toEqual(
    Array(2).fill({ type: 'image', mimeType: 'image/gif', data: data.toString('base64') }),
  );
  expect(reader.image).toHaveBeenCalledOnce();
  writeFileSync(path, 'replacement');
  const save = vi.fn(() => path);
  prepared.materialize(policy, save);
  expect(save).toHaveBeenCalledExactlyOnceWith('a.jpg', data);
});
it('prevents a document from being loaded through an inline image token', () => {
  const path = join(directory(), 'x.pdf');
  writeFileSync(path, 'document');
  expect(() =>
    prepareAttachments(source(path), [], [{ id: 'x', name: 'x.png' }], policy),
  ).toThrow();
});
it('checks every file again before writing any ordinary chat uploads', () => {
  const dir = directory();
  const first = join(dir, 'a.pdf');
  const second = join(dir, 'b.pdf');
  writeFileSync(first, 'old');
  writeFileSync(second, 'old');
  const prepared = prepareAttachments(
    {
      image: () => undefined,
      attachment: (id) => ({ name: id, path: id === 'a' ? first : second }),
    },
    ['a', 'b'],
    [],
    policy,
  );
  writeFileSync(second, 'longer');
  const save = vi.fn(() => first);
  expect(() => prepared.materialize(policy, save)).toThrow();
  expect(save).not.toHaveBeenCalled();
});
it('requires the staged text to survive admission and prevents writing it twice', () => {
  const bytes = Buffer.from('note');
  const reader = { image: () => undefined, attachment: () => ({ name: 'notes.txt', bytes }) };
  const prepared = prepareAttachments(reader, ['text'], [], policy);
  bytes[0] = 65;
  expect(() => prepared.materialize(policy, () => '')).toThrow();
  const next = prepareAttachments(reader, ['text', 'text'], [], policy);
  const save = vi.fn(() => '/saved');
  expect(next.materialize(policy, save)).toEqual(['/saved', '/saved']);
  expect(save).toHaveBeenCalledOnce();
  expect(() => next.materialize(policy, save)).toThrow(/already/);
});
it('refuses to use an uploads directory redirected outside the session', () => {
  const dir = directory();
  const other = directory();
  symlinkSync(other, join(dir, 'uploads'), 'junction');
  const write = vi.fn();
  expect(() =>
    saveInputFile({ directory: dir, reserved: () => false, write }, 'a.txt', Buffer.from('x')),
  ).toThrow();
  expect(write).not.toHaveBeenCalled();
});
it('handles same-name uploads without replacing different content or writing an exact duplicate', () => {
  const dir = directory();
  mkdirSync(join(dir, 'uploads'));
  const write = vi.fn((_target: string, save: () => void) => save());
  const save = (text: string) =>
    saveInputFile({ directory: dir, reserved: () => false, write }, 'x.txt', Buffer.from(text));
  const first = save('first');
  const second = save('other');
  expect(first).not.toEqual(second);
  expect(readFileSync(first, 'utf8')).toBe('first');
  expect(save('other')).toBe(second);
  expect(write).toHaveBeenCalledTimes(2);
});

it('keeps a private copy when a same-name upload is linked to another file', () => {
  const dir = directory();
  const other = join(dir, 'original.txt');
  writeFileSync(other, 'notes');
  mkdirSync(join(dir, 'uploads'));
  const linked = join(dir, 'uploads', 'notes.txt');
  linkSync(other, linked);
  const policy = {
    directory: dir,
    reserved: () => false,
    write: (_target: string, save: () => void) => save(),
  };
  const saved = saveInputFile(policy, 'notes.txt', Buffer.from('notes'));
  expect(saved).not.toBe(linked);
  writeFileSync(other, 'revised');
  expect(readFileSync(saved, 'utf8')).toBe('notes');
  expect(readFileSync(linked, 'utf8')).toBe('revised');
});
