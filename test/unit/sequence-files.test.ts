// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canSaveInPlace,
  countAnnotations,
  fileNameForSequence,
  formatSequenceDocument,
  saveFileFilters,
  isAnnotationOnlyFormat,
  looksLikeProteinFasta,
  mixedFastaWarning,
  normalizeSequenceText,
  parseSequenceFile,
  parserFileName,
  readSequenceFile,
  readSequenceFiles,
  writableSavePath
} from "../../src/main/services/file-service";

const directories: string[] = [];
async function writeFixture(name: string, contents: string | Buffer): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-sequence-files-"));
  directories.push(directory);
  const filePath = path.join(directory, name);
  await fs.writeFile(filePath, contents);
  return filePath;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

/** A minimal SnapGene file: the "SnapGene" cookie packet followed by a circular DNA packet. */
function snapGeneFile(sequence: string): Buffer {
  const cookie = Buffer.alloc(1 + 4 + 14);
  cookie.writeUInt8(0x09, 0);
  cookie.writeUInt32BE(14, 1);
  cookie.write("SnapGene", 5, "ascii");
  cookie.writeUInt16BE(1, 13); // DNA
  cookie.writeUInt16BE(15, 15); // export version
  cookie.writeUInt16BE(20, 17); // import version
  const dna = Buffer.alloc(1 + 4 + 1 + sequence.length);
  dna.writeUInt8(0x00, 0);
  dna.writeUInt32BE(1 + sequence.length, 1);
  dna.writeUInt8(0x01, 5); // circular
  dna.write(sequence, 6, "ascii");
  return Buffer.concat([cookie, dna]);
}

/** A minimal ABIF (AB1) chromatogram with base calls, peak positions, qualities and four traces. */
function ab1File(baseCalls: string): Buffer {
  const traceLength = baseCalls.length * 10;
  const entries: Array<{ name: string; number: number; data: Buffer }> = [];
  const shorts = (values: number[]) => {
    const data = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => data.writeInt16BE(value, index * 2));
    return data;
  };
  for (const number of [9, 10, 11, 12]) {
    entries.push({ name: "DATA", number, data: shorts(Array.from({ length: traceLength }, (_, index) => (index * number) % 300)) });
  }
  entries.push({ name: "PLOC", number: 2, data: shorts(Array.from(baseCalls, (_, index) => index * 10 + 5)) });
  entries.push({ name: "PBAS", number: 2, data: Buffer.from(baseCalls, "ascii") });
  entries.push({ name: "PCON", number: 2, data: Buffer.from(Array.from(baseCalls, (_, index) => 20 + (index % 30))) });

  const header = Buffer.alloc(128);
  header.write("ABIF", 0, "ascii");
  header.writeUInt16BE(101, 4);
  let offset = header.length;
  const payloads = entries.map((entry) => {
    const at = offset;
    offset += entry.data.length;
    return at;
  });
  const directoryOffset = offset;
  const directory = Buffer.alloc(entries.length * 28);
  entries.forEach((entry, index) => {
    const base = index * 28;
    directory.write(entry.name, base, "ascii");
    directory.writeInt32BE(entry.number, base + 4);
    directory.writeInt32BE(entry.data.length, base + 12);
    directory.writeInt32BE(entry.data.length, base + 16);
    directory.writeInt32BE(payloads[index]!, base + 20);
  });
  header.writeInt32BE(entries.length, 18);
  header.writeInt32BE(directoryOffset, 26);
  return Buffer.concat([header, ...entries.map((entry) => entry.data), directory]);
}

describe("sequence file parsing", () => {
  it("opens SnapGene .dna files", async () => {
    const document = await readSequenceFile(await writeFixture("plasmid.dna", snapGeneFile("ATGCATGCAAGGTTCC")));
    expect(document.sequence?.toUpperCase()).toBe("ATGCATGCAAGGTTCC");
    expect(document.circular).toBe(true);
  });

  it("opens AB1 chromatograms with their traces", async () => {
    const [document] = await readSequenceFiles(await writeFixture("read.ab1", ab1File("ACGTTGCAACGT")));
    expect(document?.sequence?.toUpperCase()).toBe("ACGTTGCAACGT");
    expect(document?.chromatogramData).toBeTruthy();
  });

  it("reads FASTA and GenBank saved with classic Mac line endings", async () => {
    const fasta = await readSequenceFile(await writeFixture("old-mac.fasta", ">pTest a plasmid\rATGCATGCAT\rGGCCTTAA\r"));
    expect(fasta.name).toBe("pTest a plasmid");
    expect(fasta.sequence?.toUpperCase()).toBe("ATGCATGCATGGCCTTAA");

    const genbank = await fs.readFile(path.resolve("pA11990.gb"), "utf8");
    const reference = await readSequenceFile(path.resolve("pA11990.gb"));
    for (const [name, text] of [["cr.gb", genbank.replace(/\n/g, "\r")], ["crlf.gb", genbank.replace(/\n/g, "\r\n")], ["bom.gb", `﻿${genbank}`]]) {
      const document = await readSequenceFile(await writeFixture(name!, text!));
      expect(document.name).toBe(reference.name);
      expect(document.sequence).toBe(reference.sequence);
      expect(document.features?.length).toBe(reference.features?.length);
    }
  });

  it("reports why a file could not be parsed", async () => {
    await expect(readSequenceFile(await writeFixture("broken.dna", Buffer.from("not a snapgene file"))))
      .rejects.toThrow(/No sequence could be parsed from broken\.dna/);
  });

  it("opens binary files whatever the case or spelling of their extension", async () => {
    const snapGene = await readSequenceFile(await writeFixture("PLASMID.DNA", snapGeneFile("ATGCATGCAAGGTTCC")));
    expect(snapGene.sequence?.toUpperCase()).toBe("ATGCATGCAAGGTTCC");
    for (const name of ["READ.AB1", "read.abi"]) {
      const trace = await readSequenceFile(await writeFixture(name, ab1File("ACGTTGCAACGT")));
      expect(trace.sequence?.toUpperCase()).toBe("ACGTTGCAACGT");
      expect(trace.chromatogramData).toBeTruthy();
    }
    expect(parserFileName("My.Read.ABI")).toBe("My.Read.ab1");
    expect(parserFileName("pUC19.GB")).toBe("pUC19.gb");
  });

  it("reads a protein FASTA as a protein instead of deleting its amino acids", async () => {
    const protein = "MSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTT";
    const { documents, warnings } = await parseSequenceFile(await writeFixture("gfp.fasta", `>gfp\n${protein}\n`));
    expect(documents[0]?.isProtein).toBe(true);
    expect(String(documents[0]?.proteinSequence).toUpperCase()).toBe(protein);
    expect(warnings).toEqual([]);
    expect(looksLikeProteinFasta(">leq\nACGTNRYKM\n")).toBe(false);
    // An indented header is still a header, and I is inosine in a nucleotide sequence.
    expect(looksLikeProteinFasta("  >example sequence FLEQ\nACGTACGT\n")).toBe(false);
    expect(looksLikeProteinFasta(">probe\nACGTIACGT\n")).toBe(false);
    expect(looksLikeProteinFasta(">probe\nACGTACGTACGT\nACI\n")).toBe(false);
    expect(looksLikeProteinFasta(">pep\nMKKLI\n")).toBe(true);
    // No E, F, L, P or Q here, but too few plain bases for the I to be inosine.
    expect(looksLikeProteinFasta(">pep\nMASKVHRGIVG\n")).toBe(true);
    expect(looksLikeProteinFasta("MSKGEELFTG\n")).toBe(true);
  });

  it("says when DNA records were opened as proteins because the file also holds proteins", async () => {
    const mixed = ">pep\nMSKGEELFTGVVPILVELDG\n>dna one\nATGGCTAGCAAAGGAGAAGAACTT\n>dna two\nacgtnnacgtacgt\n";
    const { documents, warnings } = await parseSequenceFile(await writeFixture("mixed.fasta", mixed));
    expect(documents).toHaveLength(3);
    expect(documents.every(({ isProtein }) => isProtein === true)).toBe(true);
    expect(warnings).toEqual([expect.stringMatching(/^2 of the 3 sequences in this file look like DNA or RNA/)]);
    // Nothing to say about files of one kind, or about a peptide that happens to use nucleotide codes.
    expect(mixedFastaWarning(">a\nMSKGEELF\n>b\nMKKLLPQE\n")).toBeUndefined();
    expect(mixedFastaWarning(">a\nACGTACGT\n>b\nACGTNNRY\n")).toBeUndefined();
    expect(mixedFastaWarning(">a\nMSKGEELF\n>b\nMASKVHRMASKVHR\n")).toBeUndefined();
    expect((await parseSequenceFile(await writeFixture("p.fasta", ">p\nMSKGEELFTG\n"))).warnings).toEqual([]);
  });

  it("reports what the parser removed from a file that still opened", async () => {
    const { documents, warnings } = await parseSequenceFile(await writeFixture("odd.fasta", ">odd\nACGT-ACGT**ACGT\n"));
    expect(documents[0]?.sequence?.toUpperCase()).toBe("ACGTACGTACGT");
    expect(warnings.join(" ")).toMatch(/Invalid character\(s\) detected and removed/);
    expect((await parseSequenceFile(path.resolve("pA11990.gb"))).warnings).toEqual([]);
  });

  it("returns every record of a multi-sequence file", async () => {
    const { documents } = await parseSequenceFile(await writeFixture("three.fasta", ">a\nACGTACGT\n>b\nTTGGCCAA\n>c\nGGGGCCCC\n"));
    expect(documents.map(({ name }) => name)).toEqual(["a", "b", "c"]);
  });

  it("rejects an empty JSON list before opening an editor", async () => {
    await expect(parseSequenceFile(await writeFixture("empty.json", "[]"))).rejects.toThrow(/empty document list/);
  });

  it.each(["gp", "faa"])("prevents a DNA document being saved as .%s", async (ext) => {
    expect(saveFileFilters(false).flatMap((item) => item.extensions)).not.toContain(ext);
    expect(saveFileFilters(true).flatMap((item) => item.extensions)).toContain(ext);
    await expect(formatSequenceDocument({ sequence: "ACGT" }, `test.${ext.toUpperCase()}`))
      .rejects.toThrow(/does not match/);
    const protein = { isProtein: true, proteinSequence: "MKLQ", sequence: "MKLQ", name: "pep" };
    const file = await writeFixture(`pep.${ext}`, await formatSequenceDocument(protein, `pep.${ext}`));
    expect(await readSequenceFile(file)).toMatchObject({ isProtein: true, proteinSequence: "MKLQ" });
  });

  it.each([true, false])("keeps FASTA headers stable through repeated saves (circular=%s)", async (circular) => {
    const doc = { name: "sample", sequence: "ACGTACGT", description: "description|detail", circular };
    const formatted = await formatSequenceDocument(doc, "sample.fa");
    const file = await writeFixture("sample.fa", formatted);
    for (let i = 0; i < 3; i += 1) {
      const reopened = await readSequenceFile(file);
      expect(reopened).toMatchObject(doc);
      const saved = await formatSequenceDocument(reopened, file);
      expect(saved).toBe(formatted);
      await fs.writeFile(file, saved);
    }
  });

  it("restores each FASTA record separately without stripping unrelated descriptions", async () => {
    const file = await writeFixture("multi.fa", ">a||4|circular\nACGT\n>b||8|linear\nACGTACGT\n>c|id|linear\nACGT\n");
    const [a, b, c] = await readSequenceFiles(file);
    expect(a?.circular).toBe(true);
    expect(a?.description).toBeUndefined();
    expect(b?.circular).toBe(false);
    expect(c?.description).toBe("id|linear");
  });

  it("only saves in place to formats it can write", () => {
    for (const name of ["a.gb", "a.GBK", "a.gp", "a.json", "a.fasta", "a.fa", "a.faa"]) expect(canSaveInPlace(name)).toBe(true);
    for (const name of ["a.dna", "a.prot", "a.ab1", "a.gff3", "a.geneious", "a.txt", "a", "a.bed"]) expect(canSaveInPlace(name)).toBe(false);
  });

  it("gives Save As a GenBank name when the typed one cannot be written", () => {
    expect(writableSavePath("/x/plasmid.dna")).toBe("/x/plasmid.dna.gb");
    expect(writableSavePath("/x/plasmid")).toBe("/x/plasmid.gb");
    expect(writableSavePath("/x/notes.txt")).toBe("/x/notes.txt.gb");
    for (const name of ["/x/a.gb", "/x/a.GBK", "/x/a.fasta", "/x/a.json", "/x/a.bed"]) expect(writableSavePath(name)).toBe(name);
  });

  it("treats BED as an export that never becomes the window's file", () => {
    expect(isAnnotationOnlyFormat("regions.BED")).toBe(true);
    expect(isAnnotationOnlyFormat("regions.gb")).toBe(false);
  });

  it("turns a sequence name into a file name the save dialog accepts", () => {
    expect(fileNameForSequence("pET28a(+) / GFP: v2?")).toBe("pET28a(+) _ GFP_ v2_");
    expect(fileNameForSequence("a\\b|c")).toBe("a_b_c");
    expect(fileNameForSequence("  ..  ")).toBe("Untitled Sequence");
    expect(fileNameForSequence(undefined)).toBe("Untitled Sequence");
    expect(fileNameForSequence("pUC19")).toBe("pUC19");
  });

  it("counts annotations stored as arrays or as objects keyed by id", () => {
    expect(countAnnotations({ features: [{ id: "a", start: 0, end: 1 }], parts: [] })).toBe(1);
    expect(countAnnotations({
      features: { a: { id: "a", start: 0, end: 1 }, b: { id: "b", start: 2, end: 3 } },
      primers: { c: { id: "c", start: 0, end: 1 } }
    } as never)).toBe(3);
    expect(countAnnotations({ sequence: "ACGT" })).toBe(0);
  });

  it("normalises byte-order marks and line endings", () => {
    expect(normalizeSequenceText("﻿a\r\nb\rc\n")).toBe("a\nb\nc\n");
  });
});
