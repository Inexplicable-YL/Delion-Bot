import { t as i18nT } from '../../../core/protocol/i18n';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SiteProvider } from '../contract';
import { localFailure } from './errors';

export interface SiteFile {
  path: string;
  size: number;
  absolute?: string;
  content?: Buffer;
}

export interface SiteBundle {
  root: string;
  files: SiteFile[];
  totalBytes: number;
  ignored: string[];
  skippedLinks: string[];
}

export const MiB = 1024 * 1024;

export const commonLimits = { files: 20_000, totalBytes: 200 * MiB };

export const providerLimits: Record<
  SiteProvider,
  { files: number; fileBytes?: number; softTotalBytes?: number }
> = {
  cloudflare: { files: 20_000, fileBytes: 25 * MiB },
  netlify: { files: 25_000 },
  vercel: { files: 15_000, softTotalBytes: 100 * 1000 * 1000 },
  edgeone: { files: 20_000 },
  'edgeone-china': { files: 20_000 },
};

const ignoredNames = new Set(['.git', 'node_modules', '.DS_Store']);

export function ignoredName(name: string) {
  return ignoredNames.has(name) || name.startsWith('.env');
}

function inside(root: string, target: string) {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

async function fenced(target: string, roots: string[]) {
  const real = await Promise.all(roots.map((root) => realpath(root).catch(() => resolve(root))));
  return real.some((root) => inside(root, target));
}

export async function collectSite(path: string, roots: string[]): Promise<SiteBundle> {
  const stage = 'validate';
  if (roots.length === 0) throw localFailure(stage, i18nT('deploy.there_is_no_workspace'));
  if (/\.html?$/i.test(path)) throw localFailure(stage, i18nT('deploy.path_must_be_a'));
  const target = isAbsolute(path) ? resolve(path) : resolve(roots[0]!, path);
  if (!roots.some((root) => inside(resolve(root), target)) && !(await fenced(target, roots)))
    throw localFailure(
      stage,
      i18nT('deploy.directory_is_not_in', {
        value0: target,
      }),
    );
  const info = await lstat(target).catch(() => null);
  if (!info)
    throw localFailure(stage, i18nT('deploy.directory_does_not_exist', { value0: target }));
  if (info.isSymbolicLink())
    throw localFailure(stage, i18nT('deploy.path_cannot_be_a', { value0: target }));
  if (!info.isDirectory())
    throw localFailure(stage, i18nT('deploy.path_is_not_a', { value0: target }));
  const real = await realpath(target);
  if (!(await fenced(real, roots)))
    throw localFailure(
      stage,
      i18nT('deploy.directory_is_not_in', {
        value0: target,
      }),
    );
  const index = await lstat(join(real, 'index.html')).catch(() => null);
  if (!index?.isFile()) throw localFailure(stage, i18nT('deploy.there_must_be_index'));

  const files: SiteFile[] = [];
  const ignored: string[] = [];
  const skippedLinks: string[] = [];
  let totalBytes = 0;
  const walk = async (directory: string) => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const posix = relative(real, absolute).split(sep).join('/');
      if (ignoredName(entry.name)) {
        ignored.push(posix);
        continue;
      }
      if (entry.isSymbolicLink()) {
        skippedLinks.push(posix);
        continue;
      }
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      const { size } = await lstat(absolute);
      files.push({ path: posix, size, absolute });
      totalBytes += size;
      if (files.length > commonLimits.files)
        throw localFailure(
          stage,
          i18nT('deploy.the_number_of_files_2', {
            value0: commonLimits.files,
          }),
        );
      if (totalBytes > commonLimits.totalBytes)
        throw localFailure(
          stage,
          i18nT('deploy.total_size_exceeds_limit', {
            value0: commonLimits.totalBytes / MiB,
          }),
        );
    }
  };
  await walk(real);
  if (files.length === 0) throw localFailure(stage, i18nT('deploy.there_are_no_publishable'));
  return { root: real, files, totalBytes, ignored, skippedLinks };
}

export function preflight(
  provider: SiteProvider,
  bundle: Pick<SiteBundle, 'files' | 'totalBytes'>,
) {
  const limit = providerLimits[provider];
  const stage = 'preflight';
  if (bundle.files.length > limit.files)
    throw localFailure(
      stage,
      i18nT('deploy.the_number_of_files', { value0: bundle.files.length, value1: limit.files }),
      provider,
    );
  if (limit.fileBytes) {
    const large = bundle.files.find((file) => file.size > limit.fileBytes!);
    if (large)
      throw localFailure(
        stage,
        i18nT('deploy.the_size_of_exceeds', { value0: large.path, value1: limit.fileBytes / MiB }),
        provider,
      );
  }
  if (provider === 'netlify') {
    const invalid = bundle.files.find((file) => /[#?]/.test(file.path));
    if (invalid)
      throw localFailure(
        stage,
        i18nT('deploy.netlify_does_not_accept', { value0: invalid.path }),
        provider,
      );
  }
  const notices: string[] = [];
  if (limit.softTotalBytes && bundle.totalBytes > limit.softTotalBytes)
    notices.push(i18nT('deploy.the_total_size_exceeds'));
  return notices;
}

export function fileContent(file: SiteFile): Promise<Buffer> {
  if (file.content) return Promise.resolve(file.content);
  return readFile(file.absolute!);
}

export function withGenerated(files: SiteFile[], path: string, content: string): SiteFile[] {
  if (files.some((file) => file.path === path)) return files;
  const buffer = Buffer.from(content);
  return [...files, { path, size: buffer.length, content: buffer }];
}

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
};

export function mimeType(path: string) {
  return mimeTypes[extname(path).toLowerCase()] ?? 'application/octet-stream';
}
