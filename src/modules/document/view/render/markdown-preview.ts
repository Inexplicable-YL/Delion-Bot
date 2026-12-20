import { t as i18nT } from '../../../../core/protocol/i18n';
import markdownKatex from '@vscode/markdown-it-katex';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import katex from 'katex';
import MarkdownIt from 'markdown-it';

const languageAliases = new Map([
  ['shell', 'sh'],
  ['py3', 'python'],
  ['tsx', 'typescript'],
]);

const alertLabels = new Map([
  ['NOTE', 'Note'],
  ['TIP', 'Tip'],
  ['IMPORTANT', 'Important'],
  ['WARNING', 'Warning'],
  ['CAUTION', 'Caution'],
]);

const markdownPreviewEngine: MarkdownIt = new MarkdownIt({
  html: true,
  linkify: true,
  highlight: (source, language) => {
    if (language.toLowerCase() === 'mermaid')
      return `<span class="markdown-mermaid-source">${markdownPreviewEngine.utils.escapeHtml(source)}</span>`;
    const name = languageAliases.get(language.toLowerCase()) ?? language;
    return name && hljs.getLanguage(name)
      ? hljs.highlight(source, { language: name, ignoreIllegals: true }).value
      : '';
  },
});
const mathOptions = { katex, output: 'mathml' as const, throwOnError: false };
const mathPlugin = markdownKatex as typeof markdownKatex & { default?: typeof markdownKatex };
markdownPreviewEngine.use(mathPlugin.default ?? mathPlugin, mathOptions);
const renderMathBlock = markdownPreviewEngine.renderer.rules.math_block!;
markdownPreviewEngine.renderer.rules.math_block = (tokens, index, options, env, renderer) =>
  `<div${renderer.renderAttrs(tokens[index]!)}>${renderMathBlock(tokens, index, options, env, renderer)}</div>\n`;
markdownPreviewEngine.linkify.set({ fuzzyLink: false });
markdownPreviewEngine.core.ruler.after('inline', 'preview_tasks', ({ tokens }) => {
  for (const [index, item] of tokens.entries()) {
    if (item.type !== 'list_item_open' || !item.map || tokens[index + 1]?.type !== 'paragraph_open')
      continue;
    const first = tokens[index + 2]?.children?.[0];
    const marker = first?.type === 'text' && /^\[([ xX])\](?=[ \t]|$)/.exec(first.content);
    if (!first || !marker) continue;
    first.content = first.content.slice(marker[0].length);
    item.attrSet('data-markdown-task-line', String(item.map[0]));
    if (marker[1] !== ' ') item.attrSet('data-markdown-task-checked', '');
  }
});
markdownPreviewEngine.core.ruler.after('inline', 'preview_alerts', ({ tokens, Token }) => {
  for (const [index, quote] of tokens.entries()) {
    if (quote.type !== 'blockquote_open' || tokens[index + 1]?.type !== 'paragraph_open') continue;
    const children = tokens[index + 2]?.children;
    const marker = children?.[0];
    if (!children || marker?.type !== 'text') continue;
    const kind = /^\[!([A-Z]+)\][ \t]*$/.exec(marker.content)?.[1];
    const label = kind && alertLabels.get(kind);
    if (!label) continue;
    const next = children[1];
    if (next && next.type !== 'softbreak' && next.type !== 'hardbreak') continue;
    quote.attrSet('class', `markdown-alert-${kind.toLowerCase()}`);
    const title = new Token('html_inline', '', 0);
    title.content = `<span class="markdown-alert-title">${label}</span>`;
    children.splice(0, next ? 2 : 1, title);
  }
});
markdownPreviewEngine.core.ruler.after('inline', 'preview_headings', ({ tokens }) => {
  const headings = new Set<string>();
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'heading_open') continue;
    const slug = (tokens[index + 1]?.content ?? '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '')
      .trim()
      .replace(/\s/g, '-');
    let id = slug;
    for (let suffix = 1; headings.has(id); suffix++) id = `${slug}-${suffix}`;
    headings.add(id);
    token.attrSet('id', id);
  }
});

export function renderMarkdownPreview(
  text: string,
  options?: {
    attributes?: string[];
    resolveImage?: (src: string) => string;
    decorate?: (tokens: ReturnType<MarkdownIt['parse']>) => void;
    editableTasks?: boolean;
    mapSource?: boolean;
  },
) {
  const env = {};
  const tokens = markdownPreviewEngine.parse(text, env);
  if (options?.mapSource) {
    for (const [index, token] of tokens.entries()) {
      if (!token.map || token.hidden || token.nesting < 0 || token.type === 'inline') continue;
      const next = tokens[index + 1];
      if (
        token.nesting === 1 &&
        next?.map &&
        !next.hidden &&
        next.nesting === 1 &&
        token.type !== 'tr_open'
      )
        continue;
      const data = (next?.hidden && next.map ? next.map : token.map).join(':');
      if (token.type === 'html_block') {
        token.content = token.content.replace(
          /^(\s*<[a-z][\w-]*)(?=[\s/>])/i,
          `$1 data-markdown-source="${data}"`,
        );
      } else {
        token.attrSet('data-markdown-source', data);
      }
    }
  }
  options?.decorate?.(tokens);
  const html = markdownPreviewEngine.renderer.render(tokens, markdownPreviewEngine.options, env);
  const preview = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'audio', 'video'],
    FORBID_ATTR: ['name', 'download', 'ping', 'target', 'autofocus'],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: [
      ...(options?.attributes ?? []),
      ...(options?.mapSource ? ['data-markdown-source'] : []),
      'data-markdown-task-line',
      'data-markdown-task-checked',
    ],

    SANITIZE_NAMED_PROPS: true,
  });
  for (const element of preview.querySelectorAll<HTMLElement>('[class], [style]')) {
    const classes = [...element.classList].filter(
      (name) =>
        (element.matches('pre code span') &&
          (/^hljs-[\w-]+$/.test(name) || name === 'markdown-mermaid-source')) ||
        (element.matches('blockquote') &&
          /^markdown-alert-(note|tip|important|warning|caution)$/.test(name)) ||
        (element.matches('blockquote p span') && name === 'markdown-alert-title'),
    );
    if (classes.length) element.setAttribute('class', classes.join(' '));
    else element.removeAttribute('class');
    const alignment = element.style?.textAlign;
    element.removeAttribute('style');
    if (alignment && /^(left|center|right|justify|start|end)$/.test(alignment))
      element.style.textAlign = alignment;
  }
  for (const item of preview.querySelectorAll<HTMLLIElement>('li[data-markdown-task-line]')) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'markdown-task';
    box.defaultChecked = item.hasAttribute('data-markdown-task-checked');
    box.disabled = !options?.editableTasks;
    box.setAttribute('aria-label', i18nT('document.task_completion_status'));
    box.dataset.markdownTaskLine = item.dataset.markdownTaskLine!;
    item.removeAttribute('data-markdown-task-line');
    item.removeAttribute('data-markdown-task-checked');
    const paragraph = item.firstElementChild;
    (paragraph?.tagName === 'P' ? paragraph : item).prepend(box);
  }
  for (const link of preview.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('#')) continue;
    if (/^https?:\/\//i.test(href)) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else {
      link.removeAttribute('href');
    }
  }
  const imageUrl = (src: string) => {
    if (/^https?:\/\/|^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i.test(src)) return src;
    const resolved = options?.resolveImage?.(src);
    return resolved?.startsWith('nisyro-resource://') ? resolved : null;
  };
  for (const image of preview.querySelectorAll<HTMLImageElement>('img')) {
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    const src = image.getAttribute('src');
    const resolved = src && imageUrl(src);
    if (resolved) image.setAttribute('src', resolved);
    else image.removeAttribute('src');
  }
  for (const element of preview.querySelectorAll('[srcset]')) {
    const srcset = element.getAttribute('srcset')!;
    element.removeAttribute('srcset');
    if (!element.matches('img, picture source') || /(?:^|[\s,])data:/i.test(srcset)) continue;
    const candidates = srcset.split(',').flatMap((candidate) => {
      const [src, descriptor, ...extra] = candidate.trim().split(/\s+/);
      if (!src || extra.length || (descriptor && !/^\d+w$|^\d*\.?\d+x$/.test(descriptor)))
        return [];
      const url = imageUrl(src);
      return url ? [descriptor ? `${url} ${descriptor}` : url] : [];
    });
    if (candidates.length) element.setAttribute('srcset', candidates.join(', '));
  }
  return preview;
}
