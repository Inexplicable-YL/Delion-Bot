import { fencedLines } from './summary-structure';

export type SummaryIssue = 'empty' | 'no-content' | 'repetitive' | 'duplicated-lines';

export interface SummaryQuality {
  usable: boolean;
  issues: readonly SummaryIssue[];
  normalized: string;
}

function hasContent(text: string) {
  return /[\p{L}\p{N}]/u.test(text);
}

function hasRepeatedRun(text: string) {
  let run = 0;
  let previous = '';
  for (const character of text) {
    if (character === previous) run += 1;
    else {
      previous = character;
      run = 1;
    }
    if (run >= 64 && (hasContent(character) || (character.trim() && run * 2 >= text.length)))
      return true;
  }
  return false;
}

function hasDuplicatedLines(lines: readonly string[]) {
  if (lines.length < 4) return false;
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  for (const [line, count] of counts)
    if (count >= 4 && (line.length >= 32 || count >= lines.length * 0.75)) return true;
  return false;
}

export function checkSummaryQuality(text: string): SummaryQuality {
  const normalized = text.trim();
  const issues: SummaryIssue[] = [];
  if (!normalized) issues.push('empty');
  else {
    if (!hasContent(normalized)) issues.push('no-content');
    const source = normalized.split(/\r?\n/);
    const fenced = fencedLines(source);
    const lines = source
      .filter((_, index) => !fenced.has(index))
      .map((line) => line.trim())
      .filter(Boolean);
    if (hasRepeatedRun(lines.join('\n'))) issues.push('repetitive');
    if (hasDuplicatedLines(lines)) issues.push('duplicated-lines');
  }
  return { usable: issues.length === 0, issues, normalized };
}
