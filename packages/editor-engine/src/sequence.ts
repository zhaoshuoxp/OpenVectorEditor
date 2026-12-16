import type { SequenceDocument } from "@ove/contracts";

export function normalizeDnaSequence(value: string | undefined): string {
  return (value ?? "")
    .replace(/[^a-z]/gi, "")
    .replace(/[^ACGTN]/gi, "N")
    .toUpperCase();
}

export function getRangeSequence(
  sequence: string | undefined,
  start: number,
  end: number,
  circular: boolean
): string {
  const normalized = normalizeDnaSequence(sequence);
  if (!normalized || start < 0 || end < 0 || start >= normalized.length || end >= normalized.length) {
    return "";
  }
  if (start <= end) return normalized.slice(start, end + 1);
  return circular ? normalized.slice(start) + normalized.slice(0, end + 1) : "";
}

/** jsonToFasta writes name||length[|description]|topology. The reader splits only at the first pipe. */
export function restoreFastaMetadata(document: SequenceDocument): void {
  const fields = /^\|(\d+)(?:\|(.*))?\|(linear|circular)$/.exec(document.description ?? "");
  const sequence = document.isProtein ? document.proteinSequence ?? document.sequence : document.sequence;
  if (!fields || Number(fields[1]) !== sequence?.length) return;
  document.circular = fields[3] === "circular";
  if (fields[2]) document.description = fields[2];
  else delete document.description;
}
