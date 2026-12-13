type Lane = { hash: string; color: number };

export function layoutCommits(commits: readonly { hash: string; parents: string[] }[]) {
  let lanes: Lane[] = [];
  let nextColor = 0;
  return commits.map(({ hash, parents }) => {
    const incoming = lanes;
    const index = incoming.findIndex((lane) => lane.hash === hash);
    const column = index < 0 ? incoming.length : index;
    const color = incoming[column]?.color ?? nextColor++;
    lanes = incoming.filter((lane) => lane.hash !== hash);
    for (const [i, parent] of parents.entries()) {
      const existing = lanes.findIndex((lane) => lane.hash === parent);
      if (existing >= 0) {
        if (i > 0 || existing < column) continue;
        lanes.splice(existing, 1);
      }
      if (i === 0) lanes.splice(column, 0, { hash: parent, color });
      else lanes.push({ hash: parent, color: nextColor++ });
    }
    const destinations = new Map(lanes.map((lane, i) => [lane.hash, i]));
    const through = incoming.flatMap((lane, from) =>
      from === column ? [] : [{ from, to: destinations.get(lane.hash)!, color: lane.color }],
    );
    const outgoing = parents.map((parent, i) => {
      const to = destinations.get(parent)!;
      return { to, color: i === 0 ? color : lanes[to]!.color };
    });
    return {
      column,
      color,
      connected: index >= 0,
      through,
      outgoing,
      width: Math.max(column + 1, incoming.length, lanes.length),
    };
  });
}
