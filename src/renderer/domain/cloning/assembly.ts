/**
 * Builds the cloned plasmid.
 *
 * Both methods join the insert into the backbone the digest left. Restriction ligation puts the
 * halves of the recognition sites back around the insert, so the sites survive in the clone;
 * Gibson assembly joins the pieces without a scar, so the digested halves are lost. The bases
 * that come back are read from the vector itself, which keeps sites that sit on the bottom
 * strand correct without any special case.
 */
import {
  deleteSequenceDataAtRange,
  insertSequenceDataAtPosition,
  rotateSequenceDataToPosition
} from "@teselagen/sequence-utils";
import type { SequenceAnnotation, SequenceDocument } from "@ove/contracts";
import {
  cutBackbone,
  cutsInInsert,
  describeBackboneBalance,
  describeInsertCuts,
  reverseComplement,
  type Backbone,
  type CutSite
} from "./digest";
import { isMcsName } from "./mcs";

export type CloningMethod = "ligation" | "gibson";

export interface ClonePrimerAnnotation {
  name: string;
  /** The part of the primer that anneals to the insert, 5' to 3' on its own strand. */
  anneal: string;
  forward: boolean;
}

export interface CloneRequest {
  vector: SequenceDocument;
  /** The insert as it should appear in the clone, without primer tails. */
  insert: string;
  insertName: string;
  upstream: CutSite;
  downstream: CutSite;
  method: CloningMethod;
  cloneName?: string;
  primers?: ClonePrimerAnnotation[];
}

export interface CloneResult {
  document: SequenceDocument;
  backbone: Backbone;
  /** Inclusive bounds of the insert inside the clone. */
  insertStart: number;
  insertEnd: number;
  /** The junction sequences, for showing what the ligation produced. */
  upstreamJunction: string;
  downstreamJunction: string;
  /** Set when the insert could have gone in either way round, so the clone is one of two. */
  orientationUnknown: boolean;
  /**
   * The other of the two clones: the sequence the same pieces make when the insert is ligated in
   * the opposite way round. Only when the orientation is in doubt.
   */
  oppositeOrientation?: string;
  warnings: string[];
}

const JUNCTION_CONTEXT = 12;

export function buildClone(request: CloneRequest): CloneResult {
  const vectorSequence = (request.vector.sequence ?? "").toUpperCase();
  const warnings: string[] = [];
  if (!vectorSequence) throw new Error("The vector has no sequence.");
  if (!request.insert) throw new Error("The insert is empty.");
  if (request.vector.circular === false) {
    throw new Error("The clone wizard works on circular vectors; this sequence is linear.");
  }
  for (const site of [request.upstream, request.downstream]) {
    if (site.unusable) throw new Error(site.unusable);
  }

  const backbone = cutBackbone({
    sequence: vectorSequence,
    upstream: request.upstream,
    downstream: request.downstream
  });
  const balance = describeBackboneBalance(backbone);
  if (balance) warnings.push(balance);
  const singleCut = request.upstream.topSnip === request.downstream.topSnip;
  // The two ends of the digest can join each other, so the insert can go in either way round,
  // when their overhangs pair: of one kind (a 5' and a 3' overhang with the same bases, as HindIII
  // and SacI leave, cannot anneal) and complementary to each other. For a palindromic overhang
  // that is the same bases, which is why BamHI and BglII fit; an overhang that is not its own
  // reverse complement (BglI, SfiI, or AccI at most of its sites) pairs only with its complement.
  const compatibleEnds = endsPair(request.upstream, request.downstream);
  // Gibson joins by the overlaps, which fix the direction however the vector was opened.
  const orientationUnknown = request.method === "ligation" && compatibleEnds;
  if (singleCut) {
    warnings.push(
      request.method === "ligation"
        ? (compatibleEnds
          ? "A single cut leaves the insert free to go in either way round, and lets the vector close on itself. " +
            "Treat the clone as one of the two orientations and screen the colonies."
          : "The overhang of this single cut is not its own complement, so the insert goes in only one way round: " +
            "the one shown. The vector can still close on itself again and give back the parent plasmid, so " +
            "screen the colonies for the insert.")
        : "A single cut lets the vector close on itself; the overlaps still fix which way round the insert goes."
    );
  }
  if (request.method === "ligation" && compatibleEnds && !singleCut) {
    warnings.push(
      request.upstream.overhangType === "blunt"
        ? "Both ends are blunt, so the insert can go in either way round."
        : request.upstream.overhang === request.downstream.overhang
          ? "Both ends leave the same overhang, so the insert can go in either way round."
          : "The two ends leave overhangs that pair with each other, so the insert can go in either way round."
    );
  }
  warnings.push(...describeInsertCuts(
    cutsInInsert(request.insert, [request.upstream.enzyme, request.downstream.enzyme]),
    request.method
  ));

  const prefix = request.method === "ligation" ? backbone.upstreamRemnant : "";
  const suffix = request.method === "ligation" ? backbone.downstreamRemnant : "";
  const piece = `${prefix}${request.insert}${suffix}`;
  const insertStart = backbone.sequence.length + prefix.length;
  const insertEnd = insertStart + request.insert.length - 1;

  // The wizard treats a vector with no stated topology as circular, so say so to the library too:
  // it reads a missing flag as linear and would cut an annotation that spans a cut in two.
  const rotated = rotateSequenceDataToPosition(
    withoutDisruptedMcs(
      { ...request.vector, sequence: vectorSequence, circular: true },
      request.upstream.topSnip,
      request.downstream.topSnip,
      warnings
    ),
    backbone.rotation,
    {}
  ) as SequenceDocument;
  const trimmed = backbone.removed
    ? deleteSequenceDataAtRange(rotated, { start: backbone.sequence.length, end: vectorSequence.length - 1 }) as SequenceDocument
    : rotated;
  const assembled = insertSequenceDataAtPosition(
    { sequence: piece, features: [insertFeature(request, prefix.length, piece.length)] },
    trimmed,
    backbone.sequence.length
  ) as SequenceDocument;

  const sequence = (assembled.sequence ?? "").toUpperCase();
  const document: SequenceDocument = {
    ...assembled,
    sequence,
    circular: true,
    name: request.cloneName?.trim() || `${request.vector.name ?? "Vector"}_${request.insertName || "insert"}`,
    primers: [...toAnnotations(assembled.primers), ...primerAnnotations(request, insertStart, insertEnd)]
  };
  delete document.id;

  const opposite = orientationUnknown
    ? oppositeOrientation(backbone, vectorSequence, request, sequence.length)
    : undefined;
  return {
    document,
    backbone,
    insertStart,
    insertEnd,
    upstreamJunction: junctionAround(sequence, insertStart),
    downstreamJunction: junctionAround(sequence, insertEnd + 1),
    orientationUnknown,
    ...(opposite ? { oppositeOrientation: opposite } : {}),
    warnings
  };
}

/**
 * Whether the upstream end of the digest can join the downstream end, which is what lets the
 * insert (and a vector cut at one place) go in with either end first. Blunt ends always can.
 */
export function endsPair(upstream: CutSite, downstream: CutSite): boolean {
  return upstream.overhangType === downstream.overhangType
    && upstream.overhang === reverseComplement(downstream.overhang);
}

/**
 * The clone with the insert ligated the other way round. The digested piece is a duplex, and
 * turning it round puts its bottom strand on top, so the bases that follow the backbone are the
 * reverse complement of the span the bottom strand covers: from its own snip in the upstream
 * site, across the insert, to its snip in the downstream site. That is not the same text as the
 * top strand of the piece unless both ends are cut by one palindromic enzyme: with two enzymes
 * that leave the same overhang (BamHI and BglII, XbaI and SpeI) or two blunt ones, each junction
 * becomes a hybrid that neither enzyme cuts.
 */
function oppositeOrientation(
  backbone: Backbone,
  vectorSequence: string,
  request: CloneRequest,
  cloneLength: number
): string | undefined {
  const { upstream, downstream } = request;
  const span = (from: number, to: number): string => (from > to ? "" : vectorSequence.slice(from, to + 1));
  const bottom = span(upstream.bottomSnip, upstream.end)
    + request.insert.toUpperCase()
    + span(downstream.start, downstream.bottomSnip - 1);
  const flipped = backbone.sequence + reverseComplement(bottom);
  // Ends that could not join each other would not give a clone of the same size.
  return flipped.length === cloneLength ? flipped : undefined;
}

/**
 * Cloning into a polylinker destroys it: part of it leaves with the stuffer, and the insert
 * takes its place. Carried into the clone, the annotation would label the insert as a cloning
 * site, so it is dropped here. A polylinker the digest did not touch -- the second one of a
 * dual-expression vector, say -- is left alone.
 */
function withoutDisruptedMcs(
  vector: SequenceDocument,
  upstreamSnip: number,
  downstreamSnip: number,
  warnings: string[]
): SequenceDocument {
  const length = (vector.sequence ?? "").length;
  const dropped: string[] = [];
  const keep = (annotation: SequenceAnnotation): boolean => {
    if (!isMcsName(annotation.name)) return true;
    const start = Number(annotation.start);
    const end = Number(annotation.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return true;
    if (!cloningDisturbs(start, end, upstreamSnip, downstreamSnip, length)) return true;
    dropped.push(String(annotation.name));
    return false;
  };

  const result: SequenceDocument = { ...vector };
  for (const kind of ["features", "parts", "misc"] as const) {
    const value = (vector as Record<string, unknown>)[kind];
    if (Array.isArray(value)) {
      (result as Record<string, unknown>)[kind] = (value as SequenceAnnotation[]).filter(keep);
    } else if (value && typeof value === "object") {
      (result as Record<string, unknown>)[kind] = Object.fromEntries(
        Object.entries(value as Record<string, SequenceAnnotation>).filter(([, annotation]) => keep(annotation))
      );
    }
  }
  if (dropped.length) {
    const names = [...new Set(dropped)];
    warnings.push(
      `${names.join(" and ")} ${names.length > 1 ? "were" : "was"} left out of the clone: the insert sits where ${names.length > 1 ? "they" : "it"} used to be, so ${names.length > 1 ? "they are" : "it is"} no longer a cloning site.`
    );
  }
  return result;
}

/** Whether the digest cut through a span, or the insert landed inside it. */
function cloningDisturbs(
  start: number,
  end: number,
  from: number,
  to: number,
  length: number
): boolean {
  if (!length) return false;
  if (from === to) return spansPoint(start, end, from, length) && start !== from;
  // Two arcs of a circle meet when either holds an end of the other.
  const inRemoved = (point: number): boolean =>
    ((point - from + length) % length) < ((to - from + length) % length);
  return (
    spansPoint(start, end, from, length) ||
    spansPoint(start, end, (to - 1 + length) % length, length) ||
    inRemoved(start) ||
    inRemoved(end)
  );
}

function spansPoint(start: number, end: number, point: number, length: number): boolean {
  const from = ((start % length) + length) % length;
  const to = ((end % length) + length) % length;
  return from <= to ? point >= from && point <= to : point >= from || point <= to;
}

function insertFeature(request: CloneRequest, offset: number, pieceLength: number): SequenceAnnotation {
  const start = offset;
  const end = offset + request.insert.length - 1;
  return {
    id: `clone-insert-${start}-${end}-${pieceLength}`,
    name: request.insertName || "insert",
    type: "misc_feature",
    start,
    end,
    forward: true,
    notes: { note: [`Cloned with ${request.method === "gibson" ? "Gibson assembly" : "restriction ligation"}`] }
  };
}

function primerAnnotations(request: CloneRequest, insertStart: number, insertEnd: number): SequenceAnnotation[] {
  return (request.primers ?? []).flatMap((primer) => {
    if (!primer.anneal) return [];
    const start = primer.forward ? insertStart : insertEnd - primer.anneal.length + 1;
    const end = primer.forward ? insertStart + primer.anneal.length - 1 : insertEnd;
    if (start < 0 || end < start) return [];
    return [{
      id: `clone-primer-${primer.forward ? "fwd" : "rev"}-${start}-${end}`,
      name: primer.name,
      type: "primer_bind",
      start,
      end,
      forward: primer.forward
    }];
  });
}

function toAnnotations(value: unknown): SequenceAnnotation[] {
  if (Array.isArray(value)) return value as SequenceAnnotation[];
  if (value && typeof value === "object") return Object.values(value as Record<string, SequenceAnnotation>);
  return [];
}

/** The bases on either side of a join, for showing the junction that was made. */
function junctionAround(sequence: string, position: number): string {
  const before = position - JUNCTION_CONTEXT < 0
    ? sequence.slice(position - JUNCTION_CONTEXT) + sequence.slice(0, position)
    : sequence.slice(position - JUNCTION_CONTEXT, position);
  const after = sequence.slice(position, position + JUNCTION_CONTEXT);
  const wrapped = after.length < JUNCTION_CONTEXT ? after + sequence.slice(0, JUNCTION_CONTEXT - after.length) : after;
  return `${before}|${wrapped}`;
}
