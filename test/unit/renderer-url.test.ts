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
