import GithubSlugger from 'github-slugger';
import type { Nodes } from 'mdast';
import { readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { repositoryFiles } from './repository-files.ts';

const markdown = unified().use(remarkParse).use(remarkGfm);

function headingText(node: Nodes): string {
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
  if (node.type === 'text' || node.type === 'inlineCode') return node.value;
  return 'children' in node ? node.children.map(headingText).join('') : '';
}

export function markdownPage(source: string) {
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();
  const links: { url: string; line: number }[] = [];
  const visit = (node: Nodes): void => {
    const line = node.position?.start.line ?? 1;
    if (node.type === 'heading') anchors.add(slugger.slug(headingText(node)));
    if (node.type === 'link' || node.type === 'image' || node.type === 'definition')
      links.push({ url: node.url, line });
    if (node.type === 'html') {
      const markup = node.value.replace(/<!--[\s\S]*?-->/g, '');
      for (const tag of markup.matchAll(/<[a-z][\w:-]*(?:\s[^<>]*?)?>/gi)) {
        for (const attribute of tag[0].matchAll(
          /\s(href|src|id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
        )) {
          const value = attribute[2] ?? attribute[3] ?? '';
          const key = attribute[1]?.toLowerCase();
          if (key === 'href' || key === 'src') links.push({ url: value, line });
          else if (key === 'id' || (key === 'name' && /^<a\b/i.test(tag[0]))) anchors.add(value);
        }
      }
    }
    if ('children' in node) node.children.forEach(visit);
  };
  visit(markdown.parse(source));
  return { anchors, links };
}

export function brokenMarkdownLinks(
  files: readonly string[],
  authored: readonly string[],
  read: (file: string) => string,
): string[] {
  const targets = new Set(files);
  for (const file of files)
    for (let dir = posix.dirname(file); !targets.has(dir); dir = posix.dirname(dir))
      targets.add(dir);
  const pages = new Map<string, ReturnType<typeof markdownPage>>();
  const page = (file: string) => {
    const cached = pages.get(file);
    if (cached) return cached;
    const parsed = markdownPage(read(file));
    pages.set(file, parsed);
    return parsed;
  };
  const errors: string[] = [];
  for (const file of authored) {
    for (const { url, line } of page(file).links) {
      if (url.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(url)) continue;
      const [path = '', fragment = ''] = url.split(/#(.*)/s);
      try {
        const relative = decodeURIComponent(path.split('?')[0] ?? '');
        const target = relative
          ? posix.normalize(posix.join(posix.dirname(file), relative)).replace(/\/$/, '')
          : file;
        if (
          !targets.has(target) ||
          (target.endsWith('.md') &&
            fragment &&
            !page(target).anchors.has(decodeURIComponent(fragment)))
        )
          errors.push(`${file}:${line} ${url}`);
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
        errors.push(`${file}:${line} ${url}`);
      }
    }
  }
  return errors;
}

function treeViolations(files: readonly string[], agents: string): string[] {
  const tree = markdown
    .parse(agents)
    .children.find((node) => node.type === 'code' && node.value.startsWith('delion-bot/'));
  if (!tree || tree.type !== 'code') return ['AGENTS.md: directory tree is missing.'];
  const paths: string[] = [];
  const parents: string[] = [];
  for (const line of tree.value.split('\n')) {
    const branch = /[├└]─ ([\w.-]+\/?)/.exec(line);
    const entry = branch?.[1];
    if (!entry || !branch) continue;
    const level = branch.index / 3;
    parents.length = level;
    parents.push(entry);
    paths.push(parents.join(''));
  }

  const errors = paths
    .filter((path) =>
      path.endsWith('/') ? !files.some((file) => file.startsWith(path)) : !files.includes(path),
    )
    .map((path) => `AGENTS.md: missing ${path}`);
  for (const root of ['src/', 'src/core/', 'src/app/']) {
    const actual = new Set(
      files.flatMap((file) => {
        if (!file.startsWith(root)) return [];
        const directory = /^([^/]+\/)/.exec(file.slice(root.length))?.[1];
        return directory ? [root + directory] : [];
      }),
    );
    for (const path of actual)
      if (!paths.includes(path)) errors.push(`AGENTS.md: add ${path} to the directory tree.`);
  }
  const moduleNames = /modules\/[^\n]*\(([^)]+)\)/.exec(tree.value)?.[1];
  const declared = new Set(moduleNames?.split(',').map((part) => part.replace(/[^\w-]/g, '')));
  const actual = new Set(
    files.flatMap((file) => {
      const module = /^src\/modules\/([^/]+)\//.exec(file)?.[1];
      return module ? [module] : [];
    }),
  );
  for (const module of actual)
    if (!declared.has(module))
      errors.push(`AGENTS.md: add module ${module} to the directory tree.`);
  for (const module of declared)
    if (!actual.has(module))
      errors.push(`AGENTS.md: remove module ${module} from the directory tree.`);
  return errors;
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const root = resolve(import.meta.dirname, '..');
  const files = repositoryFiles(root);
  const authored = files.filter((file) => /^(?:[^/]+\.md|(?:docs|\.github)\/.+\.md)$/.test(file));
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  const errors = [
    ...brokenMarkdownLinks(files, authored, read),
    ...treeViolations(files, read('AGENTS.md')),
  ];
  if (errors.length) throw new Error(`Documentation checks failed:\n${errors.join('\n')}`);
  console.log(
    `Checked links in ${authored.length} Markdown files and the AGENTS.md directory tree.`,
  );
}
