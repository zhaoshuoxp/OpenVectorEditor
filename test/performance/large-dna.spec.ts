import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

function packet(type: number, payload: Buffer) {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function fixture(length: number, count: number) {
  const sequence = Buffer.alloc(length + 1);
  sequence[0] = 3;
  let seed = 504;
  for (let i = 1; i <= length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    sequence[i] = "ACGT".charCodeAt(seed >>> 30);
  }
  const features = Array.from({ length: count }, (_, i) => {
    const start = i * 500 + 1;
    return `<Feature name="Marker_${i}" type="misc_feature" id="${i}" directionality="${1 + i % 2}">` +
      `<Segment type="standard" range="${start}-${Math.min(length, start + 640)}" color="#4672c9"/></Feature>`;
  });
  return Buffer.concat([
    packet(9, Buffer.concat([Buffer.from("SnapGene"), Buffer.from([0, 1, 0, 15, 0, 20])])),
    packet(0, sequence),
    packet(10, Buffer.from(`<Features>${features.join("")}</Features>`))
  ]);
}

for (const length of [1_000_000, 25_000_000]) {
  test(`opens and navigates a dense ${length} bp SnapGene document`, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ove-dense-"));
    const file = path.join(dir, "dense.dna");
    const count = length / 500;
    await fs.writeFile(file, fixture(length, count));
    const started = performance.now();
    const app = await electron.launch({
      args: [path.resolve("."), file, "--no-sandbox", `--user-data-dir=${dir}/profile`]
    });
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const rows = page.locator(".veRowView [data-row-number]");
      const end = page.locator('[data-test="jumpToEndButton"]');
      const start = page.locator('[data-test="jumpToStartButton"]');
      await expect(end).toBeInViewport({ timeout: 15_000 });
      await expect(page.locator("body")).toContainText(`Length: ${length} bps`);
      expect(await rows.count()).toBeLessThan(150);
      expect(page.workers()).toHaveLength(0);
      await end.click();
      await expect(start).toBeInViewport();
      await expect(rows.last()).toContainText(String(length));
      const milliseconds = performance.now() - started;
      const memory = await app.evaluate(({ app }) =>
        app.getAppMetrics().reduce((sum, proc) => sum + proc.memory.workingSetSize, 0)
      );
      console.info({ length, milliseconds, workingSetKiB: memory });
      expect(milliseconds).toBeLessThan(15_000);
      expect(memory).toBeLessThan(2 * 1024 * 1024);
      await start.click();
      await expect(end).toBeInViewport();
      const scroller = page.locator(".veRowView").first();
      await scroller.evaluate(element => { element.scrollTop = element.scrollHeight / 2; });
      await expect.poll(() => rows.first().getAttribute("data-row-number").then(Number)).toBeGreaterThan(100);
      const middle = Number(await rows.first().getAttribute("data-row-number"));
      await scroller.evaluate(element => { element.scrollTop += 350; });
      await expect.poll(() => rows.first().getAttribute("data-row-number").then(Number)).toBeGreaterThan(middle);
      await scroller.evaluate(element => { element.scrollTop = 0; });
      await expect(end).toBeInViewport();
      await page.getByText("Properties", { exact: true }).first().click();
      await expect(page.getByRole("tab", { name: /Features/ })).toContainText(String(count));
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
}
