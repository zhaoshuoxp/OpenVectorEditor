import type { AlignmentSequence, SequenceDocument, SequenceSelection } from "@ove/contracts";
import { getRangeSequence } from "@ove/editor-engine/sequence";

export function selectionToDisplayRange(selection: SequenceSelection): { start: number; end: number } {
  return { start: selection.start + 1, end: selection.end + 1 };
}

export function displayRangeToInternal(start: number, end: number): SequenceSelection {
  return { start: start - 1, end: end - 1 };
}

export function selectedSequence(
  document: SequenceDocument,
  selection: SequenceSelection | null
): string {
  if (!selection) return "";
  return getRangeSequence(
    document.sequence,
    selection.start,
    selection.end,
    document.circular !== false
  );
}

/**
 * The residues to align, with their own letters. Ambiguity codes (R, Y, ...), U and amino
 * acids are kept: every aligner accepts them, and turning them into N loses the sequence.
 */
export function alignmentResidues(document: SequenceDocument): string {
  const residues = document.isProtein === true
    ? document.proteinSequence ?? document.sequence
    : document.sequence ?? document.proteinSequence;
  return (residues ?? "").replace(/[^a-z]/gi, "").toUpperCase();
}

export function documentToAlignmentSequence(document: SequenceDocument, fallbackName: string): AlignmentSequence {
  const sequence = alignmentResidues(document);
  return {
    id: document.id ?? crypto.randomUUID(),
    name: document.name || fallbackName,
    sequence,
    ...(isChromatogramData(document.chromatogramData)
      ? { chromatogramData: document.chromatogramData }
      : {})
  };
}

function isChromatogramData(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
