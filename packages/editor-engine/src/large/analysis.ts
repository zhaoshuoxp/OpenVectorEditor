import { unpackSites, type Enzyme } from "./sites";
import { demand, SiteCache, type Filter } from "./siteCache";

interface Input {
  sequence: string;
  circular: boolean;
  isProtein?: boolean;
  isOligo?: boolean;
  cutsiteLabelColors?: Parameters<typeof unpackSites>[1];
}
interface State {
  sequenceData: Input;
  annotationVisibility: Record<string, boolean>;
  panelsShown?: { id: string; active?: boolean }[][];
  propertiesTool?: { tabId: string };
  restrictionEnzymes?: { filteredRestrictionEnzymes: Filter[] };
  toolBar?: { openItem: string };
  minimumOrfSize: number;
  useAdditionalOrfStartCodons: boolean;
  desktopAnalysis?: Results;
}
interface Store {
  subscribe(listener: () => void): () => void;
  getState(): { VectorEditor: Record<string, State> };
  dispatch(action: { type: string; meta: { editorName: string }; payload: Results }): void;
}
type Kind = "cutsites" | "orfs";
interface Results {
  cutsites?: ReturnType<typeof unpackSites>;
  orfs?: unknown[];
}
interface Job { deps: unknown[]; worker?: Worker; failed?: boolean }

const action = "OVE_DESKTOP_ANALYSIS";
const emptySites = unpackSites([]);
const emptyOrfs: unknown[] = [];
export function analysisReducer(state = {}, event: { type: string; payload: Results }) {
  return event.type === action ? event.payload : state;
}
export function large(state: State) {
  return state.desktopAnalysis !== undefined && !state.sequenceData.isProtein &&
    (state.sequenceData.sequence?.length ?? 0) > 20_000;
}

function panelRequested(state: State, kind: Kind | "translations") {
  const active = (id: string) => state.panelsShown?.some(group => group.some(p => p.active && p.id === id));
  if (active("properties") && state.propertiesTool?.tabId === kind) return true;
  if (kind === "cutsites") return active("digestTool") || state.toolBar?.openItem === "cutsiteTool";
  return false;
}

export function requested(state: State, kind: Kind | "translations") {
  return state.annotationVisibility[kind] || panelRequested(state, kind);
}

export function sites(state: State) { return state.desktopAnalysis?.cutsites ?? emptySites; }
export function orfs(state: State) { return state.desktopAnalysis?.orfs ?? emptyOrfs; }

// The editor store owns only completed results. Never include computed data in the
// document, undo history, save requests or the dirty-state token.
export function watchAnalysis(
  store: Store,
  editorName: string,
  enzymes: (state: State) => Record<string, Enzyme>,
  groups: () => Record<string, string[]> = () => ({})
) {
  let cache: SiteCache | undefined;
  const jobs = new Map<Kind, Job>();
  const status = document.createElement("div");
  status.className = "oveAnalysisStatus";
  status.setAttribute("role", "status");
  const renderStatus = () => {
    const messages: string[] = [];
    for (const [kind, job] of jobs) {
      const label = kind === "cutsites" ? "cut sites" : "ORFs";
      if (job.failed) messages.push(`Could not calculate ${label}. Toggle the view to retry.`);
      else if (job.worker) messages.push(`Calculating ${label}…`);
    }
    const message = messages.join(" ");
    if (message === status.textContent) return;
    status.textContent = message;
    if (!messages.length) status.remove();
    else if (!status.isConnected) document.body.append(status);
  };
  const publish = (payload: Results) => store.dispatch({ type: action, meta: { editorName }, payload });
  const unsubscribe = store.subscribe(() => {
    const state = store.getState().VectorEditor[editorName];
    if (!state?.sequenceData) return;
    if (!large(state) || cache?.sequence !== state.sequenceData.sequence ||
        cache?.circular !== state.sequenceData.circular) cache = undefined;
    if (!large(state) && !jobs.size) return;
    const { sequence, circular, cutsiteLabelColors } = state.sequenceData;
    const next = { ...state.desktopAnalysis };
    let changed = false;
    for (const kind of ["cutsites", "orfs"] as const) {
      const current = jobs.get(kind);
      const needed = large(state) && requested(state, kind) && !(kind === "orfs" && state.sequenceData.isOligo);
      if (!needed && !current) continue;
      const list = needed && kind === "cutsites" ? enzymes(state) : undefined;
      const filters = state.restrictionEnzymes?.filteredRestrictionEnzymes;
      const catalog = kind === "cutsites" && panelRequested(state, kind);
      const deps = kind === "cutsites" ? [sequence, circular, list, cutsiteLabelColors, catalog, filters] :
        [sequence, circular, state.minimumOrfSize, state.useAdditionalOrfStartCodons];
      if (current && needed && deps.every((item, i) => item === current.deps[i])) continue;
      current?.worker?.terminate();
      jobs.delete(kind);
      if (next[kind]) {
        delete next[kind];
        changed = true;
      }
      if (!needed) continue;
      const job: Job = { deps };
      jobs.set(kind, job);
      if (list && cache?.list !== list) cache = new SiteCache(sequence, circular, list);
      const activeCache = list ? cache : undefined;
      // Resolve the visible filter before filling in other counts for the menu.
      // The menu may close during that second job. Keep completed tracks visible.
      const visible = activeCache?.missing(demand(filters ?? [], groups(), false));
      const fillCatalog = catalog && !visible?.enzymes.length;
      const request = fillCatalog ? activeCache?.missing(() => Infinity) : visible;
      if (activeCache && request && (catalog || !request.enzymes.length)) {
        next.cutsites = activeCache.result(cutsiteLabelColors);
        changed ||= next.cutsites !== state.desktopAnalysis?.cutsites;
        if (!request.enzymes.length) continue;
      }
      const fail = (error: unknown) => {
        if (jobs.get(kind) !== job) return;
        job.worker?.terminate();
        delete job.worker;
        job.failed = true;
        console.error("Background analysis failed", error);
        renderStatus();
      };
      try {
        const worker = job.worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
        worker.onerror = worker.onmessageerror = fail;
        worker.onmessage = ({ data }) => {
          if (jobs.get(kind) !== job) return;
          worker.terminate();
          delete job.worker;
          if (activeCache && request) {
            activeCache.complete(request, data);
            if (catalog && !fillCatalog) jobs.delete(kind);
          }
          const result = activeCache ? activeCache.result(cutsiteLabelColors) : data;
          publish({ ...store.getState().VectorEditor[editorName]?.desktopAnalysis, [kind]: result });
          renderStatus();
        };
        worker.postMessage({ kind, sequence, circular, ...request,
          minimum: state.minimumOrfSize, additional: state.useAdditionalOrfStartCodons });
      } catch (error) {
        fail(error);
      }
    }
    renderStatus();
    if (changed) publish(next);
  });
  return () => {
    unsubscribe();
    for (const job of jobs.values()) job.worker?.terminate();
    jobs.clear();
    cache = undefined;
    status.remove();
  };
}

export function unavailable(state: State, name: string) {
  if (name === "translations") return !requested(state, name);
  if (name === "orfs" || name === "cutsites") return !state.desktopAnalysis?.[name];
  return false;
}
