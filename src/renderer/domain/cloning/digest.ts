/**
 * Restriction analysis of the vector: which enzymes cut it, where, and what the digest leaves.
 *
 * Positions follow the sequence-utils convention: a cut site's start and end are the inclusive
 * bounds of the recognition site, and a snip position is the index of the first base after the
 * cut on that strand.
 */
import {
  defaultEnzymesByName,
  getCutsitesFromSequence,
  getReverseComplementSequenceString
} from "@teselagen/sequence-utils";

export interface Enzyme {
  name: string;
  /** Recognition sequence, upper case. */
  site: string;
  topSnipOffset: number;
  bottomSnipOffset: number;
  isType2S: boolean;
  /** Isoschizomers: other names for an enzyme that cuts in the same place. */
  aliases: string[];
}

/**
 * The enzyme set carries every isoschizomer under its own name, so one cut can be
 * offered as BamHI and as BnaI. These are the names a cloning protocol uses, and the
 * one of a group to put in front of the reader.
 */
const COMMON_ENZYMES = new Set([
  "aatii", "acc65i", "acci", "afei", "aflii", "agei", "ahdi", "alwni", "apai", "apali", "apoi", "asci",
  "asei", "avrii", "bamhi", "bani", "bbsi", "bcli", "bglii", "blpi", "bmti", "bsai", "bsahi", "bsiwi",
  "bsmbi", "bsml", "bspdi", "bspei", "bsphi", "bspqi", "bsrgi", "bsshii", "bstbi", "bstz17i", "bsu36i",
  "btgi", "clai", "drai", "draiii", "eagi", "econi", "ecori", "ecorv", "esp3i", "fsei", "fspi", "haeii",
  "hincii", "hindiii", "hpai", "kasi", "kpni", "mfei", "mlui", "msci", "msci", "nael", "nari", "ncoi",
  "ndei", "nhei", "noti", "nrui", "nsii", "paci", "pcii", "pflmi", "pmei", "pmli", "ppumi", "psii",
  "pspomi", "psti", "pvui", "pvuii", "rsai", "saci", "sacii", "sali", "sbfi", "scai", "sexai", "sfci",
  "sfoi", "sgrai", "smai", "smli", "snabi", "spei", "sphi", "ssii", "sspi", "stui", "swai", "tth111i",
  "xbai", "xcmi", "xhoi", "xmai", "zrai"
]);

/** True for a name a cloning protocol would use, rather than an obscure isoschizomer. */
export function isCommonEnzyme(name: string): boolean {
  return COMMON_ENZYMES.has(name.trim().toLowerCase());
}

export interface CutSite {
  enzyme: string;
  /** Inclusive bounds of the recognition site on the top strand. */
  start: number;
  end: number;
  topSnip: number;
  bottomSnip: number;
  overhang: string;
  overhangType: "5'" | "3'" | "blunt";
  forward: boolean;
  /**
   * Set when this site cannot be used for cloning here: the enzyme cuts outside its recognition
   * sequence, or the site runs across the origin of a circular sequence.
   */
  unusable?: string;
}

export interface EnzymeDigest {
  enzyme: Enzyme;
  sites: CutSite[];
}

interface RawCutSite {
  start: number;
  end: number;
  topSnipPosition: number;
  bottomSnipPosition: number;
  overhangBps: string;
  forward: boolean;
}

const enzymeCache = new Map<string, Enzyme>();

/** Every enzyme sequence-utils knows, as the editor's own cut-site display uses them. */
export function listEnzymes(): Enzyme[] {
  if (!enzymeCache.size) {
    for (const raw of Object.values(defaultEnzymesByName as Record<string, Record<string, unknown>>)) {
      const name = String(raw.name);
      enzymeCache.set(name.toLowerCase(), {
        name,
        site: String(raw.site).toUpperCase(),
        topSnipOffset: Number(raw.topSnipOffset),
        bottomSnipOffset: Number(raw.bottomSnipOffset),
        isType2S: raw.isType2S === true,
        aliases: Array.isArray(raw.aliases) ? raw.aliases.map(String) : []
      });
    }
  }
  return [...enzymeCache.values()].sort((first, second) => first.name.localeCompare(second.name));
}

export function findEnzyme(name: string): Enzyme | undefined {
  listEnzymes();
  return enzymeCache.get(name.trim().toLowerCase());
}

/** Where each of the given enzymes cuts. Enzymes that do not cut are left out. */
export function digestSequence(sequence: string, circular: boolean, enzymes: Enzyme[]): EnzymeDigest[] {
  const found = getCutsitesFromSequence(
    sequence,
    circular,
    enzymes.map((enzyme) => ({ ...enzyme, site: enzyme.site.toLowerCase(), ...regexesFor(enzyme) }))
  ) as Record<string, RawCutSite[]>;
  return enzymes
    .map((enzyme) => ({
      enzyme,
      sites: (found[enzyme.name] ?? []).map((site) => toCutSite(enzyme, site)).sort((a, b) => a.start - b.start)
    }))
    .filter(({ sites }) => sites.length);
}

function regexesFor(enzyme: Enzyme): { forwardRegex: string; reverseRegex: string } {
  const raw = (defaultEnzymesByName as Record<string, Record<string, unknown>>)[enzyme.name.toLowerCase()];
  return {
    forwardRegex: String(raw?.forwardRegex ?? enzyme.site.toLowerCase()),
    reverseRegex: String(raw?.reverseRegex ?? enzyme.site.toLowerCase())
  };
}

function toCutSite(enzyme: Enzyme, raw: RawCutSite): CutSite {
  const site: CutSite = {
    enzyme: enzyme.name,
    start: raw.start,
    end: raw.end,
    topSnip: raw.topSnipPosition,
    bottomSnip: raw.bottomSnipPosition,
    overhang: (raw.overhangBps ?? "").toUpperCase(),
    overhangType: raw.topSnipPosition === raw.bottomSnipPosition
      ? "blunt"
      : raw.topSnipPosition < raw.bottomSnipPosition ? "5'" : "3'",
    forward: raw.forward
  };
  const reason = unusableReason(enzyme, site);
  return reason ? { ...site, unusable: reason } : site;
}

/**
 * The wizard rebuilds the junctions from the vector's own bases between the recognition site and
 * the snip, so it can only use sites that are cut inside themselves and do not wrap the origin.
 */
function unusableReason(enzyme: Enzyme, site: CutSite): string | undefined {
  if (enzyme.isType2S) return `${enzyme.name} cuts outside its recognition site (Type IIS); use a Golden Gate workflow.`;
  if (site.end < site.start) return "The recognition site runs across the origin; rotate the sequence first.";
  if (site.topSnip < site.start || site.topSnip > site.end + 1) {
    return `${enzyme.name} cuts outside its recognition site here.`;
  }
  if (site.bottomSnip < site.start || site.bottomSnip > site.end + 1) {
    return `${enzyme.name} cuts outside its recognition site here.`;
  }
  return undefined;
}

export interface BackboneOptions {
  sequence: string;
  /** The cut that the insert's 5' end is joined to. */
  upstream: CutSite;
  /** The cut that the insert's 3' end is joined to. Same object for a single digest. */
  downstream: CutSite;
}

export interface Backbone {
  /** Top strand kept, read from the downstream cut round to the upstream cut. */
  sequence: string;
  /** Top strand removed between the two cuts; empty for a single digest. */
  removed: string;
  /** Bases of the upstream recognition site that leave with the insert. */
  upstreamRemnant: string;
  /** Bases of the downstream recognition site that stay with the insert. */
  downstreamRemnant: string;
  /** Where the backbone starts in the uncut vector. */
  rotation: number;
}

/**
 * Splits a circular vector at the two cuts. The backbone is the piece the insert is ligated
 * into: everything from the downstream cut round to the upstream cut.
 */
export function cutBackbone({ sequence, upstream, downstream }: BackboneOptions): Backbone {
  const length = sequence.length;
  const upstreamSnip = upstream.topSnip;
  const downstreamSnip = downstream.topSnip;
  const backboneLength = upstreamSnip === downstreamSnip
    ? length
    : (upstreamSnip - downstreamSnip + length) % length;
  return {
    sequence: rotate(sequence, downstreamSnip).slice(0, backboneLength),
    removed: rotate(sequence, upstreamSnip).slice(0, length - backboneLength),
    upstreamRemnant: sliceInclusive(sequence, upstream.topSnip, upstream.end),
    downstreamRemnant: sliceInclusive(sequence, downstream.start, downstream.topSnip - 1),
    rotation: downstreamSnip
  };
}

export function rotate(sequence: string, position: number): string {
  const offset = ((position % sequence.length) + sequence.length) % sequence.length;
  return sequence.slice(offset) + sequence.slice(0, offset);
}

function sliceInclusive(sequence: string, start: number, end: number): string {
  return start > end ? "" : sequence.slice(start, end + 1);
}

export function reverseComplement(sequence: string): string {
  return getReverseComplementSequenceString(sequence).toUpperCase();
}
