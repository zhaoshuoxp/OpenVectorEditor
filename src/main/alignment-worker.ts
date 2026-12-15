import { parentPort, workerData } from "node:worker_threads";
import BioMSA from "biomsa";

interface AlignmentWorkerInput { groups: Array<{ type: "nucleic" | "amino"; sequences: string[] }> }

async function run(): Promise<void> {
  const input = workerData as AlignmentWorkerInput;
  const alignedGroups: string[][] = [];
  for (const group of input.groups) {
    alignedGroups.push(await BioMSA.align(group.sequences, { method: "auto", type: group.type }));
  }
  parentPort?.postMessage({ alignedGroups });
}

void run().catch((error: unknown) => {
  parentPort?.postMessage({
    error: error instanceof Error ? error.message : String(error)
  });
});
