import { createContext, useContext, type ReactNode } from 'react';
import type { TabId } from '../../../core/protocol/workbench';

export interface ReviewHost {
  open(tab: TabId): void;
  addToChat?(projectId: string, text: string): Promise<void>;
}

const detached: ReviewHost = { open: () => {} };

const ReviewHostContext = createContext<ReviewHost>(detached);

export function ReviewHostProvider({ host, children }: { host: ReviewHost; children: ReactNode }) {
  return <ReviewHostContext.Provider value={host}>{children}</ReviewHostContext.Provider>;
}

export function useReviewHost(): ReviewHost {
  return useContext(ReviewHostContext);
}
