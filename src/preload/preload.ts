import { contextBridge, ipcRenderer } from "electron";
import {
  type AppPreferences,
  type DesktopApi,
  type NativeCommand,
  type UpdateStatus
} from "@ove/contracts";
import { IPC_CHANNELS } from "@ove/contracts/ipc";

const desktopApi: DesktopApi = {
  getLaunchContext: () => ipcRenderer.invoke(IPC_CHANNELS.getLaunchContext),
  openFiles: () => ipcRenderer.invoke(IPC_CHANNELS.openFiles),
  newWindow: () => ipcRenderer.invoke(IPC_CHANNELS.newWindow),
  openDocumentInNewWindow: (request) => ipcRenderer.invoke(IPC_CHANNELS.openDocumentInNewWindow, request),
  saveDocument: (request) => ipcRenderer.invoke(IPC_CHANNELS.saveDocument, request),
  confirmImport: () => ipcRenderer.invoke(IPC_CHANNELS.confirmImport),
  finishCloseAfterSave: (saved) => ipcRenderer.invoke(IPC_CHANNELS.finishCloseAfterSave, saved),
  designPrimers: (request) => ipcRenderer.invoke(IPC_CHANNELS.designPrimers, request),
  cancelPrimerDesign: () => ipcRenderer.invoke(IPC_CHANNELS.cancelPrimerDesign),
  runAlignment: (request) => ipcRenderer.invoke(IPC_CHANNELS.runAlignment, request),
  cancelAlignment: () => ipcRenderer.invoke(IPC_CHANNELS.cancelAlignment),
  chooseAlignmentFiles: () => ipcRenderer.invoke(IPC_CHANNELS.chooseAlignmentFiles),
  listAlignmentMethods: () => ipcRenderer.invoke(IPC_CHANNELS.listAlignmentMethods),
  listRevisions: () => ipcRenderer.invoke(IPC_CHANNELS.listRevisions),
  getRevision: (id) => ipcRenderer.invoke(IPC_CHANNELS.getRevision, id),
  getPreferences: () => ipcRenderer.invoke(IPC_CHANNELS.getPreferences),
  setPreferences: (preferences) => ipcRenderer.invoke(IPC_CHANNELS.setPreferences, preferences),
  restartForUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.restartForUpdate),
  getUpdateStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getUpdateStatus),
  closeWindow: () => ipcRenderer.invoke(IPC_CHANNELS.closeWindow),
  setDocumentEdited: (edited) => ipcRenderer.invoke(IPC_CHANNELS.setDocumentEdited, edited),
  detachFile: () => ipcRenderer.invoke(IPC_CHANNELS.detachFile),
  onNativeCommand: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, command: NativeCommand): void => listener(command);
    ipcRenderer.on(IPC_CHANNELS.nativeCommand, wrapped);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.nativeCommand, wrapped);
  },
  onUpdateStatus: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, status: UpdateStatus): void => listener(status);
    ipcRenderer.on(IPC_CHANNELS.updateStatus, wrapped);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.updateStatus, wrapped);
  },
  onPreferencesChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, preferences: AppPreferences): void => listener(preferences);
    ipcRenderer.on(IPC_CHANNELS.preferencesChanged, wrapped);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.preferencesChanged, wrapped);
  }
};

contextBridge.exposeInMainWorld("desktopApi", desktopApi);
