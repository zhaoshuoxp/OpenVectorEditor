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
import { cutBackbone, type Backbone, type CutSite } from "./digest";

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
  if (singleCut) {
    warnings.push(
      "A single cut leaves the insert free to go in either way round, and lets the vector close on itself. " +
      "Treat the clone as one of the two orientations and screen the colonies."
    );
  }
  if (request.method === "ligation" && request.upstream.overhang === request.downstream.overhang) {
    warnings.push(
      request.upstream.overhangType === "blunt"
        ? "Both ends are blunt, so the insert can go in either way round."
        : "Both ends leave the same overhang, so the insert can go in either way round."
    );
  }

  const prefix = request.method === "ligation" ? backbone.upstreamRemnant : "";
  const suffix = request.method === "ligation" ? backbone.downstreamRemnant : "";
  const piece = `${prefix}${request.insert}${suffix}`;
  const insertStart = backbone.sequence.length + prefix.length;
  const insertEnd = insertStart + request.insert.length - 1;

  const rotated = rotateSequenceDataToPosition(
    { ...request.vector, sequence: vectorSequence },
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
    warnings
  };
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
