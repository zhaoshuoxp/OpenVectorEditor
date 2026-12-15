import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

let application: ElectronApplication;
let page: Page;

function toolbarButton(toolName: string) {
  return page.locator(`.ve-tool-container-${toolName}`).getByRole("button").first();
}

test.beforeAll(async () => {
  application = await electron.launch({
    args: [
      path.resolve("."),
      path.resolve("pA11990.gb"),
      "--no-sandbox",
      `--user-data-dir=${path.resolve("test-results/e2e-user-data")}`
    ],
    env: { ...process.env, NODE_ENV: "test" },
    // Playwright forces prefers-color-scheme: light by default, which hid the OS theme from
    // the "follows the system setting" test on machines running in dark mode.
    colorScheme: null
  });
  page = await application.firstWindow();
  await page.locator(".veEditor").waitFor({ state: "visible" });
});

test.afterAll(async () => {
  await application?.close();
});

test("keeps the native application menu and editor menu", async () => {
  const nativeMenu = await application.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.items.map((item) => ({
      label: item.label,
      submenu: item.submenu?.items.map((child) => child.label)
    }))
  );
  if (process.platform === "darwin") {
    // The system menu keeps only the app and window menus; documents use the editor's menu bar.
    expect(nativeMenu?.map(({ label }) => label)).toEqual(["OVE", "Window"]);
    expect(nativeMenu?.find(({ label }) => label === "Window")?.submenu).toEqual(
      expect.arrayContaining(["New Window", "Open"])
    );
  } else {
    expect(nativeMenu?.map(({ label }) => label)).toEqual(expect.arrayContaining(["File", "Edit", "View", "Tools", "Window"]));
    expect(nativeMenu?.find(({ label }) => label === "Tools")?.submenu).toContain("Primer Design");
  }

  const editorMenu = page.locator(".veMenuBarContainer");
  await expect(editorMenu).toContainText("File");
  await expect(editorMenu).toContainText("Edit");
  await expect(editorMenu).toContainText("View");
  await expect(editorMenu).toContainText("Tools");
  await expect(editorMenu).toContainText("Help");
});

test("defaults the circular label size to 125%", async () => {
  expect(await page.evaluate(() => window.localStorage.getItem("labelSize"))).toBe("10");
  const editorMenu = page.locator(".veMenuBarContainer");
  await editorMenu.getByRole("button", { name: "View" }).click();
  // Blueprint opens submenus on a hover delay that is longer on a cold start, so retry each hop.
  const openSubmenu = async (parent: RegExp, child: RegExp) => {
    const childItem = page.locator(".bp3-menu-item").filter({ hasText: child });
    await expect(async () => {
      await page.locator(".bp3-menu-item").filter({ hasText: parent }).hover();
      await expect(childItem.first()).toBeVisible({ timeout: 1_000 });
    }).toPass();
  };
  await openSubmenu(/^Labels/, /^Circular Label Size/);
  await openSubmenu(/^Circular Label Size/, /^125%$/);
  const checked = page.locator(".bp3-menu-item").filter({ has: page.locator(".bp3-icon-small-tick") });
  await expect(checked.filter({ hasText: /^125%$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
});

test("keeps the required toolbar order", async () => {
  const expectedOrder = [
    "saveTool", "downloadTool", "importTool", "undoTool", "redoTool", "cutsiteTool",
    "featureTool", "alignmentTool", "versionHistoryTool", "orfTool", "editTool", "findTool",
    "visibilityTool", "oligoTool", "cloneWizardTool"
  ];
  const actualOrder = await page.locator(".veToolbarItemOuter").evaluateAll((items) =>
    items.map((item) => [...item.classList]
      .find((className) => className.startsWith("ve-tool-container-"))
      ?.replace("ve-tool-container-", ""))
      .filter(Boolean)
  );
  expect(actualOrder).toEqual(expectedOrder);
});

test("opens Primer Design and preserves its interaction flow", async () => {
  await toolbarButton("oligoTool").click();
  const panel = page.getByRole("region", { name: "Primer Design" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Template Sequence")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Use Selection" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Use Full Vector" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Design Primers" })).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toBeHidden();
});

test("opens local alignment and local version history", async () => {
  await toolbarButton("alignmentTool").click();
  await expect(page.getByRole("region", { name: "Alignment" })).toContainText("Create Alignment");
  await page.getByRole("region", { name: "Alignment" }).getByRole("button", { name: "Close" }).click();

  await toolbarButton("versionHistoryTool").click();
  await expect(page.getByRole("region", { name: "Version History" })).toContainText("Saved Checkpoints");
  await page.getByRole("region", { name: "Version History" }).getByRole("button", { name: "Close" }).click();
});

test("shows a finished alignment in its own editor tab", async () => {
  await application.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, path.resolve("pA11990.gb"));
  await toolbarButton("alignmentTool").click();
  const panel = page.getByRole("region", { name: "Alignment" });
  await panel.getByRole("button", { name: "Add Files…" }).click();
  await expect(panel).toContainText("Added 1 sequence(s).");
  await panel.getByRole("button", { name: "Create Alignment" }).click();
  await expect(panel).toBeHidden({ timeout: 60_000 });

  const alignmentTab = page.locator(".veTabActive").filter({ hasText: "pA11990 Alignment" });
  await expect(alignmentTab).toBeVisible();
  await expect(page.getByText("Multiple Sequence Alignment · BioMSA")).toBeVisible();
  await alignmentTab.locator(".bp3-icon-small-cross").click();
  await expect(alignmentTab).toBeHidden();
});

for (const [method, label] of [["mafft", "MAFFT"], ["muscle", "MUSCLE"], ["clustalo", "Clustal Omega"]] as const) {
  test(`aligns with the bundled ${label} when it is included`, async () => {
    await application.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, path.resolve("pA11990.gb"));
    await toolbarButton("alignmentTool").click();
    const panel = page.getByRole("region", { name: "Alignment" });
    const option = panel.getByLabel("Alignment algorithm").locator(`option[value="${method}"]`);
    await option.waitFor({ state: "attached" });
    const included = !(await option.evaluate((element) => (element as HTMLOptionElement).disabled));
    if (!included) {
      await panel.getByRole("button", { name: "Close Alignment" }).click();
      test.skip(true, `${label} is not prepared under bin/aligners`);
    }
    await panel.getByLabel("Alignment algorithm").selectOption(method);
    await panel.getByRole("button", { name: "Add Files…" }).click();
    await expect(panel).toContainText("Added 1 sequence(s).");
    await panel.getByRole("button", { name: "Create Alignment" }).click();
    await expect(panel).toBeHidden({ timeout: 120_000 });

    await expect(page.getByText(`Multiple Sequence Alignment · ${label}`)).toBeVisible();
    const alignmentTab = page.locator(".veTabActive").filter({ hasText: "pA11990 Alignment" });
    await alignmentTab.locator(".bp3-icon-small-cross").click();
    await expect(alignmentTab).toBeHidden();
  });
}

test("lists the document menus only once, inside the window", async () => {
  const visible = await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.isMenuBarVisible()
  );
  if (process.platform !== "darwin") expect(visible).toBe(false);
  else {
    const systemMenus = await application.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!.items.filter((item) => item.visible).map((item) => item.label)
    );
    expect(systemMenus).toEqual(["OVE", "Window"]);
  }
  await page.locator(".veMenuBarContainer").getByRole("button", { name: "File" }).click();
  await expect(page.locator(".bp3-menu-item").filter({ hasText: /^New Window/ })).toBeVisible();
  await expect(page.locator(".bp3-menu-item").filter({ hasText: /^Open…/ })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("draws Export with an outgoing arrow and Import with an incoming one", async () => {
  const arrowTip = (tool: string) =>
    page.locator(`.ve-tool-container-${tool} svg path`).first().evaluate(
      // Blueprint's glyphs start at the arrow head: near the top for "export", low for "import".
      (path) => (path as SVGPathElement).getPointAtLength(0).y
    );
  expect(await arrowTip("downloadTool")).toBeLessThan(await arrowTip("importTool"));
});

test("keeps updater errors out of the window and shows only a short notice", async () => {
  const sendStatus = (status: unknown) => application.evaluate(({ BrowserWindow }, value) => {
    BrowserWindow.getAllWindows()[0]!.webContents.send("desktop:update-status", value);
  }, status);
  const notification = page.locator("#notification");

  await sendStatus({ state: "checking" });
  await sendStatus({ state: "not-available" });
  await expect(notification).toBeHidden();

  await sendStatus({ state: "error", message: `HttpError: 404 ${"x".repeat(4000)} at createHttpError (httpExecutor.js:53:12)` });
  await expect(notification).toBeVisible();
  await expect(notification).toContainText("could not be downloaded");
  await expect(notification).not.toContainText("HttpError");
  expect((await notification.innerText()).length).toBeLessThan(200);
  await notification.getByRole("button", { name: "Dismiss update notification" }).click();
  await expect(notification).toBeHidden();
});

test("persists the theme choice and follows the system setting", async () => {
  const themeSwitch = page.getByRole("radiogroup", { name: "Theme" });
  const nativeThemeSource = () => application.evaluate(({ nativeTheme }) => nativeTheme.themeSource);

  await themeSwitch.getByRole("radio", { name: "Dark theme" }).click();
  await expect(page.locator("body")).toHaveClass(/bp3-dark/);
  await expect.poll(nativeThemeSource).toBe("dark");
  await page.reload();
  await page.locator(".veEditor").waitFor();
  await expect(page.locator("body")).toHaveClass(/bp3-dark/);
  await expect(themeSwitch.getByRole("radio", { name: "Dark theme" })).toHaveAttribute("aria-checked", "true");

  await themeSwitch.getByRole("radio", { name: "Light theme" }).click();
  await expect(page.locator("body")).not.toHaveClass(/bp3-dark/);
  await expect.poll(nativeThemeSource).toBe("light");

  await themeSwitch.getByRole("radio", { name: "Use system theme" }).click();
  await expect.poll(nativeThemeSource).toBe("system");
  const systemIsDark = await application.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  await expect(page.locator("body")).toHaveClass(systemIsDark ? /bp3-dark/ : /^(?!.*bp3-dark)/);

  const appearanceMenu = await application.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.items
      .find((item) => item.label === (process.platform === "darwin" ? "OVE" : "View"))?.submenu?.items
      .find((item) => item.label === "Appearance")?.submenu?.items
      .map((item) => ({ label: item.label, checked: item.checked }))
  );
  expect(appearanceMenu).toEqual([
    { label: "Use System Setting", checked: true },
    { label: "Light", checked: false },
    { label: "Dark", checked: false }
  ]);
});

for (const viewport of [
  { width: 1000, height: 800, name: "1000x800" },
  { width: 1366, height: 768, name: "1366x768" },
  { width: 680, height: 720, name: "narrow" }
]) {
  test(`visual compatibility ${viewport.name}`, async () => {
    test.skip(!process.env.OVE_VISUAL_BASELINE, "Set OVE_VISUAL_BASELINE=1 after approving platform goldens.");
    await application.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, viewport);
    await page.locator(".veEditor").waitFor();
    await expect(page).toHaveScreenshot(`editor-${viewport.name}.png`, {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.005,
      mask: [page.locator(".bp3-toast-container"), page.locator(".ove-menu-toast")]
    });
  });
}
