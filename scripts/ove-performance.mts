import type { Plugin } from "vite";
import { patchSource, patchValidation } from "./patch-source.mjs";

// OVE 0.8.42 bundles its selectors and sequence utilities into one ES module.
export function patchEditor(code: string) {
  const { edit, output } = patchSource(code);
  edit("const editorReducer = combineReducers(reducers);",
    "const editorReducer = combineReducers({ ...reducers, desktopAnalysis: desktop.analysisReducer });");
  edit("editor.renderResponse = render$2(\n    /* @__PURE__ */ React__default.createElement(StandaloneEditor,",
    `const stopAnalysis = desktop.watchAnalysis(store, editorName, state =>
    restrictionEnzymesSelector(state, getAdditionalEnzymesSelector(null, rest.additionalEnzymes)),
    () => ({ ...window.getExistingEnzymeGroups(), ...rest.enzymeGroupsOverride }));
  editor.renderResponse = render$2(
    /* @__PURE__ */ React__default.createElement(StandaloneEditor,`);
  edit("editor.close = () => {\n    unmountComponentAtNode(node2);",
    "editor.close = () => {\n    stopAnalysis();\n    unmountComponentAtNode(node2);");

  edit("const cutsitesSelector$1 = createSelector(", `const cutsitesSelector$1 = (state, ...args) =>
    desktop.large(state) ? desktop.sites(state) : syncCutsites(state, ...args);
const syncCutsites = createSelector(`);
  edit("const uniqueId = uuid();\n      cutsite.id = uniqueId;", "const uniqueId = cutsite.id;");
  edit("...Object.keys(cutsitesByName).sort().map(function(key) {",
    `...Object.keys(allCutsites.pending || {}).sort().map(key => ({
      value: key, label: allCutsites.pending[key] + " (…)", pending: true
    })),
    ...Object.keys(cutsitesByName).sort().map(function(key) {`);
  edit("const numCuts = (cutsitesByName[filteredOpt.value] || []).length;",
    `const pending = allCutsites.pending?.[filteredOpt.value];
      if (pending) return { ...filteredOpt, label: pending + " (…)" };
      const numCuts = (cutsitesByName[filteredOpt.value] || []).length;`);
  edit("function addClickableLabel(toRet, { closeDropDown }) {",
    "function addClickableLabel(toRet, { closeDropDown }) {\n  if (toRet.pending) return toRet;");
  edit('return omit$1(r2, ["label"]);', 'return omit$1(r2, ["label", "pending"]);');
  edit("returnVal.cutsitesArray = flatmap(", `const dense = denseSites(returnVal.cutsitesByName);
    if (dense) return Object.assign(returnVal, dense);
    returnVal.cutsitesArray = flatmap(`);
  edit("const sortedCutsites = cutsites.sort(", "const sortedCutsites = computeDigestDisabled ? [] : cutsites.slice().sort(");
  edit("() => cutsiteGroup.sort(", "() => cutsiteGroup.slice().sort(");
  edit("let annotationsToPass = annotations;\n  let paredDown = false;",
    `const dense = mapSites(annotations, max2, sequenceLength);
  if (dense) return dense;
  let annotationsToPass = annotations;
  let paredDown = false;`);
  edit("if (!map$3(sequenceData2[layerName]).length && !alwaysShow)",
    "if (!(sequenceData2[layerName]?.length || map$3(sequenceData2[layerName]).length) && !alwaysShow)");
  edit("const trimmedAnnotations = flatMap(",
    `const dense = mapSites(layer.annotations || sequenceData2[layerName],
        (maxAnnotationsToDisplay ? maxAnnotationsToDisplay[layerName] : limits[layerName]) || 50,
        sequenceLength, rangeToShow);
      const trimmedAnnotations = dense ? dense[0] : flatMap(`);
  edit("const maxToShow = !isZoomedIn && ((", "const maxToShow = (dense || !isZoomedIn) && ((");
  edit("const [trimmedAndParedAnns, paredDown] = maxToShow ?", "const [trimmedAndParedAnns, paredDown] = dense ? dense : maxToShow ?");
  edit("if (!map$3(sequenceData2[name2]).length) return [];",
    "if (!sequenceData2[name2]?.length && !map$3(sequenceData2[name2]).length) return [];");
  edit("const orfsSelector = createSelector(", `const orfsSelector = state =>
    desktop.large(state) ? desktop.orfs(state) : syncOrfs(state);
const syncOrfs = createSelector(`);
  edit("if (lastResult && isEqual$3(deps, lastDeps)) {",
    "if (desktop.large(editorState)) return desktop.orfs(editorState);\n    if (lastResult && isEqual$3(deps, lastDeps)) {");
  edit("const translationsSelector$1 = createSelector(", `const hiddenTranslations = {};
const translationsSelector$1 = state =>
  desktop.large(state) && !desktop.requested(state, "translations") && !(state.findTool?.isOpen && state.findTool.dnaOrAA === "AA")
    ? hiddenTranslations : visibleTranslations(state);
const visibleTranslations = createSelector(`);
  edit("if (sequenceData2 && sequenceData2.size > 2e4)", "if (sequenceData2 && (sequenceData2.size ?? sequenceData2.sequence?.length) > 2e4)");
  edit("sequenceData: tidyUpSequenceData(sequenceData2, {\n        convertAnnotationsFromAAIndices,",
    `sequenceData: tidyUpSequenceData(sequenceData2, {
        noTranslationData: !sequenceData2.isProtein && sequenceData2.sequence?.length > 2e4,
        convertAnnotationsFromAAIndices,`);
  edit("const annotations = props[name2] || props.sequenceData[name2];",
    `if (desktop.large(props) && desktop.unavailable(props, name2)) return null;
    const annotations = props[name2] || props.sequenceData[name2];`);

  patchValidation(edit, "2");
  edit("return parseJSON(item);", "return item === null ? defaultValue2 : parseJSON(item);");
  edit('annotation.id = uuid();\n    messages.push(', 'annotation.id = crypto.randomUUID();\n    messages.push(');

  // Clip the original layout loop, preserving absolute coordinates and overlap rules.
  edit("bpsPerRow, { splitForwardReverse } = {}) {",
    "bpsPerRow, { splitForwardReverse, firstRow = 0, lastRow = Infinity } = {}) {");
  edit("mapAnnotationToRows({\n", "mapAnnotationToRows({\n  firstRow, lastRow,\n", 4);
  edit("let rowNumber = startingRow; rowNumber <= endingRow;",
    "let rowNumber = Math.max(firstRow, startingRow); rowNumber <= Math.min(lastRow, endingRow);");
  edit("const getRowData = defaultMemoize((sequenceData2, bpsPerRow) => {\n  return prepareRowData(",
    `const getRowData = defaultMemoize((sequenceData2, bpsPerRow) => {
  const prepare = !sequenceData2.isProtein && !sequenceData2.noSequence && bpsPerRow > 0 &&
    (sequenceData2.sequence?.length / bpsPerRow > 2000 || siteQuery(sequenceData2.cutsites))
    ? (data, width) => windowRows(data.sequence, data, width, annotationTypes, mapAnnotationsToRows)
    : prepareRowData;
  return prepare(`);
  edit("ReactList,\n          {\n            clearCache: true,\n            ref: this.getReactListRef,",
    "rowData.windowed ? WindowedList : ReactList,\n          {\n            clearCache: true,\n            ref: this.getReactListRef,");
  edit("const toRet = Math.floor(\n    ((width2 || width)", "const toRet = Math.max(1, Math.floor(\n    ((width2 || width)");
  edit("  );\n  return sequenceData2.isProtein ? toRet * 3 : toRet;", "  ));\n  return sequenceData2.isProtein ? toRet * 3 : toRet;");
  return output.prepend(`import * as desktop from "@ove/large/analysis";
import { denseSites, mapSites, siteQuery } from "@ove/large/sites";
import { windowRows } from "@ove/large/rows";
import { WindowedList } from "@ove/large/WindowedList";
`);
}

export function patchWorker(code: string) {
  const { edit, output } = patchSource(code);
  edit("function cutSequenceByRestrictionEnzyme(pSequence, circular, restrictionEnzyme) {",
    "function cutSequenceByRestrictionEnzyme(pSequence, circular, restrictionEnzyme, getReverse, limit = Infinity) {");
  edit("function cutSequence(forwardRegExpPattern, restrictionEnzyme, sequence, circular) {",
    "function cutSequence(forwardRegExpPattern, restrictionEnzyme, sequence, circular, limit) {");
  edit("    sequence,\n    circular\n  );\n  let cutsitesReverse", `    sequence,
    circular,
    limit
  );
  if (cutsitesForward.length > limit) return cutsitesForward;
  let cutsitesReverse`);
  edit("      revSequence,\n      circular\n    );", "      revSequence,\n      circular,\n      limit - cutsitesForward.length\n    );");
  edit("restrictionCutSites.push(restrictionCutSite);",
    "restrictionCutSites.push(restrictionCutSite);\n      if (restrictionCutSites.length > limit) break;");
  edit("const revSequence = getReverseComplementSequenceString(sequence);",
    "const revSequence = getReverse();");
  edit("restrictionCutSite = {\n        id: shortid(),", "restrictionCutSite = {");
  edit('let reverseComplementSequenceString = "";', `if (sequence.length > 20000 && !/[^\\x00-\\x7f]/.test(sequence)) {
    const bytes = new Uint8Array(sequence.length);
    for (let i = 0; i < sequence.length; i++) {
      const c = sequence[sequence.length - 1 - i];
      bytes[i] = (DNAComplementMap[c] || c).charCodeAt(0);
    }
    return new TextDecoder().decode(bytes);
  }
  let reverseComplementSequenceString = "";`);
  // Circular matching needs the prefix only through the longest possible cut offset.
  edit("sequence += sequence;\n  }\n  const currentSequenceLength", `const extra = Math.max(recognitionSiteLength, restrictionEnzyme.topSnipOffset, restrictionEnzyme.bottomSnipOffset) +
      Math.max(0, restrictionEnzyme.usForward || 0, restrictionEnzyme.usReverse || 0);
    sequence += sequence.slice(0, extra);
  }
  const currentSequenceLength`);
  return output;
}

export function ovePerformance(): Plugin {
  return {
    name: "ove-large-documents",
    enforce: "pre",
    transform(code, id) {
      const result = id.endsWith("/@teselagen/ove/index.es.js") ? patchEditor(code)
        : this.environment.config.isWorker && id.endsWith("/@teselagen/sequence-utils/index.js") ? patchWorker(code)
        : null;
      if (!result) return null;
      return {
        code: result.toString(),
        map: result.generateMap({ hires: "boundary", includeContent: true, source: id })
      };
    }
  };
}
