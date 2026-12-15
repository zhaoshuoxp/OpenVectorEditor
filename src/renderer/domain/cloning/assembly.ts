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
import { cutBackbone, cutsInInsert, describeInsertCuts, type Backbone, type CutSite } from "./digest";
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
  const singleCut = request.upstream.topSnip === request.downstream.topSnip;
  const sameEnds = request.upstream.overhang === request.downstream.overhang;
  // Gibson joins by the overlaps, which fix the direction however the vector was opened.
  const orientationUnknown = request.method === "ligation" && (singleCut || sameEnds);
  if (singleCut) {
    warnings.push(
      request.method === "ligation"
        ? "A single cut leaves the insert free to go in either way round, and lets the vector close on itself. " +
          "Treat the clone as one of the two orientations and screen the colonies."
        : "A single cut lets the vector close on itself; the overlaps still fix which way round the insert goes."
    );
  }
  if (request.method === "ligation" && sameEnds && !singleCut) {
    warnings.push(
      request.upstream.overhangType === "blunt"
        ? "Both ends are blunt, so the insert can go in either way round."
        : "Both ends leave the same overhang, so the insert can go in either way round."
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

  const rotated = rotateSequenceDataToPosition(
    withoutDisruptedMcs(
      { ...request.vector, sequence: vectorSequence },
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

  return {
    document,
    backbone,
    insertStart,
    insertEnd,
    upstreamJunction: junctionAround(sequence, insertStart),
    downstreamJunction: junctionAround(sequence, insertEnd + 1),
    orientationUnknown,
    warnings
  };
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
