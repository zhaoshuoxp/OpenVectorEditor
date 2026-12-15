import { randomUUID } from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type {
  AlignmentMethodInfo,
  AlignmentRequest,
  AlignmentResult,
  AlignmentSequence
} from "@ove/contracts";
import type { ExternalAligners } from "./external-aligners";
import { isNucleotideSequence, orientToReference } from "./orientation";

const alignmentTimeoutMilliseconds = 60_000;

interface WorkerResponse {
  alignedGroups?: string[][];
  error?: string;
}

export class AlignmentService {
  private readonly activeWorkers = new Set<Worker>();
  private readonly cancelledWorkers = new WeakSet<Worker>();

  public constructor(
    private readonly workerPath = path.join(__dirname, "alignment-worker.cjs"),
    private readonly externalAligners?: ExternalAligners
  ) {}

  public listMethods(): AlignmentMethodInfo[] {
    return [
      { method: "biomsa", label: "BioMSA (built-in)", version: "0.2.4", available: true },
      ...(this.externalAligners?.list() ?? [])
    ];
  }

  public async align(request: AlignmentRequest): Promise<AlignmentResult> {
    const trimmed = request.sequences.map((sequence) =>
      request.autoTrim ? trimChromatogramSequence(sequence) : sequence
    );
    // Every later sequence is aligned to the first, so that is the strand they are turned to.
    const sequences = request.autoOrient === false
      ? trimmed
      : trimmed.map((sequence, index) => (index === 0 ? sequence : orientToReference(trimmed[0]!.sequence, sequence)));
    const groups =
      request.mode === "multiple"
        ? [sequences.map(({ sequence }) => sequence)]
        : sequences.slice(1).map((sequence) => [sequences[0]!.sequence, sequence.sequence]);
    const method = request.method ?? "biomsa";
    const alignedGroups = await this.alignGroups(groups, request);
    const id = randomUUID();

    if (request.mode === "multiple") {
      return {
        id,
        name: `${sequences[0]!.name} Alignment`,
        mode: request.mode,
        method,
        tracks: toTracks(sequences, alignedGroups[0] ?? [])
      };
    }

    const pairwiseTracks = alignedGroups.map((aligned, index) =>
      toTracks([sequences[0]!, sequences[index + 1]!], aligned)
    );
    return {
      id,
      name: `${sequences[0]!.name} Alignment`,
      mode: request.mode,
      method,
      tracks: pairwiseTracks[0] ?? [],
      pairwiseTracks
    };
  }

  public cancelAll(): void {
    for (const worker of this.activeWorkers) {
      this.cancelledWorkers.add(worker);
      void worker.terminate();
    }
    this.activeWorkers.clear();
    this.externalAligners?.cancelAll();
  }

  private async alignGroups(groups: string[][], request: AlignmentRequest): Promise<string[][]> {
    const method = request.method ?? "biomsa";
    if (method === "biomsa") {
      const aligned = await this.runWorker(groups.map(biomsaInput));
      return aligned.map((rows, groupIndex) =>
        rows.map((row, index) => restoreResidues(row, groups[groupIndex]![index]!))
      );
    }
    if (!this.externalAligners) throw new Error(`The ${method} aligner is not configured.`);
    const aligned: string[][] = [];
    for (const group of groups) {
      aligned.push(await this.externalAligners.align(method, group, request.options));
    }
    return aligned;
  }

  private runWorker(groups: BiomsaInput[]): Promise<string[][]> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.workerPath, {
        workerData: { groups }
      });
      this.activeWorkers.add(worker);
      let settled = false;
      const finish = (error?: Error, result?: string[][]): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.activeWorkers.delete(worker);
        void worker.terminate();
        if (error) reject(error);
        else resolve(result ?? []);
      };
      const timeout = setTimeout(() => {
        finish(new Error(`Alignment timed out after ${alignmentTimeoutMilliseconds} ms.`));
      }, alignmentTimeoutMilliseconds);

      worker.once("message", (message: WorkerResponse) => {
        if (message.error) finish(new Error(message.error));
        else finish(undefined, message.alignedGroups ?? []);
      });
      worker.once("error", (error) => finish(error));
      worker.once("exit", (code) => {
        if (this.cancelledWorkers.has(worker)) finish(new Error("The alignment was cancelled."));
        else if (code !== 0) finish(new Error(`Alignment worker exited with code ${code}.`));
      });
    });
  }
}

export interface BiomsaInput {
  type: "nucleic" | "amino";
  sequences: string[];
}

/**
 * The sequences as BioMSA can score them. Its own type detection reads an ambiguity code such
 * as B, or an RNA containing N, as protein and then refuses to mix it with the reference, and
 * it misaligns ambiguity codes other than N. So the type is decided here and letters it has no
 * score for become N (or X in proteins); restoreResidues() puts the real letters back.
 */
export function biomsaInput(group: string[]): BiomsaInput {
  if (group.every(looksNucleic)) {
    return { type: "nucleic", sequences: group.map((sequence) => sequence.toUpperCase().replace(/[^ACGTU]/g, "N")) };
  }
  return {
    type: "amino",
    sequences: group.map((sequence) => sequence.toUpperCase().replace(/[^ACDEFGHIKLMNPQRSTVWY]/g, "X"))
  };
}

/** Nucleotide codes only, and mostly plain bases: a peptide such as "MASKVHR" also fits the codes. */
function looksNucleic(sequence: string): boolean {
  if (!isNucleotideSequence(sequence)) return false;
  const plain = sequence.replace(/[^ACGTUN]/gi, "").length;
  return plain / sequence.length > 0.7;
}

/** Copies the original residues into an aligned row, keeping only the gaps from the aligner. */
export function restoreResidues(aligned: string, original: string): string {
  if (aligned.replace(/-/g, "").length !== original.length) {
    throw new Error("The aligner changed the length of a sequence.");
  }
  let next = 0;
  return Array.from(aligned, (character) => (character === "-" ? "-" : original[next++]!)).join("");
}

function toTracks(
  sequences: AlignmentSequence[],
  alignedSequences: string[]
): AlignmentResult["tracks"] {
  return sequences.map((sequence, index) => ({
    sequenceData: sequence,
    alignmentData: {
      id: sequence.id,
      name: sequence.name,
      sequence: alignedSequences[index] ?? sequence.sequence
    },
    ...(sequence.chromatogramData ? { chromatogramData: sequence.chromatogramData } : {})
  }));
}

function trimChromatogramSequence(sequence: AlignmentSequence): AlignmentSequence {
  const quality = sequence.chromatogramData?.qualNums;
  if (!Array.isArray(quality) || !quality.every((value) => typeof value === "number")) return sequence;
  const { start, end } = mottTrim(quality);
  if (start === 0 && end === sequence.sequence.length - 1) return sequence;
  const chromatogramData = { ...sequence.chromatogramData };
  for (const key of ["baseCalls", "basePos", "qualNums"]) {
    const value = chromatogramData[key];
    if (Array.isArray(value)) chromatogramData[key] = value.slice(start, end + 1);
  }
  return {
    ...sequence,
    sequence: sequence.sequence.slice(start, end + 1),
    chromatogramData
  };
}

export function mottTrim(quality: number[]): { start: number; end: number } {
  const cutoff = 0.05;
  let bestScore = 0;
  let runningScore = 0;
  let candidateStart = 0;
  let bestStart = 0;
  let bestEnd = Math.max(0, quality.length - 1);

  quality.forEach((score, index) => {
    const errorProbability = 10 ** (-score / 10);
    runningScore += cutoff - errorProbability;
    if (runningScore < 0) {
      runningScore = 0;
      candidateStart = index + 1;
    } else if (runningScore > bestScore) {
      bestScore = runningScore;
      bestStart = candidateStart;
      bestEnd = index;
    }
  });
  return { start: bestStart, end: bestEnd };
}
