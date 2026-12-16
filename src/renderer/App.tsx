import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppPreferences,
  LaunchContext,
  RevisionSummary,
  SequenceDocument,
  ThemeMode,
  UpdateStatus
} from "@ove/contracts";
import {
  TeselagenOveAdapter,
  AXIS_FONT_SCALE_VALUES,
  type AuxiliaryTool,
  type AxisFontScale,
  type EditorSession
} from "@ove/editor-engine";
import { TOOL_REGISTRY } from "./tools/registry";
import { ThemeSwitch, usePrefersDark } from "./theme";
import { releaseCircularLabelWidths } from "./map-labels";
import { describeError } from "./errors";

const originalTitle = "Open Vector Editor";

export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<EditorSession | null>(null);
  const preferencesRef = useRef<AppPreferences | null>(null);
  const filePathRef = useRef<string>();
  const documentGeneration = useRef(0);
  const reportEditedRef = useRef<((force?: boolean) => void) | null>(null);
  const [launch, setLaunch] = useState<LaunchContext | null>(null);
  const [preferences, setPreferences] = useState<AppPreferences | null>(null);
  const [activeTool, setActiveTool] = useState<AuxiliaryTool | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [fatalError, setFatalError] = useState("");
  const prefersDark = usePrefersDark();

  useEffect(() => {
    let active = true;
    if (!window.desktopApi) {
      setFatalError("The secure desktop bridge did not load. Please reinstall the application.");
      return () => {
        active = false;
      };
    }
    void Promise.all([
      window.desktopApi.getLaunchContext(),
      window.desktopApi.getPreferences()
    ])
      .then(async ([context, savedPreferences]) => {
        if (!active) return;
        const migratedPreferences = await migrateLegacyPreferences(savedPreferences);
        if (!active) return;
        preferencesRef.current = migratedPreferences;
        filePathRef.current = context.filePath;
        context.notices?.forEach(notifyWarning);
        setLaunch(context);
        setPreferences(migratedPreferences);
      })
      .catch((error: unknown) => {
        if (active) setFatalError(error instanceof Error ? error.message : "Unable to start Open Vector Editor.");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!launch || !preferences || !hostRef.current || sessionRef.current) return;
    const editorNode = document.createElement("div");
    editorNode.className = "oveEditorHost";
    hostRef.current.appendChild(editorNode);
    let session: EditorSession;
    try {
      const adapter = new TeselagenOveAdapter();
      session = adapter.mount(editorNode, {
        document: launch.document,
        initiallyUnsaved: launch.initiallyUnsaved === true,
        axisFontScalePercent: preferences.axisFontScalePercent,
        onAxisFontScaleChange: (percent) => void updateAxisFontScale(percent),
        onOpenTool: setActiveTool,
        onNewWindow: () => void window.desktopApi.newWindow(),
        onOpenFiles: () => void window.desktopApi.openFiles(),
        onCloseWindow: () => void window.desktopApi.closeWindow(),
        onRename: setTitle,
        onImport: async (imported) => {
          if (session.isDirty()) {
            const token = session.contentToken();
            const choice = await window.desktopApi.confirmImport();
            if (choice === "cancel" || session.contentToken() !== token) return false;
            if (choice === "save" && !await saveDocument("save", session.getDocument())) return false;
          }
          const hadFile = Boolean(filePathRef.current);
          documentGeneration.current += 1;
          filePathRef.current = undefined;
          void window.desktopApi.detachFile();
          setActiveTool(null);
          setLaunch((current) => current ? { document: imported } : current);
          setTitle(imported.name);
          if (hadFile) notifyWarning("The imported sequence replaced the one in this window. Save will ask for a new file.");
          return true;
        },
        onSave: async (mode, document, onSuccess) => {
          if (await saveDocument(mode, document)) onSuccess();
        }
      });
    } catch (error) {
      editorNode.remove();
      setFatalError(error instanceof Error ? error.message : "The editor could not be initialized.");
      return;
    }
    sessionRef.current = session;
    const stopReleasingLabels = releaseCircularLabelWidths(editorNode);
    setTitle(launch.document.name);

    // The main process asks before closing a window with unsaved changes, so it is told
    // whenever that state flips: after anything the user does, and on a timer for the rest.
    let reportedEdited = false;
    const reportEdited = (force = false): void => {
      const edited = session.isDirty();
      if (!force && edited === reportedEdited) return;
      reportedEdited = edited;
      void window.desktopApi.setDocumentEdited(edited);
    };
    reportEditedRef.current = reportEdited;
    // The main process keeps its own copy of this flag across a reload of the page.
    reportEdited(true);
    const reportSoon = (): void => void window.setTimeout(reportEdited, 0);
    const editEvents = ["keyup", "mouseup", "paste", "cut", "drop"] as const;
    editEvents.forEach((type) => window.addEventListener(type, reportSoon, true));
    const editedTimer = window.setInterval(reportEdited, 300);
    return () => {
      reportEditedRef.current = null;
      window.clearInterval(editedTimer);
      editEvents.forEach((type) => window.removeEventListener(type, reportSoon, true));
      stopReleasingLabels();
      sessionRef.current = null;
      session.destroy();
      if (editorNode.isConnected) editorNode.remove();
    };
  }, [launch !== null, preferences !== null]);

  // Main sets nativeTheme.themeSource from the preference, so prefers-color-scheme already
  // reflects explicit choices; the preference is still consulted so the switch never lags.
  const isDark = preferences?.theme === "dark" || (preferences?.theme !== "light" && prefersDark);
  useEffect(() => {
    document.body.classList.toggle("bp3-dark", isDark);
    document.body.classList.toggle("ve-dark-mode", isDark);
  }, [isDark]);

  const axisFontScalePercent = preferences?.axisFontScalePercent;
  useEffect(() => {
    if (!axisFontScalePercent) return;
    applyAxisFontScale(axisFontScalePercent);
    sessionRef.current?.setAxisFontScalePercent(axisFontScalePercent);
  }, [axisFontScalePercent]);

  useEffect(() => {
    if (!window.desktopApi) return;
    let active = true;
    const removeNative = window.desktopApi.onNativeCommand((command) => {
      if (command === "primer-design") setActiveTool("primer-design");
      if (command === "open-file") void window.desktopApi.openFiles();
      // Sent when the user chose "Save" in the unsaved-changes prompt.
      if (command === "save" && sessionRef.current) {
        void saveDocument("save", sessionRef.current.getDocument(), true)
          .then((saved) => window.desktopApi.finishCloseAfterSave(saved && !sessionRef.current?.isDirty()));
      }
    });
    // Updater events sent before this page was listening (the check starts while the window is
    // still loading) are not replayed, so the latest one is asked for. A status that arrived
    // by event in the meantime is newer and stays.
    let receivedStatus = false;
    const removeUpdate = window.desktopApi.onUpdateStatus((status) => {
      receivedStatus = true;
      setUpdateStatus(status);
    });
    void window.desktopApi.getUpdateStatus()
      .then((status) => {
        if (active && status && !receivedStatus) setUpdateStatus(status);
      })
      .catch(() => undefined);
    const removePreferences = window.desktopApi.onPreferencesChanged(applyPreferences);
    return () => {
      active = false;
      removeNative();
      removeUpdate();
      removePreferences();
    };
  }, []);

  /** Writes the document through the main process. False when cancelled or when it failed. */
  async function saveDocument(mode: "save" | "saveAs", document: SequenceDocument, forClose = false): Promise<boolean> {
    let result;
    const generation = documentGeneration.current;
    const tokenAtRequest = sessionRef.current?.contentToken();
    try {
      result = await window.desktopApi.saveDocument({ mode, document, forClose });
    } catch (error) {
      notifyError(`The sequence could not be saved: ${describeError(error, "unknown error")}`);
      return false;
    }
    if (result.canceled || generation !== documentGeneration.current) return false;
    if (result.exported) {
      // An export leaves the window with its own file, name and unsaved changes.
      notifySuccess(`Annotations exported to ${result.filePath ?? "file"}`);
      if (result.warning) notifyWarning(result.warning);
      return false;
    }
    const savedDocument = {
      ...document,
      ...(result.documentName ? { name: result.documentName } : {})
    };
    // An edit made while the file was being written (the Save As dialog can stay open for a
    // while) is newer than what was saved: it stays in the editor and still counts as unsaved.
    const editedMeanwhile = sessionRef.current?.contentToken() !== tokenAtRequest;
    if (!editedMeanwhile) {
      // Only the name can differ from what is on screen, and updateDocument would add an undo
      // step and rebuild the view for nothing; setName leaves both alone.
      if (savedDocument.name !== undefined) sessionRef.current?.setName(savedDocument.name);
      if (!result.warning) sessionRef.current?.markSaved();
    }
    if (result.warning) sessionRef.current?.markUnsaved();
    // Report the current state before acknowledging a save requested by the close prompt.
    reportEditedRef.current?.(true);
    filePathRef.current = result.filePath;
    setLaunch((current) => current
      ? { document: savedDocument, ...(result.filePath ? { filePath: result.filePath } : {}) }
      : current
    );
    if (!editedMeanwhile) setTitle(savedDocument.name);
    if (result.warning) notifyWarning(result.warning);
    else notifySuccess(`Sequence saved to ${result.filePath ?? "file"}`);
    return !editedMeanwhile && !result.warning;
  }

  function applyPreferences(next: AppPreferences): void {
    preferencesRef.current = next;
    setPreferences(next);
  }

  const savePreferences = async (patch: Partial<AppPreferences>): Promise<void> => {
    applyPreferences(await window.desktopApi.setPreferences(patch));
  };
  const updateAxisFontScale = (percent: AxisFontScale) => savePreferences({ axisFontScalePercent: percent });
  const setTheme = (theme: ThemeMode) => savePreferences({ theme });

  const getDocument = (): SequenceDocument => sessionRef.current?.getDocument() ?? launch?.document ?? {};
  const closeTool = (): void => setActiveTool(null);
  const listRevisions = useCallback(() => window.desktopApi.listRevisions(), []);
  /** The list only holds summaries, so the document is fetched now. False when it could not be loaded. */
  const restoreRevision = async (revision: RevisionSummary, signal: AbortSignal): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session) return false;
    const token = session.contentToken();
    const filePath = filePathRef.current;
    let full;
    try {
      full = await window.desktopApi.getRevision(revision.id);
    } catch (error) {
      if (signal.aborted) return false;
      notifyError(`The version could not be restored: ${describeError(error, "unknown error")}`);
      return false;
    }
    if (signal.aborted || session !== sessionRef.current) return false;
    if (session.contentToken() !== token || filePath !== filePathRef.current) {
      notifyWarning("The document changed while the version was loading. Restore it again to continue.");
      return false;
    }
    if (!full) {
      notifyError("That version is no longer available; it may have been removed from the history.");
      return false;
    }
    const restored = { ...full.document, name: full.document.name || "Untitled Sequence" };
    session.updateDocument(restored);
    reportEditedRef.current?.();
    setLaunch((current) => current ? { ...current, document: restored } : current);
    setTitle(restored.name);
    notifySuccess("Version restored as an unsaved edit.");
    return true;
  };
  const activeToolDefinition = activeTool ? TOOL_REGISTRY.get(activeTool) : undefined;
  const activeSession = sessionRef.current;

  if (fatalError) {
    return <main className="fatalError"><h1>Open Vector Editor could not start</h1><p>{fatalError}</p></main>;
  }

  return (
    <>
      <div id="editor-root" ref={hostRef} />
      {(!launch || !preferences) && <main className="startupStatus">Loading Open Vector Editor…</main>}
      {preferences && <ThemeSwitch value={preferences.theme} onChange={(theme) => void setTheme(theme)} />}

      {activeToolDefinition && activeSession && activeToolDefinition.render({
        document: getDocument(),
        session: activeSession,
        close: closeTool,
        historyKey: launch?.filePath ?? "",
        listRevisions,
        restoreRevision
      })}

      {updateStatus && <UpdateNotification status={updateStatus} close={() => setUpdateStatus(null)} />}
    </>
  );
}

function UpdateNotification({ status, close }: { status: UpdateStatus; close(): void }) {
  const message = updateMessage(status);
  if (!message) return null;
  return (
    <aside id="notification" className={status.state === "error" ? "notification--error" : undefined} aria-live="polite">
      <button className="notification__close" aria-label="Dismiss update notification" type="button" onClick={close}>×</button>
      <p>{message}</p>
      {status.state === "progress" && (
        <progress className="notification__progress" max={100} value={Math.round(status.percent)} />
      )}
      {status.state === "downloaded" && (
        <button className="toolPanel__primary" type="button" onClick={() => void window.desktopApi.restartForUpdate()}>Restart</button>
      )}
    </aside>
  );
}

function updateMessage(status: UpdateStatus): string {
  switch (status.state) {
    case "checking": return "";
    case "available": return `Version ${status.version ?? "update"} is available. Downloading now…`;
    case "not-available": return "";
    case "progress": return `Downloading update: ${Math.round(status.percent)}%`;
    case "downloaded": return "Update downloaded. It will be installed on restart. Restart now?";
    // Never the raw updater error: it is a multi-kilobyte HTTP dump with a stack trace.
    case "error": return "The update could not be downloaded. Download the latest version from the Releases page on GitHub instead.";
  }
}

function setTitle(name: string | undefined): void {
  document.title = `${originalTitle} -- ${name || "Untitled Sequence"}`;
}

function applyAxisFontScale(percent: AxisFontScale): void {
  const id = "ove-circular-view-dynamic-style";
  let element = document.getElementById(id);
  if (!element) {
    element = document.createElement("style");
    element.id = id;
    document.head.appendChild(element);
  }
  const fontSize = Math.max(6, Math.round(12 * percent / 100));
  element.textContent = `
    .veCircularView .veAxis text,
    .veCircularView g[class*="axis"] text,
    .veCircularView g[class*="Axis"] text,
    .veCircularView text[class*="axis"],
    .veCircularView text[class*="Axis"] { font-size: ${fontSize}px !important; }
    .veCircularView { background: transparent !important; border: none !important; }
  `;
}

function notifySuccess(message: string): void {
  if (window.toastr) window.toastr.success(message);
}

function notifyWarning(message: string): void {
  if (window.toastr) window.toastr.warning(message);
  else console.warn(message);
}

function notifyError(message: string): void {
  if (window.toastr) window.toastr.error(message);
  else console.error(message);
}

const LEGACY_DARK_MODE_KEY = "isDarkMode";
const LEGACY_AXIS_SCALE_KEY = "oveAxisFontScalePercent";

/**
 * Releases before preferences.json kept these values in localStorage. They are imported once
 * and then removed, so later explicit choices (including "system") are never overridden.
 */
async function migrateLegacyPreferences(preferences: AppPreferences): Promise<AppPreferences> {
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return preferences;
  }
  const legacyDarkMode = storage.getItem(LEGACY_DARK_MODE_KEY);
  const legacyAxisScale = storage.getItem(LEGACY_AXIS_SCALE_KEY);
  if (legacyDarkMode === null && legacyAxisScale === null) return preferences;

  const patch: Partial<AppPreferences> = {};
  if (legacyDarkMode === "true" && preferences.theme === "system") patch.theme = "dark";
  const axisScale = Number(legacyAxisScale);
  if (AXIS_FONT_SCALE_VALUES.includes(axisScale as AxisFontScale)) {
    patch.axisFontScalePercent = axisScale as AxisFontScale;
  }
  const migrated = Object.keys(patch).length ? await window.desktopApi.setPreferences(patch) : preferences;
  storage.removeItem(LEGACY_DARK_MODE_KEY);
  storage.removeItem(LEGACY_AXIS_SCALE_KEY);
  return migrated;
}
