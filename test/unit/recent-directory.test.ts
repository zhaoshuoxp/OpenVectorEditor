// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentDirectory } from "../../src/main/services/recent-directory";

const directories: string[] = [];
async function temporaryDirectory(): Promise<string> {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ove-recent-")));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("last used folder", () => {
  it("starts empty and remembers the folder of the last file across launches", async () => {
    const root = await temporaryDirectory();
    const statePath = path.join(root, "state", "recent-directory.json");
    const plasmids = path.join(root, "plasmids");
    await fs.mkdir(plasmids);

    const recent = new RecentDirectory(statePath);
    await recent.load();
    expect(recent.current()).toBeUndefined();

    await recent.remember(path.join(plasmids, "pUC19.gb"));
    expect(recent.current()).toBe(plasmids);

    const nextLaunch = new RecentDirectory(statePath);
    await nextLaunch.load();
    expect(nextLaunch.current()).toBe(plasmids);
  });

  it("keeps the newest directory when the first write finishes slowly", async () => {
    const root = await temporaryDirectory();
    const state = path.join(root, "state.json");
    const latest = path.join(root, "latest");
    await fs.mkdir(latest);
    const recent = new RecentDirectory(state);
    const writeFile = fs.writeFile.bind(fs);
    const spy = vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
      await new Promise<void>(resolve => { setTimeout(resolve, 50); });
      await writeFile(...args);
    });
    try {
      const first = recent.remember(path.join(root, "first.gb"));
      await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { interval: 2 });
      await Promise.all([first, recent.remember(path.join(latest, "second.gb"))]);
    } finally {
      spy.mockRestore();
    }
    const reloaded = new RecentDirectory(state);
    await reloaded.load();
    expect(reloaded.current()).toBe(latest);
  });

  it("forgets a folder that no longer exists and ignores a damaged state file", async () => {
    const root = await temporaryDirectory();
    const statePath = path.join(root, "recent-directory.json");
    const gone = path.join(root, "gone");
    await fs.mkdir(gone);
    const recent = new RecentDirectory(statePath);
    await recent.remember(path.join(gone, "a.gb"));
    await fs.rm(gone, { recursive: true });
    expect(recent.current()).toBeUndefined();

    await fs.writeFile(statePath, "{ not json");
    const damaged = new RecentDirectory(statePath);
    await damaged.load();
    expect(damaged.current()).toBeUndefined();

    await fs.writeFile(statePath, JSON.stringify({ directory: "relative/path" }));
    const relative = new RecentDirectory(statePath);
    await relative.load();
    expect(relative.current()).toBeUndefined();
  });
});
