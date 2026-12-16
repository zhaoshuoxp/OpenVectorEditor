import { afterEach, describe, expect, it, vi } from "vitest";
import { cutSequenceByRestrictionEnzyme, defaultEnzymesByName } from "@teselagen/sequence-utils";
import { analysisReducer, large, requested, watchAnalysis } from "../../packages/editor-engine/src/large/analysis";
import { windowRows } from "../../packages/editor-engine/src/large/rows";
import { demand, SiteCache } from "../../packages/editor-engine/src/large/siteCache";
import { denseSites, mapSites, packSites, siteQuery, unpackSites, type Enzyme } from "../../packages/editor-engine/src/large/sites";

afterEach(() => vi.unstubAllGlobals());

describe("large documents", () => {
  it("preserves all site fields, lookup keys, counts and colors when reading packed groups", () => {
    const groups = [];
    const sequence = "ACGTGGCATTCGATCCCGTCGATGGATCCGAATTC".repeat(10);
    for (const enzyme of Object.values(defaultEnzymesByName) as Enzyme[]) {
      const hits = cutSequenceByRestrictionEnzyme(sequence, true, enzyme);
      if (hits.length) groups.push({ enzyme, hits });
    }
    expect(groups.length).toBeGreaterThan(3);
    const result = unpackSites(groups.map(({ enzyme, hits }) => packSites(enzyme, hits)), { multi: "purple" });
    const all = result.cutsitesArray;
    expect(all.length).toBe(groups.reduce((sum, group) => sum + group.hits.length, 0));
    const byId = result.cutsitesById;
    expect(Object.keys(byId)).toHaveLength(all.length);
    for (const { enzyme, hits } of groups) {
      const list = result.cutsitesByName[enzyme.name.toLowerCase()]!;
      expect(list.length).toBe(hits.length);
      hits.forEach(({ id: _id, ...expected }, index) => {
        const site = list[index]!;
        expect(site).toMatchObject(expected);
        expect(byId[site.id]).toBe(site);
        if (hits.length > 2) expect(site.labelColor).toBe("purple");
      });
    }
  });

  it("clips row work at block boundaries without losing joined or wrapped annotations", () => {
    const annotations = { features: {
      wrap: { start: 3980, end: 2 },
      across: { start: 1580, end: 1640 },
      multi: { start: 40, end: 70, locations: [{ start: 1600, end: 1800 }] },
      full: { start: 150, end: 200, overlapsSelf: true }
    } };
    const map = vi.fn((ranges, _length, _width, options) => ({ [options.firstRow]: ranges }));
    const rows = windowRows("A".repeat(4001), annotations, 50, ["features"], map);
    const get = (i: number) => Reflect.get(rows, String(i));
    expect(rows.length).toBe(81);
    expect(get(0).features).toEqual(Object.values(annotations.features));
    expect(get(31).end).toBe(1599);
    expect(map).toHaveBeenCalledTimes(1);
    expect(get(32).features).toEqual(Object.values(annotations.features).slice(1));
    expect(get(80)).toMatchObject({ sequence: "A", start: 4000, end: 4000 });
    expect(get(81)).toBeUndefined();
    expect(map).toHaveBeenCalledTimes(3);
  });

  it("starts work only on demand, cancels obsolete requests and ignores late replies", () => {
    const workers: StubWorker[] = [];
    class StubWorker {
      constructor() { workers.push(this); }
      postMessage = vi.fn();
      terminate = vi.fn();
      onmessage!: (event: { data: unknown }) => void;
    }
    vi.stubGlobal("Worker", StubWorker);
    type Editor = Parameters<typeof large>[0];
    const state: Editor = {
      sequenceData: { sequence: "A".repeat(20_000), circular: false },
      annotationVisibility: {}, minimumOrfSize: 300, useAdditionalOrfStartCodons: false, desktopAnalysis: {}
    };
    let notify = () => {};
    let library = { a: { name: "A" } };
    const dispose = watchAnalysis({
      getState: () => ({ VectorEditor: { test: state } }),
      subscribe(fn) { notify = fn; return vi.fn(); },
      dispatch(event) { state.desktopAnalysis = analysisReducer(state.desktopAnalysis, event); notify(); }
    }, "test", () => library);
    expect(large(state)).toBe(false);
    state.sequenceData.sequence += "T";
    notify();
    expect(workers).toHaveLength(0);
    state.annotationVisibility.orfs = true;
    notify();
    notify();
    expect(workers).toHaveLength(1);
    state.minimumOrfSize = 500;
    notify();
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    workers[0]!.onmessage({ data: ["obsolete"] });
    expect(state.desktopAnalysis?.orfs).toBeUndefined();
    workers[1]!.onmessage({ data: ["current"] });
    expect(state.desktopAnalysis?.orfs).toEqual(["current"]);
    state.annotationVisibility.orfs = false;
    state.panelsShown = [[{ id: "properties", active: true }]];
    state.propertiesTool = { tabId: "cutsites" };
    notify();
    expect(state.desktopAnalysis?.orfs).toBeUndefined();
    expect(workers[2]!.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "cutsites" }));
    workers[2]!.onmessage({ data: [] });
    state.propertiesTool.tabId = "features";
    notify();
    expect(state.desktopAnalysis?.cutsites).toBeUndefined();
    state.annotationVisibility.cutsites = true;
    notify();
    expect(workers).toHaveLength(3);
    expect(state.desktopAnalysis?.cutsites?.cutsitesArray).toEqual([]);
    state.sequenceData.circular = true;
    notify();
    state.sequenceData.sequence = "C" + state.sequenceData.sequence.slice(1);
    notify();
    library = { a: { name: "B" } };
    notify();
    expect(workers).toHaveLength(6);
    expect(workers[3]!.terminate).toHaveBeenCalledOnce();
    expect(workers[4]!.terminate).toHaveBeenCalledOnce();
    workers[4]!.onmessage({ data: [] });
    expect(state.desktopAnalysis?.cutsites).toBeUndefined();
    state.propertiesTool.tabId = "translations";
    expect(requested(state, "translations")).toBe(true);
    dispose();
    expect(workers[5]!.terminate).toHaveBeenCalledOnce();
    expect(document.querySelector(".oveAnalysisStatus")).toBeNull();
  });

  it("reuses exact groups and never treats a partial count as an exact match", () => {
    const a = { name: "A" };
    const b = { name: "B", isType2S: true };
    const c = { name: "C" };
    const cache = new SiteCache("test", false, { a, b, c });
    const plan = (...names: string[]) => cache.missing(demand(names.map(value => ({ value })), { chosen: ["A"] }, false));
    expect(plan("__userCreatedGroupchosen", "type2s").enzymes).toEqual([a, b]);
    expect(plan("b").enzymes).toEqual([b]);
    const first = plan("single", "a");
    expect(first.limits).toEqual([Infinity, 1, 1]);
    cache.complete(first, [packSites(b, [record(1, 2), record(2, 3)])]);
    expect(cache.result(undefined).cutsitesArray).toEqual([]);
    expect(cache.result(undefined).pending).toEqual({ b: "B" });
    expect(plan("single").enzymes).toEqual([]);
    expect(plan("double").enzymes).toEqual([b]);
    expect(plan("b").limits).toEqual([Infinity]);
    cache.complete(plan("double"), [packSites(b, [record(1, 2), record(2, 3)])]);
    expect(plan().enzymes).toEqual([]);
    expect(cache.result({ double: "blue" }).cutsitesArray[1]?.labelColor).toBe("blue");
    expect(cache.result({ double: "red" }).cutsitesArray[1]?.labelColor).toBe("red");
  });

  it("pages dense tracks in original order across blocks, groups and the origin", () => {
    const source = Array.from({ length: 5000 }, (_, i) => record(i * 4, i * 4 + 2));
    const groups = unpackSites([
      packSites({ name: "X-1" }, source),
      packSites({ name: "Y" }, [record(19999, 2), record(250, 300)])
    ]);
    const dense = denseSites(groups.cutsitesByName)!;
    expect(dense.cutsitesArray.length).toBe(5002);
    expect(dense.cutsitesById["cut-X-1-4999"]).toEqual(dense.cutsitesArray[4999]);
    const query = siteQuery(dense.cutsitesArray)!;
    expect(query(0, 1).map(s => s.start)).toEqual([0, 19999]);
    expect(query(19998, 19999).map(s => s.start)).toEqual([19996, 19999]);
    expect(query(254, 258).map(s => s.start)).toEqual([252, 256, 250]);
    const [shown, capped] = mapSites(dense.cutsitesArray, 3, 20000)!;
    expect(capped).toBe(true);
    expect(shown.map(s => s.start)).toEqual([250, 19999, 0]);
    const [zoom] = mapSites(dense.cutsitesArray, 3, 20000, { start: 19999, end: 0 })!;
    expect(zoom.map(s => s.start)).toEqual([0, 19999]);
  });
});

function record(start: number, end: number) {
  return {
    start, end, recognitionSiteRange: { start, end }, topSnipPosition: start, bottomSnipPosition: end,
    upstreamTopSnip: null, upstreamBottomSnip: null, forward: true, topSnipBeforeBottom: true,
    upstreamTopBeforeBottom: false, overhangBps: ""
  };
}
