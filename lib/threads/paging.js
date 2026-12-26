// Cursors count rows from the requested end. Only copy (and possibly reverse)
// the requested window, never the adapter's backing history.
export function page(rows, {cursor, limit}, reverse = false, transform) {
  const start = Math.max(0, Number.parseInt(cursor, 10) || 0);
  const end = start + Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
  const data = reverse
    ? rows.slice(Math.max(0, rows.length - end), Math.max(0, rows.length - start)).reverse()
    : rows.slice(start, end);
  return {data:transform ? data.map(transform) : data, nextCursor:end < rows.length ? String(end) : null};
}

function summary(turn) {
  return {...turn, items:turn.items.filter(i => i.type === "userMessage" || i.type === "agentMessage")};
}

export function turnPage(rows, params) {
  return page(rows, params, params.sortDirection !== "asc", params.itemsView === "summary" ? summary : null);
}
