// @vitest-environment node
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryService } from "../../src/main/services/history-service";
import { PreferencesService } from "../../src/main/services/preferences-service";
import {
  atomicWriteSequenceDocument,
  formatSequenceDocument,
  readSequenceFile
} from "../../src/main/services/file-service";

const temporaryDirectories: string[] = [];
async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-electron-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("desktop persistence", () => {
  it("parses the legacy pA11990 GenBank fixture", async () => {
    const document = await readSequenceFile(path.resolve("pA11990.gb"));
    expect(document.sequence?.length).toBeGreaterThan(1_000);
    expect(document.features?.length).toBeGreaterThan(0);
  });

  it("round-trips TeselaGen JSON semantically", async () => {
    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "fixture.json");
    const document = {
      name: "fixture",
      sequence: "AACCGGTT",
      circular: true,
      features: [{ id: "feature-1", start: 6, end: 1, name: "origin" }]
    };
    await atomicWriteSequenceDocument(document, filePath);
    expect(await readSequenceFile(filePath)).toEqual(document);
  });

  it("serializes FASTA and GenBank without losing the sequence", async () => {
    const document = { name: "fixture", sequence: "AACCGGTT", circular: false };
    const fasta = await formatSequenceDocument(document, "fixture.fasta");
    const genbank = await formatSequenceDocument(document, "fixture.gb");
    expect(fasta).toContain("AACCGGTT");
    expect(genbank.toUpperCase()).toContain("AACCGGTT");
  });

  it("leaves no temporary file behind, whether or not the write succeeds", async () => {
    const directory = await temporaryDirectory();
    await atomicWriteSequenceDocument({ name: "ok", sequence: "ACGT" }, path.join(directory, "ok.gb"));
    expect(await fs.readdir(directory)).toEqual(["ok.gb"]);

    // A folder where the target should be makes both the rename and the direct write fail.
    await fs.mkdir(path.join(directory, "taken.gb"));
    await expect(atomicWriteSequenceDocument({ name: "taken", sequence: "ACGT" }, path.join(directory, "taken.gb")))
      .rejects.toThrow();
    expect((await fs.readdir(directory)).sort()).toEqual(["ok.gb", "taken.gb"]);
  });

  it("leaves the original untouched when atomic replacement fails", async () => {
    const directory = await temporaryDirectory();
    const target = path.join(directory, "original.json");
    await fs.writeFile(target, "original contents");
    const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("replacement failed"));
    try {
      await expect(atomicWriteSequenceDocument({ sequence: "ACGT" }, target)).rejects.toThrow("replacement failed");
    } finally {
      rename.mockRestore();
    }
    expect(await fs.readFile(target, "utf8")).toBe("original contents");
    expect(await fs.readdir(directory)).toEqual(["original.json"]);
  });

  it("keeps at most 50 isolated save checkpoints", async () => {
    const directory = await temporaryDirectory();
    const history = new HistoryService(path.join(directory, "history"));
    const firstFile = path.join(directory, "a.gb");
    const secondFile = path.join(directory, "b.gb");
    for (let index = 0; index < 55; index += 1) {
      await history.record(firstFile, { name: `v${index}`, sequence: "ACGT" });
    }
    await history.record(secondFile, { name: "other", sequence: "TTTT" });
    expect(await history.list(firstFile)).toHaveLength(50);
    expect((await history.list(firstFile))[0]?.name).toBe("v54");
    expect(await history.list(secondFile)).toHaveLength(1);
  });

  describe("history storage", () => {
    const keyOf = (filePath: string): string => createHash("sha256").update(filePath).digest("hex");
    const revisionFiles = async (folder: string): Promise<string[]> =>
      (await fs.readdir(folder)).filter((name) => name.endsWith(".json") && name !== "index.json").sort();

    it("keeps each file's history in a folder of its own, one file per revision beside an index", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const history = new HistoryService(root);
      const firstFile = path.join(directory, "a.gb");
      const secondFile = path.join(directory, "b.gb");
      await history.record(firstFile, { name: "a1", sequence: "ACGT" });
      await history.record(firstFile, { name: "a2", sequence: "ACGTA" });
      await history.record(secondFile, { name: "b1", sequence: "TTTT" });

      expect((await fs.readdir(root)).sort()).toEqual([keyOf(firstFile), keyOf(secondFile)].sort());
      const firstFolder = path.join(root, keyOf(firstFile));
      const listed = await history.list(firstFile);
      expect((await fs.readdir(firstFolder)).sort()).toEqual(["index.json", ...listed.map(({ id }) => `${id}.json`)].sort());
      expect(await revisionFiles(path.join(root, keyOf(secondFile)))).toHaveLength(1);

      // A revision file holds the document and nothing else.
      const [newest] = listed;
      expect(JSON.parse(await fs.readFile(path.join(firstFolder, `${newest!.id}.json`), "utf8")))
        .toEqual({ name: "a2", sequence: "ACGTA" });
    });

    it("lists summaries with the name, length and kind, never the stored sequence", async () => {
      const directory = await temporaryDirectory();
      const history = new HistoryService(path.join(directory, "history"));
      const filePath = path.join(directory, "a.gb");
      await history.record(filePath, { name: "dna", sequence: "ACGTACGT" });
      await history.record(filePath, { name: "", sequence: "MKV", proteinSequence: "MKVLA", isProtein: true });
      const [protein, dna] = await history.list(filePath);

      expect(protein).toEqual({
        id: expect.any(String),
        savedAt: expect.any(String),
        filePath,
        name: "",
        length: 5,
        isProtein: true
      });
      expect(dna).toMatchObject({ name: "dna", length: 8, isProtein: false, filePath });
      for (const summary of [protein, dna]) {
        expect(summary).not.toHaveProperty("document");
        expect(summary).not.toHaveProperty("sequence");
        expect(summary).not.toHaveProperty("bytes");
      }
      expect(Number.isNaN(Date.parse(dna!.savedAt))).toBe(false);
    });

    it("loads the whole document of one revision on request", async () => {
      const directory = await temporaryDirectory();
      const history = new HistoryService(path.join(directory, "history"));
      const filePath = path.join(directory, "a.gb");
      const stored = {
        name: "kept",
        sequence: "AACCGGTT",
        circular: true,
        features: [{ id: "f1", start: 1, end: 4, name: "orf" }]
      };
      await history.record(filePath, stored);
      await history.record(filePath, { name: "newer", sequence: "A" });
      const older = (await history.list(filePath))[1]!;

      expect(await history.get(filePath, older.id)).toEqual({
        id: older.id,
        savedAt: older.savedAt,
        filePath,
        document: stored
      });
    });

    it("answers null for an unknown revision, another file's revision and a hostile id", async () => {
      const directory = await temporaryDirectory();
      const history = new HistoryService(path.join(directory, "history"));
      const firstFile = path.join(directory, "a.gb");
      const secondFile = path.join(directory, "b.gb");
      await history.record(firstFile, { name: "a", sequence: "ACGT" });
      await history.record(secondFile, { name: "b", sequence: "TTTT" });
      const [first] = await history.list(firstFile);

      expect(await history.get(firstFile, "00000000-0000-0000-0000-000000000000")).toBeNull();
      expect(await history.get(secondFile, first!.id)).toBeNull();
      for (const hostile of ["../index", "..\\..\\x", "/etc/passwd", "a/b", "", "index.json"]) {
        expect(await history.get(firstFile, hostile), hostile).toBeNull();
      }
      expect(await history.get(path.join(directory, "never-saved.gb"), first!.id)).toBeNull();
      expect(await history.list(path.join(directory, "never-saved.gb"))).toEqual([]);
    });

    it("deletes the revision files it drops, not only their index entries", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const history = new HistoryService(root);
      const filePath = path.join(directory, "a.gb");
      await history.record(filePath, { name: "oldest", sequence: "ACGT" });
      const [oldest] = await history.list(filePath);
      for (let index = 0; index < 50; index += 1) {
        await history.record(filePath, { name: `v${index}`, sequence: "ACGT" });
      }

      const folder = path.join(root, keyOf(filePath));
      const files = await revisionFiles(folder);
      expect(files).toHaveLength(50);
      expect(files).not.toContain(`${oldest!.id}.json`);
      expect(await history.get(filePath, oldest!.id)).toBeNull();
      expect((await fs.readdir(folder)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    });

    it("loses no checkpoint when saves for one file overlap", async () => {
      const directory = await temporaryDirectory();
      const history = new HistoryService(path.join(directory, "history"));
      const filePath = path.join(directory, "a.gb");
      await Promise.all(Array.from({ length: 12 }, (_, index) =>
        history.record(filePath, { name: `v${index}`, sequence: "ACGT" })
      ));
      const names = (await history.list(filePath)).map(({ name }) => name);
      expect(names).toHaveLength(12);
      expect(new Set(names).size).toBe(12);
      // Saves are applied in the order they were made.
      expect(names).toEqual(Array.from({ length: 12 }, (_, index) => `v${11 - index}`));
    });

    it("lists the history after a record that failed, instead of failing with it", async () => {
      const directory = await temporaryDirectory();
      const history = new HistoryService(path.join(directory, "history"));
      const filePath = path.join(directory, "a.gb");
      await history.record(filePath, { name: "kept", sequence: "ACGT" });

      // The next revision cannot be written (a full disk, say); a list waiting behind it used
      // to fail with the write's own error.
      const spy = vi.spyOn(fs, "writeFile").mockImplementationOnce((() =>
        Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" }))) as typeof fs.writeFile);
      try {
        const failed = history.record(filePath, { name: "lost", sequence: "ACGT" });
        const listed = history.list(filePath);
        await expect(failed).rejects.toThrow("disk full");
        expect((await listed).map(({ name }) => name)).toEqual(["kept"]);
      } finally {
        spy.mockRestore();
      }
    });

    it("leaves the index alone when it cannot be read for a reason other than being missing", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const history = new HistoryService(root);
      const filePath = path.join(directory, "a.gb");
      await history.record(filePath, { name: "v1", sequence: "ACGT" });
      await history.record(filePath, { name: "v2", sequence: "ACGT" });
      const indexPath = path.join(root, keyOf(filePath), "index.json");
      const index = await fs.readFile(indexPath, "utf8");

      // An index another program holds open, or an EMFILE, used to read as "no history", and
      // the record then wrote an index holding only itself.
      const read = fs.readFile.bind(fs);
      const spy = vi.spyOn(fs, "readFile").mockImplementation(((target: Parameters<typeof fs.readFile>[0], ...rest: unknown[]) => {
        if (String(target) === indexPath) return Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }));
        return (read as (...args: unknown[]) => unknown)(target, ...rest);
      }) as typeof fs.readFile);
      try {
        await expect(history.record(filePath, { name: "v3", sequence: "ACGT" })).rejects.toThrow("busy");
      } finally {
        spy.mockRestore();
      }
      expect(await fs.readFile(indexPath, "utf8")).toBe(index);
      expect((await history.list(filePath)).map(({ name }) => name)).toEqual(["v2", "v1"]);
    });

    it("retains blank checkpoints but refuses a missing or truncated sequence", async () => {
      const root = await temporaryDirectory();
      const history = new HistoryService(root);
      const file = path.join(root, "test.json");
      await history.record(file, { name: "empty" });
      await history.record(file, { name: "complete", sequence: "AA" });
      const [complete, empty] = await history.list(file);
      expect((await history.get(file, empty!.id))?.document.sequence).toBe("");
      const target = path.join(root, keyOf(file), complete!.id + ".json");
      await fs.writeFile(target, '{"name":"complete"}');
      expect(await history.get(file, complete!.id)).toBeNull();
      await fs.writeFile(target, '{"name":"complete","sequence":"A"}');
      expect(await history.get(file, complete!.id)).toBeNull();
    });

    it("isolates malformed checkpoint data during restore and index recovery", async () => {
      const root = await temporaryDirectory();
      const history = new HistoryService(root);
      const file = path.join(root, "test.json");
      await history.record(file, { name: "good", sequence: "A" });
      await history.record(file, { name: "damaged", sequence: "AA" });
      const [damaged, good] = await history.list(file);
      const folder = path.join(root, keyOf(file));
      const checkpoint = path.join(folder, damaged!.id + ".json");
      await fs.writeFile(checkpoint, '{"sequence": 42}');
      expect(await history.get(file, damaged!.id)).toBeNull();
      await fs.writeFile(checkpoint, "null");
      await fs.writeFile(path.join(folder, "index.json"), "broken");
      expect((await history.list(file)).map(entry => entry.id)).toEqual([good!.id]);
      expect((await history.get(file, good!.id))?.document.sequence).toBe("A");
    });

    it("rebuilds a damaged index from the revisions beside it", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const filePath = path.join(directory, "a.gb");
      const history = new HistoryService(root);
      await history.record(filePath, { name: "v1", sequence: "ACGT" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await history.record(filePath, { name: "v2", sequence: "ACGTA" });
      await fs.writeFile(path.join(root, keyOf(filePath), "index.json"), "{ not json");

      const fresh = new HistoryService(root);
      expect((await fresh.list(filePath)).map(({ name, length }) => [name, length])).toEqual([["v2", 5], ["v1", 4]]);
      // And recording carries on from it rather than starting over.
      await fresh.record(filePath, { name: "v3", sequence: "A" });
      expect((await fresh.list(filePath)).map(({ name }) => name)).toEqual(["v3", "v2", "v1"]);
    });

    it.each(["missing", "invalid entry", "empty"])("recovers all checkpoints with a %s index", async (fault) => {
      const root = await temporaryDirectory();
      const history = new HistoryService(root);
      const file = path.join(root, "work.gb");
      await history.record(file, { name: "first", sequence: "A" });
      await history.record(file, { name: "second", sequence: "AA" });
      const ids = (await history.list(file)).map(({ id }) => id);
      const index = path.join(root, keyOf(file), "index.json");
      if (fault === "missing") await fs.unlink(index);
      else {
        const entries = JSON.parse(await fs.readFile(index, "utf8"));
        delete entries[0].bytes;
        await fs.writeFile(index, fault === "empty" ? "[]" : JSON.stringify(entries));
      }
      await history.record(file, { name: "third", sequence: "AAA" });
      expect(await history.list(file)).toHaveLength(3);
      for (const id of ids) expect(await history.get(file, id)).not.toBeNull();
    });

    it("removes revision and temporary files that no index lists", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const history = new HistoryService(root);
      const filePath = path.join(directory, "a.gb");
      await history.record(filePath, { name: "v1", sequence: "ACGT" });
      const folder = path.join(root, keyOf(filePath));
      // What an app stopped mid-save leaves: a revision written but never indexed, a temporary
      // file from an interrupted write, and an old-format history that was not removed.
      await fs.writeFile(path.join(folder, "orphan-revision.json"), JSON.stringify({ name: "orphan" }));
      await fs.writeFile(path.join(folder, "index.json.1234.tmp"), "partial");
      await fs.writeFile(path.join(root, `${keyOf(filePath)}.json`), "[]");

      await history.record(filePath, { name: "v2", sequence: "ACGT" });

      const listed = await history.list(filePath);
      expect((await revisionFiles(folder))).toEqual(listed.map(({ id }) => `${id}.json`).sort());
      expect((await fs.readdir(folder)).sort()).toEqual(["index.json", ...listed.map(({ id }) => `${id}.json`)].sort());
      await expect(fs.access(path.join(root, `${keyOf(filePath)}.json`))).rejects.toThrow();
    });

    it("reads back what an earlier instance stored", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const filePath = path.join(directory, "a.gb");
      await new HistoryService(root).record(filePath, { name: "before restart", sequence: "ACGT" });
      const [summary] = await new HistoryService(root).list(filePath);
      expect(summary?.name).toBe("before restart");
      expect((await new HistoryService(root).get(filePath, summary!.id))?.document.sequence).toBe("ACGT");
    });

    it("answers null for a revision whose file has gone missing, and keeps listing the rest", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const history = new HistoryService(root);
      const filePath = path.join(directory, "a.gb");
      await history.record(filePath, { name: "one", sequence: "ACGT" });
      await history.record(filePath, { name: "two", sequence: "ACGT" });
      const [two, one] = await history.list(filePath);
      await fs.rm(path.join(root, keyOf(filePath), `${one!.id}.json`));

      expect(await history.get(filePath, one!.id)).toBeNull();
      expect((await history.get(filePath, two!.id))?.document.name).toBe("two");
      expect(await history.list(filePath)).toHaveLength(2);
    });

    it("moves a history from the single-file format of earlier releases", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const filePath = path.join(directory, "a.gb");
      await fs.mkdir(root, { recursive: true });
      const legacyPath = path.join(root, `${keyOf(filePath)}.json`);
      const revisions = [
        { id: "legacy-2", savedAt: "2024-05-02T10:00:00.000Z", filePath, document: { name: "second", sequence: "ACGTACGT" } },
        { id: "legacy-1", savedAt: "2024-05-01T10:00:00.000Z", filePath, document: { name: "first", sequence: "ACGT" } },
        { id: "../escape", savedAt: "2024-04-30T10:00:00.000Z", filePath, document: { name: "hostile", sequence: "A" } },
        { savedAt: "2024-04-29T10:00:00.000Z", filePath, document: { name: "no id", sequence: "A" } }
      ];
      await fs.writeFile(legacyPath, JSON.stringify(revisions, null, 2));
      const history = new HistoryService(root);

      expect(await history.list(filePath)).toEqual([
        { id: "legacy-2", savedAt: "2024-05-02T10:00:00.000Z", filePath, name: "second", length: 8, isProtein: false },
        { id: "legacy-1", savedAt: "2024-05-01T10:00:00.000Z", filePath, name: "first", length: 4, isProtein: false }
      ]);
      expect((await history.get(filePath, "legacy-1"))?.document).toEqual({ name: "first", sequence: "ACGT" });
      // The old file is gone, the new layout is in place, and a second read finds the same.
      await expect(fs.access(legacyPath)).rejects.toThrow();
      expect(await revisionFiles(path.join(root, keyOf(filePath)))).toEqual(["legacy-1.json", "legacy-2.json"]);
      expect(await new HistoryService(root).list(filePath)).toHaveLength(2);
      // Nothing was written outside the file's own folder.
      expect(await fs.readdir(directory)).not.toContain("escape.json");
      expect((await fs.readdir(root)).sort()).toEqual([keyOf(filePath)]);
    });

    it("carries on after a new save when the old format held more than the limit", async () => {
      const directory = await temporaryDirectory();
      const root = path.join(directory, "history");
      const filePath = path.join(directory, "a.gb");
      await fs.mkdir(root, { recursive: true });
      const revisions = Array.from({ length: 60 }, (_, index) => ({
        id: `legacy-${index}`,
        savedAt: new Date(Date.UTC(2024, 0, 1, 0, 60 - index)).toISOString(),
        filePath,
        document: { name: `old${index}`, sequence: "ACGT" }
      }));
      await fs.writeFile(path.join(root, `${keyOf(filePath)}.json`), JSON.stringify(revisions));
      const history = new HistoryService(root);
      await history.record(filePath, { name: "new", sequence: "ACGT" });

      const names = (await history.list(filePath)).map(({ name }) => name);
      expect(names).toHaveLength(50);
      expect(names[0]).toBe("new");
      expect(names[1]).toBe("old0");
      expect(await revisionFiles(path.join(root, keyOf(filePath)))).toHaveLength(50);
    });
  });

  it("persists theme and axis font scale", async () => {
    const directory = await temporaryDirectory();
    const preferences = new PreferencesService(directory);
    expect(await preferences.get()).toEqual({ theme: "system", axisFontScalePercent: 100 });
    await preferences.update({ theme: "dark", axisFontScalePercent: 150 });
    expect(await new PreferencesService(directory).get()).toEqual({ theme: "dark", axisFontScalePercent: 150 });
  });

  it("keeps both changes when two preferences are set at the same time", async () => {
    const directory = await temporaryDirectory();
    const preferences = new PreferencesService(directory);
    // The theme comes from the native menu while the renderer sets the axis scale: each used
    // to merge into the same stored file, so whichever wrote last dropped the other's change.
    await Promise.all([
      preferences.update({ theme: "dark" }),
      preferences.update({ axisFontScalePercent: 150 })
    ]);
    expect(await new PreferencesService(directory).get()).toEqual({ theme: "dark", axisFontScalePercent: 150 });
  });

  it("migrates legacy dark mode and drops invalid stored values", async () => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "preferences.json");
    await fs.writeFile(file, JSON.stringify({ isDarkMode: true, axisFontScalePercent: 42 }));
    expect(await new PreferencesService(directory).get()).toEqual({ theme: "dark", axisFontScalePercent: 100 });
    await fs.writeFile(file, JSON.stringify({ isDarkMode: false, theme: "sepia" }));
    expect(await new PreferencesService(directory).get()).toEqual({ theme: "system", axisFontScalePercent: 100 });
  });
});
