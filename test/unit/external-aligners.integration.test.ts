// @vitest-environment node
// Runs the bundled aligners for real. Skipped unless bin/aligners/<platform>-<arch> has been
// prepared (npm run prepare-aligners && npm run build-clustalo), or OVE_ALIGNERS_DIR points elsewhere.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAFFT_STRATEGIES } from "@ove/contracts";
import { ExternalAligners, type ExternalAlignmentMethod } from "../../src/main/services/external-aligners";

const root = process.env.OVE_ALIGNERS_DIR ?? path.resolve("bin", "aligners", `${process.platform}-${process.arch}`);
const aligners = new ExternalAligners({ root, platform: process.platform });

// Lower-case and IUPAC letters on purpose: the result must keep each sequence's own letters.
const sequences = [
  "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTC",
  "ATGGCTAGCAAAGGAGAAGAACTCTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTC",
  "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTCAGT",
  "atggctagcaaaggagaagaacttttcactggagttgtcccaattcttgttgaattagatggtgatgttaatgggcacNNNttttctgtc"
];

function expectFaithful(aligned: string[], inputs = sequences): void {
  expect(aligned).toHaveLength(inputs.length);
  const width = aligned[0]!.length;
  aligned.forEach((row, index) => {
    expect(row).toHaveLength(width);
    expect(row.replace(/-/g, "")).toBe(inputs[index]);
  });
}

for (const method of ["mafft", "muscle", "clustalo"] as ExternalAlignmentMethod[]) {
  describe.skipIf(!aligners.isAvailable(method))(`bundled ${method}`, () => {
    it("aligns DNA and keeps every sequence and its order", async () => {
      expectFaithful(await aligners.align(method, sequences));
    }, 60_000);

    it("aligns a single pair", async () => {
      const pair = [sequences[0]!, sequences[2]!];
      expectFaithful(await aligners.align(method, pair), pair);
    }, 60_000);
  });
}

describe.skipIf(!aligners.isAvailable("mafft"))("bundled mafft strategies", () => {
  for (const strategy of MAFFT_STRATEGIES) {
    it(`runs ${strategy}`, async () => {
      expectFaithful(await aligners.align("mafft", sequences, { mafftStrategy: strategy }));
    }, 60_000);
  }
});

describe.skipIf(!aligners.isAvailable("clustalo"))("bundled clustalo iterations", () => {
  it("runs with refinement iterations", async () => {
    expectFaithful(await aligners.align("clustalo", sequences, { clustaloIterations: 2 }));
  }, 60_000);
});
