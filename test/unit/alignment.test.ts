// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AlignmentService, biomsaInput, mottTrim, restoreResidues } from "../../src/main/services/alignment-service";

describe("local alignment", () => {
  it("uses Mott quality trimming bounds", () => {
    const quality = [2, 3, 30, 35, 35, 30, 3, 2];
    expect(mottTrim(quality)).toEqual({ start: 2, end: 5 });
  });

  it("aligns DNA in a worker and returns OVE tracks", async () => {
    const service = new AlignmentService(path.resolve("dist/main/alignment-worker.cjs"));
    const result = await service.align({
      mode: "multiple",
      autoTrim: false,
      sequences: [
        { id: "one", name: "one", sequence: "ACTGGGGAGGTGTA" },
        { id: "two", name: "two", sequence: "ACTGAGGTGTA" }
      ]
    });
    expect(result.tracks).toHaveLength(2);
    expect(result.tracks[0]?.alignmentData.sequence.length).toBe(result.tracks[1]?.alignmentData.sequence.length);
    service.cancelAll();
  });

  it("prepares sequences for BioMSA and puts the real letters back", () => {
    // RNA is scored as DNA; restoreResidues() brings the U back.
    expect(biomsaInput(["ACGTRYAC", "acgu"])).toEqual({ type: "nucleic", sequences: ["ACGTNNAC", "ACGT"] });
    expect(biomsaInput(["MSKGEELF", "MSOUJBZX"])).toEqual({ type: "amino", sequences: ["MSKGEELF", "MSXXXXXX"] });
    // Only nucleotide codes, but hardly any plain bases: a peptide.
    expect(biomsaInput(["MASKVHRMASKVHR"]).type).toBe("amino");
    expect(restoreResidues("AC--GTNN", "acgtRy")).toBe("ac--gtRy");
    expect(() => restoreResidues("AC-G", "ACGT")).toThrow("changed the length");
  });

  /** Columns where both rows hold the same base, reading U as T. */
  function matchingColumns(first: string, second: string): number {
    const dna = (row: string): string => row.toUpperCase().replace(/U/g, "T");
    return Array.from(dna(first)).filter((base, index) => base !== "-" && base === dna(second)[index]).length;
  }

  async function alignToReference(sequences: string[]): Promise<Array<[string, string]>> {
    const service = new AlignmentService(path.resolve("dist/main/alignment-worker.cjs"));
    const result = await service.align({
      mode: "reference",
      autoTrim: false,
      autoOrient: false,
      sequences: sequences.map((sequence, index) => ({ id: `s${index}`, name: `s${index}`, sequence }))
    });
    return result.pairwiseTracks!.map((tracks) =>
      [tracks[0]!.alignmentData.sequence, tracks[1]!.alignmentData.sequence]
    );
  }

  const reference = "ACGTTGCAAGCTTAGCGGATCCATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTT";
  const asRna = (sequence: string): string => sequence.replace(/T/g, "U");

  it("aligns ambiguity codes and RNA with the built-in aligner", async () => {
    const degenerate = `${reference.slice(0, 20)}BRYK${reference.slice(24, 50)}`;
    const rna = `${asRna(reference.slice(5, 30))}N${asRna(reference.slice(31))}`;
    const mixed = `${asRna(reference.slice(0, 28))}${reference.slice(28)}`;
    const [degenerateRows, rnaRows, mixedRows] = await alignToReference([reference, degenerate, rna, mixed]);
    expect(degenerateRows![1].replace(/-/g, "")).toBe(degenerate);
    // The ambiguity codes sit where the reference has CCAT, not pushed off to one end.
    expect(degenerateRows![1].indexOf("BRYK")).toBe(degenerateRows![0].indexOf("CCAT"));
    // The RNA keeps its letters and every base but the N lines up with the reference.
    expect(rnaRows![1].replace(/-/g, "")).toBe(rna);
    expect(matchingColumns(rnaRows![0], rnaRows![1])).toBe(rna.length - 1);
    expect(mixedRows![1].replace(/-/g, "")).toBe(mixed);
    expect(matchingColumns(mixedRows![0], mixedRows![1])).toBe(mixed.length);
  });

  it("aligns RNA to RNA when either holds N or another ambiguity code", async () => {
    const rnaReference = `${asRna(reference.slice(0, 12))}R${asRna(reference.slice(13))}`;
    const read = `${asRna(reference.slice(4, 40))}N${asRna(reference.slice(41))}`;
    const [rows] = await alignToReference([rnaReference, read]);
    expect(rows![0].replace(/-/g, "")).toBe(rnaReference);
    expect(rows![1].replace(/-/g, "")).toBe(read);
    // Neither the R in the reference nor the N in the read counts as a match.
    expect(matchingColumns(rows![0], rows![1])).toBe(read.length - 2);
  });

  it("treats a degenerate primer next to its template as DNA", async () => {
    const primer = "TCNCARTTYTTRTTRAAYTW";
    const site = "TCACAATTCTTATTAAACTA";
    const template = `${reference}${site}${reference.split("").reverse().join("")}`;
    expect(biomsaInput([template, primer])).toEqual({
      type: "nucleic",
      sequences: [template, "TCNCANTTNTTNTTNAANTN"]
    });
    // A peptide spelled with nucleotide codes is still a protein.
    expect(biomsaInput(["MASKVHRGVVG", "MASKVHRGVVG"]).type).toBe("amino");
    const [rows] = await alignToReference([template, primer]);
    expect(rows![1].replace(/-/g, "")).toBe(primer);
  });

  it("says so when an alignment is cancelled", async () => {
    const service = new AlignmentService(path.resolve("dist/main/alignment-worker.cjs"));
    const long = "ACGTTGCAAGCTTAGC".repeat(400);
    const running = service.align({
      mode: "multiple",
      autoTrim: false,
      autoOrient: false,
      sequences: [
        { id: "one", name: "one", sequence: long },
        { id: "two", name: "two", sequence: long.slice(7) },
        { id: "three", name: "three", sequence: long.slice(13) }
      ]
    });
    service.cancelAll();
    await expect(running).rejects.toThrow("The alignment was cancelled.");
  });
});
