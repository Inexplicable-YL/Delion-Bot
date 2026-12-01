import { lazy } from 'react';

export const MarkdownPreview = lazy(() =>
  import('./render/MarkdownPreview').then((module) => ({ default: module.MarkdownPreview })),
);
export type {
  MarkdownPreviewEditor,
  MarkdownPreviewSelection,
  MarkdownSelection,
} from './render/MarkdownPreview';
export { MarkdownPreviewArticle } from './render/MarkdownPreviewArticle';
export { renderMarkdownPreview } from './render/markdown-preview';
export { ViewerSurface, type ViewerBranch } from './tab/ViewerSurface';
export { DocumentTab } from './tab/DocumentTab';
export type { DocumentSurface, DocumentTabTarget } from './tab/tab-id';
export { documentSurfaceOf, documentTabId, parseDocumentTabId } from './tab/tab-id';

export { readDocument } from './tab/document-content';
export {
  EditorSourceProvider,
  useEditorSource,
  type DocumentDraft,
  type EditorSource,
} from './edit/EditorSource';
export { useDocumentDrafts } from './edit/drafts';
export { MarkdownEditor } from './edit/MarkdownEditor';
export {
  ContentLoaderProvider,
  useContentLoader,
  type ContentLoader,
  type LoadedDocument,
} from './tab/Loader';
export { useEditorSettings } from './viewers/editor-settings';
export { CodeScrollbar } from './viewers/CodeScrollbar';
export { CodeViewer } from './viewers/CodeViewer';
export { FileThumbnail } from './viewers/FileThumbnail';
export { ImagePreview } from './viewers/ImagePreview';
export { connectCodeScrollbars } from './viewers/code-scrollbars';
export { findKeyOf, useFindStore } from './find/find';
export {
  editorFindTarget,
  editorSearchKeymap,
  findHighlights,
  syncFind,
} from './find/find-highlight';
export type { FindTarget } from './find/find';
export { documentFind } from './find/FindBubble';
export { mermaidConfig, renderMermaid } from './render/mermaid';
export {
  codeHighlightStyle,
  codeIndentGuides,
  codeLayout,
  markdownHighlightStyle,
} from './render/syntax-highlight';
