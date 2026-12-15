/**
 * Checks that the bundled aligners are staged for each packaging target.
 *
 *   node scripts/validate-aligners.js [target ...]      (default: the current platform)
 *
 * The files are produced by scripts/prepare-aligners.js (checksum-pinned downloads) and
 * scripts/build-aligners.sh (programs built from pinned sources). On a macOS host every Mach-O
 * program is also checked to load nothing but system libraries, so a binary that only works
 * on the build machine (for example one linked against Homebrew) never ships. Windows programs
 * are checked the same way: every DLL they import must be a system DLL or sit beside them.
 * Linux programs must be statically linked (no ELF interpreter, so no shared libraries) and
 * built for the target's CPU; those checks read the ELF headers and run on any host.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { MAFFT_HELPERS } = require("./mafft-helpers");
const { ELF_MACHINE, elfInfo } = require("./elf-info");

const projectRoot = path.resolve(__dirname, "..");
const requested = process.argv.slice(2);
const targets = requested.length ? requested : [`${process.platform}-${process.arch}`];

function requiredFiles(target) {
  const windows = target.startsWith("win32");
  const exe = windows ? ".exe" : "";
  const mafft = windows
    ? ["mafft/usr/bin/bash.exe", "mafft/usr/bin/mafft", ...MAFFT_HELPERS.map((helper) => `mafft/usr/lib/mafft/${helper}.exe`)]
    : ["mafft/bin/mafft", ...MAFFT_HELPERS.map((helper) => `mafft/libexec/${helper}`)];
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

/** Names of the DLLs a Windows PE executable imports, read from its import directory. */
function peImports(file) {
  const data = fs.readFileSync(file);
  if (data.length < 64 || data.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = data.readUInt32LE(0x3c);
  if (data.readUInt32LE(pe) !== 0x4550) return null;
  const sectionCount = data.readUInt16LE(pe + 6);
  const optionalSize = data.readUInt16LE(pe + 20);
  const optional = pe + 24;
  const dataDirectories = optional + (data.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const importRva = data.readUInt32LE(dataDirectories + 8);
  const sections = [];
  for (let index = 0; index < sectionCount; index += 1) {
    const header = optional + optionalSize + index * 40;
    sections.push({
      rva: data.readUInt32LE(header + 12),
      size: Math.max(data.readUInt32LE(header + 8), data.readUInt32LE(header + 16)),
      raw: data.readUInt32LE(header + 20)
    });
  }
  const toOffset = (rva) => {
    const section = sections.find((item) => rva >= item.rva && rva < item.rva + item.size);
    return section ? rva - section.rva + section.raw : -1;
  };
  const names = [];
  for (let entry = toOffset(importRva); entry > 0 && importRva; entry += 20) {
    const nameRva = data.readUInt32LE(entry + 12);
    if (!nameRva) break;
    const start = toOffset(nameRva);
    names.push(data.toString("latin1", start, data.indexOf(0, start)));
  }
  return names;
}

// DLLs present on every supported Windows 10/11 installation.
const WINDOWS_SYSTEM_DLL = /^(kernel32|user32|advapi32|shell32|ole32|oleaut32|ws2_32|msvcrt|ucrtbase|ntdll|shlwapi|gdi32|comdlg32|secur32|crypt32|bcrypt|iphlpapi|netapi32|userenv|psapi|version|winmm|api-ms-win-[a-z0-9-]+)\.dll$/i;

for (const target of targets.filter((item) => item.startsWith("win32"))) {
  const root = path.join(projectRoot, "bin", "aligners", target);
  if (!fs.existsSync(root)) continue;
  for (const file of listFiles(root).filter((item) => /\.(exe|dll)$/i.test(item))) {
    const imports = peImports(file);
    if (!imports) continue;
    const siblings = new Set(fs.readdirSync(path.dirname(file)).map((name) => name.toLowerCase()));
    for (const dll of imports) {
      if (!WINDOWS_SYSTEM_DLL.test(dll) && !siblings.has(dll.toLowerCase())) {
        problems.push(`${path.relative(projectRoot, file)} needs ${dll}, which is neither a Windows system DLL nor shipped beside it`);
      }
    }
  }
}


for (const target of targets.filter((item) => item.startsWith("linux"))) {
  const root = path.join(projectRoot, "bin", "aligners", target);
  if (!fs.existsSync(root)) continue;
  for (const file of listFiles(root)) {
    const info = elfInfo(file);
    if (!info) continue;
    const relative = path.relative(projectRoot, file);
    if (info.machine !== ELF_MACHINE[target]) problems.push(`${relative} is not a ${target} program`);
    if (info.dynamic) problems.push(`${relative} is dynamically linked; Linux aligners must be fully static`);
  }
}

if (problems.length) {
  console.error("Bundled aligners are not ready:");
  problems.forEach((problem) => console.error(`  ${problem}`));
  console.error("Run `npm run prepare-aligners -- <target>` and `npm run build-aligners -- <target>` first.");
  process.exit(1);
}
console.info(`Aligners ready for: ${targets.join(", ")}`);
