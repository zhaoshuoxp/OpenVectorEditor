import { createElement, type ReactNode } from "react";
import type { RevisionSummary, SequenceDocument } from "@ove/contracts";
import type { AuxiliaryTool, EditorSession } from "@ove/editor-engine";
import { AlignmentPanel } from "./AlignmentPanel";
import { AutoAnnotatePanel } from "./AutoAnnotatePanel";
import { CloneWizardPanel } from "./CloneWizardPanel";
import { PrimerDesignPanel } from "./PrimerDesignPanel";
import { VersionHistoryPanel } from "./VersionHistoryPanel";

export interface ToolContext {
  /** The document when the panel was rendered; panels that act later read session.getDocument(). */
  document: SequenceDocument;
  session: EditorSession;
  close(): void;
  historyKey: string;
  listRevisions(): Promise<RevisionSummary[]>;
  /** Fetches the checkpoint and loads it as an unsaved edit. False when it could not be read. */
  restoreRevision(revision: RevisionSummary, signal: AbortSignal): Promise<boolean>;
}

export interface ToolDefinition {
  id: AuxiliaryTool;
  label: string;
  toolbarTool: "oligoTool" | "alignmentTool" | "versionHistoryTool" | null;
  render(context: ToolContext): ReactNode;
}

// Stable identity so the panel's effect runs once per mount.
const listAlignmentMethods = () => window.desktopApi.listAlignmentMethods();

const definitions: ToolDefinition[] = [
  {
    id: "primer-design",
    label: "Primer Design",
    toolbarTool: "oligoTool",
    render: ({ document, session, close }) => createElement(PrimerDesignPanel, {
      document,
      selection: session.getSelection(),
      // OVE's shortcuts keep working while the panel is open, so the buttons that read the
      // vector ask for it when clicked rather than using the copy the panel opened with.
      getDocument: () => session.getDocument(),
      getSelection: () => session.getSelection(),
      design: (request) => window.desktopApi.designPrimers(request),
      cancel: () => window.desktopApi.cancelPrimerDesign(),
      close
    })
  },
  {
    id: "clone-wizard",
    label: "Clone Wizard",
    toolbarTool: null,
    render: ({ document, session, close }) => createElement(CloneWizardPanel, {
      document,
      getDocument: () => session.getDocument(),
      designPrimers: (request) => window.desktopApi.designPrimers(request),
      openClone: (cloned, notices) => window.desktopApi.openDocumentInNewWindow({ document: cloned, notices }),
      close
    })
  },
  {
    id: "alignment",
    label: "Alignment",
    toolbarTool: "alignmentTool",
    render: ({ document, session, close }) => createElement(AlignmentPanel, {
      document,
      getDocument: () => session.getDocument(),
      chooseFiles: () => window.desktopApi.chooseAlignmentFiles(),
      listMethods: listAlignmentMethods,
      align: (request) => window.desktopApi.runAlignment(request),
      cancel: () => window.desktopApi.cancelAlignment(),
      apply: (result) => session.addAlignment(result),
      close
    })
  },
  {
    id: "version-history",
    label: "Version History",
    toolbarTool: "versionHistoryTool",
    render: ({ close, historyKey, listRevisions, restoreRevision }) => createElement(VersionHistoryPanel, {
      key: historyKey,
      list: listRevisions,
      restore: restoreRevision,
      close
    })
  },
  ...(["features", "parts", "primers"] as const).map((kind): ToolDefinition => ({
    id: `auto-annotate-${kind}`,
    label: `Auto Annotate ${kind[0]!.toUpperCase()}${kind.slice(1)}`,
    toolbarTool: null,
    render: ({ session, close }) => createElement(AutoAnnotatePanel, {
      // One panel component serves all three kinds; the key gives each a fresh state.
      key: kind,
      kind,
      getDocument: () => session.getDocument(),
      apply: (nextDocument) => session.updateDocument(nextDocument),
      close
    })
  }))
];

export const TOOL_REGISTRY: ReadonlyMap<AuxiliaryTool, ToolDefinition> = new Map(
  definitions.map((definition) => [definition.id, definition])
);
