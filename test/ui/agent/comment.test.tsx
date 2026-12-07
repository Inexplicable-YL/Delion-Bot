// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('../../../src/ui/HoverCard', () => ({
  HoverCard: ({ children }: { children: ReactNode }) => <>{children}</>,
  HoverCardTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  HoverCardContent: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { CommentCard } from '../../../src/ui/agent/Comment';

it.each([false, true])(
  'previews only selected content while retaining model context separately (image: %s)',
  async (imageSelection) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    const item = {
      quote: 'private file path and document coordinates',
      preview: 'selected document text',
      comment: '',
    };
    try {
      await act(async () =>
        root.render(
          <CommentCard
            item={item}
            image={
              imageSelection ? { src: '/selected-region.png', alt: 'Selected region' } : undefined
            }
            onRemove={() => {}}
          />,
        ),
      );
      expect(host.textContent).not.toContain(item.quote);
      if (imageSelection) {
        expect(host.querySelector('img')?.getAttribute('src')).toBe('/selected-region.png');
        expect(host.textContent).not.toContain(item.preview);
      } else {
        expect(host.textContent).toContain(item.preview);
        expect(host.querySelector('img')).toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
