interface Range {
  start: number;
  end: number;
}

function lineRanges(spec: string) {
  const parts = spec.split(',');
  if (parts.length > 32) throw new Error('Select up to 32 line ranges at once.');
  const ranges = parts.map((part) => {
    const match = /^\s*([1-9]\d{0,8})(?:\s*-\s*([1-9]\d{0,8}))?\s*$/.exec(part);
    if (!match)
      throw new Error('Use comma-separated line numbers or inclusive ranges, e.g. 4,17-21.');
    const start = Number(match[1]);
    const end = Number(match[2] ?? start);
    if (start > end) throw new Error('Each range must start at or before its last line.');
    return { start, end };
  });
  ranges.sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1)
      previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  return merged;
}

export function selectedLines(query: string) {
  const ranges = lineRanges(query);
  let current = 0;
  return {
    last: ranges.at(-1)!.end,
    includes: (line: number) => {
      while (current < ranges.length && ranges[current]!.end < line) current++;
      return current < ranges.length && ranges[current]!.start <= line;
    },
  };
}
