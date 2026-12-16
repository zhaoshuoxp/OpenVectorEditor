/**
 * Which enzymes to screen the finished clone with.
 *
 * A diagnostic digest has to do two things: give bands a gel can actually resolve, and give a
 * different picture for the clone than for the plasmid it was built from, so a colony that took
 * up re-ligated vector stands out. Enzymes a protocol would name are preferred over the
 * isoschizomers that cut in the same place.
 */
import {
  digestSequence,
  isCommonEnzyme,
  listEnzymes,
  reverseComplement,
  type CutSite,
  type Enzyme
} from "./digest";

/** Bands below this run off the bottom of a screening gel; gaps below these are not read off one. */
const MIN_BAND = 150;
/** A released insert is a band being looked for rather than counted, so a smaller one still does. */
const MIN_RELEASE_BAND = 100;
/** Below this a band needs a finer gel than the usual 1%, which is worth saying. */
const FINE_GEL_BAND = 250;
const MIN_GAP = 100;
const RELATIVE_GAP = 0.1;
/** Two small bands closer than this are one band to the eye (see sameBand). */
const MIN_SAME_BAND_GAP = 10;
/** More cuts than this and the pattern is a smear rather than something to count. */
const MAX_FRAGMENTS = 4;

export type DigestPurpose = "release" | "fingerprint" | "orientation";

export interface DiagnosticDigest {
  enzymes: string[];
  /** Fragment sizes of the clone, largest first. */
  fragments: number[];
  /** The same digest on the vector the clone was built from. */
  vectorFragments: number[];
  /** The same digest on the clone with the insert the other way round, when that is in doubt. */
  flippedFragments?: number[];
  purpose: DigestPurpose;
  tells: string;
}

export interface DiagnosticRequest {
  clone: string;
  vector: string;
  /** Inclusive bounds of the insert in the clone. */
  insertStart: number;
  insertEnd: number;
  /** The cloning enzymes, when the ligation put their sites back around the insert. */
  releaseWith?: string[];
  /** Set when the insert could have gone in either way round. */
  orientationUnknown?: boolean;
  /**
   * The clone with the insert ligated the other way round (CloneResult.oppositeOrientation).
   * Without it the insert alone is reversed in place, which is exact only when one palindromic
   * enzyme cut both ends: two enzymes with the same overhang leave hybrid junctions instead.
   */
  oppositeClone?: string;
  /** How many digests to offer. */
  limit?: number;
}

export function recommendDigests(request: DiagnosticRequest): DiagnosticDigest[] {
  const clone = request.clone.toUpperCase();
  const vector = request.vector.toUpperCase();
  if (clone.length < MIN_BAND * 2) return [];

  const enzymes = listEnzymes().filter((enzyme) => !enzyme.isType2S);
  const cloneSites = sitesByEnzyme(clone, enzymes);
  const vectorSites = sitesByEnzyme(vector, enzymes);

  const release = releaseDigest(request, clone, vector, cloneSites, vectorSites);
  const orientation = request.orientationUnknown
    ? orientationDigest(
      clone,
      vector,
      request.oppositeClone?.toUpperCase() ?? flipInsert(clone, request.insertStart, request.insertEnd),
      enzymes,
      cloneSites,
      vectorSites
    )
    : null;
  const found = [release, orientation, ...fingerprints(clone, vector, cloneSites, vectorSites, [release, orientation])]
    .filter((digest): digest is DiagnosticDigest => digest !== null);
  // An enzyme that answers two questions is worth listing once, under the better answer.
  const byEnzymes = new Map<string, DiagnosticDigest>();
  for (const digest of found) {
    const key = [...digest.enzymes].sort().join("+");
    if (!byEnzymes.has(key)) byEnzymes.set(key, digest);
  }
  return [...byEnzymes.values()].slice(0, request.limit ?? 4);
}

/** The two cloning enzymes, cutting the insert back out of the finished plasmid. */
function releaseDigest(
  request: DiagnosticRequest,
  clone: string,
  vector: string,
  cloneSites: SiteMaps,
  vectorSites: SiteMaps
): DiagnosticDigest | null {
  const names = [...new Set(request.releaseWith ?? [])];
  if (!names.length || names.length > 2) return null;
  // Two cuts and no more: one from each enzyme of a double digest, or both from a single one.
  // The enzymes are looked up under the names they were chosen by, not the name that stands for
  // their isoschizomers in a screening digest.
  const sites = names.flatMap((name) => sitesOf(cloneSites.all, name));
  if (sites.length !== 2) return null;
  const fragments = fragmentsFrom(sites, clone.length);
  if (fragments.length !== 2) return null;
  const insertLength = request.insertEnd - request.insertStart + 1;
  const band = fragments.reduce((best, fragment) =>
    Math.abs(fragment - insertLength) < Math.abs(best - insertLength) ? fragment : best);
  // The released band has to be the insert, visible, and clear of the backbone it runs beside.
  if (Math.abs(band - insertLength) > insertLength / 2 + 50) return null;
  if (fragments.some((fragment) => fragment < MIN_RELEASE_BAND) || !apart(fragments[0]!, fragments[1]!)) return null;
  // ...and it has to be a band the parent vector does not give with the same cuts: re-ligated
  // vector shows its own stuffer where the insert should be, which is what this digest is for.
  // Only a stuffer of about the insert's size defeats that; a band half as long or twice as long
  // is told apart on any gel, so the usual gap between screening bands is not asked for here.
  const vectorFragments = fragmentsFrom(names.flatMap((name) => sitesOf(vectorSites.all, name)), vector.length);
  if (vectorFragments.some((fragment) => fragment >= MIN_RELEASE_BAND && sameBand(fragment, band))) return null;
  return {
    enzymes: names,
    fragments,
    vectorFragments,
    purpose: "release",
    tells: `Cuts the insert back out as a ${band} bp band, which the parent vector cannot give.`
      + (band < FINE_GEL_BAND ? " Run it on a 1.5-2% gel." : "")
  };
}

/** Single enzymes whose pattern tells the clone from the plasmid it was built from. */
function fingerprints(
  clone: string,
  vector: string,
  cloneSites: SiteMaps,
  vectorSites: SiteMaps,
  already: Array<DiagnosticDigest | null>
): DiagnosticDigest[] {
  const candidates: Array<{ digest: DiagnosticDigest; score: number }> = [];
  for (const [name, sites] of cloneSites.representative) {
    if (sites.length < 2 || sites.length > MAX_FRAGMENTS) continue;
    const fragments = fragmentsFrom(sites, clone.length);
    if (!resolvable(fragments)) continue;
    // The vector's own entry for this enzyme, whichever name stands for its group there: the
    // two sequences group the enzymes differently once the insert adds a site only one reads.
    const vectorFragments = fragmentsFrom(sitesOf(vectorSites.all, name), vector.length);
    if (!patternDiffers(fragments, vectorFragments)) continue;
    candidates.push({
      score: (isCommonEnzyme(name) ? 1000 : 0) + (fragments.length === 2 ? 20 : 10) - name.length,
      digest: {
        enzymes: [name],
        fragments,
        vectorFragments,
        purpose: "fingerprint",
        tells: vectorFragments.length
          ? "Tells the clone from the vector it was built from."
          : "Cuts the clone where the parent vector has no site at all, so an empty one stays circular."
      }
    });
  }
  return bestOf(candidates, already.flatMap((digest) => digest ? [patternKey(digest.fragments)] : []), 2);
}

/** An enzyme that reads the insert's direction, for a clone that could have gone in either way. */
function orientationDigest(
  clone: string,
  vector: string,
  flipped: string,
  enzymes: Enzyme[],
  cloneSites: SiteMaps,
  vectorSites: SiteMaps
): DiagnosticDigest | null {
  const flippedSites = sitesByEnzyme(flipped, enzymes);
  const candidates: Array<{ digest: DiagnosticDigest; score: number }> = [];
  for (const [name, sites] of cloneSites.representative) {
    if (sites.length < 2 || sites.length > MAX_FRAGMENTS) continue;
    const fragments = fragmentsFrom(sites, clone.length);
    const other = fragmentsFrom(sitesOf(flippedSites.all, name), flipped.length);
    if (!resolvable(fragments) || !resolvable(other) || !patternDiffers(fragments, other)) continue;
    candidates.push({
      score: (isCommonEnzyme(name) ? 1000 : 0) + (fragments.length === 2 ? 20 : 10) - name.length,
      digest: {
        enzymes: [name],
        fragments,
        vectorFragments: fragmentsFrom(sitesOf(vectorSites.all, name), vector.length),
        flippedFragments: other,
        purpose: "orientation",
        tells: `Reads which way round the insert went in: the other orientation gives ${list(other)}.`
      }
    });
  }
  return bestOf(candidates, [], 1)[0] ?? null;
}

/** The highest scoring digests, one per fragment pattern so the list is not the same gel twice. */
function bestOf(
  candidates: Array<{ digest: DiagnosticDigest; score: number }>,
  skip: string[],
  limit: number
): DiagnosticDigest[] {
  const seen = new Set(skip);
  const chosen: DiagnosticDigest[] = [];
  for (const { digest } of [...candidates].sort((first, second) => second.score - first.score)) {
    const key = patternKey(digest.fragments);
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push(digest);
    if (chosen.length === limit) break;
  }
  return chosen;
}

function patternKey(fragments: number[]): string {
  return fragments.join("/");
}

interface SiteMaps {
  /** Every enzyme that cuts, under its own name in lower case, so a name someone chose always finds its sites. */
  all: Map<string, CutSite[]>;
  /**
   * One entry per fragment pattern, under the name a protocol uses: the candidates for a screening
   * digest. Which isoschizomer stands for a group depends on the sequence digested, so a name from
   * one sequence's map may be missing from another's; look an enzyme up in `all`.
   */
  representative: Map<string, CutSite[]>;
}

function sitesByEnzyme(sequence: string, enzymes: Enzyme[]): SiteMaps {
  // Isoschizomers cut in the same places; one entry per pattern, under the name a protocol uses.
  const all = new Map<string, CutSite[]>();
  const byPattern = new Map<string, { name: string; sites: CutSite[] }>();
  for (const { enzyme, sites } of digestSequence(sequence, true, enzymes)) {
    if (!sites.length) continue;
    all.set(enzyme.name.toLowerCase(), sites);
    const key = patternKey(sites.map((site) => site.topSnip).sort((first, second) => first - second));
    const chosen = byPattern.get(key);
    if (!chosen || better(enzyme.name, chosen.name)) byPattern.set(key, { name: enzyme.name, sites });
  }
  return {
    all,
    representative: new Map([...byPattern.values()].map(({ name, sites }) => [name, sites]))
  };
}

function sitesOf(sites: Map<string, CutSite[]>, name: string): CutSite[] {
  return sites.get(name.toLowerCase()) ?? [];
}

function better(name: string, against: string): boolean {
  if (isCommonEnzyme(name) !== isCommonEnzyme(against)) return isCommonEnzyme(name);
  return name.length < against.length;
}

/** Fragment sizes a set of cuts leaves in a circular sequence, largest first. */
export function fragmentsFrom(sites: CutSite[], length: number): number[] {
  const snips = [...new Set(sites.map((site) => ((site.topSnip % length) + length) % length))].sort((a, b) => a - b);
  if (!snips.length) return [];
  if (snips.length === 1) return [length];
  return snips
    .map((snip, index) => (snips[(index + 1) % snips.length]! - snip + length) % length || length)
    .sort((first, second) => second - first);
}

/** Every band visible, and far enough apart to be counted as separate. */
function resolvable(fragments: number[]): boolean {
  if (fragments.length < 2) return false;
  if (fragments.some((fragment) => fragment < MIN_BAND)) return false;
  return fragments.every((fragment, index) => index === 0 || apart(fragments[index - 1]!, fragment));
}

/** Whether two bands sit far enough apart on a gel to be told from one another. */
function apart(first: number, second: number): boolean {
  return Math.abs(first - second) >= Math.max(MIN_GAP, RELATIVE_GAP * Math.max(first, second));
}

/** Bands this close in size run as one, however fine the gel. */
function sameBand(first: number, second: number): boolean {
  return Math.abs(first - second) < Math.max(MIN_SAME_BAND_GAP, RELATIVE_GAP * Math.max(first, second));
}

function patternDiffers(fragments: number[], against: number[]): boolean {
  if (fragments.length !== against.length) return true;
  return fragments.some((fragment, index) => apart(fragment, against[index]!));
}

function flipInsert(clone: string, insertStart: number, insertEnd: number): string {
  const insert = clone.slice(insertStart, insertEnd + 1);
  return clone.slice(0, insertStart) + reverseComplement(insert) + clone.slice(insertEnd + 1);
}

function list(fragments: number[]): string {
  return fragments.length ? `${fragments.join(" + ")} bp` : "no cut";
}
