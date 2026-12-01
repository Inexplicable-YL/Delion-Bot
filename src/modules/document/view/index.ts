import { lazy } from 'react';

export const MarkdownPreview = lazy(() =>
  import('./MarkdownPreview').then((module) => ({ default: module.MarkdownPreview })),
);
export type {
  MarkdownPreviewEditor,
  MarkdownPreviewSelection,
  MarkdownSelection,
} from './MarkdownPreview';
export { MarkdownPreviewArticle } from './MarkdownPreviewArticle';
export { renderMarkdownPreview } from './markdown-preview';
export { NoteTab, parseNoteTabId } from './NoteTab';
export { PreviewTab, type PreviewBranch } from './PreviewTab';
export { parsePreviewTabId, type PreviewTabTarget } from './tab-id';
export {
  NoteDraftSourceProvider,
  useNoteDraftSource,
  type NoteDraft,
  type NoteDraftSource,
} from './DraftSource';
export { useNoteDrafts } from './drafts';
export { MarkdownEditor } from './MarkdownEditor';
export {
  ContentLoaderProvider,
  useContentLoader,
  type ContentLoader,
  type LoadedDocument,
} from './Loader';
export { useEditorSettings } from './editor-settings';
export { CodeScrollbar } from './CodeScrollbar';
export { CodeViewer } from './CodeViewer';
export { FileThumbnail } from './FileThumbnail';
export { ImagePreview } from './ImagePreview';
export { connectCodeScrollbars } from './code-scrollbars';
export { findKeyOf, useFindStore } from './find';
export { editorFindTarget, editorSearchKeymap, findHighlights, syncFind } from './find-highlight';
export type { FindTarget } from './find';
export { documentFind } from './FindBubble';
export { mermaidConfig, renderMermaid } from './mermaid';
export {
  codeHighlightStyle,
  codeIndentGuides,
  codeLayout,
  markdownHighlightStyle,
} from './syntax-highlight';
