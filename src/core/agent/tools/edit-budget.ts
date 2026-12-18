export const maxDiffDistance = 2000;

export function exceedsEditBudget(edits: readonly { oldText: string; newText: string }[]): boolean {
  let remaining = maxDiffDistance;
  for (const { oldText, newText } of edits) {
    const shorter = Math.min(oldText.length, newText.length);
    let start = 0;
    while (start < shorter && oldText[start] === newText[start]) start++;
    let suffix = 0;
    while (suffix < shorter - start && oldText.at(-1 - suffix) === newText.at(-1 - suffix))
      suffix++;
    for (const text of [oldText, newText]) {
      const end = text.length - suffix;
      if (start === end) continue;
      if (--remaining < 0) return true;
      for (let index = start; index < end - 1; index++) {
        if (text.charCodeAt(index) === 10 && --remaining < 0) return true;
      }
    }
  }
  return false;
}
