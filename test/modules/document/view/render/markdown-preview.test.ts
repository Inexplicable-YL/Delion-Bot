// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { renderMarkdownPreview } from '../../../../../src/modules/document/view/render/markdown-preview';

it('renders a README alert with a heading and retains its formatted body', () => {
  const preview = renderMarkdownPreview(
    '> [!IMPORTANT]\n> Read the **terms**.\n\n> Ordinary quote',
  );
  const important = preview.querySelector('blockquote.markdown-alert-important');
  expect(important?.querySelector('.markdown-alert-title')?.textContent).toBe('Important');
  expect(important?.querySelector('strong')?.textContent).toBe('terms');
  expect(preview.querySelector('blockquote:last-child')?.textContent?.trim()).toBe(
    'Ordinary quote',
  );
});

it('renders equations while keeping dollar signs in code as source text', () => {
  const preview = renderMarkdownPreview('An equation $x^2$.\n\n`$x$`');
  expect(preview.querySelector('math msup')?.textContent).toBe('x2');
  expect(preview.querySelector('code')?.textContent).toBe('$x$');
});

it('renders headings, tables and workspace images in the shared Markdown preview', () => {
  const preview = renderMarkdownPreview(
    '# Guide\n\n![Map](map.png)\n\n| Name |\n| --- |\n| Map |',
    {
      resolveImage: (src) => `delion-resource://note-asset/${src}?id=note`,
    },
  );
  expect(preview.querySelector('h1#user-content-guide')?.textContent).toBe('Guide');
  expect(preview.querySelector('tbody td')?.textContent).toBe('Map');
  expect(preview.querySelector('img')?.getAttribute('src')).toBe(
    'delion-resource://note-asset/map.png?id=note',
  );
});

it('renders embedded README HTML while keeping fenced HTML as highlighted code', () => {
  const preview = renderMarkdownPreview(
    '<div align="center">\n\n<picture>\n<source media="(prefers-color-scheme: dark)" srcset="dark.png 2x">\n<img src="light.png" width="160" onerror="alert(1)">\n</picture>\n\n</div>\n\n<details>\n<summary>More</summary>\n\n**Details**\n\n</details>\n\n```html\n<p>Example</p>\n```',
    { resolveImage: (src) => `delion-resource://note-asset/${src}?id=note` },
  );
  expect(preview.querySelector('div[align="center"] picture img')?.getAttribute('width')).toBe(
    '160',
  );
  expect(preview.querySelector('picture source')?.getAttribute('srcset')).toBe(
    'delion-resource://note-asset/dark.png?id=note 2x',
  );
  expect(preview.querySelector('details strong')?.textContent).toBe('Details');
  expect(preview.querySelector('pre code .hljs-tag')?.textContent).toBe('<p>');
  expect(preview.querySelector('[onerror]')).toBeNull();
});
