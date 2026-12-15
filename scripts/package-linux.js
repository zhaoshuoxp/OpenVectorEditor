/**
 * Packages the Linux AppImage and .deb for each requested architecture.
 *
 *   node scripts/package-linux.js [x64] [arm64]      (default: both)
 *
 * electron-builder spells x64 differently per format (x86_64 for AppImage, amd64 for .deb), so
 * every file is named here explicitly: OpenVectorEditor-<version>-linux-<x64|arm64>.<AppImage|deb>.
 * Each architecture is a separate electron-builder run, which also keeps the x64 update
 * metadata (latest-linux.yml) and the arm64 one (latest-linux-arm64.yml) apart.
 *
 * The bundled aligners for each architecture must already be staged under bin/aligners/.
 */
const path = require("path");
const { spawnSync } = require("child_process");

const ARCHES = ["x64", "arm64"];
const requested = process.argv.slice(2);
const arches = requested.length ? requested : ARCHES;

for (const arch of arches) {
  if (!ARCHES.includes(arch)) {
    console.error(`Unsupported Linux architecture ${arch}. Supported: ${ARCHES.join(", ")}`);
    process.exit(1);
  }
}

const builder = path.join(__dirname, "..", "node_modules", ".bin", "electron-builder");
for (const arch of arches) {
  // Plain strings: electron-builder expands the ${...} macros itself.
  const name = "${productName}-${version}-linux-" + arch + ".${ext}";
  const result = spawnSync(
    builder,
    [
      "--linux",
      "AppImage",
      "deb",
      `--${arch}`,
      "--publish",
      "never",
      `-c.appImage.artifactName=${name}`,
      `-c.deb.artifactName=${name}`
    ],
    { stdio: "inherit" }
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}
