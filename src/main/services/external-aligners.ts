import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AlignmentMethod,
  AlignmentMethodInfo,
  AlignmentOptions,
  MafftStrategy
} from "@ove/contracts";

export type ExternalAlignmentMethod = Exclude<AlignmentMethod, "biomsa">;

const externalTimeoutMilliseconds = 5 * 60_000;

/** Versions of the programs bundled under bin/aligners; keep in sync with scripts/prepare-aligners.js. */
export const BUNDLED_ALIGNERS: Record<ExternalAlignmentMethod, { label: string; version: string }> = {
  mafft: { label: "MAFFT", version: "7.526" },
  muscle: { label: "MUSCLE", version: "5.3" },
  clustalo: { label: "Clustal Omega", version: "1.2.4" }
};

const MAFFT_STRATEGY_ARGS: Record<MafftStrategy, string[]> = {
  auto: ["--auto"],
  fftns2: ["--retree", "2", "--maxiterate", "0"],
  fftnsi: ["--retree", "2", "--maxiterate", "1000"],
  linsi: ["--localpair", "--maxiterate", "1000"],
  ginsi: ["--globalpair", "--maxiterate", "1000"],
  einsi: ["--genafpair", "--ep", "0", "--maxiterate", "1000"]
};

export interface AlignerCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Prepended to the inherited PATH (whatever its spelling on Windows). */
  pathPrefix?: string;
  /** MAFFT writes the alignment to stdout; the others write this file. */
  outputFile?: string;
}

export interface AlignerPaths {
  /** bin/aligners/<platform>-<arch> */
  root: string;
  platform: NodeJS.Platform;
}

/** Locations of each program inside the platform folder. */
export function alignerExecutable(method: ExternalAlignmentMethod, { root, platform }: AlignerPaths): string {
  const windows = platform === "win32";
  switch (method) {
    case "mafft":
      // Windows ships MAFFT's own MSYS2 runtime; the driver is a bash script in both layouts.
      return windows
        ? path.join(root, "mafft", "usr", "bin", "bash.exe")
        : path.join(root, "mafft", "bin", "mafft");
    case "muscle":
      return path.join(root, "muscle", windows ? "muscle.exe" : "muscle");
    case "clustalo":
      return path.join(root, "clustalo", windows ? "clustalo.exe" : "clustalo");
  }
}

/** MSYS2 understands drive paths written with forward slashes. */
function toMsysPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function buildAlignerCommand(
  method: ExternalAlignmentMethod,
  paths: AlignerPaths,
  workDirectory: string,
  options: AlignmentOptions = {}
): AlignerCommand {
  const inputFile = path.join(workDirectory, "input.fasta");
  const outputFile = path.join(workDirectory, "output.fasta");
  const executable = alignerExecutable(method, paths);

  switch (method) {
    case "mafft": {
      const flags = [
        "--quiet",
        "--inputorder",
        "--preservecase",
        ...MAFFT_STRATEGY_ARGS[options.mafftStrategy ?? "auto"]
      ];
      if (paths.platform === "win32") {
        return {
          command: executable,
          // The input is named relative to the work folder this runs in, for the same reason
          // as MUSCLE's and Clustal Omega's below.
          args: ["/usr/bin/mafft", ...flags, "input.fasta"],
          // Mirrors mafft.bat from the official Windows package.
          pathPrefix: "/usr/bin/:",
          env: {
            MAFFT_BINARIES: "/usr/lib/mafft",
            TMPDIR: toMsysPath(workDirectory),
            MAFFT_TMPDIR: toMsysPath(workDirectory)
          }
        };
      }
      return {
        command: "/bin/bash",
        args: [executable, ...flags, inputFile],
        env: {
          MAFFT_BINARIES: path.join(paths.root, "mafft", "libexec"),
          TMPDIR: workDirectory,
          MAFFT_TMPDIR: workDirectory
        }
      };
    }
    case "muscle":
      return {
        command: executable,
        // Relative to the work folder it runs in: Windows hands argv to these programs in the
        // ANSI code page, which cannot spell every user's temp folder.
        args: ["-align", "input.fasta", "-output", "output.fasta"],
        env: {},
        outputFile
      };
    case "clustalo": {
      const iterations = options.clustaloIterations ?? 0;
      return {
        command: executable,
        args: [
          "-i", "input.fasta",
          "-o", "output.fasta",
          "--outfmt=fa",
          "--output-order=input-order",
          "--force",
          ...(iterations > 0 ? [`--iter=${iterations}`] : [])
        ],
        env: {},
        outputFile
      };
    }
  }
}

/** Sequences are written under neutral ids so names never reach a command line or parser. */
export function toFasta(sequences: string[]): string {
  return sequences.map((sequence, index) => `>s${index}\n${sequence}\n`).join("");
}

/**
 * Reads the aligned FASTA and returns the rows in input order. MUSCLE 5 reorders its output,
 * so rows are matched by id, and the result is checked so a broken run never reaches the editor.
 */
export function parseAlignedFasta(fasta: string, inputs: string[]): string[] {
  const rows = new Map<string, string>();
  let currentId: string | null = null;
  for (const rawLine of fasta.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith(">")) {
      currentId = line.slice(1).split(/\s+/)[0] ?? "";
      rows.set(currentId, "");
    } else if (currentId !== null) {
      rows.set(currentId, rows.get(currentId)! + line);
    }
  }

  const aligned = inputs.map((input, index) => {
    const row = rows.get(`s${index}`);
    if (row === undefined) throw new Error(`The aligner output is missing sequence ${index + 1}.`);
    const normalized = row.replace(/\./g, "-");
    if (normalized.replace(/-/g, "").length !== input.length) {
      throw new Error(`The aligner changed the length of sequence ${index + 1}.`);
    }
    // Only the gap pattern is taken from the aligner: some upper-case the input or normalise
    // ambiguity codes and U/T, so the residues are copied back from the original sequence.
    let next = 0;
    return Array.from(normalized, (character) => (character === "-" ? "-" : input[next++]!)).join("");
  });
  const width = aligned[0]?.length ?? 0;
  if (aligned.some((row) => row.length !== width)) {
    throw new Error("The aligner returned rows of different lengths.");
  }
  return aligned;
}

export class ExternalAligners {
  private readonly activeProcesses = new Set<ChildProcess>();
  private readonly cancelledProcesses = new WeakSet<ChildProcess>();
  /** Bumped by cancelAll, so a run still preparing its files when cancelled never starts. */
  private cancellations = 0;

  public constructor(private readonly paths: AlignerPaths) {}

  public list(): AlignmentMethodInfo[] {
    return (Object.keys(BUNDLED_ALIGNERS) as ExternalAlignmentMethod[]).map((method) => ({
      method,
      ...BUNDLED_ALIGNERS[method],
      available: this.isAvailable(method)
    }));
  }

  public isAvailable(method: ExternalAlignmentMethod): boolean {
    return existsSync(alignerExecutable(method, this.paths));
  }

  public async align(
    method: ExternalAlignmentMethod,
    sequences: string[],
    options: AlignmentOptions = {}
  ): Promise<string[]> {
    if (!this.isAvailable(method)) {
      throw new Error(`${BUNDLED_ALIGNERS[method].label} is not included in this build for ${this.paths.platform}.`);
    }
    const cancellations = this.cancellations;
    const workDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-align-"));
    try {
      await fs.writeFile(path.join(workDirectory, "input.fasta"), toFasta(sequences), "utf8");
      if (this.cancellations !== cancellations) throw new Error("The alignment was cancelled.");
      const command = buildAlignerCommand(method, this.paths, workDirectory, options);
      const stdout = await this.run(command, workDirectory, BUNDLED_ALIGNERS[method].label);
      const output = command.outputFile ? await fs.readFile(command.outputFile, "utf8") : stdout;
      return parseAlignedFasta(output, sequences);
    } finally {
      await fs.rm(workDirectory, { recursive: true, force: true });
    }
  }

  public cancelAll(): void {
    this.cancellations += 1;
    for (const child of this.activeProcesses) {
      this.cancelledProcesses.add(child);
      killTree(child);
    }
    this.activeProcesses.clear();
  }

  private run(command: AlignerCommand, cwd: string, label: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(command.command, command.args, {
        cwd,
        env: buildEnvironment(process.env, command),
        windowsHide: true,
        // A process group lets cancel and timeout stop MAFFT's helper programs too.
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"]
      });
      this.activeProcesses.add(child);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.activeProcesses.delete(child);
        if (error) reject(error);
        else resolve(Buffer.concat(stdout).toString("utf8"));
      };
      const timeout = setTimeout(() => {
        killTree(child);
        finish(new Error(`${label} timed out after ${externalTimeoutMilliseconds / 60_000} minutes.`));
      }, externalTimeoutMilliseconds);

      child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.once("error", (error) => finish(new Error(`${label} could not be started: ${error.message}`)));
      child.once("close", (code, signal) => {
        if (this.cancelledProcesses.has(child)) return finish(new Error("The alignment was cancelled."));
        if (code === 0) return finish();
        const detail = Buffer.concat(stderr).toString("utf8").trim().split(/\r?\n/).slice(-3).join(" ");
        finish(new Error(
          signal ? `${label} was stopped (${signal})${detail ? `: ${detail}` : "."}` : `${label} failed (exit code ${code})${detail ? `: ${detail}` : "."}`
        ));
      });
    });
  }
}

/** Merges the command's variables into the inherited ones, matching names case-insensitively on Windows. */
export function buildEnvironment(
  inherited: NodeJS.ProcessEnv,
  command: Pick<AlignerCommand, "env" | "pathPrefix">,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...inherited };
  const keyFor = (name: string): string =>
    (platform === "win32" ? Object.keys(environment).find((key) => key.toUpperCase() === name) : undefined) ?? name;
  for (const [name, value] of Object.entries(command.env)) {
    const existing = keyFor(name);
    if (existing !== name) delete environment[existing];
    environment[name] = value;
  }
  if (command.pathPrefix) {
    const pathKey = keyFor("PATH");
    environment[pathKey] = `${command.pathPrefix}${environment[pathKey] ?? ""}`;
  }
  return environment;
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
    } else {
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {
    child.kill();
  }
}
