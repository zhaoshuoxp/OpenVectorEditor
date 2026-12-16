import { cutSequenceByRestrictionEnzyme, findOrfsInPlasmid, getReverseComplementSequenceString } from "@teselagen/sequence-utils";
import { packSites, type Enzyme, type SiteGroup } from "./sites";

type Request = { sequence: string; circular: boolean } & (
  | { kind: "orfs"; minimum: number; additional: boolean }
  | { kind: "cutsites"; enzymes: Enzyme[]; limits?: number[] }
);

const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage = ({ data }: MessageEvent<Request>) => {
  const { sequence, circular } = data;
  if (data.kind === "orfs") {
    worker.postMessage(findOrfsInPlasmid(sequence, circular, data.minimum, data.additional, false));
    return;
  }
  // The worker build accepts a shared, lazily computed reverse strand for this request.
  let reverse: string | undefined;
  const getReverse = () => reverse ??= getReverseComplementSequenceString(sequence);
  const scan = cutSequenceByRestrictionEnzyme as (
    sequence: string, circular: boolean, enzyme: Enzyme, reverse: () => string, limit: number
  ) => ReturnType<typeof cutSequenceByRestrictionEnzyme>;
  const groups: SiteGroup[] = [];
  for (const [index, enzyme] of data.enzymes.entries()) {
    const limit = data.limits?.[index] ?? Infinity;
    const sites = scan(sequence, circular, enzyme, getReverse, limit);
    if (sites.length) groups.push(packSites(enzyme, sites));
  }
  worker.postMessage(groups, groups.flatMap(group => [group.columns.buffer, group.bounds.buffer]));
};
