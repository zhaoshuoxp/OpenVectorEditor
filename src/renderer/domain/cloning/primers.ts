/**
 * Primers that put the insert into the vector.
 *
 * Both methods amplify the insert with a 5' tail that the polymerase copies: a restriction site
 * for a ligation, or a copy of the vector's own ends for Gibson assembly. Only the 3' part
 * anneals to the template, so that is the part whose length and Tm matter.
 */
import { calculatePercentGC, calculateTm } from "@teselagen/sequence-utils";
import type { PrimerDesignRequest } from "@ove/contracts";
import type { CloningMethod } from "./assembly";
import type { Backbone, CutSite } from "./digest";
import { cutsInInsert, describeInsertCuts, reverseComplement } from "./digest";

export interface AnnealingLimits {
  targetTm: number;
  minLength: number;
  maxLength: number;
}

export interface CloningPrimer {
  name: string;
  /** The 5' part that does not anneal: protective bases and a site, or a homology arm. */
  tail: string;
  /** The 3' part that anneals to the insert. */
  anneal: string;
  sequence: string;
  forward: boolean;
  annealTm: number;
  gcPercent: number;
}

export interface CloningPrimerSet {
  method: CloningMethod;
  forward: CloningPrimer;
  reverse: CloningPrimer;
  /** Length of the PCR product these primers make from the insert. */
  ampliconLength: number;
  /** Melting temperature of the homology shared with the vector (Gibson only). */
  overlapTm?: number;
  notes: string[];
}

export interface CloningPrimerOptions {
  method: CloningMethod;
  insert: string;
  vectorSequence: string;
  backbone: Backbone;
  upstream: CutSite;
  downstream: CutSite;
  /** Bases added outside the restriction site so the enzyme can hold on to the end. */
  protective: string;
  /** Bases of vector homology on each side, for Gibson assembly. */
  overlapLength: number;
  forwardAnneal: string;
  reverseAnneal: string;
  /** Melting temperatures from the program that chose the regions, so the table agrees with it. */
  annealTm?: { forward?: number; reverse?: number };
}

export const DEFAULT_ANNEALING: AnnealingLimits = { targetTm: 60, minLength: 18, maxLength: 32 };

/**
 * The longest primer Primer3 designs: asked for more, it stops with "exceeds built-in maximum of
 * 36". Checked against the bundled primer3_core, which accepts 36 and refuses 37.
 */
export const PRIMER3_MAX_SIZE = 36;

/** The shortest template the primer design request accepts (`primerDesignRequestSchema`). */
export const PRIMER3_MIN_TEMPLATE = 20;

/**
 * Why Primer3 cannot be asked about this insert and these limits at all, or null when it can.
 * Asking anyway ends in a validation error or a request that differs from what was set, so the
 * wizard goes straight to choosing by melting temperature and says why.
 */
export function primer3Unavailable(insert: string, limits: AnnealingLimits): string | null {
  if (insert.length < PRIMER3_MIN_TEMPLATE) {
    return `The insert is ${insert.length} bases, shorter than the ${PRIMER3_MIN_TEMPLATE} Primer3 needs to design from; the annealing regions were chosen by melting temperature instead.`;
  }
  if (limits.minLength > PRIMER3_MAX_SIZE) {
    return `Primer3 cannot design primers of ${limits.minLength} bases or more (its limit is ${PRIMER3_MAX_SIZE}); the annealing regions were chosen by melting temperature instead.`;
  }
  return null;
}

export function buildCloningPrimers(options: CloningPrimerOptions): CloningPrimerSet {
  const notes: string[] = [];
  const { forwardTail, reverseTail, overlap } = options.method === "gibson"
    ? gibsonTails(options, notes)
    : ligationTails(options, notes);

  const forward = makePrimer("Fwd cloning primer", forwardTail, options.forwardAnneal, true, options.annealTm?.forward);
  const reverse = makePrimer("Rev cloning primer", reverseTail, options.reverseAnneal, false, options.annealTm?.reverse);
  if (forward.annealTm && reverse.annealTm && Math.abs(forward.annealTm - reverse.annealTm) > 5) {
    notes.push(`The two annealing regions are ${Math.abs(forward.annealTm - reverse.annealTm).toFixed(1)} °C apart; a difference above 5 °C makes one primer dominate.`);
  }
  return {
    method: options.method,
    forward,
    reverse,
    ampliconLength: forwardTail.length + options.insert.length + reverseTail.length,
    ...(overlap === undefined ? {} : { overlapTm: overlap }),
    notes
  };
}

function ligationTails(
  options: CloningPrimerOptions,
  notes: string[]
): { forwardTail: string; reverseTail: string; overlap?: number } {
  const upstreamSite = options.vectorSequence.slice(options.upstream.start, options.upstream.end + 1);
  const downstreamSite = options.vectorSequence.slice(options.downstream.start, options.downstream.end + 1);
  const protective = options.protective.toUpperCase().replace(/[^ACGT]/g, "");
  if (protective.length < 3) {
    notes.push("Most enzymes cut poorly within 3 bases of the end of a fragment; check the supplier's table for this enzyme.");
  }
  notes.push(...describeInsertCuts(
    cutsInInsert(options.insert, [options.upstream.enzyme, options.downstream.enzyme]),
    "ligation"
  ));
  // The bases outside the site only have to be there; the reverse primer carries them as typed.
  return {
    forwardTail: `${protective}${upstreamSite}`,
    reverseTail: `${protective}${reverseComplement(downstreamSite)}`
  };
}

function gibsonTails(
  options: CloningPrimerOptions,
  notes: string[]
): { forwardTail: string; reverseTail: string; overlap: number } {
  const backbone = options.backbone.sequence;
  const length = Math.min(options.overlapLength, backbone.length);
  const upstreamArm = backbone.slice(backbone.length - length);
  const downstreamArm = backbone.slice(0, length);
  const overlapTm = Math.min(meltingPoint(upstreamArm), meltingPoint(downstreamArm));
  if (overlapTm < 48) {
    notes.push(`The shared ends melt at ${overlapTm.toFixed(1)} °C; Gibson assembly asks for about 48 °C, so make the overlap longer.`);
  }
  return {
    forwardTail: upstreamArm,
    reverseTail: reverseComplement(downstreamArm),
    overlap: overlapTm
  };
}

function makePrimer(
  name: string,
  tail: string,
  anneal: string,
  forward: boolean,
  measuredTm?: number
): CloningPrimer {
  return {
    name,
    tail,
    anneal,
    sequence: `${tail}${anneal}`,
    forward,
    annealTm: measuredTm ?? meltingPoint(anneal),
    gcPercent: anneal ? Number(calculatePercentGC(anneal)) : 0
  };
}

/**
 * Picks the shortest end of the insert that melts at the wanted temperature. Cloning primers
 * have to start at the ends of the insert, so their length is the only thing left to choose.
 */
export function annealingRegion(sequence: string, limits: AnnealingLimits, forward: boolean): string {
  const template = forward ? sequence : reverseComplement(sequence);
  const longest = Math.min(limits.maxLength, template.length);
  let candidate = template.slice(0, Math.min(limits.minLength, longest));
  for (let length = Math.min(limits.minLength, longest); length <= longest; length += 1) {
    candidate = template.slice(0, length);
    if (meltingPoint(candidate) >= limits.targetTm) return candidate;
  }
  return candidate;
}

/** Tm of a primer, as the editor itself reports it. Too short to be meaningful returns 0. */
export function meltingPoint(sequence: string): number {
  if (sequence.length < 8) return 0;
  const value = Number(calculateTm(sequence));
  return Number.isFinite(value) ? value : 0;
}

/**
 * Asks Primer3 for the annealing regions. Forcing the product to the whole insert leaves it
 * free to choose only where each primer ends, which is exactly the choice a cloning primer has.
 */
export function cloningPrimer3Request(
  insert: string,
  limits: AnnealingLimits,
  sequenceId = "ove_cloning_primers"
): PrimerDesignRequest {
  const template = insert.toUpperCase().replace(/[^ACGT]/g, "N");
  // The wizard lets a region run longer than Primer3 can design; ask it only for what it accepts.
  const max = Math.min(limits.maxLength, PRIMER3_MAX_SIZE);
  const min = Math.min(limits.minLength, max);
  return {
    sequence: template,
    sequenceId,
    task: "cloning",
    size: { min, opt: Math.round((min + max) / 2), max },
    tm: { min: limits.targetTm - 5, opt: limits.targetTm, max: limits.targetTm + 5 },
    gc: { min: 20, opt: 50, max: 80 },
    productSizeRange: `${template.length}-${template.length}`,
    numReturn: 5,
    includedRegion: { start: 0, length: template.length }
  };
}

export interface AnnealPair {
  forward: string;
  reverse: string;
  /** What Primer3 measured for each region. */
  tm: { forward?: number; reverse?: number };
  /** Which of the returned pairs this is, so its own hairpin can be reported. */
  index: number;
}

/**
 * The annealing regions from a Primer3 result, keeping only a pair that really sits at the ends
 * of the insert; anything else would amplify a part of it.
 */
export function annealingFromPrimer3(
  result: { results: Array<{ forward: { sequence: string; tm?: string } | null; reverse: { sequence: string; tm?: string } | null }> },
  insert: string
): AnnealPair | null {
  const template = insert.toUpperCase();
  // Primer3 was given the template with ambiguity codes as N, so the match is made against the
  // same text; the primers themselves are then cut from the real bases.
  const asGiven = template.replace(/[^ACGT]/g, "N");
  // Primer3 ranks its pairs, but a lower-ranked one may be the only pair that sits at both ends.
  for (const [index, pair] of result.results.entries()) {
    if (!pair.forward || !pair.reverse) continue;
    const forward = pair.forward.sequence.toUpperCase();
    const reverse = pair.reverse.sequence.toUpperCase();
    if (!asGiven.startsWith(forward)) continue;
    if (!asGiven.endsWith(reverseComplement(reverse))) continue;
    const forwardTm = Number(pair.forward.tm);
    const reverseTm = Number(pair.reverse.tm);
    return {
      index,
      forward: template.slice(0, forward.length),
      reverse: reverseComplement(template.slice(template.length - reverse.length)),
      tm: {
        ...(Number.isFinite(forwardTm) ? { forward: forwardTm } : {}),
        ...(Number.isFinite(reverseTm) ? { reverse: reverseTm } : {})
      }
    };
  }
  return null;
}
