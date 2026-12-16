// @vitest-environment node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { isExternalWebUrl, isFileUrlOf } from "../../src/main/services/renderer-url";
import { describeError } from "../../src/renderer/errors";

describe("renderer URL checks", () => {
  const page = (folder: string): string => path.resolve("/opt", folder, "dist", "renderer", "index.html");
  /** Chromium leaves these characters as they are in file URLs; Node escapes them. */
  const chromiumUrl = (filePath: string): string =>
    `file://${filePath.split(path.sep).join("/").replace(/ /g, "%20").replace(/#/g, "%23")}`;

  it("accepts the renderer page however the browser spelled its path", () => {
    for (const folder of ["plain", "with space", "100%", "a[1]", "back~up", "测试", "#1 (a&b)'s"]) {
      const filePath = page(folder);
      expect(isFileUrlOf(pathToFileURL(filePath).href, filePath), folder).toBe(true);
      expect(isFileUrlOf(chromiumUrl(filePath), filePath), folder).toBe(true);
      expect(isFileUrlOf(`${chromiumUrl(filePath)}#section`, filePath), folder).toBe(true);
    }
  });

  // Linux paths are spelled with forward slashes, are case-sensitive, and may sit in places such as
  // an AppImage's temporary mount; Windows would turn "/home/..." into a drive path.
  describe.skipIf(process.platform === "win32")("Linux file URIs", () => {
    const linuxPage = (root: string): string => `${root}/resources/app.asar/dist/renderer/index.html`;
    const asChromiumWrote = (filePath: string): string => `file://${filePath.replace(/ /g, "%20").replace(/#/g, "%23")}`;

    it("accepts the page wherever the application is installed", () => {
      const roots = [
        "/opt/Open Vector Editor",
        "/usr/lib/open-vector-editor",
        "/home/user/Applications/OVE",
        "/home/用户/应用",
        "/home/user/My Apps/100% Done/a[1]/back~up",
        "/tmp/.mount_OpenVe1a2b3c",
        "/snap/open-vector-editor/current",
        "/home/user/#1 (a&b)'s"
      ];
      for (const root of roots) {
        const filePath = linuxPage(root);
        expect(isFileUrlOf(pathToFileURL(filePath).href, filePath), root).toBe(true);
        expect(isFileUrlOf(asChromiumWrote(filePath), filePath), root).toBe(true);
        expect(isFileUrlOf(`${asChromiumWrote(filePath)}?v=2#/clone`, filePath), root).toBe(true);
      }
    });

    it("treats an empty host and localhost as the same machine", () => {
      const filePath = linuxPage("/home/user/ove");
      expect(isFileUrlOf(`file:///home/user/ove/resources/app.asar/dist/renderer/index.html`, filePath)).toBe(true);
      expect(isFileUrlOf(`file://localhost/home/user/ove/resources/app.asar/dist/renderer/index.html`, filePath)).toBe(true);
      expect(isFileUrlOf(`file://otherhost/home/user/ove/resources/app.asar/dist/renderer/index.html`, filePath)).toBe(false);
    });

    it("matches a name that holds a percent sign which is not an escape", () => {
      // A file really called "caf%E9" must not be confused with the byte 0xE9.
      for (const root of ["/home/user/caf%E9", "/home/user/50%"]) {
        const filePath = linuxPage(root);
        expect(isFileUrlOf(pathToFileURL(filePath).href, filePath), root).toBe(true);
        expect(isFileUrlOf(asChromiumWrote(filePath), filePath), root).toBe(true);
      }
      // "%41" in a name is the text "%41", not the letter A: the folder called App is another file.
      const literal = linuxPage("/home/user/%41pp");
      expect(isFileUrlOf(pathToFileURL(literal).href, literal)).toBe(true);
      expect(isFileUrlOf(pathToFileURL(linuxPage("/home/user/App")).href, literal)).toBe(false);
    });

    it("is case-sensitive like the file system", () => {
      const filePath = linuxPage("/home/user/ove");
      expect(isFileUrlOf(pathToFileURL(linuxPage("/home/User/ove")).href, filePath)).toBe(false);
      expect(isFileUrlOf(pathToFileURL(filePath.replace("index.html", "Index.html")).href, filePath)).toBe(false);
    });

    it("does not follow dot segments out of the application folder", () => {
      const filePath = linuxPage("/home/user/ove");
      const folder = "file:///home/user/ove/resources/app.asar/dist/renderer";
      expect(isFileUrlOf(`${folder}/../renderer/index.html`, filePath)).toBe(true);
      expect(isFileUrlOf(`${folder}/../../../../../../etc/passwd`, filePath)).toBe(false);
      expect(isFileUrlOf(`${folder}/index.html/..`, filePath)).toBe(false);
      expect(isFileUrlOf(`${folder}/`, filePath)).toBe(false);
    });

    it("rejects another file in the same folder and any sibling that merely shares the prefix", () => {
      const filePath = linuxPage("/home/user/ove");
      expect(isFileUrlOf("file:///home/user/ove/resources/app.asar/dist/renderer/index.html.bak", filePath)).toBe(false);
      expect(isFileUrlOf("file:///home/user/ove2/resources/app.asar/dist/renderer/index.html", filePath)).toBe(false);
      expect(isFileUrlOf("file:///home/user/ove/resources/app.asar/dist/renderer/other.html", filePath)).toBe(false);
    });
  });

  it("rejects other files, hosts and schemes", () => {
    const filePath = page("plain");
    expect(isFileUrlOf(pathToFileURL(page("other")).href, filePath)).toBe(false);
    expect(isFileUrlOf(pathToFileURL(path.join(path.dirname(filePath), "evil.html")).href, filePath)).toBe(false);
    expect(isFileUrlOf(`file://example.com${filePath}`, filePath)).toBe(false);
    expect(isFileUrlOf(`https://example.com${filePath}`, filePath)).toBe(false);
    expect(isFileUrlOf("not a url", filePath)).toBe(false);
  });

  it("only sends web links to the system browser", () => {
    expect(isExternalWebUrl("https://github.com/TeselaGen/openVectorEditor/issues")).toBe(true);
    expect(isExternalWebUrl("http://docs.teselagen.com/")).toBe(true);
    expect(isExternalWebUrl("file:///etc/passwd")).toBe(false);
    expect(isExternalWebUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalWebUrl("")).toBe(false);
  });

  it("shows desktop errors without Electron's remote-method prefix", () => {
    const failure = new Error("Error invoking remote method 'desktop:save-document': Error: EACCES: permission denied, open '/x/a.gb'");
    expect(describeError(failure, "fallback")).toBe("EACCES: permission denied, open '/x/a.gb'");
    expect(describeError(new Error("Error invoking remote method 'desktop:run-alignment': Invalid request (a: b).") , "fallback"))
      .toBe("Invalid request (a: b).");
    expect(describeError("nope", "fallback")).toBe("fallback");
  });
});
