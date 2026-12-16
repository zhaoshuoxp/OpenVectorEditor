// Must stay the first import: it seeds settings OVE reads while its own module is evaluated.
import "./defaults";
import { createElement, type ReactElement } from "react";
import {
  createVectorEditor,
  type OveEditorInstance,
  type OveEditorState
} from "@teselagen/ove";
import type {
  AlignmentResult,
  SequenceDocument,
  SequenceSelection
} from "@ove/contracts";
export { getRangeSequence, normalizeDnaSequence } from "./sequence";
import { alignmentTypeLabel, withAlignmentPanel, type PanelDefinition } from "./panels";
export { withAlignmentPanel } from "./panels";
import { restoreFastaMetadata } from "./sequence";
import { shortenToasts } from "./toasts";
export { shortenToasts, TOAST_TIMEOUTS } from "./toasts";

// OVE installs window.toastr while its own module is evaluated, which has happened by now.
shortenToasts();

export const AXIS_FONT_SCALE_VALUES = [33, 50, 75, 100, 125, 150, 200] as const;
export type AxisFontScale = (typeof AXIS_FONT_SCALE_VALUES)[number];
export type AuxiliaryTool =
  | "primer-design"
  | "clone-wizard"
  | "alignment"
  | "version-history"
  | "auto-annotate-features"
  | "auto-annotate-parts"
  | "auto-annotate-primers";

export interface EditorMountOptions {
  document: SequenceDocument;
  initiallyUnsaved?: boolean;
  axisFontScalePercent: AxisFontScale;
  onAxisFontScaleChange(percent: AxisFontScale): void;
  onOpenTool(tool: AuxiliaryTool): void;
  /** Desktop file actions surfaced in the editor's File menu. */
  onNewWindow?(): void;
  onOpenFiles?(): void;
  /** Closes this window (asking about unsaved changes first). */
  onCloseWindow?(): void;
  /** Return false to keep the current document and its undo stack. */
  onImport?(document: SequenceDocument): Promise<boolean>;
  onRename(name: string): void;
  onSave(
    mode: "save" | "saveAs",
    document: SequenceDocument,
    onSuccess: () => void
  ): Promise<void>;
}

export interface EditorSession {
  getDocument(): SequenceDocument;
  getSelection(): SequenceSelection | null;
  /**
   * Replaces the document as one undoable edit (auto-annotate, restoring a version). Counts as
   * an unsaved change until markSaved() is called. The view settings the user chose are kept.
   */
  updateDocument(document: SequenceDocument): void;
  /** Gives the document the name it was saved under, without touching the view or undo history. */
  setName(name: string): void;
  /** True while the editor holds changes made since it was mounted or last marked as saved. */
  isDirty(): boolean;
  markSaved(): void;
  markUnsaved(): void;
  /** Changes whenever the document does, so two calls can tell whether it was edited between them. */
  contentToken(): string;
  addAlignment(alignment: AlignmentResult): void;
  setAxisFontScalePercent(percent: AxisFontScale): void;
  refreshMenus(): void;
  destroy(): void;
}

export interface EditorEngine {
  mount(container: HTMLElement, options: EditorMountOptions): EditorSession;
}

interface MenuItemDefinition {
  text?: string;
  cmd?: string;
  submenu?: MenuEntry[];
  checked?: boolean;
  shouldDismissPopover?: boolean;
  oveElectronItem?: string;
  onClick?: () => void;
  [key: string]: unknown;
}
type MenuEntry = MenuItemDefinition | string;

function isMenuItem(entry: MenuEntry): entry is MenuItemDefinition {
  return typeof entry === "object" && entry !== null;
}

function buildPanelsShown(document: SequenceDocument) {
  return [
    [
      { id: "circular", name: "Circular Map", active: document.circular !== false },
      { id: "rail", name: "Linear Map", active: document.circular === false }
    ],
    [
      { id: "sequence", name: "Sequence Map", active: true },
      { id: "properties", name: "Properties" }
    ]
  ];
}

/** Blueprint's own git-merge glyph, so the button sits among OVE's icons unnoticed. */
const GIT_MERGE_PATH =
  "M12 6c-1.3 0-2.4.84-2.82 2H9c-1.62 0-3-.96-3.63-2.34C6.33 5.16 7 4.16 7 3c0-1.66-1.34-3-3-3S1 1.34 1 3c0 " +
  "1.3.84 2.4 2 2.81v4.37C1.84 10.6 1 11.7 1 13c0 1.66 1.34 3 3 3s3-1.34 3-3c0-1.3-.84-2.4-2-2.82V8.43A5.89 " +
  "5.89 0 009 10h.18A2.996 2.996 0 0015 9c0-1.66-1.34-3-3-3zm-8 8c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 " +
  "1zM4 4c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm8 6c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z";

function cloneWizardButton(open: () => void): ReactElement {
  return createElement(
    "div",
    { key: "cloneWizardTool", style: { display: "flex", alignItems: "center" } },
    createElement("div", { className: "veToolbarSpacer" }),
    createElement(
      "div",
      { className: "veToolbarItemOuter ve-tool-container-cloneWizardTool" },
      createElement(
        "button",
        {
          type: "button",
          className: "bp3-button bp3-minimal bp3-intent-primary",
          title: "Clone Wizard",
          "aria-label": "Clone Wizard",
          onClick: open
        },
        createElement(
          "span",
          { className: "bp3-icon bp3-icon-git-merge", "aria-hidden": true },
          createElement(
            "svg",
            { "data-icon": "git-merge", width: 16, height: 16, viewBox: "0 0 16 16" },
            createElement("path", { d: GIT_MERGE_PATH, fillRule: "evenodd" })
          )
        )
      )
    )
  );
}

function makeMenuFilter(options: EditorMountOptions) {
  return (menu: MenuItemDefinition[]): MenuItemDefinition[] => {
    const fileMenu = menu.find((item) => item.text === "File");
    const exportMenu = fileMenu?.submenu?.find(
      (item): item is MenuItemDefinition => isMenuItem(item) && item.text === "Export Sequence"
    );
    if (exportMenu) {
      exportMenu.submenu = [
        { cmd: "exportSequenceAsGenbank" },
        {
          // Parsed protein documents carry both `sequence` and `proteinSequence`.
          cmd: options.document.isProtein === true
            ? "exportProteinSequenceAsFasta"
            : "exportDNASequenceAsFasta",
          text: "Export Sequence As Fasta"
        },
        { cmd: "exportSequenceAsTeselagenJson" }
      ];
    }
    if (fileMenu?.submenu) {
      const desktopItems: MenuItemDefinition[] = [];
      if (options.onNewWindow) {
        desktopItems.push({
          oveElectronItem: "new-window",
          text: "New Window",
          hotkey: "mod+n",
          shouldDismissPopover: true,
          onClick: options.onNewWindow
        });
      }
      if (options.onOpenFiles) {
        desktopItems.push({
          oveElectronItem: "open-files",
          text: "Open…",
          hotkey: "mod+o",
          shouldDismissPopover: true,
          onClick: options.onOpenFiles
        });
      }
      // The filter may run again on a menu it already changed, so drop earlier insertions first.
      const remaining = fileMenu.submenu.filter(
        (item) => !isMenuItem(item) || !item.oveElectronItem
      );
      while (remaining[0] === "--") remaining.shift();
      while (remaining[remaining.length - 1] === "--") remaining.pop();
      const closeItems: MenuEntry[] = options.onCloseWindow
        ? ["--", {
          oveElectronItem: "close-window",
          text: "Close Window",
          // A label only: the native menu's Close item owns the shortcut and asks about changes.
          hotkey: "mod+w",
          shouldDismissPopover: true,
          onClick: options.onCloseWindow
        }]
        : [];
      fileMenu.submenu = [...(desktopItems.length ? [...desktopItems, "--"] : []), ...remaining, ...closeItems];
      const historyIndex = fileMenu.submenu.findIndex(
        (item) => isMenuItem(item) && item.cmd === "viewRevisionHistory"
      );
      if (historyIndex >= 0) {
        fileMenu.submenu[historyIndex] = {
          text: "Revision History",
          shouldDismissPopover: true,
          onClick: () => options.onOpenTool("version-history")
        };
      }
    }

    const viewMenu = menu.find((item) => item.text === "View");
    if (viewMenu?.submenu) {
      viewMenu.submenu = viewMenu.submenu.filter(
        (item) => !isMenuItem(item) || item.cmd !== "toggleChromatogram"
      );
    }
    const labelsMenu = viewMenu?.submenu?.find(
      (item): item is MenuItemDefinition => isMenuItem(item) && item.text === "Labels"
    );
    if (labelsMenu?.submenu) {
      const axisItem: MenuItemDefinition = {
        oveElectronItem: "axis-font-scale",
        text: "Axis Font Scale",
        submenu: AXIS_FONT_SCALE_VALUES.map((percent) => ({
          text: `${percent}%`,
          checked: options.axisFontScalePercent === percent,
          shouldDismissPopover: true,
          onClick: () => options.onAxisFontScaleChange(percent)
        }))
      };
      const existing = labelsMenu.submenu.findIndex(
        (item) => isMenuItem(item) && item.oveElectronItem === "axis-font-scale"
      );
      if (existing >= 0) labelsMenu.submenu[existing] = axisItem;
      else {
        const labelSize = labelsMenu.submenu.findIndex(
          (item) => isMenuItem(item) && item.cmd === "adjustLabelSize"
        );
        labelsMenu.submenu.splice(labelSize >= 0 ? labelSize + 1 : labelsMenu.submenu.length, 0, axisItem);
      }
    }

    const toolsMenu = menu.find((item) => item.text === "Tools");
    if (toolsMenu?.submenu) {
      const items: MenuItemDefinition[] = [
        {
          oveElectronItem: "primer-design",
          text: "Primer Design",
          shouldDismissPopover: true,
          onClick: () => options.onOpenTool("primer-design")
        },
        {
          oveElectronItem: "clone-wizard",
          text: "Clone Wizard",
          shouldDismissPopover: true,
          onClick: () => options.onOpenTool("clone-wizard")
        }
      ];
      for (const item of items) {
        const existing = toolsMenu.submenu.findIndex(
          (entry) => isMenuItem(entry) && entry.oveElectronItem === item.oveElectronItem
        );
        if (existing >= 0) toolsMenu.submenu[existing] = item;
        else toolsMenu.submenu.push(item);
      }
    }
    return menu;
  };
}

export class TeselagenOveAdapter implements EditorEngine {
  public mount(container: HTMLElement, options: EditorMountOptions): EditorSession {
    let currentOptions = options;
    const editorName = `ove-electron-${crypto.randomUUID()}`;
    const menuFilter = makeMenuFilter(currentOptions);
    let instance: OveEditorInstance;

    // OVE marks the document as saved as soon as a promise returned from here settles, even
    // when the save was cancelled or failed. Returning nothing leaves that to onSuccess.
    const saveHandler = (mode: "save" | "saveAs") =>
      (
        _event: unknown,
        document: SequenceDocument,
        _editorProps: unknown,
        onSuccess: () => void
      ): void => {
        void currentOptions.onSave(mode, document, onSuccess);
      };

    instance = createVectorEditor(container, {
      editorName,
      autoAnnotateFeatures: () => currentOptions.onOpenTool("auto-annotate-features"),
      autoAnnotateParts: () => currentOptions.onOpenTool("auto-annotate-parts"),
      autoAnnotatePrimers: () => currentOptions.onOpenTool("auto-annotate-primers"),
      isFullscreen: true,
      showCicularViewInternalLabels: true,
      menuFilter,
      allowPrimerBasesToBeEdited: true,
      defaultLinkedOligoMessage: "",
      shouldAutosave: false,
      alwaysAllowSave: true,
      showMenuBar: true,
      onRename: currentOptions.onRename,
      onSave: saveHandler("save"),
      onSaveAs: saveHandler("saveAs"),
      // Returning the document lets OVE load it as an edit of its own: it gets a new state id
      // (so it counts as unsaved), the map switches between circular and linear, and OVE
      // confirms the import. The desktop shell is told so Save stops targeting the old file.
      onImport: async (document: SequenceDocument, file?: File) => {
        if (/\.(fa|fas|fasta|ffn|fna|faa)$/i.test(file?.name ?? "")) restoreFastaMetadata(document);
        if (currentOptions.onImport && !await currentOptions.onImport(document)) return null;
        replacedSinceSave = true;
        replacements += 1;
        currentOptions = { ...currentOptions, document };
        // OVE loads the import outside its undo tracking, so Undo would otherwise step back into
        // the previous file's sequence, which this window has already let go of.
        instance.updateEditor({ menuFilter: makeMenuFilter(currentOptions), sequenceDataHistory: {} });
        return document;
      },
      PropertiesProps: {
        propertiesList: [
          "general",
          "features",
          "parts",
          "primers",
          "translations",
          "cutsites",
          "orfs",
          "genbank"
        ]
      },
      ToolBarProps: {
        toolList: [
          "saveTool",
          "downloadTool",
          "importTool",
          "undoTool",
          "redoTool",
          "cutsiteTool",
          "featureTool",
          {
            name: "alignmentTool",
            onIconClick: () => currentOptions.onOpenTool("alignment"),
            tooltip: "Align to This Sequence",
            noDropdownIcon: true
          },
          {
            name: "versionHistoryTool",
            onIconClick: () => currentOptions.onOpenTool("version-history"),
            tooltip: "View Version History"
          },
          "orfTool",
          "editTool",
          "findTool",
          "visibilityTool",
          {
            name: "oligoTool",
            onIconClick: () => currentOptions.onOpenTool("primer-design"),
            toggled: false,
            tooltip: "Primer Design",
            tooltipToggled: "Primer Design"
          }
        ],
        // OVE's toolbar only renders tools it knows, so the wizard's button is appended here.
        modifyTools: (items: ReactElement[]) =>
          currentOptions.document.isProtein === true
            ? items
            : [...items, cloneWizardButton(() => currentOptions.onOpenTool("clone-wizard"))]
      }
    });

    // OVE gives the sequence data a new id whenever it changes, undo and redo included, so an
    // id other than the one last loaded or saved means there may be changes to save. Undoing
    // back to the saved state still counts as changed, which errs on the side of asking.
    const stateId = (): unknown => instance.getState().sequenceData?.stateTrackingId;
    let savedStateId: unknown;
    // Documents pushed in from outside (auto-annotate, restore) bypass OVE's edit tracking.
    let replacedSinceSave = options.initiallyUnsaved === true;
    let replacements = 0;
    // Every document handed to OVE carries an id of its own. OVE replaces a missing id with
    // the fixed "initialLoadId" on the next change, and an undo back to a snapshot without
    // one produced that same value again: after Save, Undo then looked unchanged and the
    // window closed without asking.
    const withStateId = (document: SequenceDocument): SequenceDocument =>
      ({ ...document, stateTrackingId: crypto.randomUUID() });

    // The first load lays out the panels and view settings. Later replacements keep the tabs
    // the user arranged (including alignment results) and the annotations they chose to show.
    instance.updateEditor({
      sequenceData: withStateId(options.document),
      menuFilter: makeMenuFilter(currentOptions),
      sequenceDataHistory: {},
      showCicularViewInternalLabels: true,
      annotationVisibility: { orfTranslations: false },
      readOnly: false,
      panelsShown: buildPanelsShown(options.document),
      annotationsToSupport: {
        features: true,
        translations: true,
        parts: true,
        orfs: true,
        cutsites: true,
        primers: true
      }
    });
    savedStateId = stateId();

    const updateDocument = (document: SequenceDocument): void => {
      currentOptions = { ...currentOptions, document };
      replacedSinceSave = true;
      replacements += 1;
      const state = instance.getState() as OveEditorState & {
        sequenceDataHistory?: { past?: unknown[] };
        caretPosition?: number;
        annotationVisibility?: Record<string, unknown>;
        annotationLabelVisibility?: Record<string, unknown>;
      };
      // OVE deep-merges these two into the objects it already holds, so they are copied before
      // updateEditor overwrites them; restoring the originals afterwards would restore nothing.
      const visibility = state.annotationVisibility && { ...state.annotationVisibility };
      const labelVisibility = state.annotationLabelVisibility && { ...state.annotationLabelVisibility };
      // OVE's updateEditor never records an undo step, so the current document is pushed onto
      // the undo stack here: Undo then returns to it instead of skipping past it.
      const past = [...(state.sequenceDataHistory?.past ?? []), {
        sequenceData: state.sequenceData,
        selectionLayer: state.selectionLayer,
        caretPosition: state.caretPosition
      }];
      instance.updateEditor({
        sequenceData: withStateId(document),
        menuFilter: makeMenuFilter(currentOptions),
        sequenceDataHistory: { past, future: [] }
      });
      // updateEditor hides cut sites and translations on large sequences and labels on busy
      // ones; that suits a first load, not a document the user is already looking at.
      instance.updateEditor({
        ...(visibility ? { annotationVisibility: visibility } : {}),
        ...(labelVisibility ? { annotationLabelVisibility: labelVisibility } : {})
      });
    };

    return {
      getDocument: () => {
        const state = instance.getState();
        return state.sequenceData ?? {};
      },
      getSelection: () => normalizeSelection(instance.getState()),
      updateDocument,
      setName: (name) => {
        const current = instance.getState().sequenceData ?? {};
        if (current.name === name) return;
        currentOptions = { ...currentOptions, document: { ...currentOptions.document, name } };
        instance.updateEditor({ sequenceData: { name }, justPassingPartialSeqData: true });
      },
      isDirty: () => replacedSinceSave || stateId() !== savedStateId,
      markUnsaved: () => {
        replacedSinceSave = true;
      },
      markSaved: () => {
        replacedSinceSave = false;
        savedStateId = stateId();
      },
      contentToken: () => `${replacements}:${String(stateId())}`,
      addAlignment: (alignment) => {
        instance.addAlignment({
          id: alignment.id,
          name: alignment.name,
          alignmentType: alignmentTypeLabel(alignment),
          ...(alignment.pairwiseTracks?.length
            ? { pairwiseAlignments: alignment.pairwiseTracks }
            : { alignmentTracks: alignment.tracks })
        });
        const state = instance.getState() as { panelsShown?: PanelDefinition[][] };
        instance.updateEditor({ panelsShown: withAlignmentPanel(state.panelsShown, alignment) });
      },
      setAxisFontScalePercent: (percent) => {
        currentOptions = { ...currentOptions, axisFontScalePercent: percent };
        instance.updateEditor({ menuFilter: makeMenuFilter(currentOptions) });
      },
      refreshMenus: () => {
        instance.updateEditor({ menuFilter: makeMenuFilter(currentOptions) });
      },
      destroy: () => instance.close()
    };
  }
}

function normalizeSelection(state: OveEditorState): SequenceSelection | null {
  const selection = state.selectionLayer;
  if (
    !selection ||
    !Number.isInteger(selection.start) ||
    !Number.isInteger(selection.end) ||
    selection.start < 0 ||
    selection.end < 0
  ) {
    return null;
  }
  return { start: selection.start, end: selection.end };
}
