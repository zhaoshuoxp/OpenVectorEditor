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

// Bounded by anything that is not a letter or digit rather than by \b, which counts the underscore
// as part of a word and so misses MCS_1, T7_MCS and pUC19_MCS.
const MCS_NAME = /(?:^|[^a-z0-9])(?:mcs\d*|polylinker|multiple[\s_-]*cloning[\s_-]*(?:site|region))(?![a-z0-9])/i;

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

interface CutGroup {
  start: number;
  end: number;
  topSnip: number;
  cutters: Cutter[];
}

/**
 * Enzymes that cut in the same place are one site; the usual name stands for them. Enzymes that
 * read the same bases but cut them differently (SmaI and XmaI, SalI and AccI) are different
 * choices for the cloning, so the cut itself is part of the key, not only where the site starts.
 * A cut that no enzyme with a usual name makes is not worth a place of its own in the summary, and
 * is listed with the main one.
 */
function groupByPosition(digest: EnzymeDigest[]): McsSite[] {
  const byCut = new Map<string, CutGroup>();
  for (const { enzyme, sites } of digest) {
    if (sites.length !== 1 || sites[0]!.unusable) continue;
    const site = sites[0]!;
    const cutter = { name: enzyme.name, site: enzyme.site, aliases: enzyme.aliases };
    const key = `${site.start}:${site.end}:${site.topSnip}:${site.bottomSnip}`;
    const existing = byCut.get(key);
    if (existing) existing.cutters.push(cutter);
    else byCut.set(key, { start: site.start, end: site.end, topSnip: site.topSnip, cutters: [cutter] });
  }

  const byPlace = new Map<string, CutGroup[]>();
  for (const group of byCut.values()) {
    const key = `${group.start}:${group.end}`;
    byPlace.set(key, [...(byPlace.get(key) ?? []), group]);
  }
  const groups: CutGroup[] = [];
  for (const cuts of byPlace.values()) {
    const usual = cuts.filter(({ cutters }) => cutters.some((cutter) => usualRank(cutter) < 2));
    const kept = usual.length ? usual : [cuts[0]!];
    kept[0]!.cutters.push(...cuts.filter((cut) => !kept.includes(cut)).flatMap(({ cutters }) => cutters));
    groups.push(...kept);
  }
  return groups
    .sort((first, second) => first.start - second.start || first.topSnip - second.topSnip)
    .map(({ start, end, cutters }) => {
      const names = [...cutters].sort(byUsualName).map(({ name }) => name);
      return { start, end, primary: names[0]!, names };
    });
}

/** 0 for a name a protocol uses, 1 for one that answers to such a name, 2 for the rest. */
function usualRank({ name, aliases }: Cutter): number {
  return isCommonEnzyme(name) ? 0 : aliases.some((alias) => isCommonEnzyme(alias)) ? 1 : 2;
}

/**
 * Of several enzymes cutting in one place, the one a protocol would name. A common name itself
 * wins; failing that, an entry that answers to one as an alias, since the set carries RsaI only
 * as AfaI. Then an exact recognition site over a degenerate one, then the shorter name.
 */
function byUsualName(first: Cutter, second: Cutter): number {
  const exact = ({ site }: Cutter) => (/^[ACGT]+$/i.test(site) ? 0 : 1);
  return (
    usualRank(first) - usualRank(second) ||
    exact(first) - exact(second) ||
    first.name.length - second.name.length ||
    first.name.localeCompare(second.name)
  );
}

/**
 * The window of CLUSTER_WINDOW bases holding the most places that are recognised. Enzymes that read
 * the same bases and cut them differently are separate sites to choose from but one place, so
 * they do not make a stretch look denser than it is.
 */
function densestCluster(sites: McsSite[]): McsRegion | null {
  let best: { from: number; to: number; places: number } | null = null;
  for (let from = 0; from < sites.length; from += 1) {
    let to = from;
    while (to + 1 < sites.length && sites[to + 1]!.start - sites[from]!.start <= CLUSTER_WINDOW) to += 1;
    const places = new Set(sites.slice(from, to + 1).map(({ start }) => start)).size;
    if (!best || places > best.places) best = { from, to, places };
  }
  if (!best || best.places < CLUSTER_MINIMUM) return null;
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
