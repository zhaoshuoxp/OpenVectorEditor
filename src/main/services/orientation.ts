import type { AlignmentSequence } from "@ove/contracts";

/** Appended to the name of a sequence that was aligned as its reverse complement. */
export const REVERSE_COMPLEMENT_SUFFIX = " (reverse complement)";

const KMER_LENGTH = 12;
const KMER_MASK = 4 ** KMER_LENGTH - 1;
/** Shared k-mers needed before a strand is trusted, so short or unrelated reads are left alone. */
const MINIMUM_SHARED_KMERS = 8;

const COMPLEMENTS: Record<string, string> = {
  A: "T", C: "G", G: "C", T: "A", U: "A", R: "Y", Y: "R", S: "S", W: "W",
  K: "M", M: "K", B: "V", V: "B", D: "H", H: "D", N: "N"
};

export function isNucleotideSequence(sequence: string): boolean {
  return /^[ACGTUNRYSWKMBDHV]+$/i.test(sequence);
}

/**
 * Keeps each letter's case; characters that are not nucleotide codes are left as they are.
 * RNA (U and no T) stays RNA: the complement of A is written as U.
 */
export function reverseComplement(sequence: string): string {
  const rna = /u/i.test(sequence) && !/t/i.test(sequence);
  let result = "";
  for (let index = sequence.length - 1; index >= 0; index -= 1) {
    const base = sequence[index]!;
    const paired = COMPLEMENTS[base.toUpperCase()];
    const complement = rna && paired === "T" ? "U" : paired;
    result += complement === undefined ? base : base === base.toUpperCase() ? complement : complement.toLowerCase();
  }
  return result;
}

function baseCode(character: string): number {
  switch (character) {
    case "A": case "a": return 0;
    case "C": case "c": return 1;
    case "G": case "g": return 2;
    case "T": case "t": case "U": case "u": return 3;
    default: return -1;
  }
}

/** Calls `visit` with the 2-bit packed value of every k-mer made only of A, C, G and T/U. */
function forEachKmer(sequence: string, visit: (kmer: number) => void): void {
  let kmer = 0;
  let valid = 0;
  for (let index = 0; index < sequence.length; index += 1) {
    const code = baseCode(sequence[index]!);
    if (code < 0) {
      valid = 0;
      kmer = 0;
      continue;
    }
    kmer = ((kmer << 2) | code) & KMER_MASK;
    valid += 1;
    if (valid >= KMER_LENGTH) visit(kmer);
  }
}

/**
 * True when `query` shares clearly more 12-mers with the opposite strand of `reference` than
 * with the given one, as a reverse sequencing read does. Aligned as it is, such a read only
 * matches by chance.
 */
export function matchesOppositeStrand(reference: string, query: string): boolean {
  if (query.length < KMER_LENGTH || reference.length < KMER_LENGTH) return false;
  if (!isNucleotideSequence(reference) || !isNucleotideSequence(query)) return false;
  const seen = new Uint8Array((KMER_MASK + 1) >> 3);
  forEachKmer(reference, (kmer) => {
    seen[kmer >> 3]! |= 1 << (kmer & 7);
  });
  const shared = (sequence: string): number => {
    let count = 0;
    forEachKmer(sequence, (kmer) => {
      if (seen[kmer >> 3]! & (1 << (kmer & 7))) count += 1;
    });
    return count;
  };
  const sameStrand = shared(query);
  const oppositeStrand = shared(reverseComplement(query));
  return oppositeStrand >= MINIMUM_SHARED_KMERS && oppositeStrand > 2 * sameStrand;
}

const TRACE_PARTNERS: Record<string, string> = { aTrace: "tTrace", tTrace: "aTrace", cTrace: "gTrace", gTrace: "cTrace" };

function reversed<Value>(value: unknown): Value[] | undefined {
  return Array.isArray(value) ? ([...value].reverse() as Value[]) : undefined;
}

/** Each channel becomes its partner's read backwards: the A trace of the other strand is this strand's T trace. */
function reverseComplementTraces(traces: Record<string, unknown>): Record<string, unknown> {
  const result = { ...traces };
  for (const [channel, partner] of Object.entries(TRACE_PARTNERS)) {
    const trace = reversed<number>(traces[partner]);
    if (trace) result[channel] = trace;
    else delete result[channel];
  }
  return result;
}

/** Mirrors an AB1 trace so that it still lines up with the reverse-complemented base calls. */
export function reverseComplementChromatogram(data: Record<string, unknown>): Record<string, unknown> {
  const result = reverseComplementTraces(data);
  const traceLength = Math.max(
    0,
    ...Object.keys(TRACE_PARTNERS).map((channel) => (Array.isArray(data[channel]) ? data[channel].length : 0))
  );
  const basePositions = reversed<number>(data.basePos);
  if (basePositions) result.basePos = basePositions.map((position) => traceLength - 1 - position);
  const baseCalls = reversed<string>(data.baseCalls);
  if (baseCalls) result.baseCalls = baseCalls.map((call) => (typeof call === "string" ? reverseComplement(call) : call));
  const quality = reversed<number>(data.qualNums);
  if (quality) result.qualNums = quality;
  const perBase = reversed<unknown>(data.baseTraces);
  if (perBase) {
    result.baseTraces = perBase.map((traces) =>
      typeof traces === "object" && traces !== null ? reverseComplementTraces(traces as Record<string, unknown>) : traces
    );
  }
  return result;
}

/** The sequence as it should be aligned to `reference`: unchanged, or reverse-complemented and renamed. */
export function orientToReference(reference: string, sequence: AlignmentSequence): AlignmentSequence {
  if (!matchesOppositeStrand(reference, sequence.sequence)) return sequence;
  return {
    ...sequence,
    name: `${sequence.name}${REVERSE_COMPLEMENT_SUFFIX}`,
    sequence: reverseComplement(sequence.sequence),
    ...(sequence.chromatogramData
      ? { chromatogramData: reverseComplementChromatogram(sequence.chromatogramData) }
      : {})
  };
}
