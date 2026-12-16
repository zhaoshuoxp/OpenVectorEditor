// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomicWriteSequenceDocument,
  canonicalPath,
  findLaunchFiles,
  launchArgumentPath
} from "../../src/main/services/file-service";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ove-launch-"));
  directories.push(directory);
  // macOS puts temporary folders under /var, a link to /private/var, so a test that compares
  // paths has to start from the resolved one.
  return fs.realpath(directory);
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("files named on the command line", () => {
  it("leaves a plain path alone", () => {
    // A path of this platform, which is what every launcher but a Linux file manager gives.
    const plain = process.platform === "win32" ? "C:\\Users\\u\\plasmid.gb" : "/home/u/plasmid.gb";
    expect(launchArgumentPath(plain)).toBe(plain);
  });

  it("keeps switches, the app folder and arguments without an extension out", () => {
    expect(findLaunchFiles(["ove", "--inspect", "", "."], false)).toEqual([]);
    // In development the first two arguments are electron and the app folder.
    const file = path.resolve("b.gb");
    expect(findLaunchFiles(["electron", ".", file], true)).toEqual([file]);
    expect(findLaunchFiles(["ove", file], false)).toEqual([file]);
  });

  // A file:// address names a POSIX path here, which is not one on Windows: Node refuses it
  // unless it spells a drive or a UNC share, and the app is right to leave it alone there.
  describe.skipIf(process.platform === "win32")("addresses from a Linux file manager", () => {
    it("reads a file:// URI, which is what the desktop entry's %U hands over", () => {
      expect(launchArgumentPath("file:///home/u/My%20Plasmid.gb")).toBe("/home/u/My Plasmid.gb");
      expect(launchArgumentPath("FILE:///home/u/p.gb")).toBe("/home/u/p.gb");
    });

    it("drops an address that is not a path on this machine", () => {
      expect(launchArgumentPath("file://remote-host/share/p.gb")).toBeUndefined();
    });

    it("collects the sequence files an argument list names, as paths", () => {
      expect(findLaunchFiles(["/opt/app/ove", "file:///home/u/My%20Plasmid.gb", "--no-sandbox", ".", "/data/b.gb"], false))
        .toEqual(["/home/u/My Plasmid.gb", "/data/b.gb"]);
      // A URI and the same file as a path are one file.
      expect(findLaunchFiles(["ove", "file:///data/b.gb", "/data/b.gb"], false)).toEqual(["/data/b.gb"]);
    });
  });

  describe.runIf(process.platform === "win32")("addresses on Windows", () => {
    it("reads a drive letter and a share, and drops a POSIX path", () => {
      expect(launchArgumentPath("file:///C:/Users/u/My%20Plasmid.gb")).toBe("C:\\Users\\u\\My Plasmid.gb");
      expect(launchArgumentPath("file://remote-host/share/p.gb")).toBe("\\\\remote-host\\share\\p.gb");
      expect(launchArgumentPath("file:///home/u/p.gb")).toBeUndefined();
    });

    it("collects the sequence files an argument list names, as paths", () => {
      expect(findLaunchFiles(["C:\\app\\ove.exe", "file:///C:/data/My%20Plasmid.gb", "--no-sandbox", "."], false))
        .toEqual(["C:\\data\\My Plasmid.gb"]);
    });
  });
});

describe("the path a file is known by", () => {
  it("resolves the folder of a file that does not exist yet, so Save As matches a later open", async () => {
    const directory = await temporaryDirectory();
    const target = path.join(directory, "sequences");
    await fs.mkdir(target);
    const link = path.join(directory, "linked");
    await fs.symlink(target, link);

    // Save As names a file in the linked folder; nothing is written there yet.
    const saved = await canonicalPath(path.join(link, "new.gb"));
    expect(saved).toBe(path.join(target, "new.gb"));

    // Opening the same file later goes through the real path, and the two must agree: a window
    // is found by this path, and a second one on the same file would overwrite its saves.
    await fs.writeFile(saved, "x");
    expect(await canonicalPath(path.join(link, "new.gb"))).toBe(saved);
  });
});

describe("saving a file that is already there", () => {
  it.skipIf(process.platform === "win32")("keeps the permissions it had", async () => {
    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "shared.gb");
    await fs.writeFile(filePath, "x");
    // A group-writable file in a shared folder: a colleague's save must not lock the others out.
    await fs.chmod(filePath, 0o664);

    await atomicWriteSequenceDocument({ name: "shared", sequence: "ACGT" }, filePath);

    expect((await fs.stat(filePath)).mode & 0o777).toBe(0o664);
  });

  it("leaves no temporary file behind", async () => {
    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "plasmid.gb");
    await atomicWriteSequenceDocument({ name: "plasmid", sequence: "ACGT" }, filePath);
    expect(await fs.readdir(directory)).toEqual(["plasmid.gb"]);
  });
});
