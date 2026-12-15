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
    expect(biomsaInput(["ACGTRYAC", "acgu"])).toEqual({ type: "nucleic", sequences: ["ACGTNNAC", "ACGU"] });
    expect(biomsaInput(["MSKGEELF", "MSOUJBZX"])).toEqual({ type: "amino", sequences: ["MSKGEELF", "MSXXXXXX"] });
    // Only nucleotide codes, but hardly any plain bases: a peptide.
    expect(biomsaInput(["MASKVHRMASKVHR"]).type).toBe("amino");
    expect(restoreResidues("AC--GTNN", "acgtRy")).toBe("ac--gtRy");
    expect(() => restoreResidues("AC-G", "ACGT")).toThrow("changed the length");
  });

  it("aligns ambiguity codes and RNA with the built-in aligner", async () => {
    const service = new AlignmentService(path.resolve("dist/main/alignment-worker.cjs"));
    const reference = "ACGTTGCAAGCTTAGCGGATCCATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTT";
    const degenerate = `${reference.slice(0, 20)}BRYK${reference.slice(24, 50)}`;
    const rna = `${reference.slice(5, 30).replace(/T/g, "U")}N${reference.slice(31).replace(/T/g, "U")}`;
    const result = await service.align({
      mode: "reference",
      autoTrim: false,
      autoOrient: false,
      sequences: [
        { id: "ref", name: "ref", sequence: reference },
        { id: "deg", name: "degenerate", sequence: degenerate },
        { id: "rna", name: "rna", sequence: rna }
      ]
    });
    const rows = result.pairwiseTracks!.map((tracks) => tracks[1]!.alignmentData.sequence);
    expect(rows[0]!.replace(/-/g, "")).toBe(degenerate);
    expect(rows[1]!.replace(/-/g, "")).toBe(rna);
    // The ambiguity codes sit where the reference has CCAT, not pushed off to one end.
    expect(rows[0]!.indexOf("BRYK")).toBe(result.pairwiseTracks![0]![0]!.alignmentData.sequence.indexOf("CCAT"));
    service.cancelAll();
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
