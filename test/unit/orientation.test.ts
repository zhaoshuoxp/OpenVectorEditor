// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AlignmentService } from "../../src/main/services/alignment-service";
import {
  REVERSE_COMPLEMENT_SUFFIX,
  matchesOppositeStrand,
  orientToReference,
  reverseComplement,
  reverseComplementChromatogram
} from "../../src/main/services/orientation";

const reference =
  "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTCAGTGGAGAGGGTGAAGGTGATGCAACATACGG";

describe("strand orientation", () => {
  it("reverse-complements with ambiguity codes and case kept", () => {
    expect(reverseComplement("ATGC")).toBe("GCAT");
    expect(reverseComplement("aacRYn")).toBe("nRYgtt");
    // RNA stays RNA.
    expect(reverseComplement("AUGCn")).toBe("nGCAU");
    expect(reverseComplement("augc")).toBe("gcau");
    expect(reverseComplement(reverseComplement(reference))).toBe(reference);
  });

  it("recognises a read from the opposite strand", () => {
    const reverseRead = reverseComplement(reference).slice(10, 100);
    expect(matchesOppositeStrand(reference, reverseRead)).toBe(true);
    expect(matchesOppositeStrand(reference, reference.slice(10, 100))).toBe(false);
  });

  it("leaves short, unrelated and protein sequences alone", () => {
    expect(matchesOppositeStrand(reference, "ACGTACGT")).toBe(false);
    expect(matchesOppositeStrand(reference, "TTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTT")).toBe(false);
    expect(matchesOppositeStrand("MSKGEELFTGVVPILVELDG", "MSKGEELFTGVVPILVELDG")).toBe(false);
    const forward = { id: "f", name: "forward", sequence: reference.slice(5, 80) };
    expect(orientToReference(reference, forward)).toBe(forward);
  });

  it("mirrors a chromatogram so it still matches the reversed base calls", () => {
    const mirrored = reverseComplementChromatogram({
      aTrace: [1, 2, 3, 4, 5, 6],
      tTrace: [10, 20, 30, 40, 50, 60],
      cTrace: [0, 0, 7, 0, 0, 0],
      gTrace: [0, 0, 0, 0, 9, 0],
      basePos: [0, 2, 4],
      baseCalls: ["A", "C", "G"],
      qualNums: [11, 22, 33]
    });
    expect(mirrored).toEqual({
      aTrace: [60, 50, 40, 30, 20, 10],
      tTrace: [6, 5, 4, 3, 2, 1],
      cTrace: [0, 9, 0, 0, 0, 0],
      gTrace: [0, 0, 0, 7, 0, 0],
      basePos: [1, 3, 5],
      baseCalls: ["C", "G", "T"],
      qualNums: [33, 22, 11]
    });
    // G was called at position 4 (gTrace peak 9); its complement C is now called at position 1.
    expect((mirrored.cTrace as number[])[1]).toBe(9);
  });

  it("aligns a reverse read on the right strand and says so", async () => {
    const service = new AlignmentService(path.resolve("dist/main/alignment-worker.cjs"));
    const sequences = [
      { id: "ref", name: "plasmid", sequence: reference },
      { id: "read", name: "reverse read", sequence: reverseComplement(reference).slice(10, 100) }
    ];
    const identity = (result: Awaited<ReturnType<AlignmentService["align"]>>): number => {
      const [first, second] = result.tracks.map((track) => track.alignmentData.sequence);
      let same = 0;
      let columns = 0;
      for (let index = 0; index < first!.length; index += 1) {
        if (first![index] === "-" || second![index] === "-") continue;
        columns += 1;
        if (first![index] === second![index]) same += 1;
      }
      return same / columns;
    };

    const oriented = await service.align({ mode: "pairwise", autoTrim: false, sequences });
    expect(oriented.tracks[1]?.sequenceData.name).toBe(`reverse read${REVERSE_COMPLEMENT_SUFFIX}`);
    expect(identity(oriented)).toBeGreaterThan(0.95);

    const asGiven = await service.align({ mode: "pairwise", autoTrim: false, autoOrient: false, sequences });
    expect(asGiven.tracks[1]?.sequenceData.name).toBe("reverse read");
    expect(identity(asGiven)).toBeLessThan(0.7);
    service.cancelAll();
  });
});
