import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

/** The wizard runs on a copy of the fixture, and the clone it makes is never saved. */
interface Session {
  application: ElectronApplication;
  page: Page;
  pageErrors: string[];
  directory: string;
}

const sessions: Session[] = [];

async function openWizard(): Promise<Session> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-clone-"));
  await fs.copyFile(path.resolve("pA11990.gb"), path.join(directory, "vector.gb"));
  const application = await electron.launch({
    args: [
      path.resolve("."),
      path.join(directory, "vector.gb"),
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
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
  const session = { application, page, pageErrors, directory };
  sessions.push(session);
  await chooseMenu(page, "Tools", [/^Clone Wizard/]);
  await expect(page.getByRole("region", { name: "Clone Wizard" })).toBeVisible();
  return session;
}

test.afterEach(async () => {
  for (const { application, directory } of sessions.splice(0)) {
    await application.close().catch(() => undefined);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

async function chooseMenu(page: Page, menu: string, path_: RegExp[]): Promise<void> {
  await page.locator(".veMenuBarContainer").getByRole("button", { name: menu }).click();
  for (let index = 0; index < path_.length; index += 1) {
    const item = page.locator(".bp3-menu-item").filter({ hasText: path_[index]! }).first();
    if (index === path_.length - 1) {
      await item.click();
      return;
    }
    const next = page.locator(".bp3-menu-item").filter({ hasText: path_[index + 1]! }).first();
    await expect(async () => {
      await item.hover();
      await expect(next).toBeVisible({ timeout: 1_000 });
    }).toPass();
  }
}

const INSERT = "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTCAGTGGAGAGGGTGAAGGTGATGCAACATACGGAAAACTTACCCTTAAATTTATTTGCACTACTGGAAAACTACCTGTTCCATGGTAA";
const panel = (page: Page) => page.getByRole("region", { name: "Clone Wizard" });

async function fillDigestAndInsert(page: Page, insertText: string): Promise<void> {
  // The option value is "<enzyme>#<site index>"; both enzymes cut pA11990 exactly once.
  await panel(page).getByLabel("Upstream site").selectOption("KpnI#0");
  await panel(page).getByLabel("Downstream site").selectOption("XhoI#0");
  await panel(page).getByRole("button", { name: "Insert", exact: true }).click();
  await panel(page).getByTestId("clone-insert").fill(insertText);
}

test("opens from the toolbar as well as the Tools menu", async () => {
  const { page } = await openWizard();
  // The editor and the panel's own close button both carry the wizard's name,
  // so the toolbar button is addressed through its container.
  const toolbarButton = page.locator(".ve-tool-container-cloneWizardTool").getByRole("button");
  await expect(toolbarButton).toHaveAttribute("title", "Clone Wizard");
  await panel(page).getByRole("button", { name: "Close Clone Wizard" }).click();
  await expect(page.getByRole("region", { name: "Clone Wizard" })).toBeHidden();
  await toolbarButton.click();
  await expect(page.getByRole("region", { name: "Clone Wizard" })).toBeVisible();
});

test("lists the enzymes that cut the vector once", async () => {
  const { page } = await openWizard();
  const analysis = panel(page).locator(".cloneTable");
  await expect(analysis).toContainText("KpnI");
  await expect(analysis).toContainText("XhoI");
  // EcoRI does not cut this plasmid at all, so it is in no list of cutters.
  await expect(analysis).not.toContainText("EcoRI");
  await panel(page).getByLabel("Filter enzymes").fill("KpnI");
  await expect(analysis.locator("tbody tr")).toHaveCount(1);
});

test("points out the stretch of vector where the unique sites sit", async () => {
  const { page } = await openWizard();
  // pA11990 annotates no polylinker, so the wizard falls back to the densest run of sites.
  await expect(panel(page).getByTestId("mcs-summary")).toHaveText(
    "No multiple cloning site is annotated. The densest run of unique sites is at 1329–1459: AflII, Eam1105I, KpnI, StuI."
  );
  const analysis = panel(page).locator(".cloneTable");
  await expect(analysis.locator("tbody tr", { hasText: "KpnI" })).toHaveClass(/cloneTable__row--mcs/);
  await expect(analysis.locator("tbody tr", { hasText: "XhoI" })).not.toHaveClass(/cloneTable__row--mcs/);
  await expect(panel(page).getByLabel("Upstream site").locator("optgroup").first())
    .toHaveAttribute("label", "In the densest run of unique sites");

  await panel(page).getByLabel("Only sites in that region").check();
  await expect(analysis).toContainText("KpnI");
  await expect(analysis).not.toContainText("XhoI");
});

test("says when a chosen enzyme cuts the vector more than once", async () => {
  const { page } = await openWizard();
  // AccI cuts pA11990 twice, so one of its sites cannot give a single clean backbone.
  await panel(page).getByLabel("Upstream site").selectOption("AccI#0");
  await panel(page).getByLabel("Downstream site").selectOption("XhoI#0");
  await expect(panel(page).getByTestId("digest-warning"))
    .toHaveText("AccI cuts this vector 2 times, so the digest would leave 2 pieces rather than one backbone.");
});

test("finds an enzyme by a name it also goes by", async () => {
  const { page } = await openWizard();
  // PaeR7I is XhoI under another name; the table lists the cut once, as XhoI.
  await panel(page).getByLabel("Filter enzymes").fill("PaeR7I");
  const rows = panel(page).locator(".cloneTable tbody tr");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("XhoI");
});

test("describes the ends a double digest leaves", async () => {
  const { page } = await openWizard();
  await panel(page).getByLabel("Upstream site").selectOption("KpnI#0");
  await panel(page).getByLabel("Downstream site").selectOption("XhoI#0");
  // KpnI leaves GGTAC^C, a 3' overhang; XhoI leaves C^TCGAG, a 5' one.
  await expect(panel(page).getByTestId("digest-summary"))
    .toHaveText("The digest takes out 119 bp and leaves a 6586 bp backbone. Ends: 3' GTAC (KpnI) and 5' TCGA (XhoI).");
});

test("reads a pasted FASTA insert and reports what it cleaned", async () => {
  const { page } = await openWizard();
  await fillDigestAndInsert(page, `>gfp fragment\n${INSERT.slice(0, 60).toLowerCase()}\n${INSERT.slice(60)}\n`);
  await expect(panel(page).getByTestId("insert-summary"))
    .toHaveText(`Read ${INSERT.length} bp from a FASTA record named gfp.`);
});

test("builds a clone that keeps both sites and reads in frame", async () => {
  const { page, pageErrors } = await openWizard();
  await fillDigestAndInsert(page, INSERT);
  await panel(page).getByRole("button", { name: "Clone", exact: true }).click();

  const preview = panel(page).getByTestId("clone-preview");
  await expect(preview).toContainText("joined by restriction ligation");
  await expect(preview).toContainText(`${INSERT.length} bp of insert`);
  // The ligation puts the two recognition sites back around the insert.
  await expect(preview).toContainText("GGTACC");
  await expect(preview).toContainText("CTCGAG");
  await expect(panel(page).getByTestId("frame-check")).toContainText("a whole number of codons");
  expect(pageErrors).toEqual([]);
});

test("warns when a cloning enzyme cuts the insert as well", async () => {
  const { page } = await openWizard();
  // The same insert with an XhoI site dropped into the middle of it.
  await fillDigestAndInsert(page, `${INSERT.slice(0, 90)}CTCGAG${INSERT.slice(90)}`);

  const warning = panel(page).getByTestId("insert-cut");
  await expect(warning).toContainText("XhoI cuts inside the insert once (at 91)");
  await expect(warning).toContainText("would cut the insert apart");
  // Gibson does not digest the insert, so the same site reads differently there.
  await panel(page).getByRole("button", { name: "Primers", exact: true }).click();
  await panel(page).getByRole("radio", { name: /Gibson/ }).check();
  await panel(page).getByRole("button", { name: "Insert", exact: true }).click();
  await expect(warning).toContainText("Gibson assembly does not digest the insert");
});

test("suggests enzymes for checking the finished clone", async () => {
  const { page } = await openWizard();
  await fillDigestAndInsert(page, INSERT);
  await panel(page).getByRole("button", { name: "Clone", exact: true }).click();

  const digests = panel(page).getByTestId("diagnostic-digests");
  const release = digests.locator("tbody tr").first();
  await expect(release).toContainText("KpnI + XhoI");
  await expect(release).toContainText(`${INSERT.length + 2}`);
  await expect(release).toContainText("Cuts the insert back out");
  await panel(page).getByRole("checkbox", { name: /Suggest enzymes/ }).uncheck();
  await expect(digests).toBeHidden();
});

test("designs cloning primers with Primer3 and shows the tails", async () => {
  const { page } = await openWizard();
  await fillDigestAndInsert(page, INSERT);
  await panel(page).getByRole("button", { name: "Primers", exact: true }).click();
  await panel(page).getByRole("button", { name: "Design Primers" }).click();

  const results = panel(page).getByTestId("primer-results");
  await expect(results).toBeVisible({ timeout: 60_000 });
  // The forward primer carries the protective bases and the KpnI site before the insert.
  await expect(results.locator("tbody tr").first()).toContainText(`TTTTGGTACC${INSERT.slice(0, 18)}`);
  await expect(results).toContainText("The grey part is the tail");

  await panel(page).getByRole("radio", { name: /Gibson/ }).check();
  await panel(page).getByRole("button", { name: "Design Primers" }).click();
  await expect(results.locator("tbody tr").first()).not.toContainText("TTTTGGTACC");
  await expect(results).toContainText("shared with the vector melt at");
});

test("drops the primers once they no longer match the insert or the sites", async () => {
  const { page } = await openWizard();
  await fillDigestAndInsert(page, INSERT);
  await panel(page).getByRole("button", { name: "Primers", exact: true }).click();
  await panel(page).getByRole("button", { name: "Design Primers" }).click();
  const results = panel(page).getByTestId("primer-results");
  await expect(results).toBeVisible({ timeout: 60_000 });

  // A primer pair belongs to one insert cut with one pair of enzymes.
  await panel(page).getByRole("button", { name: "Insert", exact: true }).click();
  await panel(page).getByTestId("clone-insert").fill("ATGCATCACCATCACCATCACGGTTCTGGTAGCGGTTCCGGCTCTTAA");
  await panel(page).getByRole("button", { name: "Primers", exact: true }).click();
  await expect(results).toBeHidden();

  await panel(page).getByRole("button", { name: "Design Primers" }).click();
  await expect(results).toBeVisible({ timeout: 60_000 });
  await panel(page).getByRole("button", { name: "Digest", exact: true }).click();
  await panel(page).getByLabel("Upstream site").selectOption("AflII#0");
  await panel(page).getByRole("button", { name: "Primers", exact: true }).click();
  await expect(results).toBeHidden();
});

test("refuses to design primers from an empty annealing setting", async () => {
  const { page } = await openWizard();
  await fillDigestAndInsert(page, INSERT);
  await panel(page).getByRole("button", { name: "Primers", exact: true }).click();
  const design = panel(page).getByRole("button", { name: "Design Primers" });
  await expect(design).toBeEnabled();

  await panel(page).getByLabel("Target Tm").fill("");
  await expect(panel(page).getByText("The annealing temperature must be between 30 and 85 °C.")).toBeVisible();
  await expect(design).toBeDisabled();

  await panel(page).getByLabel("Target Tm").fill("60");
  await panel(page).getByLabel("Maximum annealing length").fill("15");
  await expect(panel(page).getByText("The longest annealing region cannot be shorter than the shortest.")).toBeVisible();
  await expect(design).toBeDisabled();
});

test("opens the finished clone in a window of its own", async () => {
  const { page, application } = await openWizard();
  await fillDigestAndInsert(page, INSERT);
  await panel(page).getByRole("button", { name: "Clone", exact: true }).click();
  await panel(page).getByLabel("Clone name").fill("pA11990_gfp");
  const opening = application.waitForEvent("window");
  await panel(page).getByRole("button", { name: "Create Clone" }).click();

  const cloned = await opening;
  await cloned.locator(".veEditor").waitFor({ state: "visible" });
  expect(await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  await expect(cloned).toHaveTitle(/pA11990_gfp$/);
  // The vector keeps its own window and its own file.
  await expect(page).toHaveTitle(/pA11990$/);

  // A generated result has never been saved. Cancel must leave it open.
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => {
      (globalThis as { asked?: boolean }).asked = true;
      return { response: 2, checkboxChecked: false };
    };
  });
  try {
    await cloned.evaluate(() => window.desktopApi.closeWindow());
    await expect.poll(() => application.evaluate(() => (globalThis as { asked?: boolean }).asked)).toBe(true);
    expect(cloned.isClosed()).toBe(false);
  } finally {
    await application.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
  }
});
