/**
 * Turns whatever the user pasted into a plain DNA string.
 *
 * People paste sequences from very different places: a FASTA record, a whole GenBank file, the
 * numbered block NCBI shows on a web page, or a bare sequence wrapped over several lines. Each
 * of those carries characters that are not bases, and pasting them unchanged would put headers
 * and digits into the construct.
 */

export type PastedFormat = "fasta" | "genbank" | "embl" | "plain";

export interface CleanedSequence {
  /** Upper-case DNA. Empty when nothing usable was pasted. */
  sequence: string;
  /** The name the file carried, when it had one. */
  name?: string;
  format: PastedFormat;
  /** Set when the source states the topology. */
  circular?: boolean;
  /** Characters dropped from the pasted text that were not layout (digits, gaps, ...). */
  removed: string[];
  warnings: string[];
}

const AMBIGUITY_CODES = "RYSWKMBDHVN";

export function cleanPastedSequence(text: string): CleanedSequence {
  const trimmed = text.trim();
  if (!trimmed) return { sequence: "", format: "plain", removed: [], warnings: [] };

  const source = detectFormat(trimmed);
  const warnings = [...source.warnings];
  const removed = new Set<string>();

  let letters = "";
  for (const character of source.body) {
    // Layout: whitespace, the digits of numbered blocks, gaps and GenBank's terminator.
    if (/[\s\d/*.|-]/.test(character)) continue;
    if (/[a-z]/i.test(character)) {
      letters += character.toUpperCase();
      continue;
    }
    removed.add(character);
  }

  let sequence = letters;
  if (/U/.test(sequence)) {
    const mixed = /T/.test(sequence);
    sequence = sequence.replace(/U/g, "T");
    warnings.push(mixed
      ? "The text holds both T and U; every U was read as T."
      : "The sequence was read as RNA; U was replaced with T.");
  }

  const other = new Set(Array.from(sequence).filter((base) => !`ACGT${AMBIGUITY_CODES}`.includes(base)));
  const protein = other.size > 0 && looksLikeProtein(sequence);
  if (other.size) {
    const names = [...other].sort().join(", ");
    if (protein) {
      // Dropping the amino acids would leave a short nonsense "sequence" that looks cloneable.
      warnings.push(`This looks like a protein sequence (it contains ${names}), not DNA. Nothing was read from it.`);
      return { sequence: "", ...(source.name ? { name: source.name } : {}), format: source.format, removed: [...other].sort(), warnings };
    }
    {
      warnings.push(`Removed ${names}: not a nucleotide code.`);
    }
    for (const letter of other) removed.add(letter);
    sequence = sequence.replace(new RegExp(`[${[...other].join("")}]`, "g"), "");
  }

  // After a protein the remaining letters are the amino acids that happen to be IUPAC codes.
  const ambiguous = protein
    ? new Set<string>()
    : new Set(Array.from(sequence).filter((base) => AMBIGUITY_CODES.includes(base)));
  if (ambiguous.size) {
    warnings.push(`Kept ambiguity codes ${[...ambiguous].sort().join(", ")}; primer design reads them as N.`);
  }

  return {
    sequence,
    ...(source.name ? { name: source.name } : {}),
    format: source.format,
    ...(source.circular === undefined ? {} : { circular: source.circular }),
    removed: [...removed].sort(),
    warnings
  };
}

interface DetectedSource {
  body: string;
  format: PastedFormat;
  name?: string;
  circular?: boolean;
  warnings: string[];
}

function detectFormat(text: string): DetectedSource {
  const lines = text.split(/\r\n|\r|\n/);
  if (/^\s*LOCUS\s/m.test(text) || /^\s*ORIGIN\s*$/m.test(text)) return readGenbank(lines);
  if (/^\s*ID\s{3}/m.test(text) && /^\s*SQ\s{3}/m.test(text)) return readEmbl(lines);
  if (lines.some((line) => line.startsWith(">"))) return readFasta(lines);
  return { body: text, format: "plain", warnings: [] };
}

function readFasta(lines: string[]): DetectedSource {
  const headers = lines.filter((line) => line.startsWith(">"));
  const warnings: string[] = [];
  if (headers.length > 1) {
    warnings.push(`The text holds ${headers.length} FASTA records; only the first one was used.`);
  }
  const firstHeader = lines.findIndex((line) => line.startsWith(">"));
  const nextHeader = lines.findIndex((line, index) => index > firstHeader && line.startsWith(">"));
  const body = lines.slice(firstHeader + 1, nextHeader === -1 ? undefined : nextHeader).join("\n");
  const name = headers[0]!.slice(1).trim().split(/\s+/)[0];
  return { body, format: "fasta", ...(name ? { name } : {}), warnings };
}

function readGenbank(lines: string[]): DetectedSource {
  const locus = lines.find((line) => /^\s*LOCUS\s/.test(line)) ?? "";
  const fields = locus.trim().split(/\s+/);
  const name = fields[1];
  const definition = lines.find((line) => /^\s*DEFINITION\s/.test(line));
  const origin = lines.findIndex((line) => /^\s*ORIGIN/.test(line));
  const warnings: string[] = [];
  if (origin === -1) warnings.push("No ORIGIN block was found; the text was read as a plain sequence.");
  const end = lines.findIndex((line, index) => index > origin && line.trim() === "//");
  const body = origin === -1 ? lines.join("\n") : lines.slice(origin + 1, end === -1 ? undefined : end).join("\n");
  const circular = /\bcircular\b/i.test(locus) ? true : /\blinear\b/i.test(locus) ? false : undefined;
  return {
    body,
    format: "genbank",
    ...(name && name !== "ORIGIN" ? { name } : definition ? { name: definition.replace(/^\s*DEFINITION\s+/, "").trim() } : {}),
    ...(circular === undefined ? {} : { circular }),
    warnings
  };
}

function readEmbl(lines: string[]): DetectedSource {
  const id = lines.find((line) => /^\s*ID\s{3}/.test(line)) ?? "";
  const name = id.replace(/^\s*ID\s{3}/, "").split(";")[0]?.trim();
  const start = lines.findIndex((line) => /^\s*SQ\s{3}/.test(line));
  const end = lines.findIndex((line, index) => index > start && line.trim() === "//");
  const circular = /\bcircular\b/i.test(id) ? true : /\blinear\b/i.test(id) ? false : undefined;
  return {
    body: lines.slice(start + 1, end === -1 ? undefined : end).join("\n"),
    format: "embl",
    ...(name ? { name } : {}),
    ...(circular === undefined ? {} : { circular }),
    warnings: []
  };
}

/** Letters that only amino acids use, weighed against the sequence length. */
function looksLikeProtein(sequence: string): boolean {
  const aminoOnly = (sequence.match(/[EFILPQXZJO]/g) ?? []).length;
  return aminoOnly / sequence.length > 0.1;
}
