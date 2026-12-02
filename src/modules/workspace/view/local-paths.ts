export function localPathsOf(files: File[]): string[] {
  return files.map((file) => window.delionBot?.pathForFile(file) ?? '').filter(Boolean);
}
