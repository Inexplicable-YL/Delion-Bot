export function localPathsOf(files: File[]): string[] {
  return files.map((file) => window.nisyro?.pathForFile(file) ?? '').filter(Boolean);
}
