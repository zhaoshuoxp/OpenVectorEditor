import { siteQuery } from "./sites";

interface Range {
  start: number;
  end: number;
  overlapsSelf?: boolean;
  locations?: Range[];
}

interface Entry {
  annotation: Range;
  order: number;
  start: number;
  end: number;
  maxEnd: number;
}

// Keep original drawing order, including multipart annotations and both ends of a circular range.
function indexRanges(annotations: Record<string, Range> | undefined, length: number) {
  const entries: Entry[] = [];
  Object.values(annotations ?? {}).forEach((annotation, order) => {
    const add = (start: number, end: number) => entries.push({ annotation, order, start, end, maxEnd: end });
    if (annotation.overlapsSelf) add(0, length - 1);
    else for (const range of [annotation, ...annotation.locations ?? []]) {
      if (range.start <= range.end) add(range.start, range.end);
      else {
        add(range.start, length - 1);
        add(0, range.end);
      }
    }
  });
  entries.sort((a, b) => a.start - b.start);
  let maxEnd = -1;
  for (const entry of entries) entry.maxEnd = maxEnd = Math.max(maxEnd, entry.end);
  return (start: number, end: number) => {
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (entries[mid]!.start <= end) low = mid + 1;
      else high = mid;
    }
    const hits = new Map<number, Range>();
    for (let i = low - 1; i >= 0 && entries[i]!.maxEnd >= start; i--) {
      const entry = entries[i]!;
      if (entry.end >= start) hits.set(entry.order, entry.annotation);
    }
    return [...hits.keys()].sort((a, b) => a - b).map(key => hits.get(key)!);
  };
}

interface Row {
  start: number;
  end: number;
  rowNumber: number;
  sequence: string;
  [key: string]: unknown;
}
type MapRows = (ranges: Range[], length: number, width: number, options: {
  splitForwardReverse: boolean;
  firstRow: number;
  lastRow: number;
}) => Record<number, unknown[]>;

export function windowRows(
  sequence: string,
  annotations: Record<string, Record<string, Range>>,
  width: number,
  types: string[],
  mapRows: MapRows
) {
  const length = sequence.length;
  const count = Math.ceil(length / width);
  const indexes = types.map(type => ({ type, query: siteQuery(annotations[type]) ?? indexRanges(annotations[type], length) }));
  const cache = new Map<number, Row[]>();
  const block = 32;
  function read(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= count) return;
    const firstRow = index - index % block;
    let rows = cache.get(firstRow);
    if (!rows) {
      const lastRow = Math.min(count, firstRow + block) - 1;
      rows = Array.from({ length: lastRow - firstRow + 1 }, (_, i): Row => {
        const rowNumber = firstRow + i;
        const start = rowNumber * width;
        const end = Math.min(start + width, length) - 1;
        return { rowNumber, start, end, sequence: sequence.slice(start, end + 1) };
      });
      for (const { type, query } of indexes) {
        const hits = query(firstRow * width, (lastRow + 1) * width - 1);
        const mapped = mapRows(hits, length, width, { splitForwardReverse: type === "primers", firstRow, lastRow });
        for (const row of rows) row[type] = mapped[row.rowNumber] ?? [];
      }
      if (cache.size >= 6) cache.delete(cache.keys().next().value!);
      cache.set(firstRow, rows);
    }
    return rows[index - firstRow];
  }
  // RowView uses length and numeric lookups for rendering, hit testing and caret navigation.
  return new Proxy({ length: count, windowed: true }, {
    get(target, key) {
      return typeof key === "string" && /^\d+$/.test(key) ? read(Number(key)) : Reflect.get(target, key);
    }
  });
}
