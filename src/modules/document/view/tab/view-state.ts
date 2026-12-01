import { create } from 'zustand';
import type { DocumentMode } from '../../../../ui/DocumentToolbar';

export const useDocumentView = create<{
  modes: Record<string, DocumentMode>;
  scrolls: Record<string, number>;
}>(() => ({ modes: {}, scrolls: {} }));

export const rememberDocumentMode = (key: string, mode: DocumentMode) =>
  useDocumentView.setState((state) => ({ modes: { ...state.modes, [key]: mode } }));

export const rememberDocumentScroll = (key: string, top: number) =>
  useDocumentView.setState((state) => ({ scrolls: { ...state.scrolls, [key]: top } }));

export const documentScrollOf = (key: string) => useDocumentView.getState().scrolls[key] ?? 0;
