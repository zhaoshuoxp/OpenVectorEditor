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

/**
 * Characters a web page puts between letters without showing them: zero-width spaces and joiners,
 * the word joiner, soft hyphens and the byte-order mark. They are typesetting, not content, so
 * they go before anything else looks at the text; left in, they would split a word of bases in
 * two and then be listed among the removed characters, where nobody can see what they are.
 */
const INVISIBLE = /[​-‍⁠­﻿]/g;

export function cleanPastedSequence(text: string): CleanedSequence {
  const trimmed = text.replace(INVISIBLE, "").trim();
  if (!trimmed) return { sequence: "", format: "plain", removed: [], warnings: [] };

  const source = detectFormat(trimmed);
  const warnings = [...source.warnings];
  const removed = new Set<string>();

  // Text with no format of its own is whatever was selected on the page: a title or a label may
  // have come along with the bases, and its letters would otherwise be read as bases.
  let body = source.body;
  if (source.format === "plain") {
    const filtered = dropWords(body);
    body = filtered.body;
    if (filtered.dropped.length) {
      const shown = filtered.dropped.slice(0, 4).map((word) => (word.length > 14 ? `${word.slice(0, 13)}…` : word));
      const rest = filtered.dropped.length - shown.length;
      const many = filtered.dropped.length > 1;
      warnings.push(
        `Left out ${filtered.dropped.length} word${many ? "s" : ""} that ${many ? "do" : "does"} not read as DNA: ` +
        `${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}.`
      );
    }
  }

  let letters = "";
  for (const character of body) {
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

/** A word counts as DNA when at least this share of its letters is A, C, G, T, U or N. */
const SEQUENCE_SHARE = 0.7;

/**
 * Takes the words that are plainly not sequence out of a block of text: "complete", "(INS)", "bp".
 * Words and bases are told apart one whitespace-separated piece at a time, which is how numbered
 * blocks are laid out. It only acts when the pieces that read as DNA clearly outweigh the rest,
 * so a protein, whose pieces nearly all fail the test, is left whole for the protein check.
 */
function dropWords(text: string): { body: string; dropped: string[] } {
  const pieces = text.split(/\s+/).filter(Boolean).map((piece) => {
    const letters = piece.match(/[a-z]/gi) ?? [];
    if (!letters.length) return { piece, words: false, size: 0 };
    const bases = piece.match(/[acgtun]/gi)?.length ?? 0;
    return { piece, words: bases / letters.length < SEQUENCE_SHARE, size: letters.length };
  });
  const sequenceLetters = pieces.reduce((sum, { words, size }) => sum + (words ? 0 : size), 0);
  const wordLetters = pieces.reduce((sum, { words, size }) => sum + (words ? size : 0), 0);
  if (!wordLetters || sequenceLetters < 8 || sequenceLetters <= wordLetters) return { body: text, dropped: [] };
  return {
    body: pieces.filter(({ words }) => !words).map(({ piece }) => piece).join("\n"),
    dropped: pieces.filter(({ words }) => words).map(({ piece }) => piece)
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
  if (lines.slice(0, firstHeader).some((line) => line.trim())) {
    warnings.push("The text before the first FASTA header was left out.");
  }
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
  const records = lines.filter((line) => /^\s*LOCUS\s/.test(line)).length;
  if (records > 1) warnings.push(`The text holds ${records} GenBank records; only the first one was used.`);
  const end = lines.findIndex((line, index) => index > origin && line.trim() === "//");
  let body = "";
  if (origin !== -1) {
    body = lines.slice(origin + 1, end === -1 ? undefined : end).join("\n");
  } else {
    // The header and the feature table are text, not bases, so they are not read as a sequence.
    // A record pasted without its ORIGIN line still has its numbered lines of bases to take.
    const sequenceLines = lines.filter(isSequenceLine);
    if (sequenceLines.length) {
      body = sequenceLines.join("\n");
      warnings.push("No ORIGIN line was found; the numbered lines of bases in the record were read instead.");
    } else {
      warnings.push("No ORIGIN block was found, so this GenBank record holds no sequence.");
    }
  }
  const circular = /\bcircular\b/i.test(locus) ? true : /\blinear\b/i.test(locus) ? false : undefined;
  return {
    body,
    format: "genbank",
    ...(name && name !== "ORIGIN" ? { name } : definition ? { name: definition.replace(/^\s*DEFINITION\s+/, "").trim() } : {}),
    ...(circular === undefined ? {} : { circular }),
    warnings
  };
}

/**
 * A line of a sequence block: an optional position and then groups of bases, with nothing else on
 * it. Without a position a short line is as likely to be a word as bases, so it has to be longer.
 */
function isSequenceLine(line: string): boolean {
  const numbered = /^\s*\d+\s+(\S.*)$/.exec(line);
  const text = numbered ? numbered[1]! : line.trim();
  if (!/^[acgturykmswbdhvn]+(?:\s+[acgturykmswbdhvn]+)*$/i.test(text)) return false;
  return numbered !== null || text.replace(/\s/g, "").length >= 10;
}

function readEmbl(lines: string[]): DetectedSource {
  const id = lines.find((line) => /^\s*ID\s{3}/.test(line)) ?? "";
  const name = id.replace(/^\s*ID\s{3}/, "").split(";")[0]?.trim();
  const start = lines.findIndex((line) => /^\s*SQ\s{3}/.test(line));
  const end = lines.findIndex((line, index) => index > start && line.trim() === "//");
  const circular = /\bcircular\b/i.test(id) ? true : /\blinear\b/i.test(id) ? false : undefined;
  const records = lines.filter((line) => /^\s*ID\s{3}/.test(line)).length;
  return {
    body: lines.slice(start + 1, end === -1 ? undefined : end).join("\n"),
    format: "embl",
    ...(name ? { name } : {}),
    ...(circular === undefined ? {} : { circular }),
    warnings: records > 1 ? [`The text holds ${records} EMBL records; only the first one was used.`] : []
  };
}

/** Letters that only amino acids use, weighed against the sequence length. */
function looksLikeProtein(sequence: string): boolean {
  const aminoOnly = (sequence.match(/[EFILPQXZJO]/g) ?? []).length;
  return aminoOnly / sequence.length > 0.1;
}
