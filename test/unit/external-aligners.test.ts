// @vitest-environment node
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { alignmentRequestSchema } from "@ove/contracts";
import { alignmentTypeLabel } from "@ove/editor-engine/panels";
import { AlignmentService } from "../../src/main/services/alignment-service";
import {
  ExternalAligners,
  buildAlignerCommand,
  buildEnvironment,
  parseAlignedFasta,
  toFasta
} from "../../src/main/services/external-aligners";

const unixPaths = { root: "/opt/ove/bin/aligners/darwin-arm64", platform: "darwin" as const };
const windowsPaths = { root: "C:\\OVE\\resources\\bin\\aligners\\win32-x64", platform: "win32" as const };

describe("aligner commands", () => {
  it("runs the MAFFT driver through bash with the chosen strategy", () => {
    const command = buildAlignerCommand("mafft", unixPaths, "/tmp/work", { mafftStrategy: "linsi" });
    expect(command.command).toBe("/bin/bash");
    expect(command.args).toEqual([
      path.join(unixPaths.root, "mafft", "bin", "mafft"),
      "--quiet", "--inputorder", "--preservecase",
      "--localpair", "--maxiterate", "1000",
      path.join("/tmp/work", "input.fasta")
    ]);
    expect(command.env.MAFFT_BINARIES).toBe(path.join(unixPaths.root, "mafft", "libexec"));
    expect(command.outputFile).toBeUndefined();
  });

  it("starts MAFFT on Windows the way its own mafft.bat does", () => {
    const command = buildAlignerCommand("mafft", windowsPaths, "C:\\Temp\\work");
    expect(command.command).toBe(path.join(windowsPaths.root, "mafft", "usr", "bin", "bash.exe"));
    expect(command.args[0]).toBe("/usr/bin/mafft");
    expect(command.args).toContain("--auto");
    // Relative to the work folder it runs in, so no temp path goes through Windows' argv.
    expect(command.args.at(-1)).toBe("input.fasta");
    expect(command.env.MAFFT_BINARIES).toBe("/usr/lib/mafft");
    expect(command.pathPrefix).toBe("/usr/bin/:");
  });

  it("asks MUSCLE and Clustal Omega for FASTA files", () => {
    const muscle = buildAlignerCommand("muscle", windowsPaths, "C:\\Temp\\work");
    expect(path.basename(muscle.command)).toBe("muscle.exe");
    expect(muscle.args.slice(0, 1).concat(muscle.args.slice(2, 3))).toEqual(["-align", "-output"]);
    expect(muscle.outputFile).toBe(path.join("C:\\Temp\\work", "output.fasta"));
    // Relative names: the aligner runs in the work folder, and absolute temp paths may not
    // survive Windows' ANSI argv conversion.
    expect(muscle.args).toEqual(["-align", "input.fasta", "-output", "output.fasta"]);

    const clustalo = buildAlignerCommand("clustalo", unixPaths, "/tmp/work", { clustaloIterations: 2 });
    expect(clustalo.command).toBe(path.join(unixPaths.root, "clustalo", "clustalo"));
    expect(clustalo.args).toEqual(expect.arrayContaining(["--outfmt=fa", "--output-order=input-order", "--iter=2"]));
    expect(buildAlignerCommand("clustalo", unixPaths, "/tmp/work").args.some((arg) => arg.startsWith("--iter"))).toBe(false);
  });

  it("merges PATH case-insensitively on Windows", () => {
    const environment = buildEnvironment(
      { Path: "C:\\Windows", Tmp: "C:\\Temp" },
      { env: { TMP: "D:\\work" }, pathPrefix: "/usr/bin/:" },
      "win32"
    );
    expect(environment).toEqual({ Path: "/usr/bin/:C:\\Windows", TMP: "D:\\work" });
  });
});

describe("aligned FASTA parsing", () => {
  const inputs = ["ACGTACGT", "ACGACGT", "ACGTAGT"];

  it("writes neutral ids and restores input order", () => {
    expect(toFasta(["AC", "GT"])).toBe(">s0\nAC\n>s1\nGT\n");
    const output = ">s2\nACGTA-GT\n>s0 extra words\nACGT\nACGT\n>s1\nACG.ACGT\n";
    expect(parseAlignedFasta(output, inputs)).toEqual(["ACGTACGT", "ACG-ACGT", "ACGTA-GT"]);
  });

  it("keeps the original letters and takes only the gaps from the aligner", () => {
    expect(parseAlignedFasta(">s0\nACGTN\n>s1\nAC-GT\n", ["acgtn", "acgu"])).toEqual(["acgtn", "ac-gu"]);
  });

  it("rejects output that lost a sequence or changed one", () => {
    expect(() => parseAlignedFasta(">s0\nACGTACGT\n>s1\nACG-ACGT\n", inputs)).toThrow(/missing sequence 3/);
    expect(() => parseAlignedFasta(">s0\nACGTACGT\n>s1\nACG-ACG\n>s2\nACGTA-GT\n", inputs)).toThrow(/length of sequence 2/);
    expect(() => parseAlignedFasta(">s0\nACGTACGT\n>s1\nACG-ACGT-\n>s2\nACGTA-GT\n", inputs)).toThrow(/different lengths/);
  });
});

describe("alignment methods", () => {
  it("reports programs that are not bundled as unavailable", async () => {
    const aligners = new ExternalAligners({ root: path.join(os.tmpdir(), "ove-no-aligners"), platform: process.platform });
    expect(aligners.list().map(({ method, available }) => [method, available])).toEqual([
      ["mafft", false],
      ["muscle", false],
      ["clustalo", false]
    ]);
    await expect(aligners.align("muscle", ["ACGT", "ACGA"])).rejects.toThrow(/not included in this build/);
  });

  it("sends external methods to the bundled aligner, one group per pairwise comparison", async () => {
    const align = vi.fn(async (_method: string, sequences: string[]) => sequences);
    const service = new AlignmentService(undefined, { list: () => [], align, cancelAll: vi.fn() } as unknown as ExternalAligners);
    const result = await service.align({
      mode: "pairwise",
      autoTrim: false,
      method: "mafft",
      options: { mafftStrategy: "ginsi" },
      sequences: [
        { id: "ref", name: "ref", sequence: "ACGT" },
        { id: "a", name: "a", sequence: "ACGT" },
        { id: "b", name: "b", sequence: "ACGT" }
      ]
    });
    expect(result.method).toBe("mafft");
    expect(align).toHaveBeenCalledTimes(2);
    expect(align).toHaveBeenCalledWith("mafft", ["ACGT", "ACGT"], { mafftStrategy: "ginsi" });
  });

  it("validates the method and its options at the IPC boundary", () => {
    const sequences = [{ id: "a", name: "a", sequence: "ACGT" }, { id: "b", name: "b", sequence: "ACGA" }];
    const base = { mode: "multiple", autoTrim: false, sequences };
    expect(alignmentRequestSchema.safeParse({ ...base, method: "clustalo", options: { clustaloIterations: 3 } }).success).toBe(true);
    expect(alignmentRequestSchema.safeParse({ ...base, method: "tcoffee" }).success).toBe(false);
    expect(alignmentRequestSchema.safeParse({ ...base, method: "mafft", options: { mafftStrategy: "fast" } }).success).toBe(false);
    expect(alignmentRequestSchema.safeParse({ ...base, options: { clustaloIterations: 9 } }).success).toBe(false);
  });

  it("names the method in the alignment tab header", () => {
    expect(alignmentTypeLabel({ mode: "multiple", method: "clustalo" })).toBe("Multiple Sequence Alignment · Clustal Omega");
    expect(alignmentTypeLabel({ mode: "reference" })).toBe("Alignment to Reference · BioMSA");
  });
});
