import MagicString from "magic-string";

// Match the original release exactly at each edit site. If the dependency changes,
// a build failure is safer than silently installing only half the integration.
export function patchSource(source: string) {
  const output = new MagicString(source);
  const edit = (before: string, after: string, count = 1) => {
    let offset = source.indexOf(before);
    let found = 0;
    while (offset !== -1) {
      output.overwrite(offset, offset + before.length, after);
      offset = source.indexOf(before, offset + before.length);
      found++;
    }
    if (found !== count) throw new Error(`Expected ${count} matches for ${before}, found ${found}`);
  };
  return { edit, output };
}

// Both distributed bundles embed the same validator with different local names.
// Keep all replacement, warning and alphabet rules for non-standard input.
export function patchValidation(edit: ReturnType<typeof patchSource>["edit"], suffix: string) {
  edit('sequenceString.split("").forEach((letter) => {', `if (!getAcceptedInsertChars && !isProtein${suffix} && !isOligo${suffix} && !isRna${suffix} &&
      !isMixedRnaAndDna && !/[^ACGTNacgtn]/.test(sequenceString)) return [sequenceString, warnings];
  for (let i = 0; i < sequenceString.length; i++) {
    const letter = sequenceString[i];`);
  edit("invalidChars.push(letter);\n    }\n  });", "invalidChars.push(letter);\n    }\n  }");
}

export function patchParser(source: string) {
  const { edit, output } = patchSource(source);
  patchValidation(edit, "");
  edit("sequence.features = sequence.features.filter(function(feature) {",
    `const acceptedTypes = getFeatureTypes({ includeHidden: true });
  sequence.features = sequence.features.filter(function(feature) {`);
  edit("getFeatureTypes({ includeHidden: true }).some(function(featureType)", "acceptedTypes.some(function(featureType)");
  edit("function toArrayBuffer(buffer2) {", `function toArrayBuffer(buffer2) {
  if (buffer2 instanceof Uint8Array && buffer2.byteOffset === 0 &&
      buffer2.byteLength === buffer2.buffer.byteLength) return buffer2.buffer;`);
  edit("const buffer2 = bufferExports.Buffer.from(arrayBuffer.slice(offset, size + offset));",
    `if (fmt && offset + size <= arrayBuffer.byteLength) {
          const text = Buffer.from(arrayBuffer, offset, size).toString(fmt);
          offset += size;
          return text;
        }
        const buffer2 = bufferExports.Buffer.from(arrayBuffer.slice(offset, size + offset));`);
  return output.toString();
}
