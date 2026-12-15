// Must stay the first import: it seeds settings OVE reads while its own module is evaluated.
import "./defaults";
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
  axisFontScalePercent: AxisFontScale;
  onAxisFontScaleChange(percent: AxisFontScale): void;
  onOpenTool(tool: AuxiliaryTool): void;
  /** Desktop file actions surfaced in the editor's File menu. */
  onNewWindow?(): void;
  onOpenFiles?(): void;
  /** The Import tool replaced the document with another sequence. */
  onImport?(document: SequenceDocument): void;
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
  /** Replaces the document. Counts as an unsaved change until markSaved() is called. */
  updateDocument(document: SequenceDocument, clearHistory?: boolean): void;
  /** True while the editor holds changes made since it was mounted or last marked as saved. */
  isDirty(): boolean;
  markSaved(): void;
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
      fileMenu.submenu = desktopItems.length ? [...desktopItems, "--", ...remaining] : remaining;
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
      onImport: (document: SequenceDocument) => {
        currentOptions = { ...currentOptions, document };
        instance.updateEditor({ menuFilter: makeMenuFilter(currentOptions) });
        currentOptions.onImport?.(document);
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
        ]
      }
    });

    // OVE gives the sequence data a new id whenever it changes, undo and redo included, so an
    // id other than the one last loaded or saved means there may be changes to save. Undoing
    // back to the saved state still counts as changed, which errs on the side of asking.
    const stateId = (): unknown => instance.getState().sequenceData?.stateTrackingId;
    let savedStateId: unknown;
    // Documents pushed in from outside (auto-annotate, restore) bypass OVE's edit tracking.
    let replacedSinceSave = false;
    let replacements = 0;
    let hasMounted = false;
    const updateDocument = (document: SequenceDocument, clearHistory = false): void => {
      currentOptions = { ...currentOptions, document };
      replacedSinceSave = hasMounted;
      replacements += 1;
      // Panels are laid out once; later updates (save, restore, auto-annotate) keep the tabs
      // the user arranged, including open alignment results.
      const panelsShown = hasMounted ? undefined : buildPanelsShown(document);
      hasMounted = true;
      instance.updateEditor({
        sequenceData: document,
        menuFilter: makeMenuFilter(currentOptions),
        ...(clearHistory ? { sequenceDataHistory: {} } : {}),
        showCicularViewInternalLabels: true,
        annotationVisibility: { orfTranslations: false },
        readOnly: false,
        ...(panelsShown ? { panelsShown } : {}),
        annotationsToSupport: {
          features: true,
          translations: true,
          parts: true,
          orfs: true,
          cutsites: true,
          primers: true
        }
      });
    };
    updateDocument(options.document, true);
    savedStateId = stateId();

    return {
      getDocument: () => {
        const state = instance.getState();
        return state.sequenceData ?? {};
      },
      getSelection: () => normalizeSelection(instance.getState()),
      updateDocument,
      isDirty: () => replacedSinceSave || stateId() !== savedStateId,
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
