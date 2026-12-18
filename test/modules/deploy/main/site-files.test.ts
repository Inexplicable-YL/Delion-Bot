import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { DeployError } from '../../../../src/modules/deploy/main/errors';
import {
  collectSite,
  MiB,
  mimeType,
  preflight,
  withGenerated,
  type SiteFile,
} from '../../../../src/modules/deploy/main/site-files';

const windows = process.platform === 'win32';
const directoryLinkType = windows ? 'junction' : 'dir';
let workspace: string;

async function put(path: string, content = 'x') {
  const target = join(workspace, path);
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, content);
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DeployError);
  return (error as DeployError).failure;
}

beforeEach(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'delion-site-')));
});

describe('collectSite', () => {
  it('walks the directory in a stable order with POSIX paths and skips ignored names', async () => {
    await put('site/index.html', '<h1>hi</h1>');
    await put('site/assets/app.js', 'console.log(1)');
    await put('site/assets/nested/deep.css', 'a{}');
    await put('site/.env.local', 'SECRET=1');
    await put('site/.git/HEAD', 'ref');
    await put('site/node_modules/pkg/index.js', '');
    await put('site/.DS_Store', '');

    const bundle = await collectSite('site', [workspace]);

    expect(bundle.root).toBe(join(workspace, 'site'));
    expect(bundle.files.map((file) => file.path)).toEqual([
      'assets/app.js',
      'assets/nested/deep.css',
      'index.html',
    ]);
    expect(bundle.ignored).toEqual(['.DS_Store', '.env.local', '.git', 'node_modules']);
    expect(bundle.totalBytes).toBe(14 + 3 + 11);
  });

  it('skips symlinked entries but publishes the rest', async () => {
    await put('site/index.html');
    await put(windows ? 'outside/secret.txt' : 'outside.txt', 'secret');
    await put('shared/logo.svg', '<svg/>');
    await symlink(
      join(workspace, windows ? 'outside' : 'outside.txt'),
      join(workspace, 'site/linked.txt'),
      windows ? directoryLinkType : 'file',
    );
    await symlink(join(workspace, 'shared'), join(workspace, 'site/shared'), directoryLinkType);

    const bundle = await collectSite(join(workspace, 'site'), [workspace]);

    expect(bundle.files.map((file) => file.path)).toEqual(['index.html']);
    expect(bundle.skippedLinks).toEqual(['linked.txt', 'shared']);
  });

  it('refuses an html file, a missing or symlinked directory and paths outside the workspace', async () => {
    await put('page.html');
    await put('site/index.html');
    await symlink(join(workspace, 'site'), join(workspace, 'alias'), directoryLinkType);
    const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'delion-other-')));
    await writeFile(join(elsewhere, 'index.html'), 'x');

    expect((await failure(collectSite('page.html', [workspace]))).message).toContain('.html');
    expect((await failure(collectSite('missing', [workspace]))).message).toContain('不存在');
    expect((await failure(collectSite('alias', [workspace]))).message).toContain('符号链接');
    expect((await failure(collectSite(elsewhere, [workspace]))).message).toContain(
      '不在当前工作区',
    );
    expect((await failure(collectSite('../', [workspace]))).message).toContain('不在当前工作区');
    expect((await failure(collectSite('site', []))).message).toContain('没有可用的工作区');
  });

  it('requires index.html to be a regular file at the root', async () => {
    await put('nested/sub/index.html');
    await put('dir-index/index.html/inner.txt');
    await put('target.html', '<p>x</p>');
    await mkdir(join(workspace, 'linked-index'));
    await symlink(
      join(workspace, windows ? 'dir-index/index.html' : 'target.html'),
      join(workspace, 'linked-index/index.html'),
      windows ? directoryLinkType : 'file',
    );

    for (const path of ['nested', 'dir-index', 'linked-index'])
      expect((await failure(collectSite(path, [workspace]))).message).toContain('index.html');
  });

  it('is not tripped by a path that resolves back into the workspace', async () => {
    await put('site/index.html');
    const bundle = await collectSite(join(workspace, 'other', '..', 'site'), [workspace]);
    expect(bundle.files).toHaveLength(1);
  });

  it('errors are local and never retryable', async () => {
    const error = await failure(collectSite('missing', [workspace]));
    expect(error).toMatchObject({ provider: null, status: null, retryable: false });
  });
});

describe('preflight', () => {
  const file = (path: string, size = 1): SiteFile => ({ path, size });

  it('enforces each platform file count and the Cloudflare per-file size', () => {
    const many = Array.from({ length: 15_001 }, (_, index) => file(`f${index}.txt`));
    expect(() => preflight('vercel', { files: many, totalBytes: many.length })).toThrow('15000');
    expect(preflight('netlify', { files: many, totalBytes: many.length })).toEqual([]);
    expect(() =>
      preflight('cloudflare', { files: [file('big.bin', 26 * MiB)], totalBytes: 26 * MiB }),
    ).toThrow('25 MiB');
    expect(
      preflight('edgeone', { files: [file('big.bin', 26 * MiB)], totalBytes: 26 * MiB }),
    ).toEqual([]);
  });

  it('rejects # and ? in Netlify paths and warns about the Vercel Hobby upload size', () => {
    expect(() => preflight('netlify', { files: [file('a#b.html')], totalBytes: 1 })).toThrow('#');
    expect(() => preflight('netlify', { files: [file('q?.html')], totalBytes: 1 })).toThrow('?');
    expect(preflight('vercel', { files: [file('index.html')], totalBytes: 101_000_000 })).toEqual([
      expect.stringContaining('100 MB'),
    ]);
  });
});

it('adds a generated file only when the site has none of its own', () => {
  const own: SiteFile[] = [{ path: '_redirects', size: 3, content: Buffer.from('own') }];
  expect(withGenerated(own, '_redirects', 'generated')).toBe(own);
  const added = withGenerated([], 'vercel.json', '{}');
  expect(added).toEqual([{ path: 'vercel.json', size: 2, content: Buffer.from('{}') }]);
});

it('maps common extensions to content types', () => {
  expect(mimeType('index.HTML')).toBe('text/html; charset=utf-8');
  expect(mimeType('app.wasm')).toBe('application/wasm');
  expect(mimeType('data.unknown')).toBe('application/octet-stream');
});
