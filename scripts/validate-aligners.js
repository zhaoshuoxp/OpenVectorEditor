/**
 * Checks that the bundled aligners are staged for each packaging target.
 *
 *   node scripts/validate-aligners.js [target ...]      (default: the current platform)
 *
 * The files are produced by scripts/prepare-aligners.js (checksum-pinned downloads) and
 * scripts/build-aligners.sh (programs built from pinned sources). On a macOS host every Mach-O
 * program is also checked to load nothing but system libraries, so a binary that only works
 * on the build machine (for example one linked against Homebrew) never ships.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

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

function listFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(fullPath) : [fullPath];
  });
}

function isMachO(file) {
  const header = Buffer.alloc(4);
  const fd = fs.openSync(file, "r");
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);
  return [0xfeedfacf, 0xcffaedfe, 0xcafebabe].includes(header.readUInt32BE(0));
}

if (process.platform === "darwin") {
  for (const target of targets.filter((item) => item.startsWith("darwin"))) {
    const root = path.join(projectRoot, "bin", "aligners", target);
    if (!fs.existsSync(root)) continue;
    for (const file of listFiles(root).filter(isMachO)) {
      const linked = spawnSync("otool", ["-L", file], { encoding: "utf8" }).stdout.split("\n").slice(1);
      for (const line of linked) {
        const library = line.trim().split(" ")[0];
        if (library && !library.startsWith("/usr/lib/") && !library.startsWith("/System/Library/")) {
          problems.push(`${path.relative(projectRoot, file)} loads a non-system library: ${library}`);
        }
      }
    }
  }
}

if (problems.length) {
  console.error("Bundled aligners are not ready:");
  problems.forEach((problem) => console.error(`  ${problem}`));
  console.error("Run `npm run prepare-aligners -- <target>` and `npm run build-aligners -- <target>` first.");
  process.exit(1);
}
console.info(`Aligners ready for: ${targets.join(", ")}`);
