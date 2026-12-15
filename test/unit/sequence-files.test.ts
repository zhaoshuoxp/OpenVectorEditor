// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeSequenceText, readSequenceFile, readSequenceFiles } from "../../src/main/services/file-service";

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

  it("normalises byte-order marks and line endings", () => {
    expect(normalizeSequenceText("﻿a\r\nb\rc\n")).toBe("a\nb\nc\n");
  });
});
