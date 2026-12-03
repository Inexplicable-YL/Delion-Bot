// @vitest-environment jsdom
import { createTwoFilesPatch } from 'diff';
import { expect, it } from 'vitest';
import { renderMarkdownDiff } from '../../../../../src/modules/review/view/diff/markdown-diff';
import { renderMarkdownPreview } from '../../../../../src/modules/document/view/render/markdown-preview';

function render(before: string | null, after: string | null) {
  const patch = createTwoFilesPatch('a/README.md', 'b/README.md', before ?? '', after ?? '');
  return renderMarkdownDiff(before, after, patch).html.map((html) => {
    const container = document.createElement('div');
    container.innerHTML = html;
    return container;
  });
}

it('maps changed source lines to rendered blocks and preserves inline formatting', () => {
  const before =
    '# Guide\n\n- Keep this\n- **Use old** config\n\n| Value |\n| --- |\n| low |\n\n```ts\nconst size = 1;\n```\n';
  const after = before.replace('old', 'new').replace('low', 'high').replace('1;', '2;');
  const [original, modified] = render(before, after);
  expect(original?.querySelector('h1[data-markdown-change]')).toBeNull();
  expect(original?.querySelector('li[data-markdown-change] strong mark')?.textContent).toBe('old');
  expect(modified?.querySelector('li[data-markdown-change] strong mark')?.textContent).toBe('new');
  expect(modified?.querySelector('tbody tr[data-markdown-change] mark')?.textContent).toBe('high');
  expect(modified?.querySelector('thead tr[data-markdown-change]')).toBeNull();
  expect(modified?.querySelector('pre[data-markdown-change] code mark')?.textContent).toBe('2');
});

it('renders a new file and removes active content from embedded HTML', () => {
  const [original, modified] = render(
    null,
    '# New\n\n<img alt="diagram" src="https://example.com/image.png" onerror="alert(1)">\n\n<script>alert(1)</script>\n',
  );
  expect(original?.childElementCount).toBe(0);
  expect(modified?.querySelector('h1[data-markdown-change]')?.textContent).toBe('New');
  expect(modified?.querySelector('img')?.getAttribute('src')).toBe('https://example.com/image.png');
  expect(modified?.querySelector('script, [onerror]')).toBeNull();
});

it('pairs unchanged blocks after a long insertion and a later deletion', () => {
  const inserted = Array.from({ length: 24 }, (_, index) => `Inserted paragraph ${index}`).join(
    '\n\n',
  );
  const before =
    '# Start\n\nOld paragraph\n\n## Shared\n\nKeep one\n\nKeep two\n\nRemove me\n\n## End\n';
  const after = before
    .replace('Old paragraph', `Old paragraph\n\n${inserted}`)
    .replace('Remove me\n\n', '');
  const [original, modified] = render(before, after);
  const anchors = (pane: HTMLDivElement | undefined) =>
    Array.from(pane?.querySelectorAll('h2[data-markdown-anchor]') ?? [], (heading) =>
      heading.getAttribute('data-markdown-anchor'),
    );
  expect(anchors(original)).toHaveLength(2);
  expect(anchors(modified)).toEqual(anchors(original));
  expect(modified?.querySelectorAll('p[data-markdown-change][data-markdown-anchor]')).toHaveLength(
    0,
  );
});

it('keeps embedded HTML blocks intact when part of the opening markup changes', () => {
  const before = '<details>\n<summary>Original</summary>\n\n**Details**\n\n</details>\n';
  const [, modified] = render(before, before.replace('Original', 'Modified'));
  expect(modified?.querySelector('details[data-markdown-change] summary')?.textContent).toBe(
    'Modified',
  );
  expect(modified?.querySelector('details strong')?.textContent).toBe('Details');
});

it('matches the ordinary preview markup after removing scroll anchors', () => {
  const text =
    '# Guide\n\n<div align="center">\n\n**Centered**\n\n</div>\n\n> [!TIP]\n> A tip.\n\n```html\n<b>Code</b>\n```\n';
  const ordinary = document.createElement('div');
  ordinary.append(renderMarkdownPreview(text));
  for (const pane of render(text, text)) {
    for (const anchor of pane.querySelectorAll('[data-markdown-anchor]'))
      anchor.removeAttribute('data-markdown-anchor');
    expect(pane.innerHTML).toBe(ordinary.innerHTML);
  }
});
