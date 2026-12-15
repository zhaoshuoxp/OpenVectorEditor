import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { SequenceDocument } from "@ove/contracts";

const fastaExtensions = new Set([".fa", ".fas", ".fasta", ".fna", ".ffn"]);

async function parserModule() {
  return import("@teselagen/bio-parsers");
}

export async function canonicalPath(filePath: string): Promise<string> {
  const absolute = path.resolve(filePath);
  try {
    return await fs.realpath(absolute);
  } catch {
    return absolute;
  }
}

/** Formats bio-parsers reads as raw bytes rather than text. */
const binaryExtensions = new Set([".dna", ".prot", ".ab1", ".geneious"]);

/**
 * Text as bio-parsers expects it: without a byte-order mark and with "\n" line endings.
 * Files saved with classic Mac "\r" endings otherwise read as a single line, so a FASTA file
 * became one long name with no sequence and a GenBank file lost its sequence and features.
 */
export function normalizeSequenceText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/**
 * Hands file bytes to bio-parsers in a form its binary readers accept. In Node it checks
 * Buffer.isBuffer() from its own bundled "buffer" polyfill, which rejects Node's Buffer, and
 * then copies `input.buffer` by length; an ArrayBuffer has no length, so SnapGene and AB1
 * files were read as zero bytes and always failed to open. An object whose `buffer` is the
 * Node Buffer takes the copy path with the real bytes.
 */
function binaryParserInput(data: Buffer): { buffer: Buffer } {
  return { buffer: data };
}

function parseJsonDocuments(data: Buffer): SequenceDocument[] | null {
  try {
    const parsed = JSON.parse(normalizeSequenceText(data.toString("utf8"))) as SequenceDocument | SequenceDocument[];
    const documents = Array.isArray(parsed) ? parsed : [parsed];
    return documents.every((document) =>
      typeof document.sequence === "string" || typeof document.proteinSequence === "string"
    ) ? documents : null;
  } catch {
    // Let the compatible parser provide the useful error.
    return null;
  }
}

async function parseSequenceDocuments(filePath: string): Promise<SequenceDocument[]> {
  const resolvedPath = await canonicalPath(filePath);
  const data = await fs.readFile(resolvedPath);
  const fileName = path.basename(resolvedPath);
  const extension = path.extname(fileName).toLowerCase();

  if (extension === ".json") {
    const documents = parseJsonDocuments(data);
    if (documents) return documents;
  }

  const { anyToJson } = await parserModule();
  const input = binaryExtensions.has(extension)
    ? binaryParserInput(data)
    : normalizeSequenceText(data.toString("utf8"));
  const results = await anyToJson(input, { fileName });
  const documents = results
    .filter((result) => result.success !== false)
    .map((result) => result.parsedSequence)
    .filter((document): document is SequenceDocument => Boolean(document));
  if (!documents.length) {
    const reason = results.flatMap((result) => result.messages ?? []).find(Boolean);
    throw new Error(`No sequence could be parsed from ${fileName}${reason ? `: ${reason}` : "."}`);
  }
  return documents;
}

export async function readSequenceFile(filePath: string): Promise<SequenceDocument> {
  return (await parseSequenceDocuments(filePath))[0]!;
}

export async function readSequenceFiles(filePath: string): Promise<SequenceDocument[]> {
  return parseSequenceDocuments(filePath);
}

export async function formatSequenceDocument(
  document: SequenceDocument,
  filePath: string
): Promise<string> {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".json") {
    return JSON.stringify(document, null, 2);
  }

  const { jsonToBed, jsonToFasta, jsonToGenbank } = await parserModule();
  if (extension === ".bed") {
    return jsonToBed(document);
  }
  if (fastaExtensions.has(extension)) {
    return jsonToFasta(document);
  }
  return jsonToGenbank(document);
}

export async function atomicWriteSequenceDocument(
  document: SequenceDocument,
  filePath: string
): Promise<void> {
  const resolvedPath = path.resolve(filePath);
  const contents = await formatSequenceDocument(document, resolvedPath);
  const temporaryPath = path.join(
    path.dirname(resolvedPath),
    `.${path.basename(resolvedPath)}.${randomUUID()}.tmp`
  );

  await fs.writeFile(temporaryPath, contents, "utf8");
  try {
    await fs.rename(temporaryPath, resolvedPath);
  } catch (error) {
    // Some Windows filesystems do not replace an existing target with rename.
    await fs.writeFile(resolvedPath, contents, "utf8");
    await fs.rm(temporaryPath, { force: true });
    if (!(error instanceof Error)) {
      throw error;
    }
  }
}

export function documentNameFromPath(filePath: string): string {
  const extension = path.extname(filePath);
  return path.basename(filePath, extension);
}

export const openFileFilters = [
  {
    name: "Sequence Files",
    extensions: [
      "gb",
      "json",
      "dna",
      "gbk",
      "gp",
      "fas",
      "fasta",
      "fa",
      "fna",
      "ffn",
      "gff",
      "gff3"
    ]
  }
];

export const saveFileFilters = [
  { name: "GenBank", extensions: ["gb"] },
  { name: "FASTA", extensions: ["fasta"] },
  { name: "TeselaGen JSON", extensions: ["json"] },
  { name: "BED", extensions: ["bed"] }
];

export const alignmentFileFilters = [
  {
    name: "Sequence and Trace Files",
    extensions: ["ab1", "abi", "gb", "gbk", "json", "fasta", "fa", "fas", "fna"]
  }
];
