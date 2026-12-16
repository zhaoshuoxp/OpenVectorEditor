import { existsSync } from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  session,
  shell,
  type BaseWindow,
  type IpcMainInvokeEvent
} from "electron";
import windowStateKeeper from "electron-window-state";
import { autoUpdater } from "electron-updater";
import {
  alignmentRequestSchema,
  IPC_CHANNELS,
  openDocumentRequestSchema,
  parseIpcRequest,
  preferencesPatchSchema,
  primerDesignRequestSchema,
  saveDocumentRequestSchema,
  type AppPreferences,
  type LaunchContext,
  type AlignmentRequest,
  type NativeCommand,
  type OpenDocumentRequest,
  type PrimerDesignRequest,
  type SaveDocumentRequest,
  type SaveDocumentResult,
  type SequenceDocument,
  type ThemeMode,
  type UpdateStatus
} from "@ove/contracts";
import { AlignmentService } from "./services/alignment-service";
import { ExternalAligners } from "./services/external-aligners";
import {
  atomicWriteSequenceDocument,
  alignmentFileFilters,
  canonicalPath,
  canSaveInPlace,
  countAnnotations,
  documentNameFromPath,
  fileNameForSequence,
  findLaunchFiles,
  isAnnotationOnlyFormat,
  isSequenceOnlyFormat,
  openFileFilters,
  parseSequenceFile,
  saveFileFilters,
  writableSavePath
} from "./services/file-service";
import { HistoryService } from "./services/history-service";
import { PreferencesService } from "./services/preferences-service";
import { Primer3Service } from "./services/primer3-service";
import { RecentDirectory } from "./services/recent-directory";
import { isExternalWebUrl, isFileUrlOf } from "./services/renderer-url";
import { focusedWindow, installApplicationMenu } from "./menu";

// Matches --ove-bg in src/renderer/style.css so windows do not flash before the renderer paints.
const WINDOW_BACKGROUND = { light: "#ffffff", dark: "#1b1d21" } as const;

interface WindowRecord {
  browserWindow: BrowserWindow;
  launchContext: LaunchContext;
  alignmentService: AlignmentService;
  primer3Service: Primer3Service;
  /**
   * The file this window shows a copy of, when Save must not write back to it: formats that
   * can only be read (SnapGene, AB1, GFF) and files holding several sequences.
   */
  openedFrom: string | undefined;
  /** Folder the Save dialog starts in once the window no longer has a file of its own. */
  saveDirectory: string | undefined;
  /** The renderer reported changes that are not on disk. */
  edited: boolean;
  /** An import starts a new document even if the last write is still in progress. */
  documentGeneration: number;
  saveQueue: Promise<void>;
  closeApproved: boolean;
  closeAfterSave: boolean;
  closePromptOpen: boolean;
  /** Runs out when the page was asked to save before closing and never started to. */
  saveRequestTimer: NodeJS.Timeout | undefined;
}

/** How long a page asked to save before closing has to begin; a hung page never does. */
const SAVE_REQUEST_TIMEOUT_MS = 15_000;
/** How long quitting waits for version checkpoints of the last saves to be written. */
const CHECKPOINT_FLUSH_TIMEOUT_MS = 10_000;

const WINDOW_CASCADE_OFFSET = 28;

const applicationRoot = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, "../..");
const windows = new Map<number, WindowRecord>();
const pendingWrites = new Map<string, WindowRecord>();
/** Files asked for (open-file, a second launch) before startup finished; opened once it has. */
const pendingLaunchFiles: string[] = [];
/** Services are loaded, IPC is registered and the launch files have their windows. */
let startupDone = false;
let historyService: HistoryService;
let preferencesService: PreferencesService;
let recentDirectory: RecentDirectory;
let updateDownloaded = false;
/** Replayed to windows that open (or reload) after it was sent. */
let lastUpdateStatus: UpdateStatus | null = null;
/** Quit was requested; it resumes once a window that asked about unsaved changes has closed. */
let quitRequested = false;
/** Version checkpoints of finished saves that are still being written. */
const pendingCheckpoints = new Set<Promise<void>>();
let checkpointsFlushed = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();

app.on("second-instance", (_event, commandLine, workingDirectory) => {
  // Relative paths belong to the folder the second launch was started from, not ours.
  const requestedPaths = findLaunchFiles(commandLine, !app.isPackaged)
    .map((requestedPath) => path.resolve(workingDirectory, requestedPath));
  if (!startupDone) {
    pendingLaunchFiles.push(...requestedPaths);
    return;
  }
  if (requestedPaths.length) void Promise.all(requestedPaths.map(openPathOrReport));
  else bringToFront(focusedWindow());
});

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  // Until startup has finished, a file opened now would race the launch files: the window
  // count read there could miss it and add an empty Untitled window next to it.
  if (!startupDone) pendingLaunchFiles.push(filePath);
  else void openPathOrReport(filePath);
});

app.whenReady().then(startUp).catch((error: unknown) => {
  // Left running, a half-started app would have no window and would queue every file it is
  // asked to open; with no window, Windows and Linux could not even quit it.
  console.error(error);
  dialog.showErrorBox("OpenVectorEditor could not start", errorMessage(error));
  app.exit(1);
});

async function startUp(): Promise<void> {
  historyService = new HistoryService(path.join(app.getPath("userData"), "history"));
  preferencesService = new PreferencesService(app.getPath("userData"));
  recentDirectory = new RecentDirectory(path.join(app.getPath("userData"), "recent-directory.json"));
  await recentDirectory.load();
  registerIpcHandlers();
  rememberExportDirectory();
  applyTheme((await preferencesService.get()).theme);
  nativeTheme.on("updated", () => {
    const background = currentWindowBackground();
    for (const { browserWindow } of windows.values()) browserWindow.setBackgroundColor(background);
  });
  configureAutoUpdater();

  const failures: string[] = [];
  let launchPaths = [...new Set([...findLaunchFiles(process.argv, !app.isPackaged), ...pendingLaunchFiles.splice(0)])];
  // Files can keep arriving while the first ones are parsed; each batch is opened in turn.
  while (launchPaths.length) {
    failures.push(...(await Promise.all(launchPaths.map(openPath)))
      .filter((failure): failure is string => failure !== undefined));
    launchPaths = [...new Set(pendingLaunchFiles.splice(0))];
  }
  // Also when every launch file failed to open: without a window, Windows and Linux would keep
  // an invisible process alive that nothing can quit. The reason is shown inside that window
  // rather than in a dialog that has to be dismissed before anything appears.
  if (!windows.size) {
    await createWindow({ document: { circular: true }, ...(failures.length ? { notices: failures } : {}) });
  } else {
    failures.forEach(reportOpenFailure);
  }
  startupDone = true;
  // Anything that arrived while the empty window above was being created.
  for (const filePath of new Set(pendingLaunchFiles.splice(0))) void openPathOrReport(filePath);
}

app.on("before-quit", () => {
  quitRequested = true;
});

app.on("activate", () => {
  // Startup creates the first window itself.
  if (startupDone && !BrowserWindow.getAllWindows().length) void createWindow({ document: { circular: true } });
});

app.on("will-quit", (event) => {
  // A save made just before quitting (Save in the close prompt) records its checkpoint after
  // replying; quitting waits a little for it rather than leaving the version out of the history.
  if (checkpointsFlushed || !pendingCheckpoints.size) return;
  event.preventDefault();
  checkpointsFlushed = true;
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, CHECKPOINT_FLUSH_TIMEOUT_MS));
  void Promise.race([Promise.allSettled([...pendingCheckpoints]), timeout]).then(() => app.quit());
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

async function createWindow(launchContext: LaunchContext, openedFrom?: string): Promise<BrowserWindow> {
  const sourcePath = launchContext.filePath ?? openedFrom;
  if (sourcePath) {
    const existing = findWindowByPath(sourcePath);
    if (existing) {
      bringToFront(existing.browserWindow);
      return existing.browserWindow;
    }
  }

  const state = windowStateKeeper({ defaultWidth: 1000, defaultHeight: 800 });
  // Every window restores the same saved position, so later ones step away from the one in front.
  const front = focusedWindow()?.getBounds();
  const browserWindow = new BrowserWindow({
    x: front ? front.x + WINDOW_CASCADE_OFFSET : state.x,
    y: front ? front.y + WINDOW_CASCADE_OFFSET : state.y,
    width: state.width,
    height: state.height,
    show: false,
    backgroundColor: currentWindowBackground(),
    // macOS shows the application menu in the system menu bar. On Windows and Linux it would be
    // drawn inside the window, right above the editor's own File/Edit/View menu bar, so it stays
    // attached (its keyboard accelerators keep working) but is never shown.
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });
  state.manage(browserWindow);
  if (process.platform !== "darwin") browserWindow.setMenuBarVisibility(false);
  const webContentsId = browserWindow.webContents.id;
  const record: WindowRecord = {
    browserWindow,
    launchContext,
    alignmentService: new AlignmentService(undefined, new ExternalAligners({
      root: alignerRoot(),
      platform: process.platform
    })),
    primer3Service: new Primer3Service(app, applicationRoot),
    openedFrom,
    saveDirectory: undefined,
    edited: launchContext.initiallyUnsaved === true,
    documentGeneration: 0,
    saveQueue: Promise.resolve(),
    closeApproved: false,
    closeAfterSave: false,
    closePromptOpen: false,
    saveRequestTimer: undefined
  };
  windows.set(webContentsId, record);

  browserWindow.once("ready-to-show", () => browserWindow.show());
  browserWindow.on("close", (event) => {
    if (!record.edited || record.closeApproved) return;
    event.preventDefault();
    void confirmClose(record);
  });
  browserWindow.on("closed", () => {
    clearTimeout(record.saveRequestTimer);
    record.alignmentService.cancelAll();
    record.primer3Service.cancelAll();
    windows.delete(webContentsId);
    if (quitRequested) setImmediate(() => app.quit());
  });
  // The editor never opens windows of its own; its help and documentation links go to the browser.
  browserWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  browserWindow.webContents.on("preload-error", (_event, preloadPath, error) => {
    console.error(`Preload failed: ${preloadPath}`, error);
  });
  // A renderer that goes away cannot acknowledge a save from the close prompt.
  browserWindow.webContents.on("render-process-gone", () => abandonClose(record));
  browserWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  browserWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());
  browserWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (isAllowedRendererUrl(targetUrl)) return;
    event.preventDefault();
    if (isExternalWebUrl(targetUrl)) void shell.openExternal(targetUrl);
  });

  const developmentUrl = process.env.VITE_DEV_SERVER_URL;
  if (developmentUrl) await browserWindow.loadURL(developmentUrl);
  else await browserWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  return browserWindow;
}

/** Opens a file in a window of its own. Returns why it could not be opened, if it could not. */
async function openPath(requestedPath: string): Promise<string | undefined> {
  try {
    const filePath = await canonicalPath(requestedPath);
    const existing = findWindowByPath(filePath);
    if (existing) {
      bringToFront(existing.browserWindow);
      return undefined;
    }
    const { documents, warnings } = await parseSequenceFile(filePath);
    const fileName = path.basename(filePath);
    const notices = [...warnings];
    let saveInPlace = canSaveInPlace(filePath);
    if (documents.length > 1) {
      saveInPlace = false;
      notices.push(
        `${fileName} contains ${documents.length} sequences and only the first one is shown. ` +
        "Save will ask for a new file so the others are not overwritten."
      );
    } else if (!saveInPlace) {
      notices.push(
        `${fileName} was opened as a copy because this format cannot be written. ` +
        "Save will ask for a new GenBank, FASTA or JSON file."
      );
    }
    await createWindow(
      {
        document: documents[0]!,
        ...(saveInPlace ? { filePath } : {}),
        ...(notices.length ? { notices } : {})
      },
      saveInPlace ? undefined : filePath
    );
    return undefined;
  } catch (error) {
    return errorMessage(error);
  }
}

async function openPathOrReport(requestedPath: string): Promise<void> {
  const failure = await openPath(requestedPath);
  if (failure) reportOpenFailure(failure);
}

function reportOpenFailure(message: string): void {
  const options = { type: "error" as const, title: "Unable to Open Sequence", message };
  const owner = focusedWindow();
  void (owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options));
}

async function openFilesFromDialog(parent?: BrowserWindow): Promise<void> {
  const startIn = recentDirectory.current();
  const options: Electron.OpenDialogOptions = {
    filters: openFileFilters,
    properties: ["openFile", "multiSelections"],
    ...(startIn ? { defaultPath: startIn } : {})
  };
  const owner = parent ?? focusedWindow();
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths.length) return;
  await recentDirectory.remember(result.filePaths[0]!);
  await Promise.all(result.filePaths.map(openPathOrReport));
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.getLaunchContext, (event) => {
    const record = getRecord(event);
    const context = record.launchContext;
    // Notices describe how the file was opened; a reload must not repeat them.
    if (context.notices) {
      const { notices: _delivered, ...rest } = context;
      record.launchContext = rest;
    }
    return context;
  });

  ipcMain.handle(IPC_CHANNELS.openFiles, async (event) => {
    const record = getRecord(event);
    await openFilesFromDialog(record.browserWindow);
  });

  ipcMain.handle(IPC_CHANNELS.newWindow, async (event) => {
    getRecord(event);
    await createWindow({ document: { circular: true } });
  });

  ipcMain.handle(IPC_CHANNELS.openDocumentInNewWindow, async (event, input: unknown) => {
    getRecord(event);
    const request = parseIpcRequest(openDocumentRequestSchema, input) as OpenDocumentRequest;
    await createWindow({
      document: request.document,
      initiallyUnsaved: true,
      ...(request.notices?.length ? { notices: request.notices } : {})
    });
  });

  ipcMain.handle(IPC_CHANNELS.confirmImport, async (event) => {
    const { browserWindow } = getRecord(event);
    const { response } = await dialog.showMessageBox(browserWindow, {
      type: "warning",
      buttons: ["Save", "Don't Save", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      message: "Save your changes before importing?",
      detail: "Import replaces this document and clears its undo history."
    });
    return response === 0 ? "save" : response === 1 ? "discard" : "cancel";
  });

  ipcMain.handle(IPC_CHANNELS.saveDocument, (event, input: unknown) => {
    const record = getRecord(event);
    const request = parseIpcRequest(saveDocumentRequestSchema, input) as SaveDocumentRequest;
    if (request.forClose) {
      if (!record.closeAfterSave) return { canceled: true };
      clearTimeout(record.saveRequestTimer);
      record.saveRequestTimer = undefined;
    }
    const generation = record.documentGeneration;
    // Resolve the target only when the preceding Save As has finished.
    const saved = record.saveQueue.then(() => saveDocument(record, request, generation));
    record.saveQueue = saved.then(() => undefined, () => undefined);
    return saved;
  });

  ipcMain.handle(IPC_CHANNELS.finishCloseAfterSave, (event, saved: unknown) => {
    const record = getRecord(event);
    if (!record.closeAfterSave) return;
    if (saved !== true || record.edited) {
      abandonClose(record);
      return;
    }
    record.closeAfterSave = false;
    record.browserWindow.close();
  });

  ipcMain.handle(IPC_CHANNELS.setDocumentEdited, (event, edited: unknown) => {
    setEdited(getRecord(event), edited === true);
  });

  ipcMain.handle(IPC_CHANNELS.detachFile, (event) => {
    const record = getRecord(event);
    record.documentGeneration += 1;
    abandonClose(record);
    setEdited(record, true);
    const { filePath, ...rest } = record.launchContext;
    // A window showing a copy (openedFrom) lets go of that file too: it now holds another
    // sequence, so opening the file again must not just bring this window forward.
    const source = filePath ?? record.openedFrom;
    if (!source) return;
    record.saveDirectory = path.dirname(source);
    record.openedFrom = undefined;
    record.launchContext = rest;
  });

  ipcMain.handle(IPC_CHANNELS.designPrimers, async (event, input: unknown) => {
    const record = getRecord(event);
    return record.primer3Service.design(parseIpcRequest(primerDesignRequestSchema, input) as PrimerDesignRequest);
  });

  ipcMain.handle(IPC_CHANNELS.cancelPrimerDesign, (event) => {
    getRecord(event).primer3Service.cancelAll();
  });

  ipcMain.handle(IPC_CHANNELS.runAlignment, async (event, input: unknown) => {
    const record = getRecord(event);
    return record.alignmentService.align(parseIpcRequest(alignmentRequestSchema, input) as AlignmentRequest);
  });

  ipcMain.handle(IPC_CHANNELS.listAlignmentMethods, (event) => {
    return getRecord(event).alignmentService.listMethods();
  });

  ipcMain.handle(IPC_CHANNELS.cancelAlignment, (event) => {
    getRecord(event).alignmentService.cancelAll();
  });

  ipcMain.handle(IPC_CHANNELS.chooseAlignmentFiles, async (event) => {
    const record = getRecord(event);
    const startIn = recentDirectory.current();
    const result = await dialog.showOpenDialog(record.browserWindow, {
      filters: alignmentFileFilters,
      properties: ["openFile", "multiSelections"],
      ...(startIn ? { defaultPath: startIn } : {})
    });
    if (result.canceled || !result.filePaths.length) return [];
    await recentDirectory.remember(result.filePaths[0]!);
    const groups = await Promise.all(
      result.filePaths.map(async (filePath) => ({ filePath, ...(await parseSequenceFile(filePath)) }))
    );
    return groups.flatMap(({ filePath, documents, warnings }) =>
      documents.map((document, index) => ({
        filePath,
        document,
        ...(index === 0 && warnings.length ? { warnings } : {})
      }))
    );
  });

  ipcMain.handle(IPC_CHANNELS.listRevisions, async (event) => {
    const filePath = getRecord(event).launchContext.filePath;
    return filePath ? historyService.list(filePath) : [];
  });

  ipcMain.handle(IPC_CHANNELS.getRevision, async (event, revisionId: unknown) => {
    const filePath = getRecord(event).launchContext.filePath;
    if (!filePath || typeof revisionId !== "string") return null;
    return historyService.get(filePath, revisionId);
  });

  ipcMain.handle(IPC_CHANNELS.getPreferences, (event) => {
    getRecord(event);
    return preferencesService.get();
  });

  ipcMain.handle(IPC_CHANNELS.setPreferences, (event, input: unknown) => {
    getRecord(event);
    return updatePreferences(parseIpcRequest(preferencesPatchSchema, input) as Partial<AppPreferences>);
  });

  ipcMain.handle(IPC_CHANNELS.getUpdateStatus, (event) => {
    getRecord(event);
    // A window opened (or reloaded) after "Update downloaded" was announced still offers Restart.
    return lastUpdateStatus?.state === "downloaded" ? lastUpdateStatus : null;
  });

  ipcMain.handle(IPC_CHANNELS.closeWindow, (event) => {
    // Goes through the window's close handler, which asks about unsaved changes.
    getRecord(event).browserWindow.close();
  });

  ipcMain.handle(IPC_CHANNELS.restartForUpdate, async (event) => {
    const record = getRecord(event);
    if (!updateDownloaded) return;
    // quitAndInstall starts the installer before any window is asked about its changes, and the
    // installer then closes the app, so unsaved work has to be dealt with first.
    const unsaved = [...windows.values()].filter(({ edited }) => edited).length;
    if (unsaved) {
      await dialog.showMessageBox(record.browserWindow, {
        type: "warning",
        buttons: ["OK"],
        message: "Save your changes before restarting.",
        detail: `${unsaved === 1 ? "A window has" : `${unsaved} windows have`} unsaved changes. ` +
          "Save or close them, then choose Restart again."
      });
      return;
    }
    autoUpdater.quitAndInstall();
  });
}

async function saveDocument(
  record: WindowRecord,
  request: SaveDocumentRequest,
  generation: number
): Promise<SaveDocumentResult> {
  const stillCurrent = () => generation === record.documentGeneration && !record.browserWindow.isDestroyed();
  if (!stillCurrent()) return { canceled: true };
  let filePath = record.launchContext.filePath;

  if (request.mode === "saveAs" || !filePath) {
    const suggestedName = `${fileNameForSequence(request.document.name)}.gb`;
    const result = await dialog.showSaveDialog(record.browserWindow, {
      filters: saveFileFilters(request.document.isProtein === true),
      title: suggestedName,
      defaultPath: filePath ?? suggestedSavePath(record, suggestedName),
      buttonLabel: request.mode === "saveAs" ? "Save file as" : "Save file"
    });
    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }
    const chosenPath = await canonicalPath(result.filePath);
    filePath = writableSavePath(chosenPath);
    // The dialog only asked about replacing the name that was typed, not the one used instead.
    if (filePath !== chosenPath && existsSync(filePath)) {
      throw new Error(
        `${path.basename(chosenPath)} is not a format that can be written, and ${path.basename(filePath)} ` +
        "already exists. Choose a name ending in .gb, .fasta or .json."
      );
    }
  }

  if (!stillCurrent()) return { canceled: true };
  const owner = findWindowByPath(filePath);
  if (owner && owner !== record) {
    throw new Error(
      `${path.basename(filePath)} is open in another window. Close that window first, or choose another name.`
    );
  }
  // Keep the ownership check and reservation synchronous.
  const key = comparablePath(filePath);
  pendingWrites.set(key, record);
  try {
    if (request.mode === "saveAs" || !record.launchContext.filePath) await recentDirectory.remember(filePath);
    if (isAnnotationOnlyFormat(filePath)) {
      // BED lists the annotations and nothing else. Treating it as the window's file made
      // every later Save write BED again and let the window close without the sequence saved.
      await atomicWriteSequenceDocument(request.document, filePath);
      return {
        canceled: false,
        filePath,
        exported: true,
        warning: "BED files hold only the annotations, so the sequence itself was not saved. " +
          "Use Save As with GenBank to save it."
      };
    }

    const documentName = documentNameFromPath(filePath);
    const document = { ...request.document, name: documentName };
    await atomicWriteSequenceDocument(document, filePath);
    const lostAnnotations = isSequenceOnlyFormat(filePath) ? countAnnotations(document) : 0;
    if (stillCurrent()) {
      record.launchContext = { document, filePath, initiallyUnsaved: lostAnnotations > 0 };
      if (lostAnnotations) setEdited(record, true);
      record.openedFrom = undefined;
      record.saveDirectory = undefined;
    }
    // Recorded after replying: the file is on disk, and a large document's checkpoint must
    // neither hold up the save nor report it as failed.
    const savedPath = filePath;
    const checkpoint: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => historyService.record(savedPath, document))
      .then(() => undefined, (error: unknown) => {
        console.warn(`Could not record a version checkpoint: ${errorMessage(error)}`);
      })
      .finally(() => pendingCheckpoints.delete(checkpoint));
    pendingCheckpoints.add(checkpoint);

    const warning = lostAnnotations
      ? `FASTA files store only the sequence, so ${lostAnnotations} annotation(s) were not saved. ` +
        "Use Save As and choose GenBank to keep them."
      : undefined;
    return { canceled: false, filePath, documentName, ...(warning ? { warning } : {}) };
  } finally {
    pendingWrites.delete(key);
  }
}

function getRecord(event: IpcMainInvokeEvent): WindowRecord {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("IPC request was not sent by the top-level application frame.");
  }
  if (!isAllowedRendererUrl(event.senderFrame.url)) {
    throw new Error("IPC request came from an untrusted renderer URL.");
  }
  const record = windows.get(event.sender.id);
  if (!record) throw new Error("The requesting window is no longer registered.");
  return record;
}

function setEdited(record: WindowRecord, edited: boolean): void {
  record.edited = edited;
  // macOS marks the close button of a window with unsaved changes.
  if (process.platform === "darwin" && !record.browserWindow.isDestroyed()) {
    record.browserWindow.setDocumentEdited(edited);
  }
}

/** A close that was waiting for a save did not happen; a pending quit stops with it. */
function abandonClose(record: WindowRecord): void {
  clearTimeout(record.saveRequestTimer);
  record.saveRequestTimer = undefined;
  if (record.closeAfterSave) quitRequested = false;
  record.closeAfterSave = false;
}

function suggestedSavePath(record: WindowRecord, suggestedName: string): string {
  if (record.openedFrom) {
    const folder = path.dirname(record.openedFrom);
    const baseName = documentNameFromPath(record.openedFrom);
    const suggestion = path.join(folder, `${baseName}.gb`);
    // A copy of a multi-record "plasmids.gb" must not be offered that very file again:
    // accepting the suggestion would replace all of its records with this one.
    return suggestion.toLowerCase() === record.openedFrom.toLowerCase()
      ? path.join(folder, `${baseName}_${suggestedName}`)
      : suggestion;
  }
  return path.join(record.saveDirectory ?? recentDirectory.current() ?? app.getPath("downloads"), suggestedName);
}

/**
 * The editor's Export commands (GenBank, FASTA, JSON, images) arrive as downloads. Their save
 * dialog starts in the last used folder too, and the folder chosen there is remembered.
 */
function rememberExportDirectory(): void {
  session.defaultSession.on("will-download", (_event, item) => {
    const startIn = recentDirectory.current();
    if (startIn) item.setSaveDialogOptions({ defaultPath: path.join(startIn, item.getFilename()) });
    item.once("done", (_done, state) => {
      const savedTo = item.getSavePath();
      if (state === "completed" && savedTo) void recentDirectory.remember(savedTo);
    });
  });
}

/**
 * Closing and quitting pass through here before changes are dropped. Installing an update does
 * not: its installer starts first, so restartForUpdate refuses while a window has changes.
 */
async function confirmClose(record: WindowRecord): Promise<void> {
  if (record.closePromptOpen || record.closeAfterSave) return;
  record.closePromptOpen = true;
  try {
    const { browserWindow } = record;
    if (browserWindow.isMinimized()) browserWindow.restore();
    browserWindow.show();
    const name = browserWindow.getTitle().replace(/^.*? -- /, "") || "this sequence";
    const { response } = await dialog.showMessageBox(browserWindow, {
      type: "warning",
      buttons: ["Save", "Don't Save", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      message: `Do you want to save the changes you made to ${name}?`,
      detail: "Your changes will be lost if you don't save them."
    });
    if (browserWindow.isDestroyed()) return;
    if (response === 0) {
      if (browserWindow.webContents.isCrashed()) {
        // Nothing is left in the page to save; waiting for it would leave the close pending
        // until some later save, which would then close the window unexpectedly.
        quitRequested = false;
        await dialog.showMessageBox(browserWindow, {
          type: "error",
          message: "The changes cannot be saved because this window stopped responding.",
          detail: "Reload the window to continue working, or close it with Don't Save."
        });
        return;
      }
      record.closeAfterSave = true;
      browserWindow.webContents.send(IPC_CHANNELS.nativeCommand, "save" satisfies NativeCommand);
      // A page that hangs without crashing never asks to save. Left pending, the close would
      // happen on some later, unrelated save instead.
      clearTimeout(record.saveRequestTimer);
      record.saveRequestTimer = setTimeout(() => {
        record.saveRequestTimer = undefined;
        if (!record.closeAfterSave || browserWindow.isDestroyed()) return;
        abandonClose(record);
        void dialog.showMessageBox(browserWindow, {
          type: "error",
          message: "This window did not respond to Save, so the changes were not saved.",
          detail: "Try saving again. If the window stays unresponsive, reload it or close it with Don't Save."
        });
      }, SAVE_REQUEST_TIMEOUT_MS);
    } else if (response === 1) {
      record.closeApproved = true;
      browserWindow.close();
    } else {
      quitRequested = false;
    }
  } finally {
    record.closePromptOpen = false;
  }
}

/** Reloading shows the last saved document again, so it asks before dropping unsaved changes. */
async function reloadWindow(target: BaseWindow | undefined, ignoreCache: boolean): Promise<void> {
  const record = [...windows.values()].find(({ browserWindow }) => browserWindow === (target ?? focusedWindow()));
  if (!record) return;
  if (record.edited) {
    const { response } = await dialog.showMessageBox(record.browserWindow, {
      type: "warning",
      buttons: ["Reload", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "Reload and discard unsaved changes?",
      detail: "Reloading shows the last saved version of this sequence."
    });
    if (response !== 0 || record.browserWindow.isDestroyed()) return;
  }
  abandonClose(record);
  setEdited(record, record.launchContext.initiallyUnsaved === true);
  if (ignoreCache) record.browserWindow.webContents.reloadIgnoringCache();
  else record.browserWindow.webContents.reload();
}

function configureAutoUpdater(): void {
  const send = (status: UpdateStatus): void => {
    lastUpdateStatus = status;
    for (const { browserWindow } of windows.values()) {
      browserWindow.webContents.send(IPC_CHANNELS.updateStatus, status);
    }
  };
  let updateFound = false;
  autoUpdater.on("checking-for-update", () => send({ state: "checking" }));
  autoUpdater.on("update-available", (info) => {
    updateFound = true;
    send({ state: "available", version: info.version });
  });
  autoUpdater.on("update-not-available", () => send({ state: "not-available" }));
  autoUpdater.on("download-progress", ({ percent }) => send({ state: "progress", percent }));
  autoUpdater.on("update-downloaded", (info) => {
    updateDownloaded = true;
    send({ state: "downloaded", version: info.version });
  });
  autoUpdater.on("error", (error) => {
    // electron-updater errors carry the full HTTP response and stack trace. A failed check
    // (offline, a release without update metadata, GitHub rate limits) is not something the
    // user can act on, so it is only logged; a failed download gets a short notice.
    console.warn(`Update ${updateFound ? "download" : "check"} failed: ${error.message}`);
    send(updateFound ? { state: "error", message: "download-failed" } : { state: "not-available" });
  });
  if (app.isPackaged && canUpdateInPlace()) void autoUpdater.checkForUpdatesAndNotify();
}

/**
 * Only the Windows installer and the Linux AppImage update themselves. Releases ship one DMG
 * per Mac architecture and no updater ZIP (and unsigned Mac builds cannot install updates), and
 * .deb installs are owned by the system package manager, so those users download new releases.
 */
function canUpdateInPlace(): boolean {
  if (process.platform === "win32") return true;
  return process.platform === "linux" && Boolean(process.env.APPIMAGE);
}

async function updatePreferences(patch: Partial<AppPreferences>): Promise<AppPreferences> {
  const preferences = await preferencesService.update(patch);
  if (patch.theme) applyTheme(preferences.theme);
  for (const { browserWindow } of windows.values()) {
    browserWindow.webContents.send(IPC_CHANNELS.preferencesChanged, preferences);
  }
  return preferences;
}

/**
 * nativeTheme drives prefers-color-scheme in every renderer, native dialogs and menus,
 * so "system" follows the OS live and explicit choices override it everywhere at once.
 */
function applyTheme(theme: ThemeMode): void {
  nativeTheme.themeSource = theme;
  installApplicationMenu({
    createNewWindow: () => void createWindow({ document: { circular: true } }),
    openFiles: () => openFilesFromDialog(focusedWindow()),
    openPrimerDesign: () => sendNativeCommand("primer-design"),
    reloadWindow: (target, ignoreCache) => void reloadWindow(target, ignoreCache),
    theme,
    setTheme: (next) => void updatePreferences({ theme: next })
  });
}

/** Bundled MAFFT, MUSCLE and Clustal Omega for this platform (see scripts/prepare-aligners.js). */
function alignerRoot(): string {
  if (process.env.OVE_ALIGNERS_DIR) return process.env.OVE_ALIGNERS_DIR;
  const resourceRoot = app.isPackaged ? process.resourcesPath : applicationRoot;
  return path.join(resourceRoot, "bin", "aligners", `${process.platform}-${process.arch}`);
}

function currentWindowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light;
}

function bringToFront(browserWindow: BrowserWindow | undefined): void {
  if (!browserWindow || browserWindow.isDestroyed()) return;
  if (browserWindow.isMinimized()) browserWindow.restore();
  browserWindow.show();
  browserWindow.focus();
}

function sendNativeCommand(command: NativeCommand): void {
  focusedWindow()?.webContents.send(IPC_CHANNELS.nativeCommand, command);
}

function findWindowByPath(filePath: string): WindowRecord | undefined {
  const normalized = comparablePath(filePath);
  const writer = pendingWrites.get(normalized);
  if (writer) return writer;
  return [...windows.values()].find(({ launchContext, openedFrom }) => {
    const sourcePath = launchContext.filePath ?? openedFrom;
    return sourcePath !== undefined && comparablePath(sourcePath) === normalized;
  });
}

/**
 * A path as the file system compares it. realpath already settles the spelling of a file that
 * exists; a Save As target that does not exist yet is matched here, and on macOS and Windows
 * "Plasmid.gb" and "plasmid.gb" are one file, so a window must not be bound to each.
 */
function comparablePath(filePath: string): string {
  const normalized = path.normalize(filePath);
  return process.platform === "linux" ? normalized : normalized.toLowerCase();
}

function isAllowedRendererUrl(targetUrl: string): boolean {
  const developmentUrl = process.env.VITE_DEV_SERVER_URL;
  if (developmentUrl) {
    try {
      return new URL(targetUrl).origin === new URL(developmentUrl).origin;
    } catch {
      return false;
    }
  }
  return isFileUrlOf(targetUrl, path.join(__dirname, "../renderer/index.html"));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
