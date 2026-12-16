// Keep only compact columns for unselected enzymes. OVE filters by group length
// before it requests individual records for the map, table or digest.
export interface Enzyme { name: string; isType2S?: boolean }
type Site = {
  start: number;
  end: number;
  recognitionSiteRange: { start: number; end: number };
  topSnipPosition: number | null;
  bottomSnipPosition: number | null;
  upstreamTopSnip: number | null;
  upstreamBottomSnip: number | null;
  forward: boolean;
  topSnipBeforeBottom: boolean;
  upstreamTopBeforeBottom: boolean;
  overhangBps: string;
};
export interface SiteGroup {
  enzyme: Enzyme;
  columns: Int32Array;
  bounds: Int32Array;
  strings: string[];
}

const stride = 10;
const blockSize = 64;
const denseThreshold = 4096;
export const siteCount = (group: SiteGroup) => group.columns.length / stride;
export function packSites(enzyme: Enzyme, sites: Site[]): SiteGroup {
  const columns = new Int32Array(sites.length * stride);
  const bounds = new Int32Array(Math.ceil(sites.length / blockSize) * 2);
  const strings = new Map<string, number>();
  sites.forEach((site, i) => {
    // Preserve upstream order, including reverse and wrapped entries. Bounds
    // can exclude entire blocks without decoding their individual records.
    const b = Math.floor(i / blockSize) * 2;
    const wrapped = site.start > site.end;
    const lo = wrapped ? 0 : site.start;
    const hi = wrapped ? 0x7fffffff : site.end;
    bounds[b] = i % blockSize ? Math.min(lo, bounds[b]!) : lo;
    bounds[b + 1] = i % blockSize ? Math.max(hi, bounds[b + 1]!) : hi;
    const text = site.overhangBps;
    if (!strings.has(text)) strings.set(text, strings.size);
    columns.set([
      site.start, site.end, site.recognitionSiteRange.start, site.recognitionSiteRange.end,
      site.topSnipPosition ?? -1, site.bottomSnipPosition ?? -1,
      site.upstreamTopSnip ?? -1, site.upstreamBottomSnip ?? -1,
      Number(site.forward) | Number(site.topSnipBeforeBottom) << 1 | Number(site.upstreamTopBeforeBottom) << 2,
      strings.get(text)!
    ], i * stride);
  });
  return { enzyme, columns, bounds, strings: [...strings.keys()] };
}

type Colors = Partial<Record<"single" | "double" | "multi", string>>;

function unpackGroup({ enzyme, columns, strings }: SiteGroup, colors: Colors) {
  const numberOfCuts = columns.length / stride;
  const group = numberOfCuts === 1 ? "single" : numberOfCuts === 2 ? "double" : "multi";
  const labelColor = colors[group] ?? { single: "salmon", double: "lightblue", multi: "lightgrey" }[group];
  const position = (n: number) => columns[n] === -1 ? null : columns[n]!;
  function read(i: number) {
    const p = i * stride;
    const flags = columns[p + 8]!;
    const overhangBps = strings[columns[p + 9]!]!;
    return {
      id: `cut-${encodeURIComponent(enzyme.name)}-${i}`,
      name: enzyme.name, restrictionEnzyme: enzyme, numberOfCuts, labelColor,
      labelClassname: group + "Cutter", annotationType: "cutsite", annotationTypePlural: "cutsites",
      start: columns[p]!, end: columns[p + 1]!,
      recognitionSiteRange: { start: columns[p + 2]!, end: columns[p + 3]! },
      topSnipPosition: position(p + 4), bottomSnipPosition: position(p + 5),
      upstreamTopSnip: position(p + 6), upstreamBottomSnip: position(p + 7),
      forward: !!(flags & 1), topSnipBeforeBottom: !!(flags & 2), upstreamTopBeforeBottom: !!(flags & 4),
      overhangBps, overhangSize: overhangBps.length
    };
  }
  return lazyArray(numberOfCuts, read);
}

function lazyArray<T>(length: number, read: (index: number) => T) {
  const isIndex = (key: PropertyKey) => typeof key === "string" && /^\d+$/.test(key) && Number(key) < length;
  const cache = new Map<number, T>();
  return new Proxy<T[]>([], {
    has: (target, key) => isIndex(key) || Reflect.has(target, key),
    get(target, key) {
      if (key === "length") return length;
      if (!isIndex(key)) return Reflect.get(target, key);
      const i = Number(key);
      if (!cache.has(i)) {
        if (cache.size >= denseThreshold) cache.delete(cache.keys().next().value!);
        cache.set(i, read(i));
      }
      return cache.get(i);
    }
  });
}

type Group = ReturnType<typeof unpackGroup>;
type RecordView = Group[number];
type ByName = Record<string, Group>;
const packed = new WeakMap<Group, SiteGroup>();
const collections = new WeakMap<Group, Group[]>();

export function unpackSites(groups: SiteGroup[], colors: Colors = {}, pending: Record<string, string> = {}) {
  const cutsitesByName = Object.fromEntries(groups.map(group => {
    const items = unpackGroup(group, colors);
    packed.set(items, group);
    return [group.enzyme.name.toLowerCase(), items] as const;
  }));
  return {
    cutsitesByName, pending,
    get cutsitesArray() { return Object.values(cutsitesByName).flat(); },
    get cutsitesById() { return Object.fromEntries(this.cutsitesArray.map(site => [site.id, site])); }
  };
}

// Use the original selector for small documents. The renderer only needs a
// numeric view of dense results and direct lookup for the selected record.
export function denseSites(byName: ByName) {
  const groups = Object.values(byName);
  const count = groups.reduce((n, group) => n + group.length, 0);
  if (count <= denseThreshold || !groups.every(group => packed.has(group))) return;
  const cutsitesArray = lazyArray(count, i => {
    for (const group of groups) {
      if (i < group.length) return group[i]!;
      i -= group.length;
    }
    throw new RangeError("Cut site index outside collection");
  });
  collections.set(cutsitesArray, groups);
  const lookup = new Map(groups.map(group => [encodeURIComponent(packed.get(group)!.enzyme.name), group]));
  const cutsitesById = new Proxy<Record<string, RecordView>>({}, {
    get(_, key) {
      if (typeof key !== "string" || !key.startsWith("cut-")) return;
      const split = key.lastIndexOf("-");
      return lookup.get(key.slice(4, split))?.[Number(key.slice(split + 1))];
    }
  });
  return { cutsitesArray, cutsitesById };
}

export function siteQuery(items: unknown) {
  const groups = collections.get(items as Group);
  if (!groups) return;
  return (start: number, end: number) => {
    const hits: RecordView[] = [];
    for (const group of groups) {
      const { columns, bounds } = packed.get(group)!;
      for (let b = 0; b < bounds.length; b += 2) {
        if (bounds[b]! > end || bounds[b + 1]! < start) continue;
        const first = b / 2 * blockSize;
        const last = Math.min(group.length, first + blockSize);
        for (let i = first; i < last; i++) {
          const left = columns[i * stride]!;
          const right = columns[i * stride + 1]!;
          if (left <= right ? left <= end && right >= start : left <= end || right >= start) hits.push(group[i]!);
        }
      }
    }
    return hits;
  };
}

type MapResult = readonly [RecordView[], boolean];
const lastMap = new WeakMap<Group, { key: string; result: MapResult }>();

// Match the map's stable longest-first display limit. Retain only candidate
// indices until we know which labels fit, including ranges crossing the origin.
export function mapSites(items: unknown, max: number, length: number, range = { start: 0, end: length - 1 }) {
  const view = items as Group;
  const groups = collections.get(view);
  if (!groups) return;
  const key = [max, length, range.start, range.end].join(":");
  const cached = lastMap.get(view);
  if (cached?.key === key) return cached.result;
  const result = longestVisible(groups, max, length, range);
  lastMap.set(view, { key, result });
  return result;
}

function longestVisible(groups: Group[], max: number, length: number, range: { start: number; end: number }): MapResult {
  const buckets = new Map<number, Array<[Group, number]>>();
  const first: Array<[Group, number]> = [];
  let total = 0;
  for (const group of groups) {
    const { columns } = packed.get(group)!;
    for (let i = 0; i < group.length; i++) {
      const left = columns[i * stride]!;
      const right = columns[i * stride + 1]!;
      const overlaps = range.start <= range.end
        ? left <= right ? left <= range.end && right >= range.start : left <= range.end || right >= range.start
        : left > right || left <= range.end || right >= range.start;
      if (!overlaps) continue;
      total++;
      const size = right - left + 1 + (right < left ? length : 0);
      let bucket = buckets.get(size);
      if (!bucket) buckets.set(size, bucket = []);
      if (bucket.length < max) bucket.push([group, i]);
      if (total <= max) first.push([group, i]);
    }
  }
  if (total <= max) return [first.map(([group, i]) => group[i]!), false] as const;
  const shown: RecordView[] = [];
  for (const size of [...buckets.keys()].sort((a, b) => b - a)) {
    for (const [group, i] of buckets.get(size)!) {
      shown.push(group[i]!);
      if (shown.length >= max) return [shown, true] as const;
    }
  }
  return [shown, false] as const;
}
