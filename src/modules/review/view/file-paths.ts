export const STATUS_TEXT = {
  added: 'review.new',
  modified: 'review.modify',
  deleted: 'review.delete',
} as const;

const lastSeparator = (path: string) => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
export const basenameOf = (path: string) => path.slice(lastSeparator(path) + 1) || path;
export const dirnameOf = (path: string) => path.slice(0, Math.max(0, lastSeparator(path)));
