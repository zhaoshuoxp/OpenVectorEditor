import { pathToFileURL } from "node:url";

/**
 * Decodes percent-escapes that form valid UTF-8 and leaves everything else alone.
 * Chromium does not escape "%", "[", "]" or "~" in file URLs while Node's pathToFileURL does,
 * so the two spell the same file differently and can only be compared after decoding.
 */
function decodeLoosely(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** True when `targetUrl` is the file URL of `filePath`, with or without a query or fragment. */
export function isFileUrlOf(targetUrl: string, filePath: string): boolean {
  let target: URL;
  try {
    target = new URL(targetUrl);
  } catch {
    return false;
  }
  if (target.protocol !== "file:") return false;
  const expected = pathToFileURL(filePath);
  return target.host === expected.host && decodeLoosely(target.pathname) === decodeLoosely(expected.pathname);
}

/** Links the editor may hand to the system browser. */
export function isExternalWebUrl(targetUrl: string): boolean {
  try {
    const { protocol } = new URL(targetUrl);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
