import { siteCount, unpackSites, type Enzyme, type SiteGroup } from "./sites";

export interface Filter { value: string; isHidden?: boolean }
type Groups = Record<string, string[]>;
type Colors = Parameters<typeof unpackSites>[1];
const counts = new Map([["single", 1], ["double", 2], ["triple", 3]]);

// The upstream selector still applies AND/OR, exclusions and group membership.
// Here we only determine which complete groups it could possibly need.
export function demand(filters: Filter[], groups: Groups, catalog: boolean) {
  const visible = filters.filter(f => !f.isHidden);
  const all = catalog || !visible.length;
  const names = new Set<string>();
  let limit = 0;
  let type2s = false;
  for (const { value } of visible) {
    const count = counts.get(value);
    if (count) limit = Math.max(limit, count);
    else if (value === "type2s") type2s = true;
    else if (value.startsWith("__userCreatedGroup")) {
      for (const name of groups[value.slice("__userCreatedGroup".length)] ?? []) names.add(name.toLowerCase());
    } else names.add(value.toLowerCase());
  }
  return (enzyme: Enzyme) => {
    if (all || names.has(enzyme.name.toLowerCase()) || (type2s && enzyme.isType2S)) return Infinity;
    return limit;
  };
}

// Retain at most one document revision. A bounded scan that exceeded its limit
// proves only a lower bound. Never expose that partial group as a complete count.
export class SiteCache {
  private readonly exact = new Map<string, SiteGroup | null>();
  private readonly exceeded = new Map<string, number>();
  private view?: ReturnType<typeof unpackSites>;
  private colors: Colors;
  private readonly entries: Enzyme[];

  constructor(readonly sequence: string, readonly circular: boolean, readonly list: Record<string, Enzyme>) {
    this.entries = [...new Map(Object.values(list).map(e => [e.name.toLowerCase(), e])).values()];
  }

  missing(need: (enzyme: Enzyme) => number) {
    const enzymes: Enzyme[] = [];
    const limits: number[] = [];
    for (const enzyme of this.entries) {
      const name = enzyme.name.toLowerCase();
      const limit = need(enzyme);
      if (this.exact.has(name) || limit <= (this.exceeded.get(name) ?? 0)) continue;
      enzymes.push(enzyme);
      limits.push(limit);
    }
    return { enzymes, limits };
  }

  complete(request: { enzymes: Enzyme[]; limits: number[] }, groups: SiteGroup[]) {
    const found = new Map(groups.map(g => [g.enzyme.name.toLowerCase(), g]));
    request.enzymes.forEach((enzyme, i) => {
      const key = enzyme.name.toLowerCase();
      const group = found.get(key);
      const limit = request.limits[i]!;
      if (group && siteCount(group) > limit) this.exceeded.set(key, limit);
      else this.exact.set(key, group ?? null);
    });
    delete this.view;
  }

  result(colors: Colors) {
    if (!this.view || this.colors !== colors) {
      const groups: SiteGroup[] = [];
      const pending: Record<string, string> = {};
      for (const enzyme of this.entries) {
        const key = enzyme.name.toLowerCase();
        const group = this.exact.get(key);
        if (group === undefined) pending[key] = enzyme.name;
        if (group) groups.push(group);
      }
      this.view = unpackSites(groups, colors, pending);
      this.colors = colors;
    }
    return this.view;
  }
}
