export type SummaryRepair = 'fences' | 'preamble' | 'duplicate-lines';

export interface SummaryRepairResult {
  text: string;
  repairs: readonly SummaryRepair[];
}

export interface SummarySection {
  heading: string;
  level: number;
  bytes: number;
  lines: number;
  bullets: number;
  empty: boolean;
}

export type SummaryStructureIssueCode = 'empty-section' | 'duplicate-heading' | 'unclosed-fence';

export interface SummaryStructureIssue {
  code: SummaryStructureIssueCode;
  heading?: string;
}

export interface SummaryStructure {
  bytes: number;
  lines: number;
  preambleBytes: number;
  sections: readonly SummarySection[];
  bullets: number;
  checkboxes: number;
  fences: number;
  issues: readonly SummaryStructureIssue[];
}

const preamble =
  /^(?:here(?:'s| is) (?:a |the )?(?:concise |brief |short |detailed )?summary(?: of [^:\n]*)?|summary)\s*:?\s*$/i;
const wrappedFence = /^```[\w-]*[ \t]*\n([\s\S]*?)\n```[ \t]*$/;
const heading = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const bullet = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const checkbox = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[[ xX]\][ \t]+/;

function byteLength(value: string) {
  return Buffer.byteLength(value);
}

export function repairSummary(text: string): SummaryRepairResult {
  const repairs: SummaryRepair[] = [];
  let value = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  const fenced = wrappedFence.exec(value);
  if (fenced) {
    value = fenced[1]!.trim();
    repairs.push('fences');
  }
  let lines = value.split('\n');
  const first = lines.findIndex((line) => line.trim());
  if (first >= 0 && preamble.test(lines[first]!.trim())) {
    lines = lines.slice(first + 1);
    repairs.push('preamble');
  }
  lines = lines.map((line) => line.replace(/[ \t]+$/, ''));
  const trimmed = lines.map((line) => line.trim());
  const contentCounts = new Map<string, number>();
  for (const line of trimmed)
    if (line.length >= 32) contentCounts.set(line, (contentCounts.get(line) ?? 0) + 1);
  const dropped = new Set<string>();
  const kept: string[] = [];
  let previous = '';
  let duplicates = false;
  for (const [index, line] of lines.entries()) {
    const normalized = trimmed[index]!;
    if (normalized && normalized === previous) {
      duplicates = true;
      continue;
    }
    if (normalized.length >= 32 && (contentCounts.get(normalized) ?? 0) >= 4) {
      if (dropped.has(normalized)) {
        duplicates = true;
        continue;
      }
      dropped.add(normalized);
    }
    kept.push(line);
    previous = normalized;
  }
  if (duplicates) repairs.push('duplicate-lines');
  const compact: string[] = [];
  for (const line of kept) {
    if (!line.trim() && !compact.at(-1)?.trim()) continue;
    compact.push(line);
  }
  return { text: compact.join('\n').trim(), repairs };
}

export function summaryStructure(text: string): SummaryStructure {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const sections: SummarySection[] = [];
  const issues: SummaryStructureIssue[] = [];
  const headings = new Map<string, number>();
  const duplicateHeadings = new Set<string>();
  let preambleBytes = 0;
  let bullets = 0;
  let checkboxes = 0;
  let fences = 0;
  let inFence = false;
  let current:
    | {
        heading: string;
        level: number;
        body: string[];
        bullets: number;
      }
    | undefined;
  const close = () => {
    if (!current) return;
    const body = current.body.join('\n').trim();
    sections.push({
      heading: current.heading,
      level: current.level,
      bytes: byteLength(body),
      lines: current.body.filter((line) => line.trim()).length,
      bullets: current.bullets,
      empty: !body,
    });
    current = undefined;
  };
  for (const line of lines) {
    if (/^[ \t]*```/.test(line)) {
      fences++;
      inFence = !inFence;
    }
    if (!inFence) {
      const matched = heading.exec(line.trim());
      if (matched) {
        close();
        const title = matched[2]!.trim();
        const key = title.toLowerCase();
        const count = (headings.get(key) ?? 0) + 1;
        headings.set(key, count);
        if (count > 1 && !duplicateHeadings.has(key)) {
          duplicateHeadings.add(key);
          issues.push({ code: 'duplicate-heading', heading: title });
        }
        current = { heading: title, level: matched[1]!.length, body: [], bullets: 0 };
        continue;
      }
    }
    const isBullet = !inFence && bullet.test(line);
    const isCheckbox = !inFence && checkbox.test(line);
    if (isBullet) bullets++;
    if (isCheckbox) checkboxes++;
    if (current) {
      current.body.push(line);
      if (isBullet) current.bullets++;
    } else preambleBytes += byteLength(line) + 1;
  }
  close();
  if (inFence) issues.push({ code: 'unclosed-fence' });
  for (const section of sections)
    if (section.empty) issues.push({ code: 'empty-section', heading: section.heading });
  return {
    bytes: byteLength(text),
    lines: lines.length,
    preambleBytes: Math.max(0, preambleBytes - 1),
    sections,
    bullets,
    checkboxes,
    fences,
    issues,
  };
}
