/**
 * Finds the polylinker of a vector, so the enzymes meant for cloning stand out among the two
 * hundred that happen to cut somewhere.
 *
 * An annotated multiple cloning site is taken at its word. Without one, the densest run of
 * unique sites is offered instead — a cluster, not a promise, because a plasmid can hold such a
 * run inside a terminator or a tag just as easily as in a polylinker.
 */
import type { SequenceAnnotation, SequenceDocument } from "@ove/contracts";
import { isCommonEnzyme, type EnzymeDigest } from "./digest";

interface Cutter {
  name: string;
  site: string;
  aliases: string[];
}

export interface McsSite {
  start: number;
  end: number;
  /** The name to show: isoschizomers cut in the same place, and one name is enough. */
  primary: string;
  /** Every enzyme that cuts here, the shortest name first. */
  names: string[];
}

export interface McsRegion {
  /** Inclusive bounds on the vector. */
  start: number;
  end: number;
  source: "annotation" | "cluster";
  /** The name of the annotation it came from. */
  name?: string;
  /** The places inside the region that an enzyme cuts exactly once, left to right. */
  sites: McsSite[];
}

/** How far apart the sites of one polylinker may sit, and how many it takes to call it one. */
const CLUSTER_WINDOW = 150;
const CLUSTER_MINIMUM = 4;

const MCS_NAME = /\b(mcs\d*|polylinker|multiple[\s_-]*cloning[\s_-]*(site|region))\b/i;

/** True for the name of a polylinker annotation, whatever the vector's author called it. */
export function isMcsName(name: unknown): boolean {
  return MCS_NAME.test(String(name ?? ""));
}

export function findMcsRegions(document: SequenceDocument, digest: EnzymeDigest[]): McsRegion[] {
  const uniqueSites = groupByPosition(digest);

  const annotated = annotationsOf(document)
    .filter((annotation) => isMcsName(annotation.name))
    .map((annotation): McsRegion => ({
      start: Number(annotation.start),
      end: Number(annotation.end),
      source: "annotation",
      ...(annotation.name ? { name: String(annotation.name) } : {}),
      sites: []
    }))
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end >= start);
  const filled = annotated.map((region) => ({
    ...region,
    sites: uniqueSites.filter((site) => site.start >= region.start && site.end <= region.end)
  }));
  // An annotation nothing cuts inside is no help for choosing enzymes; fall back to the cluster.
  if (filled.some(({ sites }) => sites.length)) return filled;

  const cluster = densestCluster(uniqueSites);
  return cluster ? [cluster] : [];
}

/** Enzymes that recognise the same place are one site; the shortest name stands for them. */
function groupByPosition(digest: EnzymeDigest[]): McsSite[] {
  const byPosition = new Map<number, { start: number; end: number; cutters: Cutter[] }>();
  for (const { enzyme, sites } of digest) {
    if (sites.length !== 1 || sites[0]!.unusable) continue;
    const site = sites[0]!;
    const cutter = { name: enzyme.name, site: enzyme.site, aliases: enzyme.aliases };
    const existing = byPosition.get(site.start);
    if (existing) existing.cutters.push(cutter);
    else byPosition.set(site.start, { start: site.start, end: site.end, cutters: [cutter] });
  }
  return [...byPosition.values()]
    .map(({ start, end, cutters }) => {
      const names = [...cutters].sort(byUsualName).map(({ name }) => name);
      return { start, end, primary: names[0]!, names };
    })
    .sort((first, second) => first.start - second.start);
}

/**
 * Of several enzymes cutting in one place, the one a protocol would name. A common name itself
 * wins; failing that, an entry that answers to one as an alias, since the set carries RsaI only
 * as AfaI. Then an exact recognition site over a degenerate one, then the shorter name.
 */
function byUsualName(first: Cutter, second: Cutter): number {
  const rank = ({ name, aliases }: Cutter) =>
    isCommonEnzyme(name) ? 0 : aliases.some((alias) => isCommonEnzyme(alias)) ? 1 : 2;
  const exact = ({ site }: Cutter) => (/^[ACGT]+$/i.test(site) ? 0 : 1);
  return (
    rank(first) - rank(second) ||
    exact(first) - exact(second) ||
    first.name.length - second.name.length ||
    first.name.localeCompare(second.name)
  );
}

/** The window of CLUSTER_WINDOW bases holding the most cut positions. */
function densestCluster(sites: McsSite[]): McsRegion | null {
  let best: { from: number; to: number } | null = null;
  for (let from = 0; from < sites.length; from += 1) {
    let to = from;
    while (to + 1 < sites.length && sites[to + 1]!.start - sites[from]!.start <= CLUSTER_WINDOW) to += 1;
    if (!best || to - from > best.to - best.from) best = { from, to };
  }
  if (!best || best.to - best.from + 1 < CLUSTER_MINIMUM) return null;
  const inside = sites.slice(best.from, best.to + 1);
  return {
    start: inside[0]!.start,
    end: inside[inside.length - 1]!.end,
    source: "cluster",
    sites: inside
  };
}

export function mcsRegionAt(regions: McsRegion[], start: number, end: number): McsRegion | undefined {
  return regions.find((region) => start >= region.start && end <= region.end);
}

export function isInsideMcs(regions: McsRegion[], start: number, end: number): boolean {
  return mcsRegionAt(regions, start, end) !== undefined;
}

/** What to call the region in a heading, short enough for an option group. */
export function mcsLabel(region: McsRegion): string {
  return region.source === "annotation" ? `In ${region.name ?? "the MCS"}` : "In the densest run of unique sites";
}

/** "MCS at 400-520: EcoRI, SacI, KpnI and 6 more" — short enough to sit under the pickers. */
export function describeMcs(region: McsRegion): string {
  const shown = region.sites.slice(0, 8).map(({ primary }) => primary);
  const rest = region.sites.length - shown.length;
  const where = `${region.start + 1}–${region.end + 1}`;
  const names = shown.length
    ? `${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`
    : "no enzyme cuts there exactly once";
  return region.source === "annotation"
    ? `${region.name ?? "MCS"} at ${where}: ${names}.`
    : `No multiple cloning site is annotated. The densest run of unique sites is at ${where}: ${names}.`;
}

export function annotationsOf(document: SequenceDocument): SequenceAnnotation[] {
  return (["features", "parts", "misc"] as const).flatMap((kind) => {
    const value = document[kind];
    if (Array.isArray(value)) return value as SequenceAnnotation[];
    if (value && typeof value === "object") return Object.values(value as Record<string, SequenceAnnotation>);
    return [];
  });
}
