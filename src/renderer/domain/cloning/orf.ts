/**
 * Checks that the insert still reads as a gene once it sits in the vector.
 *
 * Two things go wrong most often: the insert is joined out of frame with the tag or promoter it
 * was meant to follow, and a junction or a cloning scar introduces a stop codon. Both show up as
 * a reading frame that no longer runs through the insert.
 */
import { findOrfsInPlasmid, getAminoAcidStringFromSequenceString } from "@teselagen/sequence-utils";

// The package ships loose types; by default the translation drops a trailing stop codon.
const translateDna = getAminoAcidStringFromSequenceString as (
  sequence: string,
  options?: { doNotExcludeAsterisk?: boolean }
) => string;

export interface SpanningOrf {
  /** Inclusive bounds in the clone; end < start when the ORF runs across the origin. */
  start: number;
  end: number;
  length: number;
  forward: boolean;
  /** True when the ORF runs through the whole insert. */
  coversInsert: boolean;
  protein: string;
}

export interface OrfCheck {
  insertLength: number;
  multipleOfThree: boolean;
  /** Translation of the insert on its own, read from its first base. */
  insertTranslation: string;
  internalStops: number;
  startsWithAtg: boolean;
  endsWithStop: boolean;
  longestSpanningOrf?: SpanningOrf;
  notes: string[];
}

interface RawOrf {
  start: number;
  end: number;
  length: number;
  forward: boolean;
}

const MINIMUM_ORF_SIZE = 60;

export function checkClonedOrf(sequence: string, insertStart: number, insertEnd: number): OrfCheck {
  const clone = sequence.toUpperCase();
  const insert = sliceCircular(clone, insertStart, insertEnd);
  const insertTranslation = translate(insert);
  const internalStops = (insertTranslation.slice(0, -1).match(/\*/g) ?? []).length;
  const notes: string[] = [];

  const check: OrfCheck = {
    insertLength: insert.length,
    multipleOfThree: insert.length % 3 === 0,
    insertTranslation,
    internalStops,
    startsWithAtg: insert.startsWith("ATG"),
    endsWithStop: /\*$/.test(insertTranslation),
    notes
  };

  const orfs = (findOrfsInPlasmid(clone, true, MINIMUM_ORF_SIZE, false, false) ?? []) as RawOrf[];
  const overlapping = orfs
    .filter((orf) => overlaps(clone.length, orf, insertStart, insertEnd))
    .sort((first, second) => second.length - first.length);
  // A long reading frame somewhere else in the plasmid may clip the insert, and one on the
  // other strand says nothing about the insert as it was put in. Both lose to the frame that
  // runs through the whole insert the way it reads.
  const covering = overlapping.filter((orf) => covers(clone.length, orf, insertStart, insertEnd));
  const spanning = covering.find((orf) => orf.forward) ?? covering[0] ?? overlapping[0];
  if (spanning) {
    check.longestSpanningOrf = {
      start: spanning.start,
      end: spanning.end,
      length: spanning.length,
      forward: spanning.forward,
      coversInsert: covers(clone.length, spanning, insertStart, insertEnd),
      protein: translate(orfSequence(clone, spanning))
    };
  }

  if (!check.multipleOfThree) {
    notes.push(`The insert is ${insert.length} bp, which is not a multiple of 3: anything translated through it is shifted by ${insert.length % 3} base(s).`);
  }
  if (internalStops) {
    notes.push(`Reading the insert from its first base gives ${internalStops} stop codon(s) before the end.`);
  }
  if (!check.longestSpanningOrf) {
    notes.push(`No open reading frame of at least ${MINIMUM_ORF_SIZE} bp runs through the insert.`);
  } else if (!check.longestSpanningOrf.coversInsert) {
    notes.push("The longest reading frame over the insert stops inside it, so the product is truncated.");
  } else {
    notes.push(`An open reading frame of ${check.longestSpanningOrf.length} bp runs through the whole insert on the ${check.longestSpanningOrf.forward ? "top" : "bottom"} strand.`);
  }
  if (!check.startsWithAtg) {
    notes.push("The insert does not begin with ATG; it is being cloned as a fragment, not as a complete gene.");
  }
  return check;
}

export function translate(sequence: string): string {
  return translateDna(sequence, { doNotExcludeAsterisk: true });
}

function sliceCircular(sequence: string, start: number, end: number): string {
  if (start <= end) return sequence.slice(start, end + 1);
  return sequence.slice(start) + sequence.slice(0, end + 1);
}

function orfSequence(sequence: string, orf: RawOrf): string {
  const bases = sliceCircular(sequence, orf.start, orf.end);
  return orf.forward ? bases : reverseComplementBases(bases);
}

function reverseComplementBases(sequence: string): string {
  const complement: Record<string, string> = { A: "T", T: "A", G: "C", C: "G" };
  return Array.from(sequence).reverse().map((base) => complement[base] ?? "N").join("");
}

/** Inclusive stretches of a circular sequence a range covers: two when it runs across the origin. */
function segments(length: number, start: number, end: number): Array<[number, number]> {
  if (!Number.isInteger(length) || length <= 0) return [];
  const from = ((start % length) + length) % length;
  const to = ((end % length) + length) % length;
  return from <= to ? [[from, to]] : [[from, length - 1], [0, to]];
}

/** Whether two ranges of a circular sequence share a base. Either may run across the origin. */
export function rangesOverlap(length: number, first: [number, number], second: [number, number]): boolean {
  const others = segments(length, second[0], second[1]);
  return segments(length, first[0], first[1]).some(([from, to]) =>
    others.some(([otherFrom, otherTo]) => from <= otherTo && otherFrom <= to));
}

/** Whether `outer` holds every base of `inner`. Either may run across the origin. */
export function rangeCovers(length: number, outer: [number, number], inner: [number, number]): boolean {
  const held = segments(length, outer[0], outer[1]);
  // A range that ends right before it starts has gone all the way round: its two stretches meet
  // at the origin, so a range lying across that point is held by both together.
  if (held.length === 2 && held[0]![0] === held[1]![1] + 1) return true;
  return segments(length, inner[0], inner[1]).every(([from, to]) =>
    held.some(([outerFrom, outerTo]) => outerFrom <= from && to <= outerTo));
}

// Compared as ranges, not base by base: a clone of 100 kb holds thousands of ORFs, and walking
// the insert for each of them made the check slower than the digest it follows.
function overlaps(length: number, orf: RawOrf, insertStart: number, insertEnd: number): boolean {
  return rangesOverlap(length, [orf.start, orf.end], [insertStart, insertEnd]);
}

function covers(length: number, orf: RawOrf, insertStart: number, insertEnd: number): boolean {
  return rangeCovers(length, [orf.start, orf.end], [insertStart, insertEnd]);
}
