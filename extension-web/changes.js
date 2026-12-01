// Only new rows above an existing anchor (or following a confirmed empty
// inbox) are candidates. Revealing older rows at the bottom is not a delivery.
export function scanList(previous, snapshot, now = Date.now()) {
  const { rows, email, path, view } = snapshot;
  const baseline = !previous || previous.email !== email || previous.view !== view;
  const known = new Map((baseline ? [] : previous.seen).map(item => [item.id, item]));
  const anchor = rows.findIndex(row => known.has(row.id));
  const arrivals = [];
  const since = baseline ? now : previous.since;
  for (const [i, row] of rows.entries()) {
    const old = known.get(row.id);
    const recent = row.time == null || row.time >= Math.floor(since / 60000) * 60000;
    const atTop = previous?.empty || (anchor >= 0 && i < anchor);
    const newRow = !old && recent && (atTop || (anchor === -1 && row.time >= since));
    const reply = old && (row.count > old.count || (row.latest && old.latest && row.latest !== old.latest));
    if (!baseline && (newRow || reply)) arrivals.push(row.sender || "未知发件人");
    known.delete(row.id);
    known.set(row.id, { id: row.id, count: row.count, latest: row.latest });
  }
  return {
    next: { email, path, view, since, lastCheck: now, seen: [...known.values()].slice(-512), empty: rows.length === 0 },
    arrivals
  };
}
