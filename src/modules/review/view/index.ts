import { lazy } from 'react';

export { reviewClient } from './client';
export { basenameOf, dirnameOf } from './file-paths';
export { ReviewHostProvider } from './ReviewHost';
export { reviewedProjectPath, reviewTabId, reviewTabTitle } from './tab/tab-id';
export { ReviewTabLabel, reviewTabWide } from './tab/ReviewTabLabel';
export { FileTimeline } from './timeline/FileTimeline';
export { ProjectChanges } from './timeline/ProjectChanges';
export { ProjectTimeline } from './timeline/ProjectTimeline';

export const ReviewTab = lazy(() =>
  import('./tab/ReviewTab').then((module) => ({ default: module.ReviewTab })),
);

export const EditDiffCard = lazy(() =>
  import('./diff/PierreDiff').then((module) => ({ default: module.EditDiffCard })),
);

export const CodeFileCard = lazy(() =>
  import('./diff/PierreDiff').then((module) => ({ default: module.CodeFileCard })),
);
