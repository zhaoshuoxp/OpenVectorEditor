import { BrowserWindow, Menu, type BaseWindow, type MenuItemConstructorOptions } from "electron";
import type { ThemeMode } from "@ove/contracts";

interface MenuActions {
  createNewWindow(): void;
  openFiles(): Promise<void>;
  openPrimerDesign(): void;
  /** Replaces the built-in reload roles, which drop unsaved changes without asking. */
  reloadWindow(target: BaseWindow | undefined, ignoreCache: boolean): void;
  theme: ThemeMode;
  setTheme(theme: ThemeMode): void;
}

const THEME_LABELS: Record<ThemeMode, string> = {
  system: "Use System Setting",
  light: "Light",
  dark: "Dark"
};

export function installApplicationMenu(actions: MenuActions): void {
  const template = process.platform === "darwin" ? macTemplate(actions) : defaultTemplate(actions);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function appearanceSubmenu(actions: MenuActions): MenuItemConstructorOptions[] {
  return (Object.keys(THEME_LABELS) as ThemeMode[]).map((theme) => ({
    label: THEME_LABELS[theme],
    type: "radio" as const,
    checked: actions.theme === theme,
    click: () => actions.setTheme(theme)
  }));
}

/**
 * macOS always shows the application menu at the top of the screen, while the document
 * commands (File, Edit, View, Tools, Help) live in the editor's own menu bar inside the
 * window. Showing both would list every menu twice, so the system menu only carries the
 * app and window menus. The document shortcuts stay registered as hidden items, which
 * macOS still triggers (acceleratorWorksWhenHidden defaults to true there).
 */
function macTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  const hidden = (item: MenuItemConstructorOptions): MenuItemConstructorOptions => ({
    ...item,
    visible: false,
    acceleratorWorksWhenHidden: true
  });
  return [
    {
      label: "OVE",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Appearance", submenu: appearanceSubmenu(actions) },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" }
      ]
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "front" },
        { type: "separator" },
        { role: "window" },
        hidden({ label: "New Window", accelerator: "CmdOrCtrl+N", click: actions.createNewWindow }),
        hidden({ label: "Open", accelerator: "CmdOrCtrl+O", click: () => void actions.openFiles() }),
        hidden({ role: "close" }),
        // Without these items macOS does not deliver the shortcuts to text boxes at all.
        hidden({ role: "undo" }),
        hidden({ role: "redo" }),
        hidden({ role: "cut" }),
        hidden({ role: "copy" }),
        hidden({ role: "paste" }),
        hidden({ role: "selectAll" }),
        hidden(reloadItem(actions, false)),
        hidden({ role: "toggleDevTools" })
      ]
    }
  ];
}

function reloadItem(actions: MenuActions, ignoreCache: boolean): MenuItemConstructorOptions {
  return {
    label: ignoreCache ? "Force Reload" : "Reload",
    accelerator: ignoreCache ? "CmdOrCtrl+Shift+R" : "CmdOrCtrl+R",
    click: (_item, target) => actions.reloadWindow(target, ignoreCache)
  };
}

/** Windows and Linux: attached for its accelerators, but the menu bar itself is hidden. */
function defaultTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  return [
    {
      label: "File",
      submenu: [
        { label: "New File", accelerator: "CmdOrCtrl+N", click: actions.createNewWindow },
        { label: "Open", accelerator: "CmdOrCtrl+O", click: () => void actions.openFiles() },
        { type: "separator" },
        // Goes through the window's own close handler, which asks about unsaved changes.
        { role: "close", label: "Close Window" },
        { type: "separator" },
        { role: "quit" }
      ]
    },
    {
      label: "Edit",
      submenu: [{ role: "cut" }, { role: "copy" }, { role: "paste" }]
    },
    {
      label: "View",
      submenu: [
        reloadItem(actions, false),
        reloadItem(actions, true),
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { label: "Appearance", submenu: appearanceSubmenu(actions) },
        { type: "separator" },
        { role: "togglefullscreen" }
      ]
    },
    {
      label: "Tools",
      submenu: [{ label: "Primer Design", click: actions.openPrimerDesign }]
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }]
    }
  ];
}

export function focusedWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}
