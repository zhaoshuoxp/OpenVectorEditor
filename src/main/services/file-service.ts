import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { restoreFastaMetadata } from "@ove/editor-engine/sequence";
import type { SequenceDocument } from "@ove/contracts";

const fastaExtensions = new Set([".fa", ".fas", ".fasta", ".fna", ".ffn", ".faa"]);
/** Formats that hold a whole document; every other file is opened as a copy (see canSaveInPlace). */
const writableExtensions = new Set([".gb", ".gbk", ".gp", ".json", ...fastaExtensions]);
/** Written on request, but they list annotations only: an export, never the file a window saves to. */
const annotationOnlyExtensions = new Set([".bed"]);

async function parserModule() {
  return import("@teselagen/bio-parsers");
}

/**
 * The path a file is known by everywhere (open windows, history, recent folders): absolute,
 * with symbolic links resolved. A file that does not exist yet (the target of Save As) still
 * resolves its folder, so a document saved into a linked folder and later reopened through
 * that link is recognised as the same file.
 */
export async function canonicalPath(filePath: string): Promise<string> {
  const absolute = path.resolve(filePath);
  try {
    return await fs.realpath(absolute);
  } catch {
    try {
      return path.join(await fs.realpath(path.dirname(absolute)), path.basename(absolute));
    } catch {
      return absolute;
    }
  }
}

/**
 * A file named on the command line. Linux desktop entries launch with %U, so file managers
 * pass file:// URIs ("file:///home/u/My%20Plasmid.gb") rather than paths.
 */
export function launchArgumentPath(argument: string): string | undefined {
  if (!/^file:/i.test(argument)) return argument;
  try {
    return fileURLToPath(argument);
  } catch {
    return undefined;
  }
}

/** Sequence files named on a command line, skipping the executable (and the app folder in development). */
export function findLaunchFiles(commandLine: string[], development: boolean): string[] {
  const candidates = commandLine.slice(development ? 2 : 1);
  return [...new Set(candidates.flatMap((candidate) => {
    if (!candidate || candidate.startsWith("-") || candidate === ".") return [];
    const filePath = launchArgumentPath(candidate);
    return filePath && path.extname(filePath).length > 0 ? [filePath] : [];
  }))];
}

/** Formats bio-parsers reads as raw bytes rather than text. */
const binaryExtensions = new Set([".dna", ".prot", ".ab1", ".geneious"]);
/** Other spellings of an extension bio-parsers knows under a single name. */
const extensionAliases: Record<string, string> = { ".abi": ".ab1" };

/**
 * The file name as bio-parsers should see it. It picks a parser by matching the extension
 * case-sensitively and only knows ".ab1", so "READ.AB1", "Plasmid.DNA" and "read.abi" were
 * sent to the text parsers and failed to open.
 */
export function parserFileName(fileName: string): string {
  const extension = path.extname(fileName);
  const lower = extension.toLowerCase();
  return `${fileName.slice(0, fileName.length - extension.length)}${extensionAliases[lower] ?? lower}`;
}

/**
 * True when FASTA text holds amino acids: E, F, L, P, Q, J, O and Z are not nucleotide codes.
 * Parsed as DNA, bio-parsers silently deletes those letters and keeps the rest. "I" also stands
 * for inosine in nucleotide sequences, so it counts only in a record that is not mostly bases.
 * Header lines may be indented.
 */
export function looksLikeProteinFasta(text: string): boolean {
  // Text before the first header counts as a record: a FASTA file may hold a bare sequence.
  return text.split(/^[ \t]*>/m).some((record, index) => {
    const lines = record.split("\n").slice(index === 0 ? 0 : 1);
    const letters = lines.filter((line) => !line.trim().startsWith(";")).join("").replace(/[^a-z]/gi, "");
    if (/[EFLPQJOZ]/i.test(letters)) return true;
    return /I/i.test(letters) && letters.replace(/[^ACGTUN]/gi, "").length / letters.length <= 0.7;
  });
}

/**
 * A FASTA file is read with one alphabet. When it holds proteins, records that look like DNA
 * or RNA are read as proteins too; this says so, because their letters then mean amino acids.
 */
export function mixedFastaWarning(text: string): string | undefined {
  const records = text.split(/^[ \t]*>/m).slice(1).map((record) =>
    record.split("\n").slice(1).filter((line) => !line.trim().startsWith(";")).join("").replace(/[^a-z]/gi, "")
  ).filter(Boolean);
  const nucleotide = records.filter((sequence) =>
    /^[ACGTUNRYSWKMBDHV]+$/i.test(sequence) && sequence.replace(/[^ACGTUN]/gi, "").length / sequence.length > 0.7
  ).length;
  if (!nucleotide || nucleotide === records.length) return undefined;
  return `${nucleotide} of the ${records.length} sequences in this file look like DNA or RNA, but the file also ` +
    "holds protein sequences, so all of them were opened as proteins. Put them in separate files to open them as DNA.";
}

/**
 * Whether Save may write straight back to this file. SnapGene, AB1, GFF and other formats can
 * only be read, so writing GenBank text over them would destroy the original.
 */
export function canSaveInPlace(filePath: string): boolean {
  return writableExtensions.has(path.extname(filePath).toLowerCase());
}

export function isAnnotationOnlyFormat(filePath: string): boolean {
  return annotationOnlyExtensions.has(path.extname(filePath).toLowerCase());
}

/**
 * The path Save As really writes. A name typed without an extension, or with one that is only
 * readable ("plasmid.dna", "notes.txt"), would otherwise receive GenBank text under that name,
 * which the app itself could not open again.
 */
export function writableSavePath(filePath: string): string {
  return canSaveInPlace(filePath) || isAnnotationOnlyFormat(filePath) ? filePath : `${filePath}.gb`;
}

/** A sequence name as a file name: without path separators and characters Windows rejects. */
export function fileNameForSequence(name: string | undefined): string {
  const cleaned = (name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/^[\s.]+|[\s.]+$/g, "");
  return cleaned || "Untitled Sequence";
}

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

export interface ParsedSequenceFile {
  documents: SequenceDocument[];
  /** Parser notes about a file that still opened, such as characters it removed. */
  warnings: string[];
}

export async function parseSequenceFile(filePath: string): Promise<ParsedSequenceFile> {
  const resolvedPath = await canonicalPath(filePath);
  const data = await fs.readFile(resolvedPath);
  const fileName = path.basename(resolvedPath);
  const parserName = parserFileName(fileName);
  const extension = path.extname(parserName);

  if (extension === ".json") {
    const documents = parseJsonDocuments(data);
    if (documents?.length === 0) throw new Error(`No sequence could be parsed from ${fileName}: empty document list.`);
    if (documents) return { documents, warnings: [] };
  }

  const { anyToJson } = await parserModule();
  const binary = binaryExtensions.has(extension);
  const text = binary ? "" : normalizeSequenceText(data.toString("utf8"));
  const isProtein = !binary && fastaExtensions.has(extension) && looksLikeProteinFasta(text);
  const results = await anyToJson(binary ? binaryParserInput(data) : text, {
    fileName: parserName,
    ...(isProtein ? { isProtein: true } : {})
  });
  const parsed = results.filter((result) => result.success !== false && result.parsedSequence);
  if (!parsed.length) {
    const reason = results.flatMap((result) => result.messages ?? []).find(Boolean);
    throw new Error(`No sequence could be parsed from ${fileName}${reason ? `: ${reason}` : "."}`);
  }
  const documents = parsed.map((result) => result.parsedSequence!);
  if (fastaExtensions.has(extension)) documents.forEach(restoreFastaMetadata);
  const mixed = isProtein ? mixedFastaWarning(text) : undefined;
  return {
    documents,
    warnings: [
      ...new Set(parsed.flatMap((result) => result.messages ?? []).filter(isWarning)),
      ...(mixed ? [mixed] : [])
    ]
  };
}

/** bio-parsers also reports routine notes; only the ones that changed the data are shown. */
function isWarning(message: unknown): message is string {
  return typeof message === "string" && /invalid|removed|unable|error|warning|truncat|ignor/i.test(message);
}

export async function readSequenceFile(filePath: string): Promise<SequenceDocument> {
  return (await parseSequenceFile(filePath)).documents[0]!;
}

export async function readSequenceFiles(filePath: string): Promise<SequenceDocument[]> {
  return (await parseSequenceFile(filePath)).documents;
}

export async function formatSequenceDocument(
  document: SequenceDocument,
  filePath: string
): Promise<string> {
  const extension = path.extname(filePath).toLowerCase();
  if (!compatibleExtension(extension, document.isProtein === true)) {
    throw new Error(`The ${extension} extension does not match this sequence type. Choose .gb, .fasta or .json.`);
  }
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

  // A save replaces the file, so the replacement takes over the original's group and
  // permissions: a group-writable file in a shared folder must stay writable for that group
  // after someone saves it, also on Linux, where a new file gets the saver's own group.
  const existing = await fs.stat(resolvedPath).then(
    (stats) => ({ mode: stats.mode & 0o7777, gid: stats.gid }),
    () => undefined
  );

  try {
    await fs.writeFile(temporaryPath, contents, "utf8");
    if (existing && process.platform !== "win32") {
      // Group first: changing it can clear set-id bits that chmod then puts back.
      const created = await fs.stat(temporaryPath);
      if (created.gid !== existing.gid) await fs.chown(temporaryPath, -1, existing.gid).catch(() => undefined);
      await fs.chmod(temporaryPath, existing.mode).catch(() => undefined);
    }
    // If the filesystem refuses replacement, leave the original intact and report the error.
    await fs.rename(temporaryPath, resolvedPath);
  } finally {
    // Gone after a successful rename; otherwise never left behind next to the user's file.
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

/** Features, parts and primers a sequence-only format (FASTA) cannot store. */
export function countAnnotations(document: SequenceDocument): number {
  return (["features", "parts", "primers"] as const).reduce((total, kind) => {
    const annotations: unknown = document[kind];
    if (Array.isArray(annotations)) return total + annotations.length;
    return annotations && typeof annotations === "object" ? total + Object.keys(annotations).length : total;
  }, 0);
}

export function isSequenceOnlyFormat(filePath: string): boolean {
  return fastaExtensions.has(path.extname(filePath).toLowerCase());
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
      "gff3",
      "faa",
      "prot",
      "ab1",
      "abi"
    ]
  }
];

function compatibleExtension(extension: string, protein: boolean): boolean {
  return protein ? extension !== ".fna" && extension !== ".ffn" : extension !== ".gp" && extension !== ".faa";
}

const saveFormats = [
  { name: "GenBank", extensions: ["gb", "gbk", "gp"] },
  { name: "FASTA", extensions: ["fasta", "fa", "fas", "fna", "ffn", "faa"] },
  { name: "TeselaGen JSON", extensions: ["json"] },
  { name: "BED (annotations only)", extensions: ["bed"] }
];

export function saveFileFilters(protein: boolean) {
  return saveFormats.map(({ name, extensions }) => ({
    name,
    extensions: extensions.filter((ext) => compatibleExtension(`.${ext}`, protein))
  }));
}

export const alignmentFileFilters = [
  {
    name: "Sequence and Trace Files",
    extensions: ["ab1", "abi", "gb", "gbk", "json", "fasta", "fa", "fas", "fna"]
  }
];
