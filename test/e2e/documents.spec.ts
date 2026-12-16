import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

/**
 * Each test opens its own copy of a document in a temporary folder, so saving never touches
 * the repository's fixtures.
 */
interface Session {
  application: ElectronApplication;
  page: Page;
  pageErrors: string[];
  directory: string;
}

const sessions: Session[] = [];

async function open(files: Record<string, string>, launchFile?: string): Promise<Session> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-e2e-"));
  for (const [name, contents] of Object.entries(files)) await fs.writeFile(path.join(directory, name), contents);
  const application = await electron.launch({
    args: [
      path.resolve("."),
      ...(launchFile ? [path.join(directory, launchFile)] : []),
      "--no-sandbox",
      `--user-data-dir=${path.join(directory, "user-data")}`
    ],
    env: { ...process.env, NODE_ENV: "test" },
    colorScheme: null
  });
  const page = await application.firstWindow();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.locator(".veEditor").waitFor({ state: "visible" });
  // Never the real browser, and never a blocking prompt unless a test asks for one.
  await application.evaluate(({ shell, dialog }) => {
    const state = globalThis as unknown as { opened: string[]; prompts: string[]; promptAnswer: number; saveDialogs: number };
    state.opened = [];
    state.prompts = [];
    state.promptAnswer = 1;
    state.saveDialogs = 0;
    shell.openExternal = async (url: string) => { state.opened.push(url); };
    dialog.showMessageBox = (async (...parameters: unknown[]) => {
      state.prompts.push((parameters[parameters.length - 1] as { message: string }).message);
      return { response: state.promptAnswer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  const session = { application, page, pageErrors, directory };
  sessions.push(session);
  return session;
}

test.afterEach(async () => {
  for (const { application, directory } of sessions.splice(0)) {
    await application.evaluate(() => {
      (globalThis as unknown as { promptAnswer: number }).promptAnswer = 1;
    }).catch(() => undefined);
    await application.close().catch(() => undefined);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const mainState = <Key extends "opened" | "prompts" | "saveDialogs">(application: ElectronApplication, key: Key) =>
  application.evaluate((_electron, name) => (globalThis as unknown as Record<string, unknown>)[name], key) as
    Promise<Key extends "saveDialogs" ? number : string[]>;

async function answerSaveDialog(application: ElectronApplication, filePath: string | null): Promise<void> {
  await application.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = (async () => {
      (globalThis as unknown as { saveDialogs: number }).saveDialogs += 1;
      return target ? { canceled: false, filePath: target } : { canceled: true, filePath: "" };
    }) as typeof dialog.showSaveDialog;
  }, filePath);
}

const windowCount = (application: ElectronApplication) =>
  application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const closeWindow = (application: ElectronApplication) =>
  application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
const save = (page: Page) => page.locator(".ve-tool-container-saveTool").getByRole("button").first().click();
const toast = (page: Page, text: string | RegExp) => page.locator(".bp3-toast").filter({ hasText: text });

async function chooseMenu(page: Page, menu: string, path_: RegExp[]): Promise<void> {
  await page.locator(".veMenuBarContainer").getByRole("button", { name: menu }).click();
  for (let index = 0; index < path_.length; index += 1) {
    const item = page.locator(".bp3-menu-item").filter({ hasText: path_[index]! }).first();
    if (index === path_.length - 1) {
      await item.click();
      return;
    }
    // Blueprint opens submenus on a hover delay, so retry until the next entry shows.
    const next = page.locator(".bp3-menu-item").filter({ hasText: path_[index + 1]! }).first();
    await expect(async () => {
      await item.hover();
      await expect(next).toBeVisible({ timeout: 1_000 });
    }).toPass();
  }
}

async function addFeature(page: Page, name: string, sequence: string): Promise<void> {
  await chooseMenu(page, "Tools", [/^Auto Annotate/, /^Auto Annotate Features/]);
  const panel = page.getByRole("region", { name: "Auto Annotate Features" });
  await panel.getByLabel("Annotation list").fill(`name,description,sequence,type,isRegex,matchType\n${name},,${sequence},misc_feature,false,dna`);
  await panel.getByRole("button", { name: "Find Matches" }).click();
  await expect(panel).toContainText("Found 1 features.");
  await panel.getByRole("button", { name: "Add 1 Features" }).click();
  await expect(panel).toBeHidden();
}

const plasmid = async (): Promise<string> => fs.readFile(path.resolve("pA11990.gb"), "utf8");
const basesOf = (genbank: string): string => genbank.slice(genbank.indexOf("ORIGIN") + 6).replace(/[^acgt]/gi, "");

test("auto annotate adds the matches it found and Save writes them", async () => {
  const genbank = await plasmid();
  const { page, pageErrors, directory } = await open({ "work.gb": genbank }, "work.gb");
  await addFeature(page, "OVE_E2E_FEATURE", basesOf(genbank).slice(200, 230));
  await save(page);
  await expect(toast(page, "Sequence saved")).toBeVisible();
  expect(await fs.readFile(path.join(directory, "work.gb"), "utf8")).toContain("OVE_E2E_FEATURE");
  expect(pageErrors).toEqual([]);
});

test("closes an unchanged window without asking", async () => {
  const { application, page } = await open({ "work.gb": await plasmid() }, "work.gb");
  // Long enough for the editor to report its state; a prompt here would be answered "Cancel".
  await page.waitForTimeout(1_000);
  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 2; });
  await closeWindow(application);
  await expect.poll(() => page.isClosed()).toBe(true);
});

test("asks before closing a window with unsaved changes", async () => {
  const genbank = await plasmid();
  const { application, page, directory } = await open({ "work.gb": genbank }, "work.gb");
  await addFeature(page, "UNSAVED", basesOf(genbank).slice(300, 330));
  await page.waitForTimeout(800);

  // "Cancel" keeps the window and the changes.
  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 2; });
  await closeWindow(application);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(1);
  expect((await mainState(application, "prompts"))[0]).toMatch(/save the changes/i);
  expect(await windowCount(application)).toBe(1);
  expect(await fs.readFile(path.join(directory, "work.gb"), "utf8")).not.toContain("UNSAVED");

  // "Save" writes the file, then closes.
  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 0; });
  await closeWindow(application);
  await expect.poll(() => page.isClosed()).toBe(true);
  expect(await fs.readFile(path.join(directory, "work.gb"), "utf8")).toContain("UNSAVED");
});

test("asks before closing when the change that was saved has since been undone", async () => {
  const genbank = await plasmid();
  // Named after the sequence it holds, so saving does not rename the document: a save that
  // renames gave the editor a new state id and hid this from an earlier version of this test.
  const { application, page, directory } = await open({ "pA11990.gb": genbank }, "pA11990.gb");
  // An edit made through the editor itself, so it is tracked the way the user's typing is.
  await chooseMenu(page, "Edit", [/^Complement Entire Sequence$/]);
  await page.waitForTimeout(800);
  await save(page);
  await expect(toast(page, /saved to/i)).toBeVisible();
  const complemented = basesOf(await fs.readFile(path.join(directory, "pA11990.gb"), "utf8")).toLowerCase();
  expect(complemented).not.toBe(basesOf(genbank).toLowerCase());

  // The file now holds the edit and the editor no longer does, so closing has to ask. The
  // editor used to count the first edit's undo as saved and close without a word.
  await page.locator(".ve-tool-container-undoTool").getByRole("button").first().click();
  await page.waitForTimeout(800);

  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 2; });
  await closeWindow(application);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(1);
  expect((await mainState(application, "prompts"))[0]).toMatch(/save the changes/i);
  expect(await windowCount(application)).toBe(1);
});

test("File > Close Window closes the window and asks about unsaved changes first", async () => {
  const genbank = await plasmid();
  const { application, page } = await open({ "work.gb": genbank }, "work.gb");
  await addFeature(page, "UNSAVED", basesOf(genbank).slice(300, 330));
  await page.waitForTimeout(800);

  // "Cancel" keeps the window, so the menu item goes through the same prompt as the close button.
  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 2; });
  await chooseMenu(page, "File", [/Close Window/]);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(1);
  expect(await windowCount(application)).toBe(1);

  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 1; });
  // "Don't Save" closes the window, and on Linux it can be gone before the click has
  // returned; that is the outcome being tested, so only that one error is let through.
  await chooseMenu(page, "File", [/Close Window/]).catch((error: unknown) => {
    if (!/has been closed/.test(String(error))) throw error;
  });
  await expect.poll(() => page.isClosed()).toBe(true);
});

test("saving from the close prompt asks where to put a document that has no file", async () => {
  const { application, page, directory } = await open({ "other.fasta": ">other\nATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCC\n" });
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".ve-tool-container-importTool").getByRole("button").first().click();
  await (await chooser).setFiles(path.join(directory, "other.fasta"));
  await expect(page.locator(".veStatusBar")).toContainText("40 bps");
  await page.waitForTimeout(800);

  const target = path.join(directory, "from-prompt.gb");
  await answerSaveDialog(application, target);
  await application.evaluate(() => { (globalThis as unknown as { promptAnswer: number }).promptAnswer = 0; });
  await closeWindow(application);
  await expect.poll(() => page.isClosed()).toBe(true);
  expect(await mainState(application, "saveDialogs").catch(() => 1)).toBe(1);
  expect(basesOf(await fs.readFile(target, "utf8")).toLowerCase()).toBe("atggctagcaaaggagaagaacttttcactggagttgtcc");
});

test("opens formats it cannot write as a copy and never overwrites them", async () => {
  const gff = "##gff-version 3\nchr1\t.\tgene\t1\t30\t.\t+\t.\tID=gene1;Name=testgene\n##FASTA\n>chr1\nATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGAT\n";
  const { application, page, directory } = await open({ "regions.gff3": gff }, "regions.gff3");
  await expect(toast(page, "opened as a copy")).toBeVisible();

  const target = path.join(directory, "regions.gb");
  await answerSaveDialog(application, target);
  await save(page);
  await expect(toast(page, "Sequence saved")).toBeVisible();
  expect(await mainState(application, "saveDialogs")).toBe(1);
  expect(await fs.readFile(path.join(directory, "regions.gff3"), "utf8")).toBe(gff);
  expect(await fs.readFile(target, "utf8")).toMatch(/^LOCUS/);

  // From here on the window belongs to the new GenBank file and saves straight to it.
  await fs.writeFile(target, "overwritten by the next save");
  await save(page);
  await expect.poll(() => fs.readFile(target, "utf8")).toMatch(/^LOCUS/);
  expect(await mainState(application, "saveDialogs")).toBe(1);
});

test("does not offer a multi-record GenBank file its own name when saving the copy", async () => {
  const genbank = await plasmid();
  const { application, page, directory } = await open({ "plasmids.gb": `${genbank.trimEnd()}\n${genbank}` }, "plasmids.gb");
  await expect(toast(page, "contains 2 sequences")).toBeVisible();
  await application.evaluate(({ dialog }) => {
    dialog.showSaveDialog = (async (...parameters: unknown[]) => {
      (globalThis as unknown as { offered: string }).offered =
        (parameters[parameters.length - 1] as { defaultPath: string }).defaultPath;
      return { canceled: true, filePath: "" };
    }) as typeof dialog.showSaveDialog;
  });
  await save(page);
  const offered = () => application.evaluate(() => (globalThis as unknown as { offered?: string }).offered);
  await expect.poll(offered).toBe(path.join(await fs.realpath(directory), "plasmids_pA11990.gb"));
});

test("keeps the other records of a multi-sequence file", async () => {
  const fasta = ">first\nATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCC\n>second\nTTGGCCAATTGGCCAATTGGCCAATTGGCCAA\n>third\nGGGGCCCCGGGGCCCCGGGGCCCC\n";
  const { application, page, directory } = await open({ "three.fasta": fasta }, "three.fasta");
  await expect(toast(page, "contains 3 sequences")).toBeVisible();

  await answerSaveDialog(application, null);
  await save(page);
  await expect.poll(() => mainState(application, "saveDialogs")).toBe(1);
  expect(await fs.readFile(path.join(directory, "three.fasta"), "utf8")).toBe(fasta);

  // A cancelled save leaves the document unsaved, so Save stays available.
  await save(page);
  await expect.poll(() => mainState(application, "saveDialogs")).toBe(2);
});

test("Import does not let Save overwrite the file the window was opened from", async () => {
  const genbank = await plasmid();
  const { application, page, directory } = await open(
    { "original.gb": genbank, "other.fasta": ">other\nACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT\n" },
    "original.gb"
  );
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".ve-tool-container-importTool").getByRole("button").first().click();
  await (await chooser).setFiles(path.join(directory, "other.fasta"));
  await expect(page.locator(".veStatusBar")).toContainText("40 bps");
  await expect(page).toHaveTitle(/other$/);
  await expect(toast(page, "Save will ask for a new file")).toBeVisible();

  await answerSaveDialog(application, null);
  await save(page);
  await expect.poll(() => mainState(application, "saveDialogs")).toBe(1);
  expect(await fs.readFile(path.join(directory, "original.gb"), "utf8")).toBe(genbank);
});

test("Save As never writes GenBank text under a name the app cannot open again", async () => {
  const genbank = await plasmid();
  const { application, page, directory } = await open({ "work.gb": genbank, "taken.dna": "SnapGene bytes", "taken.dna.gb": "mine" }, "work.gb");

  await answerSaveDialog(application, path.join(directory, "typed.dna"));
  await chooseMenu(page, "File", [/^Save As/]);
  await expect(toast(page, "typed.dna.gb")).toBeVisible();
  expect(await fs.readFile(path.join(directory, "typed.dna.gb"), "utf8")).toMatch(/^LOCUS/);
  await expect(fs.access(path.join(directory, "typed.dna"))).rejects.toThrow();

  // The dialog asked about "taken.dna", so the GenBank file beside it is not replaced silently.
  await answerSaveDialog(application, path.join(directory, "taken.dna"));
  await chooseMenu(page, "File", [/^Save As/]);
  await expect(toast(page, /taken\.dna\.gb already exists/)).toBeVisible();
  expect(await fs.readFile(path.join(directory, "taken.dna"), "utf8")).toBe("SnapGene bytes");
  expect(await fs.readFile(path.join(directory, "taken.dna.gb"), "utf8")).toBe("mine");
});

test("saving as BED exports the annotations and keeps the window on its own file", async () => {
  const genbank = await plasmid();
  const { application, page, directory } = await open({ "work.gb": genbank }, "work.gb");
  await addFeature(page, "KEPT", basesOf(genbank).slice(400, 430));

  await answerSaveDialog(application, path.join(directory, "regions.bed"));
  await chooseMenu(page, "File", [/^Save As/]);
  await expect(toast(page, "the sequence itself was not saved")).toBeVisible();
  expect(await fs.readFile(path.join(directory, "regions.bed"), "utf8")).toContain("KEPT");
  await expect(page).toHaveTitle(/pA11990$/);

  // Still unsaved: closing asks, and Cancel keeps the window.
  await application.evaluate(() => {
    (globalThis as unknown as { promptAnswer: number }).promptAnswer = 2;
  });
  await closeWindow(application);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(1);
  expect(await windowCount(application)).toBe(1);

  // Save still goes to the GenBank file without asking.
  await save(page);
  await expect(toast(page, /Sequence saved to .*work\.gb/)).toBeVisible();
  expect(await mainState(application, "saveDialogs")).toBe(1);
  expect(await fs.readFile(path.join(directory, "work.gb"), "utf8")).toContain("KEPT");
});

test("reports a save that failed", async () => {
  test.skip(process.platform === "win32", "Folder permissions are not enforced this way on Windows.");
  const { page, directory } = await open({ "work.gb": await plasmid() }, "work.gb");
  const locked = path.join(directory, "locked");
  await fs.mkdir(locked);
  await fs.rename(path.join(directory, "work.gb"), path.join(locked, "work.gb"));
  const { application } = sessions[sessions.length - 1]!;
  await answerSaveDialog(application, path.join(locked, "work.gb"));
  await fs.chmod(locked, 0o555);
  try {
    await chooseMenu(page, "File", [/^Save As/]);
    await expect(toast(page, /could not be saved: EACCES/)).toBeVisible();
    await expect(toast(page, "Sequence saved")).toHaveCount(0);
  } finally {
    await fs.chmod(locked, 0o755);
  }
});

test("sends help links to the system browser", async () => {
  const { application, page, pageErrors } = await open({});
  await chooseMenu(page, "Help", [/OVE Version/]);
  await expect.poll(() => mainState(application, "opened"))
    .toEqual(["https://github.com/TeselaGen/openVectorEditor/commits/master"]);
  expect(await windowCount(application)).toBe(1);
  expect(pageErrors).toEqual([]);
});

test("explains an alignment that cannot run instead of dumping validation output", async () => {
  const { application, page } = await open({});
  await application.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [filePath] })) as typeof dialog.showOpenDialog;
  }, path.resolve("pA11990.gb"));
  await page.locator(".ve-tool-container-alignmentTool").getByRole("button").first().click();
  const panel = page.getByRole("region", { name: "Alignment" });
  await panel.getByRole("button", { name: "Add Files…" }).click();
  await expect(panel).toContainText("Added 1 sequence(s).");
  await panel.getByRole("button", { name: "Create Alignment" }).click();
  await expect(panel.locator(".toolStatus")).toHaveText("The current document has no sequence to align the others to.");
});

test("file dialogs start in the folder that was used last", async () => {
  const { application, page, directory } = await open({ "read.fasta": ">read\nACGTACGTACGTACGTACGTACGTACGTACGT\n" });
  const folder = await fs.realpath(directory);
  await application.evaluate(({ dialog }, filePath) => {
    const state = globalThis as unknown as { startedIn: Array<string | null> };
    state.startedIn = [];
    dialog.showOpenDialog = (async (...parameters: unknown[]) => {
      state.startedIn.push((parameters[parameters.length - 1] as { defaultPath?: string }).defaultPath ?? null);
      return { canceled: false, filePaths: [filePath] };
    }) as typeof dialog.showOpenDialog;
    dialog.showSaveDialog = (async (...parameters: unknown[]) => {
      state.startedIn.push((parameters[parameters.length - 1] as { defaultPath?: string }).defaultPath ?? null);
      return { canceled: true, filePath: "" };
    }) as typeof dialog.showSaveDialog;
  }, path.join(folder, "read.fasta"));
  const startedIn = () => application.evaluate(() => (globalThis as unknown as { startedIn: Array<string | null> }).startedIn);

  const addFiles = async () => {
    await page.locator(".ve-tool-container-alignmentTool").getByRole("button").first().click();
    const panel = page.getByRole("region", { name: "Alignment" });
    await panel.getByRole("button", { name: "Add Files…" }).click();
    await expect(panel).toContainText("Added 1 sequence(s).");
    await panel.getByRole("button", { name: "Close Alignment" }).click();
  };
  await addFiles();
  await addFiles();
  // A new document is offered the same folder instead of Downloads.
  await save(page);
  await expect.poll(startedIn).toEqual([null, folder, path.join(folder, "Untitled Sequence.gb")]);

  // Kept for the next launch.
  const stored = JSON.parse(await fs.readFile(path.join(directory, "user-data", "recent-directory.json"), "utf8"));
  expect(stored.directory).toBe(folder);
});

test("opens a blank window when the launch file cannot be read", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-e2e-"));
  await fs.writeFile(path.join(directory, "broken.gb"), "this is not a sequence file\n");
  const application = await electron.launch({
    args: [path.resolve("."), path.join(directory, "broken.gb"), "--no-sandbox", `--user-data-dir=${path.join(directory, "user-data")}`],
    env: { ...process.env, NODE_ENV: "test" },
    colorScheme: null
  });
  try {
    const page = await application.firstWindow();
    await page.locator(".veEditor").waitFor({ state: "visible" });
    await expect(page).toHaveTitle(/Untitled Sequence$/);
    // The reason is shown in the window, not in a dialog that blocks the launch.
    await expect(toast(page, "No sequence could be parsed from broken.gb")).toBeVisible();
  } finally {
    await application.close().catch(() => undefined);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const answerPrompt = (application: ElectronApplication, response: number) =>
  application.evaluate((_electron, answer) => {
    (globalThis as unknown as { promptAnswer: number }).promptAnswer = answer;
  }, response);

async function importFile(page: Page, filePath: string): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".ve-tool-container-importTool").getByRole("button").first().click();
  await (await chooser).setFiles(filePath);
}

const editSequence = (page: Page) => chooseMenu(page, "Edit", [/^Complement Entire Sequence$/]);
const otherFile = ">other\nACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT\n";

test("Import allows Cancel and Save before replacing an edited document", async () => {
  const original = await plasmid();
  const { page, application, directory } = await open({ "work.gb": original, "other.fa": otherFile }, "work.gb");
  await editSequence(page);
  await answerPrompt(application, 2);
  await importFile(page, path.join(directory, "other.fa"));
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(1);
  await expect(page).toHaveTitle(/pA11990$/);
  await expect(page.locator(".ve-tool-container-undoTool [role=button]").first()).not.toHaveClass(/bp3-disabled/);
  await answerPrompt(application, 0);
  await importFile(page, path.join(directory, "other.fa"));
  await expect(page).toHaveTitle(/other$/);
  const written = await fs.readFile(path.join(directory, "work.gb"), "utf8");
  expect(basesOf(written).length).toBe(basesOf(original).length);
  expect(basesOf(written).toLowerCase()).not.toBe(basesOf(original).toLowerCase());
});

interface PausedIO {
  releaseIO?: () => void;
}

// Block exactly one operation in the isolated Electron test process. The test decides
// when the next user action has happened, without relying on a slow disk or a fixed delay.
async function pauseIO(application: ElectronApplication, operation: "rename" | "readFile", name: string) {
  await application.evaluate((_electron, { operation, name }) => {
    const io = process.getBuiltinModule("node:fs").promises;
    const state = globalThis as PausedIO;
    const original = io[operation] as (...args: unknown[]) => Promise<unknown>;
    Object.assign(io, {
      [operation]: async (...args: unknown[]) => {
        const target = String(args[operation === "rename" ? 1 : 0]);
        if (target.split(/[\\/]/).pop() === name) {
          Object.assign(io, { [operation]: original });
          await new Promise<void>((resolve) => { state.releaseIO = resolve; });
        }
        return original.apply(io, args);
      }
    });
  }, { operation, name });
  return {
    wait: () => expect.poll(() => application.evaluate(() => !!(globalThis as PausedIO).releaseIO)).toBe(true),
    release: () => application.evaluate(() => (globalThis as PausedIO).releaseIO?.())
  };
}

test("two overlapping saves commit in the order requested", async () => {
  const original = await plasmid();
  const { page, application, directory } = await open({ "pA11990.gb": original }, "pA11990.gb");
  const io = await pauseIO(application, "rename", "pA11990.gb");
  await editSequence(page);
  await save(page);
  // Hovering over Save during the paused write can put its tooltip over the Edit menu on macOS.
  await page.mouse.move(400, 300);
  await io.wait();
  await editSequence(page);
  await save(page);
  await io.release();
  await expect.poll(() => page.evaluate(async () => (await window.desktopApi.listRevisions()).length)).toBe(2);
  const written = await fs.readFile(path.join(directory, "pA11990.gb"), "utf8");
  expect(basesOf(written).toLowerCase()).toBe(basesOf(original).toLowerCase());
});

test("an earlier save cannot reattach the original after Import", async () => {
  const original = await plasmid();
  const { page, application, directory } = await open({ "work.gb": original, "other.fa": otherFile }, "work.gb");
  const io = await pauseIO(application, "rename", "work.gb");
  await answerSaveDialog(application, null);
  await save(page);
  await io.wait();
  await importFile(page, path.join(directory, "other.fa"));
  await expect(page).toHaveTitle(/other$/);
  await io.release();
  await save(page);
  await expect.poll(() => mainState(application, "saveDialogs")).toBe(1);
  expect(basesOf(await fs.readFile(path.join(directory, "work.gb"), "utf8")).length).toBe(basesOf(original).length);
  await expect(page).toHaveTitle(/other$/);
});

test("a new edit during Save on close keeps the window open and dirty", async () => {
  const { page, application } = await open({ "work.gb": await plasmid() }, "work.gb");
  const io = await pauseIO(application, "rename", "work.gb");
  await editSequence(page);
  await answerPrompt(application, 0);
  await closeWindow(application);
  await io.wait();
  await editSequence(page);
  await answerPrompt(application, 2);
  await io.release();
  await expect(toast(page, /saved to/i)).toBeVisible();
  await closeWindow(application);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(2);
  expect(await windowCount(application)).toBe(1);
});

test("Save As reserves its destination before the first write finishes", async () => {
  const { page, application, directory } = await open({});
  const opening = application.waitForEvent("window");
  await page.evaluate(() => window.desktopApi.newWindow());
  const second = await opening;
  await second.locator(".veEditor").waitFor();
  await answerSaveDialog(application, path.join(directory, "shared.json"));
  const io = await pauseIO(application, "rename", "shared.json");
  const write = (target: Page, sequence: string) => target.evaluate(
    (sequence) => window.desktopApi.saveDocument({ mode: "saveAs", document: { sequence } }), sequence
  );
  const first = write(page, "AAAA");
  await io.wait();
  try {
    await expect(write(second, "CCCC")).rejects.toThrow(/open in another window/);
  } finally {
    await io.release();
    await first;
  }
  expect(JSON.parse(await fs.readFile(path.join(directory, "shared.json"), "utf8")).sequence).toBe("AAAA");
});

test("a restore finishing after its panel closed cannot replace an import", async () => {
  const { page, application, directory } = await open({ "work.gb": await plasmid(), "other.fa": otherFile }, "work.gb");
  await save(page);
  await expect(toast(page, /saved to/i)).toBeVisible();
  const list = () => page.evaluate(() => window.desktopApi.listRevisions());
  await expect.poll(list).toHaveLength(1);
  const io = await pauseIO(application, "readFile", `${(await list())[0]!.id}.json`);
  await page.locator(".ve-tool-container-versionHistoryTool").getByRole("button").first().click();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await io.wait();
  await page.getByRole("button", { name: "Close Version History" }).click();
  await importFile(page, path.join(directory, "other.fa"));
  await expect(page).toHaveTitle(/other$/);
  await io.release();
  const target = path.join(directory, "import.json");
  await answerSaveDialog(application, target);
  await save(page);
  await expect(toast(page, "import.json")).toBeVisible();
  expect(JSON.parse(await fs.readFile(target, "utf8")).sequence).toHaveLength(40);
  await expect(page.locator(".veStatusBar")).toContainText("40 bps");
});

test("FASTA with unsaved annotations still prompts until a complete save", async () => {
  const { page, application, directory } = await open({ "work.gb": await plasmid() }, "work.gb");
  await answerSaveDialog(application, path.join(directory, "copy.fasta"));
  await chooseMenu(page, "File", [/^Save As/]);
  await expect(toast(page, /were not saved/)).toBeVisible();
  await answerPrompt(application, 2);
  await closeWindow(application);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(1);
  await answerSaveDialog(application, path.join(directory, "complete.gb"));
  await chooseMenu(page, "File", [/^Save As/]);
  await expect(toast(page, "complete.gb")).toBeVisible();
  await closeWindow(application);
  await expect.poll(() => page.isClosed()).toBe(true);
});

test("a failed save on close keeps the document available for retry", async () => {
  const { application, page, directory } = await open({ "other.fa": otherFile });
  await importFile(page, path.join(directory, "other.fa"));
  await expect(page).toHaveTitle(/other$/);
  await answerPrompt(application, 0);
  await answerSaveDialog(application, path.join(directory, "wrong.gp"));
  await closeWindow(application);
  await expect(toast(page, "does not match this sequence type")).toBeVisible();
  await expect(fs.access(path.join(directory, "wrong.gp"))).rejects.toThrow();
  await answerSaveDialog(application, null);
  await closeWindow(application);
  await expect.poll(() => mainState(application, "saveDialogs")).toBe(2);
  await answerPrompt(application, 2);
  await closeWindow(application);
  await expect.poll(() => mainState(application, "prompts")).toHaveLength(3);
  const target = path.join(directory, "retry.gb");
  await answerSaveDialog(application, target);
  await save(page);
  await expect(toast(page, "retry.gb")).toBeVisible();
  expect(basesOf(await fs.readFile(target, "utf8"))).toHaveLength(40);
  expect(page.isClosed()).toBe(false);
});

test("large documents compute hidden tracks on demand and preserve the full document on save", async () => {
  const sequence = basesOf(await plasmid()).repeat(25);
  const features = [
    { id: "last", name: "Last", type: "misc_feature", start: sequence.length - 48, end: sequence.length - 1 },
    { id: "wrapped", name: "Wrapped", type: "misc_feature", start: sequence.length - 12, end: 12 }
  ];
  const { application, page, directory, pageErrors } = await open({
    "large.json": JSON.stringify({ sequence, features, circular: true, name: "large" })
  }, "large.json");
  const rows = page.locator(".veRowView [data-row-number]");
  await expect(rows.first()).toBeVisible();
  expect(page.workers()).toHaveLength(0);
  const track = (name: string) => page.locator(`.ve-tool-container-${name}Tool`).getByRole("button").first();
  for (const name of ["orf", "cutsite"]) {
    const launched = page.waitForEvent("worker");
    await track(name).click();
    await launched;
    await expect(page.locator(".oveAnalysisStatus")).toHaveCount(0);
    await track(name).click();
  }
  const launched: string[] = [];
  page.on("worker", worker => launched.push(worker.url()));
  await track("cutsite").click();
  await expect(page.locator(".oveAnalysisStatus")).toHaveCount(0);
  expect(launched).toEqual([]);
  await page.locator('[data-test="cutsiteToolDropdown"]').click();
  const menu = page.locator(".veToolbarCutsiteFilterHolder");
  await expect(menu).toBeVisible();
  await expect(page.locator(".oveAnalysisStatus")).toHaveCount(0);
  await menu.locator(".tg-select-clear-all").click();
  await page.keyboard.press("Escape");
  await expect(rows.locator(".veRowViewCutsite").first()).toBeVisible();
  await page.locator('[data-test="jumpToEndButton"]').click();
  await expect(rows.last().locator('[data-id="last"]').first()).toBeVisible();
  await expect(rows.last().locator('[data-id="wrapped"]').first()).toBeVisible();
  await save(page);
  await expect(toast(page, "Sequence saved")).toBeVisible();
  const saved = JSON.parse(await fs.readFile(path.join(directory, "large.json"), "utf8"));
  expect(saved.sequence).toBe(sequence);
  expect(Object.values(saved.features)).toEqual(expect.arrayContaining(features.map(f => expect.objectContaining(f))));
  expect(saved).not.toHaveProperty("desktopAnalysis");
  expect(pageErrors).toEqual([]);
});
