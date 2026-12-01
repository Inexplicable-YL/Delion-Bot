import { expect, it } from 'vitest';
import { documentContract } from '../../../src/modules/document/contract';

const input = documentContract.procedures.exportOfficePdf.input;

it('contract 只接受工作区条目的资源引用', () => {
  expect(input.safeParse({ type: 'workspace', id: crypto.randomUUID() }).success).toBe(true);
  expect(input.safeParse({ type: 'workspace', id: '/home/me/slides.pptx' }).success).toBe(true);
  expect(input.safeParse({ type: 'source', id: 'file:1' }).success).toBe(false);
  expect(input.safeParse({ type: 'workspace', id: 'relative.pptx' }).success).toBe(false);
  expect(input.safeParse({}).success).toBe(false);
  expect(input.safeParse({ type: 'workspace', id: crypto.randomUUID(), extra: true }).success).toBe(
    false,
  );
});
