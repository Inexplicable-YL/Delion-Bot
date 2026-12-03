export type ChangeDirection = 'previous' | 'next';

export function synchronizeMarkdownScroll(container: HTMLElement) {
  const [before, after] = container.querySelectorAll<HTMLElement>('[data-markdown-pane]');
  if (!before || !after) return null;

  const modifiedAnchors = new Map(
    Array.from(after.querySelectorAll<HTMLElement>('[data-markdown-anchor]'), (element) => [
      element.dataset.markdownAnchor,
      element,
    ]),
  );
  const anchors = Array.from(
    before.querySelectorAll<HTMLElement>('[data-markdown-anchor]'),
  ).flatMap((element) => {
    const modified = modifiedAnchors.get(element.dataset.markdownAnchor);
    return modified ? [[element, modified] as const] : [];
  });
  const expected = new WeakMap<HTMLElement, number>();
  const listeners = new AbortController();
  const panes = [before, after] as const;
  const groups = new Map<number, [HTMLElement?, HTMLElement?]>();
  for (const [side, pane] of panes.entries()) {
    for (const block of pane.querySelectorAll<HTMLElement>('[data-markdown-change]')) {
      for (const id of block.dataset.markdownChange!.split(' ')) {
        const group = Number(id);
        const blocks = groups.get(group) ?? [];
        blocks[side] ??= block;
        groups.set(group, blocks);
      }
    }
  }
  const changes = [...groups].sort(([left], [right]) => left - right).map(([, blocks]) => blocks);
  const revertButtons = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[data-markdown-revert]'),
  );
  const sourceBlocks = revertButtons.length
    ? Array.from(after.querySelectorAll<HTMLElement>('[data-markdown-source]'), (block) => ({
        block,
        line: Number(block.dataset.markdownSource!.split(':')[0]),
      }))
    : [];
  const reverts = revertButtons.map((button) => {
    const [left, right] = groups.get(Number(button.dataset.markdownRevert)) ?? [];
    const changed = right ?? left;
    if (changed) return { button, block: changed, atEnd: false };
    const nearby = sourceBlocks.find(({ line }) => line >= Number(button.dataset.markdownLine));
    return {
      button,
      block: nearby?.block ?? after.firstElementChild,
      atEnd: !nearby,
    };
  });
  const positionReverts = () => {
    if (!reverts.length) return;
    const viewport = container.getBoundingClientRect();
    const positions = reverts.map(({ button, block, atEnd }) => {
      const bounds = block?.getBoundingClientRect();
      const height = button.offsetHeight;
      const visible = bounds && bounds.height > 0 && bounds.bottom > viewport.top;
      return {
        button,
        height,
        top: visible
          ? Math.max(0, (atEnd ? bounds.bottom - height : bounds.top) - viewport.top)
          : Infinity,
      };
    });
    let bottom = 0;
    for (const { button, height, top } of positions.sort((a, b) => a.top - b.top)) {
      const y = Math.max(top, bottom);
      const visible = y + height <= viewport.height;
      button.style.visibility = visible ? 'visible' : 'hidden';
      if (!visible) continue;
      button.style.top = `${y}px`;
      bottom = y + height;
    }
  };
  const scrollPane = (pane: HTMLElement, top: number) => {
    const previous = pane.scrollTop;
    pane.scrollTop = top;
    if (pane.scrollTop !== previous) expected.set(pane, pane.scrollTop);
  };
  let positions: [number, number][] | undefined;
  let synchronizeCurrentPane: (() => void) | undefined;
  let lastJump: { index: number; before: number; after: number } | undefined;
  const measure = () => {
    const beforeOrigin = before.getBoundingClientRect().top - before.scrollTop;
    const afterOrigin = after.getBoundingClientRect().top - after.scrollTop;
    const beforeEnd = before.scrollHeight - before.clientHeight;
    const afterEnd = after.scrollHeight - after.clientHeight;
    const points: [number, number][] = [[0, 0]];
    for (const [original, modified] of anchors) {
      if (!original.getClientRects().length || !modified.getClientRects().length) continue;
      const left = original.getBoundingClientRect().top - beforeOrigin;
      const right = modified.getBoundingClientRect().top - afterOrigin;
      const previous = points.at(-1)!;
      if (left > previous[0] && right > previous[1] && left < beforeEnd && right < afterEnd)
        points.push([left, right]);
    }
    points.push([beforeEnd, afterEnd]);
    return points;
  };
  const observer = new ResizeObserver(() => {
    positions = undefined;
    synchronizeCurrentPane?.();
    positionReverts();
  });

  const synchronizers = panes.map((source, side) => {
    const from = side === 0 ? 0 : 1;
    const to = from === 0 ? 1 : 0;
    const target = to === 0 ? before : after;
    observer.observe(source);
    if (source.firstElementChild) observer.observe(source.firstElementChild);
    const synchronize = () => {
      const top = source.scrollTop;
      const sourceEnd = source.scrollHeight - source.clientHeight;
      const targetEnd = target.scrollHeight - target.clientHeight;
      if (sourceEnd <= 0 || targetEnd <= 0) return;

      const end = positions?.at(-1);
      if (!positions || end?.[from] !== sourceEnd || end[to] !== targetEnd) positions = measure();
      let lower = 0;
      let upper = positions.length - 1;
      while (upper - lower > 1) {
        const middle = (lower + upper) >>> 1;
        if (positions[middle]![from] <= top) lower = middle;
        else upper = middle;
      }
      const start = positions[lower]!;
      const finish = positions[upper]!;
      const progress = Math.max(0, Math.min(1, (top - start[from]) / (finish[from] - start[from])));
      const position = start[to] + progress * (finish[to] - start[to]);

      scrollPane(target, position);
    };
    source.addEventListener(
      'scroll',
      () => {
        const expectedTop = expected.get(source);
        expected.delete(source);
        if (source.scrollTop !== expectedTop) {
          synchronizeCurrentPane = synchronize;
          synchronize();
        }
        positionReverts();
      },
      { passive: true, signal: listeners.signal },
    );
    return synchronize;
  });
  positionReverts();

  return {
    jumpToChange(direction: ChangeDirection) {
      if (!changes.length) return;
      const next = direction === 'next';
      const step = next ? 1 : -1;
      const liesAhead = (blocks: (typeof changes)[number]) =>
        panes.some((pane, side) => {
          const block = blocks[side];
          return (
            block &&
            (block.getBoundingClientRect().top - pane.getBoundingClientRect().top) * step >= 1
          );
        });
      const target =
        lastJump && lastJump.before === before.scrollTop && lastJump.after === after.scrollTop
          ? lastJump.index + step
          : next
            ? Math.max(0, changes.findIndex(liesAhead))
            : changes.findLastIndex(liesAhead);
      const index = (target + changes.length) % changes.length;

      const blocks = changes[index]!;
      synchronizeCurrentPane = undefined;
      for (const [side, pane] of panes.entries()) {
        const block = blocks[side];
        if (!block) continue;
        for (
          let details = block.parentElement?.closest<HTMLDetailsElement>('details:not([open])');
          details && pane.contains(details);
          details = details.parentElement?.closest<HTMLDetailsElement>('details:not([open])')
        )
          details.open = true;
        const offset = block.getBoundingClientRect().top - pane.getBoundingClientRect().top;
        scrollPane(pane, pane.scrollTop + offset - pane.clientHeight / 3);
      }
      if (!blocks[0] || !blocks[1]) {
        positions = undefined;
        synchronizeCurrentPane = synchronizers[blocks[0] ? 0 : 1];
        synchronizeCurrentPane?.();
      }
      lastJump = { index, before: before.scrollTop, after: after.scrollTop };
      positionReverts();
    },
    disconnect() {
      observer.disconnect();
      listeners.abort();
    },
  };
}
