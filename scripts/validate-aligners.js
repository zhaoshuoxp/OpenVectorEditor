/**
 * Checks that the bundled aligners are staged for each packaging target.
 *
 *   node scripts/validate-aligners.js [target ...]      (default: the current platform)
 *
 * The files are produced by scripts/prepare-aligners.js (MAFFT, MUSCLE, checksum-pinned
 * downloads) and scripts/build-clustalo.sh (Clustal Omega, built from pinned sources).
 */
const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "..");
const requested = process.argv.slice(2);
const targets = requested.length ? requested : [`${process.platform}-${process.arch}`];

function requiredFiles(target) {
  const windows = target.startsWith("win32");
  const exe = windows ? ".exe" : "";
  const mafft = windows
    ? ["mafft/usr/bin/bash.exe", "mafft/usr/bin/mafft", "mafft/usr/lib/mafft/tbfast.exe", "mafft/usr/lib/mafft/dvtditr.exe"]
    : ["mafft/bin/mafft", "mafft/libexec/tbfast", "mafft/libexec/dvtditr", "mafft/libexec/pairlocalalign"];
  return [
    ...mafft,
    "mafft/LICENSE",
    `muscle/muscle${exe}`,
    "muscle/LICENSE",
    `clustalo/clustalo${exe}`,
    "clustalo/COPYING",
    "clustalo/SOURCE.txt"
  ];
}

const problems = [];
for (const target of targets) {
  const root = path.join(projectRoot, "bin", "aligners", target);
  for (const relative of requiredFiles(target)) {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) {
      problems.push(`missing ${path.relative(projectRoot, file)}`);
      continue;
    }
    const executable = !/LICENSE|COPYING|SOURCE/.test(relative) && !target.startsWith("win32");
    if (executable && (fs.statSync(file).mode & 0o111) === 0) {
      problems.push(`not executable: ${path.relative(projectRoot, file)}`);
    }
  }
}

if (problems.length) {
  console.error("Bundled aligners are not ready:");
  problems.forEach((problem) => console.error(`  ${problem}`));
  console.error("Run `npm run prepare-aligners -- <target>` and `scripts/build-clustalo.sh <target>` first.");
  process.exit(1);
}
console.info(`Aligners ready for: ${targets.join(", ")}`);
